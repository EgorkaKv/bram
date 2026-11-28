import type {
  AgentKind,
  AgentTask,
  AgentTaskDetail,
  ProjectSummary,
  ServerEvent,
  SessionDetail,
  SessionSummary,
} from "@bram/protocol";

/**
 * Источник данных одного агента (Claude Code, Codex, Gemini CLI...).
 * История читается из собственных логов агента: свой лог событий мы не ведём.
 * Живое управление сессиями (ACP) появится здесь же отдельными методами.
 */
export interface AgentSource {
  readonly agent: AgentKind;
  listProjects(): Promise<ProjectSummary[]>;
  /** null, если проект не принадлежит этому источнику. */
  listSessions(projectId: string): Promise<SessionSummary[] | null>;
  readSession(
    projectId: string,
    sessionId: string,
    opts: { limit: number },
  ): Promise<SessionDetail | null>;
  /** Субагенты и фоновые задачи сессии; null — сессия не этого источника. Необязательно. */
  listAgents?(projectId: string, sessionId: string): Promise<AgentTask[] | null>;
  /** Лента одного субагента (или вывод фоновой задачи). */
  readAgent?(
    projectId: string,
    sessionId: string,
    agentId: string,
    opts: { limit: number },
  ): Promise<AgentTaskDetail | null>;
  /**
   * Чем агент занят по его собственному списку задач (у Claude Code — activeForm
   * задачи in_progress из TodoWrite/TaskUpdate). Подпись работающей сессии. Необязательно.
   */
  activeTask?(projectId: string, sessionId: string): Promise<string | undefined>;
  /**
   * Форк сессии: новая сессия в том же проекте с историей до записи upToMessageId
   * (SessionItem.forkAt) включительно. Возвращает id форка; null — сессия не этого
   * источника. Необязательно.
   */
  fork?(projectId: string, sessionId: string, upToMessageId: string): Promise<string | null>;
  /**
   * Модель последнего настоящего ответа ассистента в логе сессии и время этого ответа.
   * Нужна, чтобы при возобновлении вернуть сессии её модель. Необязательно.
   */
  lastModel?(projectId: string, sessionId: string): Promise<{ model: string; at: string } | undefined>;
  /** Глаголы для подписи хода («Cogitating…») с учётом настроек агента для папки cwd. */
  spinnerVerbs?(cwd: string): Promise<readonly string[]>;
  /**
   * cwd проекта ровно в том виде, в каком его записал агент. Именно его нужно
   * передавать агенту при запуске/возобновлении, иначе лог уедет в другую папку
   * (Claude Code различает даже регистр буквы диска).
   */
  resolveCwd(projectId: string): Promise<string | null>;
  /** В какой проект агент положит сессии, запущенные в этой папке. */
  projectIdForCwd(cwd: string): string;
  /** Подписка на изменения на диске. Возвращает функцию отписки. */
  watch(emit: (event: ServerEvent) => void): () => void;
}
