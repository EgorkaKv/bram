import { resolve, sep } from "node:path";
import {
  DEFAULT_DAEMON_PORT,
  HEARTBEAT_MS,
  type AddFolderRequest,
  type FileWriteRequest,
  type FolderInfo,
  type ForkRequest,
  type ForkResponse,
  type GitCommitRequest,
  type GitPathsRequest,
  type GitPushRequest,
  type HandoffApplyRequest,
  type HandoffRequest,
  type McpApprovalRequest,
  type McpAwaitingResponse,
  type McpToggleRequest,
  type ServerEvent,
  type PermissionAnswer,
  type PromptRequest,
  type PromptResponse,
  type SetConfigRequest,
  type StartSessionRequest,
  type WorkingAddRequest,
} from "@bram/protocol";
import { launchers } from "./acp/launchers.ts";
import { existingFiles, listDir, readText, writeText } from "./files/files.ts";
import { SessionManager } from "./acp/session-manager.ts";
import { addFolder, folderName, gitFolders, manualExisting } from "./hosts/folders.ts";
import { handoff, HandoffLinks } from "./hosts/handoff.ts";
import { applyHandoff, listRepos } from "./hosts/handoff-target.ts";
import { commit, discard, gitStatus, pull, push, stage, unstage } from "./hosts/scm.ts";
import { RemoteHosts } from "./hosts/hosts.ts";
import { loadIdentity } from "./hosts/identity.ts";
import { HttpError, isTrustedRequest, readJson } from "./http.ts";
import { Inbox } from "./inbox/inbox.ts";
import { Conductors } from "./orchestration/conductor.ts";
import { LinkStore } from "./orchestration/links.ts";
import { handleMcp } from "./orchestration/mcp.ts";
import { ClaudeCodeSource } from "./sources/claude-code/index.ts";
import { awaitingApproval, blockSettings, ClaudeMcp } from "./sources/claude-code/mcp.ts";
import { SourceRegistry } from "./sources/registry.ts";
import { UsageMonitor } from "./usage/usage.ts";
import { WorkingSet } from "./working/working.ts";

const port = Number(process.env.BRAM_PORT ?? DEFAULT_DAEMON_PORT);
const daemonId = crypto.randomUUID();
const identity = loadIdentity();
const DEFAULT_LIMIT = 500;
const MAX_LIMIT = 5_000;

const registry = new SourceRegistry([new ClaudeCodeSource()]);
const publish = (event: ServerEvent) => server.publish("events", JSON.stringify(event));
const inbox = new Inbox(registry, publish);
const working = new WorkingSet(publish);
const usage = new UsageMonitor(publish);
const sessions = new SessionManager(registry, launchers, (event) => {
  conductors.onEvent(event);
  inbox.onEvent(event);
  usage.onEvent(event);
  publish(event);
});
const conductors = new Conductors(new LinkStore(), sessions, registry, `http://127.0.0.1:${port}/mcp`);
sessions.setHooks(conductors);
// Claude Code: серверы .mcp.json без одобрения человека сессиям не запускать (sources/claude-code/mcp.ts).
sessions.setStartGate(async (agent, cwd) => {
  if (agent !== "claude-code") return {};
  const blocked = await awaitingApproval(cwd);
  if (!blocked.length) return {};
  return { meta: { claudeCode: { options: { settings: blockSettings(blocked) } } }, mcpBlocked: blocked };
});
const mcp = new ClaudeMcp();
const hosts = new RemoteHosts(publish);
const handoffLinks = new HandoffLinks();

const folderInfo = (cwd: string): FolderInfo => ({
  cwd,
  name: folderName(cwd),
  projectId: registry.source("claude-code")?.projectIdForCwd(cwd) ?? cwd,
});

/**
 * Папка проекта по id: проект с сессиями — cwd из лога; папка без сессий (git или
 * добавленная вручную) — по id, который она получит после первой сессии.
 */
async function projectCwd(projectId: string): Promise<string> {
  const found = await registry.locateProject(projectId);
  if (found) return found.cwd;
  const source = registry.source("claude-code");
  for (const cwd of [...(await manualExisting()), ...(await gitFolders())]) {
    if ((source?.projectIdForCwd(cwd) ?? cwd) === projectId) return cwd;
  }
  throw new HttpError(404, "Проект не найден");
}

/** WebSocket: свой поток событий или труба к демону удалённого хоста. */
interface WsData {
  upstream?: string;
  remote?: WebSocket;
}

/** Собранный интерфейс (apps/ui/dist), если он есть: демон отдаёт его сам. */
const uiDist = resolve(import.meta.dir, "../../ui/dist");

const server = Bun.serve({
  // Только локально. Удалённые хосты будут ходить через SSH-туннель.
  hostname: "127.0.0.1",
  port,
  routes: {
    "/api/health": guarded(async () => Response.json({ ok: true })),

    "/api/host": guarded(async () => Response.json(identity)),

    "/api/hosts": guarded(async () => Response.json(hosts.list())),

    // Лимиты подписки Claude на этом хосте (данные /usage), кэш на минуту.
    "/api/usage": guarded(async (req) =>
      Response.json(await usage.get(new URL(req.url).searchParams.get("fresh") === "1")),
    ),

    // ── Перенос сессии на другой хост (docs/design/hosts.md) ──

    "/api/handoff": {
      POST: guarded(async (req) => {
        const body = await readJson<HandoffRequest>(req);
        const res = await handoff(body, { registry, sessions, hosts, links: handoffLinks });
        working.remove(body.sessionId);
        return Response.json(res);
      }),
    },

    "/api/handoffs": guarded(async () => Response.json(handoffLinks.list())),

    // Принимающая сторона: репозитории с origin и применение присланного снимка.
    "/api/repos": guarded(async () =>
      Response.json(await listRepos((await registry.listProjects()).map((p) => p.cwd))),
    ),

    "/api/handoff/apply": {
      POST: guarded(async (req) => Response.json(await applyHandoff(await readJson<HandoffApplyRequest>(req)))),
    },

    // Папки, где ещё не было сессий: git-репозитории и добавленные вручную. Чтобы начать
    // первую (на свежей VM — все).
    "/api/folders": guarded(async () => {
      const known = new Set((await registry.listProjects()).map((p) => p.cwd.toLowerCase()));
      const unique = new Map<string, string>();
      for (const cwd of [...(await manualExisting()), ...(await gitFolders())]) {
        if (!known.has(cwd.toLowerCase())) unique.set(cwd.toLowerCase(), cwd);
      }
      const list = [...unique.values()].map(folderInfo);
      return Response.json(list.sort((a, b) => a.cwd.localeCompare(b.cwd)));
    }),

    // Любая папка этого хоста по абсолютному пути: проверить и запомнить. Если в ней уже
    // есть проект — его cwd в точности как в логе (регистр буквы диска важен).
    "/api/folders/add": {
      POST: guarded(async (req) => {
        const cwd = await addFolder((await readJson<AddFolderRequest>(req)).path);
        const project = (await registry.listProjects()).find((p) => p.cwd.toLowerCase() === cwd.toLowerCase());
        return Response.json(project ? folderInfo(project.cwd) : folderInfo(cwd));
      }),
    },

    // ── Файлы хоста: простой текстовый редактор (настройки, документы) ──

    "/api/files/list": guarded(async (req) => {
      const q = new URL(req.url).searchParams;
      return Response.json(await listDir(q.get("dir"), q.get("all") === "1"));
    }),

    "/api/files/read": guarded(async (req) => Response.json(await readText(new URL(req.url).searchParams.get("path")))),

    "/api/files/exists": guarded(async (req) =>
      Response.json({ existing: await existingFiles(new URL(req.url).searchParams.getAll("path")) }),
    ),

    "/api/files/write": {
      POST: guarded(async (req) => Response.json(await writeText(await readJson<FileWriteRequest>(req)))),
    },

    "/api/projects": guarded(async () => Response.json(await registry.listProjects())),

    "/api/projects/:projectId/sessions": guarded(async (req) => {
      const list = await registry.listSessions(req.params.projectId);
      if (!list) throw new HttpError(404, "Проект не найден");
      return Response.json(
        list.map((s) => ({ ...s, ...conductors.roleOf(s.id) })),
      );
    }),

    "/api/projects/:projectId/sessions/:sessionId": guarded(async (req) => {
      const raw = Number(new URL(req.url).searchParams.get("limit") ?? DEFAULT_LIMIT);
      const limit = Math.min(Math.max(1, Number.isFinite(raw) ? raw : DEFAULT_LIMIT), MAX_LIMIT);
      const detail = await registry.readSession(req.params.projectId, req.params.sessionId, { limit });
      if (!detail) throw new HttpError(404, "Сессия не найдена");
      return Response.json({ ...detail, summary: { ...detail.summary, ...conductors.roleOf(detail.summary.id) } });
    }),

    // ── Субагенты и фоновые задачи сессии (карта агентов) ──

    "/api/projects/:projectId/sessions/:sessionId/agents": guarded(async (req) => {
      const agents = await registry.listAgents(req.params.projectId, req.params.sessionId);
      if (!agents) throw new HttpError(404, "Сессия не найдена");
      return Response.json(agents);
    }),

    "/api/projects/:projectId/sessions/:sessionId/agents/:agentId": guarded(async (req) => {
      const raw = Number(new URL(req.url).searchParams.get("limit") ?? DEFAULT_LIMIT);
      const limit = Math.min(Math.max(1, Number.isFinite(raw) ? raw : DEFAULT_LIMIT), MAX_LIMIT);
      const { projectId, sessionId, agentId } = req.params;
      const detail = await registry.readAgent(projectId, sessionId, agentId, { limit });
      if (!detail) throw new HttpError(404, "Субагент не найден");
      return Response.json(detail);
    }),

    // ── Git проекта: панель коммитов без диффов (hosts/scm.ts) ──

    "/api/projects/:projectId/git/status": guarded(async (req) =>
      Response.json(await gitStatus(await projectCwd(req.params.projectId))),
    ),

    "/api/projects/:projectId/git/:op": {
      POST: guarded(async (req) => {
        const cwd = await projectCwd(req.params.projectId);
        const body = await readJson<GitPathsRequest & GitCommitRequest & GitPushRequest>(req);
        const ops: Record<string, () => Promise<void>> = {
          stage: () => stage(cwd, body.paths),
          unstage: () => unstage(cwd, body.paths),
          discard: () => discard(cwd, body.paths),
          commit: () => commit(cwd, body),
          push: () => push(cwd, !!body.publish),
          pull: () => pull(cwd),
        };
        const op = ops[req.params.op];
        if (!op) throw new HttpError(404, `Неизвестная git-операция: ${req.params.op}`);
        await op();
        return Response.json(await gitStatus(cwd));
      }),
    },

    // ── MCP-серверы проекта (Claude Code): статус, вкл/выкл, одобрение .mcp.json ──

    "/api/projects/:projectId/mcp": guarded(async (req) =>
      Response.json(
        await mcp.status(await projectCwd(req.params.projectId), new URL(req.url).searchParams.get("fresh") === "1"),
      ),
    ),

    // Быстро, без запуска Claude Code: для предупреждения в сессии и черновике.
    "/api/projects/:projectId/mcp/awaiting": guarded(async (req) => {
      const res: McpAwaitingResponse = { names: await awaitingApproval(await projectCwd(req.params.projectId)) };
      return Response.json(res);
    }),

    "/api/projects/:projectId/mcp/toggle": {
      POST: guarded(async (req) => {
        const { name, enabled } = await readJson<McpToggleRequest>(req);
        return Response.json(await mcp.toggle(await projectCwd(req.params.projectId), name, enabled));
      }),
    },

    "/api/projects/:projectId/mcp/approval": {
      POST: guarded(async (req) => {
        const { name, approve } = await readJson<McpApprovalRequest>(req);
        return Response.json(await mcp.approve(await projectCwd(req.params.projectId), name, approve));
      }),
    },

    // ── Управление живыми сессиями (ACP) ──

    "/api/live": guarded(async () => Response.json(sessions.state())),

    // ── Входящие ──

    "/api/inbox": guarded(async () => Response.json(inbox.list())),

    // Тело: { id } — одна запись, { sessionId } — всё по сессии, {} — всё.
    "/api/inbox/dismiss": {
      POST: guarded(async (req) => {
        const body = await readJson<{ id?: string; sessionId?: string }>(req);
        if (body.id) inbox.dismiss(body.id);
        else if (body.sessionId) inbox.dismissSession(body.sessionId);
        else inbox.dismissAll();
        return Response.json({ ok: true });
      }),
    },

    // ── Рабочий набор ──

    "/api/working": guarded(async () => Response.json(working.list())),

    "/api/working/add": {
      POST: guarded(async (req) => {
        const { sessionId, projectId } = await readJson<WorkingAddRequest>(req);
        if (!sessionId || !projectId) throw new HttpError(400, "Нужны sessionId и projectId");
        working.add(sessionId, projectId);
        return Response.json({ ok: true });
      }),
    },

    "/api/working/remove": {
      POST: guarded(async (req) => {
        const { sessionId } = await readJson<{ sessionId?: string }>(req);
        if (!sessionId) throw new HttpError(400, "Нужен sessionId");
        working.remove(sessionId);
        return Response.json({ ok: true });
      }),
    },

    "/api/sessions": {
      POST: guarded(async (req) => {
        const body = await readJson<StartSessionRequest>(req);
        const started = await sessions.start(body);
        working.add(started.sessionId, started.projectId);
        return Response.json(started);
      }),
    },

    "/api/projects/:projectId/sessions/:sessionId/prompt": {
      POST: guarded(async (req) => {
        const { text, images } = await readJson<PromptRequest>(req);
        const { queued } = await sessions.send(req.params.projectId, req.params.sessionId, text, "human", images);
        if (!conductors.roleOf(req.params.sessionId).parentId) {
          working.add(req.params.sessionId, req.params.projectId);
        }
        const res: PromptResponse = { ok: true, queued };
        return Response.json(res, { status: 202 });
      }),
    },

    // Форк: новая сессия в том же проекте с историей до точки (SessionItem.forkAt).
    "/api/projects/:projectId/sessions/:sessionId/fork": {
      POST: guarded(async (req) => {
        const { upToMessageId } = await readJson<ForkRequest>(req);
        if (typeof upToMessageId !== "string" || !upToMessageId) throw new HttpError(400, "Нужен upToMessageId");
        const { projectId, sessionId } = req.params;
        const forked = await registry.fork(projectId, sessionId, upToMessageId);
        if (!forked) throw new HttpError(404, "Сессия не найдена");
        sessions.inheritConfig(sessionId, forked);
        working.add(forked, projectId);
        const res: ForkResponse = { sessionId: forked, projectId };
        return Response.json(res);
      }),
    },

    "/api/sessions/:sessionId/cancel": {
      POST: guarded(async (req) => {
        await sessions.cancel(req.params.sessionId);
        return Response.json({ ok: true });
      }),
    },

    // Выгрузить подключённую сессию из памяти (у Claude Code — свой процесс на сессию).
    "/api/sessions/:sessionId/close": {
      POST: guarded(async (req) => {
        await sessions.close(req.params.sessionId);
        return Response.json({ ok: true });
      }),
    },

    // Перезапуск: close + resume с тем же cwd, чтобы Claude Code перечитал MCP и настройки.
    "/api/sessions/:sessionId/restart": {
      POST: guarded(async (req) => {
        await sessions.restart(req.params.sessionId);
        return Response.json({ ok: true });
      }),
    },

    // Убрать сообщение из очереди сессии; ответ — само сообщение (для «редактировать»).
    "/api/sessions/:sessionId/queue/:itemId/remove": {
      POST: guarded(async (req) => Response.json(sessions.unqueue(req.params.sessionId, req.params.itemId))),
    },

    "/api/sessions/:sessionId/children": guarded(async (req) =>
      Response.json(conductors.children(req.params.sessionId)),
    ),

    // Сделать существующую сессию дирижёром. Инструменты она получит при следующем
    // подключении (resume), поэтому подключённую сейчас сессию не трогаем.
    "/api/sessions/:sessionId/conductor": {
      POST: guarded(async (req) => {
        await readJson<object>(req);
        if (sessions.inspect(req.params.sessionId)) {
          throw new HttpError(409, "Сессия подключена: сделать дирижёром можно после перезапуска демона");
        }
        conductors.markConductor(req.params.sessionId);
        return Response.json({ ok: true });
      }),
    },

    // MCP-инструменты дирижёров. Доступ — по Bearer-токену, выданному демоном сессии.
    "/mcp": guarded((req) => handleMcp(req, { conductors, sessions, registry })),

    "/api/sessions/:sessionId/config": {
      POST: guarded(async (req) => {
        const { configId, value } = await readJson<SetConfigRequest>(req);
        await sessions.setConfig(req.params.sessionId, configId, value);
        return Response.json({ ok: true });
      }),
    },

    "/api/permissions/:id": {
      POST: guarded(async (req) => {
        const { optionId } = await readJson<PermissionAnswer>(req);
        sessions.answerPermission(req.params.id, optionId);
        return Response.json({ ok: true });
      }),
    },
  },

  async fetch(req, server) {
    if (!isTrustedRequest(req, port)) return new Response("forbidden", { status: 403 });
    const url = new URL(req.url);
    if (url.pathname === "/ws") {
      return server.upgrade(req, { data: {} }) ? undefined : new Response("expected websocket", { status: 400 });
    }
    // Удалённый хост через туннель: /h/<hostId>/api/*, /h/<hostId>/ws.
    const remote = /^\/h\/([a-z0-9]{4,32})(\/.*)$/.exec(url.pathname);
    if (remote) {
      const [, hostId, rest] = remote as unknown as [string, string, string];
      if (rest === "/ws") {
        const upstream = hosts.wsTarget(hostId);
        if (!upstream) return new Response("host offline", { status: 503 });
        return server.upgrade(req, { data: { upstream } })
          ? undefined
          : new Response("expected websocket", { status: 400 });
      }
      return guarded((r: Request) => hosts.proxyHttp(r, hostId, rest))(req);
    }
    if (url.pathname.startsWith("/api/")) return Response.json({ error: "not found" }, { status: 404 });
    return serveUi(url.pathname);
  },

  websocket: {
    data: {} as WsData,
    open(ws) {
      if (ws.data.upstream) return pipeToRemote(ws);
      ws.subscribe("events");
      ws.send(
        JSON.stringify({ type: "hello", daemonId, hostId: identity.hostId, protocol: identity.protocol } satisfies ServerEvent),
      );
    },
    message() {
      // Команды идут через HTTP, по WebSocket только события.
    },
    close(ws) {
      ws.data.remote?.close();
    },
  },
});

registry.watch((event) => {
  sessions.onSourceEvent(event);
  publish(event);
});
hosts.start();
setInterval(() => publish({ type: "heartbeat" }), HEARTBEAT_MS);

process.on("SIGINT", () => {
  sessions.dispose();
  usage.dispose();
  hosts.dispose();
  process.exit(0);
});

console.log(`bram daemon: http://${server.hostname}:${server.port} (${identity.name}, ${identity.hostId})`);

/** События удалённого демона — клиенту как есть; от клиента в обратную сторону ничего. */
function pipeToRemote(ws: Bun.ServerWebSocket<WsData>): void {
  const remote = new WebSocket(ws.data.upstream!);
  ws.data.remote = remote;
  remote.onmessage = (msg) => ws.send(typeof msg.data === "string" ? msg.data : String(msg.data));
  remote.onclose = () => ws.close();
  remote.onerror = () => ws.close();
}

function guarded<R extends Request>(handler: (req: R) => Promise<Response>) {
  return async (req: R) => {
    if (!isTrustedRequest(req, port)) return new Response("forbidden", { status: 403 });
    try {
      return await handler(req);
    } catch (err) {
      if (err instanceof HttpError) return Response.json({ error: err.message }, { status: err.status });
      console.error(err);
      const message = err && typeof err === "object" && "message" in err ? String(err.message) : String(err);
      return Response.json({ error: message }, { status: 500 });
    }
  };
}

async function serveUi(pathname: string): Promise<Response> {
  const target = resolve(uiDist, `.${decodeURIComponent(pathname)}`);
  if (target !== uiDist && !target.startsWith(uiDist + sep)) return new Response("not found", { status: 404 });
  const file = Bun.file(target);
  if (pathname !== "/" && (await file.exists())) return new Response(file);
  const index = Bun.file(resolve(uiDist, "index.html"));
  return (await index.exists())
    ? new Response(index)
    : new Response("UI не собран: запустите `bun run dev` или `bun run build:ui`", { status: 404 });
}
