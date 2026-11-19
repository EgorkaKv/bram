import { createSignal, Show } from "solid-js";

/**
 * Поле ввода сообщения агенту. Enter — отправить, Shift+Enter — новая строка.
 * onSend возвращает промис: пока он не завершён, поле заблокировано.
 */
export function Composer(props: {
  placeholder: string;
  onSend: (text: string) => Promise<unknown>;
  busy?: boolean;
  onStop?: () => void;
  autofocus?: boolean;
}) {
  const [text, setText] = createSignal("");
  const [sending, setSending] = createSignal(false);
  const [error, setError] = createSignal<string>();

  const send = async () => {
    const value = text().trim();
    if (!value || sending()) return;
    setSending(true);
    setError(undefined);
    try {
      await props.onSend(value);
      setText("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  return (
    <div class="composer">
      <Show when={error()}>
        <div class="composer-error">{error()}</div>
      </Show>
      <div class="composer-row">
        <textarea
          ref={(el) => props.autofocus && queueMicrotask(() => el.focus())}
          rows={3}
          placeholder={props.placeholder}
          value={text()}
          disabled={sending()}
          onInput={(e) => setText(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <div class="composer-actions">
          <Show when={props.busy && props.onStop}>
            <button class="btn danger" onClick={() => props.onStop?.()} title="Прервать текущий ход агента">
              Стоп
            </button>
          </Show>
          <button class="btn primary" disabled={sending() || !text().trim()} onClick={() => void send()}>
            {sending() ? "…" : "Отправить"}
          </button>
        </div>
      </div>
    </div>
  );
}
