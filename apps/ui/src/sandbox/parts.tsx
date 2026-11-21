/**
 * Общие куски песочницы: чат в стиле Claude Code для VS Code, строки/карточки
 * сессий «на ладони», пилюли статус-бара. Варианты раскладки собираются из них.
 */
import { createEffect, createSignal, For, type JSX, Match, on, Show, Switch } from "solid-js";
import { createStore } from "solid-js/store";
import { Markdown } from "../components/Markdown.tsx";
import {
  activeAll,
  answerPermission,
  askBtw,
  attention,
  childrenOf,
  counts,
  markRead,
  type MItem,
  type MSession,
  MODELS,
  MODES,
  type Mode,
  pendingPermission,
  project,
  send,
  session,
  setMode,
  setModel,
  STATUS_LABEL,
  statusLine,
  stop,
  timeAgo,
} from "./data.ts";

// ── Мелочи ─────────────────────────────────────────────────────────

/** Точка статуса. Непрочитанный результат — отдельный вид (зелёная с ореолом). */
export function Dot(props: { s: MSession; size?: "sm" }) {
  const kind = () => (props.s.status === "idle" && props.s.unread ? "done" : props.s.status);
  return (
    <span
      class={`sb-dot ${kind()}`}
      classList={{ sm: props.size === "sm" }}
      title={kind() === "done" ? "Готово, не прочитано" : STATUS_LABEL[props.s.status]}
    />
  );
}

export function ProjectTag(props: { projectId: string; short?: boolean }) {
  const p = () => project(props.projectId);
  return (
    <span class="sb-ptag" style={{ "--pc": p()?.color }}>
      {props.short ? p()?.name.slice(0, 2) : p()?.name}
    </span>
  );
}

/** Буква-аватар проекта (для свёрнутых панелей и списков). */
export function ProjectAvatar(props: { projectId: string; size?: number }) {
  const p = () => project(props.projectId);
  return (
    <span class="sb-avatar" style={{ "--pc": p()?.color, "--sz": `${props.size ?? 28}px` }}>
      {p()?.name[0]?.toUpperCase()}
    </span>
  );
}

/** Ряд мини-точек суб-сессий дирижёра. */
export function SubDots(props: { id: string }) {
  return (
    <Show when={childrenOf(props.id).length}>
      <span class="sb-subdots" title="Суб-сессии">
        <For each={childrenOf(props.id)}>{(c) => <Dot s={c} size="sm" />}</For>
      </span>
    </Show>
  );
}

export function StatusLine(props: { s: MSession }) {
  return (
    <span class={`sb-line ${props.s.status}`} classList={{ unread: props.s.unread }}>
      {statusLine(props.s)}
    </span>
  );
}

// ── Строка сессии (списки, дерево) ─────────────────────────────────

export function SessionRow(props: {
  s: MSession;
  selected?: boolean;
  showProject?: boolean;
  /** Двухстрочный вид: заголовок + что происходит. */
  twoLine?: boolean;
  depth?: number;
  onClick: (e: MouseEvent) => void;
  right?: JSX.Element;
}) {
  return (
    <button
      class="sb-row"
      classList={{ selected: props.selected, two: props.twoLine, unread: props.s.unread }}
      style={{ "padding-left": `${8 + (props.depth ?? 0) * 14}px` }}
      onClick={(e) => props.onClick(e)}
      title={props.s.title}
    >
      <Dot s={props.s} />
      <span class="sb-row-main">
        <span class="sb-row-top">
          <span class="sb-row-title">{props.s.title}</span>
          <Show when={props.showProject}>
            <ProjectTag projectId={props.s.projectId} />
          </Show>
          <span class="sb-time">{timeAgo(props.s.updatedAt)}</span>
        </span>
        <Show when={props.twoLine}>
          <StatusLine s={props.s} />
        </Show>
      </span>
      {props.right}
    </button>
  );
}

// ── Карточка «на ладони» ───────────────────────────────────────────

export function SessionCard(props: {
  s: MSession;
  selected?: boolean;
  showProject?: boolean;
  /** Показать суб-сессии строками внутри карточки (иначе — мини-точками). */
  expandSubs?: boolean;
  onOpen: (id: string, e: MouseEvent) => void;
}) {
  const kids = () => childrenOf(props.s.id);
  return (
    <div
      class={`sb-card a${attention(props.s)}`}
      classList={{ selected: props.selected, unread: props.s.unread }}
      onClick={(e) => props.onOpen(props.s.id, e)}
    >
      <div class="sb-card-head">
        <Dot s={props.s} />
        <span class="sb-card-title">{props.s.title}</span>
        <span class="sb-time">{timeAgo(props.s.updatedAt)}</span>
      </div>
      <div class="sb-card-line">
        <StatusLine s={props.s} />
      </div>
      <div class="sb-card-foot">
        <Show when={props.showProject}>
          <ProjectTag projectId={props.s.projectId} />
        </Show>
        <Show when={kids().length && !props.expandSubs}>
          <SubDots id={props.s.id} />
          <span class="sb-dim">{kids().length} суб</span>
        </Show>
        <span class="sb-ctx" title="Заполненность контекста">
          <span style={{ width: `${props.s.context}%` }} />
        </span>
      </div>
      <Show when={kids().length && props.expandSubs}>
        <div class="sb-card-subs">
          <For each={kids()}>
            {(c) => (
              <div
                class="sb-card-sub"
                onClick={(e) => {
                  e.stopPropagation();
                  props.onOpen(c.id, e);
                }}
              >
                <Dot s={c} size="sm" />
                <span class="sb-card-sub-title">{c.title}</span>
                <Show when={c.projectId !== props.s.projectId}>
                  <ProjectTag projectId={c.projectId} />
                </Show>
              </div>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

// ── Пилюля и статус-бар ────────────────────────────────────────────

export function Pill(props: { s: MSession; selected?: boolean; onClick: (e: MouseEvent) => void }) {
  return (
    <button
      class={`sb-pill a${attention(props.s)}`}
      classList={{ selected: props.selected }}
      onClick={(e) => props.onClick(e)}
      title={`${project(props.s.projectId)?.name} · ${props.s.title}\n${statusLine(props.s)}`}
    >
      <span class="sb-pill-bar" style={{ background: project(props.s.projectId)?.color }} />
      <Dot s={props.s} />
      <span class="sb-pill-title">{props.s.title}</span>
      <Show when={props.s.conductor}>
        <SubDots id={props.s.id} />
      </Show>
    </button>
  );
}

export function Counters() {
  const c = () => counts();
  return (
    <span class="sb-counters">
      <Show when={c().awaiting}>
        <span class="sb-count awaiting">⚑ {c().awaiting} ждут</span>
      </Show>
      <Show when={c().error}>
        <span class="sb-count error">✕ {c().error}</span>
      </Show>
      <Show when={c().done}>
        <span class="sb-count done">✓ {c().done} готово</span>
      </Show>
      <span class="sb-count running">● {c().running} в работе</span>
    </span>
  );
}

/**
 * Тонкая полоса внизу: все активные сессии, срочные первыми.
 * Суб-сессии по умолчанию спрятаны в дирижёра (его пилюля показывает их точками).
 */
export function StatusBar(props: {
  openIds: string[];
  onOpen: (id: string, e: MouseEvent) => void;
  /** Не показывать сессии, которые и так видны на экране. */
  hideOpen?: boolean;
  children?: JSX.Element;
}) {
  const [flat, setFlat] = createSignal(false);
  const list = () =>
    activeAll()
      .filter((x) => flat() || !x.parentId || attention(x) < attention(session(x.parentId)!))
      .filter((x) => !props.hideOpen || !props.openIds.includes(x.id));
  return (
    <div class="sb-statusbar">
      <Counters />
      <div class="sb-statusbar-pills">
        <For each={list()}>
          {(x) => <Pill s={x} selected={props.openIds.includes(x.id)} onClick={(e) => props.onOpen(x.id, e)} />}
        </For>
      </div>
      <button
        class="sb-tiny"
        classList={{ on: flat() }}
        onClick={() => setFlat(!flat())}
        title="Показывать суб-сессии отдельно или внутри дирижёра"
      >
        {flat() ? "суб: отдельно" : "суб: в дирижёре"}
      </button>
      {props.children}
    </div>
  );
}

// ── Чат ────────────────────────────────────────────────────────────

function ToolItem(props: { item: Extract<MItem, { kind: "tool" }> }) {
  return (
    <details class="sb-tool" classList={{ error: props.item.error }}>
      <summary>
        <span class="sb-tool-dot" />
        <span class="sb-tool-name">{props.item.name}</span>
        <span class="sb-tool-sum">{props.item.summary}</span>
      </summary>
      <Show when={props.item.diff}>
        <pre class="sb-diff">
          <For each={props.item.diff!.split("\n")}>
            {(l) => <div class={l.startsWith("+") ? "add" : l.startsWith("-") ? "del" : l.startsWith("@@") ? "hunk" : ""}>{l}</div>}
          </For>
        </pre>
      </Show>
      <Show when={props.item.output}>
        <pre class="sb-tool-out">{props.item.output}</pre>
      </Show>
    </details>
  );
}

export function PermissionCard(props: { s: MSession; item: Extract<MItem, { kind: "permission" }>; compact?: boolean }) {
  const answer = (a: string) => answerPermission(props.s.id, props.item.id, a);
  return (
    <div class="sb-perm" classList={{ answered: !!props.item.answer, compact: props.compact }}>
      <div class="sb-perm-head">
        <span class="sb-perm-icon">⚑</span>
        <span>
          <b>{props.item.tool}</b> {props.item.title}
        </span>
      </div>
      <Show when={!props.compact}>
        <pre class="sb-perm-input">{props.item.input}</pre>
      </Show>
      <Show
        when={!props.item.answer}
        fallback={<div class="sb-perm-answer">Ответ: {props.item.answer}</div>}
      >
        <div class="sb-perm-actions">
          <button class="sb-btn primary" onClick={() => answer("Да")}>
            Да
          </button>
          <button class="sb-btn" onClick={() => answer("Да, и больше не спрашивать")}>
            Да, всегда
          </button>
          <button class="sb-btn danger" onClick={() => answer("Нет")}>
            Нет
          </button>
        </div>
      </Show>
    </div>
  );
}

function Item(props: { s: MSession; item: MItem }) {
  return (
    <Switch>
      <Match when={props.item.kind === "user" && props.item}>
        {(i) => (
          <div class="sb-msg-user">
            {i().text}
            <CopyButton text={i().text} />
          </div>
        )}
      </Match>
      <Match when={props.item.kind === "assistant" && props.item}>
        {(i) => (
          <div class="sb-msg-asst">
            <Markdown text={i().text} />
          </div>
        )}
      </Match>
      <Match when={props.item.kind === "thinking" && props.item}>
        {(i) => (
          <details class="sb-thinking">
            <summary>✻ Размышления</summary>
            <div>{i().text}</div>
          </details>
        )}
      </Match>
      <Match when={props.item.kind === "tool" && props.item}>{(i) => <ToolItem item={i()} />}</Match>
      <Match when={props.item.kind === "permission" && props.item}>
        {(i) => <PermissionCard s={props.s} item={i()} />}
      </Match>
      <Match when={props.item.kind === "system" && props.item}>
        {(i) => (
          <div class="sb-msg-sys" classList={{ error: i().error }}>
            {i().text}
          </div>
        )}
      </Match>
    </Switch>
  );
}

function CopyButton(props: { text: string }) {
  const [done, setDone] = createSignal(false);
  return (
    <button
      class="sb-copy"
      title="Копировать промпт"
      onClick={() => {
        void navigator.clipboard?.writeText(props.text);
        setDone(true);
        setTimeout(() => setDone(false), 1200);
      }}
    >
      {done() ? "скопировано" : "копировать"}
    </button>
  );
}

/** Панель побочных вопросов (/btw) справа от ленты. */
function BtwPanel(props: { s: MSession; onClose: () => void }) {
  const [q, setQ] = createSignal("");
  const ask = () => {
    const t = q().trim();
    if (!t) return;
    askBtw(props.s.id, t);
    setQ("");
  };
  return (
    <aside class="sb-btw">
      <div class="sb-btw-head">
        <span>Побочные вопросы</span>
        <span class="sb-grow" />
        <button class="sb-icon" onClick={() => props.onClose()} title="Закрыть">
          ✕
        </button>
      </div>
      <div class="sb-btw-list">
        <For each={props.s.btw} fallback={<div class="sb-dim sb-btw-empty">Спроси что-то, не сбивая агента с задачи.</div>}>
          {(b) => (
            <div class="sb-btw-item">
              <div class="sb-btw-q">{b.q}</div>
              <Show when={b.a} fallback={<div class="sb-dim">…</div>}>
                {(a) => <Markdown text={a()} />}
              </Show>
            </div>
          )}
        </For>
      </div>
      <textarea
        class="sb-btw-input"
        rows={2}
        placeholder="Вопрос… (Enter)"
        value={q()}
        onInput={(e) => setQ(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            ask();
          }
        }}
      />
    </aside>
  );
}

function Select<T extends string>(props: {
  value: T;
  options: { id: T; label: string }[];
  onChange: (v: T) => void;
  title: string;
}) {
  return (
    <label class="sb-select" title={props.title}>
      <select value={props.value} onChange={(e) => props.onChange(e.currentTarget.value as T)}>
        <For each={props.options}>{(o) => <option value={o.id}>{o.label}</option>}</For>
      </select>
    </label>
  );
}

export function Composer(props: { s: MSession; autofocus?: boolean; onBtw?: () => void }) {
  const [text, setText] = createSignal("");
  let ref: HTMLTextAreaElement | undefined;
  const busy = () => props.s.status === "running" || props.s.status === "starting";
  const submit = () => {
    const t = text().trim();
    if (!t) return;
    const btw = /^\/btw\s+/i.exec(t);
    if (btw) {
      askBtw(props.s.id, t.slice(btw[0].length));
      props.onBtw?.();
    } else send(props.s.id, t);
    setText("");
  };
  createEffect(on(() => props.s.id, () => props.autofocus && ref?.focus()));
  return (
    <div class="sb-composer">
      <textarea
        ref={ref}
        rows={2}
        placeholder={busy() ? "Агент работает — сообщение встанет в очередь…" : "Сообщение для Claude…  (Enter — отправить, Shift+Enter — перенос)"}
        value={text()}
        onInput={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
        }}
      />
      <div class="sb-composer-bar">
        <Select<Mode>
          title="Режим разрешений"
          value={props.s.mode}
          options={MODES}
          onChange={(m) => setMode(props.s.id, m)}
        />
        <Select
          title="Модель"
          value={props.s.model}
          options={MODELS.map((m) => ({ id: m, label: m }))}
          onChange={(m) => setModel(props.s.id, m)}
        />
        <span class="sb-dim sb-ctx-text" title="Заполненность контекста">
          {props.s.context}% контекста
        </span>
        <span class="sb-grow" />
        <Show
          when={busy()}
          fallback={
            <button class="sb-send" disabled={!text().trim()} onClick={submit} title="Отправить">
              ↑
            </button>
          }
        >
          <button class="sb-send stop" onClick={() => stop(props.s.id)} title="Остановить">
            ■
          </button>
        </Show>
      </div>
    </div>
  );
}

/**
 * Чат одной сессии. Шапка компактная: проект, заголовок, статус;
 * у дирижёра — строка суб-сессий, у суб-сессии — ссылка на дирижёра.
 */
export function ChatPane(props: {
  id: string;
  focused?: boolean;
  onFocus?: () => void;
  onClose?: () => void;
  onOpen?: (id: string, e: MouseEvent) => void;
  /** Доп. кнопки в шапке. */
  actions?: JSX.Element;
  hideHeader?: boolean;
  /** Не показывать полосу суб-сессий (если они и так видны в списке рядом). */
  hideKids?: boolean;
}) {
  const s = () => session(props.id);
  const [btwOpen, setBtwOpen] = createSignal(false);
  let feed: HTMLDivElement | undefined;
  // Прокрутка вниз при новых элементах, если и так были внизу.
  createEffect(
    on(
      () => s()?.items.length,
      () => {
        if (!feed) return;
        const nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 120;
        if (nearBottom) queueMicrotask(() => feed && (feed.scrollTop = feed.scrollHeight));
      },
    ),
  );
  createEffect(on(() => props.id, () => queueMicrotask(() => feed && (feed.scrollTop = feed.scrollHeight))));
  // Открытый чат = результат увиден.
  createEffect(() => {
    if (s()?.unread) markRead(props.id);
  });
  return (
    <Show when={s()} fallback={<div class="sb-empty">Сессия не найдена</div>}>
      {(x) => (
        <section
          class="sb-chat"
          classList={{ focused: props.focused }}
          style={{ "--pc": project(x().projectId)?.color }}
          onMouseDown={() => props.onFocus?.()}
        >
          <Show when={!props.hideHeader}>
            <header class="sb-chat-head">
              <div class="sb-chat-titles">
                <div class="sb-chat-title">{x().title}</div>
                <div class="sb-chat-sub">
                  <span>{project(x().projectId)?.name}</span>
                  <Show when={x().status !== "idle"}>
                    <span>·</span>
                    <span class={`sb-status-text ${x().status}`}>{STATUS_LABEL[x().status]}</span>
                  </Show>
                  <Show when={x().parentId}>
                    {(pid) => (
                      <>
                        <span>·</span>
                        <button class="sb-link" onClick={(e) => props.onOpen?.(pid(), e)}>
                          из «{session(pid())?.title}»
                        </button>
                      </>
                    )}
                  </Show>
                </div>
              </div>
              <div class="sb-chat-actions">
                {props.actions}
                <button
                  class="sb-icon sb-btw-toggle"
                  classList={{ on: btwOpen() }}
                  onClick={() => setBtwOpen(!btwOpen())}
                  title="Побочный вопрос (/btw) — не попадает в основную ленту"
                >
                  btw
                  <Show when={x().btw.length}>
                    <span class="sb-btw-count">{x().btw.length}</span>
                  </Show>
                </button>
                <Show when={props.onClose}>
                  <button class="sb-icon" onClick={() => props.onClose?.()} title="Закрыть">
                    ✕
                  </button>
                </Show>
              </div>
            </header>
            <Show when={!props.hideKids && childrenOf(x().id).length}>
              <div class="sb-chat-kids">
                <For each={childrenOf(x().id)}>
                  {(c) => (
                    <button class="sb-kid" onClick={(e) => props.onOpen?.(c.id, e)} title={statusLine(c)}>
                      <Dot s={c} size="sm" />
                      {c.title}
                      <Show when={c.projectId !== x().projectId}>
                        <ProjectTag projectId={c.projectId} />
                      </Show>
                    </button>
                  )}
                </For>
              </div>
            </Show>
          </Show>
          <div class="sb-chat-body">
            <div class="sb-chat-main">
              <div class="sb-feed" ref={feed}>
                <For each={x().items}>{(item) => <Item s={x()} item={item} />}</For>
                <Show when={x().status === "running" || x().status === "starting"}>
                  <div class="sb-working">
                    <span class="sb-spinner">✻</span> {x().now ?? "Работает…"}
                  </div>
                </Show>
              </div>
              <Composer s={x()} autofocus={props.focused} onBtw={() => setBtwOpen(true)} />
            </div>
            <Show when={btwOpen()}>
              <BtwPanel s={x()} onClose={() => setBtwOpen(false)} />
            </Show>
          </div>
        </section>
      )}
    </Show>
  );
}

/** Карточка разрешения для мест вне чата (входящие, всплывашки). */
export function PendingPermission(props: { s: MSession; compact?: boolean }) {
  return <Show when={pendingPermission(props.s)}>{(p) => <PermissionCard s={props.s} item={p()} compact={props.compact} />}</Show>;
}

// ── Несколько чатов рядом ──────────────────────────────────────────

/**
 * Набор открытых чатов (панелей). Клик — заменить чат в активной панели,
 * Ctrl/⌘+клик — открыть рядом (до max панелей).
 */
export function createPanes(max = 3, initial: string[] = []) {
  const [st, setSt] = createStore({ ids: initial, focus: 0 });
  const open = (id: string, e?: MouseEvent | { split?: boolean }) => {
    const split = e instanceof MouseEvent ? e.ctrlKey || e.metaKey : !!e?.split;
    const at = st.ids.indexOf(id);
    if (at >= 0) return setSt("focus", at);
    if (!st.ids.length) return setSt({ ids: [id], focus: 0 });
    if (split && st.ids.length < max) return setSt({ ids: [...st.ids, id], focus: st.ids.length });
    setSt("ids", st.focus, id);
  };
  const close = (i: number) =>
    setSt((s) => {
      const ids = s.ids.filter((_, j) => j !== i);
      return { ids, focus: Math.min(s.focus, Math.max(0, ids.length - 1)) };
    });
  return {
    get ids() {
      return st.ids;
    },
    get focus() {
      return st.focus;
    },
    focused: () => st.ids[st.focus],
    setFocus: (i: number) => setSt("focus", i),
    open,
    close,
    max,
  };
}
export type Panes = ReturnType<typeof createPanes>;

/** Ряд панелей чатов. */
export function PaneRow(props: { panes: Panes; empty?: JSX.Element }) {
  return (
    <div class="sb-panes">
      <Show when={props.panes.ids.length} fallback={props.empty ?? <div class="sb-empty">Открой сессию</div>}>
        <For each={props.panes.ids}>
          {(id, i) => (
            <ChatPane
              id={id}
              focused={props.panes.ids.length > 1 && props.panes.focus === i()}
              onFocus={() => props.panes.setFocus(i())}
              onClose={() => props.panes.close(i())}
              onOpen={(cid, e) => props.panes.open(cid, e)}
            />
          )}
        </For>
      </Show>
    </div>
  );
}
