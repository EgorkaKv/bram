import { mkdirSync, watch as fsWatch, type FSWatcher } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type {
  ProjectSummary,
  ServerEvent,
  SessionDetail,
  SessionSummary,
} from "@bram/protocol";
import { readHead, readLinesFrom, readTail } from "../../util/lines.ts";
import type { AgentSource } from "../types.ts";
import { ClaudeSessionParser, cleanUserText } from "./parser.ts";

const HEAD_BYTES = 64 * 1024;
const TAIL_BYTES = 256 * 1024;
const MAX_CACHED_SESSIONS = 8;
const WATCH_DEBOUNCE_MS = 250;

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
}

interface CachedParse {
  offset: number;
  parser: ClaudeSessionParser;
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
    const st = await stat(path).catch(() => null);
    if (!st?.isFile()) return null;

    let cached = this.parses.get(path);
    if (!cached || st.size < cached.offset) {
      // Новый файл или файл переписан (не только дописан): парсим с нуля.
      cached = { offset: 0, parser: new ClaudeSessionParser() };
    }
    this.parses.delete(path);
    this.parses.set(path, cached); // освежаем позицию в LRU
    while (this.parses.size > MAX_CACHED_SESSIONS) {
      this.parses.delete(this.parses.keys().next().value!);
    }

    if (st.size > cached.offset) {
      const parser = cached.parser;
      cached.offset = await readLinesFrom(path, cached.offset, (line) => parser.feed(line));
    }

    const file: FileStat = { path, id: sessionId, size: st.size, mtimeMs: st.mtimeMs };
    const summary = await this.toSessionSummary(projectId, file);
    const { parser } = cached;
    if (parser.title) summary.title = parser.title;

    return {
      summary,
      items: parser.items.slice(-opts.limit),
      totalItems: parser.items.length,
      usage: parser.usage,
    };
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
        } else {
          return; // субагенты, вложенные файлы: пока не показываем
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

    const summary: CachedSummary = {
      size: file.size,
      mtimeMs: file.mtimeMs,
      title: title ?? firstUserPrompt(head) ?? lastPrompt ?? "Без названия",
      lastPrompt,
      cwd,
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
