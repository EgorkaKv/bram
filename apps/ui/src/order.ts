import { type Accessor, createMemo, createSignal, onCleanup } from "solid-js";
import { createStore } from "solid-js/store";
import { ATTENTION, stateOf, type UiState } from "./state.ts";
import { now } from "./time.ts";

/**
 * Порядок рабочих сессий и проектов.
 *
 * Внутри проекта: нужен ты (ждёт разрешения, ошибка, готово-не-открыто) → работает
 * (здесь или в другом окне) → загружена → остальные. Внутри ступени свежие сверху.
 *
 * Чтобы список не прыгал:
 * - у активных ступеней ключ — момент входа в ступень, а не время лога: работающие
 *   не меняются местами на каждую запись в лог;
 * - переход вниз (закончила ход, открыли «готово») держится HOLD_MS: сессия не улетает
 *   из-под взгляда сразу, вверх (нужен ты) — сразу;
 * - пока указатель над списком, порядок заморожен целиком (`holdOrderOnHover`).
 */

const HOLD_MS = 60_000;

/** Ступень: чем меньше, тем выше в списке. */
export function tierOf(state: UiState): number {
  switch (state) {
    case "awaiting":
    case "error":
    case "done":
      return 0;
    case "running":
    case "recent":
      return 1;
    case "loaded":
      return 2;
    case "idle":
      return 3;
  }
}

interface Mark {
  tier: number;
  attention: number;
  /** ISO-время для сортировки внутри ступени. */
  key: string;
  /** Когда сессия опустилась ниже `tier` (идёт задержка). */
  leftAt?: number;
}

/** Кеш ступеней по сессиям: общий для пульта, папок и полоски. */
const marks = new Map<string, Mark>();

export interface Rank {
  tier: number;
  attention: number;
  key: string;
}

/**
 * Место сессии в списке. `updatedAt` — время лога из сводки; пока сводки нет (лог ещё
 * не прочитан или не создан), ранг считается по `fallback` и не запоминается.
 * Вызывать в реактивном контексте (memo).
 */
export function rankOf(sessionId: string, updatedAt: string | undefined, fallback: string): Rank {
  const state = stateOf(sessionId, updatedAt);
  const tier = tierOf(state);
  if (!updatedAt) return { tier, attention: ATTENTION[state], key: fallback };
  const m = marks.get(sessionId);
  if (m && tier > m.tier) {
    const leftAt = m.leftAt ?? Date.now();
    now(); // перепроверить, когда выйдет задержка
    if (Date.now() - leftAt < HOLD_MS) {
      m.leftAt = leftAt;
      return { tier: m.tier, attention: m.attention, key: m.key };
    }
  }
  // Покой — по времени лога. Активная ступень — с момента входа (первый показ — по логу).
  const key =
    tier === 3 ? updatedAt : m && m.tier === tier ? m.key : m ? maxIso(updatedAt, new Date().toISOString()) : updatedAt;
  const rank = { tier, attention: ATTENTION[state], key };
  marks.set(sessionId, rank);
  return rank;
}

export const compareRank = (a: Rank, b: Rank) =>
  a.tier - b.tier || a.attention - b.attention || b.key.localeCompare(a.key);

const maxIso = (a: string, b: string) => (a > b ? a : b);

// ── Последняя активность проектов ─────────────────────────────────

const [activity, setActivity] = createStore<Record<string, string>>({});

/** Проект сообщает время своей последней активности (макс. ключ рабочих сессий; нет их — undefined). */
export function reportActivity(projectId: string, at: string | undefined): void {
  if (activity[projectId] !== at) setActivity(projectId, at as string);
}

/** Проекты по последней активности; без известной активности — в конце, в прежнем порядке. */
export function byActivity(ids: string[]): string[] {
  return ids
    .map((id, i) => ({ id, i, at: activity[id] ?? "" }))
    .sort((a, b) => b.at.localeCompare(a.at) || a.i - b.i)
    .map((x) => x.id);
}

// ── Заморозка под курсором ────────────────────────────────────────

const [held, setHeld] = createSignal(false);

/** ref-обработчик: пока указатель над элементом, списки не пересортировываются. */
export function holdOrderOnHover(el: HTMLElement): void {
  const on = () => setHeld(true);
  const off = () => setHeld(false);
  el.addEventListener("pointerenter", on);
  el.addEventListener("pointerleave", off);
  onCleanup(() => {
    el.removeEventListener("pointerenter", on);
    el.removeEventListener("pointerleave", off);
    setHeld(false);
  });
}

/**
 * Список в порядке `fresh`, но пока порядок заморожен, уже показанные элементы стоят
 * на прежних местах; новые встают на своё место из свежего порядка, удалённые уходят.
 */
export function stableOrder<T>(fresh: Accessor<T[]>, idOf: (item: T) => string): Accessor<T[]> {
  let prev: string[] = [];
  return createMemo(() => {
    const next = fresh();
    if (!held()) {
      prev = next.map(idOf);
      return next;
    }
    const byId = new Map(next.map((t) => [idOf(t), t]));
    const out = prev.filter((id) => byId.has(id)).map((id) => byId.get(id) as T);
    const kept = new Set(out.map(idOf));
    next.forEach((t, i) => {
      if (!kept.has(idOf(t))) out.splice(Math.min(i, out.length), 0, t);
    });
    prev = out.map(idOf);
    return out;
  });
}
