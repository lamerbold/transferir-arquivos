'use strict';
const $ = (id) => document.getElementById(id);
const TOKEN_KEY = 'token';
let token = localStorage.getItem(TOKEN_KEY);
let shown = '';
let timer;

const queue = new UploadQueue($('uploads'), () => ({ base: '', token }));

function deviceName() {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/Android/.test(ua)) {
    const model = /Android [^;)]+; ([^;)]+?)(?: Build[^;)]*)?[;)]/.exec(ua)?.[1];
    return model && model.length > 1 ? `Android (${model})` : 'Android'; // o Chrome informa só "K"
  }
  return 'Navegador';
}

function setStatus(text, className = 'muted') {
  if ($('status').textContent !== text) $('status').textContent = text;
  $('status').className = className;
}

function showPairing(message = '') {
  clearTimeout(timer);
  token = null;
  localStorage.removeItem(TOKEN_KEY);
  $('connected').hidden = true;
  $('pairForm').hidden = false;
  $('pairError').textContent = message;
  setStatus('Não conectado');
}

async function pair(code) {
  const data = await api('', null, 'POST', '/api/v1/pair', { code, deviceName: deviceName() });
  token = data.token;
  localStorage.setItem(TOKEN_KEY, token);
  $('pairForm').hidden = true;
  await refresh();
}

function renderFiles(files) {
  const key = JSON.stringify(files);
  if (key === shown) return; // não recria os botões enquanto a pessoa toca neles
  shown = key;
  $('files').replaceChildren(...files.map((f) => {
    const row = element('li', {}, element('div', { className: 'grow' },
      element('span', { className: 'name', textContent: f.name }), element('small', { textContent: formatSize(f.size) })));
    if (f.inline) row.append(element('a', { className: 'button quiet', href: `${f.url}&inline=1`, target: '_blank', rel: 'noopener', textContent: 'Abrir' }));
    row.append(element('a', { className: 'button', href: f.url, download: f.name, textContent: 'Baixar' }));
    return row;
  }));
  $('noFiles').hidden = files.length > 0;
  $('saveTip').hidden = !files.some((f) => f.inline);
}

async function refresh() {
  clearTimeout(timer);
  const used = token;
  if (!used) return;
  try {
    const { files } = await api('', used, 'GET', '/api/v1/files');
    if (used !== token) return;
    $('connected').hidden = false;
    setStatus('Conectado ao computador', 'ok');
    renderFiles(files);
  } catch (err) {
    if (used !== token) return;
    if (err.status === 401) return showPairing('Este aparelho foi desconectado. Conecte de novo.');
    setStatus('Sem conexão com o computador. Confira se o painel está ligado e se os dois estão na mesma rede.', 'error');
  }
  timer = setTimeout(refresh, 3000);
}

$('pick').onclick = () => $('fileInput').click();
$('fileInput').onchange = (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  $('keepOpen').hidden = false;
  queue.add(files);
};
$('pairForm').onsubmit = async (e) => {
  e.preventDefault();
  $('pairError').textContent = '';
  try { await pair($('pin').value); } catch (err) { $('pairError').textContent = err.message; }
};
$('leave').onclick = async () => {
  await api('', token, 'DELETE', '/api/v1/session').catch(() => {});
  showPairing();
};
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });

async function connect() {
  const code = new URLSearchParams(location.hash.slice(1)).get('c');
  if (code) history.replaceState(null, '', '/'); // tira o código do endereço e do histórico
  if (token) {
    try {
      await api('', token, 'GET', '/api/v1/files');
      return refresh();
    } catch (err) {
      if (err.status !== 401) return refresh();
      token = null;
    }
  }
  if (!code) return showPairing();
  try { await pair(code); } catch (err) { showPairing(err.message); }
}
window.addEventListener('hashchange', () => { if (location.hash) connect(); });
connect();
