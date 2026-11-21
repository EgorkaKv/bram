import type { HandoffLink } from "@bram/protocol";
import { createResource, createRoot, createSignal, For, Show } from "solid-js";
import { api } from "../api.ts";
import type { OpenFn } from "../App.tsx";
import { hostName, hosts } from "../hosts.ts";
import { live } from "../live.ts";

/** Связи переносов: одна загрузка на окно, обновляется после каждого переноса. */
const [links, { refetch: refetchLinks }] = createRoot(() =>
  createResource(() => api.handoffs().catch(() => [] as HandoffLink[])),
);

/** Куда перенесена сессия (если переносилась) — последний перенос. */
export const handoffOf = (sessionId: string) => links.latest?.filter((l) => l.fromSessionId === sessionId).at(-1);

/** Хосты, на которые сейчас можно перенести. */
const targets = () => hosts().filter((h) => h.status === "online" && h.hostId);

export const canHandoff = () => targets().length > 0;

/**
 * Перенос локальной сессии на хост (docs/design/hosts.md): код в том же состоянии +
 * транскрипт + новая сессия там. Новая сессия открывается в той же панели.
 */
export function HandoffPanel(props: {
  projectId: string;
  sessionId: string;
  onOpen: OpenFn;
  onClose: () => void;
}) {
  const [hostId, setHostId] = createSignal(targets()[0]?.hostId ?? "");
  const [note, setNote] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string>();
  const running = () => {
    const s = live.sessions[props.sessionId]?.status;
    return s === "running" || s === "awaiting-permission";
  };

  const run = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const res = await api.handoff({
        projectId: props.projectId,
        sessionId: props.sessionId,
        hostId: hostId(),
        note: note().trim() || undefined,
      });
      void refetchLinks();
      props.onOpen({ projectId: res.projectId, sessionId: res.sessionId });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="handoff">
      <div class="handoff-head">
        <span>Перенести на</span>
        <Show when={targets().length > 1} fallback={<b>{hostName(hostId())}</b>}>
          <select value={hostId()} onChange={(e) => setHostId(e.currentTarget.value)}>
            <For each={targets()}>{(h) => <option value={h.hostId}>{h.name}</option>}</For>
          </select>
        </Show>
        <span class="grow" />
        <button class="icon" onClick={() => props.onClose()} title="Отмена">
          ✕
        </button>
      </div>
      <div class="calm">
        Код поедет в том же состоянии (вкл. незакоммиченное) прямо по SSH, рабочая копия здесь не меняется. Там
        откроется новая сессия с концом этого разговора и полным транскриптом. Файлы вне git — не переносятся.
        <Show when={running()}> Текущий ход агента будет остановлен.</Show>
      </div>
      <textarea
        rows={2}
        placeholder="Что делать дальше (необязательно)"
        value={note()}
        onInput={(e) => setNote(e.currentTarget.value)}
      />
      <Show when={error()}>
        <div class="error-text">{error()}</div>
      </Show>
      <div class="handoff-actions">
        <button class="btn" disabled={busy() || !hostId()} onClick={() => void run()}>
          {busy() ? "Переношу…" : "Перенести"}
        </button>
      </div>
    </div>
  );
}
