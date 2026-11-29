const yts = require('yt-search');
const { downloadMediaMessage, normalizeMessageContent } = require('@whiskeysockets/baileys');
const axios = require('axios');
const { execFile } = require('child_process');
const logger = require('../lib/logger');
const fs = require('fs');
const os = require('os');
const path = require('path');

const API = 'https://prexzyapis.com';
const API_KEY = process.env.PREXZY_APIKEY || ''; // only if the provider gives you a key
const MAX_BYTES = 100 * 1024 * 1024;

// Where YouTube cookies live (set with .setcookies, or put a cookies.txt here yourself)
const COOKIES_FILE = process.env.YTDLP_COOKIES || path.join(__dirname, '..', 'cookies.txt');
let memoryCookies = null; // used if the host's disk is read-only
const DL_MAX_VIDEO_S = 10 * 60;  // longer videos are too big for WhatsApp, so refuse before downloading
const DL_MAX_AUDIO_S = 20 * 60;

// "⏱️ 3:00\n", or nothing at all when YouTube gave no duration (was printing an empty "⏱️ ")
const infoDuration = (info) => {
  const d = info.timestamp || (info.seconds ? fmtDuration(info.seconds) : '');
  return d ? `⏱️ ${d}\n` : '';
};

const fmtDuration = (sec) => {
  sec = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

/* ── Helpers ────────────────────────────────────────────────── */
const pickUrl = (d) =>
  d?.download_url || d?.url || d?.result?.download_url || d?.result?.url || d?.data?.url || d?.data?.download_url;

const refererFor = (url) => {
  const h = new URL(url).hostname;
  if (/tiktok|byte|tikwm/.test(h)) return 'https://www.tiktok.com/';
  if (/fbcdn|facebook/.test(h)) return 'https://www.facebook.com/';
  if (/googlevideo|youtube/.test(h)) return 'https://www.youtube.com/';
};

async function getJson(url, timeout = 30000) {
  try {
    const res = await axios.get(url, { timeout, headers: { 'User-Agent': UA, Accept: 'application/json' } });
    return res.data;
  } catch (e) {
    const body = typeof e.response?.data === 'string' ? e.response.data : JSON.stringify(e.response?.data || '');
    throw new Error(`${new URL(url).hostname} ${e.response?.status || e.code} ${body.replace(/\s+/g, ' ').slice(0, 120)}`);
  }
}

// Calls the main API (adds your key if PREXZY_APIKEY is set)
function apiGet(path, timeout = 60000) {
  const sep = path.includes('?') ? '&' : '?';
  return getJson(`${API}${path}${API_KEY ? `${sep}apikey=${encodeURIComponent(API_KEY)}` : ''}`, timeout);
}

async function downloadBuffer(url, timeout = 60000) {
  const headers = { 'User-Agent': UA, Accept: '*/*' };
  const ref = refererFor(url);
  if (ref) headers.Referer = ref;
  try {
    const res = await axios.get(url, { responseType: 'arraybuffer', timeout, maxContentLength: MAX_BYTES, headers });
    return Buffer.from(res.data);
  } catch (e) {
    throw new Error(`Download ${e.response?.status || e.code} from ${new URL(url).hostname}`);
  }
}

// Thumbnails must never kill a download
async function trySendImage(sock, from, url, caption, msg) {
  if (!url) return;
  try {
    await sock.sendMessage(from, { image: { url }, caption }, { quoted: msg });
  } catch {
    try { await sock.sendMessage(from, { text: caption }, { quoted: msg }); } catch {}
  }
}

/* Tries each stage in order; the first one returning a real file wins */
async function runStages(stages, minSize = 10000) {
  const errors = [];
  for (const stage of stages) {
    try {
      const r = await stage();
      const out = Buffer.isBuffer(r) ? { buf: r } : r;
      if (out?.buf && out.buf.length >= minSize) return out;
      errors.push('file too small');
    } catch (e) {
      errors.push(e.message);
    }
  }
  throw new Error(errors.join(' | '));
}

// What the user sees in chat (full details are in the console log)
function failText(e) {
  const m = e.message || '';
  if (/bot-check/.test(m)) {
    return /soundcloud:/.test(m)
      ? '❌ YouTube is blocking this bot\'s server, and SoundCloud had no match for this song either. Try the song name with the artist, or the owner can add YouTube cookies (see the logs).'
      : '❌ YouTube is blocking this bot\'s server right now. The owner needs to add cookies or a proxy (see the logs).';
  }
  return `❌ Failed: ${m.slice(0, 300)}`;
}

// "Faded (Official Video) [HD]" -> "Faded"
const cleanTitle = (t = '') => t.replace(/[\(\[][^)\]]*[\)\]]/g, ' ').replace(/\s+/g, ' ').trim() || t;

// Pick a WhatsApp-friendly mimetype from the file's first bytes (SoundCloud gives mp3/aac/opus, not always m4a)
function sniffAudioMime(buf) {
  if (buf.slice(0, 3).toString() === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) return 'audio/mpeg';
  if (buf.slice(0, 4).toString() === 'OggS') return 'audio/ogg; codecs=opus';
  return 'audio/mp4';
}

/* ── Local downloaders (run from the bot's own IP) ──────────── */
const BIN_DIR = path.join(__dirname, '..', 'bin');

const run = (cmd, args, opts = {}) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { encoding: 'utf8', timeout: 20000, ...opts }, (err, stdout) =>
      err ? reject(err) : resolve(stdout));
  });

// Standalone yt-dlp builds (no Python needed)
const YTDLP_ASSET = (() => {
  const { platform, arch } = process;
  if (platform === 'win32') return 'yt-dlp.exe';
  if (platform === 'darwin') return 'yt-dlp_macos';
  if (platform === 'linux') return arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux';
  return null;
})();

let ytDlpPromise = null;
let ytDlpFailedAt = 0;

/* Finds yt-dlp (YTDLP_PATH, PATH, ./bin) or downloads the standalone binary into ./bin once */
function ensureYtDlp() {
  if (Date.now() - ytDlpFailedAt < 10 * 60 * 1000) {
    return Promise.reject(new Error('yt-dlp unavailable (install failed recently, retrying in a few minutes)'));
  }
  if (!ytDlpPromise) {
    ytDlpPromise = (async () => {
      const local = path.join(BIN_DIR, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
      for (const c of [process.env.YTDLP_PATH, 'yt-dlp', local].filter(Boolean)) {
        try { await run(c, ['--version']); return c; } catch {}
      }
      if (!YTDLP_ASSET) throw new Error(`no standalone build for ${process.platform}/${process.arch}`);

      fs.mkdirSync(BIN_DIR, { recursive: true });
      const res = await axios.get(
        `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${YTDLP_ASSET}`,
        { responseType: 'arraybuffer', timeout: 180000, maxContentLength: 200 * 1024 * 1024, headers: { 'User-Agent': UA } }
      );
      const tmp = `${local}.download`;
      fs.writeFileSync(tmp, Buffer.from(res.data));
      fs.chmodSync(tmp, 0o755);
      fs.renameSync(tmp, local);
      await run(local, ['--version']); // sanity check that it actually runs here
      return local;
    })().catch((e) => {
      ytDlpPromise = null;
      ytDlpFailedAt = Date.now();
      throw new Error(`yt-dlp unavailable (${e.message})`);
    });
  }
  return ytDlpPromise;
}

let ffmpegPromise = null;
const hasFfmpeg = () => (ffmpegPromise ||= run('ffmpeg', ['-version']).then(() => true, () => false));

async function viaYtDlp(url, kind) {
  const bin = await ensureYtDlp();
  const ffmpeg = await hasFfmpeg();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'klaus-dl-'));

  // Without ffmpeg we can only take single-file formats (video+audio already together)
  const format = kind === 'audio'
    ? 'ba[ext=m4a]/ba/b'
    : ffmpeg
      ? 'bv*[height<=720][ext=mp4]+ba[ext=m4a]/b[ext=mp4][height<=720]/bv*[height<=720]+ba/b'
      : 'b[ext=mp4][height<=720]/b[ext=mp4]/b';

  const base = [
    '-f', format, '--no-playlist', '--no-warnings', '--max-filesize', '100M',
    ...(kind === 'video' && ffmpeg ? ['--merge-output-format', 'mp4'] : []),
    '-o', path.join(dir, 'out.%(ext)s')
  ];
  // Optional: YouTube cookies (logged-in session), a proxy, or extra yt-dlp flags
  const cookieFile = fs.existsSync(COOKIES_FILE) ? COOKIES_FILE : null;
  const cookieB64 = process.env.YTDLP_COOKIES_B64; // for hosts where you can't upload files
  const haveCookies = !!(cookieB64 || cookieFile || memoryCookies);
  if (haveCookies) {
    const copy = path.join(dir, 'cookies.txt'); // yt-dlp rewrites its cookie file, so give it a throwaway copy
    if (cookieFile) fs.copyFileSync(cookieFile, copy);
    else if (cookieB64) fs.writeFileSync(copy, Buffer.from(cookieB64, 'base64'));
    else fs.writeFileSync(copy, memoryCookies);
    base.push('--cookies', copy);
  }
  if (process.env.YTDLP_PROXY) base.push('--proxy', process.env.YTDLP_PROXY);
  if (process.env.YTDLP_ARGS) base.push(...process.env.YTDLP_ARGS.split(/\s+/).filter(Boolean));

  // Current yt-dlp needs a JS runtime for YouTube; this bot already has Node
  const opts = { timeout: 180000, maxBuffer: 10 * 1024 * 1024 };
  const BOT_CHECK = /confirm you.?re not a bot|sign in to confirm/i;

  // If YouTube answers with the bot check, retry with other player clients (these need no PO token in current yt-dlp).
  // It is best-effort: the check is mostly about the server's IP, so it can still fail.
  const clientSets = /youtu\.?be/.test(url) && !/player_client/.test(process.env.YTDLP_ARGS || '')
    ? [null, 'tv,web_safari,web_embedded', 'ios_producer,visionos,tv_downgraded']
    : [null];

  const attempt = async (clients) => {
    const extra = clients ? ['--extractor-args', `youtube:player_client=${clients}`] : [];
    try {
      await run(bin, [...base, ...extra, '--js-runtimes', `node:${process.execPath}`, url], opts);
    } catch (e) {
      // very old yt-dlp doesn't know --js-runtimes
      if (/no such option/i.test(String(e.stderr || e.message))) await run(bin, [...base, ...extra, url], opts);
      else throw e;
    }
  };

  try {
    let lastErr = null;
    for (const clients of clientSets) {
      try { await attempt(clients); lastErr = null; break; }
      catch (e) {
        lastErr = e;
        if (!BOT_CHECK.test(String(e.stderr || e.message))) throw e; // a different problem, don't keep retrying
      }
    }
    if (lastErr) throw lastErr;

    const files = fs.readdirSync(dir)
      .filter((f) => f !== 'cookies.txt' && !/\.(part|ytdl|temp)$/.test(f))
      .map((f) => path.join(dir, f))
      .sort((a, b) => fs.statSync(b).size - fs.statSync(a).size);
    if (!files.length) throw new Error('no output file');
    return fs.readFileSync(files[0]);
  } catch (e) {
    const raw = String(e.stderr || e.message);
    if (BOT_CHECK.test(raw)) {
      throw new Error(`yt-dlp: bot-check, YouTube blocked this server's IP${haveCookies ? ' (cookies may be expired)' : ' (needs cookies.txt or a proxy)'}`);
    }
    const errLine = raw.split('\n').find((l) => /^ERROR/i.test(l.trim())) || raw.trim().split('\n').slice(-2).join(' ');
    throw new Error(`yt-dlp: ${errLine.trim().slice(0, 220)}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function viaYtdlCore(url, kind) {
  let mod;
  try { mod = require('@distube/ytdl-core'); }
  catch { throw new Error('ytdl-core: not installed'); }
  // Different versions export the function differently
  const ytdl = typeof mod === 'function' ? mod : (mod.default || mod.ytdl);
  if (typeof ytdl !== 'function') throw new Error(`ytdl-core: unsupported export (${Object.keys(mod || {}).slice(0, 5).join(',') || typeof mod}); remove the package`);

  const stream = ytdl(url, kind === 'audio'
    ? { filter: 'audioonly', quality: 'highestaudio' }
    : { filter: (f) => f.container === 'mp4' && f.hasVideo && f.hasAudio, quality: 'highest' });

  const chunks = [];
  let size = 0;
  for await (const c of stream) {
    size += c.length;
    if (size > MAX_BYTES) { stream.destroy(); throw new Error('ytdl-core: file too large'); }
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

/* ── YouTube: yt-dlp → API → SoundCloud (audio only) → ytdl-core ── */
// yt-dlp goes first: the API's googlevideo links are tied to the API server's IP, so downloading them from here 403s.
// If YouTube blocks this server (bot-check), audio requests fall back to a SoundCloud search of the same title.
async function getYouTubeMedia(url, kind, query) {
  const stages = [
    () => viaYtDlp(url, kind),
    async () => {
      const data = await apiGet(`/download/${kind === 'audio' ? 'ytmp3' : 'ytmp4'}?url=${encodeURIComponent(url)}`);
      const mediaUrl = pickUrl(data);
      if (!mediaUrl) throw new Error(`API: no URL (${data?.error || 'empty response'})`);
      return downloadBuffer(mediaUrl, 120000);
    }
  ];
  if (kind === 'audio' && query) {
    stages.push(async () => {
      try {
        return { buf: await viaYtDlp(`scsearch1:${cleanTitle(query)}`, 'audio'), source: 'soundcloud' };
      } catch (e) {
        throw new Error(`soundcloud: ${e.message.replace(/^yt-dlp: /, '')}`);
      }
    });
  }
  stages.push(() => viaYtdlCore(url, kind));
  return runStages(stages, kind === 'audio' ? 5000 : 10000); // -> { buf, source? }
}

/* ── TikTok: API → tikwm → yt-dlp ───────────────────────────── */
async function getTikTok(url) {
  return runStages([
    async () => {
      const data = await apiGet(`/download/tiktok?url=${encodeURIComponent(url)}`);
      const video = data?.video || data?.play || data?.url || data?.result?.video || data?.result?.play;
      if (!video) throw new Error(`API: no URL (${data?.error || 'empty response'})`);
      return {
        buf: await downloadBuffer(video),
        title: data?.title || data?.result?.title,
        cover: data?.cover || data?.thumbnail || data?.result?.cover
      };
    },
    async () => {
      const d = (await getJson(`https://www.tikwm.com/api/?url=${encodeURIComponent(url)}&hd=1`))?.data;
      let video = d?.hdplay || d?.play;
      if (!video) throw new Error('tikwm: no URL');
      if (video.startsWith('/')) video = `https://www.tikwm.com${video}`;
      return { buf: await downloadBuffer(video), title: d?.title, cover: d?.cover };
    },
    async () => ({ buf: await viaYtDlp(url, 'video') })
  ]);
}

/* ── Facebook: API → yt-dlp ─────────────────────────────────── */
async function getFacebook(url) {
  const { buf } = await runStages([
    async () => {
      const data = await apiGet(`/download/facebook?url=${encodeURIComponent(url)}`);
      const video = data?.hd || data?.sd || data?.url || data?.video || data?.result?.hd || data?.result?.sd;
      if (!video) throw new Error(`API: no URL (${data?.error || 'empty response'})`);
      return downloadBuffer(video);
    },
    () => viaYtDlp(url, 'video')
  ]);
  return buf;
}

/* ── Spotify: API → YouTube match of the same song ──────────── */
async function getSpotify(url) {
  const meta = {};
  const { buf } = await runStages([
    async () => {
      const data = await apiGet(`/download/spotify?url=${encodeURIComponent(url)}`);
      const audioUrl = pickUrl(data);
      if (!audioUrl) throw new Error(`API: no URL (${data?.error || 'empty response'})`);
      meta.title = data?.title || data?.result?.title;
      meta.artist = data?.artist || data?.result?.artist;
      meta.thumb = data?.thumbnail || data?.result?.thumbnail || data?.cover;
      return downloadBuffer(audioUrl);
    },
    async () => {
      // Spotify's oEmbed is public: get the song title, then fetch that song's audio from YouTube
      const o = await getJson(`https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`, 15000);
      if (!o?.title) throw new Error('spotify oEmbed: no title');
      const { videos } = await yts(`${o.title} audio`);
      if (!videos?.[0]) throw new Error('no YouTube match');
      meta.title = o.title;
      meta.thumb = o.thumbnail_url;
      return (await getYouTubeMedia(videos[0].url, 'audio', o.title)).buf;
    }
  ], 5000);
  return { buf, ...meta };
}

/* ── YouTube cookies: send the file to the bot instead of uploading it to the host ── */
function parseCookies(text) {
  const rows = String(text).split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('#') || l.startsWith('#HttpOnly_'));
  const yt = rows.filter((l) => /youtube\.com|google\.com/.test(l) && l.split('\t').length >= 7);
  const auth = yt.filter((l) => /\t(SAPISID|__Secure-3PSID|__Secure-1PSID|SID|LOGIN_INFO)\t/.test(l));
  const expiries = auth.map((l) => Number(l.split('\t')[4])).filter((n) => n > 0);
  return { total: yt.length, auth: auth.length, soonest: expiries.length ? Math.min(...expiries) : 0 };
}

const cookieCommands = [
  {
    command: 'setcookies',
    aliases: ['ytcookies', 'setcookie'],
    description: 'Owner: give the bot YouTube cookies (send cookies.txt with this as the caption, or reply to it)',
    category: 'owner',
    owner: true,
    async run({ sock, msg, reply, isOwner, args }) {
      if (!isOwner) return reply('❌ Owner only.');

      if ((args?.[0] || '').toLowerCase() === 'clear') {
        memoryCookies = null;
        try { fs.rmSync(COOKIES_FILE, { force: true }); } catch {}
        return reply('🧹 YouTube cookies removed.');
      }

      const content = normalizeMessageContent(msg.message) || {};
      const ctx = Object.values(content).find((v) => v?.contextInfo)?.contextInfo;
      const quoted = ctx?.quotedMessage ? normalizeMessageContent(ctx.quotedMessage) : null;
      const doc = content.documentMessage || quoted?.documentMessage;
      if (!doc) {
        return reply(
          '🍪 *Send the cookies file to the bot*\n\n' +
          '1. Private browser window → sign in to YouTube (use a spare Google account)\n' +
          '2. Open youtube.com/robots.txt in that same window\n' +
          '3. Export cookies.txt with a cookies extension, then close the window\n' +
          '4. Send the file here with the caption *.setcookies* (or reply to it with *.setcookies*)\n\n' +
          'Check it with *.cookiestatus*. Delete the file from the chat afterwards.'
        );
      }

      try {
        const source = content.documentMessage
          ? msg
          : { message: quoted, key: { remoteJid: msg.key.remoteJid, id: ctx.stanzaId, participant: ctx.participant, fromMe: false } };
        const buf = await downloadMediaMessage(source, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
        if (!buf?.length || buf.length > 2 * 1024 * 1024) return reply('❌ That file is empty or too big for a cookies file.');

        const info = parseCookies(buf.toString('utf8'));
        if (!info.total) return reply('❌ That does not look like a Netscape cookies.txt with YouTube cookies. Export it again from youtube.com.');
        if (!info.auth) return reply('⚠️ No login cookies found, so you were probably not signed in when exporting. Sign in first, then export again.');

        try { fs.writeFileSync(COOKIES_FILE, buf, { mode: 0o600 }); memoryCookies = null; }
        catch { memoryCookies = buf; } // read-only host: keep it in memory until restart

        const when = info.soonest ? `\n⏳ Login cookies expire: ${new Date(info.soonest * 1000).toLocaleDateString('en-GB')}` : '';
        await reply(`✅ YouTube cookies saved (${info.total} cookies, ${info.auth} login).${when}\nTry *.ytmp4* now. Please delete the cookies file from this chat.`);
      } catch (e) {
        logger.error(`[setcookies] ${e.message}`);
        reply(`❌ Could not read that file: ${e.message}`);
      }
    }
  },
  {
    command: 'cookiestatus',
    aliases: ['ytstatus'],
    description: 'Owner: check the saved YouTube cookies',
    category: 'owner',
    owner: true,
    async run({ reply, isOwner }) {
      if (!isOwner) return reply('❌ Owner only.');
      let buf = null;
      try { buf = fs.readFileSync(COOKIES_FILE); } catch {}
      buf = buf || memoryCookies;
      if (!buf) return reply('🍪 No YouTube cookies saved. Use *.setcookies* for instructions.');
      const info = parseCookies(buf.toString('utf8'));
      const exp = info.soonest ? new Date(info.soonest * 1000) : null;
      const expired = exp && exp.getTime() < Date.now();
      reply(
        `🍪 *YouTube cookies*\n` +
        `📦 ${info.total} cookies, ${info.auth} login\n` +
        `${memoryCookies && !fs.existsSync(COOKIES_FILE) ? '💾 kept in memory only (lost on restart)\n' : ''}` +
        `${exp ? `⏳ Login cookies ${expired ? '*EXPIRED* on' : 'expire'}: ${exp.toLocaleDateString('en-GB')}` : '⏳ No expiry date found'}`
      );
    }
  }
];

module.exports = [
  ...cookieCommands,

  /* ═══ 🎬 YTMP4 ═══ */
  {
    command: 'ytmp4',
    aliases: ['ytvideo'],
    description: 'YouTube video downloader',
    category: 'download',
    async run({ reply, text, sock, from, msg }) {
      if (!text) return reply('🎬 Example: .ytmp4 https://youtu.be/dQw4w9WgXcQ');
      const id = text.match(/(?:youtu\.be\/|v=|shorts\/)([\w-]{11})/)?.[1] || text.trim();
      if (!/^[\w-]{11}$/.test(id)) return reply('❌ Invalid YouTube ID.');

      let info;
      try { info = await yts({ videoId: id }); }
      catch { return reply('❌ Could not fetch video info.'); }

      if (info.seconds > DL_MAX_VIDEO_S) {
        return reply(
          `⏱️ That video is *${fmtDuration(info.seconds)}* long.\n` +
          `I can only download videos up to ${fmtDuration(DL_MAX_VIDEO_S)} (WhatsApp's size limit).\n\n` +
          `💡 Try a shorter video, or use *.play* for audio (up to ${fmtDuration(DL_MAX_AUDIO_S)}).`
        );
      }

      await trySendImage(sock, from, info.thumbnail,
        `🎬 *${info.title}*\n${infoDuration(info)}\n_Downloading video..._`, msg);

      try {
        const { buf } = await getYouTubeMedia(`https://youtube.com/watch?v=${id}`, 'video');
        await sock.sendMessage(from, {
          video: buf,
          caption: `✅ *${info.title}*\n\n> KLAUS XMD`,
          mimetype: 'video/mp4'
        }, { quoted: msg });
      } catch (e) {
        console.error('[ytmp4]', e.message);
        reply(failText(e));
      }
    }
  },

  /* ═══ 🎵 PLAY / YTMP3 ═══ */
  {
    command: 'play',
    aliases: ['ytmp3', 'song', 'audio'],
    description: 'YouTube audio downloader',
    category: 'download',
    async run({ reply, text, sock, from, msg }) {
      if (!text) return reply('🎵 Example: .play faded');

      let info;
      try {
        const { videos } = await yts(text);
        info = videos[0];
      } catch { return reply('❌ Search failed.'); }
      if (!info) return reply('❌ Not found.');

      if (info.seconds > DL_MAX_AUDIO_S) {
        return reply(
          `⏱️ *${info.title}* is *${fmtDuration(info.seconds)}* long.\n` +
          `I can only send audio up to ${fmtDuration(DL_MAX_AUDIO_S)} (WhatsApp's size limit). Try a shorter track.`
        );
      }

      await trySendImage(sock, from, info.thumbnail,
        `🎧 *${info.title}*\n${infoDuration(info)}${info.author?.name ? `👤 ${info.author.name}\n` : ''}\n_Downloading audio..._`, msg);

      try {
        const { buf, source } = await getYouTubeMedia(info.url, 'audio', info.title);
        if (source === 'soundcloud') {
          await reply('ℹ️ YouTube is blocking this server, so this is the SoundCloud version of the song.');
        }
        await sock.sendMessage(from, {
          audio: buf,
          mimetype: sniffAudioMime(buf),
          fileName: `${info.title}.mp3`
        }, { quoted: msg });
      } catch (e) {
        console.error('[play]', e.message);
        reply(failText(e));
      }
    }
  },

  /* ═══ 🎵 TIKTOK ═══ */
  {
    command: 'tiktok',
    aliases: ['tt'],
    description: 'Download TikTok',
    category: 'download',
    async run({ reply, text, sock, from, msg }) {
      if (!text?.includes('tiktok.com')) return reply('📱 Send a TikTok link.');

      await reply('🎵 *Fetching TikTok...*');
      try {
        const r = await getTikTok(text.trim());
        const title = r.title || 'TikTok';
        await trySendImage(sock, from, r.cover, `🎵 *${title}*`, msg);
        await sock.sendMessage(from, {
          video: r.buf,
          caption: `🎵 ${title}\n\n> KLAUS XMD`,
          mimetype: 'video/mp4'
        }, { quoted: msg });
      } catch (e) {
        console.error('[tiktok]', e.message);
        reply(failText(e));
      }
    }
  },

  /* ═══ 📘 FACEBOOK ═══ */
  {
    command: 'fb',
    aliases: ['facebook'],
    description: 'Download Facebook video',
    category: 'download',
    async run({ reply, text, sock, from, msg }) {
      if (!text?.match(/facebook\.com|fb\.watch/)) return reply('📘 Send a Facebook link.');

      await reply('📘 *Fetching Facebook video...*');
      try {
        const buf = await getFacebook(text.trim());
        await sock.sendMessage(from, {
          video: buf,
          caption: `📘 KLAUS XMD`,
          mimetype: 'video/mp4'
        }, { quoted: msg });
      } catch (e) {
        console.error('[fb]', e.message);
        reply(failText(e));
      }
    }
  },

  /* ═══ 🎧 SPOTIFY ═══ */
  {
    command: 'spotify',
    aliases: ['sp'],
    description: 'Download Spotify track',
    category: 'download',
    async run({ reply, text, sock, from, msg }) {
      if (!text?.includes('spotify.com')) return reply('🎧 Send a Spotify link.');

      await reply('🎧 *Downloading from Spotify...*');
      try {
        const r = await getSpotify(text.trim());
        const title = r.title || 'Spotify Track';
        await trySendImage(sock, from, r.thumb,
          `🎧 *${title}*${r.artist ? `\n👤 ${r.artist}` : ''}`, msg);
        await sock.sendMessage(from, {
          audio: r.buf,
          mimetype: sniffAudioMime(r.buf),
          fileName: `${title}.mp3`
        }, { quoted: msg });
      } catch (e) {
        console.error('[spotify]', e.message);
        reply(failText(e));
      }
    }
  }
];
