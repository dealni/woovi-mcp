# Demonstração com dados fictícios

Na sessão abaixo, o Codex consultou `get_balance` pelo protocolo MCP e converteu os centavos da conta de teste em reais. A imagem reproduz a pergunta, os dados retornados pela ferramenta e a resposta registrada pelo Codex CLI em 1 de dezembro de 2026.

![Transcrição de uma consulta MCP no Codex com R$ 125,40 disponíveis e R$ 6,00 bloqueados](codex-saldo.png)

## Repetir no terminal

Na raiz do repositório, instale as dependências com `npm ci` e execute `npm run demo`. O cliente oficial MCP inicia o servidor em um subprocesso por stdio, descobre o catálogo, cria a cobrança `demo-pix-001` de R$ 32,50, consulta seu estado e lê o saldo. A criação deixa a cobrança em aberto com estado `ACTIVE`.

A simulação acontece no transporte REST do cliente Woovi. A cada execução, o servidor começa com as cobranças em memória vazias e a mesma conta fictícia. Esse percurso funciona offline depois da instalação.

## Repetir no Codex CLI

Com o Codex CLI autenticado, execute a partir da raiz do repositório. Os parâmetros `-c` configuram o servidor somente para esta sessão. A lista de ferramentas permitidas para esse servidor contém apenas `get_balance`.

```sh
codex exec --ephemeral --sandbox read-only \
  -c "mcp_servers.woovi_demo.command=\"$(command -v node)\"" \
  -c "mcp_servers.woovi_demo.args=[\"$PWD/scripts/demo-server.mjs\"]" \
  -c 'mcp_servers.woovi_demo.enabled_tools=["get_balance"]' \
  'Use somente a ferramenta get_balance do servidor woovi_demo. Consulte o saldo fictício e informe em uma frase em português quanto está disponível e quanto está bloqueado, em reais.'
```

O Codex consulta seu provedor de modelo durante essa execução. O servidor local da demonstração usa exclusivamente respostas Pix simuladas. Para usar sua conta de testes da Woovi, siga a [configuração do servidor](../../README.md).
