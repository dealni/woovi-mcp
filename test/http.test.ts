import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer as createListener, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { ServerError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { createLocalJWKSet, createRemoteJWKSet, customFetch, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose';
import { httpConfig, HttpConfigError, tokenVerifier } from '../src/auth.js';
import { createHttpApp } from '../src/http.js';

const env = {
  MCP_PUBLIC_URL: 'https://pix.example/mcp',
  MCP_OAUTH_ISSUER: 'https://login.example/',
  MCP_OAUTH_JWKS_URL: 'https://login.example/jwks',
  MCP_OAUTH_SUBJECT: 'operador-testes',
};

function messages(body: string) {
  return body.split(/\r?\n/).filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
}

test('HTTP exige configuração explícita do recurso, emissor, chaves e operador', () => {
  assert.equal(httpConfig(env).port, 3931);
  assert.equal(httpConfig({ ...env, MCP_PORT: '3932' }).port, 3932);
  for (const key of Object.keys(env)) {
    assert.throws(() => httpConfig({ ...env, [key]: '' }), HttpConfigError);
  }
  for (const invalid of [
    { MCP_PUBLIC_URL: 'http://example.test/mcp' },
    { MCP_PUBLIC_URL: 'https://example.test/' },
    { MCP_OAUTH_JWKS_URL: 'https://um:segredo@example.test/keys' },
    { MCP_PORT: '0' },
  ]) {
    assert.throws(() => httpConfig({ ...env, ...invalid }), HttpConfigError);
  }
});

test('descoberta OAuth e chamadas protegidas pelo transporte HTTP', async (t) => {
  const config = httpConfig(env);
  assert.equal(config.mode, 'external');
  const pair = await generateKeyPair('ES256');
  const jwk = { ...await exportJWK(pair.publicKey), kid: 'teste' };
  const verifier = tokenVerifier(config, createLocalJWKSet({ keys: [jwk] }));
  async function sign(overrides: JWTPayload = {}, typ = 'at+jwt') {
    return new SignJWT({
      iss: config.issuer, sub: config.subject, aud: config.resource.href,
      client_id: 'assistente', scope: 'woovi:sandbox', exp: Math.floor(Date.now() / 1000) + 300,
      ...overrides,
    }).setProtectedHeader({ alg: 'ES256', typ, kid: 'teste' }).sign(pair.privateKey);
  }
  const unavailableKeys = createRemoteJWKSet(config.jwksUrl, {
    [customFetch]: async () => new Response('', { status: 503 }),
  });
  const token = await sign();
  await assert.rejects(tokenVerifier(config, unavailableKeys).verifyAccessToken(token), ServerError);
  const calls: string[] = [];
  const balance = { currency: 'BRL', balance: { total: 100, available: 100 } };
  const app = createHttpApp({
    async call(name) {
      calls.push(name);
      return balance;
    },
  }, config, verifier, {
    WOOVI_WEBHOOK_TOKENS_JSON: JSON.stringify({ default: 'a'.repeat(32) }),
  });
  const listener = app.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  t.after(() => new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve())));
  const { port } = listener.address() as AddressInfo;

  function send(method: string, path: string, body = '', headers: Record<string, string> = {}) {
    return new Promise<{ status: number; challenge?: string; contentType?: string; allowOrigin?: string; body: string }>((resolve, reject) => {
      const req = request({
        hostname: '127.0.0.1', port, method, path,
        headers: { Host: config.resource.host, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
      }, res => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { data += chunk; });
        res.on('end', () => resolve({ status: res.statusCode!, contentType: res.headers['content-type'], allowOrigin: res.headers['access-control-allow-origin'], challenge: res.headers['www-authenticate'], body: data }));
      });
      req.on('error', reject);
      req.end(body);
    });
  }
  const publicDiscovery = { Origin: 'https://assistente.example' };
  const metadataPath = '/.well-known/oauth-protected-resource/mcp';
  const metadata = await send('GET', metadataPath, '', publicDiscovery);
  assert.equal(metadata.allowOrigin, '*');
  const preflight = await send('OPTIONS', metadataPath, '', { ...publicDiscovery, 'Access-Control-Request-Method': 'GET' });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.allowOrigin, '*');
  assert.equal((await send('GET', metadataPath, '', { ...publicDiscovery, Host: 'outro.example' })).status, 403);
  assert.equal(metadata.status, 200);
  assert.equal(JSON.parse(metadata.body).resource, config.resource.href);
  assert.deepEqual(JSON.parse(metadata.body).authorization_servers, [config.issuer]);

  const rpc = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_balance', arguments: {} } });
  const anonymous = await send('POST', '/mcp', rpc);
  assert.equal(anonymous.status, 401);
  assert.match(anonymous.challenge!, /resource_metadata="https:\/\/pix.example\/\.well-known\/oauth-protected-resource\/mcp"/);
  for (const invalid of [
    await sign({ sub: 'outro' }), await sign({ aud: 'https://outra.example/mcp' }),
    await sign({ iss: 'https://outro.example' }), await sign({ exp: 1 }),
    await sign({}, 'JWT'), 'valor-invalido',
  ]) {
    assert.equal((await send('POST', '/mcp', rpc, { Authorization: 'Bearer ' + invalid })).status, 401);
  }
  assert.equal((await send('POST', '/mcp', rpc, { Authorization: 'Bearer ' + await sign({ scope: 'outra' }) })).status, 403);
  const headers = { Authorization: 'Bearer ' + await sign() };
  assert.equal((await send('POST', '/mcp', rpc, { ...headers, Origin: 'https://outra.example' })).status, 403);
  assert.equal((await send('POST', '/mcp', rpc, { ...headers, Host: 'outro.example' })).status, 403);
  assert.equal((await send('GET', '/mcp', '', headers)).status, 405);
  assert.equal((await send('POST', '/mcp', '{', headers)).status, 400);
  assert.equal((await send('GET', '/events?account=default')).status, 401);
  assert.equal((await send('POST', '/webhooks/woovi/default', '{}', headers)).status, 401);
  const compressed = await send('POST', '/webhooks/woovi/default', '{}', {
    Authorization: 'a'.repeat(32), 'Content-Encoding': 'gzip',
  });
  assert.equal(compressed.status, 415);
  assert.deepEqual(calls, []);

  // A assinatura SSE termina assim que o access token curto expira.
  const shortToken = await sign({ exp: Date.now() / 1000 + 0.4 });
  const events = await send('GET', '/events?account=default', '', { Authorization: 'Bearer ' + shortToken });
  assert.equal(events.status, 200);
  assert.match(events.contentType!, /^text\/event-stream/);
  assert.match(events.body, /: conectado/);
  assert.equal((await send('GET', '/events?account=default', '', { Authorization: 'Bearer ' + shortToken })).status, 401);

  const initialize = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
    protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'teste', version: '1' },
  } });
  const initResponse = await send('POST', '/mcp', initialize, headers);
  assert.equal(initResponse.status, 200);
  assert.match(initResponse.contentType!, /^text\/event-stream/);
  assert.ok(messages(initResponse.body)[0].result.capabilities.tools);
  const response = await send('POST', '/mcp', rpc, headers);
  assert.equal(response.status, 200);
  assert.match(response.contentType!, /^text\/event-stream/);
  assert.deepEqual(messages(response.body)[0].result.structuredContent.data, balance);
  await send('POST', '/mcp', rpc, headers);
  assert.deepEqual(calls, ['get_balance']);
});

test('cliente MCP recebe a primeira página em SSE antes de liberar a segunda', async () => {
  const listener = createListener().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address() as AddressInfo;
  const resource = new URL(`https://127.0.0.1:${port}/mcp`);
  const config = httpConfig({ ...env, MCP_PUBLIC_URL: resource.href });
  const client = new Client({ name: 'teste-streaming', version: '1' });
  let releaseSecondPage!: () => void;
  const secondPage = new Promise<void>(resolve => { releaseSecondPage = resolve; });
  const app = createHttpApp({
    async call(name, input) {
      assert.equal(name, 'get_transactions');
      const skip = Number(input.skip);
      if (skip === 1) await secondPage;
      return {
        transactions: [{ value: 350, type: 'PAYMENT', transactionID: 'tx-' + skip }],
        pageInfo: { skip, limit: 1, hasNextPage: skip === 0 },
      };
    },
  }, config, {
    async verifyAccessToken(token) {
      return { token, resource, clientId: 'teste', scopes: ['woovi:sandbox'], expiresAt: Date.now() / 1000 + 60 };
    },
  }, {});
  listener.on('request', app);
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
    requestInit: { headers: { Authorization: 'Bearer teste' } },
  });
  try {
    await client.connect(transport);
    const rows: string[] = [];
    const output = await client.callTool({
      name: 'export_transactions', arguments: { mode: 'stream', limit: 1, maxPages: 2 },
    }, CallToolResultSchema, {
      timeout: 4000,
      onprogress(update) {
        const page = JSON.parse(update.message!);
        rows.push(JSON.parse(page.ndjson).transactionID);
        releaseSecondPage();
      },
    });
    assert.deepEqual(rows, ['tx-0', 'tx-1']);
    assert.equal(output.isError, false);
    assert.equal((output.structuredContent as { data: { records: number } }).data.records, 2);
  } finally {
    releaseSecondPage();
    await client.close();
    await new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  }
});
