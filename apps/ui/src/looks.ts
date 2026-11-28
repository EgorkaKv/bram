import { createSignal } from "solid-js";

/**
 * Варианты внешнего вида на выбор автору (looks.css): `html[data-look="…"]`.
 * Выбор: `?look=a` в адресе (запоминается) или переключатель в строке состояния.
 * Пустое значение — прежний вид.
 */
export const LOOKS = [
  { id: "", name: "Обычный" },
  { id: "a", name: "A · Крупнее" },
  { id: "b", name: "B · Мягче" },
  { id: "c", name: "C · Как Claude" },
] as const;

const KEY = "bram.look";
const known = (id: string | null): id is string => id !== null && LOOKS.some((l) => l.id === id);

function initial(): string {
  const fromUrl = new URLSearchParams(location.search).get("look");
  if (known(fromUrl)) {
    localStorage.setItem(KEY, fromUrl);
    return fromUrl;
  }
  const saved = localStorage.getItem(KEY);
  return known(saved) ? saved : "";
}

const start = initial();
const [look, setLookSignal] = createSignal(start);
apply(start);

function apply(id: string) {
  if (id) document.documentElement.dataset.look = id;
  else delete document.documentElement.dataset.look;
}

export { look };

export function setLook(id: string) {
  if (!known(id)) return;
  localStorage.setItem(KEY, id);
  setLookSignal(id);
  apply(id);
}
