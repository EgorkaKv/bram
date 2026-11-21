import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { InboxItem, LiveSession, LiveStatus, ServerEvent } from "@bram/protocol";
import type { SourceRegistry } from "../sources/registry.ts";
import { bramHome } from "../util/home.ts";

const MAX_ITEMS = 200;
const PREVIEW = 400;
const BUSY: ReadonlySet<LiveStatus> = new Set(["running", "awaiting-permission"]);

/**
 * «Входящие»: что ждёт внимания человека. Собирается из живых событий демона,
 * хранится в ~/.bram/inbox.json — чтобы окно и браузер видели одно и то же
 * и прочитанное не всплывало после перезапуска. Это состояние внимания человека,
 * а не лог работы агентов: на сессию — не больше одной записи.
 */
export class Inbox {
  private readonly path: string;
  private items: InboxItem[];
  private readonly lastStatus = new Map<string, LiveStatus>();

  constructor(
    private readonly registry: SourceRegistry,
    private readonly publish: (event: ServerEvent) => void,
    dir = bramHome(),
  ) {
    this.path = join(dir, "inbox.json");
    this.items = load(this.path);
  }

  list(): InboxItem[] {
    return this.items;
  }

  dismiss(id: string): void {
    this.update(this.items.filter((i) => i.id !== id));
  }

  /** Человек открыл сессию — всё по ней прочитано. */
  dismissSession(sessionId: string): void {
    this.update(this.items.filter((i) => i.sessionId !== sessionId));
  }

  dismissAll(): void {
    this.update([]);
  }

  onEvent(event: ServerEvent): void {
    if (event.type === "live-changed") {
      const s = event.session;
      const prev = this.lastStatus.get(s.sessionId);
      this.lastStatus.set(s.sessionId, s.status);
      if (!prev || !BUSY.has(prev) || BUSY.has(s.status)) return;
      if (s.status === "error") void this.add(s, "error", s.error);
      // Отменённый ход человек остановил сам — сообщать не о чем.
      // Суб-сессии: результат забирает дирижёр, человека не дёргаем.
      else if (s.status === "idle" && s.stopReason !== "cancelled" && !s.parentId) void this.add(s, "done");
    } else if (event.type === "live-removed") {
      const prev = this.lastStatus.get(event.sessionId);
      this.lastStatus.delete(event.sessionId);
      if (event.reason && prev && BUSY.has(prev)) {
        void this.addRaw({ sessionId: event.sessionId, kind: "error", preview: event.reason });
      }
    }
  }

  private async add(s: LiveSession, kind: InboxItem["kind"], error?: string): Promise<void> {
    await this.addRaw({ sessionId: s.sessionId, projectId: s.projectId, kind, preview: error, conductor: s.conductor });
  }

  private async addRaw(p: {
    sessionId: string;
    projectId?: string;
    kind: InboxItem["kind"];
    preview?: string;
    conductor?: boolean;
  }): Promise<void> {
    const projectId = p.projectId ?? this.items.find((i) => i.sessionId === p.sessionId)?.projectId ?? "";
    let title = "Сессия";
    let preview = p.preview;
    if (projectId) {
      const detail = await this.registry.readSession(projectId, p.sessionId, { limit: 50 }).catch(() => null);
      if (detail) {
        title = detail.summary.title;
        if (!preview) preview = [...detail.items].reverse().find((i) => i.kind === "assistant")?.text;
      }
    }
    const item: InboxItem = {
      id: crypto.randomUUID(),
      kind: p.kind,
      sessionId: p.sessionId,
      projectId,
      title,
      preview: preview && (preview.length > PREVIEW ? `${preview.slice(0, PREVIEW)}…` : preview),
      conductor: p.conductor || undefined,
      createdAt: new Date().toISOString(),
    };
    // Одна запись на сессию: новая заменяет старую.
    this.update([item, ...this.items.filter((i) => i.sessionId !== p.sessionId)].slice(0, MAX_ITEMS));
  }

  private update(items: InboxItem[]): void {
    if (items.length === this.items.length && items.every((x, i) => x === this.items[i])) return;
    this.items = items;
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(items, null, 2));
    renameSync(tmp, this.path);
    this.publish({ type: "inbox", items });
  }
}

function load(path: string): InboxItem[] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return Array.isArray(parsed) ? (parsed as InboxItem[]) : [];
  } catch {
    return []; // нет файла или испорчен: «Входящие» не критичны, начинаем с пустых
  }
}
