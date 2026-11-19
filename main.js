const { app, BrowserWindow, ipcMain, desktopCapturer, session, globalShortcut } = require('electron');
const llm = require('./llm');
const remote = require('./server');
const fs = require('fs');
const path = require('path');

let ctl = null; // control server handle

// Never show the default Electron error dialog; just log and keep running.
process.on('uncaughtException', (e) => { try { console.error('uncaught:', e && e.message); } catch {} });
process.on('unhandledRejection', (e) => { try { console.error('unhandled:', e && e.message); } catch {} });

// Only one copy of the app at a time (prevents the port-in-use crash).
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
  });
}

function loadEnv() {
  try {
    const text = fs.readFileSync(path.join(__dirname, '.env'), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
    }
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

function createWindow() {
  win = new BrowserWindow({
    width: 1000,
    height: 720,
    minWidth: 480,
    minHeight: 360,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: true,
    skipTaskbar: true,          // Hide taskbar ON by default
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
    },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setContentProtection(true); // Hide from capture ON by default
  win.loadFile('index.html');
}

// Grab a full-screen screenshot as a base64 PNG (for screen understanding).
async function captureScreen() {
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: 1920, height: 1080 },
  });
  const img = sources[0].thumbnail.toPNG();
  return img.toString('base64');
}

app.whenReady().then(() => {
  session.defaultSession.setDisplayMediaRequestHandler(async (_req, callback) => {
    const sources = await desktopCapturer.getSources({ types: ['screen'] });
    callback({ video: sources[0], audio: 'loopback' });
  });

  ipcMain.handle('get-key', () => process.env.DEEPGRAM_API_KEY || '');
  ipcMain.handle('has-llm', () => !!LLM_KEY);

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
  ipcMain.handle('win-maximize', () => { if (win.isMaximized()) win.unmaximize(); else win.maximize(); });
  // Zoom the whole UI (also usable from the phone).
  let curZoom = 1;
  function setZoom(z) { curZoom = Math.max(0.5, Math.min(3, z)); win.webContents.setZoomFactor(curZoom); if (ctl) ctl.broadcast({ zoom: Math.round(curZoom * 100) }); }
  global.__setZoom = setZoom;
  ipcMain.handle('zoom', (_e, d) => setZoom(d === 0 ? 1 : curZoom + d));

  // Click-through: overlay visible, but mouse clicks pass to apps behind it.
  let clickThrough = false;
  function setCT(v) {
    clickThrough = !!v;
    win.setIgnoreMouseEvents(clickThrough, { forward: true });
    win.webContents.send('ct', clickThrough);
    if (ctl) ctl.broadcast({ clickthrough: clickThrough });
  }
  ipcMain.handle('set-clickthrough', (_e, v) => { setCT(v); return clickThrough; });
  global.__toggleCT = () => setCT(!clickThrough);
  global.__toggleCTset = (v) => setCT(v);

  // Fully quit the app (all processes). After this it is gone from Task Manager
  // because it is no longer running; reopen from the desktop icon.
  function quitAll() { try { app.quit(); } catch {} setTimeout(() => { try { app.exit(0); } catch {} }, 400); }
  ipcMain.handle('quit-app', quitAll);
  global.__quitAll = quitAll;

  // Streaming answer. content = string OR array of blocks (for screenshot).
  // Streams text back to the renderer via 'llm-chunk' events keyed by id.
  ipcMain.handle('ask', async (_e, { id, system, messages }) => {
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
  ipcMain.handle('capture-screen', async () => {
    try { return { ok: true, b64: await captureScreen() }; }
    catch (err) { return { ok: false, error: String(err) }; }
  });

  // Phone remote: commands from phone -> renderer; status from renderer -> phone.
  try {
  ctl = remote.start({
    onCmd: (cmd) => {
      if (!win) return;
      // Window-level actions handled here; everything else goes to the renderer.
      if (cmd.action === 'app_hide') { win.hide(); return; }
      if (cmd.action === 'app_show') { win.show(); win.focus(); return; }
      if (cmd.action === 'clickthrough_on') { if (global.__toggleCTset) global.__toggleCTset(true); return; }
      if (cmd.action === 'clickthrough_off') { if (global.__toggleCTset) global.__toggleCTset(false); return; }
      if (cmd.action === 'quit') { if (global.__quitAll) global.__quitAll(); return; }
      if (cmd.action === 'minimize') { win.minimize(); return; }
      if (cmd.action === 'maximize') { if (win.isMaximized()) win.unmaximize(); else win.maximize(); return; }
      if (cmd.action === 'zoom_in') { setZoom(curZoom + 0.1); return; }
      if (cmd.action === 'zoom_out') { setZoom(curZoom - 0.1); return; }
      if (cmd.action === 'zoom_reset') { setZoom(1); return; }
      if (cmd.action === 'opacity') { win.setOpacity(Math.max(0.2, Math.min(1, cmd.value || 1))); return; }
      win.webContents.send('remote-cmd', cmd); // theme etc. handled in renderer
    },
  });
  } catch (e) { ctl = null; } // port busy or similar — app still works without phone remote
  ipcMain.handle('get-remote-info', () => ctl ? ({ url: ctl.url, hostUrl: ctl.hostUrl, ip: ctl.ip, port: ctl.port, token: ctl.token }) : ({ url: 'phone remote unavailable (port busy)', hostUrl: '', ip: '', port: '', token: '' }));
  ipcMain.on('remote-status', (_e, obj) => { if (ctl) ctl.broadcast(obj); });

  createWindow();

  // Hotkey: capture screen + answer whatever coding problem is visible.
  globalShortcut.register('Control+Shift+S', () => {
    win.webContents.send('hotkey-screenshot');
  });
  // Hotkey: toggle click-through (regain control when it's ON).
  globalShortcut.register('Control+Shift+Space', () => { if (global.__toggleCT) global.__toggleCT(); });
});

app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => app.quit());
