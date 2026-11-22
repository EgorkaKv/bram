import type { GitChange } from "@bram/protocol";
import { createSignal, For, type JSX, onCleanup, onMount, Show } from "solid-js";
import { api } from "../api.ts";
import { changeCount, closeGitPanel, gitPanel, refreshGit, setStatus, useGitStatus } from "../git.ts";
import { projectName } from "../titles.ts";
import { GitIcon } from "./GitButton.tsx";

const SMART_KEY = "bram.git.smartCommit";

/**
 * Панель git проекта, открытая значком в строке проекта. overlay — поверх пульта,
 * иначе — колонка справа от чатов. Сама по себе, без привязки к раскладке.
 */
export function GitDock(props: { overlay?: boolean }) {
  return (
    <Show when={gitPanel()} keyed>
      {(pid) => <GitPanel projectId={pid} overlay={props.overlay} onClose={closeGitPanel} />}
    </Show>
  );
}

/**
 * Коммиты как Source Control в VS Code, без диффов: подготовленные / изменения,
 * stage/unstage, отмена изменений (с подтверждением), сообщение и коммит (Ctrl+Enter),
 * ветка с ↑↓, отправить / синхронизировать / опубликовать ветку.
 */
export function GitPanel(props: { projectId: string; overlay?: boolean; onClose: () => void }) {
  const status = useGitStatus(() => props.projectId);
  const [message, setMessage] = createSignal("");
  const [busy, setBusy] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);

  let panel: HTMLElement | undefined;
  onMount(() => {
    void refreshGit(props.projectId);
    // Esc с фокусом в панели закрывает её (а не уводит окно на пульт): ловим до App.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && panel?.contains(document.activeElement)) {
        e.preventDefault();
        props.onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    onCleanup(() => window.removeEventListener("keydown", onKey, true));
  });

  /** git-операция с блокировкой кнопок; ответ демона — свежий статус. */
  const op = async (name: Parameters<typeof api.git>[1], body?: Parameters<typeof api.git>[2]): Promise<boolean> => {
    if (busy()) return false;
    setBusy(name);
    setError(null);
    try {
      setStatus(props.projectId, await api.git(props.projectId, name, body));
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      void refreshGit(props.projectId);
      return false;
    } finally {
      setBusy(null);
    }
  };

  const staged = () => status()?.staged ?? [];
  const unstaged = () => status()?.unstaged ?? [];
  const conflicts = () => status()?.conflicts ?? [];

  const commit = async () => {
    const text = message().trim();
    if (!text || busy()) return;
    let all = false;
    if (!staged().length) {
      if (!unstaged().length) return setError("Нечего коммитить");
      // Как smart commit в VS Code: спросить один раз, дальше — молча.
      if (localStorage.getItem(SMART_KEY) !== "1") {
        if (!confirm("Нет подготовленных изменений. Подготовить все изменения и закоммитить их сразу?\n\nOK — да, и впредь делать так без вопроса.")) return;
        localStorage.setItem(SMART_KEY, "1");
      }
      all = true;
    }
    if (await op("commit", { message: text, all })) setMessage("");
  };

  /** Синхронизация как в VS Code: pull, затем push, если есть что отправить. */
  const sync = async () => {
    if (!(await op("pull"))) return;
    if ((status()?.ahead ?? 0) > 0) await op("push");
  };

  const discard = (c: GitChange) => {
    const q =
      c.status === "U"
        ? `Удалить неотслеживаемый файл «${c.path}»?\n\nФайл будет удалён с диска, вернуть его нельзя.`
        : `Отменить изменения в «${c.path}»?\n\nНеподготовленные правки пропадут, вернуть их нельзя.`;
    if (confirm(q)) void op("discard", { paths: [c.path] });
  };

  return (
    <aside ref={panel} class="git-panel" classList={{ overlay: props.overlay }}>
      <header class="git-head">
        <GitIcon />
        <span class="git-title" title={status()?.root}>
          {projectName(props.projectId)}
        </span>
        <span class="grow" />
        <button
          class="icon"
          title="Обновить"
          disabled={!!busy()}
          onClick={() => void refreshGit(props.projectId)}
        >
          ⟳
        </button>
        <button class="icon" title="Закрыть (Esc)" onClick={() => props.onClose()}>
          ✕
        </button>
      </header>

      <Show when={status()} fallback={<div class="git-note">Читаю git…</div>}>
        {(st) => (
          <Show when={st().repo} fallback={<div class="git-note">Папка проекта — не git-репозиторий.</div>}>
            <div class="git-branch">
              <span class="git-branch-name" title={st().upstream ? `upstream: ${st().upstream}` : "Нет upstream"}>
                ⎇ {st().branch ?? "detached HEAD"}
              </span>
              <Show when={st().upstream}>
                <span class="git-ab" title="Не отправлено / не получено">
                  ↑{st().ahead ?? 0} ↓{st().behind ?? 0}
                </span>
              </Show>
              <span class="grow" />
              <Show
                when={st().upstream}
                fallback={
                  <Show when={st().branch && st().hasRemote}>
                    <button
                      class="btn small"
                      disabled={!!busy()}
                      title="push -u: создать ветку на remote и связать с ней"
                      onClick={() => void op("push", { publish: true })}
                    >
                      Опубликовать ветку
                    </button>
                  </Show>
                }
              >
                <button
                  class="btn small"
                  disabled={!!busy() || !st().ahead}
                  title="git push"
                  onClick={() => void op("push")}
                >
                  Отправить
                </button>
                <button
                  class="btn small"
                  disabled={!!busy()}
                  title="git pull, затем git push"
                  onClick={() => void sync()}
                >
                  Синхронизировать
                </button>
              </Show>
            </div>

            <div class="git-commit">
              <textarea
                rows={3}
                placeholder={`Сообщение (Ctrl+Enter — коммит в «${st().branch ?? "HEAD"}»)`}
                value={message()}
                onInput={(e) => setMessage(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.isComposing) {
                    e.preventDefault();
                    void commit();
                  }
                }}
              />
              <button
                class="btn primary"
                disabled={!!busy() || !message().trim() || !changeCount(st())}
                title={staged().length ? "Закоммитить подготовленное" : "Подготовить всё и закоммитить"}
                onClick={() => void commit()}
              >
                {busy() === "commit" ? "Коммит…" : staged().length ? "Коммит" : "Коммит всего"}
              </button>
            </div>

            <Show when={busy() && busy() !== "commit"}>
              <div class="git-note">git {busy()}…</div>
            </Show>
            <Show when={error()}>
              <div class="git-error">
                <span class="error-text">{error()}</span>
                <button class="icon" title="Скрыть" onClick={() => setError(null)}>
                  ✕
                </button>
              </div>
            </Show>

            <div class="git-groups">
              <Show when={conflicts().length}>
                <Group title="Конфликты слияния" items={conflicts()}>
                  {(c) => (
                    <FileRow change={c}>
                      <button class="icon" title="Подготовить (конфликт решён)" onClick={() => void op("stage", { paths: [c.path] })}>
                        +
                      </button>
                    </FileRow>
                  )}
                </Group>
              </Show>
              <Show when={staged().length}>
                <Group
                  title="Подготовленные"
                  items={staged()}
                  action={
                    <button class="icon" title="Убрать всё из подготовленного" onClick={() => void op("unstage")}>
                      −
                    </button>
                  }
                >
                  {(c) => (
                    <FileRow change={c}>
                      <button class="icon" title="Убрать из подготовленного" onClick={() => void op("unstage", { paths: [c.path] })}>
                        −
                      </button>
                    </FileRow>
                  )}
                </Group>
              </Show>
              <Group
                title="Изменения"
                items={unstaged()}
                action={
                  <Show when={unstaged().length}>
                    <button class="icon" title="Подготовить все изменения" onClick={() => void op("stage")}>
                      +
                    </button>
                  </Show>
                }
              >
                {(c) => (
                  <FileRow change={c}>
                    <button
                      class="icon"
                      title={c.status === "U" ? "Удалить файл" : "Отменить изменения"}
                      onClick={() => discard(c)}
                    >
                      ↶
                    </button>
                    <button class="icon" title="Подготовить" onClick={() => void op("stage", { paths: [c.path] })}>
                      +
                    </button>
                  </FileRow>
                )}
              </Group>
              <Show when={!changeCount(st())}>
                <div class="git-note">Изменений нет.</div>
              </Show>
            </div>
          </Show>
        )}
      </Show>
    </aside>
  );
}

function Group(props: {
  title: string;
  items: GitChange[];
  action?: JSX.Element;
  children: (c: GitChange) => JSX.Element;
}) {
  const [open, setOpen] = createSignal(true);
  return (
    <Show when={props.items.length}>
      <div class="git-group">
        <div class="git-group-head" onClick={() => setOpen(!open())}>
          <span class="chev" classList={{ open: open() }}>
            ›
          </span>
          <span class="git-group-title">{props.title}</span>
          <span class="grow" />
          <span class="git-actions" onClick={(e) => e.stopPropagation()}>
            {props.action}
          </span>
          <span class="git-count">{props.items.length}</span>
        </div>
        <Show when={open()}>
          <For each={props.items}>{(c) => props.children(c)}</For>
        </Show>
      </div>
    </Show>
  );
}

function FileRow(props: { change: GitChange; children: JSX.Element }) {
  const name = () => props.change.path.split("/").pop() ?? props.change.path;
  const dir = () => props.change.path.split("/").slice(0, -1).join("/");
  const tip = () =>
    props.change.origPath ? `${props.change.origPath} → ${props.change.path}` : props.change.path;
  return (
    <div class="git-file" title={tip()}>
      <span class="git-name" classList={{ deleted: props.change.status === "D" }}>
        {name()}
      </span>
      <span class="git-dir">{dir()}</span>
      <span class="grow" />
      <span class="git-actions">{props.children}</span>
      <span class={`git-letter s-${props.change.status === "!" ? "conflict" : props.change.status}`}>
        {props.change.status}
      </span>
    </div>
  );
}
