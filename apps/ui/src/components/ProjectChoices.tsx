import { createSignal, For, Show } from "solid-js";
import { api } from "../api.ts";
import type { OpenFn } from "../App.tsx";
import { hosts } from "../hosts.ts";
import { folderDraft, showProject, useProjectChoices } from "../workspace.ts";

/** Похоже на абсолютный путь: /…, ~/…, C:\…, UNC \\сервер\…; можно в кавычках. */
const PATH_RE = /^["']?(~([\\/]|$)|\/|[A-Za-z]:[\\/]|\\\\)/;
const WINDOWS_PATH_RE = /^["']?[A-Za-z]:/;

/**
 * Список в «+ Проект»: проекты всех хостов (выбор — показать проект с его историей),
 * папки без сессий (выбор — черновик первой сессии в этой папке) и, если в фильтр
 * вставлен абсолютный путь, — первая сессия в любой папке по этому пути на выбранном хосте.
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
  /** Ошибка проверки пути — показывается, пока путь в фильтре тот же. */
  const [pathError, setPathError] = createSignal<{ path: string; message: string }>();
  const path = () => (PATH_RE.test(props.filter.trim()) ? props.filter.trim() : "");
  /** Где можно открыть путь: этот компьютер и удалённые хосты на связи (путь C:\… — только Windows). */
  const targets = () => [
    { host: null as string | null, name: "этот компьютер" },
    ...hosts()
      .filter((h) => h.status === "online" && h.hostId)
      .filter((h) => !WINDOWS_PATH_RE.test(path()) || !h.platform || h.platform === "win32")
      .map((h) => ({ host: h.hostId as string | null, name: h.name })),
  ];
  const startIn = async (host: string | null) => {
    const target = path();
    setPathError(undefined);
    try {
      const folder = await api.addFolder(host, target);
      props.onOpen(folderDraft(folder));
      props.onDone();
    } catch (err) {
      setPathError({ path: target, message: err instanceof Error ? err.message : String(err) });
    }
  };
  return (
    <>
      <Show when={path()}>
        <For each={targets()}>
          {(t) => (
            <button
              class={props.rowClass}
              title={`Проверить папку и открыть черновик первой сессии (${t.name})`}
              onClick={() => void startIn(t.host)}
            >
              <span class="title">Начать сессию в {path()}</span>
              <span class="time">{t.name}</span>
            </button>
          )}
        </For>
        <Show when={pathError()?.path === path() && pathError()}>
          {(e) => <div class="error-text">{e().message}</div>}
        </Show>
      </Show>
      <For
        each={choices.projects()}
        fallback={
          <Show when={!path()}>
            <div class="calm">
              {choices.loading() ? "Загрузка…" : "Нет проектов. Можно вставить полный путь к любой папке"}
            </div>
          </Show>
        }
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
