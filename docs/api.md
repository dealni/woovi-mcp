# Cliente do sandbox Woovi

As operações usam HTTPS no sandbox oficial, com o AppID no cabeçalho `Authorization` e valores monetários em centavos de real. A URL aceita a origem sozinha ou com o sufixo `/api/v1`. O cliente codifica identificadores de caminho e monta filtros com `URLSearchParams`. [Referência REST](https://developers.woovi.com/api-redoc) · [Escopos de aplicação](https://developers.woovi.com/docs/apis/api-scopes)

| Ferramenta | Método e rota após `/api/v1` | Entrada de exemplo | Exemplo de retorno do cliente |
| --- | --- | --- | --- |
| `create_charge` | POST `/charge` | `{"correlationID":"pedido-42","value":1250,"additionalInfo":[{"key":"Pedido","value":"42"}]}` | `{"charge":{"correlationID":"pedido-42","status":"ACTIVE","value":1250}}` |
| `get_charge` | GET `/charge/{correlationID}` | `{"correlationID":"pedido-42"}` | `{"charge":{"correlationID":"pedido-42","status":"COMPLETED","value":1250}}` |
| `list_charges` | GET `/charge` | `{"status":"COMPLETED","customer":"cliente-42","limit":10}` | `{"charges":[],"pageInfo":{"skip":0,"limit":10,"hasNextPage":false}}` |
| `create_customer` | POST `/customer` | `{"name":"Pessoa de teste","taxID":"52998224725","correlationID":"cliente-42"}` | `{"customer":{"name":"Pessoa de teste","taxID":"***4725","correlationID":"cliente-42"}}` |
| `get_customer` | GET `/customer/{id}` | `{"id":"cliente-42"}` | `{"customer":{"correlationID":"cliente-42","name":"Pessoa de teste"}}` |
| `list_customers` | GET `/customer` | `{"search":"pessoa","skip":0,"limit":10}` | `{"customers":[],"pageInfo":{"skip":0,"limit":10,"hasNextPage":true}}` |
| `get_transactions` | GET `/transaction` | `{"charge":"pedido-42","type":"PAYMENT","limit":10}` | `{"transactions":[{"type":"PAYMENT","value":1250}],"pageInfo":{"skip":0,"limit":10,"hasNextPage":false}}` |
| `get_balance` | GET `/account` | `{}` | `{"accountId":"conta-teste","currency":"BRL","balance":{"total":1250,"available":1200,"blocked":50}}` |
| `create_refund` | POST `/charge/{chargeCorrelationID}/refund` | `{"chargeCorrelationID":"pedido-42","correlationID":"estorno-42","value":500}` | `{"refund":{"correlationID":"estorno-42","status":"IN_PROCESSING","value":500}}` |
| `get_refund` | GET `/refund/{id}` ou `/charge/{chargeCorrelationID}/refund` | `{"id":"estorno-42","chargeCorrelationID":"pedido-42"}` | `{"refund":{"correlationID":"estorno-42","status":"CONFIRMED","value":500}}` |

Os exemplos ilustram o contrato. Campos opcionais dependem da resposta da Woovi. `create_charge` também aceita `customer` e `comment`. O link de pagamento e o código Pix copia e cola são devolvidos quando fornecidos pela Woovi. A criação também reconhece o campo `brCode` na raiz da resposta. Dê a cada cobrança e estorno um identificador estável diferente. Para conferir a situação do estorno, informe também a cobrança. O servidor procura o estorno na lista da cobrança. Se a lista omitir o ID global informado, ele consulta o estorno por esse ID e usa a referência retornada para confirmar que pertence à cobrança. Sem a cobrança, a consulta individual pode devolver identificadores sem a situação e o cliente informa `UNKNOWN`. [Consulta de estornos da cobrança](https://developers.woovi.com/docs/refund/charge-refund-get-all-api)

Em cobranças e transações, `start` e `end` recebem timestamps RFC 3339 com fuso. O status de cobrança aceita `ACTIVE`, `COMPLETED` e `EXPIRED`. Nas listagens, avance com `skip = pageInfo.skip + pageInfo.limit` enquanto `hasNextPage` for verdadeiro. A busca de clientes aplica `search` a nome, e-mail ou correlação na página lida, antes das máscaras. Uma página filtrada vazia pode preceder outras com resultados. Se a Woovi informar erros parciais em `pageInfo.errors`, o cliente interrompe a consulta com `INCOMPLETE_PAGE`. Repita a mesma página antes de concluir um relatório. O saldo seleciona a conta marcada `isDefault` e procura em até vinte páginas. [Paginação de transações](https://developers.woovi.com/docs/transaction/transaction-how-to-paginate-api) · [Recursos do SDK Woovi](https://developers.woovi.com/docs/sdk/node/sdk-node-resources)

## Uso fora do MCP

Após compilar o projeto, o cliente pode ser importado em outro módulo ESM.

```js
import { WooviClient } from './dist/woovi.js';

const client = new WooviClient({ appId: process.env.WOOVI_APP_ID });
const resultado = await client.call('get_charge', { correlationID: 'pedido-42' });
console.log(resultado.charge.status);
```

As consultas de cobrança e cliente conferem a identidade do registro devolvido. Em cobranças, também verificam o estado e o valor em centavos. A consulta individual de reembolso exige valor e referência, pois a Woovi pode omitir o ID global usado na busca. Respostas incompletas geram `INVALID_RESPONSE`. O cliente devolve apenas campos selecionados. CPF/CNPJ e telefone preservam os quatro últimos dígitos, e o e-mail preserva o domínio. O corpo de erros de terceiros nunca integra a mensagem ao assistente. Para depuração, a opção `log` recebe ferramenta, tentativa e status HTTP. Ela pode ser direcionada a stderr.

O prazo padrão por tentativa é de 10 segundos e inclui a leitura do corpo. Consultas aceitam uma segunda tentativa em falha de rede, timeout, 429, 502, 503 ou 504. O cliente respeita `Retry-After` de até dois segundos na repetição automática. Para espera maior após 429, `WooviError.retryAfterSeconds` indica quando tentar novamente. Escritas fazem uma tentativa. Em `WRITE_UNCONFIRMED`, confira o registro antes de decidir sobre outro envio. Usar um `correlationID` no cadastro permite consultar o cliente depois. Se forneceu apenas nome e contato, confira o cadastro no painel da Woovi.
