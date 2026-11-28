import type { McpProjectStatus } from "@bram/protocol";
import { createSignal } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { api } from "./api.ts";

/**
 * MCP-серверы проектов: панель «MCP» (одна на окно, как панель git) и серверы
 * `.mcp.json`, ждущие одобрения (для предупреждений в сессии и черновике).
 *
 * Полный статус дорогой (демон поднимает Claude Code на несколько секунд), поэтому
 * его читаем при открытии панели и по кнопке «Обновить». Список ждущих одобрения —
 * дешёвый (демон читает файлы), его перечитываем свободно.
 */
const [mcpState, setMcpState] = createStore<Record<string, McpProjectStatus | undefined>>({});
export { mcpState };

const [awaiting, setAwaiting] = createStore<Record<string, string[] | undefined>>({});
export { awaiting };

/** Какой проект открыт в панели MCP. */
const [mcpPanel, setMcpPanel] = createSignal<string | null>(null);
export { mcpPanel };
export const openMcpPanel = (projectId: string) => setMcpPanel(projectId);
export const toggleMcpPanel = (projectId: string) => setMcpPanel(mcpPanel() === projectId ? null : projectId);
export const closeMcpPanel = () => setMcpPanel(null);

/** Ответ демона после операции или опроса: статус и заодно список ждущих одобрения. */
export function setMcpStatus(projectId: string, status: McpProjectStatus): void {
  setMcpState(projectId, reconcile(status));
  setAwaiting(
    projectId,
    reconcile(status.servers.filter((s) => s.state === "awaiting-approval").map((s) => s.name)),
  );
}

export async function refreshAwaiting(projectId: string): Promise<void> {
  try {
    setAwaiting(projectId, reconcile(await api.mcpAwaiting(projectId)));
  } catch {
    // Проект недоступен (хост офлайн): предупреждение просто не покажем.
  }
}
