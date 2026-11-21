/**
 * Вариант E «Пульт ↔ Сессия» (docs/design/ui.md).
 * Чат не открыт — пульт: рабочие сессии по срочности, ответ на разрешения на месте.
 * Чат открыт — слева плотный список рабочего набора по проектам, справа 1–2 чата.
 * Рабочий набор — сессии: попадают сами (запуск/сообщение), уходят вручную.
 */
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { createStore } from "solid-js/store";
import {
  activeProjects,
  attention,
  childrenOf,
  db,
  dismiss,
  type MSession,
  myTurn,
  newSession,
  project,
  searchSessions,
  session,
  statusLine,
  take,
  timeAgo,
} from "./data.ts";
import { ChatPane, createPanes, Dot, PendingPermission, StatusLine } from "./parts.tsx";
import type { Variant } from "./variant.ts";
import "./variant-e.css";

/** Рабочий набор в стабильном порядке: по проектам, внутри — по порядку появления.
 *  Порядок не скачет от статусов — иначе Alt+N теряет смысл. */
function workingOrdered(): MSession[] {
  const top = db.sessions.filter((x) => x.working && !x.parentId);
  return activeProjects().flatMap((p) => top.filter((x) => x.projectId === p.id));
}

/** Срочность с учётом суб-сессий дирижёра. */
const groupNeed = (x: MSession) => Math.min(attention(x), ...childrenOf(x.id).map(attention));

function View() {
  const panes = createPanes(2);
  const [rail, setRail] = createSignal(true);
  const [palette, setPalette] = createSignal(false);
  const [newIn, setNewIn] = createSignal<string | null>(null);
  const [altHeld, setAltHeld] = createSignal(false);
  /** Раскрытые дирижёры (по умолчанию раскрыт, если ребёнку нужен я). */
  const [expanded, setExpanded] = createStore<Record<string, boolean>>({});

  const list = createMemo(workingOrdered);
  const inSession = () => panes.ids.length > 0 || newIn() !== null;

  const open = (id: string, e?: MouseEvent) => {
    setNewIn(null);
    panes.open(id, e);
  };
  const home = () => {
    setNewIn(null);
    while (panes.ids.length) panes.close(0);
  };

  /** Следующая сессия, где нужен я: срочные, потом «мой ход». */
  const nextMine = () => {
    const cur = panes.focused();
    const flat = list().flatMap((x) => [x, ...childrenOf(x.id)]);
    const cands = flat
      .filter((x) => x.id !== cur && (attention(x) <= 2 || (myTurn(x) && !x.parentId)))
      .sort((a, b) => attention(a) - attention(b));
    if (cands[0]) open(cands[0].id);
  };

  onMount(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === "Alt") setAltHeld(true);
      if (e.ctrlKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette(true);
      } else if (e.ctrlKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        setRail(!rail());
      } else if (e.altKey && !e.shiftKey && /^Digit[1-9]$/.test(e.code)) {
        const x = list()[Number(e.code.slice(5)) - 1];
        if (x) {
          e.preventDefault();
          open(x.id);
        }
      } else if (e.altKey && e.code === "KeyJ") {
        e.preventDefault();
        nextMine();
      } else if (e.key === "Escape" && !palette()) {
        home();
      }
    };
    const up = (e: KeyboardEvent) => e.key === "Alt" && setAltHeld(false);
    const blur = () => setAltHeld(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    onCleanup(() => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    });
  });

  // ── Список рабочего набора (режим «Сессия») ──────────────────────

  function Row(props: { s: MSession; n?: number; child?: boolean }) {
    const kids = () => childrenOf(props.s.id);
    const isOpen = () => expanded[props.s.id] ?? kids().some((c) => attention(c) <= 2);
    return (
      <>
        <div
          class="sb-e-row"
          classList={{
            selected: panes.ids.includes(props.s.id),
            focused: panes.focused() === props.s.id,
            child: props.child,
            unread: props.s.unread,
          }}
          onClick={(e) => open(props.s.id, e)}
          title={statusLine(props.s)}
        >
          <Dot s={props.s} />
          <span class="sb-e-row-title">{props.s.title}</span>
          <Show when={kids().length}>
            <button
              class="sb-e-kids"
              onClick={(e) => {
                e.stopPropagation();
                setExpanded(props.s.id, !isOpen());
              }}
              title="Суб-сессии"
            >
              {kids().length} {isOpen() ? "▾" : "▸"}
            </button>
          </Show>
          <Show when={!props.child}>
            <button
              class="sb-e-x"
              title="Убрать из рабочего набора"
              onClick={(e) => {
                e.stopPropagation();
                const i = panes.ids.indexOf(props.s.id);
                if (i >= 0) panes.close(i);
                dismiss(props.s.id);
              }}
            >
              ✕
            </button>
          </Show>
          <span class="sb-e-n" classList={{ show: altHeld() && !!props.n }}>
            {props.n}
          </span>
        </div>
        <Show when={isOpen()}>
          <For each={kids()}>{(c) => <Row s={c} child />}</For>
        </Show>
      </>
    );
  }

  function Rail() {
    return (
      <aside class="sb-e-rail">
        <div class="sb-e-rail-head">
          <button class="sb-e-home" onClick={home} title="Пульт (Esc)">
            ← Пульт
          </button>
          <span class="sb-grow" />
          <button class="sb-icon" onClick={() => setPalette(true)} title="Поиск по всем сессиям (Ctrl+K)">
            ⌕
          </button>
          <button class="sb-icon" onClick={() => setRail(false)} title="Свернуть (Ctrl+B)">
            ‹
          </button>
        </div>
        <div class="sb-e-list">
          <For each={activeProjects()}>
            {(p) => (
              <Show when={list().some((x) => x.projectId === p.id)}>
                <div class="sb-e-group">{p.name}</div>
                <For each={list().filter((x) => x.projectId === p.id)}>
                  {(x) => <Row s={x} n={list().indexOf(x) + 1} />}
                </For>
              </Show>
            )}
          </For>
        </div>
        <button class="sb-e-new" onClick={() => setNewIn(panes.focused() ? session(panes.focused()!)!.projectId : "bram")}>
          + Новая сессия
        </button>
      </aside>
    );
  }

  /** Свёрнутый список: столбик точек, по одной на сессию, группы через зазор. */
  function Strip() {
    return (
      <aside class="sb-e-strip">
        <button class="sb-icon" onClick={() => setRail(true)} title="Развернуть (Ctrl+B)">
          ›
        </button>
        <For each={activeProjects()}>
          {(p) => (
            <div class="sb-e-strip-group">
              <For each={list().filter((x) => x.projectId === p.id)}>
                {(x) => (
                  <button
                    class="sb-e-strip-item"
                    classList={{ selected: panes.ids.includes(x.id) }}
                    title={`${p.name} · ${x.title}\n${statusLine(x)}`}
                    onClick={(e) => open(x.id, e)}
                  >
                    <Dot s={groupNeed(x) < attention(x) ? childrenOf(x.id).find((c) => attention(c) === groupNeed(x))! : x} />
                  </button>
                )}
              </For>
            </div>
          )}
        </For>
      </aside>
    );
  }

  // ── Пульт ────────────────────────────────────────────────────────

  function Pult() {
    const flat = () => list().flatMap((x) => [x, ...childrenOf(x.id)]);
    const need = () => flat().filter((x) => attention(x) <= 2);
    const running = () => list().filter((x) => (x.status === "running" || x.status === "starting") && attention(x) > 2);
    const mine = () => list().filter((x) => myTurn(x));
    return (
      <div class="sb-e-pult">
        <div class="sb-e-pult-inner">
          <header class="sb-e-pult-head">
            <span class="sb-e-logo">Bram</span>
            <button class="sb-e-search" onClick={() => setPalette(true)}>
              Найти сессию в любом проекте… <kbd>Ctrl K</kbd>
            </button>
            <button class="sb-btn" onClick={() => setNewIn("bram")}>
              + Новая сессия
            </button>
          </header>

          <Show when={need().length}>
            <section class="sb-e-sec">
              <h3>Нужен ты</h3>
              <div class="sb-e-need">
                <For each={need()}>
                  {(x) => (
                    <div class="sb-e-card" onClick={(e) => open(x.id, e)}>
                      <div class="sb-e-card-head">
                        <Dot s={x} />
                        <span class="sb-e-card-title">{x.title}</span>
                        <span class="sb-e-meta">{project(x.projectId)?.name}</span>
                      </div>
                      <Show when={x.status === "awaiting"} fallback={<StatusLine s={x} />}>
                        <div onClick={(e) => e.stopPropagation()}>
                          <PendingPermission s={x} compact />
                        </div>
                      </Show>
                    </div>
                  )}
                </For>
              </div>
            </section>
          </Show>

          <section class="sb-e-sec">
            <h3>Работают</h3>
            <For each={running()} fallback={<div class="sb-e-none">Никто не работает</div>}>
              {(x) => (
                <div class="sb-e-line" onClick={(e) => open(x.id, e)}>
                  <Dot s={x} />
                  <span class="sb-e-line-title">{x.title}</span>
                  <span class="sb-e-line-now">{x.now}</span>
                  <span class="sb-e-meta">{project(x.projectId)?.name}</span>
                </div>
              )}
            </For>
          </section>

          <section class="sb-e-sec">
            <h3>Твой ход</h3>
            <For each={mine()} fallback={<div class="sb-e-none">—</div>}>
              {(x) => (
                <div class="sb-e-line" onClick={(e) => open(x.id, e)}>
                  <Dot s={x} />
                  <span class="sb-e-line-title">{x.title}</span>
                  <span class="sb-e-line-now">{x.preview}</span>
                  <span class="sb-e-meta">
                    {project(x.projectId)?.name} · {timeAgo(x.updatedAt)}
                  </span>
                </div>
              )}
            </For>
          </section>

          <footer class="sb-e-keys">
            <span>
              <kbd>Alt 1…9</kbd> сессия
            </span>
            <span>
              <kbd>Alt J</kbd> следующая, где нужен ты
            </span>
            <span>
              <kbd>Ctrl K</kbd> поиск
            </span>
            <span>
              <kbd>Ctrl</kbd>+клик — рядом
            </span>
            <span>
              <kbd>Esc</kbd> пульт
            </span>
          </footer>
        </div>
      </div>
    );
  }

  // ── Новая сессия ─────────────────────────────────────────────────

  function NewPane() {
    const [text, setText] = createSignal("");
    const pid = () => newIn()!;
    const start = () => {
      const t = text().trim();
      if (!t) return;
      const id = newSession(pid(), t);
      open(id);
    };
    return (
      <div class="sb-e-newpane">
        <div class="sb-e-newbox">
          <div class="sb-e-projects">
            <For each={db.projects}>
              {(p) => (
                <button classList={{ on: p.id === pid() }} onClick={() => setNewIn(p.id)}>
                  {p.name}
                </button>
              )}
            </For>
          </div>
          <textarea
            ref={(el) => queueMicrotask(() => el.focus())}
            placeholder={`Что сделать в ${project(pid())?.name}?  (Enter — запустить)`}
            value={text()}
            onInput={(e) => setText(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                start();
              }
            }}
          />
          <div class="sb-e-newbar">
            <span class="sb-dim">{project(pid())?.path}</span>
            <span class="sb-grow" />
            <button class="sb-btn" onClick={() => setNewIn(null)}>
              Отмена
            </button>
            <button class="sb-btn primary" onClick={start}>
              Запустить
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ── Поиск Ctrl+K ─────────────────────────────────────────────────

  function Palette() {
    const [q, setQ] = createSignal("");
    const [i, setI] = createSignal(0);
    const results = () => searchSessions(q());
    const pick = (x: MSession | undefined) => {
      if (!x) return;
      setPalette(false);
      open(x.id);
    };
    return (
      <div class="sb-e-overlay" onClick={() => setPalette(false)}>
        <div class="sb-e-palette" onClick={(e) => e.stopPropagation()}>
          <input
            ref={(el) => queueMicrotask(() => el.focus())}
            placeholder="Сессия, проект или текст промпта…"
            value={q()}
            onInput={(e) => {
              setQ(e.currentTarget.value);
              setI(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") setI(Math.min(i() + 1, results().length - 1));
              else if (e.key === "ArrowUp") setI(Math.max(i() - 1, 0));
              else if (e.key === "Enter") pick(results()[i()]);
              else if (e.key === "Escape") setPalette(false);
              else return;
              e.preventDefault();
            }}
          />
          <div class="sb-e-results">
            <For each={results()} fallback={<div class="sb-e-none">Ничего не нашлось</div>}>
              {(x, k) => (
                <div
                  class="sb-e-result"
                  classList={{ on: k() === i() }}
                  onMouseEnter={() => setI(k())}
                  onClick={() => pick(x)}
                >
                  <span class="sb-e-row-title">{x.title}</span>
                  <Show when={x.working}>
                    <span class="sb-e-meta">в работе</span>
                  </Show>
                  <span class="sb-grow" />
                  <span class="sb-e-meta">
                    {project(x.projectId)?.name} · {timeAgo(x.updatedAt)}
                  </span>
                </div>
              )}
            </For>
          </div>
        </div>
      </div>
    );
  }

  // ── Сборка ───────────────────────────────────────────────────────

  return (
    <div class="sb-e">
      <Show when={inSession()} fallback={<Pult />}>
        <div class="sb-e-session">
          <Show when={rail()} fallback={<Strip />}>
            <Rail />
          </Show>
          <main class="sb-panes">
            <Show when={newIn() === null} fallback={<NewPane />}>
              <For each={panes.ids}>
                {(id, k) => (
                  <div class="sb-e-pane">
                    <Show when={session(id) && !session(id)!.working && !session(id)!.parentId}>
                      <div class="sb-e-history">
                        Из истории — не в рабочем наборе. Напишешь — попадёт туда сама.
                        <button class="sb-link" onClick={() => take(id)}>
                          Взять в работу
                        </button>
                      </div>
                    </Show>
                    <ChatPane
                      id={id}
                      focused={panes.ids.length > 1 && panes.focus === k()}
                      onFocus={() => panes.setFocus(k())}
                      onClose={() => panes.close(k())}
                      onOpen={open}
                      hideKids={rail()}
                    />
                  </div>
                )}
              </For>
            </Show>
          </main>
        </div>
      </Show>
      <Show when={palette()}>
        <Palette />
      </Show>
    </div>
  );
}

export const variant: Variant = {
  key: "e",
  name: "Пульт ↔ Сессия",
  summary:
    "Собран по разбору рабочего процесса (docs/design/ui.md). Пустое окно — пульт, куда уходишь ждать. Открыл чат — слева плотный список рабочего набора, справа один или два чата. Esc — обратно на пульт.",
  points: [
    "Рабочий набор — сессии, а не проекты: попадают сами, уходят по ✕ в строке. Проект — заголовок группы.",
    "Цвет = нужен ты: оранжевый — разрешение, белая точка — готово и не видел, красный — ошибка. Работает — вращение, «твой ход» — пусто.",
    "Зажми Alt — увидишь номера: Alt+1…9 открывает сессию, Alt+J — следующая, где нужен ты. Порядок в списке не скачет.",
    "Ctrl+клик — второй чат рядом. Ctrl+B — свернуть список в столбик точек. Ctrl+K — поиск по всем сессиям, старые открываются для чтения, «копировать» у промпта.",
    "btw — кнопка в шапке чата или «/btw вопрос» в поле ввода: ответ сбоку, лента не меняется.",
  ],
  View,
};
