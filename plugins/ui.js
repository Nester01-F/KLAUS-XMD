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
    h < 5 ? ['🌙', 'GOOD NIGHT'] :
    h < 12 ? ['🌅', 'GOOD MORNING'] :
    h < 17 ? ['☀️', 'GOOD AFTERNOON'] :
    h < 21 ? ['🌆', 'GOOD EVENING'] : ['🌙', 'GOOD NIGHT'];
  return `${emoji} ${word}, ${name}`;
}

async function fetchFirst(sources, t = 5000) {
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
    } catch {}
  }
  return null;
}

async function send(sock, from, key, caption, withGroupButton = false) {
  let buf = null;
  try { buf = await fetchFirst(IMAGES[key] || []); } catch {}

  if (buf && withGroupButton) {
    try {
      await sock.sendMessage(from, {
        image: buf,
        caption,
        contextInfo: {
          externalAdReply: {
            title: 'JOIN KLAUS XMD',
            body: 'Tap to open group',
            sourceUrl: GROUP_LINK,
            mediaType: 1
          }
        }
      });
      return;
    } catch {}
  }

  if (buf) {
    try {
      await sock.sendMessage(from, { image: buf, caption });
      return;
    } catch {}
  }

  try {
    await sock.sendMessage(from, { text: caption });
  } catch (e) {
    console.error('[ui] text failed:', e.message);
  }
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
   THEME RENDERERS
   ═══════════════════════════════════════════════════════════════ */

function renderChristmas(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, day, cats, sorted, pushName } = ctx;
  const hour = Number(new Date().toLocaleString('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }));
  const greetLine =
    hour < 5  ? 'SILENT NIGHT, WARRIOR' :
    hour < 12 ? 'MERRY CHRISTMAS MORNING' :
    hour < 17 ? 'FESTIVE AFTERNOON' :
    hour < 21 ? 'CHRISTMAS EVENING' : 'COZY CHRISTMAS NIGHT';

  let out = '';
  out += `🎄━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━🎄\n`;
  out += `      ⭐ *${botName.toUpperCase()}* ⭐\n`;
  out += `         🎁 CHRISTMAS EDITION 🎁\n`;
  out += `🎄━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━🎄\n\n`;
  out += `➤ ${greetLine}\n`;
  out += `➤ HO HO HO, ${(pushName || 'FRIEND').toUpperCase()}!\n\n`;
  out += `🔔 ═══ SYSTEM ═══\n`;
  out += `➤ OWNER    ${ownerName.toUpperCase()}\n`;
  out += `➤ PREFIX   ${prefix}\n`;
  out += `➤ UPTIME   ${fmtUptime(Date.now() - db.stats.startedAt).toUpperCase()}\n`;
  out += `➤ RAM      ${getMem()}\n`;
  out += `➤ CMDS     ${plugins.size}\n`;
  out += `➤ TIME     ${time} · ${day.toUpperCase()}\n\n`;
  out += `🧦 ═══ YOUR STOCKING ═══\n`;
  out += `➤ RANK     ${userRank(myCmds)}\n`;
  out += `➤ USED     ${myCmds} COMMANDS\n`;
  out += `➤ LEVEL    ${levelBar(myCmds)}\n\n`;
  out += `🎁━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━🎁\n\n`;

  for (const cat of sorted) {
    const [emoji, label] = catInfo(cat);
    const cmds = cats[cat].sort();
    out += `🎄 ${emoji} ═══ ${label.toUpperCase()} ═══ 🎄 _(${cmds.length})_\n`;
    for (const c of cmds) out += `➤ ${prefix}${c.toUpperCase()}\n`;
    out += `\n`;
  }

  out += `🎄━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━🎄\n`;
  out += `➤ ${prefix}MENU <CAT> — DETAILS\n`;
  out += `➤ ${prefix}MENUSTYLE — CHANGE LOOK\n`;
  out += `➤ ${GROUP_LINK}\n`;
  out += `🎄━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━🎄\n\n`;
  out += `🎅 MERRY CHRISTMAS · ${botName.toUpperCase()} · ${ownerName.toUpperCase()}`;
  return out;
}

function renderSnow(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, day, cats, sorted, pushName } = ctx;
  let out = '';
  out += `❄️ ⋆ ❄️ ⋆ ❄️ ⋆ ❄️ ⋆ ❄️ ⋆ ❄️ ⋆ ❄️\n`;
  out += `      ❄️ *${botName.toUpperCase()}* ❄️\n`;
  out += `         ⛄ WINTER EDITION\n`;
  out += `❄️ ⋆ ❄️ ⋆ ❄️ ⋆ ❄️ ⋆ ❄️ ⋆ ❄️ ⋆ ❄️\n\n`;
  out += `➤ ${greeting(pushName)}\n`;
  out += `➤ LET IT SNOW, LET IT SNOW!\n\n`;
  out += `❄️ ═══ SYSTEM ═══\n`;
  out += `➤ OWNER    ${ownerName.toUpperCase()}\n`;
  out += `➤ PREFIX   ${prefix}\n`;
  out += `➤ UPTIME   ${fmtUptime(Date.now() - db.stats.startedAt).toUpperCase()}\n`;
  out += `➤ RAM      ${getMem()}\n`;
  out += `➤ CMDS     ${plugins.size}\n`;
  out += `➤ TIME     ${time} · ${day.toUpperCase()}\n\n`;
  out += `⛄ ═══ YOUR PROFILE ═══\n`;
  out += `➤ RANK     ${userRank(myCmds)}\n`;
  out += `➤ USED     ${myCmds} COMMANDS\n`;
  out += `➤ LEVEL    ${levelBar(myCmds)}\n\n`;
  out += `❄️━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━❄️\n\n`;

  for (const cat of sorted) {
    const [emoji, label] = catInfo(cat);
    const cmds = cats[cat].sort();
    out += `❄️ ${emoji} ═══ ${label.toUpperCase()} ═══ _(${cmds.length})_\n`;
    for (const c of cmds) out += `➤ ${prefix}${c.toUpperCase()}\n`;
    out += `\n`;
  }

  out += `❄️━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━❄️\n`;
  out += `➤ ${prefix}MENU <CAT>\n`;
  out += `➤ ${prefix}MENUSTYLE\n`;
  out += `➤ ${GROUP_LINK}\n`;
  out += `❄️━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━❄️\n\n`;
  out += `❄️ STAY FROSTY · ${botName.toUpperCase()}`;
  return out;
}

function renderApple(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, day, date, cats, sorted, pushName } = ctx;
  const sections = [];
  sections.push(
`⚡ *${botName.toUpperCase()}*\n\n` +
`➤ ${greeting(pushName)}\n` +
`➤ THINK DIFFERENT\n\n` +
`➤ OWNER    *${ownerName.toUpperCase()}*\n` +
`➤ PREFIX   ${prefix}\n` +
`➤ UPTIME   ${fmtUptime(Date.now() - db.stats.startedAt).toUpperCase()}\n` +
`➤ RAM      ${getMem()}\n` +
`➤ CMDS     ${plugins.size}\n` +
`➤ TIME     ${time} · ${day.toUpperCase()} · ${date}`
  );
  sections.push(
`📊 ═══ YOUR PROFILE ═══\n` +
`➤ RANK     *${userRank(myCmds)}*\n` +
`➤ USED     *${myCmds}* COMMANDS\n` +
`➤ LEVEL    ${levelBar(myCmds)}`
  );
  for (const cat of sorted) {
    const [emoji, label] = catInfo(cat);
    const cmds = cats[cat].sort();
    sections.push(
`${emoji} ═══ ${label.toUpperCase()} ═══ · ${cmds.length}\n` +
cmds.map(c => `➤ ${prefix}${c.toUpperCase()}`).join('\n')
    );
  }
  sections.push(
`💡 ${prefix}MENU <CAT> — DETAILS\n` +
`🎨 ${prefix}MENUSTYLE — CHANGE LOOK\n` +
`📢 ${GROUP_LINK}`
  );
  return sections.join('\n\n');
}

function renderMono(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, day, date, cats, sorted } = ctx;
  let out = '';
  out += `██████████████████████████████████████\n`;
  out += `   ${botName.toUpperCase()}\n`;
  out += `██████████████████████████████████████\n\n`;
  out += `➤ OWNER    ${ownerName.toUpperCase()}\n`;
  out += `➤ PREFIX   ${prefix}\n`;
  out += `➤ UPTIME   ${fmtUptime(Date.now() - db.stats.startedAt).toUpperCase()}\n`;
  out += `➤ RAM      ${getMem()}\n`;
  out += `➤ CMDS     ${plugins.size}\n`;
  out += `➤ TIME     ${time} · ${day.toUpperCase()} · ${date}\n\n`;
  out += `──────────────────────────────────────\n`;
  out += `➤ ${userRank(myCmds)} · ${myCmds} USED\n`;
  out += `➤ ${levelBar(myCmds)}\n`;
  out += `──────────────────────────────────────\n\n`;
  for (const cat of sorted) {
    const [, label] = catInfo(cat);
    out += `═══ ${label.toUpperCase()} ═══ ${cats[cat].length}\n`;
    for (const c of cats[cat].sort()) out += `➤ ${prefix}${c.toUpperCase()}\n`;
    out += `\n`;
  }
  out += `➤ ${prefix}MENU <CAT> — DETAILS\n`;
  out += `➤ ${prefix}MENUSTYLE — CHANGE LOOK\n`;
  out += `➤ ${GROUP_LINK}`;
  return out;
}

function renderCoffee(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, day, date, cats, sorted, pushName } = ctx;
  let out = '';
  out += `☕ ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`;
  out += `  ☕ ${botName.toUpperCase()}\n`;
  out += `  ☕ BREWED FRESH\n`;
  out += `☕ ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n`;
  out += `➤ ${greeting(pushName)}\n`;
  out += `➤ SLOW MORNINGS, WARM COFFEE\n\n`;
  out += `☕ ═══ SYSTEM ═══\n`;
  out += `➤ OWNER    ${ownerName.toUpperCase()}\n`;
  out += `➤ PREFIX   ${prefix}\n`;
  out += `➤ UPTIME   ${fmtUptime(Date.now() - db.stats.startedAt).toUpperCase()}\n`;
  out += `➤ RAM      ${getMem()}\n`;
  out += `➤ CMDS     ${plugins.size}\n`;
  out += `➤ TIME     ${time} · ${day.toUpperCase()} · ${date}\n\n`;
  out += `➤ ${userRank(myCmds)} · ${myCmds} USED\n`;
  out += `➤ ${levelBar(myCmds)}\n\n`;
  for (const cat of sorted) {
    const [, label] = catInfo(cat);
    out += `┌─ ☕ ${label.toUpperCase()}\n`;
    for (const c of cats[cat].sort()) out += `│ ➤ ${prefix}${c.toUpperCase()}\n`;
    out += `└─────────────────────\n\n`;
  }
  out += `☕ ${prefix}MENU <CAT> — DETAILS\n`;
  out += `☕ ${prefix}MENUSTYLE — CHANGE LOOK\n`;
  out += `☕ ${GROUP_LINK}`;
  return out;
}

function renderStarfield(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, cats, sorted, pushName } = ctx;
  let out = '';
  out += `✦ ⋆ ｡ ˚ ✦ ⋆ ｡ ˚ ✦ ⋆ ｡ ˚ ✦ ⋆ ｡ ˚ ✦\n`;
  out += `  ⋆ *${botName.toUpperCase()}* ⋆\n`;
  out += `✦ ⋆ ｡ ˚ ✦ ⋆ ｡ ˚ ✦ ⋆ ｡ ˚ ✦ ⋆ ｡ ˚ ✦\n\n`;
  out += `➤ ${greeting(pushName)}\n`;
  out += `➤ WRITTEN IN THE STARS\n\n`;
  out += `➤ OWNER    ${ownerName.toUpperCase()}\n`;
  out += `➤ PREFIX   ${prefix}\n`;
  out += `➤ UPTIME   ${fmtUptime(Date.now() - db.stats.startedAt).toUpperCase()}\n`;
  out += `➤ RAM      ${getMem()}\n`;
  out += `➤ CMDS     ${plugins.size}\n`;
  out += `➤ TIME     ${time}\n\n`;
  out += `➤ RANK     ${userRank(myCmds)}\n`;
  out += `➤ USED     ${myCmds}\n`;
  out += `➤ LEVEL    ${levelBar(myCmds)}\n\n`;
  for (const cat of sorted) {
    const [, label] = catInfo(cat);
    out += `✦ ═══ ${label.toUpperCase()} ═══ ${cats[cat].length}\n`;
    for (const c of cats[cat].sort()) out += `➤ ${prefix}${c.toUpperCase()}\n`;
    out += `\n`;
  }
  out += `➤ ${prefix}MENU <CAT>\n`;
  out += `➤ ${prefix}MENUSTYLE\n`;
  out += `➤ ${GROUP_LINK}`;
  return out;
}

function renderY2K(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, cats, sorted } = ctx;
  let out = '';
  out += `☆ﾟ.*･｡ﾟ☆ﾟ.*･｡ﾟ☆ﾟ.*･｡ﾟ☆ﾟ.*･｡ﾟ\n`;
  out += `  ☆ *${botName.toUpperCase()}* ☆\n`;
  out += `☆ﾟ.*･｡ﾟ☆ﾟ.*･｡ﾟ☆ﾟ.*･｡ﾟ☆ﾟ.*･｡ﾟ\n\n`;
  out += `➤ OWNER    ${ownerName.toUpperCase()}\n`;
  out += `➤ PREFIX   ${prefix}\n`;
  out += `➤ UPTIME   ${fmtUptime(Date.now() - db.stats.startedAt).toUpperCase()}\n`;
  out += `➤ RAM      ${getMem()}\n`;
  out += `➤ CMDS     ${plugins.size}\n`;
  out += `➤ TIME     ${time}\n\n`;
  out += `➤ ${userRank(myCmds)} · ${myCmds} USED\n`;
  out += `➤ ${levelBar(myCmds)}\n\n`;
  for (const cat of sorted) {
    const [, label] = catInfo(cat);
    out += `☆ ═══ ${label.toUpperCase()} ═══ ${cats[cat].length}\n`;
    for (const c of cats[cat].sort()) out += `➤ ${prefix}${c.toUpperCase()}\n`;
    out += `\n`;
  }
  out += `➤ ${prefix}MENU <CAT>\n`;
  out += `➤ ${prefix}MENUSTYLE\n`;
  out += `➤ ${GROUP_LINK}`;
  return out;
}

function renderSpaceX(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, cats, sorted } = ctx;
  let out = '';
  out += `╾━━━━━━━━━━━━━━━━━━━━━━━━━━━━━╼\n`;
  out += `    🚀 ${botName.toUpperCase()}\n`;
  out += `    🚀 LAUNCH READY\n`;
  out += `╾━━━━━━━━━━━━━━━━━━━━━━━━━━━━━╼\n\n`;
  out += `➤ OWNER    ${ownerName.toUpperCase()}\n`;
  out += `➤ PREFIX   ${prefix}\n`;
  out += `➤ UPTIME   ${fmtUptime(Date.now() - db.stats.startedAt).toUpperCase()}\n`;
  out += `➤ RAM      ${getMem()}\n`;
  out += `➤ CMDS     ${plugins.size}\n`;
  out += `➤ TIME     ${time}\n\n`;
  out += `═══ PROFILE ═══\n`;
  out += `➤ ${userRank(myCmds)}\n`;
  out += `➤ ${myCmds} USED\n`;
  out += `➤ ${levelBar(myCmds)}\n\n`;
  for (const cat of sorted) {
    const [, label] = catInfo(cat);
    out += `═══ ${label.toUpperCase()} ═══ ${cats[cat].length}\n`;
    for (const c of cats[cat].sort()) out += `➤ ${prefix}${c.toUpperCase()}\n`;
    out += `\n`;
  }
  out += `➤ ${prefix}MENU <CAT> — DETAILS\n`;
  out += `➤ ${prefix}MENUSTYLE — CHANGE\n`;
  out += `➤ ${GROUP_LINK}`;
  return out;
}

function renderArcade(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, cats, sorted } = ctx;
  let out = '';
  out += `▶ ●●●●●●●●●●●●●●●●●●●●●●●●●●●●\n`;
  out += `   🕹️ ${botName.toUpperCase()}\n`;
  out += `   ▶ INSERT COIN\n`;
  out += `▶ ●●●●●●●●●●●●●●●●●●●●●●●●●●●●\n\n`;
  out += `➤ OWNER    ${ownerName.toUpperCase()}\n`;
  out += `➤ PREFIX   ${prefix}\n`;
  out += `➤ UPTIME   ${fmtUptime(Date.now() - db.stats.startedAt).toUpperCase()}\n`;
  out += `➤ RAM      ${getMem()}\n`;
  out += `➤ CMDS     ${plugins.size}\n`;
  out += `➤ TIME     ${time}\n\n`;
  out += `▶ HIGH SCORE\n`;
  out += `➤ ${userRank(myCmds)}\n`;
  out += `➤ ${myCmds} USED\n`;
  out += `➤ ${levelBar(myCmds)}\n\n`;
  for (const cat of sorted) {
    const [, label] = catInfo(cat);
    out += `▶ ═══ ${label.toUpperCase()} ═══ ${cats[cat].length}\n`;
    for (const c of cats[cat].sort()) out += `➤ ${prefix}${c.toUpperCase()}\n`;
    out += `\n`;
  }
  out += `➤ ${prefix}MENU <CAT>\n`;
  out += `➤ ${prefix}MENUSTYLE\n`;
  out += `➤ ${GROUP_LINK}`;
  return out;
}

function renderBamboo(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, cats, sorted } = ctx;
  let out = '';
  out += `\n  🍃 ${botName.toUpperCase()}\n`;
  out += `  ───────────────\n\n`;
  out += `➤ OWNER    ${ownerName.toUpperCase()}\n`;
  out += `➤ PREFIX   ${prefix}\n`;
  out += `➤ UPTIME   ${fmtUptime(Date.now() - db.stats.startedAt).toUpperCase()}\n`;
  out += `➤ RAM      ${getMem()}\n`;
  out += `➤ CMDS     ${plugins.size}\n`;
  out += `➤ TIME     ${time}\n\n`;
  out += `➤ ${userRank(myCmds)} · ${myCmds} USED\n`;
  out += `➤ ${levelBar(myCmds)}\n\n`;
  for (const cat of sorted) {
    const [, label] = catInfo(cat);
    out += `  ═══ ${label.toUpperCase()} ═══\n`;
    for (const c of cats[cat].sort()) out += `    ➤ ${prefix}${c.toUpperCase()}\n`;
    out += `\n`;
  }
  out += `  ➤ ${prefix}MENU <CAT>\n`;
  out += `  ➤ ${prefix}MENUSTYLE\n`;
  out += `  ➤ ${GROUP_LINK}`;
  return out;
}

function renderSynthwave(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, cats, sorted } = ctx;
  let out = '';
  out += `▲▼▲▼▲▼▲▼▲▼▲▼▲▼▲▼▲▼▲▼▲▼▲▼▲▼\n`;
  out += `   🌈 ${botName.toUpperCase()}\n`;
  out += `   🌈 SYNTHWAVE\n`;
  out += `▲▼▲▼▲▼▲▼▲▼▲▼▲▼▲▼▲▼▲▼▲▼▲▼▲▼\n\n`;
  out += `➤ OWNER    ${ownerName.toUpperCase()}\n`;
  out += `➤ PREFIX   ${prefix}\n`;
  out += `➤ UPTIME   ${fmtUptime(Date.now() - db.stats.startedAt).toUpperCase()}\n`;
  out += `➤ RAM      ${getMem()}\n`;
  out += `➤ CMDS     ${plugins.size}\n`;
  out += `➤ TIME     ${time}\n\n`;
  out += `➤ ${userRank(myCmds)}\n`;
  out += `➤ ${myCmds} USED\n`;
  out += `➤ ${levelBar(myCmds)}\n\n`;
  for (const cat of sorted) {
    const [, label] = catInfo(cat);
    out += `▲ ═══ ${label.toUpperCase()} ═══ ${cats[cat].length}\n`;
    for (const c of cats[cat].sort()) out += `➤ ${prefix}${c.toUpperCase()}\n`;
    out += `\n`;
  }
  out += `➤ ${prefix}MENU <CAT>\n`;
  out += `➤ ${prefix}MENUSTYLE\n`;
  out += `➤ ${GROUP_LINK}`;
  return out;
}

function renderNotebook(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, cats, sorted } = ctx;
  let out = '';
  out += `📓 ────────────────────────\n`;
  out += `  📓 ${botName.toUpperCase()}\n`;
  out += `  📓 ${time}\n`;
  out += `─────────────────────────────\n\n`;
  out += `➤ OWNER    ${ownerName.toUpperCase()}\n`;
  out += `➤ PREFIX   ${prefix}\n`;
  out += `➤ UPTIME   ${fmtUptime(Date.now() - db.stats.startedAt).toUpperCase()}\n`;
  out += `➤ RAM      ${getMem()}\n`;
  out += `➤ CMDS     ${plugins.size}\n\n`;
  out += `➤ ${userRank(myCmds)} · ${myCmds} USED\n`;
  out += `➤ ${levelBar(myCmds)}\n\n`;
  for (const cat of sorted) {
    const [, label] = catInfo(cat);
    out += `┌─ 📓 ${label.toUpperCase()}\n`;
    for (const c of cats[cat].sort()) out += `│ ➤ ${prefix}${c.toUpperCase()}\n`;
    out += `└──────────────────\n\n`;
  }
  out += `➤ ${prefix}MENU <CAT>\n`;
  out += `➤ ${prefix}MENUSTYLE\n`;
  out += `➤ ${GROUP_LINK}`;
  return out;
}

function renderNature(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, cats, sorted } = ctx;
  let out = '';
  out += `🌿 ━━━━━━━━━━━━━━━━━━━━━━ 🌿\n`;
  out += `   🍃 ${botName.toUpperCase()}\n`;
  out += `   🍃 FRESH\n`;
  out += `🌿 ━━━━━━━━━━━━━━━━━━━━━━ 🌿\n\n`;
  out += `➤ OWNER    ${ownerName.toUpperCase()}\n`;
  out += `➤ PREFIX   ${prefix}\n`;
  out += `➤ UPTIME   ${fmtUptime(Date.now() - db.stats.startedAt).toUpperCase()}\n`;
  out += `➤ RAM      ${getMem()}\n`;
  out += `➤ CMDS     ${plugins.size}\n`;
  out += `➤ TIME     ${time}\n\n`;
  out += `➤ ${userRank(myCmds)} · ${myCmds} USED\n`;
  out += `➤ ${levelBar(myCmds)}\n\n`;
  for (const cat of sorted) {
    const [, label] = catInfo(cat);
    out += `🌿 ═══ ${label.toUpperCase()} ═══\n`;
    for (const c of cats[cat].sort()) out += `➤ ${prefix}${c.toUpperCase()}\n`;
    out += `\n`;
  }
  out += `➤ ${prefix}MENU <CAT>\n`;
  out += `➤ ${prefix}MENUSTYLE\n`;
  out += `➤ ${GROUP_LINK}`;
  return out;
}

function renderPastel(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, cats, sorted } = ctx;
  let out = '';
  out += `♡ ━━━━━━━━━━━━━━━━━━━━━━ ♡\n`;
  out += `   🍭 ${botName.toUpperCase()}\n`;
  out += `   🍭 KAWAII\n`;
  out += `♡ ━━━━━━━━━━━━━━━━━━━━━━ ♡\n\n`;
  out += `➤ OWNER    ${ownerName.toUpperCase()}\n`;
  out += `➤ PREFIX   ${prefix}\n`;
  out += `➤ UPTIME   ${fmtUptime(Date.now() - db.stats.startedAt).toUpperCase()}\n`;
  out += `➤ RAM      ${getMem()}\n`;
  out += `➤ CMDS     ${plugins.size}\n`;
  out += `➤ TIME     ${time}\n\n`;
  out += `➤ ${userRank(myCmds)}\n`;
  out += `➤ ${myCmds} USED\n`;
  out += `➤ ${levelBar(myCmds)}\n\n`;
  for (const cat of sorted) {
    const [, label] = catInfo(cat);
    out += `♡ ═══ ${label.toUpperCase()} ═══ ${cats[cat].length}\n`;
    for (const c of cats[cat].sort()) out += `➤ ${prefix}${c.toUpperCase()}\n`;
    out += `\n`;
  }
  out += `➤ ${prefix}MENU <CAT>\n`;
  out += `➤ ${prefix}MENUSTYLE\n`;
  out += `➤ ${GROUP_LINK}`;
  return out;
}

function renderBauhaus(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, cats, sorted } = ctx;
  let out = '';
  out += `■◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼■\n`;
  out += `   ■ ${botName.toUpperCase()}\n`;
  out += `   ■ FORM\n`;
  out += `■◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼◼■\n\n`;
  out += `➤ OWNER    ${ownerName.toUpperCase()}\n`;
  out += `➤ PREFIX   ${prefix}\n`;
  out += `➤ UPTIME   ${fmtUptime(Date.now() - db.stats.startedAt).toUpperCase()}\n`;
  out += `➤ RAM      ${getMem()}\n`;
  out += `➤ CMDS     ${plugins.size}\n`;
  out += `➤ TIME     ${time}\n\n`;
  out += `➤ ${userRank(myCmds)}\n`;
  out += `➤ ${myCmds} USED\n`;
  out += `➤ ${levelBar(myCmds)}\n\n`;
  for (const cat of sorted) {
    const [, label] = catInfo(cat);
    out += `■ ═══ ${label.toUpperCase()} ═══ ${cats[cat].length}\n`;
    for (const c of cats[cat].sort()) out += `➤ ${prefix}${c.toUpperCase()}\n`;
    out += `\n`;
  }
  out += `➤ ${prefix}MENU <CAT>\n`;
  out += `➤ ${prefix}MENUSTYLE\n`;
  out += `➤ ${GROUP_LINK}`;
  return out;
}

function renderNewspaper(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, day, date, cats, sorted } = ctx;
  let out = '';
  out += `═══════════════════════════════════\n`;
  out += `  📰 ${botName.toUpperCase()}\n`;
  out += `  ${day.toUpperCase()}, ${date}\n`;
  out += `═══════════════════════════════════\n\n`;
  out += `📰 EDITION ${time}\n\n`;
  out += `➤ OWNER    ${ownerName.toUpperCase()}\n`;
  out += `➤ PREFIX   ${prefix}\n`;
  out += `➤ CMDS     ${plugins.size}\n`;
  out += `➤ UPTIME   ${fmtUptime(Date.now() - db.stats.startedAt).toUpperCase()}\n\n`;
  out += `───────────────────────────────\n`;
  out += `📰 YOUR STATS\n`;
  out += `───────────────────────────────\n`;
  out += `➤ ${userRank(myCmds)} · ${myCmds} USED\n`;
  out += `➤ ${levelBar(myCmds)}\n\n`;
  for (const cat of sorted) {
    const [, label] = catInfo(cat);
    out += `═══ ${label.toUpperCase()} ═══ ${cats[cat].length}\n`;
    for (const c of cats[cat].sort()) out += `➤ ${prefix}${c.toUpperCase()}\n`;
    out += `\n`;
  }
  out += `───────────────────────────────\n`;
  out += `➤ ${prefix}MENU <CAT> — DETAILS\n`;
  out += `➤ ${prefix}MENUSTYLE — CHANGE\n`;
  out += `➤ ${GROUP_LINK}`;
  return out;
}

function renderOcean(ctx) {
  const { botName, ownerName, prefix, plugins, db, myCmds, time, cats, sorted } = ctx;
  let out = '';
  out += `🌊 ≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈ 🌊\n`;
  out += `   🌊 ${botName.toUpperCase()}\n`;
  out += `   🌊 CALM\n`;
  out += `🌊 ≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈≈ 🌊\n\n`;
  out += `➤ OWNER    ${ownerName.toUpperCase()}\n`;
  out += `➤ PREFIX   ${prefix}\n`;
  out += `➤ UPTIME   ${fmtUptime(Date.now() - db.stats.startedAt).toUpperCase()}\n`;
  out += `➤ RAM      ${getMem()}\n`;
  out += `➤ CMDS     ${plugins.size}\n`;
  out += `➤ TIME     ${time}\n\n`;
  out += `➤ ${userRank(myCmds)} · ${myCmds} USED\n`;
  out += `➤ ${levelBar(myCmds)}\n\n`;
  for (const cat of sorted) {
    const [, label] = catInfo(cat);
    out += `🌊 ═══ ${label.toUpperCase()} ═══ ${cats[cat].length}\n`;
    for (const c of cats[cat].sort()) out += `➤ ${prefix}${c.toUpperCase()}\n`;
    out += `\n`;
  }
  out += `➤ ${prefix}MENU <CAT>\n`;
  out += `➤ ${prefix}MENUSTYLE\n`;
  out += `➤ ${GROUP_LINK}`;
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

/* ═══════════════ COMMANDS ═══════════════ */
module.exports = [
  {
    command: 'menu',
    aliases: ['help', 'cmds', 'commands'],
    description: 'Show command menu',
    category: 'main',
    async run({ sock, from, sender, text, reply, config, plugins, msg }) {
      try {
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
            return reply(`❌ UNKNOWN CATEGORY: ${cat.toUpperCase()}\n\nAVAILABLE: ${Object.keys(cats).sort().map(c => c.toUpperCase()).join(', ')}`);
          }
          const [emoji, label] = catInfo(cat);
          let out = `➤ ${emoji} ═══ ${label.toUpperCase()} ═══ (${list.length})\n\n`;
          for (const c of list) {
            const desc = plugins.get(c)?.description;
            out += `➤ ${prefix}${c.toUpperCase()}`;
            if (desc) out += `  ─  ${desc.toUpperCase()}`;
            out += '\n';
          }
          out += `\n➤ TAP BELOW TO JOIN OUR GROUP`;
          return await send(sock, from, 'menu', out, true);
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
      } catch (e) {
        console.error('[menu] error:', e.message, e.stack);
        try { await reply(`❌ MENU ERROR: ${e.message.toUpperCase()}\n\nCOMMANDS: ${plugins.size}\nPREFIX: ${config.prefix}`); } catch {}
      }
    }
  },

  {
    command: 'menustyle',
    aliases: ['menutheme', 'theme'],
    description: 'Change the menu style',
    category: 'owner',
    owner: true,
    async run({ reply, args, isOwner, config }) {
      try {
        if (!isOwner) return reply('❌ OWNER ONLY.');
        const p = config?.prefix || '.';
        const pick = (args?.[0] || '').toLowerCase();
        const { name } = await getTheme();

        if (!THEMES[pick]) {
          let list = `🎨 ═══ MENU STYLES ═══\n\n`;
          Object.entries(THEMES).forEach(([k, t]) => {
            const active = k === name ? ' ●' : '  ';
            list += `${active} ➤ ${k.toUpperCase()}  ─  ${t.label}\n`;
          });
          list += `\n➤ CURRENT: *${name.toUpperCase()}*\n`;
          list += `➤ USAGE: ${p}menustyle apple`;
          return reply(list);
        }

        await Promise.resolve(setBot({ menuTheme: pick }));
        reply(`✅ MENU STYLE CHANGED TO *${THEMES[pick].label.toUpperCase()}*\n\nSEND ${p}MENU TO SEE IT.`);
      } catch (e) {
        console.error('[menustyle] error:', e.message);
        reply(`❌ ERROR: ${e.message.toUpperCase()}`);
      }
    }
  },

  {
    command: 'alive',
    aliases: ['status'],
    description: 'Bot status',
    category: 'main',
    async run({ sock, from, config, plugins, sender }) {
      try {
        const db = getDB();
        const lb = getLeaderboard();
        const myCmds = lb?.commands?.[sender] || 0;
        const { time, date } = getTimeInfo();
        const botName = config.botName || 'KLAUS XMD';

        const t =
`🎄━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━🎄
   ⭐ *${botName.toUpperCase()}* ⭐
   🎁 CHRISTMAS EDITION 🎁
🎄━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━🎄

🔔 ═══ BOT STATUS ═══
➤ STATE    ONLINE
➤ UPTIME   ${fmtUptime(Date.now() - db.stats.startedAt).toUpperCase()}
➤ COMMANDS ${plugins.size}
➤ PREFIX   ${config.prefix || '.'}
➤ MEMORY   ${getMem()}
➤ HOST     ${(process.env.DYNO || os.platform()).toUpperCase()}
➤ TIME     ${time} · ${date}

🧦 ═══ YOU ═══
➤ RANK  ${userRank(myCmds)}
➤ USED  ${myCmds} COMMANDS

🎅 _${botName.toUpperCase()} · ${(config.ownerName || 'Warrior Felix').toUpperCase()}_`;

        await send(sock, from, 'alive', t, true);
      } catch (e) {
        console.error('[alive] error:', e.message);
        try { await sock.sendMessage(from, { text: `❌ ALIVE ERROR: ${e.message.toUpperCase()}` }); } catch {}
      }
    }
  },

  {
    command: 'ping',
    aliases: ['latency'],
    description: 'Ping',
    category: 'main',
    async run({ reply }) {
      try {
        const start = Date.now();
        await reply('🏓 PINGING...');
        const ms = Date.now() - start;
        const quality = ms < 100 ? 'EXCELLENT' : ms < 300 ? 'GOOD' : ms < 800 ? 'FAIR' : 'SLOW';
        reply(
`🎄━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━🎄
   ⭐ PONG ⭐
🎄━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━🎄

   ➤ SPEED   ${ms}MS
   ➤ QUALITY ${quality}`
        );
      } catch (e) {
        console.error('[ping] error:', e.message);
      }
    }
  },

  {
    command: 'uptime',
    description: 'Uptime',
    category: 'main',
    async run({ sock, from, config }) {
      try {
        const db = getDB();
        const s = Math.floor((Date.now() - db.stats.startedAt) / 1000);
        const t =
`🎄━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━🎄
   ⏱️ UPTIME ⏱️
🎄━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━🎄

   ➤ DAYS    ${Math.floor(s / 86400)}
   ➤ HOURS   ${Math.floor((s % 86400) / 3600)}
   ➤ MINUTES ${Math.floor((s % 3600) / 60)}
   ➤ SECONDS ${s % 60}

🎅 _${config.botName.toUpperCase()}_`;
        await send(sock, from, 'alive', t, true);
      } catch (e) {
        console.error('[uptime] error:', e.message);
        try { await sock.sendMessage(from, { text: `❌ UPTIME ERROR: ${e.message.toUpperCase()}` }); } catch {}
      }
    }
  },

  {
    command: 'repo',
    aliases: ['github', 'source'],
    description: 'Repository',
    category: 'main',
    async run({ sock, from, config }) {
      try {
        const p = config.prefix || '.';
        const t =
`🎄━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━🎄
   🎁 REPOSITORY 🎁
🎄━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━🎄

   ➤ LINK    ${config.repo || DEFAULT_REPO}
   ➤ STAR    ${p}STAR
   ➤ FORK    ${p}FORK
   ➤ ISSUES  ${p}ISSUES

🎅 _${config.ownerName.toUpperCase()}_`;
        await send(sock, from, 'repo', t, true);
      } catch (e) {
        console.error('[repo] error:', e.message);
        try { await sock.sendMessage(from, { text: `❌ REPO ERROR: ${e.message.toUpperCase()}` }); } catch {}
      }
    }
  },

  { command: 'star', category: 'main', description: 'Star repo',
    async run({ reply, config }) {
      try { reply(`⭐ ═══ STAR THE REPO ═══\n\n➤ ${config.repo || DEFAULT_REPO}/STARGAZERS`); } catch (e) { console.error(e.message); }
    }
  },
  { command: 'fork', category: 'main', description: 'Fork repo',
    async run({ reply, config }) {
      try { reply(`🍴 ═══ FORK THE REPO ═══\n\n➤ ${config.repo || DEFAULT_REPO}/FORK`); } catch (e) { console.error(e.message); }
    }
  },
  { command: 'issues', category: 'main', description: 'Report bugs',
    async run({ reply, config }) {
      try { reply(`🐞 ═══ REPORT AN ISSUE ═══\n\n➤ ${config.repo || DEFAULT_REPO}/ISSUES/NEW`); } catch (e) { console.error(e.message); }
    }
  }
];
