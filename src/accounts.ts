import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, type Stats } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { parseInput } from './schemas.js';
import { validateSandboxUrl, WooviClient, WooviError } from './woovi.js';

type Client = Pick<WooviClient, 'call'>;
type Result = Awaited<ReturnType<Client['call']>>;

const defaultTtlSeconds = 30;
const maxEntriesPerAccount = 256;
const aliasFormat = /^[a-z][a-z0-9_-]{0,39}$/;

export class AccountsConfigError extends Error {}

export const setupMessage = 'Nenhuma conta Woovi conectada. Configure a credencial de sandbox no servidor e reinicie o serviço.';

type CacheEntry = { value: Promise<Result>; expires: number };
type Account = { client: Client; cache: Map<string, CacheEntry> };

export class Accounts {
  readonly #accounts = new Map<string, Account>();

  constructor(
    clients: ReadonlyMap<string, Client>,
    readonly defaultAlias: string | undefined,
    private readonly ttlMs = defaultTtlSeconds * 1000,
  ) {
    for (const [alias, client] of clients) {
      if (!aliasFormat.test(alias)) throw new AccountsConfigError('Use aliases de conta com até 40 letras minúsculas, números, hífens e sublinhados, começando por letra.');
      this.#accounts.set(alias, { client, cache: new Map() });
    }
    if (defaultAlias === undefined ? clients.size > 0 : !clients.has(defaultAlias)) throw new AccountsConfigError('WOOVI_DEFAULT_ACCOUNT deve corresponder a uma conta configurada.');
  }

  static fromClient(client: Client): Accounts {
    return new Accounts(new Map([['default', client]]), 'default');
  }

  aliases(): string[] {
    return [...this.#accounts.keys()].sort();
  }

  #account(alias: string | undefined): Account {
    if (!this.#accounts.size) throw new WooviError(setupMessage, 'WOOVI_NOT_CONFIGURED');
    const account = alias && this.#accounts.get(alias);
    if (!account) throw new WooviError('Conta desconhecida. Consulte os aliases disponíveis.', 'UNKNOWN_ACCOUNT');
    return account;
  }

  invalidate(alias: string): void {
    this.#account(alias).cache.clear();
  }

  clientFor(alias = this.defaultAlias, { fresh = false } = {}): Client {
    const { client, cache } = this.#account(alias);
    return {
      call: async (name, input) => {
        if (name.startsWith('create_')) {
          cache.clear();
          try {
            return await client.call(name, input);
          } finally {
            // Leituras concorrentes podem ter consultado a Woovi antes de a escrita concluir.
            cache.clear();
          }
        }

        if (this.ttlMs === 0 || (name !== 'get_balance' && name !== 'get_customer')) {
          return client.call(name, input);
        }

        const args = parseInput(name, input);
        const key = name === 'get_balance' ? 'balance' : 'customer:' + args.id;
        const cached = cache.get(key);
        if (!fresh && cached && Date.now() < cached.expires) return structuredClone(await cached.value);

        // Uma nova leitura passa à frente de uma leitura antiga ainda em andamento.
        cache.delete(key);
        if (cache.size >= maxEntriesPerAccount) cache.delete(cache.keys().next().value!);
        const entry = { value: client.call(name, args), expires: Infinity };
        cache.set(key, entry);
        try {
          const result = await entry.value;
          entry.expires = Date.now() + this.ttlMs;
          return structuredClone(result);
        } catch (error) {
          if (cache.get(key) === entry) cache.delete(key);
          throw error;
        }
      },
    };
  }
}

function privateToOwner(stat: Stats): boolean {
  return !process.getuid || (stat.uid === process.getuid() && (stat.mode & 0o077) === 0);
}

function readAppId(directory: string, name: string): string {
  const filename = join(directory, name);
  if (!lstatSync(filename).isFile()) throw new AccountsConfigError('Cada arquivo .appid deve ser um arquivo regular privado.');
  const fd = openSync(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    const maxSize = 16 * 1024;
    if (!stat.isFile() || !privateToOwner(stat) || stat.size === 0 || stat.size > maxSize) {
      throw new AccountsConfigError('Confira o proprietário, o modo privado e o tamanho dos arquivos .appid (até 16 KiB).');
    }
    const buffer = Buffer.alloc(stat.size);
    const size = readSync(fd, buffer, 0, buffer.length, 0);
    if (size !== stat.size) throw new AccountsConfigError('Leitura incompleta do arquivo .appid.');
    return buffer.toString('utf8').replace(/\r?\n$/, '');
  } finally {
    closeSync(fd);
  }
}

function credentialsFromDirectory(directory: string): Record<string, string> {
  if (!isAbsolute(directory)) throw new AccountsConfigError('WOOVI_ACCOUNTS_DIR deve ser um caminho absoluto.');
  try {
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || !privateToOwner(stat)) {
      throw new AccountsConfigError('WOOVI_ACCOUNTS_DIR deve ser um diretório privado do usuário do serviço.');
    }
    const files = readdirSync(directory).filter(name => name.endsWith('.appid'));
    if (files.length < 1 || files.length > 100) throw new AccountsConfigError('WOOVI_ACCOUNTS_DIR deve ter entre 1 e 100 arquivos .appid.');
    return Object.fromEntries(files.map(name => [name.slice(0, -'.appid'.length), readAppId(directory, name)]));
  } catch (error) {
    if (error instanceof AccountsConfigError) throw error;
    throw new AccountsConfigError('Não foi possível ler WOOVI_ACCOUNTS_DIR com as permissões do processo.');
  }
}

export function loadAccounts(env: NodeJS.ProcessEnv): Accounts {
  const ttl = env.WOOVI_CACHE_TTL_SECONDS?.trim() || String(defaultTtlSeconds);
  if (!/^\d+$/.test(ttl) || Number(ttl) > 3600) {
    throw new AccountsConfigError('WOOVI_CACHE_TTL_SECONDS deve ser um inteiro entre 0 e 3600.');
  }
  const single = env.WOOVI_APP_ID?.trim();
  const multiple = env.WOOVI_ACCOUNTS_JSON?.trim();
  const directory = env.WOOVI_ACCOUNTS_DIR?.trim();
  const mode = env.MCP_ALLOW_UNCONFIGURED ?? 'false';
  if (mode !== 'true' && mode !== 'false') throw new AccountsConfigError('MCP_ALLOW_UNCONFIGURED aceita true ou false.');
  const sources = [single, multiple, directory].filter(Boolean).length;
  if (!sources && mode === 'true') {
    validateSandboxUrl(env.WOOVI_BASE_URL);
    return new Accounts(new Map(), env.WOOVI_DEFAULT_ACCOUNT?.trim() || undefined);
  }
  if (sources !== 1) {
    throw new AccountsConfigError('Configure somente WOOVI_APP_ID, WOOVI_ACCOUNTS_JSON ou WOOVI_ACCOUNTS_DIR.');
  }

  let credentials: Record<string, unknown> = { default: single };
  if (multiple) {
    let parsed: unknown;
    try { parsed = JSON.parse(multiple); }
    catch { throw new AccountsConfigError('WOOVI_ACCOUNTS_JSON contém JSON inválido.'); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Object.keys(parsed).length) {
      throw new AccountsConfigError('WOOVI_ACCOUNTS_JSON deve conter um objeto com aliases e AppIDs de sandbox.');
    }
    credentials = parsed as Record<string, unknown>;
  }
  if (directory) credentials = credentialsFromDirectory(directory);
  const registered = new Set<string>();
  const clients = new Map<string, Client>();
  for (const [alias, appId] of Object.entries(credentials)) {
    if (typeof appId !== 'string' || !appId || registered.has(appId) || Object.hasOwn(credentials, appId)) {
      throw new AccountsConfigError('Cada conta exige um AppID próprio e diferente dos aliases.');
    }
    registered.add(appId);
    clients.set(alias, new WooviClient({
      appId,
      baseUrl: env.WOOVI_BASE_URL,
      log: entry => console.error(JSON.stringify({ ...entry, account: alias })),
    }));
  }

  const defaultAlias = env.WOOVI_DEFAULT_ACCOUNT?.trim() || (clients.size === 1 ? [...clients.keys()][0] : '');
  return new Accounts(clients, defaultAlias, Number(ttl) * 1000);
}
