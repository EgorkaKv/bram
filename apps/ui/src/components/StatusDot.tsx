import { STATE_TITLE, type UiState } from "../state.ts";

/**
 * Метка состояния сессии (словарь — в state.ts). «Мой ход» — пустое место
 * той же ширины: строки остаются выровненными.
 */
export function StatusDot(props: { state: UiState; size?: "sm" }) {
  return <span class={`dot ${props.state}`} classList={{ sm: props.size === "sm" }} title={STATE_TITLE[props.state]} />;
}
