import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../', import.meta.url));

test('os marketplaces e o pacote portátil conectam os quatro plugins ao mesmo MCP público', async () => {
  const read = async (file: string) => JSON.parse(await readFile(join(source, file), 'utf8'));
  const codex = await read('.agents/plugins/marketplace.json');
  const claude = await read('.claude-plugin/marketplace.json');
  assert.equal(codex.name, claude.name);
  const codexEntry = codex.plugins.find((plugin: { name: string }) => plugin.name === 'woovi');
  const claudeEntry = claude.plugins.find((plugin: { name: string }) => plugin.name === 'woovi');
  assert.equal(codexEntry.policy.authentication, 'ON_INSTALL');
  const codexDir = codexEntry.source.path;
  const claudeDir = claudeEntry.source;
  const antigravityDir = 'plugins/woovi-antigravity';
  const codexManifest = await read(join(codexDir, '.codex-plugin/plugin.json'));
  for (const file of [
    join(claudeDir, '.claude-plugin/plugin.json'),
    join(codexDir, 'plugin.json'),
    join(antigravityDir, 'plugin.json'),
  ]) {
    const manifest = await read(file);
    assert.equal(manifest.name, 'woovi');
    assert.equal(manifest.version, codexManifest.version);
  }
  const url = 'https://woovi-mcp.diogovieira.com.br/mcp';
  assert.deepEqual((await read(join(codexDir, codexManifest.mcpServers))).mcpServers, { woovi: { url } });
  assert.deepEqual((await read(join(claudeDir, '.mcp.json'))).mcpServers, { woovi: { type: 'http', url } });
  assert.deepEqual((await read(join(antigravityDir, 'mcp_config.json'))).mcpServers, { woovi: { url } });
  const portable = (await read(join(codexDir, 'mcp.json'))).mcpServers.woovi;
  assert.equal(portable.url, url);
  assert.equal(portable.type, 'streamable-http');
  assert.deepEqual(portable.extensions['com.openai'].auth, {
    type: 'oauth', client: { mode: 'dcr' }, baseScopes: ['woovi:sandbox'],
  });
});

test('os clientes gerados usam o mesmo servidor local sem depender do diretório de abertura', async (t) => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'woovi clientes '));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'scripts'));
  await cp(join(source, 'scripts/configurar-clientes.mjs'), join(root, 'scripts/configurar-clientes.mjs'));
  await cp(join(source, 'config'), join(root, 'config'), { recursive: true });
  execFileSync(process.execPath, [join(root, 'scripts/configurar-clientes.mjs')], { cwd: tmpdir() });
  const output = join(root, '.local/clientes');
  const read = async (path: string) => JSON.parse(await readFile(join(output, path), 'utf8'));
  const codex = await read('marketplace/.agents/plugins/marketplace.json');
  const claude = await read('marketplace/.claude-plugin/marketplace.json');
  const pluginPath = join('marketplace', codex.plugins[0].source.path);
  assert.equal(join('marketplace', claude.plugins[0].source), pluginPath);
  const codexManifest = await read(join(pluginPath, '.codex-plugin/plugin.json'));
  const claudeManifest = await read(join(pluginPath, '.claude-plugin/plugin.json'));
  const antigravity = await read('antigravity/woovi/plugin.json');
  for (const plugin of [codexManifest, claudeManifest, antigravity]) {
    assert.equal(plugin.name, 'woovi');
    assert.equal(plugin.version, codexManifest.version);
  }
  for (const path of [
    join(pluginPath, codexManifest.mcpServers),
    join(pluginPath, '.mcp.json'),
    'antigravity/woovi/mcp_config.json',
    'claude_desktop_config.json',
  ]) {
    assert.deepEqual((await read(path)).mcpServers, {
      woovi: { command: process.execPath, args: [join(root, 'dist/index.js')] },
    });
  }
});
