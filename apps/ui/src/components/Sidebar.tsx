import type { ProjectSummary } from "@bram/protocol";
import { createEffect, createMemo, createResource, createSignal, For, on, Show } from "solid-js";
import { api } from "../api.ts";
import type { Selection } from "../App.tsx";
import { connected, debounce, live, onLiveEvent } from "../live.ts";
import { reconciled } from "../reconciled.ts";
import { ago } from "../time.ts";
import { dominantStatus, StatusDot } from "./StatusDot.tsx";

const EXPANDED_KEY = "bram.expanded";
const SESSIONS_PREVIEW = 15;

export function Sidebar(props: { selection: Selection | null; onSelect: (s: Selection) => void }) {
  const [projects, { refetch }] = createResource(api.projects, { storage: reconciled });
  const [filter, setFilter] = createSignal("");
  const [expanded, setExpanded] = createSignal<Set<string>>(
    new Set(JSON.parse(localStorage.getItem(EXPANDED_KEY) ?? "[]") as string[]),
  );

  const refetchSoon = debounce(() => void refetch(), 1000);
  onLiveEvent(() => refetchSoon());

  const setOpen = (id: string, open: boolean) => {
    const next = new Set(expanded());
    if (open) next.add(id);
    else next.delete(id);
    setExpanded(next);
    localStorage.setItem(EXPANDED_KEY, JSON.stringify([...next]));
  };

  // Выбранная сессия всегда видна в дереве (например, только что созданная).
  createEffect(
    on(
      () => props.selection?.projectId,
      (id) => id && !expanded().has(id) && setOpen(id, true),
    ),
  );

  const visible = createMemo(() => {
    const q = filter().trim().toLowerCase();
    const list = projects.latest ?? [];
    return q ? list.filter((p) => `${p.name} ${p.cwd}`.toLowerCase().includes(q)) : list;
  });

  /** «Входящие»: сессии, которые ждут решения человека. */
  const waiting = createMemo(() => {
    const ids = new Set(Object.values(live.permissions).map((p) => p.sessionId));
    return Object.values(live.sessions).filter((s) => ids.has(s.sessionId));
  });

  const openNextWaiting = () => {
    const s = waiting()[0];
    if (s) props.onSelect({ projectId: s.projectId, sessionId: s.sessionId });
  };

  return (
    <aside class="sidebar">
      <header class="sidebar-header">
        <span class="logo">Bram</span>
        <div class="header-right">
          <Show when={waiting().length > 0}>
            <button class="inbox" onClick={openNextWaiting} title="Открыть сессию, которая ждёт решения">
              ждут тебя: {waiting().length}
            </button>
          </Show>
          <span
            class={`conn ${connected() ? "on" : "off"}`}
            title={connected() ? "Демон подключён" : "Нет связи с демоном"}
          />
        </div>
      </header>
      <input
        class="filter"
        placeholder="Фильтр проектов…"
        value={filter()}
        onInput={(e) => setFilter(e.currentTarget.value)}
      />
      <Show when={projects.error}>
        <div class="error">Демон недоступен. Запустите `bun run dev`.</div>
      </Show>
      <nav class="tree">
        <For each={visible()}>
          {(project) => (
            <ProjectNode
              project={project}
              open={expanded().has(project.id)}
              onToggle={() => setOpen(project.id, !expanded().has(project.id))}
              selection={props.selection}
              onSelect={props.onSelect}
            />
          )}
        </For>
      </nav>
    </aside>
  );
}

function ProjectNode(props: {
  project: ProjectSummary;
  open: boolean;
  onToggle: () => void;
  selection: Selection | null;
  onSelect: (s: Selection) => void;
}) {
  const [showAll, setShowAll] = createSignal(false);
  const [sessions, { refetch }] = createResource(
    () => (props.open ? props.project.id : false),
    (id) => api.sessions(id),
    { storage: reconciled },
  );

  const refetchSoon = debounce(() => void refetch(), 500);
  // eslint-disable-next-line solid/reactivity -- обработчик события: props читаются в момент события
  onLiveEvent((e) => {
    if (props.open && "projectId" in e && e.projectId === props.project.id) refetchSoon();
  });

  const shown = createMemo(() => {
    const list = sessions.latest ?? [];
    return showAll() ? list : list.slice(0, SESSIONS_PREVIEW);
  });

  const projectStatus = () =>
    dominantStatus(
      Object.values(live.sessions)
        .filter((s) => s.projectId === props.project.id)
        .map((s) => s.status),
    );

  const isSelected = (sessionId: string | null) =>
    props.selection?.projectId === props.project.id && props.selection?.sessionId === sessionId;

  return (
    <div class="project">
      <div class="project-row" classList={{ selected: isSelected(null) }}>
        <button class="project-toggle" onClick={() => props.onToggle()} title={props.project.cwd}>
          <span class="chevron">{props.open ? "▾" : "▸"}</span>
          <StatusDot status={projectStatus()} updatedAt={props.project.updatedAt} />
          <span class="project-name">{props.project.name}</span>
          <span class="meta">{props.project.sessionCount}</span>
        </button>
        <button
          class="icon-btn"
          title="Новая сессия в этом проекте"
          onClick={() => props.onSelect({ projectId: props.project.id, sessionId: null })}
        >
          +
        </button>
      </div>
      <Show when={props.open}>
        <div class="sessions">
          <For each={shown()}>
            {(s) => (
              <button
                class="session-row"
                classList={{ selected: isSelected(s.id) }}
                onClick={() => props.onSelect({ projectId: s.projectId, sessionId: s.id })}
                title={s.lastPrompt ?? s.title}
              >
                <StatusDot status={live.sessions[s.id]?.status} updatedAt={s.updatedAt} />
                <span class="session-title">{s.title}</span>
                <span class="meta">{ago(s.updatedAt)}</span>
              </button>
            )}
          </For>
          <Show when={!showAll() && (sessions.latest?.length ?? 0) > SESSIONS_PREVIEW}>
            <button class="more" onClick={() => setShowAll(true)}>
              ещё {(sessions.latest?.length ?? 0) - SESSIONS_PREVIEW}
            </button>
          </Show>
        </div>
      </Show>
    </div>
  );
}
