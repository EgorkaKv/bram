import type { ConfigSelectOption, PromptImage } from "@bram/protocol";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { api } from "../api.ts";
import { hostOfProject, hostName, isOffline } from "../hosts.ts";
import { live } from "../live.ts";
import type { Selection } from "../App.tsx";
import { projectName } from "../titles.ts";
import { Composer } from "./Composer.tsx";
import { McpNotice } from "./McpPanel.tsx";

const MODE_KEY = "bram.newSessionMode";
const CONDUCTOR_KEY = "bram.newSessionConductor";
/** Последняя модель новой сессии — по проекту. */
const MODEL_KEY = "bram.newSessionModel:";
/** Список моделей, увиденный у живых сессий хоста: до первой сессии агент его не отдаёт. */
const MODELS_KEY = "bram.models:";

const isModel = (c: { id: string; category?: string }) => c.category === "model" || c.id === "model";

/**
 * Варианты модели для новой сессии: те же, что у селектора живой сессии (config option
 * «model» от агента). Берём у любой загруженной сессии того же хоста и запоминаем —
 * чтобы список был и когда ни одна сессия не загружена.
 */
function modelOptions(host: string | null): ConfigSelectOption[] {
  const key = MODELS_KEY + (host ?? "local");
  const seen = Object.values(live.sessions).find(
    (s) => s.agent === "claude-code" && hostOfProject(s.projectId) === host && s.config.some(isModel),
  );
  const options = seen?.config.find(isModel)?.options;
  if (options?.length) {
    const plain = options.map((o) => ({ value: o.value, name: o.name, description: o.description }));
    localStorage.setItem(key, JSON.stringify(plain));
    return plain;
  }
  try {
    return JSON.parse(localStorage.getItem(key) ?? "[]") as ConfigSelectOption[];
  } catch {
    return [];
  }
}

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
  const models = createMemo(() => modelOptions(hostOfProject(props.projectId)));
  const [model, setModel] = createSignal("");
  createEffect(() => setModel(localStorage.getItem(MODEL_KEY + props.projectId) ?? ""));
  /** Запомненная модель, которой больше нет в списке агента, не отправляется. */
  const chosenModel = () => (models().some((m) => m.value === model()) ? model() : "");

  const startConfig = () => {
    const config: Record<string, string> = {};
    if (mode()) config.mode = mode();
    if (chosenModel()) config.model = chosenModel();
    return Object.keys(config).length ? config : undefined;
  };

  const start = async (prompt: string, images: PromptImage[]) => {
    if (isOffline(props.projectId)) throw new Error(`${hostName(hostOfProject(props.projectId)!)} недоступна`);
    const res = await api.startSession(
      {
        ...(props.cwd ? { cwd: props.cwd } : { projectId: props.projectId }),
        prompt,
        images: images.length ? images : undefined,
        config: startConfig(),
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
      <McpNotice projectId={props.projectId} />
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
          <Show when={models().length}>
            <label class="select" title="Модель: первый ход пойдёт уже на ней">
              <select
                value={chosenModel()}
                onChange={(e) => {
                  setModel(e.currentTarget.value);
                  localStorage.setItem(MODEL_KEY + props.projectId, e.currentTarget.value);
                }}
              >
                <option value="">Модель из настроек агента</option>
                <For each={models()}>
                  {(m) => (
                    <option value={m.value} title={m.description}>
                      {m.name}
                    </option>
                  )}
                </For>
              </select>
            </label>
          </Show>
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
