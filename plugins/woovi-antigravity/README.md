# Woovi Sandbox para Google Antigravity

Baixe o [ZIP do repositório](https://github.com/dealni/woovi-mcp/archive/refs/heads/main.zip), extraia e abra um terminal na pasta `woovi-mcp-main`. Se você já clonou o repositório, use a pasta do clone.

```sh
agy plugin install ./plugins/woovi-antigravity
agy plugin list
```

No Antigravity, abra **Customizations → Installed → Woovi Sandbox → MCP Servers** e escolha **Authenticate**. Pelo CLI, use **/plugin → Installed → Woovi Sandbox → Sign in**. Autorize a conexão pelo navegador com a senha do operador do MCP.

Peça “Qual é o saldo da minha conta de teste?”. O resultado inclui o alias consultado. Se houver mais de uma conta, indique o alias ou peça a lista para escolher. O erro `WOOVI_NOT_CONFIGURED` indica que a instância aguarda uma conta.
