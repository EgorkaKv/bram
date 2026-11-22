import type { PromptImage } from "@bram/protocol";
import { createSignal, For, Show } from "solid-js";
import { api } from "../api.ts";
import { hostOfProject, hostName, isOffline } from "../hosts.ts";
import type { Selection } from "../App.tsx";
import { projectName } from "../titles.ts";
import { Composer } from "./Composer.tsx";

const MODE_KEY = "bram.newSessionMode";
const CONDUCTOR_KEY = "bram.newSessionConductor";

/**
 * Режимы разрешений Claude Code при старте. Настоящий список агент отдаёт только
 * после создания сессии; дальше режим меняется в полосе поля ввода сессии.
 */
const MODES = [
  { value: "", name: "Режим из настроек агента" },
  { value: "auto", name: "Auto — агент решает сам" },
  { value: "acceptEdits", name: "Accept edits — правки без вопросов" },
  { value: "bypassPermissions", name: "Bypass — без ограничений" },
  { value: "plan", name: "Plan — сначала план" },
  { value: "default", name: "Manual — спрашивать всё" },
];

/** Черновик новой сессии в панели. Сессия попадает в рабочий набор сама (это делает демон). */
export function NewSessionView(props: {
  projectId: string;
  /** Папка без сессий: проекта у демона ещё нет, запускаем по cwd. */
  cwd?: string;
  onStarted: (sel: Selection) => void;
  onClose?: () => void;
}) {
  const [mode, setMode] = createSignal(localStorage.getItem(MODE_KEY) ?? "");
  const [conductor, setConductor] = createSignal(localStorage.getItem(CONDUCTOR_KEY) === "1");

  const start = async (prompt: string, images: PromptImage[]) => {
    if (isOffline(props.projectId)) throw new Error(`${hostName(hostOfProject(props.projectId)!)} недоступна`);
    const res = await api.startSession(
      {
        ...(props.cwd ? { cwd: props.cwd } : { projectId: props.projectId }),
        prompt,
        images: images.length ? images : undefined,
        config: mode() ? { mode: mode() } : undefined,
        conductor: conductor() || undefined,
      },
      hostOfProject(props.projectId),
    );
    props.onStarted({ projectId: res.projectId, sessionId: res.sessionId });
  };

  return (
    <section class="chat">
      <header class="chat-head">
        <div class="chat-titles">
          <div class="chat-title">Новая сессия</div>
          <div class="chat-sub" title={props.cwd}>
            {projectName(props.projectId)}
            <Show when={props.cwd}> — {props.cwd}</Show>
          </div>
        </div>
        <div class="chat-actions">
          <button class="icon" onClick={() => props.onClose?.()} title="Закрыть">
            ✕
          </button>
        </div>
      </header>
      <div class="new-session">
        <Composer
          placeholder="Что сделать? Enter — запустить агента"
          onSend={start}
          autofocus
          draftKey={`new:${props.projectId}:${props.cwd ?? ""}`}
        >
          <label class="select" title="Режим разрешений">
            <select
              value={mode()}
              onChange={(e) => {
                setMode(e.currentTarget.value);
                localStorage.setItem(MODE_KEY, e.currentTarget.value);
              }}
            >
              <For each={MODES}>{(m) => <option value={m.value}>{m.name}</option>}</For>
            </select>
          </label>
          <label
            class="toggle"
            title="Дирижёр сможет запускать суб-сессии в любых проектах и ждать их результата. Разрешения суб-сессий решаешь ты."
          >
            <input
              type="checkbox"
              checked={conductor()}
              onChange={(e) => {
                setConductor(e.currentTarget.checked);
                localStorage.setItem(CONDUCTOR_KEY, e.currentTarget.checked ? "1" : "0");
              }}
            />
            Дирижёр
          </label>
        </Composer>
      </div>
    </section>
  );
}
