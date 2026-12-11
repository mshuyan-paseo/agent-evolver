/**
 * fix-r6-20261211 P8 items 2 & 5: agy executable absolute-path resolution and
 * account attribution for eligibility failures. Read-only with respect to user
 * configuration: never writes PATH, settings, or account material.
 */
import fs from "node:fs";
import path from "node:path";
import type { EvolverPaths } from "../paths.js";
import type { RuntimeMetadata } from "../types.js";
import { findExecutable } from "./proc.js";
import { readJson } from "./fs.js";

/**
 * Command to use at runtime for the antigravity adapter (P8 item 5): prefer the
 * absolute path recorded in runtime.json at install/doctor time (PATH-independent,
 * works in scheduled tasks). When no valid record exists, return the bare "agy"
 * and let execCliSync resolve it via PATH at spawn — this keeps unit tests that
 * mock execCli hermetic (resolution itself is exercised by resolveAgyExecutable).
 */
export function resolveAgyCommand(paths: EvolverPaths, env: NodeJS.ProcessEnv = process.env): string {
  const runtime = readJson<Partial<RuntimeMetadata>>(paths.runtimeFile, {});
  const recorded = runtime.agyExecPath;
  if (recorded) {
    try { if (fs.statSync(recorded).isFile()) return recorded; } catch { /* stale record; fall back to bare command */ }
  }
  return "agy";
}

/**
 * Resolve agy's absolute path so runtime does not depend on the (unreliable)
 * scheduled-task PATH. Prefers a PATH search (which on Linux returns the actual
 * wrapper script, e.g. ~/.local/bin/agy), then well-known install locations.
 * Returns null when agy cannot be located.
 */
export function resolveAgyExecutable(paths: EvolverPaths, env: NodeJS.ProcessEnv = process.env): string | null {
  const found = findExecutable("agy", { env });
  if (found) return found;
  const home = paths.homeDir;
  const localAppData = env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
  const candidates = [
    path.join(home, ".local", "bin", "agy"),
    path.join(localAppData, "agy", "bin", "agy.EXE"),
    path.join(localAppData, "agy", "bin", "agy.exe"),
    path.join(localAppData, "Programs", "agy", "agy.EXE"),
    path.join(home, ".agy", "bin", "agy"),
  ];
  for (const candidate of candidates) {
    try { if (fs.statSync(candidate).isFile()) return candidate; } catch { /* keep looking */ }
  }
  return null;
}

/** Directory holding agy CLI logs (cli-<YYYYMMDD_HHMMSS>.log). */
export function agyCliLogDir(paths: EvolverPaths, env: NodeJS.ProcessEnv = process.env): string {
  const rel = env.ANTIGRAVITY_CONFIG_REL_DIR ?? ".gemini";
  return path.join(paths.homeDir, rel, "antigravity-cli", "log");
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const AUTH_EMAIL_RE = /applyAuthResult:\s*email=([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/;

/** Parse a cli-<YYYYMMDD_HHMMSS>.log filename into a local Date, or null. */
function logFileTime(name: string): Date | null {
  const m = /^cli-(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})\.log$/.exec(name);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  const date = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
  return Number.isFinite(date.getTime()) ? date : null;
}

/**
 * Attribute the account for an eligibility failure (P8 item 2), in order:
 *   1. an email present in stderr;
 *   2. the single agy cli.log file within this run's time window
 *      (applyAuthResult: email=...);
 *   3. "当前账号" when neither is available (never guess).
 * Only the one log file matching the run start time is read.
 */
export function resolveAgyAccount(
  paths: EvolverPaths,
  startedAt: Date,
  stderr: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const fromStderr = EMAIL_RE.exec(stderr);
  if (fromStderr) return fromStderr[0];
  const dir = agyCliLogDir(paths, env);
  let names: string[];
  try { names = fs.readdirSync(dir); } catch { return "当前账号"; }
  const startMs = startedAt.getTime();
  // The agy log is created at run start; pick the single closest file within a
  // bounded window (10 minutes) so a stale log is never attributed to this run.
  let best: { name: string; delta: number } | null = null;
  for (const name of names) {
    const time = logFileTime(name);
    if (!time) continue;
    const delta = Math.abs(time.getTime() - startMs);
    if (delta <= 10 * 60 * 1000 && (!best || delta < best.delta)) best = { name, delta };
  }
  if (!best) return "当前账号";
  let text: string;
  try { text = fs.readFileSync(path.join(dir, best.name), "utf8"); } catch { return "当前账号"; }
  const matches = [...text.matchAll(new RegExp(AUTH_EMAIL_RE.source, "g"))];
  const last = matches.at(-1);
  return last ? last[1]! : "当前账号";
}
