/**
 * Песочница интерфейса: http://localhost:5173/?mock (или ?mock=b и т.д.).
 * Фейковые данные, демон не нужен. Переключатель вариантов — справа сверху,
 * Alt+Shift+1…9 — быстрое переключение (Alt+цифра занята вариантом E).
 */
import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { setSimulation } from "./data.ts";
import { variant as board } from "./variant-board.tsx";
import { variant as e } from "./variant-e.tsx";
import { variant as folders } from "./variant-folders.tsx";
import { variant as messenger } from "./variant-messenger.tsx";
import type { Variant } from "./variant.ts";
import "./sandbox.css";

const VARIANTS: Variant[] = [e, folders, messenger, board];

function initialKey(): string {
  const q = new URLSearchParams(location.search).get("mock");
  return VARIANTS.some((v) => v.key === q) ? q! : (localStorage.getItem("bram.sandbox") ?? "e");
}

export function Sandbox() {
  const [key, setKey] = createSignal(initialKey());
  const [note, setNote] = createSignal(false);
  const [life, setLife] = createSignal(true);
  const [hidden, setHidden] = createSignal(false);
  const current = () => VARIANTS.find((v) => v.key === key()) ?? VARIANTS[0]!;

  const pick = (k: string) => {
    setKey(k);
    localStorage.setItem("bram.sandbox", k);
    history.replaceState(null, "", `?mock=${k}`);
  };

  setSimulation(true);
  onCleanup(() => setSimulation(false));

  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && e.shiftKey && /^Digit[1-9]$/.test(e.code)) {
        const v = VARIANTS[Number(e.code.slice(5)) - 1];
        if (v) pick(v.key);
      }
      if (e.altKey && e.code === "KeyH") setHidden(!hidden());
    };
    window.addEventListener("keydown", onKey);
    onCleanup(() => window.removeEventListener("keydown", onKey));
  });

  return (
    <div class="sb">
      <Dynamic component={current().View} />
      <div class="sb-switcher" style={{ display: hidden() ? "none" : undefined }}>
        <div class="sb-switcher-bar">
          <For each={VARIANTS}>
            {(v, i) => (
              <button classList={{ on: v.key === key() }} onClick={() => pick(v.key)} title={`Alt+Shift+${i() + 1}`}>
                {v.key.toUpperCase()} · {v.name}
              </button>
            )}
          </For>
          <span class="sb-switcher-sep" />
          <button classList={{ on: note() }} onClick={() => setNote(!note())} title="Идея варианта">
            ?
          </button>
          <button
            onClick={() => {
              setLife(!life());
              setSimulation(life());
            }}
            title="Имитация работы агентов"
          >
            {life() ? "⏸" : "▶"}
          </button>
          <button onClick={() => setHidden(true)} title="Спрятать (Alt+H — вернуть)">
            ⌄
          </button>
        </div>
        <Show when={note()}>
          <div class="sb-note">
            <h3>
              {current().key.toUpperCase()} · {current().name}
            </h3>
            <div>{current().summary}</div>
            <ul>
              <For each={current().points}>{(p) => <li>{p}</li>}</For>
            </ul>
          </div>
        </Show>
      </div>
    </div>
  );
}
