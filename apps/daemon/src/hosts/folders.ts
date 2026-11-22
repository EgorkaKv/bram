import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, isAbsolute, join, resolve } from "node:path";
import { HttpError } from "../http.ts";
import { bramHome } from "../util/home.ts";

const SKIP = new Set(["node_modules", "AppData", "Library", "snap", "go", "Android", "OneDrive"]);
const MAX_DEPTH = 3;
/** Обход дешёвый (десятки мс), кэш — только от повторных запросов подряд: новый репозиторий
 * должен появиться при следующем открытии «+ Проект». */
const CACHE_MS = 5_000;

let cache: { at: number; list: string[] } | undefined;

/**
 * Git-репозитории в домашней папке (или в BRAM_ROOTS через разделитель путей), до трёх
 * уровней вглубь: ~/Projects/X/y, ~/alex/Flowr/flowr_app. Нужны, чтобы начать первую
 * сессию в папке, где агента ещё не запускали (на свежей VM таких — все).
 */
export async function gitFolders(): Promise<string[]> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.list;
  const roots = process.env.BRAM_ROOTS?.split(delimiter).filter(Boolean) ?? [homedir()];
  const found: string[] = [];
  for (const root of roots) await walk(root, 0, found);
  cache = { at: Date.now(), list: found };
  return found;
}

async function walk(dir: string, depth: number, out: string[]): Promise<void> {
  if (depth > 0 && (await stat(join(dir, ".git")).catch(() => null))) {
    out.push(dir);
    return; // внутрь репозитория не идём
  }
  if (depth >= MAX_DEPTH) return;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  await Promise.all(
    entries
      .filter((e) => e.isDirectory() && !e.name.startsWith(".") && !SKIP.has(e.name))
      .map((e) => walk(join(dir, e.name), depth + 1, out)),
  );
}

export const folderName = (cwd: string) => basename(cwd);

/**
 * Папка, которую человек указал вручную (любая, не обязательно git): разобрать путь,
 * проверить, что это существующая папка, и запомнить в ~/.bram/folders.json — чтобы она
 * была в списке и до первой сессии.
 */
export async function addFolder(raw: string | undefined): Promise<string> {
  let path = (raw ?? "").trim().replace(/^(["'])(.*)\1$/, "$2");
  if (path === "~" || path.startsWith("~/") || path.startsWith("~\\")) path = join(homedir(), path.slice(1));
  if (!path || !isAbsolute(path)) throw new HttpError(400, "Нужен абсолютный путь к папке");
  path = resolve(path);
  const info = await stat(path).catch(() => null);
  if (!info) throw new HttpError(400, `Папки нет: ${path}`);
  if (!info.isDirectory()) throw new HttpError(400, `Это не папка: ${path}`);
  const list = manualFolders();
  if (!list.some((p) => p.toLowerCase() === path.toLowerCase())) saveManual([...list, path]);
  return path;
}

/** Вручную добавленные папки, которые ещё существуют. */
export async function manualExisting(): Promise<string[]> {
  const list = manualFolders();
  const alive = await Promise.all(list.map(async (p) => (await stat(p).catch(() => null))?.isDirectory() ?? false));
  return list.filter((_, i) => alive[i]);
}

const manualPath = () => join(bramHome(), "folders.json");

function manualFolders(): string[] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(manualPath(), "utf8"));
    return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === "string") : [];
  } catch {
    return []; // нет файла или испорчен: это лишь подсказки для списка
  }
}

function saveManual(list: string[]): void {
  const tmp = `${manualPath()}.tmp`;
  writeFileSync(tmp, JSON.stringify(list, null, 2));
  renameSync(tmp, manualPath());
}
