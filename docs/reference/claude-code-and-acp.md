# Справка: логи Claude Code и ACP

Факты, проверенные экспериментами 2026-11-19. Если что-то перестало работать —
сначала перепроверить здесь.

## Логи сессий Claude Code

- Путь: `~/.claude/projects/<закодированный-cwd>/<sessionId>.jsonl`.
  Субагенты: `<sessionId>/subagents/*.jsonl` (пока не показываем).
- Кодирование папки: всё, кроме `[A-Za-z0-9]`, заменяется на `-`.
  `c:\Users\User\Projects\AlertyPL` → `c--Users-User-Projects-AlertyPL`.
  **Регистр буквы диска важен**: `C:\...` и `c:\...` — разные папки проектов.
  Поэтому возобновлять сессию нужно с `cwd` ровно из её лога.
- `cwd` в логе бывает в стиле Git Bash (`/c/Users/...`) — для показа нормализуем.
- Типы строк: `user`, `assistant` (один `message.id` разбит на несколько строк,
  по блоку на строку), `system` (`compact_boundary`, `stop_hook_summary`...),
  `ai-title` (`aiTitle`, может встречаться много раз — берём последний),
  `custom-title`, `last-prompt`, `attachment`, `queue-operation`,
  `file-history-snapshot`. Флаги `isSidechain`, `isMeta`, `isCompactSummary`.
- Объём у автора: ~1,5 ГБ, 209 сессий, самый большой файл 425 МБ.
  Поэтому: сводка — по началу (64 КБ) и концу (256 КБ) файла регэкспом по сырому
  тексту, кэш по (size, mtime); ленту парсим инкрементально с сохранённого
  смещения (файл только дописывается). 425 МБ: ~2,6 с холодно, ~0,3 с повторно,
  демон ~90 МБ памяти.

## ACP

- Пакеты (старые `@zed-industries/*` переименованы):
  - `@agentclientprotocol/sdk` 2.8 — используем стабильный v1 (импорт по умолчанию).
    Клиент: `acp.client({name}).onNotification(...).onRequest(...).connect(ndJsonStream(...))`,
    вызовы через `conn.agent.request(method, params)` / `.notify(...)`.
  - `@agentclientprotocol/claude-agent-acp` 0.108 — адаптер Claude Code
    (внутри Claude Agent SDK). Запускаем `bun dist/index.js`, работает под Bun.
- Подписка: `authMethods: []`, ключ не нужен — используется логин CLI.
- **ACP `sessionId` = имя JSONL-файла Claude Code.** Сессии, созданные через ACP,
  сразу видны в ленте через watcher.
- `session/resume` работает между процессами адаптера: можно продолжить любую
  сессию из истории, включая начатые в VS Code. Агент помнит контекст.
  `session/resume` и `session/new` принимают `mcpServers` — так можно подключать
  свои MCP-инструменты (план для дирижёра).
- `agentCapabilities.sessionCapabilities`: resume, list, close, delete, fork, status,
  title, options, additionalDirectories. `loadSession: true`. Есть prompt queueing
  и steering (`_meta`).
- Режимы (`mode` config option): `default` (Manual), `acceptEdits`, `plan`,
  `auto` (по умолчанию), `bypassPermissions`. Другие config options: `model`,
  `effort`, `fast`, `ultracode`, `agent`. Меняются через `session/set_config_option`.
- Запрос разрешения: `session/request_permission` с вариантами
  `allow_once` / `allow_always` / `reject_once` (у Claude: «Yes» / «Yes, allow all
  edits during this session» / «No»). При `session/cancel` клиент обязан ответить
  `cancelled` на все висящие запросы.
- Обновления `session/update`, которые реально приходят: `agent_message_chunk`,
  `available_commands_update`, `session_info_update`, `config_option_update`,
  `usage_update` (+ tool calls при работе инструментов).
- Есть экспериментальный ACP v2 (в адаптере `session/list`, `fork`, `status` и т.д.)
  — пока не используем.

## Окружение разработки (машина автора, Windows 10)

- Bun 1.4.5 глобально (`~/.bun/bin`), Node 22, Rust 1.100 (msvc),
  Visual Studio 18 BuildTools + Windows SDK 10.0.26100, WebView2 есть.
- Первая сборка Tauri ~11 мин, дальше быстро. Окно: ~20 МБ + WebView2 ~310 МБ.
- В PowerShell вывод bun в stderr выглядит как ошибка — для проверок удобнее Bash.

## Проверено 2026-11-22 (Claude Code 2.1.329, адаптер 0.108.1)

**Локальные команды в логе.** Вызов — запись `user` с `<command-name>/x</command-name>`
и `<command-args>`, вывод — запись `type:"system", subtype:"local_command"` с
`<local-command-stdout|stderr>`. `/context` пишет markdown-таблицу
(`**Tokens:** 29.7k / 1m`).

**Usage в логе.** У assistant-записей `message.usage`: `input_tokens`,
`cache_read_input_tokens`, `cache_creation_input_tokens`, `output_tokens`,
`cache_creation.{ephemeral_1h_input_tokens, ephemeral_5m_input_tokens}` — по ним TTL
кеша (Opus 5.5 — 1 ч, встречался и 5 мин). Один ответ API разбит на несколько записей
с одинаковым usage. Контекст = input + cache_read + cache_creation последнего ответа.

**Лимиты подписки.** `/usage` в адаптере → `query.usage_EXPERIMENTAL_…()` = control
request `get_usage` SDK: 5 ч, неделя, неделя по моделям, extra usage (% и время сброса).
Можно вызвать из пустого headless `query()` без сообщений — модель не вызывается.

**Субагенты.** `<session>/subagents/agent-<agentId>.jsonl` + `agent-<agentId>.meta.json`
(`agentType`, `description`, `toolUseId`, `model`, `spawnDepth`, `finished`). Строки —
`isSidechain: true`, `agentId`. В родителе — tool_use `Agent`; его результат
`toolUseResult`: фоновый — `status:"async_launched"`, `agentId`; синхронный —
`status:"completed"`, `totalDurationMs`, `totalTokens`. Конец фоновой задачи —
`<task-notification>` (`task-id`, `tool-use-id`, `status`, `summary`, `<usage>`).
Фоновый Bash — `toolUseResult.backgroundTaskId`, вывод в `…/tasks/<id>.output`.

**Остановка отдельного субагента/задачи через ACP** — только для клиентов с
расширениями: `_session/async_task/stop` (AIR `asyncTasks`, не для агентов) или
`session/cancel` дочерней сессии (RFD `subagents`). Оба меняют маршрутизацию
обновлений — пока не включаем.

**Закрытие сессии.** `sessionCapabilities.close` → `session/close` завершает процесс
`claude.exe` сессии (~200–260 МБ); следующий prompt — через `session/resume`.

## Подписи статуса и подсказка ответа (проверено 2026-11-22, Claude Code 2.1.326, адаптер 0.108.1)

**Подпись спиннера CLI** выбирается так: системная подпись (сжатие — «Compacting…») →
`activeForm` (иначе `subject`/`content`) первой задачи `in_progress` из TodoWrite или
TaskCreate/TaskUpdate → случайный глагол, один на ход → `"Working"`. Глаголы — массив
из 187 слов в claude.exe («Accomplishing» … «Zigzagging»), рядом с функцией, которая
читает настройку:

```json
"spinnerVerbs": { "mode": "append" | "replace", "verbs": ["..."] }
```

`replace` с пустым `verbs` = список по умолчанию, `append` дописывает к нему. Bram берёт
объект с наивысшим приоритетом: `<cwd>/.claude/settings.local.json` >
`<cwd>/.claude/settings.json` > `~/.claude/settings.json` (проверено: local побеждает
project). Итог хода CLI пишет в прошедшем времени (Baked, Brewed, Churned, Cogitated,
Cooked, Crunched, Sautéed, Worked) — в Bram не используем.

- Bram: список — `apps/daemon/src/sources/claude-code/spinner.ts`; подпись считает демон
  (`LiveSession.activity`, session-manager): задача — из лога (TodoWrite целиком,
  TaskCreate → id из `toolUseResult.task.id`, TaskUpdate по `taskId`), сжатие — ACP
  `tool_call` с `_meta.claudeCode.toolName === "compact"` (так адаптер показывает
  компакцию клиентам без `session.compaction` в capabilities).
- **TodoWrite у Opus 5.x выключен**: CLI даёт todo-инструменты только старым моделям
  (sonnet-4-x, haiku-4-5 и т.п.) или при `CLAUDE_CODE_ENABLE_TODO_TOOLS=true`. Проверено
  на haiku-4-5: подпись шла «Waiting a bit» → «Counting files» → снова глагол. Путь
  TaskCreate/TaskUpdate по живой сессии не проверен (в логах автора их нет).

**Подсказка ответа (prompt suggestion).** После `result` CLI делает форк-запрос к модели
и шлёт в поток SDK `{type: "prompt_suggestion", suggestion}` — максимум одно за ход.
Адаптер всегда включает `promptSuggestions: true`, но объект `PromptSuggestions` создаёт
только для клиентов JetBrains AIR; остальным сообщение молча отбрасывается. Формат для
клиента: `session_info_update` с `_meta.promptSuggestions = { suggestions: [{ text }] }`,
пустой список — стереть (при новом prompt клиента и при `conversation_reset`); одинаковый
текст повторно не шлётся.

- **Наш патч** (`patches/@agentclientprotocol%2Fclaude-agent-acp@0.108.1.patch`,
  `patchedDependencies` в корневом package.json): `promptSuggestions: new PromptSuggestions()`
  без условия `air.client`. Больше AIR-логики это не включает: `publishPromptSuggestion`
  шлёт обычный `session_info_update`, `ChangedMetaClient` для не-AIR пропускает `_meta`
  как есть. При обновлении адаптера патч нужно перегенерировать (`bun patch …`).
  Второй кусок того же патча — модель при `session/resume` (`dist/session-model.js`,
  `getAvailableModels`): без патча `settings.model` из `~/.claude/settings.json` важнее
  модели из лога, адаптер делает `setModel`, и в логе появляется `/model opus` при каждом
  возобновлении. С патчем возобновлённая сессия остаётся на модели последнего ответа в
  логе, как при `claude --resume`; `settings.model` — только для новых сессий. Остальные
  настройки (выбор в Bram новее лога, усилие, режим) демон возвращает сам после resume
  (`SessionManager.resume`, память `~/.bram/session-config.json`).
- CLI часто **не предлагает** ничего: в первых ходах (< 2 ответов ассистента), после
  ошибки API, в plan mode, при rate-limit warning, при холодном кеше, и — главное — у
  «опытных» пользователей после неиспользованной подсказки генерирует её лишь на каждом
  10-м подходящем ходу (`unused_streak`), а без признаков присутствия человека после
  8 ходов — только на ходах-степенях двойки. `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=true`
  в окружении адаптера снимает эти ограничения (так проверяли: подсказка после каждого
  хода). `env` из проектного `.claude/settings.json` на это не повлиял. Отключить:
  `promptSuggestionEnabled: false` в settings.json или env `=false`.
- Bram: демон держит последнюю подсказку в `LiveSession.suggestion` (событие
  `live-changed`), стирает при новом сообщении; Composer показывает её плейсхолдером,
  Tab подставляет, Esc или ввод прячут.

## Форк сессии и управление MCP (проверено 2026-11-28, Claude Code 2.1.326, SDK 0.3.326, адаптер 0.108.1)

Проверяли запуском во временном `CLAUDE_CONFIG_DIR` (SDK и CLI его уважают), модель не
вызывалась. Пути: SDK = `@anthropic-ai/claude-agent-sdk` из зависимостей адаптера.

### Форк

- **SDK `forkSession(sessionId, { upToMessageId?, title?, dir? })`** (`sdk.d.ts:902`) — чисто
  файловая операция, без процесса CLI и без логина. Источник ищется во всех проектах (или в
  `dir`). Новый файл кладётся **в ту же папку проекта**, что и источник: `<newId>.jsonl`.
  Источник читается в память целиком: на файле 425 МБ будет такой же пик памяти.
- `upToMessageId` — `uuid` любой записи цепочки (не `message.id`), включительно. Можно
  указать assistant-запись, user-промпт (тогда форк кончается вопросом без ответа) или
  `system`, например `stop_hook_summary` между ходами. Чтобы получить «форк до сообщения X»,
  берите `parentUuid` промпта X. Точка посреди хода оставляет висящий `tool_use`.
- Формат форка: в каждой записи новые `uuid`/`parentUuid`, `sessionId` = новый id,
  `timestamp`, `cwd`, `message.id` остаются исходными, плюс
  **`forkedFrom: { sessionId: <источник>, messageUuid: <исходный uuid> }`**. Уже в первой
  строке, поэтому «форк от» читается из головы файла. В конце — `custom-title`:
  `title` или «<customTitle | aiTitle источника> (fork)». Не копируются `ai-title`,
  `file-history-snapshot` (в форке нет undo для /rewind), `queue-operation`,
  `last-prompt`, сайдчейны и субагенты. Копируются `attachment`, `system`, `atis-latch`,
  `tools-used`. Если у источника были `derived-from`/data-flow, пишется ещё
  `derived-from` с `via:"fork"`.
- **ACP `session/fork`** (unstable в схеме v1, у адаптера `sessionCapabilities.fork`,
  `acp-agent.js:732`, `fork-session.js:129`) = SDK `forkSession` + сразу поднимает новую
  живую сессию (процесс claude.exe) с `params.cwd`. Ответ: `{ sessionId, modes, configOptions }`.
  Точка форка — только через `_meta.jetbrains.air.fork = { version: 1, messageId }`
  (`fork-session.js:7`). `messageId` = API `message.id` assistant-сообщения (`msg_…`, весь
  ответ, до последнего блока) или `uuid` записи. `cursorId` отклоняется (-32602). Источник
  не обязан быть живым. В Bram `ctx.request("session/fork", …)` проходит по
  строковой перегрузке.
- Через `_meta.claudeCode.options` (`resume` + `forkSession` + `resumeSessionAt`) делать нельзя:
  адаптер (`acp-agent.js:7452`) вернёт клиенту id источника, а CLI запишет форк в новый файл.

### MCP: где лежит конфиг

- user: `~/.claude.json` → `mcpServers`. local: `~/.claude.json` →
  `projects["C:/путь/проекта"].mcpServers` (ключ — путь с прямыми слешами; cwd с `\`
  нормализуется в тот же ключ). project: `<проект>/.mcp.json` → `mcpServers`.
  Плагины — `source: "plugin"`. Managed: `managed-mcp.json` в `C:\Program Files\ClaudeCode`
  (Linux `/etc/claude-code`); если он есть, CLI отдаёт ему исключительный контроль (по строкам
  claude.exe, не запускали).
- **Вкл/выкл (`/mcp disable`, control `mcp_toggle`)** пишет
  `projects[<проект>].disabledMcpServers` в `~/.claude.json` для сервера любой области, включая
  `.mcp.json`. Запись идёт через собственный механизм CLI с блокировкой. `enabledMcpServers` —
  только для встроенных серверов, выключенных по умолчанию.
- **Одобрение `.mcp.json`**: `enabledMcpjsonServers` / `disabledMcpjsonServers` /
  `enableAllProjectMcpServers` в settings (`.claude/settings.local.json`; старые значения из
  `~/.claude.json` CLI сам переносит туда). Сервер из `disabledMcpjsonServers` («rejected») в
  `mcp_status` не виден вовсе, `mcp_toggle` отвечает `Server not found`. **В SDK/ACP-режиме
  неодобренный (pending) `.mcp.json`-сервер считается одобренным** (ветка `non_interactive`,
  если `settingSources` содержит `project`). Проверено: он подключился без всякого одобрения.
  А `claude mcp list` (интерактивная логика) показывает его как «⏸ Pending approval».

### MCP: живая сессия и headless

- Методы `Query` SDK: `mcpServerStatus()` (`mcp_status`), `toggleMcpServer(name, enabled)`
  (`mcp_toggle`), `reconnectMcpServer(name)` (`mcp_reconnect`), `setMcpServers(record)`
  (`mcp_set_servers`, `sdk.d.ts:3344–3554`). Статус: `name`, `status`
  (`connected|failed|needs-auth|pending|disabled`), `error`, `scope`/`source`
  (`user|project|local|dynamic|plugin|claudeai|managed…`), `tools[{name, description, annotations}]`,
  `config` (у stdio может содержать `env`, у http — `headers`: перед UI вырезать).
- **Пустой headless `query()` (как в usage.ts) отвечает на всё это без модели и даже без
  логина.** Нужны `cwd` проекта и `settingSources: ["user","project","local"]` (с `[]` список
  пуст). При этом CLI **поднимает все MCP-серверы проекта** и **запускает хуки SessionStart
  пользователя**. Хуки глушит `settings: { disableAllHooks: true }` (проверено). Первый
  ответ — сразу, все `pending`. `connected`/`failed` — через 1–6 с, поэтому опрашивать до
  исчезновения `pending`.
- `toggleMcpServer` в одном процессе сразу меняет статус в нём же и пишет `disabledMcpServers`.
  **Уже запущенные сессии изменения не видят** (их статус в памяти), новые — видят.
  Значит, сценарий «выключить в headless + перезапустить сессию (close + resume)» работает.
  `reconnectMcpServer` для упавшего сервера бросает ошибку с текстом причины.
  `setMcpServers({...})` добавляет серверы области `dynamic` только в этом процессе,
  `setMcpServers({})` их убирает. Конфиг пользователя это не трогает.
- **Через ACP** эти методы клиенту не выставлены. Есть только промпт `/mcp`,
  `/mcp enable|disable|reconnect <name>|all` (`mcp-command.js:18`, `:272`). Адаптер выполняет
  его через control API и подменяет ответ markdown-списком в `agent_message_chunk`. Но это
  ход сессии: в JSONL, скорее всего, попадает исходный вывод локальной команды CLI (не
  проверяли). Плюс уведомления о падении старта клиентских MCP-серверов
  (`_meta.claudeCode.kind = "mcpServerStatus"`, `acp-agent.js:1352`).
- **CLI `claude mcp`** (тот же claude.exe из SDK-пакета): `add-json [-s local|user|project]
  <name> '<json>'`, `remove <name> [-s …]` (без `-s` удаляет оттуда, где найдёт),
  `get <name>`, `list`, `reset-project-choices`. Код возврата: 0 — успех; повторный `add` с
  тем же именем → 1 («already exists»). JSON-вывода у `list`/`get` нет (текст с ✔/✘/⏸,
  `list` делает health-check ~1,5 с). Пишут в `~/.claude.json` / `.mcp.json` тем же механизмом
  CLI, что и `/mcp`. `local` пишется в проект текущего `cwd`.

### MCP: одобрение `.mcp.json` в SDK/ACP-режиме (проверено 2026-11-28, те же версии)

- Логика CLI (`claude.exe`, функции статуса одобрения): сервер `rejected`, если имя есть в
  `disabledMcpjsonServers` **слитых** настроек (включая слой flag = `--settings` / опция SDK
  `settings`); `approved` — если в `enabledMcpjsonServers` или `enableAllProjectMcpServers`;
  иначе `pending`, а в non-interactive режиме при `settingSources` с `project` pending
  превращается в `approved by non_interactive`. Pending остаётся pending только при
  `CLAUDE_CODE_IGNORE_PERSISTED_TRUST` / `--ignore-persisted-trust`, но это выключает и все
  записи о доверии к папкам — не годится.
- **Рабочий способ:** передать неодобренные имена в flag-слой:
  `settings: { disabledMcpjsonServers: [...] }` (у адаптера — `_meta.claudeCode.options.settings`,
  адаптер сливает его в `settings` запроса). Проверено: такой сервер не запускается вовсе
  (его команда не стартует), в `mcp_status` его нет; файлы настроек не меняются. Так делает
  Bram (`apps/daemon/src/sources/claude-code/mcp.ts`) и для сессий, и для headless-опроса.
- Какие серверы ждут решения, демон считает сам: `.mcp.json` от cwd вверх до корня диска
  (корень не включается; ближний перекрывает дальний — как в коде CLI) + SDK
  `resolveSettings({ cwd, settingSources })` — тот же движок слияния, что у CLI, без процесса,
  ~100 мс. `sources[].path` у `local` — путь к `.claude/settings.local.json`.
- Control-запрос `update_settings` (`Query.updateSettings`) пишет только ключи из allowlist
  (`localSettings`: `outputStyle`), поэтому одобрение Bram пишет в `settings.local.json` сам
  (чтение → правка двух ключей → запись через временный файл). gitignore CLI при этом не
  обновляет.
- Имена CLI сравнивает ещё и после нормализации; Bram — точным совпадением. Расхождение
  безопасно: сервер, одобренный под «другим» написанием, Bram заблокирует.
