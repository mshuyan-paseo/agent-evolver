import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { EvolverPaths } from "../../paths.js";
import { writeFileAtomic } from "../../utils/fs.js";
import { isSamePath, isWindows } from "../../utils/platform.js";
import type { ActiveSchedulerBackend, SchedulerOptions } from "./types.js";

export const SCHEDULER_TRIGGER = ["--trigger", "scheduler"] as const;

/** Every external scheduler command must be bounded so a hung daemon cannot freeze the CLI. */
export const DEFAULT_EXEC_TIMEOUT_MS = 10_000;

export const DOW_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function isSandboxedHome(paths: EvolverPaths): boolean {
  const home = path.resolve(paths.homeDir);
  const hostHome = path.resolve(os.homedir());
  // Scheduled production jobs also set AGENT_EVOLVER_TEST_HOME to their real home.
  // A backslash is a literal filename character on POSIX, not a separator.
  return isWindows() ? !isSamePath(home, hostHome) : home !== hostHome;
}

export function allowHostScheduler(paths: EvolverPaths, opts?: SchedulerOptions): boolean {
  return !isSandboxedHome(paths) || Boolean(opts?.allowHostSchedulerInSandbox) ||
    process.env.AGENT_EVOLVER_ALLOW_SANDBOX_HOST_SCHEDULER === "1";
}

export function requireExecutor<T>(
  provided: T | undefined,
  fallback: T,
  paths: EvolverPaths,
  opts: SchedulerOptions | undefined,
  toolName: string
): T {
  if (provided !== undefined) return provided;
  if (allowHostScheduler(paths, opts)) return fallback;
  throw new Error(`Refusing to invoke host ${toolName} for sandboxed home ${paths.homeDir}`);
}

export function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function isValidIanaTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function snapshotSchedulerFiles(files: string[]): Map<string, Buffer | undefined> {
  return new Map(files.map((file) => {
    try { return [file, fs.readFileSync(file)]; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [file, undefined];
      throw error;
    }
  }));
}

export function restoreSchedulerFile(file: string, contents: Buffer | undefined): void {
  if (contents !== undefined) writeFileAtomic(file, contents);
  else fs.rmSync(file, { force: true });
}

export function schedulerRollback(message: string, failure: unknown, restore: (attempt: (action: () => void) => void) => void): never {
  const failures: string[] = [];
  restore((action) => {
    try { action(); } catch (error) { failures.push(errMessage(error)); }
  });
  throw new Error(message + ": " + errMessage(failure) +
    (failures.length ? " (restoration failed: " + failures.join("; ") + ")" : ""));
}

export function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Escape a dynamic value for the quoted segments of systemd Environment=
 * (systemd.syntax / systemd.exec): a literal percent is %% (specifier escape),
 * and quoted segments honor the C-style escapes \" and \\. `$` has NO special
 * meaning in Environment= (no variable expansion), so it stays literal.
 * Newlines are refused to prevent unit-line injection. Backslashes are doubled
 * first so the escapes introduced for quotes are not doubled again.
 */
export function systemdUnitEscape(value: string): string {
  if (/[\r\n]/.test(value)) throw new Error("A systemd unit value cannot contain line breaks");
  return value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/%/g, "%%");
}

/**
 * Escape a dynamic value for the quoted segments of systemd ExecStart=
 * (systemd.service): everything systemdUnitEscape does, plus `$`→`$$` because
 * ExecStart performs environment-variable substitution ($VAR / ${VAR}) and a
 * literal dollar sign must be written $$. Newlines are refused likewise.
 */
export function systemdExecEscape(value: string): string {
  return systemdUnitEscape(value).replace(/\$/g, "$$$$");
}

export function platformChain(platform: NodeJS.Platform): ActiveSchedulerBackend[] {
  switch (platform) {
    case "linux":
      return ["systemd", "cron"];
    case "darwin":
      return ["launchd", "cron"];
    case "win32":
      return ["windows-task"];
    default:
      return ["cron"];
  }
}
