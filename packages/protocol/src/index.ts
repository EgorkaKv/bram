/**
 * Контракт между демоном и интерфейсом.
 * Только типы: обе стороны импортируют этот пакет как исходники.
 */

/** Какой агент породил проект или сессию. Новый агент = новый источник в демоне. */
export type AgentKind = "claude-code" | "codex" | "gemini";

/** Рабочая директория, в которой запускались агенты. Не обязательно git-репозиторий. */
export interface ProjectSummary {
  /** Стабильный id, уникальный в пределах демона. */
  id: string;
  agent: AgentKind;
  /** Реальный путь к директории (или лучшая догадка, если в логах его нет). */
  cwd: string;
  name: string;
  sessionCount: number;
  /** ISO-время последней активности в любой сессии проекта. */
  updatedAt: string;
}

export interface SessionSummary {
  id: string;
  projectId: string;
  agent: AgentKind;
  title: string;
  lastPrompt?: string;
  updatedAt: string;
  sizeBytes: number;
  /** Сессия — дирижёр: управляет суб-сессиями через MCP-инструменты Bram. */
  conductor?: boolean;
  /** Суб-сессия: id дирижёра, который её запустил (может быть в другом проекте). */
  parentId?: string;
  parentProjectId?: string;
  /** Сессия — форк: id исходной сессии (она в том же проекте). */
  forkedFrom?: string;
}

/** Нормализованный элемент ленты сессии: не зависит от формата конкретного агента. */
export type SessionItem =
  /**
   * forkAt — точка форка (`upToMessageId` для POST …/fork). У user — запись перед
   * сообщением («форк до этого сообщения»), у assistant — последняя запись хода.
   * Нет — форкать отсюда нельзя (первое сообщение, ход посреди вызова инструмента).
   */
  | { kind: "user"; id: string; ts?: string; text: string; forkAt?: string }
  | { kind: "assistant"; id: string; ts?: string; text: string; forkAt?: string }
  | {
      kind: "tool";
      id: string;
      ts?: string;
      name: string;
      /** Однострочное описание вызова: команда, путь к файлу, паттерн поиска. */
      summary: string;
      /** Полные аргументы (pretty JSON, может быть обрезан). */
      input: string;
      output?: string;
      isError?: boolean;
    }
  | {
      kind: "system";
      id: string;
      ts?: string;
      text: string;
      /** Подробности под раскрываемой строкой (например, сводка после сжатия контекста). */
      details?: string;
    };

export interface SessionDetail {
  summary: SessionSummary;
  items: SessionItem[];
  /** Сколько элементов в сессии всего (items может быть хвостом). */
  totalItems: number;
  /** Контекст и кеш промпта по последнему ответу агента; нет — агент ещё не отвечал. */
  usage?: SessionUsage;
}

/** Заполненность контекста и жизнь кеша промпта по логу агента. */
export interface SessionUsage {
  /** Сколько токенов занимал контекст при последнем ответе агента. */
  contextTokens: number;
  /** Размер окна контекста модели; нет — неизвестен. */
  contextWindow?: number;
  model?: string;
  /** ISO-время последнего ответа агента: от него отсчитывается жизнь кеша. */
  lastResponseAt?: string;
  /** Время жизни кеша промпта в секундах (300 или 3600); нет — неизвестно. */
  cacheTtlSec?: number;
}

// ── Субагенты и фоновые задачи сессии (карта агентов) ─────────────

/** unknown — лог не говорит, чем кончилось (процесс агента, видимо, умер). */
export type AgentTaskStatus = "running" | "done" | "error" | "stopped" | "unknown";

/**
 * Работа, которую сессия запустила вне основной ленты: субагент (инструмент
 * Agent/Task) или фоновая shell-команда. GET /api/projects/:p/sessions/:s/agents.
 */
export interface AgentTask {
  /** agentId субагента или id фоновой задачи shell. */
  id: string;
  kind: "agent" | "shell";
  /** Описание субагента или команда shell. */
  title: string;
  /** Тип субагента (general-purpose, Explore…). */
  agentType?: string;
  model?: string;
  status: AgentTaskStatus;
  /** Запущен в фоне (основная сессия не ждала результата). */
  background?: boolean;
  startedAt?: string;
  endedAt?: string;
  /** Длительность по данным агента; у идущих — считать от startedAt. */
  durationMs?: number;
  /** Токены субагента (контекст последнего ответа, как считает Claude Code). */
  tokens?: number;
  toolUses?: number;
  /** Есть ли лог (лента), который можно открыть. */
  hasTranscript: boolean;
}

/** GET /api/projects/:p/sessions/:s/agents/:id — лента субагента или вывод shell-задачи. */
export interface AgentTaskDetail {
  task: AgentTask;
  items: SessionItem[];
  totalItems: number;
  usage?: SessionUsage;
  /** Хвост вывода фоновой shell-команды. */
  output?: string;
}

// ── Живые сессии (управление через ACP) ────────────────────────────

/**
 * Состояние сессии, к которой демон подключён через ACP.
 * Ленту сообщений по-прежнему читаем из лога агента, здесь только управление.
 */
export type LiveStatus =
  | "starting" // процесс агента запускается, сессия создаётся/возобновляется
  | "idle" // готова к следующему сообщению
  | "running" // агент работает над ходом
  | "awaiting-permission" // агент ждёт решения человека
  | "error";

export interface ConfigSelectOption {
  value: string;
  name: string;
  description?: string;
}

/** Настройка сессии от агента: режим разрешений, модель, усилие и т.д. */
export interface ConfigOption {
  id: string;
  name: string;
  category?: string;
  currentValue: string;
  options: ConfigSelectOption[];
}

export interface LiveSession {
  sessionId: string;
  projectId: string;
  agent: AgentKind;
  cwd: string;
  status: LiveStatus;
  error?: string;
  config: ConfigOption[];
  /** Чем закончился последний ход: end_turn, cancelled, max_tokens… */
  stopReason?: string;
  /** Контекст по данным агента (ACP usage_update): занято и размер окна, в токенах. */
  context?: { used: number; size: number };
  /**
   * Подпись идущего хода, как у спиннера Claude Code, по-английски: «Compacting…»,
   * activeForm текущей задачи агента («Running tests») или глагол хода («Cogitating…»).
   * Есть только пока ход идёт; глагол не меняется в пределах хода.
   */
  activity?: string;
  /**
   * Вероятное следующее сообщение человека (prompt suggestion Claude Code): агент
   * предсказывает его после хода. Стирается новым сообщением.
   */
  suggestion?: string;
  /**
   * Очередь сообщений человека, отправленных, пока агент работал. Первое уходит само,
   * когда ход закончился успешно; после ошибки или Стопа очередь ждёт. Картинки здесь
   * только счётчиком: сами данные отдаёт `POST /api/sessions/:id/queue/:itemId/remove`.
   */
  queue?: QueuedPrompt[];
  conductor?: boolean;
  parentId?: string;
  parentProjectId?: string;
  /**
   * Серверы `.mcp.json`, которые демон не дал запустить при старте (возобновлении) сессии:
   * человек их ещё не одобрил. После одобрения сессию нужно перезапустить.
   */
  mcpBlocked?: string[];
}

/** Суб-сессия дирижёра. Статус — из live, заголовок — из истории проекта. */
export interface ChildSession {
  sessionId: string;
  projectId: string;
  parentId: string;
  /** Проект дирижёра (нет у связей, записанных до появления поля). */
  parentProjectId?: string;
  /** Исходная задача от дирижёра (первый промпт). */
  task: string;
  createdAt: string;
}

export type PermissionOptionKind = "allow_once" | "allow_always" | "reject_once" | "reject_always";

/** Агент спрашивает разрешения. Висит, пока человек не ответит. */
export interface PermissionRequest {
  id: string;
  sessionId: string;
  projectId: string;
  title: string;
  /** Тип действия по ACP: read, edit, execute, fetch... */
  kind?: string;
  /** Аргументы действия (pretty JSON, может быть обрезан). */
  input?: string;
  options: { id: string; name: string; kind: PermissionOptionKind }[];
  createdAt: string;
}

export interface LiveState {
  sessions: LiveSession[];
  permissions: PermissionRequest[];
}

// ── Входящие: что ждёт внимания человека ───────────────────────────

/**
 * Запись во «Входящих». Запросы разрешений сюда не входят — они в LiveState.permissions
 * (UI показывает их во «Входящих» вместе с этими записями).
 *  - done: сессия, которой управляет Bram, закончила ход — посмотри результат.
 *  - error: ход упал или процесс агента умер.
 * Суб-сессии дирижёра «готово» сюда не пишут: их результат забирает дирижёр.
 */
export interface InboxItem {
  id: string;
  kind: "done" | "error";
  sessionId: string;
  projectId: string;
  /** Заголовок сессии на момент события. */
  title: string;
  /** Начало последнего ответа агента или текст ошибки. */
  preview?: string;
  conductor?: boolean;
  createdAt: string;
}

// ── Рабочий набор: сессии, с которыми человек работает сейчас ──────

/**
 * Сессия в рабочем наборе. Попадает сама, когда Bram её запускает, возобновляет
 * или отправляет в неё сообщение; уходит только вручную. Суб-сессии сюда не входят —
 * они видны внутри дирижёра. Остальные сессии проекта — история.
 */
export interface WorkingEntry {
  sessionId: string;
  projectId: string;
  addedAt: string;
}

/** Добавить в набор вручную (например, сессию из истории). */
export interface WorkingAddRequest {
  sessionId: string;
  projectId: string;
}

// ── Хосты: ПК, VM (docs/design/hosts.md) ───────────────────────────

/** Версия контракта демон ↔ UI. UI сверяет её с удалённым демоном. */
export const PROTOCOL_VERSION = 1;

/** GET /api/host: кто этот демон. */
export interface HostIdentity {
  /** Стабильный id из ~/.bram/host.json. */
  hostId: string;
  name: string;
  platform: string;
  version: string;
  protocol: number;
}

export type HostStatus = "connecting" | "online" | "offline" | "error";

/** Удалённый хост в списке демона ПК (GET /api/hosts). */
export interface HostInfo {
  /** Имя из ~/.bram/hosts.json — постоянный ключ записи. */
  name: string;
  /** id удалённого демона; пусто, пока ни разу не подключались. */
  hostId: string;
  status: HostStatus;
  error?: string;
  /** Полномочия дирижёра на хосте: ask — эскалация человеку, full — всё можно. */
  policy: "ask" | "full";
  /** Версия протокола удалённого демона (когда online). */
  protocol?: number;
  platform?: string;
}

/** Папка с git-репозиторием, где ещё не было сессий (GET /api/folders). */
export interface FolderInfo {
  cwd: string;
  name: string;
  /** Такой id получит проект после первой сессии. */
  projectId: string;
}

/** Добавить папку вручную (`POST /api/folders/add`): абсолютный путь на том хосте. */
export interface AddFolderRequest {
  path: string;
}

// ── Перенос сессии на другой хост (docs/design/hosts.md) ───────────

/** Запрос UI → демон ПК: перенести локальную сессию на удалённый хост. */
export interface HandoffRequest {
  projectId: string;
  sessionId: string;
  hostId: string;
  /** Папка на хосте; по умолчанию — репозиторий с тем же origin. */
  targetCwd?: string;
  /** Приписка человека к промпту новой сессии («дальше сделай X»). */
  note?: string;
  /** Настройки новой сессии, например { mode: "bypassPermissions" }. */
  config?: Record<string, string>;
}

export interface HandoffResponse {
  hostId: string;
  sessionId: string;
  projectId: string;
  cwd: string;
  /** Код перенесён (папка — git-репозиторий); иначе только контекст. */
  codeMoved: boolean;
}

/** Связь «сессия ПК → сессия на хосте»: хранит демон ПК (~/.bram/handoffs.json). */
export interface HandoffLink {
  fromSessionId: string;
  hostId: string;
  sessionId: string;
  projectId: string;
  at: string;
}

/** Демон ПК → демон хоста: git-репозитории с origin (GET /api/repos). */
export interface RepoInfo {
  cwd: string;
  origin?: string;
  /** origin без протокола, пользователя и .git — для сравнения. */
  key?: string;
}

/** Демон ПК → демон хоста: разложить присланный снимок и сохранить транскрипт. */
export interface HandoffApplyRequest {
  id: string;
  code?: { cwd: string; ref: string; head: string; branch: string | null };
  transcript: string;
}

export interface HandoffApplyResponse {
  transcriptPath: string;
}

// ── MCP-серверы проекта (/api/projects/:id/mcp…) ──────────────────

/**
 * Состояние MCP-сервера для сессий проекта.
 * connected / failed / needs-auth / pending / disabled — как отвечает сам Claude Code
 * (pending — ещё подключается). awaiting-approval — сервер из `.mcp.json`, который
 * человек ещё не одобрил: демон не даёт сессиям его запускать. rejected — отклонён
 * (`disabledMcpjsonServers`).
 */
export type McpServerState =
  | "connected"
  | "failed"
  | "needs-auth"
  | "pending"
  | "disabled"
  | "awaiting-approval"
  | "rejected";

export interface McpServerInfo {
  name: string;
  /** Откуда сервер: user, project, local, plugin, claudeai, managed… */
  scope?: string;
  state: McpServerState;
  /** Текст ошибки (failed). */
  error?: string;
  /** Имена инструментов (у подключённого). */
  tools: string[];
  /**
   * Только у серверов `.mcp.json`, ждущих решения: что будет запущено — команда с
   * аргументами (stdio) или адрес без query (http/sse). env и заголовки не отдаются.
   */
  launch?: string;
}

/** GET /api/projects/:id/mcp[?fresh=1] — серверы проекта глазами Claude Code. */
export interface McpProjectStatus {
  cwd: string;
  servers: McpServerInfo[];
  /** Когда Claude Code опрашивался (ISO); нет — ещё не опрашивался. */
  checkedAt?: string;
  /** Опрос не удался; servers тогда — от прошлого раза плюс одобрения. */
  error?: string;
}

/** POST /api/projects/:id/mcp/toggle */
export interface McpToggleRequest {
  name: string;
  enabled: boolean;
}

/** POST /api/projects/:id/mcp/approval — одобрить или отклонить сервер `.mcp.json`. */
export interface McpApprovalRequest {
  name: string;
  approve: boolean;
}

/** GET /api/projects/:id/mcp/awaiting — быстро, без запуска Claude Code. */
export interface McpAwaitingResponse {
  names: string[];
}

// ── Git проекта: панель коммитов (/api/projects/:id/git/…) ──────────

/**
 * Буква состояния файла как в VS Code: M изменён, A добавлен, D удалён, R переименован,
 * C скопирован, T сменился тип, U неотслеживаемый, ! конфликт слияния.
 */
export type GitFileStatus = "M" | "A" | "D" | "R" | "C" | "T" | "U" | "!";

export interface GitChange {
  /** Путь от корня репозитория, через «/». */
  path: string;
  /** Старый путь у переименованных. */
  origPath?: string;
  status: GitFileStatus;
}

/** GET /api/projects/:id/git/status. repo: false — папка не git-репозиторий. */
export interface GitStatus {
  repo: boolean;
  /** Корень репозитория (проект может быть его подпапкой). */
  root?: string;
  /** Текущая ветка; null — detached HEAD. */
  branch?: string | null;
  /** Коммитов ещё нет. */
  initial?: boolean;
  upstream?: string;
  ahead?: number;
  behind?: number;
  /** Есть ли remote, куда опубликовать ветку без upstream. */
  hasRemote?: boolean;
  staged?: GitChange[];
  /** Неподготовленные и неотслеживаемые. */
  unstaged?: GitChange[];
  conflicts?: GitChange[];
}

/** stage / unstage / discard: пути от корня; без paths — все. */
export interface GitPathsRequest {
  paths?: string[];
}

export interface GitCommitRequest {
  message: string;
  /** Ничего не подготовлено: сначала подготовить все изменения (smart commit VS Code). */
  all?: boolean;
}

export interface GitPushRequest {
  /** У ветки нет upstream: push -u <remote> <ветка>. */
  publish?: boolean;
}

// ── Запросы UI → демон ─────────────────────────────────────────────

/** Новая сессия: в существующем проекте (projectId) или в любой папке (cwd). */
export interface StartSessionRequest {
  agent?: AgentKind;
  projectId?: string;
  cwd?: string;
  prompt: string;
  /** Картинки к первому сообщению (см. PromptImage). Текст тогда может быть пустым. */
  images?: PromptImage[];
  /** Значения настроек при старте, например { mode: "bypassPermissions" }. */
  config?: Record<string, string>;
  /** Сделать сессию дирижёром: она получит MCP-инструменты управления суб-сессиями. */
  conductor?: boolean;
}

export interface StartSessionResponse {
  sessionId: string;
  projectId: string;
}

/** POST /api/projects/:p/sessions/:s/fork: новая сессия с историей до точки включительно. */
export interface ForkRequest {
  /** SessionItem.forkAt. */
  upToMessageId: string;
}

/** Форк лежит в том же проекте, что и исходная сессия. */
export interface ForkResponse {
  sessionId: string;
  projectId: string;
}

/** Сообщение в очереди сессии (см. LiveSession.queue). */
export interface QueuedPrompt {
  id: string;
  text: string;
  /** Сколько картинок едет с сообщением. */
  images: number;
}

/** Ответ на сообщение: queued — id в очереди, если агент сейчас работает. */
export interface PromptResponse {
  ok: true;
  queued?: string;
}

/** Убранное из очереди сообщение целиком: его можно вернуть в поле ввода. */
export interface QueueRemoveResponse {
  text: string;
  images: PromptImage[];
}

/** Предел очереди сообщений одной сессии. */
export const MAX_QUEUED_PROMPTS = 20;

export interface PromptRequest {
  text: string;
  /** Картинки к сообщению. Текст тогда может быть пустым. */
  images?: PromptImage[];
}

/** Картинка в сообщении агенту: уходит в ACP как блок `{ type: "image", data, mimeType }`. */
export interface PromptImage {
  /** Base64 без префикса `data:...;base64,`. */
  data: string;
  mimeType: PromptImageType;
}

/** Форматы, которые принимает модель. */
export const PROMPT_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export type PromptImageType = (typeof PROMPT_IMAGE_TYPES)[number];
/** Предел на одну картинку — длина base64 (≈3,75 МБ исходного файла; у модели предел 5 МБ). */
export const MAX_PROMPT_IMAGE_BASE64 = 5 * 1024 * 1024;
export const MAX_PROMPT_IMAGES = 10;

export interface SetConfigRequest {
  configId: string;
  value: string;
}

/** optionId отсутствует = отклонить запрос (cancelled). */
export interface PermissionAnswer {
  optionId?: string;
}

// ── Файлы хоста: простой просмотр и правка текстов (настройки, документы) ──

export interface FileEntry {
  name: string;
  dir: boolean;
}

/** GET /api/files/list?dir= — содержимое папки (node_modules и .git скрыты без all=1). */
export interface DirListing {
  /** Абсолютный путь папки (`~` раскрыт). */
  dir: string;
  entries: FileEntry[];
  /** Записей больше лимита — показаны не все. */
  truncated?: boolean;
}

/** GET /api/files/read?path= — текстовый файл до FILE_MAX_BYTES. */
export interface FileContent {
  path: string;
  content: string;
  /** mtime в мс: вернуть в FileWriteRequest.expectedMtime, чтобы не затереть чужие правки. */
  mtime: number;
  size: number;
  /** Файл начинался с UTF-8 BOM: при записи он вернётся. */
  bom?: boolean;
}

/** POST /api/files/write. 409 — файл изменился на диске после чтения (или уже существует). */
export interface FileWriteRequest {
  path: string;
  content: string;
  /** mtime из FileContent; null — создать новый файл (409, если он уже есть). */
  expectedMtime: number | null;
  bom?: boolean;
}

export interface FileWriteResponse {
  path: string;
  mtime: number;
  size: number;
}

/** GET /api/files/exists?path=a&path=b — какие из путей существуют как файлы. */
export interface FilesExistResponse {
  /** Входные пути (как переданы) → абсолютный путь, если файл есть. */
  existing: Record<string, string>;
}

export const FILE_MAX_BYTES = 2 * 1024 * 1024;

/** События, которые демон пушит по WebSocket. */
export type ServerEvent =
  /** Первое сообщение после подключения. Новый daemonId = демон перезапущен. */
  | { type: "hello"; daemonId: string; hostId: string; protocol: number }
  /** Раз в HEARTBEAT_MS: по пропаже клиент понимает, что соединение мертво (прокси, туннели). */
  | { type: "heartbeat" }
  | { type: "session-changed"; projectId: string; sessionId: string }
  | { type: "projects-changed" }
  | { type: "live-changed"; session: LiveSession }
  /** reason — сессия отключилась не по запросу (например, умер процесс агента). */
  | { type: "live-removed"; sessionId: string; reason?: string }
  /** Список «Входящих» целиком: он маленький, проще слать полностью. */
  | { type: "inbox"; items: InboxItem[] }
  /** Рабочий набор целиком (он маленький). */
  | { type: "working"; items: WorkingEntry[] }
  | { type: "permission-requested"; request: PermissionRequest }
  | { type: "permission-resolved"; id: string; sessionId: string }
  /** Только у демона ПК: статусы удалённых хостов (полный список). */
  | { type: "hosts-changed"; hosts: HostInfo[] }
  /** Лимиты подписки этого хоста обновились (после хода агента или по запросу). */
  | { type: "usage"; usage: UsageLimits }
  /** Изменился лог субагента сессии (или его метаданные). */
  | { type: "subagent-changed"; projectId: string; sessionId: string; agentId: string };

// ── Лимиты подписки Claude (данные команды /usage) ──

export interface UsageWindow {
  /** Израсходовано, 0–100. */
  usedPercent: number;
  /** Когда окно сбросится (ISO), если известно. */
  resetsAt?: string;
}

/** GET /api/usage — лимиты аккаунта Claude, под которым работает демон этого хоста. */
export interface UsageLimits {
  /** false — лимиты подписки неприменимы (API-ключ, Bedrock…) или ещё неизвестны. */
  available: boolean;
  /** 'pro' | 'max' | 'team' | 'enterprise' … */
  subscription?: string;
  /** Окно 5 часов («сессия» в терминах Claude). */
  fiveHour?: UsageWindow;
  /** Неделя, все модели. */
  weekly?: UsageWindow;
  /** Недельные окна отдельных моделей (Opus, Sonnet…), если они есть у тарифа. */
  weeklyModels?: (UsageWindow & { name: string })[];
  /** Когда данные получены (ISO). */
  fetchedAt?: string;
  /** Последний запрос не удался; данные (если есть) — от прошлого раза. */
  error?: string;
}

export const DEFAULT_DAEMON_PORT = 4317;
export const HEARTBEAT_MS = 10_000;
