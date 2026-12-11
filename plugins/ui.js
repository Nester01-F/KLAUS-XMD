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

function userRank(n) {
  if (n >= 100) return 'PRO';
  if (n >= 50) return 'ACTIVE';
  if (n >= 10) return 'REGULAR';
  return 'NEWBIE';
}

// Works whether getDB()  is sync or async, and never throws.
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

const ramMB = () => (process.memoryUsage().rss / 1024 / 1024).toFixed(1);

// Sends an image with the text as caption. Falls back to plain text if the image fails.
// Long text (over 1000 chars) is sent as the image first, then the text.
async function sendWithImage({ sock, from, msg, reply, url, caption, log }) {
  if (!url) return reply(caption);
  try {
    if (caption.length <= 1000) {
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

        let txt = '';
        txt += `┏━━━━━━━━━━━━━━━━━━━━━━━━┓\n`;
        txt += `┃  ⚡ ${config.botName || 'KLAUS XMD'} ⚡\n`;
        txt += `┗━━━━━━━━━━━━━━━━━━━━━━━━┛\n\n`;
        txt += `➤ PREFIX   ${prefix}\n`;
        txt += `➤ COMMANDS ${plugins.size}\n`;
        txt += `➤ UPTIME   ${uptime}\n`;
        txt += `➤ RAM      ${ramMB()} MB\n`;
        txt += `➤ RANK     ${userRank(myCmds)}\n`;
        txt += `➤ USED     ${myCmds} commands\n\n`;
        txt += `═══════════════════════\n\n`;

        const order = ['main', 'download', 'ai', 'sticker', 'stickers', 'games', 'fun', 'text', 'tools', 'search', 'media', 'utility', 'info', 'status', 'leaderboard', 'group', 'admin', 'settings', 'automation', 'owner', 'sports', 'other'];
        const sorted = order.filter(c => cats[c]).concat(Object.keys(cats).filter(c => !order.includes(c)));

        for (const cat of sorted) {
          const list = cats[cat].sort();
          txt += `═══ ${cat.toUpperCase()} ═══ (${list.length})\n`;
          for (const c of list) txt += `➤ ${prefix}${c}\n`;
          txt += `\n`;
        }

        txt += `═══════════════════════\n`;
        txt += `➤ ${prefix}menustyle — change theme\n`;
        txt += `➤ ${GROUP_LINK}\n`;
        txt += `\n⚡ ${config.botName || 'KLAUS XMD'} · ${config.ownerName || 'Warrior Felix'}`;

        await sendWithImage({ sock, from, msg, reply, url: config.images?.menu || config.images?.alive, caption: txt, log });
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
    description: 'Uptime',
    category: 'main',
    async run({ reply, logger }) {
      const log = logger || console;
      log.info('[uptime] running');
      try {
        await reply(`Uptime: ${fmtUptime(await getUptimeMs())}`);
        log.info('[uptime] sent OK');
      } catch (e) {
        log.error('[uptime] FAILED: ' + e.message);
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
    description: 'Ping',
    category: 'main',
    async run({ reply }) {
      const t = Date.now();
      await reply('Pinging...');
      reply(`Pong! ${Date.now() - t}ms`);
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
