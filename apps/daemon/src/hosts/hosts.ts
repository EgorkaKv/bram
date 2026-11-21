import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HostIdentity, HostInfo, HostStatus, ServerEvent } from "@bram/protocol";
import { HttpError } from "../http.ts";
import { bramHome } from "../util/home.ts";

/**
 * Удалённые хосты (docs/design/hosts.md): демон ПК держит до каждого SSH-туннель
 * и проксирует к нему /api/* и /ws. Список — ~/.bram/hosts.json:
 *   [{ "name": "VM", "ssh": "hetzner", "port": 4317, "policy": "full" }]
 * ssh — алиас из ~/.ssh/config (ключи и пользователь там). Доверие в одну сторону:
 * ПК ходит на хост, хост к ПК — нет.
 */

interface HostConfig {
  name: string;
  ssh: string;
  /** Порт демона на хосте. */
  port?: number;
  policy?: "ask" | "full";
  /** id удалённого демона: запоминаем, чтобы UI узнавал хост и пока он офлайн. */
  id?: string;
}

const POLL_ONLINE_MS = 10_000;
const POLL_CONNECTING_MS = 1_000;
const MAX_BACKOFF_MS = 60_000;

class Remote {
  status: HostStatus = "connecting";
  error?: string;
  identity?: HostIdentity;
  localPort = 0;
  private proc?: ReturnType<typeof Bun.spawn>;
  private pollTimer?: ReturnType<typeof setTimeout>;
  private restartTimer?: ReturnType<typeof setTimeout>;
  private backoff = 2_000;
  private stderr = "";
  private disposed = false;

  constructor(
    readonly cfg: HostConfig,
    private readonly changed: (r: Remote) => void,
  ) {}

  get hostId(): string {
    return this.identity?.hostId ?? this.cfg.id ?? "";
  }

  info(): HostInfo {
    return {
      name: this.cfg.name,
      hostId: this.hostId,
      status: this.status,
      error: this.error,
      policy: this.cfg.policy ?? "full",
      protocol: this.identity?.protocol,
      platform: this.identity?.platform,
    };
  }

  async start(): Promise<void> {
    if (this.disposed) return;
    this.localPort = freePort();
    this.stderr = "";
    this.set("connecting");
    const proc = Bun.spawn(
      [
        "ssh",
        "-N",
        "-o", "ExitOnForwardFailure=yes",
        "-o", "ServerAliveInterval=15",
        "-o", "ServerAliveCountMax=3",
        "-o", "BatchMode=yes",
        "-o", "ConnectTimeout=15",
        "-L", `127.0.0.1:${this.localPort}:127.0.0.1:${this.cfg.port ?? 4317}`,
        this.cfg.ssh,
      ],
      { stdin: "ignore", stdout: "ignore", stderr: "pipe", windowsHide: true },
    );
    this.proc = proc;
    void this.readStderr(proc.stderr as ReadableStream<Uint8Array>);
    void proc.exited.then((code) => this.onExit(proc, code));
    this.poll(POLL_CONNECTING_MS);
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.pollTimer);
    clearTimeout(this.restartTimer);
    this.proc?.kill();
  }

  private async readStderr(stream: ReadableStream<Uint8Array>): Promise<void> {
    const decoder = new TextDecoder();
    for await (const chunk of stream) this.stderr = (this.stderr + decoder.decode(chunk)).slice(-2_000);
  }

  private onExit(proc: ReturnType<typeof Bun.spawn>, code: number): void {
    if (proc !== this.proc || this.disposed) return;
    clearTimeout(this.pollTimer);
    const text = this.stderr.trim().split(/\r?\n/).filter(Boolean).pop();
    this.set("error", text ? `ssh: ${text}` : `ssh завершился (код ${code})`);
    this.restartTimer = setTimeout(() => void this.start(), this.backoff);
    this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
  }

  /** Живость — по ответу демона на хосте: ssh может быть жив, а демон нет. */
  private poll(delay: number): void {
    clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(async () => {
      try {
        const res = await fetch(`http://127.0.0.1:${this.localPort}/api/host`, {
          signal: AbortSignal.timeout(5_000),
        });
        if (!res.ok) throw new Error(`демон на хосте ответил ${res.status}`);
        this.identity = (await res.json()) as HostIdentity;
        this.backoff = 2_000;
        this.set("online");
        this.poll(POLL_ONLINE_MS);
      } catch {
        // Пока ssh поднимается, соединение отклоняется — это ещё «connecting».
        if (this.status === "online") this.set("offline", "демон на хосте не отвечает");
        else if (this.status === "connecting" && this.stderr.trim()) {
          // ssh пишет в stderr только при проблемах (или баннер) — покажем, что есть.
          this.error = this.stderr.trim().split(/\r?\n/).pop();
        }
        this.poll(this.status === "online" || this.status === "offline" ? POLL_ONLINE_MS / 2 : POLL_CONNECTING_MS);
      }
    }, delay);
  }

  private set(status: HostStatus, error?: string): void {
    if (this.status === status && this.error === error) return;
    this.status = status;
    this.error = error;
    this.changed(this);
  }
}

export class RemoteHosts {
  private readonly path: string;
  private readonly remotes: Remote[] = [];

  constructor(
    private readonly publish: (event: ServerEvent) => void,
    dir = bramHome(),
  ) {
    this.path = join(dir, "hosts.json");
  }

  start(): void {
    for (const cfg of this.load()) {
      const remote = new Remote(cfg, (r) => this.onChanged(r));
      this.remotes.push(remote);
      void remote.start();
    }
  }

  list(): HostInfo[] {
    return this.remotes.map((r) => r.info());
  }

  dispose(): void {
    for (const r of this.remotes) r.dispose();
  }

  /** /h/<hostId>/api/* → /api/* удалённого демона. Только /api: статику и /mcp не отдаём. */
  async proxyHttp(req: Request, hostId: string, path: string): Promise<Response> {
    if (!path.startsWith("/api/")) throw new HttpError(404, "not found");
    const remote = this.online(hostId);
    const search = new URL(req.url).search;
    // Без Origin и с локальным Host: для удалённого демона это локальный не-браузерный клиент.
    const headers = new Headers();
    for (const name of ["content-type", "accept"]) {
      const v = req.headers.get(name);
      if (v) headers.set(name, v);
    }
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const res = await fetch(`http://127.0.0.1:${remote.localPort}${path}${search}`, {
      method: req.method,
      headers,
      body: hasBody ? await req.arrayBuffer() : undefined,
      redirect: "manual",
    }).catch(() => {
      throw new HttpError(502, `Хост ${remote.cfg.name} не отвечает`);
    });
    return new Response(res.body, {
      status: res.status,
      headers: { "content-type": res.headers.get("content-type") ?? "application/octet-stream" },
    });
  }

  /** Запрос самого демона ПК к демону хоста (перенос сессии и т.п.). */
  async call<T>(hostId: string, path: string, body?: unknown): Promise<T> {
    const remote = this.online(hostId);
    const res = await fetch(`http://127.0.0.1:${remote.localPort}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).catch(() => {
      throw new HttpError(502, `Хост ${remote.cfg.name} не отвечает`);
    });
    const text = await res.text();
    if (!res.ok) {
      let message = text;
      try {
        message = (JSON.parse(text) as { error?: string }).error ?? text;
      } catch {
        // не JSON
      }
      throw new HttpError(res.status, `${remote.cfg.name}: ${message}`);
    }
    return JSON.parse(text) as T;
  }

  /** ssh-алиас и имя хоста (для git push прямо на хост). */
  target(hostId: string): { ssh: string; name: string } {
    const remote = this.online(hostId);
    return { ssh: remote.cfg.ssh, name: remote.cfg.name };
  }

  /** Адрес WebSocket удалённого демона через туннель; null — хост недоступен. */
  wsTarget(hostId: string): string | null {
    const remote = this.remotes.find((r) => r.hostId === hostId && r.status === "online");
    return remote ? `ws://127.0.0.1:${remote.localPort}/ws` : null;
  }

  private online(hostId: string): Remote {
    const remote = this.remotes.find((r) => r.hostId === hostId);
    if (!remote) throw new HttpError(404, "Хост не найден");
    if (remote.status !== "online") throw new HttpError(503, `Хост ${remote.cfg.name} недоступен`);
    return remote;
  }

  private onChanged(remote: Remote): void {
    const id = remote.identity?.hostId;
    if (id && remote.cfg.id !== id) {
      remote.cfg.id = id;
      this.save();
    }
    this.publish({ type: "hosts-changed", hosts: this.list() });
  }

  private load(): HostConfig[] {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.path, "utf8"));
      if (!Array.isArray(parsed)) return [];
      return (parsed as HostConfig[]).filter((h) => h && typeof h.name === "string" && typeof h.ssh === "string");
    } catch {
      return []; // нет файла — удалённых хостов нет
    }
  }

  private save(): void {
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.remotes.map((r) => r.cfg), null, 2));
    renameSync(tmp, this.path);
  }
}

/** Свободный локальный порт для туннеля. */
function freePort(): number {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = probe.port;
  probe.stop(true);
  return port;
}
