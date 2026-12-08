/**
 * KLAUS XMD — Christmas Session Server
 */

const express = require('express');
const path = require('path');
const fs = require('fs');
const os = require('os');
const P = require('pino');
const QRCode = require('qrcode');
const archiver = require('archiver');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  DisconnectReason,
  jidNormalizedUser,
  Browsers
} = require('@whiskeysockets/baileys');

const app = express();
const PORT = process.env.PAIR_PORT || process.env.PORT || 4000;

app.use(express.json());

const PROFILE_IMG = 'https://files.catbox.moe/vq3lrp.jpg';
const BOT_NAME = 'KLAUS XMD';
const REPO_URL = 'https://github.com/Nester01-F/KLAUS-XMD';
const OWNER_NAME = 'Warrior Felix';
const MAX_RECONNECTS = 10;
const QR_REFRESH_SECONDS = 45;
const SESSION_TIMEOUT_MS = 10 * 60 * 1000;

const sessions = new Map();
const stats = {
  totalSessions: 0,
  totalSuccess: 0,
  totalFailed: 0,
  startedAt: Date.now()
};

const makeId = () => Math.random().toString(36).slice(2, 10);
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ═══════════════ FINALIZE ═══════════════ */
async function finalize(entry) {
  if (entry.exporting || entry.sessionId || entry.closed) return;
  entry.exporting = true;

  try {
    const credsRaw = fs.readFileSync(path.join(entry.dir, 'creds.json'), 'utf8');
    JSON.parse(credsRaw);
    const b64 = Buffer.from(credsRaw, 'utf8').toString('base64');

    entry.sessionId = b64;
    entry.status = 'ready';
    stats.totalSuccess++;

    try {
      const sock = entry.sock;
      const me = jidNormalizedUser(sock.user.id);
      if (b64.length <= 60000) {
        await sock.sendMessage(me, { text: b64 });
      } else {
        await sock.sendMessage(me, {
          document: Buffer.from(b64, 'utf8'),
          mimetype: 'text/plain',
          fileName: 'session-id.txt',
          caption: 'SESSION_ID'
        });
      }
      await sock.sendMessage(me, {
        text: `*${BOT_NAME} SESSION READY*\nPaste the message above into your bot host as SESSION_ID.`
      });
      entry.dmSent = true;
      await sleep(1500);
    } catch (e) {
      console.error(`[${entry.id}] DM failed:`, e.message);
      entry.dmError = e.message;
    }

    entry.closed = true;
    try { entry.sock?.end?.(undefined); } catch {}
  } catch (e) {
    entry.exporting = false;
    console.error(`[${entry.id}] Export failed:`, e.message);
    if (!entry.closed) setTimeout(() => finalize(entry), 2000);
  }
}

/* ═══════════════ SOCKET FACTORY ═══════════════ */
async function createSocket(entry) {
  const { state, saveCreds } = await useMultiFileAuthState(entry.dir);

  let version;
  try {
    ({ version } = await fetchLatestBaileysVersion());
  } catch (e) {
    console.error('Version fetch failed:', e.message);
  }

  const sock = makeWASocket({
    ...(version ? { version } : {}),
    logger: P({ level: 'silent' }),
    printQRInTerminal: false,
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, P({ level: 'silent' }))
    },
    browser: Browsers ? Browsers.ubuntu('Chrome') : ['Ubuntu', 'Chrome', '20.0.04'],
    markOnlineOnConnect: false,
    syncFullHistory: false,
    connectTimeoutMs: 60000
  });

  entry.sock = sock;
  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (entry.closed) return;

    if (qr && entry.method === 'qr' && !state.creds.registered) {
      try {
        entry.qr = await QRCode.toDataURL(qr, {
          width: 400,
          margin: 1,
          color: { dark: '#0a1410', light: '#ffffff' }
        });
        entry.status = 'awaiting_scan';
        entry.qrGeneratedAt = Date.now();
      } catch (e) {
        console.error('QR gen failed:', e.message);
      }
    }

    if (connection === 'open') {
      entry.status = 'connected';
      entry.connectedAt = Date.now();
      entry.reconnects = 0;
      setTimeout(() => finalize(entry), 2500);
    }

    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;

      if (entry.sessionId) return;

      if (code === DisconnectReason.loggedOut) {
        entry.status = 'failed';
        entry.error = 'Logged out by WhatsApp. Please try again.';
        stats.totalFailed++;
        return;
      }

      entry.reconnects = (entry.reconnects || 0) + 1;
      if (entry.reconnects > MAX_RECONNECTS) {
        entry.status = 'failed';
        entry.error = 'Could not connect. Please try again.';
        stats.totalFailed++;
        return;
      }
      const delay = code === DisconnectReason.restartRequired ? 1000 : 2500;
      setTimeout(() => {
        if (entry.closed) return;
        createSocket(entry).catch(e => {
          entry.status = 'failed';
          entry.error = e.message;
          stats.totalFailed++;
        });
      }, delay);
    }
  });

  return sock;
}

function destroyEntry(id, entry) {
  entry.closed = true;
  try { entry.sock?.end?.(undefined); } catch {}
  try { fs.rmSync(entry.dir, { recursive: true, force: true }); } catch {}
  sessions.delete(id);
}

/* ═══════════════ API ═══════════════ */
app.post('/api/pair', async (req, res) => {
  const method = req.body?.method === 'qr' ? 'qr' : 'pair';
  const phone = String(req.body?.phone || '').replace(/\D/g, '');

  if (method === 'pair' && (phone.length < 8 || phone.length > 15)) {
    return res.status(400).json({ error: 'Invalid phone. 8-15 digits only.' });
  }

  const id = makeId();
  const dir = path.join(os.tmpdir(), 'klaus-sess-' + id);
  fs.mkdirSync(dir, { recursive: true });

  const entry = {
    id, sock: null, dir,
    code: null, qr: null, qrGeneratedAt: 0,
    status: 'starting',
    error: null,
    sessionId: null,
    method,
    reconnects: 0,
    closed: false,
    exporting: false,
    connectedAt: 0,
    createdAt: Date.now()
  };
  sessions.set(id, entry);
  stats.totalSessions++;

  try {
    const sock = await createSocket(entry);

    if (method === 'pair') {
      await sleep(3000);
      entry.code = await sock.requestPairingCode(phone);
      entry.status = 'awaiting_code';
    } else {
      for (let i = 0; i < 16; i++) {
        if (entry.qr) break;
        await sleep(500);
      }
    }

    res.json({
      id,
      code: entry.code,
      qr: entry.qr,
      method: entry.method,
      status: entry.status
    });
  } catch (e) {
    destroyEntry(id, entry);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/status/:id', (req, res) => {
  const entry = sessions.get(req.params.id);
  if (!entry) return res.status(404).json({ error: 'Session not found' });

  const age = Math.floor((Date.now() - entry.createdAt) / 1000);

  res.json({
    status: entry.status,
    error: entry.error,
    dmSent: !!entry.dmSent,
    code: entry.code,
    qr: entry.qr,
    qrRefreshIn: entry.qrGeneratedAt
      ? Math.max(0, QR_REFRESH_SECONDS - Math.floor((Date.now() - entry.qrGeneratedAt) / 1000))
      : QR_REFRESH_SECONDS,
    sessionId: entry.sessionId,
    age,
    ageRemaining: Math.max(0, Math.floor(SESSION_TIMEOUT_MS / 1000) - age)
  });
});

app.post('/api/refresh-qr/:id', async (req, res) => {
  const entry = sessions.get(req.params.id);
  if (!entry) return res.status(404).json({ error: 'Session not found' });
  if (entry.method !== 'qr' || entry.closed) return res.status(400).json({ error: 'Cannot refresh' });

  try {
    entry.qr = null;
    entry.qrGeneratedAt = 0;
    entry.reconnects = 0;
    try { entry.sock?.end?.(undefined); } catch {}
    await sleep(500);
    await createSocket(entry);
    for (let i = 0; i < 16; i++) {
      if (entry.qr) break;
      await sleep(500);
    }
    res.json({ ok: true, qr: entry.qr });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/stats', (req, res) => {
  res.json({
    activeSessions: sessions.size,
    totalSessions: stats.totalSessions,
    totalSuccess: stats.totalSuccess,
    totalFailed: stats.totalFailed,
    uptime: Math.floor((Date.now() - stats.startedAt) / 1000)
  });
});

app.get('/api/download-project', (req, res) => {
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', 'attachment; filename="KLAUS-XMD.zip"');

  const archive = archiver('zip', { zlib: { level: 9 } });
  archive.on('error', err => { res.status(500).end(); });
  archive.pipe(res);

  const root = path.join(__dirname);
  const exclude = /(^|\/)(node_modules|session|data|\.git|logs|backup_original|bin|tmp|assets)($|\/)/;

  function addDir(dir, prefix = '') {
    try {
      for (const file of fs.readdirSync(dir)) {
        const full = path.join(dir, file);
        const rel = prefix ? path.join(prefix, file) : file;
        if (exclude.test(rel)) continue;
        const stat = fs.statSync(full);
        if (stat.isDirectory()) addDir(full, rel);
        else if (stat.isFile()) {
          if (file === 'package-lock.json') continue;
          if (stat.size > 5 * 1024 * 1024) continue;
          archive.file(full, { name: rel });
        }
      }
    } catch (e) {}
  }

  addDir(root, '');
  archive.append(`# KLAUS XMD\n\nRepo: ${REPO_URL}\n`, { name: 'README-HOSTING.md' });
  archive.finalize();
});

/* ═══════════════ SHARED CSS ═══════════════ */
const SHARED_CSS = `
  *{box-sizing:border-box;margin:0;padding:0}
  html,body{min-height:100%;width:100%}
  body{
    font-family:'Inter','Segoe UI',system-ui,sans-serif;
    background:#0a0e0c;
    color:#e8ede9;
    min-height:100vh;
    padding:0;
    display:flex;flex-direction:column;align-items:center;
    overflow-x:hidden;
    position:relative;
    -webkit-font-smoothing:antialiased;
  }

  /* Snow canvas */
  #snowContainer{
    position:fixed;top:0;left:0;
    width:100vw;height:100vh;
    pointer-events:none;z-index:1;
    overflow:hidden;
  }
  .snowflake{
    position:absolute;
    top:-30px;
    color:rgba(255,255,255,.85);
    font-family:Arial,sans-serif;
    animation-name:fall;
    animation-timing-function:linear;
    animation-iteration-count:infinite;
    user-select:none;
  }
  @keyframes fall{
    0%{transform:translateY(-30px) translateX(0) rotate(0deg);opacity:0}
    10%{opacity:1}
    90%{opacity:1}
    100%{transform:translateY(105vh) translateX(30px) rotate(360deg);opacity:0}
  }

  /* Trees */
  .tree{
    position:fixed;bottom:0;z-index:2;
    pointer-events:none;
    font-family:'Courier New',monospace;
    user-select:none;
    display:flex;flex-direction:column;align-items:center;
    padding-bottom:10px;
  }
  .tree.left{left:20px}
  .tree.right{right:20px}
  .tree-star{
    color:#e8c66a;
    font-size:24px;
    line-height:1;
    animation:starPulse 2s ease-in-out infinite alternate;
    margin-bottom:2px;
  }
  @keyframes starPulse{
    from{opacity:.5;transform:scale(.9)}
    to{opacity:1;transform:scale(1.1)}
  }
  .tree-rows{
    font-size:13px;
    line-height:1.2;
    color:#4a8a5e;
    white-space:pre;
    display:block;
    text-align:center;
  }
  .tree-lights{
    display:flex;
    justify-content:center;
    gap:6px;
    margin:2px 0;
  }
  .light{
    width:8px;height:8px;border-radius:50%;
    display:inline-block;
    animation:twinkle 1.6s ease-in-out infinite;
  }
  .light.r{background:#d94444}
  .light.y{background:#e8c66a}
  .light.b{background:#5aa8e8}
  .light.g{background:#4a8a5e}
  .light:nth-child(2){animation-delay:.3s}
  .light:nth-child(3){animation-delay:.6s}
  .light:nth-child(4){animation-delay:.9s}
  .light:nth-child(5){animation-delay:1.2s}
  @keyframes twinkle{
    0%,100%{opacity:.3;transform:scale(.8)}
    50%{opacity:1;transform:scale(1.2)}
  }

  /* Layout */
  .wrap{position:relative;z-index:10;width:100%;max-width:880px;margin:0 auto;padding:32px 20px 60px}

  /* TOP BAR */
  .topbar{
    display:flex;align-items:center;justify-content:space-between;
    padding:16px 0 32px;
    border-bottom:1px solid rgba(232,237,233,.08);
    margin-bottom:40px;
  }
  .logo-group{display:flex;align-items:center;gap:12px}
  .logo-img{width:44px;height:44px;border-radius:50%;border:1px solid rgba(232,198,106,.4);object-fit:cover}
  .logo-text{font-size:18px;font-weight:800;letter-spacing:4px;color:#e8ede9}
  .logo-text span{color:#e8c66a}
  .nav-links{display:flex;gap:24px;font-size:13px;font-weight:600}
  .nav-links a{color:#9aa8a0;text-decoration:none;letter-spacing:1px;transition:color .2s}
  .nav-links a:hover{color:#e8c66a}

  /* HERO */
  .hero{text-align:center;padding:40px 0 60px}
  .hero-tag{
    display:inline-block;
    font-size:11px;
    letter-spacing:4px;
    color:#e8c66a;
    font-weight:800;
    text-transform:uppercase;
    margin-bottom:20px;
    padding:6px 14px;
    border:1px solid rgba(232,198,106,.3);
    border-radius:20px;
  }
  .hero h1{
    font-size:64px;
    font-weight:900;
    letter-spacing:-2px;
    line-height:1;
    color:#e8ede9;
    margin-bottom:20px;
  }
  .hero h1 span{
    background:linear-gradient(180deg,#f5e5b0,#e8c66a 50%,#b89442);
    -webkit-background-clip:text;background-clip:text;
    -webkit-text-fill-color:transparent;
  }
  .hero-sub{
    font-size:18px;
    color:#9aa8a0;
    max-width:520px;
    margin:0 auto 36px;
    line-height:1.7;
  }
  .hero-cta{
    display:inline-flex;align-items:center;gap:10px;
    padding:18px 40px;
    background:#e8c66a;
    color:#0a0e0c;
    font-weight:800;
    font-size:14px;
    letter-spacing:2px;
    text-transform:uppercase;
    text-decoration:none;
    border-radius:6px;
    transition:all .2s;
  }
  .hero-cta:hover{background:#f5e5b0;transform:translateY(-2px);box-shadow:0 8px 30px rgba(232,198,106,.3)}

  /* STATS ROW */
  .stats-row{
    display:grid;
    grid-template-columns:repeat(4,1fr);
    gap:1px;
    background:rgba(232,237,233,.08);
    border-radius:8px;
    overflow:hidden;
    margin-bottom:60px;
  }
  .stat-card{
    background:#0a0e0c;
    padding:28px 20px;
    text-align:center;
  }
  .stat-num{font-size:32px;font-weight:900;color:#e8c66a;line-height:1;letter-spacing:-1px}
  .stat-label{font-size:10px;color:#6b7a72;letter-spacing:2px;text-transform:uppercase;margin-top:8px;font-weight:700}

  /* SECTION */
  .section{margin-bottom:70px}
  .section-title{
    font-size:11px;
    letter-spacing:5px;
    color:#e8c66a;
    font-weight:800;
    text-transform:uppercase;
    margin-bottom:8px;
  }
  .section-heading{
    font-size:36px;
    font-weight:900;
    letter-spacing:-1px;
    color:#e8ede9;
    margin-bottom:28px;
    line-height:1.1;
  }
  .section-heading span{color:#e8c66a}

  /* FEATURES */
  .features{
    display:grid;
    grid-template-columns:repeat(2,1fr);
    gap:1px;
    background:rgba(232,237,233,.08);
    border-radius:8px;
    overflow:hidden;
  }
  .feature{
    background:#0a0e0c;
    padding:32px 28px;
    transition:background .2s;
  }
  .feature:hover{background:#0e1410}
  .feature-num{
    font-size:11px;
    color:#6b7a72;
    letter-spacing:2px;
    font-weight:800;
    margin-bottom:14px;
  }
  .feature-title{
    font-size:18px;
    font-weight:800;
    color:#e8ede9;
    margin-bottom:8px;
    letter-spacing:.5px;
  }
  .feature-desc{
    font-size:13px;
    color:#9aa8a0;
    line-height:1.7;
  }

  /* STEPS */
  .steps{
    display:grid;
    grid-template-columns:repeat(3,1fr);
    gap:24px;
    position:relative;
  }
  .step-card{
    padding:32px 24px;
    background:#0e1410;
    border:1px solid rgba(232,237,233,.08);
    border-radius:8px;
    position:relative;
  }
  .step-num-big{
    font-size:48px;
    font-weight:900;
    color:#e8c66a;
    line-height:1;
    margin-bottom:16px;
    letter-spacing:-2px;
  }
  .step-title{
    font-size:16px;
    font-weight:800;
    color:#e8ede9;
    margin-bottom:8px;
  }
  .step-desc{
    font-size:13px;
    color:#9aa8a0;
    line-height:1.7;
  }

  /* DEPLOY GRID */
  .deploy-grid{
    display:grid;
    grid-template-columns:repeat(2,1fr);
    gap:1px;
    background:rgba(232,237,233,.08);
    border-radius:8px;
    overflow:hidden;
  }
  .deploy-card{
    background:#0a0e0c;
    padding:28px 24px;
    text-decoration:none;
    color:#e8ede9;
    transition:background .2s;
    display:block;
  }
  .deploy-card:hover{background:#0e1410}
  .deploy-card-title{
    font-size:16px;
    font-weight:800;
    color:#e8ede9;
    margin-bottom:4px;
  }
  .deploy-card-price{
    font-size:11px;
    color:#e8c66a;
    letter-spacing:2px;
    text-transform:uppercase;
    font-weight:800;
    margin-bottom:8px;
  }
  .deploy-card-desc{
    font-size:12px;
    color:#9aa8a0;
    line-height:1.6;
  }
  .deploy-card.full{
    grid-column:1/-1;
    text-align:center;
    padding:32px;
  }
  .deploy-card.full .deploy-card-title{font-size:20px}
  .deploy-card.full:hover{background:#0e1410}

  /* CODE BLOCK */
  .code-section{margin-top:32px}
  .code-tab{
    display:inline-block;
    padding:8px 16px;
    background:rgba(232,198,106,.1);
    color:#e8c66a;
    font-size:11px;
    letter-spacing:2px;
    text-transform:uppercase;
    font-weight:800;
    border-radius:4px;
    margin-bottom:12px;
  }
  .code-block{
    background:#060a08;
    border:1px solid rgba(232,237,233,.08);
    border-radius:6px;
    padding:20px 24px;
    font-family:'JetBrains Mono','Courier New',monospace;
    font-size:13px;
    color:#c8d4cc;
    overflow-x:auto;
    margin-bottom:16px;
    line-height:1.8;
  }
  .code-block .comment{color:#4a8a5e}
  .code-block .key{color:#e8c66a}

  /* DEV CARD */
  .dev-card{
    display:flex;
    align-items:center;
    gap:32px;
    padding:40px;
    background:#0e1410;
    border:1px solid rgba(232,237,233,.08);
    border-radius:8px;
  }
  .dev-img{
    width:100px;
    height:100px;
    border-radius:50%;
    object-fit:cover;
    border:2px solid rgba(232,198,106,.4);
    flex-shrink:0;
  }
  .dev-info{flex:1}
  .dev-name{font-size:24px;font-weight:900;color:#e8ede9;margin-bottom:4px;letter-spacing:.5px}
  .dev-role{font-size:13px;color:#e8c66a;margin-bottom:12px;letter-spacing:2px;text-transform:uppercase;font-weight:800}
  .dev-desc{font-size:13px;color:#9aa8a0;line-height:1.7}
  .dev-links{margin-top:16px;display:flex;gap:12px;flex-wrap:wrap}
  .dev-link{
    font-size:12px;
    color:#9aa8a0;
    text-decoration:none;
    letter-spacing:1px;
    font-weight:700;
    padding:8px 16px;
    border:1px solid rgba(232,237,233,.15);
    border-radius:4px;
    transition:all .2s;
  }
  .dev-link:hover{border-color:#e8c66a;color:#e8c66a}

  /* FOOTER */
  .page-footer{
    text-align:center;
    padding:60px 0 20px;
    border-top:1px solid rgba(232,237,233,.08);
    margin-top:60px;
    color:#6b7a72;
    font-size:12px;
    letter-spacing:2px;
    font-weight:600;
    text-transform:uppercase;
  }
  .page-footer span{color:#e8c66a}

  /* PAIRING PAGE */
  .pair-wrap{max-width:560px}
  .back-link{
    display:inline-flex;align-items:center;gap:6px;
    color:#9aa8a0;text-decoration:none;
    font-size:12px;letter-spacing:2px;
    font-weight:800;text-transform:uppercase;
    margin-bottom:32px;
    transition:color .2s;
  }
  .back-link:hover{color:#e8c66a}

  .stats-mini{
    display:grid;
    grid-template-columns:repeat(3,1fr);
    gap:1px;
    background:rgba(232,237,233,.08);
    border-radius:6px;
    overflow:hidden;
    margin-bottom:28px;
  }
  .stat-mini{
    background:#0a0e0c;
    padding:20px 12px;
    text-align:center;
  }
  .stat-mini-num{font-size:24px;font-weight:900;color:#e8c66a;line-height:1}
  .stat-mini-label{font-size:10px;color:#6b7a72;letter-spacing:2px;text-transform:uppercase;margin-top:6px;font-weight:700}

  .pair-card{
    background:#0e1410;
    border:1px solid rgba(232,237,233,.08);
    border-radius:8px;
    padding:40px 32px;
  }
  .pair-title{
    font-size:28px;
    font-weight:900;
    letter-spacing:-.5px;
    color:#e8ede9;
    text-align:center;
    margin-bottom:4px;
  }
  .pair-sub{
    text-align:center;
    color:#6b7a72;
    font-size:11px;
    letter-spacing:4px;
    text-transform:uppercase;
    font-weight:800;
    margin-bottom:32px;
  }

  .progress{
    display:flex;
    justify-content:center;
    gap:8px;
    margin-bottom:32px;
  }
  .progress-step{
    width:32px;height:32px;
    border-radius:50%;
    display:flex;align-items:center;justify-content:center;
    font-size:12px;font-weight:900;
    background:rgba(232,237,233,.05);
    color:#6b7a72;
    border:1px solid rgba(232,237,233,.1);
    transition:all .3s;
  }
  .progress-step.active{
    background:#e8c66a;
    color:#0a0e0c;
    border-color:#e8c66a;
  }
  .progress-step.done{
    background:#4a8a5e;
    color:#fff;
    border-color:#4a8a5e;
  }

  .tabs{
    display:flex;
    gap:1px;
    margin-bottom:28px;
    background:rgba(232,237,233,.08);
    border-radius:6px;
    overflow:hidden;
  }
  .tab{
    flex:1;
    padding:14px;
    text-align:center;
    cursor:pointer;
    color:#6b7a72;
    font-size:12px;
    font-weight:800;
    letter-spacing:2px;
    text-transform:uppercase;
    border:none;
    background:#0a0e0c;
    transition:all .2s;
  }
  .tab.active{background:#e8c66a;color:#0a0e0c}
  .tab:hover:not(.active){color:#e8ede9}

  label{
    display:block;
    color:#9aa8a0;
    font-size:11px;
    margin:16px 0 8px;
    letter-spacing:2px;
    text-transform:uppercase;
    font-weight:800;
  }
  input{
    width:100%;
    padding:16px 18px;
    border-radius:6px;
    border:1px solid rgba(232,237,233,.12);
    background:#060a08;
    color:#e8ede9;
    font-size:15px;
    outline:none;
    font-family:'JetBrains Mono','Courier New',monospace;
    transition:border .2s;
  }
  input:focus{border-color:#e8c66a}

  button.primary{
    width:100%;
    padding:16px;
    border:none;
    border-radius:6px;
    cursor:pointer;
    background:#e8c66a;
    color:#0a0e0c;
    font-weight:900;
    font-size:13px;
    letter-spacing:2px;
    margin-top:24px;
    text-transform:uppercase;
    transition:all .2s;
  }
  button.primary:hover:not(:disabled){background:#f5e5b0;transform:translateY(-1px)}
  button.primary:disabled{opacity:.4;cursor:not-allowed}

  button.secondary{
    width:100%;
    padding:14px;
    border:1px solid rgba(232,237,233,.15);
    border-radius:6px;
    cursor:pointer;
    background:transparent;
    color:#e8ede9;
    font-weight:800;
    font-size:12px;
    letter-spacing:2px;
    margin-top:12px;
    text-transform:uppercase;
    transition:all .2s;
  }
  button.secondary:hover{border-color:#e8c66a;color:#e8c66a}

  .code-display{
    font-family:'JetBrains Mono','Courier New',monospace;
    font-size:32px;
    letter-spacing:10px;
    text-align:center;
    color:#e8c66a;
    background:#060a08;
    border:1px solid rgba(232,198,106,.3);
    padding:28px;
    border-radius:8px;
    margin:24px 0;
    font-weight:800;
  }

  .step-card-pair{
    background:rgba(232,198,106,.04);
    padding:20px;
    border-radius:6px;
    border-left:3px solid #e8c66a;
    color:#c8d4cc;
    font-size:13px;
    line-height:2;
  }
  .step-card-pair b{color:#e8c66a;font-weight:800}
  .step-card-pair .num{
    display:inline-block;
    width:22px;height:22px;line-height:22px;
    text-align:center;
    background:#e8c66a;
    color:#0a0e0c;
    border-radius:50%;
    font-weight:900;
    font-size:11px;
    margin-right:10px;
  }

  .qr-container{
    margin:24px auto;
    width:max-content;
    background:#fff;
    padding:16px;
    border-radius:8px;
  }
  .qr-container img{display:block;width:280px;height:280px}
  .qr-empty{
    width:280px;height:280px;
    display:flex;align-items:center;justify-content:center;
    color:#0a0e0c;
    font-size:13px;
    background:#fff;
    font-weight:800;
    letter-spacing:2px;
  }
  .qr-timer{
    text-align:center;
    margin-top:12px;
    color:#6b7a72;
    font-size:11px;
    letter-spacing:2px;
    text-transform:uppercase;
    font-weight:800;
  }
  .qr-timer strong{color:#e8c66a;font-family:'JetBrains Mono','Courier New',monospace;letter-spacing:0}

  .session-box{
    background:#060a08;
    border:1px solid rgba(232,198,106,.3);
    border-radius:6px;
    padding:16px;
    max-height:180px;
    overflow-y:auto;
    font-family:'JetBrains Mono','Courier New',monospace;
    font-size:11px;
    color:#e8c66a;
    word-break:break-all;
    margin-top:12px;
    line-height:1.6;
  }
  .session-meta{
    display:flex;
    justify-content:space-between;
    font-size:11px;
    color:#6b7a72;
    margin-top:10px;
    padding:0 4px;
    letter-spacing:1px;
    text-transform:uppercase;
    font-weight:700;
  }
  .session-meta strong{color:#e8c66a}

  .btn-row{display:flex;gap:8px;margin-top:14px}
  .btn-row button{flex:1;margin-top:0}

  .status{text-align:center;margin-top:20px;font-size:12px;letter-spacing:1px;font-weight:700}
  .status.loading{color:#e8c66a}
  .status.err{color:#d94444}
  .status.ok{color:#4a8a5e}

  .success-icon{
    width:70px;height:70px;
    margin:8px auto 20px;
    border-radius:50%;
    background:#4a8a5e;
    display:flex;align-items:center;justify-content:center;
    font-size:36px;color:#fff;font-weight:900;
  }

  .expiry-warning{
    background:rgba(217,68,68,.1);
    border:1px solid rgba(217,68,68,.3);
    border-radius:6px;
    padding:12px 16px;
    font-size:12px;
    color:#d94444;
    text-align:center;
    margin-top:14px;
    font-weight:800;
    letter-spacing:1px;
  }

  .hidden{display:none}

  @media(max-width:768px){
    .hero h1{font-size:42px}
    .hero-sub{font-size:15px}
    .stats-row{grid-template-columns:repeat(2,1fr)}
    .features{grid-template-columns:1fr}
    .steps{grid-template-columns:1fr}
    .deploy-grid{grid-template-columns:1fr}
    .dev-card{flex-direction:column;text-align:center;gap:20px}
    .section-heading{font-size:26px}
    .topbar{flex-direction:column;gap:16px}
    .nav-links{gap:16px;font-size:11px}
  }
  @media(max-width:520px){
    .tree{display:none}
    .wrap{padding:20px 14px 40px}
    .hero h1{font-size:36px}
    .pair-card{padding:28px 20px}
    .qr-container img,.qr-empty{width:240px;height:240px}
    .code-display{font-size:24px;letter-spacing:6px;padding:20px}
  }
`;

/* ═══════════════ SHARED HTML/JS ═══════════════ */
const SHARED_TREES = `
<div id="snowContainer"></div>

<div class="tree left">
  <div class="tree-star">&#9733;</div>
  <div class="tree-rows">   /\\
  /  \\
 /    \\
/______\\</div>
  <div class="tree-lights">
    <span class="light r"></span><span class="light y"></span><span class="light b"></span><span class="light g"></span><span class="light r"></span>
  </div>
  <div class="tree-rows">    /\\
   /  \\
  /    \\
 /______\\
    ||
    ||</div>
</div>

<div class="tree right">
  <div class="tree-star">&#9733;</div>
  <div class="tree-rows">   /\\
  /  \\
 /    \\
/______\\</div>
  <div class="tree-lights">
    <span class="light b"></span><span class="light g"></span><span class="light r"></span><span class="light y"></span><span class="light b"></span>
  </div>
  <div class="tree-rows">    /\\
   /  \\
  /    \\
 /______\\
    ||
    ||</div>
</div>
`;

const SHARED_SNOW_JS = `
(function initSnow() {
  const container = document.getElementById('snowContainer');
  if (!container) return;
  const COUNT = 60;
  for (let i = 0; i < COUNT; i++) {
    const flake = document.createElement('div');
    flake.className = 'snowflake';
    flake.textContent = ['&#10052;','&#10053;','&#10054;','*','.'][Math.floor(Math.random()*5)];
    flake.innerHTML = ['&#10052;','&#10053;','&#10054;','*','.'][Math.floor(Math.random()*5)];
    flake.style.left = Math.random() * 100 + 'vw';
    flake.style.fontSize = (8 + Math.random() * 16) + 'px';
    flake.style.animationDuration = (6 + Math.random() * 10) + 's';
    flake.style.animationDelay = (Math.random() * 15) + 's';
    flake.style.opacity = (0.4 + Math.random() * 0.6).toFixed(2);
    container.appendChild(flake);
  }
})();
`;

/* ═══════════════ LANDING PAGE ═══════════════ */
app.get('/', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');

  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${BOT_NAME} — Landing</title>
<link rel="icon" href="${PROFILE_IMG}"/>
<style>${SHARED_CSS}</style>
</head>
<body>
${SHARED_TREES}

<div class="wrap">
  <div class="topbar">
    <div class="logo-group">
      <img src="${PROFILE_IMG}" class="logo-img" alt="Logo"/>
      <div class="logo-text">KLAUS <span>XMD</span></div>
    </div>
    <div class="nav-links">
      <a href="/pair">Get Session</a>
      <a href="${REPO_URL}" target="_blank">GitHub</a>
    </div>
  </div>

  <!-- HERO -->
  <section class="hero">
    <div class="hero-tag">WhatsApp Bot · Christmas Edition</div>
    <h1>KLAUS <span>XMD</span></h1>
    <p class="hero-sub">The ultimate WhatsApp automation experience. 90+ commands, group guard, AI tools, and full customization. Deploy in minutes.</p>
    <a href="/pair" class="hero-cta">Get Your Session ID →</a>
  </section>

  <!-- STATS -->
  <div class="stats-row">
    <div class="stat-card">
      <div class="stat-num">90+</div>
      <div class="stat-label">Commands</div>
    </div>
    <div class="stat-card">
      <div class="stat-num">3</div>
      <div class="stat-label">Menu Styles</div>
    </div>
    <div class="stat-card">
      <div class="stat-num">109</div>
      <div class="stat-label">Text Effects</div>
    </div>
    <div class="stat-card">
      <div class="stat-num">24/7</div>
      <div class="stat-label">Uptime</div>
    </div>
  </div>

  <!-- FEATURES -->
  <section class="section">
    <div class="section-title">What It Does</div>
    <h2 class="section-heading">Powerful <span>Features</span></h2>
    <div class="features">
      <div class="feature">
        <div class="feature-num">01</div>
        <div class="feature-title">Downloaders</div>
        <div class="feature-desc">YouTube, TikTok, Instagram, Facebook, Spotify, Twitter, Pinterest. All in one place.</div>
      </div>
      <div class="feature">
        <div class="feature-num">02</div>
        <div class="feature-title">AI Tools</div>
        <div class="feature-desc">GPT, Gemini, image generation, summarizer. Ask anything, get answers.</div>
      </div>
      <div class="feature">
        <div class="feature-num">03</div>
        <div class="feature-title">Stickers</div>
        <div class="feature-desc">Image to sticker, video to sticker, take someone else's sticker with your own name.</div>
      </div>
      <div class="feature">
        <div class="feature-num">04</div>
        <div class="feature-title">Text Effects</div>
        <div class="feature-desc">109 TextPro styles. Neon, fire, chrome, glitter, 3D, and more.</div>
      </div>
      <div class="feature">
        <div class="feature-num">05</div>
        <div class="feature-title">Group Guard</div>
        <div class="feature-desc">Antilink, antispam, 3-strike system, per-group settings. Keeps your chat clean.</div>
      </div>
      <div class="feature">
        <div class="feature-num">06</div>
        <div class="feature-title">Automation</div>
        <div class="feature-desc">Auto view, react, read, typing, bio, block. The bot handles everything.</div>
      </div>
    </div>
  </section>

  <!-- STEPS -->
  <section class="section">
    <div class="section-title">Quick Start</div>
    <h2 class="section-heading">Up and <span>Running</span></h2>
    <div class="steps">
      <div class="step-card">
        <div class="step-num-big">01</div>
        <div class="step-title">Get Session</div>
        <div class="step-desc">Click Get Session ID. Pair your WhatsApp with a code or QR.</div>
      </div>
      <div class="step-card">
        <div class="step-num-big">02</div>
        <div class="step-title">Deploy</div>
        <div class="step-desc">Pick a host. Paste SESSION_ID. Deploy. That's it.</div>
      </div>
      <div class="step-card">
        <div class="step-num-big">03</div>
        <div class="step-title">Use</div>
        <div class="step-desc">Send .menu in WhatsApp. Bot responds instantly.</div>
      </div>
    </div>
  </section>

  <!-- DEPLOY -->
  <section class="section">
    <div class="section-title">Where to Deploy</div>
    <h2 class="section-heading">Pick Your <span>Host</span></h2>
    <div class="deploy-grid">
      <a class="deploy-card" href="https://render.com" target="_blank">
        <div class="deploy-card-title">Render</div>
        <div class="deploy-card-price">Free Tier</div>
        <div class="deploy-card-desc">Deploy from GitHub in 5 minutes. Best for beginners.</div>
      </a>
      <a class="deploy-card" href="https://railway.app" target="_blank">
        <div class="deploy-card-title">Railway</div>
        <div class="deploy-card-price">$5/month</div>
        <div class="deploy-card-desc">Fast, reliable, no credit card for trial. Great for production.</div>
      </a>
      <a class="deploy-card" href="https://heroku.com" target="_blank">
        <div class="deploy-card-title">Heroku</div>
        <div class="deploy-card-price">Paid</div>
        <div class="deploy-card-desc">Enterprise-grade. Good for scaling.</div>
      </a>
      <a class="deploy-card" href="https://katabump.com" target="_blank">
        <div class="deploy-card-title">KataBump</div>
        <div class="deploy-card-price">Panel</div>
        <div class="deploy-card-desc">Simple control panel. No git required.</div>
      </a>
      <a class="deploy-card full" href="/api/download-project">
        <div class="deploy-card-title">Download Project ZIP</div>
        <div class="deploy-card-desc" style="margin-top:8px">Full source code. Extract, install, run.</div>
      </a>
    </div>

    <div class="code-section">
      <div class="code-tab">Render Deploy</div>
      <div class="code-block"><span class="comment"># 1. Push to GitHub (if not done)</span>
git add . && git commit -m "deploy" && git push

<span class="comment"># 2. Render.com → New Web Service</span>
<span class="comment">#    Connect your repo</span>
Build Command: <span class="key">npm install</span>
Start Command: <span class="key">node index.js</span>

<span class="comment"># 3. Add Environment Variables</span>
SESSION_ID = your_session_id
OWNER_NUMBER = 2547XXXXXXXX</div>

      <div class="code-tab">Railway Deploy</div>
      <div class="code-block">railway login
railway init
railway up
railway variables set SESSION_ID=xxx OWNER_NUMBER=xxx
railway logs</div>

      <div class="code-tab">Heroku Deploy</div>
      <div class="code-block">heroku create klaus-xmd
heroku config:set SESSION_ID=xxx OWNER_NUMBER=xxx
git push heroku main
heroku ps:scale worker=1
heroku logs --tail</div>

      <div class="code-tab">VPS / Local</div>
      <div class="code-block">git clone ${REPO_URL}
cd KLAUS-XMD
npm install

SESSION_ID="xxx" OWNER_NUMBER="xxx" node index.js</div>
    </div>
  </section>

  <!-- DEV -->
  <section class="section">
    <div class="section-title">Developer</div>
    <h2 class="section-heading">Built by <span>Warrior Felix</span></h2>
    <div class="dev-card">
      <img src="${PROFILE_IMG}" class="dev-img" alt="${OWNER_NAME}"/>
      <div class="dev-info">
        <div class="dev-name">${OWNER_NAME}</div>
        <div class="dev-role">Founder · KLAUS TECH · Nairobi, Kenya</div>
        <div class="dev-desc">Building automation tools for the modern web. WhatsApp bots, APIs, and developer tools.</div>
        <div class="dev-links">
          <a href="https://wa.me/254701881604" class="dev-link">+254 701 881 604</a>
          <a href="${REPO_URL}" class="dev-link">GitHub</a>
        </div>
      </div>
    </div>
  </section>

  <footer class="page-footer">
    Powered by <span>KLAUS TECH</span> · Merry Christmas · 2026
  </footer>
</div>

<script>${SHARED_SNOW_JS}</script>
</body>
</html>`);
});

/* ═══════════════ PAIRING PAGE ═══════════════ */
app.get('/pair', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');

  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${BOT_NAME} — Get Session</title>
<link rel="icon" href="${PROFILE_IMG}"/>
<style>${SHARED_CSS}</style>
</head>
<body>
${SHARED_TREES}

<div class="wrap pair-wrap">
  <a href="/" class="back-link">← Back to Home</a>

  <div class="stats-mini">
    <div class="stat-mini">
      <div class="stat-mini-num" id="statActive">0</div>
      <div class="stat-mini-label">Active</div>
    </div>
    <div class="stat-mini">
      <div class="stat-mini-num" id="statTotal">0</div>
      <div class="stat-mini-label">Total</div>
    </div>
    <div class="stat-mini">
      <div class="stat-mini-num" id="statSuccess">0</div>
      <div class="stat-mini-label">Success</div>
    </div>
  </div>

  <div class="pair-card">
    <h1 class="pair-title">Get Session ID</h1>
    <div class="pair-sub">Pair Your WhatsApp</div>

    <div class="progress" id="progress">
      <div class="progress-step active" data-step="1">1</div>
      <div class="progress-step" data-step="2">2</div>
      <div class="progress-step" data-step="3">3</div>
    </div>

    <div id="step1">
      <div class="tabs">
        <button class="tab active" id="tabPair" onclick="switchTab('pair')">Pairing Code</button>
        <button class="tab" id="tabQr" onclick="switchTab('qr')">QR Code</button>
      </div>
      <div id="pairForm">
        <label>WhatsApp Number</label>
        <input id="phone" placeholder="254701881604" maxlength="15" autocomplete="off" inputmode="numeric"/>
        <button class="primary" id="btnPair">Generate Pairing Code</button>
      </div>
      <div id="qrForm" class="hidden">
        <div style="text-align:center;color:#9aa8a0;font-size:13px;margin:16px 0 8px">
          Generate a QR code and scan it with WhatsApp.
        </div>
        <button class="primary" id="btnQr">Generate QR Code</button>
      </div>
      <div id="status1" class="status"></div>
    </div>

    <div id="step2Pair" class="hidden">
      <div style="text-align:center;color:#9aa8a0;font-size:11px;letter-spacing:3px;text-transform:uppercase;font-weight:800;margin-bottom:12px">Your Pairing Code</div>
      <div id="code" class="code-display">----</div>
      <div class="step-card-pair">
        <div><span class="num">1</span> Open WhatsApp → Settings → Linked Devices</div>
        <div><span class="num">2</span> Tap <b>"Link with phone number"</b></div>
        <div><span class="num">3</span> Enter the code above → confirm</div>
      </div>
      <div id="status2" class="status loading">Waiting for code entry...</div>
      <div id="expiryWarnPair" class="expiry-warning hidden">Session expires in <span id="expireTimePair">10:00</span></div>
    </div>

    <div id="step2Qr" class="hidden" style="text-align:center">
      <div style="color:#9aa8a0;font-size:11px;letter-spacing:3px;text-transform:uppercase;font-weight:800;margin-bottom:16px">Scan This QR</div>
      <div class="qr-container" id="qrWrap"><div class="qr-empty" id="qrEmpty">GENERATING</div></div>
      <div class="qr-timer" id="qrTimer">Refresh in <strong id="qrTime">--</strong>s</div>
      <button class="secondary" id="btnRefreshQr" onclick="refreshQr()">Refresh QR</button>
      <div class="step-card-pair" style="text-align:left;margin-top:16px">
        <div><span class="num">1</span> Open WhatsApp → Settings → Linked Devices</div>
        <div><span class="num">2</span> Tap <b>"Link a Device"</b></div>
        <div><span class="num">3</span> Point your camera at the QR</div>
      </div>
      <div id="statusQr" class="status loading">Waiting for scan...</div>
      <div id="expiryWarnQr" class="expiry-warning hidden">Session expires in <span id="expireTimeQr">10:00</span></div>
    </div>

    <div id="step3" class="hidden">
      <div class="success-icon">&#10003;</div>
      <div style="text-align:center;color:#e8c66a;font-weight:900;font-size:16px;margin-bottom:16px;letter-spacing:3px;text-transform:uppercase">Session Ready</div>
      <div class="step-card-pair">Copy the SESSION_ID below and paste it as an environment variable on your bot host.</div>
      <div id="session" class="session-box"></div>
      <div class="session-meta">
        <span>Length: <strong id="sessionLen">0</strong></span>
        <span>Status: <strong>Ready</strong></span>
      </div>
      <div class="btn-row">
        <button class="copy-btn primary" id="copyBtn" style="margin-top:0">Copy</button>
        <button class="secondary" id="downloadBtn" style="margin-top:0">Download</button>
      </div>
      <div style="text-align:center;margin-top:16px">
        <a href="/" class="secondary" style="text-decoration:none;display:inline-block;padding:12px 20px;width:auto">← Back to Home</a>
      </div>
    </div>
  </div>

  <footer class="page-footer">
    Powered by <span>KLAUS TECH</span> · Merry Christmas
  </footer>
</div>

<script>
${SHARED_SNOW_JS}

const $ = id => document.getElementById(id);
let pollTimer = null;
let currentMethod = 'pair';
let currentId = null;
let expireTimer = null;

$('phone').addEventListener('input', (e) => {
  const cleaned = e.target.value.replace(/\\D/g, '').slice(0, 15);
  if (e.target.value !== cleaned) e.target.value = cleaned;
});

function setProgress(step) {
  document.querySelectorAll('.progress-step').forEach(el => {
    const n = parseInt(el.dataset.step);
    el.classList.toggle('active', n === step);
    el.classList.toggle('done', n < step);
  });
}

function switchTab(method) {
  currentMethod = method;
  $('tabPair').classList.toggle('active', method === 'pair');
  $('tabQr').classList.toggle('active', method === 'qr');
  $('pairForm').classList.toggle('hidden', method !== 'pair');
  $('qrForm').classList.toggle('hidden', method !== 'qr');
  $('status1').textContent = '';
  $('status1').className = 'status';
}

function showFailure(msg) {
  if (pollTimer) clearInterval(pollTimer);
  if (expireTimer) clearInterval(expireTimer);
  $('step2Pair').classList.add('hidden');
  $('step2Qr').classList.add('hidden');
  $('step1').classList.remove('hidden');
  setProgress(1);
  $('btnPair').disabled = false;
  $('btnQr').disabled = false;
  $('status1').className = 'status err';
  $('status1').textContent = msg || 'Something went wrong.';
}

function fmtTime(s) {
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}

function startExpireTimer(secs, spanId, warnId) {
  if (expireTimer) clearInterval(expireTimer);
  let r = secs;
  const upd = () => {
    if (r <= 0) { clearInterval(expireTimer); return; }
    $(spanId).textContent = fmtTime(r);
    if (r <= 120) $(warnId).classList.remove('hidden');
    r--;
  };
  upd();
  expireTimer = setInterval(upd, 1000);
}

async function updateStats() {
  try {
    const r = await fetch('/api/stats');
    const d = await r.json();
    $('statActive').textContent = d.activeSessions;
    $('statTotal').textContent = d.totalSessions;
    $('statSuccess').textContent = d.totalSuccess;
  } catch {}
}
updateStats();
setInterval(updateStats, 5000);

$('btnPair').onclick = async () => {
  const phone = $('phone').value.replace(/\\D/g, '');
  if (phone.length < 8 || phone.length > 15) {
    $('status1').className = 'status err';
    $('status1').textContent = 'Invalid number. Use 8-15 digits.';
    return;
  }
  $('btnPair').disabled = true;
  $('status1').className = 'status loading';
  $('status1').textContent = 'Generating pairing code...';

  try {
    const r = await fetch('/api/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone, method: 'pair' })
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'Failed');

    currentId = d.id;
    $('code').textContent = d.code ? d.code.slice(0,4) + '-' + d.code.slice(4) : '----';
    $('step1').classList.add('hidden');
    $('step2Pair').classList.remove('hidden');
    setProgress(2);
    updateStats();
    poll(d.id);
  } catch (e) {
    $('status1').className = 'status err';
    $('status1').textContent = e.message;
    $('btnPair').disabled = false;
  }
};

$('btnQr').onclick = async () => {
  $('btnQr').disabled = true;
  $('status1').className = 'status loading';
  $('status1').textContent = 'Generating QR...';

  try {
    const r = await fetch('/api/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'qr' })
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'Failed');

    currentId = d.id;
    $('step1').classList.add('hidden');
    $('step2Qr').classList.remove('hidden');
    setProgress(2);
    updateStats();
    if (d.qr) setQrImage(d.qr);
    pollForQr(d.id);
  } catch (e) {
    $('status1').className = 'status err';
    $('status1').textContent = e.message;
    $('btnQr').disabled = false;
  }
};

async function refreshQr() {
  if (!currentId) return;
  $('btnRefreshQr').disabled = true;
  $('qrWrap').innerHTML = '<div class="qr-empty" id="qrEmpty">GENERATING</div>';
  try {
    const r = await fetch('/api/refresh-qr/' + currentId, { method: 'POST' });
    const d = await r.json();
    if (d.ok && d.qr) setQrImage(d.qr);
  } catch (e) {}
  $('btnRefreshQr').disabled = false;
}

function setQrImage(dataUrl) {
  $('qrWrap').innerHTML = '<img id="qrImg" alt="QR"/>';
  $('qrImg').src = dataUrl;
}

function pollForQr(id) {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    try {
      const r = await fetch('/api/status/' + id);
      const d = await r.json();
      if (d.status === 'failed') return showFailure(d.error);
      if (d.qr && d.status !== 'connected' && d.status !== 'ready') {
        if ($('qrImg')?.src !== d.qr) setQrImage(d.qr);
      }
      if (d.qrRefreshIn !== undefined) {
        const t = $('qrTime');
        if (t) t.textContent = d.qrRefreshIn;
      }
      if (d.ageRemaining && !expireTimer) {
        startExpireTimer(d.ageRemaining, 'expireTimeQr', 'expiryWarnQr');
      }
      if (d.status === 'ready' && d.sessionId) {
        clearInterval(pollTimer);
        if (expireTimer) clearInterval(expireTimer);
        $('step2Qr').classList.add('hidden');
        $('step3').classList.remove('hidden');
        setProgress(3);
        $('session').textContent = d.sessionId;
        $('sessionLen').textContent = d.sessionId.length;
        updateStats();
      } else if (d.status === 'connected') {
        $('statusQr').textContent = 'Connected — generating session...';
      }
    } catch {}
  }, 1500);
}

function poll(id) {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    try {
      const r = await fetch('/api/status/' + id);
      const d = await r.json();
      if (d.status === 'failed') return showFailure(d.error);
      if (d.ageRemaining && !expireTimer) {
        startExpireTimer(d.ageRemaining, 'expireTimePair', 'expiryWarnPair');
      }
      if (d.status === 'ready' && d.sessionId) {
        clearInterval(pollTimer);
        if (expireTimer) clearInterval(expireTimer);
        $('step2Pair').classList.add('hidden');
        $('step3').classList.remove('hidden');
        setProgress(3);
        $('session').textContent = d.sessionId;
        $('sessionLen').textContent = d.sessionId.length;
        updateStats();
      } else if (d.status === 'connected') {
        $('status2').textContent = 'Connected — generating session...';
      }
    } catch {}
  }, 1500);
}

$('copyBtn').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('session').textContent);
    $('copyBtn').textContent = 'Copied';
    setTimeout(() => $('copyBtn').textContent = 'Copy', 2000);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = $('session').textContent;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    $('copyBtn').textContent = 'Copied';
    setTimeout(() => $('copyBtn').textContent = 'Copy', 2000);
  }
};

$('downloadBtn').onclick = () => {
  const blob = new Blob([$('session').textContent], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'klaus-xmd-session-id.txt';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
};
</script>
</body>
</html>`);
});

/* Health */
app.get('/health', (req, res) => res.send('OK'));

/* Cleanup */
setInterval(() => {
  const now = Date.now();
  for (const [id, entry] of sessions) {
    if (now - entry.createdAt > SESSION_TIMEOUT_MS) destroyEntry(id, entry);
  }
}, 60 * 1000);

app.listen(PORT, () => {
  console.log(`Server: http://localhost:${PORT}`);
  console.log(`Landing: http://localhost:${PORT}/`);
  console.log(`Pairing: http://localhost:${PORT}/pair`);
});