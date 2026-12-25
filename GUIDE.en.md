# NeoPi 2.5.2: Manual Check and Recovery

[English](GUIDE.en.md) | [Русский](GUIDE.md)

This checklist is a plan for the owner of an installed copy after publication, not a report of completed checks. The package is intended for Windows and requires Node.js 24 or later.

## Before updating

1. Check that `pi` starts from the installed NeoPi `bin/pi.cmd`. This entry point routes ordinary `pi update` to a stable GitHub Release. Do not update while a Pi session is active.
2. Make sure no NeoPi process is running. Do not remove `running.lock` while a process may still be active.
3. Back up the profile using the method accepted for your installation. Do not place the backup inside the active releases directory.
4. If version 2.3.2 is installed, update the package from its root and enable the standard launcher in PATH:

   ```text
   node neopi.mjs update --github
   node neopi.mjs path enable
   ```

   Reopen the terminal afterward so it picks up the updated PATH.

## Trial run

1. Check available versions with `pi update --check`. Ordinary `pi update` installs a GitHub Release. Select a local build explicitly with `pi update --local <folder>`. Direct `node neopi.mjs update` preserves the local source of the selected installation folder.
2. Run `pi doctor`. If diagnostics offer safe repair, read the summary and use `pi doctor --repair`. Do not accept changes you do not understand or copy secrets into chat or logs.
3. Run `pi extensions` and review actual versions, origins, limitations, and required permissions. A built-in equivalent does not mean the original extension or package is active.
4. Check roles and data under `generated/<engineId>`. This is managed materialized engine output; do not edit it. Old `profile/agent/agents` files remain in place and are not automatically migrated to the new schema.
5. If an old role's instruction is needed, first run `pi adopt <role>`. Read the plan and save the displayed confirmation. Only after the owner decides, apply `pi adopt <role> <confirmation>`. The command transfers the instruction body, not old permissions, tools, extensions, or packages. After the change, review `/permissions` and give fresh consent for the exact role, provider, and model.
6. Open Pi in an empty test workspace. Check `pi mode <mode>`, `pi prompt inspect [--role name] [--text prompt]`, and `pi policy list`. These diagnostic commands must not send text to a model.
7. In interactive Pi, select a model with the standard `/model` command. Check `/permissions`: the owner confirms the current role, provider, and model before sending. Try cancelling the confirmation and verify that no request is sent. Then approve the selected combination and send a non-personal test request.
8. Exit Pi with `/exit`. Run `pi doctor` again to check the final state.

## Recovery

If an update or diagnostic fails, preserve the profile and error text without credential values. Make sure NeoPi is stopped, then run `pi doctor` and review its safe recommendations. Do not delete the old role directory, profile, or lock file to bypass a conflict.

To return to the previous active release, run `node neopi.mjs rollback` from the installed folder. Before rollback, turn off automatic updates if the owner previously enabled them. After returning, run `node neopi.mjs status` and `node neopi.mjs doctor`. If rollback reports a conflict with user changes, stop and preserve the profile for separate review.

Do not treat a GitHub Release as published until it appears in the official repository. Documentation alone does not confirm that a ZIP exists, tests passed, or a particular installation is suitable.

## Local candidate before publication

For an initial look, extract the ZIP into a new folder. Set `NEOPI_HOME` to a new absolute path outside source files and other profiles. From the extracted folder, run `node neopi.mjs install`, then `node neopi.mjs onboard` and `node neopi.mjs doctor`. Start with `node neopi.mjs start` without changing PATH. Sign in with `/login`, check the actual model, and confirm specific permissions with `/permissions`. Check the first response and local exit with `/exit`.

For a separate update check, use only a backup copy. Stop its sessions, set `NEOPI_HOME` to that copy, and run `node neopi.mjs update` from the newly extracted package. Change to the copy's root and run `node neopi.mjs status` and `node neopi.mjs doctor`. Compare your files with the backup. Stop on conflict. Check rollback only when a previous version is present.

A damaged lock requires verifying that no live process exists before `pi doctor --repair <confirmation>`. Use the value from a fresh plan. After changing PATH, a full terminal restart or a new Windows sign-in may be needed.

## 3.1 RC · Trust and temporary permissions

An upgrade keeps existing individual grants. Unless configured, there is no group consent. Check `pi trust status`, `pi agent list` and `pi doctor`.

Review `pi trust plan balanced reader,writer` or use `verified` instead of the list to inspect eligible built-ins and verified migrated roles. Check every model, operation and data category. Only the owner should confirm with `pi trust apply balanced reader,writer <hash>` using the identical list and confirmation. Each plan replaces the group. To withdraw it, run `pi trust revoke` then `pi trust revoke <hash>`. Individual consents remain independent.

Safe excludes writers and connectors from group plans. Balanced permits previously approved writes to assigned paths. Autonomous and custom accept previously approved connector operations. Only autonomous enables automatic creation of new user- text drafts. Drafts receive no runtime grants. No mode grants arbitrary shell access.

Use `pi trust leases` and `pi trust stop <id>` to block the next operation of an active worker. Completed actions are preserved. Inside Pi see `/trust`, `/trust history` and `/trust explain`. Swarm can use approved alternative roles. Bounded capacity retries require proof that the worker never started.

## Disk space and rollback from 3.3 RC7

After a successful update NeoPi keeps the current engine and one version for `pi rollback`. Cleanup runs after activation commits. The whole `node_modules` folder inside an engine is npm-managed. Keep personal files in the profile or project. Unrecognized directories, modified sources and linked trees are skipped.

- `pi doctor` reports release count and free space, with a warning below 512 MiB.
- `pi storage` reports verified engine bytes and a cleanup plan. Profile data and external backups are excluded.
- `pi cleanup` previews removal. Close your Pi session, review the list and use the printed `pi cleanup --apply <confirmation>`. A changed plan needs a new confirmation.

After upgrading from an older installer, run `pi storage` and use `pi cleanup` if needed. Future updates rotate engines automatically. Schema 1 updates do not duplicate the profile. The installer tracks the last recognized backup of its bootstrap and selection files. Personal backups, untracked legacy folders and session history remain under owner control.
