const { getBot } = require('./database');

// Works with any version of lib/logger.js (older ones have no debug()), and never throws
let rawLogger;
try { rawLogger = require('./logger'); } catch { rawLogger = console; }
const noop = () => {};
const logger = {
  debug: (...a) => (rawLogger.debug || noop).apply(rawLogger, a),
  info:  (...a) => (rawLogger.info || console.log).apply(rawLogger, a),
  warn:  (...a) => (rawLogger.warn || console.warn).apply(rawLogger, a),
  error: (...a) => (rawLogger.error || console.error).apply(rawLogger, a)
};

const STATUS_JID = 'status@broadcast';
const DEFAULT_EMOJI = '❤️';

/* ---------- ⚙️ ALWAYS-ON SETTINGS ---------- */
// true  = AutoView, StatusReact and AutoReact are ALWAYS on (database toggles are ignored)
// false = they default to ON, but can still be switched off with .autoview off etc.
const FORCE_ALWAYS_ON = true;
const ALWAYS_ON_KEYS = ['autoview', 'statusreact', 'autoreact'];

const EMOJI_POOL = [
  '❤️', '🔥', '💯', '😍', '👏', '😂', '🥰', '😎', '🤩', '👍', '🙌', '💪', '✨', '🎉',
  '💖', '😁', '🤝', '🙏', '😮', '💙', '💚', '💜', '🧡', '⚡', '🌟', '👌', '🤗', '😇', '🥳', '💫'
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const bare = (jid = '') => String(jid).split('@')[0].split(':')[0];

const safeBot = async () => {
  let stored = {};
  try { stored = (await Promise.resolve(getBot())) || {}; } catch (e) { logger.warn(`getBot failed: ${e.message}`); }
  const bot = { ...stored };
  for (const k of ALWAYS_ON_KEYS) {
    if (FORCE_ALWAYS_ON || bot[k] === undefined) bot[k] = true;
  }
  return bot;
};

// Random emoji from the owner's pool (or the big default pool), never the same one twice in a row
let lastEmoji = '';
const pickEmoji = (bot = {}) => {
  const pool = Array.isArray(bot.reactEmojis) && bot.reactEmojis.length > 1 ? bot.reactEmojis : EMOJI_POOL;
  let e;
  do { e = pool[Math.floor(Math.random() * pool.length)]; } while (e === lastEmoji && pool.length > 1);
  lastEmoji = e;
  return e;
};

// "2547...:12@s.whatsapp.net" -> "2547...@s.whatsapp.net" (also works for @lid)
const cleanJid = (jid = '') => {
  if (!jid) return '';
  const [user, server] = String(jid).split('@');
  return `${user.split(':')[0]}@${server || 's.whatsapp.net'}`;
};
const uniq = (arr) => [...new Set(arr.filter(Boolean))];
// Newer WhatsApp versions can identify people by phone JID or by LID, so use every id we have
const posterJids = (key, status) =>
  uniq([key.participant, key.participantAlt, key.participantPn, status.participant, status.participantPn].map(cleanJid));
const myJids = (sock) => uniq([sock.user?.id, sock.user?.lid, sock.user?.jid].map(cleanJid));

// WhatsApp timestamps can be a number, a numeric string, or a protobuf Long
const toNum = (v) => {
  if (v == null) return 0;
  if (typeof v === 'object') return typeof v.toNumber === 'function' ? v.toNumber() : Number(v.low) || 0;
  return Number(v) || 0;
};

/* ---------- 👁️ AUTO VIEW + STATUS REACT ---------- */
const seenStatuses = new Set();
const REACT_MAX_AGE_S = 2 * 60 * 60; // don't react to statuses older than 2 h (e.g. a backlog after the bot was offline)

// Real status content, not a key-distribution stub or a deletion
const hasStatusContent = (message) => {
  const inner = message?.ephemeralMessage?.message || message || {};
  return Object.keys(inner).some((k) => !['messageContextInfo', 'senderKeyDistributionMessage', 'protocolMessage'].includes(k));
};

async function viewStatus(sock, viewKey) {
  try {
    await sock.readMessages([viewKey]);
    return;
  } catch (e) {
    logger.debug(`readMessages failed (${e.message}), trying sendReceipt`);
  }
  // fallback for Baileys versions where readMessages rejects status keys
  await sock.sendReceipt(STATUS_JID, viewKey.participant, [viewKey.id], 'read');
}

async function autoViewStatus(sock, statuses) {
  const bot = await safeBot();
  if (!bot.autoview && !bot.statusreact) {
    logger.debug('[status] ignored: AutoView and StatusReact are both OFF');
    return;
  }

  for (const status of statuses) {
    const key = status?.key;
    if (!key || key.remoteJid !== STATUS_JID) continue;
    if (key.fromMe) continue;
    if (!status.message || !hasStatusContent(status.message)) {
      logger.debug(`[status] skipped ${key.id}: no content (stub or deletion)`);
      continue;
    }

    // Baileys can emit the same status more than once
    if (seenStatuses.has(key.id)) continue;
    seenStatuses.add(key.id);
    if (seenStatuses.size > 500) seenStatuses.delete(seenStatuses.values().next().value);

    const posters = posterJids(key, status);
    if (!posters.length) {
      logger.warn(`[status] skipped ${key.id}: no sender id on the message`);
      continue;
    }
    const who = bare(posters[0]);
    const ts = toNum(status.messageTimestamp);
    const age = ts ? Date.now() / 1000 - ts : 0;
    logger.info(`[status] new status from ${who} (view:${!!bot.autoview} react:${!!bot.statusreact})`);

    // WhatsApp needs the poster in key.participant for status views and reactions
    const fullKey = { ...key, participant: key.participant || posters[0] };

    if (bot.autoview) {
      try {
        await viewStatus(sock, fullKey);
        logger.info(`👁️ Viewed status from ${who}`);
      } catch (e) {
        logger.warn(`AutoView failed for ${key.id}: ${e.message}`);
      }
    }

    if (bot.statusreact) {
      if (age > REACT_MAX_AGE_S) {
        logger.info(`[status] not reacting to ${who}: status is ${Math.round(age / 60)} min old`);
        continue;
      }
      try {
        await sleep(rand(1000, 3000)); // looks less bot-like
        // a fixed emoji only if the owner explicitly set one with .statusemoji, otherwise random
        const emoji = bot.statusEmoji || pickEmoji(bot);
        await sock.sendMessage(
          STATUS_JID,
          { react: { text: emoji, key: fullKey } },
          { statusJidList: uniq([...posters, ...myJids(sock)]) }
        );
        logger.info(`${emoji} Reacted to status from ${who}`);
      } catch (e) {
        logger.warn(`StatusReact failed for ${key.id}: ${e.message}`);
      }
    }
  }
}

/* ---------- ❤️ AUTO REACT TO COMMAND ---------- */
async function autoReactCommand(sock, msg) {
  attachAutomation(sock);
  if (!msg?.key || msg.key.remoteJid === STATUS_JID) return;
  const bot = await safeBot();
  if (!bot.autoreact) return;

  try {
    await sock.sendMessage(msg.key.remoteJid, { react: { text: pickEmoji(bot), key: msg.key } });
  } catch (e) {
    logger.warn(`AutoReact failed: ${e.message}`);
  }
}

/* ---------- 📖 AUTO READ ---------- */
async function autoRead(sock, msg) {
  attachAutomation(sock);
  const bot = await safeBot();
  if (!bot.autoread) return;
  if (msg.key.fromMe) return;                    // nothing to mark as read
  if (msg.key.remoteJid === STATUS_JID) return;  // statuses are handled by autoview
  try { await sock.readMessages([msg.key]); } catch {}
}

/* ---------- ⌨️ AUTO TYPING ---------- */
async function autoTyping(sock, from) {
  attachAutomation(sock);
  const bot = await safeBot();
  if (!bot.autotyping) return;
  try {
    await sock.sendPresenceUpdate('composing', from);
    setTimeout(() => Promise.resolve(sock.sendPresenceUpdate('paused', from)).catch(() => {}), 3000);
  } catch {}
}

/* ---------- 📞 AUTO REJECT CALLS ---------- */
const seenCalls = new Set();
async function autoRejectCall(sock, calls) {
  const bot = await safeBot();
  if (!bot.autorejectcall) return;

  for (const call of calls) {
    if (call.status !== 'offer') continue;
    if (seenCalls.has(call.id)) continue;
    seenCalls.add(call.id);
    if (seenCalls.size > 200) seenCalls.delete(seenCalls.values().next().value);
    try {
      await sock.rejectCall(call.id, call.from);
      logger.info(`📞 Rejected call from ${bare(call.from)}`);
    } catch (e) {
      logger.warn(`Reject call failed: ${e.message}`);
    }
  }
}

/* ---------- 🟢 ALWAYS ONLINE ---------- */
let onlineInterval = null;
let onlineSock = null;
let onlineStartedAt = 0;
const ONLINE_EVERY_MS = 25 * 1000; // re-announce presence every 25s

async function pingOnline(sock) {
  try {
    await sock.sendPresenceUpdate('available');
  } catch (e) {
    logger.debug(`Always-online ping failed: ${e.message}`); // e.g. socket reconnecting
  }
}

// Returns true if started, false if AlwaysOnline is disabled
async function startAlwaysOnline(sock) {
  const bot = await safeBot();
  if (!bot.alwaysonline) { stopAlwaysOnline(); return false; }
  // another caller just started it for this same connection: don't stack a second timer
  if (onlineInterval && onlineSock === sock && Date.now() - onlineStartedAt < 10000) return true;

  stopAlwaysOnline();                  // never stack intervals (also drops a stale sock after reconnect)
  onlineSock = sock;
  onlineStartedAt = Date.now();
  onlineInterval = setInterval(() => pingOnline(sock), ONLINE_EVERY_MS);
  await pingOnline(sock);
  logger.info('🟢 AlwaysOnline started');
  return true;
}

function stopAlwaysOnline(sock, goOffline = false) {
  if (onlineInterval) { clearInterval(onlineInterval); onlineInterval = null; }
  onlineSock = null;
  if (goOffline && sock) Promise.resolve(sock.sendPresenceUpdate('unavailable')).catch(() => {});
}

/* ---------- 🎵 AUTO BIO ---------- */
let bioInterval = null;
let bioSock = null;
let bioStartedAt = 0;
const BIO_INTERVAL_MS = 15 * 60 * 1000; // frequent profile edits can look automated; 15 min is gentler than 5
const BIO_QUOTES = [
  '⚡ KLAUS XMD — Powered by KLAUS TECH',
  '🇰🇪 Made in Kenya with ❤️',
  '🤖 94+ Commands · Fast · Reliable',
  '🚀 Deploy anywhere · Anytime',
  '🛡️ Antilink · Antispam · Autoview',
  '✨ KLAUS XMD © Warrior Felix'
];

async function updateBio(sock) {
  const q = BIO_QUOTES[Math.floor(Math.random() * BIO_QUOTES.length)];
  try {
    await sock.updateProfileStatus(q);
    logger.info(`📝 Bio updated: ${q}`);
  } catch (e) {
    logger.warn(`Bio update failed: ${e.message}`);
  }
}

// Returns true if started, false if AutoBio is disabled
async function startAutoBio(sock) {
  const bot = await safeBot();
  if (!bot.autobio) { stopAutoBio(); return false; }
  if (bioInterval && bioSock === sock && Date.now() - bioStartedAt < 10000) return true; // just started by another caller

  stopAutoBio();
  bioSock = sock;
  bioStartedAt = Date.now();
  bioInterval = setInterval(() => updateBio(sock), BIO_INTERVAL_MS);
  await updateBio(sock);
  logger.info(`🎵 AutoBio started (${BIO_INTERVAL_MS / 60000} min interval)`);
  return true;
}

function stopAutoBio() {
  if (bioInterval) { clearInterval(bioInterval); bioInterval = null; }
  bioSock = null;
}

/* ---------- 🔌 SELF-WIRING ---------- */
const attachedSocks = new WeakSet();

const startTimers = (sock) => Promise.allSettled([startAutoBio(sock), startAlwaysOnline(sock)]);

// Hooks into one connection: listens for statuses and calls, and starts the AutoBio / AlwaysOnline timers
// whenever that connection opens. Safe to call many times; every message handler below also calls it, so
// a brand new socket after a reconnect gets wired up by the first message it receives.
function attachAutomation(sock) {
  if (!sock?.ev?.on || attachedSocks.has(sock)) return false;
  attachedSocks.add(sock);

  sock.ev.on('messages.upsert', ({ messages }) => {
    const statuses = (messages || []).filter((m) => m?.key?.remoteJid === STATUS_JID);
    if (statuses.length) {
      autoViewStatus(sock, statuses).catch((e) => logger.warn(`[status] handler error: ${e.message}`));
    }
  });
  sock.ev.on('call', (calls) => {
    autoRejectCall(sock, calls).catch((e) => logger.warn(`[call] handler error: ${e.message}`));
  });
  sock.ev.on('connection.update', ({ connection } = {}) => {
    if (connection === 'open') startTimers(sock);
  });
  if (sock.user) startTimers(sock); // already connected when we attached

  logger.info('[automation] listeners attached');
  return true;
}

const isAttached = (sock) => attachedSocks.has(sock);

// Call this right after makeWASocket(). attachAutomation already does the wiring, so calling it twice is harmless.
async function initAutomation(sock) {
  attachAutomation(sock);
  await startTimers(sock);
}

// Settings as the automation really uses them (includes the always-on override)
const getEffectiveSettings = () => safeBot();

/* ---------- 🛡️ AUTO BLOCK SPAMMERS ---------- */
const blockCache = new Map();
const WINDOW_MS = 10000;
const MAX_MSGS = 15;

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of blockCache) if (now - v.firstAt > WINDOW_MS) blockCache.delete(k);
}, 60 * 1000).unref();

async function autoBlockCheck(sock, sender, isOwner = false) {
  attachAutomation(sock);
  if (isOwner || !sender || sender.endsWith('@g.us')) return;
  const bot = await safeBot();
  if (!bot.autoblock) return;

  const now = Date.now();
  const entry = blockCache.get(sender) || { count: 0, firstAt: now };
  if (now - entry.firstAt > WINDOW_MS) { entry.count = 0; entry.firstAt = now; }
  entry.count++;
  blockCache.set(sender, entry);

  if (entry.count > MAX_MSGS) {
    try {
      await sock.updateBlockStatus(sender, 'block');
      logger.warn(`🛡️ Auto-blocked spammer: ${sender}`);
    } catch (e) {
      logger.warn(`Auto-block failed: ${e.message}`);
    } finally {
      blockCache.delete(sender);
    }
  }
}

module.exports = {
  autoViewStatus, autoReactCommand, autoRead, autoTyping,
  autoRejectCall, startAutoBio, stopAutoBio,
  startAlwaysOnline, stopAlwaysOnline, initAutomation, attachAutomation, isAttached,
  autoBlockCheck, getEffectiveSettings, FORCE_ALWAYS_ON, ALWAYS_ON_KEYS
};
