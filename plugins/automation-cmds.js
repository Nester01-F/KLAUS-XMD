const loadErrors = [];
let db = {};
let lib = {};
try { db = require('../lib/database'); } catch (e) { loadErrors.push(`lib/database.js: ${e.message}`); }
try { lib = require('../lib/automation'); } catch (e) { loadErrors.push(`lib/automation.js: ${e.message}`); }

const LIB_NEEDS = ['startAutoBio', 'stopAutoBio', 'startAlwaysOnline', 'stopAlwaysOnline', 'attachAutomation', 'isAttached', 'saveStatus'];
const missingLib = () => LIB_NEEDS.filter((n) => typeof lib[n] !== 'function');

const getBot = async () => (typeof db.getBot === 'function' ? (await Promise.resolve(db.getBot())) || {} : {});
const setBot = async (o) => {
  if (typeof db.setBot !== 'function') throw new Error('lib/database.js has no setBot function');
  return Promise.resolve(db.setBot(o));
};

const digits = (x) => String(x || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
const ownerNumbers = (config) =>
  [].concat(config?.owner || [], String(process.env.OWNER_NUMBER || '').split(','))
    .map(digits).filter(Boolean);
const isOwnerCtx = ({ isOwner, msg, config, sender }) =>
  !!(isOwner || msg?.key?.fromMe || (sender && ownerNumbers(config).includes(digits(sender))));

const DEFAULT_POOL = [
  '❤️', '🔥', '💯', '😍', '👏', '😂', '🥰', '😎', '🤩', '👍', '🙌', '💪', '✨', '🎉',
  '💖', '😁', '🤝', '🙏', '😮', '💙', '💚', '💜', '🧡', '⚡', '🌟', '👌', '🤗', '😇', '🥳', '💫'
];
const MAX_POOL = 30;

const forcedKeys = () => (lib.FORCE_ALWAYS_ON && Array.isArray(lib.ALWAYS_ON_KEYS) ? lib.ALWAYS_ON_KEYS : []);

const TOGGLES = {
  alwaysonline:   { label: '🟢 Always Online', aliases: ['alwayson'] },
  autorejectcall: { label: '📞 Auto-Reject Calls', aliases: ['autoreject', 'rejectcall'] },
  autoview:       { label: '👁️ AutoView Status', aliases: ['autoviewstatus'] },
  autoreact:      { label: '❤️ AutoReact Commands', aliases: [] },
  autoread:       { label: '📖 AutoRead Messages', aliases: [] },
  autotyping:     { label: '⌨️ AutoTyping', aliases: [] },
  autobio:        { label: '🎵 AutoBio Rotator', aliases: [] },
  autoblock:      { label: '🛡️ AutoBlock Spammers', aliases: [] },
  statusreact:    { label: '😀 Status Reaction', aliases: ['autostatusreact', 'autoreactstatus', 'statusautoreact', 'reactstatus'] },
  autosavestatus: { label: '💾 Auto-Save Status', aliases: ['autosavestat', 'autoss'] }
};

const parseMode = (v) => {
  v = String(v || '').toLowerCase();
  if (['on', 'enable', 'true', '1', 'yes'].includes(v)) return true;
  if (['off', 'disable', 'false', '0', 'no'].includes(v)) return false;
  return null;
};

const splitEmojis = (s = '') => {
  try {
    return Array.from(
      String(s).matchAll(/\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}])*/gu),
      (m) => m[0]
    );
  } catch {
    return String(s).split(/\s+/).filter(Boolean);
  }
};

const getSafe = async () => {
  const b = typeof lib.getEffectiveSettings === 'function'
    ? (await lib.getEffectiveSettings()) || {}
    : await getBot();
  return {
    ...b,
    statusEmoji: b.statusEmoji || '',
    reactEmojis: Array.isArray(b.reactEmojis) && b.reactEmojis.length ? b.reactEmojis : DEFAULT_POOL
  };
};

const flag = (v) => (v ? 'ON ✅' : 'OFF ❌');
const emojiLabel = (e) => e || '🎲 random';
const firstArg = ({ args, text }) => (args && args.length ? args[0] : String(text || '').trim().split(/\s+/)[0]);

function makeCaller(notes) {
  return async (name, ...a) => {
    if (typeof lib[name] !== 'function') { notes.push(name); return undefined; }
    return lib[name](...a);
  };
}
const notesText = (notes) =>
  notes.length
    ? `\n\n⚠️ Setting saved, but *lib/automation.js is outdated* (missing: ${[...new Set(notes)].join(', ')}). Replace it and restart.`
    : '';
const forcedText = (keys, mode) =>
  !mode && keys.some((k) => forcedKeys().includes(k))
    ? '\n\n📌 Note: this feature is set to *always on* in lib/automation.js (FORCE_ALWAYS_ON = true), so it stays active.'
    : '';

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
        else await call('stopAlwaysOnline', sock, true);
      }

      reply(`${label} is now *${mode ? 'ENABLED ✅' : 'DISABLED ❌'}*${forcedText([key], mode)}${notesText(notes)}`);
    } catch (e) {
      console.error(`[automation:${key}]`, e);
      reply(`❌ Could not change *${key}*: ${e.message}`);
    }
  }
});

module.exports = [
  ...Object.entries(TOGGLES).map(([k, v]) => builder(k, v)),

  /* .autostatus */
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
😀 React : *${flag(b.statusreact)}* (${emojiLabel(b.statusEmoji)})

Usage: .autostatus on | off
Fixed emoji: .statusemoji 🔥
Random emoji: .statusemoji random`
        );
      }

      const notes = [];
      try {
        await setBot({ autoview: mode, statusreact: mode });
        await makeCaller(notes)('attachAutomation', sock);
        reply(`📡 Auto status (view + react) is now *${mode ? 'ENABLED ✅' : 'DISABLED ❌'}*${forcedText(['autoview', 'statusreact'], mode)}${notesText(notes)}`);
      } catch (e) {
        console.error('[automation:autostatus]', e);
        reply(`❌ Could not change auto status: ${e.message}`);
      }
    }
  },

  /* .statusemoji */
  {
    command: 'statusemoji',
    description: 'Set status reaction emoji (or "random")',
    category: 'automation',
    owner: true,
    async run(ctx) {
      const { reply, text } = ctx;
      if (!isOwnerCtx(ctx)) return reply('❌ Owner only.');
      const b = await getSafe();
      const t = String(text || '').trim();
      if (!t) {
        return reply(`😀 Current emoji: *${emojiLabel(b.statusEmoji)}*\nUsage: .statusemoji ❤️\nBack to random: .statusemoji random`);
      }
      if (['random', 'reset', 'default', 'off'].includes(t.toLowerCase())) {
        try {
          await setBot({ statusEmoji: '' });
          return reply('✅ Status reactions now use a *random emoji* each time.');
        } catch (e) { return reply(`❌ Could not save: ${e.message}`); }
      }
      const [emoji] = splitEmojis(t);
      if (!emoji) return reply('❌ Send a valid emoji, e.g. *.statusemoji 🔥*');
      try {
        await setBot({ statusEmoji: emoji });
        reply(`✅ Status emoji set to *${emoji}*`);
      } catch (e) { reply(`❌ Could not save: ${e.message}`); }
    }
  },

  /* .reactemojis */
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
      if (emojis.length < 2) return reply('❌ Send at least two emojis, e.g. *.reactemojis ❤️ 🔥 💯*');
      try {
        await setBot({ reactEmojis: emojis });
        reply(`✅ React emoji pool set to: ${emojis.join(' ')}`);
      } catch (e) { reply(`❌ Could not save: ${e.message}`); }
    }
  },

  /* .restartbio */
  {
    command: 'restartbio',
    description: 'Restart AutoBio cycle',
    category: 'automation',
    owner: true,
    async run(ctx) {
      const { sock, reply } = ctx;
      if (!isOwnerCtx(ctx)) return reply('❌ Owner only.');
      if (typeof lib.startAutoBio !== 'function') {
        return reply('⚠️ lib/automation.js is outdated (missing startAutoBio). Replace it and restart.');
      }
      try {
        const started = await lib.startAutoBio(sock);
        reply(started ? '✅ AutoBio restarted.' : '⚠️ AutoBio is OFF. Run *.autobio on* first.');
      } catch (e) { reply(`❌ Could not restart AutoBio: ${e.message}`); }
    }
  },

  /* .savestatus — manual + toggle */
  {
    command: 'savestatus',
    aliases: ['ss', 'savestat'],
    description: 'Save a status (reply to it) or toggle auto-save',
    category: 'automation',
    owner: true,
    async run(ctx) {
      const { sock, msg, reply, args, text, config } = ctx;
      if (!isOwnerCtx(ctx)) return reply('❌ Owner only.');

      const mode = parseMode(firstArg(ctx));
      if (mode !== null) {
        try {
          await setBot({ autosavestatus: mode });
          return reply(`💾 *Auto-Save Status* is now *${mode ? 'ENABLED ✅' : 'DISABLED ❌'}*`);
        } catch (e) { return reply(`❌ Could not save: ${e.message}`); }
      }

      // Manual save — reply to a status
      const content = require('@whiskeysockets/baileys').normalizeMessageContent(msg.message) || {};
      const ctxInfo = Object.values(content).find((v) => v?.contextInfo)?.contextInfo;
      const quoted = ctxInfo?.quotedMessage;
      if (!quoted) {
        const b = await getSafe();
        return reply(
`💾 *SAVE STATUS*
━━━━━━━━━━━━━━━
Current: *${b.autosavestatus ? 'AUTO ✅' : 'MANUAL ❌'}*

*Usage:*
• Reply to a status with \`.savestatus\` — save it now
• \`.savestatus on\` — auto-save all statuses
• \`.savestatus off\` — manual only`
        );
      }

      if (typeof lib.saveStatus !== 'function') {
        return reply('⚠️ lib/automation.js is outdated (missing saveStatus). Replace it and restart.');
      }

      try {
        const statusKey = {
          remoteJid: 'status@broadcast',
          id: ctxInfo.stanzaId,
          participant: ctxInfo.participant,
          message: quoted
        };
        const ownerJid = digits(config.owner?.[0] || '') + '@s.whatsapp.net';
        const result = await lib.saveStatus(sock, statusKey, ownerJid, require('../lib/logger'));

        if (result.success) {
          reply(`✅ *Status saved* (${result.type.replace('Message', '')})\n\nCheck your DM!`);
        } else {
          reply(`❌ Could not save: ${result.reason}`);
        }
      } catch (e) { reply(`❌ Failed: ${e.message}`); }
    }
  },

  /* .automation — view all */
  {
    command: 'automation',
    aliases: ['autos'],
    description: 'View all automation settings',
    category: 'automation',
    async run(ctx) {
      const { reply, sock } = ctx;
      if (sock && typeof lib.attachAutomation === 'function') {
        try { lib.attachAutomation(sock); } catch (e) { console.error('[automation] attach:', e.message); }
      }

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
💾 AutoSaveStatus : *${flag(b.autosavestatus)}*
😀 StatusEmoji    : *${emojiLabel(b.statusEmoji)}*
🎨 React pool     : *${b.reactEmojis.join(' ')}*
📡 Status listener: *${listener}*
🔧 Helper files   : ${helper}

💡 Toggle with: *.autostatus on/off*, *.alwaysonline on/off* etc.`
      );
    }
  }
];
