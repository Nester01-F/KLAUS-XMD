/**
 * KLAUS XMD: automation commands (owner only)
 *
 * This file always loads, even if lib/automation.js, lib/database.js or lib/logger.js are old
 * or broken. When something is wrong the commands tell you what in chat instead of vanishing.
 */

/* ── safe imports (a failure here must never stop this file from loading) ── */
const loadErrors = [];
let db = {};
let lib = {};
try { db = require('../lib/database'); } catch (e) { loadErrors.push(`lib/database.js: ${e.message}`); }
try { lib = require('../lib/automation'); } catch (e) { loadErrors.push(`lib/automation.js: ${e.message}`); }

const LIB_NEEDS = ['startAutoBio', 'stopAutoBio', 'startAlwaysOnline', 'stopAlwaysOnline', 'attachAutomation', 'isAttached'];
const missingLib = () => LIB_NEEDS.filter((n) => typeof lib[n] !== 'function');

const getBot = async () => (typeof db.getBot === 'function' ? (await Promise.resolve(db.getBot())) || {} : {});
const setBot = async (o) => {
  if (typeof db.setBot !== 'function') throw new Error('lib/database.js has no setBot function');
  return Promise.resolve(db.setBot(o));
};

/* ── owner check that does not depend on one fragile flag ── */
const digits = (x) => String(x || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
const ownerNumbers = (config) =>
  [].concat(config?.owner || [], String(process.env.OWNER_NUMBER || '').split(','))
    .map(digits).filter(Boolean);
const isOwnerCtx = ({ isOwner, msg, config, sender }) =>
  !!(isOwner || msg?.key?.fromMe || (sender && ownerNumbers(config).includes(digits(sender))));

/* ── settings ── */
const DEFAULT_EMOJI = '❤️';
const DEFAULT_POOL = ['❤️', '🔥', '💯', '😍', '👏'];
const MAX_POOL = 20;

const TOGGLES = {
  alwaysonline:   { label: '🟢 Always Online', aliases: ['alwayson'] },
  autorejectcall: { label: '📞 Auto-Reject Calls', aliases: ['autoreject', 'rejectcall'] },
  autoview:       { label: '👁️ AutoView Status', aliases: ['autoviewstatus'] },
  autoreact:      { label: '❤️ AutoReact Commands', aliases: [] },
  autoread:       { label: '📖 AutoRead Messages', aliases: [] },
  autotyping:     { label: '⌨️ AutoTyping', aliases: [] },
  autobio:        { label: '🎵 AutoBio Rotator', aliases: [] },
  autoblock:      { label: '🛡️ AutoBlock Spammers', aliases: [] },
  statusreact:    { label: '😀 Status Reaction', aliases: ['autostatusreact', 'autoreactstatus', 'statusautoreact', 'reactstatus'] }
};

const parseMode = (v) => {
  v = String(v || '').toLowerCase();
  if (['on', 'enable', 'true', '1', 'yes'].includes(v)) return true;
  if (['off', 'disable', 'false', '0', 'no'].includes(v)) return false;
  return null;
};

// "❤️🔥 💯 👨‍💻" -> ['❤️','🔥','💯','👨‍💻'] (no spaces needed, ignores normal text, works on any Node version)
const splitEmojis = (s = '') =>
  Array.from(
    String(s).matchAll(/\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}])*/gu),
    (m) => m[0]
  );

const getSafe = async () => {
  const b = await getBot();
  return {
    ...b,
    statusEmoji: b.statusEmoji || DEFAULT_EMOJI,
    reactEmojis: Array.isArray(b.reactEmojis) && b.reactEmojis.length ? b.reactEmojis : DEFAULT_POOL
  };
};

const flag = (v) => (v ? 'ON ✅' : 'OFF ❌');
const firstArg = ({ args, text }) => (args && args.length ? args[0] : String(text || '').trim().split(/\s+/)[0]);

// Calls a lib helper if it exists. If it does not, remember its name so we can tell the owner.
function makeCaller(notes) {
  return async (name, ...a) => {
    if (typeof lib[name] !== 'function') { notes.push(name); return undefined; }
    return lib[name](...a);
  };
}
const notesText = (notes) =>
  notes.length
    ? `\n\n⚠️ Setting saved, but *lib/automation.js is outdated* (missing: ${[...new Set(notes)].join(', ')}). Replace it with the new version and restart the bot.`
    : '';

/* ── one command per toggle ── */
const builder = (key, { label, aliases }) => ({
  command: key,
  aliases,
  description: `Toggle ${label}`,
  category: 'automation',
  owner: true,
  async run(ctx) {
    const { sock, reply } = ctx;
    if (!isOwnerCtx(ctx)) return reply('❌ Owner only.');

    const mode = parseMode(firstArg(ctx));
    if (mode === null) return reply(`⚙️ Usage: .${key} on | off`);

    const notes = [];
    const call = makeCaller(notes);
    try {
      await setBot({ [key]: mode });

      if (['autoview', 'statusreact', 'autorejectcall'].includes(key)) await call('attachAutomation', sock);
      if (key === 'autobio') await call(mode ? 'startAutoBio' : 'stopAutoBio', sock);
      if (key === 'alwaysonline') {
        if (mode) await call('startAlwaysOnline', sock);
        else await call('stopAlwaysOnline', sock, true); // also flips presence to offline
      }

      reply(`${label} is now *${mode ? 'ENABLED ✅' : 'DISABLED ❌'}*${notesText(notes)}`);
    } catch (e) {
      console.error(`[automation:${key}]`, e);
      reply(`❌ Could not change *${key}*: ${e.message}`);
    }
  }
});

module.exports = [
  ...Object.entries(TOGGLES).map(([k, v]) => builder(k, v)),

  /* .autostatus: AutoView + Status Reaction together */
  {
    command: 'autostatus',
    aliases: ['statusauto', 'autostatusall'],
    description: 'Turn AutoView + Status Reaction on or off together',
    category: 'automation',
    owner: true,
    async run(ctx) {
      const { sock, reply } = ctx;
      if (!isOwnerCtx(ctx)) return reply('❌ Owner only.');

      const mode = parseMode(firstArg(ctx));
      if (mode === null) {
        const b = await getSafe();
        return reply(
`📡 *AUTO STATUS*
👁️ View  : *${flag(b.autoview)}*
😀 React : *${flag(b.statusreact)}* (${b.statusEmoji})

Usage: .autostatus on | off
Change the emoji: .statusemoji 🔥`
        );
      }

      const notes = [];
      try {
        await setBot({ autoview: mode, statusreact: mode });
        await makeCaller(notes)('attachAutomation', sock);
        reply(`📡 Auto status (view + react) is now *${mode ? 'ENABLED ✅' : 'DISABLED ❌'}*${notesText(notes)}`);
      } catch (e) {
        console.error('[automation:autostatus]', e);
        reply(`❌ Could not change auto status: ${e.message}`);
      }
    }
  },

  {
    command: 'statusemoji',
    description: 'Set status reaction emoji',
    category: 'automation',
    owner: true,
    async run(ctx) {
      const { reply, text } = ctx;
      if (!isOwnerCtx(ctx)) return reply('❌ Owner only.');
      const b = await getSafe();
      if (!String(text || '').trim()) {
        return reply(`😀 Current emoji: *${b.statusEmoji}*\nUsage: .statusemoji ❤️`);
      }
      const [emoji] = splitEmojis(text); // WhatsApp reactions take a single emoji
      if (!emoji) return reply('❌ Send a valid emoji, e.g. *.statusemoji 🔥*');
      try {
        await setBot({ statusEmoji: emoji });
        reply(`✅ Status emoji set to *${emoji}*`);
      } catch (e) { reply(`❌ Could not save: ${e.message}`); }
    }
  },

  {
    command: 'reactemojis',
    description: 'Set autoreact emoji pool',
    category: 'automation',
    owner: true,
    async run(ctx) {
      const { reply, text } = ctx;
      if (!isOwnerCtx(ctx)) return reply('❌ Owner only.');
      const b = await getSafe();
      if (!String(text || '').trim()) {
        return reply(`🎨 Current pool: *${b.reactEmojis.join(' ')}*\nUsage: .reactemojis ❤️ 🔥 💯`);
      }
      const emojis = splitEmojis(text).slice(0, MAX_POOL);
      if (!emojis.length) return reply('❌ Send at least one valid emoji, e.g. *.reactemojis ❤️ 🔥 💯*');
      try {
        await setBot({ reactEmojis: emojis });
        reply(`✅ React emoji pool set to: ${emojis.join(' ')}`);
      } catch (e) { reply(`❌ Could not save: ${e.message}`); }
    }
  },

  {
    command: 'restartbio',
    description: 'Restart AutoBio cycle',
    category: 'automation',
    owner: true,
    async run(ctx) {
      const { sock, reply } = ctx;
      if (!isOwnerCtx(ctx)) return reply('❌ Owner only.');
      if (typeof lib.startAutoBio !== 'function') {
        return reply('⚠️ lib/automation.js is outdated (missing startAutoBio). Replace it and restart the bot.');
      }
      try {
        const started = await lib.startAutoBio(sock);
        reply(started ? '✅ AutoBio restarted.' : '⚠️ AutoBio is OFF. Run *.autobio on* first.');
      } catch (e) { reply(`❌ Could not restart AutoBio: ${e.message}`); }
    }
  },

  {
    command: 'automation',
    aliases: ['autos'],
    description: 'View all automation settings',
    category: 'automation',
    async run(ctx) {
      const { reply, sock } = ctx;
      if (sock && typeof lib.attachAutomation === 'function') { try { lib.attachAutomation(sock); } catch {} }

      const b = await getSafe();
      const missing = missingLib();
      const helper =
        loadErrors.length ? `❌ ${loadErrors[0]}`
        : missing.length ? `⚠️ lib/automation.js is outdated (missing: ${missing.join(', ')})`
        : '✅ OK';
      const listener = typeof lib.isAttached === 'function' && sock
        ? (lib.isAttached(sock) ? 'ACTIVE ✅' : 'NOT ATTACHED ❌')
        : 'UNKNOWN (lib is outdated)';

      reply(
`🤖 *AUTOMATION SETTINGS*
━━━━━━━━━━━━━━━━
🟢 AlwaysOnline   : *${flag(b.alwaysonline)}*
📞 AutoRejectCall : *${flag(b.autorejectcall)}*
👁️ AutoView       : *${flag(b.autoview)}*
❤️ AutoReact      : *${flag(b.autoreact)}*
📖 AutoRead       : *${flag(b.autoread)}*
⌨️ AutoTyping     : *${flag(b.autotyping)}*
🎵 AutoBio        : *${flag(b.autobio)}*
🛡️ AutoBlock      : *${flag(b.autoblock)}*
😀 StatusReact    : *${flag(b.statusreact)}*
😀 StatusEmoji    : *${b.statusEmoji}*
🎨 React pool     : *${b.reactEmojis.join(' ')}*
📡 Status listener: *${listener}*
🔧 Helper files   : ${helper}

💡 Toggle with: *.autostatus on/off*, *.alwaysonline on/off* etc.`
      );
    }
  }
];
