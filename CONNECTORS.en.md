# Local Connector Permissions

[English](CONNECTORS.en.md) | [Русский](CONNECTORS.md)

NeoPi connects shell, SSH, MCP, and HTTPS through owner-approved operations. A role cannot create, broaden, or approve a grant. Each grant binds one role to one normalized operation using SHA-256. No match means deny. There is no `shell.full` grant.

Run commands from the selected NeoPi installation. Connector policy is stored in that profile's `connectors-policy.json`, separately from role instructions. First inspect the operation plan, then pass its hash to `allow`. In PowerShell, use a single-quoted JSON string:

```powershell
$op = '{"id":"node_version","connector":"shell","executable":"node","args":["--version"]}'
node neopi.mjs connectors plan --role reader --operation $op
node neopi.mjs connectors allow --role reader --operation $op --plan <allowPlan>
node neopi.mjs connectors status
```

The shell adapter starts only an allowlisted executable with the exact approved argument vector, `shell: false`, bounded time, and bounded output. It does not interpret a command string. This example grants only `node --version`, not arbitrary Node scripts or general PowerShell. Optional `cwd` is an exact local path included in the operation hash.

SSH binds the host and exact remote command. It uses the system `ssh` client with a noninteractive terminal and no shell interpolation by NeoPi:

```powershell
$op = '{"id":"host_uptime","connector":"ssh","host":"server.example","remoteCommand":"uptime"}'
node neopi.mjs connectors plan --role reader --operation $op
node neopi.mjs connectors allow --role reader --operation $op --plan <allowPlan>
```

MCP starts a local stdio server from the exact approved `node`, `python`, or `python3` executable and argument list. It calls one named MCP tool and permits only declared primitive input fields:

```powershell
$op = '{"id":"fixture_lookup","connector":"mcp","server":"local_docs","method":"lookup","transport":{"command":"node","args":["mcp-docs.mjs"]},"inputSchema":{"type":"object","properties":{"key":{"type":"string","maxLength":80}},"required":["key"],"additionalProperties":false}}'
node neopi.mjs connectors plan --role reader --operation $op
node neopi.mjs connectors allow --role reader --operation $op --plan <allowPlan>
```

Web operations are exact HTTPS GET URLs. Redirects, URL credentials, fragments, and oversized bodies are rejected. A role cannot supply headers or a request body:

```powershell
$op = '{"id":"release_notes","connector":"web","url":"https://docs.example.org/release-notes"}'
node neopi.mjs connectors plan --role reader --operation $op
node neopi.mjs connectors allow --role reader --operation $op --plan <allowPlan>
```

Every `allow` requires the hash printed by `plan`. Changing any operation field or role invalidates it. Revoke one exact grant using its operation hash:

```powershell
node neopi.mjs connectors revoke --role reader --plan <operationHash>
```

The bridge loads grants from the selected profile and registers only grants matching the active role. Built-in and Studio user role definitions include their exact approved connector tool names after a NeoPi restart, so Swarm can launch them through the same capability contract. New grants take effect after restart; revocations are rechecked on every tool call and take effect immediately. Imported legacy roles use their separate migration permission workflow. Tool results pass through Pi's normal outbound guard, which blocks secrets. Shell and SSH output is bounded but may contain private data, so approve only operations whose output you are willing to expose to that role.
