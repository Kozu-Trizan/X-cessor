// Electron main process: window, native file dialogs, close-confirmation handshake.
const { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');

const isDev = process.argv.includes('--dev');
const isMac = process.platform === 'darwin';

if (process.platform === 'linux') {
  // Native Wayland when available (falls back to X11 automatically).
  app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
}

let win = null;
let dirty = false;
let forceClose = false;
let pendingOpen = fileArg(process.argv);

function fileArg(argv) {
  const f = argv.slice(1).find((a) => /\.(mlab|asm|s|a85|a86)$/i.test(a));
  return f ? path.resolve(f) : null;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 980,
    minHeight: 620,
    show: false,
    title: 'Microlab',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0c0d10' : '#f4f5f7',
    autoHideMenuBar: true,
    icon: path.join(__dirname, '..', 'app', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      additionalArguments: [`--microlab-version=${app.getVersion()}`],
    },
  });

  win.loadFile(path.join(__dirname, '..', 'app', 'index.html'));
  win.once('ready-to-show', () => {
    win.show();
    if (isDev) win.webContents.openDevTools({ mode: 'detach' });
  });

  // Keep navigation inside the app; open external links in the browser.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  win.webContents.on('did-finish-load', () => {
    if (pendingOpen) {
      sendOpen(pendingOpen);
      pendingOpen = null;
    }
  });

  win.on('close', (e) => {
    if (dirty && !forceClose) {
      e.preventDefault();
      win.webContents.send('close-request');
    }
  });
  win.on('closed', () => { win = null; });
}

async function sendOpen(file) {
  try {
    const content = await fs.readFile(file, 'utf8');
    win?.webContents.send('open-file', { path: file, name: path.basename(file), content });
  } catch { /* ignore unreadable file */ }
}

// ---- IPC ----
ipcMain.handle('file:open', async (_e, filters) => {
  const r = await dialog.showOpenDialog(win, {
    properties: ['openFile'],
    filters: filters.map((f) => ({ name: f.name, extensions: f.extensions })),
  });
  if (r.canceled || !r.filePaths.length) return null;
  const p = r.filePaths[0];
  try {
    const content = await fs.readFile(p, 'utf8');
    return { path: p, name: path.basename(p), content };
  } catch (err) {
    dialog.showErrorBox('Cannot open file', String(err.message || err));
    return null;
  }
});

ipcMain.handle('file:save', async (_e, { path: p, defaultName, content, filters }) => {
  let target = p;
  if (!target) {
    const r = await dialog.showSaveDialog(win, {
      defaultPath: defaultName,
      filters: filters.map((f) => ({ name: f.name, extensions: f.extensions })),
    });
    if (r.canceled || !r.filePath) return null;
    target = r.filePath;
  }
  try {
    await fs.writeFile(target, content, 'utf8');
    return { path: target, name: path.basename(target) };
  } catch (err) {
    return { error: String(err.message || err) };
  }
});

ipcMain.on('app:dirty', (_e, d) => { dirty = !!d; });
ipcMain.on('app:force-close', () => { forceClose = true; win?.close(); });
ipcMain.on('app:quit', () => { forceClose = true; app.quit(); });
ipcMain.on('app:print', () => { win?.webContents.print({ printBackground: false }); });
ipcMain.on('app:edit', (_e, cmd) => {
  const wc = win?.webContents;
  if (!wc) return;
  const allowed = { undo: 'undo', redo: 'redo', cut: 'cut', copy: 'copy', paste: 'paste', selectAll: 'selectAll' };
  if (allowed[cmd]) wc[allowed[cmd]]();
});

// ---- app lifecycle ----
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
    const f = fileArg(argv);
    if (f) sendOpen(f);
  });

  app.on('open-file', (e, file) => { // macOS
    e.preventDefault();
    if (win) sendOpen(file); else pendingOpen = file;
  });

  app.whenReady().then(() => {
    // macOS needs an application menu for standard edit shortcuts; elsewhere the in-app menu is used.
    if (isMac) {
      Menu.setApplicationMenu(Menu.buildFromTemplate([
        { role: 'appMenu' },
        { role: 'editMenu' },
        { role: 'windowMenu' },
      ]));
    } else {
      Menu.setApplicationMenu(null);
    }
    createWindow();
    app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
  });

  app.on('window-all-closed', () => { if (!isMac) app.quit(); });
}
