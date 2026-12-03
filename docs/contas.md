# Contas e cache

Para uma conta de sandbox, defina `WOOVI_APP_ID`. O alias é `default`. Para escolher entre várias contas da mesma operação, configure o processo com os AppIDs de cada sandbox e o alias padrão. Exemplo de `.env` com valores fictícios:

```dotenv
WOOVI_ACCOUNTS_JSON='{"matriz":"APP_ID_DE_TESTE_1","filial":"APP_ID_DE_TESTE_2"}'
WOOVI_DEFAULT_ACCOUNT=matriz
WOOVI_CACHE_TTL_SECONDS=30
```

Use somente uma modalidade de credencial por processo. O alias começa com uma letra minúscula e pode incluir números, hífen e sublinhado, com até 40 caracteres. Cada alias corresponde a um AppID distinto. O servidor consulta a configuração ao iniciar. Para trocar uma credencial ou revogar uma conta, atualize os segredos no servidor e reinicie o processo.

O parâmetro `account` seleciona a conta daquela chamada. Por exemplo, `get_balance` com `{"account":"filial"}` consulta a filial. Ao omitir o parâmetro, o servidor usa a conta padrão. A ferramenta de saldo inclui o alias consultado em `account`, ao lado de `data`. Com apenas uma conta, peça o saldo diretamente. Se houver várias e o pedido for ambíguo, consulte `list_accounts` e confirme qual usar. Chamadas simultâneas podem consultar aliases distintos. O operador autenticado tem acesso às contas configuradas nessa instância.

As ferramentas `get_balance` e `get_customer` guardam respostas já mascaradas em memória por 30 segundos. `WOOVI_CACHE_TTL_SECONDS` aceita inteiros de 0 a 3600. Zero desativa o cache. Cada conta tem até 256 entradas. `get_balance` com `fresh: true` e os recursos MCP de saldo fazem uma leitura direta na Woovi e atualizam a entrada de saldo da conta. As outras consultas também vão direto ao provedor.

Uma escrita ou um webhook validado invalida as entradas da conta correspondente. Se a gravação perder a confirmação, a próxima consulta volta à Woovi. Em instalação com múltiplos processos, cada processo tem seu próprio cache. Use uma instância para invalidação imediata por webhook ou desative o cache para eliminar a janela entre réplicas.

## Publicar antes de conectar a primeira conta

Defina `MCP_ALLOW_UNCONFIGURED=true` e deixe as três fontes de credenciais vazias. O assistente consegue fazer login, descobrir ferramentas e ler a documentação e os prompts. A consulta `list_accounts` retorna `{"accounts":[],"defaultAccount":null}`. As operações financeiras retornam `WOOVI_NOT_CONFIGURED`. O recurso de saldo informa a mesma pendência.

Para ativar a conta, configure o AppID de sandbox por uma das modalidades deste guia e reinicie o processo. Para exigir a presença da credencial nas próximas inicializações, volte `MCP_ALLOW_UNCONFIGURED` para `false`.

## Contas autorizadas por WooviApps

A terceira opção é `WOOVI_ACCOUNTS_DIR`, um caminho absoluto para um diretório privado da conta de serviço. Cada arquivo `<alias>.appid` contém o AppID da autorização correspondente em uma linha. No Linux, o processo exige que o próprio usuário seja o dono do diretório e dos arquivos, sem permissões de grupo nem de outros usuários. Use modo `0700` no diretório e `0600` nos arquivos. O carregador aceita até 100 arquivos de até 16 KiB e recusa links simbólicos para arquivos de credencial. Quando houver dois ou mais aliases, defina também `WOOVI_DEFAULT_ACCOUNT`.

## Consultar uma conta de produção no Mac

Crie na Woovi uma aplicação da empresa com acesso de leitura a contas, cobranças e transações. Salve o AppID em um arquivo privado do seu usuário (modo 0600), fora do repositório. Abra uma conexão MCP local por stdio com `node dist/index.js --producao-leitura /caminho/privado/empresa.appid`. Esse processo consulta a API de produção pelas ferramentas `get_balance`, `get_charge`, `list_charges` e `get_transactions`. O transporte HTTP opera no sandbox.
