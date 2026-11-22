import type { FolderInfo, ProjectSummary, SessionSummary } from "@bram/protocol";
import { createEffect, createMemo, createResource, createRoot, createSignal } from "solid-js";
import { api } from "./api.ts";
import { debounce, live, onLiveEvent, permissionsFor } from "./live.ts";
import { byActivity, compareRank, rankOf, reportActivity, stableOrder } from "./order.ts";
import { reconciled } from "./reconciled.ts";
import { rememberSessionTitles, setProjectName } from "./titles.ts";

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

/** Проекты с рабочими сессиями + показанные вручную, по последней активности (order.ts). */
const projectOrder = createRoot(() =>
  stableOrder(() => {
    const ids: string[] = [];
    for (const w of live.working) if (!ids.includes(w.projectId)) ids.push(w.projectId);
    for (const p of extra()) if (!ids.includes(p)) ids.push(p);
    return byActivity(ids);
  }, (id) => id),
);

export const workingProjects = (): string[] => projectOrder();

export const workingIn = (projectId: string) => live.working.filter((w) => w.projectId === projectId);

/** Взять сессию в рабочий набор (например, из истории). */
export function take(sessionId: string, projectId: string): Promise<unknown> {
  return api.addWorking(sessionId, projectId);
}

/** Убрать из рабочего набора — только вручную. */
/**
 * Убрать из рабочего набора (в историю). Простаивающую сессию заодно выгрузить из памяти
 * (решение автора 2026-11-22); работающую и ждущую решения не трогаем — прервётся.
 */
export function drop(sessionId: string): Promise<unknown> {
  return Promise.all([api.removeWorking(sessionId), canUnload(sessionId) ? unload(sessionId) : undefined]);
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
  const [sessions, { refetch }] = createResource(
    projectId,
    // Первая сессия в новой папке: проект появится у демона, только когда агент
    // запишет первую строку лога. До тех пор 404 — это пустой список, а не ошибка
    // (иначе ресурс в ошибке ломает всё поддерево до перезагрузки).
    (id) => api.sessions(id).then((list) => (rememberSessionTitles(list), list), (err: unknown) => {
      if (err instanceof Error && err.message === "Проект не найден") return [];
      throw err;
    }),
    { storage: reconciled },
  );
  const refetchSoon = debounce(() => void refetch(), 500);
  onLiveEvent((e) => {
    if (e.type === "projects-changed" || e.type === "working") refetchSoon();
    else if ("projectId" in e && e.projectId === projectId()) refetchSoon();
    else if (e.type === "live-changed" && e.session.projectId === projectId()) refetchSoon();
  });

  const byId = createMemo(() => new Map((sessions.latest ?? []).map((s) => [s.id, s])));
  const summaryOf = (sessionId: string): SessionSummary | undefined => byId().get(sessionId);
  /**
   * Рабочие сессии проекта в порядке order.ts. Элементы — записи store `live.working`
   * (ссылки стабильны), поэтому For при пересортировке переставляет DOM, а не пересоздаёт.
   */
  const ranked = createMemo(() =>
    workingIn(projectId())
      .map((w) => ({ w, rank: rankOf(w.sessionId, summaryOf(w.sessionId)?.updatedAt, w.addedAt) }))
      .sort((a, b) => compareRank(a.rank, b.rank)),
  );
  // eslint-disable-next-line solid/reactivity -- stableOrder вызывает функцию внутри createMemo
  const working = stableOrder(() => ranked().map((x) => x.w), (w) => w.sessionId);
  createEffect(() =>
    reportActivity(
      projectId(),
      ranked().reduce<string | undefined>((m, x) => (!m || x.rank.key > m ? x.rank.key : m), undefined),
    ),
  );
  /** История: не в наборе и не суб-сессии (те видны в своём дирижёре). */
  const history = createMemo(() =>
    (sessions.latest ?? []).filter((s) => !s.parentId && !live.working.some((w) => w.sessionId === s.id)),
  );
  return { sessions, byId, summaryOf, working, history, error: () => sessions.error as unknown };
}

/**
 * Варианты для «+ Проект»: проекты всех хостов (кроме уже показанных) и git-папки без
 * сессий (первая сессия в новой папке — например, на свежей VM). Вызывать внутри компонента.
 */
export function useProjectChoices(open: () => boolean, filter: () => string) {
  const [projects] = createResource(() => open() || undefined, () => api.projects());
  const [folders] = createResource(
    () => open() || undefined,
    () => api.folders().catch(() => [] as FolderInfo[]),
  );
  const match = (text: string) => {
    const q = filter().trim().toLowerCase();
    return !q || text.toLowerCase().includes(q);
  };
  return {
    loading: () => projects.loading,
    projects: (): ProjectSummary[] =>
      (projects.latest ?? []).filter((p) => !workingProjects().includes(p.id) && match(`${p.name} ${p.cwd}`)),
    folders: (): FolderInfo[] => (folders.latest ?? []).filter((f) => match(`${f.name} ${f.cwd}`)),
  };
}

/** Черновик первой сессии в папке без сессий. */
export function folderDraft(f: FolderInfo) {
  setProjectName(f.projectId, f.name);
  return { projectId: f.projectId, sessionId: null, cwd: f.cwd };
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

/**
 * Можно ли выгрузить сессию: она подключена (у Claude Code это отдельный процесс claude
 * в памяти) и сейчас ничего не делает. Работающую сначала останавливают.
 */
export function canUnload(sessionId: string): boolean {
  const s = live.sessions[sessionId];
  return !!s && (s.status === "idle" || s.status === "error") && !permissionsFor(sessionId).length;
}

/** Выгрузить сессию из памяти: история остаётся, следующее сообщение подключит её снова. */
export function unload(sessionId: string): Promise<unknown> {
  return api.closeSession(sessionId).catch((err: unknown) => alert(err instanceof Error ? err.message : String(err)));
}

/** Подключённые сессии, которые можно выгрузить, — по всем хостам. */
export const unloadable = () => Object.keys(live.sessions).filter(canUnload);
