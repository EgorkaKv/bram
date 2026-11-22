import { Show } from "solid-js";
import { changeCount, gitPanel, toggleGitPanel, useGitStatus } from "../git.ts";

/**
 * Значок git в строке проекта (рядом с часами истории): число изменений, по клику —
 * панель коммитов. В папке без git-репозитория не показывается.
 */
export function GitButton(props: { projectId: string }) {
  const status = useGitStatus(() => props.projectId);
  const count = () => changeCount(status());
  const open = () => gitPanel() === props.projectId;
  return (
    <Show when={status()?.repo}>
      <button
        class="icon git-btn"
        classList={{ on: open() }}
        title={`Git: ${status()?.branch ?? "detached"} · изменений: ${count()}`}
        aria-pressed={open()}
        onClick={(e) => {
          e.stopPropagation();
          toggleGitPanel(props.projectId);
        }}
      >
        <GitIcon />
        <Show when={count()}>
          <span class="git-badge">{count() > 99 ? "99+" : count()}</span>
        </Show>
      </button>
    </Show>
  );
}

/** Значок «ветвление», как у Source Control в VS Code. */
export function GitIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">
      <circle cx="4.5" cy="3.5" r="1.75" />
      <circle cx="4.5" cy="12.5" r="1.75" />
      <circle cx="11.5" cy="5.5" r="1.75" />
      <path d="M4.5 5.25v5.5M11.5 7.25c0 2.5-2 3-5.5 3.75" stroke-linecap="round" />
    </svg>
  );
}
