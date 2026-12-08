/**
 * KLAUS XMD — View Once Saver
 * Reply to a view-once message with .vv or .savestatus
 */

const { downloadMediaMessage, normalizeMessageContent, jidNormalizedUser } = require('@whiskeysockets/baileys');
const { getBot } = require('../lib/database');
const logger = require('../lib/logger');

/* ── Wrapper types for view-once messages ─────────────────── */
const WRAPPERS = [
  'viewOnceMessage',
  'viewOnceMessageV2',
  'viewOnceMessageV2Extension'
];

const MEDIA_TYPES = [
  'imageMessage',
  'videoMessage',
  'audioMessage'
];

/* ── Number normalizer ───────────────────────────────────── */
function normalizeNumber(raw) {
  return String(raw || '').split('@')[0].split(':')[0].replace(/\D/g, '');
}

/* ── Check if sender is owner ────────────────────────────── */
function isOwnerCheck(sender, config, isOwner) {
  if (isOwner) return true;
  const num = normalizeNumber(sender);
  const owners = (config.owner || []).map(normalizeNumber);
  const bot = getBot();
  const sudos = (bot.sudos || []).map(normalizeNumber);
  return owners.includes(num) || sudos.includes(num);
}

/* ── Extract quoted message from context ─────────────────── */
function getQuoted(msg) {
  const content = normalizeMessageContent(msg.message) || {};
  const ctxInfo = Object.values(content).find(v => v?.contextInfo)?.contextInfo;
  if (!ctxInfo?.quotedMessage) return null;
  return {
    quoted: normalizeMessageContent(ctxInfo.quotedMessage),
    stanzaId: ctxInfo.stanzaId,
    participant: ctxInfo.participant
  };
}

/* ── Check if message has view-once media ────────────────── */
function findViewOnceMedia(quoted) {
  const inner = normalizeMessageContent(quoted);
  if (!inner) return null;

  // Check wrapped view-once
  const isWrapped = WRAPPERS.some(w => quoted[w]);
  const isDirectViewOnce = MEDIA_TYPES.some(t => inner[t]?.viewOnce);

  if (!isWrapped && !isDirectViewOnce) return null;

  // Find media type
  for (const type of MEDIA_TYPES) {
    if (inner[type]) {
      return { type, media: inner[type], inner };
    }
  }
  return null;
}

/* ═══════════════════════════════════════════════════════════════
   MAIN REVEAL FUNCTION
   ═══════════════════════════════════════════════════════════════ */
async function revealViewOnce({ sock, msg, from, sender, reply, config, isOwner }) {
  // 1. Owner check
  if (!isOwnerCheck(sender, config, isOwner)) {
    return reply('❌ Owner only.');
  }

  // 2. Get quoted message
  const q = getQuoted(msg);
  if (!q) {
    return reply(
      '📸 *HOW TO USE*\n\n' +
      '1. Someone sends you a view-once photo/video\n' +
      '2. Reply to it with `.vv`\n' +
      '3. The media gets saved to your DM\n\n' +
      '⚠️ Must reply *before* opening the view-once.'
    );
  }

  // 3. Find view-once media
  const found = findViewOnceMedia(q.quoted);
  if (!found) {
    return reply(
      '❌ *Not a view-once message*\n\n' +
      'Reply to a view-once photo, video or voice note.'
    );
  }

  const { type, media, inner } = found;

  // 4. Check media availability
  logger.info(`[vv] type=${type} hasKey=${!!media.mediaKey} hasUrl=${!!(media.url || media.directPath)}`);

  if (!media.mediaKey || !(media.url || media.directPath)) {
    return reply(
      '⚠️ *Media not available*\n\n' +
      'Possible reasons:\n' +
      '• Already opened on your phone\n' +
      '• Expired (viewed too long ago)\n' +
      '• Bot needs to be registered as Android\n\n' +
      'Try replying immediately when the view-once arrives.'
    );
  }

  // 5. Download
  await reply('⏳ Downloading...');

  let buffer;
  try {
    const source = {
      message: q.quoted,
      key: {
        remoteJid: from,
        id: q.stanzaId,
        participant: q.participant,
        fromMe: false
      }
    };

    buffer = await downloadMediaMessage(source, 'buffer', {}, {
      logger,
      reuploadRequest: sock.updateMediaMessage
    });
  } catch (e) {
    logger.error(`[vv] download failed: ${e.message}`);
    return reply(`❌ Download failed: ${e.message}`);
  }

  if (!buffer?.length) {
    return reply('⚠️ Empty download — view-once may have expired.');
  }

  logger.info(`[vv] downloaded ${(buffer.length / 1024).toFixed(1)} KB`);

  // 6. Send to owner DM
  const ownerJid = (config.owner?.[0] || '').replace(/\D/g, '') + '@s.whatsapp.net';
  const senderName = (q.participant || sender).split('@')[0];
  const caption = `👁️ *View Once Saved*\n\nFrom: @${senderName}\nType: ${type.replace('Message', '')}\nSize: ${(buffer.length / 1024).toFixed(1)} KB`;

  try {
    if (type === 'imageMessage') {
      await sock.sendMessage(ownerJid, {
        image: buffer,
        caption,
        mentions: [q.participant || sender]
      });
    } else if (type === 'videoMessage') {
      await sock.sendMessage(ownerJid, {
        video: buffer,
        caption,
        mimetype: media.mimetype || 'video/mp4',
        mentions: [q.participant || sender]
      });
    } else if (type === 'audioMessage') {
      await sock.sendMessage(ownerJid, {
        audio: buffer,
        mimetype: media.mimetype || 'audio/ogg; codecs=opus',
        ptt: !!media.ptt
      });
      await sock.sendMessage(ownerJid, {
        text: caption,
        mentions: [q.participant || sender]
      });
    }

    await reply('✅ *Saved to your DM!*');
  } catch (e) {
    logger.error(`[vv] forward failed: ${e.message}`);
    reply(`❌ Forward failed: ${e.message}`);
  }
}

/* ═══════════════════════════════════════════════════════════════
   EXPORT
   ═══════════════════════════════════════════════════════════════ */
module.exports = [
  {
    command: 'vv',
    aliases: ['viewonce', 'retrieve'],
    description: 'Save a view-once message to your DM',
    category: 'owner',
    owner: true,
    async run(ctx) {
      await revealViewOnce(ctx);
    }
  },
  {
    command: 'savestatus',
    aliases: ['savevo', 'sv'],
    description: 'Alias for .vv — save view-once media',
    category: 'owner',
    owner: true,
    async run(ctx) {
      await revealViewOnce(ctx);
    }
  }
];