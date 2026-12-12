/**
 * fix-r6-20261211 P8c — the single install-registration judgment shared by the
 * CLI runtime-pointer guard (src/utils/run-log.ts) and the plugin lifecycle.
 *
 * "Who is the formal install" is decided by the DETERMINISTIC install
 * registration (<evolverHome>/core/install-meta.json validated against the
 * managed default core layout), never by "a recorded path still exists".
 * This module is a self-contained extraction of the plugin core-lifecycle
 * judgment; the plugin keeps a byte-equivalent twin in
 * paseo-plugin/server/install-registration.ts (host compiler boundary forbids
 * cross-package imports). test/r6-f1-p8c-registration-consistency.test.ts
 * guards the two copies against drift.
 *
 * Boundary: environments with NO valid registration (e.g. running purely from
 * a source checkout) are reported as null; callers keep their legacy behavior.
 */
import fs from "node:fs";
import path from "node:path";

const IS_WINDOWS = process.platform === "win32";

/** @param {string} file */
function existingEntry(file) {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return undefined;
    throw error;
  }
}

/** @param {string} root @param {string} child */
function relativeTo(root, child) {
  const relative = path.relative(root, child);
  return relative !== "" && relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}

/** @param {string} a @param {string} b */
function samePath(a, b) {
  /** @param {string} file */
  const normalized = (file) => (IS_WINDOWS ? path.resolve(file).toLowerCase() : path.resolve(file));
  if (normalized(a) === normalized(b)) return true;
  try {
    return normalized(fs.realpathSync(a)) === normalized(fs.realpathSync(b));
  } catch {
    return false;
  }
}

/** @param {unknown} value @returns {string | null} */
function asString(value) {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** @param {unknown} value @returns {string[]} */
function asStringArray(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
}

/** @param {string} file @returns {Record<string, unknown> | null} */
function readManifest(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8"));
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * The managed install registration, validated exactly like the plugin
 * core-lifecycle: real (non-symlink) home and core directories on the same
 * device, core inside home, and an install-meta.json whose schemaVersion is 1
 * and whose coreDir/cliEntryPath match the managed layout.
 * @param {string} home evolver data home
 * @returns {{ core: string, cli: string, shims: string[], installId: string | null, ino: number, dev: number } | null}
 */
export function managedInstallRegistration(home) {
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

/**
 * Whether a running copy's entry path belongs to the registered core (the
 * core directory itself or anything inside it, symlink-resolved).
 * @param {string} core @param {string} file
 */
export function belongsToRegisteredCore(core, file) {
  if (samePath(core, file) || relativeTo(path.resolve(core), path.resolve(file))) return true;
  try {
    return relativeTo(fs.realpathSync(core), fs.realpathSync(file));
  } catch {
    return false;
  }
}
