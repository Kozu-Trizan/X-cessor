// Narrow, explicit bridge between the sandboxed renderer and the main process.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('microlab', {
  version: (process.argv.find((a) => a.startsWith('--microlab-version=')) || '=1.0.0').split('=')[1],
  platform: process.platform,
  openFile: (filters) => ipcRenderer.invoke('file:open', filters),
  saveFile: (opts) => ipcRenderer.invoke('file:save', opts),
  setDirty: (d) => ipcRenderer.send('app:dirty', !!d),
  forceClose: () => ipcRenderer.send('app:force-close'),
  quit: () => ipcRenderer.send('app:quit'),
  print: () => ipcRenderer.send('app:print'),
  edit: (cmd) => ipcRenderer.send('app:edit', cmd),
  onCloseRequest: (fn) => ipcRenderer.on('close-request', () => fn()),
  onOpenFile: (fn) => ipcRenderer.on('open-file', (_e, file) => fn(file)),
});
