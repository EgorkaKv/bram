import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

/**
 * Форк сессии Claude Code: SDK `forkSession` (docs/reference/claude-code-and-acp.md,
 * «Форк сессии»). Чисто файловая операция, без процесса CLI: новый `<id>.jsonl` с
 * историей до `upToMessageId` включительно кладётся в ту же папку проекта, в первой же
 * строке — `forkedFrom: { sessionId }`. Источник SDK читает в память целиком.
 */

interface ForkSdk {
  forkSession(
    sessionId: string,
    options?: { upToMessageId?: string; title?: string; dir?: string },
  ): Promise<{ sessionId: string }>;
}

let sdk: Promise<ForkSdk> | undefined;

/** SDK — тот, от которого зависит адаптер ACP (как в usage/usage.ts): та же версия, что у живых сессий. */
function loadSdk(): Promise<ForkSdk> {
  sdk ??= (async () => {
    const adapterPkg = fileURLToPath(import.meta.resolve("@agentclientprotocol/claude-agent-acp/package.json"));
    const path = createRequire(adapterPkg).resolve("@anthropic-ai/claude-agent-sdk");
    return (await import(path)) as ForkSdk;
  })();
  return sdk;
}

/** dir — cwd проекта ровно как в логе: по нему SDK находит папку проекта. */
export async function forkClaudeSession(sessionId: string, upToMessageId: string, dir: string): Promise<string> {
  const { forkSession } = await loadSdk();
  return (await forkSession(sessionId, { upToMessageId, dir })).sessionId;
}
