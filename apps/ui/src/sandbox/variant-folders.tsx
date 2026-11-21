/**
 * Вариант A «Папки»: проекты с рабочими сессиями — папки, внутри дерево сессий
 * (дирижёр → суб-сессии, история — вложенная папка). Все строки на одной сетке:
 * метка состояния — заголовок — время. Панель сворачивается в полоску.
 * Справа до 3 чатов рядом, снизу статус-бар всех рабочих сессий.
 */
import { createSignal, For, type JSX, Show } from "solid-js";
import { createStore } from "solid-js/store";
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
  statusLine,
  timeAgo,
  toggleProject,
} from "./data.ts";
import { ChatPane, createPanes, Dot, PendingPermission, StatusBar } from "./parts.tsx";
import type { Variant } from "./variant.ts";
import "./variant-folders.css";

const NEW = "new:";

function View() {
  const [rail, setRail] = createSignal(true);
  const [twoLine, setTwoLine] = createSignal(false);
  const [open, setOpen] = createStore<Record<string, boolean>>({ bram: true, shop: true, land: true });
  /** Раскрытые дирижёры и папки истории. */
  const [expanded, setExpanded] = createStore<Record<string, boolean>>({ rel: true });
  const [addMenu, setAddMenu] = createSignal(false);
  const panes = createPanes(3, ["rel"]);

  const openSession = (id: string, e?: MouseEvent) => panes.open(id, e);

  /** Самая срочная сессия проекта — единственная метка свёрнутой папки. */
  const urgentOf = (pid: string) => activeAll().find((x) => x.projectId === pid && attention(x) <= 2);

  /** Строка дерева: метка состояния — заголовок — время. Все строки на одной сетке. */
  function Row(props: { s: MSession; child?: boolean; muted?: boolean; right?: JSX.Element }) {
    return (
      <button
        class="sb-a-row"
        classList={{
          selected: panes.ids.includes(props.s.id),
          unread: props.s.unread,
          child: props.child,
          muted: props.muted,
        }}
        onClick={(e) => openSession(props.s.id, e)}
        title={props.s.title}
      >
        <span class="sb-a-mark">
          <Dot s={props.s} />
        </span>
        <span class="sb-a-text">
          <span class="sb-a-title">{props.s.title}</span>
          <Show when={twoLine() && !props.muted}>
            <span class="sb-a-line">{statusLine(props.s)}</span>
          </Show>
        </span>
        {props.right}
        <span class="sb-a-time">{timeAgo(props.s.updatedAt)}</span>
      </button>
    );
  }

  function Tree(props: { s: MSession }) {
    const kids = () => childrenOf(props.s.id);
    const isOpen = () => !!expanded[props.s.id];
    return (
      <>
        <Row
          s={props.s}
          right={
            <Show when={kids().length}>
              <span
                class="sb-a-fold"
                title={isOpen() ? "Свернуть суб-сессии" : "Развернуть суб-сессии"}
                onClick={(e) => {
                  e.stopPropagation();
                  setExpanded(props.s.id, !isOpen());
                }}
              >
                {kids().length} {isOpen() ? "▾" : "▸"}
              </span>
            </Show>
          }
        />
        <Show when={isOpen()}>
          <For each={kids()}>{(c) => <Row s={c} child />}</For>
        </Show>
      </>
    );
  }

  function Folder(props: { pid: string }) {
    const p = () => project(props.pid)!;
    const hkey = () => `hist:${props.pid}`;
    return (
      <div class="sb-a-folder">
        <div class="sb-a-group">
          <button class="sb-a-group-toggle" onClick={() => setOpen(props.pid, !open[props.pid])}>
            <span class="sb-a-mark">
              <span class="sb-a-chev" classList={{ open: !!open[props.pid] }}>
                ›
              </span>
            </span>
            <span class="sb-a-group-name">{p().name}</span>
          </button>
          <Show when={!open[props.pid] && urgentOf(props.pid)}>{(x) => <Dot s={x()} />}</Show>
          <button class="sb-icon sb-a-hover" title="Новая сессия" onClick={() => panes.open(NEW + props.pid)}>
            +
          </button>
          <button
            class="sb-icon sb-a-hover"
            title="Убрать проект из рабочего набора"
            onClick={() => toggleProject(props.pid, false)}
          >
            ✕
          </button>
        </div>
        <Show when={open[props.pid]}>
          <For each={activeTop(props.pid)}>{(x) => <Tree s={x} />}</For>
          <button class="sb-a-row sb-a-hist" onClick={() => setExpanded(hkey(), !expanded[hkey()])}>
            <span class="sb-a-mark">
              <span class="sb-a-chev" classList={{ open: !!expanded[hkey()] }}>
                ›
              </span>
            </span>
            <span class="sb-a-text">
              <span class="sb-a-title">История</span>
            </span>
            <span class="sb-a-time">{historyOf(props.pid).length}</span>
          </button>
          <Show when={expanded[hkey()]}>
            <For each={historyOf(props.pid)}>{(x) => <Row s={x} child muted />}</For>
          </Show>
        </Show>
      </div>
    );
  }

  /** Тонкая полоска: буквы проектов; точка — только если там нужен ты. */
  function Strip() {
    return (
      <div class="sb-a-strip">
        <button class="sb-icon" onClick={() => setRail(true)} title="Развернуть панель">
          »
        </button>
        <For each={activeProjects()}>
          {(p) => (
            <button
              class="sb-a-strip-proj"
              title={`${p.name}: ${activeTop(p.id).length} в работе`}
              onClick={() => {
                setOpen(p.id, true);
                setRail(true);
              }}
            >
              {p.name[0]?.toUpperCase()}
              <Show when={urgentOf(p.id)}>
                {(x) => (
                  <span class="sb-a-strip-dot">
                    <Dot s={x()} />
                  </span>
                )}
              </Show>
            </button>
          )}
        </For>
      </div>
    );
  }

  function NewPane(props: { pid: string; index: number }) {
    const [text, setText] = createSignal("");
    const start = () => {
      const t = text().trim();
      if (!t) return;
      const id = newSession(props.pid, t);
      panes.close(props.index);
      panes.open(id, { split: panes.ids.length > 0 });
    };
    return (
      <section class="sb-chat sb-a-new">
        <header class="sb-chat-head">
          <div class="sb-chat-titles">
            <div class="sb-chat-title">Новая сессия</div>
            <div class="sb-chat-sub">{project(props.pid)?.path}</div>
          </div>
          <button class="sb-icon" onClick={() => panes.close(props.index)}>
            ✕
          </button>
        </header>
        <div class="sb-a-new-body">
          <textarea
            autofocus
            placeholder="Что сделать? (Enter — запустить)"
            value={text()}
            onInput={(e) => setText(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                start();
              }
            }}
          />
          <div class="sb-a-new-bar">
            <label>
              <input type="checkbox" /> Дирижёр
            </label>
            <span class="sb-grow" />
            <button class="sb-btn primary" onClick={start}>
              Запустить
            </button>
          </div>
        </div>
      </section>
    );
  }

  /** Пусто справа: что ждёт меня прямо сейчас. */
  function Empty() {
    const urgent = () => activeAll().filter((x) => attention(x) <= 2);
    return (
      <div class="sb-a-empty">
        <h2>Нужен ты</h2>
        <For each={urgent()} fallback={<div class="sb-dim">Никто не ждёт. Агенты работают.</div>}>
          {(x) => (
            <div class="sb-a-urgent" onClick={(e) => openSession(x.id, e)}>
              <div class="sb-a-urgent-head">
                <span class="sb-a-mark">
                  <Dot s={x} />
                </span>
                <span class="sb-a-title">{x.title}</span>
                <span class="sb-a-time">{project(x.projectId)?.name}</span>
              </div>
              <Show when={x.status !== "awaiting"}>
                <div class="sb-a-urgent-line">{statusLine(x)}</div>
              </Show>
              <div class="sb-a-urgent-perm" onClick={(e) => e.stopPropagation()}>
                <PendingPermission s={x} compact />
              </div>
            </div>
          )}
        </For>
      </div>
    );
  }

  return (
    <div class="sb-a">
      <div class="sb-a-body">
        <Show when={rail()} fallback={<Strip />}>
          <aside class="sb-a-rail">
            <div class="sb-a-rail-head">
              <span class="sb-a-logo">Bram</span>
              <span class="sb-grow" />
              <button
                class="sb-icon"
                classList={{ on: twoLine() }}
                onClick={() => setTwoLine(!twoLine())}
                title="Вторая строка: что делает сессия"
              >
                ≡
              </button>
              <button class="sb-icon" onClick={() => setRail(false)} title="Свернуть в полоску">
                «
              </button>
            </div>
            <div class="sb-a-folders">
              <For each={activeProjects()}>{(p) => <Folder pid={p.id} />}</For>
              <div class="sb-a-add">
                <button class="sb-a-row sb-a-add-btn" onClick={() => setAddMenu(!addMenu())}>
                  <span class="sb-a-mark">+</span>
                  <span class="sb-a-text">
                    <span class="sb-a-title">Проект</span>
                  </span>
                </button>
                <Show when={addMenu()}>
                  <div class="sb-a-menu">
                    <For each={db.projects.filter((p) => !activeProjects().includes(p))}>
                      {(p) => (
                        <button
                          onClick={() => {
                            toggleProject(p.id, true);
                            setOpen(p.id, true);
                            setAddMenu(false);
                          }}
                        >
                          {p.name}
                          <span class="sb-dim">{db.sessions.filter((x) => x.projectId === p.id).length}</span>
                        </button>
                      )}
                    </For>
                  </div>
                </Show>
              </div>
            </div>
          </aside>
        </Show>
        <main class="sb-panes">
          <Show when={panes.ids.length} fallback={<Empty />}>
            <For each={panes.ids}>
              {(id, i) => (
                <Show
                  when={id.startsWith(NEW)}
                  fallback={
                    <ChatPane
                      id={id}
                      focused={panes.ids.length > 1 && panes.focus === i()}
                      onFocus={() => panes.setFocus(i())}
                      onClose={() => panes.close(i())}
                      onOpen={openSession}
                    />
                  }
                >
                  <NewPane pid={id.slice(NEW.length)} index={i()} />
                </Show>
              )}
            </For>
          </Show>
        </main>
      </div>
      <StatusBar openIds={panes.ids} onOpen={openSession}>
        <span class="sb-dim sb-a-hint">Ctrl+клик — открыть рядом</span>
      </StatusBar>
    </div>
  );
}

export const variant: Variant = {
  key: "a",
  name: "Папки",
  summary:
    "Проекты с рабочими сессиями — папки, в каждой дерево сессий. Все строки на одной сетке: метка состояния, заголовок, время. Справа до трёх чатов рядом, снизу статус-бар.",
  points: [
    "Метка слева — единственная: дуга — работает, оранжевая — ждёт разрешения, белая — готово и не открыто, красная — ошибка, пусто — твой ход.",
    "Дирижёр раскрывается счётчиком «3 ▸» справа; суб-сессии — с отступом, без значков.",
    "Свёрнутая папка показывает одну точку — только если в ней нужен ты. «История» — вложенная папка внизу.",
    "≡ — вторая строка с тем, что делает сессия. « — свернуть панель в полоску букв проектов.",
    "Ctrl+клик по сессии (в дереве или статус-баре) — открыть рядом.",
  ],
  View,
};
