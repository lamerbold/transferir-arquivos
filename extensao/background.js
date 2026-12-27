'use strict';
// Mantém o servidor ligado enquanto a conexão com o programa local estiver aberta.
const HOST = 'com.transferir_arquivos.servidor';
let port = null;
let starting = null;
let server = { on: false };

function setServer(state) {
  server = state;
  chrome.action.setBadgeText({ text: state.on ? 'ON' : '' });
  chrome.action.setBadgeBackgroundColor({ color: '#0b6bcb' });
  chrome.runtime.sendMessage({ type: 'changed', server }).catch(() => {}); // painel fechado
}

function start() {
  if (server.on) return Promise.resolve(server);
  starting ??= new Promise((resolve) => {
    const current = chrome.runtime.connectNative(HOST);
    port = current;
    let failure;
    const finish = (state) => {
      if (port !== current) return resolve(server);
      if (!state.on) port = null;
      setServer(state);
      resolve(state);
    };
    current.onMessage.addListener((msg) => {
      if (msg.type === 'ready') finish({ on: true, port: msg.port, adminKey: msg.adminKey });
      if (msg.type === 'error') failure = msg.message;
      if (msg.type === 'idle') failure = 'Desligado depois de 30 minutos sem uso.';
    });
    current.onDisconnect.addListener(() => {
      const reason = chrome.runtime.lastError?.message ?? '';
      const missing = /not found|forbidden/i.test(reason);
      finish({ on: false, missing, message: failure ?? (missing ? '' : `O servidor parou. ${reason}`) });
    });
  }).finally(() => { starting = null; });
  return starting;
}

function stop() {
  const old = port;
  port = null;
  old?.disconnect();
  setServer({ on: false });
  return server;
}

chrome.action.onClicked.addListener(async () => {
  const url = chrome.runtime.getURL('panel.html');
  const [context] = await chrome.runtime.getContexts({ contextTypes: ['TAB'], documentUrls: [url] });
  if (context) {
    await chrome.tabs.update(context.tabId, { active: true });
    await chrome.windows.update(context.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url });
  }
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.type === 'start') { start().then(reply); return true; }
  if (msg.type === 'stop') reply(stop());
  return false;
});
chrome.action.setBadgeText({ text: '' });
