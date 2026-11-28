import { createSignal } from "solid-js";

/**
 * Узкий экран — телефон (docs/design/mobile.md): одна панель, без дерева папок и статус-бара.
 * Граница та же, что у `@media (max-width: 700px)` в styles.css.
 */
const query = window.matchMedia("(max-width: 700px)");
const [narrow, setNarrow] = createSignal(query.matches);
query.addEventListener("change", (e) => setNarrow(e.matches));

export { narrow };
