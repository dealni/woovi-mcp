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

Depois de instalar as dependências e compilar o projeto, execute `npm run start:http`. O processo escuta somente em `127.0.0.1`. Para disponibilizá-lo a um assistente web, configure um proxy HTTPS na porta pública 443 que encaminhe `/mcp`, `/.well-known/oauth-protected-resource` (com e sem o sufixo `/mcp`), `/events` e `/webhooks/woovi/<alias>` ao processo, com transmissão imediata das respostas SSE. Com o login local, encaminhe o hostname inteiro ao serviço para incluir a descoberta do emissor, o consentimento e os endpoints OAuth. Preserve os cabeçalhos `Host` com o domínio público e `Authorization`. As chamadas ao MCP dos assistentes são servidor a servidor. Em `/mcp`, `/events` e na tela de consentimento, o servidor aceita a própria origem pública. O navegador pode descobrir os metadados OAuth, registrar o cliente e trocar o código a partir da origem do assistente. [OAuth para clientes de navegador](https://www.rfc-editor.org/rfc/rfc9700.html#section-2.6)

Após configurar o proxy, execute a sonda na raiz do projeto, usando o endereço de `MCP_PUBLIC_URL`.

```sh
node infra/smoke.mjs https://pix.seudominio.com.br/mcp
```

A sonda confere a descoberta OAuth, o escopo do sandbox e a exigência de autenticação e de `Cache-Control: no-store` nas chamadas anônimas a `/mcp` e `/events`. O login é verificado na etapa de conexão do assistente.

### Investigar uma falha da sonda

```sh
curl -i https://pix.seudominio.com.br/mcp
curl -s https://pix.seudominio.com.br/.well-known/oauth-protected-resource/mcp
```

Para publicar com `cloudflared`, use um túnel nomeado, domínio estável e origem `http://127.0.0.1:3931`. No campo **HTTP Host Header** da rota, indique o host público de `MCP_PUBLIC_URL`. Os Quick Tunnels em `trycloudflare.com` têm limitação de SSE. [Parâmetros de origem](https://developers.cloudflare.com/tunnel/reference/origin-parameters/) · [Limites dos Quick Tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/).

A primeira chamada deve retornar `401` e o cabeçalho `WWW-Authenticate` com `resource_metadata`. A segunda deve mostrar a URL da API, o emissor e o escopo. O assistente segue esses metadados para iniciar o login. As mensagens MCP trafegam por POST com `Accept: application/json, text/event-stream`. A resposta SSE pode enviar notificações de progresso enquanto o trabalho continua, seguidas do resultado JSON-RPC.

## Adicionar a conexão

Siga o [guia do seu assistente](plataformas.md#chatgpt-claude-e-gemini) usando a URL de `MCP_PUBLIC_URL`. Após o login, consulte o saldo e compare com o painel do mesmo sandbox.

Em caso de `401` com login local, renove o token ou autorize o cliente novamente. Com emissor externo, confira a assinatura, a validade, o tipo do JWT e os valores de emissor, audiência e operador. Um `403 insufficient_scope` exige autorizar o escopo `woovi:sandbox` no provedor. Uma recusa de origem ou host indica que o proxy ou o cliente enviou um valor diferente do domínio configurado.

## Acompanhar pagamentos

O [guia de webhooks](webhooks.md) descreve o cadastro por conta, a verificação da assinatura e a assinatura de eventos por SSE ou pelo MCP.

O fluxo SSE termina na expiração do token ou após cinco minutos, o que ocorrer primeiro. Cada conexão a `/events` verifica a concessão do operador no banco local ou valida o JWT do emissor externo. Use tokens de curta duração no emissor externo, pois um JWT já emitido pode continuar válido até sua expiração. Para encerrar imediatamente todas as conexões, pare o processo.
