import assert from "node:assert/strict";
import test from "node:test";
import { WooviClient, WooviError } from "../src/woovi.js";
import type { ToolName } from "../src/schemas.js";

const appId = "sandbox-secret-example";
const pageInfo = { skip: 0, limit: 10, hasNextPage: false, hasPreviousPage: false };
const pix = { correlationID: "pedido/1", status: "ACTIVE", value: 1250 };
const person = { correlationID: "pessoa-1", taxID: "00000000000", name: "Pessoa Exemplo" };

test("contrato das dez operações: caminhos, argumentos, autenticação e envelopes", async () => {
  type Case = [ToolName, Record<string, unknown>, string, Record<string, unknown>, string];
  const cases: Case[] = [
    ["create_charge", { value: 1250, correlationID: "pedido/1" }, "charge", { charge: pix }, "charge"],
    ["get_charge", { correlationID: "pedido/1" }, "charge/pedido%2F1", { charge: pix }, "charge"],
    ["list_charges", { status: "ACTIVE", customer: "pessoa-1", limit: 10 }, "charge", { pageInfo, charges: [pix] }, "charges"],
    ["create_customer", person, "customer", { customer: person }, "customer"],
    ["get_customer", { id: "pessoa-1" }, "customer/pessoa-1", { customer: person }, "customer"],
    ["list_customers", { skip: 0, limit: 10, search: "exe" }, "customer", { pageInfo, customers: [person] }, "customers"],
    ["get_transactions", { type: "PAYMENT", charge: "pedido/1" }, "transaction", { pageInfo, transactions: [] }, "transactions"],
    ["get_balance", {}, "account", { accounts: [{ isDefault: true, balance: { total: 200, blocked: 50, available: 150 } }] }, "balance"],
    ["create_refund", { chargeCorrelationID: "pedido/1", correlationID: "estorno-1", value: 100 }, "charge/pedido%2F1/refund", { refund: { value: 100, status: "IN_PROCESSING", correlationID: "estorno-1" } }, "refund"],
    ["get_refund", { id: "estorno-1" }, "refund/estorno-1", { refund: { correlationID: "estorno-1", value: 100 } }, "refund"],
  ];
  for (const [name, input, path, output, key] of cases) {
    let called = 0;
    const client = new WooviClient({ appId, fetch: async (url, init) => {
      called++;
      const target = new URL(String(url));
      assert.equal(target.origin, "https://api.woovi-sandbox.com");
      assert.equal(target.pathname, "/api/v1/" + path);
      assert.equal(new Headers(init?.headers).get("authorization"), appId);
      assert.equal(init?.redirect, "manual");
      assert.ok(init?.signal);
      if (name.startsWith("create_")) {
        assert.equal(init?.method, "POST");
        const { chargeCorrelationID: _charge, ...expectedBody } = input;
        assert.deepEqual(JSON.parse(String(init.body)), expectedBody);
      } else {
        assert.equal(init?.method, "GET");
        for (const [field, value] of Object.entries(input)) {
          if (["id", "correlationID", "search"].includes(field)) assert.equal(target.searchParams.has(field), false);
          else assert.equal(target.searchParams.get(field), String(value));
        }
      }
      return Response.json(output);
    } });
    assert.ok(key in await client.call(name, input));
    assert.equal(called, 1);
  }
});

test("consulta saldo em outra página e usa exclusivamente a conta padrão", async () => {
  const skips: number[] = [];
  const client = new WooviClient({ appId, fetch: async url => {
    const skip = Number(new URL(String(url)).searchParams.get("skip"));
    skips.push(skip);
    if (skip === 0) return Response.json({ pageInfo: { skip: 0, limit: 1, hasNextPage: true }, accounts: [{ isDefault: false }] });
    return Response.json({ accounts: [{ accountId: "sandbox", isDefault: true, balance: { total: 1200, available: 1100, blocked: 100 } }] });
  } });
  assert.deepEqual(await client.call("get_balance", {}), { accountId: "sandbox", currency: "BRL", balance: { total: 1200, available: 1100, blocked: 100 } });
  assert.deepEqual(skips, [0, 1]);
});

test("busca na página pelo e-mail antes da máscara e preserva o cursor original", async () => {
  const customer = { ...person, email: "ana@exemplo.test", phone: "+55 11 90000-1234", taxID: { taxID: "00000000000" }, address: { street: "rua" }, appID: appId };
  const raw = { customers: [customer, { ...person, name: "Outra" }], pageInfo: { ...pageInfo, hasNextPage: true } };
  const client = new WooviClient({ appId, fetch: async () => Response.json(raw) });
  assert.deepEqual(await client.call("list_customers", { search: "ANA@" }), {
    customers: [{ correlationID: "pessoa-1", name: "Pessoa Exemplo", taxID: "***0000", phone: "***1234", email: "***@exemplo.test" }],
    pageInfo: raw.pageInfo,
  });
});

test("preserva dados financeiros e retira AppID ecoado, endereço e dados de pagamento do pagador", async () => {
  const entries: unknown[] = [];
  const client = new WooviClient({ appId, log: entry => entries.push(entry), fetch: async () => Response.json({
    transactions: [{ value: 200, payer: { name: "Teste " + appId, taxID: "12345678901", address: { secret: "rua" } }, pixKey: "12345678901" }],
    pageInfo,
  }) });
  const out = JSON.stringify(await client.call("get_transactions", {}));
  assert.match(out, /"value":200/);
  for (const secret of [appId, "12345678901", "rua", "pixKey"]) assert.equal(out.includes(secret), false);
  assert.deepEqual(entries, [{ event: "woovi.request", tool: "get_transactions", attempt: 1, status: 200 }]);
});

test("falhas 429 em consulta respeitam Retry-After e retentativa curta", async () => {
  let calls = 0;
  const client = new WooviClient({ appId, fetch: async () => {
    calls++;
    return calls === 1 ? new Response(null, { status: 429, headers: { "retry-after": "0" } }) : Response.json({ charge: pix });
  } });
  assert.deepEqual(await client.call("get_charge", { correlationID: "pedido/1" }), { charge: pix });
  assert.equal(calls, 2);
  const limited = new WooviClient({ appId, fetch: async () => new Response(appId, { status: 429, headers: { "retry-after": "120" } }) });
  await assert.rejects(limited.call("get_charge", { correlationID: "pedido/1" }), err => err instanceof WooviError && err.retryAfterSeconds === 120 && !err.message.includes(appId));
});

test("escritas nunca são repetidas em falha de rede, resposta inválida, 408, 429 ou 503", async () => {
  for (const response of ["network", "json", 408, 429, 503] as const) {
    let calls = 0;
    const client = new WooviClient({ appId, fetch: async () => {
      calls++;
      if (response === "network") throw new Error(appId);
      if (response === "json") return new Response("inválido");
      return new Response(appId, { status: response });
    } });
    await assert.rejects(client.call("create_charge", { value: 1250, correlationID: "teste" }),
      err => err instanceof WooviError && !err.message.includes(appId) && err.code === (response === 429 ? "RATE_LIMITED" : "WRITE_UNCONFIRMED"));
    assert.equal(calls, 1);
  }
});

test("expiração da consulta inclui leitura do corpo e retorna erro estável", async () => {
  const client = new WooviClient({ appId, timeoutMs: 5, fetch: async (_url, init) => {
    const signal = init?.signal;
    return new Response(new ReadableStream({
      start(controller) {
        const timer = setTimeout(() => controller.close(), 1_000);
        signal?.addEventListener("abort", () => { clearTimeout(timer); controller.error(new Error("timeout")); }, { once: true });
      },
    }));
  } });
  await assert.rejects(client.call("get_charge", { correlationID: "teste" }), err => err instanceof WooviError && err.code === "TIMEOUT");
});

test("valida argumentos também fora do MCP; rejeita destino alternativo e credencial inválida", async () => {
  for (const baseUrl of ["https://api.woovi.com", "https://api.woovi-sandbox.com.evil.test", "http://localhost", "https://api.woovi-sandbox.com/?secret"]) {
    assert.throws(() => new WooviClient({ appId, baseUrl }), WooviError);
  }
  assert.throws(() => new WooviClient({ appId: "linha\nnova" }), WooviError);
  let calls = 0;
  const client = new WooviClient({ appId, fetch: async () => { calls++; return Response.json({}); } });
  await assert.rejects(client.call("create_charge", { value: -1, correlationID: "x" }));
  await assert.rejects(client.call("get_charge", { correlationID: ".." }));
  assert.equal(calls, 0);
});

test("erros do provedor não vazam seu corpo nem seguem redirecionamentos", async () => {
  for (const status of [302, 400, 401, 403, 404, 409]) {
    const client = new WooviClient({ appId, fetch: async () => new Response(appId, { status }) });
    await assert.rejects(client.call("get_charge", { correlationID: "teste" }),
      err => err instanceof WooviError && err.status === status && !err.message.includes(appId));
  }
});

test("consulta individual do estorno aceita pixTransactionRefund e explicita situação desconhecida", async () => {
  const record = { value: 100, correlationID: "r-1", refundId: "n-1", returnIdentification: "d-1" };
  const client = new WooviClient({ appId, fetch: async () => Response.json({ pixTransactionRefund: record }) });
  for (const id of ["r-1", "UmVmdW5kOjEyMw=="]) {
    assert.deepEqual(await client.call("get_refund", { id }), { refund: { ...record, status: "UNKNOWN" } });
  }
});

test("consulta situação do estorno da cobrança pelo identificador exato", async () => {
  const record = { correlationID: "r-1", refundId: "n-1", status: "CONFIRMED", value: 250 };
  const client = new WooviClient({ appId, fetch: async url => {
    const path = new URL(String(url)).pathname;
    if (path === "/api/v1/refund/inexistente") return new Response(null, { status: 404 });
    assert.equal(path, "/api/v1/charge/pedido%2F1/refund");
    return Response.json({ refunds: [{ correlationID: "outro", status: "REJECTED" }, record] });
  } });
  for (const id of ["n-1", "r-1"]) {
    assert.deepEqual(await client.call("get_refund", { id, chargeCorrelationID: "pedido/1" }), { refund: record });
  }
  await assert.rejects(client.call("get_refund", { id: "inexistente", chargeCorrelationID: "pedido/1" }),
    err => err instanceof WooviError && err.code === "NOT_FOUND");
});

test("resolve o ID global do estorno e confere se ele pertence à cobrança", async () => {
  const id = "UmVmdW5kOjEyMw==";
  const record = { correlationID: "r-1", status: "CONFIRMED", value: 250 };
  const other = { ...record, correlationID: "r-2" };
  const client = new WooviClient({ appId, fetch: async url => {
    const path = new URL(String(url)).pathname;
    if (path === "/api/v1/refund/" + encodeURIComponent(id)) {
      return Response.json({ pixTransactionRefund: { correlationID: "r-1", value: 250 } });
    }
    if (path === "/api/v1/charge/pedido-1/refund") return Response.json({ refunds: [other, record] });
    if (path === "/api/v1/charge/pedido-2/refund") return Response.json({ refunds: [other] });
    throw new Error("Rota inesperada");
  } });
  assert.deepEqual(await client.call("get_refund", { id, chargeCorrelationID: "pedido-1" }), { refund: record });
  await assert.rejects(client.call("get_refund", { id, chargeCorrelationID: "pedido-2" }),
    err => err instanceof WooviError && err.code === "NOT_FOUND");
});

test("respostas 2xx com recibo ausente, divergente ou incompleto não confirmam escritas", async () => {
  const cases: [ToolName, Record<string, unknown>, unknown][] = [
    ["create_charge", { correlationID: "a", value: 10 }, { charge: {} }],
    ["create_charge", { correlationID: "a", value: 10 }, { charge: { correlationID: "b", status: "ACTIVE", value: 10 } }],
    ["create_refund", { chargeCorrelationID: "a", correlationID: "b", value: 5 }, { refund: {} }],
    ["create_customer", person, { customer: {} }],
    ["create_customer", person, { customer: { ...person, correlationID: "outra-referencia" } }],
    ["create_customer", person, { customer: { ...person, taxID: "11111111111" } }],
    ["create_customer", person, null],
  ];
  for (const [tool, input, result] of cases) {
    let count = 0;
    const client = new WooviClient({ appId, fetch: async () => { count++; return Response.json(result); } });
    await assert.rejects(client.call(tool, input), err => err instanceof WooviError && err.code === "WRITE_UNCONFIRMED");
    assert.equal(count, 1);
  }
});

test("reconhece o recibo de cadastro feito somente com nome e um contato", async () => {
  for (const contact of [{ email: "cliente@example.test" }, { phone: "+5511900002000" }]) {
    const input = { name: "Cliente de teste", ...contact };
    const client = new WooviClient({ appId, fetch: async () => Response.json({ customer: input }) });
    const { customer } = await client.call("create_customer", input);
    assert.deepEqual(customer, { name: input.name, ...(contact.email ? { email: "***@example.test" } : { phone: "***2000" }) });
  }
});


test("recusa registros vazios e identidades divergentes em consultas de recuperação", async () => {
  const cases: [ToolName, Record<string, unknown>, unknown][] = [
    ["get_charge", { correlationID: "pedido/1" }, { charge: {} }],
    ["get_charge", { correlationID: "outro" }, { charge: pix }],
    ["get_charge", { correlationID: "pedido/1" }, { charge: { ...pix, value: null } }],
    ["get_customer", { id: "pessoa-1" }, { customer: {} }],
    ["get_customer", { id: "inexistente" }, { customer: person }],
    ["get_refund", { id: "estorno" }, { pixTransactionRefund: {} }],
    ["get_refund", { id: "estorno" }, { pixTransactionRefund: { value: 5 } }],
  ];
  for (const [tool, input, output] of cases) {
    const client = new WooviClient({ appId, fetch: async () => Response.json(output) });
    await assert.rejects(client.call(tool, input), err => err instanceof WooviError && err.code === "INVALID_RESPONSE");
  }
  const client = new WooviClient({ appId, fetch: async () => Response.json({
    customer: { ...person, taxID: { taxID: "000.000.000-00", type: "BR:CPF" } },
  }) });
  assert.deepEqual((await client.call("get_customer", { id: "00000000000" })).customer, { ...person, taxID: "***0000" });
});

test("aproveita o Pix copia e cola no envelope e a grafia alternativa do identificador da transação", async () => {
  const create = new WooviClient({ appId, fetch: async () => Response.json({ charge: pix, brCode: "codigo-de-teste" }) });
  assert.deepEqual(await create.call("create_charge", { correlationID: pix.correlationID, value: pix.value }),
    { charge: { ...pix, brCode: "codigo-de-teste" } });
  const read = new WooviClient({ appId, fetch: async () => Response.json({
    transactions: [{ endToEndID: "E123", value: 15, type: "PAYMENT" }], pageInfo,
  }) });
  assert.deepEqual((await read.call("get_transactions", {})).transactions,
    [{ endToEndId: "E123", value: 15, type: "PAYMENT" }]);
});

test("a página devolvida deve corresponder à solicitada e não pode conter falha parcial do provedor", async () => {
  for (const info of [{ ...pageInfo, skip: 0 }, { ...pageInfo, skip: 10, errors: [{ message: appId }] }]) {
    const client = new WooviClient({ appId, fetch: async () => Response.json({ charges: [], pageInfo: info }) });
    await assert.rejects(client.call("list_charges", { skip: 10 }), err => err instanceof WooviError &&
      ["INVALID_RESPONSE", "INCOMPLETE_PAGE"].includes(err.code) && !err.message.includes(appId));
  }
});

test("exige listas para cobranças e transações e aceita o cliente único no envelope", async () => {
  for (const [tool, field] of [["list_charges", "charges"], ["get_transactions", "transactions"]] as const) {
    const client = new WooviClient({ appId, fetch: async () => Response.json({ [field]: {}, pageInfo }) });
    await assert.rejects(client.call(tool, {}), err => err instanceof WooviError && err.code === "INVALID_RESPONSE");
  }
  for (const customers of [person, { customer: person }, [person], [{ customer: person }]]) {
    const client = new WooviClient({ appId, fetch: async () => Response.json({ customers, pageInfo }) });
    assert.deepEqual((await client.call("list_customers", {})).customers, [{ ...person, taxID: "***0000" }]);
  }
});

test("recusa registros vazios, inclusive antes de filtrar clientes", async () => {
  for (const customers of [{}, { customer: {} }, [{ customer: {} }], { unknown: "valor" }]) {
    const client = new WooviClient({ appId, fetch: async () => Response.json({ customers, pageInfo }) });
    for (const input of [{}, { search: "exemplo" }]) {
      await assert.rejects(client.call("list_customers", input), err => err instanceof WooviError && err.code === "INVALID_RESPONSE");
    }
  }
  for (const [tool, field] of [["list_charges", "charges"], ["get_transactions", "transactions"]] as const) {
    for (const record of [{}, { customer: {} }, { charge: { customer: { unknown: true } } }, { payer: {} }]) {
      const client = new WooviClient({ appId, fetch: async () => Response.json({ [field]: [record], pageInfo }) });
      await assert.rejects(client.call(tool, {}), err => err instanceof WooviError && err.code === "INVALID_RESPONSE");
    }
  }
});

test("listagens recusam páginas maiores que o limite solicitado", async () => {
  for (const [tool, field] of [
    ["list_charges", "charges"], ["list_customers", "customers"], ["get_transactions", "transactions"],
  ] as const) {
    const client = new WooviClient({ appId, fetch: async () => Response.json({
      [field]: [{}, {}], pageInfo: { ...pageInfo, limit: 2 },
    }) });
    await assert.rejects(client.call(tool, { limit: 1 }), err => err instanceof WooviError && err.code === "INVALID_RESPONSE");
  }
});

test("produção expõe somente as consultas autorizadas e usa HTTPS na origem fixa", async () => {
  let calls = 0;
  const client = new WooviClient({ appId, productionReadOnly: true, fetch: async (url, init) => {
    assert.equal(String(url), "https://api.woovi.com/api/v1/charge/pedido%2F1");
    assert.equal(init?.method, "GET");
    calls++;
    return Response.json({ charge: pix });
  } });
  await client.call("get_charge", { correlationID: "pedido/1" });
  for (const name of ["create_charge", "create_refund", "create_customer", "list_customers", "get_refund"] as const) {
    await assert.rejects(client.call(name, {}), error => error instanceof WooviError && error.code === "READ_ONLY");
  }
  assert.equal(calls, 1);
});
