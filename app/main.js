'use strict';
// Janela do aplicativo. O servidor roda aqui dentro; o painel conversa com ele por IPC.
const { app, BrowserWindow, Menu, dialog, ipcMain, session } = require('electron');
const path = require('node:path');
const { TransferServer } = require('../servidor/server');
const { dataDir, downloadsDir } = require('../servidor/paths');

const PANEL = path.join(__dirname, '..', 'extensao', 'panel.html');
let win = null;
let server = null;
let starting = null;

async function start() {
  if (server) return { on: true };
  starting ??= (async () => {
    const next = new TransferServer({
      dataDir: process.env.TRANSFERIR_DADOS || dataDir(),
      defaultFolder: process.env.TRANSFERIR_PASTA || path.join(downloadsDir(), 'Transferidos'),
    });
    try {
      await next.start();
      server = next;
      return { on: true };
    } catch (err) {
      next.stop();
      return { on: false, message: `Não foi possível ligar o servidor: ${err.message}` };
    }
  })().finally(() => { starting = null; });
  return starting;
}

function stop() {
  server?.stop();
  server = null;
  return { on: false };
}

async function call(method, route, body) {
  if (!server) return { status: 0 };
  const res = await fetch(`http://127.0.0.1:${server.port}${route}`, {
    method,
    headers: { Authorization: `Bearer ${server.adminKey}`, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

function handle(channel, fn) {
  ipcMain.handle(channel, (event, ...args) => {
    if (event.senderFrame !== win?.webContents.mainFrame) throw new Error('Origem inválida');
    return fn(...args);
  });
}

handle('start', start);
handle('stop', stop);
handle('call', (method, route, body) => {
  if (!String(route).startsWith('/admin/')) throw new Error('Rota inválida');
  return call(method, route, body);
});
handle('share', async (paths) => {
  const errors = [];
  for (const file of paths) {
    try { await server?.shareFile(file); } catch (err) { errors.push(`${path.basename(file)}: ${err.message}`); }
  }
  return errors;
});
handle('chooseFolder', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    defaultPath: server?.folder, properties: ['openDirectory', 'createDirectory'],
  });
  return canceled ? null : call('POST', '/admin/folder', { folder: filePaths[0] });
});

function createWindow() {
  win = new BrowserWindow({
    width: 1060, height: 860, minWidth: 380, minHeight: 500,
    title: 'Transferir Arquivos',
    icon: path.join(__dirname, '..', 'extensao', 'icons', 'icon128.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('close', (e) => {
    if (!server?.isTransferring()) return;
    const answer = dialog.showMessageBoxSync(win, {
      type: 'warning', buttons: ['Continuar transferindo', 'Fechar mesmo assim'], defaultId: 0, cancelId: 0,
      message: 'Há uma transferência em andamento.', detail: 'Se você fechar, ela será interrompida.',
    });
    if (answer === 0) e.preventDefault();
  });
  win.on('closed', () => { win = null; });
  win.loadFile(PANEL);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win?.isMinimized()) win.restore();
    win?.focus();
  });
  app.on('window-all-closed', () => app.quit()); // fechar a janela desliga o servidor nos três sistemas
  app.on('will-quit', stop);
  app.whenReady().then(() => {
    if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
    session.defaultSession.setPermissionRequestHandler((contents, permission, reply) => reply(false));
    createWindow();
  });
}
