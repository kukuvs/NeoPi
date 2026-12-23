# NeoPi Agent Instructions

[English](AGENTS.en.md) | [Русский](AGENTS.md)

## Transition to 2.5.0

Do not claim it is installed, tested, or available on GitHub until factually confirmed. The manual check and recovery plan is in [GUIDE.en.md](GUIDE.en.md).

The official Windows launcher is `bin/pi.cmd`. It routes ordinary `pi update` to a GitHub Release; `pi update --local <folder>` selects a package from a local folder. From the selected installed folder root, `node neopi.mjs update` preserves that folder as the local source. For the former installed version 2.3.2, first run `node neopi.mjs update --github`, then `node neopi.mjs path enable`.

In 2.5.0, old `profile/agent/agents` are preserved. New managed files are created separately under `generated/<engineId>` and must not be edited manually. `pi adopt <role>` shows a plan that transfers only the instruction body; `pi adopt <role> <confirmation>` applies the matching plan. This does not enable old extensions, tools, or permissions; fresh consent is required afterward.

Diagnostics: `pi doctor`, then `pi doctor --repair` if needed; capability catalog: `pi extensions`. Do not describe local commands `pi mode <mode>`, `pi prompt inspect [--role name] [--text prompt]`, or `pi policy list` as verified before publication. Pi uses its standard `/model`; `/permissions` requires local confirmation of the exact role, provider, and model. `/exit` ends the session locally.

Work only with the explicitly selected NeoPi installation folder and profile. The package's checked platform is Windows. Do not claim support for other operating systems.

## Installation

Node.js 24 or later with npm is required. From the root of an extracted ZIP or checkout, the commands are the same:

```text
node neopi.mjs install
node neopi.mjs onboard inspect
node neopi.mjs status
node neopi.mjs doctor
```

Select a profile with `NEOPI_HOME` set to an absolute path, or use `%USERPROFILE%\.neopi`. Choose a separate folder outside source, engine, and `.pi` directories. After successful installation, run `node neopi.mjs start`.

Before installing into an existing directory, check its purpose. A clean Pi profile is not automatically upgraded to NeoPi. An incompatible profile schema is not migrated automatically. On a version conflict, stop, preserve the profile, and report the reason.

## Safe configuration

`node neopi.mjs onboard` proposes settings and applies an agreed plan. In automation, use `onboard plan` and `onboard apply` with identical parameters and hash. Do not enable automatic release downloads, memory, or external operations without the owner's choice. See [role administration](ADMIN.en.md), [connector permissions](CONNECTORS.en.md), and [policies](POLICIES.en.md).

Authorize providers through Pi's standard mechanisms. Never request or print secrets, or put them in logs, commands, docs, source, or `assignments.json`. Model assignments use `provider/model` and a supported thinking level. User roles start with `user-`; their instructions live at `profile/instructions/<role>.md` inside the profile.

Switches use `node neopi.mjs context on|off` and `node neopi.mjs memory on|off`. Profile schema is 1. Do not manually migrate or overwrite user files during updates. A GitHub checkout alone is not a ready update source. `update` checks the package in the selected installation folder.

## Imported role compatibility

Imported roles from `profile/agents/legacy` receive no permissions initially. To grant permissions, compare the selected role against an explicitly supplied absolute `--source`; name, model, thinking, and full instruction text must match. The hash confirmation from `migrate permissions` is required before `migrate activate`. Requests come from checked frontmatter, not the manifest; the original manifest is not rewritten.

Allowed capabilities are limited to workspace read/grep/find/list and Context Mode search. Do not activate unknown extensions or packages. UI, Swarm, Fold, Memory, and Context Mode may have built-in compatible implementations; describe them as built-in equivalents, not enabled original components. `doctor --deep --source <path>` checks correspondence and effective roles and shows aggregate results without local paths or package names.

Revocation requires a separate confirmed plan: run `node neopi.mjs migrate permissions --source <absolute-source>` without `--roles`, then `node neopi.mjs migrate deactivate --source <same-source> --plan <confirmation>`. Migration rollback removes a permission record only when its migration version matches, and restores it if rollback fails. Preserve user changes before rollback; modified migration files cause a safe conflict.

## Migrating the standard Pi profile

For an explicit migration, specify the source as an absolute path to `~/.pi/agent`, and set `NEOPI_HOME` to a separate NeoPi profile folder. First run `node neopi.mjs install`, then preview:

```powershell
$env:NEOPI_HOME = Join-Path $env:USERPROFILE 'NeoPiProfile'
$source = Join-Path $env:USERPROFILE '.pi\agent'
node neopi.mjs migrate inspect --source $source
node neopi.mjs migrate plan --source $source
```

Review the output and run the printed `migrate apply` command with the same source path and plan hash passed through `--plan`. The hash no longer matches if the source changes before application. The filter skips known private names and recognizable credential patterns but cannot detect every secret. Review extension and skill files for secrets and private data before applying. Roles are imported as text with limited authority. Extension and package files remain inactive; old tools are not run.

Rollback uses `node neopi.mjs migrate rollback --source $source`. It removes only migration-created files whose contents have not changed. If a file was edited, rollback stops with a conflict. Import requires a valid role model or valid default model from source settings. Proposed settings are stored separately and do not replace active NeoPi settings. Apply and roll back with NeoPi stopped, then run `status` and `doctor`. These commands are available from an extracted ZIP or checkout root.

## Updates and recovery

At the owner's request, check a stable GitHub Release with `node neopi.mjs update --check` and install with `node neopi.mjs update --github`. Installation trusts publisher kukuvs/NeoPi and compares SHA-256 with GitHub metadata. This is not an independent signature. If automatic updates at startup are enabled, disable them before rollback with the owner's agreement.

`node neopi.mjs update` checks a local release on a temporary profile, then switches the active version. From a checkout it uses the local `engine` folder; from a ZIP it uses that ZIP's contents. `node neopi.mjs rollback` returns to the previous installed release. The profile is stored separately from releases.

If a command reports NeoPi is busy, first verify the process has ended. Delete `running.lock` only afterward. Then run `node neopi.mjs status` and `node neopi.mjs doctor`. On error, preserve the profile and report a short reason without secret values.

## Source checks

From the checkout root:

```text
node scripts/audit.mjs
npm test
python scripts/build.py
```

For installation and rollback checks, use a temporary profile and empty test workspace. Do not connect personal working data.

## Outbound consent

Before sending, the check scans the assembled payload: system prompt, history, tool arguments and results, attachments, and metadata. Detected secrets are blocked without exception; role and local information require exact local consent.

Show status and create a plan from the NeoPi installation root:

```text
node privacy.mjs status --role reader --provider openai --model gpt-6-luna
node privacy.mjs plan --role reader --provider openai --model gpt-6-luna
```

The plan prints separate `allowPlan` and `revokePlan` hashes. Apply the relevant hash:

```text
node privacy.mjs allow --role reader --provider openai --model gpt-6-luna --plan <allowPlan>
node privacy.mjs revoke --role reader --provider openai --model gpt-6-luna --plan <revokePlan>
```

Consent is stored in `profile/outbound-policy.json` and binds a role to the SHA-256 of its full instruction text, including personal instructions, plus provider and model. Changing instructions or model invalidates consent. The CLI does not show instruction text, connect to the network, or store secrets. Service absolute Windows/Unix paths in the system prompt are anonymized before checking; Windows, Unix, and UNC paths in history and tool payloads are blocked. Common dotenv assignments and bearer tokens are checked; detection is not exhaustive. Built-in equivalents do not mean original extensions or packages are active.

Capabilities activate only at the intersection of `requested`, `installed`, `policy`, and `approved`. Writes and edits additionally require the exact path in `assignedPaths`. Shell, SSH, MCP, and HTTPS operations can receive separate approval through `connectors plan` and `connectors allow`. Do not grant broad permissions or pass secrets in parameters. Check the role and full operation against the owner's decision. Arbitrary shells and package installation are unavailable by default. Use synthetic profiles, local processes, and mock transports for tests.
