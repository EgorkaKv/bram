import type { SessionSummary, WorkingEntry } from "@bram/protocol";
import { createMemo, createSignal, For, type JSX, Show } from "solid-js";
import { createStore } from "solid-js/store";
import type { OpenFn } from "../App.tsx";
import { connected, live } from "../live.ts";
import { ATTENTION, isUrgent, stateOf, type UiState } from "../state.ts";
import { ago } from "../time.ts";
import { projectName, sessionTitle } from "../titles.ts";
import { drop, hideProject, isConductor, take, useChildren, useProjectSessions, workingProjects } from "../workspace.ts";
import { GitButton } from "./GitButton.tsx";
import { FilesButton } from "./FilesButton.tsx";
import { HistoryButton } from "./HistoryButton.tsx";
import { HostBadges } from "./HostBadges.tsx";
import { OpenFile } from "./OpenFile.tsx";
import { ProjectChoices } from "./ProjectChoices.tsx";
import { ProjectFiles } from "./ProjectFiles.tsx";
import { StatusDot } from "./StatusDot.tsx";
import { UnloadButton } from "./UnloadButton.tsx";

const RAIL_KEY = "bram.rail";
const FOLDERS_KEY = "bram.folders";
const HISTORY_PREVIEW = 30;

/**
 * Панель папок (вариант A песочницы) в режиме сессии: проекты с рабочими сессиями —
 * папки, внутри дерево (дирижёр → суб-сессии), история — по часам в строке проекта.
 * Все строки на одной сетке: метка состояния — заголовок — время. Сворачивается в полоску.
 */
export function Folders(props: { openIds: string[]; onOpen: OpenFn; onHome: () => void }) {
  const [rail, setRail] = createSignal(localStorage.getItem(RAIL_KEY) !== "0");
  /** Свёрнутые папки проектов (по умолчанию открыты), раскрытые дирижёры и истории. */
  const [folded, setFolded] = createStore<Record<string, boolean>>(
    JSON.parse(localStorage.getItem(FOLDERS_KEY) ?? "{}") as Record<string, boolean>,
  );
  const toggleFold = (key: string, value: boolean) => {
    setFolded(key, value);
    localStorage.setItem(FOLDERS_KEY, JSON.stringify(folded));
  };
  const setRailOpen = (open: boolean) => {
    setRail(open);
    localStorage.setItem(RAIL_KEY, open ? "1" : "0");
  };

  /** Самое срочное состояние среди рабочих сессий проекта (для свёрнутой папки и полоски). */
  const urgentOf = (pid: string): UiState | undefined => {
    const states = live.working.filter((w) => w.projectId === pid).map((w) => stateOf(w.sessionId));
    const best = states.sort((a, b) => ATTENTION[a] - ATTENTION[b])[0];
    return best && isUrgent(best) ? best : undefined;
  };

  return (
    <Show
      when={rail()}
      fallback={
        <div class="strip">
          <button class="icon" onClick={() => setRailOpen(true)} title="Развернуть панель">
            »
          </button>
          <For each={workingProjects()}>
            {(pid) => (
              <button
                class="strip-proj"
                title={projectName(pid)}
                onClick={() => {
                  toggleFold(pid, false);
                  setRailOpen(true);
                }}
              >
                {projectName(pid)[0]?.toUpperCase()}
                <Show when={urgentOf(pid)}>
                  {(st) => (
                    <span class="strip-dot">
                      <StatusDot state={st()} />
                    </span>
                  )}
                </Show>
              </button>
            )}
          </For>
        </div>
      }
    >
      <aside class="rail">
        <div class="rail-head">
          <button class="home" onClick={() => props.onHome()} title="Вернуться на пульт (Esc)">
            ← Пульт
          </button>
          <span class="grow" />
          <span
            class={`conn ${connected() ? "on" : "off"}`}
            title={connected() ? "Демон подключён" : "Нет связи с демоном"}
          />
          <HostBadges />
          <button class="icon" onClick={() => setRailOpen(false)} title="Свернуть в полоску">
            «
          </button>
        </div>
        <div class="folders">
          <For each={workingProjects()}>
            {(pid) => (
              <Folder
                projectId={pid}
                open={!folded[pid]}
                onToggle={() => toggleFold(pid, !folded[pid])}
                urgent={urgentOf(pid)}
                expanded={folded}
                onExpand={toggleFold}
                openIds={props.openIds}
                onOpen={props.onOpen}
              />
            )}
          </For>
          <AddProject onOpen={props.onOpen} />
          <OpenFile onOpenFile={(file, e) => props.onOpen({ projectId: "", sessionId: null, file }, e)} />
        </div>
      </aside>
    </Show>
  );
}

function Folder(props: {
  projectId: string;
  open: boolean;
  onToggle: () => void;
  urgent?: UiState;
  /** Общий словарь раскрытого: `x:<id>` — дирижёр, `h:<pid>` — история, `f:<pid>` — файлы. */
  expanded: Record<string, boolean>;
  onExpand: (key: string, value: boolean) => void;
  openIds: string[];
  onOpen: OpenFn;
}) {
  const { working, history } = useProjectSessions(() => props.projectId);
  const [showAll, setShowAll] = createSignal(false);
  const hkey = () => `h:${props.projectId}`;
  const historyOpen = () => props.expanded[hkey()] ?? !working().length;
  /** Часы: в свёрнутой папке — раскрыть её с историей, иначе показать / скрыть историю. */
  const toggleHistory = () => {
    if (!props.open) {
      props.onToggle();
      props.onExpand(hkey(), true);
    } else props.onExpand(hkey(), !historyOpen());
  };

  const fkey = () => `f:${props.projectId}`;
  const filesOpen = () => props.open && !!props.expanded[fkey()];
  const toggleFiles = () => {
    if (!props.open) props.onToggle();
    props.onExpand(fkey(), !filesOpen());
  };

  const sorted = createMemo(() =>
    [...working()].sort(
      (a, b) =>
        ATTENTION[stateOf(a.entry.sessionId, a.summary?.updatedAt)] -
        ATTENTION[stateOf(b.entry.sessionId, b.summary?.updatedAt)],
    ),
  );

  return (
    <div class="folder">
      <div class="group">
        <button class="group-toggle" onClick={() => props.onToggle()}>
          <span class="mark">
            <span class="chev" classList={{ open: props.open }}>
              ›
            </span>
          </span>
          <span class="group-name">{projectName(props.projectId)}</span>
        </button>
        <Show when={!props.open && props.urgent}>{(st) => <StatusDot state={st()} />}</Show>
        <GitButton projectId={props.projectId} />
        <FilesButton open={filesOpen()} onToggle={toggleFiles} />
        <Show when={history().length}>
          <HistoryButton open={props.open && historyOpen()} count={history().length} onToggle={toggleHistory} />
        </Show>
        <button
          class="icon hover-only"
          title="Новая сессия"
          onClick={() => props.onOpen({ projectId: props.projectId, sessionId: null })}
        >
          +
        </button>
        <button
          class="icon hover-only"
          title="Убрать проект: его сессии уйдут из рабочего набора в историю"
          onClick={() => void hideProject(props.projectId)}
        >
          ✕
        </button>
      </div>
      <Show when={filesOpen()}>
        <ProjectFiles
          projectId={props.projectId}
          onOpenFile={(file, e) => props.onOpen({ projectId: props.projectId, sessionId: null, file }, e)}
        />
      </Show>
      <Show when={props.open}>
        <For each={sorted()}>
          {(w) => (
            <WorkingTree
              entry={w.entry}
              summary={w.summary}
              expanded={!!props.expanded[`x:${w.entry.sessionId}`]}
              onExpand={(v) => props.onExpand(`x:${w.entry.sessionId}`, v)}
              openIds={props.openIds}
              onOpen={props.onOpen}
            />
          )}
        </For>
        <Show when={history().length && historyOpen()}>
          <div class="history-list">
            <For each={showAll() ? history() : history().slice(0, HISTORY_PREVIEW)}>
              {(s) => <HistoryRow s={s} selected={props.openIds.includes(s.id)} onOpen={props.onOpen} />}
            </For>
            <Show when={!showAll() && history().length > HISTORY_PREVIEW}>
              <button class="row muted-row" onClick={() => setShowAll(true)}>
                <span class="mark" />
                <span class="text">
                  <span class="title">ещё {history().length - HISTORY_PREVIEW}</span>
                </span>
              </button>
            </Show>
          </div>
        </Show>
      </Show>
    </div>
  );
}

/** Строка дерева: метка состояния — заголовок — время. */
function Row(props: {
  sessionId: string;
  title: string;
  time?: string;
  state: UiState;
  selected: boolean;
  child?: boolean;
  muted?: boolean;
  tooltip?: string;
  onClick: (e: MouseEvent) => void;
  right?: JSX.Element;
}) {
  return (
    <button
      class="row"
      classList={{ selected: props.selected, unread: props.state === "done", child: props.child, muted: props.muted }}
      onClick={(e) => props.onClick(e)}
      title={props.tooltip ?? props.title}
    >
      <span class="mark">
        <StatusDot state={props.state} />
      </span>
      <span class="text">
        <span class="title">{props.title}</span>
      </span>
      {props.right}
      <Show when={props.time}>
        <span class="time">{props.time}</span>
      </Show>
    </button>
  );
}

function WorkingTree(props: {
  entry: WorkingEntry;
  summary?: SessionSummary;
  expanded: boolean;
  onExpand: (v: boolean) => void;
  openIds: string[];
  onOpen: OpenFn;
}) {
  const id = () => props.entry.sessionId;
  const kids = useChildren(() => (isConductor(id(), props.summary) ? id() : undefined));
  const count = () => kids.latest?.length ?? 0;
  return (
    <>
      <Row
        sessionId={id()}
        title={props.summary?.title ?? sessionTitle(id()) ?? "Новая сессия"}
        time={ago(props.summary?.updatedAt ?? props.entry.addedAt)}
        state={stateOf(id(), props.summary?.updatedAt)}
        selected={props.openIds.includes(id())}
        tooltip={props.summary?.lastPrompt}
        onClick={(e) => props.onOpen({ projectId: props.entry.projectId, sessionId: id() }, e)}
        right={
          <>
            <Show when={count()}>
              <span
                class="fold"
                title={props.expanded ? "Свернуть суб-сессии" : "Развернуть суб-сессии"}
                onClick={(e) => {
                  e.stopPropagation();
                  props.onExpand(!props.expanded);
                }}
              >
                {count()} {props.expanded ? "▾" : "▸"}
              </span>
            </Show>
            <UnloadButton sessionId={id()} class="fold hover-only" />
            <span
              class="fold hover-only"
              title="В историю: убрать из рабочего набора и выгрузить из памяти"
              onClick={(e) => {
                e.stopPropagation();
                void drop(id());
              }}
            >
              ✕
            </span>
          </>
        }
      />
      <Show when={props.expanded}>
        <For each={kids.latest ?? []}>
          {(c) => (
            <Row
              sessionId={c.sessionId}
              title={sessionTitle(c.sessionId) ?? c.task.replace(/\s+/g, " ")}
              time={c.projectId !== props.entry.projectId ? projectName(c.projectId) : undefined}
              state={stateOf(c.sessionId)}
              selected={props.openIds.includes(c.sessionId)}
              tooltip={c.task}
              child
              onClick={(e) => props.onOpen({ projectId: c.projectId, sessionId: c.sessionId }, e)}
            />
          )}
        </For>
      </Show>
    </>
  );
}

function HistoryRow(props: { s: SessionSummary; selected: boolean; onOpen: OpenFn }) {
  return (
    <Row
      sessionId={props.s.id}
      title={props.s.title}
      time={ago(props.s.updatedAt)}
      state={stateOf(props.s.id, props.s.updatedAt)}
      selected={props.selected}
      tooltip={props.s.lastPrompt ?? props.s.title}
      muted
      onClick={(e) => props.onOpen({ projectId: props.s.projectId, sessionId: props.s.id }, e)}
      right={
        <>
          <UnloadButton sessionId={props.s.id} class="fold hover-only" />
          <span
            class="fold hover-only"
            title="Взять в работу: сессия попадёт в рабочий набор"
            onClick={(e) => {
              e.stopPropagation();
              void take(props.s.id, props.s.projectId);
            }}
          >
            в работу
          </span>
        </>
      }
    />
  );
}

/** «+ Проект»: любой проект → его папка с историей, откуда сессию берут в работу. */
function AddProject(props: { onOpen: OpenFn }) {
  const [open, setOpen] = createSignal(false);
  const [filter, setFilter] = createSignal("");
  return (
    <div class="add-project">
      <button class="row muted-row" onClick={() => setOpen(!open())}>
        <span class="mark">+</span>
        <span class="text">
          <span class="title">Проект</span>
        </span>
      </button>
      <Show when={open()}>
        <div class="menu">
          <input
            class="filter"
            ref={(el) => queueMicrotask(() => el.focus())}
            placeholder="Фильтр или путь к папке…"
            value={filter()}
            onInput={(e) => setFilter(e.currentTarget.value)}
          />
          <ProjectChoices
            open={open()}
            filter={filter()}
            onOpen={props.onOpen}
            onDone={() => {
              setOpen(false);
              setFilter("");
            }}
          />
        </div>
      </Show>
    </div>
  );
}
