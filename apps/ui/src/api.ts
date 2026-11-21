import type {
  ChildSession,
  InboxItem,
  LiveState,
  ProjectSummary,
  SessionDetail,
  SessionSummary,
  StartSessionRequest,
  StartSessionResponse,
  WorkingEntry,
} from "@bram/protocol";

/** Пусто = тот же origin (dev-прокси Vite или UI, отданный самим демоном). */
const BASE = import.meta.env.VITE_DAEMON_URL ?? "";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, init);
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

function post<T>(path: string, body: unknown = {}): Promise<T> {
  return request<T>(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const enc = encodeURIComponent;

export const api = {
  projects: () => request<ProjectSummary[]>("/api/projects"),
  sessions: (projectId: string) => request<SessionSummary[]>(`/api/projects/${enc(projectId)}/sessions`),
  /** null, если лога ещё нет (сессия только что создана). */
  session: async (projectId: string, sessionId: string, limit = 500) => {
    try {
      return await request<SessionDetail>(
        `/api/projects/${enc(projectId)}/sessions/${enc(sessionId)}?limit=${limit}`,
      );
    } catch (err) {
      if (err instanceof Error && /не найдена/.test(err.message)) return null;
      throw err;
    }
  },

  children: (sessionId: string) => request<ChildSession[]>(`/api/sessions/${enc(sessionId)}/children`),
  /** 409, если сессия сейчас подключена. */
  makeConductor: (sessionId: string) => post(`/api/sessions/${enc(sessionId)}/conductor`),

  live: () => request<LiveState>("/api/live"),
  startSession: (req: StartSessionRequest) => post<StartSessionResponse>("/api/sessions", req),
  prompt: (projectId: string, sessionId: string, text: string) =>
    post(`/api/projects/${enc(projectId)}/sessions/${enc(sessionId)}/prompt`, { text }),
  cancel: (sessionId: string) => post(`/api/sessions/${enc(sessionId)}/cancel`),
  setConfig: (sessionId: string, configId: string, value: string) =>
    post(`/api/sessions/${enc(sessionId)}/config`, { configId, value }),
  inbox: () => request<InboxItem[]>("/api/inbox"),
  /** {id} — одна запись, {sessionId} — все по сессии, {} — всё. */
  dismissInbox: (target: { id?: string; sessionId?: string } = {}) => post("/api/inbox/dismiss", target),
  answerPermission: (id: string, optionId?: string) => post(`/api/permissions/${enc(id)}`, { optionId }),
  working: () => request<WorkingEntry[]>("/api/working"),
  addWorking: (sessionId: string, projectId: string) => post("/api/working/add", { sessionId, projectId }),
  removeWorking: (sessionId: string) => post("/api/working/remove", { sessionId }),
};

export function wsUrl(): string {
  const base = BASE ? new URL(BASE) : new URL(location.href);
  base.protocol = base.protocol === "https:" ? "wss:" : "ws:";
  base.pathname = "/ws";
  base.search = "";
  return base.toString();
}
