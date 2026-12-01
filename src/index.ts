import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { HttpConfigError, startHttp } from './http.js';
import { createProductionReadServer, createServer } from './server.js';
import { AccountsConfigError, loadAccounts, readAppId } from './accounts.js';
import { WooviClient, WooviError } from './woovi.js';

class StartupError extends Error {}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args[0] === '--producao-leitura') {
    if (args.length !== 2 || !isAbsolute(args[1])) throw new StartupError('Informe o caminho absoluto do arquivo privado de AppID de produção.');
    const client = new WooviClient({ appId: readAppId(args[1]), productionReadOnly: true });
    await createProductionReadServer(client).connect(new StdioServerTransport());
    return;
  }
  if (args.length > 1 || (args.length === 1 && args[0] !== '--http')) {
    throw new StartupError('Use node dist/index.js para stdio ou adicione --http para o conector web.');
  }

  const envPath = fileURLToPath(new URL('../.env', import.meta.url));
  if (existsSync(envPath)) process.loadEnvFile(envPath);
  const accounts = loadAccounts(process.env);
  if (args[0] === '--http') {
    const listener = await startHttp(accounts);
    const shutdown = () => {
      listener.close();
      // Drena requisições em curso e encerra SSE antes do TimeoutStopSec da unidade.
      setTimeout(() => listener.closeAllConnections(), 12_000).unref();
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  } else {
    await createServer(accounts).connect(new StdioServerTransport());
  }
}

main().catch((error: unknown) => {
  let message = 'Falha ao iniciar. Confira a configuração do servidor.';
  if (error instanceof AccountsConfigError || error instanceof StartupError || error instanceof HttpConfigError || error instanceof WooviError) {
    message = error.message;
  } else if (error instanceof Error && 'code' in error && error.code === 'EADDRINUSE') {
    message = 'A porta já está em uso. Escolha outra em MCP_PORT.';
  }
  console.error(JSON.stringify({ level: 'error', event: 'startup_failed', message }));
  process.exitCode = 1;
});
