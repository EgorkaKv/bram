import { createEffect, createSignal, For, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import { FileView } from "./components/FileView.tsx";
import { Folders } from "./components/Folders.tsx";
import { GitDock } from "./components/GitPanel.tsx";
import { McpDock } from "./components/McpPanel.tsx";
import { NewSessionView } from "./components/NewSessionView.tsx";
import { Pult } from "./components/Pult.tsx";
import { SessionView } from "./components/SessionView.tsx";
import { StatusBar } from "./components/StatusBar.tsx";
import { type FileRef, sameFile } from "./files.ts";
import { hosts } from "./hosts.ts";
import { debounce, live, onLiveEvent } from "./live.ts";
import { narrow } from "./narrow.ts";
import { setupNotifications } from "./notify.ts";
import { loadProjectNames, loadSessionTitles } from "./titles.ts";

/** Что открыто в панели: сессия или (sessionId: null) черновик новой сессии в проекте. */
export interface Selection {
  projectId: string;
  sessionId: string | null;
  /** Черновик в папке без сессий: проекта у демона ещё нет, запуск — по cwd. */
  cwd?: string;
  /** Панель текстового файла (sessionId null, projectId — проект, откуда открыт, или ""). */
  file?: FileRef;
}

/** Открыть сессию: Ctrl/⌘+клик — рядом (до MAX_PANES), иначе в активной панели. */
export type OpenFn = (sel: Selection, e?: MouseEvent | { split?: boolean }) => void;

const MAX_PANES = 3;
const STORAGE_KEY = "bram.panes";

interface Saved {
  panes: Selection[];
  focus: number;
  mode: "pult" | "session";
}

function load(): Saved {
  try {
    const s = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Saved | null;
    // Черновики новых сессий не восстанавливаем.
    const panes = (s?.panes ?? []).filter((p) => p.sessionId || p.file);
    return { panes, focus: Math.min(s?.focus ?? 0, Math.max(0, panes.length - 1)), mode: panes.length ? (s?.mode ?? "pult") : "pult" };
  } catch {
    return { panes: [], focus: 0, mode: "pult" };
  }
}

const same = (a: Selection, b: Selection) =>
  a.file || b.file ? sameFile(a.file, b.file) : a.projectId === b.projectId && a.sessionId === b.sessionId;

/**
 * Два режима одного окна (docs/design/ui.md):
 *  - пульт — когда чат не открыт: «Нужен ты» и колонки проектов с рабочими сессиями;
 *  - сессия — слева папки проектов, справа 1–3 чата, снизу статус-бар. Esc — на пульт.
 */
export function App() {
  const saved = load();
  const [panes, setPanes] = createSignal<Selection[]>(saved.panes);
  const [focus, setFocus] = createSignal(saved.focus);
  const [mode, setMode] = createSignal<"pult" | "session">(saved.mode);

  createEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ panes: panes(), focus: focus(), mode: mode() } satisfies Saved));
  });

  const open: OpenFn = (sel, e) => {
    // На телефоне панель одна: «рядом» некуда.
    const split = !narrow() && (e instanceof MouseEvent ? e.ctrlKey || e.metaKey : !!e?.split);
    const list = panes();
    setMode("session");
    const at = list.findIndex((p) => same(p, sel));
    if (at >= 0) return setFocus(at);
    if (!list.length) {
      setPanes([sel]);
      return setFocus(0);
    }
    if (split && list.length < MAX_PANES) {
      setPanes([...list, sel]);
      return setFocus(list.length);
    }
    const f = Math.min(focus(), list.length - 1);
    setPanes(list.map((p, i) => (i === f ? sel : p)));
  };

  const close = (i: number) => {
    const next = panes().filter((_, j) => j !== i);
    setPanes(next);
    setFocus(Math.min(focus(), Math.max(0, next.length - 1)));
    if (!next.length) setMode("pult");
  };

  /** Новая сессия стартовала из черновика: черновик заменяется сессией. */
  const replace = (i: number, sel: Selection) => setPanes(panes().map((p, j) => (j === i ? sel : p)));

  // Узкий экран — одна панель: оставить ту, что в фокусе.
  createEffect(() => {
    if (narrow() && panes().length > 1) {
      setPanes([panes()[Math.min(focus(), panes().length - 1)]!]);
      setFocus(0);
    }
  });

  // «Назад» браузера (и жест «назад» Android) из сессии ведёт на пульт.
  createEffect(() => {
    const inSession = mode() === "session" && panes().length > 0;
    const marked = (history.state as { bram?: string } | null)?.bram === "session";
    if (inSession && !marked) history.pushState({ bram: "session" }, "");
    else if (!inSession && marked) history.back();
  });
  onMount(() => {
    const onPop = () => {
      if ((history.state as { bram?: string } | null)?.bram !== "session" && mode() === "session") setMode("pult");
    };
    window.addEventListener("popstate", onPop);
    onCleanup(() => window.removeEventListener("popstate", onPop));
  });

  setupNotifications();
  loadProjectNames();
  // Новые проекты и проекты хоста, который только что подключился.
  const reloadNames = debounce(loadProjectNames, 1_000);
  onLiveEvent((e) => {
    if (e.type === "projects-changed" || e.type === "hello") reloadNames();
  });
  createEffect(() => {
    if (hosts().some((h) => h.status === "online")) reloadNames();
  });
  // Заголовки рабочих сессий нужны статус-бару и пульту (LiveSession их не несёт).
  createEffect(() => {
    for (const w of live.working) void loadSessionTitles(w.projectId);
  });

  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && mode() === "session") setMode("pult");
    };
    window.addEventListener("keydown", onKey);
    onCleanup(() => window.removeEventListener("keydown", onKey));
  });

  const openIds = () => panes().flatMap((p) => (p.sessionId ? [p.sessionId] : []));

  return (
    <Show
      when={mode() === "session" && panes().length}
      fallback={
        <>
          <Pult onOpen={open} />
          <GitDock overlay />
          <McpDock overlay />
        </>
      }
    >
      <div class="layout">
        <div class="layout-body">
          <Show when={!narrow()}>
            <Folders openIds={openIds()} onOpen={open} onHome={() => setMode("pult")} />
          </Show>
          <main class="panes">
            <For each={panes()}>
              {(p, i) => (
                <Switch>
                  <Match when={p.file}>
                    {(file) => (
                      <FileView
                        file={file()}
                        focused={panes().length > 1 && focus() === i()}
                        onFocus={() => setFocus(i())}
                        onClose={() => close(i())}
                      />
                    )}
                  </Match>
                  <Match when={true}>
                    <Show
                      when={p.sessionId}
                      fallback={
                        <NewSessionView
                          projectId={p.projectId}
                          cwd={p.cwd}
                          onStarted={(sel) => replace(i(), sel)}
                          onClose={() => close(i())}
                        />
                      }
                    >
                      {(sid) => (
                        <SessionView
                          projectId={p.projectId}
                          sessionId={sid()}
                          focused={panes().length > 1 && focus() === i()}
                          onFocus={() => setFocus(i())}
                          onClose={() => close(i())}
                          onOpen={open}
                        />
                      )}
                    </Show>
                  </Match>
                </Switch>
              )}
            </For>
          </main>
          <GitDock />
          <McpDock />
        </div>
        <Show when={!narrow()}>
          <StatusBar openIds={openIds()} onOpen={open} />
        </Show>
      </div>
    </Show>
  );
}
