import type { LiveSession, McpServerInfo, McpServerState } from "@bram/protocol";
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { api } from "../api.ts";
import { isOffline } from "../hosts.ts";
import { live } from "../live.ts";
import {
  awaiting,
  closeMcpPanel,
  mcpPanel,
  mcpState,
  openMcpPanel,
  refreshAwaiting,
  setMcpStatus,
  toggleMcpPanel,
} from "../mcp.ts";
import { projectName, sessionTitle } from "../titles.ts";
import { canUnload } from "../workspace.ts";

/** Панель MCP открытого проекта: overlay — поверх пульта, иначе колонка справа (как git). */
export function McpDock(props: { overlay?: boolean }) {
  return (
    <Show when={mcpPanel()} keyed>
      {(pid) => <McpPanel projectId={pid} overlay={props.overlay} onClose={closeMcpPanel} />}
    </Show>
  );
}

const STATE_TEXT: Record<McpServerState, string> = {
  connected: "подключён",
  failed: "ошибка",
  "needs-auth": "нужен вход",
  pending: "подключается",
  disabled: "выключен",
  "awaiting-approval": "ждёт одобрения",
  rejected: "отклонён",
};

const SCOPE_TEXT: Record<string, string> = {
  project: ".mcp.json",
  local: "local",
  user: "user",
  plugin: "плагин",
  claudeai: "claude.ai",
  managed: "managed",
  enterprise: "managed",
  dynamic: "dynamic",
};

/** Порядок групп: сначала то, что относится к проекту. */
const SCOPE_ORDER = ["project", "local", "user", "plugin", "managed", "enterprise", "dynamic"];

/**
 * MCP-серверы проекта глазами Claude Code: статус и инструменты, вкл/выкл, одобрение
 * серверов `.mcp.json`. Изменения подхватывают новые сессии; загруженные — после
 * «Перезапустить» (панель предлагает это сама). Сама по себе, без привязки к раскладке.
 */
export function McpPanel(props: { projectId: string; overlay?: boolean; onClose: () => void }) {
  const status = () => mcpState[props.projectId];
  const [busy, setBusy] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  /** Что-то поменяли в этой панели: загруженным сессиям нужен перезапуск. */
  const [changed, setChanged] = createSignal(false);

  const run = async (label: string, fn: (pid: string) => ReturnType<typeof api.mcpStatus>, change = false) => {
    if (busy()) return;
    setBusy(label);
    setError(null);
    try {
      setMcpStatus(props.projectId, await fn(props.projectId));
      if (change) setChanged(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };
  const refresh = (fresh: boolean) => run("Опрашиваю Claude Code", (pid) => api.mcpStatus(pid, fresh));

  let panel: HTMLElement | undefined;
  onMount(() => {
    if (!isOffline(props.projectId)) void refresh(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && panel?.contains(document.activeElement)) {
        e.preventDefault();
        props.onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    onCleanup(() => window.removeEventListener("keydown", onKey, true));
  });

  const servers = () => status()?.servers ?? [];
  const decisions = () => servers().filter((s) => s.state === "awaiting-approval");
  const rejected = () => servers().filter((s) => s.state === "rejected");
  const regular = () =>
    servers()
      .filter((s) => s.state !== "awaiting-approval" && s.state !== "rejected" && s.scope !== "claudeai")
      .sort((a, b) => rank(a.scope) - rank(b.scope) || a.name.localeCompare(b.name));
  const connectors = () => servers().filter((s) => s.scope === "claudeai");

  /** Загруженные сессии проекта: им предлагаем перезапуск. */
  const loaded = createMemo(() => Object.values(live.sessions).filter((s) => s.projectId === props.projectId));
  /** Сессии, стартовавшие без серверов, которые с тех пор одобрены. */
  const stale = () =>
    loaded().filter((s) => (s.mcpBlocked ?? []).some((n) => servers().some((x) => x.name === n && x.state !== "awaiting-approval" && x.state !== "rejected")));
  const restartList = () => (changed() ? loaded() : stale());

  const toggle = (s: McpServerInfo) =>
    void run(s.state === "disabled" ? "Включаю" : "Выключаю", (pid) => api.mcpToggle(pid, s.name, s.state === "disabled"), true);
  const decide = (s: McpServerInfo, approve: boolean) =>
    void run(approve ? "Одобряю и подключаю" : "Отклоняю", (pid) => api.mcpApproval(pid, s.name, approve), true);

  return (
    <aside ref={panel} class="git-panel mcp-panel" classList={{ overlay: props.overlay }}>
      <header class="git-head">
        <McpIcon />
        <span class="git-title" title={status()?.cwd}>
          MCP · {projectName(props.projectId)}
        </span>
        <span class="grow" />
        <button
          class="icon"
          title="Опросить Claude Code заново"
          disabled={!!busy() || isOffline(props.projectId)}
          onClick={() => void refresh(true)}
        >
          ⟳
        </button>
        <button class="icon" title="Закрыть (Esc)" onClick={() => props.onClose()}>
          ✕
        </button>
      </header>

      <Show when={busy()}>
        <div class="git-note">{busy()}…</div>
      </Show>
      <Show when={error() ?? status()?.error}>
        <div class="git-error">
          <span class="error-text">{error() ?? status()?.error}</span>
          <button class="icon" title="Скрыть" onClick={() => setError(null)}>
            ✕
          </button>
        </div>
      </Show>

      <Show when={restartList().length}>
        <div class="mcp-restart">
          <div>
            {changed()
              ? "Новые сессии подхватят изменения сами. Загруженные — после перезапуска:"
              : "Эти сессии запущены без серверов, одобренных позже:"}
          </div>
          <For each={restartList()}>{(s) => <RestartRow session={s} />}</For>
        </div>
      </Show>

      <div class="git-groups">
        <Show when={!status() && !busy() && isOffline(props.projectId)}>
          <div class="git-note">Хост недоступен.</div>
        </Show>

        <Show when={decisions().length}>
          <div class="mcp-group-title warn">Ждут одобрения · .mcp.json</div>
          <div class="git-note">
            Пока вы не решите, Bram не даёт сессиям их запускать. Решение пишется в .claude/settings.local.json — его
            видит и Claude Code в терминале.
          </div>
          <For each={decisions()}>
            {(s) => (
              <ServerRow server={s}>
                <button class="btn small primary" disabled={!!busy()} onClick={() => decide(s, true)}>
                  Разрешить
                </button>
                <button class="btn small" disabled={!!busy()} onClick={() => decide(s, false)}>
                  Отклонить
                </button>
              </ServerRow>
            )}
          </For>
        </Show>

        <Show when={regular().length}>
          <div class="mcp-group-title">Серверы</div>
          <For each={regular()}>
            {(s) => (
              <ServerRow server={s}>
                <Show when={s.state !== "pending"}>
                  <button class="btn small" disabled={!!busy()} onClick={() => toggle(s)}>
                    {s.state === "disabled" ? "Включить" : "Выключить"}
                  </button>
                </Show>
              </ServerRow>
            )}
          </For>
        </Show>

        <Show when={connectors().length}>
          <details class="mcp-connectors">
            <summary class="mcp-group-title">
              Коннекторы claude.ai · {connectors().filter((s) => s.state === "connected").length} из {connectors().length}
            </summary>
            <For each={connectors()}>
              {(s) => (
                <ServerRow server={s}>
                  <Show when={s.state !== "pending" && s.state !== "needs-auth"}>
                    <button class="btn small" disabled={!!busy()} onClick={() => toggle(s)}>
                      {s.state === "disabled" ? "Включить" : "Выключить"}
                    </button>
                  </Show>
                </ServerRow>
              )}
            </For>
          </details>
        </Show>

        <Show when={rejected().length}>
          <div class="mcp-group-title">Отклонённые · .mcp.json</div>
          <For each={rejected()}>
            {(s) => (
              <ServerRow server={s}>
                <button class="btn small" disabled={!!busy()} onClick={() => decide(s, true)}>
                  Разрешить
                </button>
              </ServerRow>
            )}
          </For>
        </Show>

        <Show when={status() && !servers().length}>
          <div class="git-note">MCP-серверов нет.</div>
        </Show>
        <Show when={status()?.checkedAt}>
          <div class="git-note">Опрошено {new Date(status()!.checkedAt!).toLocaleTimeString()}</div>
        </Show>
      </div>
    </aside>
  );
}

function rank(scope: string | undefined): number {
  const i = SCOPE_ORDER.indexOf(scope ?? "");
  return i < 0 ? SCOPE_ORDER.length : i;
}

function ServerRow(props: { server: McpServerInfo; children?: import("solid-js").JSX.Element }) {
  const s = () => props.server;
  const hint = () => {
    if (s().state !== "needs-auth") return undefined;
    return s().scope === "claudeai"
      ? "Войдите в коннектор в настройках claude.ai"
      : "Войдите через /mcp в Claude Code в терминале";
  };
  return (
    <div class="mcp-server">
      <div class="mcp-server-head">
        <span class={`mcp-dot s-${s().state}`} title={STATE_TEXT[s().state]} />
        <span class="mcp-name" title={s().name}>
          {s().name}
        </span>
        <Show when={s().scope && s().scope !== "claudeai"}>
          <span class="mcp-scope">{SCOPE_TEXT[s().scope!] ?? s().scope}</span>
        </Show>
        <span class="grow" />
        <span class="mcp-actions">{props.children}</span>
      </div>
      <div class={`mcp-state s-${s().state}`}>
        {STATE_TEXT[s().state]}
        <Show when={hint()}> — {hint()}</Show>
      </div>
      <Show when={s().error}>
        <div class="mcp-error">{s().error}</div>
      </Show>
      <Show when={s().launch}>
        <div class="mcp-launch" title="Что будет запущено">
          {s().launch}
        </div>
      </Show>
      <Show when={s().tools.length}>
        <details class="mcp-tools">
          <summary>Инструменты · {s().tools.length}</summary>
          <For each={s().tools}>{(t) => <div class="mcp-tool">{t}</div>}</For>
        </details>
      </Show>
    </div>
  );
}

function RestartRow(props: { session: LiveSession }) {
  const [state, setState] = createSignal<"idle" | "busy" | "done">("idle");
  const [err, setErr] = createSignal<string>();
  const restart = async () => {
    setState("busy");
    setErr(undefined);
    try {
      await api.restartSession(props.session.sessionId);
      setState("done");
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setState("idle");
    }
  };
  return (
    <div class="mcp-restart-row">
      <span class="mcp-name">{sessionTitle(props.session.sessionId) ?? props.session.sessionId.slice(0, 8)}</span>
      <span class="grow" />
      <Show when={state() !== "done"} fallback={<span class="mcp-state">перезапущена</span>}>
        <button
          class="btn small"
          disabled={state() === "busy" || !canUnload(props.session.sessionId)}
          title={canUnload(props.session.sessionId) ? "close + resume, контекст сохранится" : "Сессия работает: дождитесь конца хода"}
          onClick={() => void restart()}
        >
          {state() === "busy" ? "Перезапуск…" : "Перезапустить"}
        </button>
      </Show>
      <Show when={err()}>
        <div class="mcp-error">{err()}</div>
      </Show>
    </div>
  );
}

/** Кнопка «MCP» в строке проекта; число — серверы `.mcp.json`, ждущие одобрения. */
export function McpButton(props: { projectId: string }) {
  onMount(() => {
    if (!isOffline(props.projectId)) void refreshAwaiting(props.projectId);
  });
  const count = () => awaiting[props.projectId]?.length ?? 0;
  const open = () => mcpPanel() === props.projectId;
  return (
    <button
      class="icon git-btn mcp-btn"
      classList={{ on: open(), warn: count() > 0 }}
      title={count() ? `MCP: ждут одобрения — ${awaiting[props.projectId]!.join(", ")}` : "MCP-серверы проекта"}
      aria-pressed={open()}
      onClick={(e) => {
        e.stopPropagation();
        toggleMcpPanel(props.projectId);
      }}
    >
      <McpIcon />
      <Show when={count()}>
        <span class="git-badge mcp-badge">{count()}</span>
      </Show>
    </button>
  );
}

/**
 * Предупреждение в сессии или черновике: серверы `.mcp.json` проекта ждут одобрения
 * (сессия идёт / пойдёт без них) или одобрены после старта сессии (нужен перезапуск).
 */
export function McpNotice(props: { projectId: string; sessionId?: string; onRestart?: () => void }) {
  const session = () => (props.sessionId ? live.sessions[props.sessionId] : undefined);
  // Перечитать при открытии и каждый раз, когда сессия (пере)запускается.
  createEffect(
    on(
      () => [props.projectId, session()?.mcpBlocked?.join("\n")] as const,
      ([pid]) => {
        if (!isOffline(pid)) void refreshAwaiting(pid);
      },
    ),
  );
  const waiting = () => awaiting[props.projectId] ?? [];
  const approvedSince = () => {
    const known = mcpState[props.projectId]?.servers;
    return (session()?.mcpBlocked ?? []).filter(
      (n) => !waiting().includes(n) && known?.find((s) => s.name === n)?.state !== "rejected",
    );
  };
  return (
    <>
      <Show when={waiting().length}>
        <div class="notice mcp-notice">
          MCP-серверы из .mcp.json ждут одобрения: <b>{waiting().join(", ")}</b>.{" "}
          {waiting().every((n) => session()?.mcpBlocked?.includes(n))
            ? "Сессия работает без них."
            : "Сессии запустятся без них."}{" "}
          <button class="link" onClick={() => openMcpPanel(props.projectId)}>
            Открыть MCP
          </button>
        </div>
      </Show>
      <Show when={approvedSince().length && props.onRestart}>
        <div class="notice mcp-notice">
          Одобрены после старта сессии: <b>{approvedSince().join(", ")}</b>. Подключатся после перезапуска.{" "}
          <button class="link" disabled={!canUnload(props.sessionId!)} onClick={() => props.onRestart?.()}>
            Перезапустить
          </button>
        </div>
      </Show>
    </>
  );
}

/** Значок MCP: штекер. */
export function McpIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">
      <path d="M5.5 1.75v3M10.5 1.75v3" stroke-linecap="round" />
      <path d="M3.75 4.75h8.5v2.5a4.25 4.25 0 0 1-8.5 0z" stroke-linejoin="round" />
      <path d="M8 11.5v2.75" stroke-linecap="round" />
    </svg>
  );
}
