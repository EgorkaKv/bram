import { createSignal, type JSX, Show } from "solid-js";

/**
 * Поле ввода сообщения агенту (как в Claude Code для VS Code): текст сверху,
 * внизу полоса настроек (children) и кнопка ↑ / ■.
 * Enter — отправить, Shift+Enter — новая строка. Пока onSend не завершён, поле заблокировано.
 */
export function Composer(props: {
  placeholder: string;
  onSend: (text: string) => Promise<unknown>;
  busy?: boolean;
  onStop?: () => void;
  autofocus?: boolean;
  children?: JSX.Element;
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
        <div class="error-text composer-error">{error()}</div>
      </Show>
      <textarea
        ref={(el) => props.autofocus && queueMicrotask(() => el.focus())}
        rows={2}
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
      <div class="composer-bar">
        {props.children}
        <span class="grow" />
        <Show when={props.busy && props.onStop}>
          <button class="send stop" onClick={() => props.onStop?.()} title="Прервать текущий ход агента">
            ■
          </button>
        </Show>
        <button class="send" disabled={sending() || !text().trim()} onClick={() => void send()} title="Отправить (Enter)">
          {sending() ? "…" : "↑"}
        </button>
      </div>
    </div>
  );
}
