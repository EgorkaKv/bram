import type { ConfigOption } from "@bram/protocol";
import { For } from "solid-js";

/** Настройки сессии от агента (режим разрешений, модель, ...) как компактные селекты. */
export function ConfigBar(props: { config: ConfigOption[]; onChange: (configId: string, value: string) => void }) {
  return (
    <div class="config-bar">
      <For each={props.config}>
        {(opt) => (
          <label class="config" title={opt.name}>
            <span>{opt.name}</span>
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
    </div>
  );
}
