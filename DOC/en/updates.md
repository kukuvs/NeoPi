[Documentation](README.md) / Updates | [Русский](../updates.md)

# Update the engine and keep your profile

First close sessions with `/quit`, check `where.exe pi`, and back up the selected installation in a protected location. It may contain sign-in data and history. Record the current version from `pi status`.

## Choose a source

| Command | Version source |
|---|---|
| `pi update --check` | Check stable GitHub Release without installing |
| `pi update` | GitHub Releases through the standard 2.5 `bin/pi.cmd` |
| `pi update --local <folder>` | Unpacked folder containing `neopi.mjs` and `engine` |
| `node neopi.mjs update` | Local package from which the command runs |
| `node neopi.mjs update --github` | Explicit request for stable GitHub Release |

The GitHub loader checks size and SHA-256 against GitHub metadata. Trust relies on the publisher and platform; there is no independent signature. An unpublished candidate cannot be obtained through `pi update`.

## If you have version 2.3.x

The old launcher may direct `pi update` to a local package. To check a candidate, use a **separate copy** and follow the [manual check procedure](../../GUIDE.en.md). Close the copy, set `NEOPI_HOME` to its absolute path, and run `node neopi.mjs update` from the unpacked new package.

After switching, run `node neopi.mjs path plan` from the updated installation root. If you choose to change the command, apply `node neopi.mjs path enable`. Leave PATH unchanged for a separate trial copy.

## Check the result

1. Compare `pi status` before and after. Check current and previous IDs.
2. Run `pi doctor` and `pi extensions`. Check your roles, models, and rules.
3. Old definitions remain in `profile/agent/agents`. To migrate changed role text, review `pi adopt <role>` and apply `pi adopt <role> <confirmation>` only after checking it. Permissions are not carried over.
4. Open `/permissions`. Changed instructions may require new consent.

## Restore the previous version

If auto-update is enabled, first disable it through `pi onboard`, or the next start may restore the new version. If a previous version is available, close the session and run:

```powershell
pi rollback
pi status
pi doctor
```

Engine rollback does not restore deleted user files. If the profile schema conflicts or definitions were changed, stop and preserve a copy. Do not edit `active.json` manually.

[Troubleshooting](troubleshooting.md) · [Installation layout](architecture.md)
