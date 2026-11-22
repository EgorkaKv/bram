/** Значок папки в строке проекта: показать / скрыть «Файлы» проекта (настройки, документы, дерево). */
export function FilesButton(props: { open: boolean; onToggle: () => void }) {
  return (
    <button
      class="icon history-btn"
      classList={{ on: props.open }}
      title="Файлы проекта"
      aria-pressed={props.open}
      onClick={(e) => {
        e.stopPropagation();
        props.onToggle();
      }}
    >
      <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
        <path d="M4 1.75h5.25L12.25 4.75v9.5H4z" stroke-linejoin="round" />
        <path d="M9 1.75V5h3.25M6 8h4M6 10.75h4" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </button>
  );
}
