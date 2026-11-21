import { HttpError } from "../http.ts";

/** git в папке: stdout без хвостовых переводов строк; ошибка — HttpError с текстом git. */
export async function git(
  cwd: string,
  args: string[],
  opts: { env?: Record<string, string>; status?: number } = {},
): Promise<string> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    env: { ...process.env, ...opts.env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new HttpError(opts.status ?? 500, `git ${args[0]}: ${err.trim() || `код ${code}`}`);
  return out.replace(/\s+$/, "");
}

/** То же, но null вместо ошибки (нет origin, не репозиторий и т.п.). */
export const gitMaybe = (cwd: string, args: string[]) => git(cwd, args).catch(() => null);

/**
 * Адрес репозитория без протокола, пользователя, .git и регистра: так совпадают
 * https://github.com/a/b.git, git@github.com:a/b и ssh://git@github.com/a/b.
 */
export function normalizeRemote(url: string): string {
  return url
    .trim()
    .replace(/^[a-z+]+:\/\//i, "")
    .replace(/^[^@/]+@/, "")
    .replace(/:(?!\d+\/)/, "/")
    .replace(/:\d+\//, "/")
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "")
    .toLowerCase();
}
