import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('a sonda verifica o host público em loopback e detecta redirecionamento para login na borda', async () => {
  const origin = 'https://pix-mcp.example.com';
  const paths: string[] = [];
  let redirect = false;
  const app = http.createServer((req, res) => {
    paths.push(req.method + ' ' + req.url);
    assert.equal(req.headers.host, 'pix-mcp.example.com');
    if (req.url === '/.well-known/oauth-protected-resource/mcp') {
      res.end(JSON.stringify({ resource: origin + '/mcp', authorization_servers: [origin], scopes_supported: ['woovi:sandbox'] }));
      return;
    }
    res.writeHead(redirect && req.method === 'POST' ? 302 : 401, {
      'WWW-Authenticate': 'Bearer resource_metadata="' + origin + '/.well-known/oauth-protected-resource/mcp"',
      'Cache-Control': 'no-store',
    }).end();
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  try {
    const addr = app.address();
    assert.ok(addr && typeof addr === 'object');
    const args = [fileURLToPath(new URL('../infra/smoke.mjs', import.meta.url)), origin + '/mcp', String(addr.port)];
    const probe = async () => (await once(spawn(process.execPath, args, { stdio: 'ignore' }), 'exit'))[0];
    assert.equal(await probe(), 0);
    assert.deepEqual(paths, ['GET /.well-known/oauth-protected-resource/mcp', 'GET /mcp', 'POST /mcp', 'GET /events']);
    redirect = true;
    assert.equal(await probe(), 1);
  } finally {
    app.close();
  }
});
