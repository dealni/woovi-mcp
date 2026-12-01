import { randomBytes } from 'node:crypto';
import { lstat, link, mkdir, open, unlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { accountAliasPattern } from './schemas.js';
import { WooviClient, SANDBOX_URL } from './woovi.js';

export class ConsentError extends Error {}

function requireValue(value: unknown, message = 'Confira os campos obrigatórios de configuração do WooviApp.'): string {
  if (typeof value !== 'string' || !/^[!-~]{1,8192}$/.test(value)) {
    throw new ConsentError(message);
  }
  return value;
}

function httpsUrl(value: string | undefined): URL {
  let url: URL;
  try { url = new URL(requireValue(value)); }
  catch { throw new ConsentError('Configure uma URL HTTPS válida para o WooviApp.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.port || url.search) {
    throw new ConsentError('As URLs do WooviApp precisam usar HTTPS sem credenciais, porta, consulta ou fragmento.');
  }
  return url;
}

export function wooviAppConfig(env: NodeJS.ProcessEnv, alias: string) {
  if (!accountAliasPattern.test(alias)) throw new ConsentError('Informe um alias de sandbox válido.');
  const dir = env.WOOVI_ACCOUNTS_DIR;
  if (!dir || !isAbsolute(dir)) throw new ConsentError('WOOVI_ACCOUNTS_DIR exige um diretório absoluto.');
  const authorization = httpsUrl(env.WOOVI_OAUTH_AUTHORIZE_URL);
  if (!authorization.hostname.endsWith('.woovi-sandbox.com')) {
    throw new ConsentError('A URL de consentimento deve pertencer ao domínio de sandbox da Woovi.');
  }
  const exchange = httpsUrl(env.WOOVI_OAUTH_EXCHANGE_URL);
  if (exchange.href !== SANDBOX_URL + '/api/v1/woovi-apps/application') {
    throw new ConsentError('Use o endpoint de troca WooviApps confirmado pela Woovi para o sandbox.');
  }
  return {
    authorization, exchange, redirect: httpsUrl(env.WOOVI_OAUTH_REDIRECT_URI),
    clientId: requireValue(env.WOOVI_OAUTH_CLIENT_ID), clientSecret: requireValue(env.WOOVI_OAUTH_CLIENT_SECRET),
    integratorId: requireValue(env.WOOVI_OAUTH_INTEGRATOR_APP_ID),
    expectedAccount: requireValue(env.WOOVI_OAUTH_ACCOUNT_ID), dir, alias,
  };
}

type Config = ReturnType<typeof wooviAppConfig>;

export function consentLink(config: Config, nonce: string): URL {
  const url = new URL(config.authorization);
  url.searchParams.set('client_id', config.clientId);
  url.searchParams.set('redirect_uri', config.redirect.href);
  url.searchParams.set('state', nonce);
  return url;
}

function authorizationCode(callback: string, config: Config, nonce: string): string {
  let url: URL;
  try { url = new URL(callback.trim()); }
  catch { throw new ConsentError('O retorno precisa ser a URL completa do redirecionamento.'); }
  if (url.origin !== config.redirect.origin || url.pathname !== config.redirect.pathname || url.username || url.password || url.hash) {
    throw new ConsentError('O endereço de retorno difere do callback cadastrado.');
  }
  const states = url.searchParams.getAll('state');
  if (states.length && (states.length !== 1 || states[0] !== nonce)) throw new ConsentError('O state difere da sessão atual.');
  if (url.searchParams.has('error')) throw new ConsentError('A empresa recusou a autorização.');
  const codes = url.searchParams.getAll('code');
  if (codes.length !== 1 || !/^[!-~]{1,2048}$/.test(codes[0])) throw new ConsentError('O retorno exige um único código válido.');
  return codes[0];
}

export async function authorizeAccount(
  config: Config, promptForCallback: (link: URL) => Promise<string>, fetcher = globalThis.fetch,
) {
  await mkdir(config.dir, { recursive: true, mode: 0o700 });
  const directory = await lstat(config.dir);
  if (!directory.isDirectory() || (directory.mode & 0o077) || directory.uid !== process.getuid?.()) {
    throw new ConsentError('Use um diretório de credenciais privado (0700), sob posse do operador.');
  }
  const target = join(config.dir, config.alias + '.appid');
  try {
    await lstat(target);
    throw new ConsentError('O alias já existe. Cadastre a nova concessão sob outro alias.');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  // Reserva exclusiva evita consumir dois códigos de uso único para o mesmo alias.
  const temp = join(config.dir, '.' + config.alias + '.pending');
  let pending;
  try { pending = await open(temp, 'wx', 0o600); }
  catch { throw new ConsentError('Já existe um consentimento pendente ou a pasta não permite gravação.'); }
  try {
    const nonce = randomBytes(32).toString('base64url');
    const code = authorizationCode(await promptForCallback(consentLink(config, nonce)), config, nonce);
    let appId: string;
    try {
      const response = await fetcher(config.exchange, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
        headers: { 'Content-Type': 'application/json', Authorization: config.integratorId },
        body: JSON.stringify({ code, client_id: config.clientId, client_secret: config.clientSecret }),
      });
      if (response.status !== 201) {
        if (response.status >= 400 && response.status < 500) {
          const detail = await response.json().catch(() => null);
          switch (detail?.error) {
            case 'invalid_client': throw new ConsentError('A Woovi recusou as credenciais do WooviApp. Confira o client ID e o segredo do cadastro sandbox.');
            case 'invalid_grant': throw new ConsentError('O código expirou, já foi usado ou é inválido. Confira as aplicações autorizadas antes de solicitar outro consentimento.');
            case 'invalid_request': throw new ConsentError('A Woovi recusou os dados da troca. Confira o cadastro e o código da sessão de consentimento.');
          }
        }
        throw new ConsentError('A troca não foi confirmada. Confira o cadastro na Woovi antes de iniciar outro consentimento.');
      }
      const body = await response.json();
      if (body?.application?.type !== 'API' || body.application.isActive !== true) {
        throw new ConsentError('A Woovi não retornou uma aplicação API ativa.');
      }
      appId = requireValue(body.application.appID, 'A aplicação foi emitida sem um AppID válido. Revise a concessão no painel da Woovi.');
    } catch (error) {
      if (error instanceof ConsentError) throw error;
      throw new ConsentError('Troca sem confirmação. Consulte as aplicações autorizadas da Woovi antes de iniciar outra.');
    }
    // O callback da Woovi pode omitir state. O operador entrega a URL neste terminal
    // e a credencial só é associada ao alias após comprovar a conta padrão esperada.
    try {
      const { accountId } = await new WooviClient({ appId, fetch: fetcher }).call('get_balance', {});
      if (accountId !== config.expectedAccount) throw new Error();
    } catch {
      throw new ConsentError('A aplicação foi emitida, mas a conta padrão esperada não foi confirmada. Revise a concessão no painel da Woovi.');
    }
    await pending.writeFile(appId + '\n', 'utf8');
    await pending.sync();
    await link(temp, target);
  } finally {
    await pending.close();
    await unlink(temp);
  }
}
