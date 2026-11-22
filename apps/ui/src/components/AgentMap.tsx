import type { AgentTask, AgentTaskStatus, SessionUsage } from "@bram/protocol";
import { createResource, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { api } from "../api.ts";
import { debounce, onLiveEvent } from "../live.ts";
import { reconciled } from "../reconciled.ts";
import { FeedItem } from "./SessionView.tsx";

/**
 * Субагенты и фоновые задачи сессии, как в расширении Claude Code для VS Code:
 * чип «N агентов» в полосе поля ввода открывает карту агентов; клик по агенту —
 * его лента, обновляется вживую. Данные — из логов Claude Code (демон).
 */
export function AgentsChip(props: { projectId: string; sessionId: string; title?: string; usage?: SessionUsage }) {
  const [agents, { refetch }] = createResource<AgentTask[], { projectId: string; sessionId: string }>(
    () => ({ projectId: props.projectId, sessionId: props.sessionId }),
    // Старый демон удалённого хоста не знает этого запроса: тогда просто без чипа.
    // Сбой перезапроса (демон перезапускается) не должен закрывать открытую карту.
    (k, info) => api.agents(k.projectId, k.sessionId).catch(() => info.value ?? ([] as AgentTask[])),
    { storage: reconciled },
  );
  const refetchSoon = debounce(() => void refetch(), 500);
  // eslint-disable-next-line solid/reactivity -- обработчик события: props читаются в момент события
  onLiveEvent((e) => {
    if (
      (e.type === "session-changed" || e.type === "subagent-changed") &&
      e.projectId === props.projectId &&
      e.sessionId === props.sessionId
    ) {
      refetchSoon();
    }
  });

  const [open, setOpen] = createSignal(false);
  const list = () => agents.latest ?? [];
  const subagents = () => list().filter((t) => t.kind === "agent");
  const running = () => list().filter((t) => t.status === "running").length;
  const label = () => {
    const n = subagents().length;
    const shells = list().length - n;
    const parts = [];
    if (n || !shells) parts.push(`${n} ${plural(n, "агент", "агента", "агентов")}`);
    if (shells) parts.push(`${shells} ${plural(shells, "задача", "задачи", "задач")}`);
    return parts.join(" · ");
  };

  return (
    <Show when={list().length > 0}>
      <button
        class="agents-chip"
        onClick={() => setOpen(true)}
        title={running() ? `Работают: ${running()}. Открыть карту агентов` : "Открыть карту агентов"}
      >
        <span class={`agent-dot ${running() ? "running" : "done"}`} />
        {label()}
      </button>
      <Show when={open()}>
        <AgentMapModal
          projectId={props.projectId}
          sessionId={props.sessionId}
          title={props.title}
          usage={props.usage}
          agents={list()}
          onClose={() => setOpen(false)}
        />
      </Show>
    </Show>
  );
}

function AgentMapModal(props: {
  projectId: string;
  sessionId: string;
  title?: string;
  usage?: SessionUsage;
  agents: AgentTask[];
  onClose: () => void;
}) {
  const [selected, setSelected] = createSignal<string>();
  const selectedTask = () => props.agents.find((t) => t.id === selected());
  const subagents = () => props.agents.filter((t) => t.kind === "agent");
  const shells = () => props.agents.filter((t) => t.kind === "shell");

  // Длительность идущих задач тикает раз в секунду, пока карта открыта.
  const [now, setNow] = createSignal(Date.now());
  const timer = setInterval(() => setNow(Date.now()), 1000);
  onCleanup(() => clearInterval(timer));

  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Esc: из ленты агента — назад к карте, с карты — закрыть. Дальше не пускаем.
      e.preventDefault();
      e.stopPropagation();
      if (selected()) setSelected(undefined);
      else props.onClose();
    };
    window.addEventListener("keydown", onKey, true);
    onCleanup(() => window.removeEventListener("keydown", onKey, true));
  });

  return (
    <Portal>
      <div class="agent-map-backdrop" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
        <div class="agent-map" role="dialog" aria-label="Карта агентов">
          <header class="agent-map-head">
            <Show when={selected()} fallback={<h2>Карта агентов</h2>}>
              <button class="icon" onClick={() => setSelected(undefined)} title="Назад к карте (Esc)">
                ←
              </button>
              <h2 class="agent-map-title">{selectedTask()?.title ?? "Агент"}</h2>
            </Show>
            <button class="icon" onClick={() => props.onClose()} title="Закрыть">
              ✕
            </button>
          </header>

          <Show
            when={selected()}
            fallback={
              <div class="agent-map-body">
                <Show when={subagents().length > 0}>
                  <div class="agent-map-hint">
                    {subagents().length} {plural(subagents().length, "агент", "агента", "агентов")} · нажми на
                    агента, чтобы открыть его ленту
                  </div>
                  <div class="agent-tree">
                    <div class="agent-card main">
                      <div class="agent-card-title">
                        <span class="agent-dot done" />
                        <span class="agent-card-name">{props.title ?? "Сессия"}</span>
                      </div>
                      <div class="agent-card-meta">
                        {[
                          modelName(props.usage?.model),
                          props.usage ? `${tokens(props.usage.contextTokens)} токенов в контексте` : undefined,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    </div>
                    <div class="agent-tree-link" />
                    <div class="agent-branches">
                      <For each={subagents()}>
                        {(t) => (
                          <div class="agent-branch">
                            <TaskCard task={t} now={now()} onOpen={() => setSelected(t.id)} />
                          </div>
                        )}
                      </For>
                    </div>
                  </div>
                </Show>
                <Show when={shells().length > 0}>
                  <div class="agent-map-hint">
                    {shells().length} {plural(shells().length, "фоновая задача", "фоновые задачи", "фоновых задач")} ·
                    нажми, чтобы увидеть вывод
                  </div>
                  <div class="agent-shells">
                    <For each={shells()}>
                      {(t) => <TaskCard task={t} now={now()} onOpen={() => setSelected(t.id)} />}
                    </For>
                  </div>
                </Show>
              </div>
            }
          >
            {(id) => (
              <AgentDetail projectId={props.projectId} sessionId={props.sessionId} agentId={id()} now={now()} />
            )}
          </Show>
        </div>
      </div>
    </Portal>
  );
}

function TaskCard(props: { task: AgentTask; now: number; onOpen: () => void }) {
  return (
    <button class="agent-card" onClick={() => props.onOpen()} title={props.task.title}>
      <div class="agent-card-title">
        <span class={`agent-dot ${props.task.status}`} title={STATUS_TEXT[props.task.status]} />
        <span class="agent-card-name">{props.task.title.replace(/\s+/g, " ")}</span>
      </div>
      <div class="agent-card-meta">{taskMeta(props.task, props.now)}</div>
    </button>
  );
}

/** Лента субагента (как чат сессии, только чтение) или вывод фоновой команды. */
function AgentDetail(props: { projectId: string; sessionId: string; agentId: string; now: number }) {
  const [detail, { refetch }] = createResource(
    () => ({ projectId: props.projectId, sessionId: props.sessionId, agentId: props.agentId }),
    (k) => api.agent(k.projectId, k.sessionId, k.agentId),
    { storage: reconciled },
  );
  const refetchSoon = debounce(() => void refetch(), 300);
  // eslint-disable-next-line solid/reactivity -- обработчик события: props читаются в момент события
  onLiveEvent((e) => {
    if (e.type !== "subagent-changed" && e.type !== "session-changed") return;
    if (e.projectId !== props.projectId || e.sessionId !== props.sessionId) return;
    // Статус (конец работы) пишется в лог сессии, лента — в лог субагента.
    if (e.type === "session-changed" || e.agentId === props.agentId) refetchSoon();
  });

  // Прилипание к низу, пока человек не прокрутил вверх (как в чате сессии).
  let scroller: HTMLDivElement | undefined;
  let stick = true;
  const onScroll = () => {
    if (scroller) stick = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
  };
  onMount(() => {
    const el = scroller!;
    const toBottom = () => {
      if (stick) el.scrollTop = el.scrollHeight;
    };
    const mo = new MutationObserver(toBottom);
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    toBottom();
    onCleanup(() => mo.disconnect());
  });

  const task = () => detail.latest?.task;
  const error = (): string | undefined => {
    const err: unknown = detail.error;
    return err ? `Ошибка: ${err instanceof Error ? err.message : String(err)}` : undefined;
  };

  return (
    <>
      <Show when={task()}>
        {(t) => (
          <div class="agent-detail-meta">
            <span class={`agent-dot ${t().status}`} />
            <span>{STATUS_TEXT[t().status]}</span>
            <For
              each={[
                t().agentType,
                modelName(t().model),
                duration(t(), props.now),
                t().tokens ? `${tokens(t().tokens!)} токенов` : undefined,
                t().toolUses ? `${t().toolUses} ${plural(t().toolUses!, "вызов", "вызова", "вызовов")}` : undefined,
              ].filter(Boolean)}
            >
              {(part) => <span>· {part}</span>}
            </For>
          </div>
        )}
      </Show>
      <div class="feed agent-feed" ref={scroller} onScroll={onScroll}>
        <Show when={detail.latest} fallback={<div class="empty">{error() ?? "Загрузка…"}</div>}>
          {(d) => (
            <Show
              when={d().task.kind === "agent"}
              fallback={
                <>
                  <pre class="io">{d().task.title}</pre>
                  <Show when={d().output !== undefined} fallback={<div class="msg-system">Вывод недоступен</div>}>
                    <pre class="io">{d().output || "(пока пусто)"}</pre>
                  </Show>
                </>
              }
            >
              <Show when={d().totalItems > d().items.length}>
                <div class="msg-system">
                  последние {d().items.length} из {d().totalItems}
                </div>
              </Show>
              <For each={d().items}>{(item) => <FeedItem item={item} />}</For>
              <Show when={d().task.status === "running"}>
                <div class="working">
                  <span class="spinner">✻</span> Работает…
                </div>
              </Show>
            </Show>
          )}
        </Show>
      </div>
    </>
  );
}

const STATUS_TEXT: Record<AgentTaskStatus, string> = {
  running: "работает",
  done: "готово",
  error: "ошибка",
  stopped: "остановлен",
  unknown: "не завершился (процесс, видимо, прервался)",
};

function taskMeta(t: AgentTask, now: number): string {
  const parts =
    t.kind === "shell"
      ? ["shell", duration(t, now)]
      : [
          t.agentType && t.agentType !== "general-purpose" ? t.agentType : undefined,
          duration(t, now),
          t.tokens ? `${tokens(t.tokens)} токенов` : undefined,
        ];
  if (t.status === "error" || t.status === "stopped") parts.push(STATUS_TEXT[t.status]);
  return parts.filter(Boolean).join(" · ");
}

function duration(t: AgentTask, now: number): string | undefined {
  const ms =
    t.status === "running" && t.startedAt ? now - Date.parse(t.startedAt) : (t.durationMs ?? undefined);
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return undefined;
  const sec = Math.floor(ms / 1000);
  const min = Math.floor(sec / 60);
  return min ? `${min}м ${sec % 60}с` : `${sec}с`;
}

function tokens(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

/** claude-opus-5-5 → Opus 5.5 */
function modelName(model: string | undefined): string | undefined {
  if (!model) return undefined;
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-|$)/.exec(model);
  if (!m) return model;
  return `${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)} ${m[3] ? `${m[2]}.${m[3]}` : m[2]}`;
}

function plural(n: number, one: string, few: string, many: string): string {
  const d = n % 10;
  const dd = n % 100;
  if (d === 1 && dd !== 11) return one;
  if (d >= 2 && d <= 4 && (dd < 12 || dd > 14)) return few;
  return many;
}
