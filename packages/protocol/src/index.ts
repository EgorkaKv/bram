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
}

/** Нормализованный элемент ленты сессии: не зависит от формата конкретного агента. */
export type SessionItem =
  | { kind: "user"; id: string; ts?: string; text: string }
  | { kind: "assistant"; id: string; ts?: string; text: string }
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
  | { kind: "system"; id: string; ts?: string; text: string };

export interface SessionDetail {
  summary: SessionSummary;
  items: SessionItem[];
  /** Сколько элементов в сессии всего (items может быть хвостом). */
  totalItems: number;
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
  conductor?: boolean;
  parentId?: string;
  parentProjectId?: string;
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

// ── Запросы UI → демон ─────────────────────────────────────────────

/** Новая сессия: в существующем проекте (projectId) или в любой папке (cwd). */
export interface StartSessionRequest {
  agent?: AgentKind;
  projectId?: string;
  cwd?: string;
  prompt: string;
  /** Значения настроек при старте, например { mode: "bypassPermissions" }. */
  config?: Record<string, string>;
  /** Сделать сессию дирижёром: она получит MCP-инструменты управления суб-сессиями. */
  conductor?: boolean;
}

export interface StartSessionResponse {
  sessionId: string;
  projectId: string;
}

export interface PromptRequest {
  text: string;
}

export interface SetConfigRequest {
  configId: string;
  value: string;
}

/** optionId отсутствует = отклонить запрос (cancelled). */
export interface PermissionAnswer {
  optionId?: string;
}

/** События, которые демон пушит по WebSocket. */
export type ServerEvent =
  /** Первое сообщение после подключения. Новый daemonId = демон перезапущен. */
  | { type: "hello"; daemonId: string }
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
  | { type: "permission-resolved"; id: string; sessionId: string };

export const DEFAULT_DAEMON_PORT = 4317;
export const HEARTBEAT_MS = 10_000;
