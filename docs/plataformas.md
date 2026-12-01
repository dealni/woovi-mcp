# Conectar seu assistente

Escolha onde o assistente roda. Codex, Claude Code, Antigravity e Claude Desktop podem iniciar o servidor no computador por stdio. ChatGPT, Claude na web e Gemini acessam pelo endereço HTTPS do servidor com OAuth.

## Preparar os clientes locais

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

## Conectar pela web

Configure o endereço público HTTPS que termina em `/mcp`, o emissor OAuth e o usuário autorizado conforme o [guia de HTTP](http.md). Use o mesmo endereço nas três plataformas. Quando o cliente pedir credenciais de aplicativo OAuth, use as emitidas pelo seu provedor de identidade. O AppID da Woovi pertence ao processo do servidor.

| Plataforma | Onde configurar | Como conferir |
| --- | --- | --- |
| ChatGPT | Em um workspace com permissão, abra **Plugins → + → Adicionar servidor MCP personalizado**, informe a URL e selecione OAuth. Autorize a conexão e revise as ferramentas descobertas. | Instale o plugin no workspace, mencione-o com `@` e peça a execução de `get_balance`. [Guia da OpenAI](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) |
| Claude na web | Em **Customize → Connectors**, adicione um conector web personalizado com a URL do MCP e conclua o login. Contas de equipe podem depender de cadastro por um administrador. A conexão da Anthropic usa HTTPS na porta 443. | Ative o conector na conversa e peça a execução de `list_charges` com limite 3. [Guia da Anthropic](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) |
| Google Gemini | Pelo computador, abra **Settings → Connected Apps → Custom apps**, informe a URL e siga a autorização. Caso seu provedor exija cliente pré-registrado, use **Advanced features**. O Google informa disponibilidade em inglês nos EUA, para conta pessoal de maior de 18 anos com histórico ativado. | Mencione o aplicativo com `@` e peça “Get the sandbox account balance”. [Guia do Google](https://support.google.com/gemini/answer/17209137) |

Use a indicação de execução da ferramenta para conferir a conexão. Alguns clientes mostram apenas ferramentas nas conversas. O servidor também anuncia recursos e prompts a clientes MCP que os exibem.
