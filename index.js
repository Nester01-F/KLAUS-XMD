// Minimal .env loader (VPS / local runs). Real environment variables always win.
try {
  const _fs = require('fs');
  const _envFile = require('path').join(__dirname, '.env');
  if (_fs.existsSync(_envFile)) {
    for (const line of _fs.readFileSync(_envFile, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (m && process.env[m[1]] === undefined) {
        process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
      }
    }
  }
} catch {}

const baileys = require('@whiskeysockets/baileys');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  jidNormalizedUser,
  makeCacheableSignalKeyStore,
  Browsers
} = baileys;
const { Boom } = require('@hapi/boom');
const P = require('pino');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const qrcode = require('qrcode-terminal');

const config = require('./config');

let misplacedSession = null;
if (String(config.sessionName || '').length > 60) {
  misplacedSession = String(config.sessionName);
  config.sessionName = 'session';
}
const logger = require('./lib/logger');

const database = require('./lib/database');
const { loadDB, bumpStat, getBot } = database;
const addCommandUse = database.addCommandUse || (() => {});
const { guardMessage } = require('./lib/guard');
const { handleGroupParticipants } = require('./lib/events');
const { restoreSession, exportSession } = require('./lib/session');
const {
  autoViewStatus, autoReactCommand, autoRead, autoTyping,
  startAutoBio, autoBlockCheck, saveStatus,
  initAutomation
} = require('./lib/automation');
const { handleCall } = require('./lib/callHandler');
const { saveStatus: saveStatusLegacy } = require('./lib/statusSaver');

const plugins = new Map();
const aliasMap = new Map();
let reconnectAttempts = 0;
let startTime = Date.now();

let loginChoice = null;
let pairingPhone = null;
let sessionRestored = false;

/* ---------- Restore SESSION_ID ---------- */
function restoreCredsFromEnv(dir) {
  const credsFile = path.join(dir, 'creds.json');
  if (fs.existsSync(credsFile)) return;
  const id = String(process.env.SESSION_ID || config.sessionId || misplacedSession || '')
    .trim().replace(/^['"]|['"]$/g, '');
  if (!id) return;
  try {
    const text = Buffer.from(id, 'base64').toString('utf8');
    JSON.parse(text);
    fs.writeFileSync(credsFile, text);
    logger.info('Session restored from SESSION_ID');
  } catch {}
}

/* ---------- Load plugins ---------- */
function loadPlugins() {
  const dir = path.join(__dirname, 'plugins');

  // Rebuild from scratch so hot reload never leaves stale commands behind
  plugins.clear();
  aliasMap.clear();

  fs.readdirSync(dir).forEach(file => {
    if (!file.endsWith('.js')) return;
    try {
      delete require.cache[require.resolve(path.join(dir, file))];
      const plugin = require(path.join(dir, file));
      const arr = Array.isArray(plugin) ? plugin : [plugin];
      let count = 0;
      arr.forEach(p => {
        if (!p?.command) return;
        const key = String(p.command).toLowerCase();
        if (plugins.has(key)) {
          logger.warn(`Duplicate command "${key}" in ${file} overrides an earlier plugin`);
        }
        p.__file = file;
        plugins.set(key, p);
        count++;
        (Array.isArray(p.aliases) ? p.aliases : []).forEach(a => {
          const ak = String(a).toLowerCase();
          if (aliasMap.has(ak) && aliasMap.get(ak) !== p) {
            logger.warn(`Duplicate alias "${ak}" in ${file} overrides an earlier plugin`);
          }
          aliasMap.set(ak, p);
        });
      });
      if (count === 0) {
        logger.warn(`Plugin ${file} exported no commands (needs { command, run } or an array of them)`);
      } else {
        logger.info(`Loaded plugin: ${file} (${count} commands)`);
      }
    } catch (e) {
      logger.error(`Plugin ${file} failed: ${e.message}`);
    }
  });
  logger.info(`Total commands: ${plugins.size}`);
}

/* ---------- Readline ---------- */
function question(text) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(res => rl.question(text, ans => { rl.close(); res(ans.trim()); }));
}

/* ---------- Keep-alive ---------- */
function startKeepAlive(sock) {
  const pingTimer = setInterval(() => {
    try { if (sock.ws && typeof sock.ws.ping === 'function') sock.ws.ping(); } catch {}
  }, 20 * 1000);

  const presenceTimer = setInterval(() => {
    try {
      const open = sock.ws && sock.ws.readyState === 1;
      if (open) sock.sendPresenceUpdate('available').catch(() => {});
    } catch {}
  }, 30 * 1000);

  const healthTimer = setInterval(() => {
    const up = Math.floor((Date.now() - startTime) / 1000);
    const d = Math.floor(up / 86400);
    const h = Math.floor((up % 86400) / 3600);
    const m = Math.floor((up % 3600) / 60);
    logger.info(`Alive ${d}d ${h}h ${m}m | ws: ${sock.ws?.readyState === 1 ? 'open' : 'closed'}`);
  }, 5 * 60 * 1000);

  sock.ev.on('connection.update', ({ connection }) => {
    if (connection === 'close') {
      clearInterval(pingTimer);
      clearInterval(presenceTimer);
      clearInterval(healthTimer);
    }
  });

  logger.info('Keep-alive started (ping 20s / presence 30s / health 5m)');
}

/* ---------- Forwarded look ---------- */
// Makes every outgoing message show the "Forwarded" label.
// config.forwarded = false        -> turn it off
// config.forwardScore = 5         -> "Forwarded many times" (default 1 = "Forwarded")
// config.forwardChannel = { jid: '120363...@newsletter', name: 'My Channel' }
//                                 -> optional "Forwarded from channel" look
function applyForwardedLook(sock) {
  if (config.forwarded === false) {
    logger.info('Forwarded look: disabled in config');
    return;
  }

  const score = Number(config.forwardScore || 1);
  const channel = config.forwardChannel && config.forwardChannel.jid ? config.forwardChannel : null;
  const original = sock.sendMessage.bind(sock);

  sock.sendMessage = (jid, content, options) => {
    try {
      const skip =
        !content || typeof content !== 'object' ||
        content.react || content.delete || content.edit || content.forward ||
        content.disappearingMessagesInChat !== undefined ||
        jid === 'status@broadcast';

      if (!skip) {
        const ctx = {
          ...(content.contextInfo || {}),
          isForwarded: true,
          forwardingScore: score
        };
        if (channel) {
          ctx.forwardedNewsletterMessageInfo = {
            newsletterJid: channel.jid,
            newsletterName: channel.name || config.botName || 'Bot',
            serverMessageId: 1
          };
        }
        content = { ...content, contextInfo: ctx };
      }
    } catch (e) {
      logger.warn('Forwarded look skipped: ' + e.message);
    }
    return original(jid, content, options);
  };

  logger.info(`Forwarded look: ON (score ${score}${channel ? ', channel ' + channel.jid : ''})`);
}

/* ---------- Connection message ---------- */
let connectedMessageSent = false;

async function sendWithFallback(sock, jid, caption) {
  try {
    if (caption.length <= 1000) {
      await sock.sendMessage(jid, { image: { url: config.images.alive }, caption });
    } else {
      await sock.sendMessage(jid, { image: { url: config.images.alive } });
      await sock.sendMessage(jid, { text: caption });
    }
  } catch (e) {
    logger.warn('Alive image failed, sending text instead: ' + e.message);
    try { await sock.sendMessage(jid, { text: caption }); } catch (e2) { logger.error('Connected message failed: ' + e2.message); }
  }
}

async function sendConnectedMessage(sock) {
  if (connectedMessageSent) return;
  connectedMessageSent = true;

  const up = Math.floor((Date.now() - startTime) / 1000);
  const d = Math.floor(up / 86400);
  const h = Math.floor((up % 86400) / 3600);
  const m = Math.floor((up % 3600) / 60);

  const caption =
`╔══════════════════════════════════════╗
║   ⚡ *${config.botName}* ⚡          ║
╚══════════════════════════════════════╝

┏━━━━━「 🟢 STATUS 」━━━━━┓
┃ ✅ State     : *ONLINE*
┃ ⏱️ Uptime    : *${d}d ${h}h ${m}m*
┃ 📦 Commands  : *${plugins.size}*
┃ ⚙️ Prefix    : \`${config.prefix}\`
┃ 💓 KeepAlive : *ACTIVE*
┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛

> _© 2026 ${config.ownerName || 'Warrior Felix'}_`;

  const selfJid = jidNormalizedUser(sock.user.id);
  await sendWithFallback(sock, selfJid, caption);

  const ownerJid = jidNormalizedUser(config.owner[0] + '@s.whatsapp.net');
  if (ownerJid !== selfJid) await sendWithFallback(sock, ownerJid, caption);
}

/* ---------- Start bot ---------- */
async function startBot() {
  const sessionPath = path.join(__dirname, config.sessionName);
  if (!fs.existsSync(sessionPath)) {
    fs.mkdirSync(sessionPath, { recursive: true });
    logger.info(`Created session folder: ${sessionPath}`);
  }

  if (!sessionRestored) {
    restoreCredsFromEnv(sessionPath);
    if (!fs.existsSync(path.join(sessionPath, 'creds.json'))) {
      try { restoreSession(); } catch (e) { logger.error('restoreSession: ' + e.message); }
    }
    sessionRestored = true;
  }

  const { state, saveCreds } = await useMultiFileAuthState(sessionPath);

  if (!state.creds.registered && !process.stdin.isTTY) {
    logger.error('No valid session found. SESSION_ID is missing, wrong, or restoreSession() did not write creds.json. Exiting.');
    process.exit(1);
  }

  if (!state.creds.registered && loginChoice === null) {
    const method = await question('Login method? (1 = QR, 2 = Pairing Code): ');
    loginChoice = method === '2' ? '2' : '1';
    if (loginChoice === '2') {
      pairingPhone = (await question('Enter WhatsApp number (e.g. 2547XXXXXXXX): ')).replace(/\D/g, '');
    }
  }

  let version;
  try { ({ version } = await fetchLatestBaileysVersion()); }
  catch (e) { logger.warn('Could not fetch latest version, using Baileys default: ' + e.message); }

  const sock = makeWASocket({
    ...(version ? { version } : {}),
    logger: P({ level: 'silent' }),
    printQRInTerminal: false,
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, P({ level: 'silent' }))
    },
    browser: ['Chrome', 'Android', '15'],
    generateHighQualityLinkPreview: true,
    syncFullHistory: false,
    markOnlineOnConnect: false,
    keepAliveIntervalMs: 25000,
    connectTimeoutMs: 60000
  });

  // Must run before anything else uses sock.sendMessage
  applyForwardedLook(sock);

  sock.ev.on('creds.update', saveCreds);

  /* ═══════════════════════════════════════════════════════════
     INIT AUTOMATION — attaches all listeners
     (status, calls, view-once, auto-bio, always-online)
     ═══════════════════════════════════════════════════════════ */
  try {
    await initAutomation(sock);
    logger.info('[automation] initialized');
  } catch (e) {
    logger.error('[automation] init failed: ' + e.message);
  }

  /* ---------- Pairing code ---------- */
  let pairingCodeRequested = false;
  if (!state.creds.registered && loginChoice === '2' && pairingPhone) {
    pairingCodeRequested = true;
    setTimeout(async () => {
      try {
        const code = await sock.requestPairingCode(pairingPhone);
        console.log(`\n🔑 PAIRING CODE: ${code}\n`);
        console.log('WhatsApp > Settings > Linked devices > Link a device > Link with phone number instead\n');
      } catch (e) {
        logger.error('Pairing failed: ' + e.message);
        pairingCodeRequested = false;
      }
    }, 3000);
  }

  /* ---------- Call handler ---------- */
  sock.ev.on('call', async (calls) => {
    for (const call of calls) {
      if (call.status === 'offer') await handleCall(sock, call);
    }
  });

  /* ═══════════════════════════════════════════════════════════
     STATUS HANDLER — AutoView + AutoReact + AutoSave
     ═══════════════════════════════════════════════════════════ */
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const msg of messages) {
      if (msg.key.remoteJid === 'status@broadcast') {
        try {
          await autoViewStatus(sock, [msg]);
        } catch (e) {
          logger.warn('autoViewStatus: ' + e.message);
        }

        try {
          const bot = await Promise.resolve(getBot());
          if (bot.autosavestatus && !msg.key.fromMe) {
            const ownerJid = (config.owner?.[0] || '').replace(/\D/g, '') + '@s.whatsapp.net';

            if (typeof saveStatus === 'function') {
              const result = await saveStatus(sock, msg.key, ownerJid, logger);
              if (!result.success) {
                logger.warn(`auto-save failed: ${result.reason}`);
              }
            } else if (typeof saveStatusLegacy === 'function') {
              await saveStatusLegacy(sock, msg);
            }
          }
        } catch (e) {
          logger.warn('auto-save status: ' + e.message);
        }
      }
    }
  });

  /* ---------- Group participants ---------- */
  sock.ev.on('group-participants.update', (update) =>
    handleGroupParticipants({ sock, update })
      .catch(e => logger.error('GP update: ' + e.message))
  );

  /* ---------- Connection update ---------- */
  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr && loginChoice === '1' && !sock.authState.creds.registered) {
      console.log('\n📲 Scan QR:\n');
      qrcode.generate(qr, { small: true });
    }

    if (connection === 'open') {
      logger.info(`${config.botName} connected!`);
      reconnectAttempts = 0;
      startTime = Date.now();

      startKeepAlive(sock);
      await sendConnectedMessage(sock);
      setTimeout(() => { try { exportSession(); } catch (e) { logger.error('exportSession: ' + e.message); } }, 2000);
      startAutoBio(sock);
    }

    if (connection === 'close') {
      const code = new Boom(lastDisconnect?.error)?.output?.statusCode;
      const reason = DisconnectReason[code] || 'unknown';

      logger.warn(`Connection closed (${code} / ${reason}): ${lastDisconnect?.error?.message || ''}`);

      if (code === DisconnectReason.loggedOut) {
        logger.error('Logged out. Delete the session folder and re-login.');
        process.exit(1);
      }

      reconnectAttempts++;
      const delay = code === DisconnectReason.restartRequired ? 1000 : Math.min(2000 * reconnectAttempts, 10000);
      logger.info(`Reconnecting in ${delay / 1000}s (attempt ${reconnectAttempts})...`);

      setTimeout(() => startBot(), delay);
    }
  });

  /* ---------- Main message handler ---------- */
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    const msg = messages[0];
    if (!msg || !msg.message) return;
    if (msg.key.remoteJid === 'status@broadcast') return;

    const from = msg.key.remoteJid;
    const fromMe = !!msg.key.fromMe;
    const sender = fromMe
      ? jidNormalizedUser(sock.user.id)
      : jidNormalizedUser(msg.key.participant || msg.key.remoteJid);
    const isGroup = from.endsWith('@g.us');

    const body =
      msg.message.conversation ||
      msg.message.extendedTextMessage?.text ||
      msg.message.imageMessage?.caption ||
      msg.message.videoMessage?.caption || '';

    if (fromMe && !body.startsWith(config.prefix)) return;

    if (!fromMe) {
      try { await autoRead(sock, msg); } catch (e) { logger.error('autoRead: ' + e.message); }
      try { await autoBlockCheck(sock, sender); } catch (e) { logger.error('autoBlock: ' + e.message); }

      try {
        const handled = await guardMessage({ sock, msg, from, sender, text: body });
        if (handled) return;
      } catch (e) { logger.error('Guard error: ' + e.message); }
    }

    if (!body.startsWith(config.prefix)) return;

    const args = body.slice(config.prefix.length).trim().split(/ +/);
    const cmd = args.shift().toLowerCase();
    const text = args.join(' ');

    const plugin = plugins.get(cmd) || aliasMap.get(cmd);
    logger.info(`Command "${cmd}" from ${sender}${plugin ? ` [${plugin.__file || '?'}]` : ' (no such command)'}`);
    if (!plugin) return;

    const isOwner = config.owner.includes(sender.split('@')[0]);
    bumpStat('commands');
    addCommandUse(sender);

    try {
      try { await autoReactCommand(sock, msg); } catch (e) { logger.error('autoReact: ' + e.message); }
      try { await autoTyping(sock, from); } catch (e) { logger.error('autoTyping: ' + e.message); }

      await plugin.run({
        sock, msg, from, sender, isGroup,
        args, text, cmd, isOwner,
        reply: (t, opts = {}) => sock.sendMessage(from, { text: t, ...opts }, { quoted: msg }),
        config, plugins, logger
      });
    } catch (e) {
      logger.error(`Cmd ${cmd} error: ${e.message}`);
      sock.sendMessage(from, { text: config.messages.error }, { quoted: msg });
    }
  });
}

/* ---------- HTTP server ---------- */
if (process.env.PORT) {
  const server = require('http').createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(`${config.botName} is running\n`);
  });
  server.on('error', e => logger.warn('Health server not started: ' + e.message));
  server.listen(process.env.PORT, () => logger.info(`Health server listening on port ${process.env.PORT}`));
}

/* ---------- Boot ---------- */
loadPlugins();
loadDB();
startBot();

/* ---------- Hot reload ---------- */
let reloadTimer = null;
fs.watch(path.join(__dirname, 'plugins'), (evt, file) => {
  if (file && file.endsWith('.js')) {
    clearTimeout(reloadTimer); // editors fire several events per save
    reloadTimer = setTimeout(() => {
      logger.info(`Reloading plugins (${file} changed)`);
      loadPlugins();
    }, 300);
  }
});
