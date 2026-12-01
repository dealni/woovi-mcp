import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { registerAnalytics } from '../src/analytics.js';
import { WooviError, type WooviClient } from '../src/woovi.js';

async function setup(t: TestContext, call: WooviClient['call']) {
  const seenAccounts: string[] = [];
  const server = new McpServer({ name: 'teste-financeiro', version: '1' });
  registerAnalytics(server, {
    defaultAlias: 'matriz',
    clientFor(alias = 'matriz') {
      seenAccounts.push(alias);
      if (alias !== 'filial' && alias !== 'matriz') throw new WooviError('Conta desconhecida.', 'UNKNOWN_ACCOUNT');
      return { call };
    },
  });
  const client = new Client({ name: 'teste-exportacao', version: '1' });
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  await client.connect(clientSide);
  t.after(async () => { await client.close(); await server.close(); });
  return { client, seenAccounts };
}
const page = (skip: number, limit: number, transactions: Record<string, unknown>[], hasNextPage: boolean) =>
  ({ transactions, pageInfo: { skip, limit, hasNextPage } });

test('exporta as linhas via progresso, antes de solicitar a página seguinte', async t => {
  const pages: { skip: number; nextSkip: number | null; ndjson: string }[] = [];
  let firstReceived!: () => void;
  const first = new Promise<void>(r => { firstReceived = r; });
  const { client, seenAccounts } = await setup(t, async (name, args) => {
    assert.equal(name, 'get_transactions');
    if (args.skip === 1) await first;
    return page(Number(args.skip), 1, [{ type: 'PAYMENT', value: 199, transactionID: 't-' + args.skip, customer: { name: 'Cliente' } }], args.skip === 0);
  });
  const res = await client.callTool({ name: 'export_transactions', arguments: { account: 'filial', mode: 'stream', limit: 1 } },
    CallToolResultSchema, { timeout: 3000, onprogress: event => { pages.push(JSON.parse(event.message!)); firstReceived(); } });
  assert.equal(res.isError, false);
  assert.deepEqual(seenAccounts, ['filial']);
  assert.deepEqual(pages.map(p => [p.skip, p.nextSkip]), [[0, 1], [1, null]]);
  assert.deepEqual(JSON.parse(pages[0].ndjson), { transactionID: 't-0', type: 'PAYMENT', value: 199 });
  assert.deepEqual(CallToolResultSchema.parse(res).structuredContent?.data, { account: 'filial', mode: 'stream', startSkip: 0, nextSkip: null, pages: 2, records: 2, complete: true });
});

test('cliente sem progresso obtém uma página e consegue retomar no deslocamento retornado', async t => {
  const { client } = await setup(t, async (_name, input) =>
    page(Number(input.skip), 1, [{ id: 'item-' + input.skip }], input.skip === 0));
  const read = async (skip: number) => {
    const res = await client.callTool({ name: 'export_transactions', arguments: { mode: 'stream', limit: 1, skip } }, CallToolResultSchema);
    return CallToolResultSchema.parse(res).structuredContent?.data as { ndjson: string; mode: string; nextSkip: number | null };
  };
  const first = await read(0);
  assert.equal(first.mode, 'page');
  assert.equal(first.nextSkip, 1);
  const second = await read(first.nextSkip);
  assert.equal(JSON.parse(second.ndjson).id, 'item-1');
  assert.equal(second.nextSkip, null);
});

test('retorna métricas por tipo com totais exatos, ausências identificadas e resultado parcial explícito', async t => {
  const { client } = await setup(t, async (_name, input) => {
    if (input.skip === 0) return page(0, 3, [{ type: 'PAYMENT', value: 100 }, { type: 'PAYMENT', value: 299 }, { type: 'FEE' }], true);
    throw new WooviError('Aguarde antes de tentar novamente.', 'RATE_LIMITED', 429, 10);
  });
  const args = { account: 'filial', start: '2026-12-01T00:00:00Z', limit: 3 };
  const partial = await client.callTool({ name: 'transaction_insights', arguments: { ...args, maxPages: 1 } }, CallToolResultSchema);
  const data = CallToolResultSchema.parse(partial).structuredContent?.data as { byType: unknown[]; complete: boolean; nextSkip: number };
  assert.equal(partial.isError, false);
  assert.equal(data.complete, false);
  assert.equal(data.nextSkip, 3);
  assert.deepEqual(data.byType, [
    { type: 'PAYMENT', count: 2, totalValueCents: '399', missingValues: 0 },
    { type: 'FEE', count: 1, totalValueCents: null, missingValues: 1 },
  ]);
  const failed = await client.callTool({ name: 'transaction_insights', arguments: args }, CallToolResultSchema);
  assert.equal(failed.isError, true);
  const failure = CallToolResultSchema.parse(failed).structuredContent?.data as { rows: number; nextSkip: number; complete: boolean; error: { code: string } };
  assert.equal(failure.rows, 3);
  assert.equal(failure.nextSkip, 3);
  assert.equal(failure.complete, false);
  assert.equal(failure.error.code, 'RATE_LIMITED');
});

test('ignora consulta de conta desconhecida, datas invertidas e páginas inconsistentes', async t => {
  let calls = 0;
  const { client } = await setup(t, async () => { calls++; return page(0, 20, [], true); });
  for (const args of [{ account: 'inexistente' }, { start: '2026-12-02T00:00:00Z', end: '2026-12-01T00:00:00Z' }]) {
    const res = await client.callTool({ name: 'transaction_insights', arguments: args }, CallToolResultSchema);
    assert.equal(res.isError, true);
  }
  assert.equal(calls, 0);
  const res = await client.callTool({ name: 'export_transactions', arguments: {} }, CallToolResultSchema);
  assert.equal(res.isError, true);
  assert.equal(calls, 1);
});

test('o cancelamento do cliente interrompe a exportação após a página em trânsito', async t => {
  let release!: () => void;
  let entered!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  let requests = 0;
  const { client } = await setup(t, async (_tool, input) => {
    requests++;
    if (requests === 2) { entered(); await gate; }
    return page(Number(input.skip), 1, [{ type: 'PAYMENT', value: 1 }], true);
  });
  const abort = new AbortController();
  const received: number[] = [];
  const exported = client.callTool({ name: 'export_transactions', arguments: { mode: 'stream', limit: 1 } },
    CallToolResultSchema, { signal: abort.signal, onprogress: event => received.push(event.progress) });
  await waiting;
  abort.abort();
  try {
    await assert.rejects(exported);
    await new Promise<void>(resolve => setImmediate(resolve));
  } finally {
    release();
  }
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(requests, 2);
  assert.deepEqual(received, [1]);
});

test('stream informa a conta e o último deslocamento seguro quando a Woovi muda o limite', async t => {
  const { client } = await setup(t, async (_name, input) => {
    const skip = Number(input.skip);
    return page(skip, skip === 0 ? 1 : 50, [{ value: 350, transactionID: 'tx-' + skip }], true);
  });
  const chunks: number[] = [];
  const res = await client.callTool({
    name: 'export_transactions', arguments: { account: 'filial', mode: 'stream', limit: 1 },
  }, CallToolResultSchema, {
    onprogress: event => { chunks.push(JSON.parse(event.message!).skip); },
  });
  assert.deepEqual(chunks, [0]);
  assert.equal(res.isError, true);
  const data = CallToolResultSchema.parse(res).structuredContent?.data as {
    account: string; pages: number; nextSkip: number; error: { code: string };
  };
  assert.equal(data.account, 'filial');
  assert.equal(data.pages, 1);
  assert.equal(data.nextSkip, 1);
  assert.equal(data.error.code, 'INVALID_RESPONSE');
});
