import type {
  AgentTask,
  AgentTaskDetail,
  ChildSession,
  DirListing,
  FileContent,
  FilesExistResponse,
  FileWriteRequest,
  FileWriteResponse,
  FolderInfo,
  ForkRequest,
  ForkResponse,
  GitStatus,
  HandoffLink,
  HandoffRequest,
  HandoffResponse,
  HostInfo,
  InboxItem,
  LiveState,
  McpAwaitingResponse,
  McpProjectStatus,
  ProjectSummary,
  PromptImage,
  PromptRequest,
  PromptResponse,
  QueueRemoveResponse,
  SessionDetail,
  SessionSummary,
  StartSessionRequest,
  StartSessionResponse,
  UsageLimits,
  WorkingEntry,
} from "@bram/protocol";
import { hostName, hostOfId, hostPrefix, hosts, splitProject, tagged, tagProject } from "./hosts.ts";

/** Пусто = тот же origin (dev-прокси Vite или UI, отданный самим демоном). */
const BASE = import.meta.env.VITE_DAEMON_URL ?? "";

/** hostId null — локальный демон, иначе удалённый через прокси демона ПК. */
type Host = string | null;

async function request<T>(host: Host, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${hostPrefix(host)}${path}`, init);
  if (!res.ok) {
    const body = await res.text();
    let message = body;
    try {
      message = (JSON.parse(body) as { error?: string }).error ?? body;
    } catch {
      // не JSON
    }
    throw new Error(message || `${res.status}`);
  }
  return res.json() as Promise<T>;
}

function post<T>(host: Host, path: string, body: unknown = {}): Promise<T> {
  return request<T>(host, path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const enc = encodeURIComponent;

/** Хосты, с которыми сейчас можно работать: локальный + удалённые online. */
function reachable(): Host[] {
  return [null, ...hosts().flatMap((h) => (h.status === "online" && h.hostId ? [h.hostId] : []))];
}

/** Запрос ко всем доступным хостам; недоступные молча пропускаются (кроме локального). */
async function fromAll<T>(load: (host: Host) => Promise<T[]>): Promise<T[]> {
  const results = await Promise.allSettled(reachable().map(load));
  if (results[0]?.status === "rejected") throw results[0].reason;
  return results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
}

const label = (host: Host, name: string) => (host ? `${name} · ${hostName(host)}` : name);

const tagSession = (host: Host, s: SessionSummary) => tagged(host, s, s.id);

export const api = {
  /** Проекты всех доступных хостов; у удалённых в имени — хост («flowr_app · VM»). */
  projects: () =>
    fromAll(async (host) =>
      (await request<ProjectSummary[]>(host, "/api/projects")).map((p) => ({
        ...p,
        id: tagProject(host, p.id),
        name: label(host, p.name),
      })),
    ),
  /** Git-папки без сессий на всех доступных хостах: чтобы начать первую. */
  folders: () =>
    fromAll(async (host) =>
      (await request<FolderInfo[]>(host, "/api/folders")).map((f) => ({
        ...f,
        projectId: tagProject(host, f.projectId),
        name: label(host, f.name),
      })),
    ),
  /** Проверить и запомнить папку по абсолютному пути на хосте; ошибка — если папки нет. */
  addFolder: async (host: Host, path: string) => {
    const f = await post<FolderInfo>(host, "/api/folders/add", { path });
    return { ...f, projectId: tagProject(host, f.projectId), name: label(host, f.name) };
  },
  sessions: async (projectId: string) => {
    const { hostId, id } = splitProject(projectId);
    const list = await request<SessionSummary[]>(hostId, `/api/projects/${enc(id)}/sessions`);
    return list.map((s) => tagSession(hostId, s));
  },
  /** null, если лога ещё нет (сессия только что создана). */
  session: async (projectId: string, sessionId: string, limit = 500) => {
    const { hostId, id } = splitProject(projectId);
    try {
      const detail = await request<SessionDetail>(
        hostId,
        `/api/projects/${enc(id)}/sessions/${enc(sessionId)}?limit=${limit}`,
      );
      return { ...detail, summary: tagSession(hostId, detail.summary) };
    } catch (err) {
      if (err instanceof Error && /не найдена/.test(err.message)) return null;
      throw err;
    }
  },

  /** Субагенты и фоновые задачи сессии (карта агентов). */
  agents: (projectId: string, sessionId: string) => {
    const { hostId, id } = splitProject(projectId);
    return request<AgentTask[]>(hostId, `/api/projects/${enc(id)}/sessions/${enc(sessionId)}/agents`);
  },
  /** Лента субагента или вывод фоновой задачи. */
  agent: (projectId: string, sessionId: string, agentId: string, limit = 500) => {
    const { hostId, id } = splitProject(projectId);
    return request<AgentTaskDetail>(
      hostId,
      `/api/projects/${enc(id)}/sessions/${enc(sessionId)}/agents/${enc(agentId)}?limit=${limit}`,
    );
  },

  children: async (sessionId: string) => {
    const host = hostOfId(sessionId);
    const list = await request<ChildSession[]>(host, `/api/sessions/${enc(sessionId)}/children`);
    return list.map((c) => tagged(host, c, c.sessionId));
  },
  /** 409, если сессия сейчас подключена. */
  makeConductor: (sessionId: string) => post(hostOfId(sessionId), `/api/sessions/${enc(sessionId)}/conductor`),

  live: async (host: Host): Promise<LiveState> => {
    const state = await request<LiveState>(host, "/api/live");
    return {
      sessions: state.sessions.map((s) => tagged(host, s, s.sessionId)),
      permissions: state.permissions.map((p) => tagged(host, p, p.id, p.sessionId)),
    };
  },
  /** Хост — по projectId; для новой папки (cwd) — явно. */
  startSession: async (req: StartSessionRequest, host: Host = null) => {
    let body = req;
    if (req.projectId) {
      const p = splitProject(req.projectId);
      host = p.hostId;
      body = { ...req, projectId: p.id };
    }
    const res = await post<StartSessionResponse>(host, "/api/sessions", body);
    return tagged(host, res, res.sessionId);
  },
  prompt: (projectId: string, sessionId: string, text: string, images?: PromptImage[]) => {
    const { hostId, id } = splitProject(projectId);
    const body: PromptRequest = { text, images: images?.length ? images : undefined };
    return post<PromptResponse>(hostId, `/api/projects/${enc(id)}/sessions/${enc(sessionId)}/prompt`, body);
  },
  /** Форк сессии до точки SessionItem.forkAt; форк — в том же проекте (и на том же хосте). */
  fork: async (projectId: string, sessionId: string, upToMessageId: string) => {
    const { hostId, id } = splitProject(projectId);
    const body: ForkRequest = { upToMessageId };
    const res = await post<ForkResponse>(hostId, `/api/projects/${enc(id)}/sessions/${enc(sessionId)}/fork`, body);
    return tagged(hostId, res, res.sessionId);
  },
  /** Убрать сообщение из очереди сессии; ответ — само сообщение (текст и картинки). */
  unqueue: (sessionId: string, itemId: string) =>
    post<QueueRemoveResponse>(hostOfId(sessionId), `/api/sessions/${enc(sessionId)}/queue/${enc(itemId)}/remove`),
  /** Перезапустить сессию (close + resume): агент перечитает MCP и настройки. 409, если работает. */
  restartSession: (sessionId: string) => post(hostOfId(sessionId), `/api/sessions/${enc(sessionId)}/restart`),
  cancel: (sessionId: string) => post(hostOfId(sessionId), `/api/sessions/${enc(sessionId)}/cancel`),
  /** Выгрузить подключённую сессию из памяти; 409, если она работает. */
  closeSession: (sessionId: string) => post(hostOfId(sessionId), `/api/sessions/${enc(sessionId)}/close`),
  setConfig: (sessionId: string, configId: string, value: string) =>
    post(hostOfId(sessionId), `/api/sessions/${enc(sessionId)}/config`, { configId, value }),
  inbox: async (host: Host) =>
    (await request<InboxItem[]>(host, "/api/inbox")).map((i) => tagged(host, i, i.id, i.sessionId)),
  /** {id} — одна запись, {sessionId} — все по сессии, {} — всё (на всех хостах). */
  dismissInbox: async (target: { id?: string; sessionId?: string } = {}) => {
    const key = target.id ?? target.sessionId;
    if (key) return post(hostOfId(key), "/api/inbox/dismiss", target);
    return Promise.all(reachable().map((host) => post(host, "/api/inbox/dismiss", {})));
  },
  answerPermission: (id: string, optionId?: string) => post(hostOfId(id), `/api/permissions/${enc(id)}`, { optionId }),
  working: async (host: Host) =>
    (await request<WorkingEntry[]>(host, "/api/working")).map((w) => tagged(host, w, w.sessionId)),
  addWorking: (sessionId: string, projectId: string) => {
    const { hostId, id } = splitProject(projectId);
    return post(hostId, "/api/working/add", { sessionId, projectId: id });
  },
  removeWorking: (sessionId: string) => post(hostOfId(sessionId), "/api/working/remove", { sessionId }),
  /** Перенести локальную сессию на хост: код + контекст + новая сессия там. */
  handoff: async (req: HandoffRequest) => {
    const res = await post<HandoffResponse>(null, "/api/handoff", req);
    return tagged(res.hostId, res, res.sessionId);
  },
  /** Связи «сессия ПК → сессия хоста» (хранит локальный демон). */
  handoffs: async () =>
    (await request<HandoffLink[]>(null, "/api/handoffs")).map((l) => tagged(l.hostId, l, l.sessionId)),
  /** Файлы хоста (простой текстовый редактор). Пути абсолютные, `~` — домашняя папка хоста. */
  files: {
    list: (host: Host, dir: string, all = false) =>
      request<DirListing>(host, `/api/files/list?dir=${enc(dir)}${all ? "&all=1" : ""}`),
    read: (host: Host, path: string) => request<FileContent>(host, `/api/files/read?path=${enc(path)}`),
    /** 409 — файл изменился на диске после чтения (или уже существует при создании). */
    write: (host: Host, req: FileWriteRequest) => post<FileWriteResponse>(host, "/api/files/write", req),
    exists: async (host: Host, paths: string[]) =>
      (await request<FilesExistResponse>(host, `/api/files/exists?${paths.map((p) => `path=${enc(p)}`).join("&")}`))
        .existing,
  },
  /** Git проекта (панель коммитов). Операции возвращают свежий статус. */
  gitStatus: (projectId: string) => {
    const { hostId, id } = splitProject(projectId);
    return request<GitStatus>(hostId, `/api/projects/${enc(id)}/git/status`);
  },
  git: (
    projectId: string,
    op: "stage" | "unstage" | "discard" | "commit" | "push" | "pull",
    body: { paths?: string[]; message?: string; all?: boolean; publish?: boolean } = {},
  ) => {
    const { hostId, id } = splitProject(projectId);
    return post<GitStatus>(hostId, `/api/projects/${enc(id)}/git/${op}`, body);
  },
  /** MCP-серверы проекта глазами Claude Code; fresh — опросить заново (несколько секунд). */
  mcpStatus: (projectId: string, fresh = false) => {
    const { hostId, id } = splitProject(projectId);
    return request<McpProjectStatus>(hostId, `/api/projects/${enc(id)}/mcp${fresh ? "?fresh=1" : ""}`);
  },
  /** Серверы .mcp.json, ждущие одобрения (быстро, без запуска агента). */
  mcpAwaiting: async (projectId: string) => {
    const { hostId, id } = splitProject(projectId);
    return (await request<McpAwaitingResponse>(hostId, `/api/projects/${enc(id)}/mcp/awaiting`)).names;
  },
  mcpToggle: (projectId: string, name: string, enabled: boolean) => {
    const { hostId, id } = splitProject(projectId);
    return post<McpProjectStatus>(hostId, `/api/projects/${enc(id)}/mcp/toggle`, { name, enabled });
  },
  /** Одобрить / отклонить сервер .mcp.json (пишется в .claude/settings.local.json проекта). */
  mcpApproval: (projectId: string, name: string, approve: boolean) => {
    const { hostId, id } = splitProject(projectId);
    return post<McpProjectStatus>(hostId, `/api/projects/${enc(id)}/mcp/approval`, { name, approve });
  },
  /** Удалённые хосты (знает только локальный демон). */
  hosts: () => request<HostInfo[]>(null, "/api/hosts"),
  /** Лимиты подписки Claude каждого доступного хоста; fresh — мимо минутного кэша демона. */
  usage: (fresh = false) =>
    fromAll<HostUsage>(async (host) => [
      { host, usage: await request<UsageLimits>(host, `/api/usage${fresh ? "?fresh=1" : ""}`) },
    ]),
};

export interface HostUsage {
  host: Host;
  usage: UsageLimits;
}

export function wsUrl(host: Host = null): string {
  const base = BASE ? new URL(BASE) : new URL(location.href);
  base.protocol = base.protocol === "https:" ? "wss:" : "ws:";
  base.pathname = `${hostPrefix(host)}/ws`;
  base.search = "";
  return base.toString();
}
