import type { HostInfo, ServerEvent } from "@bram/protocol";
import { createStore, reconcile } from "solid-js/store";

/**
 * Удалённые хосты (docs/design/hosts.md). UI ходит к ним через свой демон:
 * /h/<hostId>/api/*, /h/<hostId>/ws. Данные демонов не меняются — хост добавляет UI:
 * id проекта удалённого хоста в UI = `<hostId>@<projectId>` (локальные id состоят из
 * [A-Za-z0-9-], так что `@` не пересекается). Всё остальное в UI работает с этими id как
 * с обычными; маршрут к нужному демону выбирают api.ts и live.ts по префиксу.
 */

const SEP = "@";

const [hostsState, setHostsState] = createStore<{ list: HostInfo[]; connected: Record<string, boolean> }>({
  list: [],
  connected: {},
});

export const hosts = () => hostsState.list;

export function setHosts(list: HostInfo[]): void {
  setHostsState("list", reconcile(list, { key: "name" }));
}

export function setHostConnected(hostId: string, on: boolean): void {
  setHostsState("connected", hostId, on);
}

/** hostId → хост из списка демона ПК. */
export const hostInfo = (hostId: string) => hostsState.list.find((h) => h.hostId === hostId);

/** Имя хоста для подписи («VM»). */
export const hostName = (hostId: string) => hostInfo(hostId)?.name ?? hostId;

/** Разобрать id проекта UI: hostId null — локальный демон. */
export function splitProject(projectId: string): { hostId: string | null; id: string } {
  const at = projectId.indexOf(SEP);
  return at < 0 ? { hostId: null, id: projectId } : { hostId: projectId.slice(0, at), id: projectId.slice(at + 1) };
}

export const hostOfProject = (projectId: string) => splitProject(projectId).hostId;

/** Хост проекта сейчас недоступен (нет живого соединения с его демоном). */
export function isOffline(projectId: string): boolean {
  const hostId = hostOfProject(projectId);
  return hostId !== null && !hostsState.connected[hostId];
}

export function tagProject(hostId: string | null, projectId: string): string;
export function tagProject(hostId: string | null, projectId: string | undefined): string | undefined;
export function tagProject(hostId: string | null, projectId: string | undefined) {
  return hostId && projectId !== undefined ? `${hostId}${SEP}${projectId}` : projectId;
}

/** Префикс URL для запросов к демону хоста. */
export const hostPrefix = (hostId: string | null) => (hostId ? `/h/${hostId}` : "");

// ── Чей это id? Для запросов, где есть только sessionId или id разрешения ──

const owner = new Map<string, string | null>();

/** Запомнить, на каком хосте живёт сессия / разрешение / запись «Входящих». */
export function remember(id: string, hostId: string | null): void {
  owner.set(id, hostId);
}

/** Хост по id сессии (или разрешения). Неизвестный id считаем локальным. */
export const hostOfId = (id: string) => owner.get(id) ?? null;

/** Перевести объект с projectId / parentProjectId в id UI и запомнить его хост. */
export function tagged<T extends { projectId: string; parentProjectId?: string }>(
  hostId: string | null,
  value: T,
  ...ids: (string | undefined)[]
): T {
  for (const id of ids) if (id) remember(id, hostId);
  if (!hostId) return value;
  return {
    ...value,
    projectId: tagProject(hostId, value.projectId),
    ...(value.parentProjectId !== undefined ? { parentProjectId: tagProject(hostId, value.parentProjectId) } : {}),
  };
}

/** Событие удалённого демона → в терминах UI. */
export function tagEvent(hostId: string | null, e: ServerEvent): ServerEvent {
  switch (e.type) {
    case "session-changed":
      remember(e.sessionId, hostId);
      return hostId ? { ...e, projectId: tagProject(hostId, e.projectId) } : e;
    case "subagent-changed":
      return hostId ? { ...e, projectId: tagProject(hostId, e.projectId) } : e;
    case "live-changed":
      return { ...e, session: tagged(hostId, e.session, e.session.sessionId) };
    case "permission-requested":
      return { ...e, request: tagged(hostId, e.request, e.request.id, e.request.sessionId) };
    case "inbox":
      return { ...e, items: e.items.map((i) => tagged(hostId, i, i.id, i.sessionId)) };
    case "working":
      return { ...e, items: e.items.map((w) => tagged(hostId, w, w.sessionId)) };
    default:
      return e;
  }
}
