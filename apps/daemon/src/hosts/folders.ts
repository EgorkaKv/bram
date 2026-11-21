import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, join } from "node:path";

const SKIP = new Set(["node_modules", "AppData", "Library", "snap", "go", "Android", "OneDrive"]);
const MAX_DEPTH = 3;
const CACHE_MS = 60_000;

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
