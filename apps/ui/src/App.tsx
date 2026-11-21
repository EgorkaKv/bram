import { createSignal, Match, Switch } from "solid-js";
import { InboxView } from "./components/InboxView.tsx";
import { NewSessionView } from "./components/NewSessionView.tsx";
import { SessionView } from "./components/SessionView.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { setupNotifications } from "./notify.ts";

export interface Selection {
  projectId: string;
  /** null = черновик новой сессии в проекте. */
  sessionId: string | null;
}

/** Что открыто справа: сессия/черновик или «Входящие». */
export type View = Selection | "inbox";

const STORAGE_KEY = "bram.selection";

function loadView(): View | null {
  try {
    const sel = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as View | null;
    if (sel === "inbox") return sel;
    return sel?.sessionId ? sel : null;
  } catch {
    return null;
  }
}

export function App() {
  const [view, setView] = createSignal<View | null>(loadView());
  /** Выбранная сессия; null, если открыты «Входящие» или ничего. */
  const selection = () => {
    const v = view();
    return v === "inbox" ? null : v;
  };

  const select = (sel: View) => {
    setView(sel);
    if (sel === "inbox" || sel.sessionId) localStorage.setItem(STORAGE_KEY, JSON.stringify(sel));
  };

  setupNotifications();

  return (
    <div class="layout">
      <Sidebar
        selection={selection()}
        inboxOpen={view() === "inbox"}
        onSelect={select}
        onOpenInbox={() => select("inbox")}
      />
      <main class="main">
        <Switch fallback={<div class="empty">Выберите сессию слева или начните новую кнопкой «+» у проекта</div>}>
          <Match when={view() === "inbox"}>
            <InboxView onSelect={select} />
          </Match>
          <Match when={selection()?.sessionId === null ? selection() : undefined} keyed>
            {(sel) => <NewSessionView projectId={sel.projectId} onStarted={select} />}
          </Match>
          <Match when={selection()?.sessionId ? selection() : undefined} keyed>
            {(sel) => <SessionView projectId={sel.projectId} sessionId={sel.sessionId!} onSelect={select} />}
          </Match>
        </Switch>
      </main>
    </div>
  );
}
