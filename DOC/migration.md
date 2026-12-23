[Документация](README.md) / Перенос данных · [English](en/migration.md)

# Перенос стандартного профиля Pi

Миграция читает выбранную папку `~/.pi/agent` как источник и записывает импортированные роли и копии локальных файлов в отдельный профиль NeoPi. Она не переносит токены авторизации, историю диалогов, сессии и базы данных. Авторизуйте провайдера отдельно штатными средствами Pi после настройки NeoPi.

Сначала установите NeoPi в выделенную папку профиля. В PowerShell задайте абсолютные пути. Источник укажите явно, чтобы команда не искала профиль сама:

```powershell
$env:NEOPI_HOME = Join-Path $env:USERPROFILE 'NeoPiProfile'
$source = Join-Path $env:USERPROFILE '.pi\agent'
node neopi.mjs install
node neopi.mjs migrate inspect --source $source
node neopi.mjs migrate plan --source $source
```

`inspect` показывает распознанные роли, настройки, расширения, пакеты и пропущенные чувствительные материалы. `plan` формирует предварительный результат и хеш плана. Просмотрите предупреждения и отклонённые роли. Фильтр пропускает известные приватные имена файлов и каталогов и файлы с распознаваемыми шаблонами учётных данных. Он не гарантирует поиск всех секретов в произвольном тексте. Перед применением проверьте выбранные `skills` и `extensions` на секреты и приватные данные. Если исходник изменится до подтверждения, прежний хеш перестанет подходить. Для применения выполните напечатанную команду `migrate apply` с тем же `--source` и значением `--plan`.

Применение создаёт роли с ограниченным набором полномочий, копирует найденные файлы из `skills`, `extensions` и корневой `AGENTS.md` в хранилище миграции и сохраняет предложенные настройки отдельно от действующих настроек NeoPi. Для каждой роли нужна допустимая явная модель роли или допустимая модель по умолчанию из исходных настроек. Код расширений и пакетов остаётся неактивным. Миграция не включает пакеты, не запускает старые инструменты и не восстанавливает авторизацию. Конфликты имён или существующая миграция требуют разбирательства; не удаляйте профиль для обхода конфликта.

Перед откатом сохраните любые нужные изменения. Откат удаляет только созданные миграцией файлы, если их содержимое совпадает с контрольными хешами. Изменённый файл вызывает конфликт и остаётся на месте. Команда:

```powershell
node neopi.mjs migrate rollback --source $source
```

Для операций `apply` и `rollback` NeoPi должен быть остановлен. После применения проверьте результат командами `node neopi.mjs status`, `node neopi.mjs doctor` и запустите `node neopi.mjs start`.

## Совместимость и права импортированных ролей

Импортированные роли и файлы extensions/packages остаются отдельными от активной конфигурации. Оригинальные расширения и пакеты никогда не запускаются автоматически. NeoPi использует только проверенные встроенные аналоги UI, Swarm, Fold, Memory и Context Mode; неизвестные и неподдерживаемые импорты остаются заблокированными.

После миграции можно сверить старые роли с тем же источником по имени, модели, thinking и точному тексту инструкции. Это также работает для уже существующего миграционного manifest без `requests`; manifest не переписывается. В PowerShell:

```powershell
node neopi.mjs migrate permissions --source $source --roles legacy-reviewer,legacy-reader
node neopi.mjs migrate activate --source $source --roles legacy-reviewer,legacy-reader --plan <confirmation>
node neopi.mjs doctor --deep --source $source
```

`permissions` показывает соответствия ролей и права, которые исходные frontmatter запросили явно, затем выдаёт confirmation hash. Замените `<confirmation>` значением из вывода. Допустимы только ограниченные workspace read/grep/find/list и Context Mode search; выбор действует только для перечисленных ролей. Несовпавшие роли пропускаются. Исходные расширения и пакеты остаются отключёнными; deep doctor выдаёт агрегированные результаты, без путей и имён пакетов по умолчанию.

Чтобы отозвать права, снова запросите пустой план `node neopi.mjs migrate permissions --source $source`, затем подтвердите его: `node neopi.mjs migrate deactivate --source $source --plan <confirmation>`. Обычный migration rollback удаляет permissions только если они связаны с той же версией миграции; при конфликте или ручном изменении файлов откат остановится и сохранит данные. Самые новые инструкции и пользовательские файлы не перезаписываются.

Если NeoPi сообщает, что занят, проверьте завершение процесса. Удалять `running.lock` допустимо только после подтверждения, что процесс завершился. Затем выполните `status` и `doctor`. При ошибке сохраните профиль и сообщите причину без секретов.

## Перенос локальных архивов в Windows

Остановите процессы выбранной установки. Из распакованного релиза укажите существующий профиль через абсолютный путь в NEOPI_HOME. Сверьте число сессий и объём до применения плана.

```powershell
$from = Join-Path $HOME '.pi\agent'
$to = Join-Path $env:NEOPI_HOME 'profile'
node engine/personal-history.mjs plan --source $from --profile $to
node engine/personal-history.mjs apply --source $from --profile $to --plan <hash>
node engine/personal-memory.mjs inspect --source $from
node engine/personal-memory.mjs import --source $from --destination "$to\archives\memory"
node engine/personal-integrations.mjs --source $from --profile $to
```

Архив содержит исходные диалоги и может содержать секреты. Храните профиль отдельно от проекта. Не публикуйте его и вывод локального поиска. Архив не подставляется в промпт и не возобновляет старый диалог.

```text
node neopi.mjs archive history list
node neopi.mjs archive history search "текст"
node neopi.mjs archive history read <id>
node neopi.mjs archive memory search "текст"
```

Поиск выдаёт до 50 совпадений по истории и до 20 по памяти. История сохраняется в `profile/history/pi-archive`. Команда `node engine/personal-history.mjs rollback --profile $to` удаляет копию после сверки хешей. Источник остаётся на месте. Снимок памяти включает pi-hermes-memory и projects-memory. Поиск SQLite ограничен известными текстовыми столбцами.

Опись интеграций находится в `profile/migrations/personal-integrations/inventory.json`. Она учитывает settings.json, mcp.json и явные алиасы SSH. Для повторного создания передайте `--refresh` с SHA-256 текущей описи в нижнем регистре. Команда не выдаёт разрешений и не активирует код.
