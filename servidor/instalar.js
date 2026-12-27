'use strict';
// Registra o servidor para o usuário atual, sem precisar de administrador.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { dataDir } = require('./paths');

const HOST = 'com.transferir_arquivos.servidor';
const EXTENSION_ID = 'fobpebokbablijefdmbkipopfkbhicep'; // definido pela "key" do manifest.json
const remove = process.argv.includes('--remover');

function manifest(launcher) {
  return JSON.stringify({
    name: HOST,
    description: 'Servidor da extensão Transferir Arquivos',
    path: launcher,
    type: 'stdio',
    allowed_origins: [`chrome-extension://${EXTENSION_ID}/`],
  }, null, 2);
}

function windows() {
  const manifestFile = path.join(__dirname, `${HOST}.json`);
  const launcher = path.join(__dirname, 'host.cmd');
  const keys = ['Google\\Chrome', 'BraveSoftware\\Brave-Browser', 'Microsoft\\Edge', 'Chromium']
    .map((browser) => `HKCU\\Software\\${browser}\\NativeMessagingHosts\\${HOST}`);
  const reg = (...args) => execFileSync('reg.exe', args, { stdio: ['ignore', 'ignore', 'pipe'] });
  if (remove) {
    for (const key of keys) {
      try { reg('delete', key, '/f'); } catch { /* não estava registrado */ }
    }
    fs.rmSync(manifestFile, { force: true });
    fs.rmSync(launcher, { force: true });
    return;
  }
  // chcp 65001: permite acentos no caminho do Node.
  fs.writeFileSync(launcher, `@echo off\r\nchcp 65001 >nul\r\n"${process.execPath.replace(/%/g, '%%')}" "%~dp0host.js"\r\n`);
  fs.writeFileSync(manifestFile, manifest(launcher));
  for (const key of keys) reg('add', key, '/ve', '/t', 'REG_SZ', '/d', manifestFile, '/f');
}

function unix() {
  const mac = process.platform === 'darwin';
  const root = mac ? path.join(os.homedir(), 'Library', 'Application Support') : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  const browsers = mac
    ? ['Google/Chrome', 'BraveSoftware/Brave-Browser', 'Microsoft Edge', 'Chromium']
    : ['google-chrome', 'BraveSoftware/Brave-Browser', 'microsoft-edge', 'chromium'];
  const files = browsers.map((browser) => path.join(root, browser, 'NativeMessagingHosts', `${HOST}.json`));
  // O programa é copiado: o macOS restringe o acesso a Documentos e Downloads.
  const program = path.join(dataDir(), 'programa');
  fs.rmSync(program, { recursive: true, force: true });
  if (remove) {
    for (const file of files) fs.rmSync(file, { force: true });
    return;
  }
  for (const dir of ['servidor', 'extensao']) {
    fs.cpSync(path.join(__dirname, '..', dir), path.join(program, dir), { recursive: true });
  }
  const quote = (text) => `'${text.replace(/'/g, `'\\''`)}'`;
  const launcher = path.join(program, 'host.sh');
  fs.writeFileSync(launcher, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(path.join(program, 'servidor', 'host.js'))}\n`);
  fs.chmodSync(launcher, 0o755);
  for (const file of files) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, manifest(launcher));
  }
}

if (process.platform === 'win32') windows();
else unix();
console.log(remove
  ? 'Servidor removido. Remova também a extensão no navegador.'
  : 'Servidor instalado. Volte ao navegador e clique em Ligar no painel da extensão.');
