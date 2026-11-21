import { createStore } from "solid-js/store";
import { api } from "./api.ts";

/**
 * Заголовки сессий и имена проектов для «Входящих» и уведомлений.
 * LiveSession и PermissionRequest заголовка не несут, берём его из списка сессий проекта.
 */
const [titles, setTitles] = createStore<{ sessions: Record<string, string>; projects: Record<string, string> }>({
  sessions: {},
  projects: {},
});

const loadedAt = new Map<string, number>();
const inFlight = new Map<string, Promise<void>>();
const REFRESH_MS = 30_000;

/** Подгрузить заголовки сессий проекта (не чаще раза в REFRESH_MS). */
export function loadSessionTitles(projectId: string): Promise<void> {
  const pending = inFlight.get(projectId);
  if (pending) return pending;
  if (Date.now() - (loadedAt.get(projectId) ?? 0) < REFRESH_MS) return Promise.resolve();
  const p = api
    .sessions(projectId)
    .then((list) => {
      loadedAt.set(projectId, Date.now());
      for (const s of list) setTitles("sessions", s.id, s.title);
    })
    .catch(() => {})
    .finally(() => inFlight.delete(projectId));
  inFlight.set(projectId, p);
  return p;
}

let projectsLoaded = false;
export function loadProjectNames(): void {
  if (projectsLoaded) return;
  projectsLoaded = true;
  api
    .projects()
    .then((list) => {
      for (const p of list) setTitles("projects", p.id, p.name);
    })
    .catch(() => {
      projectsLoaded = false;
    });
}

export function sessionTitle(sessionId: string): string | undefined {
  return titles.sessions[sessionId];
}

export function projectName(projectId: string): string {
  return titles.projects[projectId] ?? projectId;
}
