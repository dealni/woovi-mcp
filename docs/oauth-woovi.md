# Consentimento de uma empresa pelo WooviApp

O operador pode receber uma credencial com os escopos que a empresa autorizou na Woovi Store. O CLI troca um código de uso único por uma aplicação de API e grava somente o AppID delegado no alias da conta. A Woovi publica o fluxo da loja de produção e o domínio da API sandbox em guias separados. A disponibilidade de uma loja de consentimento **no sandbox** e da rota de troca para o seu cadastro precisa ser confirmada com a Woovi. O CLI exige esses endereços explicitamente. [Fluxo WooviApps](https://developers.woovi.com/docs/woovi-apps/woovi-apps-how-to-authorize) · [Ambiente de testes](https://developers.woovi.com/docs/test-environment)

O login do usuário do ChatGPT, Claude ou Gemini no serviço MCP tem configuração própria e funciona com um AppID gerado diretamente no sandbox ou com uma credencial delegada. [OAuth dos assistentes](http.md)

## Preparar o consentimento

1. Com o ambiente WooviApps de testes habilitado pela Woovi, cadastre o aplicativo com uma URL de retorno HTTPS sob seu controle. Use uma página sem scripts de terceiros nem logs de query string. Cadastre os escopos necessários, inclusive a leitura da lista de contas para conferir a identidade da conta padrão do alias. Guarde o client ID e o secret do cadastro. O secret aparece uma vez. [Cadastro do WooviApp](https://developers.woovi.com/docs/woovi-apps/woovi-apps-how-to-create)
2. Obtenha o AppID **do integrador no sandbox** com o escopo `WOOVI_APP_APPLICATION_POST`. Separe esse segredo das variáveis de execução do MCP. Confirme no painel a identificação da conta padrão autorizadora, para vinculá-la ao alias correto.
3. Em um arquivo privado de ambiente fora do repositório, com permissão `0600`, configure os campos abaixo. Use o endereço de consentimento HTTPS de sandbox entregue pela Woovi. Na troca, o CLI aceita exclusivamente a origem `https://api.woovi-sandbox.com` com o caminho documentado `/api/v1/woovi-apps/application`.

| Variável do CLI | Valor |
| --- | --- |
| `WOOVI_OAUTH_AUTHORIZE_URL` | Endereço de consentimento confirmado em um subdomínio de `woovi-sandbox.com` |
| `WOOVI_OAUTH_EXCHANGE_URL` | URL de troca confirmada pela Woovi no sandbox |
| `WOOVI_OAUTH_CLIENT_ID`, `WOOVI_OAUTH_CLIENT_SECRET` | Credenciais do WooviApp de teste |
| `WOOVI_OAUTH_REDIRECT_URI` | URL HTTPS exata do callback cadastrado, sem query ou fragmento |
| `WOOVI_OAUTH_INTEGRATOR_APP_ID` | AppID do integrador para a troca |
| `WOOVI_OAUTH_ACCOUNT_ID` | `accountId` da conta padrão esperada da empresa |
| `WOOVI_ACCOUNTS_DIR` | Caminho absoluto da pasta privada de credenciais |

## Autorizar uma conta

Na raiz do projeto compilado, execute o comando abaixo, substituindo o caminho do arquivo e o alias.

```sh
node --env-file=/caminho/privado/consentimento.env scripts/autorizar-woovi.mjs matriz
```

Entre na conta sandbox da empresa no navegador e abra o link exibido pelo CLI nessa mesma sessão. A Woovi usa a empresa da sessão para carregar o consentimento. Confirme a empresa e os escopos. Após a autorização, copie a URL completa da barra do navegador e cole-a apenas no terminal do comando. A digitação fica oculta. O código expira em dez minutos. A Woovi documenta um callback com apenas `code` ou `error`. O CLI envia um `state` aleatório, valida-o quando o provedor o devolve e confere o endereço do callback. A entrega manual na própria sessão e a consulta autenticada da conta padrão vinculam a concessão ao alias selecionado. [Consentimento no WooviApp](https://developers.woovi.com/docs/woovi-apps/woovi-apps-how-to-authorize)

Após sucesso, o CLI grava `matriz.appid` com permissão `0600` na pasta `0700`. Configure somente `WOOVI_ACCOUNTS_DIR` e, se necessário, `WOOVI_DEFAULT_ACCOUNT` no serviço MCP. O usuário do serviço deve ser proprietário da pasta e dos arquivos. Reinicie o MCP para carregar as credenciais. [Configuração de contas](contas.md)

Se a troca perder conexão, o código pode já ter sido consumido. Confira a lista de aplicações autorizadas no painel. Se a conta recebida divergir da esperada, revogue a autorização incorreta no painel antes de recomeçar. Para substituir uma concessão existente, use outro alias e confira-o antes de desativar a concessão anterior. Uma interrupção abrupta pode deixar um arquivo oculto `.<alias>.pending` na pasta privada. Confira se o CLI encerrou e reconcilie a concessão no painel antes de removê-lo. A Woovi descreve a revogação pelo titular na lista de aplicações autorizadas. [Gestão de credenciais Woovi](https://developers.woovi.com/docs/security/security-leaked-credentials)
