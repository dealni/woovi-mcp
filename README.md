# Woovi Sandbox MCP

Consulte o saldo de uma conta de teste da Woovi, crie cobranças Pix e acompanhe reembolsos pelo seu assistente. O projeto usa TypeScript e o SDK oficial do MCP. No sandbox, os clientes locais e web usam o mesmo catálogo. No Mac, o perfil de produção permite consultar saldo, buscar uma cobrança, listar cobranças e listar transações. [Configurar o acesso de leitura](docs/contas.md#consultar-uma-conta-de-produção-no-mac)

## Conector publicado

Instale o plugin no Codex, Claude Code ou Antigravity, ou adicione o conector HTTPS com OAuth no ChatGPT, Claude ou Gemini. Depois de autorizar com a senha do operador, peça “Qual é o saldo da minha conta de teste?”. Com uma única conta, a resposta já inclui o alias e o saldo. Se houver várias, indique a conta desejada ou peça a lista para escolher. [Instalação, URL e verificação por plataforma](docs/plataformas.md)

## Experimente sem credenciais

Com Node.js 22.16 ou posterior e npm, execute na raiz do projeto:

```sh
npm ci
npm run demo
```

A instalação compila o servidor. A demonstração usa um cliente MCP por stdio e respostas fictícias da API, o que permite verificar o protocolo sem movimentar uma conta. [Demonstração e evidência visual](docs/demo/README.md)

## Configurar sua própria instância

Após a instalação local descrita acima, configure o acesso ao sandbox.

1. Cadastre-se no sandbox, gere um **AppID de testes** e habilite as permissões das operações que deseja usar. [Acesso ao sandbox](https://developers.woovi.com/docs/test-environment) · [Guia de AppID](https://developers.woovi.com/docs/apis/api-getting-started)
2. Na raiz do projeto, execute `cp -n .env.example .env` e preencha `WOOVI_APP_ID` no arquivo `.env`. O endereço padrão é `https://api.woovi-sandbox.com`. O cliente restringe as chamadas ao sandbox.
3. Para Claude Desktop, Claude Code, Codex ou Antigravity, gere a configuração conforme o [guia do servidor local](docs/plataformas.md#executar-o-servidor-no-seu-computador). O assistente abre o processo por stdio. Para iniciá-lo manualmente, use `node dist/index.js`. Ele aguarda mensagens JSON-RPC na entrada padrão.
4. Para ChatGPT, Claude ou Gemini na web, configure o endereço HTTPS público e o emissor OAuth e inicie com `npm run start:http`. Um operador autenticado pode selecionar entre as contas de teste configuradas na instância. [Configuração do serviço HTTP](docs/http.md)

## Pedidos para o assistente

| Peça em uma conversa | Ferramentas esperadas |
| --- | --- |
| “Qual é o saldo do sandbox agora? Mostre em reais.” | `get_balance` |
| “Crie uma cobrança de teste de R$ 25,00 para o pedido oficina-001. Use esse identificador para eu poder consultá-la depois.” | `create_charge` e `get_charge` |
| “Mostre a primeira página de cobranças concluídas e informe se há outra página.” | `list_charges` |
| “Encontre o cadastro desse cliente e confira as cobranças pagas no período informado.” | `get_customer` ou `list_customers`, depois `list_charges` conforme os filtros disponíveis |

O catálogo cobre dez operações de cobranças, clientes, transações, saldo e reembolsos. Os recursos MCP expõem o saldo, a documentação por operação e os esquemas de eventos. Os prompts `daily_summary`, `customer_report` e `reconciliation_check` orientam relatórios e conciliação em clientes que exibem prompts. Valores monetários da API estão em centavos de real. [Catálogo e exemplos de entrada e saída](docs/catalogo.md) · [Contrato REST e limites de consulta](docs/api.md)

## Contas, relatórios e eventos

| O que fazer | Como usar |
| --- | --- |
| Selecionar conta e ajustar o cache | Com várias contas, consulte os aliases com `list_accounts` e indique a desejada em `account`. O cache de saldo e clientes tem TTL por conta e é invalidado após escritas e webhooks. [Contas e cache](docs/contas.md) |
| Compor consultas | Procure o cliente por nome com `list_customers`, passe o `correlationID` encontrado ao filtro `customer` de `list_charges` e use cada referência de cobrança no filtro `charge` de `transaction_insights`. Mantenha o mesmo alias e percorra as páginas. [Teste do fluxo completo](test/composicao.test.ts) |
| Analisar e exportar | `transaction_insights` calcula contagens e totais por tipo. `export_transactions` entrega os registros em NDJSON por página e permite retomar pelo cursor retornado. [Análises e streaming](docs/analises.md) |
| Acompanhar pagamentos | Cadastre o webhook assinado e use `watch_payment_events` pelo MCP ou assine `GET /events` via SSE. A conciliação após desconexão usa as consultas da API. [Webhooks e notificações](docs/webhooks.md) |
| Autorizar o acesso | Os assistentes web usam OAuth com PKCE e tokens da audiência do MCP. Para delegar o acesso à API da Woovi por empresa, há um CLI de consentimento WooviApp. A Woovi precisa habilitar o ambiente de testes desse fluxo. [OAuth do MCP](docs/http.md) · [Consentimento WooviApp](docs/oauth-woovi.md) |

## Operar na VPS de apps

A entrega inclui uma unidade systemd, configuração de ingresso para um Cloudflare Tunnel nomeado, verificação de saúde e troca de versão com rollback. A aplicação escuta em loopback. O tráfego financeiro continua no sandbox da Woovi. O guia inclui o preparo do domínio, das credenciais, do provedor OAuth e do webhook. [Instalação, verificação e rollback](docs/operacao.md)

## Arquitetura

```mermaid
flowchart LR
  local["Assistente local"] -->|stdio| mcp["Servidor MCP · validação Zod"]
  web["Assistente web"] -->|HTTPS e token OAuth| http["Proxy TLS e transporte HTTP"]
  http --> mcp
  http -->|Token opaco no modo local| db["SQLite do operador"]
  http -->|JWT no modo externo| auth["Chaves públicas do emissor OAuth"]
  mcp -->|Operação validada| client["Cliente REST Woovi"]
  client -->|HTTPS e AppID| sandbox["Sandbox Woovi"]
```

O cliente REST concentra autenticação, tradução de parâmetros e tratamento das respostas da Woovi. O catálogo MCP define o que o assistente pode pedir. As ferramentas de saldo e cadastro podem reaproveitar respostas durante o TTL. Para atualizar o saldo pela ferramenta, envie `fresh: true`. O recurso de saldo sempre consulta a API. A documentação e os prompts são locais. O transporte HTTP delega o login a um emissor OAuth e verifica o token antes de abrir o acesso ao catálogo. O AppID fica no processo do servidor.

## Desenvolvimento

```sh
npm run check:all
```

Os testes usam respostas controladas e exercitam os contratos do cliente REST, as ferramentas, o protocolo MCP e a autenticação HTTP. Para testar uma conta específica, conecte o assistente com seu AppID de sandbox e peça o saldo.

Em um novo clone com Lefthook instalado, execute `lefthook install`. No commit, os hooks verificam o diff preparado e o cabeçalho Conventional Commits. Escreva o assunto em português. No pre-push, o hook executa `npm run check:all`.
