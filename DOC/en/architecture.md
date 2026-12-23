[Documentation](README.md) / Architecture | [Русский](../architecture.md)

# NeoPi architecture

NeoPi combines a pinned Pi version, extensions, and a separate owner profile. The installer selects the active engine. Engine code prepares roles and starts a Pi session in the working directory.

## Task flow

```mermaid
flowchart TD
    U["Owner request"] --> B["Role, mode, applicable instructions"]
    B --> G{"Outbound check"}
    G -->|Blocked| X["Local explanation"]
    G -->|Allowed| C["Coordinator"]
    C -->|Simple question| R["Answer"]
    C -->|Composite task| S["Swarm graph"]
    S --> A["Workers with their own consent"]
    A --> T{"Operation allowed?"}
    T -->|Yes| W["Tool and result"]
    T -->|No| H["Limit or clarification"]
    W --> V["Result review"]
    V -->|Revise| S
    V -->|Accepted| R
```

This is simplified. The outbound check runs for provider requests, including worker requests. Tool output may also be included in the next request.

## File ownership

```text
NEOPI_HOME/
├── bin/                    pi and neopi commands
├── neopi.mjs               loader
├── active.json             current and previous releases
├── releases/<id>/          version code and dependencies
├── generated/<id>/         built role definitions
├── profile/                owner data
│   ├── assignments.json    models and settings
│   ├── instructions/       role instructions
│   ├── prompt/             rules and mode
│   └── agent/              Pi data
├── .lifecycle/             switch journal and backups
└── running.lock            current operation owner
```

**Updates.** The loader prepares a release, checks it using a separate profile, and switches the selected version. Its journal covers the switcher, loader files, and commands. It does not contain a full copy of user data.

**Rules.** `engine/core/prompt.mjs` selects instructions by role, project, request, and operation. `engine/bridge.ts` connects them to the session. Semantically similar wording may not match automatic selection. Text instructions do not replace code checks.

**Permissions.** Access is limited to the intersection of requested, installed, policy-allowed, and approved capabilities. Writes are further limited to assigned paths. `engine/outbound.mjs` checks consent to send data. SSH and other external operations require separate authorization.

**Swarm.** The coordinator can create a team with `team_create` and launch tasks with `team_execute`. `team_status`, `team_review`, and `team_finish` separate observation, result evaluation, and completion. A successful process exit does not by itself mean the task is solved.

**Compatibility.** Pi is pinned to 1.10.0. Embedded Pi updates ship with NeoPi. Built-in compatible implementations differ from the original extensions. Importing files does not automatically activate arbitrary code.

[Policy reference](../../POLICIES.en.md) · [For developers](development.md)
