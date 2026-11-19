import type { PermissionRequest } from "@bram/protocol";
import { createSignal, For, Show } from "solid-js";
import { api } from "../api.ts";

export function PermissionCard(props: { request: PermissionRequest }) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string>();

  const answer = async (optionId?: string) => {
    setBusy(true);
    setError(undefined);
    try {
      await api.answerPermission(props.request.id, optionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <div class="permission">
      <div class="permission-head">
        <span class="permission-label">Агент спрашивает разрешение</span>
        <Show when={props.request.kind}>
          <span class="badge">{props.request.kind}</span>
        </Show>
      </div>
      <div class="permission-title">{props.request.title}</div>
      <Show when={props.request.input}>
        <details>
          <summary>Подробности</summary>
          <pre class="tool-io">{props.request.input}</pre>
        </details>
      </Show>
      <div class="permission-actions">
        <For each={props.request.options}>
          {(o) => (
            <button
              class={`btn ${o.kind.startsWith("allow") ? "primary" : "danger"}`}
              disabled={busy()}
              onClick={() => void answer(o.id)}
            >
              {o.name}
            </button>
          )}
        </For>
      </div>
      <Show when={error()}>
        <div class="composer-error">{error()}</div>
      </Show>
    </div>
  );
}
