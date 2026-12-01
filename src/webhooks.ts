import { createHash, createPublicKey, timingSafeEqual, verify, type KeyObject } from 'node:crypto';
import express, { type Express, type RequestHandler } from 'express';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Accounts } from './accounts.js';
import { HttpConfigError } from './auth.js';

const publicKeysUrl = 'https://api.woovi-sandbox.com/api/v1/webhook/public-keys';
const hour = 3_600_000;
const eventFields = new Map([
  ['OPENPIX:CHARGE_CREATED', 'charge'],
  ['OPENPIX:CHARGE_COMPLETED', 'charge'],
  ['OPENPIX:CHARGE_EXPIRED', 'charge'],
  ['OPENPIX:TRANSACTION_RECEIVED', 'pix'],
  ['PIX_TRANSACTION_REFUND_SENT_CONFIRMED', 'refundTransaction'],
  ['PIX_TRANSACTION_REFUND_SENT_REJECTED', 'refundTransaction'],
]);
type PaymentEvent = { id: string; event: string; receivedAt: string; value?: number };
type Listener = (event: PaymentEvent) => void;
type Channel = { listeners: Set<Listener>; seen: Map<string, number> };
const channels = new WeakMap<Accounts, Map<string, Channel>>();

function digest(value: string | Buffer) {
  return createHash('sha256').update(value).digest();
}

function subscribe(channel: Channel, listener: Listener) {
  if (channel.listeners.size >= 64) return undefined;
  channel.listeners.add(listener);
  return () => channel.listeners.delete(listener);
}

function publish(channel: Channel, message: PaymentEvent) {
  const now = Date.now();
  for (const [id, time] of channel.seen) {
    if (now - time < hour) break;
    channel.seen.delete(id);
  }
  if (channel.seen.has(message.id)) return false;
  if (channel.seen.size >= 4096) channel.seen.delete(channel.seen.keys().next().value!);
  channel.seen.set(message.id, now);
  for (const listener of channel.listeners) listener(message);
  return true;
}

function webhookTokens(raw: string | undefined, aliases: string[]) {
  const tokens = new Map<string, Buffer>();
  if (!raw?.trim()) return tokens;
  try {
    const parsed = z.record(z.string(), z.string().regex(/^[A-Za-z0-9_-]{32,200}$/)).parse(JSON.parse(raw));
    const values = new Set<string>();
    for (const [alias, token] of Object.entries(parsed)) {
      if (!aliases.includes(alias) || values.has(token)) throw new Error();
      values.add(token);
      tokens.set(alias, digest(token));
    }
  } catch {
    throw new HttpConfigError('Confira os aliases e tokens exclusivos de WOOVI_WEBHOOK_TOKENS_JSON.');
  }
  return tokens;
}

function keyLoader(fetchKeys: typeof fetch) {
  let keys: KeyObject[] = [];
  let refreshAt = 0;
  let staleUntil = 0;
  let pending: Promise<void> | undefined;
  async function refresh() {
    const response = await fetchKeys(publicKeysUrl, { redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error();
    const body = z.object({ public_keys: z.array(z.object({ key: z.string().max(8192) })).min(1).max(12) })
      .parse(await response.json());
    const parsed = body.public_keys.map(({ key }) => createPublicKey(key));
    if (parsed.some(key => key.asymmetricKeyType !== 'rsa')) throw new Error();
    keys = parsed;
    refreshAt = Date.now() + hour;
    staleUntil = refreshAt + hour;
  }
  return async () => {
    if (Date.now() >= refreshAt) {
      pending ??= refresh().catch(() => { refreshAt = Date.now() + 15_000; }).finally(() => { pending = undefined; });
      await pending;
    }
    if (!keys.length || Date.now() >= staleUntil) throw new Error('Chaves indisponíveis.');
    return keys;
  };
}

const envelope = z.object({ event: z.string(), data_criacao: z.string().optional() }).passthrough();
function summarize(body: z.infer<typeof envelope>, alias: string, raw: Buffer): PaymentEvent | undefined {
  const field = eventFields.get(body.event);
  if (!field) return undefined;
  const entity = z.record(z.string(), z.unknown()).safeParse(body[field]);
  if (!entity.success) return undefined;
  const data = entity.data;
  const stableId = [data.endToEndId, data.transactionID, data.correlationID, data.globalID, data.identifier, data.id]
    .find(id => typeof id === 'string' && id.length > 0);
  const reference = stableId ?? digest(raw).toString('hex');
  const id = digest(JSON.stringify([alias, body.event, reference])).toString('hex');
  const value = data.value;
  return { id, event: body.event, receivedAt: new Date().toISOString(),
    ...(typeof value === 'number' && Number.isSafeInteger(value) && { value }) };
}

export function registerWebhookRoutes(app: Express, accounts: Accounts, authorize: RequestHandler,
  env: NodeJS.ProcessEnv, fetchKeys: typeof fetch = fetch) {
  const tokens = webhookTokens(env.WOOVI_WEBHOOK_TOKENS_JSON, accounts.aliases());
  const byAlias = new Map<string, Channel>();
  for (const alias of tokens.keys()) byAlias.set(alias, { listeners: new Set(), seen: new Map() });
  channels.set(accounts, byAlias);
  const loadKeys = keyLoader(fetchKeys);

  app.post('/webhooks/woovi/:account', (req, res, next) => {
    const expected = tokens.get(req.params.account);
    if (!expected || !timingSafeEqual(expected, digest(req.get('Authorization') ?? ''))) {
      res.sendStatus(401);
      return;
    }
    next();
  }, express.raw({ type: 'application/json', limit: '128kb', inflate: false }), async (req, res) => {
    const signature = req.get('x-webhook-signature');
    if (!signature || !/^[A-Za-z0-9+/]{100,1024}={0,2}$/.test(signature)) return void res.sendStatus(401);
    if (!Buffer.isBuffer(req.body)) return void res.sendStatus(415);
    let keys: KeyObject[];
    try { keys = await loadKeys(); } catch { return void res.status(503).set('Retry-After', '15').end(); }
    const signatureBuffer = Buffer.from(signature, 'base64');
    if (!keys.some(key => verify('RSA-SHA256', req.body, key, signatureBuffer))) return void res.sendStatus(401);
    let body: z.infer<typeof envelope>;
    try { body = envelope.parse(JSON.parse(req.body.toString('utf8'))); } catch { return void res.sendStatus(400); }
    const alias = String(req.params.account);
    const message = summarize(body, alias, req.body);
    if (message) {
      const channel = byAlias.get(alias)!;
      if (publish(channel, message)) accounts.invalidate(alias);
    } else {
      const field = eventFields.get(body.event);
      if (field && (Object.hasOwn(body, field) || !body.data_criacao)) return void res.sendStatus(400);
    }
    res.status(200).end();
  });

  app.get('/events', authorize, (req, res) => {
    const alias = req.query.account ?? accounts.defaultAlias;
    const channel = typeof alias === 'string' ? byAlias.get(alias) : undefined;
    if (!channel) return void res.status(404).json({ error: 'Conta sem webhook configurado.' });
    const unsubscribe = subscribe(channel, message => {
      if (!res.write('id: ' + message.id + '\nevent: payment\ndata: ' + JSON.stringify(message) + '\n\n')) res.destroy();
    });
    if (!unsubscribe) return void res.status(429).set('Retry-After', '15').end();
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
    res.write(': conectado\n\n');
    const heartbeat = setInterval(() => { if (!res.write(': ativo\n\n')) res.destroy(); }, 15_000);
    const timeout = setTimeout(() => res.end(), 5 * 60_000);
    res.once('close', () => { clearInterval(heartbeat); clearTimeout(timeout); unsubscribe(); });
  });
}

export function registerEventTool(server: McpServer, accounts: Accounts) {
  server.registerTool('watch_payment_events', {
    description: 'Aguarda webhooks de pagamento novos da conta via HTTP. Notifica cada evento via progresso MCP e retorna os recebidos no intervalo.',
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    inputSchema: z.strictObject({
      account: z.string().optional().describe('Alias da conta, ou a conta padrão.'),
      waitSeconds: z.number().int().min(1).max(45).default(15).describe('Tempo máximo de espera em segundos.'),
      limit: z.number().int().min(1).max(20).default(1).describe('Número máximo de eventos a aguardar.'),
    }),
  }, async ({ account, waitSeconds, limit }, extra) => {
    const alias = account ?? accounts.defaultAlias;
    const channel = alias && channels.get(accounts)?.get(alias);
    const error = (text: string) => ({ isError: true, content: [{ type: 'text' as const, text }] });
    if (!channel) return error('Para acompanhar eventos, conecte o assistente ao MCP por HTTP e configure o webhook da conta no sandbox. Use list_accounts para conferir o alias.');
    const events: PaymentEvent[] = [];
    let sent = Promise.resolve();
    let resolve!: () => void;
    const promise = new Promise<void>(done => { resolve = done; });
    const progressToken = extra._meta?.progressToken;
    const unsubscribe = subscribe(channel, message => {
      if (events.length >= limit || extra.signal.aborted) return;
      events.push(message);
      const count = events.length;
      if (progressToken !== undefined) {
        sent = sent.then(() => extra.sendNotification({ method: 'notifications/progress',
          params: { progressToken, progress: count, total: limit, message: JSON.stringify(message) } })).catch(() => resolve());
      }
      if (count >= limit) resolve();
    });
    if (!unsubscribe) return error('Limite de assinantes atingido. Tente novamente em alguns segundos.');
    const onAbort = () => resolve();
    extra.signal.addEventListener('abort', onAbort, { once: true });
    if (extra.signal.aborted) resolve();
    const timer = setTimeout(resolve, waitSeconds * 1000);
    try { await promise; } finally {
      clearTimeout(timer);
      unsubscribe();
      extra.signal.removeEventListener('abort', onAbort);
    }
    await sent;
    const data = { account: alias, events };
    return { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] };
  });
}
