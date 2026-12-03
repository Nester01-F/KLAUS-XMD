const { downloadMediaMessage } = require('@whiskeysockets/baileys');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { getBot } = require('./database');
const logger = require('./logger');

const STATUS_JID = 'status@broadcast';
const STATUS_DIR = process.env.STATUS_DIR || path.join(__dirname, '../status');
const MAX_FILES = 200;   // keep the newest 200, delete older ones
const MAX_FILE_MB = 64;  // skip anything bigger than this

let dirOk = true;
try { fs.mkdirSync(STATUS_DIR, { recursive: true }); }
catch (e) { dirOk = false; logger.warn(`Status folder unavailable (${e.message}). Saving is disabled.`); }

const digits = (x) => String(x || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '');

// quiet logger for Baileys' media download so it doesn't flood bot.log
const silent = { level: 'silent', trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {}, child() { return silent; } };

const TYPES = {
  imageMessage: { ext: 'jpg', kind: 'image' },
  videoMessage: { ext: 'mp4', kind: 'video' },
  audioMessage: { ext: 'ogg', kind: 'audio' }
};

// statuses can arrive wrapped (ephemeral / view-once); get the real content
function unwrap(message) {
  let m = message || {};
  for (let i = 0; i < 4; i++) {
    const inner = m.ephemeralMessage?.message || m.viewOnceMessage?.message ||
      m.viewOnceMessageV2?.message || m.viewOnceMessageV2Extension?.message ||
      m.documentWithCaptionMessage?.message;
    if (!inner) break;
    m = inner;
  }
  return m;
}

const toNum = (v) => {
  if (v == null) return 0;
  if (typeof v === 'object') return typeof v.toNumber === 'function' ? v.toNumber() : Number(v.low) || 0;
  return Number(v) || 0;
};

// phone number of the poster (prefers the phone JID over a LID)
function posterNumber(msg) {
  const key = msg.key || {};
  const candidates = [key.participantPn, key.participantAlt, msg.participantPn, key.participant, msg.participant].filter(Boolean);
  const phone = candidates.find((j) => String(j).endsWith('@s.whatsapp.net')) || candidates[0];
  return digits(phone) || 'unknown';
}

function ownerJid(sock) {
  let cfg = {};
  try { cfg = require('../config'); } catch { /* no config file */ }
  const owner = [].concat(cfg.owner || [], String(process.env.OWNER_NUMBER || '').split(','))
    .map(digits).filter(Boolean)[0];
  const num = owner || digits(sock.user?.id); // fall back to the bot's own chat
  return num ? `${num}@s.whatsapp.net` : null;
}

async function prune() {
  const files = await listSavedStatuses();
  const extra = files.slice(MAX_FILES);
  for (const f of extra) await fsp.unlink(f.path).catch(() => {});
}

const seen = new Set();

// bot is optional: pass the settings you already loaded to avoid a second database read
async function saveStatus(sock, msg, bot) {
  try {
    if (!bot) bot = (await Promise.resolve(getBot())) || {};
    if (!bot.autosavestatus) return false;

    const key = msg?.key;
    if (!key || key.fromMe) return false;
    if (key.remoteJid && key.remoteJid !== STATUS_JID) return false;

    const content = unwrap(msg.message);
    const type = Object.keys(TYPES).find((t) => content[t]);
    if (!type) return false; // text statuses etc. are ignored

    if (key.id) {
      if (seen.has(key.id)) return false; // Baileys can emit the same status twice
      seen.add(key.id);
      if (seen.size > 500) seen.delete(seen.values().next().value);
    }
    if (!dirOk) return false;

    const info = TYPES[type];
    const media = content[type];
    const declared = toNum(media.fileLength);
    if (declared > MAX_FILE_MB * 1024 * 1024) {
      logger.info(`[savestatus] skipped ${key.id}: ${(declared / 1048576).toFixed(1)} MB is over the ${MAX_FILE_MB} MB limit`);
      return false;
    }

    const sender = posterNumber(msg);
    const filename = `${sender}_${Date.now()}_${String(key.id || '').slice(-6)}.${info.ext}`;
    const filepath = path.join(STATUS_DIR, filename);

    const buf = await downloadMediaMessage(
      msg, 'buffer', {},
      { logger: silent, reuploadRequest: sock.updateMediaMessage }
    );
    await fsp.writeFile(filepath, buf);
    logger.info(`💾 Status saved: ${filename} (${(buf.length / 1024).toFixed(1)} KB)`);
    prune().catch(() => {});

    const to = ownerJid(sock);
    if (to) {
      const name = msg.pushName ? ` (${msg.pushName})` : '';
      const orig = media.caption ? `\n\n${String(media.caption).slice(0, 500)}` : '';
      const caption = `💾 Status from *+${sender}*${name} saved to bot${orig}`;
      const payload =
        info.kind === 'video' ? { video: buf, caption }
        : info.kind === 'image' ? { image: buf, caption }
        : { audio: buf, mimetype: media.mimetype || 'audio/ogg; codecs=opus', ptt: !!media.ptt };
      try {
        await sock.sendMessage(to, payload);
        if (info.kind === 'audio') await sock.sendMessage(to, { text: caption });
      } catch (e) {
        logger.warn(`Could not send saved status to owner: ${e.message}`);
      }
    }
    return true;
  } catch (e) {
    logger.warn(`Status save failed: ${e.message}`);
    return false;
  }
}

async function listSavedStatuses() {
  if (!dirOk) return [];
  const names = await fsp.readdir(STATUS_DIR).catch(() => []);
  const items = [];
  for (const name of names) {
    const p = path.join(STATUS_DIR, name);
    try {
      const st = await fsp.stat(p);
      if (st.isFile()) items.push({ name, size: st.size, path: p, mtime: st.mtimeMs });
    } catch { /* file vanished */ }
  }
  return items.sort((a, b) => b.mtime - a.mtime); // newest first
}

async function clearStatuses() {
  const files = await listSavedStatuses();
  let removed = 0;
  for (const f of files) {
    try { await fsp.unlink(f.path); removed++; } catch { /* ignore */ }
  }
  return removed;
}

module.exports = { saveStatus, listSavedStatuses, clearStatuses, STATUS_DIR };
