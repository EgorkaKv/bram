import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, parse } from "node:path";
import type { McpProjectStatus, McpServerInfo, McpServerState } from "@bram/protocol";
import { HttpError } from "../../http.ts";
import { executableOption, loadClaudeSdk } from "./sdk.ts";

/**
 * MCP-серверы проекта Claude Code: статус, вкл/выкл и одобрение серверов `.mcp.json`
 * (docs/reference/claude-code-and-acp.md, «Форк сессии и управление MCP»).
 *
 * Статус и вкл/выкл — через пустой headless `query()` SDK в папке проекта (как usage.ts):
 * CLI сам поднимает серверы и отвечает на `mcp_status` / `mcp_toggle`, модель не
 * вызывается. Процесс живёт только на время запроса.
 *
 * Одобрение. В SDK/ACP-режиме CLI считает неодобренный сервер `.mcp.json` одобренным
 * (ветка `non_interactive`) и запускает его команду без вопроса. Поэтому демон сам
 * вычисляет, какие серверы ещё ждут решения (`.mcp.json` от cwd вверх + настройки через
 * SDK `resolveSettings`, тот же движок слияния, что у CLI), и передаёт их CLI как
 * отклонённые в слое flag-настроек (`settings.disabledMcpjsonServers`): и сессиям
 * (через `_meta.claudeCode.options.settings`), и headless-опросу. Файлы настроек это не
 * трогает. Решение человека пишется туда же, где его хранит CLI:
 * `enabledMcpjsonServers` / `disabledMcpjsonServers` в `.claude/settings.local.json`.
 */

const SETTING_SOURCES = ["user", "project", "local"] as const;
/** Сколько ждать, пока все серверы перестанут быть pending. */
const SETTLE_MS = 15_000;
const POLL_MS = 300;

interface RawStatus {
  name: string;
  status: string;
  error?: string;
  scope?: string;
  tools?: { name: string }[];
}

interface McpQuery {
  mcpServerStatus(): Promise<RawStatus[]>;
  toggleMcpServer(name: string, enabled: boolean): Promise<void>;
  close(): void;
}

interface ResolvedSettings {
  effective: Record<string, unknown>;
  sources: { source: string; path?: string; settings: Record<string, unknown> }[];
}

interface Sdk {
  query(args: { prompt: AsyncIterable<never>; options: Record<string, unknown> }): McpQuery;
  resolveSettings(opts: { cwd: string; settingSources: readonly string[] }): Promise<ResolvedSettings>;
}

type ServerConfig = Record<string, unknown>;

/**
 * Серверы `.mcp.json` проекта, как их собирает CLI: файлы от корня диска (не включая
 * его) до cwd, ближний к cwd перекрывает дальний. Битый файл CLI пропускает — и мы.
 */
export async function projectServers(cwd: string): Promise<Map<string, ServerConfig>> {
  const dirs: string[] = [];
  const { root } = parse(cwd);
  for (let dir = cwd; dir !== root && dir !== dirname(dir); dir = dirname(dir)) dirs.push(dir);
  const out = new Map<string, ServerConfig>();
  for (const dir of dirs.reverse()) {
    const raw = await readFile(join(dir, ".mcp.json"), "utf8").catch(() => null);
    if (raw === null) continue;
    try {
      const servers = (JSON.parse(raw) as { mcpServers?: unknown }).mcpServers;
      if (servers && typeof servers === "object") {
        for (const [name, config] of Object.entries(servers)) {
          if (config && typeof config === "object") out.set(name, config as ServerConfig);
        }
      }
    } catch {
      console.warn(`mcp: ${join(dir, ".mcp.json")} — не JSON, пропущен`);
    }
  }
  return out;
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

interface Approvals {
  state(name: string): "approved" | "rejected" | "awaiting";
  /** Путь к .claude/settings.local.json проекта (как его читает CLI). */
  localPath: string;
}

async function approvals(cwd: string): Promise<Approvals> {
  const { resolveSettings } = await loadClaudeSdk<Sdk>();
  const resolved = await resolveSettings({ cwd, settingSources: SETTING_SOURCES });
  const eff = resolved.effective;
  const enabled = strings(eff.enabledMcpjsonServers);
  const disabled = strings(eff.disabledMcpjsonServers);
  const all = eff.enableAllProjectMcpServers === true;
  return {
    // Порядок как у CLI: отклонение сильнее одобрения.
    state: (name) => (disabled.includes(name) ? "rejected" : all || enabled.includes(name) ? "approved" : "awaiting"),
    localPath:
      resolved.sources.find((s) => s.source === "local")?.path ?? join(cwd, ".claude", "settings.local.json"),
  };
}

/**
 * Серверы `.mcp.json`, которые ещё ждут решения человека. Если настройки прочитать не
 * удалось — все серверы `.mcp.json` (лучше не запустить, чем запустить без спроса).
 */
export async function awaitingApproval(cwd: string): Promise<string[]> {
  const servers = [...(await projectServers(cwd)).keys()];
  if (!servers.length) return [];
  try {
    const a = await approvals(cwd);
    return servers.filter((n) => a.state(n) === "awaiting");
  } catch (err) {
    console.warn(`mcp: настройки ${cwd} не прочитаны (${errorMessage(err)}), все серверы .mcp.json считаю неодобренными`);
    return servers;
  }
}

/** flag-настройки, с которыми CLI не запустит неодобренные серверы. */
export function blockSettings(names: string[]): Record<string, unknown> {
  return names.length ? { disabledMcpjsonServers: names } : {};
}

/** Что будет запущено: команда (stdio) или адрес без query (http/sse). Без env и заголовков. */
function launchOf(config: ServerConfig): string | undefined {
  if (typeof config.command === "string") return [config.command, ...strings(config.args)].join(" ");
  if (typeof config.url === "string") {
    try {
      const u = new URL(config.url);
      return `${u.origin}${u.pathname}`;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

const KNOWN: ReadonlySet<string> = new Set(["connected", "failed", "needs-auth", "pending", "disabled"]);

function normalize(raw: RawStatus[]): McpServerInfo[] {
  return raw.map((s) => ({
    name: s.name,
    scope: s.scope,
    state: (KNOWN.has(s.status) ? s.status : "failed") as McpServerState,
    error: s.error || undefined,
    tools: (s.tools ?? []).map((t) => t.name),
  }));
}

/**
 * Пустой headless CLI в папке проекта: хуки выключены, лог не пишется, неодобренные
 * серверы `.mcp.json` отклонены flag-настройкой. Закрывается сразу после fn.
 */
async function withHeadless<T>(cwd: string, fn: (q: McpQuery) => Promise<T>): Promise<T> {
  const blocked = await awaitingApproval(cwd);
  const { query } = await loadClaudeSdk<Sdk>();
  let release!: () => void;
  const hold = new Promise<IteratorResult<never>>((r) => (release = () => r({ done: true, value: undefined })));
  const noInput: AsyncIterable<never> = { [Symbol.asyncIterator]: () => ({ next: () => hold }) };
  const q = query({
    prompt: noInput,
    options: {
      cwd,
      persistSession: false,
      settingSources: [...SETTING_SOURCES],
      settings: { disableAllHooks: true, ...blockSettings(blocked) },
      ...executableOption(),
    },
  });
  try {
    return await fn(q);
  } finally {
    release();
    q.close();
  }
}

/** Опрашивать статус, пока не исчезнут pending (не дольше SETTLE_MS). */
async function settle(q: McpQuery): Promise<RawStatus[]> {
  const until = Date.now() + SETTLE_MS;
  for (;;) {
    const list = await q.mcpServerStatus();
    if (!list.some((s) => s.status === "pending") || Date.now() > until) return list;
    await Bun.sleep(POLL_MS);
  }
}

interface Checked {
  servers: McpServerInfo[];
  checkedAt?: string;
  error?: string;
}

/** Кеш статуса по проектам и очередь операций: одна headless-операция на проект за раз. */
export class ClaudeMcp {
  private readonly cache = new Map<string, Checked>();
  private readonly chains = new Map<string, Promise<unknown>>();

  /** fresh — опросить CLI заново; иначе кеш (если он есть) плюс свежие одобрения. */
  async status(cwd: string, fresh = false): Promise<McpProjectStatus> {
    if (fresh || !this.cache.has(key(cwd))) await this.serial(cwd, () => this.check(cwd));
    return this.assemble(cwd);
  }

  async toggle(cwd: string, name: string, enabled: boolean): Promise<McpProjectStatus> {
    if (typeof name !== "string" || !name || typeof enabled !== "boolean") {
      throw new HttpError(400, "Нужны name и enabled");
    }
    let failed: string | undefined;
    await this.serial(cwd, () =>
      this.check(cwd, async (q) => {
        // CLI сам запишет disabledMcpServers в ~/.claude.json (projects[cwd]).
        await q.toggleMcpServer(name, enabled).catch((err: unknown) => void (failed = errorMessage(err)));
      }),
    );
    const err = failed ?? this.cache.get(key(cwd))?.error;
    if (err) throw new HttpError(400, err);
    return this.assemble(cwd);
  }

  /** Одобрить / отклонить сервер `.mcp.json`; после одобрения — сразу опросить (подключить). */
  async approve(cwd: string, name: string, approve: boolean): Promise<McpProjectStatus> {
    if (typeof name !== "string" || !name || typeof approve !== "boolean") {
      throw new HttpError(400, "Нужны name и approve");
    }
    if (!(await projectServers(cwd)).has(name)) throw new HttpError(404, `В .mcp.json нет сервера «${name}»`);
    await this.serial(cwd, async () => {
      const a = await approvals(cwd);
      await writeApproval(a.localPath, name, approve);
      const now = (await approvals(cwd)).state(name);
      if (approve && now !== "approved") {
        throw new HttpError(409, `«${name}» отклонён в других настройках (user или project): одобрение в local не действует`);
      }
      if (approve) await this.check(cwd);
    });
    return this.assemble(cwd);
  }

  private serial<T>(cwd: string, fn: () => Promise<T>): Promise<T> {
    const k = key(cwd);
    const run = (this.chains.get(k) ?? Promise.resolve()).catch(() => {}).then(fn);
    this.chains.set(k, run);
    return run;
  }

  /** Опрос CLI (после необязательного действия) в кеш; ошибка — в поле error. */
  private async check(cwd: string, action?: (q: McpQuery) => Promise<void>): Promise<void> {
    const prev = this.cache.get(key(cwd));
    try {
      const raw = await withHeadless(cwd, async (q) => {
        await action?.(q);
        return settle(q);
      });
      this.cache.set(key(cwd), { servers: normalize(raw), checkedAt: new Date().toISOString() });
    } catch (err) {
      this.cache.set(key(cwd), { servers: prev?.servers ?? [], checkedAt: prev?.checkedAt, error: errorMessage(err) });
    }
  }

  /** Ответ CLI плюс серверы `.mcp.json`, которые CLI не видит (ждут решения или отклонены). */
  private async assemble(cwd: string): Promise<McpProjectStatus> {
    const checked = this.cache.get(key(cwd)) ?? { servers: [] };
    const mcpjson = await projectServers(cwd);
    let a: Approvals | undefined;
    try {
      a = mcpjson.size ? await approvals(cwd) : undefined;
    } catch {
      a = undefined;
    }
    const decisions: McpServerInfo[] = [];
    const hidden = new Set<string>();
    for (const [name, config] of mcpjson) {
      const state = a ? a.state(name) : "awaiting";
      if (state === "approved") continue;
      hidden.add(name);
      decisions.push({
        name,
        scope: "project",
        state: state === "rejected" ? "rejected" : "awaiting-approval",
        tools: [],
        launch: launchOf(config),
      });
    }
    // Сервер мог быть одобрен при опросе и отклонён после — CLI его уже не запустит.
    const live = checked.servers.filter((s) => !(s.scope === "project" && hidden.has(s.name)));
    return { cwd, servers: [...decisions, ...live], checkedAt: checked.checkedAt, error: checked.error };
  }
}

/**
 * Записать решение в `.claude/settings.local.json`: имя — в один список, из другого —
 * убрать; остальное содержимое файла сохраняется. Битый JSON не перезаписываем.
 */
async function writeApproval(path: string, name: string, approve: boolean): Promise<void> {
  let data: Record<string, unknown> = {};
  const raw = await readFile(path, "utf8").catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return null;
    throw err;
  });
  if (raw !== null && raw.trim()) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("не объект");
      data = parsed as Record<string, unknown>;
    } catch {
      throw new HttpError(409, `${path}: не JSON-объект, исправьте файл вручную`);
    }
  }
  const [to, from] = approve
    ? ["enabledMcpjsonServers", "disabledMcpjsonServers"]
    : ["disabledMcpjsonServers", "enabledMcpjsonServers"];
  const add = strings(data[to]);
  if (!add.includes(name)) data[to] = [...add, name];
  if (Array.isArray(data[from])) {
    const rest = strings(data[from]).filter((n) => n !== name);
    if (rest.length) data[from] = rest;
    else delete data[from];
  }
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  await rename(tmp, path);
}

const key = (cwd: string) => (process.platform === "win32" ? cwd.toLowerCase() : cwd);

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
