import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { catalog } from './catalog.js';
import { accountParameter, schemas, type ToolName } from './schemas.js';
import { WooviError } from './woovi.js';
import type { Accounts } from './accounts.js';

const apiReference = 'https://developers.woovi.com/en/api-redoc';
const string = { type: 'string' };
const object = { type: 'object' };
const properties = {
  value: { type: 'integer', description: 'Valor em centavos.' },
  status: string, correlationID: string, transactionID: string,
};
const charge = { type: 'object', properties };
const pix = { type: 'object', properties: { value: properties.value, status: string, endToEndId: string, type: string } };

function event(name: string, fields: Record<string, unknown>) {
  return {
    type: 'object', required: ['event'], additionalProperties: true,
    properties: { event: { const: name }, company: object, account: object, ...fields },
  };
}

const webhookSchemas = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'Eventos Pix de cobrança, recebimento e reembolso',
  description: 'Campos comuns dos envelopes publicados pela Woovi. Cada evento pode trazer propriedades adicionais.',
  $comment: apiReference,
  oneOf: [
    event('OPENPIX:CHARGE_CREATED', { charge }),
    event('OPENPIX:CHARGE_COMPLETED', { charge, pix }),
    event('OPENPIX:CHARGE_EXPIRED', { charge }),
    event('OPENPIX:TRANSACTION_RECEIVED', {
      pix, charge: { anyOf: [charge, { type: 'null' }] }, pixQrCode: { type: ['object', 'null'] },
      refunds: { type: 'array', items: object },
    }),
    event('PIX_TRANSACTION_REFUND_SENT_CONFIRMED', { refundTransaction: pix, originalTransaction: pix }),
    event('PIX_TRANSACTION_REFUND_SENT_REJECTED', { refundTransaction: pix, originalTransaction: pix, error: string }),
  ],
};

const jsonResponse = (uri: URL, data: unknown) => ({
  contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }],
});

export function registerResources(server: McpServer, accounts: Accounts) {
  function balance(name: string, uri: string, account?: string) {
    server.registerResource(name, uri, {
      description: 'Saldo da conta ' + (account ?? 'padrão') + ' no instante da leitura, em centavos.', mimeType: 'application/json',
    }, async address => {
      try {
        return jsonResponse(address, await accounts.clientFor(account, { fresh: true }).call('get_balance', {}));
      } catch (error) {
        throw new McpError(ErrorCode.InternalError,
          error instanceof WooviError ? error.message : 'Não foi possível consultar o saldo no sandbox.',
          error instanceof WooviError ? { code: error.code } : undefined);
      }
    });
  }
  balance('saldo', 'woovi://account/balance', accounts.defaultAlias);
  for (const alias of accounts.aliases()) {
    balance('saldo-' + alias, 'woovi://accounts/' + encodeURIComponent(alias) + '/balance', alias);
  }
  for (const name of Object.keys(catalog) as ToolName[]) {
    const entry = catalog[name];
    server.registerResource('doc-' + name, 'woovi://docs/' + name, {
      description: entry.description, mimeType: 'application/json',
    }, uri => jsonResponse(uri, {
      ferramenta: name, endpoint: entry.endpoint, descricao: entry.description,
      entrada: z.toJSONSchema(schemas[name].safeExtend({ account: accountParameter(accounts.aliases()) }), { io: 'input' }), exemplo: entry.example, referencia: apiReference,
    }));
  }
  server.registerResource('webhooks', 'woovi://webhooks/schemas', {
    description: 'JSON Schema dos envelopes Pix usados em cobranças, recebimentos e reembolsos.', mimeType: 'application/json',
  }, uri => jsonResponse(uri, webhookSchemas));
}
