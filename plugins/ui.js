const { getDB, getLeaderboard } = require('../lib/database');
const os = require('os');

const GROUP_LINK = 'https://chat.whatsapp.com/GMXcHGCsLEeKPTyHLr4SaG';
const DEFAULT_REPO = 'https://github.com/Nester01-F/KLAUS-XMD';

/* ---------- helpers ---------- */
function fmtUptime(ms) {
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h ${m}m` : h ? `${h}h ${m}m` : `${m}m ${s % 60}s`;
}

// Full uptime including seconds, e.g. 1d 2h 3m 4s
function fmtUptimeFull(ms) {
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return [d ? `${d}d` : '', (d || h) ? `${h}h` : '', (d || h || m) ? `${m}m` : '', `${sec}s`].filter(Boolean).join(' ');
}

function userRank(n) {
  if (n >= 100) return 'PRO';
  if (n >= 50) return 'ACTIVE';
  if (n >= 10) return 'REGULAR';
  return 'NEWBIE';
}

// Works whether getDB() is sync or async, and never throws.
async function getUptimeMs() {
  try {
    const db = await Promise.resolve(typeof getDB === 'function' ? getDB() : null);
    const started = db?.stats?.startedAt || Math.floor(process.uptime() ? Date.now() - process.uptime() * 1000 : Date.now());
    return Date.now() - started;
  } catch {
    return process.uptime() * 1000;
  }
}

async function getMyCmds(sender) {
  try {
    const lb = await Promise.resolve(typeof getLeaderboard === 'function' ? getLeaderboard() : null);
    return lb?.commands?.[sender] || 0;
  } catch {
    return 0;
  }
}

const CAT_ICONS = {
  main: '🏠', download: '📥', ai: '🤖', sticker: '🎨', stickers: '🎨', games: '🎮', fun: '🎉',
  text: '🔤', tools: '🛠️', search: '🔎', media: '🎬', utility: '🧰', info: 'ℹ️', status: '📡',
  leaderboard: '🏆', group: '👥', admin: '🛡️', settings: '⚙️', automation: '⚡', owner: '👑',
  sports: '⚽', other: '📦'
};

const ramMB = () => (process.memoryUsage().rss / 1024 / 1024).toFixed(1);

// Sends an image with the text as caption. Falls back to plain text if the image fails.
// Long text (over 1000 chars) is sent as image then text, unless single=true (always one message).
async function sendWithImage({ sock, from, msg, reply, url, caption, log, single = false }) {
  if (!url) return reply(caption);
  try {
    if (single || caption.length <= 1000) {
      await sock.sendMessage(from, { image: { url }, caption }, { quoted: msg });
    } else {
      await sock.sendMessage(from, { image: { url } }, { quoted: msg });
      await reply(caption);
    }
  } catch (e) {
    log.warn(`[image] failed, sending text instead: ${e.message}`);
    await reply(caption);
  }
}

module.exports = [
  /* ===================== MENU ===================== */
  {
    command: 'menu',
    aliases: ['help', 'cmds', 'commands'],
    description: 'Show all commands',
    category: 'main',
    async run({ sock, msg, from, reply, sender, config, plugins, logger }) {
      const log = logger || console;
      log.info('[menu] running');
      try {
        const prefix = config.prefix || '.';
        const cats = {};
        for (const [n, p] of plugins) {
          if (n === 'menu') continue;
          const c = p.category || 'other';
          (cats[c] = cats[c] || []).push(n);
        }

        const myCmds = await getMyCmds(sender);
        const uptime = fmtUptime(await getUptimeMs());

        // ---- CYBERPUNK MENU (every line bold) ----
        const bot = (config.botName || 'KLAUS XMD').toUpperCase();
        const owner = (config.ownerName || 'Warrior Felix').toUpperCase();
        const B = (t) => `*${t}*`;
        const lines = [];
        const add = (t = '') => lines.push(t === '' ? '' : B(t));

        add('◢■■■■■■■■■■■■■■■■■■■■■■■◣');
        add(`⌬ ${bot} // ONLINE ⌬`);
        add('◥■■■■■■■■■■■■■■■■■■■■■■■◤');
        add();
        add('▛▀▀ [ SYSTEM.STATUS ] ▀▀▜');
        add(`▌▸ PREFIX  :: ${prefix}`);
        add(`▌▸ MODULES :: ${plugins.size}`);
        add(`▌▸ UPTIME  :: ${uptime.toUpperCase()}`);
        add(`▌▸ MEMORY  :: ${ramMB()} MB`);
        add(`▌▸ ACCESS  :: ${userRank(myCmds)}`);
        add(`▌▸ EXEC    :: ${myCmds} CMDS`);
        add('▙▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▟');
        add();
        add('▓▒░░▒▓▓▒░░▒▓▓▒░░▒▓▓▒░░▒▓');
        add();

        const order = ['main','download','ai','sticker','stickers','games','fun','text','tools','search','media','utility','info','status','leaderboard','group','admin','settings','automation','owner','sports','other'];
        const sorted = order.filter(c => cats[c]).concat(Object.keys(cats).filter(c => !order.includes(c)));

        for (const cat of sorted) {
          const list = cats[cat].sort();
          add(`◤ ${CAT_ICONS[cat] || '📁'} ${cat.toUpperCase()} ◥ [${list.length}]`);
          for (const c of list) add(`▌▸ ${prefix}${c.toUpperCase()}`);
          add('▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀');
          add();
        }

        add('▓▒░░▒▓▓▒░░▒▓▓▒░░▒▓▓▒░░▒▓');
        add(`▸ ${prefix}MENUSTYLE :: CHANGE THEME`);
        add('▸ JOIN THE NETWORK ▾');
        lines.push(GROUP_LINK); // kept plain so the link stays tappable
        add();
        add(`⌬ ${bot} // ${owner} ⌬`);
        add('[ END OF TRANSMISSION ]');

        const txt = lines.join('\n');

        await sendWithImage({ sock, from, msg, reply, url: config.images?.menu || config.images?.alive, caption: txt, log, single: true });
        log.info('[menu] sent OK');
      } catch (e) {
        log.error('[menu] FAILED: ' + e.message);
        try { await reply(`❌ Menu error: ${e.message}`); } catch {}
      }
    }
  },

  /* ===================== ALIVE ===================== */
  {
    command: 'alive',
    aliases: ['status'],
    description: 'Bot status',
    category: 'main',
    async run({ sock, msg, from, reply, config, plugins, logger }) {
      const log = logger || console;
      log.info('[alive] running');
      try {
        const uptime = fmtUptime(await getUptimeMs());
        const txt =
`┏━━━━━━━━━━━━━━━━━━━━━━━━┓
┃  🟢 ${(config.botName || 'KLAUS XMD').toUpperCase()}
┗━━━━━━━━━━━━━━━━━━━━━━━━┛

➤ STATE    ONLINE
➤ UPTIME   ${uptime}
➤ COMMANDS ${plugins.size}
➤ PREFIX   ${config.prefix || '.'}
➤ RAM      ${ramMB()} MB
➤ HOST     ${os.platform()}`;
        await sendWithImage({ sock, from, msg, reply, url: config.images?.alive, caption: txt, log });
        log.info('[alive] sent OK');
      } catch (e) {
        log.error('[alive] FAILED: ' + e.message);
        try { await reply(`❌ Alive error: ${e.message}`); } catch {}
      }
    }
  },

  /* ===================== REPO ===================== */
  {
    command: 'repo',
    aliases: ['github', 'source'],
    description: 'Repository',
    category: 'main',
    async run({ sock, msg, from, reply, config, logger }) {
      const log = logger || console;
      log.info('[repo] running');
      try {
        const p = config.prefix || '.';
        const txt =
`┏━━━━━━━━━━━━━━━━━━━━━━━━┓
┃  📦 REPOSITORY
┗━━━━━━━━━━━━━━━━━━━━━━━━┛

➤ LINK ${config.repo || DEFAULT_REPO}
➤ ${p}star
➤ ${p}fork
➤ ${p}issues`;
        await sendWithImage({ sock, from, msg, reply, url: config.images?.repo || config.images?.alive, caption: txt, log });
        log.info('[repo] sent OK');
      } catch (e) {
        log.error('[repo] FAILED: ' + e.message);
        try { await reply(`❌ Repo error: ${e.message}`); } catch {}
      }
    }
  },

  /* ===================== UPTIME ===================== */
  {
    command: 'uptime',
    aliases: ['runtime'],
    description: 'How long the bot has been running',
    category: 'main',
    async run({ reply, config, plugins, logger }) {
      const log = logger || console;
      log.info('[uptime] running');
      try {
        const ms = await getUptimeMs();
        let since = '';
        try {
          since = new Date(Date.now() - ms).toLocaleString('en-GB', {
            timeZone: config.timezone || undefined,
            day: '2-digit', month: 'short', year: 'numeric',
            hour: '2-digit', minute: '2-digit', hour12: false
          });
        } catch {
          since = new Date(Date.now() - ms).toUTCString();
        }

        const txt =
`┏━━━━━━━━━━━━━━━━━━━━━━━━┓
┃  ⏱️ *UPTIME*
┗━━━━━━━━━━━━━━━━━━━━━━━━┛

🟢 *ONLINE FOR*
   ${fmtUptimeFull(ms)}

📅 *SINCE*    ${since}
🖥️ *SERVER*   ${fmtUptime(os.uptime() * 1000)}
💾 *RAM*      ${ramMB()} MB
📦 *COMMANDS* ${plugins.size}

> ${config.botName || 'KLAUS XMD'}`;

        await reply(txt);
        log.info('[uptime] sent OK');
      } catch (e) {
        log.error('[uptime] FAILED: ' + e.message);
        try { await reply(`❌ Uptime error: ${e.message}`); } catch {}
      }
    }
  },

  /* ===================== MENUSTYLE ===================== */
  {
    command: 'menustyle',
    aliases: ['theme'],
    description: 'Theme (placeholder)',
    category: 'owner',
    owner: true,
    async run({ reply, args, config }) {
      const p = config?.prefix || '.';
      const pick = (args?.[0] || '').toLowerCase();
      if (!pick) return reply(`Themes: christmas, snow, apple, mono, coffee. Usage: ${p}menustyle christmas`);
      reply(`Theme changed to ${pick} (placeholder — add 17-theme version later)`);
    }
  },

  /* ===================== PING ===================== */
  {
    command: 'ping',
    aliases: ['speed', 'latency'],
    description: 'Check bot speed',
    category: 'main',
    async run({ sock, msg, from, reply, config, logger }) {
      const log = logger || console;
      log.info('[ping] running');
      try {
        // Round trip: how long WhatsApp takes to accept a message from us
        const t = Date.now();
        const sent = await sock.sendMessage(from, { text: '🏓 Pinging...' }, { quoted: msg });
        const ms = Date.now() - t;

        const level = ms < 300 ? ['🟢', 'EXCELLENT'] : ms < 700 ? ['🟡', 'GOOD'] : ms < 1500 ? ['🟠', 'SLOW'] : ['🔴', 'LAGGY'];
        const filled = Math.max(1, Math.min(10, Math.round(10 - ms / 150)));
        const bar = '█'.repeat(filled) + '░'.repeat(10 - filled);
        const uptime = fmtUptime(await getUptimeMs());

        const txt =
`┏━━━━━━━━━━━━━━━━━━━━━━━━┓
┃  🏓 *PONG!*
┗━━━━━━━━━━━━━━━━━━━━━━━━┛

⚡ *SPEED*   ${ms} ms
📶 *STATUS*  ${level[0]} ${level[1]}
▕${bar}▏

⏱️ *UPTIME*  ${uptime}
💾 *RAM*     ${ramMB()} MB

> ${config.botName || 'KLAUS XMD'}`;

        // Turn the "Pinging..." message into the result; send a new one if editing isn't possible
        try {
          await sock.sendMessage(from, { text: txt, edit: sent.key });
        } catch {
          await reply(txt);
        }
        log.info(`[ping] ${ms}ms`);
      } catch (e) {
        log.error('[ping] FAILED: ' + e.message);
        try { await reply(`❌ Ping error: ${e.message}`); } catch {}
      }
    }
  },

  /* ===================== REPO LINKS ===================== */
  { command: 'star', category: 'main', description: 'Star repo',
    async run({ reply, config }) { reply(`${config.repo || DEFAULT_REPO}/stargazers`); } },
  { command: 'fork', category: 'main', description: 'Fork repo',
    async run({ reply, config }) { reply(`${config.repo || DEFAULT_REPO}/fork`); } },
  { command: 'issues', category: 'main', description: 'Report bugs',
    async run({ reply, config }) { reply(`${config.repo || DEFAULT_REPO}/issues/new`); } }
];
