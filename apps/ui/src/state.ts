import { inboxFor, live, permissionsFor, released } from "./live.ts";
import { isActive } from "./time.ts";

/**
 * Состояние сессии с точки зрения человека (docs/design/ui.md, «Словарь состояний»).
 * Цвет = нужен ты; «работает» отличается от «мой ход» движением, а не цветом.
 */
export type UiState =
  | "awaiting" // ждёт разрешения — оранжевый
  | "error" // ошибка — красный
  | "done" // готово, не открыто (запись «Входящих») — белая точка
  | "running" // агент работает — вращающаяся дуга
  | "loaded" // подключена и ждёт тебя: держит процесс агента в памяти — пустое кольцо
  | "recent" // идёт в другом окне (по логу), Bram не подключён — спокойный серый
  | "idle"; // мой ход / ничего не происходит — пусто

export const STATE_TITLE: Record<UiState, string> = {
  awaiting: "Ждёт твоего решения",
  error: "Ошибка",
  done: "Готово — ещё не открыта",
  running: "Агент работает",
  loaded: "Загружена: процесс агента держит сессию в памяти (~200 МБ). Можно выгрузить — история останется",
  recent: "Идёт в другом окне",
  idle: "",
};

/** Чем меньше, тем срочнее нужен человек. */
export const ATTENTION: Record<UiState, number> = {
  awaiting: 0,
  error: 1,
  done: 2,
  running: 3,
  loaded: 4,
  recent: 5,
  idle: 6,
};

export function stateOf(sessionId: string, updatedAt?: string): UiState {
  if (permissionsFor(sessionId).length) return "awaiting";
  const s = live.sessions[sessionId];
  const inbox = inboxFor(sessionId);
  if (s?.status === "error" || inbox.some((i) => i.kind === "error")) return "error";
  if (s?.status === "awaiting-permission") return "awaiting";
  if (inbox.length) return "done";
  if (s?.status === "running" || s?.status === "starting") return "running";
  if (s) return "loaded";
  if (!s && updatedAt && activeElsewhere(sessionId, updatedAt)) return "recent";
  return "idle";
}

/** Срочное: нужен человек прямо сейчас. */
export const isUrgent = (state: UiState) => ATTENTION[state] <= 2;

/** Подпись «что происходит / чем кончилось» для карточек. */
export function stateLine(sessionId: string, fallback?: string): string {
  const perm = permissionsFor(sessionId)[0];
  if (perm) return `Разрешить? ${perm.title}`;
  const s = live.sessions[sessionId];
  if (s?.error) return s.error;
  const item = inboxFor(sessionId)[0];
  if (item?.preview) return item.preview.replace(/\s+/g, " ");
  if (s?.status === "running") return s.activity ?? "Работает…";
  if (s?.status === "starting") return "Подключается…";
  return fallback?.replace(/\s+/g, " ") ?? "";
}

/** Запас на последние записи в лог после отключения от Bram. */
const RELEASE_GRACE_MS = 10_000;

/**
 * Лог свежий, а Bram к сессии не подключён: её ведёт другой клиент (VS Code, терминал).
 * Если Bram сам только что отпустил сессию, свежесть лога — его собственная.
 */
export function activeElsewhere(sessionId: string, updatedAt: string): boolean {
  if (live.sessions[sessionId] || !isActive(updatedAt)) return false;
  const at = released[sessionId];
  return !(at && Date.parse(updatedAt) <= at + RELEASE_GRACE_MS);
}
