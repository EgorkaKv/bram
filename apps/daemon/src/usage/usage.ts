import { createRequire } from "node:module";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import type { LiveStatus, ServerEvent, UsageLimits, UsageWindow } from "@bram/protocol";

/**
 * Лимиты подписки Claude — те же данные, что показывает `/usage` в Claude Code.
 *
 * Источник — control-запрос `get_usage` Claude Agent SDK
 * (`query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET`), тот же, что
 * адаптер ACP вызывает на `/usage`. Чтобы не писать `/usage` в сессию пользователя,
 * поднимаем пустой headless `query()` без единого сообщения: модель не вызывается
 * (total_cost_usd = 0), лог сессии не пишется (persistSession: false), настройки и
 * хуки пользователя не грузятся (settingSources: []). Работает под подпиской того,
 * кто залогинен в Claude Code на этом хосте. Холодный старт CLI ~1,5–2 с.
 *
 * API помечено экспериментальным: при смене формы ответа получаем `error`, а не падение.
 */

/** Не чаще раза в минуту по запросу UI; по явной просьбе (клик) — не чаще FORCE_GAP_MS. */
const CACHE_MS = 60_000;
const FORCE_GAP_MS = 10_000;
/** После хода агента: подождать, пока сервер учтёт ход, и не дёргать чаще этого. */
const AFTER_TURN_DELAY_MS = 5_000;
const AFTER_TURN_MIN_GAP_MS = 15_000;
const FETCH_TIMEOUT_MS = 30_000;

interface RawWindow {
  utilization: number | null;
  resets_at: string | null;
}

/** Нужная нам часть SDKControlGetUsageResponse (SDK 0.3.x). */
interface RawUsage {
  subscription_type: string | null;
  rate_limits_available: boolean;
  rate_limits: {
    five_hour?: RawWindow | null;
    seven_day?: RawWindow | null;
    seven_day_opus?: RawWindow | null;
    seven_day_sonnet?: RawWindow | null;
    model_scoped?: (RawWindow & { display_name: string })[];
  } | null;
}

interface SdkQuery {
  usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET(opts?: { skipBehaviors?: boolean }): Promise<unknown>;
  close(): void;
}

interface Sdk {
  query(args: { prompt: AsyncIterable<never>; options: Record<string, unknown> }): SdkQuery;
}

let sdk: Promise<Sdk> | undefined;

/**
 * SDK берём тот, от которого зависит адаптер ACP: та же версия и тот же CLI, что у
 * живых сессий, и не нужно держать вторую копию зависимости в синхроне.
 */
function loadSdk(): Promise<Sdk> {
  sdk ??= (async () => {
    const adapterPkg = fileURLToPath(import.meta.resolve("@agentclientprotocol/claude-agent-acp/package.json"));
    const path = createRequire(adapterPkg).resolve("@anthropic-ai/claude-agent-sdk");
    return (await import(path)) as Sdk;
  })();
  return sdk;
}

async function fetchRaw(): Promise<RawUsage> {
  const { query } = await loadSdk();
  let release!: () => void;
  const hold = new Promise<IteratorResult<never>>((r) => (release = () => r({ done: true, value: undefined })));
  // Поток ввода, который ничего не присылает: CLI ждёт сообщений, а мы только
  // задаём control-запрос и закрываем.
  const noInput: AsyncIterable<never> = { [Symbol.asyncIterator]: () => ({ next: () => hold }) };
  const q = query({
    prompt: noInput,
    options: {
      cwd: homedir(),
      persistSession: false,
      settingSources: [],
      ...(process.env.CLAUDE_CODE_EXECUTABLE ? { pathToClaudeCodeExecutable: process.env.CLAUDE_CODE_EXECUTABLE } : {}),
    },
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const res = await Promise.race([
      q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Claude Code не ответил на запрос /usage")), FETCH_TIMEOUT_MS);
      }),
    ]);
    if (!res || typeof res !== "object" || typeof (res as RawUsage).rate_limits_available !== "boolean") {
      throw new Error("Неизвестный формат ответа /usage (SDK изменился?)");
    }
    return res as RawUsage;
  } finally {
    clearTimeout(timer);
    release();
    q.close();
  }
}

function window(raw: RawWindow | null | undefined): UsageWindow | undefined {
  if (!raw || typeof raw.utilization !== "number") return undefined;
  return { usedPercent: raw.utilization, resetsAt: raw.resets_at ?? undefined };
}

export function normalizeUsage(raw: RawUsage, fetchedAt: Date): UsageLimits {
  const limits = raw.rate_limits;
  const base = { subscription: raw.subscription_type ?? undefined, fetchedAt: fetchedAt.toISOString() };
  if (!raw.rate_limits_available || !limits) return { available: false, ...base };
  const models = limits.model_scoped
    ? limits.model_scoped.map((m) => ({ name: m.display_name, w: window(m) }))
    : [
        { name: "Opus", w: window(limits.seven_day_opus) },
        { name: "Sonnet", w: window(limits.seven_day_sonnet) },
      ];
  const weeklyModels = models.flatMap((m) => (m.w ? [{ name: m.name, ...m.w }] : []));
  return {
    available: true,
    ...base,
    fiveHour: window(limits.five_hour),
    weekly: window(limits.seven_day),
    weeklyModels: weeklyModels.length ? weeklyModels : undefined,
  };
}

export class UsageMonitor {
  private last: UsageLimits = { available: false };
  private lastFetch = 0;
  private inflight?: Promise<UsageLimits>;
  private afterTurn?: ReturnType<typeof setTimeout>;
  private statuses = new Map<string, LiveStatus>();

  constructor(private publish: (event: ServerEvent) => void) {}

  /** Кэш не старше минуты (fresh — не старше 10 с), иначе свежий запрос. */
  get(fresh = false): Promise<UsageLimits> {
    const maxAge = fresh ? FORCE_GAP_MS : CACHE_MS;
    if (this.lastFetch && Date.now() - this.lastFetch < maxAge) return Promise.resolve(this.last);
    return this.refresh();
  }

  /** События живых сессий: ход завершился (running → idle/error) — обновить лимиты. */
  onEvent(event: ServerEvent): void {
    if (event.type === "live-removed") {
      this.statuses.delete(event.sessionId);
      return;
    }
    if (event.type !== "live-changed" || event.session.agent !== "claude-code") return;
    const { sessionId, status } = event.session;
    const prev = this.statuses.get(sessionId);
    this.statuses.set(sessionId, status);
    if (prev === "running" && (status === "idle" || status === "error")) this.scheduleAfterTurn();
  }

  dispose(): void {
    clearTimeout(this.afterTurn);
  }

  private scheduleAfterTurn(): void {
    clearTimeout(this.afterTurn);
    const at = Math.max(Date.now() + AFTER_TURN_DELAY_MS, this.lastFetch + AFTER_TURN_MIN_GAP_MS);
    this.afterTurn = setTimeout(() => void this.refresh(), at - Date.now());
  }

  private refresh(): Promise<UsageLimits> {
    this.inflight ??= fetchRaw()
      .then((raw) => normalizeUsage(raw, new Date()))
      .catch((err: unknown): UsageLimits => {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`usage: ${message}`);
        return { ...this.last, error: message };
      })
      .then((next) => {
        this.lastFetch = Date.now();
        const changed = JSON.stringify(withoutTime(next)) !== JSON.stringify(withoutTime(this.last));
        this.last = next;
        if (changed) this.publish({ type: "usage", usage: next });
        return next;
      })
      .finally(() => {
        this.inflight = undefined;
      });
    return this.inflight;
  }
}

function withoutTime(u: UsageLimits): UsageLimits {
  return { ...u, fetchedAt: undefined };
}
