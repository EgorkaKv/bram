import * as acp from "@agentclientprotocol/sdk";
import type { AgentLauncher } from "./launchers.ts";

const STDERR_TAIL = 4_000;

export interface AgentProcessHandlers {
  onUpdate(notification: acp.SessionNotification): void;
  onPermission(request: acp.RequestPermissionRequest, signal: AbortSignal): Promise<acp.RequestPermissionResponse>;
  /** Процесс агента умер: все его сессии больше не управляются. */
  onExit(reason: string): void;
}

/**
 * Один процесс ACP-агента. Внутри — сколько угодно сессий в разных папках.
 * Стартует лениво при первом обращении и перезапускается после падения.
 */
export class AcpAgentProcess {
  private ready?: Promise<acp.ClientContext>;
  private proc?: ReturnType<typeof Bun.spawn>;
  private caps?: acp.AgentCapabilities;

  constructor(
    private readonly launcher: AgentLauncher,
    private readonly handlers: AgentProcessHandlers,
  ) {}

  /** Контекст для вызова методов агента; запускает процесс, если нужно. */
  agent(): Promise<acp.ClientContext> {
    this.ready ??= this.start().catch((err) => {
      this.ready = undefined;
      this.proc?.kill();
      throw err;
    });
    return this.ready;
  }

  /** Возможности агента из ответа initialize (запускает процесс, если нужно). */
  async capabilities(): Promise<acp.AgentCapabilities | undefined> {
    await this.agent();
    return this.caps;
  }

  dispose(): void {
    this.proc?.kill();
  }

  private async start(): Promise<acp.ClientContext> {
    const cmd = this.launcher.command();
    const proc = Bun.spawn({
      cmd,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, ...this.launcher.env },
    });
    this.proc = proc;

    let stderrTail = "";
    void (async () => {
      const decoder = new TextDecoder();
      for await (const chunk of proc.stderr) {
        const text = decoder.decode(chunk);
        stderrTail = (stderrTail + text).slice(-STDERR_TAIL);
        if (process.env.BRAM_DEBUG) process.stderr.write(`[${this.launcher.agent}] ${text}`);
      }
    })();

    const writable = new WritableStream<Uint8Array>({
      write(chunk) {
        proc.stdin.write(chunk);
        proc.stdin.flush();
      },
      close() {
        proc.stdin.end();
      },
    });

    const app = acp
      .client({ name: "bram" })
      .onNotification("session/update", ({ params }) => this.handlers.onUpdate(params))
      .onRequest("session/request_permission", ({ params, signal }) =>
        this.handlers.onPermission(params, signal),
      );
    const conn = app.connect(acp.ndJsonStream(writable, proc.stdout));

    void proc.exited.then((code) => {
      if (this.proc !== proc) return;
      this.ready = undefined;
      this.proc = undefined;
      conn.close();
      const tail = stderrTail.trim().split("\n").slice(-3).join("\n");
      this.handlers.onExit(`Процесс агента завершился (код ${code})${tail ? `: ${tail}` : ""}`);
    });

    const init = await conn.agent.request("initialize", {
      protocolVersion: acp.PROTOCOL_VERSION,
      // Файлы и терминал агент берёт сам: демон не проксирует их через ACP.
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: "bram", version: "0.1.0" },
    });
    this.caps = init.agentCapabilities ?? undefined;
    return conn.agent;
  }
}
