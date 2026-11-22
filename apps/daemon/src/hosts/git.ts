import { HttpError } from "../http.ts";

/** git в папке: stdout без хвостовых переводов строк; ошибка — HttpError с текстом git. */
export async function git(
  cwd: string,
  args: string[],
  opts: { env?: Record<string, string>; status?: number; timeoutMs?: number } = {},
): Promise<string> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    env: { ...process.env, ...opts.env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  // Сетевые команды могут повиснуть на окне ввода логина (credential manager):
  // терминала у демона нет, так что лучше оборвать и сказать об этом.
  let timedOut = false;
  const timer = opts.timeoutMs
    ? setTimeout(() => {
        timedOut = true;
        proc.kill();
      }, opts.timeoutMs)
    : undefined;
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]).finally(() => clearTimeout(timer));
  if (timedOut) {
    throw new HttpError(
      504,
      `git ${args[0]}: нет ответа за ${Math.round(opts.timeoutMs! / 1000)} с — возможно, git ждёт ввода логина. Выполните команду в терминале.`,
    );
  }
  if (code !== 0) {
    // Часть причин git пишет в stdout (CONFLICT при pull, «nothing to commit»).
    const why = [err.trim(), out.trim()].filter(Boolean).join("\n") || `код ${code}`;
    throw new HttpError(opts.status ?? 500, `git ${args[0]}: ${why}`);
  }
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
