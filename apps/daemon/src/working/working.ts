import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ServerEvent, WorkingEntry } from "@bram/protocol";
import { bramHome } from "../util/home.ts";

/**
 * Рабочий набор: сессии, с которыми человек работает сейчас (docs/design/ui.md).
 * Агенты про это не знают, поэтому храним сами — ~/.bram/working.json.
 * Попадает сама — по действию человека: запуск сессии или сообщение в неё (HTTP-маршруты).
 * Уходит только вручную. Добавлять по живым событиям нельзя: убранная работающая сессия
 * вернулась бы со следующей сменой статуса. Суб-сессии дирижёр запускает через MCP,
 * мимо этих маршрутов, — они живут внутри дирижёра.
 */
export class WorkingSet {
  private readonly path: string;
  private items: WorkingEntry[];

  constructor(
    private readonly publish: (event: ServerEvent) => void,
    dir = bramHome(),
  ) {
    this.path = join(dir, "working.json");
    this.items = load(this.path);
  }

  list(): WorkingEntry[] {
    return this.items;
  }

  add(sessionId: string, projectId: string): void {
    if (this.items.some((i) => i.sessionId === sessionId)) return;
    this.update([...this.items, { sessionId, projectId, addedAt: new Date().toISOString() }]);
  }

  remove(sessionId: string): void {
    this.update(this.items.filter((i) => i.sessionId !== sessionId));
  }

  private update(items: WorkingEntry[]): void {
    this.items = items;
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(items, null, 2));
    renameSync(tmp, this.path);
    this.publish({ type: "working", items });
  }
}

function load(path: string): WorkingEntry[] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return Array.isArray(parsed) ? (parsed as WorkingEntry[]) : [];
  } catch {
    return []; // нет файла или испорчен: набор не критичен, начинаем с пустого
  }
}
