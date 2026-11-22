import { live } from "../live.ts";
import { STATE_TITLE, type UiState } from "../state.ts";

/**
 * Метка состояния сессии (словарь — в state.ts). «Мой ход» — пустое место
 * той же ширины: строки остаются выровненными. С sessionId у работающей сессии
 * подсказка — подпись хода, как у спиннера Claude Code («Cogitating…»).
 */
export function StatusDot(props: { state: UiState; size?: "sm"; sessionId?: string }) {
  const title = () =>
    (props.state === "running" && props.sessionId && live.sessions[props.sessionId]?.activity) ||
    STATE_TITLE[props.state];
  return <span class={`dot ${props.state}`} classList={{ sm: props.size === "sm" }} title={title()} />;
}
