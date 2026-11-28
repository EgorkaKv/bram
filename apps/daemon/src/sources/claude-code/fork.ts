import { loadClaudeSdk } from "./sdk.ts";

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

/** dir — cwd проекта ровно как в логе: по нему SDK находит папку проекта. */
export async function forkClaudeSession(sessionId: string, upToMessageId: string, dir: string): Promise<string> {
  const { forkSession } = await loadClaudeSdk<ForkSdk>();
  return (await forkSession(sessionId, { upToMessageId, dir })).sessionId;
}
