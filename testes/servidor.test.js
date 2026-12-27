'use strict';
// node --test testes/servidor.test.js
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { TransferServer, safeFileName } = require('../servidor/server');

let root, server, base, phone;

const call = (token, method, url, body, headers = {}) => fetch(base + url, {
  method,
  headers: { ...(token && { Authorization: `Bearer ${token}` }), ...headers },
  body: body === undefined || Buffer.isBuffer(body) ? body : JSON.stringify(body),
});
const pair = async (code, name = 'iPhone') => call(null, 'POST', '/api/v1/pair', { code, deviceName: name });
const create = async (token, name, size) => (await call(token, 'POST', '/api/v1/uploads', { name, size })).json();

async function share(name, data) {
  const u = await create(server.adminKey, name, data.length);
  if (data.length) assert.equal((await call(server.adminKey, 'PUT', `/api/v1/uploads/${u.id}?offset=0`, data)).status, 200);
  return (await (await call(phone, 'GET', '/api/v1/files')).json()).files.find((f) => f.id === u.id);
}

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'transferir-teste-'));
  const tempRoot = path.join(root, 'temp');
  fs.mkdirSync(tempRoot);
  server = await new TransferServer({
    dataDir: path.join(root, 'dados'), defaultFolder: path.join(root, 'recebidos'), tempRoot, firstPort: 18730,
  }).start();
  base = `http://127.0.0.1:${server.port}`;
  phone = (await (await pair(server.pin)).json()).token;
});

after(() => {
  server.stop();
  assert.equal(fs.existsSync(server.outDir), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('sem conexão autorizada nada é acessível', async () => {
  for (const [m, u] of [['GET', '/api/v1/files'], ['POST', '/api/v1/uploads'], ['GET', '/admin/state']]) {
    assert.equal((await call(null, m, u)).status, 401);
    assert.equal((await call('errado', m, u)).status, 401);
  }
  assert.equal((await call(phone, 'GET', '/admin/state')).status, 403);
  assert.equal((await call(null, 'GET', '/../server.js')).status, 401);
});

test('outros sites não conseguem usar o servidor', async () => {
  const status = (headers) => new Promise((resolve, reject) => {
    http.get(`${base}/api/v1/info`, { headers }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  assert.equal(await status({}), 200);
  assert.equal(await status({ Origin: base }), 200);
  assert.equal(await status({ Origin: 'https://site.example' }), 403);
  assert.equal(await status({ Origin: 'null' }), 403);
  assert.equal(await status({ Host: 'site.example' }), 403);
});

test('o token do celular é guardado só como hash', () => {
  assert.ok(!fs.readFileSync(server.stateFile, 'utf8').includes(phone));
});

test('celular envia em partes e o conteúdo chega igual', async () => {
  const data = crypto.randomBytes(3_000_000);
  const u = await create(phone, 'foto ção.jpg', data.length);
  await call(phone, 'PUT', `/api/v1/uploads/${u.id}?offset=0`, data.subarray(0, 1_000_000));
  const wrong = await call(phone, 'PUT', `/api/v1/uploads/${u.id}?offset=5`, data.subarray(5, 10));
  assert.equal(wrong.status, 409);
  assert.equal((await wrong.json()).offset, 1_000_000);
  const end = await (await call(phone, 'PUT', `/api/v1/uploads/${u.id}?offset=1000000`, data.subarray(1_000_000))).json();
  assert.equal(end.done, true);
  assert.deepEqual(fs.readFileSync(path.join(root, 'recebidos', 'foto ção.jpg')), data);
});

test('envio interrompido no meio continua de onde parou', async () => {
  const data = crypto.randomBytes(2_000_000);
  const u = await create(phone, 'video.mov', data.length);
  await new Promise((resolve) => {
    const req = http.request(`${base}/api/v1/uploads/${u.id}?offset=0`, {
      method: 'PUT', headers: { Authorization: `Bearer ${phone}`, 'Content-Length': data.length },
    });
    req.on('error', resolve);
    req.write(data.subarray(0, 700_000), () => setTimeout(() => req.destroy(new Error('caiu')), 100));
  });
  await new Promise((r) => setTimeout(r, 100));
  const { offset, done } = await (await call(phone, 'GET', `/api/v1/uploads/${u.id}`)).json();
  assert.ok(offset > 0 && offset <= 700_000 && !done, `offset ${offset}`);
  const end = await (await call(phone, 'PUT', `/api/v1/uploads/${u.id}?offset=${offset}`, data.subarray(offset))).json();
  assert.equal(end.done, true);
  assert.deepEqual(fs.readFileSync(path.join(root, 'recebidos', 'video.mov')), data);
});

test('nome repetido não sobrescreve e arquivo vazio funciona', async () => {
  for (const text of ['um', 'dois']) {
    const u = await create(phone, 'nota.txt', text.length);
    await call(phone, 'PUT', `/api/v1/uploads/${u.id}?offset=0`, Buffer.from(text));
  }
  assert.equal(fs.readFileSync(path.join(root, 'recebidos', 'nota.txt'), 'utf8'), 'um');
  assert.equal(fs.readFileSync(path.join(root, 'recebidos', 'nota (1).txt'), 'utf8'), 'dois');
  assert.equal((await create(phone, 'vazio.txt', 0)).done, true);
});

test('nomes perigosos ficam dentro da pasta', () => {
  assert.equal(safeFileName('..\\..\\Windows\\a.exe'), 'a.exe');
  assert.equal(safeFileName('../../x.txt'), 'x.txt');
  assert.equal(safeFileName('a.txt:oculto'), 'a.txt_oculto');
  assert.equal(safeFileName('CON.txt'), '_CON.txt');
  assert.equal(safeFileName('..'), 'arquivo');
  assert.equal(safeFileName('fim. . '), 'fim');
  assert.ok(safeFileName(`${'a'.repeat(500)}.jpg`).endsWith('.jpg'));
});

test('recusa dados a mais, cancela e isola envios entre aparelhos', async () => {
  const u = await create(phone, 'curto.bin', 3);
  assert.equal((await call(phone, 'PUT', `/api/v1/uploads/${u.id}?offset=0`, Buffer.alloc(10))).status, 413);
  assert.equal((await call(server.adminKey, 'GET', `/api/v1/uploads/${u.id}`)).status, 404);
  assert.equal((await call(phone, 'DELETE', `/api/v1/uploads/${u.id}`)).status, 200);
  assert.deepEqual(fs.readdirSync(path.join(root, 'recebidos')).filter((n) => n.endsWith('.transferindo')), []);
  assert.equal((await call(phone, 'POST', '/api/v1/uploads', { name: 'x', size: 1e15 })).status, 507);
  assert.equal((await call(phone, 'POST', '/api/v1/uploads', { name: 'x', size: -1 })).status, 400);
});

test('celular baixa inteiro, por trecho e só abre tipos seguros', async () => {
  const data = crypto.randomBytes(1_500_000);
  const f = await share('relatório "final".pdf', data);
  const full = await fetch(base + f.url);
  assert.match(full.headers.get('content-disposition'), /^attachment; .*filename\*=UTF-8''relat%C3%B3rio/);
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), data);
  const part = await fetch(base + f.url, { headers: { Range: 'bytes=100-199' } });
  assert.equal(part.status, 206);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), data.subarray(100, 200));
  const tail = await fetch(base + f.url, { headers: { Range: 'bytes=-50' } });
  assert.deepEqual(Buffer.from(await tail.arrayBuffer()), data.subarray(-50));
  assert.equal((await fetch(base + f.url, { headers: { Range: 'bytes=9999999-' } })).status, 416);

  const html = await share('pagina.html', Buffer.from('<script>1</script>'));
  const res = await fetch(`${base}${html.url}&inline=1`);
  assert.match(res.headers.get('content-disposition'), /^attachment/);
  assert.equal(res.headers.get('content-type'), 'application/octet-stream');

  assert.equal((await fetch(base + f.url.replace(/s=.*/, 's=abc'))).status, 401);
  const state = await (await call(server.adminKey, 'GET', '/admin/state')).json();
  assert.deepEqual(state.files.find((x) => x.id === f.id).downloadedBy, ['iPhone']);
  assert.equal((await call(server.adminKey, 'DELETE', `/admin/files/${f.id}`)).status, 200);
  assert.equal((await fetch(base + f.url)).status, 404);
});

test('arquivo oferecido sem cópia nunca é apagado do PC', async () => {
  const file = path.join(root, 'original.txt');
  fs.writeFileSync(file, 'original');
  await server.shareFile(file);
  const list = async () => (await (await call(phone, 'GET', '/api/v1/files')).json()).files.find((f) => f.name === 'original.txt');
  const f = await list();
  assert.equal(await (await fetch(base + f.url)).text(), 'original');
  fs.writeFileSync(file, 'mudou de tamanho');
  assert.equal(await (await fetch(base + f.url)).text(), 'mudou de tamanho');
  await call(server.adminKey, 'DELETE', `/admin/files/${f.id}`);
  assert.equal(await list(), undefined);
  assert.ok(fs.existsSync(file));
  await assert.rejects(server.shareFile(root));
});

test('remover o aparelho invalida token e links', async () => {
  const other = await (await pair(server.pairKey, 'Android')).json();
  await share('a.txt', Buffer.from('a'));
  const { files } = await (await call(other.token, 'GET', '/api/v1/files')).json();
  assert.equal((await fetch(base + files[0].url)).status, 200);
  await call(server.adminKey, 'DELETE', `/admin/devices/${other.deviceId}`);
  assert.equal((await call(other.token, 'GET', '/api/v1/files')).status, 401);
  assert.equal((await fetch(base + files[0].url)).status, 401);
});

test('tentativas de adivinhar o código são limitadas', async () => {
  const wrong = server.pin === '000000' ? '111111' : '000000';
  for (let i = 0; i < 10; i++) assert.equal((await pair(wrong)).status, 403);
  assert.equal((await pair(wrong)).status, 429);
  assert.equal((await pair(server.pin)).status, 429);
  assert.equal((await pair(server.pairKey)).status, 201); // o QR Code continua funcionando

  for (let i = 0; i < 20; i++) { server.pinFailures = []; await pair(wrong); }
  server.pinFailures = [];
  assert.equal((await pair(server.pin)).status, 429); // bloqueado mesmo depois de esperar
  assert.equal(server.state().pin, null);
  server.renewCode();
  assert.equal((await pair(server.pin)).status, 201);
});
