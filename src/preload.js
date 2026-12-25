const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('devisu', {
  info: () => ipcRenderer.invoke('info'),
  changelog: () => ipcRenderer.invoke('changelog'),
  contacts: () => ipcRenderer.invoke('contacts'),
  saveContact: (c) => ipcRenderer.invoke('contact-save', c),
  removeContact: (id) => ipcRenderer.invoke('contact-remove', id),
  displays: () => ipcRenderer.invoke('displays'),
  capture: (displayId) => ipcRenderer.invoke('capture', displayId),
  attention: (on) => ipcRenderer.send('attention', on),
  hostStart: (opts) => ipcRenderer.invoke('host-start', opts),
  hostConnected: () => ipcRenderer.send('host-connected'),
  notice: () => ipcRenderer.send('notice'),
  hostStop: () => ipcRenderer.send('host-stop'),
  viewing: (on) => ipcRenderer.send('viewing', on),
  copy: (text) => ipcRenderer.send('copy', text),
  input: (msg) => ipcRenderer.send('input', msg),
  stopFromBar: () => ipcRenderer.send('bar-stop'),
  onStop: (fn) => ipcRenderer.on('stop', () => fn()),
  onDisplaysChanged: (fn) => ipcRenderer.on('displays-changed', () => fn()),
});
