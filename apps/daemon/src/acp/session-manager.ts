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
  PromptImage,
  QueueRemoveResponse,
  ServerEvent,
  StartSessionRequest,
  StartSessionResponse,
} from "@bram/protocol";
import { MAX_PROMPT_IMAGE_BASE64, MAX_PROMPT_IMAGES, MAX_QUEUED_PROMPTS, PROMPT_IMAGE_TYPES } from "@bram/protocol";
import { HttpError } from "../http.ts";
import type { SourceRegistry } from "../sources/registry.ts";
import { AcpAgentProcess } from "./agent-process.ts";
import { ConfigMemory } from "./config-memory.ts";
import type { AgentLauncher } from "./launchers.ts";

const MAX_PERMISSION_INPUT = 4_000;

interface Entry {
  live: LiveSession;
  /** Сколько ходов (prompt) сейчас выполняется: агент умеет ставить их в очередь. */
  inflight: number;
  /** Кто написал последнее сообщение: человек из UI или дирижёр. */
  lastInputFrom?: InputOrigin;
  /** Сколько ходов завершилось: отличает «снова idle» от «всё ещё тот же idle». */
  turnsDone: number;
  /** Глаголы для подписи хода (настройки агента для папки сессии). */
  verbs?: readonly string[];
  /** Глагол текущего хода: выбирается раз в ход, чтобы подпись не мигала. */
  verb?: string;
  /** Текущая задача агента по его списку задач (из лога). */
  task?: string;
  /** Номер запроса задачи: ответ на устаревший запрос не затирает свежий. */
  taskSeq: number;
  /** toolCallId идущего сжатия контекста. */
  compacting?: string;
  /** Очередь сообщений человека (в live.queue — без данных картинок). */
  queue: QueuedItem[];
  /** Настройки сменились посреди хода: в конце хода обновить время записи в памяти. */
  restamp?: boolean;
}

interface QueuedItem {
  id: string;
  text: string;
  images: PromptImage[];
  origin: InputOrigin;
}

/** Подпись, когда глагола нет; как у Claude Code. */
const FALLBACK_VERB = "Working";

export type InputOrigin = "human" | "conductor";

/** Что SessionManager спрашивает у слоя оркестрации. Реализация — orchestration/. */
export interface SessionHooks {
  /**
   * MCP-серверы для session/new или session/resume. bind вызывается, когда
   * sessionId известен (для новой сессии — после ответа агента).
   */
  mcpServers(opts: { conductor: boolean; sessionId?: string }): McpGrant;
  isConductor(sessionId: string): boolean;
  parentOf(sessionId: string): { parentId: string; parentProjectId?: string } | undefined;
  childrenOf(sessionId: string): string[];
}

export interface McpGrant {
  servers: acp.McpServer[];
  /** `_meta` для session/new и session/resume (опции агента, напр. разрешённые инструменты). */
  meta?: Record<string, unknown>;
  bind(sessionId: string): void;
}

/**
 * Что агенту передать при старте и возобновлении сессии в папке cwd помимо MCP
 * оркестрации. У Claude Code — запрет неодобренных серверов `.mcp.json`
 * (sources/claude-code/mcp.ts).
 */
export type StartGate = (
  agent: AgentKind,
  cwd: string,
) => Promise<{ meta?: Record<string, unknown>; mcpBlocked?: string[] }>;

const NO_HOOKS: SessionHooks = {
  mcpServers: () => ({ servers: [], bind: () => {} }),
  isConductor: () => false,
  parentOf: () => undefined,
  childrenOf: () => [],
};

/** Снимок для слоя оркестрации: статус плюс то, чего нет в LiveSession. */
export interface SessionInspection {
  live: LiveSession;
  lastInputFrom?: InputOrigin;
  turnsDone: number;
  pendingPermissions: PermissionRequest[];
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
  private hooks: SessionHooks = NO_HOOKS;
  private gate?: StartGate;

  constructor(
    private readonly registry: SourceRegistry,
    launchers: AgentLauncher[],
    private readonly emit: (event: ServerEvent) => void,
    private readonly memory = new ConfigMemory(),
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

  setHooks(hooks: SessionHooks): void {
    this.hooks = hooks;
  }

  setStartGate(gate: StartGate): void {
    this.gate = gate;
  }

  inspect(sessionId: string): SessionInspection | undefined {
    const entry = this.sessions.get(sessionId);
    if (!entry) return undefined;
    return {
      live: entry.live,
      lastInputFrom: entry.lastInputFrom,
      turnsDone: entry.turnsDone,
      pendingPermissions: [...this.permissions.values()]
        .map((p) => p.request)
        .filter((r) => r.sessionId === sessionId),
    };
  }

  state(): LiveState {
    return {
      sessions: [...this.sessions.values()].map((e) => e.live),
      permissions: [...this.permissions.values()].map((p) => p.request),
    };
  }

  /**
   * Новая сессия. beforeTrack вызывается сразу после создания, до первого
   * события в UI: дирижёр успевает записать связь, и дерево не мигает.
   */
  async start(
    req: StartSessionRequest,
    opts: { origin?: InputOrigin; beforeTrack?: (sessionId: string, projectId: string) => void } = {},
  ): Promise<StartSessionResponse> {
    const prompt = buildPrompt(req.prompt, req.images, "Пустой промпт");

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
    if (req.images?.length) await this.requireImages(agent);
    const mcp = this.hooks.mcpServers({ conductor: req.conductor === true });
    const gate = (await this.gate?.(agent, cwd)) ?? {};
    const res = await ctx.request("session/new", { cwd, mcpServers: mcp.servers, _meta: mergeMeta(mcp.meta, gate.meta) });
    mcp.bind(res.sessionId);
    const projectId = source.projectIdForCwd(cwd);
    opts.beforeTrack?.(res.sessionId, projectId);

    const entry = this.track({
      sessionId: res.sessionId,
      projectId,
      agent,
      cwd,
      status: "idle",
      config: normalizeConfig(res.configOptions),
      mcpBlocked: gate.mcpBlocked?.length ? gate.mcpBlocked : undefined,
    });
    for (const [configId, value] of Object.entries(req.config ?? {})) {
      await this.setConfig(res.sessionId, configId, value);
    }
    await this.loadVerbs(entry);
    this.runPrompt(entry, prompt, opts.origin ?? "human");
    return { sessionId: entry.live.sessionId, projectId: entry.live.projectId };
  }

  /** Сообщение в сессию. Незнакомую сессию сначала возобновляет из истории. */
  async send(
    projectId: string,
    sessionId: string,
    text: string,
    origin: InputOrigin = "human",
    images?: PromptImage[],
  ): Promise<{ queued?: string }> {
    const prompt = buildPrompt(text, images, "Пустое сообщение");
    const entry = this.sessions.get(sessionId) ?? (await this.attach(projectId, sessionId));
    if (images?.length) await this.requireImages(entry.live.agent);
    // Агент занят (или сессия переподключается) — сообщение человека ждёт в очереди.
    // Дирижёр очередью не пользуется: он сам ждёт конца хода суб-сессии.
    if (origin === "human" && (entry.inflight > 0 || entry.live.status === "starting")) {
      if (entry.queue.length >= MAX_QUEUED_PROMPTS) {
        throw new HttpError(409, `В очереди уже ${MAX_QUEUED_PROMPTS} сообщений`);
      }
      const id = crypto.randomUUID();
      entry.queue.push({ id, text, images: images ?? [], origin });
      this.changed(entry);
      return { queued: id };
    }
    await this.loadVerbs(entry);
    this.runPrompt(entry, prompt, origin);
    return {};
  }

  /** Убрать сообщение из очереди. Возвращает его целиком (для «редактировать»). */
  unqueue(sessionId: string, itemId: string): QueueRemoveResponse {
    const entry = this.require(sessionId);
    const i = entry.queue.findIndex((q) => q.id === itemId);
    if (i < 0) throw new HttpError(404, "Сообщения уже нет в очереди");
    const [item] = entry.queue.splice(i, 1);
    this.changed(entry);
    return { text: item!.text, images: item!.images };
  }

  /** Стоп. Стоп дирижёра останавливает и всё его дерево. */
  async cancel(sessionId: string): Promise<void> {
    for (const childId of this.hooks.childrenOf(sessionId)) {
      if (this.sessions.get(childId)?.inflight) await this.cancel(childId).catch(() => {});
    }
    const entry = this.require(sessionId);
    // По протоколу клиент обязан ответить cancelled на все висящие запросы разрешений.
    for (const [id, pending] of this.permissions) {
      if (pending.request.sessionId === sessionId) this.resolvePermission(id, undefined);
    }
    const ctx = await this.process(entry.live.agent).agent();
    await ctx.notify("session/cancel", { sessionId });
  }

  /**
   * Выгрузить сессию: у Claude Code каждая подключённая сессия — отдельный процесс
   * claude (~200 МБ), который живёт, пока сессию не закроют (session/close). История
   * остаётся в логе; следующее сообщение возобновит сессию заново (session/resume).
   * Работающую или ждущую разрешения сессию не трогаем — сначала «Стоп».
   */
  async close(sessionId: string): Promise<void> {
    const entry = this.require(sessionId);
    this.requireIdle(entry);
    const ctx = await this.process(entry.live.agent).agent();
    await ctx.request("session/close", { sessionId });
    this.sessions.delete(sessionId);
    this.emit({ type: "live-removed", sessionId });
  }

  /**
   * Перезапустить сессию: session/close и сразу session/resume с тем же cwd. Claude Code
   * поднимает новый процесс и перечитывает MCP-серверы и настройки; контекст — из лога.
   * Настройки, выбранные в Bram (модель, режим, усилие), возвращаются как были; очередь
   * сохраняется и продолжает ждать. Если во время перезапуска пришли новые сообщения
   * (они встают в очередь), очередь трогается, как только сессия снова готова.
   */
  async restart(sessionId: string): Promise<void> {
    const entry = this.require(sessionId);
    this.requireIdle(entry);
    const saved = entry.live.config.map((c) => [c.id, c.currentValue] as const);
    const queuedBefore = entry.queue.length;
    const ctx = await this.process(entry.live.agent).agent();
    entry.live.error = undefined;
    entry.live.suggestion = undefined;
    this.setStatus(entry, "starting");
    try {
      await ctx.request("session/close", { sessionId });
      const found = await this.registry.locateProject(entry.live.projectId);
      if (found) entry.live.cwd = found.cwd;
      await this.resume(entry, saved);
    } catch (err) {
      this.sessions.delete(sessionId);
      this.emit({ type: "live-removed", sessionId, reason: `Перезапуск не удался: ${errorMessage(err)}` });
      throw err;
    }
    entry.live.context = undefined;
    this.setStatus(entry, "idle");
    this.changed(entry);
    if (entry.queue.length > queuedBefore) this.drain(entry);
  }

  async setConfig(sessionId: string, configId: string, value: string): Promise<void> {
    const entry = this.require(sessionId);
    const ctx = await this.process(entry.live.agent).agent();
    const res = await ctx.request("session/set_config_option", { sessionId, configId, value });
    this.adoptConfig(entry, normalizeConfig(res.configOptions));
    this.changed(entry);
  }

  /** Форк — новая сессия: при первом возобновлении берёт настройки родителя. */
  inheritConfig(parentId: string, forkId: string): void {
    this.memory.copy(parentId, forkId);
  }

  answerPermission(id: string, optionId: string | undefined): void {
    const pending = this.permissions.get(id);
    if (!pending) throw new HttpError(404, "Запрос разрешения уже закрыт");
    if (optionId && !pending.request.options.some((o) => o.id === optionId)) {
      throw new HttpError(400, "Неизвестный вариант ответа");
    }
    this.resolvePermission(id, optionId);
  }

  /** События источников (изменился лог): у работающей сессии могла смениться текущая задача. */
  onSourceEvent(event: ServerEvent): void {
    if (event.type !== "session-changed") return;
    const entry = this.sessions.get(event.sessionId);
    if (entry && entry.inflight > 0) void this.refreshTask(entry);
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

  private async requireImages(agent: AgentKind): Promise<void> {
    if (!(await this.process(agent).capabilities())?.promptCapabilities?.image) {
      throw new HttpError(400, `Агент ${agent} не принимает картинки`);
    }
  }

  private requireIdle(entry: Entry): void {
    const sessionId = entry.live.sessionId;
    const waiting = [...this.permissions.values()].some((p) => p.request.sessionId === sessionId);
    if (entry.inflight > 0 || waiting || entry.live.status === "starting") {
      throw new HttpError(409, "Сессия работает: сначала остановите её");
    }
  }

  /** Следующее сообщение очереди, если сессия свободна. */
  private drain(entry: Entry): boolean {
    if (entry.inflight > 0 || entry.live.status === "starting" || this.sessions.get(entry.live.sessionId) !== entry) {
      return false;
    }
    const next = entry.queue.shift();
    if (!next) return false;
    this.runPrompt(entry, buildPrompt(next.text, next.images, "Пустое сообщение"), next.origin);
    // runPrompt не шлёт событие, если статус и так running (очередь продолжает ход).
    this.changed(entry);
    return true;
  }

  private require(sessionId: string): Entry {
    const entry = this.sessions.get(sessionId);
    if (!entry) throw new HttpError(404, "Сессия не подключена");
    return entry;
  }

  private track(live: LiveSession): Entry {
    const parent = this.hooks.parentOf(live.sessionId);
    if (parent) Object.assign(live, parent);
    if (this.hooks.isConductor(live.sessionId)) live.conductor = true;
    const entry: Entry = { live, inflight: 0, turnsDone: 0, taskSeq: 0, queue: [] };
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
      await this.resume(entry);
      this.setStatus(entry, "idle");
      return entry;
    } catch (err) {
      this.sessions.delete(sessionId);
      this.emit({ type: "live-removed", sessionId });
      throw err;
    }
  }

  /**
   * session/resume с cwd из лога сессии (папка проекта у Claude Code зависит от регистра),
   * затем — настройки, которые были у сессии. Claude Code при возобновлении берёт модель
   * из settings.json (в логе появляется `/model opus`), а усилие не помнит вовсе.
   * wanted — снимок живой сессии (перезапуск); иначе — память демона и лог (wantedConfig).
   */
  private async resume(entry: Entry, wanted?: ReadonlyArray<readonly [string, string]>): Promise<void> {
    const { sessionId, agent, cwd } = entry.live;
    const ctx = await this.process(agent).agent();
    const mcp = this.hooks.mcpServers({ conductor: this.hooks.isConductor(sessionId), sessionId });
    mcp.bind(sessionId);
    const gate = (await this.gate?.(agent, cwd)) ?? {};
    const res = await ctx.request("session/resume", {
      sessionId,
      cwd,
      mcpServers: mcp.servers,
      _meta: mergeMeta(mcp.meta, gate.meta),
    });
    entry.live.mcpBlocked = gate.mcpBlocked?.length ? gate.mcpBlocked : undefined;
    entry.live.config = normalizeConfig(res.configOptions);
    // Модель первой: её смена может сбросить усилие и режим под возможности модели.
    const modelId = entry.live.config.find(isModelOption)?.id;
    const list = [...(wanted ?? (await this.wantedConfig(entry)))];
    list.sort((a, b) => Number(b[0] === modelId) - Number(a[0] === modelId));
    for (const [configId, value] of list) {
      const now = entry.live.config.find((c) => c.id === configId);
      if (!now || now.currentValue === value || !now.options.some((o) => o.value === value)) continue;
      await this.setConfig(sessionId, configId, value).catch((err: unknown) => {
        console.warn(`[resume] ${sessionId} ${configId}=${value}: ${errorMessage(err)}`);
      });
    }
  }

  /**
   * Какие настройки вернуть возобновлённой сессии. Источник — последний выбор в Bram
   * (память демона: модель, режим, усилие, в том числе `/model` в чате — адаптер сообщает
   * о нём config_option_update). Модель сверяется с логом: если после выбора в логе есть
   * ответ другой модели (сессию продолжали вне Bram), побеждает лог — он свежее.
   * Без записи в памяти модель берётся из лога, как при `claude --resume` в терминале.
   */
  private async wantedConfig(entry: Entry): Promise<Array<[string, string]>> {
    const { sessionId, projectId, agent } = entry.live;
    const remembered = this.memory.get(sessionId);
    const wanted = new Map(Object.entries(remembered?.values ?? {}));
    const modelOption = entry.live.config.find(isModelOption);
    if (!modelOption) return [...wanted];
    const last = await this.registry
      .source(agent)
      ?.lastModel?.(projectId, sessionId)
      .catch(() => undefined);
    if (!last) return [...wanted];
    const chosen = modelOption.options.find((o) => o.value === wanted.get(modelOption.id));
    const logIsNewer = !remembered || Date.parse(last.at) > Date.parse(remembered.at);
    if (chosen && (!logIsNewer || optionRunsModel(chosen, last.model))) return [...wanted];
    // Лог свежее выбора (или выбора нет): модель как в логе. Текущая уже та же — не трогаем.
    const current = modelOption.options.find((o) => o.value === modelOption.currentValue);
    const fromLog = current && optionRunsModel(current, last.model) ? undefined : optionForModel(modelOption, last.model);
    if (fromLog) wanted.set(modelOption.id, fromLog);
    else wanted.delete(modelOption.id);
    return [...wanted];
  }

  /**
   * Новые настройки сессии. Изменения запоминаются как выбор для этой сессии — кроме
   * возобновления (status starting): тогда это настройки агента по умолчанию или наше
   * же восстановление.
   */
  private adoptConfig(entry: Entry, config: ConfigOption[]): void {
    const before = new Map(entry.live.config.map((c) => [c.id, c.currentValue]));
    entry.live.config = config;
    if (entry.live.status === "starting") return;
    const changed: Record<string, string> = {};
    for (const c of config) if (before.get(c.id) !== c.currentValue) changed[c.id] = c.currentValue;
    if (!Object.keys(changed).length) return;
    this.memory.record(entry.live.sessionId, changed);
    if (entry.inflight > 0) entry.restamp = true;
  }

  private runPrompt(entry: Entry, prompt: acp.ContentBlock[], origin: InputOrigin): void {
    if (entry.inflight === 0) {
      // Новый ход: новый глагол (как у Claude Code — один на ход).
      const verbs = entry.verbs ?? [];
      entry.verb = verbs[Math.floor(Math.random() * verbs.length)];
    }
    entry.inflight++;
    entry.lastInputFrom = origin;
    entry.live.error = undefined;
    entry.live.stopReason = undefined;
    // Подсказка предсказывала это сообщение — она потрачена (адаптер тоже её сотрёт).
    const hadSuggestion = entry.live.suggestion !== undefined;
    entry.live.suggestion = undefined;
    if (entry.live.status === "running" && hadSuggestion) this.changed(entry);
    this.setStatus(entry, "running");
    void this.refreshTask(entry);
    void this.process(entry.live.agent)
      .agent()
      .then((ctx) =>
        ctx.request("session/prompt", { sessionId: entry.live.sessionId, prompt }),
      )
      .then((res) => {
        entry.live.stopReason = res.stopReason;
      })
      .catch((err: unknown) => {
        entry.live.error = errorMessage(err);
      })
      .finally(() => {
        entry.inflight = Math.max(0, entry.inflight - 1);
        entry.turnsDone++;
        if (entry.inflight === 0) {
          entry.compacting = undefined;
          // Ответы этого хода могли прийти от прежней модели: выбор свежее их.
          if (entry.restamp) {
            entry.restamp = false;
            this.memory.touch(entry.live.sessionId);
          }
          // Ход закончился сам — следующее сообщение очереди. После ошибки или Стопа
          // очередь ждёт человека. Статус при этом остаётся running: «Входящие» не
          // получают «готово» за каждый промежуточный ход.
          if (!entry.live.error && entry.live.stopReason !== "cancelled" && this.drain(entry)) return;
          // Статус меняем всегда через changed: stopReason мог обновиться и без смены статуса.
          entry.live.status = entry.live.error ? "error" : "idle";
          this.changed(entry);
        }
      });
  }

  private onUpdate(n: acp.SessionNotification): void {
    const entry = this.sessions.get(n.sessionId);
    if (!entry) return;
    const update = n.update;
    if (update.sessionUpdate === "config_option_update") {
      this.adoptConfig(entry, normalizeConfig(update.configOptions));
      this.changed(entry);
    } else if (update.sessionUpdate === "usage_update") {
      const prev = entry.live.context;
      if (prev?.used === update.used && prev.size === update.size) return;
      entry.live.context = { used: update.used, size: update.size };
      this.changed(entry);
    } else if (update.sessionUpdate === "session_info_update") {
      // Подсказка следующего сообщения: `_meta.promptSuggestions = { suggestions: [{ text }] }`,
      // пустой список — стереть. Адаптер шлёт её только с нашим патчем (patches/).
      const raw = (update._meta as Record<string, unknown> | null | undefined)?.promptSuggestions;
      if (!raw || typeof raw !== "object") return;
      const list = (raw as { suggestions?: unknown }).suggestions;
      const text = Array.isArray(list)
        ? list
            .map((s) => (s && typeof s === "object" ? (s as { text?: unknown }).text : undefined))
            .find((t): t is string => typeof t === "string" && t.trim() !== "")
        : undefined;
      if (text === entry.live.suggestion) return;
      entry.live.suggestion = text;
      this.changed(entry);
    } else if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
      // Сжатие контекста адаптер показывает вызовом инструмента с _meta.claudeCode.toolName = "compact".
      const meta = (update._meta as { claudeCode?: { toolName?: unknown } } | null | undefined)?.claudeCode;
      if (update.sessionUpdate === "tool_call" && meta?.toolName === "compact" && update.status === "in_progress") {
        entry.compacting = update.toolCallId;
        this.changed(entry);
      } else if (entry.compacting === update.toolCallId && (update.status === "completed" || update.status === "failed")) {
        entry.compacting = undefined;
        this.changed(entry);
      }
    } else if (update.sessionUpdate === "current_mode_update") {
      const mode = entry.live.config.find((c) => c.category === "mode" || c.id === "mode");
      if (mode) {
        this.adoptConfig(
          entry,
          entry.live.config.map((c) => (c === mode ? { ...c, currentValue: update.currentModeId } : c)),
        );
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
      this.emit({ type: "live-removed", sessionId, reason });
    }
    console.warn(`[${agent}] ${reason}`);
  }

  private setStatus(entry: Entry, status: LiveStatus): void {
    if (entry.live.status === status) return;
    entry.live.status = status;
    this.changed(entry);
  }

  private changed(entry: Entry): void {
    entry.live.activity = entry.inflight > 0 ? activityOf(entry) : undefined;
    entry.live.queue = entry.queue.length
      ? entry.queue.map((q) => ({ id: q.id, text: q.text, images: q.images.length }))
      : undefined;
    this.emit({ type: "live-changed", session: entry.live });
  }

  /** Глаголы спиннера из настроек агента; ошибка чтения — глаголы по умолчанию источника. */
  private async loadVerbs(entry: Entry): Promise<void> {
    const source = this.registry.source(entry.live.agent);
    entry.verbs = (await source?.spinnerVerbs?.(entry.live.cwd).catch(() => undefined)) ?? entry.verbs;
  }

  private async refreshTask(entry: Entry): Promise<void> {
    const source = this.registry.source(entry.live.agent);
    if (!source?.activeTask) return;
    const seq = ++entry.taskSeq;
    const task = await source.activeTask(entry.live.projectId, entry.live.sessionId).catch(() => undefined);
    if (seq !== entry.taskSeq || task === entry.task) return;
    entry.task = task;
    if (entry.inflight > 0) this.changed(entry);
  }
}

/** Порядок как у спиннера Claude Code: системная подпись → текущая задача → глагол хода. */
function activityOf(entry: Entry): string {
  if (entry.compacting) return "Compacting…";
  if (entry.task) return entry.task;
  return `${entry.verb ?? FALLBACK_VERB}…`;
}

/** Слить два `_meta`: вложенные объекты — рекурсивно, остальное — из b. */
function mergeMeta(
  a: Record<string, unknown> | undefined,
  b: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!a || !b) return a ?? b;
  const out: Record<string, unknown> = { ...a };
  for (const [k, v] of Object.entries(b)) {
    const prev = out[k];
    out[k] = isPlainObject(prev) && isPlainObject(v) ? mergeMeta(prev, v) : v;
  }
  return out;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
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

function isModelOption(c: ConfigOption): boolean {
  return c.category === "model" || c.id === "model";
}

function words(s: string): string[] {
  return s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/** Слова, которыми лог называет модель: «claude-haiku-4-5-20251001» → ["haiku"]. */
function modelWords(model: string): string[] {
  return words(model).filter((w) => /[a-z]/.test(w) && w !== "claude" && w !== "latest");
}

/** Вариант модели запускает модель из лога: в его значении, имени или описании все её слова. */
function optionRunsModel(option: ConfigOption["options"][number], model: string): boolean {
  const wanted = modelWords(model);
  const have = new Set(words(`${option.value} ${option.name} ${option.description ?? ""}`));
  return wanted.length > 0 && wanted.every((w) => have.has(w));
}

/**
 * Вариант модели для модели из лога. Сначала по значению («haiku», «opus[1m]»; самое
 * короткое — без пометки контекста), потом по имени и описанию.
 */
function optionForModel(modelOption: ConfigOption, model: string): string | undefined {
  const wanted = modelWords(model);
  if (!wanted.length) return undefined;
  const byValue = modelOption.options
    .filter((o) => o.value === model || wanted.every((w) => words(o.value).includes(w)))
    .sort((a, b) => a.value.length - b.value.length);
  return (byValue[0] ?? modelOption.options.find((o) => optionRunsModel(o, model)))?.value;
}

function truncate(s: string): string {
  return s.length > MAX_PERMISSION_INPUT ? `${s.slice(0, MAX_PERMISSION_INPUT)}\n…` : s;
}

function errorMessage(err: unknown): string {
  if (err && typeof err === "object" && "message" in err) return String((err as { message: unknown }).message);
  return String(err);
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** Текст и картинки → блоки ACP-промпта. Картинки идут перед текстом, как в Claude Code. */
function buildPrompt(text: string | undefined, images: PromptImage[] | undefined, emptyError: string): acp.ContentBlock[] {
  const list = images ?? [];
  if (!Array.isArray(list)) throw new HttpError(400, "images должен быть массивом");
  if (list.length > MAX_PROMPT_IMAGES) throw new HttpError(400, `Не больше ${MAX_PROMPT_IMAGES} картинок в сообщении`);
  const blocks: acp.ContentBlock[] = list.map((img, i) => {
    if (!img || typeof img.data !== "string" || !(PROMPT_IMAGE_TYPES as readonly string[]).includes(img.mimeType)) {
      throw new HttpError(400, `Картинка ${i + 1}: поддерживаются PNG, JPEG, GIF и WebP`);
    }
    if (img.data.length > MAX_PROMPT_IMAGE_BASE64) {
      const mb = (MAX_PROMPT_IMAGE_BASE64 / 1024 / 1024).toFixed(0);
      throw new HttpError(413, `Картинка ${i + 1} слишком большая: предел ${mb} МБ в base64`);
    }
    if (!img.data || !BASE64.test(img.data)) throw new HttpError(400, `Картинка ${i + 1}: некорректный base64`);
    return { type: "image", data: img.data, mimeType: img.mimeType };
  });
  if (typeof text === "string" && text.trim()) blocks.push({ type: "text", text });
  if (!blocks.length) throw new HttpError(400, emptyError);
  return blocks;
}
