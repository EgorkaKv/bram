import type { AgentKind, ProjectSummary, ServerEvent } from "@bram/protocol";
import type { AgentSource } from "./types.ts";

/** Объединяет все источники в одно дерево проектов. */
export class SourceRegistry {
  constructor(private readonly sources: AgentSource[]) {}

  async listProjects(): Promise<ProjectSummary[]> {
    const all = (await Promise.all(this.sources.map((s) => s.listProjects()))).flat();
    return all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async listSessions(projectId: string) {
    for (const source of this.sources) {
      const sessions = await source.listSessions(projectId);
      if (sessions) return sessions;
    }
    return null;
  }

  async readSession(projectId: string, sessionId: string, opts: { limit: number }) {
    for (const source of this.sources) {
      const detail = await source.readSession(projectId, sessionId, opts);
      if (detail) return detail;
    }
    return null;
  }

  async listAgents(projectId: string, sessionId: string) {
    for (const source of this.sources) {
      const agents = await source.listAgents?.(projectId, sessionId);
      if (agents) return agents;
    }
    return null;
  }

  async readAgent(projectId: string, sessionId: string, agentId: string, opts: { limit: number }) {
    for (const source of this.sources) {
      const detail = await source.readAgent?.(projectId, sessionId, agentId, opts);
      if (detail) return detail;
    }
    return null;
  }

  async fork(projectId: string, sessionId: string, upToMessageId: string): Promise<string | null> {
    for (const source of this.sources) {
      const id = await source.fork?.(projectId, sessionId, upToMessageId);
      if (id) return id;
    }
    return null;
  }

  source(agent: AgentKind): AgentSource | undefined {
    return this.sources.find((s) => s.agent === agent);
  }

  /** Источник и реальный cwd проекта. */
  async locateProject(projectId: string): Promise<{ source: AgentSource; cwd: string } | null> {
    for (const source of this.sources) {
      const cwd = await source.resolveCwd(projectId);
      if (cwd) return { source, cwd };
    }
    return null;
  }

  watch(emit: (event: ServerEvent) => void): () => void {
    const stops = this.sources.map((s) => s.watch(emit));
    return () => stops.forEach((stop) => stop());
  }
}
