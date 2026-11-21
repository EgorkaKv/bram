import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Папка собственных данных Bram (~/.bram, переопределяется BRAM_HOME). */
export function bramHome(): string {
  const dir = process.env.BRAM_HOME ?? join(homedir(), ".bram");
  mkdirSync(dir, { recursive: true });
  return dir;
}
