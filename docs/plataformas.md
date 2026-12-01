# Conectar seu assistente

## Usar o serviço publicado

Os plugins usam o mesmo servidor que está na VPS. Você só precisa do cliente e da senha do operador para autorizar a conexão no navegador. Depois de conectar, peça **“Liste minhas contas de teste da Woovi”**. Uma resposta vazia de `list_accounts` confirma que a conexão funciona e a instância ainda aguarda uma conta de sandbox.

### Codex

```sh
codex plugin marketplace add dealni/woovi-mcp
codex plugin add woovi@woovi-plugins
```

Abra uma nova conversa, selecione **Woovi Sandbox** e autorize o acesso quando solicitado.

### Claude Code

Nas versões atuais, instale diretamente do GitHub.

```sh
claude plugin install woovi --marketplace dealni/woovi-mcp
```

Se a sua versão não reconhecer `--marketplace`, use os dois comandos abaixo.

```sh
claude plugin marketplace add dealni/woovi-mcp
claude plugin install woovi@woovi-plugins
```

Em uma nova sessão, abra `/mcp`, selecione o servidor da Woovi e conclua o login.

### Google Antigravity

Baixe o [plugin 1.0.0](https://github.com/dealni/woovi-mcp/releases/download/plugins-v1.0.0/woovi-antigravity-1.0.0.zip), extraia e execute no diretório que contém a pasta extraída.

```sh
agy plugin install ./woovi-antigravity
```

Abra **Customizations → Installed → Woovi Sandbox → MCP Servers** e escolha **Authenticate**. [Instalação a partir do código-fonte](../plugins/woovi-antigravity/README.md)

### ChatGPT, Claude e Gemini

Use o endereço abaixo para cadastrar o conector com OAuth nas contas habilitadas. No Claude Desktop, você também pode usar o conector remoto da sua conta Claude.

```text
https://woovi-mcp.diogovieira.com.br/mcp
```

| Plataforma | Onde configurar | Como conferir |
| --- | --- | --- |
| ChatGPT | Se **Woovi Sandbox** já estiver entre os plugins da sua conta, abra-o e conecte-se. Para cadastrar o servidor em um workspace Business, Enterprise ou Edu com permissão, abra **Plugins → + → Adicionar servidor MCP personalizado**, informe a URL, selecione OAuth e **Criar como plugin**. | Instale o plugin, mencione-o com `@` e peça a execução de `list_accounts`. [Guia da OpenAI](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) |
| Claude na web | Em **Customize → Connectors**, adicione um conector web personalizado com a URL do MCP e conclua o login. Contas de equipe podem depender de cadastro por um administrador. A conexão da Anthropic usa HTTPS na porta 443. | Ative o conector na conversa e peça a execução de `list_accounts`. [Guia da Anthropic](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) |
| Google Gemini | Pelo computador, abra **Settings → Connected Apps → Custom apps**, informe a URL e siga a autorização. Caso seu provedor exija cliente pré-registrado, use **Advanced features**. O Google informa disponibilidade em inglês nos EUA, para conta pessoal de maior de 18 anos com histórico ativado. | Mencione o aplicativo com `@` e peça “List my Woovi sandbox accounts”. [Guia do Google](https://support.google.com/gemini/answer/17209137) |

Use a indicação de execução da ferramenta para conferir a conexão. Alguns clientes mostram apenas ferramentas nas conversas. O servidor também anuncia recursos e prompts a clientes MCP que os exibem. Se o operador adicionar uma conta, peça `list_accounts` novamente e use o alias retornado em `get_balance`.

## Executar o servidor no seu computador

O modo local inicia o servidor por stdio e usa a sua configuração de sandbox. Escolha essa opção se quiser desenvolver ou conectar uma instância própria.

Após configurar o AppID de sandbox e instalar as dependências conforme o [README](../README.md), execute na raiz do projeto:

```sh
node scripts/configurar-clientes.mjs
```

O gerador escreve em `.local/clientes/`. Os arquivos apontam para o executável do Node e o `dist/index.js` desta instalação. O servidor lê o `.env` na raiz do projeto. Mantenha o projeto nessa pasta enquanto usar a conexão. Se mover a pasta ou trocar a instalação do Node, gere os arquivos de novo e atualize a configuração instalada.

### Codex

```sh
codex plugin marketplace add "$PWD/.local/clientes/marketplace"
codex plugin add woovi@woovi-sandbox
```

Abra uma nova conversa, selecione **Woovi Sandbox** e peça “Consulte o saldo no sandbox”. O catálogo usado é local.

### Claude Code

```sh
claude plugin marketplace add "$PWD/.local/clientes/marketplace"
claude plugin install woovi@woovi-sandbox
```

Abra uma nova sessão, digite `/mcp` e confira se o servidor do plugin Woovi aparece conectado. Peça “Liste as últimas três cobranças de teste”.

### Google Antigravity

```sh
agy plugin validate "$PWD/.local/clientes/antigravity/woovi" --strict
agy plugin install "$PWD/.local/clientes/antigravity/woovi"
agy plugin list
```

Abra o plugin **Woovi Sandbox** em **Customizations → Installed → MCP Servers** ou use `/plugin` no CLI. Em uma conversa, peça para consultar o saldo de teste.

### Claude Desktop

Abra **Configurações → Developer → Edit Config**. Copie o objeto `mcpServers.woovi` de `.local/clientes/claude_desktop_config.json` para a seção `mcpServers` do seu arquivo. Se a seção ainda não existir, adicione-a. Feche o aplicativo por completo, abra novamente e confira o servidor no painel de servidores locais. [Guia de conexão local do MCP](https://modelcontextprotocol.io/docs/develop/connect-local-servers).
