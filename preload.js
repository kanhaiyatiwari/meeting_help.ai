const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getKey: () => ipcRenderer.invoke('get-key'),
  hasLlm: () => ipcRenderer.invoke('has-llm'),
  setCaptureHidden: (hidden) => ipcRenderer.invoke('set-capture-hidden', hidden),
  setSkipTaskbar: (skip) => ipcRenderer.invoke('set-skip-taskbar', skip),
  setOpacity: (v) => ipcRenderer.invoke('set-opacity', v),
  ask: (payload) => ipcRenderer.invoke('ask', payload),
  captureScreen: () => ipcRenderer.invoke('capture-screen'),
  onChunk: (cb) => ipcRenderer.on('llm-chunk', (_e, d) => cb(d)),
  onHotkeyScreenshot: (cb) => ipcRenderer.on('hotkey-screenshot', () => cb()),
  getRemoteInfo: () => ipcRenderer.invoke('get-remote-info'),
  onRemoteCmd: (cb) => ipcRenderer.on('remote-cmd', (_e, c) => cb(c)),
  sendStatus: (obj) => ipcRenderer.send('remote-status', obj),
  setClickThrough: (v) => ipcRenderer.invoke('set-clickthrough', v),
  onClickThrough: (cb) => ipcRenderer.on('ct', (_e, v) => cb(v)),
  quitApp: () => ipcRenderer.invoke('quit-app'),
  minimize: () => ipcRenderer.invoke('win-minimize'),
  maximize: () => ipcRenderer.invoke('win-maximize'),
});
