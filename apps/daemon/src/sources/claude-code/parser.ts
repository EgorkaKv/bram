import type { SessionItem, SessionUsage } from "@bram/protocol";

type ToolItem = Extract<SessionItem, { kind: "tool" }>;

const MAX_INPUT = 4_000;
const MAX_OUTPUT = 8_000;
const MAX_SUMMARY = 200;

/**
 * Инкрементальный парсер JSONL-лога сессии Claude Code.
 * Строки скармливаются по мере дописывания файла; состояние копится.
 * Формат лога не документирован официально: всё неизвестное молча пропускаем.
 */
export class ClaudeSessionParser {
  readonly items: SessionItem[] = [];
  aiTitle?: string;
  customTitle?: string;
  lastPrompt?: string;
  firstPrompt?: string;

  private readonly tools = new Map<string, ToolItem>();
  private seq = 0;
  /** Последний ответ основной цепочки: заполненность контекста. */
  private lastUsage?: { tokens: number; at?: string; model?: string };
  /** TTL кеша по последней записи в кеш (ephemeral_1h / ephemeral_5m). */
  private cacheTtlSec?: number;
  /** Окно контекста по выводу `/context`, по моделям. */
  private readonly reportedWindows = new Map<string, number>();

  get title(): string | undefined {
    return this.customTitle ?? this.aiTitle;
  }

  get usage(): SessionUsage | undefined {
    const u = this.lastUsage;
    if (!u) return undefined;
    return {
      contextTokens: u.tokens,
      contextWindow: (u.model && this.reportedWindows.get(u.model)) || defaultContextWindow(u.model),
      model: u.model,
      lastResponseAt: u.at,
      cacheTtlSec: this.cacheTtlSec,
    };
  }

  feed(line: string): void {
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line);
    } catch {
      return;
    }
    switch (entry.type) {
      case "ai-title":
        this.aiTitle = str(entry.aiTitle) ?? this.aiTitle;
        return;
      case "custom-title":
        this.customTitle = str(entry.customTitle) ?? this.customTitle;
        return;
      case "last-prompt":
        this.lastPrompt = str(entry.lastPrompt) ?? this.lastPrompt;
        return;
      case "user":
        return this.onUser(entry);
      case "assistant":
        return this.onAssistant(entry);
      case "system":
        if (entry.subtype === "compact_boundary") {
          this.push({ kind: "system", id: this.id(entry), ts: str(entry.timestamp), text: "Контекст сжат" });
        } else if (entry.subtype === "local_command" && !entry.isSidechain) {
          this.onLocalCommand(entry, str(entry.content) ?? "");
        }
        return;
    }
  }

  /**
   * Локальные слэш-команды (`/context`, `/model`, `/compact`…): Claude Code пишет
   * в лог вызов в `<command-name>` и вывод в `<local-command-stdout|stderr>` —
   * отдельной записью `system/local_command` (или, в старых версиях, `user`).
   * Возвращает false, если в тексте нет таких маркеров.
   */
  private onLocalCommand(entry: Record<string, unknown>, raw: string): boolean {
    const ts = str(entry.timestamp);
    const name = tagText(raw, "command-name")?.trim();
    if (name) {
      const args = tagText(raw, "command-args")?.trim();
      this.push({ kind: "user", id: this.id(entry), ts, text: args ? `${name} ${args}` : name });
      return true;
    }
    const stdout = tagText(raw, "local-command-stdout");
    const stderr = tagText(raw, "local-command-stderr");
    if (stdout === undefined && stderr === undefined) return false;
    const out = stripAnsi([stdout, stderr].filter(Boolean).join("\n")).trim();
    this.noteContextReport(out);
    if (out) {
      // Многострочный вывод (таблица /context) — markdown как ответ агента,
      // короткий («Compaction canceled.») — служебной строкой.
      this.push({ kind: out.includes("\n") ? "assistant" : "system", id: this.id(entry), ts, text: out });
    }
    return true;
  }

  private onUser(entry: Record<string, unknown>): void {
    if (entry.isSidechain || entry.isMeta) return;
    const ts = str(entry.timestamp);
    const content = (entry.message as { content?: unknown } | undefined)?.content;
    if (typeof content === "string" && this.onLocalCommand(entry, content)) return;
    const texts: string[] = [];

    if (typeof content === "string") {
      texts.push(content);
    } else if (Array.isArray(content)) {
      for (const block of content as Record<string, unknown>[]) {
        if (block.type === "text") texts.push(str(block.text) ?? "");
        else if (block.type === "image") texts.push("[изображение]");
        else if (block.type === "tool_result") this.onToolResult(block);
      }
    }

    const text = cleanUserText(texts.join("\n"));
    if (!text) return;
    if (entry.isCompactSummary) {
      this.push({ kind: "system", id: this.id(entry), ts, text: "Сводка контекста после сжатия" });
      return;
    }
    this.firstPrompt ??= text;
    this.push({ kind: "user", id: this.id(entry), ts, text });
  }

  /** Вывод `/context`: «**Model:** claude-opus-5-5 … **Tokens:** 29.7k / 1m (3%)». */
  private noteContextReport(out: string): void {
    const model = /\**Model:\**\s*(\S+)/.exec(out)?.[1];
    const m = /\**Tokens:\**\s*[\d.]+[km]?\s*\/\s*([\d.]+)\s*([km]?)\b/i.exec(out);
    if (!model || !m) return;
    const unit = m[2]!.toLowerCase();
    const size = Math.round(Number(m[1]) * (unit === "m" ? 1e6 : unit === "k" ? 1e3 : 1));
    if (size > 0) this.reportedWindows.set(model, size);
  }

  /**
   * usage ответа API: контекст = input + cache_read + cache_creation. TTL кеша —
   * по cache_creation.ephemeral_1h/5m_input_tokens последней записи в кеш: ответ
   * целиком из кеша обнуляет обе цифры, но TTL уже записанного кеша не меняет.
   */
  private onUsage(message: Record<string, unknown>, ts: string | undefined): void {
    const model = str(message.model);
    const u = message.usage as Record<string, unknown> | undefined;
    if (!u || model === "<synthetic>") return;
    const tokens = num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens);
    if (tokens > 0) this.lastUsage = { tokens, at: ts, model };
    const cc = u.cache_creation as Record<string, unknown> | undefined;
    if (num(cc?.ephemeral_1h_input_tokens) > 0) this.cacheTtlSec = 3600;
    else if (num(cc?.ephemeral_5m_input_tokens) > 0) this.cacheTtlSec = 300;
  }

  private onAssistant(entry: Record<string, unknown>): void {
    if (entry.isSidechain) return;
    const ts = str(entry.timestamp);
    const message = entry.message as Record<string, unknown> | undefined;
    if (message) this.onUsage(message, ts);
    const content = message?.content;
    if (!Array.isArray(content)) return;

    for (const block of content as Record<string, unknown>[]) {
      if (block.type === "text") {
        const text = (str(block.text) ?? "").trim();
        if (text) this.push({ kind: "assistant", id: this.id(entry), ts, text });
      } else if (block.type === "tool_use") {
        const input = (block.input ?? {}) as Record<string, unknown>;
        const item: ToolItem = {
          kind: "tool",
          id: str(block.id) ?? this.id(entry),
          ts,
          name: str(block.name) ?? "tool",
          summary: summarizeInput(input),
          input: truncate(JSON.stringify(input, null, 2), MAX_INPUT),
        };
        this.tools.set(item.id, item);
        this.push(item);
      }
    }
  }

  private onToolResult(block: Record<string, unknown>): void {
    const tool = this.tools.get(str(block.tool_use_id) ?? "");
    if (!tool) return;
    tool.output = truncate(resultText(block.content), MAX_OUTPUT);
    if (block.is_error) tool.isError = true;
    // Результат пришёл: ссылка на вызов больше не нужна.
    this.tools.delete(tool.id);
  }

  private push(item: SessionItem): void {
    this.items.push(item);
  }

  private id(entry: Record<string, unknown>): string {
    return `${str(entry.uuid) ?? "x"}:${this.seq++}`;
  }
}

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/**
 * Окно контекста, если `/context` в сессии не вызывали. В Claude Code у Opus и
 * Sonnet 5.x — 1M (проверено по выводу `/context` для claude-opus-5-5; это же
 * значение по умолчанию у ACP-адаптера). Для остальных моделей не угадываем.
 */
function defaultContextWindow(model: string | undefined): number | undefined {
  return model && /^claude-(opus|sonnet)-([5-9]|\d{2})/.test(model) ? 1_000_000 : undefined;
}

function tagText(text: string, tag: string): string | undefined {
  const open = `<${tag}>`;
  const start = text.indexOf(open);
  if (start === -1) return undefined;
  const end = text.indexOf(`</${tag}>`, start + open.length);
  return end === -1 ? undefined : text.slice(start + open.length, end);
}

function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex -- ESC-последовательности цветов в выводе CLI
  return s.replace(/\x1b\[[0-9;]*m/g, "");
}

function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}\n… [обрезано, ${s.length - max} символов]` : s;
}

/** Убирает служебные вставки, которые агент добавляет в пользовательские сообщения. */
export function cleanUserText(text: string): string {
  return text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
    .replace(/<ide_[a-z_]+>[\s\S]*?<\/ide_[a-z_]+>/g, "")
    .trim();
}

function summarizeInput(input: Record<string, unknown>): string {
  const pick =
    str(input.description) ??
    str(input.command) ??
    str(input.file_path) ??
    str(input.path) ??
    str(input.pattern) ??
    str(input.url) ??
    str(input.query) ??
    str(input.prompt) ??
    "";
  const oneLine = pick.replace(/\s+/g, " ").trim();
  return oneLine.length > MAX_SUMMARY ? `${oneLine.slice(0, MAX_SUMMARY)}…` : oneLine;
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return (content as Record<string, unknown>[])
      .map((b) => (b.type === "text" ? (str(b.text) ?? "") : b.type === "image" ? "[изображение]" : ""))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}
