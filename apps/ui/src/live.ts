import {
  HEARTBEAT_MS,
  type InboxItem,
  type LiveSession,
  type PermissionRequest,
  type ServerEvent,
  type WorkingEntry,
} from "@bram/protocol";
import { createEffect, createRoot, createSignal, onCleanup } from "solid-js";
import { createStore, produce, reconcile } from "solid-js/store";
import { api, wsUrl } from "./api.ts";
import { hostOfProject, hosts, setHostConnected, setHosts, tagEvent } from "./hosts.ts";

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
 * Когда сессия перестала быть подключённой к Bram (выгрузка, конец работы демона).
 * Свежий лог после этого — наш собственный хвост, а не «идёт в другом окне».
 */
const [released, setReleased] = createStore<Record<string, number>>({});
export { released };

/**
 * Снимки состояния всех подключённых демонов взяты. Пока идёт синхронизация хоста
 * после (пере)подключения, новые id считаются «старыми»: по ним не шлём уведомлений.
 */
const [localSynced, setLocalSynced] = createSignal(false);
const [pendingSyncs, setPendingSyncs] = createSignal(0);
export const synced = () => localSynced() && pendingSyncs() === 0;

if (import.meta.env.DEV) {
  // Отладка из консоли браузера: __bram.live, __bram.live.inbox, __bram.sync()
  Object.assign(window, { __bram: { live, setLive, hosts, sync: () => syncLive(null) } });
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

/** Чьё: запись принадлежит хосту host (null — локальный). */
const ofHost = (host: string | null) => (x: { projectId: string }) => hostOfProject(x.projectId) === host;

/** Заменить в списке записи хоста host на свежие, не трогая записи других хостов. */
function mergeList<T extends { projectId: string }>(current: T[], host: string | null, next: T[]): T[] {
  const mine = ofHost(host);
  return [...current.filter((x) => !mine(x)), ...next];
}

async function syncLive(host: string | null): Promise<void> {
  const [state, inbox, working] = await Promise.all([api.live(host), api.inbox(host), api.working(host)]);
  setLive("working", reconcile(mergeList(live.working, host, working), { key: "sessionId" }));
  syncRecord("sessions", host, Object.fromEntries(state.sessions.map((s) => [s.sessionId, s])));
  syncRecord("permissions", host, Object.fromEntries(state.permissions.map((p) => [p.id, p])));
  setLive(
    "inbox",
    reconcile(
      mergeList(live.inbox, host, inbox).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      { key: "id" },
    ),
  );
}

/**
 * Приводит записи хоста в словаре store к снимку: лишние ключи удаляет явно, остальные
 * сливает. (reconcile на корне не удаляет ключи вложенных словарей.)
 */
function syncRecord<K extends "sessions" | "permissions">(key: K, host: string | null, next: (typeof live)[K]): void {
  const mine = ofHost(host);
  setLive(
    produce((state) => {
      const record = state[key] as Record<string, { projectId: string }>;
      for (const [id, v] of Object.entries(record)) if (mine(v) && !(id in next)) delete record[id];
    }),
  );
  for (const [id, value] of Object.entries(next)) {
    setLive(key, id as never, reconcile(value) as never);
  }
}

function applyLive(host: string | null, event: ServerEvent): void {
  switch (event.type) {
    case "live-changed":
      setLive("sessions", event.session.sessionId, reconcile(event.session));
      break;
    case "live-removed":
      setLive("sessions", produce((s) => void delete s[event.sessionId]));
      setReleased(event.sessionId, Date.now());
      break;
    case "permission-requested":
      setLive("permissions", event.request.id, event.request);
      break;
    case "permission-resolved":
      setLive("permissions", produce((p) => void delete p[event.id]));
      break;
    case "inbox":
      setLive(
        "inbox",
        reconcile(
          mergeList(live.inbox, host, event.items).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
          { key: "id" },
        ),
      );
      break;
    case "working":
      setLive("working", reconcile(mergeList(live.working, host, event.items), { key: "sessionId" }));
      break;
    case "hosts-changed":
      if (host === null) setHosts(event.hosts);
      break;
  }
}

/**
 * Соединения с демонами: локальным и каждым удалённым хостом (через прокси демона ПК),
 * с переподключением. Прокси (Vite, SSH-туннели) могут держать соединение открытым,
 * когда демон уже мёртв, поэтому живость определяем по heartbeat, а не по onclose.
 */
export function connectLive(): void {
  connectHost(null);
  void api
    .hosts()
    .then(setHosts)
    .catch(() => {});
  // Хосты появляются из hosts.json демона ПК; их список при работе не меняется,
  // но hostId нового хоста становится известен только после первого подключения.
  const opened = new Set<string>();
  createRoot(() =>
    createEffect(() => {
      for (const h of hosts()) {
        if (h.hostId && !opened.has(h.hostId)) {
          opened.add(h.hostId);
          connectHost(h.hostId);
        }
      }
    }),
  );
}

function connectHost(host: string | null): void {
  let delay = 500;
  const setOn = (on: boolean) => (host ? setHostConnected(host, on) : setConnected(on));
  const open = () => {
    const ws = new WebSocket(wsUrl(host));
    let lastMessage = Date.now();
    let gotHello = false;
    const watchdog = setInterval(() => {
      if (Date.now() - lastMessage > HEARTBEAT_MS * 2.5) ws.close();
    }, HEARTBEAT_MS / 2);

    ws.onmessage = (msg) => {
      lastMessage = Date.now();
      let event: ServerEvent;
      try {
        event = tagEvent(host, JSON.parse(msg.data as string) as ServerEvent);
      } catch {
        return;
      }
      if (event.type === "hello") {
        gotHello = true;
        delay = 500;
        setOn(true);
        // После (пере)подключения могли пропустить события: берём снимок целиком.
        if (host === null) setLocalSynced(false);
        setPendingSyncs((n) => n + 1);
        void syncLive(host)
          .catch(() => {})
          .finally(() => {
            setPendingSyncs((n) => n - 1);
            if (host === null) setLocalSynced(true);
          });
        // Список хостов мог поменяться, пока не было связи с локальным демоном.
        if (host === null) void api.hosts().then(setHosts).catch(() => {});
      }
      applyLive(host, event);
      handlers.forEach((h) => h(event));
    };
    ws.onclose = () => {
      clearInterval(watchdog);
      setOn(false);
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
