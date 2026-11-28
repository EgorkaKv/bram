import { createMemo, For, Show } from "solid-js";
import type { OpenFn } from "../App.tsx";
import { live } from "../live.ts";
import { LOOKS, look, setLook } from "../looks.ts";
import { ATTENTION, isUrgent, stateOf, type UiState } from "../state.ts";
import { projectName, sessionTitle } from "../titles.ts";
import { unload, unloadable } from "../workspace.ts";
import { StatusDot } from "./StatusDot.tsx";
import { UsageMeter } from "./UsageMeter.tsx";

/** Счётчики «что ждёт тебя»: ждут решения / ошибки / готово / в работе; лимиты подписки. */
export function Counters() {
  const awaiting = () => Object.keys(live.permissions).length;
  const errors = () =>
    new Set([
      ...live.inbox.filter((i) => i.kind === "error").map((i) => i.sessionId),
      ...Object.values(live.sessions)
        .filter((s) => s.status === "error")
        .map((s) => s.sessionId),
    ]).size;
  const done = () => live.inbox.filter((i) => i.kind === "done").length;
  const running = () =>
    Object.values(live.sessions).filter((s) => s.status === "running" || s.status === "starting").length;
  return (
    <span class="counters">
      <Show when={awaiting()}>
        <span class="count awaiting">{awaiting()} ждут решения</span>
      </Show>
      <Show when={errors()}>
        <span class="count error">{errors()} с ошибкой</span>
      </Show>
      <Show when={done()}>
        <span class="count done">{done()} готово</span>
      </Show>
      <span class="count">{running()} в работе</span>
      <Loaded />
      <UsageMeter />
      <LookPicker />
    </span>
  );
}

/** Вид интерфейса (looks.ts): временный выбор, пока автор сравнивает варианты. */
function LookPicker() {
  return (
    <label class="select look-picker" title="Вид интерфейса (можно и ?look=a в адресе)">
      <select value={look()} onChange={(e) => setLook(e.currentTarget.value)}>
        <For each={LOOKS}>{(l) => <option value={l.id}>{l.name}</option>}</For>
      </select>
    </label>
  );
}

/**
 * «загружено: N» — подключённые сессии. У Claude Code каждая держит свой процесс claude
 * (~200 МБ), пока её не выгрузят; остальные сессии — только лог на диске.
 * Клик — выгрузить все, что простаивают.
 */
function Loaded() {
  const total = () => Object.keys(live.sessions).length;
  const idle = () => unloadable().length;
  const unloadIdle = () => {
    const ids = unloadable();
    if (!ids.length) return;
    if (!confirm(`Выгрузить простаивающие сессии (${ids.length})? История останется, следующее сообщение подключит сессию снова.`)) return;
    for (const id of ids) void unload(id);
  };
  return (
    <Show when={total()}>
      <button
        class="count loaded-count"
        disabled={!idle()}
        onClick={unloadIdle}
        title={[
          `Загружено в память: ${total()}, из них простаивают: ${idle()}.`,
          "Каждая загруженная сессия — отдельный процесс агента (~200 МБ). Остальные — только история на диске.",
          "Метки: ○ загружена, ждёт тебя · ◌ работает · оранжевая — ждёт решения · красная — ошибка · белая — готово, не открыта · серая — идёт в другом окне · пусто — не загружена.",
          idle() ? "Клик — выгрузить простаивающие." : "Выгружать нечего: все заняты.",
        ].join("\n")}
      >
        загружено: {total()}
      </button>
    </Show>
  );
}

interface PillItem {
  sessionId: string;
  projectId: string;
  state: UiState;
}

/**
 * Тонкая полоса внизу (вариант A): все сессии рабочего набора, срочные первыми.
 * Суб-сессии живут в дирижёре; отдельно показываются, только когда нужен ты.
 */
export function StatusBar(props: { openIds: string[]; onOpen: OpenFn }) {
  const items = createMemo<PillItem[]>(() => {
    const list: PillItem[] = live.working.map((w) => ({
      sessionId: w.sessionId,
      projectId: w.projectId,
      state: stateOf(w.sessionId),
    }));
    for (const s of Object.values(live.sessions)) {
      if (!s.parentId || live.working.some((w) => w.sessionId === s.sessionId)) continue;
      const state = stateOf(s.sessionId);
      if (isUrgent(state)) list.push({ sessionId: s.sessionId, projectId: s.projectId, state });
    }
    return list.sort((a, b) => ATTENTION[a.state] - ATTENTION[b.state]);
  });

  return (
    <footer class="statusbar">
      <Counters />
      <div class="pills">
        <For each={items()}>
          {(x) => (
            <button
              class={`pill ${x.state}`}
              classList={{ selected: props.openIds.includes(x.sessionId) }}
              title={`${projectName(x.projectId)} · ${sessionTitle(x.sessionId) ?? "Сессия"}`}
              onClick={(e) => props.onOpen({ projectId: x.projectId, sessionId: x.sessionId }, e)}
            >
              <StatusDot state={x.state} />
              <span class="pill-title">{sessionTitle(x.sessionId) ?? "Новая сессия"}</span>
            </button>
          )}
        </For>
      </div>
      <span class="dim hint">Ctrl+клик — открыть рядом · Esc — пульт</span>
    </footer>
  );
}
