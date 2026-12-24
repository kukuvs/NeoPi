# Pi Admin

**RU** · [English](ADMIN.en.md)

Pi Admin управляет только явно выбранным профилем NeoPi. Содержимое из чата может предложить изменение, но не применяет его и не выдаёт исполнителям права. Применение и откат требуют локального подтверждения владельца.

## Работа в Pi

Инструмент `pi_admin` поддерживает `inspect`, `plan`, `validate` и `verify`. После предложения изучите план в Pi:

```text
/admin review
```

Команда показывает полное содержимое запланированных изменений. Для применения введите хеш из ответа `plan`:

```text
/admin approve <confirmation>
```

Pi покажет отдельное локальное окно подтверждения с полным предложением. После применения инструмент проверит файлы и покажет команду отката:

```text
/admin rollback <rollback-confirmation>
```

Откат также требует локального подтверждения. После изменения NeoPi перезапустите, чтобы обновился каталог исполнителей.

## CLI в PowerShell

Команды запускайте из корня checkout или распакованного ZIP. NeoPi использует уже выбранный профиль из `NEOPI_HOME`; команда `admin` не ищет и не изменяет глобальный `~/.pi`. Для файлов JSON передавайте абсолютные пути.

```powershell
$changes = Join-Path (Get-Location).Path 'admin-changes.json'
$planFile = Join-Path (Get-Location).Path 'admin-plan.json'
$receiptFile = Join-Path (Get-Location).Path 'admin-receipt.json'

node neopi.mjs admin inspect
```

Создайте `$changes` как JSON-массив предложений. Например, создать пользовательскую роль, её персональные инструкции и одобренный навык:

```json
[
  {"kind":"agent","name":"user-reviewer","text":"{\"purpose\":\"Review supplied text\",\"tasks\":[\"Summarize\"],\"criteria\":[\"Use only supplied text.\"],\"knowledge\":[{\"source\":\"guide\",\"text\":\"Keep summaries concise.\"}]}"},
  {"kind":"instruction","name":"user-reviewer","text":"Сохраняй выводы краткими и опирайся только на переданный материал."},
  {"kind":"skill","name":"summarize","text":"{\"role\":\"user-reviewer\",\"skill\":\"summarize\",\"source\":\"guide\",\"text\":\"Summarize source text in one paragraph.\",\"examples\":[{\"input\":\"A.\",\"expected\":\"A.\",\"actual\":\"A.\"},{\"input\":\"B.\",\"expected\":\"B.\",\"actual\":\"B.\"}]}"}
]
```

Сохраните этот JSON без преобразования через PowerShell here-string:

```powershell
$payload = @'
[
  {"kind":"agent","name":"user-reviewer","text":"{\"purpose\":\"Review supplied text\",\"tasks\":[\"Summarize\"],\"criteria\":[\"Use only supplied text.\"],\"knowledge\":[{\"source\":\"guide\",\"text\":\"Keep summaries concise.\"}]}"},
  {"kind":"instruction","name":"user-reviewer","text":"Сохраняй выводы краткими и опирайся только на переданный материал."},
  {"kind":"skill","name":"summarize","text":"{\"role\":\"user-reviewer\",\"skill\":\"summarize\",\"source\":\"guide\",\"text\":\"Summarize source text in one paragraph.\",\"examples\":[{\"input\":\"A.\",\"expected\":\"A.\",\"actual\":\"A.\"},{\"input\":\"B.\",\"expected\":\"B.\",\"actual\":\"B.\"}]}"}
]
'@
[System.IO.File]::WriteAllText($changes, $payload, [System.Text.UTF8Encoding]::new($false))
```

Создайте план, сохраните его, проверьте и примените с точным хешем:

```powershell
$planText = node neopi.mjs admin plan $changes
$planText | Set-Content -LiteralPath $planFile -Encoding utf8
$plan = $planText | ConvertFrom-Json
node neopi.mjs admin validate $planFile
$receiptText = node neopi.mjs admin apply $planFile $plan.confirmation
$receiptText | Set-Content -LiteralPath $receiptFile -Encoding utf8
node neopi.mjs admin verify $receiptFile
```

Получите отдельное подтверждение отката и примените его:

```powershell
$undo = node neopi.mjs admin rollback-plan $receiptFile | ConvertFrom-Json
node neopi.mjs admin rollback $receiptFile $undo.confirmation
```

Повторное применение файлового плана после полного отката поддерживается и получает отдельную копию исходных файлов. Для операции Studio после отката создайте новый план: Studio хранит новую ревизию, даже когда роль вернулась к прежнему содержимому.

## Роли и навыки

Новая роль задаётся JSON-текстом с полями `purpose`, `tasks`, `criteria` и необязательными заметками `knowledge: [{"source":"...","text":"..."}]`. Имя начинается с `user-`. Создание проходит через NeoPi Studio, который записывает роль в реестр и формирует ограниченный контракт с `tools: none`.

Для существующей роли Pi Admin принимает действия Studio в `kind: "agent"`: `{"action":"learn","source":"...","text":"..."}`, `{"action":"disable"}` и `{"action":"enable"}`. Так сохраняется стандартный жизненный цикл пользовательских ролей. Персональные инструкции записываются в `profile/instructions/<роль>.md` и читаются мостом NeoPi.

Навык задаётся `kind: "skill"` и JSON-текстом с `role`, совпадающим `skill`, уникальным идентификатором источника `source`, текстом приёма `text` и 2–6 примерами `examples`. Каждый пример содержит `input`, `expected` и `actual`; все значения `actual` должны совпадать с `expected`. Источник должен быть заметкой выбранной или создаваемой в том же плане роли. Pi Admin передаёт навык в существующий Studio propose/check/approve workflow; одобренный текст появляется в инструкциях роли и доступен ей при следующем запуске. Навык остаётся текстом, не исполняет код и не добавляет capabilities.

## Проверки и откат

План привязан к абсолютному пути профиля, содержимому предложения, хешам текущих файлов и revision Studio. `validate` повторно сверяет их непосредственно перед применением. Изменение профиля или Studio между планом и применением делает план устаревшим. После применения `verify` сравнивает конечное состояние с сохранённой квитанцией.

Откат проверяет точное совпадение квитанции с локально сохранённой записью, все целевые файлы и все резервные копии до первого восстановления. Если после применения кто-то изменил файл, состояние роли или историю Studio, откат остановится без удаления дальнейших изменений. Новая роль и её навык откатываются одной общей ревизией Studio только если после Pi Admin никто не добавил новых записей.

Файлы хранятся в `profile/agent/agents`, `profile/agent/policy/capabilities/roles`, `profile/instructions`, реестре `profile/studio` и резервных копиях `profile/.neopi-admin`. Отклоняются ссылки, hard links, небезопасные имена, ограниченно распознаваемые шаблоны секретов и небезопасные управляющие символы. Фильтр не обнаруживает все секреты, поэтому проверяйте содержимое до локального подтверждения. Pi Admin не активирует неизвестные extensions или packages и не подключается к глобальному профилю Pi.

## Постоянные права проекта в 3.2

Откройте PowerShell в корне выбранного проекта. Нужен режим Autonomous с уже согласованными ролями и моделями. Сначала изучите план.

```powershell
$project = (Get-Location).Path
$plan = pi trust workspace plan $project | ConvertFrom-Json
$plan.roles | Format-Table id,preset,tools,reason
```

После проверки примените план командой `pi trust workspace apply $project $plan.hash`. Для выбора части ролей укажите одинаковый список через запятую после пути в plan и после хеша в apply. Применение заменяет список для этого проекта. Флаг `--tool-data` в конце обеих команд отдельно разрешает передавать разрешённые результаты инструментов закреплённой модели для отмеченных в плане ролей. Перед подтверждением проверьте колонку `toolData`.

Права действуют в проекте и допустимых подпапках. При вложенных разрешениях выбирается ближайший корень. Шаблоны reader и auditor ограничивают добавленные инструменты чтением. Developer и admin могут получить создание и правку исходников из объявления пакета. None сохраняет обычные возможности роли. Для создания нужен новый файл, для изменения требуется предыдущее чтение и уникальное совпадение. Работайте с небольшими файлами до 32 КиБ. Конфигурация, произвольная оболочка и SSH не открываются этим планом. Разовые назначения имеют приоритет.

Для отзыва выполните `$r = pi trust workspace revoke $project | ConvertFrom-Json`, затем `pi trust workspace revoke $project $r.revokeHash`. Проверьте также права родительских папок. После смены модели или инструкций обновите согласие и заново проверьте план проекта. Локальные настройки хранятся в `profile/persistent-permissions.json`.

## Изолированные проверки в Autonomous (3.3 RC)

Сначала согласуйте рабочую папку и передачу результатов для выбранных ролей. Замените `<dir>` абсолютным путём к этой папке. Проверьте план и передайте его хеш при применении. План заменяет список проверок и ролей для выбранной папки. **Разрешение наследуют вложенные папки** в пределах доверенной рабочей области. При нескольких совпадениях действует ближайшая настройка. После её отзыва снова может действовать родительская настройка. Последние две команды показывают план отзыва и применяют его.

```text
pi trust exec plan <dir> coordinator,writer js-test
pi trust exec apply <dir> coordinator,writer js-test <hash>
pi trust exec run <dir> coordinator js-test src.js tests.js
pi trust exec revoke <dir>
pi trust exec revoke <dir> <revokeHash>
```

- `js-test` запускает синхронную функцию `test()` в QuickJS без Node, сети и доступа к диску. Передайте относительные пути к исходнику и тесту. Тест должен вернуть `true`. Это ограниченная проверка совместимых скриптов, без полноценного загрузчика модулей.
- `python-syntax` компилирует один файл Python без исполнения. Нужен локальный Python в стандартной папке.
- `git-status` возвращает только счётчики изменений и новых записей для обычного репозитория с небольшой папкой .git. Индивидуальные настройки Git и хуки исключены. Результат может отличаться от вашего Git.

По умолчанию проверки отключены. `neopi_exec` не принимает команды оболочки. Отказ или ошибка проверки не подтверждают правильность кода.
