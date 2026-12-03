const fs = require('fs');
const path = require('path');
const util = require('util');

const logDir = process.env.LOG_DIR || path.join(__dirname, '../logs');
const logFile = path.join(logDir, 'bot.log');
const MAX_BYTES = 2 * 1024 * 1024; // rotate at 2 MB
const KEEP = 3;                    // bot.log.1 .. bot.log.3
const FLUSH_MS = 250;              // batch file writes so logging never blocks the bot

/* ── Levels (LOG_LEVEL=debug|info|warn|error|silent) ────────── */
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };
let levelName = String(process.env.LOG_LEVEL || 'info').toLowerCase();
if (!(levelName in LEVELS)) levelName = 'info';

/* ── Console colors (only in a real terminal, honours NO_COLOR) ── */
const useColor = !!process.stdout.isTTY && !process.env.NO_COLOR;
const COLORS = { debug: '\x1b[90m', info: '\x1b[36m', warn: '\x1b[33m', error: '\x1b[31m' };
const RESET = '\x1b[0m';

/* ── File setup ─────────────────────────────────────────────── */
let fileLogging = true;
let size = 0;      // cached so we don't stat the file on every write
let queue = [];    // lines waiting to be written
let timer = null;
let writing = false;

try {
  fs.mkdirSync(logDir, { recursive: true });
  size = fs.existsSync(logFile) ? fs.statSync(logFile).size : 0;
} catch {
  fileLogging = false; // read-only host: console only
}

/* ── Redaction ──────────────────────────────────────────────── */
const REDACTIONS = [
  [/[A-Za-z0-9+/_-]{200,}={0,2}/g, '[redacted]'],                                        // session IDs, big base64 blobs
  [/((?:api[_-]?key|apikey|token|secret|password|passwd|session|auth)=)[^&\s"']+/gi, '$1[redacted]'], // ?apikey=... in URLs
  [/("(?:api[_-]?key|token|secret|password|authorization|session[_-]?id)"\s*:\s*")[^"]+/gi, '$1[redacted]'], // JSON fields
  [/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[redacted]'],                                  // Authorization headers
  [/(authorization:\s*)[^\r\n]+/gi, '$1[redacted]']
];

function redact(text) {
  for (const [re, rep] of REDACTIONS) text = text.replace(re, rep);
  return text;
}

/* ── Formatting ─────────────────────────────────────────────── */
function formatOne(v) {
  if (v instanceof Error) return v.stack || v.message;
  if (typeof v === 'string') return v;
  return util.inspect(v, { depth: 3, breakLength: Infinity });
}

function format(args) {
  // pino style: logger.info({ obj }, 'message')  ->  "message { obj }"
  if (args.length === 2 && args[0] && typeof args[0] === 'object' && !(args[0] instanceof Error) && typeof args[1] === 'string') {
    args = [args[1], args[0]];
  }
  // printf style: logger.info('user %s joined', name)
  if (typeof args[0] === 'string' && args.length > 1 && /%[sdifjoO%]/.test(args[0])) {
    return util.format(...args);
  }
  return args.map(formatOne).join(' ');
}

/* ── Rotation ───────────────────────────────────────────────── */
function rotate() {
  try {
    fs.rmSync(`${logFile}.${KEEP}`, { force: true });
    for (let i = KEEP - 1; i >= 1; i--) {
      const from = `${logFile}.${i}`;
      if (fs.existsSync(from)) fs.renameSync(from, `${logFile}.${i + 1}`);
    }
    fs.renameSync(logFile, `${logFile}.1`);
  } catch { /* ignore, don't retry on every line */ }
  size = 0;
}

/* ── Buffered file writer ───────────────────────────────────── */
function takeBatch() {
  const data = queue.join('');
  queue = [];
  const bytes = Buffer.byteLength(data);
  if (size + bytes > MAX_BYTES) rotate();
  size += bytes;
  return data;
}

function flushSync() {
  if (!fileLogging || !queue.length) return;
  try { fs.appendFileSync(logFile, takeBatch()); }
  catch { fileLogging = false; queue = []; }
}

function flush() {
  timer = null;
  if (!fileLogging || writing || !queue.length) return;
  writing = true;
  fs.appendFile(logFile, takeBatch(), (err) => {
    writing = false;
    if (err) { fileLogging = false; queue = []; return; }
    if (queue.length) schedule();
  });
}

function schedule() {
  if (!timer) { timer = setTimeout(flush, FLUSH_MS); timer.unref?.(); }
}

// make sure the last lines (and the crash that caused them) reach the disk
process.on('exit', flushSync);
['SIGINT', 'SIGTERM'].forEach((sig) => process.once(sig, () => { flushSync(); process.exit(0); }));

/* ── Core writer ────────────────────────────────────────────── */
function write(level, prefix, args) {
  if (LEVELS[level] < LEVELS[levelName]) return;

  const time = new Date().toISOString();
  const tag = level.toUpperCase().padEnd(5);
  const body = redact(format(args));
  const plain = `[${time}] [${tag}]${prefix} ${body}`;

  const line = useColor ? `${COLORS[level]}${plain}${RESET}` : plain;
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);

  if (!fileLogging) return;
  queue.push(plain + '\n');
  if (level === 'error') flushSync(); // errors hit the disk immediately, in case the process dies next
  else schedule();
}

/* ── Logger factory (child loggers add a [module] tag) ──────── */
function makeLogger(prefix = '') {
  const l = {
    debug: (...a) => write('debug', prefix, a),
    info:  (...a) => write('info', prefix, a),
    warn:  (...a) => write('warn', prefix, a),
    error: (...a) => write('error', prefix, a),

    // pino-style compatibility, so this can be passed to Baileys as `logger`
    trace: () => {},
    fatal: (...a) => write('error', prefix, a),
    child(bindings = {}) {
      const name = bindings.module || bindings.name || bindings.class;
      return makeLogger(name ? `${prefix} [${name}]` : prefix);
    },

    // change the level without restarting: logger.setLevel('debug')
    setLevel(lv) {
      lv = String(lv).toLowerCase();
      if (lv in LEVELS) levelName = lv;
      return levelName;
    },
    flush: flushSync
  };
  // `level` stays live so Baileys / pino checks always see the current value
  Object.defineProperty(l, 'level', { get: () => levelName, set: (v) => l.setLevel(v), enumerable: true });
  return l;
}

module.exports = makeLogger();
