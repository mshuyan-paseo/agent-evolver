import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATE_NAME_RE = /^\d{4}-\d{2}-\d{2}$/;

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export function capText(text: string, max: number): string {
  // Truncation-only helper (not a standalone sanitizer): require the explicit bound so a
  // missing limit can never silently return unredacted text. The shared master performs
  // private-text redaction before any cap at the exit funnels.
  if (!Number.isFinite(max) || max < 0) throw new TypeError("capText requires a finite non-negative max length");
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max)}…`;
}

/** Expand a leading `~` against the real user home; resolve other paths as given. */
export function expandHome(inputPath: string): string {
  if (inputPath === "~") return os.homedir();
  if (inputPath.startsWith("~/") || inputPath.startsWith("~\\")) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return path.resolve(inputPath);
}

export function isFile(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

export interface RenameSyncRetryOptions {
  platform?: NodeJS.Platform;
  renameFn?: (src: string, dest: string) => void;
  sleepFn?: (ms: number) => void;
}

const RENAME_RETRY_BACKOFF_MS = [20, 40, 80, 120, 160];
const TRANSIENT_RENAME_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);

/**
 * Mirror of the core `src/utils/fs.ts` renameSyncWithRetry contract (the
 * plugin package stays self-contained). Windows can briefly hold a rename
 * target; retry only EPERM/EACCES/EBUSY on Windows with a short synchronous
 * backoff. Every other error and every non-Windows platform rethrows at once.
 */
export function renameSyncWithRetry(src: string, dest: string, opts?: RenameSyncRetryOptions): void {
  const windows = (opts?.platform ?? process.platform) === "win32";
  const rename = opts?.renameFn ?? fs.renameSync;
  const sleep = opts?.sleepFn ?? ((ms: number) => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  });
  for (let attempt = 0; ; attempt++) {
    try {
      rename(src, dest);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (!windows || attempt >= RENAME_RETRY_BACKOFF_MS.length || !TRANSIENT_RENAME_CODES.has(code ?? "")) throw error;
      sleep(RENAME_RETRY_BACKOFF_MS[attempt]!);
    }
  }
}

export interface LooseConfig {
  schemaVersion?: unknown;
  syncModel?: unknown;
  pack?: { localRepo?: unknown; remoteUrl?: unknown; branch?: unknown };
  targets?: { enabled?: unknown; syncHooks?: unknown };
  projects?: { defaultScope?: unknown; registered?: unknown };
  schedule?: unknown;
}

export function readJsonSafe(file: string): { ok: true; value: unknown } | { ok: false; missing: boolean } {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    return { ok: false, missing: (error as NodeJS.ErrnoException).code === "ENOENT" };
  }
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false, missing: false };
  }
}

export function readTextSafe(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

export function readManifest(file: string): Record<string, unknown> | null {
  const result = readJsonSafe(file);
  return result.ok && isRecord(result.value) ? result.value : null;
}

export function readLooseConfig(evolverHome: string): { config: LooseConfig | null; corrupt: boolean } {
  const result = readJsonSafe(path.join(evolverHome, "config.json"));
  if (result.ok && isRecord(result.value)) return { config: result.value as LooseConfig, corrupt: false };
  return { config: null, corrupt: result.ok || !result.missing };
}

export function resolveLocalRepo(evolverHome: string, config: LooseConfig | null): string {
  const raw = asString(config?.pack?.localRepo);
  return expandHome(raw ?? path.join(evolverHome, "pack"));
}

export interface LooseProject {
  id: string;
  name: string;
  rootPath: string;
  enabled?: unknown;
  publishMode?: unknown;
}

export function readRegisteredProjects(config: LooseConfig | null): LooseProject[] {
  const entries = config?.projects?.registered;
  if (!Array.isArray(entries)) return [];
  return entries.filter((entry): entry is LooseProject =>
    isRecord(entry) && typeof entry.id === "string" && typeof entry.name === "string" &&
    typeof entry.rootPath === "string" && entry.rootPath.trim().length > 0,
  );
}

export function normalizeProjectPath(input: string): string {
  return path.resolve(input.replace(/[\\/]/g, path.sep));
}

export function projectManifestPath(root: string): string {
  return path.join(root, ".evolver", "manifest.json");
}

export function isDateName(name: string): boolean {
  return DATE_NAME_RE.test(name) && Number.isFinite(Date.parse(`${name}T12:00:00.000Z`));
}

export function listDateFiles(dir: string, extension: string): string[] {
  try {
    return fs
      .readdirSync(dir)
      .filter((name) => name.endsWith(extension) && isDateName(name.slice(0, -extension.length)))
      .sort()
      .reverse();
  } catch {
    return [];
  }
}
