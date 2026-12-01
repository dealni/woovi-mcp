import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const client = new Client({ name: 'demonstracao-woovi', version: '1.0.0' });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [fileURLToPath(new URL('./demo-server.mjs', import.meta.url))],
});

async function callTool(name, args) {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError || !result.structuredContent) {
    throw new Error(`A ferramenta ${name} falhou: ${JSON.stringify(result.content)}`);
  }
  return result.structuredContent.data;
}

const brl = (cents) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  const { prompts } = await client.listPrompts();
  console.log(`Woovi MCP · demonstração offline por stdio\n${tools.length} ferramentas · ${prompts.length} prompts`);

  const { charge } = await callTool('create_charge', { correlationID: 'demo-pix-001', value: 3250 });
  console.log(`create_charge → ${charge.correlationID} · ${brl(charge.value)}`);
  const found = await callTool('get_charge', { correlationID: charge.correlationID });
  console.log(`get_charge    → ${found.charge.status}`);

  const { balance } = await callTool('get_balance', {});
  console.log(`get_balance   → ${brl(balance.available)} disponíveis · ${brl(balance.blocked)} bloqueados`);
} finally {
  await client.close();
}
