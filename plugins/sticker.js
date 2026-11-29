/**
 * KLAUS XMD: stickers
 *   .sticker [pack|author] [crop]   image / video / gif  ->  sticker (with your pack name)
 *   .take [pack|author]             re-name a sticker someone else sent (no text = your WhatsApp name)
 *   .toimg                          sticker -> image
 *   .tovid                          animated sticker -> video
 *
 * Needs:  npm i sharp node-webpmux   (+ ffmpeg on the host, or: npm i ffmpeg-static)
 */

const { downloadMediaMessage, normalizeMessageContent } = require('@whiskeysockets/baileys');
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const logger = require('../lib/logger');

let sharp = null;   try { sharp = require('sharp'); } catch {}
let webpmux = null; try { webpmux = require('node-webpmux'); } catch {}
const FFMPEG = (() => { try { return require('ffmpeg-static') || 'ffmpeg'; } catch { return 'ffmpeg'; } })();

const DEFAULT_PACK = 'KLAUS XMD';
const DEFAULT_AUTHOR = 'Warrior Felix';
const MAX_VIDEO_SECONDS = 6;       // longer clips are trimmed
const TARGET_BYTES = 500 * 1024;   // WhatsApp is happiest with animated stickers under ~500 KB
const HARD_LIMIT_BYTES = 1024 * 1024;

/* ═══════════════ finding and downloading the media ═══════════════ */
function inspect(msg) {
  const content = normalizeMessageContent(msg.message) || {};
  const ctx = Object.values(content).find((v) => v?.contextInfo)?.contextInfo;
  const rawQuoted = ctx?.quotedMessage;
  const quoted = rawQuoted ? normalizeMessageContent(rawQuoted) : null;
  return { content, ctx, quoted };
}

async function download(sock, msg, quotedMsg, ctx) {
  const source = quotedMsg
    ? { message: quotedMsg, key: { remoteJid: msg.key.remoteJid, id: ctx?.stanzaId, participant: ctx?.participant, fromMe: false } }
    : msg;
  const buf = await downloadMediaMessage(source, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
  if (!buf?.length) throw new Error('empty media, the file may have expired');
  return buf;
}

/* ═══════════════ sticker name (EXIF) ═══════════════ */
// WhatsApp reads the pack name and author from an EXIF block inside the .webp file.
// Baileys' sendMessage has no packname/author options, which is why your stickers had no name.
function buildExif(pack, author) {
  const json = {
    'sticker-pack-id': `klaus-${Date.now().toString(36)}`,
    'sticker-pack-name': pack,
    'sticker-pack-publisher': author,
    emojis: ['😀']
  };
  const header = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57,
    0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00
  ]);
  const body = Buffer.from(JSON.stringify(json), 'utf8');
  const exif = Buffer.concat([header, body]);
  exif.writeUIntLE(body.length, 14, 4);
  return exif;
}

async function addExif(webp, pack, author) {
  if (!webpmux) {
    logger.warn('[sticker] node-webpmux is not installed, sticker will have no pack name (npm i node-webpmux)');
    return { buf: webp, named: false };
  }
  const img = new webpmux.Image();
  await img.load(webp);
  img.exif = buildExif(pack, author);
  return { buf: await img.save(null), named: true };
}

/* ═══════════════ conversions ═══════════════ */
function ffmpeg(args, timeout = 90000) {
  return new Promise((resolve, reject) => {
    execFile(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { timeout, maxBuffer: 10 * 1024 * 1024 }, (err, _o, stderr) => {
      if (err) {
        const tail = String(stderr || err.message).trim().split('\n').slice(-2).join(' ').slice(0, 200);
        return reject(new Error(err.code === 'ENOENT' ? 'ffmpeg is not installed on this host (npm i ffmpeg-static)' : `ffmpeg: ${tail}`));
      }
      resolve();
    });
  });
}

async function withTmp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'klaus-stk-'));
  try { return await fn(dir); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// Image -> 512x512 webp (transparent padding, or cropped to fill with `crop`)
async function imageToWebp(buf, crop) {
  if (!sharp) throw new Error('sharp is not installed (npm i sharp)');
  return sharp(buf)
    .rotate() // respect phone orientation
    .resize(512, 512, { fit: crop ? 'cover' : 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .webp({ quality: 80 })
    .toBuffer();
}

// Video / gif -> animated 512x512 webp, retried at lower quality until it is small enough
async function videoToWebp(buf, crop) {
  const fit = crop
    ? 'scale=512:512:force_original_aspect_ratio=increase,crop=512:512'
    : 'scale=512:512:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000';

  const attempts = [
    { q: 50, fps: 15, t: MAX_VIDEO_SECONDS },
    { q: 35, fps: 12, t: MAX_VIDEO_SECONDS },
    { q: 25, fps: 10, t: 5 },
    { q: 15, fps: 8, t: 4 }
  ];

  return withTmp(async (dir) => {
    const input = path.join(dir, 'in.mp4');
    fs.writeFileSync(input, buf);

    let best = null;
    for (const a of attempts) {
      const out = path.join(dir, `out-${a.q}.webp`);
      await ffmpeg([
        '-i', input, '-t', String(a.t),
        '-vf', `${fit},fps=${a.fps}`,
        '-c:v', 'libwebp', '-lossless', '0', '-q:v', String(a.q), '-compression_level', '4',
        '-loop', '0', '-an', out
      ]);
      const webp = fs.readFileSync(out);
      if (!best || webp.length < best.length) best = webp;
      if (webp.length <= TARGET_BYTES) break;
    }
    if (best.length > HARD_LIMIT_BYTES) throw new Error('that video is too detailed to make a sticker, try a shorter or simpler clip');
    return best;
  });
}

// Sticker (webp) -> png
async function stickerToPng(buf) {
  if (!sharp) throw new Error('sharp is not installed (npm i sharp)');
  return sharp(buf).png().toBuffer(); // first frame for animated stickers
}

// Animated sticker -> mp4 (webp -> gif with sharp, gif -> mp4 with ffmpeg)
async function stickerToMp4(buf) {
  if (!sharp) throw new Error('sharp is not installed (npm i sharp)');
  const gif = await sharp(buf, { animated: true }).gif().toBuffer();
  return withTmp(async (dir) => {
    const input = path.join(dir, 'in.gif');
    const out = path.join(dir, 'out.mp4');
    fs.writeFileSync(input, gif);
    const vf = 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p';
    try {
      await ffmpeg(['-i', input, '-vf', vf, '-c:v', 'libx264', '-movflags', '+faststart', '-an', out]);
    } catch (e) {
      if (/ffmpeg is not installed/.test(e.message)) throw e;
      await ffmpeg(['-i', input, '-vf', vf, '-c:v', 'mpeg4', '-movflags', '+faststart', '-an', out]); // no libx264 on this build
    }
    return fs.readFileSync(out);
  });
}

/* ═══════════════ helpers for commands ═══════════════ */
// ".sticker MyPack|Me crop"  ->  { pack, author, crop }
function parseOptions(text, config) {
  let t = String(text || '').trim();
  const crop = /(^|\s)crop(\s|$)/i.test(t);
  t = t.replace(/(^|\s)crop(\s|$)/i, ' ').trim();
  const [p, a] = t.split('|').map((x) => x.trim());
  return {
    crop,
    pack: p || config?.packname || DEFAULT_PACK,
    author: (t.includes('|') ? a : '') || config?.stickerAuthor || config?.ownerName || DEFAULT_AUTHOR
  };
}

module.exports = [
  /* ═══ .sticker ═══ */
  {
    command: 'sticker',
    aliases: ['s', 'stiker'],
    description: 'Image/Video/GIF → Sticker (.sticker Pack|Author, add "crop" to fill the square)',
    category: 'sticker',
    async run({ sock, msg, from, reply, text, config }) {
      const { content, ctx, quoted } = inspect(msg);
      const target = quoted?.imageMessage || quoted?.videoMessage ? quoted : content;
      const media = target.imageMessage || target.videoMessage;
      if (!media) return reply('📸 Reply to an image, video or GIF with *.sticker*, or send one with *.sticker* as the caption.');

      const isVideo = !!target.videoMessage;
      if (isVideo && Number(media.seconds) > 30) return reply('❌ That video is too long. Send one under 30 seconds (only the first 6 seconds are used).');
      if (Number(media.fileLength) > 25 * 1024 * 1024) return reply('❌ That file is too big. Send one under 25 MB.');
      const { pack, author, crop } = parseOptions(text, config);

      try {
        const buf = await download(sock, msg, target === quoted ? quoted : null, ctx);
        const webp = isVideo ? await videoToWebp(buf, crop) : await imageToWebp(buf, crop);
        const { buf: sticker, named } = await addExif(webp, pack, author);
        await sock.sendMessage(from, { sticker }, { quoted: msg });
        if (!named) await reply('ℹ️ Sticker sent without a pack name (the host is missing node-webpmux).');
      } catch (e) {
        logger.error(`[sticker] ${e.message}`);
        reply(`❌ Sticker failed: ${e.message}`);
      }
    }
  },

  /* ═══ .take: put your pack name on someone else's sticker ═══ */
  {
    command: 'take',
    aliases: ['steal', 'wm'],
    description: 'Take a sticker: .take (your name) or .take Pack|Author',
    category: 'sticker',
    async run({ sock, msg, from, reply, text, config }) {
      const { ctx, quoted } = inspect(msg);
      if (!quoted?.stickerMessage) return reply('🏷️ Reply to a sticker with *.take* (uses your name) or *.take Pack|Author*');

      // No text given -> stamp the sticker with the sender's own WhatsApp name
      let { pack, author } = parseOptions(text, config);
      if (!String(text || '').trim() && msg.pushName) { pack = msg.pushName; author = msg.pushName; }

      try {
        const buf = await download(sock, msg, quoted, ctx);
        const { buf: sticker } = await addExif(buf, pack, author);
        await sock.sendMessage(from, { sticker }, { quoted: msg });
      } catch (e) {
        logger.error(`[take] ${e.message}`);
        reply(`❌ Failed: ${e.message}`);
      }
    }
  },

  /* ═══ .toimg ═══ */
  {
    command: 'toimg',
    aliases: ['tophoto'],
    description: 'Sticker → Image',
    category: 'sticker',
    async run({ sock, msg, from, reply }) {
      const { ctx, quoted } = inspect(msg);
      if (!quoted?.stickerMessage) return reply('🖼️ Reply to a sticker.');

      try {
        const buf = await download(sock, msg, quoted, ctx);
        const image = await stickerToPng(buf);
        await sock.sendMessage(from, { image, caption: '✅ KLAUS XMD' }, { quoted: msg });
        if (quoted.stickerMessage.isAnimated) await reply('ℹ️ That sticker is animated, so this is its first frame. Use *.tovid* for the full animation.');
      } catch (e) {
        logger.error(`[toimg] ${e.message}`);
        reply(`❌ Failed: ${e.message}`);
      }
    }
  },

  /* ═══ .tovid ═══ */
  {
    command: 'tovid',
    aliases: ['stk2vid', 'togif'],
    description: 'Animated sticker → Video',
    category: 'sticker',
    async run({ sock, msg, from, reply }) {
      const { ctx, quoted } = inspect(msg);
      if (!quoted?.stickerMessage) return reply('🎬 Reply to an animated sticker.');
      if (quoted.stickerMessage.isAnimated === false) return reply('ℹ️ That sticker is not animated. Use *.toimg* instead.');

      try {
        const buf = await download(sock, msg, quoted, ctx);
        const video = await stickerToMp4(buf);
        await sock.sendMessage(from, { video, caption: '🎬 KLAUS XMD', gifPlayback: true, mimetype: 'video/mp4' }, { quoted: msg });
      } catch (e) {
        logger.error(`[tovid] ${e.message}`);
        reply(`❌ Failed: ${e.message}`);
      }
    }
  }
];

module.exports.__internals = { imageToWebp, videoToWebp, addExif, buildExif, stickerToPng, stickerToMp4, parseOptions };
