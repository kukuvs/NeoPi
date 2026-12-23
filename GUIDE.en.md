# NeoPi 2.5.0: Manual Check and Recovery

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
