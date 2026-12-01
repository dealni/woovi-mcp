// Sem token: verifica a descoberta e a barreira de autenticação sem consultar saldo.
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';

const [publicUrl, localPort] = process.argv.slice(2);
try {
  const resource = new URL(publicUrl);
  assert(resource.protocol === 'https:' && resource.pathname === '/mcp' && !resource.search &&
    !resource.hash && !resource.username && !resource.password, 'Informe a URL HTTPS pública terminada em /mcp.');
  if (localPort) assert(/^\d+$/.test(localPort) && +localPort > 0 && +localPort <= 65535, 'Porta inválida.');
  const origin = localPort ? 'http://127.0.0.1:' + localPort : resource.origin;
  const metadataPath = '/.well-known/oauth-protected-resource/mcp';
  const transport = localPort ? http : https;
  function check(path) {
    return new Promise((resolve, reject) => {
      const request = transport.get(origin + path, {
        headers: { host: resource.host },
        signal: AbortSignal.timeout(5000),
      }, async (response) => {
        try {
          let body = '';
          response.setEncoding('utf8');
          for await (const chunk of response) {
            body += chunk;
            if (body.length > 32_768) throw new Error('Resposta excessiva na verificação.');
          }
          resolve({ status: response.statusCode, headers: response.headers, body });
        } catch (error) {
          reject(error);
        }
      });
      request.on('error', reject);
    });
  }
  const metadata = await check(metadataPath);
  assert.equal(metadata.status, 200, 'Falha na descoberta OAuth.');
  const description = JSON.parse(metadata.body);
  assert.equal(description.resource, resource.href, 'O identificador do recurso precisa coincidir com MCP_PUBLIC_URL.');
  assert.ok(description.authorization_servers?.length > 0, 'Faltou o emissor na descoberta.');
  assert.ok(description.scopes_supported?.includes('woovi:sandbox'), 'Escopo de sandbox ausente.');
  const mcp = await check('/mcp');
  assert.equal(mcp.status, 401, 'Acesso anônimo a /mcp deve responder 401.');
  assert.ok(mcp.headers['www-authenticate']?.includes(resource.origin + metadataPath), 'Desafio OAuth inválido.');
  assert.match(mcp.headers['cache-control'] ?? '', /\bno-store\b/i, 'A resposta privada precisa de no-store.');
  const events = await check('/events');
  assert.equal(events.status, 401, 'Acesso anônimo a /events deve responder 401.');
  console.log('Descoberta OAuth e proteção de /mcp e /events confirmadas.');
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Falha na verificação.');
  process.exitCode = 1;
}
