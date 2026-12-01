import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { chmodSync, lstatSync } from 'node:fs';
import { isIP } from 'node:net';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { dirname, isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import express, { type Response } from 'express';
import { mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import type { OAuthServerProvider, AuthorizationParams } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';
import { InvalidClientMetadataError, InvalidGrantError, InvalidRequestError, InvalidScopeError, InvalidTargetError, InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { scope, HttpConfigError } from './auth.js';

const derive = promisify(scrypt);
const random = () => randomBytes(32).toString('base64url');
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const now = () => Math.floor(Date.now() / 1000);
const cookie = '__Host-woovi-consent';
const cookieOptions = { secure: true, httpOnly: true, sameSite: 'strict' as const, path: '/' };
const grantLifetime = 30 * 86_400;
const accessLifetime = 900;
const escape = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

interface Grant {
  client: string;
  redirect: string;
  challenge: string;
  state?: string;
  family: string;
}

function validateRedirect(value: string) {
  const url = new URL(value);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  return value.length <= 2048 && !url.hash && !url.username && !url.password &&
    (url.protocol === 'https:' || (loopback && url.protocol === 'http:'));
}

export function installLocalOAuth(app: express.Express, resource: URL, env: NodeJS.ProcessEnv) {
  const passwordHash = env.MCP_OPERATOR_PASSWORD_HASH ?? '';
  const filename = env.MCP_OAUTH_DATABASE ?? '';
  if (!/^[a-f0-9]{32}:[a-f0-9]{128}$/.test(passwordHash)) throw new HttpConfigError('Configure o hash da senha do operador.');
  if (!isAbsolute(filename)) throw new HttpConfigError('MCP_OAUTH_DATABASE exige caminho absoluto para SQLite.');
  const parent = lstatSync(dirname(filename));
  if (!parent.isDirectory() || (parent.mode & 0o077) || parent.uid !== process.getuid?.()) {
    throw new HttpConfigError('A pasta OAuth exige modo 0700 e propriedade do usuário do serviço.');
  }
  const db = new DatabaseSync(filename);
  chmodSync(filename, 0o600);
  db.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS clients (id TEXT PRIMARY KEY, data TEXT NOT NULL, touched INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS grants (digest TEXT PRIMARY KEY, kind TEXT NOT NULL, data TEXT NOT NULL, family TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS grants_family ON grants(family);
    CREATE INDEX IF NOT EXISTS grants_expiry ON grants(expires);
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  // A troca da credencial administrativa encerra todas as concessões existentes.
  const binding = hash(resource.href + '\n' + passwordHash);
  if (db.prepare("SELECT value FROM settings WHERE key='binding'").get()?.value !== binding) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec('DELETE FROM grants');
      db.prepare("INSERT OR REPLACE INTO settings VALUES ('binding', ?)").run(binding);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  const lookup = db.prepare('SELECT data, expires, kind FROM grants WHERE digest=? AND expires>?');
  const add = db.prepare('INSERT INTO grants VALUES (?,?,?,?,?)');
  function save(value: string, kind: string, grant: Grant, expires: number) {
    add.run(hash(value), kind, JSON.stringify(grant), grant.family, expires);
  }
  function read(value: string, kind: string, client?: string) {
    const row = lookup.get(hash(value), now());
    if (!row) throw new InvalidGrantError('Concessão expirada ou inválida.');
    const grant = JSON.parse(String(row.data)) as Grant;
    if (client && grant.client !== client) throw new InvalidGrantError('Concessão inválida para este cliente.');
    if (row.kind !== kind) {
      if (row.kind === 'spent' && kind === 'refresh' && client === grant.client) {
        db.prepare('DELETE FROM grants WHERE family=?').run(grant.family);
      }
      throw new InvalidGrantError('Concessão inválida ou já utilizada.');
    }
    return { grant, expires: Number(row.expires) };
  }
  function restrict(scopes?: string[], target?: URL) {
    if (target && target.href !== resource.href) throw new InvalidTargetError('A audiência solicitada é inválida.');
    if (scopes?.some(s => s !== scope)) throw new InvalidScopeError('Escopo indisponível.');
  }
  function issue(previous: string, grant: Grant, refreshUntil: number, rotating: boolean) {
    const access = random(), refresh = random();
    db.exec('BEGIN IMMEDIATE');
    try {
      if (rotating) db.prepare("UPDATE grants SET kind='spent' WHERE digest=?").run(hash(previous));
      else db.prepare('DELETE FROM grants WHERE digest=?').run(hash(previous));
      const ttl = Math.min(accessLifetime, refreshUntil - now());
      if (ttl <= 0) throw new InvalidGrantError('Concessão expirada.');
      save(access, 'access', grant, now() + ttl);
      save(refresh, 'refresh', grant, refreshUntil);
      db.exec('COMMIT');
      return { access_token: access, token_type: 'Bearer', expires_in: ttl, refresh_token: refresh, scope };
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function prune() {
    db.prepare('DELETE FROM grants WHERE expires <= ?').run(now());
    db.prepare('DELETE FROM clients WHERE touched < ?').run(now() - grantLifetime - 86_400);
  }
  const provider: OAuthServerProvider = {
    clientsStore: {
      getClient(id) {
        const row = db.prepare('SELECT data FROM clients WHERE id=?').get(id);
        return row ? JSON.parse(String(row.data)) as OAuthClientInformationFull : undefined;
      },
      registerClient(info) {
        if (!info.redirect_uris.length || info.redirect_uris.length > 10 || !info.redirect_uris.every(validateRedirect) ||
            (info.token_endpoint_auth_method && !['none', 'client_secret_post'].includes(info.token_endpoint_auth_method))) {
          throw new InvalidClientMetadataError('Informe callback HTTPS ou loopback e autenticação de cliente suportada.');
        }
        prune();
        const client: OAuthClientInformationFull = {
          ...info, client_id: random(), client_id_issued_at: now(),
          token_endpoint_auth_method: info.token_endpoint_auth_method ?? 'client_secret_post',
        };
        db.prepare('INSERT INTO clients VALUES (?,?,?)').run(client.client_id, JSON.stringify(client), now());
        return client;
      },
    },
    async authorize(client, params: AuthorizationParams, res: Response) {
      restrict(params.scopes, params.resource);
      if (!/^[A-Za-z0-9_-]{43}$/.test(params.codeChallenge) || (params.state?.length ?? 0) > 2048) {
        throw new InvalidRequestError('Informe um desafio PKCE S256 válido e um state de até 2048 caracteres.');
      }
      prune();
      const nonce = random();
      save(nonce, 'consent', {
        client: client.client_id, redirect: params.redirectUri, state: params.state,
        challenge: params.codeChallenge, family: random(),
      }, now() + 300);
      db.prepare('UPDATE clients SET touched=? WHERE id=?').run(now(), client.client_id);
      res.cookie(cookie, nonce, { ...cookieOptions, maxAge: 300_000 });
      res.set({ 'Content-Security-Policy': `default-src 'none'; form-action 'self' ${new URL(params.redirectUri).origin}; frame-ancestors 'none'; base-uri 'none'`, 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY' });
      res.type('html').send(`<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Autorizar o Woovi MCP</title><main>
<h1>Autorizar acesso ao sandbox Woovi</h1><p>O cliente <strong>${escape(client.client_name || client.client_id)}</strong> pede acesso a consultas, cobranças e reembolsos das contas configuradas.</p>
<p>Confira o endereço que receberá a autorização: <code>${escape(params.redirectUri)}</code>.</p>
<form method="post" action="/oauth/consent"><input type="hidden" name="nonce" value="${nonce}"><label>Senha do operador <input type="password" name="password" maxlength="256" autocomplete="current-password"></label>
<button type="submit">Autorizar cliente</button><button type="submit" name="deny" value="1">Recusar</button></form></main></html>`);
    },
    async challengeForAuthorizationCode(client, code) { return read(code, 'code', client.client_id).grant.challenge; },
    async exchangeAuthorizationCode(client, code, _verifier, redirect, target) {
      restrict(undefined, target);
      const { grant } = read(code, 'code', client.client_id);
      if (redirect !== undefined && redirect !== grant.redirect) throw new InvalidGrantError('O callback difere da autorização.');
      return issue(code, grant, now() + grantLifetime, false);
    },
    async exchangeRefreshToken(client, token, scopes, target) {
      restrict(scopes, target);
      const { grant, expires } = read(token, 'refresh', client.client_id);
      return issue(token, grant, expires, true);
    },
    async verifyAccessToken(token) {
      try {
        const { grant, expires } = read(token, 'access');
        return { token, clientId: grant.client, expiresAt: expires, scopes: [scope], resource, extra: { subject: 'operador' } };
      } catch { throw new InvalidTokenError('Token inválido, expirado ou revogado.'); }
    },
    async revokeToken(client, request) {
      const row = lookup.get(hash(request.token), now());
      if (row && ['access', 'refresh', 'spent'].includes(String(row.kind))) {
        const grant = JSON.parse(String(row.data)) as Grant;
        if (grant.client === client.client_id) db.prepare('DELETE FROM grants WHERE family=?').run(grant.family);
      }
    },
  };

  // A origem escuta em loopback. O túnel da Cloudflare define CF-Connecting-IP.
  function keyGenerator(req: express.Request) {
    const address = req.get('CF-Connecting-IP');
    return address && isIP(address) ? ipKeyGenerator(address) : ipKeyGenerator(req.socket.remoteAddress || '127.0.0.1');
  }
  const consentLimit = rateLimit({ keyGenerator, limit: 12, windowMs: 300_000, standardHeaders: true, legacyHeaders: false });
  const [salt, expected] = passwordHash.split(':').map(v => Buffer.from(v, 'hex'));
  app.post('/oauth/consent', consentLimit, express.urlencoded({ extended: false, limit: '4kb' }), async (req, res) => {
    const nonce = req.body?.nonce;
    if (req.get('Origin') !== resource.origin || typeof nonce !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(nonce) ||
        !req.get('Cookie')?.split(/;\s*/).includes(cookie + '=' + nonce)) {
      res.status(403).send('Abra uma solicitação de autorização no assistente.'); return;
    }
    let grant: Grant;
    try { grant = read(nonce, 'consent').grant; } catch { res.status(400).send('Pedido expirado. Reinicie a conexão.'); return; }
    res.set('Referrer-Policy', 'no-referrer');
    const redirect = new URL(grant.redirect);
    if (grant.state) redirect.searchParams.set('state', grant.state);
    if (req.body.deny === '1') {
      db.prepare('DELETE FROM grants WHERE digest=?').run(hash(nonce));
      redirect.searchParams.set('error', 'access_denied');
    } else {
      const password = req.body.password;
      if (typeof password !== 'string' || password.length > 256 ||
          !timingSafeEqual(expected, await derive(password, salt, 64) as Buffer)) {
        res.status(403).send('Senha incorreta. Volte à solicitação no navegador para tentar novamente.'); return;
      }
      // A derivação é assíncrona; o nonce deve continuar válido e ser consumido uma única vez.
      const removed = db.prepare("DELETE FROM grants WHERE digest=? AND kind='consent' AND expires>?").run(hash(nonce), now());
      if (!removed.changes) { res.status(400).send('Pedido expirado ou já utilizado.'); return; }
      const code = random();
      save(code, 'code', grant, now() + 90);
      redirect.searchParams.set('code', code);
    }
    res.clearCookie(cookie, cookieOptions).redirect(303, redirect.href);
  });
  app.use(mcpAuthRouter({ provider, issuerUrl: new URL('/', resource), resourceServerUrl: resource,
    resourceName: 'Woovi Sandbox MCP', scopesSupported: [scope],
    authorizationOptions: { rateLimit: { keyGenerator } }, tokenOptions: { rateLimit: { keyGenerator } },
    revocationOptions: { rateLimit: { keyGenerator } }, clientRegistrationOptions: { rateLimit: { keyGenerator } } }));
  return provider;
}
