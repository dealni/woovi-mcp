import { InvalidTokenError, ServerError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { OAuthTokenVerifier } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose';

export const scope = 'woovi:sandbox';

export class HttpConfigError extends Error {}

export function httpConfig(env: NodeJS.ProcessEnv) {
  function required(name: string): string {
    const value = env[name]?.trim();
    if (!value) throw new HttpConfigError(`Configure ${name} para iniciar o transporte HTTP.`);
    return value;
  }

  function secureUrl(name: string): string {
    const value = required(name);
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      throw new HttpConfigError(`${name} deve ser uma URL HTTPS válida.`);
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new HttpConfigError(`${name} exige HTTPS, sem credenciais, consulta ou fragmento.`);
    }
    return value;
  }

  const resource = new URL(secureUrl('MCP_PUBLIC_URL'));
  if (resource.pathname !== '/mcp') throw new HttpConfigError('MCP_PUBLIC_URL deve terminar em /mcp.');
  const port = Number(env.MCP_PORT ?? 3931);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new HttpConfigError('MCP_PORT deve ser uma porta TCP válida.');
  const mode = env.MCP_OAUTH_MODE ?? 'external';
  if (!['local', 'external'].includes(mode)) throw new HttpConfigError('MCP_OAUTH_MODE deve ser local ou external.');
  if (mode === 'local') {
    return { mode: 'local' as const, resource, issuer: new URL('/', resource).href, subject: 'operador', port };
  }
  return {
    mode: 'external' as const,
    resource,
    issuer: secureUrl('MCP_OAUTH_ISSUER'),
    jwksUrl: new URL(secureUrl('MCP_OAUTH_JWKS_URL')),
    subject: required('MCP_OAUTH_SUBJECT'),
    port,
  };
}

export type HttpConfig = ReturnType<typeof httpConfig>;

export function tokenVerifier(
  config: HttpConfig,
  keys?: JWTVerifyGetKey,
): OAuthTokenVerifier {
  if (config.mode !== 'external') throw new HttpConfigError('Verificação JWT exige emissor externo.');
  const keySet = keys ?? createRemoteJWKSet(config.jwksUrl);
  return {
    async verifyAccessToken(token) {
      let claims;
      try {
        const verified = await jwtVerify(token, keySet, {
          algorithms: ['RS256', 'ES256'],
          issuer: config.issuer,
          subject: config.subject,
          audience: config.resource.href,
          typ: 'at+jwt',
          requiredClaims: ['exp', 'client_id'],
        });
        claims = verified.payload;
      } catch (error) {
        if (!(error instanceof errors.JOSEError) || error.constructor === errors.JOSEError ||
            error instanceof errors.JWKSTimeout || error instanceof errors.JWKSInvalid || error instanceof errors.JWKInvalid) {
          throw new ServerError('Não foi possível consultar as chaves do emissor.');
        }
        throw new InvalidTokenError('Token de acesso inválido ou expirado.');
      }
      if (typeof claims.client_id !== 'string' || !claims.client_id || typeof claims.exp !== 'number') {
        throw new InvalidTokenError('Token sem identificação do cliente ou validade.');
      }
      return {
        token,
        clientId: claims.client_id,
        expiresAt: claims.exp,
        scopes: typeof claims.scope === 'string' ? claims.scope.split(' ') : [],
        resource: config.resource,
      };
    },
  };
}
