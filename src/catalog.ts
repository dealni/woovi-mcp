import type { ToolName } from './schemas.js';

type Entry = {
  description: string;
  endpoint: string;
  example: Record<string, unknown>;
};

export const catalog = {
  create_charge: {
    description: 'Cria uma cobrança Pix no sandbox com valor em centavos e correlationID único. Se a resposta for incerta, consulte get_charge com a mesma referência.',
    endpoint: 'POST /api/v1/charge',
    example: { correlationID: 'pedido-42', value: 1250, additionalInfo: [{ key: 'origem', value: 'loja' }] },
  },
  get_charge: {
    description: 'Consulta a cobrança pelo correlationID e retorna seu estado e valor registrados na Woovi.',
    endpoint: 'GET /api/v1/charge/{correlationID}', example: { correlationID: 'pedido-42' },
  },
  list_charges: {
    description: 'Lista uma página de cobranças e aceita filtros de estado, período e cliente. Siga pageInfo para continuar.',
    endpoint: 'GET /api/v1/charge', example: { status: 'COMPLETED', limit: 10, skip: 0 },
  },
  create_customer: {
    description: 'Cadastra um cliente no sandbox pelo nome e ao menos um documento, e-mail ou telefone. Informe um correlationID para consultar o cadastro e suas cobranças depois. Se o cadastro ficar sem confirmação e você só tiver nome e contato, confira o cliente no painel da Woovi antes de repetir.',
    endpoint: 'POST /api/v1/customer', example: { name: 'Cliente de teste', taxID: '52998224725', correlationID: 'cliente-7' },
  },
  get_customer: {
    description: 'Consulta um cliente pelo correlationID ou CPF/CNPJ e devolve dados de contato mascarados.',
    endpoint: 'GET /api/v1/customer/{id}', example: { id: 'cliente-7' },
  },
  list_customers: {
    description: 'Lista clientes e procura por nome, e-mail ou correlationID dentro da página consultada. Confira pageInfo mesmo quando a busca devolver uma lista vazia.',
    endpoint: 'GET /api/v1/customer', example: { search: 'cliente', limit: 10, skip: 0 },
  },
  get_transactions: {
    description: 'Consulta uma página de movimentações Pix por período, tipo ou cobrança. Valores monetários estão em centavos.',
    endpoint: 'GET /api/v1/transaction', example: { charge: 'pedido-42', type: 'PAYMENT', limit: 10 },
  },
  get_balance: {
    description: 'Consulta o saldo da conta selecionada em centavos e informa o alias em account. Com fresh: true, atualiza o saldo diretamente na Woovi. Sem alias, consulta a conta padrão.',
    endpoint: 'GET /api/v1/account', example: {},
  },
  create_refund: {
    description: 'Solicita um reembolso para uma cobrança paga no sandbox. Informe o valor em centavos e uma referência própria do reembolso. Em caso de dúvida sobre o resultado, consulte get_refund.',
    endpoint: 'POST /api/v1/charge/{chargeCorrelationID}/refund',
    example: { chargeCorrelationID: 'pedido-42', correlationID: 'devolucao-42', value: 500 },
  },
  get_refund: {
    description: 'Consulta o reembolso pelo ID ou correlationID. Passe chargeCorrelationID para consultar seu estado pela cobrança original. UNKNOWN indica que a Woovi omitiu o estado. Uma solicitação em processamento ainda aguarda confirmação.',
    endpoint: 'GET /api/v1/refund/{id} ou GET /api/v1/charge/{chargeCorrelationID}/refund', example: { id: 'devolucao-42', chargeCorrelationID: 'pedido-42' },
  },
} satisfies Record<ToolName, Entry>;
