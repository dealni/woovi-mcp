import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { Accounts, loadAccounts } from '../src/accounts.js';
import { catalog } from '../src/catalog.js';
import { createServer } from '../src/server.js';
import type { ToolName } from '../src/schemas.js';
import { WooviError, type WooviClient } from '../src/woovi.js';

async function connect(t: TestContext, source: WooviClient['call'] | Accounts) {
  const server = createServer(source instanceof Accounts ? source : { call: source });
  const client = new Client({ name: 'teste-catalogo', version: '1' });
  const [serverEnd, clientEnd] = InMemoryTransport.createLinkedPair();
  await server.connect(serverEnd);
  await client.connect(clientEnd);
  t.after(async () => { await client.close(); await server.close(); });
  return client;
}

async function jsonResource(client: Client, uri: string) {
  const { contents: [content] } = await client.readResource({ uri });
  assert.ok('text' in content);
  assert.equal(content.uri, uri);
  return JSON.parse(content.text);
}

test('descobre as dez ferramentas, distingue leituras e escritas e executa cada exemplo', async t => {
  const calls: { name: ToolName; args: Record<string, unknown> }[] = [];
  const client = await connect(t, async (name, args) => {
    calls.push({ name, args });
    return { origem: name };
  });
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), [...Object.keys(catalog), 'export_transactions', 'transaction_insights', 'list_accounts', 'watch_payment_events'].sort());
  for (const tool of tools.filter(tool => Object.hasOwn(catalog, tool.name))) {
    const name = tool.name as ToolName;
    const example = catalog[name].example;
    assert.equal(tool.annotations?.readOnlyHint, !name.startsWith('create_'));
    assert.equal(tool.annotations?.destructiveHint, name === 'create_refund');
    const result = await client.callTool({ name, arguments: example }, CallToolResultSchema);
    assert.deepEqual(result.structuredContent, { ...(name === 'get_balance' && { account: 'default' }), data: { origem: name } });
    assert.deepEqual(result.content, [{ type: 'text', text: JSON.stringify(result.structuredContent) }]);
    assert.deepEqual(calls.at(-1), { name, args: example });
  }
});

test('rejeita valores, períodos, identificadores e campos incorretos antes de consultar a Woovi', async t => {
  let attempts = 0;
  const client = await connect(t, async () => { attempts++; return {}; });
  const invalid: [ToolName, Record<string, unknown>][] = [
    ['create_charge', { value: 1.2, correlationID: 'c1' }],
    ['create_customer', { name: 'Teste', taxID: '000' }],
    ['create_refund', { correlationID: 'r1', chargeCorrelationID: 'c1', value: 0 }],
    ['get_charge', { correlationID: '..' }],
    ['list_charges', { start: '2026-01-01T00:00:00-03:00', end: '2026-01-01T00:00:00Z' }],
    ['get_transactions', { start: '01/12/2026' }],
    ['list_customers', { limit: 101 }],
    ['get_balance', { token: 'indevido' }],
    ['get_balance', { fresh: 'true' }],
    ['get_customer', { id: 'cliente', fresh: true }],
  ];
  for (const [name, args] of invalid) {
    const result = await client.callTool({ name, arguments: args }, CallToolResultSchema);
    assert.equal(result.isError, true, name);
  }
  assert.equal(attempts, 0);
});

test('expõe referência por operação, schemas de eventos e saldo atualizado em cada leitura', async t => {
  let calls = 0;
  const client = await connect(t, async (name, args) => {
    assert.equal(name, 'get_balance');
    assert.deepEqual(args, {});
    return { balance: { available: ++calls } };
  });
  const { resources } = await client.listResources();
  assert.equal(resources.length, 13);
  for (const [name, entry] of Object.entries(catalog)) {
    const doc = await jsonResource(client, 'woovi://docs/' + name);
    assert.equal(doc.endpoint, entry.endpoint);
    assert.deepEqual(doc.exemplo, entry.example);
    assert.equal(doc.entrada.type, 'object');
  }
  const webhook = await jsonResource(client, 'woovi://webhooks/schemas');
  assert.ok(webhook.oneOf.some((schema: { properties: { event: { const: string } } }) =>
    schema.properties.event.const === 'OPENPIX:TRANSACTION_RECEIVED'));
  assert.equal((await jsonResource(client, 'woovi://account/balance')).balance.available, 1);
  assert.equal((await jsonResource(client, 'woovi://account/balance')).balance.available, 2);
});

test('retorna os três prompts sem realizar operações na conta', async t => {
  const client = await connect(t, async () => assert.fail('Um prompt chamou a API.'));
  const { prompts } = await client.listPrompts();
  assert.deepEqual(prompts.map(p => p.name).sort(), ['customer_report', 'daily_summary', 'reconciliation_check']);
  const cases: [string, Record<string, string>, string][] = [
    ['daily_summary', {}, 'get_balance'],
    ['customer_report', { customer: 'c1' }, 'list_charges'],
    ['reconciliation_check', { expected: '[{"correlationID":"c1","value":100}]' }, 'get_transactions'],
  ];
  for (const [name, args, tool] of cases) {
    const response = await client.getPrompt({ name, arguments: args });
    const content = response.messages[0].content;
    assert.equal(content.type, 'text');
    assert.ok(content.text.includes(tool));
    assert.ok(content.text.includes('pageInfo'));
  }
  await assert.rejects(client.getPrompt({ name: 'reconciliation_check', arguments: { expected: '{}' } }), /expected/);
});

test('falhas externas e erros inesperados recebem mensagens públicas', async t => {
  const client = await connect(t, async name => {
    if (name === 'get_charge') throw new WooviError('Aguarde 8 s.', 'RATE_LIMITED', 429, 8);
    throw Error('uma-informacao-interna');
  });
  const limited = await client.callTool({ name: 'get_charge', arguments: { correlationID: 'c1' } }, CallToolResultSchema);
  assert.equal(limited.isError, true);
  assert.match(JSON.stringify(limited.content), /RATE_LIMITED/);
  const other = await client.callTool({ name: 'get_balance', arguments: {} }, CallToolResultSchema);
  assert.equal(other.isError, true);
  assert.doesNotMatch(JSON.stringify(other), /uma-informacao-interna/);
  await assert.rejects(client.readResource({ uri: 'woovi://account/balance' }), /Não foi possível consultar/);
});

test('seleciona a conta em cada chamada e mantém a referência nos prompts e recursos', async t => {
  const client = await connect(t, new Accounts(new Map(['loja', 'filial'].map(alias => [alias, {
    call: async (_name, args) => {
      assert.ok(!('account' in args), 'Alias foi enviado à Woovi.');
      return { origem: alias };
    },
  }])), 'loja'));
  const aliases = await client.callTool({ name: 'list_accounts', arguments: {} }, CallToolResultSchema);
  assert.deepEqual(CallToolResultSchema.parse(aliases).structuredContent?.data, { accounts: ['filial', 'loja'], defaultAccount: 'loja' });
  const saldo = await client.callTool({ name: 'get_balance', arguments: { account: 'filial' } }, CallToolResultSchema);
  assert.deepEqual(CallToolResultSchema.parse(saldo).structuredContent?.data, { origem: 'filial' });
  assert.equal((await jsonResource(client, 'woovi://account/balance')).origem, 'loja');
  assert.equal((await jsonResource(client, 'woovi://accounts/filial/balance')).origem, 'filial');
  const wrong = await client.callTool({ name: 'get_balance', arguments: { account: 'desconhecida' } }, CallToolResultSchema);
  assert.equal(wrong.isError, true);
  const prompt = await client.getPrompt({ name: 'daily_summary', arguments: { account: 'filial' } });
  assert.match(JSON.stringify(prompt.messages), /filial/);
});

test('sem conta, o MCP publica o catálogo e devolve pendência nas operações financeiras', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Chamada externa no modo sem credencial'); });
  const client = await connect(t, loadAccounts({ MCP_ALLOW_UNCONFIGURED: 'true' }));
  const { tools } = await client.listTools();
  assert.equal(tools.length, 14);
  const watch = await client.callTool({ name: 'watch_payment_events', arguments: {} }, CallToolResultSchema);
  assert.equal(watch.isError, true);
  assert.match(JSON.stringify(watch.content), /HTTP.*webhook/);
  assert.ok(!JSON.stringify(tools).includes('"enum":[]'));
  const accounts = await client.callTool({ name: 'list_accounts', arguments: {} });
  assert.deepEqual(accounts.structuredContent, { data: { accounts: [], defaultAccount: null } });
  for (const [name, { example }] of Object.entries(catalog)) {
    const doc = await jsonResource(client, 'woovi://docs/' + name);
    assert.equal(doc.ferramenta, name);
    const result = await client.callTool({ name, arguments: example }, CallToolResultSchema);
    assert.equal(result.isError, true);
    assert.match(JSON.stringify(result.content), /WOOVI_NOT_CONFIGURED/);
  }
  for (const name of ['transaction_insights', 'export_transactions']) {
    const result = await client.callTool({ name, arguments: { account: 'filial' } }, CallToolResultSchema);
    assert.equal(result.isError, true);
    assert.match(JSON.stringify(result.content), /WOOVI_NOT_CONFIGURED/);
  }
  const { resources } = await client.listResources();
  assert.ok(!resources.some(r => r.uri.startsWith('woovi://accounts/')));
  await assert.rejects(() => client.readResource({ uri: 'woovi://account/balance' }), /Nenhuma conta Woovi conectada/);
  assert.equal((await client.listPrompts()).prompts.length, 3);
  const prompts: Parameters<Client['getPrompt']>[0][] = [
    { name: 'daily_summary' },
    { name: 'customer_report', arguments: { customer: 'cliente-1' } },
    { name: 'reconciliation_check', arguments: { expected: '[{"correlationID":"pedido-1","value":250}]' } },
  ];
  for (const prompt of prompts) {
    assert.match(JSON.stringify((await client.getPrompt(prompt)).messages), /Nenhuma conta Woovi conectada/);
  }
  assert.equal(fetch.mock.callCount(), 0);
});


test('publica o mesmo schema de conta antes e depois de configurar aliases', async t => {
  const empty = await connect(t, loadAccounts({ MCP_ALLOW_UNCONFIGURED: 'true' }));
  const configured = await connect(t, new Accounts(new Map([['filial', { call: async () => ({}) }]]), 'filial'));
  const tools = async (client: Client) => (await client.listTools()).tools.map(({ name, inputSchema }) => ({ name, inputSchema }));
  assert.deepEqual(await tools(empty), await tools(configured));
  const reference = 'woovi://docs/get_balance';
  assert.deepEqual((await jsonResource(empty, reference)).entrada, (await jsonResource(configured, reference)).entrada);
});

test('atualiza o saldo pela ferramenta e reutiliza o cache apenas no alias consultado', async t => {
  function contador() {
    let consultas = 0;
    return { call: async (name: ToolName, args: Record<string, unknown>) => {
      assert.equal(name, 'get_balance');
      assert.deepEqual(args, {});
      return { consultas: ++consultas };
    } };
  }
  const accounts = new Accounts(new Map([['loja', contador()], ['filial', contador()]]), 'loja');
  const client = await connect(t, accounts);
  const saldo = async (args: Record<string, unknown>) =>
    (await client.callTool({ name: 'get_balance', arguments: args }, CallToolResultSchema)).structuredContent;
  assert.deepEqual(await saldo({}), { account: 'loja', data: { consultas: 1 } });
  assert.deepEqual(await saldo({ account: 'filial' }), { account: 'filial', data: { consultas: 1 } });
  assert.deepEqual(await saldo({ fresh: true }), { account: 'loja', data: { consultas: 2 } });
  assert.deepEqual(await saldo({}), { account: 'loja', data: { consultas: 2 } });
  assert.deepEqual(await saldo({ account: 'filial' }), { account: 'filial', data: { consultas: 1 } });
  assert.equal((await jsonResource(client, 'woovi://docs/get_balance')).entrada.properties.fresh.type, 'boolean');
});
