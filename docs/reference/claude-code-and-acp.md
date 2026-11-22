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
