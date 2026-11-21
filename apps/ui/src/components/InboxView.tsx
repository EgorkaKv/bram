import type { InboxItem, PermissionRequest } from "@bram/protocol";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { api } from "../api.ts";
import type { Selection } from "../App.tsx";
import { live } from "../live.ts";
import { requestWebPermission, webPermission } from "../notify.ts";
import { ago } from "../time.ts";
import { loadProjectNames, loadSessionTitles, projectName, sessionTitle } from "../titles.ts";
import { PermissionCard } from "./PermissionCard.tsx";

/** «Входящие»: что ждёт человека. Разрешения первыми, потом готовые ходы и ошибки. */
export function InboxView(props: { onSelect: (sel: Selection) => void }) {
  const permissions = createMemo(() =>
    Object.values(live.permissions).sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
  );
  const [error, setError] = createSignal<string>();

  loadProjectNames();
  // Заголовки сессий для карточек разрешений.
  createEffect(() => {
    for (const p of permissions()) if (!sessionTitle(p.sessionId)) void loadSessionTitles(p.projectId);
  });

  const dismiss = (target: { id?: string; sessionId?: string }) => {
    setError(undefined);
    api.dismissInbox(target).catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  };

  const empty = () => permissions().length === 0 && live.inbox.length === 0;

  return (
    <div class="inbox-view">
      <header class="session-header">
        <div class="session-heading">
          <h1>Входящие</h1>
          <div class="heading-actions">
            <Show when={webPermission() === "default"}>
              <button
                class="btn small"
                onClick={() => void requestWebPermission()}
                title="Показывать системные уведомления, когда вкладка не в фокусе"
              >
                Включить уведомления
              </button>
            </Show>
            <Show when={live.inbox.length > 0}>
              <button class="btn small" onClick={() => dismiss({})}>
                Прочитано всё
              </button>
            </Show>
          </div>
        </div>
        <Show when={webPermission() === "denied"}>
          <div class="meta">Уведомления запрещены в настройках браузера</div>
        </Show>
        <Show when={error()}>
          <div class="composer-error">{error()}</div>
        </Show>
      </header>

      <div class="inbox-body">
        <Show when={!empty()} fallback={<div class="empty">Ничего не ждёт тебя</div>}>
          <Show when={permissions().length > 0}>
            <section class="inbox-section">
              <div class="children-title">Ждут решения · {permissions().length}</div>
              <For each={permissions()}>{(p) => <PermissionEntry request={p} onSelect={props.onSelect} />}</For>
            </section>
          </Show>
          <Show when={live.inbox.length > 0}>
            <section class="inbox-section">
              <div class="children-title">Готово / Ошибки · {live.inbox.length}</div>
              <For each={live.inbox}>
                {(item) => (
                  <InboxEntry
                    item={item}
                    onOpen={() => props.onSelect({ projectId: item.projectId, sessionId: item.sessionId })}
                    onDismiss={() => dismiss({ id: item.id })}
                  />
                )}
              </For>
            </section>
          </Show>
        </Show>
      </div>
    </div>
  );
}

function PermissionEntry(props: { request: PermissionRequest; onSelect: (sel: Selection) => void }) {
  const title = () =>
    sessionTitle(props.request.sessionId) ??
    live.inbox.find((i) => i.sessionId === props.request.sessionId)?.title ??
    "Сессия";
  return (
    <div class="inbox-permission">
      <div class="inbox-context">
        <span class="inbox-title">{title()}</span>
        <span class="meta">
          {projectName(props.request.projectId)} · {ago(props.request.createdAt)}
        </span>
        <button
          class="link"
          onClick={() => props.onSelect({ projectId: props.request.projectId, sessionId: props.request.sessionId })}
        >
          перейти в сессию →
        </button>
      </div>
      <PermissionCard request={props.request} />
    </div>
  );
}

function InboxEntry(props: { item: InboxItem; onOpen: () => void; onDismiss: () => void }) {
  return (
    <div
      class="inbox-item"
      classList={{ error: props.item.kind === "error" }}
      role="button"
      tabIndex={0}
      onClick={() => props.onOpen()}
      onKeyDown={(e) => {
        if (e.key === "Enter") props.onOpen();
      }}
    >
      <div class="inbox-item-head">
        <span class={`inbox-kind ${props.item.kind}`}>{props.item.kind === "error" ? "Ошибка" : "Готово"}</span>
        <Show when={props.item.conductor}>
          <span class="tag conductor" title="Дирижёр: управляет суб-сессиями">
            ♫ дирижёр
          </span>
        </Show>
        <span class="inbox-title">{props.item.title}</span>
        <span class="meta">
          {projectName(props.item.projectId)} · {ago(props.item.createdAt)}
        </span>
        <button
          class="icon-btn inbox-dismiss"
          title="Убрать из входящих"
          onClick={(e) => {
            e.stopPropagation();
            props.onDismiss();
          }}
        >
          ×
        </button>
      </div>
      <Show when={props.item.preview}>
        <div class="inbox-preview">{props.item.preview}</div>
      </Show>
    </div>
  );
}
