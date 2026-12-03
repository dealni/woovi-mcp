# Catálogo MCP do sandbox

Cada ferramenta de conta aceita o parâmetro opcional `account`. Use `list_accounts` para descobrir os aliases disponíveis. Ao omitir o alias, o servidor consulta a conta padrão. Os valores monetários são inteiros em centavos de real. Nos exemplos abaixo, `1250` representa R$ 12,50.

As saídas de exemplo mostram o objeto em `structuredContent.data`. O servidor também envia o resultado como texto JSON para clientes que só exibem texto. Os dados são fictícios. A Woovi pode devolver campos adicionais, como o Pix copia e cola da cobrança.

| Ferramenta | Finalidade | Entrada de exemplo | Saída de exemplo |
| --- | --- | --- | --- |
| `create_charge` | Cria um Pix com referência do pedido e metadados opcionais. | `{"correlationID":"pedido-42","value":1250,"additionalInfo":[{"key":"origem","value":"loja"}]}` | `{"charge":{"correlationID":"pedido-42","value":1250,"status":"ACTIVE"}}` |
| `get_charge` | Consulta a cobrança pelo identificador do pedido. | `{"correlationID":"pedido-42"}` | `{"charge":{"correlationID":"pedido-42","value":1250,"status":"COMPLETED"}}` |
| `list_charges` | Lista por estado, período ou cliente. | `{"status":"COMPLETED","customer":"cliente-7","limit":10,"skip":0}` | `{"charges":[],"pageInfo":{"skip":0,"limit":10,"hasNextPage":false}}` |
| `create_customer` | Cadastra nome e pelo menos um entre documento, e-mail e telefone. | `{"name":"Cliente de teste","correlationID":"cliente-7","email":"teste@example.org"}` | `{"customer":{"name":"Cliente de teste","correlationID":"cliente-7","email":"***@example.org"}}` |
| `get_customer` | Consulta pelo correlationID ou documento. | `{"id":"cliente-7"}` | `{"customer":{"name":"Cliente de teste","correlationID":"cliente-7","email":"***@example.org"}}` |
| `list_customers` | Procura nome, e-mail ou referência na página consultada. | `{"search":"teste","skip":0,"limit":10}` | `{"customers":[],"pageInfo":{"skip":0,"limit":10,"hasNextPage":true}}` |
| `get_transactions` | Consulta movimentações de uma cobrança ou período, com filtro por tipo. | `{"charge":"pedido-42","type":"PAYMENT","limit":10}` | `{"transactions":[{"type":"PAYMENT","status":"CONFIRMED","value":1250}],"pageInfo":{"skip":0,"limit":10,"hasNextPage":false}}` |
| `get_balance` | Consulta saldos disponível, bloqueado e total da conta padrão da aplicação selecionada. | `{}` | `{"accountId":"conta-1","balance":{"available":12540,"blocked":600,"total":13140},"currency":"BRL"}` |
| `create_refund` | Solicita um reembolso parcial ou integral da cobrança paga. | `{"chargeCorrelationID":"pedido-42","correlationID":"devolucao-42","value":500}` | `{"refund":{"correlationID":"devolucao-42","value":500,"status":"IN_PROCESSING"}}` |
| `get_refund` | Consulta por referência de reembolso. Incluir a cobrança original permite verificar o estado pela lista de reembolsos da cobrança. | `{"id":"devolucao-42","chargeCorrelationID":"pedido-42"}` | `{"refund":{"correlationID":"devolucao-42","value":500,"status":"CONFIRMED"}}` |

Na resposta de `get_balance`, o campo `account` identifica o alias consultado ao lado de `data`. Use `{"fresh":true}` para atualizar o saldo diretamente na Woovi. O servidor pode reutilizar a resposta de `get_customer` e `get_balance` durante o TTL configurado. Os recursos de saldo fazem uma leitura direta a cada acesso.

Em `list_charges` e `get_transactions`, informe `start` e `end` em RFC 3339 com fuso, por exemplo `2026-12-01T00:00:00-03:00`. Quando `pageInfo.hasNextPage` for verdadeiro, solicite a página seguinte com `skip = pageInfo.skip + pageInfo.limit`. Em `list_customers`, siga a paginação mesmo que os registros da página atual não correspondam à busca.

Quando uma criação ficar sem confirmação, consulte a referência original antes de reenviar a operação. Para reembolsos, `IN_PROCESSING` registra o pedido em andamento. `UNKNOWN` indica que a consulta da Woovi omitiu o estado. Se tiver o identificador da cobrança, inclua-o em `get_refund`.

## Contas, análises, exportação e eventos

| Ferramenta | Entrada de exemplo | Como ler o resultado |
| --- | --- | --- |
| `list_accounts` | `{}` | `{"accounts":["default"],"defaultAccount":"default"}` identifica os aliases e a conta padrão. |
| `transaction_insights` | `{"type":"PAYMENT","start":"2026-12-01T00:00:00-03:00","end":"2026-12-01T23:59:59-03:00"}` | `byType` traz contagem e soma em centavos por tipo. Confira `complete` e `nextSkip` para saber se faltam páginas. |
| `export_transactions` | `{"mode":"page","limit":20,"skip":0}` | `ndjson` traz uma movimentação por linha. Continue pelo `nextSkip`. Com `mode: "stream"` e suporte a progresso, o cliente recebe cada página como notificação. |
| `watch_payment_events` | `{"waitSeconds":15,"limit":1}` | Aguarda novos eventos Pix da conta durante a chamada. O acompanhamento usa o conector HTTP da conta com webhook configurado. [Configuração e eventos](webhooks.md) |

## Recursos

- `woovi://account/balance` consulta o saldo da conta padrão no momento da leitura. Para outra conta, use `woovi://accounts/<alias>/balance`.
- `woovi://docs/<ferramenta>` descreve cada uma das dez operações REST da tabela principal, com rota, parâmetros, exemplo de entrada e referência oficial.
- `woovi://webhooks/schemas` oferece JSON Schema para seis eventos de cobrança, recebimento de Pix e reembolso enviado. Cada variante aceita os campos adicionais que a Woovi enviar. [Referência oficial dos eventos](https://developers.woovi.com/en/docs/webhook/webhook-events-type)

## Prompts e conversas

Os três prompts aceitam `account` opcional. O cliente recebe instruções para consultar os dados ao executar o relatório.

| Prompt | Argumentos | Exemplo de conversa |
| --- | --- | --- |
| `daily_summary` | `{}` | “Resuma o dia no fuso de São Paulo. Quanto entrou e quanto está disponível?” |
| `customer_report` | `{"customer":"cliente-7"}` | “Quanto o cliente 7 pagou e quais cobranças ainda estão abertas?” |
| `reconciliation_check` | `{"expected":"[{\"correlationID\":\"pedido-42\",\"value\":1250}]"}` | “O pedido 42 deveria receber R$ 12,50. Confira o Pix e se houve devolução.” |
