import { setTimeout as delay } from "node:timers/promises";
import { parseInput, type ToolName } from "./schemas.js";

export const SANDBOX_URL = "https://api.woovi-sandbox.com";
export const productionReadTools = ["get_balance", "get_charge", "list_charges", "get_transactions"] as const satisfies readonly ToolName[];
type Fields = Record<string, unknown>;

export class WooviError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status?: number,
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "WooviError";
  }
}

interface ClientOptions {
  appId: string;
  baseUrl?: string;
  productionReadOnly?: boolean;
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
  log?: (entry: { event: "woovi.request"; tool: ToolName; attempt: number; status?: number }) => void;
}

interface RequestSpec {
  path: string;
  body?: Fields;
  query?: Fields;
}

function requestFor(tool: ToolName, input: Fields): RequestSpec {
  const id = (value: unknown) => encodeURIComponent(String(value));
  switch (tool) {
    case "create_charge": return { path: "charge", body: input };
    case "get_charge": return { path: "charge/" + id(input.correlationID) };
    case "list_charges": return { path: "charge", query: input };
    case "create_customer": return { path: "customer", body: input };
    case "get_customer": return { path: "customer/" + id(input.id) };
    case "list_customers": return { path: "customer", query: { skip: input.skip, limit: input.limit } };
    case "get_transactions": return { path: "transaction", query: input };
    case "get_balance": return { path: "account", query: { skip: 0, limit: 100 } };
    case "create_refund": {
      const { chargeCorrelationID, ...body } = input;
      return { path: "charge/" + id(chargeCorrelationID) + "/refund", body };
    }
    case "get_refund": return { path: input.chargeCorrelationID
      ? "charge/" + id(input.chargeCorrelationID) + "/refund"
      : "refund/" + id(input.id) };
  }
}

function invalidResponse(): WooviError {
  return new WooviError("Resposta inesperada da Woovi. Consulte o estado da operação antes de prosseguir.", "INVALID_RESPONSE");
}

function object(value: unknown): Fields {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw invalidResponse();
  return value as Fields;
}

function isObject(value: unknown): value is Fields {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// A seleção de campos evita enviar metadados livres, endereços, credenciais e dados bancários ao assistente.
function scalars(raw: Fields, names: string[]): Fields {
  const result: Fields = {};
  for (const key of names) {
    const value = raw[key];
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") result[key] = value;
  }
  return result;
}

function masked(value: unknown): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const digits = String(value).replace(/\D/g, "");
  return digits.length > 4 ? "***" + digits.slice(-4) : "***";
}

function taxDocument(raw: Fields): string | undefined {
  const value = isObject(raw.taxID) ? raw.taxID.taxID : raw.taxID;
  return typeof value === "string" ? value.replace(/\D/g, "") : undefined;
}

function customer(raw: Fields): Fields {
  const out = scalars(raw, ["name", "correlationID", "id"]);
  const taxID = masked(isObject(raw.taxID) ? raw.taxID.taxID : raw.taxID);
  if (taxID) out.taxID = taxID;
  const phone = masked(raw.phone);
  if (phone) out.phone = phone;
  if (typeof raw.email === "string" && raw.email.includes("@")) out.email = "***@" + raw.email.split("@").pop();
  return out;
}

function charge(raw: Fields): Fields {
  const out = scalars(raw, ["id", "correlationID", "status", "value", "fee", "paidAt", "expiresDate", "dueDate",
    "createdAt", "updatedAt", "transactionID", "paymentLinkUrl", "brCode", "qrCodeImage"]);
  if (isObject(raw.customer)) out.customer = customer(raw.customer);
  return out;
}

function transaction(raw: Fields): Fields {
  const out = scalars(raw, ["id", "correlationID", "transactionID", "endToEndId", "value", "type", "status", "time", "createdAt"]);
  if (out.endToEndId === undefined && typeof raw.endToEndID === "string") out.endToEndId = raw.endToEndID;
  if (isObject(raw.charge)) out.charge = charge(raw.charge);
  if (isObject(raw.customer)) out.customer = customer(raw.customer);
  if (isObject(raw.payer)) out.payer = customer(raw.payer);
  return out;
}

function refund(raw: Fields): Fields {
  return { status: "UNKNOWN", ...scalars(raw, ["id", "correlationID", "transactionID", "endToEndId", "value", "status", "time", "createdAt", "refundId", "returnIdentification"]) };
}

function individualRefund(raw: Fields): Fields {
  const record = object(raw.pixTransactionRefund ?? raw.refund);
  // A consulta por ID global pode retornar só o correlationID e o identificador Pix.
  const hasReference = [record.correlationID, record.refundId, record.id].some(id => typeof id === "string" && id.length > 0);
  if (!Number.isSafeInteger(record.value) || !hasReference) throw invalidResponse();
  return record;
}

function checkedPageInfo(raw: Fields, skip: unknown, limit: unknown = 100): Fields {
  const info = object(raw.pageInfo);
  if (info.errors !== undefined && (!Array.isArray(info.errors) || info.errors.length > 0)) {
    throw new WooviError("A Woovi informou uma falha na paginação. Repita a consulta a partir da mesma página.", "INCOMPLETE_PAGE");
  }
  if (typeof info.hasNextPage !== "boolean" || info.skip !== (skip ?? 0) ||
      !Number.isSafeInteger(info.limit) || Number(info.limit) < 1 || Number(info.limit) > Number(limit) ||
      !Number.isSafeInteger(Number(info.skip) + Number(info.limit))) throw invalidResponse();
  return info;
}

function hasProjectedValue(fields: Fields): boolean {
  return Object.values(fields).some(value => !isObject(value) || hasProjectedValue(value));
}

function list(raw: Fields, key: string, map: (item: Fields) => Fields, input: Fields): Fields {
  const page = checkedPageInfo(raw, input.skip, input.limit);
  const items = raw[key];
  if (!Array.isArray(items) && key !== "customers") throw invalidResponse();
  // O exemplo do Redoc representa um único cliente como customers.customer.
  const records = Array.isArray(items) ? items : [items];
  if (records.length > Number(page.limit) || (page.hasNextPage && !records.length)) throw invalidResponse();

  const needle = typeof input.search === "string" ? input.search.toLocaleLowerCase("pt-BR") : undefined;
  const matches: Fields[] = [];
  for (const item of records) {
    const value = object(item);
    const record = key === "customers" && isObject(value.customer) ? value.customer : value;
    const projected = map(record);
    if (!hasProjectedValue(projected)) throw invalidResponse();
    if (!needle || [record.name, record.email, record.correlationID].some(field =>
      typeof field === "string" && field.toLocaleLowerCase("pt-BR").includes(needle))) matches.push(projected);
  }
  return { [key]: matches, pageInfo: scalars(page, ["skip", "limit", "hasNextPage", "hasPreviousPage", "totalCount"]) };
}

function paymentReceipt(raw: unknown, input: Fields): Fields {
  if (!isObject(raw) || raw.correlationID !== input.correlationID || raw.value !== input.value ||
      typeof raw.status !== "string" || !raw.status) throw uncertainWrite();
  return raw;
}

function project(tool: ToolName, raw: Fields, input: Fields): Fields {
  switch (tool) {
    case "create_charge": {
      const created = charge(paymentReceipt(raw.charge, input));
      if (!created.brCode && typeof raw.brCode === "string") created.brCode = raw.brCode;
      return { charge: created };
    }
    case "get_charge": {
      const record = object(raw.charge);
      if (![record.correlationID, record.globalID, record.id].includes(input.correlationID) || !Number.isSafeInteger(record.value) ||
          typeof record.status !== "string" || !record.status) throw invalidResponse();
      return { charge: charge(record) };
    }
    case "list_charges": return list(raw, "charges", charge, input);
    case "create_customer": {
      const created = raw.customer;
      if (!isObject(created) || typeof created.name !== "string" || !created.name) throw uncertainWrite();
      const document = taxDocument(created);
      const sameDocument = document !== undefined && document === input.taxID;
      const sameId = input.correlationID !== undefined && created.correlationID === input.correlationID;
      if ((input.taxID !== undefined && document !== undefined && !sameDocument) ||
          (input.correlationID !== undefined && created.correlationID !== undefined && !sameId)) throw uncertainWrite();
      const sameEmail = typeof created.email === "string" && typeof input.email === "string" &&
        created.email.toLowerCase() === input.email.toLowerCase();
      const samePhone = typeof created.phone === "string" && typeof input.phone === "string" &&
        created.phone.replace(/\D/g, "") === input.phone.replace(/\D/g, "");
      if (!sameDocument && !sameId && !sameEmail && !samePhone) throw uncertainWrite();
      return { customer: customer(created) };
    }
    case "get_customer": {
      const record = object(raw.customer);
      if (typeof record.name !== "string" || !record.name ||
          (record.correlationID !== input.id && taxDocument(record) !== input.id)) throw invalidResponse();
      return { customer: customer(record) };
    }
    case "list_customers": return list(raw, "customers", customer, input);
    case "get_transactions": return list(raw, "transactions", transaction, input);
    case "create_refund": return { refund: refund(paymentReceipt(raw.refund, input)) };
    case "get_refund": return { refund: refund(individualRefund(raw)) };
    default: throw invalidResponse();
  }
}

function retryDelay(value: string | null): number | undefined {
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const stamp = Date.parse(value);
  return Number.isFinite(stamp) ? Math.max(0, stamp - Date.now()) : undefined;
}

const transient = new Set([429, 502, 503, 504]);

function httpError(status: number, wait: number | undefined, write: boolean): WooviError {
  if (status === 429) {
    const seconds = wait === undefined ? undefined : Math.ceil(wait / 1000);
    const when = seconds === undefined ? "Aguarde antes de tentar novamente." : "Aguarde " + seconds + " s.";
    return new WooviError("Limite de requisições da Woovi. " + when, "RATE_LIMITED", status, seconds);
  }
  if (status === 401 || status === 403) return new WooviError("Verifique o AppID e os escopos da aplicação.", "ACCESS_DENIED", status);
  if (status === 404) return new WooviError("Registro ausente na conta consultada. Confira o identificador.", "NOT_FOUND", status);
  if (status === 409) return new WooviError("Conflito na Woovi. Consulte o identificador original antes de repetir.", "CONFLICT", status);
  if ((status === 408 || status >= 500) && write) return uncertainWrite();
  if (status >= 500) return new WooviError("API da Woovi indisponível. Tente a consulta mais tarde.", "UNAVAILABLE", status);
  return new WooviError("A Woovi recusou a operação (HTTP " + status + "). Confira os campos e o estado do registro.", "UPSTREAM_REJECTED", status);
}

function uncertainWrite(): WooviError {
  return new WooviError("A gravação ficou sem confirmação. Confira o registro na Woovi antes de repetir. Use o identificador original, se disponível.", "WRITE_UNCONFIRMED");
}

export function validateSandboxUrl(baseUrl?: string): void {
  const base = (baseUrl ?? SANDBOX_URL).replace(/\/$/, "");
  if (base !== SANDBOX_URL && base !== SANDBOX_URL + "/api/v1") {
    throw new WooviError("WOOVI_BASE_URL deve apontar para o sandbox oficial da Woovi.", "INVALID_CONFIG");
  }
}

/** Cliente independente de transporte MCP. Valores monetários são centavos de BRL. */
export class WooviClient {
  readonly #appId: string;
  readonly #origin: string;
  readonly #fetch: typeof globalThis.fetch;
  readonly #timeout: number;
  readonly #log: ClientOptions["log"];

  constructor(options: ClientOptions) {
    validateSandboxUrl(options.baseUrl);
    this.#origin = options.productionReadOnly ? "https://api.woovi.com" : SANDBOX_URL;
    if (options.productionReadOnly && options.baseUrl !== undefined) throw new WooviError("Use a origem fixa de produção.", "INVALID_CONFIG");
    if (!options.appId || !/^[!-~]+$/.test(options.appId)) throw new WooviError("Configure um AppID válido.", "INVALID_CONFIG");
    this.#appId = options.appId;
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#timeout = options.timeoutMs ?? 10_000;
    this.#log = options.log;
  }

  async call(name: ToolName, rawInput: Record<string, unknown>): Promise<Fields> {
    if (this.#origin !== SANDBOX_URL && !productionReadTools.some(tool => tool === name)) {
      throw new WooviError("Esta conexão de produção permite apenas consultar saldo, cobranças e transações.", "READ_ONLY");
    }
    const input = parseInput(name, rawInput);
    const spec = requestFor(name, input);
    let result: Fields;
    if (name === "get_balance") {
      result = await this.#balance(spec);
    } else if (name === "get_refund" && input.chargeCorrelationID) {
      result = await this.#chargeRefund(spec, input);
    } else {
      result = project(name, await this.#request(name, spec), input);
    }
    // A Woovi também pode ecoar o AppID em um campo de texto permitido.
    return JSON.parse(JSON.stringify(result, (_key: string, value: unknown) =>
      typeof value === "string" ? value.replaceAll(this.#appId, "[redigido]") : value)) as Fields;
  }

  async #chargeRefund(spec: RequestSpec, input: Fields): Promise<Fields> {
    const raw = await this.#request("get_refund", spec);
    if (!Array.isArray(raw.refunds)) throw invalidResponse();
    const refunds = raw.refunds.map(object);
    const direct = refunds.find(item => [item.correlationID, item.refundId, item.id, item.globalID].includes(input.id));
    if (direct) return { refund: refund(direct) };

    // A lista da cobrança pode omitir o ID global. Resolva-o e confirme a referência na própria lista.
    if (refunds.length) {
      const lookup = { id: input.id };
      const details = await this.#request("get_refund", requestFor("get_refund", lookup));
      const resolved = individualRefund(details);
      const match = refunds.find(item => ["correlationID", "refundId", "id"].some(key =>
        typeof resolved[key] === "string" && resolved[key] !== "" && item[key] === resolved[key]));
      if (match) return { refund: refund(match) };
    }
    throw new WooviError("Estorno não encontrado na cobrança informada.", "NOT_FOUND", 404);
  }

  async #balance(spec: RequestSpec): Promise<Fields> {
    let skip = 0;
    // Limita o trabalho quando a API anuncia páginas indefinidamente.
    for (let page = 0; page < 20; page++) {
      const raw = await this.#request("get_balance", { ...spec, query: { skip, limit: 100 } });
      if (!Array.isArray(raw.accounts)) throw invalidResponse();
      const info = raw.pageInfo === undefined ? undefined : checkedPageInfo(raw, skip);
      const account = raw.accounts.map(object).find(item => item.isDefault === true);
      if (account) {
        const balance = object(account.balance);
        if (!["total", "blocked", "available"].every(key => Number.isSafeInteger(balance[key]))) throw invalidResponse();
        return { ...scalars(account, ["accountId"]), balance: scalars(balance, ["total", "blocked", "available"]), currency: "BRL" };
      }
      if (!info) throw invalidResponse();
      if (!info.hasNextPage) break;
      skip += Number(info.limit);
    }
    throw new WooviError("Conta padrão não localizada nas páginas consultadas. Confira as contas e permissões do AppID.", "DEFAULT_ACCOUNT_NOT_FOUND");
  }

  async #request(name: ToolName, spec: RequestSpec): Promise<Fields> {
    const url = new URL("/api/v1/" + spec.path, this.#origin);
    for (const [key, value] of Object.entries(spec.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const write = spec.body !== undefined;
    for (let attempt = 1; ; attempt++) {
      const signal = AbortSignal.timeout(this.#timeout);
      try {
        const response = await this.#fetch(url, {
          method: write ? "POST" : "GET", signal, redirect: "manual",
          headers: { Authorization: this.#appId, Accept: "application/json", ...(write && { "Content-Type": "application/json" }) },
          ...(write && { body: JSON.stringify(spec.body) }),
        });
        this.#log?.({ event: "woovi.request", tool: name, attempt, status: response.status });
        if (!response.ok) {
          await response.body?.cancel();
          const wait = retryDelay(response.headers.get("retry-after"));
          if (!write && attempt === 1 && transient.has(response.status) && (wait ?? 0) <= 2_000) {
            await delay(wait ?? 250);
            continue;
          }
          throw httpError(response.status, wait, write);
        }
        let data: unknown;
        try {
          data = await response.json();
        } catch (error) {
          if (signal.aborted) throw error;
          throw write ? uncertainWrite() : invalidResponse();
        }
        if (write && !isObject(data)) throw uncertainWrite();
        return object(data);
      } catch (error) {
        if (error instanceof WooviError) throw error;
        this.#log?.({ event: "woovi.request", tool: name, attempt });
        if (write) throw uncertainWrite();
        if (attempt === 1) { await delay(250); continue; }
        throw new WooviError(signal.aborted ? "A consulta à Woovi excedeu o tempo limite." : "Falha de conexão com a Woovi. Tente mais tarde.",
          signal.aborted ? "TIMEOUT" : "NETWORK_ERROR");
      }
    }
  }
}
