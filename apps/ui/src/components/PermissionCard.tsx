import type { PermissionRequest } from "@bram/protocol";
import { createSignal, For, Show } from "solid-js";
import { api } from "../api.ts";

/**
 * Запрос разрешения. compact — для карточек пульта: заголовок и кнопки, без подробностей.
 * Кнопки — варианты, которые прислал агент.
 */
export function PermissionCard(props: { request: PermissionRequest; compact?: boolean }) {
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
    <div class="perm" classList={{ compact: props.compact }}>
      <div class="perm-head">
        <Show when={props.request.kind}>
          <b>{props.request.kind}</b>
        </Show>
        <span class="perm-title" title={props.request.title}>
          {props.request.title}
        </span>
      </div>
      <Show when={!props.compact && props.request.input}>
        <details class="perm-details">
          <summary>Подробности</summary>
          <pre class="io">{props.request.input}</pre>
        </details>
      </Show>
      <div class="perm-actions">
        <For each={props.request.options}>
          {(o) => (
            <button
              class={`btn ${o.kind.startsWith("allow") ? (o.kind === "allow_once" ? "primary" : "") : "danger"}`}
              disabled={busy()}
              onClick={() => void answer(o.id)}
            >
              {o.name}
            </button>
          )}
        </For>
      </div>
      <Show when={error()}>
        <div class="error-text">{error()}</div>
      </Show>
    </div>
  );
}
