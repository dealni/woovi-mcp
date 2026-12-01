import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { authorizeAccount, ConsentError, wooviAppConfig } from '../dist/woovi-app.js';

async function readCallback(link) {
  if (!process.stdin.isTTY || !process.stderr.isTTY) throw new ConsentError('Execute em um terminal interativo privado.');
  console.error('Abra no navegador, confira empresa e permissões e autorize:\n' + link.href);
  console.error('Cole aqui a URL final da sua própria sessão. A entrada ficará oculta.');
  const muted = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const input = createInterface({ input: process.stdin, output: muted, terminal: true, historySize: 0 });
  try {
    return await input.question('', { signal: AbortSignal.timeout(600_000) });
  } finally {
    input.close();
    console.error('');
  }
}

try {
  if (process.argv.length !== 3) throw new ConsentError('Use node scripts/autorizar-woovi.mjs <alias>.');
  const config = wooviAppConfig(process.env, process.argv[2]);
  await authorizeAccount(config, readCallback);
  console.error('Credencial de sandbox salva. Reinicie o MCP para carregar a conta.');
} catch (error) {
  console.error(error instanceof ConsentError ? error.message : 'Consentimento não concluído. Confira a pasta privada e as aplicações autorizadas na Woovi.');
  process.exitCode = 1;
}
