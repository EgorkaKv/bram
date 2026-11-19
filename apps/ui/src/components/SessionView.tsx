import type { LiveStatus, SessionItem } from "@bram/protocol";
import { createEffect, createResource, For, Match, on, Show, Switch } from "solid-js";
import { api } from "../api.ts";
import { debounce, live, onLiveEvent, permissionsFor } from "../live.ts";
import { reconciled } from "../reconciled.ts";
import { ago, isActive } from "../time.ts";
import { Composer } from "./Composer.tsx";
import { ConfigBar } from "./ConfigBar.tsx";
import { Markdown } from "./Markdown.tsx";
import { PermissionCard } from "./PermissionCard.tsx";
import { StatusDot } from "./StatusDot.tsx";

/** Монтируется заново на каждую выбранную сессию (см. keyed Show в App). */
export function SessionView(props: { projectId: string; sessionId: string }) {
  // reconciled: при обновлении меняются только новые/изменённые элементы ленты,
  // DOM остальных (и раскрытые блоки инструментов) сохраняется.
  const [detail, { refetch }] = createResource(() => api.session(props.projectId, props.sessionId), {
    storage: reconciled,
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
  const busy = () => session()?.status === "running" || session()?.status === "awaiting-permission";
  /** Сессия идёт в другом клиенте (VS Code, терминал), а мы к ней не подключены. */
  const activeElsewhere = () => !session() && !!detail.latest && isActive(detail.latest.summary.updatedAt);

  return (
    <div class="session">
      <header class="session-header">
        <div class="session-heading">
          <StatusDot status={session()?.status} updatedAt={detail.latest?.summary.updatedAt} />
          <h1>{detail.latest?.summary.title ?? "Новая сессия"}</h1>
          <span class="status-text">{STATUS_TEXT[session()?.status ?? "none"]}</span>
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
      </header>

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
