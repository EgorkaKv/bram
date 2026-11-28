import type { AgentTaskStatus, SessionItem, SessionUsage } from "@bram/protocol";

type ToolItem = Extract<SessionItem, { kind: "tool" }>;
type SystemItem = Extract<SessionItem, { kind: "system" }>;
type MessageItem = Extract<SessionItem, { kind: "user" | "assistant" }>;

/** Записи цепочки сообщений: их uuid годится как точка форка. */
const CHAIN_TYPES = new Set(["user", "assistant", "system", "attachment"]);

const MAX_INPUT = 4_000;
const MAX_OUTPUT = 8_000;
const MAX_SUMMARY = 200;
const MAX_SUMMARY_DETAILS = 40_000;
const MAX_HOOK_ERROR = 200;

/**
 * Субагент или фоновая shell-команда, как их видно из лога сессии: вызов
 * инструмента, его результат и `<task-notification>` о завершении.
 */
export interface TaskTrack {
  kind: "agent" | "shell";
  toolUseId: string;
  /** agentId субагента / id фоновой задачи; появляется с результатом вызова. */
  taskId?: string;
  title: string;
  agentType?: string;
  model?: string;
  background?: boolean;
  status: AgentTaskStatus;
  startedAt?: string;
  endedAt?: string;
  durationMs?: number;
  tokens?: number;
  toolUses?: number;
  /** Файл вывода фоновой задачи (для shell — сам вывод команды). */
  outputFile?: string;
}

const TASK_TOOLS = new Set(["Agent", "Task"]);

/** Пункт списка задач агента (TodoWrite или TaskCreate/TaskUpdate): из него подпись спиннера. */
interface TodoEntry {
  subject: string;
  activeForm?: string;
  status?: string;
}

/**
 * Инкрементальный парсер JSONL-лога сессии Claude Code.
 * Строки скармливаются по мере дописывания файла; состояние копится.
 * Формат лога не документирован официально: всё неизвестное молча пропускаем.
 */
export class ClaudeSessionParser {
  readonly items: SessionItem[] = [];
  aiTitle?: string;
  customTitle?: string;
  lastPrompt?: string;
  firstPrompt?: string;

  private readonly tools = new Map<string, ToolItem>();
  /** Субагенты и фоновые задачи по id вызова инструмента. */
  private readonly taskTracks = new Map<string, TaskTrack>();
  private readonly taskByTaskId = new Map<string, TaskTrack>();
  /** Вызовы Bash без результата: команда станет фоновой задачей, если её отправят в фон. */
  private readonly pendingBash = new Map<string, { command: string; ts?: string }>();
  private seq = 0;
  /** Последний список TodoWrite (инструмент каждый раз присылает его целиком). */
  private todos: TodoEntry[] = [];
  /** Задачи TaskCreate/TaskUpdate по id в порядке создания. */
  private readonly todoTasks = new Map<string, TodoEntry>();
  /** TaskCreate без результата: id задачи придёт в результате вызова. */
  private readonly pendingTaskCreate = new Map<string, TodoEntry>();
  /** Последний ответ основной цепочки: заполненность контекста. */
  private lastUsage?: { tokens: number; at?: string; model?: string };
  /** TTL кеша по последней записи в кеш (ephemeral_1h / ephemeral_5m). */
  private cacheTtlSec?: number;
  /** Окно контекста по выводу `/context`, по моделям. */
  private readonly reportedWindows = new Map<string, number>();
  /**
   * Последняя граница сжатия, пока за ней идут записи той же пачки: сводка,
   * вызов `/compact` и его вывод (в логе они пишутся после границы).
   */
  private compact?: { item: SystemItem; command?: boolean };
  /** Имя локальной команды, чей вывод ещё не пришёл. */
  private lastCommand?: string;
  /** uuid последней записи основной цепочки: конец текущего хода (точка форка). */
  private lastUuid?: string;
  /** Ответы текущего хода: им ставится forkAt = конец хода. */
  private turnReplies: MessageItem[] = [];
  /** Вызовы инструментов текущего хода без результата: форкать посреди них нельзя. */
  private readonly turnTools = new Set<string>();
  /** Был ли уже ход (реплика человека) в основной цепочке. */
  private hadTurn = false;

  /**
   * sidechain: разбирать записи с isSidechain — так пишутся логи субагентов
   * (`<session>/subagents/agent-<id>.jsonl`); в логе основной сессии их пропускаем.
   */
  constructor(private readonly opts: { sidechain?: boolean } = {}) {}

  /** Субагенты и фоновые задачи в порядке запуска. */
  get tasks(): TaskTrack[] {
    return [...this.taskTracks.values()];
  }

  /**
   * Чем агент занят по его списку задач: activeForm (или заголовок) первой задачи
   * in_progress — так выбирает подпись спиннер Claude Code.
   */
  get activeTask(): string | undefined {
    const current = [...this.todos, ...this.todoTasks.values()].find((t) => t.status === "in_progress");
    return current ? (current.activeForm ?? current.subject) : undefined;
  }

  get title(): string | undefined {
    return this.customTitle ?? this.aiTitle;
  }

  get usage(): SessionUsage | undefined {
    const u = this.lastUsage;
    if (!u) return undefined;
    return {
      contextTokens: u.tokens,
      contextWindow: (u.model && this.reportedWindows.get(u.model)) || defaultContextWindow(u.model),
      model: u.model,
      lastResponseAt: u.at,
      cacheTtlSec: this.cacheTtlSec,
    };
  }

  feed(line: string): void {
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line);
    } catch {
      return;
    }
    this.handle(entry);
    if (!this.opts.sidechain && !entry.isSidechain && CHAIN_TYPES.has(str(entry.type) ?? "")) {
      this.lastUuid = str(entry.uuid) ?? this.lastUuid;
    }
  }

  /**
   * Точки форка у ответов текущего (последнего) хода: uuid последней записи хода,
   * если в нём нет вызова без результата. Ход ещё может дописываться, поэтому
   * зовётся перед каждой отдачей ленты; прошлые ходы закрываются в startTurn.
   */
  syncForkPoints(): void {
    const at = this.turnTools.size ? undefined : this.lastUuid;
    for (const item of this.turnReplies) {
      if (at) item.forkAt = at;
      else delete item.forkAt;
    }
  }

  /**
   * Новая реплика человека: закрыть прошлый ход и начать новый. true — до реплики есть
   * законченный ход, и форк перед ней имеет смысл.
   */
  private startTurn(): boolean {
    this.syncForkPoints();
    const clean = this.hadTurn && this.turnTools.size === 0;
    this.hadTurn = true;
    this.turnReplies = [];
    this.turnTools.clear();
    return clean;
  }

  private handle(entry: Record<string, unknown>): void {
    switch (entry.type) {
      case "ai-title":
        this.aiTitle = str(entry.aiTitle) ?? this.aiTitle;
        return;
      case "custom-title":
        this.customTitle = str(entry.customTitle) ?? this.customTitle;
        return;
      case "last-prompt":
        this.lastPrompt = str(entry.lastPrompt) ?? this.lastPrompt;
        return;
      case "user":
        return this.onUser(entry);
      case "queue-operation":
        // Уведомление о фоновой задаче, пришедшее посреди хода, бывает только здесь.
        if (entry.operation === "enqueue") this.onTaskNotifications(str(entry.content), str(entry.timestamp));
        return;
      case "attachment": {
        const a = entry.attachment as Record<string, unknown> | undefined;
        if (a?.type === "queued_command") this.onTaskNotifications(str(a.prompt), str(entry.timestamp));
        return;
      }
      case "assistant":
        return this.onAssistant(entry);
      case "system":
        if (entry.subtype === "compact_boundary") {
          const item: SystemItem = {
            kind: "system",
            id: this.id(entry),
            ts: str(entry.timestamp),
            text: compactText(entry.compactMetadata),
          };
          this.push(item);
          this.compact = { item };
        } else if (entry.subtype === "local_command" && !this.skipSide(entry)) {
          this.onLocalCommand(entry, str(entry.content) ?? "", true);
        }
        return;
    }
  }

  /**
   * Локальные слэш-команды (`/context`, `/model`, `/compact`…): Claude Code пишет
   * в лог вызов в `<command-name>` и вывод в `<local-command-stdout|stderr>` —
   * отдельной записью `system/local_command` (или, в старых версиях, `user`).
   * Новые версии пишут вызов в `system/local_command` без тегов, текстом как он
   * набран («/btw what is 2+2?», у записи есть `submitUuid`); вывод — всегда в тегах.
   * Возвращает false, если в тексте нет таких маркеров.
   */
  private onLocalCommand(entry: Record<string, unknown>, raw: string, system = false): boolean {
    const ts = str(entry.timestamp);
    const plain = system ? plainCommand(raw) : undefined;
    const name = plain?.name ?? tagText(raw, "command-name")?.trim();
    if (name) {
      const args = plain ? plain.args : tagText(raw, "command-args")?.trim();
      const item: SessionItem = { kind: "user", id: this.id(entry), ts, text: args ? `${name} ${args}` : name };
      if (!this.opts.sidechain) this.startTurn();
      const c = this.compact;
      if (name === "/compact" && c && !c.command) {
        // Claude Code пишет вызов /compact в лог уже после границы сжатия и сводки
        // (время у записи — момент отправки): ставим его перед строкой «Контекст сжат».
        c.command = true;
        const at = this.items.lastIndexOf(c.item);
        this.items.splice(at === -1 ? this.items.length : at, 0, item);
      } else {
        this.push(item);
      }
      this.lastCommand = name;
      return true;
    }
    const stdout = tagText(raw, "local-command-stdout");
    const stderr = tagText(raw, "local-command-stderr");
    if (stdout === undefined && stderr === undefined) return false;
    let out = stripHookReports(stripAnsi([stdout, stderr].filter(Boolean).join("\n"))).trim();
    if (this.lastCommand === "/compact" || entry.repeatsCompactSummary) {
      // «Compacted» дублирует строку «Контекст сжат» от границы сжатия.
      out = out.replace(/^Compacted\b/, "").trim();
    }
    this.lastCommand = undefined;
    this.noteContextReport(out);
    if (out) {
      // Многострочный вывод (таблица /context) — markdown как ответ агента,
      // короткий («Compaction canceled.») — служебной строкой.
      const item: SessionItem = { kind: out.includes("\n") ? "assistant" : "system", id: this.id(entry), ts, text: out };
      if (item.kind === "assistant" && !this.opts.sidechain) this.turnReplies.push(item);
      this.push(item);
    }
    return true;
  }

  private onUser(entry: Record<string, unknown>): void {
    if (this.skipSide(entry) || entry.isMeta) return;
    const ts = str(entry.timestamp);
    const content = (entry.message as { content?: unknown } | undefined)?.content;
    if (typeof content === "string" && this.onLocalCommand(entry, content)) return;
    if (typeof content === "string" && content.trimStart().startsWith("<task-notification>")) {
      // Claude Code сам будит сессию уведомлением о фоновой задаче: это не реплика человека.
      const notes = this.onTaskNotifications(content, ts);
      const text = notes.map((n) => n.summary ?? `Фоновая задача ${n.taskId}: ${n.status}`).join("\n");
      if (text) this.push({ kind: "system", id: this.id(entry), ts, text: unescapeXml(text) });
      return;
    }
    const texts: string[] = [];

    if (typeof content === "string") {
      texts.push(content);
    } else if (Array.isArray(content)) {
      for (const block of content as Record<string, unknown>[]) {
        if (block.type === "text") texts.push(str(block.text) ?? "");
        else if (block.type === "image") texts.push("[изображение]");
        else if (block.type === "tool_result") this.onToolResult(block, entry.toolUseResult, ts);
      }
    }

    const text = cleanUserText(texts.join("\n"));
    if (!text) return;
    if (entry.isCompactSummary) {
      // Сводка — то, что модель видит вместо сжатой истории; человек её не писал.
      // Прячем под раскрываемую строку «Контекст сжат».
      const details = truncate(compactSummaryText(text), MAX_SUMMARY_DETAILS);
      const c = this.compact;
      if (c && c.item.details === undefined) c.item.details = details;
      else this.push({ kind: "system", id: this.id(entry), ts, text: "Сводка контекста после сжатия", details });
      return;
    }
    this.firstPrompt ??= text;
    const item: MessageItem = { kind: "user", id: this.id(entry), ts, text };
    if (!this.opts.sidechain) {
      // «Форк до этого сообщения»: форк кончается записью перед ним. Первое сообщение
      // (перед ним только служебные записи) и сообщение после хода, оборванного на
      // вызове, не форкаются.
      const clean = this.startTurn();
      const parent = str(entry.parentUuid);
      if (clean && parent) item.forkAt = parent;
    }
    this.push(item);
  }

  /** Вывод `/context`: «**Model:** claude-opus-5-5 … **Tokens:** 29.7k / 1m (3%)». */
  private noteContextReport(out: string): void {
    const model = /\**Model:\**\s*(\S+)/.exec(out)?.[1];
    const m = /\**Tokens:\**\s*[\d.]+[km]?\s*\/\s*([\d.]+)\s*([km]?)\b/i.exec(out);
    if (!model || !m) return;
    const unit = m[2]!.toLowerCase();
    const size = Math.round(Number(m[1]) * (unit === "m" ? 1e6 : unit === "k" ? 1e3 : 1));
    if (size > 0) this.reportedWindows.set(model, size);
  }

  /**
   * usage ответа API: контекст = input + cache_read + cache_creation. TTL кеша —
   * по cache_creation.ephemeral_1h/5m_input_tokens последней записи в кеш: ответ
   * целиком из кеша обнуляет обе цифры, но TTL уже записанного кеша не меняет.
   */
  private onUsage(message: Record<string, unknown>, ts: string | undefined): void {
    const model = str(message.model);
    const u = message.usage as Record<string, unknown> | undefined;
    if (!u || model === "<synthetic>") return;
    const tokens = num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens);
    if (tokens > 0) this.lastUsage = { tokens, at: ts, model };
    const cc = u.cache_creation as Record<string, unknown> | undefined;
    if (num(cc?.ephemeral_1h_input_tokens) > 0) this.cacheTtlSec = 3600;
    else if (num(cc?.ephemeral_5m_input_tokens) > 0) this.cacheTtlSec = 300;
  }

  private onAssistant(entry: Record<string, unknown>): void {
    if (this.skipSide(entry)) return;
    const ts = str(entry.timestamp);
    const message = entry.message as Record<string, unknown> | undefined;
    if (message) this.onUsage(message, ts);
    const content = message?.content;
    if (!Array.isArray(content)) return;

    for (const block of content as Record<string, unknown>[]) {
      if (block.type === "text") {
        const text = (str(block.text) ?? "").trim();
        if (text) {
          const item: MessageItem = { kind: "assistant", id: this.id(entry), ts, text };
          if (!this.opts.sidechain) this.turnReplies.push(item);
          this.push(item);
        }
      } else if (block.type === "tool_use") {
        const input = (block.input ?? {}) as Record<string, unknown>;
        const handback = block.name === "SubagentHandback" ? str(input.message)?.trim() : undefined;
        if (handback) {
          // Итоговый отчёт субагента родителю: показываем как ответ, а не как вызов инструмента.
          this.push({ kind: "assistant", id: str(block.id) ?? this.id(entry), ts, text: handback });
          continue;
        }
        const item: ToolItem = {
          kind: "tool",
          id: str(block.id) ?? this.id(entry),
          ts,
          name: str(block.name) ?? "tool",
          summary: summarizeInput(input),
          input: truncate(JSON.stringify(input, null, 2), MAX_INPUT),
        };
        this.tools.set(item.id, item);
        this.turnTools.add(item.id);
        this.push(item);
        this.onTaskToolUse(item.id, item.name, input, ts);
      }
    }
  }

  private onToolResult(block: Record<string, unknown>, result: unknown, ts: string | undefined): void {
    this.onTaskToolResult(block, result, ts);
    this.turnTools.delete(str(block.tool_use_id) ?? "");
    const tool = this.tools.get(str(block.tool_use_id) ?? "");
    if (!tool) return;
    tool.output = truncate(resultText(block.content), MAX_OUTPUT);
    if (block.is_error) tool.isError = true;
    // Результат пришёл: ссылка на вызов больше не нужна.
    this.tools.delete(tool.id);
  }

  private skipSide(entry: Record<string, unknown>): boolean {
    return !!entry.isSidechain && !this.opts.sidechain;
  }

  private onTaskToolUse(id: string, name: string, input: Record<string, unknown>, ts: string | undefined): void {
    if (TASK_TOOLS.has(name)) {
      this.taskTracks.set(id, {
        kind: "agent",
        toolUseId: id,
        title: str(input.description) ?? (str(input.prompt) ?? "Субагент").slice(0, MAX_SUMMARY),
        agentType: str(input.subagent_type),
        model: str(input.model),
        background: input.run_in_background === true || undefined,
        status: "running",
        startedAt: ts,
      });
    } else if (name === "Bash") {
      const command = str(input.command);
      if (command) this.pendingBash.set(id, { command, ts });
    } else if (name === "TodoWrite" && Array.isArray(input.todos)) {
      this.todos = (input.todos as Record<string, unknown>[]).map((t) => ({
        subject: str(t.content) ?? "",
        activeForm: str(t.activeForm) || undefined,
        status: str(t.status),
      }));
    } else if (name === "TaskCreate") {
      this.pendingTaskCreate.set(id, {
        subject: str(input.subject) ?? "",
        activeForm: str(input.activeForm) || undefined,
        status: "pending",
      });
    } else if (name === "TaskUpdate") {
      const taskId = str(input.taskId) ?? "";
      const task = this.todoTasks.get(taskId);
      if (!task) return;
      if (input.status === "deleted") this.todoTasks.delete(taskId);
      task.status = str(input.status) ?? task.status;
      task.subject = str(input.subject) ?? task.subject;
      task.activeForm = str(input.activeForm) || task.activeForm;
    }
  }

  /**
   * Результат вызова: у субагента — agentId и (если ждали) итог; у Bash —
   * backgroundTaskId, если команду отправили в фон (сразу или по таймауту);
   * у TaskStop — какую задачу остановили.
   */
  private onTaskToolResult(block: Record<string, unknown>, result: unknown, ts: string | undefined): void {
    const id = str(block.tool_use_id) ?? "";
    const r = (result && typeof result === "object" ? result : {}) as Record<string, unknown>;
    const created = this.pendingTaskCreate.get(id);
    if (created) {
      this.pendingTaskCreate.delete(id);
      // id задачи — в toolUseResult.task.id; Claude Code нумерует задачи по порядку.
      const taskId = str((r.task as Record<string, unknown> | undefined)?.id) ?? String(this.todoTasks.size + 1);
      if (!block.is_error) this.todoTasks.set(taskId, created);
      return;
    }
    const track = this.taskTracks.get(id);
    if (track) {
      const agentId = str(r.agentId);
      if (agentId) {
        track.taskId = agentId;
        this.taskByTaskId.set(agentId, track);
      }
      if (r.isAsync === true || r.status === "async_launched") {
        track.background = true;
        track.outputFile ??= str(r.outputFile);
      } else if (track.status === "running") {
        // Синхронный вызов: результат и есть конец работы субагента.
        track.status = block.is_error ? "error" : "done";
        track.endedAt = ts;
        if (num(r.totalDurationMs)) track.durationMs = num(r.totalDurationMs);
        if (num(r.totalTokens)) track.tokens = num(r.totalTokens);
        if (num(r.totalToolUseCount)) track.toolUses = num(r.totalToolUseCount);
      }
      return;
    }
    const bash = this.pendingBash.get(id);
    if (bash) {
      this.pendingBash.delete(id);
      const taskId = str(r.backgroundTaskId);
      if (!taskId) return;
      const shell: TaskTrack = {
        kind: "shell",
        toolUseId: id,
        taskId,
        title: bash.command,
        background: true,
        status: "running",
        startedAt: bash.ts,
        outputFile: /Output is being written to: (.+?\.output)/.exec(resultText(block.content))?.[1],
      };
      this.taskTracks.set(id, shell);
      this.taskByTaskId.set(taskId, shell);
      return;
    }
    const stopped = this.taskByTaskId.get(str(r.task_id) ?? "");
    if (stopped && stopped.status === "running" && !block.is_error) {
      stopped.status = "stopped";
      stopped.endedAt = ts;
    }
  }

  /** `<task-notification>`: фоновая задача завершилась (или упала, или её убили). */
  private onTaskNotifications(text: string | undefined, ts: string | undefined): TaskNotification[] {
    if (!text?.includes("<task-notification>")) return [];
    const notes = taskNotificationsOf(text);
    for (const n of notes) {
      const track = this.taskTracks.get(n.toolUseId ?? "") ?? this.taskByTaskId.get(n.taskId);
      if (!track) continue;
      if (!track.taskId) {
        track.taskId = n.taskId;
        this.taskByTaskId.set(n.taskId, track);
      }
      track.status = notificationStatus(n.status);
      // Одна и та же задача может уведомить несколько раз (субагента продолжили).
      track.endedAt = ts ?? track.endedAt;
      track.durationMs = n.durationMs ?? track.durationMs;
      track.tokens = n.tokens ?? track.tokens;
      track.toolUses = n.toolUses ?? track.toolUses;
      track.outputFile ??= n.outputFile;
    }
    return notes;
  }

  private push(item: SessionItem): void {
    this.items.push(item);
    // Любой новый элемент ленты закрывает пачку записей /compact и вызов локальной команды.
    this.compact = undefined;
    this.lastCommand = undefined;
  }

  private id(entry: Record<string, unknown>): string {
    return `${str(entry.uuid) ?? "x"}:${this.seq++}`;
  }
}

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/**
 * Окно контекста, если `/context` в сессии не вызывали. В Claude Code у Opus и
 * Sonnet 5.x — 1M (проверено по выводу `/context` для claude-opus-5-5; это же
 * значение по умолчанию у ACP-адаптера). Для остальных моделей не угадываем.
 */
function defaultContextWindow(model: string | undefined): number | undefined {
  return model && /^claude-(opus|sonnet)-([5-9]|\d{2})/.test(model) ? 1_000_000 : undefined;
}

interface TaskNotification {
  taskId: string;
  status: string;
  toolUseId?: string;
  summary?: string;
  outputFile?: string;
  tokens?: number;
  toolUses?: number;
  durationMs?: number;
}

/**
 * Все `<task-notification>` в тексте. Тело `<result>` — контекст для модели
 * (в нём может быть процитирован чужой тег), поэтому поля ищем до него.
 * Уведомление без `<status>` — промежуточное (задача ещё идёт): пропускаем.
 */
function taskNotificationsOf(text: string): TaskNotification[] {
  const out: TaskNotification[] = [];
  const open = "<task-notification>";
  const close = "</task-notification>";
  let start = text.indexOf(open);
  while (start !== -1) {
    const end = text.indexOf(close, start + open.length);
    if (end === -1) break;
    const whole = text.slice(start + open.length, end);
    const body = whole.split("<result>", 1)[0]!;
    // <usage> идёт после <result>: ищем его за последним </result>.
    const usage = whole.slice(whole.lastIndexOf("</result>") + 1);
    const field = (tag: string) => tagText(body, tag)?.trim() || undefined;
    const count = (tag: string) => {
      const v = Number(tagText(usage, tag)?.trim());
      return Number.isFinite(v) && v > 0 ? v : undefined;
    };
    const taskId = field("task-id");
    const status = field("status");
    if (taskId && status) {
      out.push({
        taskId,
        status,
        toolUseId: field("tool-use-id"),
        summary: field("summary"),
        outputFile: field("output-file"),
        tokens: count("subagent_tokens") ?? count("total_tokens"),
        toolUses: count("tool_uses"),
        durationMs: count("duration_ms"),
      });
    }
    start = text.indexOf(open, end + close.length);
  }
  return out;
}

function notificationStatus(status: string): AgentTaskStatus {
  if (status === "completed") return "done";
  if (status === "failed") return "error";
  if (status === "killed" || status === "stopped" || status === "cancelled") return "stopped";
  return "unknown";
}

function unescapeXml(s: string): string {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
}

function tagText(text: string, tag: string): string | undefined {
  const open = `<${tag}>`;
  const start = text.indexOf(open);
  if (start === -1) return undefined;
  const end = text.indexOf(`</${tag}>`, start + open.length);
  return end === -1 ? undefined : text.slice(start + open.length, end);
}

/**
 * Строка «Контекст сжат» по compactMetadata границы:
 * `{ trigger: "manual" | "auto", preTokens, postTokens? }`.
 */
function compactText(meta: unknown): string {
  const m = (meta && typeof meta === "object" ? meta : {}) as Record<string, unknown>;
  const how = m.trigger === "manual" ? " вручную" : m.trigger === "auto" ? " автоматически" : "";
  const pre = num(m.preTokens);
  const post = num(m.postTokens);
  const size = pre ? (post ? `: ${tokens(pre)} → ${tokens(post)} токенов` : `: было ${tokens(pre)} токенов`) : "";
  return `Контекст сжат${how}${size}`;
}

function tokens(n: number): string {
  if (n < 1000) return String(n);
  return n < 10_000 ? `${(n / 1000).toFixed(1)}k` : `${Math.round(n / 1000)}k`;
}

/**
 * Сводка после сжатия без обвязки для модели: вступление «This session is being
 * continued…» до `Summary:` и хвостовые инструкции (где лежит лог, «продолжай»).
 */
function compactSummaryText(text: string): string {
  let s = text;
  const start = /^Summary:\s*$/m.exec(s);
  if (start) s = s.slice(start.index + start[0].length);
  for (const tail of ["\nIf you need specific details from before compaction", "\nContinue the conversation from where"]) {
    const at = s.indexOf(tail);
    if (at !== -1) s = s.slice(0, at);
  }
  return s.trim() || text;
}

/**
 * Отчёты хуков в выводе локальных команд: «PostCompact [команда] completed
 * successfully: {}» убираем, прочие («… failed …») сокращаем до имени хука и сути.
 * Отчёт может стоять в середине строки («Compacted PostCompact […] …»).
 */
function stripHookReports(out: string): string {
  return out.replace(/([A-Z][A-Za-z]*(?::[\w-]+)?) \[[^\]\n]*\] ([^\n]*)\n?/g, (whole: string, hook: string, rest: string) => {
    if (rest.startsWith("completed successfully")) return "";
    // Не отчёт хука, а просто текст со скобками («Opus [1m] …»): не трогаем.
    if (!/^(failed|blocking|timed out|cancelled)|error/i.test(rest)) return whole;
    const msg = rest.length > MAX_HOOK_ERROR ? `${rest.slice(0, MAX_HOOK_ERROR)}…` : rest;
    return `\nХук ${hook}: ${msg}\n`;
  });
}

/** Вызов команды без тегов: «/name args» одной записью, без `<…>`-разметки. */
function plainCommand(raw: string): { name: string; args?: string } | undefined {
  const m = /^(\/[\w:.-]+)(?:\s+([\s\S]*))?$/.exec(raw.trim());
  if (!m || raw.includes("<local-command-") || raw.includes("<command-name>")) return undefined;
  return { name: m[1]!, args: m[2]?.trim() || undefined };
}

function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex -- ESC-последовательности цветов в выводе CLI
  return s.replace(/\x1b\[[0-9;]*m/g, "");
}

function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}\n… [обрезано, ${s.length - max} символов]` : s;
}

/** Убирает служебные вставки, которые агент добавляет в пользовательские сообщения. */
export function cleanUserText(text: string): string {
  return text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
    .replace(/<ide_[a-z_]+>[\s\S]*?<\/ide_[a-z_]+>/g, "")
    .trim();
}

function summarizeInput(input: Record<string, unknown>): string {
  const pick =
    str(input.description) ??
    str(input.command) ??
    str(input.file_path) ??
    str(input.path) ??
    str(input.pattern) ??
    str(input.url) ??
    str(input.query) ??
    str(input.prompt) ??
    "";
  const oneLine = pick.replace(/\s+/g, " ").trim();
  return oneLine.length > MAX_SUMMARY ? `${oneLine.slice(0, MAX_SUMMARY)}…` : oneLine;
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return (content as Record<string, unknown>[])
      .map((b) => (b.type === "text" ? (str(b.text) ?? "") : b.type === "image" ? "[изображение]" : ""))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}
