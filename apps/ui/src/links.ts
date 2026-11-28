/**
 * Ссылки не должны уводить окно Bram: у Edge `--app` и окна Tauri нет кнопки «назад».
 *
 * - http/https/mailto — наружу: в Tauri через плагин opener (системный браузер), в браузере
 *   `target="_blank"` (Edge `--app` открывает такие ссылки в обычном окне браузера).
 * - Ссылки на файлы (`[x](src/a.ts#L42)`, `c:\…`, `file://…`) ловит тот, кто знает папку
 *   проекта (лента сессии, `fileLinkOf` + `resolveInside`) и открывает во встроенном редакторе.
 * - Всё остальное (относительные пути, якоря, чужие схемы) просто гасится: даже якорь
 *   меняет историю, а «назад» в Bram переключает сессию на пульт.
 *
 * Один обработчик на window (фаза всплытия): срабатывает после делегированных обработчиков
 * Solid на document, поэтому то, что они уже обработали (preventDefault), не трогает.
 */

const isTauri = "__TAURI_INTERNALS__" in window;
const EXTERNAL = /^(https?:|mailto:)/i;
const DRIVE = /^[a-zA-Z]:[\\/]/;
const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

/** Открыть адрес вне окна Bram. */
export function openExternal(url: string): void {
  if (isTauri) {
    import("@tauri-apps/plugin-opener")
      .then((o) => o.openUrl(url))
      .catch((err: unknown) => console.warn("opener:", err));
    return;
  }
  if (/^mailto:/i.test(url)) location.href = url; // почтовый клиент; страница остаётся
  else window.open(url, "_blank", "noopener,noreferrer");
}

const anchorOf = (e: Event) => (e.target instanceof Element ? e.target.closest("a[href]") : null);

export function installLinkGuard(): void {
  const guard = (e: MouseEvent) => {
    const a = anchorOf(e);
    if (!a || e.defaultPrevented) return;
    const href = a.getAttribute("href") ?? "";
    if (EXTERNAL.test(href)) {
      if (isTauri) {
        e.preventDefault();
        if (e.type === "click") openExternal(href);
        return;
      }
      // Браузер: штатное поведение, только в новом окне (учитывает Ctrl/Shift/среднюю кнопку).
      if (!/^mailto:/i.test(href)) {
        a.setAttribute("target", "_blank");
        a.setAttribute("rel", "noopener noreferrer");
      }
      return;
    }
    e.preventDefault();
  };
  window.addEventListener("click", guard);
  window.addEventListener("auxclick", guard);
}

export interface FileLink {
  /** Путь как в ссылке: относительный или абсолютный. */
  path: string;
  line?: number;
}

/** Ссылка на файл из события клика (`<a href>` в Markdown), иначе null. */
export function fileLinkAt(e: MouseEvent): FileLink | null {
  const href = anchorOf(e)?.getAttribute("href");
  return href ? fileLinkOf(href) : null;
}

/** `src/a.ts#L42`, `src/a.ts:42`, `c:\x\a.ts`, `/home/a.ts`, `file:///c:/a.ts` → путь и строка. */
export function fileLinkOf(href: string): FileLink | null {
  let s = href.trim();
  if (!s || s.startsWith("#")) return null;
  if (/^file:/i.test(s)) {
    s = s.replace(/^file:\/*/i, "");
    if (!DRIVE.test(s)) s = `/${s}`;
  } else if (!DRIVE.test(s) && SCHEME.test(s)) return null;

  let line: number | undefined;
  const hash = s.indexOf("#");
  if (hash >= 0) {
    const m = /^#L(\d+)/.exec(s.slice(hash));
    if (m) line = Number(m[1]);
    s = s.slice(0, hash);
  }
  const query = s.indexOf("?");
  if (query >= 0) s = s.slice(0, query);
  try {
    s = decodeURIComponent(s);
  } catch {
    // оставить как есть
  }
  const pos = /^(.+?):(\d+)(?::\d+)?$/.exec(s);
  if (pos && !/^[a-zA-Z]$/.test(pos[1]!)) {
    s = pos[1]!;
    line ??= Number(pos[2]);
  }
  return s ? { path: s, line } : null;
}

/**
 * Абсолютный путь `path` (относительный — от `base`), если он внутри папки `base`; иначе null.
 * Разделитель и регистр — по виду `base` (Windows-путь с диском или `\` — без учёта регистра).
 */
export function resolveInside(base: string, path: string): string | null {
  const win = DRIVE.test(base) || base.includes("\\");
  const sep = win ? "\\" : "/";
  const absolute = DRIVE.test(path) || path.startsWith("/") || path.startsWith("\\");
  const parts: string[] = [];
  for (const p of (absolute ? path : `${base}${sep}${path}`).split(/[\\/]+/)) {
    if (p === "" || p === ".") continue;
    if (p === "..") parts.pop();
    else parts.push(p);
  }
  const full = win ? parts.join(sep) : `/${parts.join(sep)}`;
  const root = (win ? base.replace(/\//g, "\\") : base).replace(/[\\/]+$/, "");
  const norm = (x: string) => (win ? x.toLowerCase() : x);
  return norm(full).startsWith(norm(root) + sep) ? full : null;
}
