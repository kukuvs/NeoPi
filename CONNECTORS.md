# Local connector permissions

**RU** · [English](CONNECTORS.en.md)

NeoPi connects shell, SSH, MCP and HTTPS through owner approved operations. A role cannot create, broaden or approve a grant. Each grant binds one role to one normalized operation using SHA-256. No match means deny. There is no `shell.full` grant.

Run the commands from the selected NeoPi installation. The connector policy is stored in that profile's `connectors-policy.json`; it is separate from role instructions. First inspect the operation plan, then copy its hash into the allow command. For PowerShell, use a single quoted JSON string:

```powershell
$op = '{"id":"node_version","connector":"shell","executable":"node","args":["--version"]}'
node neopi.mjs connectors plan --role reader --operation $op
node neopi.mjs connectors allow --role reader --operation $op --plan <allowPlan>
node neopi.mjs connectors status
```

The shell adapter starts only an allowlisted executable with the exact approved argument vector, `shell: false`, a bounded time and output. It does not interpret a command string. For example, this grants just `node --version`; it does not grant arbitrary Node scripts or general PowerShell. The optional `cwd` is an exact local path included in the operation hash.

SSH binds the host and exact remote command. It calls the system `ssh` client with a noninteractive terminal and no shell interpolation by NeoPi:

```powershell
$op = '{"id":"host_uptime","connector":"ssh","host":"server.example","remoteCommand":"uptime"}'
node neopi.mjs connectors plan --role reader --operation $op
node neopi.mjs connectors allow --role reader --operation $op --plan <allowPlan>
```

MCP starts a local stdio server from the exact approved `node`, `python` or `python3` executable and argument list. It calls one named MCP tool and allows only the declared primitive input fields. Example:

```powershell
$op = '{"id":"fixture_lookup","connector":"mcp","server":"local_docs","method":"lookup","transport":{"command":"node","args":["mcp-docs.mjs"]},"inputSchema":{"type":"object","properties":{"key":{"type":"string","maxLength":80}},"required":["key"],"additionalProperties":false}}'
node neopi.mjs connectors plan --role reader --operation $op
node neopi.mjs connectors allow --role reader --operation $op --plan <allowPlan>
```

Web operations are exact HTTPS GET URLs. Redirects, credentials in URLs, URL fragments, and oversized bodies are rejected. No headers or request body can be supplied by the role:

```powershell
$op = '{"id":"release_notes","connector":"web","url":"https://docs.example.org/release-notes"}'
node neopi.mjs connectors plan --role reader --operation $op
node neopi.mjs connectors allow --role reader --operation $op --plan <allowPlan>
```

Every `allow` requires the hash printed by `plan`. Changing any operation field or role invalidates that hash. To revoke one exact grant, use its operation hash:

```powershell
node neopi.mjs connectors revoke --role reader --plan <operationHash>
```

The bridge loads grants from the selected profile and registers only those matching the active role. Built-in and Studio user role definitions include their exact approved connector tool names after a NeoPi restart, so Swarm can launch them through the same capability contract. New grants take effect after restart; revocations are checked again when each tool runs and take effect immediately. Imported legacy roles are excluded from this grant path; use their separate migration permission workflow. Tool results flow through Pi's normal outbound guard; secrets remain blocked by that guard. Shell and SSH process output is bounded but can still contain private data, so only approve operations whose output is suitable for the role. This connector layer does not activate imported extensions or packages.

Tests use synthetic policy files, a local child-process MCP fixture and injected web/MCP transports. They do not make external network requests. SSH execution and real web destinations require an explicit local grant and are not exercised by the test suite.

## Локальный мост

У операции MCP поле `transport.url` поддерживает только адрес вида `http://127.0.0.1:<порт>/mcp` и метод `tools/list`. После согласования NeoPi запрашивает первую страницу каталога и возвращает число инструментов и признак продолжения. Переходы по перенаправлениям запрещены.

Для SSH через совместимый локальный MCP-мост задайте `bridgeUrl` того же формата. Тогда `host` обозначает алиас моста, `remoteCommand` содержит согласованную команду целиком. Оба поля и адрес входят в хеш разрешения. Мост должен поддерживать `execute_command` с аргументами `target`, `command`, `use_sudo=false` и возвращать подтверждение цели, команды и кода завершения. При ошибке автоматического перехода на прямой SSH нет. Для временных проверок после вызова отзовите разрешение тем же хешем и проверьте `connectors status`.
