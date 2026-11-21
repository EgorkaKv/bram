import {
  HEARTBEAT_MS,
  type InboxItem,
  type LiveSession,
  type PermissionRequest,
  type ServerEvent,
  type WorkingEntry,
} from "@bram/protocol";
import { createSignal, onCleanup } from "solid-js";
import { createStore, produce, reconcile } from "solid-js/store";
import { api, wsUrl } from "./api.ts";

type Handler = (event: ServerEvent) => void;
const handlers = new Set<Handler>();
const [connected, setConnected] = createSignal(false);

export { connected };

/** Живые сессии, запросы разрешений и «Входящие»: зеркало состояния демона. */
const [live, setLive] = createStore<{
  sessions: Record<string, LiveSession>;
  permissions: Record<string, PermissionRequest>;
  /** Свежие первыми, как отдаёт демон. */
  inbox: InboxItem[];
  /** Рабочий набор: сессии, с которыми человек работает сейчас (в порядке добавления). */
  working: WorkingEntry[];
}>({ sessions: {}, permissions: {}, inbox: [], working: [] });

export { live };

/**
 * Снимок состояния взят после последнего (пере)подключения. До этого новые id
 * считаются «старыми»: по ним не шлём системных уведомлений.
 */
const [synced, setSynced] = createSignal(false);
export { synced };

if (import.meta.env.DEV) {
  // Отладка из консоли браузера: __bram.live, __bram.live.inbox, __bram.sync()
  Object.assign(window, { __bram: { live, setLive, sync: () => syncLive() } });
}

/** Сколько всего ждёт человека: разрешения + записи «Входящих». */
export function inboxCount(): number {
  return Object.keys(live.permissions).length + live.inbox.length;
}

export function inboxFor(sessionId: string): InboxItem[] {
  return live.inbox.filter((i) => i.sessionId === sessionId);
}

export function isWorking(sessionId: string): boolean {
  return live.working.some((w) => w.sessionId === sessionId);
}

export function permissionsFor(sessionId: string): PermissionRequest[] {
  return Object.values(live.permissions).filter((p) => p.sessionId === sessionId);
}

async function syncLive(): Promise<void> {
  const [state, inbox, working] = await Promise.all([api.live(), api.inbox(), api.working()]);
  setLive("working", reconcile(working, { key: "sessionId" }));
  syncRecord("sessions", Object.fromEntries(state.sessions.map((s) => [s.sessionId, s])));
  syncRecord("permissions", Object.fromEntries(state.permissions.map((p) => [p.id, p])));
  setLive("inbox", reconcile(inbox, { key: "id" }));
}

/**
 * Приводит словарь в store к снимку: лишние ключи удаляет явно, остальные сливает.
 * (reconcile на корне не удаляет ключи вложенных словарей.)
 */
function syncRecord<K extends "sessions" | "permissions">(key: K, next: (typeof live)[K]): void {
  setLive(
    produce((state) => {
      const record = state[key] as Record<string, unknown>;
      for (const id of Object.keys(record)) if (!(id in next)) delete record[id];
    }),
  );
  for (const [id, value] of Object.entries(next)) {
    setLive(key, id as never, reconcile(value) as never);
  }
}

function applyLive(event: ServerEvent): void {
  switch (event.type) {
    case "live-changed":
      setLive("sessions", event.session.sessionId, reconcile(event.session));
      break;
    case "live-removed":
      setLive("sessions", produce((s) => void delete s[event.sessionId]));
      break;
    case "permission-requested":
      setLive("permissions", event.request.id, event.request);
      break;
    case "permission-resolved":
      setLive("permissions", produce((p) => void delete p[event.id]));
      break;
    case "inbox":
      setLive("inbox", reconcile(event.items, { key: "id" }));
      break;
    case "working":
      setLive("working", reconcile(event.items, { key: "sessionId" }));
      break;
  }
}

/**
 * Одно WebSocket-соединение с демоном, с переподключением.
 * Прокси (Vite, позже SSH-туннели) могут держать соединение открытым, когда демон
 * уже мёртв, поэтому живость определяем по heartbeat, а не по onclose.
 */
export function connectLive(): void {
  let delay = 500;
  const open = () => {
    const ws = new WebSocket(wsUrl());
    let lastMessage = Date.now();
    let gotHello = false;
    const watchdog = setInterval(() => {
      if (Date.now() - lastMessage > HEARTBEAT_MS * 2.5) ws.close();
    }, HEARTBEAT_MS / 2);

    ws.onmessage = (msg) => {
      lastMessage = Date.now();
      let event: ServerEvent;
      try {
        event = JSON.parse(msg.data as string);
      } catch {
        return;
      }
      if (event.type === "hello") {
        gotHello = true;
        delay = 500;
        setConnected(true);
        setSynced(false);
        // После (пере)подключения могли пропустить события: берём снимок целиком.
        void syncLive()
          .then(() => setSynced(true))
          .catch(() => {});
      }
      applyLive(event);
      handlers.forEach((h) => h(event));
    };
    ws.onclose = () => {
      clearInterval(watchdog);
      setConnected(false);
      if (!gotHello) delay = Math.min(delay * 2, 10_000);
      setTimeout(open, delay);
    };
  };
  open();
}

/** Подписка на события демона на время жизни компонента. */
export function onLiveEvent(handler: Handler): void {
  handlers.add(handler);
  onCleanup(() => handlers.delete(handler));
}

/**
 * Разослать подписчикам событие от самого UI: когда мы что-то поменяли через API,
 * а демон об этом события не шлёт (например, «сделать дирижёром»).
 */
export function emitLocal(event: ServerEvent): void {
  handlers.forEach((h) => h(event));
}

/** Схлопывает частые вызовы в один (агент пишет лог десятками строк в секунду). */
export function debounce(fn: () => void, ms: number): () => void {
  let t: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(t));
  return () => {
    clearTimeout(t);
    t = setTimeout(fn, ms);
  };
}
