import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { Accounts } from '../src/accounts.js';
import { createServer } from '../src/server.js';
import { WooviClient } from '../src/woovi.js';

test('cliente encontrado por nome fornece a referência para apurar pagamentos das cobranças da filial', async (t) => {
  const pageInfo = { skip: 0, limit: 100, hasNextPage: false };
  const filial = new WooviClient({
    appId: 'app-ficticio-filial',
    fetch: async (input, init) => {
      const request = new Request(input, init);
      assert.equal(request.headers.get('authorization'), 'app-ficticio-filial');
      const url = new URL(request.url);
      switch (url.pathname) {
        case '/api/v1/customer':
          return Response.json({ customers: [
            { name: 'Oficina Azul', correlationID: 'cliente-azul' },
            { name: 'Ateliê Verde', correlationID: 'cliente-verde' },
          ], pageInfo });
        case '/api/v1/charge':
          assert.equal(url.searchParams.get('customer'), 'cliente-azul');
          assert.equal(url.searchParams.get('status'), 'COMPLETED');
          return Response.json({ charges: [
            { correlationID: 'pedido-100', value: 870, status: 'COMPLETED' },
            { correlationID: 'pedido-101', value: 370, status: 'COMPLETED' },
          ], pageInfo });
        case '/api/v1/transaction': {
          const charge = url.searchParams.get('charge');
          assert.ok(charge === 'pedido-100' || charge === 'pedido-101');
          assert.equal(url.searchParams.get('type'), 'PAYMENT');
          return Response.json({ transactions: [{ type: 'PAYMENT', value: charge === 'pedido-100' ? 870 : 370 }], pageInfo });
        }
        default: throw new Error('Rota inesperada');
      }
    },
  });
  const matriz = new WooviClient({ appId: 'app-ficticio-matriz', fetch: () => assert.fail('A conta padrão foi consultada') });
  const accounts = new Accounts(new Map([['matriz', matriz], ['filial', filial]]), 'matriz');
  const server = createServer(accounts);
  const client = new Client({ name: 'teste-composicao', version: '1' });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(() => client.close());

  async function call(name: string, args: Record<string, unknown>) {
    const response = await client.callTool({ name, arguments: { ...args, account: 'filial' } }, CallToolResultSchema);
    assert.ok(!response.isError);
    return z.object({ data: z.record(z.string(), z.unknown()) }).parse(response.structuredContent).data;
  }

  const references = z.array(z.object({ correlationID: z.string() }));
  const { customers } = z.object({ customers: references }).parse(await call('list_customers', { search: 'oficina' }));
  assert.equal(customers.length, 1);
  const { charges } = z.object({ charges: references }).parse(await call('list_charges', {
    customer: customers[0].correlationID, status: 'COMPLETED',
  }));
  let paid = 0n;
  for (const charge of charges) {
    const summary = z.object({
      complete: z.literal(true),
      byType: z.array(z.object({ type: z.literal('PAYMENT'), totalValueCents: z.string() })),
    }).parse(await call('transaction_insights', { charge: charge.correlationID, type: 'PAYMENT' }));
    paid += BigInt(summary.byType[0].totalValueCents);
  }
  assert.equal(paid, 1240n);
});
