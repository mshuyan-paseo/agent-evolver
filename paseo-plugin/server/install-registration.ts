/**
 * fix-r6-20261211 P8c — plugin-side twin of src/utils/install-registration.mjs.
 * The plugin package must stay self-contained (host compiler boundary), so the
 * install-registration judgment lives here as a byte-equivalent copy; the ROOT
 * suite test/r6-f1-p8c-registration-consistency.test.ts guards against drift.
 * Only node builtins are imported.
 */
import fs from "node:fs";
import path from "node:path";

const IS_WINDOWS = process.platform === "win32";

function existingEntry(file: string) {
  try { return fs.lstatSync(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function relativeTo(root: string, child: string): boolean {
  const relative = path.relative(root, child);
  return relative !== "" && relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}

function samePath(a: string, b: string): boolean {
  const normalized = (file: string) => IS_WINDOWS ? path.resolve(file).toLowerCase() : path.resolve(file);
  if (normalized(a) === normalized(b)) return true;
  try { return normalized(fs.realpathSync(a)) === normalized(fs.realpathSync(b)); }
  catch { return false; }
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function readManifest(file: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

export interface ManagedInstallRegistration {
  core: string;
  cli: string;
  shims: string[];
  installId: string | null;
  ino: number;
  dev: number;
}

/**
 * The managed install registration, validated exactly like the core copy:
 * real (non-symlink) home and core directories on the same device, core inside
 * home, and an install-meta.json whose schemaVersion is 1 and whose
 * coreDir/cliEntryPath match the managed layout. Null when no valid
 * registration exists (source-only environments keep legacy behavior).
 */
export function managedInstallRegistration(home: string): ManagedInstallRegistration | null {
  const homeStat = existingEntry(home);
  if (!homeStat?.isDirectory() || homeStat.isSymbolicLink()) return null;
  const core = path.join(home, "core");
  const stat = existingEntry(core);
  if (!stat?.isDirectory() || stat.isSymbolicLink()) return null;
  const realHome = fs.realpathSync(home);
  if (!relativeTo(realHome, fs.realpathSync(core)) || stat.dev !== fs.statSync(realHome).dev) return null;
  const cli = path.join(core, "dist", "cli.js");
  const metaPath = path.join(core, "install-meta.json");
  if (!existingEntry(metaPath)?.isFile()) return null;
  const meta = readManifest(metaPath);
  const recordedCore = asString(meta?.coreDir);
  const recordedCli = asString(meta?.cliEntryPath);
  if (meta?.schemaVersion !== 1 || !recordedCore || !recordedCli ||
    !samePath(core, recordedCore) || !samePath(cli, recordedCli)) return null;
  return { core, cli, shims: asStringArray(meta.managedShims), installId: asString(meta.installId), ino: stat.ino, dev: stat.dev };
}

/** Whether a running copy's entry path belongs to the registered core. */
export function belongsToRegisteredCore(core: string, file: string): boolean {
  if (samePath(core, file) || relativeTo(path.resolve(core), path.resolve(file))) return true;
  try { return relativeTo(fs.realpathSync(core), fs.realpathSync(file)); }
  catch { return false; }
}
