      /**
 * KLAUS XMD — Session Pairing Server (Christmas Edition)
 * Deploy to Render/Railway: node pair.js
 */

const express = require('express');
const path = require('path');
const fs = require('fs');
const os = require('os');
const P = require('pino');
const QRCode = require('qrcode');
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
const MAX_RECONNECTS = 10;
const QR_REFRESH_SECONDS = 45;

const sessions = new Map();

function makeId() {
  return Math.random().toString(36).slice(2, 10);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ================= Finalize: export creds + DM the session ID ================= */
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
    background:#0a1410;
    color:#f0e9d8;
    min-height:100vh;
    padding:20px;
    display:flex;flex-direction:column;align-items:center;
    overflow-x:hidden;
    position:relative;
  }

  /* Snow */
  .snow{position:fixed;inset:0;pointer-events:none;z-index:1;overflow:hidden}
  .snow::before,
  .snow::after{
    content:'';position:absolute;top:-10px;left:0;right:0;height:200%;
    background-image:
      radial-gradient(2px 2px at 20px 30px, #fff, transparent),
      radial-gradient(2px 2px at 60px 120px, #fff, transparent),
      radial-gradient(1px 1px at 100px 80px, #fff, transparent),
      radial-gradient(1px 1px at 160px 60px, #fff, transparent),
      radial-gradient(2px 2px at 200px 180px, #fff, transparent),
      radial-gradient(1px 1px at 240px 220px, #fff, transparent),
      radial-gradient(2px 2px at 300px 140px, #fff, transparent);
    background-size:400px 300px;
    background-repeat:repeat;
    animation:snowfall 25s linear infinite;
    opacity:.6;
  }
  .snow::after{
    background-size:300px 220px;
    animation-duration:35s;
    animation-direction:reverse;
    opacity:.35;
  }
  @keyframes snowfall{
    from{transform:translateY(-100%)}
    to{transform:translateY(100vh)}
  }

  .wrap{position:relative;z-index:2;width:100%;max-width:520px;margin:0 auto}

  /* Profile */
  .profile{
    width:96px;height:96px;margin:0 auto 18px;
    border-radius:50%;overflow:hidden;
    border:3px solid #d4a843;
    box-shadow:0 0 0 4px rgba(10,20,16,.8), 0 0 40px rgba(212,168,67,.35), 0 0 80px rgba(212,168,67,.15);
    animation:profileGlow 3s ease-in-out infinite alternate;
    background:#0a1410;
  }
  @keyframes profileGlow{
    from{box-shadow:0 0 0 4px rgba(10,20,16,.8), 0 0 30px rgba(212,168,67,.3), 0 0 60px rgba(212,168,67,.1)}
    to{box-shadow:0 0 0 4px rgba(10,20,16,.8), 0 0 45px rgba(212,168,67,.55), 0 0 90px rgba(212,168,67,.25)}
  }
  .profile img{display:block;width:100%;height:100%;object-fit:cover}

  /* Card */
  .card{
    background:linear-gradient(180deg, rgba(20,32,26,.95), rgba(12,22,18,.95));
    border:1px solid rgba(212,168,67,.35);
    border-radius:10px;
    padding:30px 26px;
    box-shadow:0 20px 60px rgba(0,0,0,.5), inset 0 1px 0 rgba(255,255,255,.05);
    backdrop-filter:blur(8px);
  }

  h1{
    font-size:26px;letter-spacing:6px;text-align:center;margin-bottom:4px;
    font-weight:800;
    background:linear-gradient(180deg,#fff 0%,#d4a843 50%,#fff 100%);
    -webkit-background-clip:text;background-clip:text;
    -webkit-text-fill-color:transparent;
    text-shadow:0 0 30px rgba(212,168,67,.4);
  }
  .sub{
    text-align:center;color:#8fa99a;letter-spacing:5px;font-size:11px;
    margin-bottom:26px;font-weight:600;
  }

  /* Tabs */
  .tabs{
    display:flex;gap:8px;margin-bottom:22px;
    background:rgba(0,0,0,.35);padding:6px;border-radius:8px;
    border:1px solid rgba(212,168,67,.15);
  }
  .tab{
    flex:1;padding:11px;text-align:center;border-radius:5px;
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
    width:100%;padding:14px;border:none;border-radius:6px;cursor:pointer;
    background:linear-gradient(135deg,#d4a843,#a88428);
    color:#0a1410;font-weight:800;font-size:14px;
    letter-spacing:2px;margin-top:20px;text-transform:uppercase;
    transition:all .2s;
  }
  button.primary:hover:not(:disabled){
    transform:translateY(-2px);
    box-shadow:0 8px 24px rgba(212,168,67,.5);
  }
  button.primary:disabled{opacity:.4;cursor:not-allowed;transform:none}

  button.secondary{
    width:100%;padding:12px;border:1px solid rgba(212,168,67,.35);border-radius:6px;cursor:pointer;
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
    font-family:'Courier New',monospace;font-size:32px;letter-spacing:10px;
    text-align:center;color:#d4a843;background:rgba(0,0,0,.5);
    border:2px dashed rgba(212,168,67,.5);padding:24px;border-radius:8px;margin:20px 0;
    text-shadow:0 0 20px rgba(212,168,67,.6);font-weight:700;
    animation:pulse 1.8s ease-in-out infinite;
  }
  @keyframes pulse{0%,100%{opacity:1}50%{opacity:.75}}

  /* Step boxes */
  .step{
    background:rgba(212,168,67,.05);
    padding:14px 16px;border-radius:6px;
    color:#c8d4cc;font-size:13px;line-height:1.9;
    border-left:3px solid #d4a843;
  }
  .step b{color:#d4a843;font-weight:700}
  .step .num{
    display:inline-block;width:20px;height:20px;line-height:20px;text-align:center;
    background:#d4a843;color:#0a1410;border-radius:50%;
    font-weight:800;font-size:11px;margin-right:8px;
  }

  /* QR */
  .qr-container{
    position:relative;margin:20px auto;width:max-content;
    background:#fff;padding:12px;border-radius:8px;
    box-shadow:0 8px 30px rgba(212,168,67,.3);
  }
  .qr-container img{display:block;width:280px;height:280px;border-radius:4px}
  .qr-empty{
    width:280px;height:280px;display:flex;align-items:center;
    justify-content:center;color:#d4a843;font-size:13px;
    background:#fff;border-radius:4px;
    font-weight:700;letter-spacing:2px;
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

  /* Status messages */
  .status{
    text-align:center;margin-top:18px;font-size:13px;line-height:1.6;
    letter-spacing:.5px;
  }
  .status.loading{color:#d4a843}
  .status.ok{color:#6ee7b7}
  .status.err{color:#e85d5d}

  /* Success */
  .success-icon{
    width:72px;height:72px;margin:8px auto 16px;
    border-radius:50%;background:linear-gradient(135deg,#6ee7b7,#059669);
    display:flex;align-items:center;justify-content:center;
    font-size:40px;color:#0a1410;font-weight:900;
    box-shadow:0 0 40px rgba(110,231,183,.5);
  }

  /* Progress steps */
  .progress{
    display:flex;justify-content:center;gap:10px;margin-bottom:24px;
  }
  .progress-step{
    width:32px;height:32px;border-radius:50%;
    display:flex;align-items:center;justify-content:center;
    font-size:12px;font-weight:800;letter-spacing:0;
    background:rgba(212,168,67,.1);
    color:#8fa99a;
    border:1px solid rgba(212,168,67,.25);
    transition:all .3s;
  }
  .progress-step.active{
    background:linear-gradient(135deg,#d4a843,#a88428);
    color:#0a1410;border-color:#d4a843;
    box-shadow:0 0 16px rgba(212,168,67,.5);
  }
  .progress-step.done{
    background:#6ee7b7;color:#0a1410;border-color:#6ee7b7;
  }

  /* Footer */
  .footer{
    text-align:center;margin-top:28px;color:#556b60;font-size:11px;
    letter-spacing:3px;font-weight:600;
  }
  .footer span{color:#d4a843}

  .hidden{display:none}

  @media(max-width:560px){
    body{padding:12px}
    .card{padding:22px 18px}
    h1{font-size:22px;letter-spacing:4px}
    .code{font-size:26px;letter-spacing:7px;padding:18px}
    .qr-container img,.qr-empty{width:240px;height:240px}
    .profile{width:80px;height:80px}
  }
</style>
</head>
<body>

<div class="snow"></div>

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
      <div style="text-align:center;color:#8fa99a;font-size:12px;letter-spacing:2px;text-transform:uppercase;font-weight:600">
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
      <div style="color:#8fa99a;font-size:12px;letter-spacing:2px;text-transform:uppercase;font-weight:600;margin-bottom:12px">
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
      <div style="text-align:center;color:#d4a843;font-weight:800;font-size:18px;margin-bottom:14px;letter-spacing:3px">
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
  </div>

  <div class="footer">
    POWERED BY <span>KLAUS TECH</span> · MERRY CHRISTMAS
  </div>
</div>

<script>
const $ = id => document.getElementById(id);
let pollTimer = null;
let qrCountdown = null;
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
  if (qrCountdown) clearInterval(qrCountdown);
  $('step2Pair').classList.add('hidden');
  $('step2Qr').classList.add('hidden');
  $('step1').classList.remove('hidden');
  setProgress(1);
  $('btnPair').disabled = false;
  $('btnQr').disabled = false;
  $('status1').className = 'status err';
  $('status1').textContent = msg || 'Something went wrong. Please try again.';
}

/* -------- Pairing code flow -------- */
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

/* -------- QR flow -------- */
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
  if (qrCountdown) clearInterval(qrCountdown);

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
        clearInterval(qrCountdown);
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

/* -------- Copy & Download -------- */
$('copyBtn').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('session').textContent);
    $('copyBtn').textContent = 'Copied';
    setTimeout(() => $('copyBtn').textContent = 'Copy', 2000);
  } catch {
    // Fallback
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
