import type { LiveSession, SessionUsage } from "@bram/protocol";
import { Show } from "solid-js";
import { now } from "../time.ts";

/**
 * Строка состояния чата (как статус-бар VS Code): заполненность контекста и
 * сколько ещё живёт кеш промпта после последнего ответа агента.
 */
export function UsageLine(props: { usage?: SessionUsage; live?: LiveSession; busy: boolean }) {
  // Размер окна у живой сессии берём у агента (ACP), занято — из лога: он
  // обновляется по ходу работы, а ACP при подключении может прислать used: 0.
  const size = () => props.live?.context?.size || props.usage?.contextWindow;
  const used = () => props.usage?.contextTokens ?? (props.live?.context?.used || undefined);
  const percent = () => {
    const s = size();
    const u = used();
    return s && u !== undefined ? Math.round((u / s) * 100) : undefined;
  };

  /** Сколько мс ещё живёт кеш; не показываем, пока агент работает. */
  const cacheLeft = () => {
    const u = props.usage;
    if (props.busy || !u?.cacheTtlSec || !u.lastResponseAt) return undefined;
    return Date.parse(u.lastResponseAt) + u.cacheTtlSec * 1000 - now();
  };
  const cacheText = () => {
    const left = cacheLeft()!;
    if (left <= 0) return "кеш истёк";
    const min = Math.floor(left / 60_000);
    return min < 1 ? "кеш: ещё <1 мин" : `кеш: ещё ${min} мин`;
  };
  const cacheTitle = () => {
    const u = props.usage!;
    const ttl = u.cacheTtlSec! >= 3600 ? `${u.cacheTtlSec! / 3600} ч` : `${u.cacheTtlSec! / 60} мин`;
    const at = new Date(u.lastResponseAt!).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
    return `Кеш промпта живёт ${ttl} после последнего ответа агента (${at}). После — следующее сообщение перечитает весь контекст.`;
  };

  return (
    <Show when={used() !== undefined || cacheLeft() !== undefined}>
      <div class="usage-line">
        <Show when={used() !== undefined}>
          <span
            classList={{ warn: (percent() ?? 0) >= 80 }}
            title={props.usage?.model ? `Модель: ${props.usage.model}` : undefined}
          >
            контекст {tokens(used()!)}
            <Show when={size()}>
              {" "}
              / {tokens(size()!)} ({percent()}%)
            </Show>
          </span>
        </Show>
        <Show when={cacheLeft() !== undefined}>
          <span classList={{ dim: cacheLeft()! <= 0, warn: cacheLeft()! > 0 && cacheLeft()! < 5 * 60_000 }} title={cacheTitle()}>
            {cacheText()}
          </span>
        </Show>
      </div>
    </Show>
  );
}

/** 850 → «850», 9 700 → «9.7k», 84 000 → «84k», 1 000 000 → «1M». */
function tokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 10_000) return `${trim(n / 1000)}k`;
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  return `${trim(n / 1_000_000)}M`;
}

function trim(x: number): string {
  return x.toFixed(1).replace(/\.0$/, "");
}
