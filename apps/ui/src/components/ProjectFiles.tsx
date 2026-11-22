import { createResource, createSignal, For, Show } from "solid-js";
import { api } from "../api.ts";
import { hostOfProject } from "../hosts.ts";
import { type FileRef, joinPath, projectCwd, projectShortcuts, type Shortcut } from "../files.ts";

export type OpenFileFn = (file: FileRef, e?: MouseEvent) => void;

/**
 * «Файлы» проекта: ярлыки настроек Claude и CLAUDE.md (только существующие) и дерево
 * папки проекта с ленивым раскрытием. Самостоятельный компонент: сейчас живёт в строке
 * проекта панели папок, потом переедет в настраиваемое пространство.
 */
export function ProjectFiles(props: { projectId: string; onOpenFile: OpenFileFn }) {
  const hostId = () => hostOfProject(props.projectId);
  const [cwd] = createResource(() => props.projectId, projectCwd);
  return (
    <div class="files-panel">
      <Show
        when={cwd()}
        fallback={<div class="files-note dim">{cwd.loading ? "Загрузка…" : "Папка проекта пока неизвестна"}</div>}
      >
        {(root) => (
          <>
            <Shortcuts hostId={hostId()} list={projectShortcuts(props.projectId, root())} onOpenFile={props.onOpenFile} />
            <FileTree hostId={hostId()} root={root()} onOpenFile={props.onOpenFile} />
          </>
        )}
      </Show>
    </div>
  );
}

/** Ярлыки: показываются только существующие файлы, кроме settings.local.json — его можно создать. */
export function Shortcuts(props: { hostId: string | null; list: Shortcut[]; onOpenFile: OpenFileFn }) {
  const [existing] = createResource(
    () => ({ host: props.hostId, paths: props.list.map((s) => s.path) }),
    ({ host, paths }) => api.files.exists(host, paths).catch(() => ({}) as Record<string, string>),
  );
  const shown = () =>
    props.list.flatMap((s) => {
      const path = existing()?.[s.path];
      if (path) return [{ ...s, path, missing: false }];
      return s.path.endsWith("settings.local.json") && existing() ? [{ ...s, missing: true }] : [];
    });
  return (
    <Show when={shown().length}>
      <div class="files-shortcuts">
        <For each={shown()}>
          {(s) => (
            <button
              class="row file-row"
              classList={{ muted: s.missing }}
              title={s.missing ? `${s.hint} — файла нет, можно создать` : `${s.hint}\n${s.path}`}
              onClick={(e) => props.onOpenFile({ hostId: props.hostId, path: s.path }, e)}
            >
              <span class="mark">{s.missing ? "+" : "⚙"}</span>
              <span class="text">
                <span class="title">{s.label}</span>
              </span>
            </button>
          )}
        </For>
      </div>
    </Show>
  );
}

/** Дерево папки: подпапки грузятся при раскрытии; node_modules и .git скрыты демоном. */
export function FileTree(props: { hostId: string | null; root: string; onOpenFile: OpenFileFn }) {
  return (
    <div class="file-tree">
      <Dir hostId={props.hostId} dir={props.root} depth={0} onOpenFile={props.onOpenFile} />
    </div>
  );
}

function Dir(props: { hostId: string | null; dir: string; depth: number; onOpenFile: OpenFileFn }) {
  const [listing] = createResource(
    () => ({ host: props.hostId, dir: props.dir }),
    ({ host, dir }) => api.files.list(host, dir),
  );
  const pad = (extra = 0) => ({ "padding-left": `${8 + (props.depth + extra) * 12}px` });
  return (
    <>
      <Show when={listing.loading && !listing.latest}>
        <div class="row file-row muted" style={pad(1)}>
          <span class="text">
            <span class="title">…</span>
          </span>
        </div>
      </Show>
      <Show when={listing.error as unknown}>
        {(err) => (
          <div class="row file-row error-text" style={pad(1)} title={String((err() as Error).message ?? err())}>
            <span class="text">
              <span class="title">{String((err() as Error).message ?? err())}</span>
            </span>
          </div>
        )}
      </Show>
      <For each={listing.latest?.entries ?? []}>
        {(entry) => {
          const path = joinPath(props.dir, entry.name);
          if (!entry.dir) {
            return (
              <button
                class="row file-row"
                style={pad()}
                title={path}
                onClick={(e) => props.onOpenFile({ hostId: props.hostId, path }, e)}
              >
                <span class="file-chev" />
                <span class="text">
                  <span class="title">{entry.name}</span>
                </span>
              </button>
            );
          }
          const [open, setOpen] = createSignal(false);
          return (
            <>
              <button class="row file-row" style={pad()} title={path} onClick={() => setOpen(!open())}>
                <span class="file-chev">
                  <span class="chev" classList={{ open: open() }}>
                    ›
                  </span>
                </span>
                <span class="text">
                  <span class="title">{entry.name}</span>
                </span>
              </button>
              <Show when={open()}>
                <Dir hostId={props.hostId} dir={path} depth={props.depth + 1} onOpenFile={props.onOpenFile} />
              </Show>
            </>
          );
        }}
      </For>
      <Show when={listing.latest?.truncated}>
        <div class="row file-row muted" style={pad(1)}>
          <span class="text">
            <span class="title">показаны не все файлы</span>
          </span>
        </div>
      </Show>
    </>
  );
}
