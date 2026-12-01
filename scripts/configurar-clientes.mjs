import { cp, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = join(root, '.local', 'clientes');
const marketplace = join(output, 'marketplace');
const plugin = join(marketplace, 'plugins', 'woovi');
const antigravity = join(output, 'antigravity', 'woovi');
const config = {
  mcpServers: {
    woovi: {
      command: process.execPath,
      args: [join(root, 'dist', 'index.js')],
    },
  },
};

await mkdir(output, { recursive: true });
await cp(join(root, 'config', 'marketplace'), marketplace, { recursive: true });
await cp(join(root, 'config', 'antigravity'), antigravity, { recursive: true });
const contents = JSON.stringify(config, null, 2) + '\n';
for (const file of [
  join(plugin, '.mcp.json'),
  join(antigravity, 'mcp_config.json'),
  join(output, 'claude_desktop_config.json'),
]) {
  await writeFile(file, contents);
}
console.log(`Configurações geradas em ${output}`);
