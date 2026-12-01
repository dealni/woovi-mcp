import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { Accounts } from '../src/accounts.js';
import { registerEventTool, registerWebhookRoutes } from '../src/webhooks.js';

const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const tokens = { loja: 'a'.repeat(48), filial: 'b'.repeat(48) };
const events = { event: 'OPENPIX:CHARGE_COMPLETED',
  charge: { correlationID: 'pedido-7', value: 1234, customer: { name: 'nome-privado', taxID: 'privado' } } };
const raw = JSON.stringify(events, null, 1);

test('recebe webhooks assinados, entrega por SSE e MCP e invalida somente a conta certa', async t => {
  let reads = 0;
  const local = { call: async () => ({ count: ++reads }) };
  const accounts = new Accounts(new Map([['loja', local], ['filial', local]]), 'loja');
  const app = express();
  let keyRequests = 0;
  registerWebhookRoutes(app, accounts, (req, res, next) => {
    if (req.get('Authorization') === 'Bearer leitor') next();
    else res.sendStatus(401);
  }, { WOOVI_WEBHOOK_TOKENS_JSON: JSON.stringify(tokens) }, async input => {
    assert.equal(input, 'https://api.woovi-sandbox.com/api/v1/webhook/public-keys');
    keyRequests++;
    return Response.json({ public_keys: [{ key: pair.publicKey.export({ type: 'spki', format: 'pem' }) }] });
  });
  const http = app.listen(0, '127.0.0.1');
  await once(http, 'listening');
  t.after(() => { http.closeAllConnections(); http.close(); });
  const base = 'http://127.0.0.1:' + (http.address() as AddressInfo).port;

  async function deliver(body: string, token = tokens.loja, alias = 'loja', signed = body) {
    return fetch(base + '/webhooks/woovi/' + alias, { method: 'POST', body,
      headers: { 'Content-Type': 'application/json', Authorization: token,
        'x-webhook-signature': sign('RSA-SHA256', Buffer.from(signed), pair.privateKey).toString('base64') } });
  }
  assert.equal((await fetch(base + '/events')).status, 401);
  assert.equal((await deliver(raw, tokens.filial)).status, 401);
  assert.equal((await deliver(raw, tokens.loja, 'filial')).status, 401);
  assert.equal((await deliver(raw, tokens.loja, 'loja', raw.trim() + ' ')).status, 401);
  assert.equal((await deliver('{"event":"OPENPIX:CHARGE_COMPLETED","data_criacao":"2026-12-01T00:00:00Z"}')).status, 200);
  assert.equal((await deliver(JSON.stringify({ ...events, charge: null, data_criacao: '2026-12-01T00:00:00Z' }))).status, 400);
  const loja = accounts.clientFor('loja'), filial = accounts.clientFor('filial');
  assert.deepEqual(await loja.call('get_balance', {}), { count: 1 });
  assert.deepEqual(await filial.call('get_balance', {}), { count: 2 });

  const abort = new AbortController();
  t.after(() => abort.abort());
  const stream = await fetch(base + '/events?account=loja', { signal: abort.signal, headers: { Authorization: 'Bearer leitor' } });
  assert.match(stream.headers.get('content-type')!, /^text\/event-stream/);
  const reader = stream.body!.getReader();
  assert.match(Buffer.from((await reader.read()).value!).toString(), /conectado/);
  const mcp = new McpServer({ name: 'teste', version: '1' });
  registerEventTool(mcp, accounts);
  const cli = new Client({ name: 'cliente', version: '1' });
  const [a,b] = InMemoryTransport.createLinkedPair();
  await mcp.connect(a);
  await cli.connect(b);
  t.after(() => cli.close());
  const progress: string[] = [];
  const watching = cli.callTool({ name: 'watch_payment_events', arguments: { waitSeconds: 2, limit: 2 } },
    CallToolResultSchema, { onprogress: msg => progress.push(msg.message ?? '') });
  await new Promise<void>(done => setImmediate(done));

  assert.equal((await deliver(raw)).status, 200);
  assert.deepEqual(await loja.call('get_balance', {}), { count: 3 });
  assert.equal((await deliver(raw)).status, 200);
  assert.deepEqual(await loja.call('get_balance', {}), { count: 3 });
  assert.deepEqual(await filial.call('get_balance', {}), { count: 2 });
  const first = Buffer.from((await reader.read()).value!).toString();
  assert.match(first, /event: payment/);
  assert.match(first, /"value":1234/);
  assert.doesNotMatch(first, /pedido-7|privado/);
  const other = JSON.stringify({ ...events, charge: { correlationID: 'outra-conta', value: 77 } });
  assert.equal((await deliver(other, tokens.filial, 'filial')).status, 200);
  assert.equal((await deliver(JSON.stringify({ ...events, event: 'OPENPIX:CHARGE_CREATED' }))).status, 200);
  const result = await watching;
  assert.equal(result.isError, undefined);
  assert.equal(progress.length, 2);
  assert.ok(progress.every(frame => /1234/.test(frame) && !/privado|outra-conta/.test(frame)));
  const refund = { event: 'PIX_TRANSACTION_REFUND_SENT_CONFIRMED', refundTransaction: { globalID: 'reembolso-01', value: 12 } };
  assert.equal((await deliver(JSON.stringify(refund))).status, 200);
  assert.deepEqual(await loja.call('get_balance', {}), { count: 4 });
  assert.equal((await deliver(JSON.stringify(refund, null, 2))).status, 200);
  assert.deepEqual(await loja.call('get_balance', {}), { count: 4 });
  assert.equal(keyRequests, 1);
  abort.abort();
});

test('rejeita configuração de webhook com aliases indevidos, tokens fracos ou compartilhados', () => {
  const local = { call: async () => ({}) };
  const accounts = new Accounts(new Map([['loja', local], ['filial', local]]), 'loja');
  for (const value of [{ loja: 'curto' }, { extra: tokens.loja }, { loja: tokens.loja, filial: tokens.loja }]) {
    assert.throws(() => registerWebhookRoutes(express(), accounts, (_req, _res, next) => next(),
      { WOOVI_WEBHOOK_TOKENS_JSON: JSON.stringify(value) }), /tokens exclusivos/);
  }
});
