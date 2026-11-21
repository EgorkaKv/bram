import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { PROTOCOL_VERSION, type HostIdentity } from "@bram/protocol";
import { bramHome } from "../util/home.ts";

const VERSION = "0.1.0";

/**
 * Кто этот демон: ~/.bram/host.json, создаётся при первом запуске.
 * id стабилен и уникален: по нему UI на другой машине отличает наши проекты от своих.
 */
export function loadIdentity(dir = bramHome()): HostIdentity {
  const path = join(dir, "host.json");
  let saved: { id?: string; name?: string } = {};
  try {
    saved = JSON.parse(readFileSync(path, "utf8")) as typeof saved;
  } catch {
    // нет файла — создадим
  }
  if (!saved.id || !/^[a-z0-9]{4,32}$/.test(saved.id)) {
    saved = { id: crypto.randomUUID().replace(/-/g, "").slice(0, 12), name: saved.name ?? hostname() };
    writeFileSync(`${path}.tmp`, JSON.stringify(saved, null, 2));
    renameSync(`${path}.tmp`, path);
  }
  return {
    hostId: saved.id!,
    name: saved.name ?? hostname(),
    platform: process.platform,
    version: VERSION,
    protocol: PROTOCOL_VERSION,
  };
}
