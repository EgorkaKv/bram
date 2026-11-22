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
