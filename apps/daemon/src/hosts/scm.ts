import type { GitCommitRequest, GitFileStatus, GitStatus } from "@bram/protocol";
import { HttpError } from "../http.ts";
import { git, gitMaybe } from "./git.ts";

/**
 * Панель коммитов как Source Control в VS Code (без диффов): статус, stage/unstage,
 * отмена изменений, коммит, push/pull. Всё — `git` с массивом аргументов в корне
 * репозитория, без оболочки. Автора коммита не задаём: берётся git config человека.
 */

/**
 * Без запросов в терминал (stdin закрыт — git ждал бы вечно или падал невнятно).
 * Пути — буквально: «[», «*» в имени файла не должны работать как маски.
 */
const ENV = { GIT_TERMINAL_PROMPT: "0", GIT_LITERAL_PATHSPECS: "1" };
/** Длина командной строки Windows ограничена: пути передаём пачками. */
const CHUNK = 100;

const run = (cwd: string, args: string[]) => git(cwd, args, { env: ENV, status: 409 });
/** push/pull: сеть, возможен запрос логина — с таймаутом. */
const NET_TIMEOUT_MS = 120_000;
const runNet = (cwd: string, args: string[]) => git(cwd, args, { env: ENV, status: 409, timeoutMs: NET_TIMEOUT_MS });

/** Мутации одного репозитория — по очереди, иначе git споткнётся об index.lock. */
const queues = new Map<string, Promise<unknown>>();
function serial<T>(root: string, job: () => Promise<T>): Promise<T> {
  const key = root.toLowerCase();
  const next = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(job);
  queues.set(key, next);
  void next.finally(() => queues.get(key) === next && queues.delete(key)).catch(() => {});
  return next;
}

async function rootOf(cwd: string): Promise<string | null> {
  return gitMaybe(cwd, ["rev-parse", "--show-toplevel"]);
}

async function requireRoot(cwd: string): Promise<string> {
  const root = await rootOf(cwd);
  if (!root) throw new HttpError(400, "Папка проекта — не git-репозиторий");
  return root;
}

export async function gitStatus(cwd: string): Promise<GitStatus> {
  const root = await rootOf(cwd);
  if (!root) return { repo: false };
  // --no-optional-locks: статус не берёт index.lock и не мешает агенту, который коммитит.
  const out = await git(root, [
    "--no-optional-locks",
    "status",
    "--porcelain=v2",
    "-z",
    "--branch",
    "--untracked-files=all",
  ]);
  const status = parseStatus(out);
  status.root = root;
  if (!status.upstream && status.branch) {
    status.hasRemote = !!(await gitMaybe(root, ["remote"]));
  }
  return status;
}

/** Разбор `git status --porcelain=v2 -z --branch`. */
export function parseStatus(out: string): GitStatus {
  const s: GitStatus = { repo: true, branch: null, ahead: 0, behind: 0, staged: [], unstaged: [], conflicts: [] };
  const fields = out.split("\0");
  for (let i = 0; i < fields.length; i++) {
    const line = fields[i]!;
    if (!line) continue;
    if (line.startsWith("# ")) {
      const [key, ...rest] = line.slice(2).split(" ");
      const value = rest.join(" ");
      if (key === "branch.oid") s.initial = value === "(initial)";
      else if (key === "branch.head") s.branch = value === "(detached)" ? null : value;
      else if (key === "branch.upstream") s.upstream = value;
      else if (key === "branch.ab") {
        const m = /^\+(\d+) -(\d+)$/.exec(value);
        if (m) {
          s.ahead = Number(m[1]);
          s.behind = Number(m[2]);
        }
      }
      continue;
    }
    const kind = line[0];
    if (kind === "?") {
      s.unstaged!.push({ path: line.slice(2), status: "U" });
    } else if (kind === "1" || kind === "2") {
      // 1 XY sub mH mI mW hH hI path; у 2 перед путём ещё Xscore, следом поле — старый путь.
      const parts = line.split(" ");
      const xy = parts[1]!;
      const path = parts.slice(kind === "1" ? 8 : 9).join(" ");
      const origPath = kind === "2" ? fields[++i] : undefined;
      const x = letter(xy[0]!);
      const y = letter(xy[1]!);
      if (x) s.staged!.push({ path, status: x, ...(origPath && (x === "R" || x === "C") ? { origPath } : {}) });
      if (y) s.unstaged!.push({ path, status: y });
    } else if (kind === "u") {
      // u XY sub m1 m2 m3 mW h1 h2 h3 path
      s.conflicts!.push({ path: line.split(" ").slice(10).join(" "), status: "!" });
    }
  }
  return s;
}

function letter(c: string): GitFileStatus | null {
  return c === "M" || c === "A" || c === "D" || c === "R" || c === "C" || c === "T" ? c : null;
}

function chunks(paths: string[]): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < paths.length; i += CHUNK) out.push(paths.slice(i, i + CHUNK));
  return out;
}

function checkPaths(paths: unknown): string[] | undefined {
  if (paths === undefined) return undefined;
  if (!Array.isArray(paths) || !paths.every((p) => typeof p === "string" && p.length > 0)) {
    throw new HttpError(400, "paths: нужен массив путей");
  }
  return paths as string[];
}

export async function stage(cwd: string, raw?: unknown): Promise<void> {
  const paths = checkPaths(raw);
  const root = await requireRoot(cwd);
  await serial(root, async () => {
    if (!paths) return void (await run(root, ["add", "-A"]));
    for (const part of chunks(paths)) await run(root, ["add", "-A", "--", ...part]);
  });
}

export async function unstage(cwd: string, raw?: unknown): Promise<void> {
  const paths = checkPaths(raw);
  const root = await requireRoot(cwd);
  await serial(root, async () => {
    // До первого коммита HEAD нет: reset не сработает, убираем из индекса через rm --cached.
    const initial = !(await gitMaybe(root, ["rev-parse", "--verify", "-q", "HEAD"]));
    const base = initial ? ["rm", "--cached", "-r", "-q"] : ["reset", "-q"];
    if (!paths) return void (await run(root, initial ? [...base, "--", "."] : base));
    for (const part of chunks(paths)) await run(root, [...base, "--", ...part]);
  });
}

/**
 * Отменить неподготовленные изменения. Отслеживаемые — вернуть из индекса, неотслеживаемые —
 * удалить (git clean: только неотслеживаемые и не игнорируемые). Какие из путей какие,
 * решаем по свежему статусу, а не по слову UI.
 */
export async function discard(cwd: string, raw?: unknown): Promise<void> {
  const paths = checkPaths(raw);
  if (!paths?.length) throw new HttpError(400, "Нужны пути файлов");
  const root = await requireRoot(cwd);
  await serial(root, async () => {
    const st = parseStatus(await git(root, ["status", "--porcelain=v2", "-z", "--untracked-files=all"]));
    const want = new Set(paths);
    const untracked = st.unstaged!.filter((c) => c.status === "U" && want.has(c.path)).map((c) => c.path);
    const tracked = st.unstaged!.filter((c) => c.status !== "U" && want.has(c.path)).map((c) => c.path);
    for (const part of chunks(tracked)) await run(root, ["restore", "--worktree", "--", ...part]);
    for (const part of chunks(untracked)) await run(root, ["clean", "-f", "-q", "--", ...part]);
  });
}

export async function commit(cwd: string, body: GitCommitRequest): Promise<void> {
  const message = typeof body?.message === "string" ? body.message.trim() : "";
  if (!message) throw new HttpError(400, "Пустое сообщение коммита");
  const root = await requireRoot(cwd);
  await serial(root, async () => {
    if (body.all) await run(root, ["add", "-A"]);
    await run(root, ["commit", "-q", "-m", message]);
  });
}

/** push; у ветки без upstream — только с publish (push -u в origin или единственный remote). */
export async function push(cwd: string, publish = false): Promise<void> {
  const root = await requireRoot(cwd);
  await serial(root, async () => {
    const st = await gitStatus(root);
    if (!st.branch) throw new HttpError(409, "HEAD отсоединён (detached): отправлять нечего");
    if (st.upstream) return void (await runNet(root, ["push"]));
    if (!publish) throw new HttpError(409, `У ветки ${st.branch} нет upstream: опубликуйте её`);
    const remotes = (await gitMaybe(root, ["remote"]))?.split(/\r?\n/).filter(Boolean) ?? [];
    const remote = remotes.includes("origin") ? "origin" : remotes[0];
    if (!remote) throw new HttpError(409, "В репозитории нет remote: некуда отправлять");
    await runNet(root, ["push", "-u", remote, st.branch]);
  });
}

/** git pull с настройками человека (merge или rebase — как в его pull.rebase). */
export async function pull(cwd: string): Promise<void> {
  const root = await requireRoot(cwd);
  await serial(root, async () => {
    const st = await gitStatus(root);
    if (!st.upstream) throw new HttpError(409, "У ветки нет upstream: получать неоткуда");
    await runNet(root, ["pull"]);
  });
}
