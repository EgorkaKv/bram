import type { HostInfo } from "@bram/protocol";
import { For } from "solid-js";
import { hosts } from "../hosts.ts";

const STATUS: Record<HostInfo["status"], string> = {
  connecting: "подключается…",
  online: "на связи",
  offline: "демон не отвечает",
  error: "нет связи",
};

/** Удалённые хосты рядом с точкой связи: имя и состояние (красное — нет связи). */
export function HostBadges() {
  return (
    <For each={hosts()}>
      {(h) => (
        <span
          class={`host-badge ${h.status}`}
          title={`${h.name}: ${h.status === "error" && h.error ? h.error : STATUS[h.status]}`}
        >
          <span class={`conn ${h.status === "online" ? "on" : h.status === "connecting" ? "wait" : "off"}`} />
          {h.name}
        </span>
      )}
    </For>
  );
}
