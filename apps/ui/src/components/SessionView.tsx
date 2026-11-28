import type { ChildSession, LiveStatus, QueuedPrompt, SessionItem } from "@bram/protocol";
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  Match,
  on,
  onCleanup,
  onMount,
  Show,
  Switch,
} from "solid-js";
import { api } from "../api.ts";
import type { OpenFn } from "../App.tsx";
import { saveDraft } from "../drafts.ts";
import { projectCwd } from "../files.ts";
import { hostName, hostOfProject, isOffline } from "../hosts.ts";
import { fileLinkAt, resolveInside } from "../links.ts";
import { debounce, emitLocal, inboxFor, isWorking, live, onLiveEvent, permissionsFor } from "../live.ts";
import { windowFocused } from "../notify.ts";
import { reconciled } from "../reconciled.ts";
import { activeElsewhere as ranElsewhere, stateOf } from "../state.ts";
import { ago } from "../time.ts";
import { loadSessionTitles, projectName, sessionTitle } from "../titles.ts";
import { canUnload, take, useChildren } from "../workspace.ts";
import { Composer, type ComposerControl } from "./Composer.tsx";
import { AgentsChip } from "./AgentMap.tsx";
import { canHandoff, handoffOf, HandoffPanel } from "./Handoff.tsx";
import { ConfigBar } from "./ConfigBar.tsx";
import { Markdown } from "./Markdown.tsx";
import { PermissionCard } from "./PermissionCard.tsx";
import { StatusDot } from "./StatusDot.tsx";
import { UsageLine } from "./UsageLine.tsx";
import { McpNotice } from "./McpPanel.tsx";
import { openMcpPanel } from "../mcp.ts";

/** Чат одной сессии. Монтируется заново на каждую сессию в панели (For по объектам панелей в App). */
export function SessionView(props: {
  projectId: string;
  sessionId: string;
  focused?: boolean;
  onFocus?: () => void;
  onClose?: () => void;
  onOpen: OpenFn;
}) {
  // reconciled: при обновлении меняются только новые/изменённые элементы ленты,
  // DOM остальных (и раскрытые блоки инструментов) сохраняется.
  const [detail, { refetch }] = createResource(() => api.session(props.projectId, props.sessionId), {
    storage: reconciled,
  });

  // Открытая сессия считается просмотренной: её записи во «Входящих» убираем.
  // Пока окно не в фокусе, оставляем — человек их ещё не видел.
  let dismissing = false;
  createEffect(() => {
    const pending = windowFocused() && inboxFor(props.sessionId).length > 0;
    if (!pending || dismissing) return;
    dismissing = true;
    void api
      .dismissInbox({ sessionId: props.sessionId })
      .catch(() => {})
      .finally(() => (dismissing = false));
  });

  const refetchSoon = debounce(() => void refetch(), 300);
  // eslint-disable-next-line solid/reactivity -- обработчик события: props читаются в момент события
  onLiveEvent((e) => {
    if (e.type === "session-changed" && e.projectId === props.projectId && e.sessionId === props.sessionId) {
      refetchSoon();
    }
  });

  // Прилипание к низу: как в терминале, пока пользователь не прокрутил вверх.
  // Открывается чат сразу внизу. Высота ленты меняется и после вставки элементов
  // (markdown, картинки, плашки, растущее поле ввода), поэтому прокручиваем на
  // любое изменение содержимого/размера, а «отлипаем» только когда человек сам
  // прокрутил вверх: рост содержимого scrollTop не уменьшает.
  let scroller: HTMLDivElement | undefined;
  let stick = true;
  let lastTop = 0;
  /**
   * Ссылка на файл в ленте (`[a.ts](src/a.ts#L42)`) — во встроенный редактор, если файл в
   * папке проекта (рядом с лентой); иначе ничего (уйти со страницы не даст общий перехват в links.ts).
   */
  const onFeedClick = (e: MouseEvent) => {
    const link = fileLinkAt(e);
    if (!link) return;
    e.preventDefault();
    void projectCwd(props.projectId).then((cwd) => {
      const path = cwd && resolveInside(cwd, link.path);
      // Рядом с лентой, а не вместо неё: читаешь ответ и смотришь файл.
      if (path) props.onOpen({ projectId: props.projectId, sessionId: null, file: { hostId: hostOfProject(props.projectId), path } }, { split: true });
    });
  };

  const onScroll = () => {
    if (!scroller) return;
    const top = scroller.scrollTop;
    if (scroller.scrollHeight - top - scroller.clientHeight < 80) stick = true;
    else if (top < lastTop) stick = false;
    lastTop = top;
  };
  let frame = 0;
  const toBottom = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!stick || !scroller) return;
      scroller.scrollTop = scroller.scrollHeight;
      lastTop = scroller.scrollTop;
    });
  };
  onMount(() => {
    const el = scroller!;
    const mo = new MutationObserver(toBottom);
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    const ro = new ResizeObserver(toBottom);
    ro.observe(el);
    // Картинки в markdown догружаются позже и меняют высоту (load не всплывает — ловим на захвате).
    el.addEventListener("load", toBottom, true);
    toBottom();
    onCleanup(() => {
      mo.disconnect();
      ro.disconnect();
      el.removeEventListener("load", toBottom, true);
      cancelAnimationFrame(frame);
    });
  });

  const loadError = (): string | undefined => {
    const err: unknown = detail.error;
    return err ? `Ошибка: ${err instanceof Error ? err.message : String(err)}` : undefined;
  };
  const session = () => live.sessions[props.sessionId];
  const permissions = () => permissionsFor(props.sessionId);
  // Роль в оркестрации демон добавляет и в live, и в сводку сессии.
  const summary = () => detail.latest?.summary;
  const isConductor = () => !!(session()?.conductor || summary()?.conductor);
  const parentId = () => session()?.parentId ?? summary()?.parentId;
  const parentProjectId = () =>
    session()?.parentProjectId ??
    summary()?.parentProjectId ??
    live.sessions[parentId() ?? ""]?.projectId ??
    // Связи, записанные до появления parentProjectId: дирижёр обычно в том же проекте.
    props.projectId;

  const [actionError, setActionError] = createSignal<string>();
  const [marking, setMarking] = createSignal(false);
  const makeConductor = async () => {
    setMarking(true);
    setActionError(undefined);
    try {
      await api.makeConductor(props.sessionId);
      await refetch();
      // Демон об этом события не шлёт: обновим и списки.
      emitLocal({ type: "session-changed", projectId: props.projectId, sessionId: props.sessionId });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setMarking(false);
    }
  };

  const [restarting, setRestarting] = createSignal(false);
  const restart = async () => {
    setRestarting(true);
    setActionError(undefined);
    try {
      await api.restartSession(props.sessionId);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setRestarting(false);
    }
  };

  let composer: ComposerControl | undefined;
  const queue = () => session()?.queue ?? [];
  /** Убрать из очереди; edit — вернуть текст и картинки в поле ввода. */
  const unqueue = async (item: QueuedPrompt, edit: boolean) => {
    setActionError(undefined);
    try {
      const back = await api.unqueue(props.sessionId, item.id);
      if (edit) composer?.fill(back.text, back.images);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  // ── Форк ──
  const forkedFrom = () => summary()?.forkedFrom;
  // Заголовок исходной сессии для «форк от …» — из списка сессий проекта.
  createEffect(() => {
    const from = forkedFrom();
    if (from && !sessionTitle(from)) void loadSessionTitles(props.projectId);
  });
  /** Индекс последнего сообщения человека: ответы после него — текущий ход. */
  const lastPromptAt = createMemo(() => {
    const items = detail.latest?.items ?? [];
    for (let i = items.length - 1; i >= 0; i--) if (items[i]!.kind === "user") return i;
    return -1;
  });
  const [forking, setForking] = createSignal(false);
  /**
   * Форк до точки элемента. У сообщения человека форк кончается перед ним, а сам текст
   * уходит в черновик форка — переписать и отправить (первое сообщение — обычный resume).
   */
  const fork = async (item: ForkableItem, e: MouseEvent) => {
    if (!item.forkAt || forking()) return;
    setForking(true);
    setActionError(undefined);
    try {
      const res = await api.fork(props.projectId, props.sessionId, item.forkAt);
      if (item.kind === "user") saveDraft(`session:${res.sessionId}`, { text: item.text, images: [] });
      props.onOpen({ projectId: res.projectId, sessionId: res.sessionId }, e);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setForking(false);
    }
  };
  /** Ответ текущего хода, пока агент работает: ход не закончен. */
  const forkBlocked = (index: number) => forking() || offline() || (busy() && index > lastPromptAt());

  const openParent = () => {
    const id = parentId();
    if (id) props.onOpen({ projectId: parentProjectId(), sessionId: id });
  };

  const busy = () => session()?.status === "running" || session()?.status === "awaiting-permission";
  /** Сессия идёт в другом клиенте (VS Code, терминал), а мы к ней не подключены. */
  const activeElsewhere = () => !!detail.latest && ranElsewhere(props.sessionId, detail.latest.summary.updatedAt);
  const statusText = () => {
    if (activeElsewhere()) return "идёт в другом окне";
    const s = session();
    // Работает — подпись хода как у Claude Code: текущая задача или глагол («Cogitating…»).
    if (s?.status === "running" && s.activity) return s.activity;
    return STATUS_TEXT[s?.status ?? "none"];
  };
  /** Из истории: не в рабочем наборе и не суб-сессия (те живут в дирижёре). */
  const fromHistory = () => !isWorking(props.sessionId) && !parentId();
  const [taking, setTaking] = createSignal(false);
  const offline = () => isOffline(props.projectId);
  const [handoffOpen, setHandoffOpen] = createSignal(false);
  const movedTo = () => handoffOf(props.sessionId);
  // Хост снова на связи — перечитать ленту (пока его не было, она могла вырасти).
  createEffect(on(offline, (now, before) => before && !now && void refetch(), { defer: true }));

  return (
    <section class="chat" classList={{ focused: props.focused }} onMouseDown={() => props.onFocus?.()}>
      <header class="chat-head">
        <div class="chat-titles">
          <div class="chat-title">{detail.latest?.summary.title ?? sessionTitle(props.sessionId) ?? "Новая сессия"}</div>
          <div class="chat-sub">
            <span title={session()?.cwd}>{projectName(props.projectId)}</span>
            <span>·</span>
            <button class="link" title="MCP-серверы проекта" onClick={() => openMcpPanel(props.projectId)}>
              MCP
            </button>
            <Show when={statusText()}>
              <span>·</span>
              <span class={`status-text ${session()?.status ?? ""}`}>{statusText()}</span>
            </Show>
            <Show when={detail.latest}>
              {(d) => (
                <>
                  <span>·</span>
                  <span>{ago(d().summary.updatedAt)}</span>
                  <Show when={d().totalItems > d().items.length}>
                    <span>· последние {d().items.length} из {d().totalItems}</span>
                  </Show>
                </>
              )}
            </Show>
            <Show when={parentId()}>
              <span>·</span>
              <button class="link" onClick={openParent}>
                из «{sessionTitle(parentId()!) ?? "дирижёра"}»
              </button>
            </Show>
            <Show when={forkedFrom()}>
              {(from) => (
                <>
                  <span>·</span>
                  <button
                    class="link"
                    title="Открыть исходную сессию"
                    onClick={(e) => props.onOpen({ projectId: props.projectId, sessionId: from() }, e)}
                  >
                    форк от «{sessionTitle(from()) ?? from().slice(0, 8)}»
                  </button>
                </>
              )}
            </Show>
          </div>
        </div>
        <div class="chat-actions">
          <Show when={summary() && hostOfProject(props.projectId) === null && canHandoff()}>
            <button
              class="btn small"
              onClick={() => setHandoffOpen(!handoffOpen())}
              title="Продолжить эту сессию на удалённом хосте: код + контекст + новая сессия там"
            >
              → VM
            </button>
          </Show>
          <Show when={session() && (canUnload(props.sessionId) || restarting())}>
            <button
              class="btn small"
              disabled={restarting() || offline()}
              onClick={() => void restart()}
              title="Перезапустить агента для этой сессии: Claude Code перечитает MCP-серверы и настройки, контекст сохранится"
            >
              {restarting() ? "Перезапуск…" : "Перезапустить"}
            </button>
          </Show>
          <Show when={summary() && !isConductor() && !session()}>
            <button
              class="btn small"
              disabled={marking()}
              onClick={() => void makeConductor()}
              title="Сессия получит инструменты запуска суб-сессий при следующем подключении"
            >
              Сделать дирижёром
            </button>
          </Show>
          <Show when={props.onClose}>
            <button class="icon" onClick={() => props.onClose?.()} title="Закрыть">
              ✕
            </button>
          </Show>
        </div>
      </header>

      <Show when={handoffOpen()}>
        <HandoffPanel
          projectId={props.projectId}
          sessionId={props.sessionId}
          onOpen={props.onOpen}
          onClose={() => setHandoffOpen(false)}
        />
      </Show>
      <McpNotice projectId={props.projectId} sessionId={props.sessionId} onRestart={() => void restart()} />
      <Show when={movedTo()}>
        {(l) => (
          <div class="notice">
            Сессия перенесена на {hostName(l().hostId)} ({ago(l().at)}).{" "}
            <button class="link" onClick={(e) => props.onOpen({ projectId: l().projectId, sessionId: l().sessionId }, e)}>
              Открыть продолжение
            </button>
          </div>
        )}
      </Show>

      <Show when={isConductor()}>
        <ChildrenStrip sessionId={props.sessionId} projectId={props.projectId} onOpen={props.onOpen} />
      </Show>

      <Show when={fromHistory()}>
        <div class="history-banner">
          Из истории — не в рабочем наборе. Напишешь — попадёт туда сама.
          <button
            class="link"
            disabled={taking()}
            onClick={() => {
              setTaking(true);
              void take(props.sessionId, props.projectId).finally(() => setTaking(false));
            }}
          >
            Взять в работу
          </button>
        </div>
      </Show>

      <Show when={session()?.error}>
        <div class="error-text chat-error">{session()!.error}</div>
      </Show>
      <Show when={actionError()}>
        <div class="error-text chat-error">{actionError()}</div>
      </Show>

      <div class="feed" ref={scroller} onScroll={onScroll} onClick={onFeedClick}>
        <Show
          when={detail.latest}
          fallback={<div class="empty">{loadError() ?? (session() ? "Агент запускается…" : "Загрузка…")}</div>}
        >
          {(d) => (
            <For each={d().items}>
              {(item, i) => (
                <FeedItem item={item} onFork={(it, e) => void fork(it, e)} forkDisabled={forkBlocked(i())} />
              )}
            </For>
          )}
        </Show>
        <For each={permissions()}>{(p) => <PermissionCard request={p} />}</For>
        <Show when={session()?.status === "running" || session()?.status === "starting"}>
          <div class="working">
            <span class="spinner">✻</span> {session()?.status === "starting" ? "Подключается…" : (session()?.activity ?? "Работает…")}
          </div>
        </Show>
      </div>

      <Show when={offline()}>
        <div class="notice">
          {hostName(hostOfProject(props.projectId)!)} недоступна: показано последнее известное состояние, управлять
          сессией нельзя, пока связь не вернётся.
        </div>
      </Show>
      <Show when={activeElsewhere()}>
        <div class="notice">
          Сессия сейчас идёт в другом окне. Сообщение отсюда подключит её и здесь: два клиента одновременно могут
          мешать друг другу.
        </div>
      </Show>
      <Show when={queue().length}>
        <div class="queue">
          <div class="queue-head">
            <Show
              when={busy() || session()?.status === "starting"}
              fallback={
                <span class="queue-paused">
                  Очередь ждёт: ход прервался. Следующее отправленное сообщение уйдёт сразу, очередь — после него.
                </span>
              }
            >
              В очереди — уйдёт по порядку, когда агент закончит ход
            </Show>
          </div>
          <For each={queue()}>
            {(item) => (
              <div class="queue-item">
                <span class="queue-text" title={item.text}>
                  {item.text || "(без текста)"}
                </span>
                <Show when={item.images}>
                  <span class="queue-images" title="Картинки поедут вместе с текстом">
                    +{item.images} карт.
                  </span>
                </Show>
                <button class="icon" onClick={() => void unqueue(item, true)} title="Редактировать: вернуть в поле ввода">
                  ✎
                </button>
                <button class="icon" onClick={() => void unqueue(item, false)} title="Убрать из очереди">
                  ×
                </button>
              </div>
            )}
          </For>
        </div>
      </Show>
      <Composer
        control={(c) => (composer = c)}
        placeholder={
          busy()
            ? "Агент работает: сообщение встанет в очередь (Enter)"
            : session()
              ? "Сообщение агенту… (Enter — отправить)"
              : "Продолжить сессию… (Enter — отправить)"
        }
        busy={busy()}
        autofocus={props.focused}
        draftKey={`session:${props.sessionId}`}
        suggestion={session()?.suggestion}
        onStop={() => void api.cancel(props.sessionId).catch(alert)}
        onSend={(text, images) => {
          if (offline()) return Promise.reject(new Error(`${hostName(hostOfProject(props.projectId)!)} недоступна`));
          return api.prompt(props.projectId, props.sessionId, text, images);
        }}
      >
        <AgentsChip
          projectId={props.projectId}
          sessionId={props.sessionId}
          title={detail.latest?.summary.title}
          usage={detail.latest?.usage}
        />
        <Show when={session()?.config.length}>
          <ConfigBar
            config={session()!.config}
            onChange={(configId, value) => void api.setConfig(props.sessionId, configId, value).catch(alert)}
          />
        </Show>
      </Composer>
      <UsageLine usage={detail.latest?.usage} live={session()} busy={busy()} />
    </section>
  );
}

const TASK_PREVIEW = 60;

/** Суб-сессии дирижёра полосой под шапкой; клик открывает сессию. */
function ChildrenStrip(props: { sessionId: string; projectId: string; onOpen: OpenFn }) {
  const children = useChildren(() => props.sessionId);
  return (
    <div class="kids">
      <span class="kids-title">Суб-сессии</span>
      <Show
        when={children.latest?.length}
        fallback={<span class="dim">{children.loading ? "Загрузка…" : "ещё не запускались"}</span>}
      >
        <For each={children.latest}>
          {(c) => <ChildChip child={c} parentProjectId={props.projectId} onOpen={props.onOpen} />}
        </For>
      </Show>
    </div>
  );
}

function ChildChip(props: { child: ChildSession; parentProjectId: string; onOpen: OpenFn }) {
  const title = () => {
    const t = sessionTitle(props.child.sessionId) ?? props.child.task.replace(/\s+/g, " ").trim();
    return t.length > TASK_PREVIEW ? `${t.slice(0, TASK_PREVIEW)}…` : t;
  };
  return (
    <button
      class="kid"
      title={props.child.task}
      onClick={(e) => props.onOpen({ projectId: props.child.projectId, sessionId: props.child.sessionId }, e)}
    >
      <StatusDot state={stateOf(props.child.sessionId)} size="sm" sessionId={props.child.sessionId} />
      {title()}
      <Show when={props.child.projectId !== props.parentProjectId}>
        <span class="dim">{projectName(props.child.projectId)}</span>
      </Show>
    </button>
  );
}

const STATUS_TEXT: Record<LiveStatus | "none", string> = {
  none: "",
  starting: "подключается…",
  idle: "",
  running: "работает",
  "awaiting-permission": "ждёт твоего решения",
  error: "ошибка",
};

function CopyButton(props: { text: string; title?: string }) {
  const [done, setDone] = createSignal(false);
  return (
    <button
      class="copy"
      title={props.title ?? "Копировать промпт"}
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

type ForkableItem = Extract<SessionItem, { kind: "user" | "assistant" }>;

/** Кнопка форка у сообщения: у человека — «до этого сообщения», у агента — «отсюда». */
function ForkButton(props: { item: ForkableItem; disabled?: boolean; onFork: (item: ForkableItem, e: MouseEvent) => void }) {
  const user = () => props.item.kind === "user";
  return (
    <button
      class="copy"
      disabled={props.disabled}
      title={
        props.disabled
          ? "Ход ещё идёт: форкнуть можно, когда агент закончит"
          : user()
            ? "Новая сессия с историей до этого сообщения; его текст — в черновике, можно переписать (Ctrl — в соседней панели)"
            : "Новая сессия с историей по конец этого хода (Ctrl — в соседней панели)"
      }
      onClick={(e) => props.onFork(props.item, e)}
    >
      {user() ? "форк до" : "форк отсюда"}
    </button>
  );
}

export function FeedItem(props: {
  item: SessionItem;
  /** Нет — форк не предлагается (лента субагента). */
  onFork?: (item: ForkableItem, e: MouseEvent) => void;
  forkDisabled?: boolean;
}) {
  const forkable = (item: ForkableItem) => !!(props.onFork && item.forkAt);
  return (
    <Switch>
      <Match when={props.item.kind === "user" && props.item}>
        {(item) => (
          <div class="msg-user">
            {item().text}
            <div class="msg-actions">
              <Show when={forkable(item())}>
                <ForkButton item={item()} disabled={props.forkDisabled} onFork={(it, e) => props.onFork?.(it, e)} />
              </Show>
              <CopyButton text={item().text} />
            </div>
          </div>
        )}
      </Match>
      <Match when={props.item.kind === "assistant" && props.item}>
        {(item) => (
          <div class="msg-assistant">
            <Markdown text={item().text} />
            <div class="msg-actions">
              <Show when={forkable(item())}>
                <ForkButton item={item()} disabled={props.forkDisabled} onFork={(it, e) => props.onFork?.(it, e)} />
              </Show>
              <CopyButton text={item().text} title="Копировать ответ (markdown)" />
            </div>
          </div>
        )}
      </Match>
      <Match when={props.item.kind === "tool" && props.item}>
        {(item) => {
          const tool = item() as Extract<SessionItem, { kind: "tool" }>;
          return (
            <details class="tool" classList={{ error: !!tool.isError, pending: tool.output === undefined }}>
              <summary>
                <span class="tool-dot" />
                <span class="tool-name">{tool.name}</span>
                <span class="tool-summary">{tool.summary}</span>
              </summary>
              <pre class="io">{tool.input}</pre>
              <Show when={tool.output}>
                <pre class="io">{tool.output}</pre>
              </Show>
            </details>
          );
        }}
      </Match>
      <Match when={props.item.kind === "system" && props.item}>
        {(item) => (
          <Show when={item().details} fallback={<div class="msg-system">{item().text}</div>}>
            {(details) => (
              <details class="msg-system">
                <summary>{item().text}</summary>
                <div class="msg-system-details">
                  <Markdown text={details()} />
                </div>
              </details>
            )}
          </Show>
        )}
      </Match>
    </Switch>
  );
}
