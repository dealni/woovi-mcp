# Notificações de pagamento

O transporte HTTP recebe webhooks do sandbox, invalida o cache daquela conta e distribui eventos aos assinantes conectados. Execute uma instância Node para que as assinaturas e as entregas compartilhem o mesmo processo. Use as consultas de transações e cobranças para conciliar períodos em que o serviço esteve indisponível.

## Configuração por conta

1. Defina os aliases conforme o [guia das contas](contas.md). A instalação com apenas `WOOVI_APP_ID` usa `default`. Gere um token aleatório por alias com `openssl rand -hex 32` e guarde cada valor como segredo.
2. Defina `WOOVI_WEBHOOK_TOKENS_JSON` no ambiente do servidor. O objeto tem a forma `{"default":"TOKEN_GERADO_PARA_ESTA_CONTA"}`. Cada token aceita de 32 a 200 letras, números, hífens ou sublinhados. Reinicie o serviço após configurar.
3. No painel **de sandbox** da conta correspondente, cadastre a URL HTTPS com caminho `/webhooks/woovi/ALIAS` e adicione o cabeçalho HTTP personalizado `Authorization` com o token desse alias como valor exato. A Woovi já inclui a assinatura em `x-webhook-signature`. Selecione os eventos da tabela no campo **Eventos**. Se o formulário exibir **Evento** no singular, cadastre um webhook para cada tipo na mesma URL. Aguarde a confirmação do POST de teste. [Vários eventos no mesmo webhook](https://developers.woovi.com/docs/webhook/webhook-multiple-events) · [Cabeçalhos de webhook](https://developers.woovi.com/en/docs/webhook/webhook-headers) · [Validação do cadastro](https://developers.woovi.com/en/docs/webhook/webhook-test)
4. O processo obtém as chaves públicas do endpoint oficial `https://api.woovi-sandbox.com/api/v1/webhook/public-keys`. Ele verifica RSA-SHA256 sobre os bytes originais antes de interpretar o JSON. O cache de chaves dura uma hora e pode usar a última lista por até mais uma hora durante falhas de atualização. Após esse limite, retorna 503 para a Woovi tentar novamente. [Chave do sandbox](https://developers.woovi.com/en/docs/webhook/seguranca/webhook-sandbox-public-key) · [Rotação de chaves](https://developers.woovi.com/en/docs/webhook/seguranca/webhook-public-keys)

| Grupo | Eventos recebidos |
| --- | --- |
| Cobrança | `OPENPIX:CHARGE_CREATED`, `OPENPIX:CHARGE_COMPLETED`, `OPENPIX:CHARGE_EXPIRED` |
| Recebimento | `OPENPIX:TRANSACTION_RECEIVED` |
| Reembolso | `PIX_TRANSACTION_REFUND_SENT_CONFIRMED`, `PIX_TRANSACTION_REFUND_SENT_REJECTED` |

## Acompanhar os próximos eventos

No assistente conectado por HTTP, peça “Use watch_payment_events para aguardar até 30 segundos pelo próximo pagamento da conta loja”. A ferramenta aceita `account`, `waitSeconds` de 1 a 45 e `limit` de 1 a 20. Quando o cliente solicita progresso, recebe cada evento antes da resposta final. A resposta inclui os eventos recebidos durante a espera, inclusive se o prazo terminar. A ferramenta aparece também no catálogo stdio e nas contas sem webhook. Nesses casos, a chamada explica imediatamente como habilitar o acompanhamento por HTTP.

Para consumo contínuo, faça `GET /events?account=loja` na mesma origem HTTPS do MCP com o token OAuth do operador no cabeçalho `Authorization: Bearer …`. A resposta usa `text/event-stream` e o tipo de evento `payment`. O conteúdo inclui um identificador opaco, o nome do evento, o instante de recebimento e, quando informado, o valor em centavos. A conexão envia um sinal a cada 15 s e encerra em até cinco minutos ou na expiração do token. Reconecte com credencial válida e consulte a API para cobrir o intervalo entre as conexões.

As notificações são transitórias. A deduplicação mantém em memória até 4.096 identificadores por conta por uma hora. O serviço limita a 64 assinantes simultâneos por conta e encerra conexões lentas ao atingir o limite de escrita do socket. A recepção HTTP limita cada corpo a 128 KiB. O teste de cadastro recebe HTTP 200 e somente entregas de pagamento com a entidade correspondente geram notificação.
