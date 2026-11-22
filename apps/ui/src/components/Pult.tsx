import type { InboxItem, PermissionRequest, SessionSummary, WorkingEntry } from "@bram/protocol";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { api } from "../api.ts";
import type { OpenFn } from "../App.tsx";
import { connected, live } from "../live.ts";
import { requestWebPermission, webPermission } from "../notify.ts";
import { ATTENTION, stateLine, stateOf } from "../state.ts";
import { ago } from "../time.ts";
import { loadSessionTitles, projectName, sessionTitle } from "../titles.ts";
import { drop, hideProject, isConductor, take, useChildren, useProjectSessions, workingProjects } from "../workspace.ts";
import { GitButton } from "./GitButton.tsx";
import { HistoryButton } from "./HistoryButton.tsx";
import { HostBadges } from "./HostBadges.tsx";
import { ProjectChoices } from "./ProjectChoices.tsx";
import { PermissionCard } from "./PermissionCard.tsx";
import { Counters } from "./StatusBar.tsx";
import { StatusDot } from "./StatusDot.tsx";
import { UnloadButton } from "./UnloadButton.tsx";

const HISTORY_PREVIEW = 30;

/**
 * Пульт (вариант C песочницы): когда чат не открыт. Место, куда уходишь ждать.
 * Сверху «Нужен ты» по всем проектам (на разрешение можно ответить прямо здесь),
 * ниже колонки проектов с рабочими сессиями.
 */
export function Pult(props: { onOpen: OpenFn }) {
  const permissions = createMemo(() =>
    Object.values(live.permissions).sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
  );
  const inbox = createMemo(() =>
    [...live.inbox].sort((a, b) => Number(b.kind === "error") - Number(a.kind === "error")),
  );

  // Заголовки сессий для карточек разрешений.
  createEffect(() => {
    for (const p of permissions()) if (!sessionTitle(p.sessionId)) void loadSessionTitles(p.projectId);
  });

  return (
    <div class="pult">
      <header class="pult-top">
        <span class="logo">Bram</span>
        <span
          class={`conn ${connected() ? "on" : "off"}`}
          title={connected() ? "Демон подключён" : "Нет связи с демоном"}
        />
        <HostBadges />
        <Counters />
        <span class="grow" />
        <Show when={webPermission() === "default"}>
          <button
            class="btn small"
            onClick={() => void requestWebPermission()}
            title="Показывать системные уведомления, когда вкладка не в фокусе"
          >
            Включить уведомления
          </button>
        </Show>
      </header>

      <section class="need-strip">
        <div class="heading">
          Нужен ты
          <Show when={live.inbox.length > 0}>
            <button class="link" onClick={() => void api.dismissInbox({}).catch(alert)}>
              прочитано всё
            </button>
          </Show>
        </div>
        <Show
          when={permissions().length || inbox().length}
          fallback={<div class="calm">Никто не ждёт ответа</div>}
        >
          <div class="need-cards">
            <For each={permissions()}>{(p) => <PermissionNeed request={p} onOpen={props.onOpen} />}</For>
            <For each={inbox()}>{(item) => <InboxNeed item={item} onOpen={props.onOpen} />}</For>
          </div>
        </Show>
      </section>

      <div class="cols">
        <For each={workingProjects()}>{(pid) => <Column projectId={pid} onOpen={props.onOpen} />}</For>
        <AddColumn onOpen={props.onOpen} />
      </div>
    </div>
  );
}

// ── «Нужен ты» ─────────────────────────────────────────────────────

function PermissionNeed(props: { request: PermissionRequest; onOpen: OpenFn }) {
  const title = () =>
    sessionTitle(props.request.sessionId) ??
    live.inbox.find((i) => i.sessionId === props.request.sessionId)?.title ??
    "Сессия";
  return (
    <div
      class="need"
      onClick={(e) => props.onOpen({ projectId: props.request.projectId, sessionId: props.request.sessionId }, e)}
    >
      <div class="line">
        <span class="mark">
          <StatusDot state="awaiting" />
        </span>
        <span class="title">{title()}</span>
        <span class="time">{ago(props.request.createdAt)}</span>
      </div>
      <div class="sub">{projectName(props.request.projectId)}</div>
      {/* Ответ на разрешение не должен открывать чат. */}
      <div class="need-perm" onClick={(e) => e.stopPropagation()}>
        <PermissionCard request={props.request} compact />
      </div>
    </div>
  );
}

function InboxNeed(props: { item: InboxItem; onOpen: OpenFn }) {
  return (
    <div
      class="need"
      onClick={(e) => props.onOpen({ projectId: props.item.projectId, sessionId: props.item.sessionId }, e)}
    >
      <div class="line">
        <span class="mark">
          <StatusDot state={props.item.kind === "error" ? "error" : "done"} />
        </span>
        <span class="title">{props.item.title}</span>
        <span class="time">{ago(props.item.createdAt)}</span>
        <button
          class="icon hover-only"
          title="Убрать из «Нужен ты»"
          onClick={(e) => {
            e.stopPropagation();
            void api.dismissInbox({ id: props.item.id }).catch(alert);
          }}
        >
          ✕
        </button>
      </div>
      <div class="sub">{projectName(props.item.projectId)}</div>
      <Show when={props.item.preview}>
        <div class="sub preview" classList={{ "error-text": props.item.kind === "error" }}>
          {props.item.preview}
        </div>
      </Show>
    </div>
  );
}

// ── Колонка проекта ────────────────────────────────────────────────

function Column(props: { projectId: string; onOpen: OpenFn }) {
  const { working, history, error } = useProjectSessions(() => props.projectId);
  const [composing, setComposing] = createSignal(false);
  const [text, setText] = createSignal("");
  const [startError, setStartError] = createSignal<string>();
  const [showAll, setShowAll] = createSignal(false);
  /** История: по часам в заголовке; пока не трогали — открыта, если рабочих сессий нет. */
  const [historyToggled, setHistoryToggled] = createSignal<boolean>();
  const historyOpen = () => historyToggled() ?? !working().length;

  const sorted = createMemo(() =>
    [...working()].sort(
      (a, b) =>
        ATTENTION[stateOf(a.entry.sessionId, a.summary?.updatedAt)] -
          ATTENTION[stateOf(b.entry.sessionId, b.summary?.updatedAt)] ||
        (b.summary?.updatedAt ?? b.entry.addedAt).localeCompare(a.summary?.updatedAt ?? a.entry.addedAt),
    ),
  );
  const shownHistory = () => (showAll() ? history() : history().slice(0, HISTORY_PREVIEW));

  const start = async () => {
    const prompt = text().trim();
    if (!prompt) return;
    setStartError(undefined);
    try {
      const res = await api.startSession({ projectId: props.projectId, prompt });
      setText("");
      setComposing(false);
      props.onOpen({ projectId: res.projectId, sessionId: res.sessionId });
    } catch (err) {
      setStartError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div class="col">
      <header class="col-head">
        <span class="col-name">{projectName(props.projectId)}</span>
        <span class="grow" />
        <GitButton projectId={props.projectId} />
        <Show when={history().length}>
          <HistoryButton
            open={historyOpen()}
            count={history().length}
            onToggle={() => setHistoryToggled(!historyOpen())}
          />
        </Show>
        <button class="icon hover-only" title="Новая сессия" onClick={() => setComposing(!composing())}>
          +
        </button>
        <button
          class="icon hover-only"
          title="Убрать проект: его сессии уйдут из рабочего набора в историю"
          onClick={() => void hideProject(props.projectId)}
        >
          ✕
        </button>
      </header>
      <Show when={composing()}>
        <div class="col-new">
          <textarea
            ref={(el) => queueMicrotask(() => el.focus())}
            rows={3}
            placeholder="Задача… (Enter — запустить, Esc — отмена)"
            value={text()}
            onInput={(e) => setText(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
                e.preventDefault();
                void start();
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setComposing(false);
              }
            }}
          />
          <Show when={startError()}>
            <div class="error-text">{startError()}</div>
          </Show>
        </div>
      </Show>
      <div class="col-body">
        <Show when={error()}>
          <div class="error-text">Не удалось загрузить сессии проекта</div>
        </Show>
        <For each={sorted()}>
          {(w) => <Card entry={w.entry} summary={w.summary} onOpen={props.onOpen} />}
        </For>
        <Show when={history().length && historyOpen()}>
          <div class="col-history">
            <For each={shownHistory()}>
              {(s) => (
                <div
                  class="line hist-row"
                  title={s.lastPrompt ?? s.title}
                  onClick={(e) => props.onOpen({ projectId: s.projectId, sessionId: s.id }, e)}
                >
                  <span class="mark">
                    <StatusDot state={stateOf(s.id, s.updatedAt)} />
                  </span>
                  <span class="title">{s.title}</span>
                  <UnloadButton sessionId={s.id} class="icon hover-only take" />
                  <button
                    class="icon hover-only take"
                    title="Взять в работу: сессия попадёт в рабочий набор"
                    onClick={(e) => {
                      e.stopPropagation();
                      void take(s.id, s.projectId);
                    }}
                  >
                    в работу
                  </button>
                  <span class="time">{ago(s.updatedAt)}</span>
                </div>
              )}
            </For>
            <Show when={!showAll() && history().length > HISTORY_PREVIEW}>
              <button class="more" onClick={() => setShowAll(true)}>
                ещё {history().length - HISTORY_PREVIEW}
              </button>
            </Show>
          </div>
        </Show>
      </div>
    </div>
  );
}

function Card(props: { entry: WorkingEntry; summary?: SessionSummary; onOpen: OpenFn }) {
  const id = () => props.entry.sessionId;
  const state = () => stateOf(id(), props.summary?.updatedAt);
  const kids = useChildren(() => (isConductor(id(), props.summary) ? id() : undefined));
  return (
    <div
      class="card"
      classList={{ unread: state() === "done" }}
      onClick={(e) => props.onOpen({ projectId: props.entry.projectId, sessionId: id() }, e)}
    >
      <div class="line">
        <span class="mark">
          <StatusDot state={state()} />
        </span>
        <span class="title">{props.summary?.title ?? sessionTitle(id()) ?? "Новая сессия"}</span>
        <span class="time">{ago(props.summary?.updatedAt ?? props.entry.addedAt)}</span>
        <UnloadButton sessionId={id()} class="icon hover-only take" />
        <button
          class="icon hover-only"
          title="В историю: убрать из рабочего набора и выгрузить из памяти"
          onClick={(e) => {
            e.stopPropagation();
            void drop(id());
          }}
        >
          ✕
        </button>
      </div>
      <Show when={stateLine(id(), props.summary?.lastPrompt)}>
        {(line) => <div class="sub preview">{line()}</div>}
      </Show>
      <For each={kids.latest ?? []}>
        {(c) => (
          <div
            class="line kid-row"
            title={c.task}
            onClick={(e) => {
              e.stopPropagation();
              props.onOpen({ projectId: c.projectId, sessionId: c.sessionId }, e);
            }}
          >
            <span class="mark">
              <StatusDot state={stateOf(c.sessionId)} />
            </span>
            <span class="title">{sessionTitle(c.sessionId) ?? c.task.replace(/\s+/g, " ")}</span>
            <Show when={c.projectId !== props.entry.projectId}>
              <span class="time">{projectName(c.projectId)}</span>
            </Show>
          </div>
        )}
      </For>
    </div>
  );
}

/** «+ Проект»: любой проект → его колонка с историей, откуда сессию берут в работу. */
function AddColumn(props: { onOpen: OpenFn }) {
  const [open, setOpen] = createSignal(false);
  const [filter, setFilter] = createSignal("");
  return (
    <div class="add-col">
      <button class="add-title" onClick={() => setOpen(!open())}>
        + Проект
      </button>
      <Show when={open()}>
        <input
          class="filter"
          ref={(el) => queueMicrotask(() => el.focus())}
          placeholder="Фильтр или путь к папке…"
          value={filter()}
          onInput={(e) => setFilter(e.currentTarget.value)}
        />
        <div class="add-list">
          <ProjectChoices
            open={open()}
            filter={filter()}
            rowClass="add-row"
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
