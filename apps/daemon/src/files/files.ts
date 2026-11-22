import { mkdir, open, readdir, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
  FILE_MAX_BYTES,
  type DirListing,
  type FileContent,
  type FileEntry,
  type FileWriteRequest,
  type FileWriteResponse,
} from "@bram/protocol";
import { HttpError } from "../http.ts";

/**
 * Файлы хоста для простого текстового редактора в UI: настройки Claude, документы проекта.
 * Не редактор кода: только текст до FILE_MAX_BYTES, двоичные файлы не открываем.
 * Доступ — у кого есть доступ к демону вообще (isTrustedRequest), прав у демона и так полные.
 */

const HIDDEN = new Set(["node_modules", ".git"]);
const MAX_ENTRIES = 2_000;
const BOM = [0xef, 0xbb, 0xbf];
const MB = (FILE_MAX_BYTES / 1024 / 1024).toString();

/** Абсолютный путь из ввода человека: кавычки снимаются, `~` раскрывается. */
export function expandPath(raw: string | null | undefined): string {
  let path = (raw ?? "").trim().replace(/^(["'])(.*)\1$/, "$2");
  if (path === "~" || path.startsWith("~/") || path.startsWith("~\\")) path = join(homedir(), path.slice(1));
  if (!path || !isAbsolute(path)) throw new HttpError(400, "Нужен абсолютный путь");
  return resolve(path);
}

export async function listDir(raw: string | null, all = false): Promise<DirListing> {
  const dir = expandPath(raw);
  const info = await stat(dir).catch(() => null);
  if (!info) throw new HttpError(404, `Папки нет: ${dir}`);
  if (!info.isDirectory()) throw new HttpError(400, `Это не папка: ${dir}`);
  const dirents = await readdir(dir, { withFileTypes: true }).catch((err: unknown) => {
    throw new HttpError(403, `Не удалось прочитать папку: ${String((err as Error).message ?? err)}`);
  });
  const entries: FileEntry[] = [];
  for (const d of dirents) {
    if (!all && HIDDEN.has(d.name)) continue;
    let isDir = d.isDirectory();
    // Ссылки (и junction на Windows): куда указывают; битые показываем как файл.
    if (d.isSymbolicLink()) isDir = (await stat(join(dir, d.name)).catch(() => null))?.isDirectory() ?? false;
    entries.push({ name: d.name, dir: isDir });
  }
  entries.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) : a.dir ? -1 : 1));
  const truncated = entries.length > MAX_ENTRIES;
  return { dir, entries: truncated ? entries.slice(0, MAX_ENTRIES) : entries, ...(truncated ? { truncated } : {}) };
}

export async function readText(raw: string | null): Promise<FileContent> {
  const path = expandPath(raw);
  const info = await stat(path).catch(() => null);
  if (!info) throw new HttpError(404, `Файла нет: ${path}`);
  if (info.isDirectory()) throw new HttpError(400, `Это папка, а не файл: ${path}`);
  if (info.size > FILE_MAX_BYTES) {
    throw new HttpError(413, `Файл слишком большой (${(info.size / 1024 / 1024).toFixed(1)} МБ): открываем до ${MB} МБ`);
  }
  // Размер мог измениться между stat и чтением: читаем не больше лимита + 1 байт.
  const fh = await open(path, "r");
  let bytes: Uint8Array;
  try {
    const buf = new Uint8Array(FILE_MAX_BYTES + 1);
    let n = 0;
    for (;;) {
      const { bytesRead } = await fh.read(buf, n, buf.length - n, n);
      if (!bytesRead) break;
      n += bytesRead;
      if (n >= buf.length) throw new HttpError(413, `Файл слишком большой: открываем до ${MB} МБ`);
    }
    bytes = buf.subarray(0, n);
  } finally {
    await fh.close();
  }
  if (bytes.subarray(0, 8_192).includes(0)) throw new HttpError(415, "Двоичный файл: открыть как текст нельзя");
  const bom = BOM.every((b, i) => bytes[i] === b);
  let content: string;
  try {
    content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bom ? bytes.subarray(3) : bytes);
  } catch {
    throw new HttpError(415, "Файл не в UTF-8 (двоичный или другая кодировка): открыть как текст нельзя");
  }
  return { path, content, mtime: info.mtimeMs, size: bytes.length, ...(bom ? { bom } : {}) };
}

export async function writeText(req: FileWriteRequest): Promise<FileWriteResponse> {
  const path = expandPath(req.path);
  if (typeof req.content !== "string") throw new HttpError(400, "Нужно content — текст файла");
  const data = new TextEncoder().encode(req.content);
  if (data.length > FILE_MAX_BYTES) throw new HttpError(413, `Текст больше ${MB} МБ: не сохраняем`);
  const info = await stat(path).catch(() => null);
  if (info?.isDirectory()) throw new HttpError(400, `Это папка, а не файл: ${path}`);
  if (req.expectedMtime === null || req.expectedMtime === undefined) {
    if (info) throw new HttpError(409, `Файл уже существует: ${path}. Откройте его, чтобы править`);
    await mkdir(dirname(path), { recursive: true });
  } else {
    if (!info) throw new HttpError(409, "Файл удалён с диска после открытия. Сохранить нельзя: перезагрузите его");
    if (info.mtimeMs !== req.expectedMtime) {
      throw new HttpError(
        409,
        "Файл изменён на диске после открытия (другой программой или агентом). Перезагрузите его — ваши правки пропадут, сначала скопируйте их",
      );
    }
  }
  const out = req.bom ? new Uint8Array([...BOM, ...data]) : data;
  // Пишем на место (не через переименование): сохраняются права файла, и на Windows
  // замена не падает, если файл открыт другой программой на чтение.
  await writeFile(path, out);
  const after = await stat(path);
  return { path, mtime: after.mtimeMs, size: after.size };
}

/** Какие из путей существуют как файлы: для ярлыков (настройки Claude, CLAUDE.md). */
export async function existingFiles(raws: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  await Promise.all(
    raws.slice(0, 50).map(async (raw) => {
      let path: string;
      try {
        path = expandPath(raw);
      } catch {
        return;
      }
      if ((await stat(path).catch(() => null))?.isFile()) out[raw] = path;
    }),
  );
  return out;
}
