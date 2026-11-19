import { createSignal, Match, Switch } from "solid-js";
import { NewSessionView } from "./components/NewSessionView.tsx";
import { SessionView } from "./components/SessionView.tsx";
import { Sidebar } from "./components/Sidebar.tsx";

export interface Selection {
  projectId: string;
  /** null = черновик новой сессии в проекте. */
  sessionId: string | null;
}

const STORAGE_KEY = "bram.selection";

function loadSelection(): Selection | null {
  try {
    const sel = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Selection | null;
    return sel?.sessionId ? sel : null;
  } catch {
    return null;
  }
}

export function App() {
  const [selection, setSelection] = createSignal<Selection | null>(loadSelection());

  const select = (sel: Selection) => {
    setSelection(sel);
    if (sel.sessionId) localStorage.setItem(STORAGE_KEY, JSON.stringify(sel));
  };

  return (
    <div class="layout">
      <Sidebar selection={selection()} onSelect={select} />
      <main class="main">
        <Switch fallback={<div class="empty">Выберите сессию слева или начните новую кнопкой «+» у проекта</div>}>
          <Match when={selection()?.sessionId === null ? selection() : undefined} keyed>
            {(sel) => <NewSessionView projectId={sel.projectId} onStarted={select} />}
          </Match>
          <Match when={selection()?.sessionId ? selection() : undefined} keyed>
            {(sel) => <SessionView projectId={sel.projectId} sessionId={sel.sessionId!} />}
          </Match>
        </Switch>
      </main>
    </div>
  );
}
