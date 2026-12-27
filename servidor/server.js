'use strict';
// Servidor HTTP da rede local. Sem dependências externas. A API está descrita em API.md.
const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const QRCode = require('./lib/qrcode');
const QRErrorCorrectLevel = require('./lib/qrcode/QRErrorCorrectLevel');

const API_VERSION = 1;
const FIRST_PORT = 8730;
const PORT_TRIES = 10;
const MAX_JSON = 16 * 1024;
const MAX_PENDING_UPLOADS = 50; // por aparelho
const UPLOAD_IDLE_MS = 10 * 60 * 1000;
const ONLINE_MS = 10 * 1000;
const PIN_WINDOW_MS = 60 * 1000;
const PIN_MAX_FAILURES = 10;
const PIN_LOCK_FAILURES = 30; // depois disso, só com um código novo
const PART_SUFFIX = '.transferindo';

const STATIC = {
  '/': ['celular/index.html', 'text/html; charset=utf-8'],
  '/app.js': ['celular/app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['../extensao/style.css', 'text/css; charset=utf-8'],
  '/upload.js': ['../extensao/upload.js', 'text/javascript; charset=utf-8'],
  '/icon.png': ['../extensao/icons/icon128.png', 'image/png'],
};

// Só estes tipos podem abrir dentro do navegador; os demais sempre são baixados.
const INLINE_TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  heic: 'image/heic', avif: 'image/avif', mp4: 'video/mp4', mov: 'video/quicktime',
  webm: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', pdf: 'application/pdf',
};

class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
const randomKey = (bytes = 24) => crypto.randomBytes(bytes).toString('base64url');
const newPin = () => String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
const safeEqual = (a, b) => crypto.timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));

// Impede que um site aberto no navegador fale com o servidor (CSRF e DNS rebinding).
function checkOrigin(req) {
  const host = req.headers.host ?? '';
  if (!/^(\d{1,3}(\.\d{1,3}){3}|localhost|[\w-]+\.local)(:\d+)?$/i.test(host)) throw new HttpError(403, 'Endereço não permitido.');
  const { origin } = req.headers;
  if (origin && origin !== `http://${host}` && !origin.startsWith('chrome-extension://')) {
    throw new HttpError(403, 'Origem não permitida.');
  }
}

function cleanText(value, max) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max) : '';
}

// Transforma o nome recebido em um nome válido no Windows e sem caminho.
function safeFileName(raw) {
  let name = String(raw ?? '').split(/[\\/]/).pop();
  name = name.replace(/[<>:"|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '_').replace(/[. ]+$/, '').trim();
  if (!name) name = 'arquivo';
  if (/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i.test(name)) name = `_${name}`;
  if (name.length > 180) {
    const ext = path.extname(name).slice(0, 20);
    name = name.slice(0, 180 - ext.length) + ext;
  }
  return name;
}

// Reserva um nome livre criando o arquivo vazio, para nunca sobrescrever outro.
async function reserveName(folder, name) {
  const { name: base, ext } = path.parse(name);
  for (let i = 0; i < 10000; i++) {
    const candidate = i ? `${base} (${i})${ext}` : name;
    try {
      await (await fsp.open(path.join(folder, candidate), 'wx')).close();
      return candidate;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  }
  throw new HttpError(500, 'Não foi possível escolher um nome para o arquivo.');
}

function localAddresses() {
  const virtual = /vethernet|wsl|hyper-v|virtualbox|vmware|docker|tailscale|zerotier|vpn|loopback|bluetooth|^(utun|bridge|br-|virbr|veth|tun|tap|wg)/i;
  const list = [];
  for (const [name, entries] of Object.entries(os.networkInterfaces())) {
    for (const e of entries) {
      if (e.family !== 'IPv4' || e.internal || e.address.startsWith('169.254.')) continue;
      list.push({ name, address: e.address, virtual: virtual.test(name) });
    }
  }
  return list.sort((a, b) => a.virtual - b.virtual);
}

function qrMatrix(text) {
  const qr = new QRCode(-1, QRErrorCorrectLevel.M);
  qr.addData(text);
  qr.make();
  return qr.modules.map((row) => row.map((dark) => (dark ? '1' : '0')).join(''));
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

class TransferServer extends EventEmitter {
  constructor({ dataDir, defaultFolder, tempRoot = os.tmpdir(), firstPort = FIRST_PORT }) {
    super();
    this.dataDir = dataDir;
    this.stateFile = path.join(dataDir, 'estado.json');
    this.tempRoot = tempRoot;
    this.firstPort = firstPort;
    this.folder = defaultFolder;
    this.devices = new Map(); // id -> { id, name, hash, createdAt, lastSeen }
    this.files = new Map(); // arquivos do PC para os celulares
    this.uploads = new Map();
    this.received = [];
    this.adminKey = randomKey();
    this.signKey = randomKey();
    this.pinFailures = [];
    this.downloading = 0;
    this.lastActivity = Date.now();
    this.renewCode();
  }

  renewCode() {
    this.pin = newPin();
    this.pinTotalFailures = 0;
    this.pairKey = randomKey(16);
  }

  // ---------- ciclo de vida ----------

  async start() {
    await fsp.mkdir(this.dataDir, { recursive: true });
    try {
      const saved = JSON.parse(await fsp.readFile(this.stateFile, 'utf8'));
      if (saved.folder) this.folder = saved.folder;
      for (const d of saved.devices ?? []) this.devices.set(d.id, { ...d, lastSeen: 0 });
    } catch (err) {
      if (err.code !== 'ENOENT') process.stderr.write(`Estado ignorado: ${err.message}\n`);
    }
    await fsp.mkdir(this.folder, { recursive: true });
    await this.cleanLeftovers();
    // Nome imprevisível e acesso só do usuário atual: em alguns sistemas a pasta temporária é de todos.
    this.outDir = await fsp.mkdtemp(path.join(this.tempRoot, `transferir-arquivos-${process.pid}-`));

    this.http = http.createServer((req, res) => this.handle(req, res));
    this.http.maxConnections = 200;
    this.http.requestTimeout = 0; // envios grandes podem demorar
    this.http.timeout = 120 * 1000; // mas conexão parada é encerrada
    for (let i = 0; ; i++) {
      try {
        await new Promise((resolve, reject) => {
          this.http.once('error', reject);
          this.http.listen(this.firstPort + i, '0.0.0.0', () => { this.http.off('error', reject); resolve(); });
        });
        break;
      } catch (err) {
        if (!['EADDRINUSE', 'EACCES'].includes(err.code) || i + 1 >= PORT_TRIES) throw err;
      }
    }
    this.port = this.http.address().port;
    this.sweeper = setInterval(() => this.sweep(), 30 * 1000);
    this.sweeper.unref();
    return this;
  }

  // Síncrono de propósito: roda também na saída do processo.
  stop() {
    clearInterval(this.sweeper);
    this.http?.close();
    this.http?.closeAllConnections();
    for (const u of this.uploads.values()) if (!u.done) fs.rmSync(u.part, { force: true });
    if (this.outDir) fs.rmSync(this.outDir, { recursive: true, force: true });
  }

  // Remove sobras de execuções interrompidas (queda de energia, processo morto).
  async cleanLeftovers() {
    for (const entry of await fsp.readdir(this.tempRoot).catch(() => [])) {
      const pid = /^transferir-arquivos-(\d+)-\w{6}$/.exec(entry)?.[1];
      if (pid && !isAlive(Number(pid))) {
        await fsp.rm(path.join(this.tempRoot, entry), { recursive: true, force: true }).catch(() => {});
      }
    }
    for (const entry of await fsp.readdir(this.folder)) {
      if (!/^\.[0-9a-f-]{36}\.transferindo$/.test(entry)) continue;
      const file = path.join(this.folder, entry);
      const stat = await fsp.stat(file).catch(() => null);
      if (stat && Date.now() - stat.mtimeMs > 24 * 3600 * 1000) await fsp.rm(file, { force: true }).catch(() => {});
    }
  }

  sweep() {
    const now = Date.now();
    for (const u of this.uploads.values()) {
      if (u.req || now - u.touched < UPLOAD_IDLE_MS) continue;
      if (u.done) this.uploads.delete(u.id);
      else this.cancelUpload(u).catch(() => {});
    }
    this.emit('sweep', now - this.lastActivity);
  }

  async saveState() {
    const devices = [...this.devices.values()].map(({ lastSeen, ...d }) => d);
    const run = async () => {
      const tmp = `${this.stateFile}.tmp`;
      await fsp.writeFile(tmp, JSON.stringify({ folder: this.folder, devices }, null, 2));
      await fsp.rename(tmp, this.stateFile);
    };
    this.saving = (this.saving ?? Promise.resolve()).catch(() => {}).then(run);
    return this.saving;
  }

  // ---------- requisições ----------

  async handle(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    try {
      checkOrigin(req);
      const url = new URL(req.url, 'http://local');
      await this.route(req, res, url);
    } catch (err) {
      if (res.headersSent || res.destroyed) { res.destroy(); return; }
      const known = err instanceof HttpError;
      const full = err.code === 'ENOSPC';
      if (!known) process.stderr.write(`${err.stack}\n`);
      const status = known ? err.status : full ? 507 : 500;
      const message = known ? err.message : full ? 'Sem espaço em disco no computador.' : 'Erro interno no computador.';
      if (req.method !== 'GET') res.setHeader('Connection', 'close');
      this.json(res, status, { error: message, ...err.extra });
    }
  }

  json(res, status, body) {
    const data = Buffer.from(JSON.stringify(body));
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': data.length });
    res.end(data);
  }

  async readJson(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_JSON) throw new HttpError(413, 'Pedido grande demais.');
      chunks.push(chunk);
    }
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      if (body && typeof body === 'object') return body;
    } catch { /* cai no erro abaixo */ }
    throw new HttpError(400, 'JSON inválido.');
  }

  async route(req, res, url) {
    const { pathname } = url;
    const m = req.method;

    if (m === 'GET' && Object.hasOwn(STATIC, pathname)) return this.sendStatic(res, pathname);
    if (m === 'GET' && pathname === '/api/v1/info') {
      return this.json(res, 200, { app: 'transferir-arquivos', api: API_VERSION });
    }
    if (m === 'POST' && pathname === '/api/v1/pair') return this.pair(req, res);

    let match = /^\/api\/v1\/files\/([\w-]+)\/content$/.exec(pathname);
    if (match && (m === 'GET' || m === 'HEAD')) return this.download(req, res, url, match[1]);

    const who = this.authenticate(req);
    this.lastActivity = Date.now();

    if (pathname === '/api/v1/files' && m === 'GET') return this.json(res, 200, { files: this.listFiles(who) });
    if (pathname === '/api/v1/uploads' && m === 'POST') return this.createUpload(req, res, who);
    match = /^\/api\/v1\/uploads\/([\w-]+)$/.exec(pathname);
    if (match) {
      const upload = this.uploads.get(match[1]);
      if (!upload || upload.owner !== who.id) throw new HttpError(404, 'Envio não encontrado.');
      if (m === 'GET') return this.json(res, 200, this.uploadStatus(upload));
      if (m === 'PUT') return this.writeUpload(req, res, url, upload);
      if (m === 'DELETE') {
        if (!upload.done) await this.cancelUpload(upload);
        return this.json(res, 200, {});
      }
    }
    if (pathname === '/api/v1/session' && m === 'DELETE' && !who.admin) {
      await this.removeDevice(who.id);
      return this.json(res, 200, {});
    }
    if (pathname.startsWith('/admin/')) {
      if (!who.admin) throw new HttpError(403, 'Só o computador pode fazer isso.');
      return this.admin(req, res, url);
    }
    throw new HttpError(404, 'Não encontrado.');
  }

  async sendStatic(res, pathname) {
    const [file, type] = STATIC[pathname];
    const data = await fsp.readFile(path.join(__dirname, file));
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': data.length,
      'Content-Security-Policy': "default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    });
    res.end(data);
  }

  authenticate(req) {
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (token) {
      const ip = req.socket.remoteAddress ?? '';
      if (safeEqual(token, this.adminKey) && /^(::ffff:)?127\./.test(ip)) return { id: 'admin', admin: true };
      const hash = sha256(token);
      for (const device of this.devices.values()) {
        if (device.hash === hash) { device.lastSeen = Date.now(); return device; }
      }
    }
    throw new HttpError(401, 'Aparelho não conectado. Leia o QR Code de novo.');
  }

  async pair(req, res) {
    const body = await this.readJson(req);
    const code = cleanText(body.code, 100).replace(/\s/g, '');
    if (!safeEqual(code, this.pairKey)) {
      if (this.pinTotalFailures >= PIN_LOCK_FAILURES) {
        throw new HttpError(429, 'Código bloqueado por excesso de tentativas. Gere um novo no computador ou use o QR Code.');
      }
      const now = Date.now();
      this.pinFailures = this.pinFailures.filter((t) => now - t < PIN_WINDOW_MS);
      if (this.pinFailures.length >= PIN_MAX_FAILURES) {
        throw new HttpError(429, 'Muitas tentativas. Espere um minuto.');
      }
      if (!safeEqual(code, this.pin)) {
        this.pinFailures.push(now);
        this.pinTotalFailures++;
        throw new HttpError(403, 'Código incorreto ou vencido.');
      }
    }
    const token = randomKey(32);
    const device = {
      id: crypto.randomUUID(),
      name: cleanText(body.deviceName, 40) || 'Celular',
      hash: sha256(token),
      createdAt: Date.now(),
      lastSeen: Date.now(),
    };
    this.devices.set(device.id, device);
    await this.saveState();
    this.json(res, 201, { token, deviceId: device.id, name: os.hostname() });
  }

  async removeDevice(id) {
    if (!this.devices.delete(id)) return;
    for (const u of this.uploads.values()) if (u.owner === id && !u.done) await this.cancelUpload(u);
    await this.saveState();
  }

  // ---------- PC -> celular ----------

  // Oferece um arquivo no lugar onde ele está, sem copiar (usado pelo aplicativo).
  async shareFile(file) {
    const stat = await fsp.stat(file);
    if (!stat.isFile()) throw new Error('Só arquivos podem ser enviados. Compacte a pasta em ZIP.');
    for (const f of this.files.values()) if (f.path === file) this.files.delete(f.id);
    const id = crypto.randomUUID();
    this.files.set(id, { id, name: path.basename(file), size: stat.size, mtime: stat.mtimeMs, path: file, original: true, downloadedBy: new Set() });
  }

  isTransferring() {
    return this.downloading > 0 || [...this.uploads.values()].some((u) => u.req);
  }

  sign(fileId, deviceId) {
    return crypto.createHmac('sha256', this.signKey).update(`${fileId}:${deviceId}`).digest('base64url');
  }

  listFiles(who) {
    return [...this.files.values()].map((f) => ({
      id: f.id,
      name: f.name,
      size: f.size,
      inline: Object.hasOwn(INLINE_TYPES, this.extension(f.name)),
      ...(who.admin
        ? { downloadedBy: [...f.downloadedBy] }
        // Link assinado: o navegador baixa sem precisar mandar cabeçalho de autorização.
        : { url: `/api/v1/files/${f.id}/content?d=${who.id}&s=${this.sign(f.id, who.id)}` }),
    }));
  }

  extension(name) {
    return path.extname(name).slice(1).toLowerCase();
  }

  async download(req, res, url, id) {
    const device = this.devices.get(url.searchParams.get('d') ?? '');
    if (!device || !safeEqual(url.searchParams.get('s') ?? '', this.sign(id, device.id))) {
      throw new HttpError(401, 'Link inválido ou vencido.');
    }
    const file = this.files.get(id);
    if (!file) throw new HttpError(404, 'Este arquivo não está mais disponível.');
    this.lastActivity = Date.now();
    if (file.original) {
      const stat = await fsp.stat(file.path).catch(() => null);
      if (!stat?.isFile()) throw new HttpError(404, 'O arquivo foi movido ou apagado no computador.');
      if (stat.mtimeMs !== file.mtime || stat.size !== file.size) {
        file.size = stat.size;
        file.mtime = stat.mtimeMs;
      }
    }

    let start = 0;
    let end = file.size - 1;
    let status = 200;
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    if (range && (range[1] || range[2]) && file.size > 0) {
      if (range[1]) {
        start = Number(range[1]);
        if (range[2]) end = Math.min(end, Number(range[2]));
      } else {
        start = Math.max(0, file.size - Number(range[2]));
      }
      if (start > end) {
        res.setHeader('Content-Range', `bytes */${file.size}`);
        throw new HttpError(416, 'Trecho inválido.');
      }
      status = 206;
      res.setHeader('Content-Range', `bytes ${start}-${end}/${file.size}`);
    }

    const type = INLINE_TYPES[this.extension(file.name)];
    const inline = Boolean(type) && url.searchParams.get('inline') === '1';
    const ascii = file.name.replace(/[^\x20-\x7e]|["\\%]/g, '_');
    const encoded = encodeURIComponent(file.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    res.writeHead(status, {
      'Content-Type': type ?? 'application/octet-stream',
      'Content-Length': end - start + 1,
      'Accept-Ranges': 'bytes',
      ETag: `"${file.id}-${file.mtime ?? 0}"`,
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encoded}`,
    });
    if (req.method === 'HEAD' || file.size === 0) { res.end(); return; }
    const stream = fs.createReadStream(file.path, { start, end, highWaterMark: 256 * 1024 });
    stream.on('data', () => { this.lastActivity = Date.now(); });
    stream.on('error', () => res.destroy());
    this.downloading++;
    res.on('close', () => {
      this.downloading--;
      stream.destroy();
      if (res.writableFinished && !inline && end === file.size - 1) file.downloadedBy.add(device.name);
    });
    stream.pipe(res);
  }

  // ---------- envios (celular -> PC e painel -> lista de arquivos) ----------

  uploadStatus(u) {
    return { id: u.id, offset: u.offset, size: u.size, done: u.done, name: u.name };
  }

  async createUpload(req, res, who) {
    const body = await this.readJson(req);
    const size = body.size;
    if (!Number.isSafeInteger(size) || size < 0) throw new HttpError(400, 'Tamanho inválido.');
    if (typeof body.name !== 'string') throw new HttpError(400, 'Nome inválido.');
    const pending = [...this.uploads.values()].filter((u) => u.owner === who.id && !u.done).length;
    if (pending >= MAX_PENDING_UPLOADS) throw new HttpError(429, 'Muitos envios ao mesmo tempo.');

    const folder = who.admin ? this.outDir : this.folder;
    await fsp.mkdir(folder, { recursive: true });
    const disk = await fsp.statfs(folder);
    if (disk.bavail * disk.bsize < size) throw new HttpError(507, 'Sem espaço em disco no computador.');

    const id = crypto.randomUUID();
    const upload = {
      id, size, folder,
      name: safeFileName(body.name),
      owner: who.id,
      from: who.admin ? 'PC' : who.name,
      offset: 0,
      done: false,
      part: path.join(folder, `.${id}${PART_SUFFIX}`),
      touched: Date.now(),
    };
    await (await fsp.open(upload.part, 'wx')).close();
    this.uploads.set(id, upload);
    if (size === 0) await this.finishUpload(upload);
    this.json(res, 201, this.uploadStatus(upload));
  }

  async writeUpload(req, res, url, u) {
    // Uma conexão antiga que caiu sem avisar não pode travar a retomada.
    while (u.req) {
      u.req.destroy();
      await u.writing;
    }
    if (u.cancelled) throw new HttpError(404, 'Envio cancelado.');
    const offset = Number(url.searchParams.get('offset') ?? NaN);
    if (u.done || offset !== u.offset) throw new HttpError(409, 'Posição incorreta.', this.uploadStatus(u));

    let release;
    u.writing = new Promise((resolve) => { release = resolve; });
    u.req = req;
    try {
      const handle = await fsp.open(u.part, 'r+');
      try {
        // Sem destruir a conexão no erro, para o celular receber o motivo (disco cheio, por exemplo).
        for await (const chunk of req.iterator({ destroyOnReturn: false })) {
          if (u.offset + chunk.length > u.size) throw new HttpError(413, 'Foram enviados mais dados que o informado.');
          let written = 0;
          while (written < chunk.length) {
            const { bytesWritten } = await handle.write(chunk, written, chunk.length - written, u.offset);
            written += bytesWritten;
            u.offset += bytesWritten;
          }
          u.touched = this.lastActivity = Date.now();
        }
      } finally {
        await handle.close();
      }
      if (u.offset === u.size && !u.cancelled) await this.finishUpload(u);
    } catch (err) {
      if (req.destroyed && !(err instanceof HttpError) && err.code !== 'ENOSPC') { res.destroy(); return; }
      throw err;
    } finally {
      u.req = null;
      release();
    }
    if (u.cancelled) throw new HttpError(404, 'Envio cancelado.');
    this.json(res, 200, this.uploadStatus(u));
  }

  async finishUpload(u) {
    if (u.owner === 'admin') {
      // O arquivo temporário vira o próprio arquivo oferecido aos celulares.
      this.files.set(u.id, { id: u.id, name: u.name, size: u.size, path: u.part, downloadedBy: new Set() });
    } else {
      const name = await reserveName(u.folder, u.name);
      await fsp.rename(u.part, path.join(u.folder, name));
      u.name = name;
      this.received.unshift({ id: u.id, name, size: u.size, from: u.from, at: Date.now() });
      this.received.length = Math.min(this.received.length, 100);
    }
    u.done = true;
    u.touched = Date.now();
  }

  async cancelUpload(u) {
    u.cancelled = true;
    u.req?.destroy();
    await u.writing;
    this.uploads.delete(u.id);
    if (!u.done) await fsp.rm(u.part, { force: true });
  }

  // ---------- painel da extensão ----------

  async admin(req, res, url) {
    const action = `${req.method} ${url.pathname}`;
    if (action === 'GET /admin/state') return this.json(res, 200, this.state(url.searchParams.get('ip')));
    if (action === 'POST /admin/new-code') {
      this.renewCode();
      return this.json(res, 200, {});
    }
    if (action === 'POST /admin/open-folder') {
      await fsp.mkdir(this.folder, { recursive: true });
      const opener = { win32: 'explorer.exe', darwin: 'open' }[process.platform] ?? 'xdg-open';
      spawn(opener, [this.folder], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
      return this.json(res, 200, {});
    }
    if (action === 'POST /admin/folder') {
      const folder = cleanText((await this.readJson(req)).folder, 1000).replace(/^"|"$/g, '');
      if (!path.isAbsolute(folder)) throw new HttpError(400, 'Informe o caminho completo da pasta.');
      const stat = await fsp.stat(folder).catch(() => null);
      if (!stat?.isDirectory()) throw new HttpError(400, 'Essa pasta não existe.');
      this.folder = path.normalize(folder);
      await this.saveState();
      return this.json(res, 200, {});
    }
    const match = /^\/admin\/(files|devices)\/([\w-]+)$/.exec(url.pathname);
    if (match && req.method === 'DELETE') {
      if (match[1] === 'devices') {
        await this.removeDevice(match[2]);
      } else {
        const file = this.files.get(match[2]);
        this.files.delete(match[2]);
        // Só a cópia temporária é apagada; o arquivo original da pessoa nunca.
        if (file && !file.original) await fsp.rm(file.path, { force: true, maxRetries: 3 }).catch(() => {}); // sobra é apagada ao desligar
      }
      return this.json(res, 200, {});
    }
    throw new HttpError(404, 'Não encontrado.');
  }

  state(preferredIp) {
    const addresses = localAddresses();
    const chosen = addresses.find((a) => a.address === preferredIp) ?? addresses[0];
    const base = chosen && `http://${chosen.address}:${this.port}`;
    return {
      name: os.hostname(),
      addresses,
      address: chosen?.address ?? null,
      url: base ?? null,
      qr: base ? qrMatrix(`${base}/#c=${this.pairKey}`) : null,
      pin: this.pinTotalFailures < PIN_LOCK_FAILURES ? this.pin : null,
      folder: this.folder,
      files: this.listFiles({ admin: true }),
      receiving: [...this.uploads.values()]
        .filter((u) => !u.done && u.owner !== 'admin')
        .map((u) => ({ id: u.id, name: u.name, size: u.size, offset: u.offset, from: u.from })),
      received: this.received,
      devices: [...this.devices.values()].map((d) => ({
        id: d.id, name: d.name, online: Date.now() - d.lastSeen < ONLINE_MS,
      })),
    };
  }
}

module.exports = { TransferServer, safeFileName };
