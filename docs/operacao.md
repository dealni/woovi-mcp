# Operação na VPS de apps e na Cloudflare

A implantação usa um processo Node na VPS de apps. O serviço escuta em loopback. O túnel nomeado da VPS encaminha o hostname público até ele. A aplicação continua restrita ao sandbox financeiro da Woovi depois de publicada. Escolha um subdomínio livre de uma zona que você controla. Aqui, `pix-mcp.example.com` representa esse nome.

## Preparar a release

Na cópia de trabalho, execute a suíte e crie um pacote de execução com o código compilado e o lockfile. O exemplo usa um identificador por data. O servidor deve receber cada versão em um diretório novo.

```sh
npm ci && npm run check && npm test && npm run build
release_id=$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p .artifacts/releases
tar -czf ".artifacts/releases/woovi-mcp-$release_id.tgz" dist infra docs scripts/autorizar-woovi.mjs scripts/configurar-operador.mjs .env.example package.json package-lock.json
(cd .artifacts/releases && shasum -a 256 "woovi-mcp-$release_id.tgz" > "woovi-mcp-$release_id.tgz.sha256")
```

Quando for publicar, transfira o pacote e o checksum pelo alias SSH já configurado. Na VPS, confira `hostname -s`, `/usr/bin/node --version`, o status da unidade do túnel e `ss -Hlnt 'sport = :3931'`. Na primeira instalação, escolha uma porta livre. A referência usa **3931** e exige Node 22.16 ou mais recente. Em atualizações, a porta configurada já deve pertencer ao próprio serviço.

## Preparar o serviço

Execute como root na VPS. Os comandos pressupõem o pacote e seu checksum no diretório atual e `release_id` com o mesmo identificador do pacote. O usuário de sistema dedicado lê a release e as credenciais e inicia o Node sem privilégios. Mantenha as releases sob propriedade de root.

```sh
id woovi-mcp >/dev/null 2>&1 || useradd --system --user-group --no-create-home --shell /usr/sbin/nologin woovi-mcp
install -d -m 0755 /opt/woovi-mcp /opt/woovi-mcp/releases
install -d -m 0700 /etc/woovi-mcp
release_dir="/opt/woovi-mcp/releases/$release_id"
(
  set -eu
  umask 022
  sha256sum --check "woovi-mcp-$release_id.tgz.sha256"
  mkdir -m 0755 "$release_dir"
  tar -xzf "woovi-mcp-$release_id.tgz" -C "$release_dir" --no-same-owner
  cd "$release_dir"
  npm ci --omit=dev --ignore-scripts
)
```

Na primeira instalação, crie `/etc/woovi-mcp/service.env` com permissão `0600` e proprietário root (systemd lê esse arquivo). Preencha com um editor no servidor. Nas atualizações, preserve o arquivo. As variáveis obrigatórias constam em [.env.example](../.env.example) e no [guia HTTP e OAuth](http.md). Use o hostname final em `MCP_PUBLIC_URL`, o mesmo valor na audiência emitida pelo provedor e `MCP_PORT=3931` nesta configuração. Mantenha os segredos fora do pacote e dos argumentos de processos.

Para o login de um único operador no próprio serviço, configure `MCP_OAUTH_MODE=local` e `MCP_OAUTH_DATABASE=/var/lib/woovi-mcp/oauth.sqlite` no arquivo de ambiente. O systemd mantém esse diretório gravável para o processo. Gere a senha e o arquivo de hash em uma instalação nova com `node scripts/configurar-operador.mjs /etc/woovi-mcp/operador.senha /etc/woovi-mcp/operador.env`. O operador usa a senha para autorizar o assistente. O serviço carrega o arquivo de hash. Inclua o banco OAuth e a configuração na rotina de backup privada.

Para iniciar o conector enquanto aguarda o cadastro de sandbox, habilite `MCP_ALLOW_UNCONFIGURED=true`. Após obter o AppID de teste, configure `WOOVI_APP_ID` em `/etc/woovi-mcp/service.env`, retire a opção de início sem conta e reinicie `woovi-mcp.service`. Verifique `list_accounts` e `get_balance` em uma conexão autorizada. [Cadastro no sandbox da Woovi](https://developers.woovi.com/docs/test-environment)

Para credenciais em arquivos, use um diretório privado independente da release, por exemplo `/var/lib/woovi-mcp/contas`. Configure `WOOVI_ACCOUNTS_DIR` e instale o diretório com proprietário `woovi-mcp:woovi-mcp` e modo `0700`; cada arquivo `<alias>.appid` deve pertencer ao mesmo usuário e ter modo `0600`. O serviço precisa apenas ler os arquivos. Guarde as credenciais de administração e de concessão OAuth do integrador fora do ambiente da unidade. [Configuração das contas](contas.md)

Configure a verificação de webhook por conta antes de cadastrar o callback no sandbox. Use os parâmetros de assinatura descritos no [guia de webhooks](webhooks.md). Guarde uma cópia privada do arquivo de ambiente e das credenciais de cada conta com as rotinas operacionais do servidor.

Na instalação inicial, ou quando a unidade mudar, instale o arquivo systemd e confira sua sintaxe.

```sh
install -m 0644 "$release_dir/infra/woovi-mcp.service" /etc/systemd/system/woovi-mcp.service
systemd-analyze verify /etc/systemd/system/woovi-mcp.service
systemctl daemon-reload
```

Para ativar a versão preparada, substitua o hostname de exemplo. O script serializa ativações, troca o link `current` atomicamente, reinicia a unidade e testa descoberta e autenticação pelo loopback. Se a verificação falhar, tenta restaurar a release anterior. Guarde o nome indicado em **Anterior**.

```sh
# Use o nome curto esperado do inventário da VPS.
export WOOVI_DEPLOY_HOST=HOSTNAME_CURTO_ESPERADO
public_url=https://pix-mcp.example.com/mcp
bash "$release_dir/infra/activate.sh" "$release_id" "$public_url" 3931
systemctl enable woovi-mcp.service
systemctl is-active woovi-mcp.service
ss -Hlnt 'sport = :3931'
```

A escuta esperada é `127.0.0.1:3931`. Confira o processo com `systemctl status woovi-mcp` e os registros com `journalctl -u woovi-mcp --since '15 minutes ago'`.

## Rota no túnel existente

1. No painel Cloudflare, selecione o túnel da VPS de apps e confira os conectores e hostnames já cadastrados. Se houver réplicas em outros hosts, todas as réplicas que receberem tráfego precisam alcançar a mesma origem. Este serviço mantém seu cache e suas notificações em memória em um único processo.
2. Para um túnel gerenciado pelo painel, adicione uma **Published application route** exclusivamente para o novo hostname. Informe `http://127.0.0.1:3931` como serviço e o hostname público como **HTTP Host Header**. Confira o DNS proxied que aponte para o túnel e o certificado TLS ativo do hostname. [Publicação de aplicações com Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/routing-to-tunnel/)
3. Se o túnel for gerenciado por arquivo local, acrescente a entrada de [exemplo de ingress](../infra/tunnel-ingress.example.yml) antes das regras genéricas e do catch-all existente. Substitua hostname e porta. Valide o arquivo completo com `cloudflared tunnel --config CAMINHO ingress validate` e confira `cloudflared tunnel --config CAMINHO ingress rule https://SEU-HOST/mcp` e um hostname preexistente. Aplique a mudança pelo procedimento desse túnel na janela de manutenção e confira seu registro DNS. [Configuração e ordem das regras](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/configuration-file/)
4. Na zona, aplique **Bypass cache** ao hostname exato. Preserve `Authorization`, `WWW-Authenticate`, `Mcp-Protocol-Version` e o corpo bruto dos webhooks. A descoberta OAuth precisa ser pública. `/mcp` e `/events` fazem autenticação OAuth própria e `/webhooks/woovi/<alias>` valida a assinatura do callback. Escolha um host fora de políticas Access que exijam login interativo ou service token nessas rotas. [Regras de cache](https://developers.cloudflare.com/cache/how-to/cache-rules/create-dashboard/)
5. Encaminhe as respostas `text/event-stream` diretamente. O `cloudflared` transmite os eventos à medida que chegam quando a origem usa esse tipo de resposta. Se acrescentar Nginx entre o túnel e o serviço, preserve o Host e use `proxy_buffering off` nas rotas SSE. [Streaming no túnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/troubleshoot-tunnels/common-errors/)

## Verificar a publicação e reverter

Execute `node infra/smoke.mjs https://SEU-HOST/mcp` de outra máquina. A sonda confere o identificador público e o escopo anunciado. Também exige que a inicialização MCP por POST e as leituras anônimas de `/mcp` e `/events` recebam `401`, descoberta OAuth e `Cache-Control: no-store`. Depois, conclua o login de um assistente, confira as contas e consulte o saldo do sandbox. Confira também a chegada de um evento assinado da Woovi e o recebimento por SSE. [Conectores](plataformas.md) · [Webhooks](webhooks.md)

Para voltar, execute o mesmo ativador com o identificador da release anterior ainda presente em `/opt/woovi-mcp/releases`, a URL pública e a porta. Refaça a sonda externa. Se a versão também alterou variáveis de ambiente ou a unidade, restaure as cópias correspondentes, execute `systemctl daemon-reload` quando a unidade mudar e reinicie o serviço. Na retirada completa, remova somente a rota, o registro DNS e a regra de cache específicos deste hostname e desative `woovi-mcp.service`. Preserve o túnel compartilhado e as demais rotas.
