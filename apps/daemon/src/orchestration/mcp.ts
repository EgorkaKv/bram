import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import type { SessionManager } from "../acp/session-manager.ts";
import { HttpError } from "../http.ts";
import type { SourceRegistry } from "../sources/registry.ts";
import { type Conductors, MAX_RUNNING_CHILDREN, WAIT_DEFAULT_S, WAIT_MAX_S } from "./conductor.ts";

const INSTRUCTIONS = `Ты — дирижёр в Bram. Инструменты этого сервера запускают и ведут суб-сессии:
полноценные сессии агентов в любых проектах на машине пользователя. Человек видит
каждую суб-сессию в Bram живьём и может вмешаться в любую.

Как работать:
- Дели задачу на самостоятельные части и запускай их через start_session. Каждой давай
  полный бриф: цель, контекст, где смотреть, что считать готовым, как проверить.
  Суб-сессия не видит твой разговор.
- Жди через wait_for, не опрашивая в цикле. Он возвращается, когда суб-сессия
  закончила ход, ждёт решения человека, упала или вышел таймаут.
- Результат забирай через get_result (последний ответ, затронутые файлы), подробности
  через read_transcript.
- Проверяй работу: ревью лучше поручать отдельной суб-сессии («сделал — проверил»).
- Запросы разрешений суб-сессий решает человек, а не ты. Если wait_for показывает
  awaiting-permission, сообщи, чего ждёшь, и жди дальше.
- humanIntervened=true значит, что человек сам написал в суб-сессию. Учитывай его
  указания, не перетирай их.
- В итоге дай человеку отчёт: что сделано, чем подтверждено, какие риски.
- Одновременно могут работать не больше ${MAX_RUNNING_CHILDREN} суб-сессий. Режим
  разрешений суб-сессии не может быть сильнее твоего.`;

/**
 * HTTP-эндпоинт MCP для дирижёров. Без состояния: на каждый запрос новый сервер,
 * привязанный к дирижёру по Bearer-токену.
 */
export async function handleMcp(
  req: Request,
  deps: { conductors: Conductors; sessions: SessionManager; registry: SourceRegistry },
): Promise<Response> {
  const me = deps.conductors.conductorForToken(req.headers.get("authorization"));
  if (!me) return Response.json({ error: "unauthorized" }, { status: 401 });

  const server = buildServer(me, deps);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(req);
}

function buildServer(
  /** id дирижёра; бросает, если его сессия ещё создаётся. */
  me: () => string,
  { conductors, sessions, registry }: { conductors: Conductors; sessions: SessionManager; registry: SourceRegistry },
): McpServer {
  const server = new McpServer({ name: "bram", version: "0.1.0" }, { instructions: INSTRUCTIONS });

  server.registerTool(
    "list_projects",
    {
      description: "Проекты на машине пользователя (папки, где работали агенты), свежие первыми.",
      inputSchema: { limit: z.number().int().min(1).max(200).optional().describe("По умолчанию 50") },
      annotations: { readOnlyHint: true },
    },
    ({ limit }) =>
      run(async () => {
        const list = await registry.listProjects();
        return list.slice(0, limit ?? 50).map((p) => ({
          project: p.id,
          name: p.name,
          cwd: p.cwd,
          sessions: p.sessionCount,
          updatedAt: p.updatedAt,
        }));
      }),
  );

  server.registerTool(
    "list_sessions",
    {
      description: "Сессии проекта, свежие первыми. Без project — твои суб-сессии.",
      inputSchema: {
        project: z.string().optional().describe("id проекта из list_projects"),
        limit: z.number().int().min(1).max(200).optional().describe("По умолчанию 30"),
      },
      annotations: { readOnlyHint: true },
    },
    ({ project, limit }) =>
      run(async () => {
        if (!project) {
          return conductors.children(me()).map((c) => ({
            ...conductors.childState(c.sessionId),
            task: clip(c.task, 300),
            createdAt: c.createdAt,
          }));
        }
        const list = await registry.listSessions(project);
        if (!list) throw new HttpError(404, "Проект не найден");
        return list.slice(0, limit ?? 30).map((s) => ({
          session: s.id,
          title: s.title,
          updatedAt: s.updatedAt,
          status: sessions.inspect(s.id)?.live.status ?? "not-connected",
          mine: conductors.parentOf(s.id)?.parentId === me() || undefined,
        }));
      }),
  );

  server.registerTool(
    "start_session",
    {
      description:
        "Запустить суб-сессию с задачей. Возвращается сразу; дождаться результата — wait_for. " +
        "Укажи project (id из list_projects) или cwd (абсолютный путь к существующей папке).",
      inputSchema: {
        prompt: z.string().min(1).describe("Полный бриф: суб-сессия не видит твой разговор"),
        project: z.string().optional(),
        cwd: z.string().optional(),
        mode: z
          .enum(["plan", "default", "acceptEdits", "auto", "bypassPermissions"])
          .optional()
          .describe("Режим разрешений; по умолчанию как у тебя, сильнее твоего нельзя"),
      },
    },
    (args) => run(() => conductors.startChild(me(), args)),
  );

  server.registerTool(
    "send_message",
    {
      description: "Написать в свою суб-сессию (продолжить, поправить, ответить на её вопрос).",
      inputSchema: { session: z.string(), text: z.string().min(1) },
    },
    ({ session, text }) =>
      run(async () => {
        await conductors.sendToChild(me(), session, text);
        return { ok: true, status: "running" };
      }),
  );

  server.registerTool(
    "wait_for",
    {
      description:
        "Ждать, пока суб-сессии закончат ход, понадобится человек или случится ошибка. " +
        `Блокирует до события или таймаута (по умолчанию ${WAIT_DEFAULT_S} с, максимум ${WAIT_MAX_S} с). ` +
        "При timedOut=true просто вызови снова.",
      inputSchema: {
        sessions: z.array(z.string()).min(1),
        all: z.boolean().optional().describe("true — ждать все; по умолчанию — первую"),
        timeout_s: z.number().int().min(1).max(WAIT_MAX_S).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    ({ sessions: ids, all, timeout_s }, extra) =>
      run(() => conductors.waitFor(me(), ids, { all, timeoutS: timeout_s, signal: extra.signal })),
  );

  server.registerTool(
    "get_result",
    {
      description: "Итог сессии: статус, последний ответ агента, файлы, изменённые за последний ход.",
      inputSchema: {
        session: z.string(),
        project: z.string().optional().describe("Нужен только для чужих неподключённых сессий"),
      },
      annotations: { readOnlyHint: true },
    },
    ({ session, project }) => run(() => conductors.result(session, project)),
  );

  server.registerTool(
    "read_transcript",
    {
      description: "Последние элементы ленты сессии: сообщения и вызовы инструментов (сжато).",
      inputSchema: {
        session: z.string(),
        project: z.string().optional(),
        limit: z.number().int().min(1).max(200).optional().describe("По умолчанию 40"),
      },
      annotations: { readOnlyHint: true },
    },
    ({ session, project, limit }) => run(() => conductors.transcript(session, project, limit ?? 40)),
  );

  server.registerTool(
    "cancel",
    {
      description: "Остановить текущий ход своей суб-сессии.",
      inputSchema: { session: z.string() },
    },
    ({ session }) =>
      run(async () => {
        await conductors.cancelChild(me(), session);
        return { ok: true };
      }),
  );

  return server;
}

/** Результат инструмента — JSON-текстом; ошибки — как isError, чтобы агент их видел и чинил вызов. */
async function run(fn: () => Promise<unknown>) {
  try {
    const value = await fn();
    return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
  } catch (err) {
    const message = err && typeof err === "object" && "message" in err ? String(err.message) : String(err);
    return { content: [{ type: "text" as const, text: message }], isError: true };
  }
}

function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}…` : s;
}
