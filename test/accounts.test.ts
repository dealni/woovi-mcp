import assert from 'node:assert/strict';
import test from 'node:test';
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Accounts, AccountsConfigError, loadAccounts } from '../src/accounts.js';
import { WooviError, type WooviClient } from '../src/woovi.js';

type Client = Pick<WooviClient, 'call'>;

function counter(): Client {
  let calls = 0;
  return { call: async (_tool, args) => ({ ...args, calls: ++calls }) };
}

test('seleciona aliases sem mudar a conta de outras chamadas e sem revelar credenciais', () => {
  const accounts = loadAccounts({ WOOVI_ACCOUNTS_JSON: '{"matriz":"id-secret-a","filial":"id-secret-b"}', WOOVI_DEFAULT_ACCOUNT: 'matriz' });
  assert.equal(accounts.defaultAlias, 'matriz');
  assert.deepEqual(accounts.aliases(), ['filial', 'matriz']);
  assert.throws(() => accounts.clientFor('ausente'), (error: unknown) => error instanceof WooviError && error.code === 'UNKNOWN_ACCOUNT');
  assert.ok(!JSON.stringify(accounts).includes('id-secret'));
  assert.ok(!JSON.stringify(accounts.clientFor()).includes('id-secret'));
  assert.equal(loadAccounts({ WOOVI_APP_ID: 'mock' }).defaultAlias, 'default');

  for (const config of [
    {},
    { WOOVI_APP_ID: 'id-secret', WOOVI_ACCOUNTS_JSON: '{}' },
    { WOOVI_ACCOUNTS_JSON: '{"id-secret":' },
    { WOOVI_ACCOUNTS_JSON: '{"matriz":"id-secret","filial":"id-secret"}', WOOVI_DEFAULT_ACCOUNT: 'matriz' },
    { WOOVI_ACCOUNTS_JSON: '{"matriz":"id-secret","filial":"id-b"}' },
    { WOOVI_ACCOUNTS_JSON: '{"INVALIDO":"id-secret"}' },
    { WOOVI_APP_ID: 'id-secret', WOOVI_CACHE_TTL_SECONDS: '-1' },
  ]) {
    assert.throws(() => loadAccounts(config), (error: unknown) =>
      error instanceof AccountsConfigError && !error.message.includes('id-secret'));
  }
});

test('cache separa contas e IDs, valida mesmo em acerto e permite leitura fresca', async () => {
  const accounts = new Accounts(new Map([['matriz', counter()], ['filial', counter()]]), 'matriz');
  const client = accounts.clientFor();
  assert.equal((await client.call('get_customer', { id: 'ana' })).calls, 1);
  assert.equal((await client.call('get_customer', { id: 'beto' })).calls, 2);
  assert.equal((await client.call('get_customer', { id: 'ana' })).calls, 1);
  await assert.rejects(() => client.call('get_customer', { id: 'ana', extra: true }));
  const first = await client.call('get_balance', {});
  assert.equal(first.calls, 3);
  first.calls = -1;
  assert.equal((await client.call('get_balance', {})).calls, 3);
  assert.equal((await accounts.clientFor('filial').call('get_balance', {})).calls, 1);
  assert.equal((await accounts.clientFor('matriz', { fresh: true }).call('get_balance', {})).calls, 4);
  assert.equal((await client.call('get_balance', {})).calls, 4);
  accounts.invalidate('filial');
  assert.equal((await accounts.clientFor('filial').call('get_balance', {})).calls, 2);
  assert.equal((await client.call('get_balance', {})).calls, 4);
});

test('expira, desativa e limita entradas por conta', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100 });
  const cached = new Accounts(new Map([['test', counter()]]), 'test', 500).clientFor();
  assert.equal((await cached.call('get_balance', {})).calls, 1);
  t.mock.timers.tick(500);
  assert.equal((await cached.call('get_balance', {})).calls, 2);
  for (let i = 0; i < 256; i++) await cached.call('get_customer', { id: 'cliente-' + i });
  assert.equal((await cached.call('get_balance', {})).calls, 259);
  const uncached = new Accounts(new Map([['test', counter()]]), 'test', 0).clientFor();
  await uncached.call('get_balance', {});
  assert.equal((await uncached.call('get_balance', {})).calls, 2);
});

test('compartilha leituras pendentes e descarta a versão anterior ao webhook', async () => {
  const resolve: Array<(value: Record<string, unknown>) => void> = [];
  const accounts = Accounts.fromClient({ call: () => new Promise(done => resolve.push(done)) });
  const client = accounts.clientFor();
  const previous = client.call('get_balance', {});
  const concurrent = client.call('get_balance', {});
  assert.equal(resolve.length, 1);
  accounts.invalidate('default');
  const next = client.call('get_balance', {});
  assert.equal(resolve.length, 2);
  resolve[1]({ balance: 2 });
  assert.deepEqual(await next, { balance: 2 });
  resolve[0]({ balance: 1 });
  assert.deepEqual(await Promise.all([previous, concurrent]), [{ balance: 1 }, { balance: 1 }]);
  assert.deepEqual(await client.call('get_balance', {}), { balance: 2 });
});

test('descarta falhas de leitura e invalida cache depois de uma escrita incerta', async () => {
  let reads = 0;
  let failWrite!: (error: Error) => void;
  const client = Accounts.fromClient({ call: async name => {
    if (name === 'create_refund') return new Promise((_resolve, reject) => { failWrite = reject; });
    reads++;
    if (reads === 1) throw new Error('Indisponível.');
    return { reads };
  } }).clientFor();
  await assert.rejects(() => client.call('get_balance', {}));
  assert.deepEqual(await client.call('get_balance', {}), { reads: 2 });
  const write = client.call('create_refund', {});
  assert.deepEqual(await client.call('get_balance', {}), { reads: 3 });
  failWrite(new Error('Escrita incerta.'));
  await assert.rejects(write);
  assert.deepEqual(await client.call('get_balance', {}), { reads: 4 });
});

test('carrega credenciais de OAuth em arquivos privados, com origem exclusiva e sem links', t => {
  const path = mkdtempSync(join(tmpdir(), 'woovi-accounts-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  chmodSync(path, 0o700);
  const file = join(path, 'matriz.appid');
  writeFileSync(file, 'appid-ficticio\n', { mode: 0o600 });
  const env = { WOOVI_ACCOUNTS_DIR: path };
  assert.equal(loadAccounts(env).defaultAlias, 'matriz');
  assert.throws(() => loadAccounts({ ...env, WOOVI_APP_ID: 'outro' }), AccountsConfigError);
  if (process.getuid) {
    chmodSync(file, 0o644);
    assert.throws(() => loadAccounts(env), AccountsConfigError);
    chmodSync(file, 0o600);
    symlinkSync(file, join(path, 'filial.appid'));
    assert.throws(() => loadAccounts(env), AccountsConfigError);
  }
});

test('exige opção explícita para iniciar vazio e continua validando a configuração do sandbox', () => {
  const mode = { MCP_ALLOW_UNCONFIGURED: 'true' };
  const accounts = loadAccounts(mode);
  assert.equal(accounts.defaultAlias, undefined);
  assert.deepEqual(accounts.aliases(), []);
  assert.equal(loadAccounts({ ...mode, WOOVI_APP_ID: 'appid-de-teste' }).defaultAlias, 'default');
  for (const options of [
    { MCP_ALLOW_UNCONFIGURED: 'false' },
    { MCP_ALLOW_UNCONFIGURED: '1' },
    { ...mode, WOOVI_BASE_URL: 'https://api.woovi.com' },
    { ...mode, WOOVI_ACCOUNTS_JSON: '{}' },
    { ...mode, WOOVI_DEFAULT_ACCOUNT: 'filial' },
    { ...mode, WOOVI_CACHE_TTL_SECONDS: '-1' },
    { ...mode, WOOVI_APP_ID: 'a', WOOVI_ACCOUNTS_JSON: '[]' },
  ]) assert.throws(() => loadAccounts(options));
});
