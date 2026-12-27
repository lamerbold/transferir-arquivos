'use strict';
// Pastas usadas em cada sistema.
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const home = os.homedir();

function dataDir() {
  if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'TransferirArquivos');
  }
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'TransferirArquivos');
  return path.join(process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'transferir-arquivos');
}

function downloadsDir() {
  if (process.platform === 'linux') {
    try { // a pasta pode ter outro nome, conforme o idioma do sistema
      const dir = execFileSync('xdg-user-dir', ['DOWNLOAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (path.isAbsolute(dir) && dir !== home) return dir;
    } catch { /* comando ausente */ }
  }
  return path.join(home, 'Downloads');
}

module.exports = { dataDir, downloadsDir };
