# Conectar os assistentes web

ChatGPT, Claude e Gemini acessam a mesma URL HTTPS pública com o catálogo completo do sandbox. O MCP atua como servidor de recursos OAuth. O provedor de identidade autentica o operador e emite o token de acesso. Os AppIDs da Woovi ficam no processo Node. O operador tem acesso a todas as contas de sandbox configuradas. Cada chamada seleciona uma conta pelo argumento `account` e usa a conta padrão quando ele é omitido. [Autorização no MCP](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization).

A instância pública usa o login de operador do próprio serviço. A configuração abaixo se aplica a quem já tem um provedor OAuth externo. [Login do operador](oauth-local.md)

## Configurar o provedor de identidade externo

1. Cadastre uma API no seu provedor com o identificador exato da URL pública, por exemplo `https://pix.seudominio.com.br/mcp`. Esse valor será a audiência do token. Cadastre o escopo `woovi:sandbox`, que dá acesso às consultas e escritas no sandbox.
2. Habilite o fluxo Authorization Code com PKCE S256. O emissor precisa publicar metadados de servidor OAuth ou descoberta OpenID Connect. Para cada assistente, use registro dinâmico, quando disponível, ou cadastre o cliente e sua URI de redirecionamento exata indicada pela plataforma. Se o assistente pedir credenciais do cliente, informe as desse cadastro no provedor.
3. Configure tokens de acesso JWT com o cabeçalho `typ: at+jwt` e assinatura RS256 ou ES256. O emissor deve publicar as chaves públicas em JWKS e incluir `iss`, `aud`, `exp`, `sub`, `client_id` e `scope` no token. O `sub` precisa ser estável para o mesmo operador em todos os clientes autorizados. [Perfil JWT para tokens de acesso](https://www.rfc-editor.org/rfc/rfc9068).
4. Configure o `.env` do processo com seu AppID **de sandbox** e os valores abaixo. Copie o `issuer` e o `jwks_uri` do documento de descoberta do seu provedor. Preserve exatamente o `issuer`, inclusive a barra final quando houver.

```dotenv
MCP_PUBLIC_URL=https://pix.seudominio.com.br/mcp
MCP_OAUTH_ISSUER=https://login.seudominio.com.br/
MCP_OAUTH_JWKS_URL=https://login.seudominio.com.br/.well-known/jwks.json
MCP_OAUTH_SUBJECT=identificador-do-operador-no-emissor
MCP_PORT=3931
```

## Iniciar e conferir a descoberta

Depois de instalar as dependências e compilar o projeto, execute `npm run start:http`. O processo escuta somente em `127.0.0.1`. Para disponibilizá-lo a um assistente web, configure um proxy HTTPS na porta pública 443 que encaminhe `/mcp`, `/.well-known/oauth-protected-resource` (com e sem o sufixo `/mcp`), `/events` e `/webhooks/woovi/<alias>` ao processo, com transmissão imediata das respostas SSE. Preserve os cabeçalhos `Host` com o domínio público e `Authorization`. As chamadas ao MCP dos assistentes são servidor a servidor. Em `/mcp`, `/events` e na tela de consentimento, o servidor aceita a própria origem pública. O navegador pode descobrir os metadados OAuth, registrar o cliente e trocar o código a partir da origem do assistente. [OAuth para clientes de navegador](https://www.rfc-editor.org/rfc/rfc9700.html#section-2.6)

```sh
curl -i https://pix.seudominio.com.br/mcp
curl -s https://pix.seudominio.com.br/.well-known/oauth-protected-resource/mcp
```

Para publicar com `cloudflared`, use um túnel nomeado, domínio estável e origem `http://127.0.0.1:3931`. No campo **HTTP Host Header** da rota, indique o host público de `MCP_PUBLIC_URL`. Os Quick Tunnels em `trycloudflare.com` têm limitação de SSE. [Parâmetros de origem](https://developers.cloudflare.com/tunnel/reference/origin-parameters/) · [Limites dos Quick Tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/).

A primeira chamada deve retornar `401` e o cabeçalho `WWW-Authenticate` com `resource_metadata`. A segunda deve mostrar a URL da API, o emissor e o escopo. O assistente segue esses metadados para iniciar o login. As mensagens MCP trafegam por POST com `Accept: application/json, text/event-stream`. A resposta SSE pode enviar notificações de progresso enquanto o trabalho continua, seguidas do resultado JSON-RPC.

## Adicionar a conexão

| Assistente | Configuração |
| --- | --- |
| ChatGPT web | Em **Plugins → + → Adicionar servidor MCP personalizado**, insira a URL de `MCP_PUBLIC_URL`, escolha OAuth e conclua a autorização e a descoberta das ferramentas. As permissões dependem do workspace Business, Enterprise ou Edu. [Ajuda da OpenAI](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) |
| Claude web | Em **Personalizar → Conectores**, adicione um conector personalizado com a URL pública. Conecte a conta, autorize e ative o conector na conversa. O Claude exige HTTPS público na porta 443. [Ajuda da Anthropic](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) |
| Google Gemini | Na web, em **Connected Apps → Custom apps**, informe a URL. Em **Advanced features**, preencha as credenciais OAuth se usar um cliente pré-cadastrado. O Google restringe a conexão a contas pessoais elegíveis nos EUA, em inglês, com histórico ativado e titular maior de 18 anos. [Ajuda do Google](https://support.google.com/gemini/answer/17209137) |

Depois de autorizar, selecione a conexão e peça “Consulte meu saldo de sandbox e informe o valor em reais”. Compare com o painel do mesmo sandbox. A interface de cada assistente decide quais recursos e prompts MCP exibe. O catálogo de ferramentas também permite executar as consultas diretamente.

Se uma chamada resultar em `401`, confira a assinatura, a validade, o tipo do JWT e os valores de emissor, audiência e operador. Um `403 insufficient_scope` exige autorizar o escopo `woovi:sandbox` no provedor. Uma recusa de origem ou host indica que o proxy ou o cliente enviou um valor diferente do domínio configurado.

## Acompanhar pagamentos

Cadastre no painel de sandbox o destino `https://pix.seudominio.com.br/webhooks/woovi/<alias>`. Use um valor secreto exclusivo para o cabeçalho `Authorization` do webhook dessa conta e configure o mesmo valor em `WOOVI_WEBHOOK_TOKENS_JSON`. O servidor confere esse cabeçalho e a assinatura RSA da Woovi sobre o corpo original. Um webhook válido alimenta os assinantes da conta no mesmo processo e invalida o cache dela.

No assistente, peça “Aguarde o próximo evento da conta default por até 30 segundos” para chamar `watch_payment_events`. O MCP envia o evento assim que chegar quando o cliente habilita progresso. Clientes HTTP também podem abrir `GET /events?account=default` com o cabeçalho `Authorization: Bearer <access_token>`. O token OAuth tem a mesma audiência e escopo usados em `/mcp`. Essa rota entrega eventos novos desde a conexão. Use as ferramentas de consulta para conferir o período em que esteve desconectado.

Cada fluxo `/events` encerra em até cinco minutos ou na expiração do token, o que ocorrer primeiro. Reconecte com um token válido para continuar. No modo local, cada chamada verifica a concessão do operador no banco. Com emissor externo, cada requisição verifica o JWT assinado. Configure tokens de acesso de curta duração nesse emissor, pois um JWT já emitido pode continuar válido até sua expiração. Para interromper todas as conexões imediatamente, pare o processo.
