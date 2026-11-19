import type { SessionItem } from "@bram/protocol";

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

  get title(): string | undefined {
    return this.customTitle ?? this.aiTitle;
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
        }
        return;
    }
  }

  private onUser(entry: Record<string, unknown>): void {
    if (entry.isSidechain || entry.isMeta) return;
    const ts = str(entry.timestamp);
    const content = (entry.message as { content?: unknown } | undefined)?.content;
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

  private onAssistant(entry: Record<string, unknown>): void {
    if (entry.isSidechain) return;
    const ts = str(entry.timestamp);
    const content = (entry.message as { content?: unknown } | undefined)?.content;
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
