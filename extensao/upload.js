'use strict';
// Envio em partes com retomada. Usado pelo painel da extensão e pela página do celular.

const UPLOAD_CHUNK = 16 * 1024 * 1024;
const UPLOAD_MAX_FAILURES = 8;

class ApiError extends Error {
  constructor(status, body) {
    super(body?.error || 'Sem conexão com o computador.');
    this.status = status; // 0 = falha de rede
    this.body = body;
  }
}

async function api(base, token, method, path, body) {
  let res;
  try {
    res = await fetch(base + path, {
      method,
      headers: {
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(body && { 'Content-Type': 'application/json' }),
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout?.(15000),
    });
  } catch {
    throw new ApiError(0);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

// XMLHttpRequest porque fetch não informa o progresso do envio.
function putChunk(url, token, blob, onProgress, signal) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    xhr.open('PUT', url);
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onload = () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* resposta sem JSON */ }
      if (xhr.status === 200 && data) resolve(data);
      else reject(new ApiError(xhr.status, data));
    };
    xhr.onerror = () => reject(new ApiError(0));
    xhr.onabort = () => reject(new DOMException('Cancelado', 'AbortError'));
    xhr.onloadend = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort);
    xhr.send(blob);
  });
}

async function uploadFile({ base, token, file, onProgress, signal }) {
  let failures = 0;
  // Repete em falha de rede; erro de verdade (disco cheio, desconectado) sobe na hora.
  const retry = async (fn) => {
    for (;;) {
      if (signal.aborted) throw new DOMException('Cancelado', 'AbortError');
      try {
        return await fn();
      } catch (err) {
        if (!(err instanceof ApiError) || err.status !== 0 || ++failures > UPLOAD_MAX_FAILURES) throw err;
        await new Promise((r) => setTimeout(r, Math.min(1000 * 2 ** (failures - 1), 10000)));
      }
    }
  };

  let status = await retry(() => api(base, token, 'POST', '/api/v1/uploads', { name: file.name, size: file.size }));
  const path = `/api/v1/uploads/${status.id}`;
  try {
    while (!status.done) {
      const { offset } = status;
      const blob = file.slice(offset, offset + UPLOAD_CHUNK);
      try {
        if (signal.aborted) throw new DOMException('Cancelado', 'AbortError');
        status = await putChunk(`${base}${path}?offset=${offset}`, token, blob, (n) => onProgress(Math.min(offset + n, file.size)), signal);
        failures = 0;
      } catch (err) {
        if (!(err instanceof ApiError) || (err.status !== 0 && err.status !== 409)) throw err;
        if (++failures > UPLOAD_MAX_FAILURES) throw err;
        await new Promise((r) => setTimeout(r, 1000));
        status = await retry(() => api(base, token, 'GET', path));
      }
      onProgress(status.offset);
    }
    return status;
  } catch (err) {
    api(base, token, 'DELETE', path).catch(() => {});
    throw err;
  }
}

function formatSize(bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (bytes >= 1024 && i < units.length - 1) { bytes /= 1024; i++; }
  return `${bytes.toLocaleString('pt-BR', { maximumFractionDigits: i > 1 ? 1 : 0 })} ${units[i]}`;
}

function element(tag, props = {}, ...children) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children);
  return el;
}

// Fila de envios com uma linha de progresso para cada arquivo.
class UploadQueue {
  constructor(list, connection, onDone) {
    this.list = list;
    this.connection = connection; // () => ({ base, token })
    this.onDone = onDone;
    this.queue = [];
    this.running = false;
  }

  add(files) {
    for (const file of files) {
      const controller = new AbortController();
      const bar = element('progress', { max: file.size || 1, value: 0 });
      const info = element('small', { textContent: `Na fila · ${formatSize(file.size)}` });
      const button = element('button', { type: 'button', className: 'quiet', textContent: 'Cancelar' });
      const row = element('li', {}, element('div', { className: 'grow' }, element('span', { className: 'name', textContent: file.name }), info, bar), button);
      button.onclick = () => { controller.abort(); row.remove(); };
      this.list.append(row);
      this.queue.push({ file, controller, bar, info, button, row });
    }
    this.run();
  }

  async run() {
    if (this.running) return;
    this.running = true;
    for (let item; (item = this.queue.shift());) {
      const { file, controller, bar, info, button, row } = item;
      if (controller.signal.aborted) continue;
      try {
        await uploadFile({
          ...this.connection(), file, signal: controller.signal,
          onProgress: (n) => {
            bar.value = n;
            info.textContent = `${formatSize(n)} de ${formatSize(file.size)}`;
          },
        });
        bar.remove();
        info.textContent = `Enviado · ${formatSize(file.size)}`;
        button.textContent = 'Limpar';
        this.onDone?.(row);
      } catch (err) {
        if (err.name === 'AbortError') continue;
        bar.remove();
        info.textContent = err.message;
        info.className = 'error';
        button.textContent = 'Tentar de novo';
        button.onclick = () => { row.remove(); this.add([file]); };
      }
    }
    this.running = false;
  }
}
