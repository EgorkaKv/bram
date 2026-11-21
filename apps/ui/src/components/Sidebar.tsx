import type { ProjectSummary, SessionSummary } from "@bram/protocol";
import { createEffect, createMemo, createResource, createSignal, For, on, Show } from "solid-js";
import { api } from "../api.ts";
import type { Selection } from "../App.tsx";
import { connected, debounce, inboxCount, live, onLiveEvent } from "../live.ts";
import { reconciled } from "../reconciled.ts";
import { ago } from "../time.ts";
import { dominantStatus, StatusDot } from "./StatusDot.tsx";

const EXPANDED_KEY = "bram.expanded";
const SESSIONS_PREVIEW = 15;

export function Sidebar(props: {
  selection: Selection | null;
  inboxOpen: boolean;
  onSelect: (s: Selection) => void;
  onOpenInbox: () => void;
}) {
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

  const permissionCount = () => Object.keys(live.permissions).length;

  return (
    <aside class="sidebar">
      <header class="sidebar-header">
        <span class="logo">Bram</span>
        <div class="header-right">
          <span
            class={`conn ${connected() ? "on" : "off"}`}
            title={connected() ? "Демон подключён" : "Нет связи с демоном"}
          />
        </div>
      </header>
      <button
        class="inbox-row"
        classList={{ selected: props.inboxOpen }}
        onClick={() => props.onOpenInbox()}
        title="Разрешения, готовые ответы и ошибки"
      >
        <span class="inbox-icon">✉</span>
        <span class="inbox-label">Входящие</span>
        <Show when={inboxCount() > 0}>
          <span class="inbox-count" classList={{ urgent: permissionCount() > 0 }}>
            {inboxCount()}
          </span>
        </Show>
      </button>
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

  /** Дети, чей дирижёр в этом же проекте, рисуются под ним, а не в общем списке. */
  const tree = createMemo(() => {
    const list = sessions.latest ?? [];
    const ids = new Set(list.map((s) => s.id));
    const children = new Map<string, SessionSummary[]>();
    const roots: SessionSummary[] = [];
    for (const s of list) {
      if (s.parentId && ids.has(s.parentId)) {
        const group = children.get(s.parentId);
        if (group) group.push(s);
        else children.set(s.parentId, [s]);
      } else roots.push(s);
    }
    return { roots, children };
  });

  const shown = createMemo(() => {
    const roots = tree().roots;
    return showAll() ? roots : roots.slice(0, SESSIONS_PREVIEW);
  });
  const childrenOf = (id: string) => tree().children.get(id) ?? [];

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
              <>
                <SessionRow
                  session={s}
                  selected={isSelected(s.id)}
                  onSelect={props.onSelect}
                  foreignChild={!!s.parentId}
                />
                <Show when={childrenOf(s.id).length > 0}>
                  <div class="session-children">
                    <For each={childrenOf(s.id)}>
                      {(c) => <SessionRow session={c} selected={isSelected(c.id)} onSelect={props.onSelect} />}
                    </For>
                  </div>
                </Show>
              </>
            )}
          </For>
          <Show when={!showAll() && tree().roots.length > SESSIONS_PREVIEW}>
            <button class="more" onClick={() => setShowAll(true)}>
              ещё {tree().roots.length - SESSIONS_PREVIEW}
            </button>
          </Show>
        </div>
      </Show>
    </div>
  );
}

function SessionRow(props: {
  session: SessionSummary;
  selected: boolean;
  onSelect: (s: Selection) => void;
  /** Суб-сессия, чей дирижёр в другом проекте: вложить некуда, ставим метку. */
  foreignChild?: boolean;
}) {
  return (
    <button
      class="session-row"
      classList={{ selected: props.selected }}
      onClick={() => props.onSelect({ projectId: props.session.projectId, sessionId: props.session.id })}
      title={props.session.lastPrompt ?? props.session.title}
    >
      <StatusDot status={live.sessions[props.session.id]?.status} updatedAt={props.session.updatedAt} />
      <Show when={props.session.conductor}>
        <span class="tag conductor" title="Дирижёр: управляет суб-сессиями">
          ♫
        </span>
      </Show>
      <Show when={props.foreignChild}>
        <span class="tag" title="Суб-сессия дирижёра из другого проекта">
          суб
        </span>
      </Show>
      <span class="session-title">{props.session.title}</span>
      <span class="meta">{ago(props.session.updatedAt)}</span>
    </button>
  );
}
