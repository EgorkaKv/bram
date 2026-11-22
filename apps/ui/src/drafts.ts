import type { PromptImage } from "@bram/protocol";

/** Картинка в черновике: то, что уйдёт агенту, плюс data-URL для миниатюры. */
export interface DraftImage extends PromptImage {
  id: string;
  url: string;
}

export interface Draft {
  text: string;
  images: DraftImage[];
}

const STORAGE_KEY = "bram.drafts";
/** Сколько черновиков хранить в localStorage и сколько дней. */
const MAX_STORED = 100;
const MAX_AGE_MS = 30 * 24 * 3600_000;

interface Stored {
  text: string;
  at: number;
}

/**
 * Черновики поля ввода по ключу (сессия или «новая сессия в папке»).
 * Текст живёт и в localStorage (переживает перезагрузку), картинки — только
 * в памяти: base64 в localStorage не помещается.
 */
const memory = new Map<string, Draft>();

function readStored(): Record<string, Stored> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, Stored>) : {};
  } catch {
    return {};
  }
}

function writeStored(all: Record<string, Stored>): void {
  const now = Date.now();
  const kept = Object.entries(all)
    .filter(([, d]) => d.text && now - d.at < MAX_AGE_MS)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, MAX_STORED);
  try {
    if (kept.length) localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(kept)));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // переполнение квоты: черновик останется хотя бы в памяти
  }
}

export function loadDraft(key: string): Draft {
  const cached = memory.get(key);
  if (cached) return cached;
  return { text: readStored()[key]?.text ?? "", images: [] };
}

export function saveDraft(key: string, draft: Draft): void {
  const empty = !draft.text && !draft.images.length;
  if (empty) memory.delete(key);
  else memory.set(key, draft);

  const all = readStored();
  if (draft.text) all[key] = { text: draft.text, at: Date.now() };
  else if (key in all) delete all[key];
  else return;
  writeStored(all);
}

export function clearDraft(key: string): void {
  saveDraft(key, { text: "", images: [] });
}
