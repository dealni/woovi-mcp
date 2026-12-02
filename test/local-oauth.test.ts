import assert from 'node:assert/strict';
import { createHash, scryptSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { httpConfig } from '../src/auth.js';
import { createHttpApp } from '../src/http.js';

test('OAuth local exige consentimento, PKCE e cliente correto, persiste, rotaciona e revoga tokens', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'woovi-oauth-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = {
    MCP_PUBLIC_URL: 'https://pix.example/mcp', MCP_OAUTH_MODE: 'local',
    MCP_OPERATOR_PASSWORD_HASH: '00'.repeat(16) + ':' + scryptSync('teste', Buffer.alloc(16), 64).toString('hex'),
    MCP_OAUTH_DATABASE: join(dir, 'oauth.sqlite'),
  };
  const config = httpConfig(env);
  async function listen() {
    const app = createHttpApp({ async call() { return {}; } }, config, undefined, env);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise<void>(done => server.close(() => done())));
    return (server.address() as AddressInfo).port;
  }
  let port = await listen();
  function send(method: string, path: string, data = '', headers: Record<string, string> = {}) {
    return new Promise<{status: number; location: string; cookie: string; body: string; policy?: string; csp?: string; cors?: string}>((resolve, reject) => {
      const req = request({ method, hostname: '127.0.0.1', port, path,
        headers: { Host: 'pix.example', 'Content-Type': 'application/x-www-form-urlencoded', ...headers } }, res => {
        let body = '';
        res.setEncoding('utf8').on('data', x => { body += x; }).on('end', () => resolve({
          policy: res.headers['referrer-policy'] as string, csp: res.headers['content-security-policy'] as string, cors: res.headers['access-control-allow-origin'],
          status: res.statusCode!, location: res.headers.location || '', cookie: res.headers['set-cookie']?.[0].split(';')[0] || '', body,
        }));
      });
      req.on('error', reject); req.end(data);
    });
  }
  assert.equal(JSON.parse((await send('GET', '/.well-known/oauth-authorization-server')).body).issuer, 'https://pix.example/');
  assert.equal(JSON.parse((await send('GET', '/.well-known/oauth-protected-resource/mcp')).body).authorization_servers[0], 'https://pix.example/');
  async function register(redirect: string) {
    return send('POST', '/register', JSON.stringify({ redirect_uris: [redirect], token_endpoint_auth_method: 'none' }), { 'Content-Type': 'application/json', Origin: 'https://client.example' });
  }
  const redirect = 'https://client.example/callback';
  assert.equal((await register('http://public.example/callback')).status, 400);
  const confidential = await send('POST', '/register', JSON.stringify({ redirect_uris: [redirect] }), { 'Content-Type': 'application/json' });
  assert.equal(confidential.status, 201);
  assert.equal(JSON.parse(confidential.body).token_endpoint_auth_method, 'client_secret_post');
  const registration = await register(redirect);
  assert.equal(registration.status, 201);
  assert.equal(registration.cors, '*');
  const id = JSON.parse(registration.body).client_id;
  const verifier = 'x'.repeat(50), challenge = createHash('sha256').update(verifier).digest('base64url');
  const form = (values: Record<string, string>) => new URLSearchParams(values).toString();
  const authorize = (resource = env.MCP_PUBLIC_URL) => send('GET', '/authorize?' + form({ response_type: 'code', client_id: id, redirect_uri: redirect,
    code_challenge_method: 'S256', code_challenge: challenge, scope: 'woovi:sandbox', resource, state: 'teste-state' }));
  assert.match((await authorize('https://errado.example/mcp')).location, /error=invalid_target/);
  const prompt = await authorize();
  assert.equal(prompt.status, 200);
  assert.equal(prompt.policy, 'same-origin');
  assert.ok(prompt.csp?.includes("form-action 'self' https://client.example;"));
  const nonce = prompt.cookie.split('=')[1];
  assert.ok(prompt.body.includes(nonce));
  const confirm = (password: string, cookie: string) => send('POST', '/oauth/consent', form({ nonce, password }),
    { Origin: 'https://pix.example', Cookie: cookie });
  assert.equal((await confirm('teste', '')).status, 403);
  assert.equal((await confirm('invalida', prompt.cookie)).status, 403);
  const consent = await confirm('teste', prompt.cookie);
  assert.equal(consent.status, 303);
  assert.equal(consent.policy, 'no-referrer');
  const location = new URL(consent.location);
  assert.equal(location.origin, 'https://client.example');
  assert.equal(location.searchParams.get('state'), 'teste-state');
  const code = location.searchParams.get('code')!;
  assert.equal((await confirm('teste', prompt.cookie)).status, 400);
  function exchange(proof: string, target = redirect) {
    return send('POST', '/token', form({ client_id: id, code, code_verifier: proof, grant_type: 'authorization_code', redirect_uri: target }));
  }
  assert.equal((await exchange('z'.repeat(50))).status, 400);
  assert.equal((await exchange(verifier, 'https://outro.example/callback')).status, 400);
  const tokens = await exchange(verifier);
  assert.equal(tokens.status, 200);
  assert.equal((await exchange(verifier)).status, 400);
  port = await listen();
  const { access_token, refresh_token } = JSON.parse(tokens.body);
  const use = (token: string) => send('GET', '/mcp', '', { Authorization: 'Bearer ' + token });
  assert.equal((await use(access_token)).status, 405);
  assert.equal((await use(refresh_token)).status, 401);
  const refresh = (value: string) => send('POST', '/token', form({client_id: id, grant_type: 'refresh_token', refresh_token: value}));
  const refreshed = await refresh(refresh_token);
  assert.equal(refreshed.status, 200);
  assert.equal((await refresh(refresh_token)).status, 400);
  assert.equal((await use(JSON.parse(refreshed.body).access_token)).status, 401);
  // Um cliente já cadastrado volta após o intervalo de limpeza e faz um novo login.
  const database = new DatabaseSync(env.MCP_OAUTH_DATABASE);
  database.prepare('UPDATE clients SET touched = 0 WHERE id = ?').run(id);
  database.close();
  const secondPrompt = await authorize();
  assert.equal(secondPrompt.status, 200);
  const secondConsent = await send('POST', '/oauth/consent', form({ nonce: secondPrompt.cookie.split('=')[1], password: 'teste' }),
    { Origin: 'https://pix.example', Cookie: secondPrompt.cookie });
  const secondCode = new URL(secondConsent.location).searchParams.get('code')!;
  const secondTokens = await send('POST', '/token', form({ client_id: id, code: secondCode, code_verifier: verifier, grant_type: 'authorization_code', resource: env.MCP_PUBLIC_URL }), { Origin: 'https://client.example' });
  assert.equal(secondTokens.status, 200);
  assert.equal(secondTokens.cors, '*');
  const session = JSON.parse(secondTokens.body);
  assert.equal((await use(session.access_token)).status, 405);
  assert.equal((await send('POST', '/revoke', form({ client_id: id, token: session.access_token }))).status, 200);
  assert.equal((await use(session.access_token)).status, 401);
  assert.equal((await refresh(session.refresh_token)).status, 400);
});
