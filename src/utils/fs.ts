import crypto from "node:crypto";
import { applyPosixModeIfSupported, createPortableSymlink, isWindows } from "./platform.js";
import fs from "node:fs";
import path from "node:path";

const DEFAULT_MANAGED_MARKER = "AGENT-METHODOLOGY";

export interface RenameSyncRetryOptions {
  platform?: NodeJS.Platform;
  renameFn?: (src: string, dest: string) => void;
  sleepFn?: (ms: number) => void;
  /** Returns a value in [0,1); injectable for deterministic tests. Default Math.random. */
  jitterFn?: () => number;
}

// P8 item 4: total backoff budget ~1.5–2s. Base delays sum to 1500ms; each adds
// random jitter in [0,100)ms so the worst case stays under ~2s. Antivirus/indexer
// holds on Windows can outlast the old ~420ms budget.
const RENAME_RETRY_BACKOFF_MS = [150, 250, 350, 350, 400];
const RENAME_RETRY_JITTER_MS = 100;
const TRANSIENT_RENAME_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);

/**
 * Windows can briefly hold a rename target (antivirus, indexer, a concurrent
 * reader), surfacing as EPERM/EACCES/EBUSY. Retry only those transient lock
 * codes on Windows with a short synchronous backoff plus jitter; every other
 * error and every non-Windows platform rethrows immediately without waiting.
 */
export function renameSyncWithRetry(src: string, dest: string, opts?: RenameSyncRetryOptions): void {
  const windows = isWindows(opts?.platform ?? process.platform);
  const rename = opts?.renameFn ?? fs.renameSync;
  const sleep = opts?.sleepFn ?? ((ms: number) => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  });
  const jitter = opts?.jitterFn ?? Math.random;
  for (let attempt = 0; ; attempt++) {
    try {
      rename(src, dest);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (!windows || attempt >= RENAME_RETRY_BACKOFF_MS.length || !TRANSIENT_RENAME_CODES.has(code ?? "")) throw error;
      sleep(RENAME_RETRY_BACKOFF_MS[attempt]! + Math.floor(jitter() * RENAME_RETRY_JITTER_MS));
    }
  }
}

function escapeMarkerRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function ensureDir(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true });
}

/** Optional durability controls for atomic writes (PK-F12 / PK-I4). */
export interface AtomicWriteOptions {
  /**
   * fsync the temp file before the final rename so a power loss cannot leave
   * the renamed file empty/truncated (NTFS journals metadata, not data).
   * Default false keeps the historical fast path byte-for-byte unchanged.
   */
  fsync?: boolean;
}

export function writeFileAtomic(filePath: string, content: string | Buffer, mode?: number, opts?: AtomicWriteOptions): void {
  const dir = path.dirname(filePath);
  ensureDir(dir);
  const tmpPath = path.join(
    dir,
    `.tmp-${path.basename(filePath)}-${process.pid}-${crypto.randomBytes(4).toString("hex")}`
  );
  try {
    // R118 W1: on POSIX an existing file's mode survives an atomic overwrite
    // unless the caller supplied an explicit mode. Passing undefined to
    // writeFileSync would otherwise create the temp inode with 0666 & ~umask
    // (for example widening a private 0600 state file to 0644).
    let effectiveMode = mode;
    let preserveMode: number | undefined;
    if (mode === undefined && !isWindows()) {
      try {
        const existing = fs.lstatSync(filePath);
        if (existing.isFile()) {
          preserveMode = existing.mode & 0o777;
          effectiveMode = preserveMode;
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
      }
    }
    fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode: effectiveMode });
    // writeFileSync's mode is filtered by umask; chmod restores the exact
    // pre-existing permission bits (including group/other bits the caller set).
    if (preserveMode !== undefined) fs.chmodSync(tmpPath, preserveMode);
    if (opts?.fsync) {
      const fd = fs.openSync(tmpPath, "r+");
      try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    }
    renameSyncWithRetry(tmpPath, filePath);
  } catch (error) {
    try { fs.rmSync(tmpPath, { force: true }); }
    catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Atomic write and temporary file cleanup failed", { cause: error });
    }
    throw error;
  }
}

export function readJson<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export type ReadJsonStrictResult<T> =
  | { ok: true; value: T }
  | { ok: false; missing: boolean; error: string };

/**
 * Strict JSON reader that distinguishes a missing file from corrupt JSON.
 * Unlike `readJson`, it never silently falls back: callers decide how to
 * handle absence (`missing: true`) versus parse/read errors.
 */
export function readJsonStrict<T>(filePath: string): ReadJsonStrictResult<T> {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    const missing = code === "ENOENT" || code === "ENOTDIR";
    return {
      ok: false,
      missing,
      error: `Cannot read ${filePath}: ${(err as Error).message}`,
    };
  }
  try {
    return { ok: true, value: JSON.parse(raw) as T };
  } catch (err) {
    return {
      ok: false,
      missing: false,
      error: `Invalid JSON in ${filePath}: ${(err as Error).message}`,
    };
  }
}

export function writeJsonAtomic(filePath: string, obj: unknown, opts?: AtomicWriteOptions): void {
  writeFileAtomic(filePath, `${JSON.stringify(obj, null, 2)}\n`, undefined, opts);
}

export function appendJsonl(filePath: string, record: unknown): void {
  ensureDir(path.dirname(filePath));
  // R118 S2: a crash/disk-full can leave the last physical line without a
  // trailing newline. Appending directly would glue the next JSON record to
  // that torn tail, making readJsonl drop the NEW valid record with the old
  // malformed line. Inspect the final byte and insert a separating newline.
  let separator = "";
  try {
    const stat = fs.statSync(filePath);
    if (stat.size > 0) {
      const fd = fs.openSync(filePath, "r");
      try {
        const last = Buffer.alloc(1);
        const read = fs.readSync(fd, last, 0, 1, stat.size - 1);
        if (read > 0 && last[0] !== 0x0a) separator = "\n";
      } finally {
        fs.closeSync(fd);
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  fs.appendFileSync(filePath, `${separator}${JSON.stringify(record)}\n`, "utf8");
}

export function readJsonl<T>(filePath: string): T[] {
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, "utf8");
  const out: T[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      out.push(JSON.parse(trimmed) as T);
    } catch {
      // Skip malformed partial lines safely
    }
  }
  return out;
}

/** Copy links as links, including Windows junctions and cyclic links. */
export function copySymbolicLink(source: string, dest: string): void {
  createPortableSymlink(source, fs.readlinkSync(source), dest);
}

/** Recursively copy an owned tree without following any symlink or junction. */
export function copyTreePreservingLinks(src: string, dest: string, filter?: (source: string) => boolean): void {
  if (filter && !filter(src)) return;
  const entry = fs.lstatSync(src);
  if (entry.isSymbolicLink()) {
    ensureDir(path.dirname(dest));
    copySymbolicLink(src, dest);
  } else if (entry.isDirectory()) {
    ensureDir(dest);
    for (const child of fs.readdirSync(src)) {
      copyTreePreservingLinks(path.join(src, child), path.join(dest, child), filter);
    }
  } else if (entry.isFile()) {
    ensureDir(path.dirname(dest));
    fs.copyFileSync(src, dest);
  } else {
    throw new Error("Unsupported copy source: " + src);
  }
  if (!entry.isSymbolicLink()) applyPosixModeIfSupported(dest, entry.mode & 0o777);
}

/**
 * Atomically replace destDir with a fresh copy of srcDir, preserving links by default.
 */
export function copyDirAtomic(srcDir: string, destDir: string, opts?: { preserveSymlinks?: boolean }): void {
  const parent = path.dirname(destDir);
  ensureDir(parent);
  // PK-F12: recover any interrupted previous swap (orphan .bak/.tmp) before
  // starting a new one, so a crash between the two renames never leaves dest
  // missing or stale residue behind.
  recoverInterruptedDirSwap(destDir);
  const token = `${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  const tmpDir = path.join(parent, `.tmp-${path.basename(destDir)}-${token}`);
  const bakDir = path.join(parent, `.bak-${path.basename(destDir)}-${token}`);

  let hadDest = false;
  try {
    if (opts?.preserveSymlinks === false) fs.cpSync(srcDir, tmpDir, { recursive: true, dereference: true });
    else copyTreePreservingLinks(srcDir, tmpDir);
    if (fs.lstatSync(destDir, { throwIfNoEntry: false })) {
      renameSyncWithRetry(destDir, bakDir);
      hadDest = true;
    }
    renameSyncWithRetry(tmpDir, destDir);
  } catch (err) {
    const errors = [err];
    if (hadDest) {
      try { renameSyncWithRetry(bakDir, destDir); } catch (restoreError) { errors.push(restoreError); }
    }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (cleanupError) { errors.push(cleanupError); }
    if (errors.length > 1) throw new AggregateError(errors, "Directory swap and recovery failed: " + destDir);
    throw err;
  }
  if (hadDest) {
    try { fs.rmSync(bakDir, { recursive: true, force: true }); }
    catch { /* The new directory is already active. */ }
  }
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

/**
 * PK-F12: detect and recover the interrupted state of a two-step directory
 * swap (`dest → .bak-…` then `.tmp-… → dest`). A crash between the renames
 * leaves dest MISSING with an orphan `.bak-<name>-<pid>-<token>`; a crash
 * before the swap leaves orphan `.tmp-…` copies. On invocation (or startup):
 * - when dest is missing and a backup owned by a dead (or this) process
 *   exists, the newest backup is renamed back to dest;
 * - remaining orphan backups and temp copies of dead owners are removed;
 * - entries owned by a LIVE other process are left alone (an in-flight swap
 *   from a concurrent writer must not be disturbed).
 */
export function recoverInterruptedDirSwap(destDir: string): void {
  const parent = path.dirname(destDir);
  const base = path.basename(destDir);
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(parent, { withFileTypes: true }); }
  catch { return; }
  const ownedByDeadOrSelf = (name: string, prefix: string): boolean => {
    if (!name.startsWith(prefix)) return false;
    // ONLY our exact `<pid>-<8 hex>` token format may be recovered. Foreign
    // staging dirs that merely share the prefix (e.g. the syncer's live
    // `.tmp-pack-<random>` source directory) must never be touched.
    const token = /^(\d+)-[0-9a-f]{8}$/.exec(name.slice(prefix.length));
    if (!token) return false;
    const pid = Number(token[1]);
    return pid === process.pid || !pidAlive(pid);
  };
  const baks = entries.filter((e) => e.isDirectory() && ownedByDeadOrSelf(e.name, `.bak-${base}-`))
    .map((e) => path.join(parent, e.name));
  const tmps = entries.filter((e) => e.isDirectory() && ownedByDeadOrSelf(e.name, `.tmp-${base}-`))
    .map((e) => path.join(parent, e.name));
  if (baks.length === 0 && tmps.length === 0) return;
  const destMissing = !fs.lstatSync(destDir, { throwIfNoEntry: false });
  if (destMissing && baks.length > 0) {
    baks.sort((a, b) => fs.lstatSync(b).mtimeMs - fs.lstatSync(a).mtimeMs);
    renameSyncWithRetry(baks[0]!, destDir);
    baks.shift();
  }
  for (const dir of [...baks, ...tmps]) fs.rmSync(dir, { recursive: true, force: true });
}

/**
 * PK-F10: a managed-block body must never embed a controlled BEGIN/END marker
 * line — findManagedRegions would mispair it and silently truncate or duplicate
 * the block (truncation injection). Inline mentions that are not standalone
 * marker lines remain legal.
 */
const CONTROLLED_MARKER_LINE_RE =
  /^[ \t]*<!--[ \t]*[A-Z][A-Z0-9._-]*:(?:BEGIN|END)(?:[ \t]+[^>\r\n]*)?[ \t]*-->[ \t]*$/;

export function formatManagedBlock(
  version: string,
  body: string,
  eol: string = "\n",
  markerPrefix = DEFAULT_MANAGED_MARKER
): string {
  const cleanBody = body.trim().replace(/\r\n/g, "\n").replace(/\n/g, eol);
  const prefix = escapeMarkerRegex(markerPrefix);
  const begin = new RegExp(`^[ \\t]*<!--[ \\t]*${prefix}:BEGIN(?:[ \\t]+[^>\\r\\n]*)?[ \\t]*-->[ \\t]*$`);
  const end = new RegExp(`^[ \\t]*<!--[ \\t]*${prefix}:END[ \\t]*-->[ \\t]*$`);
  for (const line of cleanBody.split(eol)) {
    if (begin.test(line) || end.test(line) || CONTROLLED_MARKER_LINE_RE.test(line)) {
      throw new Error("Managed block body must not embed controlled BEGIN/END marker lines");
    }
  }
  return [
    `<!-- ${markerPrefix}:BEGIN version="${version}" -->`,
    cleanBody,
    `<!-- ${markerPrefix}:END -->`,
  ].join(eol);
}

interface ManagedRegion {
  start: number;
  end: number;
  paired: boolean;
}

interface ContentLine {
  text: string;
  eol: string;
}

function findManagedRegions(
  content: string,
  markerPrefix = DEFAULT_MANAGED_MARKER
): { bom: string; lines: ContentLine[]; regions: ManagedRegion[] } {
  const bom = content.startsWith("\uFEFF") ? "\uFEFF" : "";
  content = content.slice(bom.length);
  const prefix = escapeMarkerRegex(markerPrefix);
  const begin = new RegExp(`^[ \\t]*<!--[ \\t]*${prefix}:BEGIN(?:[ \\t]+[^>\\r\\n]*)?[ \\t]*-->[ \\t]*$`);
  const end = new RegExp(`^[ \\t]*<!--[ \\t]*${prefix}:END[ \\t]*-->[ \\t]*$`);
  const lines: ContentLine[] = [];
  const regions: ManagedRegion[] = [];
  let open: number | undefined;
  for (const match of content.matchAll(/([^\n]*?)(\r?\n|$)/g)) {
    if (!match[0]) continue;
    const line = { text: match[1]!, eol: match[2]! };
    const index = lines.length;
    lines.push(line);
    if (begin.test(line.text)) {
      if (open !== undefined) regions.push({ start: open, end: open + 1, paired: false });
      open = index;
    } else if (open !== undefined && end.test(line.text)) {
      regions.push({ start: open, end: index + 1, paired: true });
      open = undefined;
    }
  }
  if (open !== undefined) regions.push({ start: open, end: open + 1, paired: false });
  return { bom, lines, regions };
}

function joinLines(lines: ContentLine[]): string {
  return lines.map(({ text, eol }) => text + eol).join("");
}

function replaceManagedRegions(lines: ContentLine[], regions: ManagedRegion[], replacement = ""): string {
  const chunks: string[] = [];
  let cursor = 0;
  for (const region of regions) {
    chunks.push(joinLines(lines.slice(cursor, region.start)));
    if (cursor === 0) chunks.push(replacement);
    cursor = region.end;
  }
  chunks.push(joinLines(lines.slice(cursor)));
  return chunks.join("");
}

/**
 * Extract the inner Markdown body of the first paired `BEGIN..END` block for
 * `markerPrefix`, or `null` if no complete block is present.
 */
export function extractManagedBlockBody(
  existingContent: string,
  markerPrefix = DEFAULT_MANAGED_MARKER
): string | null {
  const { lines, regions } = findManagedRegions(existingContent, markerPrefix);
  const region = regions.find((candidate) => candidate.paired);
  return region ? joinLines(lines.slice(region.start + 1, region.end - 1)).trim() : null;
}

/**
 * Insert or refresh the single managed block for `markerPrefix`.
 *
 * Guarantees:
 * - the file's existing newline style (\r\n vs \n) is preserved;
 * - user content (and other marker blocks) outside the markers is preserved
 *   byte-for-byte: no blank-line folding, no trimming of user layout;
 * - multiple BEGIN..END blocks for this markerPrefix are deduplicated into one
 *   clean block at the position of the first managed region;
 * - an orphan BEGIN (missing END) is removed/replaced line-safely without
 *   swallowing any user rules that follow it.
 */
export function upsertManagedBlock(
  existingContent: string,
  version: string,
  body: string,
  markerPrefix = DEFAULT_MANAGED_MARKER
): string {
  const eol = existingContent.includes("\r\n") ? "\r\n" : "\n";
  const block = formatManagedBlock(version, body, eol, markerPrefix);
  const { bom, lines, regions } = findManagedRegions(existingContent, markerPrefix);

  if (regions.length === 0) {
    if (existingContent.length === bom.length) {
      return `${bom}${block}${eol}`;
    }
    let prefix = existingContent;
    if (!prefix.endsWith("\n")) prefix += eol;
    return `${prefix}${block}${eol}`;
  }

  return bom + replaceManagedRegions(lines, regions, block + eol);
}

/**
 * Remove every managed block (and any orphan BEGIN line) for `markerPrefix`
 * while preserving the user's own leading/trailing/blank-line layout and any
 * distinct marker blocks outside the markers.
 */
export function removeManagedBlock(
  existingContent: string,
  markerPrefix = DEFAULT_MANAGED_MARKER
): {
  content: string;
  changed: boolean;
  isEmpty: boolean;
} {
  const { bom, lines, regions } = findManagedRegions(existingContent, markerPrefix);
  const content = bom + replaceManagedRegions(lines, regions);

  return {
    content,
    changed: regions.length > 0,
    isEmpty: !bom && content.trim().length === 0,
  };
}

export function listFilesRecursive(
  dirPath: string,
  opts?: { skipDirs?: Set<string>; onSymlink?: (fullPath: string) => void }
): string[] {
  if (!fs.existsSync(dirPath)) return [];
  const skip = opts?.skipDirs ?? new Set([".git", "node_modules"]);
  const results: string[] = [];

  const walk = (current: string) => {
    for (const ent of fs.readdirSync(current, { withFileTypes: true })) {
      if (skip.has(ent.name)) continue;
      const full = path.join(current, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile()) results.push(full);
      else if (ent.isSymbolicLink()) opts?.onSymlink?.(full);
    }
  };
  walk(dirPath);
  return results;
}
