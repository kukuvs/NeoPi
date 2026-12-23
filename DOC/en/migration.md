[Documentation](README.md) / Migration | [Русский](../migration.md)

# Migrate a standard Pi profile

Migration reads the selected `~/.pi/agent` folder as its source and writes imported roles and copies of local files into a separate NeoPi profile. It does not migrate auth tokens, conversation history, sessions, or databases. Sign in to your provider separately with standard Pi tools after configuring NeoPi.

First install NeoPi with a dedicated profile folder. In PowerShell, set absolute paths. Specify the source explicitly so the command does not search for a profile:

```powershell
$env:NEOPI_HOME = Join-Path $env:USERPROFILE 'NeoPiProfile'
$source = Join-Path $env:USERPROFILE '.pi\agent'
node neopi.mjs install
node neopi.mjs migrate inspect --source $source
node neopi.mjs migrate plan --source $source
```

`inspect` shows detected roles, settings, extensions, packages, and skipped sensitive material. `plan` prepares a preview and plan hash. Review warnings and rejected roles. The filter skips known private file and directory names and files with recognizable credential patterns. It cannot find every secret in arbitrary text. Before applying, inspect selected `skills` and `extensions` for secrets and private data. If the source changes before confirmation, the old hash no longer works. To apply, run the printed `migrate apply` command with the same `--source` and the value passed to `--plan`.

Apply creates roles with limited permissions, copies discovered files from `skills`, `extensions`, and root `AGENTS.md` into migration storage, and saves proposed settings separately from active NeoPi settings. Each role needs an allowed explicit model or an allowed default model from the source settings. Extension and package code stays inactive. Migration does not enable packages, run old tools, or restore authorization. Name conflicts or an existing migration need review; do not delete the profile to bypass a conflict.

Before rollback, save any changes you need. Rollback removes only migration-created files whose contents match their recorded hashes. A changed file causes a conflict and is left in place. Command:

```powershell
node neopi.mjs migrate rollback --source $source
```

NeoPi must be stopped for `apply` and `rollback`. After applying, check with `node neopi.mjs status`, `node neopi.mjs doctor`, then run `node neopi.mjs start`.

## Compatibility and imported role permissions

Imported roles and extension/package files remain separate from active configuration. Original extensions and packages never run automatically. NeoPi uses only checked built-in compatible implementations of UI, Swarm, Fold, Memory, and Context Mode; unknown and unsupported imports remain blocked.

After migration, you can compare old roles with the same source by name, model, thinking, and exact instruction text. This also works for an existing migration manifest without `requests`; the manifest is not rewritten. In PowerShell:

```powershell
node neopi.mjs migrate permissions --source $source --roles legacy-reviewer,legacy-reader
node neopi.mjs migrate activate --source $source --roles legacy-reviewer,legacy-reader --plan <confirmation>
node neopi.mjs doctor --deep --source $source
```

`permissions` displays role matches and permissions explicitly requested in source frontmatter, then prints a confirmation hash. Replace `<confirmation>` with that value. Only limited workspace read/grep/find/list and Context Mode search are allowed; selection applies only to listed roles. Mismatching roles are skipped. Original extensions and packages remain disabled; deep doctor reports aggregated results, without paths or package names by default.

To revoke permissions, request an empty plan again with `node neopi.mjs migrate permissions --source $source`, then confirm it: `node neopi.mjs migrate deactivate --source $source --plan <confirmation>`. Normal migration rollback removes permissions only when tied to the same migration version; conflicts or manually changed files stop rollback and preserve data. Newer instructions and user files are not overwritten.

If NeoPi reports that it is busy, check that the process has ended. Delete `running.lock` only after confirming process completion. Then run `status` and `doctor`. If an error occurs, preserve the profile and report the reason without secrets.

## Move local archives on Windows

Stop processes for the selected installation. From the unpacked release, specify the existing profile with an absolute `NEOPI_HOME` path. Check session count and size before applying a plan.

```powershell
$from = Join-Path $HOME '.pi\agent'
$to = Join-Path $env:NEOPI_HOME 'profile'
node engine/personal-history.mjs plan --source $from --profile $to
node engine/personal-history.mjs apply --source $from --profile $to --plan <hash>
node engine/personal-memory.mjs inspect --source $from
node engine/personal-memory.mjs import --source $from --destination "$to\archives\memory"
node engine/personal-integrations.mjs --source $from --profile $to
```

The archive contains original conversations and may contain secrets. Keep the profile separate from the project. Do not publish it or local search output. The archive is not inserted into prompts and does not resume old conversations.

```text
node neopi.mjs archive history list
node neopi.mjs archive history search "text"
node neopi.mjs archive history read <id>
node neopi.mjs archive memory search "text"
```

Search returns up to 50 history matches and 20 memory matches. History is stored in `profile/history/pi-archive`. `node engine/personal-history.mjs rollback --profile $to` removes the copy after checking hashes. The source remains in place. The memory snapshot includes pi-hermes-memory and projects-memory. SQLite search is limited to known text columns.

The integration inventory is at `profile/migrations/personal-integrations/inventory.json`. It accounts for settings.json, mcp.json, and explicit SSH aliases. To recreate it, pass `--refresh` with the lowercase SHA-256 of the current inventory. The command does not grant permissions or activate code.
