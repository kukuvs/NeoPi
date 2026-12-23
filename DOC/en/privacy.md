[Documentation](README.md) / Privacy | [Русский](../privacy.md)

# Who receives task data

## When Swarm requests consent

In an interactive terminal, `team_execute` presents each missing role, provider and model before creating a graph. Approval persists per role. Declining stops the launch. To reconsider in the same session, use `/permissions <role>`, for example `/permissions reader`, then repeat the request. A rejected launch has no graph to resume.

Check `outbound` in the catalog. A value of `consent_bound` means the current instructions and model match the grant. For `model_unavailable`, check sign-in and model availability. In `pi doctor`, `local_only` means no workers have consent and `partial` means some do. This local check does not contact the provider.

Approval grants neither shell access nor a larger workspace. Check the role's tool list. Set up consent before using RPC or print mode.

Check three independent decisions before starting.

| Question | Where to check |
|---|---|
| Which model answers? | `/model` in the current session and each role's assignment |
| What may be sent to the provider? | `/permissions` and local outbound policy |
| Which actions are available? | Role contract, assigned paths, and separately approved operations |

NeoPi runs locally, but content may be sent to the provider when using an external model. Before sending, it checks instructions, history, attachments, metadata, and tool data. Detected secrets are blocked. The filter may miss unknown formats. Remove secrets before sharing files.

Do not publish the installation folder, logs, consents, or screenshots containing profile data. Share a clean release ZIP.

## Grant or revoke consent manually

Close the session first. Replace the provider and model below with your selection. Get a plan and perform only the needed action. Request a fresh plan after changing state.

Run from the root of the installed NeoPi:

```text
node privacy.mjs status --role reader --provider openai --model gpt-6-luna
node privacy.mjs plan --role reader --provider openai --model gpt-6-luna
```

Grant permission with its separate confirmation:

```text
node privacy.mjs allow --role reader --provider openai --model gpt-6-luna --plan <allowPlan>
```

To revoke, obtain a fresh plan and use `revokePlan`:

```text
node privacy.mjs revoke --role reader --provider openai --model gpt-6-luna --plan <revokePlan>
```

`plan` prints separate allow and revoke plans. `allow` and `revoke` require a matching plan hash; it stops matching if the instruction text changes. Permission binds the SHA-256 of the full role instructions, including personal instructions, to the exact provider/model pair. `coordinator` is also supported. Policy is stored in `profile/outbound-policy.json`. Commands print safe metadata only and make no external requests. Service absolute Windows and Unix paths in the system prompt are redacted before checking; Windows, Unix, and UNC paths in user history, tool data, and other fields are blocked. Common dotenv assignments and bearer formats are checked; the scanner does not promise to detect every possible secret encoding.

Capabilities cover local reading, search, and limited writes under `assignedPaths`. Configure individual external operations through [connectors](../../CONNECTORS.en.md). They remain closed without owner approval. Importing a role does not activate arbitrary extensions, full shell, or package installation.

[External operations and SSH](../../CONNECTORS.en.md) · [Consent errors](troubleshooting.md)
