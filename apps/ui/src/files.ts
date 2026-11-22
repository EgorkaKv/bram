import type { FileContent } from "@bram/protocol";
import { api } from "./api.ts";
import { splitProject } from "./hosts.ts";

/**
 * Простая работа с текстовыми файлами хостов (настройки Claude, документы проекта).
 * Файлы читает и пишет только демон хоста (`/api/files/*`), UI лишь показывает.
 */

/** Файл в панели: хост (null — локальный) и абсолютный путь на нём. */
export interface FileRef {
  hostId: string | null;
  path: string;
}

export const fileKey = (f: FileRef) => `${f.hostId ?? ""}|${f.path}`;
export const sameFile = (a?: FileRef, b?: FileRef) => !!a && !!b && fileKey(a) === fileKey(b);

/** Разделитель путей по виду пути (Windows-пути с `\`, остальные с `/`). */
const sepOf = (path: string) => (path.includes("\\") ? "\\" : "/");

export function joinPath(dir: string, name: string): string {
  const sep = sepOf(dir);
  return dir.endsWith(sep) ? `${dir}${name}` : `${dir}${sep}${name}`;
}

export const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

export type FileLang = "json" | "markdown" | "text";

export function langOf(path: string): FileLang {
  const ext = /\.([^.\\/]+)$/.exec(path)?.[1]?.toLowerCase();
  if (ext === "json" || ext === "jsonc" || ext === "json5") return "json";
  if (ext === "md" || ext === "markdown" || ext === "mdx") return "markdown";
  return "text";
}

/**
 * Несохранённые правки закрытых без сохранения панелей: панель пересоздаётся при уходе
 * на пульт (Esc) и при замене другим чатом — правки не должны теряться. Живут до
 * перезагрузки страницы. base — версия файла, от которой начаты правки (её mtime уйдёт
 * в запись, и демон откажет, если файл с тех пор изменился).
 */
const stash = new Map<string, { text: string; base: FileContent }>();

export const stashedEdit = (f: FileRef) => stash.get(fileKey(f));
export const stashEdit = (f: FileRef, text: string, base: FileContent) => stash.set(fileKey(f), { text, base });
export const dropStash = (f: FileRef) => stash.delete(fileKey(f));

// ── Папка проекта: cwd из списка проектов (с хостом) ──

let projects: Promise<Map<string, string>> | undefined;
let loadedAt = 0;

/** Папка проекта на его хосте; undefined — проект ещё неизвестен демону. */
export async function projectCwd(projectId: string): Promise<string | undefined> {
  const fresh = () => {
    loadedAt = Date.now();
    return (projects = api.projects().then((list) => new Map(list.map((p) => [p.id, p.cwd]))));
  };
  let map = await (projects ?? fresh()).catch(() => fresh());
  if (!map.has(projectId) && Date.now() - loadedAt > 5_000) map = await fresh();
  return map.get(projectId);
}

export interface Shortcut {
  label: string;
  /** Путь как просим у демона (может начинаться с `~`). */
  path: string;
  hint: string;
}

/** Ярлыки настроек Claude и инструкций проекта. */
export function projectShortcuts(projectId: string, cwd: string): Shortcut[] {
  const list: Shortcut[] = [
    { label: "CLAUDE.md", path: joinPath(cwd, "CLAUDE.md"), hint: "Инструкции проекта для Claude" },
    { label: ".claude/settings.json", path: joinPath(joinPath(cwd, ".claude"), "settings.json"), hint: "Настройки проекта (в git)" },
    {
      label: ".claude/settings.local.json",
      path: joinPath(joinPath(cwd, ".claude"), "settings.local.json"),
      hint: "Личные настройки проекта (не в git)",
    },
  ];
  // Общие настройки удалённого хоста — только тут: локальные есть в «Открыть файл…».
  if (splitProject(projectId).hostId) list.push(...globalShortcuts());
  return list;
}

export function globalShortcuts(): Shortcut[] {
  return [
    { label: "~/.claude/settings.json", path: "~/.claude/settings.json", hint: "Общие настройки Claude Code" },
    { label: "~/.claude/CLAUDE.md", path: "~/.claude/CLAUDE.md", hint: "Общие инструкции для Claude" },
  ];
}
