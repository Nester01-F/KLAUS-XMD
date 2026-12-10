const { getDB, getLeaderboard, getBot, setBot } = require('../lib/database');
const os = require('os');
const fs = require('fs');
const path = require('path');

const GROUP_LINK = 'https://chat.whatsapp.com/GMXcHGCsLEeKPTyHLr4SaG';
const DEFAULT_REPO = 'https://github.com/Nester01-F/KLAUS-XMD';
const TZ = process.env.BOT_TIMEZONE || 'Africa/Nairobi';
const DEFAULT_THEME = process.env.MENU_THEME || 'christmas';

const GITHUB_RAW = 'https://raw.githubusercontent.com/Nester01-F/KLAUS-XMD/main/assets';
const ASSETS_DIR = path.join(__dirname, '..', 'assets');

const IMAGES = {
  menu: [
    'https://files.catbox.moe/vq3lrp.jpg',
    `${GITHUB_RAW}/menu.jpg`,
    path.join(ASSETS_DIR, 'menu.jpg')
  ],
  alive: [
    'https://files.catbox.moe/215u5v.jpg',
    `${GITHUB_RAW}/alive.jpg`,
    path.join(ASSETS_DIR, 'alive.jpg')
  ],
  repo: [
    'https://files.catbox.moe/uzowpu.jpg',
    `${GITHUB_RAW}/repo.jpg`,
    path.join(ASSETS_DIR, 'repo.jpg')
  ]
};

/* ═══════════════ FONTS ═══════════════ */
const FONTS = {
  sans:    { up: 0x1d5d4, lo: 0x1d5ee },
  fraktur: { up: 0x1d56c, lo: 0x1d586 },
  script:  { up: 0x1d4d0, lo: 0x1d4ea }
};

const font = (name) => (text) =>
  String(text).replace(/[A-Za-z0-9]/g, (c) => {
    const x = c.charCodeAt(0);
    const f = FONTS[name] || FONTS.sans;
    if (x >= 65 && x <= 90) return String.fromCodePoint(f.up + x - 65);
    if (x >= 97 && x <= 122) return String.fromCodePoint(f.lo + x - 97);
    return String.fromCodePoint(0x1d7ec + x - 48);
  });

const bold = font('sans');
const fraktur = font('fraktur');
const script = font('script');

/* ═══════════════ HELPERS ═══════════════ */
function fmtUptime(ms) {
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h ${m}m` : h ? `${h}h ${m}m` : `${m}m ${s % 60}s`;
}

function userRank(n) {
  if (n >= 500) return 'LEGEND';
  if (n >= 200) return 'ELITE';
  if (n >= 100) return 'PRO';
  if (n >= 50)  return 'ACTIVE';
  if (n >= 10)  return 'REGULAR';
  return 'NEWBIE';
}

const levelBar = (n) => {
  const pct = Math.min(100, Math.floor(n / 5));
  const filled = Math.round(pct / 10);
  return `${'▰'.repeat(filled)}${'▱'.repeat(10 - filled)} ${pct}%`;
};

function getMem() {
  const used = (process.memoryUsage().rss / 1024 / 1024).toFixed(0);
  const total = (os.totalmem() / 1024 / 1024).toFixed(0);
  return `${used}/${total}MB`;
}

function getTimeInfo() {
  const now = new Date();
  const o = { timeZone: TZ };
  return {
    time: now.toLocaleTimeString('en-GB', { ...o, hour: '2-digit', minute: '2-digit' }),
    day: now.toLocaleDateString('en-GB', { ...o, weekday: 'long' }),
    date: now.toLocaleDateString('en-GB', o)
  };
}

function greeting(name) {
  const h = Number(new Date().toLocaleString('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }));
  const [emoji, word] =
    h < 5 ? ['🌙', 'Good night'] :
    h < 12 ? ['🌅', 'Good morning'] :
    h < 17 ? ['☀️', 'Good afternoon'] :
    h < 21 ? ['🌆', 'Good evening'] : ['🌙', 'Good night'];
  return `${emoji} ${word}, ${name}!`;
}

async function fetchFirst(sources, t = 8000) {
  for (const src of sources) {
    try {
      if (!/^https?:/i.test(src)) {
        if (fs.existsSync(src)) {
          const buf = fs.readFileSync(src);
          if (buf.length > 1000) return buf;
        }
        continue;
      }
      const c = new AbortController();
      const timer = setTimeout(() => c.abort(), t);
      const r = await fetch(src, { signal: c.signal, headers: { 'User-Agent': 'Mozilla/5.0' } });
      clearTimeout(timer);
      if (!r.ok) continue;
      const b = Buffer.from(await r.arrayBuffer());
      if (b.length > 1000) return b;
    } catch (e) {
      console.warn(`[ui] ${src}: ${e.message}`);
    }
  }
  return null;
}

async function send(sock, from, key, caption, withGroupButton = false) {
  const buf = await fetchFirst(IMAGES[key] || []);

  const contextInfo = withGroupButton ? {
    externalAdReply: {
      title: '📢 Join KLAUS XMD Community',
      body: 'Tap to open the WhatsApp group',
      sourceUrl: GROUP_LINK,
      mediaType: 1,
      renderLargerThumbnail: false
    }
  } : undefined;

  if (buf) {
    try {
      await sock.sendMessage(from, {
        image: buf,
        caption,
        ...(contextInfo ? { contextInfo } : {})
      });
      return;
    } catch (e) {
      console.warn('[ui] image with context failed:', e.message);
      try {
        await sock.sendMessage(from, { image: buf, caption });
        return;
      } catch (e2) {
        console.warn('[ui] image plain failed:', e2.message);
      }
    }
  }

  await sock.sendMessage(from, { text: caption });
}

/* ═══════════════ CATEGORIES ═══════════════ */
const CAT_ORDER = ['main','download','ai','sticker','stickers','games','fun','text','tools','search','media','utility','info','status','leaderboard','group','admin','settings','automation','owner','sports','other'];

const CATS = {
  main: ['🏠', 'MAIN'], download: ['📥', 'DOWNLOADERS'], ai: ['🧠', 'AI TOOLS'],
  sticker: ['🎴', 'STICKER'], stickers: ['🎴', 'STICKER PACKS'], games: ['🎮', 'GAMES'],
  fun: ['🎉', 'FUN'], text: ['🔤', 'TEXT TOOLS'], tools: ['🛠️', 'TOOLS'],
  search: ['🔎', 'SEARCH'], media: ['🎞️', 'MEDIA'], utility: ['🧰', 'UTILITY'],
  info: ['ℹ️', 'INFO'], status: ['📡', 'STATUS'], leaderboard: ['🏆', 'LEADERBOARD'],
  group: ['👥', 'GROUP'], admin: ['🛡️', 'ADMIN'], settings: ['⚙️', 'SETTINGS'],
  automation: ['🤖', 'AUTO'], owner: ['👑', 'OWNER'], sports: ['⚽', 'SPORTS'], other: ['📦', 'OTHER']
};
const catInfo = (c) => CATS[c] || ['📦', c.toUpperCase()];

/* ═══════════════════════════════════════════════════════════════
   🎨 17 THEME RENDERERS
   ═══════════════════════════════════════════════════════════════ */

/* ─────── 🎄 CHRISTMAS ─────── */
function renderChristmas(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, day, cats, sorted, pushName } = ctx;
  const hour = Number(new Date().toLocaleString('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }));
  const greetLine =
    hour < 5  ? '🌙 Silent night, warrior.' :
    hour < 12 ? '🎄 Merry Christmas morning!' :
    hour < 17 ? '🎁 Festive afternoon!' :
    hour < 21 ? '⭐ Christmas evening!' : '🌟 Cozy Christmas night!';

  let out = '';
  out += `🎄━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━🎄\n`;
  out += `   ⭐ *${botName}* ⭐\n`;
  out += `   🎁 Christmas Edition 🎁\n`;
  out += `🎄━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━🎄\n\n`;
  out += `${greetLine}\n`;
  out += `_Ho ho ho, ${pushName || 'friend'}!_\n\n`;
  out += `🔔 *SYSTEM*\n`;
  out += `   👑 Owner  · ${ownerName}\n`;
  out += `   ⚙️ Prefix · \`${prefix}\`\n`;
  out += `   ⏱️ Uptime · ${fmtUptime(Date.now() - db.stats.startedAt)}\n`;
  out += `   💾 RAM    · ${getMem()}\n`;
  out += `   🔌 Cmds   · ${plugins.size}\n`;
  out += `   🕒 Time   · ${time} · ${day}\n\n`;
  out += `🧦 *YOUR STOCKING*\n`;
  out += `   🏅 Rank  · ${userRank(myCmds)}\n`;
  out += `   📈 Used  · ${myCmds} commands\n`;
  out += `   📶 Level · ${levelBar(myCmds)}\n\n`;
  out += `🎁━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━🎁\n\n`;
  for (const cat of sorted) {
    const [emoji, label] = catInfo(cat);
    const cmds = cats[cat].sort();
    out += `🎄 ${emoji} *${label}* 🎄 _(${cmds.length})_\n`;
    for (const c of cmds) out += `   ⭐ \`${prefix}${c}\`\n`;
    out += `\n`;
  }
  out += `🎄━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━🎄\n`;
  out += `💡 \`${prefix}menu <cat>\` — details\n`;
  out += `🎨 \`${prefix}menustyle\` — change look\n`;
  out += `🎁 ${GROUP_LINK}\n`;
  out += `🎄━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━🎄\n\n`;
  out += `_🎅 Merry Christmas · ${botName} · ${ownerName}_`;
  return out;
}

/* ─────── ❄️ SNOW ─────── */
function renderSnow(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, day, cats, sorted, pushName } = ctx;
  let out = '';
  out += `❄️ ⋆ ❄️ ⋆ ❄️ ⋆ ❄️ ⋆ ❄️ ⋆ ❄️ ⋆ ❄️\n`;
  out += `   ❄️ *${botName}* ❄️\n`;
  out += `   ⛄ Winter Edition\n`;
  out += `❄️ ⋆ ❄️ ⋆ ❄️ ⋆ ❄️ ⋆ ❄️ ⋆ ❄️ ⋆ ❄️\n\n`;
  out += `${greeting(pushName)}\n`;
  out += `_Let it snow, let it snow!_\n\n`;
  out += `❄️ *SYSTEM*\n`;
  out += `   ⛄ Owner    · ${ownerName}\n`;
  out += `   ⚙️ Prefix   · \`${prefix}\`\n`;
  out += `   ⏱️ Uptime   · ${fmtUptime(Date.now() - db.stats.startedAt)}\n`;
  out += `   💾 RAM      · ${getMem()}\n`;
  out += `   🔌 Commands · ${plugins.size}\n`;
  out += `   🕒 Time     · ${time} · ${day}\n\n`;
  out += `⛄ *YOUR PROFILE*\n`;
  out += `   🏅 Rank  · ${userRank(myCmds)}\n`;
  out += `   📈 Used  · ${myCmds} commands\n`;
  out += `   📶 Level · ${levelBar(myCmds)}\n\n`;
  out += `❄️━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━❄️\n\n`;
  for (const cat of sorted) {
    const [emoji, label] = catInfo(cat);
    const cmds = cats[cat].sort();
    out += `❄️ ${emoji} *${label}* _(${cmds.length})_\n`;
    for (const c of cmds) out += `   ❅ \`${prefix}${c}\`\n`;
    out += `\n`;
  }
  out += `❄️━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━❄️\n`;
  out += `💡 \`${prefix}menu <cat>\`\n`;
  out += `🎨 \`${prefix}menustyle\`\n`;
  out += `🎁 ${GROUP_LINK}\n`;
  out += `❄️━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━❄️\n\n`;
  out += `_❄️ Stay frosty · ${botName}_`;
  return out;
}

/* ─────── 🍎 APPLE ─────── */
function renderApple(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, day, date, cats, sorted, pushName } = ctx;
  const sections = [];
  sections.push(`⚡ ${bold(botName)}\n\n${greeting(pushName)}\n_Think different._\n\n👤 *${ownerName}*  ·  ⚙️ \`${prefix}\`  ·  🌐 Public\n⏱️ ${fmtUptime(Date.now() - db.stats.startedAt)}  ·  💾 ${getMem()}  ·  🔌 ${plugins.size} commands\n🕒 ${time} ${day} ${date}`);
  sections.push(`📊 *YOUR PROFILE*\n🏅 Rank · *${userRank(myCmds)}*\n📈 Used · *${myCmds} commands*\n📶 Level · ${levelBar(myCmds)}`);
  for (const cat of sorted) {
    const [emoji, label] = catInfo(cat);
    const cmds = cats[cat].sort();
    sections.push(`${emoji} *${label}* · ${cmds.length}\n${cmds.map(c => `  · \`${prefix}${c}\``).join('\n')}`);
  }
  sections.push(`💡 \`${prefix}menu <cat>\` for details\n🎨 \`${prefix}menustyle\` to change look\n📢 ${GROUP_LINK}`);
  return sections.join('\n\n');
}

/* ─────── 🖤 MONO ─────── */
function renderMono(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, day, date, cats, sorted } = ctx;
  let out = '';
  out += `██████████████████████████████████████\n`;
  out += `  ${botName.toUpperCase()}\n`;
  out += `██████████████████████████████████████\n\n`;
  out += `${ownerName}\n`;
  out += `Prefix ${prefix}  ·  Public\n`;
  out += `Uptime ${fmtUptime(Date.now() - db.stats.startedAt)}\n`;
  out += `RAM ${getMem()}  ·  ${plugins.size} cmds\n`;
  out += `${time}  ${day}  ${date}\n\n`;
  out += `──────────────────────────────────────\n`;
  out += `  ${userRank(myCmds)}  ·  ${myCmds} used\n`;
  out += `  ${levelBar(myCmds)}\n`;
  out += `──────────────────────────────────────\n\n`;
  for (const cat of sorted) {
    const [, label] = catInfo(cat);
    out += `${label.toUpperCase()}  ▸  ${cats[cat].length}\n`;
    for (const c of cats[cat].sort()) out += `  ▸ ${prefix}${c}\n`;
    out += `\n`;
  }
  out += `▸ ${prefix}menu <cat>  ─  details\n`;
  out += `▸ ${prefix}menustyle  ─  change look\n`;
  out += `▸ ${GROUP_LINK}`;
  return out;
}

/* ─────── ☕ COFFEE ─────── */
function renderCoffee(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, day, date, cats, sorted, pushName } = ctx;
  let out = '';
  out += `☕ ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`;
  out += `  ${botName}\n`;
  out += `  ☕  brewed fresh\n`;
  out += `☕ ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n`;
  out += `${greeting(pushName)}\n`;
  out += `_Slow mornings, warm coffee._\n\n`;
  out += `👑 ${ownerName}\n`;
  out += `⚙️ prefix ${prefix}\n`;
  out += `⏱️ ${fmtUptime(Date.now() - db.stats.startedAt)}\n`;
  out += `💾 ${getMem()}\n`;
  out += `🔌 ${plugins.size} commands\n`;
  out += `🕒 ${time} · ${day} · ${date}\n\n`;
  out += `🏅 ${userRank(myCmds)} · ${myCmds} used\n`;
  out += `${levelBar(myCmds)}\n\n`;
  for (const cat of sorted) {
    const [, label] = catInfo(cat);
    out += `┌─ ☕ ${label}\n`;
    for (const c of cats[cat].sort()) out += `│ → ${prefix}${c}\n`;
    out += `└─────────────────────\n\n`;
  }
  out += `☕ ${prefix}menu <cat>  ─  details\n`;
  out += `☕ ${prefix}menustyle  ─  change look\n`;
  out += `☕ ${GROUP_LINK}`;
  return out;
}

/* ─────── ⭐ STARFIELD ─────── */
function renderStarfield(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, cats, sorted, pushName } = ctx;
  let out = '';
  out += `✦ ⋆ ｡ ˚ ✦ ⋆ ｡ ˚ ✦ ⋆ ｡ ˚ ✦ ⋆ ｡ ˚ ✦\n`;
  out += `  ⋆ ${fraktur(botName)} ⋆\n`;
  out += `✦ ⋆ ｡ ˚ ✦ ⋆ ｡ ˚ ✦ ⋆ ｡ ˚ ✦ ⋆ ｡ ˚ ✦\n\n`;
  out += `${greeting(pushName)}\n`;
  out += `_Written in the stars._\n\n`;
  out += `✦ ${ownerName}  ·  ${prefix}\n`;
  out += `✦ ${fmtUptime(Date.now() - db.stats.startedAt)}  ·  ${getMem()}\n`;
  out += `✦ ${plugins.size} commands  ·  ${time}\n\n`;
  out += `✦ Rank: ${userRank(myCmds)}  ·  ${myCmds} used\n`;
  out += `✦ ${levelBar(myCmds)}\n\n`;
  for (const cat of sorted) {
    const [, label] = catInfo(cat);
    out += `✦ ⋆ ${label} ⋆ ${cats[cat].length}\n`;
    for (const c of cats[cat].sort()) out += `  ⋆ ${prefix}${c}\n`;
    out += `\n`;
  }
  out += `✦ ${prefix}menu <cat>\n`;
  out += `✦ ${prefix}menustyle\n`;
  out += `✦ ${GROUP_LINK}`;
  return out;
}

/* ─────── 🎧 Y2K ─────── */
function renderY2K(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, cats, sorted } = ctx;
  let out = '';
  out += `☆ﾟ.*･｡ﾟ☆ﾟ.*･｡ﾟ☆ﾟ.*･｡ﾟ☆ﾟ.*･｡ﾟ\n`;
  out += `  ${script(botName)}\n`;
  out += `☆ﾟ.*･｡ﾟ☆ﾟ.*･｡ﾟ☆ﾟ.*･｡ﾟ☆ﾟ.*･｡ﾟ\n\n`;
  out += `☆ ${ownerName}\n`;
  out += `☆ ${prefix}  ·  ${plugins.size} cmds\n`;
  out += `☆ ${fmtUptime(Date.now() - db.stats.startedAt)}  ·  ${time}\n\n`;
  out += `☆ ${userRank(myCmds)}  ·  ${myCmds} used\n`;
  out += `☆ ${levelBar(myCmds)}\n\n`;
  for (const cat of sorted) {
    const [, label] = catInfo(cat);
    out += `☆ ${label}  (${cats[cat].length})\n`;
    for (const c of cats[cat].sort()) out += `  ☆ ${prefix}${c}\n`;
    out += `\n`;
  }
  out += `☆ ${prefix}menu <cat>\n`;
  out += `☆ ${prefix}menustyle\n`;
  out += `☆ ${GROUP_LINK}`;
  return out;
}

/* ─────── 🚀 SPACEX ─────── */
function renderSpaceX(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, cats, sorted } = ctx;
  let out = '';
  out += `╾━━━━━━━━━━━━━━━━━━━━━━━━━━━━━╼\n`;
  out += `    ${bold(botName)}\n`;
  out += `    🚀  launch ready\n`;
  out += `╾━━━━━━━━━━━━━━━━━━━━━━━━━━━━━╼\n\n`;
  out += `${ownerName}\n`;
  out += `prefix ${prefix}  ·  public\n`;
  out += `uptime ${fmtUptime(Date.now() - db.stats.startedAt)}\n`;
  out += `ram ${getMem()}\n`;
  out += `${plugins.size} commands\n`;
  out += `${time}\n\n`;
  out += `═══ PROFILE ═══\n`;
  out += `${userRank(myCmds)}\n`;
  out += `${myCmds} used\n`;
  out += `${levelBar(myCmds)}\n\n`;
  for (const cat of sorted) {
    const [, label] = catInfo(cat);
    out += `▌${label} (${cats[cat].length})\n`;
    for (const c of cats[cat].sort()) out += `▌ » ${prefix}${c}\n`;
    out += `\n`;
  }
  out += `${prefix}menu <cat>  ─  details\n`;
  out += `${prefix}menustyle  ─  change\n`;
  out += GROUP_LINK;
  return out;
}

/* ─────── 🕹️ ARCADE ─────── */
function renderArcade(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, cats, sorted } = ctx;
  let out = '';
  out += `▶ ●●●●●●●●●●●●●●●●●●●●●●●●●●●●\n`;
  out += `  🕹️  ${bold(botName)}\n`;
  out += `  ▶  INSERT COIN\n`;
  out += `▶ ●●●●●●●●●●●●●●●●●●●●●●●●●●●●\n\n`;
  out += `${ownerName}\n`;
  out += `prefix ${prefix}\n`;
  out += `uptime ${fmtUptime(Date.now() - db.stats.startedAt)}\n`;
  out += `ram ${getMem()}\n`;
  out += `${plugins.size} cmds\n`;
  out += `${time}\n\n`;
  out += `▶ HIGH SCORE\n`;
  out += `▶ ${userRank(myCmds)}\n`;
  out += `▶ ${myCmds} used\n`;
  out += `▶ ${levelBar(myCmds)}\n\n`;
  for (const cat of sorted) {
    const [, label] = catInfo(cat);
    out += `▶ ${label} (${cats[cat].length})\n`;
    for (const c of cats[cat].sort()) out += `  ▶ ${prefix}${c}\n`;
    out += `\n`;
  }
  out += `▶ ${prefix}menu <cat>\n`;
  out += `▶ ${prefix}menustyle\n`;
  out += `▶ ${GROUP_LINK}`;
  return out;
}

/* ─────── 🍃 BAMBOO ─────── */
function renderBamboo(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, cats, sorted } = ctx;
  let out = '';
  out += `\n  ${botName}\n`;
  out += `  ───────────────\n\n`;
  out += `  ${ownerName}\n`;
  out += `  prefix ${prefix}\n`;
  out += `  ${plugins.size} commands\n`;
  out += `  ${time}\n\n`;
  out += `  ${userRank(myCmds)}  ·  ${myCmds} used\n`;
  out += `  ${levelBar(myCmds)}\n\n`;
  for (const cat of sorted) {
    const [, label] = catInfo(cat);
    out += `  ${label}\n`;
    for (const c of cats[cat].sort()) out += `    · ${prefix}${c}\n`;
    out += `\n`;
  }
  out += `  ${prefix}menu <cat>\n`;
  out += `  ${prefix}menustyle\n`;
  out += `  ${GROUP_LINK}`;
  return out;
}

/* ─────── 🌈 SYNTHWAVE ─────── */
function renderSynthwave(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, cats, sorted } = ctx;
  let out = '';
  out += `▲▼▲▼▲▼▲▼▲▼▲▼▲▼▲▼▲▼▲▼▲▼▲▼▲▼\n`;
  out += `  ${fraktur(botName)}\n`;
  out += `  🌈  synthwave\n`;
  out += `▲▼▲▼▲▼▲▼▲▼▲▼▲▼▲▼▲▼▲▼▲▼▲▼▲▼\n\n`;
  out += `▲ ${ownerName}\n`;
  out += `▼ prefix ${prefix}\n`;
  out += `▲ uptime ${fmtUptime(Date.now() - db.stats.startedAt)}\n`;
  out += `▼ ram ${getMem()}\n`;
  out += `▲ ${plugins.size} cmds\n`;
  out += `▼ ${time}\n\n`;
  out += `◆ ${userRank(myCmds)}\n`;
  out += `◆ ${myCmds} used\n`;
  out += `◆ ${levelBar(myCmds)}\n\n`;
  for (const cat of sorted) {
    const [, label] = catInfo(cat);
    out += `▲ ${label} (${cats[cat].length})\n`;
    for (const c of cats[cat].sort()) out += `  ▼ ${prefix}${c}\n`;
    out += `\n`;
  }
  out += `▲ ${prefix}menu <cat>\n`;
  out += `▼ ${prefix}menustyle\n`;
  out += `▲ ${GROUP_LINK}`;
  return out;
}

/* ─────── 📓 NOTEBOOK ─────── */
function renderNotebook(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, cats, sorted } = ctx;
  let out = '';
  out += `📓 ────────────────────────\n`;
  out += `  ${botName}\n`;
  out += `  ${time}\n`;
  out += `─────────────────────────────\n\n`;
  out += `👤 ${ownerName}\n`;
  out += `⚙️ prefix ${prefix}\n`;
  out += `🔌 ${plugins.size} commands\n`;
  out += `⏱️ ${fmtUptime(Date.now() - db.stats.startedAt)}\n\n`;
  out += `🏅 ${userRank(myCmds)} · ${myCmds} used\n`;
  out += `${levelBar(myCmds)}\n\n`;
  for (const cat of sorted) {
    const [, label] = catInfo(cat);
    out += `┌─ ${label}\n`;
    for (const c of cats[cat].sort()) out += `│ ✎ ${prefix}${c}\n`;
    out += `└──────────────────\n\n`;
  }
  out += `${prefix}menu <cat>\n`;
  out += `${prefix}menustyle\n`;
  out += GROUP_LINK;
  return out;
}

/* ─────── 🌿 NATURE ─────── */
function renderNature(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, cats, sorted } = ctx;
  let out = '';
  out += `🌿 ━━━━━━━━━━━━━━━━━━━━━━ 🌿\n`;
  out += `  ${botName}\n`;
  out += `  🍃  fresh\n`;
  out += `🌿 ━━━━━━━━━━━━━━━━━━━━━━ 🌿\n\n`;
  out += `🌿 ${ownerName}\n`;
  out += `🍃 prefix ${prefix}\n`;
  out += `🌿 ${plugins.size} cmds\n`;
  out += `🍃 ${time}\n\n`;
  out += `🌿 ${userRank(myCmds)} · ${myCmds} used\n`;
  out += `🌿 ${levelBar(myCmds)}\n\n`;
  for (const cat of sorted) {
    const [, label] = catInfo(cat);
    out += `🌿 ${label}\n`;
    for (const c of cats[cat].sort()) out += `  ❦ ${prefix}${c}\n`;
    out += `\n`;
  }
  out += `🌿 ${prefix}menu <cat>\n`;
  out += `🍃 ${prefix}menustyle\n`;
  out += `🌿 ${GROUP_LINK}`;
  return out;
}

/* ─────── 🍭 PASTEL ─────── */
function renderPastel(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, cats, sorted } = ctx;
  let out = '';
  out += `♡ ━━━━━━━━━━━━━━━━━━━━━━ ♡\n`;
  out += `  ${botName}\n`;
  out += `  ♡  kawaii\n`;
  out += `♡ ━━━━━━━━━━━━━━━━━━━━━━ ♡\n\n`;
  out += `♡ ${ownerName}\n`;
  out += `♡ prefix ${prefix}\n`;
  out += `♡ ${plugins.size} cmds\n`;
  out += `♡ ${time}\n\n`;
  out += `♡ ${userRank(myCmds)}\n`;
  out += `♡ ${myCmds} used\n`;
  out += `♡ ${levelBar(myCmds)}\n\n`;
  for (const cat of sorted) {
    const [, label] = catInfo(cat);
    out += `♡ ${label} (${cats[cat].length})\n`;
    for (const c of cats[cat].sort()) out += `  ♡ ${prefix}${c}\n`;
    out += `\n`;
  }
  out += `♡ ${prefix}menu <cat>\n`;
  out += `♡ ${prefix}menustyle\n`;
  out += `♡ ${GROUP_LINK}`;
  return out;
}

/* ─────── ■ BAUHAUS ─────── */
function renderBauhaus(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, cats, sorted } = ctx;
  let out = '';
  out += `■◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼■\n`;
  out += `  ${bold(botName)}\n`;
  out += `  ◼  form\n`;
  out += `■◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼■\n\n`;
  out += `▪ ${ownerName}\n`;
  out += `▪ ${prefix}  ·  ${plugins.size} cmds\n`;
  out += `▪ ${fmtUptime(Date.now() - db.stats.startedAt)}\n`;
  out += `▪ ${time}\n\n`;
  out += `■ ${userRank(myCmds)}\n`;
  out += `■ ${myCmds} used\n`;
  out += `■ ${levelBar(myCmds)}\n\n`;
  for (const cat of sorted) {
    const [, label] = catInfo(cat);
    out += `■ ${label} (${cats[cat].length})\n`;
    for (const c of cats[cat].sort()) out += `  ▸ ${prefix}${c}\n`;
    out += `\n`;
  }
  out += `▪ ${prefix}menu <cat>\n`;
  out += `▪ ${prefix}menustyle\n`;
  out += `▪ ${GROUP_LINK}`;
  return out;
}

/* ─────── 📰 NEWSPAPER ─────── */
function renderNewspaper(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, day, date, cats, sorted } = ctx;
  let out = '';
  out += `═══════════════════════════════════\n`;
  out += `  ${bold(botName)}\n`;
  out += `  ${day}, ${date}\n`;
  out += `═══════════════════════════════════\n\n`;
  out += `📰 EDITION ${time}\n\n`;
  out += `Owner: ${ownerName}\n`;
  out += `Prefix: ${prefix}\n`;
  out += `Commands: ${plugins.size}\n`;
  out += `Uptime: ${fmtUptime(Date.now() - db.stats.startedAt)}\n\n`;
  out += `───────────────────────────────\n`;
  out += `YOUR STATS\n`;
  out += `───────────────────────────────\n`;
  out += `${userRank(myCmds)} · ${myCmds} used\n`;
  out += `${levelBar(myCmds)}\n\n`;
  for (const cat of sorted) {
    const [, label] = catInfo(cat);
    out += `▸ ${label}  (${cats[cat].length})\n`;
    for (const c of cats[cat].sort()) out += `   ${prefix}${c}\n`;
    out += `\n`;
  }
  out += `───────────────────────────────\n`;
  out += `${prefix}menu <cat>  ─  details\n`;
  out += `${prefix}menustyle  ─  change\n`;
  out += GROUP_LINK;
  return out;
}

/* ─────── 🌊 OCEAN ─────── */
function renderOcean(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, cats, sorted } = ctx;
  let out = '';
  out += `🌊 ≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈ 🌊\n`;
  out += `  ${botName}\n`;
  out += `  ~  calm\n`;
  out += `🌊 ≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈ 🌊\n\n`;
  out += `~ ${ownerName}\n`;
  out += `~ ${prefix}  ·  ${plugins.size} cmds\n`;
  out += `~ ${fmtUptime(Date.now() - db.stats.startedAt)}\n`;
  out += `~ ${time}\n\n`;
  out += `≈ ${userRank(myCmds)}  ·  ${myCmds} used\n`;
  out += `≈ ${levelBar(myCmds)}\n\n`;
  for (const cat of sorted) {
    const [, label] = catInfo(cat);
    out += `~ ${label} (${cats[cat].length})\n`;
    for (const c of cats[cat].sort()) out += `  ~ ${prefix}${c}\n`;
    out += `\n`;
  }
  out += `~ ${prefix}menu <cat>\n`;
  out += `~ ${prefix}menustyle\n`;
  out += `~ ${GROUP_LINK}`;
  return out;
}

/* ═══════════════ THEME REGISTRY ═══════════════ */
const THEMES = {
  christmas: { label: '🎄 Christmas', render: renderChristmas },
  snow: { label: '❄️ Snow', render: renderSnow },
  apple: { label: '🍎 Apple', render: renderApple },
  mono: { label: '🖤 Mono', render: renderMono },
  coffee: { label: '☕ Coffee', render: renderCoffee },
  starfield: { label: '⭐ Starfield', render: renderStarfield },
  y2k: { label: '🎧 Y2K', render: renderY2K },
  spacex: { label: '🚀 SpaceX', render: renderSpaceX },
  arcade: { label: '🕹️ Arcade', render: renderArcade },
  bamboo: { label: '🍃 Bamboo', render: renderBamboo },
  synthwave: { label: '🌈 Synthwave', render: renderSynthwave },
  notebook: { label: '📓 Notebook', render: renderNotebook },
  nature: { label: '🌿 Nature', render: renderNature },
  pastel: { label: '🍭 Pastel', render: renderPastel },
  bauhaus: { label: '■ Bauhaus', render: renderBauhaus },
  newspaper: { label: '📰 Newspaper', render: renderNewspaper },
  ocean: { label: '🌊 Ocean', render: renderOcean }
};

async function getTheme() {
  let name = DEFAULT_THEME;
  try { name = (await Promise.resolve(getBot()))?.menuTheme || DEFAULT_THEME; } catch {}
  return { name, theme: THEMES[name] || THEMES.christmas };
}

/* ═══════════════ MENU COMMAND ═══════════════ */
module.exports = [
  {
    command: 'menu',
    aliases: ['help', 'cmds', 'commands'],
    description: 'Show command menu',
    category: 'main',
    async run({ sock, from, sender, text, reply, config, plugins, msg }) {
      const { theme } = await getTheme();
      const prefix = config.prefix || '.';
      const botName = config.botName || 'KLAUS XMD';
      const ownerName = config.ownerName || 'Warrior Felix';

      const cats = {};
      for (const [n, p] of plugins) {
        if (n === 'menu') continue;
        const c = p.category || 'other';
        (cats[c] = cats[c] || []).push(n);
      }

      if (text?.trim()) {
        const cat = text.trim().toLowerCase();
        const list = (cats[cat] || []).sort();
        if (!list.length) {
          return reply(`❌ Unknown category: *${cat}*\n\nAvailable: ${Object.keys(cats).sort().join(', ')}`);
        }
        const [emoji, label] = catInfo(cat);
        let out = `${emoji} *${label}* (${list.length})\n\n`;
        for (const c of list) {
          const desc = plugins.get(c)?.description;
          out += `▸ \`${prefix}${c}\``;
          if (desc) out += `  ─  ${desc}`;
          out += '\n';
        }
        out += `\n👇 Tap below to join our group.`;
        return send(sock, from, 'menu', out, true);
      }

      const db = getDB();
      const lb = getLeaderboard();
      const myCmds = lb?.commands?.[sender] || 0;
      const { time, day, date } = getTimeInfo();
      const sorted = CAT_ORDER.filter((c) => cats[c])
        .concat(Object.keys(cats).filter((c) => !CAT_ORDER.includes(c)));

      const ctx = {
        botName, ownerName, prefix, plugins, db, myCmds,
        time, day, date, cats, sorted,
        pushName: msg?.pushName || 'friend'
      };

      const caption = theme.render(ctx);
      await send(sock, from, 'menu', caption, true);
    }
  },

  {
    command: 'menustyle',
    aliases: ['menutheme', 'theme'],
    description: 'Change the menu style',
    category: 'owner',
    owner: true,
    async run({ reply, args, isOwner, config }) {
      if (!isOwner) return reply('❌ Owner only.');
      const p = config?.prefix || '.';
      const pick = (args?.[0] || '').toLowerCase();
      const { name } = await getTheme();

      if (!THEMES[pick]) {
        let list = `🎨 *MENU STYLES*\n\n`;
        Object.entries(THEMES).forEach(([k, t]) => {
          const active = k === name ? ' ●' : '  ';
          list += `${active} \`${k}\`  ─  ${t.label}\n`;
        });
        list += `\nCurrent: *${name}*\n`;
        list += `Usage: \`${p}menustyle apple\``;
        return reply(list);
      }

      await Promise.resolve(setBot({ menuTheme: pick }));
      reply(`✅ Menu style changed to *${THEMES[pick].label}*.\n\nSend \`${p}menu\` to see it.`);
    }
  },

  {
    command: 'alive',
    aliases: ['status'],
    description: 'Bot status',
    category: 'main',
    async run({ sock, from, config, plugins, sender }) {
      const db = getDB();
      const lb = getLeaderboard();
      const myCmds = lb?.commands?.[sender] || 0;
      const { time, date } = getTimeInfo();
      const botName = config.botName || 'KLAUS XMD';

      const t =
`🎄━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━🎄
   ⭐ *${botName}* ⭐
   🎁 Christmas Edition 🎁
🎄━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━🎄

🔔 *BOT STATUS*
   ✅ State    · ONLINE
   ⏱️ Uptime   · ${fmtUptime(Date.now() - db.stats.startedAt)}
   🔌 Commands · ${plugins.size}
   ⚙️ Prefix   · \`${config.prefix || '.'}\`
   💾 Memory   · ${getMem()}
   🖥️ Host     · ${process.env.DYNO || os.platform()}
   🕒 Time     · ${time} · ${date}

🧦 *YOU*
   🏅 Rank · ${userRank(myCmds)}
   📈 Used · ${myCmds} commands

🎅 _${botName} · ${config.ownerName || 'Warrior Felix'}_`;

      await send(sock, from, 'alive', t, true);
    }
  },

  {
    command: 'ping',
    aliases: ['latency'],
    description: 'Ping',
    category: 'main',
    async run({ reply }) {
      const start = Date.now();
      await reply('🏓 Pinging...');
      const ms = Date.now() - start;
      const quality = ms < 100 ? 'EXCELLENT' : ms < 300 ? 'GOOD' : ms < 800 ? 'FAIR' : 'SLOW';
      reply(
`🎄━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━🎄
   ⭐ PONG ⭐
🎄━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━🎄

   ⚡ Speed   · ${ms}ms
   📶 Quality · ${quality}`
      );
    }
  },

  {
    command: 'uptime',
    description: 'Uptime',
    category: 'main',
    async run({ sock, from, config }) {
      const db = getDB();
      const s = Math.floor((Date.now() - db.stats.startedAt) / 1000);
      const t =
`🎄━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━🎄
   ⏱️ UPTIME ⏱️
🎄━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━🎄

   📅 Days    · ${Math.floor(s / 86400)}
   🕐 Hours   · ${Math.floor((s % 86400) / 3600)}
   ⏲️ Minutes · ${Math.floor((s % 3600) / 60)}
   ⏳ Seconds · ${s % 60}

🎅 _${config.botName || 'KLAUS XMD'}_`;
      await send(sock, from, 'alive', t, true);
    }
  },

  {
    command: 'repo',
    aliases: ['github', 'source'],
    description: 'Repository',
    category: 'main',
    async run({ sock, from, config }) {
      const p = config.prefix || '.';
      const t =
`🎄━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━🎄
   🎁 REPOSITORY 🎁
🎄━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━🎄

   🔗 ${config.repo || DEFAULT_REPO}
   ⭐ ${p}star
   🍴 ${p}fork
   🐞 ${p}issues

🎅 _${config.ownerName || 'Warrior Felix'}_`;
      await send(sock, from, 'repo', t, true);
    }
  },

  { command: 'star', category: 'main', description: 'Star repo',
    async run({ reply, config }) { reply(`⭐ *STAR THE REPO*\n${config.repo || DEFAULT_REPO}/stargazers`); } },
  { command: 'fork', category: 'main', description: 'Fork repo',
    async run({ reply, config }) { reply(`🍴 *FORK THE REPO*\n${config.repo || DEFAULT_REPO}/fork`); } },
  { command: 'issues', category: 'main', description: 'Report bugs',
    async run({ reply, config }) { reply(`🐞 *REPORT AN ISSUE*\n${config.repo || DEFAULT_REPO}/issues/new`); } }
];
