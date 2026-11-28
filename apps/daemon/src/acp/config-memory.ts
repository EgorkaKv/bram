import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bramHome } from "../util/home.ts";

/** Сколько сессий помним: старые записи вытесняются. */
const MAX_SESSIONS = 2_000;

export interface RememberedConfig {
  /** configId → значение (модель, режим, усилие...). */
  values: Record<string, string>;
  /** Когда настройки последний раз менялись в Bram (ISO). Сравнивается со временем ответов в логе. */
  at: string;
}

/**
 * Настройки сессий, выбранные в Bram: ~/.bram/session-config.json.
 * Агент их при возобновлении (session/resume) не восстанавливает: Claude Code берёт
 * модель из settings.json, а усилие не пишет в лог вовсе. Храним последнее значение
 * каждой настройки по sessionId, чтобы вернуть его после выгрузки, падения адаптера
 * или перезапуска демона.
 */
export class ConfigMemory {
  private readonly path: string;
  private items: Record<string, RememberedConfig>;

  constructor(dir = bramHome()) {
    this.path = join(dir, "session-config.json");
    this.items = load(this.path);
  }

  get(sessionId: string): RememberedConfig | undefined {
    return this.items[sessionId];
  }

  record(sessionId: string, values: Record<string, string>): void {
    if (!Object.keys(values).length) return;
    const prev = this.items[sessionId];
    this.put(sessionId, { values: { ...prev?.values, ...values }, at: new Date().toISOString() });
  }

  /** Обновить время записи (настройки сменили посреди хода — ответы этого хода старше выбора). */
  touch(sessionId: string): void {
    const prev = this.items[sessionId];
    if (prev) this.put(sessionId, { values: prev.values, at: new Date().toISOString() });
  }

  /** Форк — новая сессия: начинает с настроек родителя. */
  copy(fromId: string, toId: string): void {
    const prev = this.items[fromId];
    if (prev) this.put(toId, { values: { ...prev.values }, at: prev.at });
  }

  private put(sessionId: string, item: RememberedConfig): void {
    delete this.items[sessionId];
    this.items[sessionId] = item; // в конец: порядок ключей = порядок обновления
    const ids = Object.keys(this.items);
    for (const id of ids.slice(0, Math.max(0, ids.length - MAX_SESSIONS))) delete this.items[id];
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.items, null, 2));
    renameSync(tmp, this.path);
  }
}

function load(path: string): Record<string, RememberedConfig> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, RememberedConfig>)
      : {};
  } catch {
    return {}; // нет файла или испорчен: без памяти сессия просто возобновится как раньше
  }
}
