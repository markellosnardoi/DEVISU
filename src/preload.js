const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('devisu', {
  info: () => ipcRenderer.invoke('info'),
  displays: () => ipcRenderer.invoke('displays'),
  capture: (displayId) => ipcRenderer.invoke('capture', displayId),
  attention: (on) => ipcRenderer.send('attention', on),
  hostStart: (opts) => ipcRenderer.invoke('host-start', opts),
  hostStop: () => ipcRenderer.send('host-stop'),
  viewing: (on) => ipcRenderer.send('viewing', on),
  copy: (text) => ipcRenderer.send('copy', text),
  input: (msg) => ipcRenderer.send('input', msg),
  stopFromBar: () => ipcRenderer.send('bar-stop'),
  onStop: (fn) => ipcRenderer.on('stop', () => fn()),
});
