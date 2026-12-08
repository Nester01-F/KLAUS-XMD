const { getBot, setBot, getDB, setUser, getUser } = require('../lib/database');
const { downloadMediaMessage, jidNormalizedUser } = require('@whiskeysockets/baileys');
const axios = require('axios');

function normalizeNumber(raw) {
  return String(raw || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
}

function isOwner({ isOwner, msg, sender, config }) {
  if (isOwner) return true;
  if (msg?.key?.fromMe) return true;
  const num = normalizeNumber(sender);
  const owners = (config.owner || []).map(normalizeNumber);
  const sudos = (getBot().sudos || []).map(normalizeNumber);
  return owners.includes(num) || sudos.includes(num);
}

module.exports = [
  /* ═══════════════════════════════════════════════════════════
     .pair — Generate pairing code for another device
     ═══════════════════════════════════════════════════════════ */
  {
    command: 'pair',
    description: 'Generate pairing code for a phone number',
    category: 'owner',
    owner: true,
    async run({ sock, reply, args, isOwner, config }) {
      if (!isOwner) return reply('❌ Owner only.');

      const phone = String(args[0] || '').replace(/\D/g, '');
      if (!phone || phone.length < 8 || phone.length > 15) {
        return reply(
`🔑 *PAIRING CODE*
━━━━━━━━━━━━━━━

*Usage:* \`.pair <number>\`

*Example:* \`.pair 254701881604\`

*Steps:*
1. Enter the number (no +)
2. Bot generates 8-char code
3. Open WhatsApp → Linked Devices
4. Tap "Link with phone number"
5. Enter code → confirm`
        );
      }

      await reply('⏳ Generating pairing code...\n_This takes about 5 seconds._');

      try {
        const { default: makeWASocket, useMultiFileAuthState, fetchLatestBaileysVersion, makeCacheableSignalKeyStore, Browsers } = require('@whiskeysockets/baileys');
        const P = require('pino');
        const fs = require('fs');
        const path = require('path');
        const os = require('os');

        const tmpDir = path.join(os.tmpdir(), 'klaus-pair-' + Date.now());
        fs.mkdirSync(tmpDir, { recursive: true });

        const { state, saveCreds } = await useMultiFileAuthState(tmpDir);
        const { version } = await fetchLatestBaileysVersion();

        const tempSock = makeWASocket({
          version,
          logger: P({ level: 'silent' }),
          printQRInTerminal: false,
          auth: {
            creds: state.creds,
            keys: makeCacheableSignalKeyStore(state.keys, P({ level: 'silent' }))
          },
          browser: Browsers ? Browsers.ubuntu('Chrome') : ['Ubuntu', 'Chrome', '20.0.04'],
          markOnlineOnConnect: false
        });

        tempSock.ev.on('creds.update', saveCreds);

        await new Promise(r => setTimeout(r, 2000));
        const code = await tempSock.requestPairingCode(phone);

        // Clean up after 60 seconds
        setTimeout(() => {
          try { tempSock.end(undefined); } catch {}
          try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
        }, 60000);

        reply(
`🔑 *PAIRING CODE*
━━━━━━━━━━━━━━━

📱 Number: *+${phone}*
🔐 Code: *${code.slice(0, 4)}-${code.slice(4)}*

*Steps:*
1. Open WhatsApp → Settings → Linked Devices
2. Tap "Link with phone number"
3. Enter the code above
4. Confirm

_Code expires in 60 seconds_`
        );
      } catch (e) {
        reply(`❌ Pairing failed: ${e.message}`);
      }
    }
  },

  /* ═══════════════════════════════════════════════════════════
     .addsudo — Add a sudo user (can run owner commands)
     ═══════════════════════════════════════════════════════════ */
  {
    command: 'addsudo',
    aliases: ['addowner', 'addmod'],
    description: 'Add a sudo user (can run owner commands)',
    category: 'owner',
    owner: true,
    async run({ sock, msg, reply, sender, config, isOwner }) {
      if (!isOwner) return reply('❌ Owner only.');

      // Get target from reply or mention
      const quoted = msg.message.extendedTextMessage?.contextInfo?.participant;
      const mentioned = msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
      const target = quoted || mentioned;

      if (!target) {
        return reply(
`👑 *ADD SUDO*
━━━━━━━━━━━━━━━

Reply to a user or mention them:

*Usage:*
• Reply to someone: \`.addsudo\`
• Mention: \`.addsudo @user\`

Sudo users can run owner commands.`
        );
      }

      const targetNum = normalizeNumber(target);
      const bot = getBot();
      const sudos = (bot.sudos || []).map(normalizeNumber);

      if (sudos.includes(targetNum)) {
        return reply(`ℹ️ *@${targetNum}* is already a sudo user.`, { mentions: [target] });
      }

      sudos.push(targetNum);
      setBot({ sudos });

      reply(`✅ *@${targetNum}* added as sudo user.\n\nThey can now run owner commands.`, { mentions: [target] });
    }
  },

  /* ═══════════════════════════════════════════════════════════
     .delsudo — Remove a sudo user
     ═══════════════════════════════════════════════════════════ */
  {
    command: 'delsudo',
    aliases: ['delowner', 'delmod'],
    description: 'Remove a sudo user',
    category: 'owner',
    owner: true,
    async run({ msg, reply, isOwner }) {
      if (!isOwner) return reply('❌ Owner only.');

      const quoted = msg.message.extendedTextMessage?.contextInfo?.participant;
      const mentioned = msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
      const target = quoted || mentioned;

      if (!target) return reply('👑 Reply to or mention the sudo user to remove.');

      const targetNum = normalizeNumber(target);
      const bot = getBot();
      const sudos = (bot.sudos || []).map(normalizeNumber);

      if (!sudos.includes(targetNum)) {
        return reply(`ℹ️ *@${targetNum}* is not a sudo user.`, { mentions: [target] });
      }

      const newSudos = sudos.filter(n => n !== targetNum);
      setBot({ sudos: newSudos });

      reply(`✅ *@${targetNum}* removed from sudo users.`, { mentions: [target] });
    }
  },

  /* ═══════════════════════════════════════════════════════════
     .sudos — List all sudo users
     ═══════════════════════════════════════════════════════════ */
  {
    command: 'sudos',
    aliases: ['listmods', 'listowners'],
    description: 'List all sudo users',
    category: 'owner',
    async run({ reply, config }) {
      const bot = getBot();
      const sudos = bot.sudos || [];
      const owners = config.owner || [];

      let txt = `👑 *SUDO USERS*\n━━━━━━━━━━━━━━━\n\n`;
      txt += `*Owners (${owners.length}):*\n`;
      owners.forEach((num, i) => {
        txt += `${i + 1}. +${normalizeNumber(num)}\n`;
      });

      txt += `\n*Sudos (${sudos.length}):*\n`;
      if (sudos.length === 0) {
        txt += `_No sudo users yet_\n`;
      } else {
        sudos.forEach((num, i) => {
          txt += `${i + 1}. +${normalizeNumber(num)}\n`;
        });
      }

      txt += `\n💡 Add: .addsudo @user`;
      reply(txt);
    }
  },

  /* ═══════════════════════════════════════════════════════════
     .getprofile — Get WhatsApp profile info
     ═══════════════════════════════════════════════════════════ */
  {
    command: 'getprofile',
    aliases: ['profile', 'whois', 'getpp'],
    description: 'Get WhatsApp profile of a user',
    category: 'tools',
    async run({ sock, msg, from, reply }) {
      // Get target from reply, mention, or self
      const quoted = msg.message.extendedTextMessage?.contextInfo?.participant;
      const mentioned = msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
      const target = quoted || mentioned || jidNormalizedUser(msg.key.participant || msg.key.remoteJid);

      try {
        // Get profile picture
        let profilePicUrl = null;
        try {
          profilePicUrl = await sock.profilePictureUrl(target, 'image');
        } catch {}

        // Get status/about
        let status = null;
        try {
          const statusData = await sock.fetchStatus(target);
          status = statusData?.status;
        } catch {}

        // Get business profile if exists
        let business = null;
        try {
          const biz = await sock.getBusinessProfile(target);
          if (biz) business = biz;
        } catch {}

        const number = normalizeNumber(target);
        const pushName = (await sock.onWhatsApp(target))?.[0]?.notify || 'Unknown';

        let txt = `👤 *USER PROFILE*\n━━━━━━━━━━━━━━━\n\n`;
        txt += `📱 Number: *+${number}*\n`;
        txt += `👋 Name: *${pushName}*\n`;
        txt += `📝 Status: ${status ? `_${status}_` : '_not set_'}\n`;
        txt += `🆔 JID: \`${target}\`\n`;

        if (business) {
          txt += `\n💼 *BUSINESS*\n`;
          if (business.description) txt += `📄 ${business.description}\n`;
          if (business.category) txt += `📂 ${business.category}\n`;
          if (business.email) txt += `📧 ${business.email}\n`;
          if (business.website) txt += `🌐 ${business.website}\n`;
        }

        if (profilePicUrl) {
          await sock.sendMessage(from, {
            image: { url: profilePicUrl },
            caption: txt,
            mentions: [target]
          }, { quoted: msg });
        } else {
          reply(txt + '\n_No profile picture set_', { mentions: [target] });
        }
      } catch (e) {
        reply(`❌ Failed: ${e.message}`);
      }
    }
  },

  /* ═══════════════════════════════════════════════════════════
     .getpp — Get profile picture only
     ═══════════════════════════════════════════════════════════ */
  {
    command: 'getpp',
    aliases: ['profilepic', 'avatar'],
    description: 'Get profile picture of a user',
    category: 'tools',
    async run({ sock, msg, from, reply }) {
      const quoted = msg.message.extendedTextMessage?.contextInfo?.participant;
      const mentioned = msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
      const target = quoted || mentioned || jidNormalizedUser(msg.key.participant || msg.key.remoteJid);

      try {
        const url = await sock.profilePictureUrl(target, 'image');
        await sock.sendMessage(from, {
          image: { url },
          caption: `🖼️ Profile picture of *+${normalizeNumber(target)}*`
        }, { quoted: msg });
      } catch (e) {
        reply(`❌ No profile picture found or it's private.`);
      }
    }
  },

  /* ═══════════════════════════════════════════════════════════
     .getstatus — Get status/about of a user
     ═══════════════════════════════════════════════════════════ */
  {
    command: 'getstatus',
    aliases: ['about', 'getabout'],
    description: 'Get status/about of a user',
    category: 'tools',
    async run({ sock, msg, reply }) {
      const quoted = msg.message.extendedTextMessage?.contextInfo?.participant;
      const mentioned = msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
      const target = quoted || mentioned || jidNormalizedUser(msg.key.participant || msg.key.remoteJid);

      try {
        const data = await sock.fetchStatus(target);
        if (!data?.status) {
          return reply(`📝 *+${normalizeNumber(target)}* has no status set.`, { mentions: [target] });
        }
        reply(`📝 *Status of +${normalizeNumber(target)}:*\n\n_${data.status}_`, { mentions: [target] });
      } catch (e) {
        reply(`❌ Could not fetch status: ${e.message}`);
      }
    }
  },

  /* ═══════════════════════════════════════════════════════════
     .setpp — Set bot profile picture (improved)
     ═══════════════════════════════════════════════════════════ */
  {
    command: 'setpp',
    aliases: ['setbotpp', 'setavatar'],
    description: 'Set bot profile picture (owner only)',
    category: 'owner',
    owner: true,
    async run({ sock, msg, reply, isOwner }) {
      if (!isOwner) return reply('❌ Owner only.');

      const quoted = msg.message.extendedTextMessage?.contextInfo?.quotedMessage;
      const direct = msg.message.imageMessage;
      if (!quoted?.imageMessage && !direct) {
        return reply('🖼️ Reply to an image with `.setpp` to set it as bot profile picture.');
      }

      try {
        const source = quoted ? { message: quoted, key: msg.key } : msg;
        const buf = await downloadMediaMessage(source, 'buffer', {}, {
          logger: undefined,
          reuploadRequest: sock.updateMediaMessage
        });

        await sock.updateProfilePicture(sock.user.id, buf);
        reply('✅ Bot profile picture updated.');
      } catch (e) {
        reply(`❌ Failed: ${e.message}`);
      }
    }
  },

  /* ═══════════════════════════════════════════════════════════
     .setsudo — Replace entire sudo list
     ═══════════════════════════════════════════════════════════ */
  {
    command: 'setsudo',
    description: 'Replace sudo list (comma-separated numbers)',
    category: 'owner',
    owner: true,
    async run({ reply, args, isOwner }) {
      if (!isOwner) return reply('❌ Owner only.');
      const numbers = args.join(' ').split(/[,\s]+/).map(normalizeNumber).filter(n => n.length >= 8);
      if (!numbers.length) {
        return reply('👑 *Usage:* `.setsudo 254701881604, 254725391914`\n\nReplaces entire sudo list.');
      }
      setBot({ sudos: numbers });
      reply(`✅ Sudo list updated with ${numbers.length} number(s):\n${numbers.map(n => `+${n}`).join('\n')}`);
    }
  }
];