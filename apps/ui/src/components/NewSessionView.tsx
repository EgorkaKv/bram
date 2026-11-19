import { createResource, createSignal, For } from "solid-js";
import { api } from "../api.ts";
import type { Selection } from "../App.tsx";
import { Composer } from "./Composer.tsx";

const MODE_KEY = "bram.newSessionMode";

/**
 * Режимы разрешений Claude Code при старте. Настоящий список агент отдаёт только
 * после создания сессии; дальше режим меняется из шапки сессии.
 */
const MODES = [
  { value: "", name: "Как в настройках агента" },
  { value: "auto", name: "Auto — агент решает сам" },
  { value: "acceptEdits", name: "Accept edits — правки без вопросов" },
  { value: "bypassPermissions", name: "Bypass — без ограничений" },
  { value: "plan", name: "Plan — сначала план" },
  { value: "default", name: "Manual — спрашивать всё" },
];

export function NewSessionView(props: { projectId: string; onStarted: (sel: Selection) => void }) {
  const [projects] = createResource(api.projects);
  const project = () => projects()?.find((p) => p.id === props.projectId);
  const [mode, setMode] = createSignal(localStorage.getItem(MODE_KEY) ?? "");

  const start = async (prompt: string) => {
    const res = await api.startSession({
      projectId: props.projectId,
      prompt,
      config: mode() ? { mode: mode() } : undefined,
    });
    props.onStarted({ projectId: res.projectId, sessionId: res.sessionId });
  };

  return (
    <div class="session">
      <header class="session-header">
        <h1>Новая сессия</h1>
        <div class="meta">{project()?.cwd ?? props.projectId}</div>
      </header>
      <div class="feed new-session">
        <label class="config">
          <span>Режим разрешений</span>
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
      </div>
      <Composer placeholder="Что сделать? Enter — запустить агента" onSend={start} autofocus />
    </div>
  );
}
