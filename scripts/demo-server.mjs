// Ponto de entrada exclusivo da demonstração. Cada processo começa com uma conta fictícia.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { register } from 'tsx/esm/api';

register();
const { createServer } = await import('../src/server.ts');
const { WooviClient } = await import('../src/woovi.ts');
const appId = 'exemplo-offline';
const charges = new Map();

async function sandboxFetch(input, init) {
  const request = new Request(input, init);
  const { pathname, origin } = new URL(request.url);
  if (origin !== 'https://api.woovi-sandbox.com' || request.headers.get('authorization') !== appId) {
    return Response.json({ error: 'Credencial fictícia ou origem incorreta' }, { status: 401 });
  }

  if (request.method === 'GET' && pathname === '/api/v1/account') {
    return Response.json({
      accounts: [{
        accountId: 'conta-demo',
        isDefault: true,
        balance: { available: 12540, blocked: 600, total: 13140 },
      }],
      pageInfo: { skip: 0, limit: 100, hasNextPage: false, hasPreviousPage: false },
    });
  }

  if (request.method === 'POST' && pathname === '/api/v1/charge') {
    const { correlationID, value } = await request.json();
    if (charges.has(correlationID)) {
      return Response.json({ error: 'Cobrança existente' }, { status: 409 });
    }
    const charge = { correlationID, value, status: 'ACTIVE' };
    charges.set(correlationID, charge);
    return Response.json({ charge }, { status: 200 });
  }

  if (request.method === 'GET' && pathname.startsWith('/api/v1/charge/')) {
    const id = decodeURIComponent(pathname.slice('/api/v1/charge/'.length));
    if (charges.has(id)) return Response.json({ charge: charges.get(id) });
  }

  return Response.json({ error: 'Recurso ausente na demonstração' }, { status: 404 });
}

const api = new WooviClient({ appId, fetch: sandboxFetch });
await createServer(api).connect(new StdioServerTransport());
