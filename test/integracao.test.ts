import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('stdio atravessa servidor, cliente REST e API simulada em uma cobrança e na leitura de saldo', async () => {
  const client = new Client({ name: 'integracao', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../scripts/demo-server.mjs', import.meta.url))],
  });
  try {
    await client.connect(transport);
    assert.match(client.getInstructions() ?? '', /sandbox da Woovi.*centavos de real/);
    const prompt = await client.getPrompt({ name: 'daily_summary' });
    const summary = prompt.messages[0].content;
    assert.ok(summary.type === 'text');
    assert.ok(summary.text.includes('woovi://accounts/default/balance'));
    assert.ok(summary.text.includes('nextSkip'));
    const { tools } = await client.listTools();
    const names = new Set(tools.map(tool => tool.name));
    for (const required of [
      'create_charge', 'get_charge', 'list_charges', 'create_customer', 'get_customer', 'list_customers',
      'get_transactions', 'get_balance', 'create_refund', 'get_refund',
      'list_accounts', 'transaction_insights', 'export_transactions',
    ]) {
      assert.ok(names.has(required), required);
    }

    const accounts = await client.callTool({ name: 'list_accounts', arguments: {} });
    assert.deepEqual(accounts.structuredContent, { data: { accounts: ['default'], defaultAccount: 'default' } });

    const correlationID = 'cobranca-integracao';
    const created = await client.callTool({ name: 'create_charge', arguments: { correlationID, value: 1515 } });
    assert.ok(!created.isError);
    const retrieved = await client.callTool({ name: 'get_charge', arguments: { correlationID } });
    assert.ok(!retrieved.isError);
    assert.deepEqual(retrieved.structuredContent, {
      data: { charge: { correlationID, value: 1515, status: 'ACTIVE' } },
    });

    const missing = await client.callTool({ name: 'get_charge', arguments: { correlationID: 'ausente' } });
    assert.equal(missing.isError, true);

    const balance = await client.callTool({ name: 'get_balance', arguments: {} });
    assert.ok(!balance.isError);
    const { contents } = await client.readResource({ uri: 'woovi://account/balance' });
    const [content] = contents;
    assert.ok(content && 'text' in content);
    const resource = JSON.parse(content.text);
    assert.deepEqual(balance.structuredContent, { account: 'default', data: resource });
    assert.equal(resource.balance.available, 12540);
    assert.equal(resource.balance.total, 13140);
    assert.equal(resource.currency, 'BRL');
  } finally {
    await client.close();
  }
});
