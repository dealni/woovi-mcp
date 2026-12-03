import { z } from 'zod';

export const accountAliasPattern = /^[a-z][a-z0-9_-]{0,39}$/;
export const accountParameter = z.string().regex(accountAliasPattern).optional()
  .describe('Alias da conta de sandbox. Consulte list_accounts para ver as contas disponíveis e a padrão.');

const text = (max: number) => z.string().trim().min(1).max(max)
  .regex(/^[^\u0000-\u001f\u007f]+$/u, 'Use texto sem caracteres de controle.');

export const identifier = text(200).refine(id => id !== '.' && id !== '..', 'Identificador inválido.');
const correlationID = identifier.describe('Identificador estável da operação no seu sistema.');
const cents = z.number().int().positive().describe('Valor inteiro em centavos de real. R$ 12,50 equivale a 1250.');
const customer = z.strictObject({
  name: text(150).describe('Nome do cliente.'),
  taxID: z.string().regex(/^(?:\d{11}|\d{14})$/, 'Informe o CPF ou CNPJ com 11 ou 14 dígitos.').optional().describe('CPF ou CNPJ, somente dígitos.'),
  correlationID: correlationID.optional(),
  email: z.email().max(254).optional().describe('E-mail de contato.'),
  phone: z.string().regex(/^\+?[1-9]\d{7,14}$/, 'Inclua o código do país e o DDD, usando somente dígitos.').optional()
    .describe('Telefone internacional, por exemplo 5511999990000.'),
}).refine(data => Boolean(data.taxID || data.email || data.phone), 'Informe CPF/CNPJ, e-mail ou telefone do cliente.');

const pagination = {
  skip: z.number().int().nonnegative().optional().describe('Quantidade de registros a pular desde o início.'),
  limit: z.number().int().min(1).max(100).optional().describe('Quantidade máxima por página, de 1 a 100.'),
};
const dateRange = {
  start: z.iso.datetime({ offset: true }).optional().describe('Início do período em RFC 3339, incluindo o fuso horário.'),
  end: z.iso.datetime({ offset: true }).optional().describe('Fim do período em RFC 3339, incluindo o fuso horário.'),
};
function chronological({ start, end }: { start?: string | undefined; end?: string | undefined }) {
  return !start || !end || Date.parse(start) <= Date.parse(end);
}

export const schemas = {
  create_charge: z.strictObject({
    correlationID, value: cents,
    customer: customer.optional().describe('Cliente associado à cobrança.'),
    comment: text(140).optional().describe('Mensagem da cobrança exibida ao pagador.'),
    additionalInfo: z.array(z.strictObject({ key: text(50), value: text(200) })).max(10).optional()
      .describe('Metadados da cobrança em até dez pares de chave e valor.'),
  }),
  get_charge: z.strictObject({ correlationID }),
  list_charges: z.strictObject({
    ...pagination, ...dateRange,
    status: z.enum(['ACTIVE','COMPLETED','EXPIRED']).optional().describe('Estado da cobrança na Woovi.'),
    customer: identifier.optional().describe('correlationID do cliente associado à cobrança.'),
  }).refine(chronological, 'O início do período deve anteceder ou coincidir com o fim.'),
  create_customer: customer,
  get_customer: z.strictObject({ id: identifier.describe('correlationID do cliente ou CPF/CNPJ completo, sem pontuação.') }),
  list_customers: z.strictObject({
    ...pagination,
    search: text(150).optional().describe('Trecho de nome, e-mail ou correlationID. O filtro se aplica à página solicitada.'),
  }),
  get_transactions: z.strictObject({
    ...pagination, ...dateRange,
    charge: identifier.optional().describe('ID, correlationID ou transactionID da cobrança.'),
    type: z.enum(['PAYMENT','WITHDRAW','REFUND','FEE','INTERNAL_TRANSFER','BALANCE_BLOCK','BALANCE_UNBLOCK','REVERSAL'])
      .optional().describe('Tipo de movimentação na Woovi.'),
  }).refine(chronological, 'O início do período deve anteceder ou coincidir com o fim.'),
  get_balance: z.strictObject({}),
  create_refund: z.strictObject({
    chargeCorrelationID: identifier.describe('correlationID da cobrança paga que originou o Pix.'),
    correlationID: correlationID.describe('Identificador único deste reembolso, reutilizado para consultar o resultado.'),
    value: cents, comment: text(140).optional().describe('Motivo do reembolso.'),
  }),
  get_refund: z.strictObject({
    id: identifier.describe('ID ou correlationID do reembolso.'),
    chargeCorrelationID: identifier.optional().describe('Referência da cobrança original para consultar o estado do reembolso pela cobrança.'),
  }),
};

export type ToolName = keyof typeof schemas;

export function sandboxInputSchema(name: ToolName) {
  if (name === 'get_balance') return schemas.get_balance.extend({
    account: accountParameter,
    fresh: z.boolean().optional().describe('Consulte agora na Woovi e atualize o saldo em cache desta conta.'),
  });
  return schemas[name].safeExtend({ account: accountParameter });
}

/** Mesma validação para chamadas ao MCP e para uso direto do cliente REST. */
export function parseInput(name: ToolName, raw: unknown): Record<string, unknown> {
  return schemas[name].parse(raw);
}
