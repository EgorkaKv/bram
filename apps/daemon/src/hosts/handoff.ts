import { copyFileSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, relative, resolve, sep } from "node:path";
import type {
  HandoffApplyRequest,
  HandoffApplyResponse,
  HandoffLink,
  HandoffRequest,
  HandoffResponse,
  RepoInfo,
  SessionItem,
  StartSessionResponse,
} from "@bram/protocol";
import type { SessionManager } from "../acp/session-manager.ts";
import { HttpError } from "../http.ts";
import type { SourceRegistry } from "../sources/registry.ts";
import { bramHome } from "../util/home.ts";
import { git, gitMaybe, normalizeRemote } from "./git.ts";
import type { RemoteHosts } from "./hosts.ts";

/**
 * Перенос сессии ПК → хост (docs/design/hosts.md). Секунды и без хода агента:
 *  1. остановить ход сессии, если идёт;
 *  2. найти папку на хосте по origin;
 *  3. снимок рабочей копии (вкл. незакоммиченное и новые файлы) → git push прямо на хост;
 *     хост раскладывает его в том же состоянии; рабочая копия ПК не меняется;
 *  4. транскрипт в markdown → на хост;
 *  5. новая сессия на хосте с хвостом разговора и соответствием путей в промпте;
 *  6. связь «сессия ПК → сессия хоста» — здесь, в ~/.bram/handoffs.json.
 */

const TRANSCRIPT_ITEMS = 400;
const TAIL_MESSAGES = 8;
const TAIL_CHARS = 2_000;

interface Deps {
  registry: SourceRegistry;
  sessions: SessionManager;
  hosts: RemoteHosts;
  links: HandoffLinks;
}

export async function handoff(req: HandoffRequest, deps: Deps): Promise<HandoffResponse> {
  const { registry, sessions, hosts } = deps;
  if (!req.projectId || !req.sessionId || !req.hostId) throw new HttpError(400, "Нужны projectId, sessionId и hostId");
  const host = hosts.target(req.hostId);
  const project = await registry.locateProject(req.projectId);
  if (!project) throw new HttpError(404, "Проект не найден");
  const detail = await registry.readSession(req.projectId, req.sessionId, { limit: TRANSCRIPT_ITEMS });
  if (!detail) throw new HttpError(404, "Сессия не найдена");

  // 1. Агент не должен менять файлы, пока снимаем код.
  const live = sessions.inspect(req.sessionId);
  if (live && (live.live.status === "running" || live.live.status === "awaiting-permission")) {
    await sessions.cancel(req.sessionId);
  }

  const id = crypto.randomUUID();
  const cwd = project.cwd;
  const top = await gitMaybe(cwd, ["rev-parse", "--show-toplevel"]);
  let targetCwd: string;
  let code: HandoffApplyRequest["code"];
  let mapping: { from: string; to: string };

  if (top) {
    // 2. Папка на хосте.
    const origin = await gitMaybe(top, ["remote", "get-url", "origin"]);
    const repos = await hosts.call<RepoInfo[]>(req.hostId, "/api/repos");
    let targetTop = req.targetCwd;
    if (!targetTop) {
      const key = origin ? normalizeRemote(origin) : undefined;
      const found = key ? repos.filter((r) => r.key === key) : [];
      if (found.length !== 1) {
        throw new HttpError(
          409,
          found.length
            ? `На ${host.name} несколько клонов ${origin}: ${found.map((r) => r.cwd).join(", ")} — выбери папку`
            : `На ${host.name} нет клона ${origin ?? "этого репозитория (у него нет origin)"} — склонируй его или выбери папку`,
        );
      }
      targetTop = found[0]!.cwd;
    }
    const sub = relative(top, cwd).split(sep).filter(Boolean);
    targetCwd = sub.length ? posix.join(targetTop, ...sub) : targetTop;
    mapping = { from: top, to: targetTop };

    // 3. Снимок через временный index: рабочая копия и настоящий index не меняются.
    const head = await git(top, ["rev-parse", "--verify", "HEAD"], { status: 409 });
    const branch = await gitMaybe(top, ["symbolic-ref", "--short", "-q", "HEAD"]);
    const index = join(tmpdir(), `bram-handoff-${id}.index`);
    try {
      copyFileSync(resolve(top, await git(top, ["rev-parse", "--git-path", "index"])), index);
      const env = { GIT_INDEX_FILE: index };
      await git(top, ["add", "-A"], { env });
      const tree = await git(top, ["write-tree"], { env });
      const snapshot = await git(top, ["commit-tree", tree, "-p", head, "-m", `bram handoff ${id}`]);
      const ref = `refs/bram/handoff/${id}`;
      await git(top, ["push", "-q", "--no-verify", `${host.ssh}:${targetTop}`, `${snapshot}:${ref}`], { status: 502 });
      code = { cwd: targetTop, ref, head, branch: branch || null };
    } finally {
      rmSync(index, { force: true });
    }
  } else {
    if (!req.targetCwd) throw new HttpError(409, "Папка не git-репозиторий: код не переносится, выбери папку на хосте");
    targetCwd = req.targetCwd;
    mapping = { from: cwd, to: targetCwd };
  }

  // 3–4. Хост раскладывает код и сохраняет транскрипт.
  const title = detail.summary.title;
  const applied = await hosts.call<HandoffApplyResponse>(req.hostId, "/api/handoff/apply", {
    id,
    code,
    transcript: transcriptMarkdown(title, cwd, detail.items, detail.totalItems),
  } satisfies HandoffApplyRequest);

  // 5. Новая сессия на хосте.
  const prompt = handoffPrompt({
    title,
    mapping,
    branch: code?.branch ?? null,
    codeMoved: !!code,
    transcriptPath: applied.transcriptPath,
    items: detail.items,
    note: req.note,
  });
  const started = await hosts.call<StartSessionResponse>(req.hostId, "/api/sessions", {
    cwd: targetCwd,
    prompt,
    config: req.config,
  });

  // 6. Связь.
  deps.links.add({
    fromSessionId: req.sessionId,
    hostId: req.hostId,
    sessionId: started.sessionId,
    projectId: started.projectId,
    at: new Date().toISOString(),
  });
  return { hostId: req.hostId, ...started, cwd: targetCwd, codeMoved: !!code };
}

function transcriptMarkdown(title: string, cwd: string, items: SessionItem[], total: number): string {
  const out = [`# ${title}`, "", `Сессия с ПК, папка \`${cwd}\`.`];
  if (total > items.length) out.push(`Показаны последние ${items.length} из ${total} элементов.`);
  for (const item of items) {
    switch (item.kind) {
      case "user":
        out.push("", "## Человек", "", item.text);
        break;
      case "assistant":
        out.push("", "## Агент", "", item.text);
        break;
      case "tool":
        out.push(`- \`${item.name}\` ${item.summary}${item.isError ? " — ошибка" : ""}`);
        break;
      case "system":
        out.push("", `_${item.text.replace(/\s+/g, " ").slice(0, 300)}_`);
        break;
    }
  }
  return out.join("\n") + "\n";
}

function handoffPrompt(p: {
  title: string;
  mapping: { from: string; to: string };
  branch: string | null;
  codeMoved: boolean;
  transcriptPath: string;
  items: SessionItem[];
  note?: string;
}): string {
  const tail = p.items
    .filter((i): i is Extract<SessionItem, { kind: "user" | "assistant" }> => i.kind === "user" || i.kind === "assistant")
    .slice(-TAIL_MESSAGES)
    .map((i) => {
      const text = i.text.length > TAIL_CHARS ? `${i.text.slice(0, TAIL_CHARS)}…` : i.text;
      return `[${i.kind === "user" ? "человек" : "агент"}]\n${text}`;
    })
    .join("\n\n");
  return [
    `Это продолжение сессии «${p.title}», начатой на ПК человека (перенос через Bram).`,
    p.codeMoved
      ? `Код в этой папке в том же состоянии, что был на ПК: ${p.branch ? `ветка ${p.branch}` : "тот же коммит"}, незакоммиченные правки и новые файлы на месте.`
      : "Код не переносился (папка на ПК не git-репозиторий).",
    `Пути: на ПК ${p.mapping.from} = здесь ${p.mapping.to}.`,
    `Полный транскрипт той части: ${p.transcriptPath} — читай, если не хватает контекста. Окружения ПК (эмулятора, браузера с куками, файлов вне git) здесь нет.`,
    "",
    "Последние сообщения:",
    "---",
    tail || "(нет)",
    "---",
    "",
    p.note?.trim() ||
      "Продолжай работу с того места, где остановились. Если непонятно, что делать дальше, — кратко опиши состояние и спроси.",
  ].join("\n");
}

/** Связи переносов: ~/.bram/handoffs.json (агенты про них не знают). */
export class HandoffLinks {
  private readonly path: string;
  private items: HandoffLink[];

  constructor(dir = bramHome()) {
    this.path = join(dir, "handoffs.json");
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.path, "utf8"));
      this.items = Array.isArray(parsed) ? (parsed as HandoffLink[]) : [];
    } catch {
      this.items = [];
    }
  }

  list(): HandoffLink[] {
    return this.items;
  }

  add(link: HandoffLink): void {
    this.items = [...this.items, link];
    writeFileSync(`${this.path}.tmp`, JSON.stringify(this.items, null, 2));
    renameSync(`${this.path}.tmp`, this.path);
  }
}
