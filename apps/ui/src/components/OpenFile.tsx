import { createSignal, Show } from "solid-js";
import { globalShortcuts } from "../files.ts";
import { type OpenFileFn, Shortcuts } from "./ProjectFiles.tsx";

/**
 * «Открыть файл…»: любой текстовый файл этого компьютера по абсолютному пути (`~` —
 * домашняя папка) и ярлыки общих настроек Claude. Самостоятельный компонент.
 */
export function OpenFile(props: { onOpenFile: OpenFileFn }) {
  const [open, setOpen] = createSignal(false);
  const [path, setPath] = createSignal("");
  const pick: OpenFileFn = (file, e) => {
    props.onOpenFile(file, e);
    setOpen(false);
    setPath("");
  };
  return (
    <div class="add-project">
      <button class="row muted-row" onClick={() => setOpen(!open())}>
        <span class="mark">⌕</span>
        <span class="text">
          <span class="title">Открыть файл…</span>
        </span>
      </button>
      <Show when={open()}>
        <div class="menu">
          <input
            class="filter"
            ref={(el) => queueMicrotask(() => el.focus())}
            placeholder="Путь к файлу: C:\…, ~/.claude/…"
            value={path()}
            onInput={(e) => setPath(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && path().trim()) pick({ hostId: null, path: path().trim().replace(/^(["'])(.*)\1$/, "$2") });
              else if (e.key === "Escape") {
                e.preventDefault();
                setOpen(false);
              }
            }}
          />
          <Shortcuts hostId={null} list={globalShortcuts()} onOpenFile={pick} />
        </div>
      </Show>
    </div>
  );
}
