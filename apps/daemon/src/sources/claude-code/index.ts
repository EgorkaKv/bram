import { mkdirSync, watch as fsWatch, type FSWatcher } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type {
  AgentTask,
  AgentTaskDetail,
  ProjectSummary,
  ServerEvent,
  SessionDetail,
  SessionSummary,
} from "@bram/protocol";
import { HttpError } from "../../http.ts";
import { readHead, readLinesFrom, readTail } from "../../util/lines.ts";
import type { AgentSource } from "../types.ts";
import { forkClaudeSession } from "./fork.ts";
import { ClaudeSessionParser, cleanUserText, type TaskTrack } from "./parser.ts";
import { spinnerVerbs } from "./spinner.ts";

const HEAD_BYTES = 64 * 1024;
const TAIL_BYTES = 256 * 1024;
const MAX_CACHED_SESSIONS = 8;
const WATCH_DEBOUNCE_MS = 250;
/** Субагент без записи о конце и без новых строк в логе дольше этого — «неизвестно чем кончился». */
const AGENT_STALE_MS = 30 * 60_000;
/** Фоновая shell-команда пишет в лог сессии только при старте и конце: ждём дольше. */
const SHELL_STALE_MS = 12 * 60 * 60_000;
const AGENT_TAIL_BYTES = 256 * 1024;
/** Окна хвоста лога для поиска модели последнего ответа. */
const MODEL_TAIL_STEPS = [TAIL_BYTES, 4 * 1024 * 1024];
const SHELL_OUTPUT_BYTES = 32 * 1024;

interface FileStat {
  path: string;
  id: string;
  size: number;
  mtimeMs: number;
}

interface CachedSummary {
  size: number;
  mtimeMs: number;
  title: string;
  lastPrompt?: string;
  cwd?: string;
  forkedFrom?: string;
}

interface CachedParse {
  offset: number;
  parser: ClaudeSessionParser;
}

/** Файл субагента `<session>/subagents/agent-<id>.jsonl` и его `.meta.json`. */
interface SubagentFile {
  agentId: string;
  path: string;
  size: number;
  mtimeMs: number;
  meta: SubagentMeta;
}

/** Что Claude Code пишет в agent-<id>.meta.json (проверено на 2.1.329). */
interface SubagentMeta {
  agentType?: string;
  description?: string;
  toolUseId?: string;
  model?: string;
  requestShape?: string;
  finished?: boolean;
}

/** Задача с путями, которые наружу не отдаём. */
interface CollectedTask {
  task: AgentTask;
  transcript?: string;
  outputFile?: string;
}

/**
 * Сессии Claude Code из ~/.claude/projects/<закодированный-путь>/<sessionId>.jsonl.
 * Логи бывают по сотне мегабайт, поэтому:
 *  - сводки строим по началу и концу файла, кэш по (size, mtime);
 *  - ленту парсим инкрементально: дочитываем только дописанный хвост.
 */
export class ClaudeCodeSource implements AgentSource {
  readonly agent = "claude-code" as const;
  private readonly summaries = new Map<string, CachedSummary>();
  private readonly parses = new Map<string, CachedParse>();
  /** Ленты субагентов — отдельный LRU, чтобы не вытеснять основные сессии. */
  private readonly agentParses = new Map<string, CachedParse>();
  private readonly metas = new Map<string, { mtimeMs: number; meta: SubagentMeta }>();
  /** Хвост лога субагента: токены последнего ответа и время первой записи. */
  private readonly agentTails = new Map<string, { size: number; tokens?: number; startedAt?: string }>();
  /** Идущий разбор файла по пути (см. parse). */
  private readonly parsing = new Map<string, Promise<void>>();

  constructor(private readonly root = join(homedir(), ".claude", "projects")) {}

  async listProjects(): Promise<ProjectSummary[]> {
    const dirs = await readdir(this.root, { withFileTypes: true }).catch(() => []);
    const projects = await Promise.all(
      dirs.filter((d) => d.isDirectory()).map(async (d): Promise<ProjectSummary | null> => {
        const files = await this.sessionFiles(d.name);
        if (files.length === 0) return null;
        const newest = files[0]!;
        const cwd = normalizePath((await this.summarize(newest)).cwd ?? decodeDirName(d.name));
        return {
          id: d.name,
          agent: this.agent,
          cwd,
          name: basename(cwd) || cwd,
          sessionCount: files.length,
          updatedAt: new Date(newest.mtimeMs).toISOString(),
        };
      }),
    );
    return projects.filter((p): p is ProjectSummary => p !== null);
  }

  async listSessions(projectId: string): Promise<SessionSummary[] | null> {
    if (!(await this.ownsProject(projectId))) return null;
    const files = await this.sessionFiles(projectId);
    return Promise.all(files.map((f) => this.toSessionSummary(projectId, f)));
  }

  async readSession(
    projectId: string,
    sessionId: string,
    opts: { limit: number },
  ): Promise<SessionDetail | null> {
    if (!isSafeSegment(projectId) || !isSafeSegment(sessionId)) return null;
    const path = join(this.root, projectId, `${sessionId}.jsonl`);
    const parsed = await this.parse(path, this.parses);
    if (!parsed) return null;
    const { parser, size, mtimeMs } = parsed;
    parser.syncForkPoints();

    const file: FileStat = { path, id: sessionId, size, mtimeMs };
    const summary = await this.toSessionSummary(projectId, file);
    if (parser.title) summary.title = parser.title;

    return {
      summary,
      items: parser.items.slice(-opts.limit),
      totalItems: parser.items.length,
      usage: parser.usage,
    };
  }

  async fork(projectId: string, sessionId: string, upToMessageId: string): Promise<string | null> {
    if (!isSafeSegment(projectId) || !isSafeSegment(sessionId)) return null;
    const parsed = await this.parse(join(this.root, projectId, `${sessionId}.jsonl`), this.parses);
    if (!parsed) return null;
    // Только точки, которые лента сама предлагает: не посреди хода с висящим tool_use.
    parsed.parser.syncForkPoints();
    if (!parsed.parser.items.some((i) => (i.kind === "user" || i.kind === "assistant") && i.forkAt === upToMessageId)) {
      throw new HttpError(409, "Отсюда форкать нельзя: ход не закончен или точка устарела");
    }
    const cwd = await this.resolveCwd(projectId);
    if (!cwd) return null;
    return forkClaudeSession(sessionId, upToMessageId, cwd);
  }

  async activeTask(projectId: string, sessionId: string): Promise<string | undefined> {
    if (!isSafeSegment(projectId) || !isSafeSegment(sessionId)) return undefined;
    const parsed = await this.parse(join(this.root, projectId, `${sessionId}.jsonl`), this.parses);
    return parsed?.parser.activeTask;
  }

  /** Модель последнего ответа: по хвосту файла, расширяя окно, если хвост — одни выводы инструментов. */
  async lastModel(projectId: string, sessionId: string): Promise<{ model: string; at: string } | undefined> {
    if (!isSafeSegment(projectId) || !isSafeSegment(sessionId)) return undefined;
    const path = join(this.root, projectId, `${sessionId}.jsonl`);
    const st = await stat(path).catch(() => null);
    if (!st) return undefined;
    for (const bytes of MODEL_TAIL_STEPS) {
      const found = lastResponseModel(await readTail(path, st.size, bytes));
      if (found || bytes >= st.size) return found;
    }
    return undefined;
  }

  spinnerVerbs(cwd: string): Promise<readonly string[]> {
    return spinnerVerbs(cwd);
  }

  async listAgents(projectId: string, sessionId: string): Promise<AgentTask[] | null> {
    return (await this.collectAgents(projectId, sessionId))?.map((c) => c.task) ?? null;
  }

  async readAgent(
    projectId: string,
    sessionId: string,
    agentId: string,
    opts: { limit: number },
  ): Promise<AgentTaskDetail | null> {
    const found = (await this.collectAgents(projectId, sessionId))?.find((c) => c.task.id === agentId);
    if (!found) return null;
    const detail: AgentTaskDetail = { task: found.task, items: [], totalItems: 0 };
    if (found.transcript) {
      const parsed = await this.parse(found.transcript, this.agentParses, true);
      if (parsed) {
        detail.items = parsed.parser.items.slice(-opts.limit);
        detail.totalItems = parsed.parser.items.length;
        detail.usage = parsed.parser.usage;
      }
    }
    if (found.outputFile) detail.output = await readShellOutput(found.outputFile);
    return detail;
  }

  /**
   * Субагенты и фоновые задачи сессии. Источники:
   *  - лог сессии: вызов Agent/Task или фоновый Bash, результат вызова,
   *    `<task-notification>` о конце (статус, токены, длительность);
   *  - `<session>/subagents/agent-<id>.jsonl` + `.meta.json`: лента субагента,
   *    описание, модель, toolUseId, `finished`. Субагенты субагентов (spawnDepth > 1)
   *    тоже лежат здесь — их вызов в логе другого субагента, статус берём из meta.
   */
  private async collectAgents(projectId: string, sessionId: string): Promise<CollectedTask[] | null> {
    if (!isSafeSegment(projectId) || !isSafeSegment(sessionId)) return null;
    const mainPath = join(this.root, projectId, `${sessionId}.jsonl`);
    const main = await this.parse(mainPath, this.parses);
    if (!main) return null;
    const tracks = main.parser.tasks;
    const byTaskId = new Map(tracks.flatMap((t) => (t.taskId ? [[t.taskId, t] as const] : [])));
    const byToolUse = new Map(tracks.map((t) => [t.toolUseId, t]));
    const seen = new Set<TaskTrack>();
    const out: CollectedTask[] = [];

    for (const f of await this.subagentFiles(projectId, sessionId)) {
      const track = byTaskId.get(f.agentId) ?? byToolUse.get(f.meta.toolUseId ?? "");
      if (track) seen.add(track);
      out.push({ task: await this.agentTask(f, track), transcript: f.path });
    }
    for (const t of tracks) {
      if (seen.has(t)) continue;
      const stale = Date.now() - main.mtimeMs > (t.kind === "shell" ? SHELL_STALE_MS : AGENT_STALE_MS);
      out.push({
        task: {
          ...trackFields(t),
          id: t.taskId ?? t.toolUseId,
          status: t.status === "running" && stale ? "unknown" : t.status,
          hasTranscript: false,
        },
        outputFile: t.kind === "shell" ? t.outputFile : undefined,
      });
    }
    return out.sort((a, b) => (b.task.startedAt ?? "").localeCompare(a.task.startedAt ?? ""));
  }

  private async agentTask(f: SubagentFile, track: TaskTrack | undefined): Promise<AgentTask> {
    const tail = await this.agentTail(f);
    let status = track?.status ?? "running";
    if (status === "running") {
      if (f.meta.finished) status = "done";
      else if (Date.now() - f.mtimeMs > AGENT_STALE_MS) status = "unknown";
    }
    const startedAt = track?.startedAt ?? tail.startedAt;
    const endedAt = status === "running" ? undefined : (track?.endedAt ?? new Date(f.mtimeMs).toISOString());
    const span = startedAt && endedAt ? Date.parse(endedAt) - Date.parse(startedAt) : undefined;
    return {
      ...(track ? trackFields(track) : { kind: "agent" as const, title: f.meta.description ?? f.agentId }),
      id: f.agentId,
      title: f.meta.description ?? track?.title ?? f.agentId,
      agentType: f.meta.agentType ?? track?.agentType,
      model: f.meta.model ?? track?.model,
      background: track?.background ?? (f.meta.requestShape === "background" || undefined),
      status,
      startedAt,
      endedAt,
      durationMs: track?.durationMs ?? (span !== undefined && span >= 0 ? span : undefined),
      // Пока идёт — контекст последнего ответа из хвоста лога (так же Claude Code считает итог).
      tokens: status === "running" ? (tail.tokens ?? track?.tokens) : (track?.tokens ?? tail.tokens),
      hasTranscript: true,
    };
  }

  private async subagentFiles(projectId: string, sessionId: string): Promise<SubagentFile[]> {
    const dir = join(this.root, projectId, sessionId, "subagents");
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const files = await Promise.all(
      entries
        .filter((e) => e.isFile() && /^agent-[A-Za-z0-9_-]+\.jsonl$/.test(e.name))
        .map(async (e): Promise<SubagentFile | null> => {
          const path = join(dir, e.name);
          const st = await stat(path).catch(() => null);
          if (!st || st.size === 0) return null;
          const agentId = e.name.slice("agent-".length, -".jsonl".length);
          const meta = await this.subagentMeta(join(dir, `agent-${agentId}.meta.json`));
          return { agentId, path, size: st.size, mtimeMs: st.mtimeMs, meta };
        }),
    );
    return files.filter((f): f is SubagentFile => f !== null);
  }

  private async subagentMeta(path: string): Promise<SubagentMeta> {
    const st = await stat(path).catch(() => null);
    if (!st) return {};
    const hit = this.metas.get(path);
    if (hit && hit.mtimeMs === st.mtimeMs) return hit.meta;
    let meta: SubagentMeta = {};
    try {
      const raw = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
      const s = (v: unknown) => (typeof v === "string" ? v : undefined);
      meta = {
        agentType: s(raw.agentType),
        description: s(raw.description),
        toolUseId: s(raw.toolUseId),
        model: s(raw.model),
        requestShape: s(raw.requestShape),
        finished: raw.finished === true,
      };
    } catch {
      // файл пишется прямо сейчас
    }
    this.metas.set(path, { mtimeMs: st.mtimeMs, meta });
    return meta;
  }

  /** Токены последнего ответа субагента и время его первой записи — по хвосту и началу лога. */
  private async agentTail(f: SubagentFile): Promise<{ tokens?: number; startedAt?: string }> {
    const hit = this.agentTails.get(f.path);
    if (hit && hit.size === f.size) return hit;
    const tail = await readTail(f.path, f.size, AGENT_TAIL_BYTES);
    const startedAt = hit?.startedAt ?? firstJsonString(await readHead(f.path, 16 * 1024), "timestamp");
    const entry = { size: f.size, tokens: lastResponseTokens(tail) ?? hit?.tokens, startedAt };
    this.agentTails.set(f.path, entry);
    return entry;
  }

  /**
   * Разборы по пути идут строго по очереди: два одновременных запроса (лента и карта
   * агентов) иначе дочитывают файл с одного смещения в один парсер, и лента двоится.
   */
  private parse(
    path: string,
    cache: Map<string, CachedParse>,
    sidechain = false,
  ): Promise<{ parser: ClaudeSessionParser; size: number; mtimeMs: number } | null> {
    const next = (this.parsing.get(path) ?? Promise.resolve()).then(() => this.parseNow(path, cache, sidechain));
    const done = next.then(
      () => undefined,
      () => undefined,
    );
    this.parsing.set(path, done);
    void done.then(() => {
      if (this.parsing.get(path) === done) this.parsing.delete(path);
    });
    return next;
  }

  /** Инкрементальный разбор JSONL с сохранённого смещения; кэш — LRU по пути. */
  private async parseNow(
    path: string,
    cache: Map<string, CachedParse>,
    sidechain: boolean,
  ): Promise<{ parser: ClaudeSessionParser; size: number; mtimeMs: number } | null> {
    const st = await stat(path).catch(() => null);
    if (!st?.isFile()) return null;

    let cached = cache.get(path);
    if (!cached || st.size < cached.offset) {
      // Новый файл или файл переписан (не только дописан): парсим с нуля.
      cached = { offset: 0, parser: new ClaudeSessionParser({ sidechain }) };
    }
    cache.delete(path);
    cache.set(path, cached); // освежаем позицию в LRU
    while (cache.size > MAX_CACHED_SESSIONS) {
      cache.delete(cache.keys().next().value!);
    }

    if (st.size > cached.offset) {
      const parser = cached.parser;
      cached.offset = await readLinesFrom(path, cached.offset, (line) => parser.feed(line));
    }
    return { parser: cached.parser, size: st.size, mtimeMs: st.mtimeMs };
  }

  async resolveCwd(projectId: string): Promise<string | null> {
    if (!(await this.ownsProject(projectId))) return null;
    const newest = (await this.sessionFiles(projectId))[0];
    return (newest && (await this.summarize(newest)).cwd) ?? null;
  }

  projectIdForCwd(cwd: string): string {
    // Так Claude Code именует папку проекта: всё, кроме [A-Za-z0-9], заменяется на '-'.
    return cwd.replace(/[^A-Za-z0-9]/g, "-");
  }

  watch(emit: (event: ServerEvent) => void): () => void {
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    let watcher: FSWatcher;
    try {
      // На свежей машине папки ещё нет — без неё не заметим первую сессию.
      mkdirSync(this.root, { recursive: true });
      watcher = fsWatch(this.root, { recursive: true }, (_event, filename) => {
        if (!filename) return;
        const parts = filename.toString().split(/[\\/]/);
        let key: string;
        let event: ServerEvent;
        if (parts.length === 2 && parts[1]!.endsWith(".jsonl")) {
          const sessionId = parts[1]!.slice(0, -".jsonl".length);
          key = `${parts[0]}/${sessionId}`;
          event = { type: "session-changed", projectId: parts[0]!, sessionId };
        } else if (parts.length === 1) {
          key = "projects";
          event = { type: "projects-changed" };
        } else if (parts.length === 4 && parts[2] === "subagents") {
          const agentId = /^agent-([A-Za-z0-9_-]+)\.(?:jsonl|meta\.json)$/.exec(parts[3]!)?.[1];
          if (!agentId) return;
          key = `${parts[0]}/${parts[1]}/${agentId}`;
          event = { type: "subagent-changed", projectId: parts[0]!, sessionId: parts[1]!, agentId };
        } else {
          return; // прочие вложенные файлы (tool-results и т.п.)
        }
        clearTimeout(timers.get(key));
        timers.set(
          key,
          setTimeout(() => {
            timers.delete(key);
            emit(event);
          }, WATCH_DEBOUNCE_MS),
        );
      });
    } catch (err) {
      console.warn(`[claude-code] не удалось следить за ${this.root}:`, err);
      return () => {};
    }
    return () => {
      watcher.close();
      timers.forEach(clearTimeout);
    };
  }

  private async ownsProject(projectId: string): Promise<boolean> {
    if (!isSafeSegment(projectId)) return false;
    const st = await stat(join(this.root, projectId)).catch(() => null);
    return !!st?.isDirectory();
  }

  /** Сессии верхнего уровня проекта, новые сверху. */
  private async sessionFiles(projectId: string): Promise<FileStat[]> {
    const dir = join(this.root, projectId);
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const files = await Promise.all(
      entries
        .filter((e) => e.isFile() && e.name.endsWith(".jsonl"))
        .map(async (e) => {
          const path = join(dir, e.name);
          const st = await stat(path);
          return { path, id: e.name.slice(0, -".jsonl".length), size: st.size, mtimeMs: st.mtimeMs };
        }),
    );
    return files.filter((f) => f.size > 0).sort((a, b) => b.mtimeMs - a.mtimeMs);
  }

  private async toSessionSummary(projectId: string, file: FileStat): Promise<SessionSummary> {
    const s = await this.summarize(file);
    return {
      id: file.id,
      projectId,
      agent: this.agent,
      title: s.title,
      lastPrompt: s.lastPrompt,
      updatedAt: new Date(file.mtimeMs).toISOString(),
      sizeBytes: file.size,
      forkedFrom: s.forkedFrom,
    };
  }

  /** Заголовок, последний промпт и cwd по началу и концу файла, без полного чтения. */
  private async summarize(file: FileStat): Promise<CachedSummary> {
    const hit = this.summaries.get(file.path);
    if (hit && hit.size === file.size && hit.mtimeMs === file.mtimeMs) return hit;

    const tail = await readTail(file.path, file.size, TAIL_BYTES);
    const head = file.size > TAIL_BYTES ? await readHead(file.path, HEAD_BYTES) : tail;

    const title =
      lastJsonString(tail, "customTitle") ??
      lastJsonString(head, "customTitle") ??
      lastJsonString(tail, "aiTitle") ??
      lastJsonString(head, "aiTitle");
    const lastPrompt = lastJsonString(tail, "lastPrompt") ?? lastJsonString(head, "lastPrompt");
    const cwd = firstJsonString(head, "cwd") ?? firstJsonString(tail, "cwd");
    // SDK forkSession пишет forkedFrom в каждую запись форка, начиная с первой.
    const forkedFrom = /"forkedFrom":\{[^{}]*?"sessionId":"([A-Za-z0-9-]+)"/.exec(head)?.[1];

    const summary: CachedSummary = {
      size: file.size,
      mtimeMs: file.mtimeMs,
      title: title ?? firstUserPrompt(head) ?? lastPrompt ?? "Без названия",
      lastPrompt,
      cwd,
      forkedFrom,
    };
    this.summaries.set(file.path, summary);
    return summary;
  }
}

/**
 * Значения строковых полей прямо по сырому тексту JSONL.
 * Безопасно: внутри JSON-строк кавычки экранированы, ложных совпадений ключа нет.
 */
function jsonStrings(text: string, key: string): string[] {
  const re = new RegExp(`"${key}":"((?:[^"\\\\]|\\\\.)*)"`, "g");
  const out: string[] = [];
  for (const m of text.matchAll(re)) {
    try {
      out.push(JSON.parse(`"${m[1]}"`));
    } catch {
      // строка обрезана границей чанка
    }
  }
  return out;
}

function lastJsonString(text: string, key: string): string | undefined {
  return jsonStrings(text, key).at(-1);
}

function firstJsonString(text: string, key: string): string | undefined {
  return jsonStrings(text, key)[0];
}

/** Общие поля задачи из записи парсера (без id, статуса и признака ленты). */
function trackFields(t: TaskTrack) {
  return {
    kind: t.kind,
    title: t.title,
    agentType: t.agentType,
    model: t.model,
    background: t.background,
    startedAt: t.startedAt,
    endedAt: t.endedAt,
    durationMs:
      t.durationMs ?? (t.startedAt && t.endedAt ? Date.parse(t.endedAt) - Date.parse(t.startedAt) : undefined),
    tokens: t.tokens,
    toolUses: t.toolUses,
  };
}

/**
 * Токены последнего ответа модели (input + кеш + output: так Claude Code считает
 * `subagent_tokens` в уведомлении о завершении) по полным строкам хвоста лога.
 */
function lastResponseTokens(tail: string): number | undefined {
  const lines = tail.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.includes('"type":"assistant"') || !line.includes('"usage"')) continue;
    try {
      const u = (JSON.parse(line) as { message?: { usage?: Record<string, unknown>; model?: string } }).message;
      if (!u?.usage || u.model === "<synthetic>") continue;
      const n = (k: string) => (typeof u.usage![k] === "number" ? (u.usage![k] as number) : 0);
      const total =
        n("input_tokens") + n("cache_read_input_tokens") + n("cache_creation_input_tokens") + n("output_tokens");
      if (total > 0) return total;
    } catch {
      // строка обрезана началом хвоста
    }
  }
  return undefined;
}

/**
 * Модель и время последнего настоящего ответа основной сессии по хвосту лога. Как у
 * адаптера ACP (resumedModelFromTranscript): без синтетических `<…>` записей и без
 * ответов субагентов.
 */
function lastResponseModel(tail: string): { model: string; at: string } | undefined {
  const lines = tail.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.includes('"type":"assistant"') || !line.includes('"model"')) continue;
    try {
      const e = JSON.parse(line) as {
        type?: string;
        isSidechain?: boolean;
        parent_tool_use_id?: unknown;
        timestamp?: unknown;
        message?: { model?: unknown };
      };
      if (e.type !== "assistant" || e.isSidechain || e.parent_tool_use_id != null) continue;
      const model = typeof e.message?.model === "string" ? e.message.model.trim() : "";
      if (!model || /^<[^>]+>$/.test(model) || typeof e.timestamp !== "string") continue;
      return { model, at: e.timestamp };
    } catch {
      // строка обрезана началом хвоста
    }
  }
  return undefined;
}

/**
 * Хвост вывода фоновой команды. Путь взят из лога агента, поэтому читаем только
 * файлы вида `…/tasks/<id>.output` — так их называет Claude Code.
 */
async function readShellOutput(path: string): Promise<string | undefined> {
  if (!/[\\/]tasks[\\/][A-Za-z0-9_-]+\.output$/.test(path)) return undefined;
  const st = await stat(path).catch(() => null);
  if (!st?.isFile()) return undefined;
  const text = await readTail(path, st.size, SHELL_OUTPUT_BYTES);
  return st.size > SHELL_OUTPUT_BYTES ? `… [начало вывода обрезано]\n${text}` : text;
}

/** Первый осмысленный промпт пользователя из полных строк начала файла. */
function firstUserPrompt(head: string): string | undefined {
  const parser = new ClaudeSessionParser();
  for (const line of head.split("\n").slice(0, -1)) {
    parser.feed(line);
    if (parser.firstPrompt) break;
  }
  const p = parser.firstPrompt && cleanUserText(parser.firstPrompt).replace(/\s+/g, " ");
  return p ? (p.length > 120 ? `${p.slice(0, 120)}…` : p) : undefined;
}

/** Запасной вариант: Claude Code кодирует путь, заменяя разделители на '-'. Потерь не избежать. */
function decodeDirName(name: string): string {
  const m = /^([a-zA-Z])--(.*)$/.exec(name);
  return m ? `${m[1]!.toUpperCase()}:\\${m[2]!.replace(/-/g, "\\")}` : name.replace(/-/g, "/");
}

/** Приводит пути Windows к одному виду: `/c/Users/x` (Git Bash) и `c:\Users\x` → `C:\Users\x`. */
function normalizePath(p: string): string {
  if (process.platform !== "win32") return p;
  const bash = /^\/([a-zA-Z])(\/.*)?$/.exec(p);
  if (bash) p = `${bash[1]}:${(bash[2] ?? "\\").replace(/\//g, "\\")}`;
  return /^[a-z]:/.test(p) ? p[0]!.toUpperCase() + p.slice(1) : p;
}

function isSafeSegment(s: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(s) && s !== "." && s !== "..";
}
