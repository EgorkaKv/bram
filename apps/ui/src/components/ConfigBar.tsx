import type { ConfigOption } from "@bram/protocol";
import { For } from "solid-js";

/** Настройки сессии от агента (режим разрешений, модель, …): тихие селекты в полосе поля ввода. */
export function ConfigBar(props: { config: ConfigOption[]; onChange: (configId: string, value: string) => void }) {
  return (
    <For each={props.config}>
      {(opt) => (
        <label class="select" title={opt.name}>
          <select value={opt.currentValue} onChange={(e) => props.onChange(opt.id, e.currentTarget.value)}>
            <For each={opt.options}>
              {(o) => (
                <option value={o.value} title={o.description}>
                  {o.name}
                </option>
              )}
            </For>
          </select>
        </label>
      )}
    </For>
  );
}
