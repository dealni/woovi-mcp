import type { Server } from 'node:http';
import express, { type ErrorRequestHandler } from 'express';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { httpConfig, scope, tokenVerifier, type HttpConfig } from './auth.js';
import type { OAuthTokenVerifier } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import { installLocalOAuth } from './local-oauth.js';
import { createServer } from './server.js';
import { Accounts } from './accounts.js';
import { registerWebhookRoutes } from './webhooks.js';
import type { WooviClient } from './woovi.js';

export { HttpConfigError } from './auth.js';

type Source = Accounts | Pick<WooviClient, 'call'>;

export function createHttpApp(source: Source, config: HttpConfig, verifier?: OAuthTokenVerifier, env = process.env) {
  const accounts = source instanceof Accounts ? source : Accounts.fromClient(source);
  const app = express();
  app.disable('x-powered-by');
  app.enable('strict routing');
  const metadataUrl = new URL(getOAuthProtectedResourceMetadataUrl(config.resource));
  const metadataPaths = [metadataUrl.pathname, '/.well-known/oauth-protected-resource'];
  const publicOAuthPaths = new Set([...metadataPaths, '/.well-known/oauth-authorization-server', '/register', '/token', '/revoke']);
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const origin = req.get('Origin');
    if (req.headers.host !== config.resource.host ||
        (origin !== undefined && origin !== config.resource.origin && !publicOAuthPaths.has(req.path))) {
      res.status(403).json({ error: 'Origem ou host não autorizado.' });
      return;
    }
    next();
  });

  app.options(metadataPaths, (_req, res) => {
    res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': '*' }).status(204).end();
  });
  app.get(metadataPaths, (_req, res) => {
    res.set('Access-Control-Allow-Origin', '*').json({
      resource: config.resource.href,
      resource_name: 'Woovi Sandbox MCP',
      authorization_servers: [config.issuer],
      bearer_methods_supported: ['header'],
      scopes_supported: [scope],
    });
  });

  const oauth = config.mode === 'local' ? installLocalOAuth(app, config.resource, env) : verifier ?? tokenVerifier(config);
  const verify = requireBearerAuth({
    verifier: oauth,
    expectedResource: config.resource,
    requiredScopes: [scope],
    resourceMetadataUrl: metadataUrl.href,
  });
  const authorize = express.Router();
  authorize.use(verify, (req, res, next) => {
    // O SDK já validou a presença e a validade de expiresAt.
    const remaining = (req.auth!.expiresAt! * 1000) - Date.now();
    const timer = setTimeout(() => {
      if (res.headersSent) res.end();
      else res.status(401).set('WWW-Authenticate', `Bearer resource_metadata="${metadataUrl.href}"`).end();
    }, Math.min(remaining, 15 * 60_000));
    timer.unref();
    res.once('close', () => clearTimeout(timer));
    next();
  });
  registerWebhookRoutes(app, accounts, authorize, env);
  app.all('/mcp', authorize);
  app.post('/mcp', express.json({ limit: '100kb' }), async (req, res) => {
    res.set('X-Accel-Buffering', 'no');
    const server = createServer(accounts);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: false });
    res.once('close', () => { void server.close().catch(() => {}); });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.all('/mcp', (_req, res) => {
    res.set('Allow', 'POST').status(405).end();
  });

  const handleError: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    const errors = new Map([
      [400, 'JSON inválido.'],
      [413, 'Corpo da requisição muito grande.'],
      [415, 'Tipo ou codificação de conteúdo incompatível.'],
    ]);
    const status = errors.has(error.status) ? Number(error.status) : 500;
    const message = errors.get(status) ?? 'Falha interna no transporte MCP.';
    res.status(status).json({ jsonrpc: '2.0', error: { code: status === 400 ? -32700 : -32603, message }, id: null });
  };
  app.use(handleError);
  return app;
}

export async function startHttp(source: Source, env: NodeJS.ProcessEnv = process.env): Promise<Server> {
  const config = httpConfig(env);
  const app = createHttpApp(source, config, undefined, env);
  return new Promise((resolve, reject) => {
    const server = app.listen(config.port, '127.0.0.1', (error?: Error) => {
      if (error) reject(error);
      else resolve(server);
    });
  });
}
