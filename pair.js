/**
 * KLAUS XMD — Ultimate Christmas Session Server
 * Deploy to Render/Railway/HeroKu: node pair.js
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

  // Add project files (excluding node_modules, session, data)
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
          // Skip package-lock and huge files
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

  // Add README with hosting instructions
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
   - OWNER_NUMBER=254701881604 (your number, no +)
   - PREFIX=.
   - SESSION_ID=<paste from session site>
   - PORT=3000
7. Click "Create Web Service"
8. Wait 2-3 minutes for deploy
9. Check logs for "KLAUS XMD connected!"

## Method 2: Railway ($5/month)
1. Go to https://railway.app
2. Login with GitHub
3. Click "New Project" → "Deploy from GitHub repo"
4. Select KLAUS-XMD
5. Add variables:
   - OWNER_NUMBER
   - PREFIX
   - SESSION_ID
6. Railway auto-deploys

## Method 3: Heroku (Paid)
1. Install Heroku CLI: https://devcenter.heroku.com/articles/heroku-cli
2. Run:
   heroku login
   heroku create klaus-xmd
   heroku config:set OWNER_NUMBER=254701881604 PREFIX=. SESSION_ID=your_session
   git push heroku main
   heroku ps:scale worker=1

## Method 4: KataBump
1. Go to https://katabump.com
2. Create account and server (Node.js)
3. Upload project files via file manager or git clone
4. Set env vars in panel
5. Start server

## Method 5: VPS (DigitalOcean/Linode)
1. Get a VPS ($5/month)
2. SSH into server
3. Install Node.js 20:
   curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
   sudo apt install nodejs
4. Clone repo:
   git clone ${REPO_URL}
   cd KLAUS-XMD
5. Install:
   npm install
6. Set env vars in .env file
7. Run with PM2:
   npm install -g pm2
   pm2 start index.js --name klaus-xmd
   pm2 save
   pm2 startup

## After Deploying
1. Wait for "KLAUS XMD connected!" in logs
2. Send .menu to any chat
3. Bot should respond

## Troubleshooting
- "Cannot find module" → run npm install
- "Session invalid" → regenerate SESSION_ID
- "Connection closed" → check internet, restart
- "Bot not responding" → check logs, verify SESSION_ID

## Support
Join our group for help.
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
  html,body{height:100%}
  body{
    font-family:'Segoe UI',system-ui,sans-serif;
    background:linear-gradient(180deg,#0a1410 0%,#081410 100%);
    color:#f0e9d8;
    min-height:100vh;
    padding:20px;
    display:flex;flex-direction:column;align-items:center;
    overflow-x:hidden;
    position:relative;
  }

  /* Snow — multiple layers */
  .snow{position:fixed;inset:0;pointer-events:none;z-index:1;overflow:hidden}
  .snow-layer{
    position:absolute;inset:0;
    background-image:radial-gradient(2px 2px at 20px 30px, #fff, transparent),
                     radial-gradient(2px 2px at 60px 120px, #fff, transparent),
                     radial-gradient(1px 1px at 100px 80px, #fff, transparent),
                     radial-gradient(1px 1px at 160px 60px, #fff, transparent),
                     radial-gradient(2px 2px at 200px 180px, #fff, transparent),
                     radial-gradient(1px 1px at 240px 220px, #fff, transparent),
                     radial-gradient(2px 2px at 300px 140px, #fff, transparent),
                     radial-gradient(1px 1px at 380px 90px, #fff, transparent);
    background-size:400px 300px;
    background-repeat:repeat;
    animation:snowfall 25s linear infinite;
    opacity:.6;
  }
  .snow-layer:nth-child(2){
    background-size:300px 220px;
    animation-duration:35s;
    animation-direction:reverse;
    opacity:.35;
  }
  .snow-layer:nth-child(3){
    background-size:500px 400px;
    animation-duration:45s;
    opacity:.25;
  }
  @keyframes snowfall{
    from{transform:translateY(-100%)}
    to{transform:translateY(100vh)}
  }

  /* Christmas trees — animated with twinkling lights */
  .tree{
    position:fixed;bottom:0;pointer-events:none;z-index:1;
    font-family:monospace;
    color:#1e5a3a;
    white-space:pre;
    text-align:center;
    line-height:1;
    font-size:14px;
    opacity:.85;
  }
  .tree.left{left:20px}
  .tree.right{right:20px;transform:scaleX(-1)}
  
  .tree .lights{
    position:absolute;
    inset:0;
    color:transparent;
  }
  .tree .lights .light{
    position:absolute;
    width:6px;height:6px;border-radius:50%;
    animation:twinkle 2s ease-in-out infinite;
  }
  .tree .lights .light:nth-child(2n){animation-delay:.5s}
  .tree .lights .light:nth-child(3n){animation-delay:1s}
  .tree .lights .light:nth-child(5n){animation-delay:1.5s}
  .tree .lights .light.red{background:#ff3838;box-shadow:0 0 8px #ff3838,0 0 16px #ff3838}
  .tree .lights .light.gold{background:#ffb800;box-shadow:0 0 8px #ffb800,0 0 16px #ffb800}
  .tree .lights .light.blue{background:#38b5ff;box-shadow:0 0 8px #38b5ff,0 0 16px #38b5ff}
  .tree .lights .light.green{background:#6ee7b7;box-shadow:0 0 8px #6ee7b7,0 0 16px #6ee7b7}
  @keyframes twinkle{
    0%,100%{opacity:.3;transform:scale(.8)}
    50%{opacity:1;transform:scale(1.2)}
  }

  /* Star on top */
  .tree .star{
    position:absolute;top:-10px;left:50%;transform:translateX(-50%);
    color:#ffb800;font-size:24px;
    animation:starGlow 2s ease-in-out infinite alternate;
    text-shadow:0 0 10px #ffb800,0 0 20px #ffb800,0 0 30px #ffb800;
  }
  @keyframes starGlow{
    from{opacity:.7;transform:translateX(-50%) scale(.9)}
    to{opacity:1;transform:translateX(-50%) scale(1.15)}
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
    position:relative;
  }
  @keyframes profileGlow{
    from{box-shadow:0 0 0 4px rgba(10,20,16,.8), 0 0 30px rgba(212,168,67,.3), 0 0 60px rgba(212,168,67,.1)}
    to{box-shadow:0 0 0 4px rgba(10,20,16,.8), 0 0 60px rgba(212,168,67,.7), 0 0 120px rgba(212,168,67,.3)}
  }
  .profile img{display:block;width:100%;height:100%;object-fit:cover}

  /* Card */
  .card{
    background:linear-gradient(180deg, rgba(20,32,26,.96), rgba(12,22,18,.96));
    border:1px solid rgba(212,168,67,.35);
    border-radius:12px;
    padding:32px 26px;
    box-shadow:0 20px 60px rgba(0,0,0,.6), inset 0 1px 0 rgba(255,255,255,.05);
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

  /* Tabs */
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
    box-shadow:0 4px 14px rgba(212,168,67,.4), inset 0 1px 0 rgba(255,255,255,.2);
  }
  .tab:hover:not(.active){color:#d4a843}

  /* Inputs */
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
    background:rgba(0,0,0,.6);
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
  button.secondary:hover{
    background:rgba(212,168,67,.1);
    border-color:#d4a843;
  }

  /* Code */
  .code{
    font-family:'Courier New',monospace;font-size:34px;letter-spacing:12px;
    text-align:center;color:#d4a843;background:rgba(0,0,0,.5);
    border:2px dashed rgba(212,168,67,.5);padding:26px;border-radius:8px;margin:22px 0;
    text-shadow:0 0 24px rgba(212,168,67,.7);font-weight:800;
    animation:pulse 1.8s ease-in-out infinite;
  }
  @keyframes pulse{0%,100%{opacity:1}50%{opacity:.75}}

  /* Step boxes */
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

  /* QR */
  .qr-container{
    position:relative;margin:20px auto;width:max-content;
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
    letter-spacing:1px;
  }
  .qr-timer strong{color:#d4a843;font-family:'Courier New',monospace}
  .qr-timer.expiring strong{color:#e85d5d;animation:pulse 1s infinite}

  /* Session box */
  .session-box{
    background:rgba(0,0,0,.5);border:1px solid rgba(212,168,67,.4);
    border-radius:6px;padding:14px;max-height:180px;overflow-y:auto;
    font-family:'Courier New',monospace;font-size:11px;color:#d4a843;
    word-break:break-all;margin-top:12px;line-height:1.6;
  }
  .session-meta{
    display:flex;justify-content:space-between;font-size:11px;
    color:#8fa99a;margin-top:8px;padding:0 4px;letter-spacing:1px;
  }
  .session-meta strong{color:#d4a843}

  .btn-row{display:flex;gap:8px;margin-top:12px}
  .btn-row button{flex:1;margin-top:0}

  /* Status */
  .status{
    text-align:center;margin-top:18px;font-size:13px;line-height:1.6;
    letter-spacing:.5px;
  }
  .status.loading{color:#d4a843}
  .status.ok{color:#6ee7b7}
  .status.err{color:#e85d5d}

  /* Success */
  .success-icon{
    width:76px;height:76px;margin:8px auto 18px;
    border-radius:50%;background:linear-gradient(135deg,#6ee7b7,#059669);
    display:flex;align-items:center;justify-content:center;
    font-size:42px;color:#0a1410;font-weight:900;
    box-shadow:0 0 50px rgba(110,231,183,.6);
  }

  /* Progress */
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
  .progress-step.done{
    background:#6ee7b7;color:#0a1410;border-color:#6ee7b7;
  }

  /* Hosting section */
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
  .hosting-buttons{
    display:grid;grid-template-columns:1fr 1fr;gap:8px;
  }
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

  /* Footer */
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
    .tree{font-size:10px;opacity:.5}
    .tree.left{left:5px}
    .tree.right{right:5px}
  }
  @media(max-width:420px){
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

<!-- Animated Christmas Trees -->
<div class="tree left" id="treeLeft">
  <div class="star">★</div>
  <div class="lights" id="lightsLeft"></div>
<pre style="color:#1e5a3a;margin-top:20px;line-height:1;">
        *
       ***
      *****
     *******
    *********
   ***********
  *************
       |||
      _|||_
</pre>
</div>

<div class="tree right" id="treeRight">
  <div class="star">★</div>
  <div class="lights" id="lightsRight"></div>
<pre style="color:#1e5a3a;margin-top:20px;line-height:1;">
        *
       ***
      *****
     *******
    *********
   ***********
  *************
       |||
      _|||_
</pre>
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

    <!-- Hosting Section -->
    <div class="hosting-section">
      <div class="hosting-title">Where To Host</div>
      <div class="hosting-buttons">
        <a class="hosting-btn" href="https://render.com" target="_blank">Render<br><span style="font-size:9px;opacity:.7">Free</span></a>
        <a class="hosting-btn" href="https://railway.app" target="_blank">Railway<br><span style="font-size:9px;opacity:.7">$5/mo</span></a>
        <a class="hosting-btn" href="https://heroku.com" target="_blank">Heroku<br><span style="font-size:9px;opacity:.7">Paid</span></a>
        <a class="hosting-btn" href="https://katabump.com" target="_blank">KataBump<br><span style="font-size:9px;opacity:.7">Panel</span></a>
        <a class="hosting-btn full" href="/api/download-project" download>Download Project ZIP</a>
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

/* ── Animated tree lights ──────────────────────── */
function spawnLights(containerId, count = 20) {
  const container = document.getElementById(containerId);
  if (!container) return;
  const colors = ['red', 'gold', 'blue', 'green'];
  const positions = [
    // Approximate positions matching the tree shape
    [42, 40], [50, 40], [58, 40],
    [38, 80], [46, 80], [54, 80], [62, 80],
    [34, 120], [42, 120], [50, 120], [58, 120], [66, 120],
    [30, 160], [38, 160], [46, 160], [54, 160], [62, 160], [70, 160],
    [26, 200], [34, 200], [42, 200], [50, 200], [58, 200], [66, 200], [74, 200],
    [22, 240], [30, 240], [38, 240], [46, 240], [54, 240], [62, 240], [70, 240], [78, 240]
  ];
  for (let i = 0; i < count; i++) {
    const pos = positions[i % positions.length];
    const light = document.createElement('div');
    light.className = 'light ' + colors[i % colors.length];
    light.style.left = pos[0] + '%';
    light.style.top = pos[1] + 'px';
    light.style.animationDelay = (i * 0.15) + 's';
    container.appendChild(light);
  }
}
spawnLights('lightsLeft', 24);
spawnLights('lightsRight', 24);

/* ── Progress steps ─────────────────────────────── */
function setProgress(step) {
  document.querySelectorAll('.progress-step').forEach(el => {
    const n = parseInt(el.dataset.step);
    el.classList.toggle('active', n === step);
    el.classList.toggle('done', n < step);
  });
}

/* ── Tabs ──────────────────────────────────────── */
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

/* ── Pairing flow ──────────────────────────────── */
$('btnPair').onclick = async () => {
  const phone = $('phone').value.trim();
  if (!/^\d{8,15}$/.test(phone)) {
    $('status1').className = 'status err';
    $('status1').textContent = 'Invalid number. Use digits only.';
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

/* ── QR flow ───────────────────────────────────── */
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

/* ── Copy & Download ───────────────────────────── */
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

/* ================= Health check ================= */
app.get('/health', (req, res) => res.send('OK'));

/* ================= Cleanup ================= */
setInterval(() => {
  const now = Date.now();
  for (const [id, entry] of sessions) {
    if (now - entry.createdAt > 10 * 60 * 1000) destroyEntry(id, entry);
  }
}, 60 * 1000);

app.listen(PORT, () => {
  console.log(`Session site: http://localhost:${PORT}`);
});
