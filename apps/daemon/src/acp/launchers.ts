import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentKind } from "@bram/protocol";

/**
 * Как запустить ACP-агента. Новый агент (Codex, Gemini CLI) = новый лаунчер:
 * Gemini CLI говорит на ACP сам, для Codex есть адаптер codex-acp.
 */
export interface AgentLauncher {
  agent: AgentKind;
  command(): string[];
  env?: Record<string, string>;
}

/** Переопределение команды через переменную окружения: "путь аргумент ...". */
function fromEnv(name: string): string[] | null {
  const raw = process.env[name]?.trim();
  return raw ? raw.split(/\s+/) : null;
}

export const claudeCodeLauncher: AgentLauncher = {
  agent: "claude-code",
  command() {
    const override = fromEnv("BRAM_CLAUDE_ACP");
    if (override) return override;
    // Адаптер ставится зависимостью демона и запускается тем же рантаймом (Bun).
    // TODO: для собранного бинарника демона брать standalone-сборку адаптера.
    const pkg = fileURLToPath(import.meta.resolve("@agentclientprotocol/claude-agent-acp/package.json"));
    return [process.execPath, join(dirname(pkg), "dist", "index.js")];
  },
};

export const launchers: AgentLauncher[] = [claudeCodeLauncher];
