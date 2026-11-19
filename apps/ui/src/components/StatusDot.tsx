import type { LiveStatus } from "@bram/protocol";
import { Show } from "solid-js";
import { isActive } from "../time.ts";

const TITLES: Record<LiveStatus | "recent", string> = {
  starting: "Подключается",
  running: "Агент работает",
  "awaiting-permission": "Ждёт твоего решения",
  idle: "Подключена, ждёт сообщения",
  error: "Ошибка",
  recent: "Активна в другом окне",
};

/**
 * Статус сессии/проекта: живой статус из демона, а если сессия не подключена —
 * признак недавней активности по логу (например, идёт в VS Code).
 */
export function StatusDot(props: { status?: LiveStatus; updatedAt?: string }) {
  const kind = (): LiveStatus | "recent" | undefined =>
    props.status ?? (props.updatedAt && isActive(props.updatedAt) ? "recent" : undefined);
  return (
    <Show when={kind()}>
      {(k) => <span class={`dot ${k()}`} title={TITLES[k()]} />}
    </Show>
  );
}

/** Какой статус показать для группы сессий: самый требовательный к вниманию. */
export function dominantStatus(statuses: LiveStatus[]): LiveStatus | undefined {
  const order: LiveStatus[] = ["awaiting-permission", "error", "running", "starting", "idle"];
  return order.find((s) => statuses.includes(s));
}
