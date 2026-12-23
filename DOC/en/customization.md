[Documentation](README.md) / Customization | [Русский](../customization.md)

# What NeoPi remembers

| What you want to keep | Where it lives |
|---|---|
| Who works and which model they use | Assignments in `profile/assignments.json` |
| One agent's duties | `profile/instructions/<role>.md` |
| How to answer in a project | Rules in `profile/prompt/policies.json` |
| When to involve a team | `profile/prompt/mode.json` |
| Experience from past tasks | Profile memory, separate from permissions |

## A rule for one project

After leaving chat, open a terminal at the project root. These commands use the standard launcher.

```powershell
pi policy add brief preference project "List unverified assumptions at the end of each answer"
pi policy list
pi prompt explain --text "Check the release plan"
```

A project rule is tied to the current directory. Choose `global` for all projects. In chat, you can ask for a proposed rule, review the change, and confirm it. See the list with `/policies`.

`pi prompt` scores instruction blocks. It does not include history, provider templates, or current memory. See [rule precedence and versions](../../POLICIES.en.md).

## Models and automation

`Setup.cmd` runs installation and the `onboard` wizard. In an interactive console the wizard checks for Node, npm, Git, and SSH on PATH, shows roles, and offers settings. It does not read keys, connect to servers, or check whether model access was purchased. An empty answer preserves the current value. Enter `yes` after reviewing the plan to apply it.

For automation, use the same plan from the command line. Replace `provider/model` with an available model identifier.

```powershell
node neopi.mjs onboard inspect
node neopi.mjs onboard plan --model provider/model --memory off --context on --auto-update off
node neopi.mjs onboard apply --model provider/model --memory off --context on --auto-update off --plan <hash>
```

To change only the coordinator model, use `--coordinator` instead of `--model`. `--model` changes the coordinator, memory, and built-in worker models. Custom role assignments are preserved. Set role assignments in the profile to use different models. Changing a model or instruction may require new outbound consent. Initial setup does not grant external-operation permissions.

Thinking levels depend on the model. To create a role, see [administration](../../ADMIN.en.md). Replacing the whole assignments file manually may destroy other settings.

## Memory and context

Choose the command for the feature you need.

```text
node neopi.mjs context on
node neopi.mjs context off
node neopi.mjs memory on
node neopi.mjs memory off
```

Context Mode provides selective search for permitted roles. Context Fold handles session context compaction. Built-in search is limited by the role contract. `pi extensions` shows component origins and limits.

Automatic memory requires a separate privacy plan for the `memory-editor` role and the model in `memoryModel`. This role processes selected owner messages in new sessions. The old archive remains separate. `doctor` shows the owner's choice in `memoryAuto`, consent in `memoryConsent`, and automatic-analysis readiness in `memoryAutoActive`. Review drafts with `/memory21 draft` and the ID from the notification. Saving requires `/memory21 approve` with the same ID.
