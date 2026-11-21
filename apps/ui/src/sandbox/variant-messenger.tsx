/**
 * Вариант B «Мессенджер»: слева список сессий как список чатов (Telegram Desktop),
 * справа — чат. Список сворачивается до колонки аватаров.
 */
import { createMemo, createSignal, For, type JSX, onCleanup, onMount, Show } from "solid-js";
import { createStore } from "solid-js/store";
import {
  activeAll,
  activeProjects,
  activeTop,
  attention,
  childrenOf,
  db,
  groupAttention,
  historyOf,
  type MSession,
  newSession,
  project,
  statusLine,
  timeAgo,
  toggleProject,
} from "./data.ts";
import { createPanes, Dot, PaneRow, ProjectAvatar, StatusLine } from "./parts.tsx";
import type { Variant } from "./variant.ts";
import "./variant-messenger.css";

/** Ширина окна, ниже которой список сам сворачивается в колонку аватаров. */
const NARROW_BELOW = 1100;

function View() {
  const panes = createPanes(2, ["rel"]);
  const [filter, setFilter] = createSignal<string>("all");
  const [query, setQuery] = createSignal("");
  const [flat, setFlat] = createSignal(false);
  const [showHistory, setShowHistory] = createSignal(false);
  const [adding, setAdding] = createSignal(false);
  const [composing, setComposing] = createSignal(false);
  /** null — режим выбирает ширина окна; иначе — выбор пользователя. */
  const [manualNarrow, setManualNarrow] = createSignal<boolean | null>(null);
  const [winWidth, setWinWidth] = createSignal(window.innerWidth);
  /** Свёрнутые дирижёры (по умолчанию развёрнуты). */
  const [folded, setFolded] = createStore<Record<string, boolean>>({});

  onMount(() => {
    const onResize = () => setWinWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    onCleanup(() => window.removeEventListener("resize", onResize));
  });
  const narrow = () => manualNarrow() ?? winWidth() < NARROW_BELOW;

  const inScope = (x: MSession) => filter() === "all" || x.projectId === filter();
  const matches = (x: MSession) => {
    const q = query().trim().toLowerCase();
    if (!q) return true;
    return (
      x.title.toLowerCase().includes(q) ||
      project(x.projectId)?.name.toLowerCase().includes(q) ||
      childrenOf(x.id).some((c) => c.title.toLowerCase().includes(q))
    );
  };

  /** Строки верхнего уровня: дирижёры с вложенными суб-сессиями или все плоско. */
  const rows = createMemo(() => {
    const list = flat() ? activeAll() : activeTop(filter() === "all" ? undefined : filter());
    return list.filter((x) => inScope(x) && matches(x));
  });
  const rank = (x: MSession) => (flat() ? attention(x) : groupAttention(x));
  const needYou = () => rows().filter((x) => rank(x) <= 2);
  const working = () => rows().filter((x) => rank(x) === 3 || rank(x) === 4);
  const recent = () => rows().filter((x) => rank(x) > 4);
  const history = createMemo(() =>
    activeProjects()
      .filter((p) => filter() === "all" || p.id === filter())
      .flatMap((p) => historyOf(p.id))
      .filter(matches)
      .sort((a, b) => b.updatedAt - a.updatedAt),
  );

  const open = (id: string, e: MouseEvent) => {
    panes.open(id, e);
    setComposing(false);
  };
  const selected = (id: string) => panes.ids.includes(id);
  const inactive = () => db.projects.filter((p) => !p.active);

  const isFolded = (id: string) => !!folded[id];
  const toggleFold = (id: string) => setFolded(id, !folded[id]);

  return (
    <div class="sb-b" classList={{ narrow: narrow() }}>
      <aside class="sb-b-list">
        <Show
          when={!narrow()}
          fallback={
            <NarrowColumn
              rows={rows()}
              selected={selected}
              open={open}
              onExpand={() => setManualNarrow(false)}
              onNew={() => setComposing(true)}
            />
          }
        >
          <div class="sb-b-head">
            <button class="sb-icon" title="Свернуть список" onClick={() => setManualNarrow(true)}>
              ☰
            </button>
            <input
              class="sb-b-search"
              placeholder="Поиск"
              value={query()}
              onInput={(e) => setQuery(e.currentTarget.value)}
            />
            <button
              class="sb-icon"
              classList={{ on: composing() }}
              title="Новая сессия"
              onClick={() => setComposing(!composing())}
            >
              ✎
            </button>
          </div>

          <div class="sb-b-chips">
            <button class="sb-b-chip" classList={{ on: filter() === "all" }} onClick={() => setFilter("all")}>
              Все
            </button>
            <For each={activeProjects()}>
              {(p) => (
                <span
                  class="sb-b-chip"
                  classList={{ on: filter() === p.id }}
                  onClick={() => setFilter(p.id)}
                >
                  {p.name}
                  <button
                    class="sb-b-chip-x"
                    title="Убрать из рабочего набора"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (filter() === p.id) setFilter("all");
                      toggleProject(p.id, false);
                    }}
                  >
                    ×
                  </button>
                </span>
              )}
            </For>
            <span class="sb-b-add-wrap">
              <button class="sb-b-chip add" title="Добавить проект в рабочий набор" onClick={() => setAdding(!adding())}>
                +
              </button>
              <Show when={adding()}>
                <div class="sb-b-menu" onMouseLeave={() => setAdding(false)}>
                  <div class="sb-b-menu-title">Добавить в рабочий набор</div>
                  <For each={inactive()} fallback={<div class="sb-dim sb-b-menu-empty">Все проекты уже в наборе</div>}>
                    {(p) => (
                      <button
                        class="sb-b-menu-item"
                        onClick={() => {
                          toggleProject(p.id, true);
                          setAdding(false);
                        }}
                      >
                        <ProjectAvatar projectId={p.id} size={20} />
                        <span>{p.name}</span>
                        <span class="sb-dim sb-b-menu-path">{p.path}</span>
                      </button>
                    )}
                  </For>
                </div>
              </Show>
            </span>
          </div>

          <div class="sb-b-scroll">
            <Section title="Нужен ты" rows={needYou()} flat={flat()} selected={selected} open={open} folded={isFolded} toggle={toggleFold} />
            <Section title="В работе" rows={working()} flat={flat()} selected={selected} open={open} folded={isFolded} toggle={toggleFold} />
            <Section title="Недавние" rows={recent()} flat={flat()} selected={selected} open={open} folded={isFolded} toggle={toggleFold} />
            <Show when={!rows().length}>
              <div class="sb-b-nothing">Ничего не нашлось</div>
            </Show>
            <button class="sb-b-section-title toggle" onClick={() => setShowHistory(!showHistory())}>
              <span class="sb-b-tri" classList={{ open: showHistory() }}>
                ▸
              </span>
              История
              <span class="sb-b-section-count">{history().length}</span>
            </button>
            <Show when={showHistory()}>
              <For each={history()}>
                {(x) => <ChatRow s={x} selected={selected(x.id)} onClick={(e) => open(x.id, e)} muted />}
              </For>
            </Show>
          </div>

          <div class="sb-b-foot">
            <label class="sb-b-switch" title="Показывать суб-сессии отдельными строками">
              <input type="checkbox" checked={flat()} onChange={(e) => setFlat(e.currentTarget.checked)} />
              суб-сессии отдельно
            </label>
            <span class="sb-dim">Ctrl+клик — открыть рядом</span>
          </div>
        </Show>
      </aside>

      <main class="sb-b-main">
        <Show when={composing()} fallback={<PaneRow panes={panes} empty={<Empty />} />}>
          <NewSession
            defaultProject={filter() === "all" ? activeProjects()[0]?.id : filter()}
            onCancel={() => setComposing(false)}
            onStarted={(id) => {
              setComposing(false);
              panes.open(id);
            }}
          />
        </Show>
      </main>
    </div>
  );
}

// ── Секции и строки ────────────────────────────────────────────────

function Section(props: {
  title: string;
  rows: MSession[];
  flat: boolean;
  selected: (id: string) => boolean;
  open: (id: string, e: MouseEvent) => void;
  folded: (id: string) => boolean;
  toggle: (id: string) => void;
}) {
  return (
    <Show when={props.rows.length}>
      <div class="sb-b-section-title">
        {props.title}
        <span class="sb-b-section-count">{props.rows.length}</span>
      </div>
      <For each={props.rows}>
        {(x) => {
          const kids = () => (props.flat ? [] : childrenOf(x.id));
          const isOpen = () => kids().length > 0 && !props.folded(x.id);
          return (
            <>
              <ChatRow
                s={x}
                selected={props.selected(x.id)}
                onClick={(e) => props.open(x.id, e)}
                fold={kids().length ? { open: isOpen(), toggle: () => props.toggle(x.id) } : undefined}
              />
              <Show when={isOpen()}>
                <div class="sb-b-kids">
                  <For each={kids()}>
                    {(c) => <ChatRow s={c} selected={props.selected(c.id)} onClick={(e) => props.open(c.id, e)} child parent={x} />}
                  </For>
                </div>
              </Show>
            </>
          );
        }}
      </For>
    </Show>
  );
}

function ChatRow(props: {
  s: MSession;
  selected: boolean;
  onClick: (e: MouseEvent) => void;
  fold?: { open: boolean; toggle: () => void };
  child?: boolean;
  parent?: MSession;
  muted?: boolean;
}) {
  /** У суб-сессии проект показываем, только если он не как у дирижёра. */
  const showProject = () => !props.child || (props.parent && props.parent.projectId !== props.s.projectId);
  return (
    <div
      class="sb-b-row"
      classList={{
        selected: props.selected,
        unread: props.s.unread,
        child: props.child,
        muted: props.muted,
      }}
      onClick={(e) => props.onClick(e)}
      title={props.s.title}
    >
      <Show when={!props.child} fallback={<span class="sb-b-kid-dot"><Dot s={props.s} /></span>}>
        <span class="sb-b-ava">
          <ProjectAvatar projectId={props.s.projectId} size={34} />
          <span class="sb-b-ava-dot">
            <Dot s={props.s} />
          </span>
        </span>
      </Show>
      <span class="sb-b-row-main">
        <span class="sb-b-row-top">
          <span class="sb-b-row-title">{props.s.title}</span>
          <span class="sb-b-row-time">{timeAgo(props.s.updatedAt)}</span>
        </span>
        <Show when={!props.child}>
          <span class="sb-b-row-bottom">
            <span class="sb-b-row-line">
              <Show when={showProject()}>{project(props.s.projectId)?.name} · </Show>
              {statusLine(props.s)}
            </span>
            <Show when={props.fold}>
              {(f) => (
                <button
                  class="sb-b-fold"
                  onClick={(e) => {
                    e.stopPropagation();
                    f().toggle();
                  }}
                  title={f().open ? "Свернуть суб-сессии" : "Развернуть суб-сессии"}
                >
                  {childrenOf(props.s.id).length} {f().open ? "▾" : "▸"}
                </button>
              )}
            </Show>
          </span>
        </Show>
      </span>
    </div>
  );
}

// ── Узкий режим: колонка аватаров ──────────────────────────────────

function NarrowColumn(props: {
  rows: MSession[];
  selected: (id: string) => boolean;
  open: (id: string, e: MouseEvent) => void;
  onExpand: () => void;
  onNew: () => void;
}) {
  const [tip, setTip] = createSignal<{ s: MSession; y: number } | null>(null);
  const show = (s: MSession, e: MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setTip({ s, y: r.top + r.height / 2 });
  };
  return (
    <div class="sb-b-narrow">
      <button class="sb-icon" title="Развернуть список" onClick={() => props.onExpand()}>
        ☰
      </button>
      <button class="sb-icon" title="Новая сессия" onClick={() => props.onNew()}>
        ✎
      </button>
      <div class="sb-b-narrow-scroll" onScroll={() => setTip(null)}>
        <For each={props.rows}>
          {(x, i) => (
            <>
              <Show when={i() > 0 && groupAttention(props.rows[i() - 1]!) <= 2 && groupAttention(x) > 2}>
                <div class="sb-b-narrow-sep" />
              </Show>
              <button
                class="sb-b-narrow-item"
                classList={{ selected: props.selected(x.id), unread: x.unread }}
                onClick={(e) => props.open(x.id, e)}
                onMouseEnter={(e) => show(x, e)}
                onMouseLeave={() => setTip(null)}
              >
                <ProjectAvatar projectId={x.projectId} size={38} />
                <span class="sb-b-ava-dot">
                  <Dot s={x} />
                </span>
              </button>
            </>
          )}
        </For>
      </div>
      <Show when={tip()}>
        {(t) => (
          <div class="sb-b-tip" style={{ top: `${t().y}px` }}>
            <div class="sb-b-tip-title">{t().s.title}</div>
            <div class="sb-b-tip-proj">
              {project(t().s.projectId)?.name}
              <Show when={childrenOf(t().s.id).length}>
                <span class="sb-dim"> · {childrenOf(t().s.id).length} суб-сессии</span>
              </Show>
            </div>
            <StatusLine s={t().s} />
          </div>
        )}
      </Show>
    </div>
  );
}

// ── Новая сессия и пустой экран ────────────────────────────────────

function NewSession(props: { defaultProject?: string; onCancel: () => void; onStarted: (id: string) => void }) {
  const [pid, setPid] = createSignal(props.defaultProject ?? activeProjects()[0]?.id ?? "");
  const [text, setText] = createSignal("");
  const start = () => {
    const t = text().trim();
    if (!t || !pid()) return;
    props.onStarted(newSession(pid(), t));
  };
  return (
    <div class="sb-b-new">
      <div class="sb-b-new-card">
        <h2>Новая сессия</h2>
        <div class="sb-b-new-projects">
          <For each={activeProjects()}>
            {(p) => (
              <button
                class="sb-b-chip"
                classList={{ on: pid() === p.id }}
                onClick={() => setPid(p.id)}
              >
                {p.name}
              </button>
            )}
          </For>
        </div>
        <textarea
          class="sb-b-new-input"
          rows={5}
          placeholder="Что сделать? (Ctrl+Enter — запустить)"
          value={text()}
          onInput={(e) => setText(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) start();
            if (e.key === "Escape") props.onCancel();
          }}
          ref={(el) => queueMicrotask(() => el.focus())}
        />
        <div class="sb-b-new-actions">
          <span class="sb-dim">{project(pid())?.path}</span>
          <span class="sb-grow" />
          <button class="sb-btn" onClick={() => props.onCancel()}>
            Отмена
          </button>
          <button class="sb-btn primary" disabled={!text().trim()} onClick={start}>
            Запустить
          </button>
        </div>
      </div>
    </div>
  );
}

function Empty(): JSX.Element {
  return <div class="sb-empty">Выбери сессию в списке слева</div>;
}

export const variant: Variant = {
  key: "b",
  name: "Мессенджер",
  summary:
    "Сессии — как чаты в Telegram Desktop: один список слева, срочные наверху, справа открытый чат. Строка: аватар проекта с меткой состояния, заголовок, время и одна строка о том, что происходит.",
  points: [
    "Секции «Нужен ты / В работе / Недавние». Метка на аватаре — единственная: дуга — работает, оранжевая — ждёт разрешения, белая — готово, красная — ошибка, пусто — твой ход.",
    "Дирижёр: счётчик «3 ▾» справа во второй строке; суб-сессии — с точкой в колонке аватара, заголовки на одной линии с дирижёром.",
    "Чипы над списком — фильтр по проекту; × убирает проект из набора, + добавляет.",
    "☰ или узкое окно (<1100px) — колонка аватаров. Ctrl+клик — второй чат рядом.",
  ],
  View,
};
