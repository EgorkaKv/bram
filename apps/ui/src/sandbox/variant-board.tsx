/**
 * Вариант C «Пульт»: два режима одного окна.
 *  - Пульт (чат не открыт): «Нужен ты» сверху — можно ответить прямо отсюда,
 *    ниже колонки по проектам с рабочими сессиями.
 *  - Сессия (открыт чат): пульт уходит целиком, чат на весь экран, слева узкий
 *    список рабочих сессий. Esc или «Пульт» — назад.
 */
import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import {
  activeAll,
  activeProjects,
  activeTop,
  attention,
  childrenOf,
  db,
  historyOf,
  type MSession,
  newSession,
  project,
  session,
  statusLine,
  timeAgo,
  toggleProject,
} from "./data.ts";
import { Counters, createPanes, Dot, type Panes, PaneRow, PendingPermission } from "./parts.tsx";
import type { Variant } from "./variant.ts";
import "./variant-board.css";

// ── «Нужен ты» ─────────────────────────────────────────────────────

function NeedCard(props: { s: MSession; onOpen: (id: string, e: MouseEvent) => void }) {
  const parent = () => (props.s.parentId ? session(props.s.parentId) : undefined);
  return (
    <div class="sb-c-need" onClick={(e) => props.onOpen(props.s.id, e)}>
      <div class="sb-c-line">
        <span class="sb-c-mark">
          <Dot s={props.s} />
        </span>
        <span class="sb-c-title">{props.s.title}</span>
        <span class="sb-c-time">{timeAgo(props.s.updatedAt)}</span>
      </div>
      <div class="sb-c-sub">
        {project(props.s.projectId)?.name}
        <Show when={parent()}>{(p) => <> · из «{p().title}»</>}</Show>
      </div>
      <Show when={props.s.status === "awaiting"} fallback={<div class="sb-c-sub sb-c-preview">{statusLine(props.s)}</div>}>
        {/* Ответ на разрешение не должен открывать чат. */}
        <div class="sb-c-need-perm" onClick={(e) => e.stopPropagation()}>
          <PendingPermission s={props.s} compact />
        </div>
      </Show>
    </div>
  );
}

// ── Колонка проекта ────────────────────────────────────────────────

function Card(props: { s: MSession; onOpen: (id: string, e: MouseEvent) => void }) {
  const kids = () => childrenOf(props.s.id);
  return (
    <div class="sb-c-card" classList={{ unread: props.s.unread }} onClick={(e) => props.onOpen(props.s.id, e)}>
      <div class="sb-c-line">
        <span class="sb-c-mark">
          <Dot s={props.s} />
        </span>
        <span class="sb-c-title">{props.s.title}</span>
        <span class="sb-c-time">{timeAgo(props.s.updatedAt)}</span>
      </div>
      <div class="sb-c-sub sb-c-preview">{statusLine(props.s)}</div>
      <For each={kids()}>
        {(c) => (
          <div
            class="sb-c-line sb-c-kid"
            onClick={(e) => {
              e.stopPropagation();
              props.onOpen(c.id, e);
            }}
          >
            <span class="sb-c-mark">
              <Dot s={c} />
            </span>
            <span class="sb-c-title">{c.title}</span>
            <Show when={c.projectId !== props.s.projectId}>
              <span class="sb-c-time">{project(c.projectId)?.name}</span>
            </Show>
          </div>
        )}
      </For>
    </div>
  );
}

function Column(props: { projectId: string; onOpen: (id: string, e?: MouseEvent) => void }) {
  const p = () => project(props.projectId)!;
  const [composing, setComposing] = createSignal(false);
  const [text, setText] = createSignal("");
  const history = () => historyOf(props.projectId);

  const start = () => {
    const t = text().trim();
    if (!t) return;
    props.onOpen(newSession(props.projectId, t));
    setText("");
    setComposing(false);
  };

  return (
    <div class="sb-c-col">
      <header class="sb-c-col-head">
        <span class="sb-c-col-name">{p().name}</span>
        <span class="sb-grow" />
        <button class="sb-icon sb-c-hover" title="Новая сессия" onClick={() => setComposing(!composing())}>
          +
        </button>
        <button
          class="sb-icon sb-c-hover"
          title="Убрать проект из рабочего набора"
          onClick={() => toggleProject(props.projectId, false)}
        >
          ✕
        </button>
      </header>
      <Show when={composing()}>
        <div class="sb-c-new">
          <textarea
            ref={(el) => queueMicrotask(() => el.focus())}
            rows={3}
            placeholder="Задача… (Enter — запустить, Esc — отмена)"
            value={text()}
            onInput={(e) => setText(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                start();
              }
              if (e.key === "Escape") {
                e.stopPropagation();
                setComposing(false);
              }
            }}
          />
        </div>
      </Show>
      <div class="sb-c-col-body">
        <For each={activeTop(props.projectId)}>{(x) => <Card s={x} onOpen={props.onOpen} />}</For>
        <Show when={history().length}>
          <details class="sb-c-history">
            <summary>История · {history().length}</summary>
            <For each={history()}>
              {(x) => (
                <div class="sb-c-line sb-c-hist-row" onClick={(e) => props.onOpen(x.id, e)}>
                  <span class="sb-c-mark" />
                  <span class="sb-c-title">{x.title}</span>
                  <span class="sb-c-time">{timeAgo(x.updatedAt)}</span>
                </div>
              )}
            </For>
          </details>
        </Show>
      </div>
    </div>
  );
}

function AddColumn() {
  const [open, setOpen] = createSignal(false);
  const inactive = () => db.projects.filter((p) => !activeProjects().includes(p));
  return (
    <div class="sb-c-add">
      <button class="sb-c-add-title" onClick={() => setOpen(!open())}>
        + Проект
      </button>
      <Show when={open()}>
        <For each={inactive()}>
          {(p) => (
            <button
              class="sb-c-add-row"
              onClick={() => {
                toggleProject(p.id, true);
                setOpen(false);
              }}
            >
              {p.name}
            </button>
          )}
        </For>
      </Show>
    </div>
  );
}

// ── Режим сессии: узкий список слева ───────────────────────────────

function SessionList(props: { panes: Panes; onBack: () => void }) {
  const row = (x: MSession, child?: boolean) => (
    <button
      class="sb-c-line sb-c-row"
      classList={{ selected: props.panes.ids.includes(x.id), unread: x.unread, child }}
      onClick={(e) => props.panes.open(x.id, e)}
      title={`${x.title}\n${statusLine(x)}`}
    >
      <span class="sb-c-mark">
        <Dot s={x} />
      </span>
      <span class="sb-c-title">{x.title}</span>
    </button>
  );
  return (
    <aside class="sb-c-list">
      <button class="sb-c-back" onClick={() => props.onBack()} title="Вернуться на пульт (Esc)">
        ← Пульт
        <span class="sb-grow" />
        <span class="sb-c-key">Esc</span>
      </button>
      <div class="sb-c-list-scroll">
        <For each={activeProjects()}>
          {(p) => (
            <Show when={activeTop(p.id).length}>
              <div class="sb-c-group">{p.name}</div>
              <For each={activeTop(p.id)}>
                {(x) => (
                  <>
                    {row(x)}
                    <For each={childrenOf(x.id)}>{(c) => row(c, true)}</For>
                  </>
                )}
              </For>
            </Show>
          )}
        </For>
      </div>
    </aside>
  );
}

// ── Экран ──────────────────────────────────────────────────────────

function Board() {
  const panes = createPanes(2);
  const [inSession, setInSession] = createSignal(false);
  const need = () => activeAll().filter((x) => attention(x) < 3);

  const openSession = (id: string, e?: MouseEvent) => {
    panes.open(id, e);
    setInSession(true);
  };

  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && inSession()) setInSession(false);
    };
    window.addEventListener("keydown", onKey);
    onCleanup(() => window.removeEventListener("keydown", onKey));
  });

  return (
    <div class="sb-c">
      <Show
        when={inSession() && panes.ids.length}
        fallback={
          <div class="sb-c-board">
            <header class="sb-c-top">
              <span class="sb-c-logo">Bram</span>
              <Counters />
            </header>
            <section class="sb-c-strip">
              <div class="sb-c-heading">Нужен ты</div>
              <Show when={need().length} fallback={<div class="sb-c-calm">Никто не ждёт ответа</div>}>
                <div class="sb-c-strip-cards">
                  <For each={need()}>{(x) => <NeedCard s={x} onOpen={openSession} />}</For>
                </div>
              </Show>
            </section>
            <div class="sb-c-cols">
              <For each={activeProjects()}>
                {(p) => <Column projectId={p.id} onOpen={openSession} />}
              </For>
              <AddColumn />
            </div>
          </div>
        }
      >
        <div class="sb-c-session">
          <SessionList panes={panes} onBack={() => setInSession(false)} />
          <PaneRow panes={panes} />
        </div>
      </Show>
    </div>
  );
}

export const variant: Variant = {
  key: "c",
  name: "Пульт",
  summary:
    "Два режима одного окна. Пульт — когда чат не открыт: что ждёт тебя и все рабочие сессии по проектам. Сессия — открыл чат: пульт уходит целиком, слева узкий список рабочих сессий. Esc — назад на пульт.",
  points: [
    "«Нужен ты» сверху: разрешения, ошибки, готовые результаты всех проектов. На разрешение можно ответить прямо с карточки.",
    "Колонки — проекты с рабочими сессиями. Карточка: метка состояния, заголовок, что происходит; суб-сессии — строками внутри дирижёра.",
    "Клик по карточке — режим сессии: чат на весь экран, слева список рабочих сессий с метками, переход в один клик. Ctrl+клик — второй чат рядом.",
    "Esc или «← Пульт» — вернуться. Пульт — место, куда уходишь ждать, не пропуская результат.",
  ],
  View: Board,
};
