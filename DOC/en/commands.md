[Documentation](README.md) / Commands | [Русский](../commands.md)

# Where to enter commands

Commands beginning with `/` go **in chat**. Other `pi` examples run **in a terminal** after setup of the standard launcher. Close the active session before changing the installation.

## In chat

| Command | Action |
|---|---|
| `/login` · `/model` | Sign in and choose the session's actual model |
| `/permissions` | Review roles' data-sharing consent |
| `/mode` · `/policies` | Choose a mode or view user rules |
| `/admin review` | Review an administrator proposal |
| `/todo add Check result` · `/todo list` · `/todo done 1` | Manage a list within the current session |
| `/document inspect file.pdf` · `/document extract file.docx` | View metadata or local document text |
| `/ponytail lite task` · `/ponytail full task` | Prepare an editable request for minimal changes |
| `/memory21 draft <id>` · `/memory21 approve <id>` | Review a memory draft and separately approve saving |
| `/quit` · `/exit` · `/close` | End the session |

For `/document`, use a relative path without spaces. Simple PDF and DOCX files up to 24 MiB are supported. Scans without a text layer need separate OCR.

## In a terminal

| Command | Action |
|---|---|
| `pi` · `pi --version` | Start chat or show version |
| `pi status` · `pi doctor` | Check selected install and local readiness |
| `pi extensions` | View extension origins and limits |
| `pi mode` · `pi mode balanced` | Show or change mode |
| `pi policy list` | View profile rules |
| `pi prompt inspect --role reader` | Inspect a role's instruction composition |
| `pi prompt diff --compare research --text "Compare prices"` | Compare two instruction compositions |
| `pi context on` · `pi context off` | Toggle Context Mode |
| `pi memory on` · `pi memory off` | Change automatic-memory setting |
| `pi update --check` · `pi update` | Check or install a GitHub Release |
| `pi update --local <folder>` | Select an unpacked package |
| `pi rollback` | Restore the previous installed version |

Replace angle-bracket values with your own. For direct Node invocation, see [update source differences](updates.md).


After a request, `/policies` reports the core scopes and personal rules used in that turn. Use `pi policy list` for all stored rules. The footer shows automatic memory status. Reopen the session after changing memory permissions.
