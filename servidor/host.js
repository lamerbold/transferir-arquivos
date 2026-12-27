'use strict';
// Iniciado pelo navegador (Native Messaging). Vive enquanto a extensão mantiver a conexão aberta.
// A saída padrão é o canal com o navegador: nada além de mensagens pode ser escrito nela.
const path = require('node:path');
const { TransferServer } = require('./server');
const { dataDir, downloadsDir } = require('./paths');

const IDLE_EXIT_MS = 30 * 60 * 1000;

function send(message) {
  const body = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  return new Promise((resolve) => process.stdout.write(Buffer.concat([header, body]), resolve));
}

const server = new TransferServer({
  dataDir: process.env.TRANSFERIR_DADOS || dataDir(),
  defaultFolder: process.env.TRANSFERIR_PASTA || path.join(downloadsDir(), 'Transferidos'),
});

process.on('exit', () => { try { server.stop(); } catch { /* saindo de qualquer forma */ } });
process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
process.stdout.on('error', () => process.exit(0));

// O navegador fecha a entrada quando a extensão desliga ou o navegador é encerrado.
process.stdin.on('end', () => process.exit(0));
process.stdin.on('close', () => process.exit(0));
process.stdin.resume();

server.on('sweep', async (idleMs) => {
  if (idleMs < IDLE_EXIT_MS) return;
  await send({ type: 'idle' });
  process.exit(0);
});

server.start().then(
  () => send({ type: 'ready', port: server.port, adminKey: server.adminKey }),
  async (err) => {
    await send({ type: 'error', message: `Não foi possível ligar o servidor: ${err.message}` });
    process.exit(1);
  },
);
