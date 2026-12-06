const axios = require('axios');

const API = 'https://apix.wolvarex.com';
const KEY = process.env.WOLVAREX_KEY; // set this in your env, never hardcode it
const api = (path) => `${API}${path}${path.includes('?') ? '&' : '?'}key=${encodeURIComponent(KEY || 'wxa_f_2fca8d14eb')}`;

const EFFECTS = [
  'alien-glow','neon-blue','neon-pink','neon-purple','neon-red','neon-gold',
  'neon-cyan','neon-orange','neon-white','3d-outline','3d-blue','3d-red',
  '3d-green','3d-purple','chrome','gold-chrome','blue-chrome','copper-chrome',
  'epic-3d','simple-3d','fire','inferno','lava','ice-fire','embossed',
  'gold-embossed','classic-gold','retro','groovy','groovy-blue','steel',
  'dark-steel','comic-pop','comic-red','graffiti','graffiti-green','old-stone',
  'stone-blue','carved','glitter-gold','glitter-silver','glitter-pink',
  'glitter-blue','glitter-green','glitter-purple','glitter-red','glitter-cyan',
  'glitter-orange','glitter-bronze','gradient','gradient-blue','gradient-green',
  'curvy','curvy-orange','basic-bold','basic-red','scratch','scratch-silver',
  'elegant','elegant-silver','tribal','tribal-red','sketch','sketch-blue',
  'racing','racing-blue','medieval','medieval-gold','chalk','chalk-pink',
  'sparkle','sparkle-blue','sparkle-pink','sharp','sharp-blue','fantasy',
  'fantasy-gold','watercolor','watercolor-green','blocky','blocky-blue','glass',
  'glass-green','stencil','stencil-red','matrix','matrix-blue','nifty',
  'nifty-purple','futuristic','futuristic-red','vintage','vintage-gold','candy',
  'candy-blue','pastel','pastel-mint','metallic','metallic-gold','pixel',
  'pixel-green','western','western-gold','horror','horror-green','sci-fi',
  'sci-fi-red','frost','frost-blue'
];

const PAGE_SIZE = 30;
const MAX_TEXT = 100;

/* ── turn an HTTP status into a message a human can act on ── */
function explain(status, body) {
  const detail = body?.error || body?.message || '';
  const base =
    status === 401 || status === 403 ? 'API key rejected (invalid, expired or blocked)'
    : status === 404 ? 'Endpoint or effect not found'
    : status === 429 ? 'Rate limit reached, try again later'
    : status >= 500 ? 'Wolvarex server error'
    : 'Request rejected';
  return `${base} [HTTP ${status}]${detail ? `: ${detail}` : ''}`;
}

/* ── call the API and always return an image Buffer ── */
async function generate(effect, text) {
  if (!KEY) throw new Error('WOLVAREX_KEY is not set in the bot environment');

  const res = await axios.get(
    api(`/api/textpro/generate?effect=${encodeURIComponent(effect)}&text=${encodeURIComponent(text)}`),
    { timeout: 30000, responseType: 'arraybuffer', validateStatus: () => true }
  );

  const type = String(res.headers['content-type'] || '');
  if (res.status < 300 && type.startsWith('image/')) return Buffer.from(res.data); // API returned the image itself

  let body = {};
  try { body = JSON.parse(Buffer.from(res.data).toString('utf8')); } catch { /* not JSON */ }

  if (res.status >= 400) throw new Error(explain(res.status, body));

  let url = body?.imageUrl || body?.result?.url || body?.result?.imageUrl || body?.url;
  if (!url) throw new Error(body?.error || body?.message || 'API returned no image');
  if (url.startsWith('/')) url = API + url; // relative path

  const img = await axios.get(url, { responseType: 'arraybuffer', timeout: 30000 });
  return Buffer.from(img.data);
}

async function run(effect, text, { sock, msg, from, reply }, tag) {
  await reply(`🎨 *Generating ${effect}...*`);
  try {
    const image = await generate(effect, text);
    await sock.sendMessage(from, {
      image,
      caption: `🎨 *${effect}*\n\n✏️ ${text}\n\n> _KLAUS XMD TextPro_`
    }, { quoted: msg });
  } catch (e) {
    const code = e.code ? ` (${e.code})` : '';
    console.error(`[textpro:${tag}] ${effect}:`, e.message, e.code || '');
    reply(`❌ Generation failed: ${e.message}${code}`);
  }
}

async function showList(sock, from, msg, page = 1) {
  const totalPages = Math.ceil(EFFECTS.length / PAGE_SIZE);
  page = Math.min(Math.max(page, 1), totalPages);

  const start = (page - 1) * PAGE_SIZE;
  const slice = EFFECTS.slice(start, start + PAGE_SIZE);

  let txt = `🎨 *TEXTPRO EFFECTS* (${EFFECTS.length} total)\n`;
  txt += `━━━━━━━━━━━━━━━━━━\n`;
  txt += `📄 Page *${page}/${totalPages}*\n\n`;
  slice.forEach((e, i) => { txt += `*${start + i + 1}.* ${e}\n`; });
  txt += `\n━━━━━━━━━━━━━━━━━━\n`;
  txt += `💡 Usage: \`.textpro <effect> <text>\`\n`;
  txt += `⚡ Shortcuts: \`.neonblue\`, \`.firetext\`, \`.matrix\` etc.\n`;
  txt += `\n> _Powered by Wolvarex API_`;
  if (page < totalPages) txt += `\n\n📌 *Next ${PAGE_SIZE} effects:* \`.textpro ${page + 1}\``;

  await sock.sendMessage(from, {
    text: txt,
    contextInfo: {
      externalAdReply: {
        title: `TextPro — ${EFFECTS.length} Text Effects`,
        body: `Page ${page}/${totalPages} · Powered by Wolvarex`,
        thumbnailUrl: 'https://files.catbox.moe/lusgnl.jpg',
        mediaType: 1
      }
    }
  }, { quoted: msg });
}

const SHORTCUTS = [
  ['neon-blue', 'neonblue'], ['neon-pink', 'neonpink'], ['neon-purple', 'neonpurple'], ['neon-red', 'neonred'],
  ['fire', 'firetext'], ['matrix', 'matrix'], ['horror', 'horror'], ['glitter-gold', 'glitter'],
  ['3d-blue', '3d'], ['chrome', 'chrome'], ['vintage', 'vintage'], ['futuristic', 'futuristic'],
  ['frost', 'frost'], ['gradient', 'gradient'], ['comic-pop', 'comic'], ['graffiti', 'graffiti'],
  ['watercolor', 'watercolor'], ['glass', 'glass'], ['sci-fi', 'scifi'], ['alien-glow', 'alien'],
  ['matrix-blue', 'matrixblue'], ['glitter-pink', 'glitterpink'], ['glitter-red', 'glitterred'],
  ['3d-red', '3dred'], ['3d-green', '3dgreen'], ['gold-chrome', 'gold'], ['ice-fire', 'icefire'],
  ['lava', 'lava'], ['pixel', 'pixel'], ['elegant', 'elegant']
];

module.exports = [
  {
    command: 'textpro',
    aliases: ['tp', 'textpro2'],
    description: `TextPro - ${EFFECTS.length} text effects`,
    category: 'text',
    async run(ctx) {
      const { sock, msg, from, reply, args } = ctx;
      const first = String(args[0] || '').toLowerCase();
      const text = args.slice(1).join(' ').trim();

      // no args, "list", "help" or a plain page number (digits only) -> show the list
      if (!first || first === 'list' || first === 'help') return showList(sock, from, msg, 1);
      if (/^\d+$/.test(first) && !text) return showList(sock, from, msg, parseInt(first, 10));

      if (!EFFECTS.includes(first)) {
        const suggestions = EFFECTS.filter((e) => e.includes(first.split('-')[0])).slice(0, 5);
        return reply(
          `❌ *Unknown effect:* \`${first}\`\n\n` +
          (suggestions.length ? `💡 Try: ${suggestions.join(', ')}\n\n` : '') +
          `📋 Use \`.textpro list\` to see all ${EFFECTS.length} effects`
        );
      }

      if (!text) return reply(`✏️ Example: \`.textpro ${first} Hello World\``);
      if (text.length > MAX_TEXT) return reply(`❌ Text too long. Max ${MAX_TEXT} characters.`);

      return run(first, text, ctx, 'textpro');
    }
  },

  ...SHORTCUTS.map(([effect, cmd]) => ({
    command: cmd,
    description: `TextPro - ${effect} effect`,
    category: 'text',
    async run(ctx) {
      const text = String(ctx.text || '').trim();
      if (!text) return ctx.reply(`✏️ Example: \`.${cmd} Hello World\``);
      if (text.length > MAX_TEXT) return ctx.reply(`❌ Text too long. Max ${MAX_TEXT} characters.`);
      return run(effect, text, ctx, cmd);
    }
  }))
];
