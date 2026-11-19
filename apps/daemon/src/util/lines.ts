const NEWLINE = 10;

/**
 * Читает файл построчно начиная с байтового смещения.
 * Незавершённая последняя строка (агент ещё пишет) не отдаётся.
 * Возвращает смещение сразу после последнего полного перевода строки:
 * с него продолжаем при следующем чтении.
 */
export async function readLinesFrom(
  path: string,
  offset: number,
  onLine: (line: string) => void,
): Promise<number> {
  const decoder = new TextDecoder();
  let pending: Uint8Array[] = [];
  let consumed = offset;

  for await (const chunk of Bun.file(path).slice(offset).stream()) {
    let start = 0;
    let nl: number;
    while ((nl = chunk.indexOf(NEWLINE, start)) !== -1) {
      const part = chunk.subarray(start, nl);
      const bytes = pending.length ? concat([...pending, part]) : part;
      pending = [];
      consumed += bytes.length + 1;
      const line = decoder.decode(bytes).trim();
      if (line) onLine(line);
      start = nl + 1;
    }
    if (start < chunk.length) pending.push(chunk.slice(start));
  }
  return consumed;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Первые/последние N байт файла как текст (для быстрых сводок по огромным логам). */
export async function readHead(path: string, bytes: number): Promise<string> {
  return Bun.file(path).slice(0, bytes).text();
}

export async function readTail(path: string, size: number, bytes: number): Promise<string> {
  return Bun.file(path).slice(Math.max(0, size - bytes), size).text();
}
