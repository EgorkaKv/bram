import type * as acp from "@agentclientprotocol/sdk";
import type { ChildSession, LiveStatus, ServerEvent, SessionItem } from "@bram/protocol";
import type { McpGrant, SessionHooks, SessionInspection, SessionManager } from "../acp/session-manager.ts";
import { HttpError } from "../http.ts";
import type { SourceRegistry } from "../sources/registry.ts";
import type { LinkStore } from "./links.ts";

/** Сколько суб-сессий одного дирижёра могут работать одновременно. */
export const MAX_RUNNING_CHILDREN = 8;
export const WAIT_DEFAULT_S = 300;
const MCP_SERVER_NAME = "bram";
export const WAIT_MAX_S = 600;

/**
 * Порядок режимов разрешений Claude Code по «силе». Дирижёр не может выдать
 * суб-сессии режим сильнее своего: полномочия даёт человек, не дирижёр.
 * plan — только чтение, поэтому слабее всех.
 */
const MODE_RANK: Record<string, number> = {
  plan: 0,
  default: 1,
  acceptEdits: 2,
  auto: 3,
  bypassPermissions: 4,
};

/** Сессия «устоялась»: ход закончен или ей нужен человек. */
const SETTLED: ReadonlySet<LiveStatus> = new Set(["idle", "error", "awaiting-permission"]);

export interface ChildState {
  sessionId: string;
  projectId?: string;
  /** not-connected — демон к сессии не подключён (не запускалась или демон перезапущен). */
  status: LiveStatus | "not-connected";
  stopReason?: string;
  error?: string;
  /** Последнее сообщение в сессию написал человек, а не дирижёр. */
  humanIntervened: boolean;
  /** Чего ждут запросы разрешений: на локальной машине их решает человек. */
  waitingFor?: string[];
}

/**
 * Слой «дирижёр и суб-сессии» поверх SessionManager. Дирижёр — обычная сессия,
 * которой при создании/возобновлении передан MCP-сервер демона со своим токеном;
 * по токену демон знает, кто вызывает инструмент.
 */
export class Conductors implements SessionHooks {
  /**
   * token → sessionId дирижёра (null — выдан, но сессия ещё создаётся: Claude Code
   * подключается к MCP прямо во время session/new). Живут, пока жив демон.
   */
  private readonly tokens = new Map<string, string | null>();
  private readonly waiters = new Set<() => void>();
  /** Что каждый дирижёр уже видел в wait_for: conductorId → sessionId → отпечаток состояния. */
  private readonly seen = new Map<string, Map<string, string>>();

  constructor(
    private readonly store: LinkStore,
    private readonly sessions: SessionManager,
    private readonly registry: SourceRegistry,
    private readonly mcpUrl: string,
  ) {}

  // ── SessionHooks ──────────────────────────────────────────────────

  mcpServers(opts: { conductor: boolean; sessionId?: string }): McpGrant {
    if (!opts.conductor) return { servers: [], bind: () => {} };
    const token = crypto.randomUUID();
    this.tokens.set(token, null);
    const server: acp.McpServer = {
      type: "http",
      name: MCP_SERVER_NAME,
      url: this.mcpUrl,
      headers: [{ name: "Authorization", value: `Bearer ${token}` }],
    };
    return {
      servers: [server],
      // Свои инструменты дирижёр вызывает без подтверждения: иначе человек жал бы
      // «разрешить» на каждый wait_for. Разрешения суб-сессий по-прежнему у человека.
      // Адаптер Claude разворачивает claudeCode.options в опции Agent SDK.
      meta: { claudeCode: { options: { allowedTools: [`mcp__${MCP_SERVER_NAME}`] } } },
      bind: (sessionId) => {
        // Старые токены этой сессии больше не нужны: агент получил новый.
        for (const [t, id] of this.tokens) if (id === sessionId) this.tokens.delete(t);
        this.tokens.set(token, sessionId);
        this.store.markConductor(sessionId);
      },
    };
  }

  isConductor(sessionId: string): boolean {
    return this.store.isConductor(sessionId);
  }

  parentOf(sessionId: string): { parentId: string; parentProjectId?: string } | undefined {
    const link = this.store.child(sessionId);
    return link && { parentId: link.parentId, parentProjectId: link.parentProjectId };
  }

  /** Роль сессии для ответов API: дирижёр и/или чья суб-сессия. */
  roleOf(sessionId: string): { conductor?: true; parentId?: string; parentProjectId?: string } {
    return { ...(this.isConductor(sessionId) ? { conductor: true } : {}), ...this.parentOf(sessionId) };
  }

  childrenOf(sessionId: string): string[] {
    return this.store.childrenOf(sessionId).map((c) => c.sessionId);
  }

  // ── Для HTTP и MCP ────────────────────────────────────────────────

  /**
   * Дирижёр по заголовку Authorization: undefined — токен чужой; иначе функция,
   * которая отдаёт id дирижёра к моменту вызова инструмента.
   */
  conductorForToken(authorization: string | null): (() => string) | undefined {
    const token = authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];
    if (!token || !this.tokens.has(token)) return undefined;
    return () => {
      const id = this.tokens.get(token);
      if (!id) throw new HttpError(409, "Сессия дирижёра ещё создаётся, повтори вызов");
      return id;
    };
  }

  markConductor(sessionId: string): void {
    this.store.markConductor(sessionId);
  }

  children(parentId: string): ChildSession[] {
    return this.store.childrenOf(parentId);
  }

  /** Любое событие демона может разбудить ждущих wait_for. */
  onEvent(event: ServerEvent): void {
    if (event.type === "live-changed" || event.type === "live-removed" || event.type === "permission-requested") {
      for (const wake of this.waiters) wake();
    }
  }

  // ── Инструменты дирижёра ──────────────────────────────────────────

  async startChild(
    conductorId: string,
    args: { project?: string; cwd?: string; prompt: string; mode?: string },
  ): Promise<{ sessionId: string; projectId: string; mode: string }> {
    const running = this.store
      .childrenOf(conductorId)
      .filter((c) => this.sessions.inspect(c.sessionId)?.live.status === "running").length;
    if (running >= MAX_RUNNING_CHILDREN) {
      throw new HttpError(429, `Уже работают ${running} суб-сессий — дождись их (wait_for) или останови лишние`);
    }
    const mode = this.allowedMode(conductorId, args.mode);
    const res = await this.sessions.start(
      { projectId: args.project, cwd: args.cwd, prompt: args.prompt, config: mode ? { mode } : undefined },
      {
        origin: "conductor",
        beforeTrack: (sessionId, projectId) =>
          this.store.addChild({
            sessionId,
            projectId,
            parentId: conductorId,
            parentProjectId: this.sessions.inspect(conductorId)?.live.projectId,
            task: args.prompt.slice(0, 2_000),
            createdAt: new Date().toISOString(),
          }),
      },
    );
    return { ...res, mode: mode ?? "по умолчанию агента" };
  }

  async sendToChild(conductorId: string, sessionId: string, text: string): Promise<void> {
    const link = this.ownChild(conductorId, sessionId);
    await this.sessions.send(link.projectId, sessionId, text, "conductor");
  }

  async cancelChild(conductorId: string, sessionId: string): Promise<void> {
    this.ownChild(conductorId, sessionId);
    if (!this.sessions.inspect(sessionId)) return; // не подключена — и так не работает
    await this.sessions.cancel(sessionId);
  }

  /**
   * Блокирующее ожидание новостей: суб-сессия закончила ход, ей нужен человек,
   * она упала. Состояние, которое этот дирижёр уже видел (например, всё тот же
   * висящий запрос разрешения), новостью не считается — иначе wait_for
   * возвращался бы мгновенно и дирижёр крутился бы в цикле.
   * any — хватит одной новости; all — каждая сессия устоялась, и хотя бы одна с новостью.
   */
  async waitFor(
    conductorId: string,
    sessionIds: string[],
    opts: { all?: boolean; timeoutS?: number; signal?: AbortSignal },
  ): Promise<{ timedOut: boolean; sessions: ChildState[] }> {
    const timeoutMs = Math.min(Math.max(opts.timeoutS ?? WAIT_DEFAULT_S, 1), WAIT_MAX_S) * 1000;
    let seen = this.seen.get(conductorId);
    if (!seen) this.seen.set(conductorId, (seen = new Map()));
    const known = seen;

    const check = () => {
      const states = sessionIds.map((id) => this.childState(id));
      const settled = states.filter((s) => s.status === "not-connected" || SETTLED.has(s.status));
      const fresh = settled.filter((s) => known.get(s.sessionId) !== this.fingerprint(s.sessionId));
      const done = opts.all ? settled.length === states.length && fresh.length > 0 : fresh.length > 0;
      return { done, states };
    };
    const report = (timedOut: boolean) => {
      for (const id of sessionIds) known.set(id, this.fingerprint(id));
      return { timedOut, sessions: check().states };
    };

    if (check().done) return report(false);

    return new Promise((resolve) => {
      const finish = (timedOut: boolean) => {
        clearTimeout(timer);
        this.waiters.delete(wake);
        opts.signal?.removeEventListener("abort", onAbort);
        resolve(report(timedOut));
      };
      const wake = () => {
        if (check().done) finish(false);
      };
      const onAbort = () => finish(true);
      const timer = setTimeout(() => finish(true), timeoutMs);
      this.waiters.add(wake);
      opts.signal?.addEventListener("abort", onAbort);
    });
  }

  /** Отпечаток состояния: меняется с каждым новым ходом, статусом и запросом разрешения. */
  private fingerprint(sessionId: string): string {
    const s = this.sessions.inspect(sessionId);
    if (!s) return "not-connected";
    return [s.live.status, s.turnsDone, s.pendingPermissions.map((p) => p.id).join(",")].join("|");
  }

  childState(sessionId: string): ChildState {
    const s: SessionInspection | undefined = this.sessions.inspect(sessionId);
    if (!s) return { sessionId, projectId: this.store.child(sessionId)?.projectId, status: "not-connected", humanIntervened: false };
    return {
      sessionId,
      projectId: s.live.projectId,
      status: s.live.status,
      stopReason: s.live.stopReason,
      error: s.live.error,
      humanIntervened: s.lastInputFrom === "human",
      waitingFor: s.pendingPermissions.length ? s.pendingPermissions.map((p) => p.title) : undefined,
    };
  }

  /** Итог сессии: статус, последний ответ агента и затронутые файлы за последний ход. */
  async result(sessionId: string, project?: string) {
    const projectId = this.projectOf(sessionId, project);
    const detail = await this.registry.readSession(projectId, sessionId, { limit: 400 });
    if (!detail) throw new HttpError(404, "Сессия не найдена");
    const items = detail.items;
    const lastUser = findLastIndex(items, (i) => i.kind === "user");
    const turn = items.slice(lastUser + 1);
    const lastAnswer = [...items].reverse().find((i) => i.kind === "assistant");
    return {
      ...this.childState(sessionId),
      projectId,
      title: detail.summary.title,
      lastMessage: lastAnswer ? clip(lastAnswer.text, 8_000) : undefined,
      filesTouched: [...new Set(turn.flatMap(touchedFile))],
      toolErrors: turn.filter((i) => i.kind === "tool" && i.isError).length,
    };
  }

  async transcript(sessionId: string, project: string | undefined, limit: number) {
    const projectId = this.projectOf(sessionId, project);
    const n = Math.min(Math.max(limit, 1), 200);
    const detail = await this.registry.readSession(projectId, sessionId, { limit: n });
    if (!detail) throw new HttpError(404, "Сессия не найдена");
    return {
      title: detail.summary.title,
      totalItems: detail.totalItems,
      items: detail.items.map(compactItem),
    };
  }

  // ── внутреннее ────────────────────────────────────────────────────

  private ownChild(conductorId: string, sessionId: string): ChildSession {
    const link = this.store.child(sessionId);
    if (!link || link.parentId !== conductorId) {
      throw new HttpError(403, "Это не твоя суб-сессия: управлять можно только сессиями, которые ты запустил");
    }
    return link;
  }

  private projectOf(sessionId: string, project: string | undefined): string {
    const id = project ?? this.sessions.inspect(sessionId)?.live.projectId ?? this.store.child(sessionId)?.projectId;
    if (!id) throw new HttpError(400, "Укажи project: сессия не подключена и не является твоей суб-сессией");
    return id;
  }

  /** Режим суб-сессии: запрошенный, но не сильнее режима дирижёра. */
  private allowedMode(conductorId: string, requested: string | undefined): string | undefined {
    const own = this.sessions
      .inspect(conductorId)
      ?.live.config.find((c) => c.category === "mode" || c.id === "mode")?.currentValue;
    if (!requested) return own;
    if (!(requested in MODE_RANK)) {
      throw new HttpError(400, `Неизвестный режим ${requested}. Есть: ${Object.keys(MODE_RANK).join(", ")}`);
    }
    const ownRank = own ? (MODE_RANK[own] ?? MODE_RANK.default!) : MODE_RANK.default!;
    if (MODE_RANK[requested]! > ownRank) {
      throw new HttpError(403, `Режим ${requested} сильнее твоего (${own ?? "default"}): выдать больше, чем есть у тебя, нельзя`);
    }
    return requested;
  }
}

function touchedFile(item: SessionItem): string[] {
  // Без результата вызов ещё не выполнен (например, ждёт разрешения) — файл не тронут.
  if (item.kind !== "tool" || item.isError || item.output === undefined) return [];
  if (!["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(item.name)) return [];
  try {
    const input = JSON.parse(item.input) as { file_path?: unknown; notebook_path?: unknown };
    const path = input.file_path ?? input.notebook_path;
    return typeof path === "string" ? [path] : [];
  } catch {
    // Ввод мог быть обрезан парсером — берём краткое описание.
    return item.summary ? [item.summary] : [];
  }
}

function compactItem(item: SessionItem) {
  switch (item.kind) {
    case "tool":
      return { kind: item.kind, tool: item.name, call: item.summary, error: item.isError || undefined, output: item.output ? clip(item.output, 600) : undefined };
    default:
      return { kind: item.kind, text: clip(item.text, 4_000) };
  }
}

function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}\n…(обрезано)` : s;
}

function findLastIndex<T>(arr: T[], pred: (x: T) => boolean): number {
  for (let i = arr.length - 1; i >= 0; i--) if (pred(arr[i]!)) return i;
  return -1;
}
