import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { Accounts } from './accounts.js';
import { accountParameter, schemas } from './schemas.js';
import { WooviError, type WooviClient } from './woovi.js';

type AccountsView = Pick<Accounts, 'clientFor' | 'defaultAlias'>;
const common = schemas.get_transactions.safeExtend({
  account: accountParameter,
  maxPages: z.number().int().min(1).max(25).default(5).describe('Limite de páginas por execução (1 a 25).'),
});
const exportInput = common.safeExtend({
  mode: z.enum(['page', 'stream']).default('page').describe('page devolve uma página; stream envia páginas nas notificações de progresso MCP.'),
});
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const pageSchema = z.object({
  transactions: z.array(z.record(z.string(), z.unknown())),
  pageInfo: z.object({ skip: z.number().int().nonnegative(), limit: z.number().int().min(1).max(100), hasNextPage: z.boolean() }),
});

async function readPage(client: Pick<WooviClient, 'call'>, filters: Record<string, unknown>, skip: number, limit: number, signal: AbortSignal) {
  signal.throwIfAborted();
  const result = await client.call('get_transactions', { ...filters, skip, limit });
  signal.throwIfAborted();
  const parsed = pageSchema.safeParse(result);
  if (!parsed.success || parsed.data.pageInfo.skip !== skip || parsed.data.pageInfo.limit > limit) {
    throw new WooviError('Paginação inválida na resposta da Woovi.', 'INVALID_RESPONSE');
  }
  const { transactions, pageInfo } = parsed.data;
  const nextSkip = skip + pageInfo.limit;
  if (transactions.length > pageInfo.limit || (pageInfo.hasNextPage && (!transactions.length || !Number.isSafeInteger(nextSkip)))) {
    throw new WooviError('Página inconsistente na resposta da Woovi.', 'INVALID_RESPONSE');
  }
  return { transactions, nextSkip: pageInfo.hasNextPage ? nextSkip : null };
}

function result(data: Record<string, unknown>, isError = false): CallToolResult {
  const structuredContent = { data };
  return { isError, structuredContent, content: [{ type: 'text', text: JSON.stringify(structuredContent) }] };
}

function failure(error: unknown) {
  return error instanceof WooviError
    ? { code: error.code, message: error.message, retryAfterSeconds: error.retryAfterSeconds }
    : { code: 'QUERY_INTERRUPTED', message: 'Consulta interrompida. Retome a partir da última página recebida.' };
}

// Exportações mantêm apenas colunas de conciliação. Dados cadastrais e QR Codes
// pertencem às ferramentas de consulta individual.
function exportRow(row: Record<string, unknown>) {
  const entry: Record<string, string | number> = {};
  for (const field of ['id', 'transactionID', 'endToEndId', 'correlationID', 'time', 'createdAt', 'type', 'status', 'value']) {
    const value = row[field];
    if (typeof value === 'string' || typeof value === 'number') entry[field] = value;
  }
  const charge = row.charge;
  if (charge && typeof charge === 'object' && 'correlationID' in charge && typeof charge.correlationID === 'string') {
    entry.chargeCorrelationID = charge.correlationID;
  }
  return entry;
}

export function registerAnalytics(server: McpServer, accounts: AccountsView) {
  server.registerTool('export_transactions', {
    description: 'Exporta as movimentações filtradas da conta, em páginas NDJSON. Retome com skip igual ao nextSkip da última página. Com mode=stream e token de progresso MCP, envia os registros à medida que cada página chega.',
    inputSchema: exportInput, annotations,
  }, async ({ account = accounts.defaultAlias, mode, maxPages, skip = 0, limit = 50, ...filters }, extra) => {
    const startSkip = skip;
    const token = extra._meta?.progressToken;
    const delivery = mode === 'stream' && token !== undefined ? 'stream' : 'page';
    let pages = 0;
    let records = 0;
    let selectedAccount: string | undefined;
    try {
      const client = accounts.clientFor(account);
      selectedAccount = account;
      while (pages < maxPages) {
        const page = await readPage(client, filters, skip, limit, extra.signal);
        const ndjson = page.transactions.map(row => JSON.stringify(exportRow(row))).join('\n');
        const chunk = { account, skip, nextSkip: page.nextSkip, records: page.transactions.length, ndjson };
        if (delivery === 'page') {
          return result({ ...chunk, mode: delivery, complete: page.nextSkip === null });
        }
        await extra.sendNotification({ method: 'notifications/progress', params: {
          progressToken: token!, progress: pages + 1, message: JSON.stringify(chunk),
        } });
        pages++;
        records += page.transactions.length;
        if (page.nextSkip === null) return result({ account, mode: delivery, startSkip, nextSkip: null, pages, records, complete: true });
        skip = page.nextSkip;
      }
      return result({ account, mode: delivery, startSkip, nextSkip: skip, pages, records, complete: false });
    } catch (error) {
      return result({ account: selectedAccount, mode: delivery, startSkip, nextSkip: skip, pages, records, complete: false, error: failure(error) }, true);
    }
  });

  server.registerTool('transaction_insights', {
    description: 'Calcula contagem e soma dos valores registrados por tipo de transação, em centavos. Indica o período consultado, páginas restantes e valores ausentes. Para analisar um período, informe start e end.',
    inputSchema: common, annotations,
  }, async ({ account = accounts.defaultAlias, maxPages, skip = 0, limit = 100, ...filters }, extra) => {
    const startSkip = skip;
    const groups = new Map<string, { count: number; sum: bigint; missingValues: number }>();
    let pages = 0;
    let rows = 0;
    let nextSkip: number | null = skip;
    let error;
    let selectedAccount: string | undefined;
    try {
      const client = accounts.clientFor(account);
      selectedAccount = account;
      while (nextSkip !== null && pages < maxPages) {
        const page = await readPage(client, filters, nextSkip, limit, extra.signal);
        for (const row of page.transactions) {
          const type = typeof row.type === 'string' && row.type ? row.type : 'SEM_TIPO';
          const group = groups.get(type) ?? { count: 0, sum: 0n, missingValues: 0 };
          group.count++;
          if (typeof row.value === 'number' && Number.isSafeInteger(row.value)) group.sum += BigInt(row.value);
          else group.missingValues++;
          groups.set(type, group);
        }
        pages++;
        rows += page.transactions.length;
        nextSkip = page.nextSkip;
      }
    } catch (cause) {
      error = failure(cause);
    }
    const byType = Array.from(groups, ([type, group]) => ({
      type, count: group.count, missingValues: group.missingValues,
      totalValueCents: group.missingValues ? null : group.sum.toString(),
    }));
    return result({ account: selectedAccount, period: { start: filters.start, end: filters.end }, currency: 'BRL', startSkip, nextSkip, pages, rows,
      complete: nextSkip === null, byType, error }, error !== undefined);
  });
}
