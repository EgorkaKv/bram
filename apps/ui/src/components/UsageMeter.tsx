import type { UsageLimits, UsageWindow } from "@bram/protocol";
import { createMemo, createResource, createSignal, onCleanup, Show } from "solid-js";
import { api, type HostUsage } from "../api.ts";
import { hostName } from "../hosts.ts";
import { debounce, onLiveEvent } from "../live.ts";

/** Фоновое обновление; после хода агента демон обновляет сам и шлёт событие `usage`. */
const POLL_MS = 5 * 60_000;
const WARN_PERCENT = 80;

function untilText(iso: string | undefined, now: number): string | undefined {
  if (!iso) return undefined;
  const ms = Date.parse(iso) - now;
  if (!Number.isFinite(ms)) return undefined;
  if (ms <= 0) return "сейчас";
  const min = Math.ceil(ms / 60_000);
  const d = Math.floor(min / 1440);
  const h = Math.floor((min % 1440) / 60);
  const m = min % 60;
  if (d) return h ? `${d} д ${h} ч` : `${d} д`;
  if (h) return m ? `${h} ч ${m} мин` : `${h} ч`;
  return `${m} мин`;
}

function resetAt(iso: string | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  return date.toLocaleString("ru-RU", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function windowLine(label: string, w: UsageWindow | undefined, now: number): string | undefined {
  if (!w) return undefined;
  const left = untilText(w.resetsAt, now);
  return `${label}: ${Math.round(w.usedPercent)}%${left ? ` · сброс через ${left} (${resetAt(w.resetsAt)})` : ""}`;
}

function details(u: UsageLimits, now: number): string[] {
  if (!u.available) return ["Лимиты подписки недоступны (не вход по подписке Claude?)"];
  return [
    windowLine("5 часов", u.fiveHour, now),
    windowLine("Неделя, все модели", u.weekly, now),
    ...(u.weeklyModels ?? []).map((m) => windowLine(`Неделя, ${m.name}`, m, now)),
  ].filter((x): x is string => !!x);
}

/**
 * Лимиты подписки Claude в статус-баре, как в VS Code: «5ч: 42% · сброс через 1 ч 20 мин».
 * Данные — те же, что у `/usage` в Claude Code (демон спрашивает CLI, модель не вызывается).
 */
export function UsageMeter() {
  const [list, { refetch }] = createResource<HostUsage[], boolean>((_, info) => api.usage(info.refetching === true));
  const [now, setNow] = createSignal(Date.now());

  // `usage` — демон обновил лимиты после хода; `hello` — переподключились к демону.
  const soon = debounce(() => void refetch(false), 300);
  onLiveEvent((e) => {
    if (e.type === "usage" || e.type === "hello") soon();
  });

  /** Показываем локальный хост; если у него нет подписки — первый хост, где есть. */
  const main = createMemo(() => {
    const all = list.latest ?? [];
    return all.find((x) => x.usage.available && x.usage.fiveHour) ?? all[0];
  });

  const tick = setInterval(() => {
    setNow(Date.now());
    // Окно сбросилось — свежие цифры (кэш демона к этому времени устарел или устареет).
    const reset = main()?.usage.fiveHour?.resetsAt;
    if (reset && Date.parse(reset) < Date.now() - 60_000 && !list.loading) void refetch(false);
  }, 30_000);
  const poll = setInterval(() => void refetch(false), POLL_MS);
  onCleanup(() => {
    clearInterval(tick);
    clearInterval(poll);
  });

  const percent = () => main()?.usage.fiveHour?.usedPercent;
  const weekly = () => main()?.usage.weekly?.usedPercent;
  const warn = () => (percent() ?? 0) >= WARN_PERCENT || (weekly() ?? 0) >= WARN_PERCENT;

  const title = () => {
    const all = list.latest ?? [];
    const t = now();
    const lines: string[] = ["Лимиты подписки Claude (как /usage в Claude Code)"];
    for (const { host, usage } of all) {
      lines.push("");
      const plan = usage.subscription ? ` · ${usage.subscription}` : "";
      if (all.length > 1) lines.push(`${host ? hostName(host) : "Этот ПК"}${plan}`);
      else if (plan) lines.push(`Тариф: ${usage.subscription}`);
      lines.push(...details(usage, t));
      if (usage.error) lines.push(`Ошибка обновления: ${usage.error}`);
      if (usage.fetchedAt) lines.push(`Обновлено: ${new Date(usage.fetchedAt).toLocaleTimeString("ru-RU")}`);
    }
    lines.push("", "Клик — обновить");
    return lines.join("\n");
  };

  return (
    <Show when={percent() !== undefined}>
      <button class="usage-meter" classList={{ warn: warn() }} title={title()} onClick={() => void refetch(true)}>
        5ч: {Math.round(percent()!)}%
        <Show when={untilText(main()?.usage.fiveHour?.resetsAt, now())}>
          {(left) => <> · сброс через {left()}</>}
        </Show>
        <Show when={(weekly() ?? 0) >= WARN_PERCENT}>
          {" "}· нед.: {Math.round(weekly()!)}%
        </Show>
      </button>
    </Show>
  );
}
