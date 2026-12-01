# Login do operador no próprio MCP

No modo local, o serviço da VPS autentica o operador e emite tokens para os assistentes que ele autorizar. O login independe da ativação da conta Woovi. Cada conexão abre uma página no endereço público do MCP que identifica o cliente, exibe o callback e pede a senha do operador. Confira o endereço e o aplicativo antes de escolher **Autorizar cliente**. A senha fica exclusivamente com o operador.

## Configuração na VPS

A unidade systemd deve conceder ao processo uma pasta persistente privada. Use `StateDirectory=woovi-mcp` e `StateDirectoryMode=0700` na seção `[Service]`. O banco deve ficar fora da pasta da release.

Gere a senha no terminal administrativo usando dois caminhos novos em um diretório privado. O script cria arquivos com modo 0600. O primeiro guarda a senha para entrega privada ao operador; o segundo é o arquivo de ambiente que contém o hash scrypt e pode ser carregado por systemd com `EnvironmentFile=/etc/woovi-mcp/operador.env`.

```sh
node scripts/configurar-operador.mjs /etc/woovi-mcp/operador.senha /etc/woovi-mcp/operador.env
```

No ambiente principal do serviço, configure:

```dotenv
MCP_PUBLIC_URL=https://woovi-mcp.diogovieira.com.br/mcp
MCP_OAUTH_MODE=local
MCP_OAUTH_DATABASE=/var/lib/woovi-mcp/oauth.sqlite
MCP_PORT=3931
```

O túnel deve encaminhar o hostname inteiro para a porta local. A descoberta do emissor está em `/.well-known/oauth-authorization-server` e a do recurso em `/.well-known/oauth-protected-resource/mcp`. O cliente usa registro dinâmico, Authorization Code com PKCE S256 e o escopo `woovi:sandbox`. O SDK aceita clientes públicos e clientes autenticados com `client_secret_post`. Cadastre a URL exata do callback HTTPS, ou HTTP em loopback para clientes locais. O cliente OAuth 2.1 pode omitir `redirect_uri` na troca do código em `/token`. Se enviá-la, deve repetir a URL usada na autorização. [Autorização MCP](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization) · [OAuth 2.1, seção 10.2](https://www.ietf.org/archive/id/draft-ietf-oauth-v2-1-13.html#section-10.2)

O consentimento expira em cinco minutos e o código de uso único em 90 segundos. O access token opaco vale por até 15 minutos. A renovação rotaciona o refresh token por até 30 dias desde a autorização. A revogação em `/revoke` ou a reutilização de um refresh token já trocado encerra a concessão daquele cliente. Os limites de requisição usam o IP informado pelo túnel Cloudflare em `CF-Connecting-IP`; em acesso por loopback, usam o endereço do socket.

Para trocar a senha, gere um novo par de arquivos, troque o arquivo de ambiente da unidade e reinicie o serviço. O novo hash invalida todas as autorizações anteriores. Um operador que tenha perdido a senha pode recuperá-la pelo canal administrativo privado definido na instalação. Para backup online, use o comando `.backup` do SQLite e proteja a cópia como credencial. O modo de [emissor OAuth externo](http.md) continua disponível com `MCP_OAUTH_MODE=external`.
