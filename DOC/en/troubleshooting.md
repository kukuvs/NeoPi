[Documentation](README.md) / Troubleshooting | [Русский](../troubleshooting.md)

# Common problems

Start with `where.exe pi` and `pi status`. Make sure you are checking the same installation you launched. In PowerShell, `Get-Command pi -All` also shows functions and aliases. If `pi` is unavailable, open the selected installation root and run `node neopi.mjs doctor`.

## Starting

### pi command not found or opens old Pi

1. Close the whole terminal application, including tabbed windows, then reopen it.
2. Run `bin\pi.cmd` directly from the intended installation. In PowerShell use `.\bin\pi.cmd`.
3. If direct launch works, run `node neopi.mjs path plan` from the install root. Run `node neopi.mjs path enable` only if you want to change user PATH.

`pwsh is not recognized` may indicate an old personal launcher. The standard 2.5 `pi.cmd` calls Node directly. In Nushell, prefix an external command path with `^`.

### NeoPi is busy although the window is closed

`running.lock` protects the install from two concurrent changes. A terminal window may close before its process.

- If `pi doctor` shows a live process, return to its window and end the session with `/quit`. Do not terminate all Node processes.
- In 2.5, a record for a finished process with a verifiable owner may be released on the next launch.
- For a damaged record, first make sure this installation has no sessions. Run `pi doctor --repair`. If it returns a plan, review it and then run `pi doctor --repair <confirmation>`.
- If ownership cannot be established, stop. Do not delete the lock at random. Older versions may not have the repair command.

## Sign-in and models

### No models available

Open `/login`, finish sign-in, and check `/model`. Make sure the selected model is available to this account. Sign-in in another profile is not carried over automatically.

### Outbound request blocked (no_consent) mismatch: policy

Account sign-in and permission to send model data are checked separately. Signing in again does not create consent.

1. In `/model`, check the actual model for this session.
2. Open `/permissions`. For the first response, select the coordinator and verify provider and model. If rules changed, find out why first.
3. Confirm the needed permission and send a short request without attachments.
4. If only a worker is blocked, check its role separately. For an older interface, use the [local consent plan](privacy.md) for your version.

If a detected secret caused the block, remove sensitive data from the request and context. More permissions will not help.

### Coordinator answers but an agent does not start

After leaving the session, check `pi mode`. `personal` prevents delegation. Then check model assignment, role consent, and access to required tools. Imported roles are restricted initially. See [how to check a team](teams.md).

## Tasks and updates

### RUNNING but no result

Ask the coordinator to check graph state, the worker's latest result, and whether the expected file exists. With `Stale objective or revision`, fetch current graph state again. Do not start a second worker to write the same file while the first one's state is unknown.

`ALREADY APPLIED` describes a repeated edit. Read the file and verify the result first. Do not resend the same edit.

### Same version remains after update

Check `pi update --check`. If there is no newer stable version, no switch occurs. An old script may reinstall the local version. [Compare update sources](updates.md).

### My instruction disappeared after update

Check the active installation and saved file in `profile/agent/agents`. For old definitions, review the plan with `pi adopt <role>`. Do not edit `generated` manually.

## If unresolved

[Open an Issue](https://github.com/kukuvs/NeoPi/issues) with NeoPi and Node.js versions, shell name, steps, expected result, and a sanitized error. Remove personal paths, server addresses, session IDs, and prompt contents. Do not attach your profile or auth file.
