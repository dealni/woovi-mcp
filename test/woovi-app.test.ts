import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { authorizeAccount, wooviAppConfig } from '../src/woovi-app.js';

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'woovi-consent-'));
  const env = {
    WOOVI_OAUTH_AUTHORIZE_URL: 'https://example.woovi-sandbox.com/authorize',
    WOOVI_OAUTH_EXCHANGE_URL: 'https://api.woovi-sandbox.com/api/v1/woovi-apps/application',
    WOOVI_OAUTH_REDIRECT_URI: 'https://integrador.example/retorno',
    WOOVI_OAUTH_CLIENT_ID: 'demo-client', WOOVI_OAUTH_CLIENT_SECRET: 'demo-secret',
    WOOVI_OAUTH_INTEGRATOR_APP_ID: 'demo-integrator', WOOVI_OAUTH_ACCOUNT_ID: 'conta-teste',
    WOOVI_ACCOUNTS_DIR: dir,
  };
  return { dir, env, config: wooviAppConfig(env, 'conta-a') };
}

test('troca de consentimento somente no sandbox e salva credencial no formato privado de contas', async t => {
  const { config, dir, env } = await setup();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const routes: string[] = [];
  const api: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    routes.push(req.method);
    assert.equal(new URL(req.url).origin, 'https://api.woovi-sandbox.com');
    if (req.method === 'POST') {
      assert.equal(req.headers.get('authorization'), 'demo-integrator');
      assert.deepEqual(await req.json(), { code: 'codigo', client_id: 'demo-client', client_secret: 'demo-secret' });
      assert.equal(req.redirect, 'error');
      return Response.json({ application: { type: 'API', isActive: true, appID: 'restrito' } }, { status: 201 });
    }
    assert.equal(req.headers.get('authorization'), 'restrito');
    return Response.json({ accounts: [{ accountId: 'conta-teste', isDefault: true, balance: { total: 0, available: 0, blocked: 0 } }] });
  };
  await authorizeAccount(config, async link => {
    assert.equal(link.searchParams.get('client_id'), 'demo-client');
    assert.ok(link.searchParams.get('state'));
    assert.doesNotMatch(link.href, /demo-secret|demo-integrator/);
    return 'https://integrador.example/retorno?code=codigo';
  }, api);
  const file = join(dir, 'conta-a.appid');
  assert.equal(await readFile(file, 'utf8'), 'restrito\n');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(dir), ['conta-a.appid']);
  await assert.rejects(authorizeAccount(config, async () => '', api), /já existe/);
  assert.deepEqual(routes, ['POST', 'GET']);

  const other = wooviAppConfig({ ...env, WOOVI_OAUTH_ACCOUNT_ID: 'outra-conta' }, 'conta-b');
  await assert.rejects(authorizeAccount(other, async () => 'https://integrador.example/retorno?code=codigo', api), /não foi confirmada/);
  assert.deepEqual(await readdir(dir), ['conta-a.appid']);
});

test('rejeita produção, callback alheio, state incorreto e trocas incertas sem repetir POST', async t => {
  const { config, dir, env } = await setup();
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.throws(() => wooviAppConfig({ ...env, WOOVI_OAUTH_AUTHORIZE_URL: 'https://store.woovi.com/authorize' }, 'a'), /sandbox/);
  assert.throws(() => wooviAppConfig({ ...env, WOOVI_OAUTH_EXCHANGE_URL: 'https://api.woovi.com/api/v1/woovi-apps/application' }, 'a'), /sandbox/);
  let count = 0;
  const unavailable: typeof fetch = async () => { count++; throw new Error('mock-secret'); };
  for (const callback of [
    'https://terceiro.example/retorno?code=A', 'https://integrador.example/retorno?code=A&state=outro',
    'https://integrador.example/retorno?code=A&code=B', 'https://integrador.example/retorno?error=access_denied',
  ]) {
    await assert.rejects(authorizeAccount(config, async () => callback, unavailable));
  }
  assert.equal(count, 0);
  await assert.rejects(authorizeAccount(config, async () => 'https://integrador.example/retorno?code=A', unavailable), /Troca sem confirmação/);
  assert.equal(count, 1);
  assert.deepEqual(await readdir(dir), []);
});

test('interrompe a concessão quando a resposta da troca não contém AppID textual válido', async t => {
  const { config, dir } = await setup();
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const appID of [1234, undefined, 'valor com espaços']) {
    let calls = 0;
    await assert.rejects(authorizeAccount(config, async () => 'https://integrador.example/retorno?code=A', async () => {
      calls++;
      return Response.json({ application: { type: 'API', isActive: true, appID } }, { status: 201 });
    }), /sem um AppID válido/);
    assert.equal(calls, 1);
  }
  assert.deepEqual(await readdir(dir), []);
});

test('explica erros de consentimento documentados sem expor o retorno bruto da Woovi', async t => {
  const { config, dir } = await setup();
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [error, expected] of [
    ['invalid_client', /credenciais do WooviApp/], ['invalid_grant', /código expirou/],
    ['invalid_request', /dados da troca/], ['outro', /troca não foi confirmada/],
  ] as const) {
    let calls = 0;
    await assert.rejects(authorizeAccount(config, async () => 'https://integrador.example/retorno?code=A', async () => {
      calls++;
      return Response.json({ error, error_description: 'detalhe-ficticio-privado' }, { status: 400 });
    }), (failure: Error) => expected.test(failure.message) && !failure.message.includes('detalhe-ficticio-privado'));
    assert.equal(calls, 1);
  }
  assert.deepEqual(await readdir(dir), []);
});
