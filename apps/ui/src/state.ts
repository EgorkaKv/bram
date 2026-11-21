import { inboxFor, live, permissionsFor } from "./live.ts";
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
  | "recent" // идёт в другом окне (по логу), Bram не подключён — спокойный серый
  | "idle"; // мой ход / ничего не происходит — пусто

export const STATE_TITLE: Record<UiState, string> = {
  awaiting: "Ждёт твоего решения",
  error: "Ошибка",
  done: "Готово — ещё не открыта",
  running: "Агент работает",
  recent: "Идёт в другом окне",
  idle: "",
};

/** Чем меньше, тем срочнее нужен человек. */
export const ATTENTION: Record<UiState, number> = {
  awaiting: 0,
  error: 1,
  done: 2,
  running: 3,
  recent: 4,
  idle: 5,
};

export function stateOf(sessionId: string, updatedAt?: string): UiState {
  if (permissionsFor(sessionId).length) return "awaiting";
  const s = live.sessions[sessionId];
  const inbox = inboxFor(sessionId);
  if (s?.status === "error" || inbox.some((i) => i.kind === "error")) return "error";
  if (s?.status === "awaiting-permission") return "awaiting";
  if (inbox.length) return "done";
  if (s?.status === "running" || s?.status === "starting") return "running";
  if (!s && updatedAt && isActive(updatedAt)) return "recent";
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
  if (s?.status === "running") return "Работает…";
  if (s?.status === "starting") return "Подключается…";
  return fallback?.replace(/\s+/g, " ") ?? "";
}
