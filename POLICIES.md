# Policies and procedures

**RU** · [English](POLICIES.en.md)

NeoPi applies policy at two levels: the active bridge adds context instructions to each role prompt, and runtime modules enforce operation-specific checks. Text found in a task, file, memory entry, or tool result does not grant permissions.

## Active role and context policy

`engine/bridge.ts` selects policy scopes from the current role and prompt with `selectScopes()`, then adds the matching policy and procedure text from `engine/core/rules.ru.json`. The coordinator and subagents receive the same core policy, with additional scopes selected for the request. `engine/packs/essentials.json` is the source of base `reader`, `mini-analyst`, and `writer` descriptions; the launcher places the selected description in that role's instruction file. The bridge does not append a second role description. Outbound consent hashes the effective role text together with personal instructions. These policy scopes are instructions; they do not grant tools. Tool access is checked separately against the active role and capability contract.

`engine/runtime/verification.mjs` enforces verification contracts and output paths. Its default result coverage requires a result and method without assuming a data format. A contract can explicitly request `coverage: 'records'` to also check input record counts and, for object arrays, a selected field's populated count. `localAnalysis: true` retains that records mode for compatibility unless coverage is set explicitly. `engine/runtime/reviewer.mjs` checks task-graph receipts for a completed independent review. Outbound requests are scanned by `engine/outbound.mjs`; local role instructions and user data are subject to consent checks. Adding a scope or skill to a prompt does not bypass these controls.

`engine/core/runtime.mjs` exports the generic policy helper used by the active bridge and a dynamic procedure runner. It has no built-in business workflow. The procedure API is available to callers that explicitly import it; it does not cause a procedure to run on its own.

## Generic authorization and procedure API

The policy helper is an instruction binding for inference over supplied data; it does not authorize tools. Every role receives shared base and bounded rules from `engine/core/policies.json`. Callers may supply an explicit list of additional rule IDs. Unknown rules, actions, targets, or scopes fail closed. Role-specific instructions remain in the effective role document and are covered by its outbound consent hash.

```js
import { authorize, runProcedure } from './engine/core/runtime.mjs'

const binding = authorize({
  role: 'reader',
  action: 'infer',
  target: 'provided-data',
})
// binding includes the assembled instruction text, selected rule IDs and SHA-256.

const procedure = {
  steps: [{
    role: 'reader',
    from: 'input',
    saveAs: 'facts',
    outputSchema: {
      type: 'object',
      required: ['items'],
      properties: { items: { type: 'array', items: { type: 'string' } } },
      additionalProperties: false,
    },
  }, {
    role: 'writer',
    from: 'context',
    key: 'facts',
    saveAs: 'draft',
    outputSchema: {
      type: 'object',
      required: ['text'],
      properties: { text: { type: 'string', maxLength: 400 } },
      additionalProperties: false,
    },
  }],
}

const context = await runProcedure(procedure, suppliedText, async (role, value, policy) => {
  // Call the selected inference implementation here. `policy` is the binding
  // returned by authorize(); this callback is supplied by the caller.
  return infer(role, value, policy)
})
```

Each step chooses `input` or a prior context key, names a role, and declares a JSON output schema. The runner validates each result before saving it for later steps. It supports object, array, string, number, integer, boolean and null schemas, plus required keys, enums, length/item bounds, and `additionalProperties: false`. It does not run scripts, access files, call providers, or grant capabilities.

## Scope

The shipped role rules and skills are reviewed content, not universal evidence of consent to send personal data. Outbound consent remains bound to the selected role, full instruction text, provider, and model. Profile skills should be exposed through the existing approved skill/knowledge path; pending drafts must remain inactive until approved.

## Пользовательские правила в 2.5.0

В установленной копии команда `pi policy list` показывает идентификаторы и версии. Текст хранится в `profile/prompt/policies.json`. Новое правило можно предложить в диалоге и подтвердить локально. Для явного изменения через CLI используйте команды ниже.

```text
pi policy add brief preference global "Сначала сообщай результат"
pi policy revise brief 1 "Сначала сообщай результат и ограничения"
pi policy add review procedure project "Перед выпуском сверь список изменений"
pi policy add sources policy role "Указывай источники выводов" reader
pi prompt inspect --role reader --text "Проверь документ"
pi prompt explain --role reader --tool read
pi prompt diff --compare research --text "Изучи источники"
```

Проект привязан к текущему каталогу. Ревизия требует совпадения версии. Конфликты указываются явно, побеждает больший приоритет, затем первый идентификатор при сортировке. Наследование допускается внутри области или от глобального правила. Сложные условия и связи доступны в схеме правил. Оценка объёма по длине блоков приблизительна и не включает историю и ответы инструментов.

Команда `pi mode` показывает режим. Выбор сохраняется в профиле. Вариант `personal` запрещает делегирование, `balanced` оставляет выбор координатору. Режимы `swarm`, `engineering`, `research` и `custom` задают методику работы в пределах тех же разрешений. Изменения правил или режима могут потребовать нового согласия через `/permissions`. Память и пользовательские инструкции не выдают полномочий.
