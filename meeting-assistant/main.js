const { app, BrowserWindow, ipcMain, desktopCapturer, session, globalShortcut } = require('electron');
const llm = require('./llm');
const fs = require('fs');
const path = require('path');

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

// Own cache/profile dir so this app doesn't clash with the interview app.
app.setPath('userData', path.join(app.getPath('appData'), 'meeting-assistant'));

const PROVIDER = (process.env.PROVIDER || 'groq').toLowerCase();
const MODEL = process.env.MODEL || '';
const KEYS = { groq: process.env.GROQ_API_KEY, gemini: process.env.GEMINI_API_KEY, deepseek: process.env.DEEPSEEK_API_KEY };
const LLM_KEY = KEYS[PROVIDER];

let win;

function createWindow() {
  win = new BrowserWindow({
    width: 860, height: 640,
    frame: false, transparent: true, alwaysOnTop: true, resizable: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.loadFile('index.html');
}

app.whenReady().then(() => {
  session.defaultSession.setDisplayMediaRequestHandler(async (_req, callback) => {
    const sources = await desktopCapturer.getSources({ types: ['screen'] });
    callback({ video: sources[0], audio: 'loopback' });
  });

  ipcMain.handle('get-key', () => process.env.DEEPGRAM_API_KEY || '');
  ipcMain.handle('has-llm', () => !!LLM_KEY);
  ipcMain.handle('set-capture-hidden', (_e, hidden) => { win.setContentProtection(!!hidden); return !!hidden; });
  ipcMain.handle('set-skip-taskbar', (_e, skip) => { win.setSkipTaskbar(!!skip); return !!skip; });
  ipcMain.handle('set-opacity', (_e, v) => { win.setOpacity(Math.max(0.2, Math.min(1, v))); });

  ipcMain.handle('ask', async (_e, { id, system, messages, model }) => {
    if (!LLM_KEY) { win.webContents.send('llm-chunk', { id, done: true, error: `No API key for "${PROVIDER}"` }); return; }
    try {
      await llm.ask(PROVIDER, { apiKey: LLM_KEY, model: model || MODEL, system, messages,
        onText: (t) => win.webContents.send('llm-chunk', { id, text: t }) });
      win.webContents.send('llm-chunk', { id, done: true });
    } catch (err) {
      win.webContents.send('llm-chunk', { id, done: true, error: String(err && err.message || err) });
    }
  });

  // Click-through: overlay stays visible, but mouse clicks pass to apps behind it.
  let clickThrough = false;
  function setCT(v) {
    clickThrough = !!v;
    win.setIgnoreMouseEvents(clickThrough, { forward: true });
    win.webContents.send('ct', clickThrough);
  }
  ipcMain.handle('set-clickthrough', (_e, v) => { setCT(v); return clickThrough; });

  createWindow();

  // Global hotkey to toggle click-through (so you can regain control when it's ON).
  globalShortcut.register('Control+Shift+Space', () => setCT(!clickThrough));
});

app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => app.quit());
