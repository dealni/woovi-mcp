import { randomBytes, scryptSync } from 'node:crypto';
import { open, unlink } from 'node:fs/promises';

const [passwordPath, envPath] = process.argv.slice(2);
if (process.argv.length !== 4 || passwordPath === envPath) {
  console.error('Uso: node scripts/configurar-operador.mjs ARQUIVO_PRIVADO_DA_SENHA ARQUIVO_PRIVADO_DE_AMBIENTE');
  process.exit(2);
}
const password = randomBytes(32).toString('base64url');
const salt = randomBytes(16);
const hash = scryptSync(password, salt, 64).toString('hex');
const created = [];
try {
  for (const [path, value] of [[passwordPath, password], [envPath, 'MCP_OPERATOR_PASSWORD_HASH=' + salt.toString('hex') + ':' + hash]]) {
    const file = await open(path, 'wx', 0o600);
    created.push(path);
    try { await file.writeFile(value + '\n'); await file.sync(); } finally { await file.close(); }
  }
  console.log('Arquivos do operador criados com permissão 0600.');
} catch {
  for (const path of created) await unlink(path);
  console.error('Use arquivos novos em uma pasta privada gravável.'); process.exitCode = 1;
}
