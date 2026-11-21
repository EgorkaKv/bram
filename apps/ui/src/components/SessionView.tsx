import type { ChildSession, LiveStatus, SessionItem } from "@bram/protocol";
import { createEffect, createResource, createSignal, For, Match, on, Show, Switch } from "solid-js";
import { api } from "../api.ts";
import type { Selection } from "../App.tsx";
import { debounce, emitLocal, inboxFor, live, onLiveEvent, permissionsFor } from "../live.ts";
import { windowFocused } from "../notify.ts";
import { reconciled } from "../reconciled.ts";
import { ago, isActive } from "../time.ts";
import { Composer } from "./Composer.tsx";
import { ConfigBar } from "./ConfigBar.tsx";
import { Markdown } from "./Markdown.tsx";
import { PermissionCard } from "./PermissionCard.tsx";
import { StatusDot } from "./StatusDot.tsx";

/** Монтируется заново на каждую выбранную сессию (см. keyed Show в App). */
export function SessionView(props: { projectId: string; sessionId: string; onSelect: (sel: Selection) => void }) {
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
  let scroller: HTMLDivElement | undefined;
  let stick = true;
  const onScroll = () => {
    if (!scroller) return;
    stick = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
  };
  createEffect(
    on(
      () => detail.latest?.items.length,
      () =>
        requestAnimationFrame(() => {
          if (stick && scroller) scroller.scrollTop = scroller.scrollHeight;
        }),
    ),
  );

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
      // Демон об этом события не шлёт: обновим и дерево слева.
      emitLocal({ type: "session-changed", projectId: props.projectId, sessionId: props.sessionId });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setMarking(false);
    }
  };

  const openParent = () => {
    const id = parentId();
    if (id) props.onSelect({ projectId: parentProjectId(), sessionId: id });
  };

  const busy = () => session()?.status === "running" || session()?.status === "awaiting-permission";
  /** Сессия идёт в другом клиенте (VS Code, терминал), а мы к ней не подключены. */
  const activeElsewhere = () => !session() && !!detail.latest && isActive(detail.latest.summary.updatedAt);

  return (
    <div class="session">
      <header class="session-header">
        <div class="session-heading">
          <StatusDot status={session()?.status} updatedAt={detail.latest?.summary.updatedAt} />
          <h1>{detail.latest?.summary.title ?? "Новая сессия"}</h1>
          <Show when={isConductor()}>
            <span class="tag conductor" title="Дирижёр: управляет суб-сессиями">
              ♫ дирижёр
            </span>
          </Show>
          <span class="status-text">{STATUS_TEXT[session()?.status ?? "none"]}</span>
          <div class="heading-actions">
            <Show when={parentId()}>
              <button class="link" onClick={openParent}>
                ← дирижёр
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
          </div>
        </div>
        <div class="meta">
          <Show when={detail.latest} fallback={session()?.cwd ?? ""}>
            {(d) => (
              <>
                {d().summary.agent} · {ago(d().summary.updatedAt)} · {d().totalItems} событий
                <Show when={d().totalItems > d().items.length}> · показаны последние {d().items.length}</Show>
              </>
            )}
          </Show>
        </div>
        <Show when={session()?.config.length}>
          <ConfigBar
            config={session()!.config}
            onChange={(configId, value) => void api.setConfig(props.sessionId, configId, value).catch(alert)}
          />
        </Show>
        <Show when={session()?.error}>
          <div class="composer-error">{session()!.error}</div>
        </Show>
        <Show when={actionError()}>
          <div class="composer-error">{actionError()}</div>
        </Show>
      </header>

      <Show when={isConductor()}>
        <ChildrenPanel sessionId={props.sessionId} projectId={props.projectId} onSelect={props.onSelect} />
      </Show>

      <div class="feed" ref={scroller} onScroll={onScroll}>
        <Show
          when={detail.latest}
          fallback={<div class="empty">{loadError() ?? (session() ? "Агент запускается…" : "Загрузка…")}</div>}
        >
          {(d) => <For each={d().items}>{(item) => <FeedItem item={item} />}</For>}
        </Show>
      </div>

      <For each={permissions()}>{(p) => <PermissionCard request={p} />}</For>
      <Show when={activeElsewhere()}>
        <div class="notice">
          Сессия сейчас идёт в другом окне. Сообщение отсюда подключит её и здесь: два клиента одновременно могут
          мешать друг другу.
        </div>
      </Show>
      <Composer
        placeholder={session() ? "Сообщение агенту… (Enter — отправить)" : "Продолжить сессию… (Enter — отправить)"}
        busy={busy()}
        onStop={() => void api.cancel(props.sessionId).catch(alert)}
        onSend={(text) => api.prompt(props.projectId, props.sessionId, text)}
      />
    </div>
  );
}

const TASK_PREVIEW = 120;

/** Суб-сессии дирижёра со статусами; клик открывает сессию. */
function ChildrenPanel(props: { sessionId: string; projectId: string; onSelect: (sel: Selection) => void }) {
  const [children, { refetch }] = createResource(
    () => props.sessionId,
    // id нужен reconciled: элементы сливаются по нему.
    async (id) => (await api.children(id)).map((c) => ({ ...c, id: c.sessionId })),
    { storage: reconciled },
  );

  const refetchSoon = debounce(() => void refetch(), 500);
  // eslint-disable-next-line solid/reactivity -- обработчик события: props читаются в момент события
  onLiveEvent((e) => {
    if (e.type === "live-changed" && e.session.parentId === props.sessionId) refetchSoon();
    else if (
      e.type === "session-changed" &&
      (e.sessionId === props.sessionId || children.latest?.some((c) => c.sessionId === e.sessionId))
    ) {
      refetchSoon();
    }
  });

  const errorText = (): string => {
    const err: unknown = children.error;
    return err instanceof Error ? err.message : String(err);
  };

  return (
    <section class="children-panel">
      <div class="children-title">Суб-сессии · {children.latest?.length ?? 0}</div>
      <Show
        when={children.latest?.length}
        fallback={
          <div class="meta">
            {children.error ? `Ошибка: ${errorText()}` : children.loading ? "Загрузка…" : "Дирижёр ещё не запускал суб-сессий"}
          </div>
        }
      >
        <For each={children.latest}>
          {(c) => <ChildRow child={c} parentProjectId={props.projectId} onSelect={props.onSelect} />}
        </For>
      </Show>
    </section>
  );
}

function ChildRow(props: { child: ChildSession; parentProjectId: string; onSelect: (sel: Selection) => void }) {
  const liveSession = () => live.sessions[props.child.sessionId];
  const task = () => {
    const t = props.child.task.replace(/\s+/g, " ").trim();
    return t.length > TASK_PREVIEW ? `${t.slice(0, TASK_PREVIEW)}…` : t;
  };
  return (
    <button
      class="child-row"
      title={props.child.task}
      onClick={() => props.onSelect({ projectId: props.child.projectId, sessionId: props.child.sessionId })}
    >
      <span class="child-status">
        <StatusDot status={liveSession()?.status} />
      </span>
      <span class="child-task">{task()}</span>
      <Show when={props.child.projectId !== props.parentProjectId}>
        <span class="tag" title={liveSession()?.cwd ?? props.child.projectId}>
          другой проект
        </span>
      </Show>
      <span class="meta">{liveSession() ? STATUS_TEXT[liveSession()!.status] : "не подключена"}</span>
      <span class="meta">{ago(props.child.createdAt)}</span>
    </button>
  );
}

const STATUS_TEXT: Record<LiveStatus | "none", string> = {
  none: "",
  starting: "подключается…",
  idle: "ждёт сообщения",
  running: "работает…",
  "awaiting-permission": "ждёт твоего решения",
  error: "ошибка",
};

function FeedItem(props: { item: SessionItem }) {
  return (
    <Switch>
      <Match when={props.item.kind === "user" && props.item}>
        {(item) => <div class="msg user">{item().text}</div>}
      </Match>
      <Match when={props.item.kind === "assistant" && props.item}>
        {(item) => (
          <div class="msg assistant">
            <Markdown text={item().text} />
          </div>
        )}
      </Match>
      <Match when={props.item.kind === "tool" && props.item}>
        {(item) => {
          const tool = item() as Extract<SessionItem, { kind: "tool" }>;
          return (
            <details class="tool" classList={{ error: !!tool.isError }}>
              <summary>
                <span class="tool-status">{tool.output === undefined ? "…" : tool.isError ? "✗" : "✓"}</span>
                <span class="tool-name">{tool.name}</span>
                <span class="tool-summary">{tool.summary}</span>
              </summary>
              <pre class="tool-io">{tool.input}</pre>
              <Show when={tool.output}>
                <pre class="tool-io output">{tool.output}</pre>
              </Show>
            </details>
          );
        }}
      </Match>
      <Match when={props.item.kind === "system" && props.item}>
        {(item) => <div class="msg system">{item().text}</div>}
      </Match>
    </Switch>
  );
}
