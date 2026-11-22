import { Show } from "solid-js";
import { canUnload, unload } from "../workspace.ts";

/**
 * «выгрузить» у загруженной простаивающей сессии: закрыть её в агенте и освободить
 * память. Span, а не button: строки папок сами являются кнопками.
 */
export function UnloadButton(props: { sessionId: string; class: string }) {
  return (
    <Show when={canUnload(props.sessionId)}>
      <span
        class={props.class}
        role="button"
        title="Выгрузить из памяти: процесс агента закроется, история останется. Следующее сообщение подключит сессию снова"
        onClick={(e) => {
          e.stopPropagation();
          void unload(props.sessionId);
        }}
      >
        выгрузить
      </span>
    </Show>
  );
}
