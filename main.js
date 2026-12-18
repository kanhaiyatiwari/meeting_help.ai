const { app, BrowserWindow, ipcMain, desktopCapturer, session, globalShortcut, shell } = require('electron');
const llm = require('./llm');
const remote = require('./server');
const auth = require('./auth');
const cloud = require('./cloud');
const ocr = require('./ocr');
const history = require('./history');
const fs = require('fs');
const path = require('path');

let ctl = null; // control server handle (same Wi-Fi phone remote)

// Send status to every connected phone: Wi-Fi remote and online (talkbini.com/app).
function toPhones(obj) {
  if (ctl) ctl.broadcast(obj);
  cloud.broadcast(obj);
}

// Never show the default Electron error dialog; just log and keep running.
process.on('uncaughtException', (e) => { try { console.error('uncaught:', e && e.message); } catch {} });
process.on('unhandledRejection', (e) => { try { console.error('unhandled:', e && e.message); } catch {} });

// Give Windows the app's own identity (same as the installer's shortcuts), so the taskbar
// groups and pins TalkBini itself, not the installer that launched it.
if (process.platform === 'win32' && app.isPackaged) app.setAppUserModelId('app.talkbini.desktop');

// Started by Windows at login ("Start with Windows"): run in the background, window hidden,
// so the Ctrl+Alt+X hotkey is ready. Opening TalkBini normally shows the window as usual.
const START_HIDDEN = process.argv.includes('--hidden');

// Only one copy of the app at a time (prevents the port-in-use crash).
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // A second launch = the Windows shortcut key (Ctrl+Alt+X on the Start Menu shortcut) or a
  // click on the icon. Behave like the hotkey: show the window, or hide it if it is in front.
  app.on('second-instance', () => {
    if (!win || win.isDestroyed()) return;
    try { fs.appendFileSync(path.join(app.getPath('userData'), 'hotkey.log'), `${new Date().toISOString()} second-instance visible=${win.isVisible()} min=${win.isMinimized()} focused=${win.isFocused()}
`); } catch {}
    // Ctrl+Alt+X only ever OPENS (it has a 2-3 s start delay, so a toggle felt like
    // "opens then closes"). Hiding is Ctrl+Alt+B / Ctrl+Alt+Q.
    reveal();
  });
}

function loadEnv() {
  // Development (npm start): read the local .env (may hold personal API keys).
  // Installed app: NEVER read .env — it is not shipped and secret keys must not be.
  if (!app.isPackaged) {
    try {
      const text = fs.readFileSync(path.join(__dirname, '.env'), 'utf8');
      for (const line of text.split(/\r?\n/)) {
        const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
        if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
      }
    } catch {}
  }
  // Built-in PUBLIC config (Supabase URL + anon key), written by `npm run dist`.
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'app-config.json'), 'utf8'));
    for (const k of ['SUPABASE_URL', 'SUPABASE_ANON_KEY']) if (cfg[k] && !process.env[k]) process.env[k] = cfg[k];
  } catch {}
}
loadEnv();

const PROVIDER = (process.env.PROVIDER || 'anthropic').toLowerCase();
const MODEL = process.env.MODEL || ''; // empty = provider default (see llm.js)
const KEYS = {
  anthropic: process.env.ANTHROPIC_API_KEY,
  gemini: process.env.GEMINI_API_KEY,
  deepseek: process.env.DEEPSEEK_API_KEY,
  groq: process.env.GROQ_API_KEY,
};
const LLM_KEY = KEYS[PROVIDER];
const TEXT_ONLY = new Set(['groq', 'deepseek']);

// For screenshot (vision) requests when the main provider is text-only,
// auto-route that one call to a vision-capable provider.
function visionProvider() {
  if (!TEXT_ONLY.has(PROVIDER)) return PROVIDER;      // main provider already does vision
  if (KEYS.gemini) return 'gemini';
  if (KEYS.anthropic) return 'anthropic';
  return null;
}

let win;
let screen; // Electron's screen module, usable once the app is ready

let reallyQuit = false;
const MIN_W = 480;
const MIN_H = 360;
let normalBounds = null; // size to return to while maximized
function toggleMaximize() {
  if (normalBounds) { win.setBounds(normalBounds); normalBounds = null; }
  else { normalBounds = win.getBounds(); win.setBounds(screen.getDisplayMatching(normalBounds).workArea); }
  win.webContents.send('maximized', !!normalBounds);
}
// Open the window where it can be seen. It can end up off the display (dragged past an edge,
// or a monitor unplugged), and with no taskbar button there is no other way to get it back.
function reveal() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  const b = win.getBounds();
  const a = screen.getDisplayMatching(b).workArea;
  const seenX = Math.min(b.x + b.width, a.x + a.width) - Math.max(b.x, a.x);
  const titleSeen = b.y >= a.y - 10 && b.y <= a.y + a.height - 60;
  if (seenX < 200 || !titleSeen) {
    const width = Math.min(b.width, a.width);
    const height = Math.min(b.height, a.height);
    win.setBounds({ x: a.x + Math.round((a.width - width) / 2), y: a.y + Math.round((a.height - height) / 2), width, height });
  }
  win.show(); win.focus();
}
function createWindow() {
  win = new BrowserWindow({
    width: 1000,
    height: 720,
    minWidth: MIN_W,
    minHeight: MIN_H,
    frame: false,
    // Transparent, so the background can be see-through while text stays sharp. Windows cannot
    // resize or maximize such a window itself; see the resize handlers below.
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    resizable: true,
    skipTaskbar: true,          // Hide taskbar ON by default
    show: !START_HIDDEN,        // started at login → stay hidden until Ctrl+Alt+X
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
    },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setContentProtection(true); // Hide from capture ON by default
  // Closing the window (X button, Alt+F4) only HIDES TalkBini; it keeps running in the
  // background so Ctrl+Alt+X can bring it back. "Quit completely" (More menu) really exits.
  win.on('close', (e) => { if (!reallyQuit) { e.preventDefault(); win.hide(); } });
  win.loadFile('index.html');
  // Windows can launch us from the shortcut key minimized/inactive. When the user opened
  // TalkBini (not the silent start-with-Windows launch), always bring the window up front.
  if (!START_HIDDEN) win.webContents.once('did-finish-load', () => { if (win.isMinimized()) win.restore(); win.show(); win.focus(); });
}

// ---- Billing ----
// The order is created on our server (price fixed there). A small window loads
// talkbini.com/pay/, which opens Razorpay Checkout. When Razorpay reports success the
// page puts the result in its #hash; we read it here and ask the server to verify the
// signature and add the minutes. (The Razorpay webhook also credits it, once.)
const PAY_URL = process.env.TALKBINI_PAY_URL || 'https://talkbini.com/pay/';
let payWin = null;

async function buyPack(packId) {
  if (payWin && !payWin.isDestroyed()) { payWin.focus(); return { ok: false, pending: true }; }
  let order;
  try {
    const res = await auth.callFunction('checkout', { action: 'create', pack: packId === 'h1' ? 'h1' : 'h12' });
    if (!res.ok) return { ok: false, error: await auth.errorOf(res) };
    order = await res.json();
  } catch (e) { return { ok: false, error: e.message }; }

  return new Promise((resolve) => {
    let result = null;
    payWin = new BrowserWindow({
      width: 460, height: 720, parent: win, modal: false, alwaysOnTop: true,
      title: 'TalkBini · Pay', autoHideMenuBar: true, backgroundColor: '#f6f4ff',
      webPreferences: { contextIsolation: true, sandbox: true, partition: 'talkbini-pay' },
    });
    payWin.setAlwaysOnTop(true, 'screen-saver');
    // Netbanking / 3-D Secure pages open as pop-ups; let them open in their own window.
    payWin.webContents.setWindowOpenHandler(() => ({
      action: 'allow',
      overrideBrowserWindowOptions: { alwaysOnTop: true, autoHideMenuBar: true, webPreferences: { sandbox: true, partition: 'talkbini-pay' } },
    }));
    const onUrl = async (_e, url) => {
      const h = new URL(url).hash.slice(1);
      if (!h.startsWith('done&') || result) return;
      const p = new URLSearchParams(h);
      result = { ok: false, error: 'Checking payment…' };
      try {
        const res = await auth.callFunction('checkout', {
          action: 'verify', order_id: p.get('order_id'), payment_id: p.get('payment_id'), signature: p.get('signature'),
        });
        result = res.ok ? { ok: true, minutes: (await res.json()).minutes } : { ok: false, paid: true, error: await auth.errorOf(res) };
      } catch (e) {
        result = { ok: false, paid: true, error: e.message };
      }
      if (payWin && !payWin.isDestroyed()) payWin.close();
    };
    payWin.webContents.on('did-navigate-in-page', onUrl);
    payWin.on('closed', () => { payWin = null; resolve(result || { ok: false, cancelled: true }); });
    const q = new URLSearchParams({ key: order.key_id, order: order.order_id, amount: String(order.amount), desc: order.description || '' });
    payWin.loadURL(PAY_URL + '?' + q.toString());
  });
}

function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

async function showReceipt(r) {
  const { data: { session } } = await auth.getClient().auth.getSession();
  const email = session ? session.user.email : '';
  const when = new Date(r.paid_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  const amount = '₹' + (Number(r.amount_paise) / 100).toLocaleString('en-IN');
  const row = (k, v) => '<tr><th>' + esc(k) + '</th><td>' + esc(v) + '</td></tr>';
  const html = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>TalkBini receipt</title>'
    + '<style>body{font:15px/1.5 system-ui,sans-serif;color:#15122e;max-width:620px;margin:32px auto;padding:0 20px}'
    + 'h1{font-size:22px;margin:0 0 4px}.muted{color:#5d5a7e}table{width:100%;border-collapse:collapse;margin:22px 0}'
    + 'th,td{text-align:left;padding:10px 0;border-bottom:1px solid #e6e3f5;vertical-align:top;word-break:break-all}th{width:38%;color:#5d5a7e;font-weight:600}'
    + '.total td,.total th{font-size:18px;font-weight:800;color:#15122e}.paid{color:#15803d;font-weight:700}'
    + 'button{font:inherit;padding:8px 18px;border-radius:99px;border:0;background:#7c3aed;color:#fff;cursor:pointer}@media print{button{display:none}}</style></head><body>'
    + '<h1>Payment receipt</h1><p class="muted">TalkBini · talkbini.com</p><table>'
    + row('Billed to', email) + row('Date', when)
    + row('Item', (Number(r.minutes) === 60 ? '1-hour pack' : Number(r.minutes) === 720 ? '12-hour pack' : r.minutes + '-minute pack') + ' (' + r.minutes + ' minutes of TalkBini live help)')
    + row('Payment ID', r.razorpay_payment_id || '–') + row('Order ID', r.razorpay_order_id)
    + '<tr><th>Status</th><td class="paid">Paid</td></tr>'
    + '<tr class="total"><th>Amount paid</th><td>' + esc(amount) + '</td></tr></table>'
    + '<p class="muted">Amount includes applicable taxes. One-time payment, not a subscription. Paid via Razorpay.</p>'
    + '<p class="muted">Sold by Kanhaiya Lal Tiwari (TalkBini), Jhagri Jhagri, Garhakota, Sagar, Madhya Pradesh 470232, India.<br>'
    + 'Support: support@talkbini.com or tiwarikanhaiya149@gmail.com</p>'
    + '<p><button onclick="print()">Print / Save as PDF</button></p></body></html>';
  const w = new BrowserWindow({ width: 640, height: 720, alwaysOnTop: true, autoHideMenuBar: true, title: 'TalkBini receipt',
    webPreferences: { sandbox: true, javascript: true } });
  w.setAlwaysOnTop(true, 'screen-saver');
  w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
}

// Accounts ON: ask our /ask Edge Function (LLM keys stay on the server).
// It streams NDJSON lines: {"t":"chunk"} … {"done":true} or {"error":"…"}.
async function askViaServer(id, system, messages) {
  const send = (d) => { if (win && !win.isDestroyed()) win.webContents.send('llm-chunk', { id, ...d }); };
  let finished = false;
  try {
    const res = await auth.callFunction('ask', { system, messages });
    if (!res.ok) { send({ done: true, error: await auth.errorOf(res) }); return; }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    while (!finished) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        let obj; try { obj = JSON.parse(line); } catch { continue; }
        if (obj.t) send({ text: obj.t });
        if (obj.error) { send({ done: true, error: obj.error }); finished = true; break; }
        if (obj.done) { send({ done: true }); finished = true; break; }
      }
    }
    if (!finished) send({ done: true, error: 'Connection dropped. Try again.' });
  } catch (e) {
    const msg = String((e && e.message) || e);
    if (!finished) send({ done: true, error: /terminated|aborted|ECONNRESET|socket/i.test(msg) ? 'Connection dropped. Try again.' : msg });
  }
}

// ---- Minute tracking (accounts ON only) ----
// While listening, ping the server every 30 s. The SERVER measures the time and
// replies stop:true when the plan runs out. If the server can't be reached for
// ~90 s, listening stops too (so minutes can't be used for free while offline).
const BEAT_MS = 30000;
const MAX_FAILED_BEATS = 3;
let usageSession = null;
let usageTimer = null;
let failedBeats = 0;

async function usageCall(body) {
  const res = await auth.callFunction('usage', body);
  if (!res.ok) throw new Error(await auth.errorOf(res));
  return res.json();
}
function sendUsage(d) { if (win && !win.isDestroyed()) win.webContents.send('usage-update', d); }

async function usageStart() {
  if (!auth.enabled()) return { ok: true };
  await usageStop(); // never leave two sessions running
  try {
    const j = await usageCall({ action: 'start', stt: true });
    usageSession = j.session_id;
    failedBeats = 0;
    usageTimer = setInterval(usageBeat, BEAT_MS);
    // The server normally sends the speech token along, so listening needs one request less.
    return { ok: true, minutesLeft: j.minutes_left, stt: j.stt_token ? { scheme: 'bearer', value: j.stt_token } : null };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
}

async function usageBeat() {
  if (!usageSession) return;
  const id = usageSession;
  try {
    const j = await usageCall({ action: 'beat', session_id: id });
    failedBeats = 0;
    if (j.stop) { clearInterval(usageTimer); usageTimer = null; usageSession = null; }
    sendUsage({ minutesLeft: j.minutes_left, stop: !!j.stop, reason: j.reason });
  } catch (e) {
    failedBeats++;
    if (failedBeats >= MAX_FAILED_BEATS) {
      clearInterval(usageTimer); usageTimer = null; usageSession = null;
      sendUsage({ stop: true, reason: 'Lost connection to the server. Check your internet and press Start again.' });
    }
  }
}

async function usageStop() {
  if (usageTimer) { clearInterval(usageTimer); usageTimer = null; }
  const id = usageSession;
  usageSession = null;
  if (id && auth.enabled()) {
    try { const j = await usageCall({ action: 'stop', session_id: id }); sendUsage({ minutesLeft: j.minutes_left }); } catch {}
  }
}

// Grab a full-screen screenshot as a base64 PNG (for screen understanding).
async function captureScreen() {
  // Capture at the screen's real pixel size (sharp text for OCR), keep it for a possible OCR
  // fallback, and send the AI a 1920-wide copy so uploads stay small.
  const d = screen.getPrimaryDisplay();
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) },
  });
  const full = sources[0].thumbnail;
  lastFullShot = full;
  const sz = full.getSize();
  const small = sz.width > 1920 ? full.resize({ width: 1920, quality: 'good' }) : full;
  return small.toPNG().toString('base64');
}
let lastFullShot = null; // NativeImage of the last screenshot, for OCR

app.whenReady().then(() => {
  screen = require('electron').screen;
  session.defaultSession.setDisplayMediaRequestHandler(async (_req, callback) => {
    // Only the sound is used, so skip the screen thumbnails (they cost about a second).
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
    callback({ video: sources[0], audio: 'loopback' });
  });

  // Accounts (Supabase). No-op when SUPABASE_URL / SUPABASE_ANON_KEY are not set.
  auth.init(app.getPath('userData'));
  ipcMain.handle('auth-state', () => auth.getState());

  // ---- Interview history and "About you" (kept on this computer, per account) ----
  history.init(app.getPath('userData'));
  const userId = async () => {
    if (!auth.enabled()) return 'local';
    const { data: { session } } = await auth.getClient().auth.getSession(); // read from memory, no request
    return session ? session.user.id : null;
  };
  const forUser = (name, fn) => ipcMain.handle(name, async (_e, arg) => { const id = await userId(); return id ? fn(id, arg) : null; });
  forUser('history-add', (u, item) => history.add(u, item));
  forUser('history-list', (u) => history.list(u));
  forUser('history-get', (u, id) => history.get(u, id));
  forUser('history-remove', (u, id) => history.remove(u, id));
  forUser('history-clear', (u) => history.clear(u));
  forUser('history-pending', (u) => history.pending(u));
  forUser('history-summarised', (u, a) => history.summarised(u, a.id, a.count));
  forUser('profile-get', (u) => history.getProfile(u));
  forUser('profile-set', (u, p) => history.setProfile(u, p));
  // After login, join the live phone channel; on logout, leave it.
  ipcMain.handle('auth-signin', async (_e, { email, password }) => { auth.cancelGoogle(); const r = await auth.signIn(email, password); if (r.ok) cloud.start().catch(() => {}); return r; });
  ipcMain.handle('auth-signup', async (_e, { email, password }) => { auth.cancelGoogle(); const r = await auth.signUp(email, password); if (r.ok && !r.needsConfirm) cloud.start().catch(() => {}); return r; });
  ipcMain.handle('auth-google', async () => {
    // TalkBini normally floats above everything, which would cover the browser where the
    // user has to sign in. Stop floating until the sign-in ends (or is cancelled).
    const alive = () => win && !win.isDestroyed();
    let r;
    if (alive()) win.setAlwaysOnTop(false);
    try {
      r = await auth.signInWithGoogle((url) => shell.openExternal(url));
    } finally {
      if (alive()) win.setAlwaysOnTop(true, 'screen-saver');
    }
    if (r.ok) {
      cloud.start().catch(() => {});
      if (alive()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } // back to TalkBini
    }
    return r;
  });
  ipcMain.handle('auth-signout', async () => { await cloud.stop(); return auth.signOut(); });
  ipcMain.handle('auth-reset', (_e, { email }) => auth.resetPassword(email));

  // ---- Billing: buy the 12-hour pack and see past payments, inside the app ----
  ipcMain.handle('billing-list', () => auth.listPurchases());
  ipcMain.handle('billing-buy', (_e, packId) => buyPack(packId));
  ipcMain.handle('billing-receipt', async (_e, row) => { await showReceipt(row); return { ok: true }; });

  ipcMain.handle('get-key', () => process.env.DEEPGRAM_API_KEY || '');
  // How the renderer should authenticate to Deepgram.
  //  - Accounts ON  → a short-lived token from our server (real key stays on the server).
  //  - Accounts OFF → the local DEEPGRAM_API_KEY from .env (personal / dev use).
  ipcMain.handle('get-stt-auth', async () => {
    if (auth.enabled()) {
      try {
        const res = await auth.callFunction('stt-token', {});
        if (!res.ok) return { error: await auth.errorOf(res) };
        const j = await res.json();
        return { scheme: 'bearer', value: j.access_token, minutesLeft: j.minutes_left };
      } catch (e) { return { error: String(e.message || e) }; }
    }
    const k = process.env.DEEPGRAM_API_KEY || '';
    return k ? { scheme: 'token', value: k } : { error: 'Set DEEPGRAM_API_KEY in .env, then restart' };
  });
  ipcMain.handle('has-llm', () => auth.enabled() || !!LLM_KEY);
  ipcMain.handle('usage-start', () => usageStart());
  ipcMain.handle('usage-stop', () => usageStop());

  ipcMain.handle('set-capture-hidden', (_e, hidden) => {
    win.setContentProtection(!!hidden);
    return !!hidden;
  });
  ipcMain.handle('set-skip-taskbar', (_e, skip) => {
    win.setSkipTaskbar(!!skip);
    return !!skip;
  });
  ipcMain.handle('set-opacity', (_e, v) => {
    win.setOpacity(Math.max(0.2, Math.min(1, v)));
  });
  ipcMain.handle('win-minimize', () => win.minimize());
  // Only our own two legal pages. Stop floating until the user comes back, so the browser is not hidden behind.
  ipcMain.handle('open-legal', (_e, page) => {
    if (page !== 'terms' && page !== 'privacy') return;
    win.setAlwaysOnTop(false);
    win.once('focus', () => win.setAlwaysOnTop(true, 'screen-saver'));
    win.blur();
    return shell.openExternal(`https://talkbini.com/${page}/`);
  });
  ipcMain.handle('win-maximize', () => toggleMaximize());
  // Edge and corner resizing: follow the mouse from where the drag started.
  let resizer = null;
  const endResize = () => { if (resizer) { clearInterval(resizer); resizer = null; } };
  ipcMain.on('resize-end', endResize);
  ipcMain.on('resize-start', (_e, edge) => {
    endResize();
    if (normalBounds || !/^(n|s|e|w|ne|nw|se|sw)$/.test(edge)) return;
    const from = screen.getCursorScreenPoint();
    const b = win.getBounds();
    const started = Date.now();
    resizer = setInterval(() => {
      if (win.isDestroyed() || !win.isVisible() || Date.now() - started > 60000) return endResize();
      const to = screen.getCursorScreenPoint();
      const dx = to.x - from.x, dy = to.y - from.y;
      const n = { ...b };
      if (edge.includes('e')) n.width = Math.max(MIN_W, b.width + dx);
      if (edge.includes('s')) n.height = Math.max(MIN_H, b.height + dy);
      if (edge.includes('w')) { n.width = Math.max(MIN_W, b.width - dx); n.x = b.x + b.width - n.width; }
      if (edge.includes('n')) { n.height = Math.max(MIN_H, b.height - dy); n.y = b.y + b.height - n.height; }
      win.setBounds(n);
    }, 16);
  });
  // Zoom the whole UI (also usable from the phone).
  let curZoom = 1;
  function setZoom(z) { curZoom = Math.max(0.5, Math.min(3, z)); win.webContents.setZoomFactor(curZoom); toPhones({ zoom: Math.round(curZoom * 100) }); }
  global.__setZoom = setZoom;
  ipcMain.handle('zoom', (_e, d) => setZoom(d === 0 ? 1 : curZoom + d));

  // Click-through: overlay visible, but mouse clicks pass to apps behind it.
  let clickThrough = false;
  function setCT(v) {
    clickThrough = !!v;
    win.setIgnoreMouseEvents(clickThrough, { forward: true });
    win.webContents.send('ct', clickThrough);
    toPhones({ clickthrough: clickThrough });
  }
  ipcMain.handle('set-clickthrough', (_e, v) => { setCT(v); return clickThrough; });
  global.__toggleCT = () => setCT(!clickThrough);
  global.__toggleCTset = (v) => setCT(v);

  // Fully quit the app (all processes). After this it is gone from Task Manager
  // because it is no longer running; reopen from the desktop icon.
  function quitAll() { reallyQuit = true; try { app.quit(); } catch {} setTimeout(() => { try { app.exit(0); } catch {} }, 400); }
  ipcMain.handle('quit-app', quitAll);
  ipcMain.handle('hide-window', () => { if (win && !win.isDestroyed()) win.hide(); });
  global.__quitAll = quitAll;

  // Streaming answer. content = string OR array of blocks (for screenshot).
  // Streams text back to the renderer via 'llm-chunk' events keyed by id.
  ipcMain.handle('ask', async (_e, { id, system, messages }) => {
    if (auth.enabled()) return askViaServer(id, system, messages);
    // Does this request include an image? (screenshot → needs vision)
    const hasImage = messages.some(m => Array.isArray(m.content) && m.content.some(b => b.type === 'image'));

    let provider = PROVIDER, key = LLM_KEY, model = MODEL;
    if (hasImage && TEXT_ONLY.has(PROVIDER)) {
      const vp = visionProvider();
      if (!vp) { win.webContents.send('llm-chunk', { id, done: true, error: 'Screen reading needs a GEMINI_API_KEY or ANTHROPIC_API_KEY in .env' }); return; }
      provider = vp; key = KEYS[vp]; model = ''; // use that provider's default model
    }
    if (!key) { win.webContents.send('llm-chunk', { id, done: true, error: `No API key for provider "${provider}"` }); return; }

    try {
      await llm.ask(provider, {
        apiKey: key, model, system, messages,
        onText: (t) => win.webContents.send('llm-chunk', { id, text: t }),
      });
      win.webContents.send('llm-chunk', { id, done: true });
    } catch (err) {
      win.webContents.send('llm-chunk', { id, done: true, error: String(err && err.message || err) });
    }
  });

  // Capture screen and return base64 PNG for the renderer to attach to a question.
  // Windows OCR fallback: turn the last screenshot into text (nothing leaves the PC).
  ipcMain.handle('ocr-screen', async () => {
    if (!lastFullShot) return { ok: false, error: 'No screenshot to read.' };
    return ocr.recognize(lastFullShot.toPNG());
  });
  ipcMain.handle('capture-screen', async () => {
    try { return { ok: true, b64: await captureScreen() }; }
    catch (err) { return { ok: false, error: String(err) }; }
  });

  // Phone remote: commands from phone -> renderer; status from renderer -> phone.
  // Two ways to connect a phone, both using the same commands:
  //  1) Online (any network): talkbini.com/app, same account, via Supabase Realtime (cloud.js).
  //  2) Same Wi-Fi fallback: the local server in server.js.
  function handleCmd(cmd) {
    if (!win || !cmd || typeof cmd.action !== 'string') return;
    // Window-level actions handled here; everything else goes to the renderer.
    if (cmd.action === 'app_hide') { win.hide(); return; }
    if (cmd.action === 'app_show') { reveal(); return; }
    if (cmd.action === 'clickthrough_on') { if (global.__toggleCTset) global.__toggleCTset(true); return; }
    if (cmd.action === 'clickthrough_off') { if (global.__toggleCTset) global.__toggleCTset(false); return; }
    if (cmd.action === 'quit') { if (global.__quitAll) global.__quitAll(); return; }
    if (cmd.action === 'minimize') { win.minimize(); return; }
    if (cmd.action === 'maximize') { toggleMaximize(); return; }
    if (cmd.action === 'zoom_in') { setZoom(curZoom + 0.1); return; }
    if (cmd.action === 'zoom_out') { setZoom(curZoom - 0.1); return; }
    if (cmd.action === 'zoom_reset') { setZoom(1); return; }
    if (cmd.action === 'opacity') { win.setOpacity(Math.max(0.2, Math.min(1, cmd.value || 1))); return; }
    win.webContents.send('remote-cmd', cmd); // theme etc. handled in renderer
  }
  try {
    ctl = remote.start({ dataDir: app.getPath('userData'), onCmd: handleCmd });
  } catch (e) { ctl = null; } // port busy or similar — app still works without the Wi-Fi remote
  cloud.init({ onCmd: handleCmd });
  cloud.start().catch(() => {}); // joins only if already logged in
  ipcMain.handle('get-remote-info', () => ({
    cloudUrl: 'https://talkbini.com/app',
    cloudEnabled: auth.enabled(),
    cloudConnected: cloud.connected(),
    ...(ctl ? { url: ctl.url, hostUrl: ctl.hostUrl, ip: ctl.ip, port: ctl.port, token: ctl.token }
            : { url: 'Wi-Fi remote unavailable (port busy)', hostUrl: '', ip: '', port: '', token: '' }),
  }));
  ipcMain.on('remote-status', (_e, obj) => toPhones(obj));

  createWindow();

  // Global hotkeys (work even when TalkBini is hidden or another app is in front).
  // Ctrl+Alt+X also OPENS the app when it is closed: the installer puts the same key on
  // the Start Menu shortcut (build/installer.nsh).
  const HOTKEYS = {
    'Control+Alt+X': () => reveal(), // OPEN only (Windows' shortcut key normally handles this)
    'Control+Alt+B': () => { if (win && !win.isDestroyed()) win.hide(); },                  // hide (keeps running)
    'Control+Alt+L': () => win.webContents.send('remote-cmd', { action: 'toggle_listen' }), // start / stop listening
    'Control+Shift+S': () => win.webContents.send('hotkey-screenshot'),                  // answer what's on screen
    'Control+Shift+Space': () => { if (global.__toggleCT) global.__toggleCT(); },         // click-through on/off
    'Control+Alt+Q': () => { if (win && !win.isDestroyed()) win.hide(); },                // hide now (keeps running; Ctrl+Alt+X brings it back)
  };
  // A key can fail only if another app already owns it. Keep retrying those, so the key
  // starts working as soon as the other app lets go, and tell the window which are blocked.
  let blockedKeys = [];
  function registerHotkeys() {
    const before = blockedKeys.join();
    blockedKeys = [];
    for (const [key, fn] of Object.entries(HOTKEYS)) {
      if (globalShortcut.isRegistered(key)) continue;
      // Ctrl+Alt+X is normally owned by Windows (Start Menu shortcut key), which re-launches us
      // and toggles the window, so it is not an error when we cannot register it ourselves.
      if (!globalShortcut.register(key, fn) && key !== 'Control+Alt+X') blockedKeys.push(key.replace('Control', 'Ctrl'));
    }
    if (blockedKeys.join() !== before && win && !win.isDestroyed()) win.webContents.send('hotkeys-blocked', blockedKeys);
  }
  registerHotkeys();
  setInterval(() => { if (blockedKeys.length) registerHotkeys(); }, 10000);
  ipcMain.handle('get-hotkeys-blocked', () => blockedKeys);

  // "Start with Windows": on by default for the installed app, so Ctrl+Alt+X can open it.
  // The choice is saved in prefs.json; Windows starts it with --hidden (no window).
  const prefsFile = path.join(app.getPath('userData'), 'prefs.json');
  const readPrefs = () => { try { return JSON.parse(fs.readFileSync(prefsFile, 'utf8')); } catch { return {}; } };
  const writePrefs = (p) => { try { fs.writeFileSync(prefsFile, JSON.stringify(p, null, 2)); } catch {} };
  function setStartWithWindows(on) {
    if (app.isPackaged && process.platform === 'win32') {
      app.setLoginItemSettings({ openAtLogin: !!on, name: 'TalkBini', path: process.execPath, args: ['--hidden'] });
    }
    writePrefs({ ...readPrefs(), startWithWindows: !!on });
    return !!on;
  }
  const prefs = readPrefs();
  setStartWithWindows(prefs.startWithWindows !== false); // default ON; re-applied each start in case the app moved
  ipcMain.handle('get-start-with-windows', () => readPrefs().startWithWindows !== false);
  ipcMain.handle('set-start-with-windows', (_e, on) => setStartWithWindows(on));
});

// Close the open listening session on quit (best effort; if this doesn't reach the
// server, it is only charged up to the last heartbeat anyway).
app.on('before-quit', () => { reallyQuit = true; usageStop(); });
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => app.quit());
