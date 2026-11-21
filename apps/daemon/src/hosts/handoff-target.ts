import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HandoffApplyRequest, HandoffApplyResponse, RepoInfo } from "@bram/protocol";
import { HttpError } from "../http.ts";
import { bramHome } from "../util/home.ts";
import { gitFolders } from "./folders.ts";
import { git, gitMaybe, normalizeRemote } from "./git.ts";

/**
 * Принимающая сторона переноса сессии (docs/design/hosts.md, «Перенос сессии ПК → VM»).
 * Код сюда уже приехал: демон ПК сделал `git push` снимка в refs/bram/handoff/<id>.
 */

/** Git-репозитории хоста с адресом origin: по нему демон ПК ищет папку для переноса. */
export async function listRepos(extra: string[]): Promise<RepoInfo[]> {
  const dirs = new Set(await gitFolders());
  // Проекты с сессиями тоже (вдруг лежат глубже, чем ищет gitFolders).
  for (const cwd of extra) {
    const top = await gitMaybe(cwd, ["rev-parse", "--show-toplevel"]);
    if (top) dirs.add(top);
  }
  const list = await Promise.all(
    [...dirs].map(async (cwd) => {
      const origin = await gitMaybe(cwd, ["remote", "get-url", "origin"]);
      return { cwd, origin: origin ?? undefined, key: origin ? normalizeRemote(origin) : undefined };
    }),
  );
  return list.sort((a, b) => a.cwd.localeCompare(b.cwd));
}

/**
 * Разложить снимок: ветка — на тот же коммит, что HEAD на ПК; правки из снимка — в рабочую
 * копию незакоммиченными (как были на ПК). Только в чистую рабочую копию и без потери
 * коммитов, которые есть лишь на этом хосте.
 */
export async function applyHandoff(req: HandoffApplyRequest): Promise<HandoffApplyResponse> {
  if (!/^[a-z0-9-]{4,64}$/.test(req.id)) throw new HttpError(400, "Некорректный id переноса");
  const dir = join(bramHome(), "handoffs", req.id);

  if (req.code) {
    const { cwd, ref, head, branch } = req.code;
    if (!ref.startsWith("refs/bram/handoff/")) throw new HttpError(400, "Некорректный ref");
    try {
      const dirty = await git(cwd, ["status", "--porcelain"]);
      if (dirty) {
        throw new HttpError(409, `На хосте в ${cwd} есть незакоммиченные изменения — разберись с ними или выбери другую папку`);
      }
      if (branch) {
        const current = await gitMaybe(cwd, ["rev-parse", "--verify", "-q", `refs/heads/${branch}`]);
        if (current && current !== head) {
          const behind = await gitMaybe(cwd, ["merge-base", "--is-ancestor", current, head]);
          if (behind === null) {
            throw new HttpError(409, `Ветка ${branch} на хосте содержит коммиты, которых нет на ПК — сначала синхронизируй её`);
          }
        }
        await git(cwd, ["checkout", "-q", "-B", branch, head]);
      } else {
        await git(cwd, ["checkout", "-q", "--detach", head]);
      }
      // Рабочая копия чистая: read-tree -u ставит файлы снимка (в т.ч. удаляет удалённые),
      // reset возвращает index к HEAD — правки остаются незакоммиченными, новые файлы — новыми.
      await git(cwd, ["read-tree", "-u", "--reset", ref]);
      await git(cwd, ["reset", "-q"]);
    } finally {
      // Служебный ref не нужен ни после успеха, ни после отказа.
      await gitMaybe(cwd, ["update-ref", "-d", ref]);
    }
  }

  mkdirSync(dir, { recursive: true });
  const transcriptPath = join(dir, "transcript.md");
  writeFileSync(transcriptPath, req.transcript);
  return { transcriptPath };
}
