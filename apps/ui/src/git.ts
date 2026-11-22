import type { GitStatus } from "@bram/protocol";
import { createRoot, createSignal, onCleanup } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { api } from "./api.ts";
import { isOffline } from "./hosts.ts";
import { onLiveEvent } from "./live.ts";

/**
 * Git-статус проектов для панели коммитов и значка в строке проекта.
 *
 * git status не крутим в цикле: обновляем при подписке, по фокусу окна, после хода
 * агента в проекте (сессия стала idle), по затишью в его логе (агент правит файлы —
 * лог растёт), после собственных операций. Всё — с антидребезгом на проект.
 */
const [gitState, setGitState] = createStore<Record<string, GitStatus | undefined>>({});
export { gitState };

/** Какой проект открыт в панели git (одна на окно). */
const [gitPanel, setGitPanel] = createSignal<string | null>(null);
export { gitPanel };
export const toggleGitPanel = (projectId: string) => setGitPanel(gitPanel() === projectId ? null : projectId);
export const closeGitPanel = () => setGitPanel(null);

/** Сколько изменений (как значок VS Code): подготовленные + остальные + конфликты. */
export function changeCount(s: GitStatus | undefined): number {
  return (s?.staged?.length ?? 0) + (s?.unstaged?.length ?? 0) + (s?.conflicts?.length ?? 0);
}

export function setStatus(projectId: string, status: GitStatus): void {
  setGitState(projectId, reconcile(status));
}

const subscribers = new Map<string, number>();
const inflight = new Set<string>();
const again = new Set<string>();
const lastAt = new Map<string, number>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();

/** Перечитать статус; запрос, пришедший во время чтения, выполнится сразу после. */
export async function refreshGit(projectId: string): Promise<void> {
  if (isOffline(projectId)) return;
  if (inflight.has(projectId)) return void again.add(projectId);
  inflight.add(projectId);
  try {
    setStatus(projectId, await api.gitStatus(projectId));
  } catch {
    // Проект недоступен или исчез: значок просто пропадёт до следующего удачного чтения.
    setGitState(projectId, undefined);
  } finally {
    lastAt.set(projectId, Date.now());
    inflight.delete(projectId);
    if (again.delete(projectId)) void refreshGit(projectId);
  }
}

function refreshSoon(projectId: string, ms: number): void {
  if (!subscribers.has(projectId)) return;
  clearTimeout(timers.get(projectId));
  timers.set(
    projectId,
    setTimeout(() => {
      timers.delete(projectId);
      void refreshGit(projectId);
    }, ms),
  );
}

/** Фокус окна: всё подписанное, но не чаще раза в 3 с на проект. */
function refreshAllStale(): void {
  for (const pid of subscribers.keys()) {
    if (Date.now() - (lastAt.get(pid) ?? 0) > 3_000) refreshSoon(pid, 100);
  }
}

let started = false;
function start(): void {
  if (started) return;
  started = true;
  createRoot(() => {
    onLiveEvent((e) => {
      if (e.type === "live-changed" && e.session.status === "idle") refreshSoon(e.session.projectId, 800);
      else if (e.type === "session-changed") refreshSoon(e.projectId, 3_000);
      else if (e.type === "hello") refreshAllStale();
    });
  });
  window.addEventListener("focus", refreshAllStale);
}

/** Следить за git-статусом проекта, пока жив компонент. */
export function useGitStatus(projectId: () => string): () => GitStatus | undefined {
  start();
  const pid = projectId();
  const n = subscribers.get(pid) ?? 0;
  subscribers.set(pid, n + 1);
  if (!n && Date.now() - (lastAt.get(pid) ?? 0) > 3_000) void refreshGit(pid);
  onCleanup(() => {
    const left = (subscribers.get(pid) ?? 1) - 1;
    if (left > 0) subscribers.set(pid, left);
    else subscribers.delete(pid);
  });
  return () => gitState[projectId()];
}
