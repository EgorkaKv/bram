/** Ошибка с HTTP-статусом: бросается из обработчиков, превращается в JSON-ответ. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * Защита локального демона от чужих веб-страниц.
 * Демон умеет запускать агентов с полными правами, поэтому любой сайт, открытый
 * в браузере, не должен иметь возможности дёрнуть его API (CSRF) или подменить
 * DNS на 127.0.0.1 (DNS rebinding).
 *  - Host обязан быть локальным.
 *  - Origin, если есть, обязан быть нашим UI: dev-сервер Vite (BRAM_UI_PORT, по умолчанию 5173),
 *    сам демон или окно Tauri.
 */
export function isTrustedRequest(req: Request, port: number): boolean {
  const host = req.headers.get("host");
  if (!host || !LOCAL_HOSTS.has(host.replace(/:\d+$/, ""))) return false;

  const origin = req.headers.get("origin");
  if (!origin) return true; // не браузерный запрос (curl, сам демон)
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol === "tauri:" || url.hostname === "tauri.localhost") return true;
  const okPort = url.port === (process.env.BRAM_UI_PORT ?? "5173") || url.port === String(port);
  return LOCAL_HOSTS.has(url.hostname) && okPort;
}

export async function readJson<T>(req: Request): Promise<T> {
  if (!req.headers.get("content-type")?.includes("application/json")) {
    throw new HttpError(415, "Ожидается application/json");
  }
  try {
    return (await req.json()) as T;
  } catch {
    throw new HttpError(400, "Некорректный JSON");
  }
}
