# Changelog

## 3.3.0-rc.7

- Keep the current engine and one rollback version after a successful update. Preserve unknown or modified releases.
- Add local storage inspection, confirmed cleanup and free-space diagnostics. Retain only the latest recognized completed bootstrap backup.

## 3.3.0-rc.6

- Wait for scheduled graph workers in print mode even before their first active slot appears. Do not report the scheduling acknowledgement as the task result.

## 3.3.0-rc.5

- Distinguish isolated JavaScript failures from denied checks and identify direct OpenSSH results without exposing targets.
- End print mode with an explicit error on a rejected, settled finish instead of waiting for an idle worker.

## 3.3.0-rc.4

- Keep approved isolated checks visible to the Swarm coordinator. Verify saved scripts with the available check before accepting them.

## 3.3.0-rc.3

- Recognize pinned versioned OpenAI model identifiers when comparing route costs. Keep unfamiliar models unclassified.

## 3.3.0-rc.2

- Opt in per directory and role to fixed Git status counts, isolated Python compilation and QuickJS tests. No arbitrary shell.
- Reuse matching review evidence and handle unrelated graph revisions without accepting stale work.
- Rank comparable candidates by model tier while preserving capability checks and pinned assignments.
- Wait for native provider retries within a print session without resubmitting the task.

## 3.2.0-rc.3

- Recheck approved project tools in the child process against its launch snapshot and current role. Preserve the original capability hash and enforce revocation before execution.

## 3.2.0-rc.2

- Use the actual connector type for policy selection so opaque operation IDs do not trigger unrelated maintenance instructions.
- Keep project tools consistent between catalog details, planning and launch. Validate the installed contract separately from the project permissions.

## 3.2.0-rc.1

- Approve project tools once for verified Autonomous workers with `pi trust workspace`. Review the local plan before applying.
- Swarm checks the selected project during discovery, dispatch and tool use. Revocation invalidates existing leases.
- Code tools create new files exclusively and require a matching prior read for edits. Shell, SSH and MCP still require separate approval.

## 2.5.2

### Swarm worker permissions

- Show outbound consent on catalog entries and name the blocked role in the UI.
- Prefer a similarly relevant approved local reader with matching tools when possible.
- Ask for individual worker consent before starting an interactive team. Recheck the whole team before creating a graph. No automatic grants or new file permissions.
- Support `/permissions <role>` and distinguish missing, partial and complete worker consent in doctor.

## 2.5.1

### Windows startup

- Allow up to 15 seconds for a cold Windows PowerShell process check. Reuse the current process creation time within the same NeoPi process.
- Keep the lock intact when the owner cannot be verified. Other process IDs are checked on every lookup.
- Run Windows acceptance without preloading PowerShell.

## 2.5.0

### Windows setup and upgrades

- Added official `pi` and `neopi` launchers with opt-in PATH registration. The packaged `pi update` checks stable GitHub Releases. Use `pi update --local <folder>` for a local package.
- Separated generated role definitions from personal instructions. Use `pi adopt` to review older role text before importing it.
- Added lock ownership checks, a recovery journal and a guarded downgrade when an older release would overwrite edited roles.

### Working with agents

- Added local model and role consent review through `/permissions`. The team planner checks outbound approval before creating a task graph.
- Added six work modes, project and role rules, prompt inspection, and a view of the last applied policy scopes through `/policies`.
- Added memory status to the footer and distinguished progress from a completed answer while Swarm has unfinished work.

### Documentation

- Added Russian and English guides, a local Swarm demo, searchable documentation and contribution templates.

**Upgrade note.** Review role permissions after updating. Changes to bound instructions or models can require fresh consent. Existing profile data stays local. See [the upgrade guide](DOC/en/updates.md).

## 2.3.2

Fixed native Windows SSH handling and added local workspace commands.

## 2.3.1

Pinned Pi to 1.10.0 and disabled its separate update notifications.

## 2.3.0

Introduced the Windows distribution with isolated user profiles.
