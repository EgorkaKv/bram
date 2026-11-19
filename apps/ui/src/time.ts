import { createSignal } from "solid-js";

const [now, setNow] = createSignal(Date.now());
setInterval(() => setNow(Date.now()), 15_000);

export { now };

/** Сессия считается активной, если лог менялся в последние 2 минуты. */
export const ACTIVE_WINDOW_MS = 2 * 60_000;

export function isActive(iso: string): boolean {
  return now() - Date.parse(iso) < ACTIVE_WINDOW_MS;
}

export function ago(iso: string): string {
  const diff = Math.max(0, now() - Date.parse(iso));
  const min = Math.floor(diff / 60_000);
  if (min < 1) return "только что";
  if (min < 60) return `${min} мин`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} ч`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d} дн`;
  return new Date(iso).toLocaleDateString("ru-RU");
}
