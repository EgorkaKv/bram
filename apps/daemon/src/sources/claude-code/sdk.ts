import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

let sdk: Promise<unknown> | undefined;

/**
 * Claude Agent SDK — тот, от которого зависит адаптер ACP: та же версия и тот же CLI,
 * что у живых сессий, и не нужно держать вторую копию зависимости в синхроне.
 * T — нужная вызывающему часть API SDK (типы SDK мы не импортируем).
 */
export function loadClaudeSdk<T>(): Promise<T> {
  sdk ??= (async () => {
    const adapterPkg = fileURLToPath(import.meta.resolve("@agentclientprotocol/claude-agent-acp/package.json"));
    const path = createRequire(adapterPkg).resolve("@anthropic-ai/claude-agent-sdk");
    return import(path);
  })();
  return sdk as Promise<T>;
}

/** Путь к CLI, если его переопределили (как у адаптера): иначе SDK берёт свой claude.exe. */
export function executableOption(): Record<string, string> {
  return process.env.CLAUDE_CODE_EXECUTABLE ? { pathToClaudeCodeExecutable: process.env.CLAUDE_CODE_EXECUTABLE } : {};
}
