"use strict";

// sticker.js - sticker toolkit
//
// Commands: sticker (s), take (wm), toimg, tovid (tomp4), togif, round (circle),
//           crop, addaudio, ss (native WhatsApp SOUND sticker)
//
// Dependencies (install once):
//   npm install ffmpeg-static node-webpmux sharp
//   - ffmpeg-static : bundled ffmpeg (Render has none)
//   - node-webpmux  : writes pack name / author into stickers (.take, .sticker)
//   - sharp         : reads ANIMATED stickers (needed for tovid/togif/round on
//                     animated stickers, and toimg on animated stickers).
//                     Everything else works without it.
//
// FIX NOTE: this file now exports an ARRAY of plugin objects
// ({ command, aliases, category, run }) because that is the only shape
// index.js's loadPlugins() registers. The old { commands: {...} } export was
// silently skipped, so none of these commands existed.

const C = require("../config");
const { downloadContentFromMessage } = require("@whiskeysockets/baileys");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");
const { promisify } = require("util");

let FFMPEG = "ffmpeg";
try { FFMPEG = require("ffmpeg-static") || "ffmpeg"; } catch (_) {}

let sharp = null;
try { sharp = require("sharp"); } catch (_) {}

const run = promisify(execFile);

const BOT_NAME = C.botName || C.BOT_NAME || "Bot";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function unwrap(msg) {
  let q = msg;
  for (let i = 0; i < 6 && q && typeof q === "object"; i++) {
    const inner =
      q.ephemeralMessage?.message ||
      q.viewOnceMessageV2?.message ||
      q.viewOnceMessageV2Extension?.message ||
      q.viewOnceMessage?.message ||
      q.documentWithCaptionMessage?.message ||
      q.associatedChildMessage?.message;
    if (!inner) break;
    q = inner;
  }
  return q;
}

async function download(media, kind) {
  const stream = await downloadContentFromMessage(media, kind);
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

// Find the image / video / sticker the command refers to:
// attached to the command message itself, or the message being replied to.
function getSource(m) {
  const pick = (x) =>
    x?.imageMessage ? ["image", x.imageMessage]
    : x?.videoMessage ? ["video", x.videoMessage]
    : x?.stickerMessage ? ["sticker", x.stickerMessage]
    : null;

  const msg = unwrap(m.message) || {};
  const own = pick(msg);
  if (own) return own;

  const ci =
    msg.extendedTextMessage?.contextInfo ||
    msg.imageMessage?.contextInfo ||
    msg.videoMessage?.contextInfo ||
    msg.stickerMessage?.contextInfo;
  return pick(unwrap(ci?.quotedMessage));
}

// Download the source and normalise it to something ffmpeg can read.
async function load(src) {
  const [type, media] = src;
  const buf = await download(media, type);

  if (type === "image") return { buf, animated: false, ext: "jpg" };
  if (type === "video") return { buf, animated: true, ext: "mp4" };

  // sticker
  if (media.isAnimated) {
    if (!sharp) throw new Error("Animated stickers need sharp. Run: npm install sharp");
    const gif = await sharp(buf, { animated: true }).gif().toBuffer();
    return { buf: gif, animated: true, ext: "gif" };
  }
  return { buf, animated: false, ext: "webp" };
}

// Run ffmpeg on a buffer, return the output buffer.
async function ff(inBuf, inExt, outExt, makeArgs) {
  const id = `${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
  const inP = path.join(os.tmpdir(), `stk_${id}.${inExt}`);
  const outP = path.join(os.tmpdir(), `stk_${id}_out.${outExt}`);
  try {
    await fs.promises.writeFile(inP, inBuf);
    await run(FFMPEG, makeArgs(inP, outP), { timeout: 120_000, maxBuffer: 20 * 1024 * 1024 });
    return await fs.promises.readFile(outP);
  } finally {
    fs.promises.unlink(inP).catch(() => {});
    fs.promises.unlink(outP).catch(() => {});
  }
}

// Short readable error text (ffmpeg errors are huge)
function errText(e) {
  let t = e.stderr ? String(e.stderr).trim().split("\n").slice(-2).join(" ") : String(e.message || e);
  t = t.replace(/\s+/g, " ").slice(0, 200);
  if (/ENOENT/.test(String(e.message))) t += " (ffmpeg not found: npm install ffmpeg-static)";
  return t;
}

// ---------------------------------------------------------------------------
// Sticker metadata (pack name / author) via EXIF
// ---------------------------------------------------------------------------
function buildExif(pack, author) {
  const json = {
    "sticker-pack-id": crypto.randomBytes(16).toString("hex"),
    "sticker-pack-name": pack,
    "sticker-pack-publisher": author,
    emojis: ["😀"],
  };
  const head = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57,
    0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00,
  ]);
  const body = Buffer.from(JSON.stringify(json), "utf8");
  const exif = Buffer.concat([head, body]);
  exif.writeUIntLE(body.length, 14, 4);
  return exif;
}

let warnedWebpmux = false;
async function withExif(webp, pack, author) {
  try {
    const WebP = require("node-webpmux");
    const img = new WebP.Image();
    await img.load(webp);
    img.exif = buildExif(pack, author);
    return await img.save(null);
  } catch (e) {
    // node-webpmux missing or failed: send without metadata, but say so in the console
    if (!warnedWebpmux) {
      warnedWebpmux = true;
      console.log("[sticker] could not write pack/author (is node-webpmux installed? npm install node-webpmux): " + e.message);
    }
    return webp;
  }
}

function getMeta(m, a) {
  const text = a.join(" ").trim();
  if (text) {
    const [p, au] = text.split("|").map((x) => x.trim());
    return [p || BOT_NAME, au || ""];
  }
  return [C.STICKER_PACK || C.stickerPack || BOT_NAME, C.STICKER_AUTHOR || C.stickerAuthor || m.pushName || ""];
}

// ---------------------------------------------------------------------------
// Image/video -> WebP sticker
// ---------------------------------------------------------------------------
const FILTERS = {
  // whole picture, transparent padding
  fit: "format=rgba,scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black@0",
  // fill the square, crop the overflow
  crop: "scale=512:512:force_original_aspect_ratio=increase,crop=512:512,format=rgba",
  // fill the square, then mask to a circle
  round:
    "scale=512:512:force_original_aspect_ratio=increase,crop=512:512,format=yuva420p," +
    "geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='if(lte(hypot(X-256,Y-256),256),255,0)'",
};

async function makeSticker({ buf, animated, ext }, mode) {
  const vf = (animated ? "fps=12," : "") + FILTERS[mode];
  const qualities = animated ? [45, 30, 20, 10] : [75, 50];
  const limit = animated ? 600_000 : 150_000;

  let out;
  for (const q of qualities) {
    out = await ff(buf, ext, "webp", (i, o) =>
      animated
        ? ["-y", "-i", i, "-t", "8", "-vf", vf, "-c:v", "libwebp", "-loop", "0", "-an",
           "-lossless", "0", "-q:v", String(q), "-compression_level", "6", o]
        : ["-y", "-i", i, "-vf", vf, "-c:v", "libwebp", "-frames:v", "1",
           "-lossless", "0", "-q:v", String(q), "-compression_level", "6", o]
    );
    if (out.length <= limit) break;
  }
  return out;
}

const USAGE_SRC = "❌ Reply to (or send with the command) an *image*, *video* or *sticker*.";

async function stickerCmd(s, m, a, c, mode) {
  const src = getSource(m);
  if (!src) return c.reply(USAGE_SRC);

  // A sticker given to .sticker just gets new pack/author info
  if (src[0] === "sticker" && mode === "fit") {
    const [pack, author] = getMeta(m, a);
    const raw = await download(src[1], "sticker");
    const out = await withExif(raw, pack, author);
    return s.sendMessage(c.from, { sticker: out }, { quoted: m });
  }

  const [pack, author] = getMeta(m, a);
  const input = await load(src);
  const webp = await makeSticker(input, mode);
  const out = await withExif(webp, pack, author);
  await s.sendMessage(c.from, { sticker: out }, { quoted: m });
}

// ---------------------------------------------------------------------------
// Sticker -> image / video
// ---------------------------------------------------------------------------
async function toImage(s, m, a, c) {
  const src = getSource(m);
  if (!src || src[0] !== "sticker") return c.reply("❌ Reply to a *sticker* with .toimg");

  const raw = await download(src[1], "sticker");
  let png;
  if (sharp) {
    png = await sharp(raw).png().toBuffer(); // first frame for animated stickers
  } else {
    if (src[1].isAnimated) throw new Error("Animated stickers need sharp. Run: npm install sharp");
    png = await ff(raw, "webp", "png", (i, o) => ["-y", "-i", i, "-frames:v", "1", o]);
  }
  await s.sendMessage(c.from, { image: png, caption: "✅ Converted" }, { quoted: m });
}

async function toVideo(s, m, a, c, asGif) {
  const src = getSource(m);
  if (!src || src[0] !== "sticker") {
    return c.reply(`❌ Reply to an *animated sticker* with .${asGif ? "togif" : "tovid"}`);
  }
  if (!src[1].isAnimated) return c.reply("❌ That sticker isn't animated. Use .toimg instead.");

  const input = await load(src); // animated sticker -> gif (needs sharp)
  const mp4 = await ff(input.buf, input.ext, "mp4", (i, o) => [
    "-y", "-i", i,
    "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p",
    "-c:v", "libx264", "-preset", "veryfast", "-movflags", "+faststart", "-an", o,
  ]);
  await s.sendMessage(
    c.from,
    { video: mp4, mimetype: "video/mp4", gifPlayback: Boolean(asGif), caption: "✅ Converted" },
    { quoted: m }
  );
}

// ---------------------------------------------------------------------------
// addaudio (makes a VIDEO with sound; for a real sound sticker see .ss below)
// ---------------------------------------------------------------------------
async function makeVideoWithAudio(visualBuf, visualKind, audioBuf) {
  const id = `${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
  const tmp = os.tmpdir();
  const aIn = path.join(tmp, `aa_${id}.audio`);
  const vIn = path.join(tmp, `aa_${id}.${visualKind === "video" ? "mp4" : "jpg"}`);
  const out = path.join(tmp, `aa_${id}.mp4`);

  const scale = "scale='min(1280,iw)':-2,format=yuv420p";
  const tail = ["-c:a", "aac", "-b:a", "128k", "-shortest", "-movflags", "+faststart", out];

  let args;
  if (visualKind === "image") {
    args = ["-y", "-loop", "1", "-i", vIn, "-i", aIn, "-vf", scale,
      "-c:v", "libx264", "-tune", "stillimage", "-preset", "veryfast", ...tail];
  } else if (visualKind === "video") {
    args = ["-y", "-i", vIn, "-i", aIn, "-map", "0:v:0", "-map", "1:a:0", "-vf", scale,
      "-c:v", "libx264", "-preset", "veryfast", ...tail];
  } else {
    args = ["-y", "-f", "lavfi", "-i", "color=c=black:s=640x640:r=15", "-i", aIn,
      "-c:v", "libx264", "-tune", "stillimage", "-preset", "veryfast", "-pix_fmt", "yuv420p", ...tail];
  }

  try {
    await fs.promises.writeFile(aIn, audioBuf);
    if (visualBuf) await fs.promises.writeFile(vIn, visualBuf);
    await run(FFMPEG, args, { timeout: 120_000, maxBuffer: 20 * 1024 * 1024 });
    return await fs.promises.readFile(out);
  } finally {
    for (const f of [aIn, vIn, out]) fs.promises.unlink(f).catch(() => {});
  }
}

const ADDAUDIO_USAGE =
  "❌ *How to use .addaudio*\n\n" +
  "This makes a short *video* with the sound. For a real WhatsApp *sound sticker* use *.ss* instead.\n\n" +
  "1) Send an *image or video* with the caption *.addaudio* while *replying to an audio message*.\n" +
  "2) Or reply to an audio message with *.addaudio* for a black-screen video with that sound.";

async function addAudio(s, m, a, c) {
  const msg = unwrap(m.message) || {};
  const own = msg.imageMessage ? ["image", msg.imageMessage]
    : msg.videoMessage ? ["video", msg.videoMessage] : null;

  const ci =
    msg.extendedTextMessage?.contextInfo ||
    msg.imageMessage?.contextInfo ||
    msg.videoMessage?.contextInfo;
  const audioMedia = unwrap(ci?.quotedMessage)?.audioMessage;
  if (!audioMedia) return c.reply(ADDAUDIO_USAGE);
  if ((audioMedia.seconds || 0) > 300) return c.reply("❌ Audio is too long (max 5 minutes).");

  await c.reply("⏳ Working on it...");
  const audioBuf = await download(audioMedia, "audio");
  const visualBuf = own ? await download(own[1], own[0]) : null;
  const video = await makeVideoWithAudio(visualBuf, own ? own[0] : null, audioBuf);
  await s.sendMessage(c.from, { video, mimetype: "video/mp4", caption: "✅ Audio added" }, { quoted: m });
}

// ---------------------------------------------------------------------------
// Native WhatsApp SOUND STICKERS  (.ss)
//
// WhatsApp started rolling out stickers with sound in Nov 2026. Baileys does
// not know the message format yet, so this file adds it. Wire format (as
// documented by several public projects, e.g. Baileys issue #2932):
//   Message field 134 { 1: Message { 26: StickerMessage {
//       ...normal sticker fields..., 24: 0, 26: AudioMessage } } }
// We upload the audio like a normal media file, remember it by the sticker's
// SHA-256, and wrap the sticker at protobuf-encode time. Every other message
// is encoded exactly as before.
// Not official: WhatsApp or Baileys may change this at any time.
// ---------------------------------------------------------------------------
const baileys = require("@whiskeysockets/baileys");
const soundMap = new Map(); // base64(sticker sha256) -> { audio, at }

const varint = (n) => {
  const out = [];
  while (n > 127) { out.push((n & 127) | 128); n = Math.floor(n / 128); }
  out.push(n);
  return Buffer.from(out);
};
const pbTag = (field, wire) => varint(field * 8 + wire);
const pbBytes = (field, buf) => Buffer.concat([pbTag(field, 2), varint(buf.length), buf]);

function installSoundPatch() {
  const Msg = baileys.proto && baileys.proto.Message;
  if (!Msg || typeof Msg.encode !== "function") return false;
  if (Msg.__soundPatched) return true;

  const orig = Msg.encode;
  Msg.encode = function (message, writer) {
    try {
      const sm = message && message.stickerMessage;
      if (sm && sm.fileSha256 && soundMap.size) {
        const entry = soundMap.get(Buffer.from(sm.fileSha256).toString("base64"));
        if (entry) {
          const rest = Object.assign({}, message);
          delete rest.stickerMessage;
          const restBytes = Buffer.from(orig.call(this, rest).finish());

          const stickerBytes = Buffer.from(Msg.StickerMessage.encode(sm).finish());
          const audioBytes = Buffer.from(Msg.AudioMessage.encode(entry.audio).finish());
          const soundSticker = Buffer.concat([
            stickerBytes,
            pbTag(24, 0), varint(0),      // field 24 = 0
            pbBytes(26, audioBytes),      // field 26 = the AudioMessage
          ]);
          const inner = pbBytes(26, soundSticker);          // Message { 26: StickerMessage }
          const wrapper = pbBytes(134, pbBytes(1, inner));  // 134 { 1: Message }
          const out = Buffer.concat([restBytes, wrapper]);
          return { finish: () => out };
        }
      }
    } catch (e) {
      console.log("[sticker] sound patch error:", e.message);
    }
    return orig.call(this, message, writer);
  };
  Msg.__soundPatched = true;
  return true;
}
try { installSoundPatch(); } catch (_) {}

function rememberSound(sha, audio) {
  const now = Date.now();
  for (const [k, v] of soundMap) if (now - v.at > 30 * 60 * 1000) soundMap.delete(k);
  soundMap.set(sha, { audio, at: now });
}

// Duration in seconds of any media buffer (parsed from ffmpeg's banner)
async function probeSeconds(buf, ext) {
  const p = path.join(os.tmpdir(), `probe_${Date.now()}_${crypto.randomBytes(3).toString("hex")}.${ext}`);
  await fs.promises.writeFile(p, buf);
  try {
    await run(FFMPEG, ["-hide_banner", "-i", p]);
  } catch (e) {
    const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(String(e.stderr || ""));
    if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  } finally {
    fs.promises.unlink(p).catch(() => {});
  }
  return 0;
}

// Any audio (or a video's audio track) -> mono Ogg/Opus, trimmed to `secs`
async function makeOpus(buf, ext, secs) {
  try {
    return await ff(buf, ext, "ogg", (i, o) => [
      "-y", "-i", i, "-vn", "-t", String(secs),
      "-c:a", "libopus", "-b:a", "48k", "-ar", "48000", "-ac", "1", o,
    ]);
  } catch (e) {
    if (/does not contain any stream|Output file #0/i.test(String(e.stderr || e.message))) {
      throw new Error("that video has no sound");
    }
    throw e;
  }
}

// Video -> animated WebP that stays under ~500 KB, trying lighter settings
// until it fits. Returns the clip length used so audio can match it.
async function makeSoundWebp(buf, kind, crop) {
  const mode = crop ? "crop" : "fit";
  if (kind === "image") {
    const webp = await makeSticker({ buf, animated: false, ext: "jpg" }, mode);
    return { webp, secs: 6, animated: false };
  }
  const attempts = [
    { q: 50, fps: 15, t: 6 },
    { q: 35, fps: 12, t: 6 },
    { q: 25, fps: 10, t: 5 },
    { q: 15, fps: 8, t: 4 },
  ];
  let best = null;
  for (const a of attempts) {
    const webp = await ff(buf, "mp4", "webp", (i, o) => [
      "-y", "-i", i, "-t", String(a.t),
      "-vf", `fps=${a.fps},${FILTERS[mode]}`,
      "-c:v", "libwebp", "-loop", "0", "-an",
      "-lossless", "0", "-q:v", String(a.q), "-compression_level", "4", o,
    ]);
    if (!best || webp.length < best.webp.length) best = { webp, secs: a.t, animated: true };
    if (webp.length <= 500 * 1024) break;
  }
  if (best.webp.length > 1024 * 1024) throw new Error("video too complex for a sticker");
  return best;
}

const SS_USAGE =
  "❌ *How to use .ss (sound sticker)*\n\n" +
  "1) Reply to a *video with sound* with *.ss* → a sticker that plays the video's sound.\n" +
  "2) Send an *image or video* with the caption *.ss* while replying to an *audio* message → a sticker with that audio.\n\n" +
  "Options: *.ss crop*  or  *.ss pack | author*\n" +
  "Needs a recent WhatsApp. Tap the speaker icon on the sticker to play it.";

async function soundSticker(s, m, a, c) {
  if (!installSoundPatch() || typeof baileys.prepareWAMessageMedia !== "function") {
    return c.reply("❌ This Baileys version can't send sound stickers.");
  }

  const msg = unwrap(m.message) || {};
  const pickVisual = (x) =>
    x?.videoMessage ? ["video", x.videoMessage]
    : x?.imageMessage ? ["image", x.imageMessage]
    : null;
  const ci =
    msg.extendedTextMessage?.contextInfo ||
    msg.imageMessage?.contextInfo ||
    msg.videoMessage?.contextInfo;
  const quoted = unwrap(ci?.quotedMessage);

  const visual = pickVisual(msg) || pickVisual(quoted);
  const quotedAudio = quoted?.audioMessage;
  if (!visual) return c.reply(SS_USAGE);
  if (visual[0] === "image" && !quotedAudio) {
    return c.reply("❌ An image has no sound. Reply to an *audio* message with the image, or use a video.\n\n" + SS_USAGE);
  }
  if ((visual[1].seconds || 0) > 60) return c.reply("❌ Video is too long (max 60 seconds).");

  const crop = a.some((x) => /^crop$/i.test(x));
  const [pack, author] = getMeta(m, a.filter((x) => !/^crop$/i.test(x)));

  await c.reply("⏳ Making your sound sticker...");

  // 1. visual -> WebP
  const visualBuf = await download(visual[1], visual[0]);
  const { webp, secs, animated } = await makeSoundWebp(visualBuf, visual[0], crop);
  const stickerBuf = await withExif(webp, pack, author);

  // 2. audio -> Ogg/Opus matching the clip (own audio track unless an audio was quoted)
  const audioSrc = quotedAudio ? await download(quotedAudio, "audio") : visualBuf;
  const audioExt = quotedAudio ? "audio" : "mp4";
  const ogg = await makeOpus(audioSrc, audioExt, secs);
  const seconds = Math.max(1, Math.round((await probeSeconds(ogg, "ogg")) || secs));

  // 3. upload audio, remember it for this sticker, send the sticker
  const prepared = await baileys.prepareWAMessageMedia(
    { audio: ogg, mimetype: "audio/ogg; codecs=opus", ptt: false, seconds },
    { upload: s.waUploadToServer }
  );
  if (!prepared?.audioMessage) throw new Error("audio upload failed");

  const sha = crypto.createHash("sha256").update(stickerBuf).digest("base64");
  rememberSound(sha, prepared.audioMessage);

  await s.sendMessage(c.from, { sticker: stickerBuf, isAnimated: animated }, { quoted: m });
}

// ---------------------------------------------------------------------------
// take: re-brand a sticker
// ---------------------------------------------------------------------------
async function takeCmd(s, m, a, c) {
  const src = getSource(m);
  if (!src || src[0] !== "sticker") {
    return c.reply("❌ Reply to a *sticker* with *.take*\nOptional: .take My Pack | Author");
  }

  // No text given: the sticker carries only the name of whoever ran .take
  // (their WhatsApp name, or their number if they have no name set).
  // With text: .take pack | author
  let pack, author;
  if (a.join(" ").trim()) {
    [pack, author] = getMeta(m, a);
  } else {
    const jid = m.key?.participant || m.key?.remoteJid || "";
    pack = m.pushName || jid.split("@")[0].split(":")[0] || "Unknown";
    author = "";
  }

  const raw = await download(src[1], "sticker");
  const out = await withExif(raw, pack, author);
  await s.sendMessage(c.from, { sticker: out }, { quoted: m });
}

// ---------------------------------------------------------------------------
// Plugin table (the format index.js loadPlugins() understands)
// ---------------------------------------------------------------------------
function plugin(command, aliases, description, fn) {
  return {
    command,
    aliases,
    description,
    category: "sticker",
    async run(ctx) {
      const log = ctx.logger || console;
      log.info(`[sticker] .${command} running`);
      const c = { reply: ctx.reply, from: ctx.from };
      try {
        await fn(ctx.sock, ctx.msg, ctx.args || [], c);
      } catch (e) {
        log.error(`[sticker] .${command} FAILED: ${e.message}`);
        try { await ctx.reply(`❌ Failed: ${errText(e)}`); } catch (_) {}
      }
    },
  };
}

const plugins = [
  plugin("sticker", ["s"], "Image/video to sticker", (s, m, a, c) => stickerCmd(s, m, a, c, "fit")),
  plugin("take", ["wm"], "Change a sticker's pack/author", takeCmd),
  plugin("crop", [], "Cropped (filled) sticker", (s, m, a, c) => stickerCmd(s, m, a, c, "crop")),
  plugin("round", ["circle"], "Round sticker", (s, m, a, c) => stickerCmd(s, m, a, c, "round")),
  plugin("toimg", [], "Sticker to image", toImage),
  plugin("tovid", ["tomp4"], "Animated sticker to video", (s, m, a, c) => toVideo(s, m, a, c, false)),
  plugin("togif", [], "Animated sticker to gif", (s, m, a, c) => toVideo(s, m, a, c, true)),
  plugin("addaudio", [], "Add audio to image/video", addAudio),
  plugin("ss", ["soundsticker", "audiosticker"], "WhatsApp sound sticker", soundSticker),
];

module.exports = plugins;
module.exports.__internals = { installSoundPatch, rememberSound, makeSoundWebp, makeOpus, probeSeconds, soundMap };
