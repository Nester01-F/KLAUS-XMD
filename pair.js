/**
 * KLAUS XMD — Ultimate Christmas Session Server
 * Deploy to Render/Railway: node pair.js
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
const MENU_IMG = 'https://files.catbox.moe/lusgnl.jpg';
const BOT_NAME = 'KLAUS XMD';
const REPO_URL = 'https://github.com/Nester01-F/KLAUS-XMD';
const MAX_RECONNECTS = 10;
const QR_REFRESH_SECONDS = 45;

const sessions = new Map();

function makeId() {
  return Math.random().toString(36).slice(2, 10);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ================= Finalize ================= */
async function finalize(entry) {
  if (entry.exporting || entry.sessionId || entry.closed) return;
  entry.exporting = true;
  try {
    const credsRaw = fs.readFileSync(path.join(entry.dir, 'creds.json'), 'utf8');
    JSON.parse(credsRaw);
    const b64 = Buffer.from(credsRaw, 'utf8').toString('base64');

    entry.sessionId = b64;
    entry.status = 'ready';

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
          caption: 'SESSION_ID (open the file and copy its contents)'
        });
      }
      await sock.sendMessage(me, {
        text: `*${BOT_NAME} SESSION READY*\nPaste the message above into your bot host as SESSION_ID. Never share it with anyone.`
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

/* ================= Socket factory ================= */
async function createSocket(entry) {
  const { state, saveCreds } = await useMultiFileAuthState(entry.dir);

  let version;
  try {
    ({ version } = await fetchLatestBaileysVersion());
  } catch (e) {
    console.error('Version fetch failed, using Baileys default:', e.message);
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
      console.log(`[${entry.id}] closed: ${code} ${lastDisconnect?.error?.message || ''}`);

      if (entry.sessionId) return;

      if (code === DisconnectReason.loggedOut) {
        entry.status = 'failed';
        entry.error = 'Logged out by WhatsApp. Please try again.';
        return;
      }

      entry.reconnects = (entry.reconnects || 0) + 1;
      if (entry.reconnects > MAX_RECONNECTS) {
        entry.status = 'failed';
        entry.error = 'Could not connect to WhatsApp. Please try again.';
        return;
      }
      const delay = code === DisconnectReason.restartRequired ? 1000 : 2500;
      setTimeout(() => {
        if (entry.closed) return;
        createSocket(entry).catch(e => {
          console.error('Reconnect failed:', e.message);
          entry.status = 'failed';
          entry.error = e.message;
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

/* ================= API: CREATE SESSION ================= */
app.post('/api/pair', async (req, res) => {
  const method = req.body?.method === 'qr' ? 'qr' : 'pair';
  const phone = String(req.body?.phone || '').replace(/\D/g, '');

  if (method === 'pair' && !/^\d{8,15}$/.test(phone)) {
    return res.status(400).json({ error: 'Invalid phone. Digits only, no +.' });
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

  try {
    const sock = await createSocket(entry);

    if (method === 'pair') {
      await sleep(3000);
      const code = await sock.requestPairingCode(phone);
      entry.code = code;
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

/* ================= API: STATUS ================= */
app.get('/api/status/:id', (req, res) => {
  const entry = sessions.get(req.params.id);
  if (!entry) return res.status(404).json({ error: 'Session not found' });

  res.json({
    status: entry.status,
    error: entry.error,
    dmSent: !!entry.dmSent,
    code: entry.code,
    qr: entry.qr,
    qrAge: entry.qrGeneratedAt ? Math.floor((Date.now() - entry.qrGeneratedAt) / 1000) : 0,
    qrRefreshIn: entry.qrGeneratedAt ? Math.max(0, QR_REFRESH_SECONDS - Math.floor((Date.now() - entry.qrGeneratedAt) / 1000)) : QR_REFRESH_SECONDS,
    sessionId: entry.sessionId
  });
});

/* ================= API: refresh QR ================= */
app.post('/api/refresh-qr/:id', async (req, res) => {
  const entry = sessions.get(req.params.id);
  if (!entry) return res.status(404).json({ error: 'Session not found' });
  if (entry.method !== 'qr') return res.status(400).json({ error: 'Not a QR session' });
  if (entry.status === 'ready' || entry.closed) return res.status(400).json({ error: 'Session finished' });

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

/* ================= API: download project as ZIP ================= */
app.get('/api/download-project', (req, res) => {
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', 'attachment; filename="KLAUS-XMD.zip"');

  const archive = archiver('zip', { zlib: { level: 9 } });
  archive.on('error', err => {
    console.error('ZIP error:', err);
    res.status(500).end();
  });
  archive.pipe(res);

  const root = path.join(__dirname);
  const exclude = /(^|\/)(node_modules|session|data|\.git|logs|backup_original|bin|tmp)($|\/)/;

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
    } catch (e) {
      console.error(`Read ${dir} failed:`, e.message);
    }
  }

  addDir(root, '');

  const readme = `# KLAUS XMD — Hosting Guide

## Repository
${REPO_URL}

## Method 1: Render (Free, Recommended)
1. Go to https://render.com
2. Sign up with GitHub
3. Click "New +" → "Web Service"
4. Connect your KLAUS-XMD repository
5. Settings:
   - Name: klaus-xmd
   - Environment: Node
   - Build Command: npm install
   - Start Command: node index.js
6. Add environment variables:
   - OWNER_NUMBER=254701881604 (your number)
   - PREFIX=.
   - SESSION_ID=<paste from session site>
7. Click "Create Web Service"

## Method 2: Railway
1. https://railway.app
2. New Project → Deploy from GitHub
3. Add OWNER_NUMBER, PREFIX, SESSION_ID

## Method 3: KataBump
1. https://katabump.com
2. Create Node.js server
3. Upload files or git clone
4. Start

## After Deploying
Send .menu in WhatsApp to test.
`;

  archive.append(readme, { name: 'HOSTING-GUIDE.md' });
  archive.finalize();
});

/* ================= Web UI ================= */
app.get('/', (req, res) => {
  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${BOT_NAME} — Christmas Session</title>
<link rel="icon" href="${PROFILE_IMG}"/>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  html{height:100%}
  body{
    font-family:'Segoe UI',system-ui,sans-serif;
    background:#0a1410;
    background-image:
      radial-gradient(circle at 10% 10%, rgba(212,168,67,.08), transparent 40%),
      radial-gradient(circle at 90% 20%, rgba(255,56,56,.06), transparent 40%),
      radial-gradient(circle at 50% 100%, rgba(30,90,58,.15), transparent 50%);
    color:#f0e9d8;
    min-height:100vh;
    padding:20px;
    display:flex;flex-direction:column;align-items:center;
    overflow-x:hidden;
    position:relative;
  }

  /* Snow — visible, fixed, behind content */
  .snow{position:fixed;top:0;left:0;right:0;bottom:0;pointer-events:none;z-index:0;overflow:hidden}
  .snow-layer{
    position:absolute;top:-100%;left:0;right:0;height:200%;
    background-image:
      radial-gradient(3px 3px at 30px 40px, #fff, transparent),
      radial-gradient(2px 2px at 90px 160px, #fff, transparent),
      radial-gradient(3px 3px at 140px 90px, #fff, transparent),
      radial-gradient(2px 2px at 200px 50px, #fff, transparent),
      radial-gradient(3px 3px at 260px 220px, #fff, transparent),
      radial-gradient(2px 2px at 320px 130px, #fff, transparent),
      radial-gradient(3px 3px at 380px 180px, #fff, transparent),
      radial-gradient(2px 2px at 450px 70px, #fff, transparent);
    background-size:500px 400px;
    background-repeat:repeat;
    animation:snowfall 18s linear infinite;
    opacity:.8;
  }
  .snow-layer:nth-child(2){
    background-size:350px 280px;
    animation-duration:26s;
    animation-direction:reverse;
    opacity:.5;
  }
  .snow-layer:nth-child(3){
    background-size:600px 500px;
    animation-duration:35s;
    opacity:.35;
  }
  @keyframes snowfall{
    from{transform:translateY(0)}
    to{transform:translateY(100vh)}
  }

  /* Christmas trees — visible, at bottom corners */
  .tree{
    position:fixed;bottom:0;z-index:0;
    pointer-events:none;
    font-family:'Courier New',monospace;
    font-size:12px;
    line-height:1.1;
    color:#2a7a4a;
    text-align:center;
    user-select:none;
    opacity:.7;
  }
  .tree.left{left:10px}
  .tree.right{right:10px}
  .tree-star{
    color:#ffb800;
    font-size:22px;
    text-shadow:0 0 10px #ffb800,0 0 20px #ffb800,0 0 30px #ffb800;
    animation:starPulse 2s ease-in-out infinite alternate;
  }
  @keyframes starPulse{
    from{opacity:.7}
    to{opacity:1;text-shadow:0 0 15px #ffb800,0 0 30px #ffb800,0 0 45px #ffb800}
  }
  .tree-lights{
    display:inline-block;
    position:relative;
  }
  .light-dot{
    display:inline-block;width:8px;height:8px;border-radius:50%;
    margin:0 2px;animation:twinkle 2s ease-in-out infinite;
  }
  .light-red{background:#ff3838;box-shadow:0 0 8px #ff3838}
  .light-gold{background:#ffb800;box-shadow:0 0 8px #ffb800}
  .light-blue{background:#38b5ff;box-shadow:0 0 8px #38b5ff}
  .light-green{background:#6ee7b7;box-shadow:0 0 8px #6ee7b7}
  @keyframes twinkle{
    0%,100%{opacity:.3;transform:scale(.8)}
    50%{opacity:1;transform:scale(1.3)}
  }

  .wrap{position:relative;z-index:2;width:100%;max-width:560px;margin:0 auto}

  /* Profile */
  .profile{
    width:110px;height:110px;margin:0 auto 20px;
    border-radius:50%;overflow:hidden;
    border:4px solid #d4a843;
    box-shadow:0 0 0 4px rgba(10,20,16,.8), 0 0 50px rgba(212,168,67,.4), 0 0 100px rgba(212,168,67,.2);
    animation:profileGlow 3s ease-in-out infinite alternate;
    background:#0a1410;
  }
  @keyframes profileGlow{
    from{box-shadow:0 0 0 4px rgba(10,20,16,.8), 0 0 30px rgba(212,168,67,.3)}
    to{box-shadow:0 0 0 4px rgba(10,20,16,.8), 0 0 60px rgba(212,168,67,.6), 0 0 120px rgba(212,168,67,.3)}
  }
  .profile img{display:block;width:100%;height:100%;object-fit:cover}

  .card{
    background:linear-gradient(180deg, rgba(20,32,26,.96), rgba(12,22,18,.96));
    border:1px solid rgba(212,168,67,.35);
    border-radius:12px;
    padding:32px 26px;
    box-shadow:0 20px 60px rgba(0,0,0,.6);
    backdrop-filter:blur(10px);
  }

  h1{
    font-size:28px;letter-spacing:8px;text-align:center;margin-bottom:4px;
    font-weight:900;
    background:linear-gradient(180deg,#fff 0%,#d4a843 50%,#fff 100%);
    -webkit-background-clip:text;background-clip:text;
    -webkit-text-fill-color:transparent;
    text-shadow:0 0 40px rgba(212,168,67,.5);
  }
  .sub{
    text-align:center;color:#8fa99a;letter-spacing:6px;font-size:11px;
    margin-bottom:28px;font-weight:700;
  }

  .tabs{
    display:flex;gap:8px;margin-bottom:24px;
    background:rgba(0,0,0,.4);padding:6px;border-radius:8px;
    border:1px solid rgba(212,168,67,.15);
  }
  .tab{
    flex:1;padding:12px;text-align:center;border-radius:5px;
    cursor:pointer;color:#7e8f86;font-size:13px;font-weight:700;
    letter-spacing:1.5px;transition:all .25s;border:none;background:none;
    text-transform:uppercase;
  }
  .tab.active{
    background:linear-gradient(135deg,#d4a843,#a88428);
    color:#0a1410;
    box-shadow:0 4px 14px rgba(212,168,67,.4);
  }
  .tab:hover:not(.active){color:#d4a843}

  label{
    display:block;color:#8fa99a;font-size:12px;margin:14px 0 8px;
    letter-spacing:1.5px;text-transform:uppercase;font-weight:600;
  }
  input{
    width:100%;padding:14px 16px;border-radius:6px;
    border:1px solid rgba(212,168,67,.25);
    background:rgba(0,0,0,.4);color:#f0e9d8;
    font-size:15px;outline:none;transition:all .2s;
    font-family:'Courier New',monospace;
  }
  input:focus{
    border-color:#d4a843;
    box-shadow:0 0 0 3px rgba(212,168,67,.15);
  }

  button.primary{
    width:100%;padding:15px;border:none;border-radius:6px;cursor:pointer;
    background:linear-gradient(135deg,#d4a843,#a88428);
    color:#0a1410;font-weight:900;font-size:14px;
    letter-spacing:2px;margin-top:20px;text-transform:uppercase;
    transition:all .2s;
  }
  button.primary:hover:not(:disabled){
    transform:translateY(-2px);
    box-shadow:0 8px 24px rgba(212,168,67,.5);
  }
  button.primary:disabled{opacity:.4;cursor:not-allowed;transform:none}

  button.secondary{
    width:100%;padding:13px;border:1px solid rgba(212,168,67,.35);border-radius:6px;cursor:pointer;
    background:transparent;color:#d4a843;font-weight:700;font-size:13px;
    letter-spacing:2px;margin-top:12px;text-transform:uppercase;
    transition:all .2s;
  }
  button.secondary:hover{background:rgba(212,168,67,.1);border-color:#d4a843}

  .code{
    font-family:'Courier New',monospace;font-size:34px;letter-spacing:12px;
    text-align:center;color:#d4a843;background:rgba(0,0,0,.5);
    border:2px dashed rgba(212,168,67,.5);padding:26px;border-radius:8px;margin:22px 0;
    text-shadow:0 0 24px rgba(212,168,67,.7);font-weight:800;
    animation:pulse 1.8s ease-in-out infinite;
  }
  @keyframes pulse{0%,100%{opacity:1}50%{opacity:.75}}

  .step{
    background:rgba(212,168,67,.05);
    padding:16px 18px;border-radius:8px;
    color:#c8d4cc;font-size:13px;line-height:1.9;
    border-left:3px solid #d4a843;
  }
  .step b{color:#d4a843;font-weight:700}
  .step .num{
    display:inline-block;width:22px;height:22px;line-height:22px;text-align:center;
    background:#d4a843;color:#0a1410;border-radius:50%;
    font-weight:900;font-size:11px;margin-right:10px;
  }

  .qr-container{
    margin:20px auto;width:max-content;
    background:#fff;padding:14px;border-radius:8px;
    box-shadow:0 8px 40px rgba(212,168,67,.4);
  }
  .qr-container img{display:block;width:280px;height:280px;border-radius:4px}
  .qr-empty{
    width:280px;height:280px;display:flex;align-items:center;
    justify-content:center;color:#d4a843;font-size:13px;
    background:#fff;border-radius:4px;
    font-weight:800;letter-spacing:2px;
  }
  .qr-timer{
    text-align:center;margin-top:12px;color:#8fa99a;font-size:12px;
  }
  .qr-timer strong{color:#d4a843;font-family:'Courier New',monospace}
  .qr-timer.expiring strong{color:#e85d5d;animation:pulse 1s infinite}

  .session-box{
    background:rgba(0,0,0,.5);border:1px solid rgba(212,168,67,.4);
    border-radius:6px;padding:14px;max-height:180px;overflow-y:auto;
    font-family:'Courier New',monospace;font-size:11px;color:#d4a843;
    word-break:break-all;margin-top:12px;line-height:1.6;
  }
  .session-meta{
    display:flex;justify-content:space-between;font-size:11px;
    color:#8fa99a;margin-top:8px;padding:0 4px;
  }
  .session-meta strong{color:#d4a843}

  .btn-row{display:flex;gap:8px;margin-top:12px}
  .btn-row button{flex:1;margin-top:0}

  .status{
    text-align:center;margin-top:18px;font-size:13px;
  }
  .status.loading{color:#d4a843}
  .status.ok{color:#6ee7b7}
  .status.err{color:#e85d5d}

  .success-icon{
    width:76px;height:76px;margin:8px auto 18px;
    border-radius:50%;background:linear-gradient(135deg,#6ee7b7,#059669);
    display:flex;align-items:center;justify-content:center;
    font-size:42px;color:#0a1410;font-weight:900;
    box-shadow:0 0 50px rgba(110,231,183,.6);
  }

  .progress{
    display:flex;justify-content:center;gap:12px;margin-bottom:26px;
  }
  .progress-step{
    width:36px;height:36px;border-radius:50%;
    display:flex;align-items:center;justify-content:center;
    font-size:13px;font-weight:900;
    background:rgba(212,168,67,.1);
    color:#8fa99a;
    border:1px solid rgba(212,168,67,.25);
    transition:all .3s;
  }
  .progress-step.active{
    background:linear-gradient(135deg,#d4a843,#a88428);
    color:#0a1410;border-color:#d4a843;
    box-shadow:0 0 20px rgba(212,168,67,.6);
  }
  .progress-step.done{background:#6ee7b7;color:#0a1410;border-color:#6ee7b7}

  .hosting-section{
    margin-top:24px;padding:20px;
    background:rgba(0,0,0,.3);border-radius:8px;
    border:1px solid rgba(212,168,67,.15);
  }
  .hosting-title{
    text-align:center;color:#d4a843;font-size:13px;
    letter-spacing:3px;font-weight:800;margin-bottom:14px;
    text-transform:uppercase;
  }
  .hosting-buttons{display:grid;grid-template-columns:1fr 1fr;gap:8px}
  .hosting-btn{
    padding:12px 8px;border:1px solid rgba(212,168,67,.25);
    border-radius:6px;background:rgba(0,0,0,.3);
    color:#d4a843;font-size:11px;font-weight:700;
    letter-spacing:1px;cursor:pointer;text-decoration:none;
    text-align:center;transition:all .2s;
    text-transform:uppercase;
  }
  .hosting-btn:hover{
    background:rgba(212,168,67,.15);
    border-color:#d4a843;
    transform:translateY(-2px);
  }
  .hosting-btn.full{grid-column:1/-1}

  .footer{
    text-align:center;margin-top:32px;color:#556b60;font-size:11px;
    letter-spacing:3px;font-weight:700;
  }
  .footer span{color:#d4a843}

  .hidden{display:none}

  @media(max-width:560px){
    body{padding:12px}
    .card{padding:24px 18px}
    h1{font-size:22px;letter-spacing:5px}
    .code{font-size:26px;letter-spacing:8px;padding:20px}
    .qr-container img,.qr-empty{width:240px;height:240px}
    .profile{width:90px;height:90px}
    .tree{font-size:9px;opacity:.4}
    .tree.left{left:2px}
    .tree.right{right:2px}
  }
  @media(max-width:400px){
    .tree{display:none}
  }
</style>
</head>
<body>

<!-- Snow layers -->
<div class="snow">
  <div class="snow-layer"></div>
  <div class="snow-layer"></div>
  <div class="snow-layer"></div>
</div>

<!-- Left Christmas Tree -->
<div class="tree left">
  <div class="tree-star">★</div>
  <div style="color:#1e5a3a;margin-top:6px">
    <div style="text-align:center">
      <span class="light-dot light-red"></span>
      <span class="light-dot light-gold"></span>
      <span class="light-dot light-blue"></span>
    </div>
    <div style="color:#2a7a4a;text-align:center;line-height:1.2;margin:4px 0">
      <div>    *    </div>
      <div>   ***   </div>
      <div>  *****  </div>
      <div> ******* </div>
      <div>*********</div>
      <div>   |||   </div>
      <div>  _|||_  </div>
    </div>
    <div style="text-align:center">
      <span class="light-dot light-green"></span>
      <span class="light-dot light-red"></span>
      <span class="light-dot light-gold"></span>
    </div>
  </div>
</div>

<!-- Right Christmas Tree -->
<div class="tree right">
  <div class="tree-star">★</div>
  <div style="color:#1e5a3a;margin-top:6px">
    <div style="text-align:center">
      <span class="light-dot light-blue"></span>
      <span class="light-dot light-red"></span>
      <span class="light-dot light-gold"></span>
    </div>
    <div style="color:#2a7a4a;text-align:center;line-height:1.2;margin:4px 0">
      <div>    *    </div>
      <div>   ***   </div>
      <div>  *****  </div>
      <div> ******* </div>
      <div>*********</div>
      <div>   |||   </div>
      <div>  _|||_  </div>
    </div>
    <div style="text-align:center">
      <span class="light-dot light-green"></span>
      <span class="light-dot light-gold"></span>
      <span class="light-dot light-blue"></span>
    </div>
  </div>
</div>

<div class="wrap">
  <div class="profile">
    <img src="${PROFILE_IMG}" alt="${BOT_NAME}"/>
  </div>

  <div class="card">
    <h1>${BOT_NAME}</h1>
    <div class="sub">CHRISTMAS EDITION</div>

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
        <input id="phone" placeholder="254701881604" maxlength="15" autocomplete="off"/>
        <button class="primary" id="btnPair">Generate Pairing Code</button>
      </div>

      <div id="qrForm" class="hidden">
        <div style="text-align:center;color:#8fa99a;font-size:13px;margin:14px 0 6px;letter-spacing:1px">
          Generate a QR code and scan it with WhatsApp.
        </div>
        <button class="primary" id="btnQr">Generate QR Code</button>
      </div>

      <div id="status1" class="status"></div>
    </div>

    <div id="step2Pair" class="hidden">
      <div style="text-align:center;color:#8fa99a;font-size:12px;letter-spacing:2px;text-transform:uppercase;font-weight:700">
        Your Pairing Code
      </div>
      <div id="code" class="code">----</div>
      <div class="step">
        <div><span class="num">1</span> Open WhatsApp → Settings → Linked Devices</div>
        <div><span class="num">2</span> Tap <b>"Link with phone number"</b></div>
        <div><span class="num">3</span> Enter the code above → confirm</div>
      </div>
      <div id="status2" class="status loading">Waiting for code entry...</div>
    </div>

    <div id="step2Qr" class="hidden" style="text-align:center">
      <div style="color:#8fa99a;font-size:12px;letter-spacing:2px;text-transform:uppercase;font-weight:700;margin-bottom:12px">
        Scan This QR
      </div>
      <div class="qr-container" id="qrWrap">
        <div class="qr-empty" id="qrEmpty">GENERATING QR</div>
      </div>
      <div class="qr-timer" id="qrTimer">
        Refresh in <strong id="qrTime">--</strong>s
      </div>
      <button class="secondary" id="btnRefreshQr" onclick="refreshQr()">Refresh QR</button>
      <div class="step" style="text-align:left;margin-top:14px">
        <div><span class="num">1</span> Open WhatsApp → Settings → Linked Devices</div>
        <div><span class="num">2</span> Tap <b>"Link a Device"</b></div>
        <div><span class="num">3</span> Point your camera at the QR</div>
      </div>
      <div id="statusQr" class="status loading">Waiting for scan...</div>
    </div>

    <div id="step3" class="hidden">
      <div class="success-icon">✓</div>
      <div style="text-align:center;color:#d4a843;font-weight:900;font-size:18px;margin-bottom:16px;letter-spacing:4px">
        SESSION READY
      </div>
      <div class="step">
        Copy the SESSION_ID below and paste it as an environment variable on your bot host.
      </div>
      <div id="session" class="session-box"></div>
      <div class="session-meta">
        <span>Length: <strong id="sessionLen">0</strong> chars</span>
        <span>Status: <strong>Ready</strong></span>
      </div>
      <div class="btn-row">
        <button class="copy-btn primary" id="copyBtn" style="margin-top:0">Copy</button>
        <button class="secondary" id="downloadBtn" style="margin-top:0">Download</button>
      </div>
    </div>

    <div class="hosting-section">
      <div class="hosting-title">Where To Host</div>
      <div class="hosting-buttons">
        <a class="hosting-btn" href="https://render.com" target="_blank">Render</a>
        <a class="hosting-btn" href="https://railway.app" target="_blank">Railway</a>
        <a class="hosting-btn" href="https://heroku.com" target="_blank">Heroku</a>
        <a class="hosting-btn" href="https://katabump.com" target="_blank">KataBump</a>
        <a class="hosting-btn full" href="/api/download-project">Download Project ZIP</a>
      </div>
    </div>
  </div>

  <div class="footer">
    POWERED BY <span>KLAUS TECH</span> · MERRY CHRISTMAS
  </div>
</div>

<script>
const $ = id => document.getElementById(id);
let pollTimer = null;
let currentMethod = 'pair';
let currentId = null;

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
  $('step2Pair').classList.add('hidden');
  $('step2Qr').classList.add('hidden');
  $('step1').classList.remove('hidden');
  setProgress(1);
  $('btnPair').disabled = false;
  $('btnQr').disabled = false;
  $('status1').className = 'status err';
  $('status1').textContent = msg || 'Something went wrong. Please try again.';
}

// FIX: single backslash \d instead of \\d
$('btnPair').onclick = async () => {
  const phone = $('phone').value.trim();
  if (!/^\d{8,15}$/.test(phone)) {
    $('status1').className = 'status err';
    $('status1').textContent = 'Invalid number. Use digits only, no +.';
    return;
  }
  $('btnPair').disabled = true;
  $('status1').className = 'status loading';
  $('status1').textContent = 'Generating pairing code (about 5 seconds)...';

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
  $('status1').textContent = 'Generating QR code...';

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
  $('qrEmpty').textContent = 'GENERATING QR';
  $('qrWrap').innerHTML = '<div class="qr-empty" id="qrEmpty">GENERATING QR</div>';
  try {
    const r = await fetch('/api/refresh-qr/' + currentId, { method: 'POST' });
    const d = await r.json();
    if (d.ok && d.qr) setQrImage(d.qr);
  } catch (e) {
    $('statusQr').textContent = 'Refresh failed: ' + e.message;
  }
  $('btnRefreshQr').disabled = false;
}

function setQrImage(dataUrl) {
  const wrap = $('qrWrap');
  wrap.innerHTML = '<img id="qrImg" alt="QR"/>';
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
        if (t) {
          t.textContent = d.qrRefreshIn;
          t.parentElement.classList.toggle('expiring', d.qrRefreshIn <= 10);
        }
      }

      if (d.status === 'ready' && d.sessionId) {
        clearInterval(pollTimer);
        $('step2Qr').classList.add('hidden');
        $('step3').classList.remove('hidden');
        setProgress(3);
        $('session').textContent = d.sessionId;
        $('sessionLen').textContent = d.sessionId.length;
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

      if (d.status === 'ready' && d.sessionId) {
        clearInterval(pollTimer);
        $('step2Pair').classList.add('hidden');
        $('step3').classList.remove('hidden');
        setProgress(3);
        $('session').textContent = d.sessionId;
        $('sessionLen').textContent = d.sessionId.length;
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
  const content = $('session').textContent;
  const blob = new Blob([content], { type: 'text/plain' });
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

app.get('/health', (req, res) => res.send('OK'));

setInterval(() => {
  const now = Date.now();
  for (const [id, entry] of sessions) {
    if (now - entry.createdAt > 10 * 60 * 1000) destroyEntry(id, entry);
  }
}, 60 * 1000);

app.listen(PORT, () => {
  console.log(`Session site: http://localhost:${PORT}`);
});
