# Pi Admin

[English](ADMIN.en.md) | [Русский](ADMIN.md)

Pi Admin manages only the explicitly selected NeoPi profile. Chat content can suggest a change but cannot apply it or grant permissions. Applying and rolling back changes require the owner's local confirmation.

## In Pi

The `pi_admin` tool supports `inspect`, `plan`, `validate`, and `verify`. Review the proposal in Pi with `/admin review`; it displays the full planned changes. Apply using the confirmation hash returned by `plan`:

```text
/admin approve <confirmation>
```

Pi then displays a separate local confirmation dialog with the full proposal. After application, the tool checks the files and shows a rollback command:

```text
/admin rollback <rollback-confirmation>
```

Rollback also requires local confirmation. Restart NeoPi after changes so the executor catalog is refreshed.

## PowerShell CLI

Run commands from the checkout or extracted ZIP root. NeoPi uses the profile already selected through `NEOPI_HOME`; `admin` does not find or modify global `~/.pi`. Pass absolute paths for JSON files.

```powershell
$changes = Join-Path (Get-Location).Path 'admin-changes.json'
$planFile = Join-Path (Get-Location).Path 'admin-plan.json'
$receiptFile = Join-Path (Get-Location).Path 'admin-receipt.json'
node neopi.mjs admin inspect
```

Create `$changes` as a JSON array of proposals. For example, a user role, its personal instructions, and an approved skill:

```json
[
  {"kind":"agent","name":"user-reviewer","text":"{\"purpose\":\"Review supplied text\",\"tasks\":[\"Summarize\"],\"criteria\":[\"Use only supplied text.\"],\"knowledge\":[{\"source\":\"guide\",\"text\":\"Keep summaries concise.\"}]}"},
  {"kind":"instruction","name":"user-reviewer","text":"Keep conclusions concise and rely only on the supplied material."},
  {"kind":"skill","name":"summarize","text":"{\"role\":\"user-reviewer\",\"skill\":\"summarize\",\"source\":\"guide\",\"text\":\"Summarize source text in one paragraph.\",\"examples\":[{\"input\":\"A.\",\"expected\":\"A.\",\"actual\":\"A.\"},{\"input\":\"B.\",\"expected\":\"B.\",\"actual\":\"B.\"}]}"}
]
```

Save this JSON without transformation using a PowerShell here-string, then plan, validate, apply with the exact hash, and verify:

```powershell
$planText = node neopi.mjs admin plan $changes
$planText | Set-Content -LiteralPath $planFile -Encoding utf8
$plan = $planText | ConvertFrom-Json
node neopi.mjs admin validate $planFile
$receiptText = node neopi.mjs admin apply $planFile $plan.confirmation
$receiptText | Set-Content -LiteralPath $receiptFile -Encoding utf8
node neopi.mjs admin verify $receiptFile
$undo = node neopi.mjs admin rollback-plan $receiptFile | ConvertFrom-Json
node neopi.mjs admin rollback $receiptFile $undo.confirmation
```

Reapplying a file plan after a full rollback is supported and receives a separate copy of the original files. For a Studio operation, create a new plan after rollback because Studio stores a new revision even when the role returns to its former content.

## Roles and skills

A new role is JSON text with `purpose`, `tasks`, `criteria`, and optional notes `knowledge: [{"source":"...","text":"..."}]`. Its name starts with `user-`. NeoPi Studio creates a registry entry and a limited contract with `tools: none`.

For existing roles, `kind: "agent"` accepts Studio actions `{"action":"learn","source":"...","text":"..."}`, `{"action":"disable"}`, and `{"action":"enable"}`. Personal instructions are stored in `profile/instructions/<role>.md` and read by the NeoPi bridge.

A skill uses `kind: "skill"` and JSON text containing `role`, a matching `skill`, unique source ID `source`, acceptance text `text`, and 2–6 `examples`. Each example has `input`, `expected`, and `actual`; every `actual` must equal `expected`. The source must be a note of a role selected or created in the same plan. Pi Admin sends the skill through Studio's existing propose/check/approve workflow. Approved text appears in role instructions and is available on its next run. Skills are text; they execute no code and add no capabilities.

## Validation and rollback

A plan is bound to the absolute profile path, proposal contents, current file hashes, and Studio revision. `validate` checks them again immediately before application. A profile or Studio change makes the plan stale. After application, `verify` compares the final state with the saved receipt.

Rollback checks the receipt against its locally saved record, all target files, and all backups before the first restore. If a file, role state, or Studio history changed after application, rollback stops without removing subsequent changes. A new role and its skill share one Studio revision and roll back together only if nobody added records after Pi Admin.

Files are stored in `profile/agent/agents`, `profile/agent/policy/capabilities/roles`, `profile/instructions`, the `profile/studio` registry, and `profile/.neopi-admin` backups. Symlinks, hard links, unsafe names, recognized secret patterns, and unsafe control characters are rejected. Detection is limited, so inspect content before local confirmation. Pi Admin does not activate unknown extensions or packages and does not connect to the global Pi profile.

## Persistent workspace permissions in 3.2

In an approved Autonomous profile, run `pi trust workspace plan <absolute-directory> [role,role] [--tool-data]`. Review every row. Apply with `pi trust workspace apply <absolute-directory> <hash> [role,role] [--tool-data]` using the same options. This replaces this project's role list. The optional flag permits approved tool results for marked workers on their pinned models.

The closest approved ancestor applies. Reader and auditor presets add read-only access. Developer and admin may add declared source creation and checked edits. None adds nothing. Use small sources up to 32 KiB. Read before editing. Shell, SSH and MCP operations still require separate approval. One-shot assignments take precedence.

Run `pi trust workspace revoke <absolute-directory>` to preview and repeat with the returned revokeHash as the last argument to revoke. Check parent grants too. Model and instruction changes invalidate affected approvals. Keep `profile/persistent-permissions.json` local.

## Isolated checks in Autonomous (3.3 RC)

Approve a workspace and tool data for the selected roles first. Replace `<dir>` with its absolute path. Review the plan before applying its hash. Applying replaces the list for that directory. **Child directories inherit execution permissions** within the trusted workspace. The nearest matching directory wins. Revoking a nested grant can restore an applicable parent grant. The final two commands preview and apply revocation.

```text
pi trust exec plan <dir> coordinator,writer js-test
pi trust exec apply <dir> coordinator,writer js-test <hash>
pi trust exec run <dir> coordinator js-test src.js tests.js
pi trust exec revoke <dir>
pi trust exec revoke <dir> <revokeHash>
```

- `js-test` evaluates compatible scripts in QuickJS without Node, network, filesystem or a full module loader. Supply relative source and test paths. The synchronous function `test()` must return `true`.
- `python-syntax` compiles one file without executing it. Requires Python in a standard local installation directory.
- `git-status` returns counts only for a regular repository with bounded Git metadata. Local configuration and hooks are excluded, so results can differ from your Git client.

Checks are disabled by default. `neopi_exec` accepts no shell commands. Failure or denial provides no proof of correctness.
