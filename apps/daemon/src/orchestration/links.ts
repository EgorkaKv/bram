import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildSession } from "@bram/protocol";
import { bramHome } from "../util/home.ts";

interface LinksFile {
  version: 1;
  /** sessionId дирижёра → когда назначен. */
  conductors: Record<string, { createdAt: string }>;
  /** sessionId суб-сессии → связь с дирижёром. */
  children: Record<string, ChildSession>;
}

/**
 * Первое собственное хранилище Bram: кто дирижёр и какие у него суб-сессии.
 * Агенты этого не знают, поэтому храним сами. Маленький JSON, пишется целиком
 * через временный файл (атомарно), читается один раз при старте.
 */
export class LinkStore {
  private readonly path: string;
  private data: LinksFile;

  constructor(dir = bramHome()) {
    this.path = join(dir, "orchestration.json");
    this.data = load(this.path);
  }

  isConductor(sessionId: string): boolean {
    return sessionId in this.data.conductors;
  }

  markConductor(sessionId: string): void {
    if (this.isConductor(sessionId)) return;
    this.data.conductors[sessionId] = { createdAt: new Date().toISOString() };
    this.save();
  }

  child(sessionId: string): ChildSession | undefined {
    return this.data.children[sessionId];
  }

  childrenOf(parentId: string): ChildSession[] {
    return Object.values(this.data.children)
      .filter((c) => c.parentId === parentId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  addChild(link: ChildSession): void {
    this.data.children[link.sessionId] = link;
    this.save();
  }

  private save(): void {
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    renameSync(tmp, this.path);
  }
}

function load(path: string): LinksFile {
  const empty: LinksFile = { version: 1, conductors: {}, children: {} };
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return empty;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<LinksFile>;
    return { version: 1, conductors: parsed.conductors ?? {}, children: parsed.children ?? {} };
  } catch (err) {
    // Не затираем испорченный файл молча: откладываем его рядом.
    renameSync(path, `${path}.broken-${Date.now()}`);
    console.warn(`orchestration.json повреждён, начинаю с пустого: ${String(err)}`);
    return empty;
  }
}
