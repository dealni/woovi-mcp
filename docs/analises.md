# Análises e exportações

`transaction_insights` e `export_transactions` consultam as movimentações da conta selecionada em `GET /api/v1/transaction`. Aceitam os filtros `start`, `end`, `charge` e `type` de `get_transactions`. Use `account` para selecionar uma conta pelo alias. Omitir o campo seleciona a conta padrão. [Contrato de transações Woovi](https://developers.woovi.com/en/api-redoc#tag/transactions) · [Exemplo de movimentação da Woovi](https://developers.woovi.com/docs/transaction/transaction-how-to-get-withdrawal-report)

## Resumir um período

Peça ao assistente “Na conta filial, qual foi o volume de movimentações de cada tipo em 30 de novembro?”. A chamada correspondente usa o intervalo com fuso horário explícito.

```json
{
  "account": "filial",
  "start": "2026-11-30T00:00:00-03:00",
  "end": "2026-11-30T23:59:59.999-03:00",
  "limit": 100,
  "maxPages": 10
}
```

A resposta informa quantas linhas foram lidas e agrupa as contagens por tipo. Por exemplo, duas movimentações `PAYMENT` de R$ 1,00 e R$ 2,99 produzem `{"type":"PAYMENT","count":2,"totalValueCents":"399","missingValues":0}`. A soma é uma string de centavos para preservar o valor exato. Quando uma linha do grupo tem valor ausente ou inválido, `missingValues` aumenta e `totalValueCents` fica `null`. O saldo disponível da conta pode ser consultado com `get_balance`.

`complete: true` indica que a Woovi encerrou a paginação a partir do `startSkip` solicitado. `complete: false` indica que ainda há páginas ou que a consulta foi interrompida. Para continuar, repita os mesmos filtros e a mesma conta com `skip` igual a `nextSkip`. Some as contagens e valores de cada lote preservando os valores ausentes. Uma falha da Woovi inclui o erro e os totais parciais das páginas já consultadas.

## Exportar os registros

O modo padrão `page` devolve uma página por chamada em `data.ndjson`, com um objeto JSON por linha. As colunas incluem identificadores de transação, referência da cobrança, horário, tipo, estado e valor, conforme disponibilizados pela Woovi. Cada página informa `nextSkip`. A Woovi permite até 100 transações por página. O servidor respeita o limite escolhido e informa erro se a API indicar uma página maior. [Paginação da API](https://developers.woovi.com/docs/transaction/transaction-how-to-paginate-api)

```json
{"account":"filial","type":"PAYMENT","mode":"page","skip":0,"limit":50}
```

Use `stream` em clientes que leem cada notificação de progresso. Em uma interface que apenas exibe ou descarta o progresso, use `page` para receber os dados no resultado da ferramenta. O campo `message` transporta o JSON da página por convenção deste servidor. [Progresso no MCP](https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/progress)

No modo `stream`, o cliente MCP pede notificações com `_meta.progressToken`. O SDK TypeScript envia esse token ao receber `onprogress`. O exemplo abaixo usa um `client` já conectado e grava cada lote conforme chega. A saída padrão fica reservada às linhas de dados.

```js
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';

const filters = {
  account: 'filial',
  start: '2026-11-30T00:00:00-03:00',
  end: '2026-11-30T23:59:59.999-03:00',
};
let skip = 0;
while (skip !== null) {
  const response = await client.callTool({
    name: 'export_transactions',
    arguments: { ...filters, mode: 'stream', skip, limit: 50, maxPages: 5 },
  }, CallToolResultSchema, {
    timeout: 120000,
    resetTimeoutOnProgress: true,
    onprogress(event) {
      const page = JSON.parse(event.message);
      if (page.ndjson) process.stdout.write(page.ndjson + '\n');
    },
  });
  const batch = response.structuredContent.data;
  if (response.isError) throw new Error(batch.error.message + ' Retome em skip=' + batch.nextSkip);
  skip = batch.nextSkip;
}
```

Cada notificação traz `account`, `skip`, `nextSkip`, `records` e `ndjson`. Uma chamada transmite até 25 páginas, com padrão de cinco. O retorno final informa os contadores de envio e o deslocamento para continuar. A confirmação de que cada página foi gravada fica com o cliente. Quando o cliente pede streaming e omite o token de progresso, a ferramenta entrega a primeira página no retorno com `mode: "page"`.

Guarde o `nextSkip` de cada página após persistir suas linhas. Em caso de cancelamento ou perda da conexão, retome a partir desse último ponto salvo. O servidor verifica o cancelamento entre consultas. Uma consulta já enviada à Woovi permanece limitada pelo timeout do cliente REST.

A paginação da Woovi usa deslocamento. Alterações na lista durante a leitura podem fazer um registro reaparecer ou mudar de página. Para conciliar pagamentos, prefira um período encerrado, fixe os filtros na retomada e confira os identificadores das transações exportadas.
