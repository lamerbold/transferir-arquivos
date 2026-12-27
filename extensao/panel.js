'use strict';
const $ = (id) => document.getElementById(id);
let server = { on: false };
let ip = localStorage.getItem('ip') ?? '';
let timer;
const rendered = {};

const base = () => `http://127.0.0.1:${server.port}`;
const desktop = window.desktopApp; // existe só no aplicativo; na extensão é indefinido
const call = async (method, path, body) => {
  if (!desktop) return api(base(), server.adminKey, method, path, body);
  const res = await desktop.call(method, path, body);
  if (res.status < 200 || res.status > 299) throw new ApiError(res.status, res.body);
  return res.body;
};
const control = (type) => (desktop ? desktop[type]() : chrome.runtime.sendMessage({ type }));
const queue = new UploadQueue($('uploads'), () => ({ base: base(), token: server.adminKey }), (row) => { row.remove(); refresh(); });

function setServer(state) {
  server = state;
  $('app').hidden = !state.on;
  $('setup').hidden = !state.missing;
  $('error').textContent = state.message ?? '';
  $('status').textContent = !state.on ? 'Desligado'
    : desktop ? 'Ligado. Desliga ao fechar esta janela.' : 'Ligado. Continua ligado se você fechar esta aba.';
  $('toggle').textContent = state.on ? 'Desligar' : 'Ligar';
  $('toggle').className = state.on ? 'quiet' : '';
  $('toggle').disabled = false;
  if (state.on) refresh();
  else clearTimeout(timer);
}

async function turnOn() {
  $('toggle').disabled = true;
  $('status').textContent = 'Ligando…';
  setServer(await control('start'));
}

function drawQr(rows) {
  const scale = 8;
  const quiet = 4;
  const canvas = $('qr');
  canvas.width = canvas.height = (rows.length + quiet * 2) * scale;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000';
  rows.forEach((row, y) => [...row].forEach((bit, x) => {
    if (bit === '1') ctx.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale);
  }));
}

// Só redesenha o que mudou, para não perder foco nem cliques.
function update(key, value, render) {
  const text = JSON.stringify(value);
  if (rendered[key] === text) return;
  rendered[key] = text;
  render(value);
}

function item(name, detail, ...extra) {
  return element('li', {}, element('div', { className: 'grow' },
    element('span', { className: 'name', textContent: name }), element('small', { textContent: detail })), ...extra);
}

function actionButton(text, label, method, path) {
  const button = element('button', { type: 'button', className: 'quiet', textContent: text, ariaLabel: label });
  button.onclick = () => run(() => call(method, path));
  return button;
}

async function run(fn) {
  try { await fn(); $('error').textContent = ''; } catch (err) { $('error').textContent = err.message; }
  refresh();
}

function render(s) {
  $('noNetwork').hidden = Boolean(s.url);
  $('network').hidden = !s.url;
  if (s.url) {
    update('qr', s.qr, drawQr);
    $('url').textContent = s.url;
    $('pin').textContent = s.pin ?? 'Bloqueado';
    $('pinLocked').hidden = Boolean(s.pin);
  }
  update('ip', [s.addresses, s.address], () => {
    $('ip').replaceChildren(...s.addresses.map((a) => element('option', { value: a.address, textContent: `${a.address} (${a.name})` })));
    $('ip').value = s.address ?? '';
    $('ipLabel').hidden = s.addresses.length < 2;
  });
  update('devices', s.devices, (list) => {
    $('noDevices').hidden = list.length > 0;
    $('devices').replaceChildren(...list.map((d) => item(d.name, d.online ? 'Conectado agora' : 'Fora do ar',
      actionButton('Remover', `Remover ${d.name}`, 'DELETE', `/admin/devices/${d.id}`))));
  });
  update('files', s.files, (list) => {
    $('files').replaceChildren(...list.map((f) => item(f.name,
      `${formatSize(f.size)} · ${f.downloadedBy.length ? `Baixado por ${f.downloadedBy.join(', ')}` : 'Disponível para baixar'}`,
      actionButton('Remover', `Remover ${f.name}`, 'DELETE', `/admin/files/${f.id}`))));
  });
  update('received', [s.receiving, s.received], ([receiving, received]) => {
    $('noReceived').hidden = receiving.length + received.length > 0;
    $('received').replaceChildren(
      ...receiving.map((u) => {
        const row = item(u.name, `${u.from} · ${formatSize(u.offset)} de ${formatSize(u.size)}`);
        row.firstChild.append(element('progress', { max: u.size || 1, value: u.offset }));
        return row;
      }),
      ...received.map((r) => item(r.name,
        `${r.from} · ${formatSize(r.size)} · ${new Date(r.at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`)),
    );
  });
  update('folder', s.folder, () => { $('folder').value = s.folder; });
}

async function refresh() {
  clearTimeout(timer);
  if (!server.on) return;
  const current = server;
  try {
    const state = await call('GET', `/admin/state?ip=${encodeURIComponent(ip)}`);
    if (current !== server) return;
    render(state);
  } catch (err) {
    if (current !== server) return;
    $('error').textContent = err.message;
  }
  clearTimeout(timer);
  timer = setTimeout(refresh, 1000);
}

$('toggle').onclick = async () => {
  if (!server.on) return turnOn();
  setServer(await control('stop'));
};
$('newCode').onclick = () => run(() => call('POST', '/admin/new-code'));
$('openFolder').onclick = () => run(() => call('POST', '/admin/open-folder'));
$('ip').onchange = () => { ip = $('ip').value; localStorage.setItem('ip', ip); refresh(); };
$('folderForm').onsubmit = async (e) => {
  e.preventDefault();
  const msg = $('folderMsg');
  try {
    if (desktop) {
      const res = await desktop.chooseFolder();
      if (!res) return;
      if (res.status !== 200) throw new ApiError(res.status, res.body);
    } else {
      await call('POST', '/admin/folder', { folder: $('folder').value });
    }
    msg.className = 'ok';
    msg.textContent = 'Pasta alterada.';
  } catch (err) {
    msg.className = 'error';
    msg.textContent = err.message;
  }
};

async function addFiles(files) {
  if (!desktop) { queue.add(files); return; }
  const errors = await desktop.share(files);
  $('error').textContent = errors.join(' ');
  refresh();
}

$('drop').onclick = () => $('fileInput').click();
$('fileInput').onchange = (e) => { addFiles([...e.target.files]); e.target.value = ''; };
// Aceita soltar em qualquer lugar da página; sem isso o navegador abriria o arquivo.
document.addEventListener('dragover', (e) => { e.preventDefault(); $('drop').classList.add('over'); });
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('drop').classList.remove('over'); });
document.addEventListener('drop', (e) => {
  e.preventDefault();
  $('drop').classList.remove('over');
  if (!server.on) return;
  const files = [];
  let folders = false;
  for (const entry of e.dataTransfer.items) {
    if (entry.kind !== 'file') continue;
    if (entry.webkitGetAsEntry()?.isDirectory) folders = true;
    else files.push(entry.getAsFile());
  }
  addFiles(files).then(() => {
    if (folders) $('error').textContent = 'Pastas não são aceitas. Compacte em ZIP antes de enviar.';
  });
});

if (desktop) $('folder').readOnly = true; // a pasta é escolhida na janela do sistema
else chrome.runtime.onMessage.addListener((msg) => { if (msg.type === 'changed') setServer(msg.server); });
turnOn();
