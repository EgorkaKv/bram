import { For, Show } from "solid-js";
import type { OpenFn } from "../App.tsx";
import { folderDraft, showProject, useProjectChoices } from "../workspace.ts";

/**
 * Список в «+ Проект»: проекты всех хостов (выбор — показать проект с его историей) и
 * git-папки без сессий (выбор — черновик первой сессии в этой папке).
 */
export function ProjectChoices(props: {
  open: boolean;
  filter: string;
  rowClass?: string;
  onOpen: OpenFn;
  onDone: () => void;
}) {
  const choices = useProjectChoices(
    () => props.open,
    () => props.filter,
  );
  return (
    <>
      <For
        each={choices.projects()}
        fallback={<div class="calm">{choices.loading() ? "Загрузка…" : "Нет проектов"}</div>}
      >
        {(p) => (
          <button
            class={props.rowClass}
            title={p.cwd}
            onClick={() => {
              showProject(p.id);
              props.onDone();
            }}
          >
            <span class="title">{p.name}</span>
            <span class="time">{p.sessionCount}</span>
          </button>
        )}
      </For>
      <Show when={choices.folders().length}>
        <div class="calm add-heading">Папки без сессий — начать первую</div>
        <For each={choices.folders()}>
          {(f) => (
            <button
              class={props.rowClass}
              title={f.cwd}
              onClick={() => {
                props.onOpen(folderDraft(f));
                props.onDone();
              }}
            >
              <span class="title">{f.name}</span>
              <span class="time">+</span>
            </button>
          )}
        </For>
      </Show>
    </>
  );
}
