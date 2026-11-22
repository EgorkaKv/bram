/**
 * Часы в строке проекта: показать / скрыть историю его сессий (то, что не в рабочем наборе).
 * Заменяет отдельную строку «История», чтобы не загромождать список.
 */
export function HistoryButton(props: { open: boolean; count: number; onToggle: () => void }) {
  return (
    <button
      class="icon history-btn"
      classList={{ on: props.open }}
      title={`История · ${props.count}`}
      aria-pressed={props.open}
      onClick={(e) => {
        e.stopPropagation();
        props.onToggle();
      }}
    >
      <svg
        width="13"
        height="13"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        aria-hidden="true"
      >
        <circle cx="8" cy="8" r="6.25" />
        <path d="M8 4.5V8l2.5 1.5" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </button>
  );
}
