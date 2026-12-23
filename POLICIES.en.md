# Policies and Procedures

[English](POLICIES.en.md) | [Русский](POLICIES.md)

NeoPi applies policy at two levels: the active bridge adds context instructions to each role prompt, and runtime modules enforce operation-specific checks. Text in a task, file, memory entry, or tool result does not grant permissions.

## Active role and context policy

`engine/bridge.ts` selects policy scopes from the current role and prompt with `selectScopes()`, then adds matching policy and procedure text from `engine/core/rules.ru.json`. The coordinator and subagents receive the same core policy, with additional scopes selected for the request. `engine/packs/essentials.json` supplies base `reader`, `mini-analyst`, and `writer` descriptions; the launcher places the selected description in that role's instruction file. The bridge does not append another role description. Outbound consent hashes effective role text together with personal instructions. Policy scopes are instructions, not tools; tool access is checked separately against the active role and capability contract.

`engine/runtime/verification.mjs` enforces verification contracts and output paths. Default result coverage requires a result and method without assuming a data format. A contract may set `coverage: 'records'` to check input record counts and, for object arrays, a selected field's populated count. `localAnalysis: true` retains records mode for compatibility unless coverage is explicit. `engine/runtime/reviewer.mjs` checks task-graph receipts for a completed independent review. `engine/outbound.mjs` scans outbound requests; local role instructions and user data are subject to consent checks. Adding a prompt scope or skill does not bypass these controls.

`engine/core/runtime.mjs` exports a generic policy helper and dynamic procedure runner. It has no built-in business workflow. The API is available only to callers that explicitly import it; it does not run procedures by itself.

## Generic authorization and procedure API

The policy helper binds instructions for inference over supplied data; it does not authorize tools. Every role receives shared base and bounded rules from `engine/core/policies.json`. Callers may provide an explicit list of additional rule IDs. Unknown rules, actions, targets, or scopes fail closed. Role-specific instructions remain in the effective role document and are included in its outbound consent hash.

```js
import { authorize, runProcedure } from './engine/core/runtime.mjs'

const binding = authorize({ role: 'reader', action: 'infer', target: 'provided-data' })
const procedure = { steps: [
  { role: 'reader', from: 'input', saveAs: 'facts', outputSchema: {
    type: 'object', required: ['items'],
    properties: { items: { type: 'array', items: { type: 'string' } } },
    additionalProperties: false,
  } },
  { role: 'writer', from: 'context', key: 'facts', saveAs: 'draft', outputSchema: {
    type: 'object', required: ['text'],
    properties: { text: { type: 'string', maxLength: 400 } },
    additionalProperties: false,
  } },
] }

const context = await runProcedure(procedure, suppliedText, async (role, value, policy) => {
  return infer(role, value, policy)
})
```

Each step chooses `input` or a prior context key, names a role, and declares a JSON output schema. Results are validated before saving for later steps. Supported schemas include object, array, string, number, integer, boolean, and null, plus required keys, enums, length/item bounds, and `additionalProperties: false`. The runner does not execute scripts, access files, call providers, or grant capabilities.

## Scope

Shipped role rules and skills are reviewed content, not universal consent to send personal data. Outbound consent remains bound to the selected role, full instruction text, provider, and model. Profile skills should use the existing approved skill/knowledge path; pending drafts remain inactive until approved.

## User policies in 2.5.0

In an installed copy, `pi policy list` shows identifiers and versions. Text is stored in `profile/prompt/policies.json`. A new rule may be proposed in a conversation and confirmed locally. Explicit CLI examples:

```text
pi policy add brief preference global "State the result first"
pi policy revise brief 1 "State the result and limitations first"
pi policy add review procedure project "Check the change list before release"
pi policy add sources policy role "Cite the sources behind conclusions" reader
pi prompt inspect --role reader --text "Review the document"
pi prompt explain --role reader --tool read
pi prompt diff --compare research --text "Study the sources"
```

Project scope is tied to the current directory. Revision requires a matching version. Conflicts are explicit; higher priority wins, then the first ID in sort order. Inheritance is allowed within a scope or from a global rule. Complex conditions and relationships are available in the rule schema. Token-size estimates based on block length are approximate and exclude history and tool responses.

`pi mode` shows the mode and saves the selection in the profile. `personal` disallows delegation; `balanced` leaves the choice to the coordinator. `swarm`, `engineering`, `research`, and `custom` define methods within the same permissions. Rule or mode changes may require new consent through `/permissions`. Memory and user instructions do not grant authority.
