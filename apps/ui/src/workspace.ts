import type { SessionSummary } from "@bram/protocol";
import { createMemo, createResource, createSignal } from "solid-js";
import { api } from "./api.ts";
import { debounce, live, onLiveEvent } from "./live.ts";
import { reconciled } from "./reconciled.ts";

/**
 * Рабочее пространство UI: рабочий набор сессий (хранит демон, `live.working`)
 * и проекты, показанные вручную (через «+ Проект», пока в них нет рабочих сессий).
 */

const EXTRA_KEY = "bram.extraProjects";
const [extra, setExtra] = createSignal<string[]>(JSON.parse(localStorage.getItem(EXTRA_KEY) ?? "[]") as string[]);

function saveExtra(list: string[]) {
  setExtra(list);
  localStorage.setItem(EXTRA_KEY, JSON.stringify(list));
}

/** Показать проект на пульте и в папках (чтобы выбрать сессию из его истории). */
export function showProject(projectId: string): void {
  if (!extra().includes(projectId)) saveExtra([...extra(), projectId]);
}

/** Проекты с рабочими сессиями (в порядке появления) + показанные вручную. */
export function workingProjects(): string[] {
  const ids: string[] = [];
  for (const w of live.working) if (!ids.includes(w.projectId)) ids.push(w.projectId);
  for (const p of extra()) if (!ids.includes(p)) ids.push(p);
  return ids;
}

export const workingIn = (projectId: string) => live.working.filter((w) => w.projectId === projectId);

/** Взять сессию в рабочий набор (например, из истории). */
export function take(sessionId: string, projectId: string): Promise<unknown> {
  return api.addWorking(sessionId, projectId);
}

/** Убрать из рабочего набора — только вручную. */
export function drop(sessionId: string): Promise<unknown> {
  return api.removeWorking(sessionId);
}

/** Убрать проект: все его сессии из набора и сам проект из показанных вручную. */
export async function hideProject(projectId: string): Promise<void> {
  saveExtra(extra().filter((p) => p !== projectId));
  await Promise.all(workingIn(projectId).map((w) => drop(w.sessionId)));
}

/**
 * Сессии проекта (сводки из лога агента) с обновлением по живым событиям.
 * Вызывать внутри компонента.
 */
export function useProjectSessions(projectId: () => string) {
  const [sessions, { refetch }] = createResource(projectId, (id) => api.sessions(id), { storage: reconciled });
  const refetchSoon = debounce(() => void refetch(), 500);
  onLiveEvent((e) => {
    if (e.type === "projects-changed" || e.type === "working") refetchSoon();
    else if ("projectId" in e && e.projectId === projectId()) refetchSoon();
    else if (e.type === "live-changed" && e.session.projectId === projectId()) refetchSoon();
  });

  const byId = createMemo(() => new Map((sessions.latest ?? []).map((s) => [s.id, s])));
  /** Рабочие сессии проекта: из набора, со сводкой, если лог уже есть. */
  const working = createMemo(() =>
    workingIn(projectId()).map((w) => ({ entry: w, summary: byId().get(w.sessionId) as SessionSummary | undefined })),
  );
  /** История: не в наборе и не суб-сессии (те видны в своём дирижёре). */
  const history = createMemo(() =>
    (sessions.latest ?? []).filter((s) => !s.parentId && !live.working.some((w) => w.sessionId === s.id)),
  );
  return { sessions, byId, working, history, error: () => sessions.error as unknown };
}

/** Суб-сессии дирижёра (могут быть в других проектах). Вызывать внутри компонента. */
export function useChildren(conductorId: () => string | undefined) {
  const [children, { refetch }] = createResource(
    conductorId,
    // id нужен reconciled: элементы сливаются по нему.
    async (id) => (await api.children(id)).map((c) => ({ ...c, id: c.sessionId })),
    { storage: reconciled },
  );
  const refetchSoon = debounce(() => void refetch(), 500);
  // eslint-disable-next-line solid/reactivity -- обработчик события: id читается в момент события
  onLiveEvent((e) => {
    const id = conductorId();
    if (!id) return;
    if (e.type === "live-changed" && e.session.parentId === id) refetchSoon();
    else if (
      e.type === "session-changed" &&
      (e.sessionId === id || children.latest?.some((c) => c.sessionId === e.sessionId))
    ) {
      refetchSoon();
    }
  });
  return children;
}

/** Дирижёр ли сессия (по живому состоянию или по сводке). */
export const isConductor = (sessionId: string, summary?: SessionSummary) =>
  !!(live.sessions[sessionId]?.conductor || summary?.conductor);
