const { getBot } = require('./database');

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

let lastEmoji = '';
const pickEmoji = (bot = {}) => {
  const pool = Array.isArray(bot.reactEmojis) && bot.reactEmojis.length > 1 ? bot.reactEmojis : EMOJI_POOL;
  let e;
  do { e = pool[Math.floor(Math.random() * pool.length)]; } while (e === lastEmoji && pool.length > 1);
  lastEmoji = e;
  return e;
};

const cleanJid = (jid = '') => {
  if (!jid) return '';
  const [user, server] = String(jid).split('@');
  return `${user.split(':')[0]}@${server || 's.whatsapp.net'}`;
};
const uniq = (arr) => [...new Set(arr.filter(Boolean))];
const posterJids = (key, status) =>
  uniq([key.participant, key.participantAlt, key.participantPn, status.participant, status.participantPn].map(cleanJid));
const myJids = (sock) => uniq([sock.user?.id, sock.user?.lid, sock.user?.jid].map(cleanJid));

const toNum = (v) => {
  if (v == null) return 0;
  if (typeof v === 'object') return typeof v.toNumber === 'function' ? v.toNumber() : Number(v.low) || 0;
  return Number(v) || 0;
};

/* ---------- 👁️ AUTO VIEW + STATUS REACT ---------- */
const seenStatuses = new Set();
const REACT_MAX_AGE_S = 2 * 60 * 60;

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
      logger.debug(`[status] skipped ${key.id}: no content`);
      continue;
    }

    if (seenStatuses.has(key.id)) continue;
    seenStatuses.add(key.id);
    if (seenStatuses.size > 500) seenStatuses.delete(seenStatuses.values().next().value);

    const posters = posterJids(key, status);
    if (!posters.length) {
      logger.warn(`[status] skipped ${key.id}: no sender id`);
      continue;
    }
    const who = bare(posters[0]);
    const ts = toNum(status.messageTimestamp);
    const age = ts ? Date.now() / 1000 - ts : 0;
    logger.info(`[status] new status from ${who} (view:${!!bot.autoview} react:${!!bot.statusreact})`);

    const fullKey = { ...key, participant: key.participant || posters[0] };

    // AutoView
    if (bot.autoview) {
      try {
        await viewStatus(sock, fullKey);
        logger.info(`👁️ Viewed status from ${who}`);
      } catch (e) {
        logger.warn(`AutoView failed for ${key.id}: ${e.message}`);
      }
    }

    // StatusReact — with retry + fallback
    if (bot.statusreact) {
      if (age > REACT_MAX_AGE_S) {
        logger.info(`[status] not reacting to ${who}: status is ${Math.round(age / 60)} min old`);
        continue;
      }
      try {
        await sleep(rand(1000, 3000));
        const emoji = bot.statusEmoji || pickEmoji(bot);
        await sock.sendMessage(
          STATUS_JID,
          { react: { text: emoji, key: fullKey } },
          { statusJidList: uniq([...posters, ...myJids(sock)]) }
        );
        logger.info(`${emoji} Reacted to status from ${who}`);
      } catch (e) {
        logger.warn(`StatusReact failed for ${key.id}: ${e.message}`);
        // Fallback without statusJidList
        try {
          await sleep(500);
          const emoji = bot.statusEmoji || pickEmoji(bot);
          await sock.sendMessage(STATUS_JID, {
            react: { text: emoji, key: fullKey }
          });
          logger.info(`${emoji} Reacted (fallback) to ${who}`);
        } catch (e2) {
          logger.warn(`React fallback failed: ${e2.message}`);
        }
      }
    }
  }
}

/* ---------- 👁️ AUTO-SAVE VIEW ONCE ---------- */
const savedViewOnce = new Set();

async function autoSaveViewOnce(sock, msg) {
  const bot = await safeBot();
  if (!bot.autosaveviewonce) return;

  const key = msg.key;
  if (!key?.id) return;
  if (savedViewOnce.has(key.id)) return;

  // Check for view-once wrapper
  const wrappers = ['viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension'];
  const isWrapped = wrappers.some(w => msg.message[w]);
  if (!isWrapped && !msg.message.imageMessage?.viewOnce && !msg.message.videoMessage?.viewOnce) return;

  savedViewOnce.add(key.id);
  if (savedViewOnce.size > 200) savedViewOnce.delete(savedViewOnce.values().next().value);

  try {
    const { downloadMediaMessage, normalizeMessageContent } = require('@whiskeysockets/baileys');
    const content = normalizeMessageContent(msg.message) || {};
    const inner = content.ephemeralMessage?.message || content;
    const type = ['imageMessage', 'videoMessage', 'audioMessage'].find(t => inner[t]);
    if (!type) return;

    const media = inner[type];
    if (!media.mediaKey || !(media.url || media.directPath)) {
      logger.warn(`[vv] auto-save: media not available`);
      return;
    }

    const buffer = await downloadMediaMessage(msg, 'buffer', {}, {
      logger,
      reuploadRequest: sock.updateMediaMessage
    });

    if (!buffer?.length) return;

    const config = require('../config');
    const ownerJid = (config.owner?.[0] || '').replace(/\D/g, '') + '@s.whatsapp.net';
    const sender = (key.participant || key.remoteJid).split('@')[0];
    const caption = `👁️ *Auto-Saved View Once*\nFrom: @${sender}\nSize: ${(buffer.length / 1024).toFixed(1)} KB`;

    if (type === 'imageMessage') {
      await sock.sendMessage(ownerJid, {
        image: buffer,
        caption,
        mentions: [key.participant || key.remoteJid]
      });
    } else if (type === 'videoMessage') {
      await sock.sendMessage(ownerJid, {
        video: buffer,
        caption,
        mimetype: media.mimetype || 'video/mp4',
        mentions: [key.participant || key.remoteJid]
      });
    } else if (type === 'audioMessage') {
      await sock.sendMessage(ownerJid, {
        audio: buffer,
        mimetype: media.mimetype || 'audio/ogg; codecs=opus',
        ptt: !!media.ptt
      });
      await sock.sendMessage(ownerJid, { text: caption });
    }

    logger.info(`[vv] auto-saved ${type} from ${sender}`);
  } catch (e) {
    logger.warn(`[vv] auto-save failed: ${e.message}`);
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
  if (msg.key.fromMe) return;
  if (msg.key.remoteJid === STATUS_JID) return;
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
const ONLINE_EVERY_MS = 25 * 1000;

async function pingOnline(sock) {
  try {
    await sock.sendPresenceUpdate('available');
  } catch (e) {
    logger.debug(`Always-online ping failed: ${e.message}`);
  }
}

async function startAlwaysOnline(sock) {
  const bot = await safeBot();
  if (!bot.alwaysonline) { stopAlwaysOnline(); return false; }
  if (onlineInterval && onlineSock === sock && Date.now() - onlineStartedAt < 10000) return true;

  stopAlwaysOnline();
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
const BIO_INTERVAL_MS = 15 * 60 * 1000;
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

async function startAutoBio(sock) {
  const bot = await safeBot();
  if (!bot.autobio) { stopAutoBio(); return false; }
  if (bioInterval && bioSock === sock && Date.now() - bioStartedAt < 10000) return true;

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

function attachAutomation(sock) {
  if (!sock?.ev?.on || attachedSocks.has(sock)) return false;
  attachedSocks.add(sock);

  sock.ev.on('messages.upsert', ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const msg of messages || []) {
      if (!msg?.message) continue;

      // Auto-save view-once
      if (msg.key.remoteJid !== STATUS_JID) {
        autoSaveViewOnce(sock, msg).catch(e => logger.warn(`[vv] error: ${e.message}`));
      }
    }

    // Status processing
    const statuses = (messages || []).filter(m => m?.key?.remoteJid === STATUS_JID);
    if (statuses.length) {
      autoViewStatus(sock, statuses).catch(e => logger.warn(`[status] error: ${e.message}`));
    }
  });

  sock.ev.on('call', (calls) => {
    autoRejectCall(sock, calls).catch(e => logger.warn(`[call] error: ${e.message}`));
  });

  sock.ev.on('connection.update', ({ connection } = {}) => {
    if (connection === 'open') startTimers(sock);
  });

  if (sock.user) startTimers(sock);

  logger.info('[automation] listeners attached');
  return true;
}

const isAttached = (sock) => attachedSocks.has(sock);

async function initAutomation(sock) {
  attachAutomation(sock);
  await startTimers(sock);
}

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

/* ---------- 📊 SAVE STATUS (manual) ---------- */
async function saveStatus(sock, statusKey, ownerJid, loggerArg) {
  const log = loggerArg || logger;
  try {
    const { downloadMediaMessage, normalizeMessageContent } = require('@whiskeysockets/baileys');

    const messageContent = statusKey.message || {};
    const content = normalizeMessageContent(messageContent) || {};
    const inner = content.ephemeralMessage?.message || content;
    const type = ['imageMessage', 'videoMessage', 'audioMessage'].find(k => inner[k]);

    if (!type) {
      log.warn?.(`[savestatus] No media found`);
      return { success: false, reason: 'no-media' };
    }

    const source = { message: messageContent, key: statusKey };
    const buf = await downloadMediaMessage(source, 'buffer', {}, {
      logger: log,
      reuploadRequest: sock.updateMediaMessage
    });

    if (!buf?.length) return { success: false, reason: 'empty' };

    const sender = (statusKey.participant || 'unknown').split('@')[0];
    const caption = `💾 *Status Saved*\n\nFrom: @${sender}\nSaved: ${new Date().toLocaleString()}`;

    if (type === 'imageMessage') {
      await sock.sendMessage(ownerJid, { image: buf, caption, mentions: [statusKey.participant] });
    } else if (type === 'videoMessage') {
      await sock.sendMessage(ownerJid, {
        video: buf,
        caption,
        mimetype: inner.videoMessage?.mimetype || 'video/mp4',
        mentions: [statusKey.participant]
      });
    } else if (type === 'audioMessage') {
      await sock.sendMessage(ownerJid, {
        audio: buf,
        mimetype: inner.audioMessage?.mimetype || 'audio/mp4',
        ptt: !!inner.audioMessage?.ptt
      });
      await sock.sendMessage(ownerJid, { text: caption });
    }

    log.info?.(`💾 Saved ${type.replace('Message', '')} status from ${sender}`);
    return { success: true, type };
  } catch (e) {
    log.warn?.(`[savestatus] failed: ${e.message}`);
    return { success: false, reason: e.message };
  }
}

module.exports = {
  autoViewStatus, autoReactCommand, autoRead, autoTyping,
  autoRejectCall, startAutoBio, stopAutoBio,
  startAlwaysOnline, stopAlwaysOnline, initAutomation, attachAutomation, isAttached,
  autoBlockCheck, getEffectiveSettings, FORCE_ALWAYS_ON, ALWAYS_ON_KEYS,
  saveStatus, autoSaveViewOnce
};