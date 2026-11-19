import { isAbsolute } from "node:path";
import { stat } from "node:fs/promises";
import type * as acp from "@agentclientprotocol/sdk";
import type {
  AgentKind,
  ConfigOption,
  LiveSession,
  LiveState,
  LiveStatus,
  PermissionRequest,
  ServerEvent,
  StartSessionRequest,
  StartSessionResponse,
} from "@bram/protocol";
import { HttpError } from "../http.ts";
import type { SourceRegistry } from "../sources/registry.ts";
import { AcpAgentProcess } from "./agent-process.ts";
import type { AgentLauncher } from "./launchers.ts";

const MAX_PERMISSION_INPUT = 4_000;

interface Entry {
  live: LiveSession;
  /** Сколько ходов (prompt) сейчас выполняется: агент умеет ставить их в очередь. */
  inflight: number;
}

interface PendingPermission {
  request: PermissionRequest;
  resolve: (response: acp.RequestPermissionResponse) => void;
}

/**
 * Живые сессии: создание, возобновление, сообщения, отмена, настройки
 * и запросы разрешений. Ленту сообщений не ведёт — она в логах агента.
 */
export class SessionManager {
  private readonly sessions = new Map<string, Entry>();
  private readonly permissions = new Map<string, PendingPermission>();
  private readonly processes = new Map<AgentKind, AcpAgentProcess>();

  constructor(
    private readonly registry: SourceRegistry,
    launchers: AgentLauncher[],
    private readonly emit: (event: ServerEvent) => void,
  ) {
    for (const launcher of launchers) {
      this.processes.set(
        launcher.agent,
        new AcpAgentProcess(launcher, {
          onUpdate: (n) => this.onUpdate(n),
          onPermission: (req, signal) => this.onPermission(req, signal),
          onExit: (reason) => this.onExit(launcher.agent, reason),
        }),
      );
    }
  }

  state(): LiveState {
    return {
      sessions: [...this.sessions.values()].map((e) => e.live),
      permissions: [...this.permissions.values()].map((p) => p.request),
    };
  }

  async start(req: StartSessionRequest): Promise<StartSessionResponse> {
    if (!req.prompt?.trim()) throw new HttpError(400, "Пустой промпт");

    let agent: AgentKind;
    let cwd: string;
    if (req.projectId) {
      const found = await this.registry.locateProject(req.projectId);
      if (!found) throw new HttpError(404, "Проект не найден");
      agent = found.source.agent;
      cwd = found.cwd;
    } else if (req.cwd) {
      if (!isAbsolute(req.cwd) || !(await stat(req.cwd).catch(() => null))?.isDirectory()) {
        throw new HttpError(400, "cwd должен быть существующей абсолютной папкой");
      }
      agent = req.agent ?? "claude-code";
      cwd = req.cwd;
    } else {
      throw new HttpError(400, "Нужен projectId или cwd");
    }

    const source = this.registry.source(agent);
    if (!source) throw new HttpError(400, `Агент ${agent} не поддерживается`);
    const ctx = await this.process(agent).agent();
    const res = await ctx.request("session/new", { cwd, mcpServers: [] });

    const entry = this.track({
      sessionId: res.sessionId,
      projectId: source.projectIdForCwd(cwd),
      agent,
      cwd,
      status: "idle",
      config: normalizeConfig(res.configOptions),
    });
    for (const [configId, value] of Object.entries(req.config ?? {})) {
      await this.setConfig(res.sessionId, configId, value);
    }
    this.runPrompt(entry, req.prompt);
    return { sessionId: entry.live.sessionId, projectId: entry.live.projectId };
  }

  /** Сообщение в сессию. Незнакомую сессию сначала возобновляет из истории. */
  async send(projectId: string, sessionId: string, text: string): Promise<void> {
    if (!text?.trim()) throw new HttpError(400, "Пустое сообщение");
    const entry = this.sessions.get(sessionId) ?? (await this.attach(projectId, sessionId));
    this.runPrompt(entry, text);
  }

  async cancel(sessionId: string): Promise<void> {
    const entry = this.require(sessionId);
    // По протоколу клиент обязан ответить cancelled на все висящие запросы разрешений.
    for (const [id, pending] of this.permissions) {
      if (pending.request.sessionId === sessionId) this.resolvePermission(id, undefined);
    }
    const ctx = await this.process(entry.live.agent).agent();
    await ctx.notify("session/cancel", { sessionId });
  }

  async setConfig(sessionId: string, configId: string, value: string): Promise<void> {
    const entry = this.require(sessionId);
    const ctx = await this.process(entry.live.agent).agent();
    const res = await ctx.request("session/set_config_option", { sessionId, configId, value });
    entry.live.config = normalizeConfig(res.configOptions);
    this.changed(entry);
  }

  answerPermission(id: string, optionId: string | undefined): void {
    const pending = this.permissions.get(id);
    if (!pending) throw new HttpError(404, "Запрос разрешения уже закрыт");
    if (optionId && !pending.request.options.some((o) => o.id === optionId)) {
      throw new HttpError(400, "Неизвестный вариант ответа");
    }
    this.resolvePermission(id, optionId);
  }

  dispose(): void {
    this.processes.forEach((p) => p.dispose());
  }

  // ── внутреннее ────────────────────────────────────────────────────

  private process(agent: AgentKind): AcpAgentProcess {
    const p = this.processes.get(agent);
    if (!p) throw new HttpError(400, `Нет способа запустить агента ${agent}`);
    return p;
  }

  private require(sessionId: string): Entry {
    const entry = this.sessions.get(sessionId);
    if (!entry) throw new HttpError(404, "Сессия не подключена");
    return entry;
  }

  private track(live: LiveSession): Entry {
    const entry: Entry = { live, inflight: 0 };
    this.sessions.set(live.sessionId, entry);
    this.changed(entry);
    return entry;
  }

  private async attach(projectId: string, sessionId: string): Promise<Entry> {
    const found = await this.registry.locateProject(projectId);
    if (!found) throw new HttpError(404, "Проект не найден");
    const agent = found.source.agent;
    const entry = this.track({ sessionId, projectId, agent, cwd: found.cwd, status: "starting", config: [] });
    try {
      const ctx = await this.process(agent).agent();
      const res = await ctx.request("session/resume", { sessionId, cwd: found.cwd, mcpServers: [] });
      entry.live.config = normalizeConfig(res.configOptions);
      this.setStatus(entry, "idle");
      return entry;
    } catch (err) {
      this.sessions.delete(sessionId);
      this.emit({ type: "live-removed", sessionId });
      throw err;
    }
  }

  private runPrompt(entry: Entry, text: string): void {
    entry.inflight++;
    entry.live.error = undefined;
    this.setStatus(entry, "running");
    void this.process(entry.live.agent)
      .agent()
      .then((ctx) =>
        ctx.request("session/prompt", { sessionId: entry.live.sessionId, prompt: [{ type: "text", text }] }),
      )
      .catch((err: unknown) => {
        entry.live.error = errorMessage(err);
      })
      .finally(() => {
        entry.inflight = Math.max(0, entry.inflight - 1);
        if (entry.inflight === 0) this.setStatus(entry, entry.live.error ? "error" : "idle");
      });
  }

  private onUpdate(n: acp.SessionNotification): void {
    const entry = this.sessions.get(n.sessionId);
    if (!entry) return;
    const update = n.update;
    if (update.sessionUpdate === "config_option_update") {
      entry.live.config = normalizeConfig(update.configOptions);
      this.changed(entry);
    } else if (update.sessionUpdate === "current_mode_update") {
      const mode = entry.live.config.find((c) => c.category === "mode" || c.id === "mode");
      if (mode) {
        mode.currentValue = update.currentModeId;
        this.changed(entry);
      }
    }
    // Остальные обновления (текст, вызовы инструментов) UI берёт из лога агента.
  }

  private onPermission(
    req: acp.RequestPermissionRequest,
    signal: AbortSignal,
  ): Promise<acp.RequestPermissionResponse> {
    const entry = this.sessions.get(req.sessionId);
    const request: PermissionRequest = {
      id: crypto.randomUUID(),
      sessionId: req.sessionId,
      projectId: entry?.live.projectId ?? "",
      title: req.toolCall.title ?? req.toolCall.name ?? "Действие агента",
      kind: req.toolCall.kind ?? undefined,
      input: req.toolCall.rawInput === undefined ? undefined : truncate(JSON.stringify(req.toolCall.rawInput, null, 2)),
      options: req.options.map((o) => ({ id: o.optionId, name: o.name, kind: o.kind })),
      createdAt: new Date().toISOString(),
    };
    return new Promise((resolve) => {
      this.permissions.set(request.id, { request, resolve });
      if (entry) this.setStatus(entry, "awaiting-permission");
      this.emit({ type: "permission-requested", request });
      signal.addEventListener("abort", () => {
        if (this.permissions.has(request.id)) this.resolvePermission(request.id, undefined);
      });
    });
  }

  private resolvePermission(id: string, optionId: string | undefined): void {
    const pending = this.permissions.get(id);
    if (!pending) return;
    this.permissions.delete(id);
    pending.resolve({
      outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" },
    });
    const { sessionId } = pending.request;
    this.emit({ type: "permission-resolved", id, sessionId });
    const entry = this.sessions.get(sessionId);
    const stillWaiting = [...this.permissions.values()].some((p) => p.request.sessionId === sessionId);
    if (entry && !stillWaiting) this.setStatus(entry, entry.inflight > 0 ? "running" : "idle");
  }

  private onExit(agent: AgentKind, reason: string): void {
    for (const [id, pending] of this.permissions) {
      if (this.sessions.get(pending.request.sessionId)?.live.agent === agent) this.resolvePermission(id, undefined);
    }
    for (const [sessionId, entry] of this.sessions) {
      if (entry.live.agent !== agent) continue;
      // Сессию можно будет возобновить заново следующим сообщением.
      this.sessions.delete(sessionId);
      this.emit({ type: "live-removed", sessionId });
    }
    console.warn(`[${agent}] ${reason}`);
  }

  private setStatus(entry: Entry, status: LiveStatus): void {
    if (entry.live.status === status) return;
    entry.live.status = status;
    this.changed(entry);
  }

  private changed(entry: Entry): void {
    this.emit({ type: "live-changed", session: entry.live });
  }
}

function normalizeConfig(options: acp.SessionConfigOption[] | null | undefined): ConfigOption[] {
  const out: ConfigOption[] = [];
  for (const o of options ?? []) {
    if (o.type !== "select") continue;
    const flat = o.options.flatMap((x) => ("group" in x ? x.options : [x]));
    out.push({
      id: o.id,
      name: o.name,
      category: o.category ?? undefined,
      currentValue: o.currentValue,
      options: flat.map((x) => ({ value: x.value, name: x.name, description: x.description ?? undefined })),
    });
  }
  return out;
}

function truncate(s: string): string {
  return s.length > MAX_PERMISSION_INPUT ? `${s.slice(0, MAX_PERMISSION_INPUT)}\n…` : s;
}

function errorMessage(err: unknown): string {
  if (err && typeof err === "object" && "message" in err) return String((err as { message: unknown }).message);
  return String(err);
}
