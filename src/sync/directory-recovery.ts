import fs from "node:fs";
import path from "node:path";
import type { EvolverPaths } from "../paths.js";
import { copyTreePreservingLinks, ensureDir, readJson, writeJsonAtomic } from "../utils/fs.js";
import { readPendingRuleConflicts } from "./conflict-state.js";

const reason = "rule-source-connection";
const shortId = /^s-([0-9a-z]{8})-[a-z0-9]{6}$/i;
const oldId = /^(\d{13})-connection-[0-9a-f-]{36}$/;
const nonGitId = /^(\d{13})-non-git-pack-[0-9a-f]{12}$/;
/** SY-09: same 30-day retention semantics as the Git ref recovery snapshots. */
const RETENTION_MS = 30 * 86400_000;
const overlaps = (from: string, to: string) => {
  const relative = path.relative(from, to);
  return !relative || (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative));
};

export const ruleDirectoryRecoveryRoot = (paths: EvolverPaths) => path.join(paths.privateDir, "recovery");

export function snapshotRuleDirectory(localRepo: string, paths: EvolverPaths, incoming?: string, warnings?: string[]): string {
  const physicalRepo = fs.realpathSync(localRepo);
  ensureDir(paths.privateDir);
  const physicalPrivate = fs.realpathSync(paths.privateDir);
  if (overlaps(physicalRepo, physicalPrivate) || overlaps(physicalPrivate, physicalRepo)) {
    throw new Error("Rule repository overlaps its recovery directory");
  }
  const root = ruleDirectoryRecoveryRoot(paths);
  ensureDir(root);
  if (!fs.lstatSync(root).isDirectory()) throw new Error("Rule recovery root must be a real directory");
  // mkdtemp reserves a short unique name even if snapshots share a timestamp.
  const backup = fs.mkdtempSync(path.join(root, "s-" + Date.now().toString(36).padStart(8, "0") + "-"));
  const id = path.basename(backup);
  copyTreePreservingLinks(localRepo, path.join(backup, "pack"));
  if (incoming) copyTreePreservingLinks(incoming, path.join(backup, "comparison"));
  writeJsonAtomic(path.join(backup, "snapshot.json"), { id, reason });
  // SY-09: bound disk growth; a prune failure never blocks the snapshot itself
  // and is retried on the next snapshot/connection.
  try { pruneRuleDirectoryRecoveries(paths); }
  catch { warnings?.push("旧目录恢复快照暂未清理，下次检查将自动重试"); }
  return id;
}

/**
 * SY-09: remove expired directory recovery snapshots (connection, legacy
 * connection and non-git bootstrap backups), mirroring prunePackRecoveries'
 * 30-day retention. Fail-closed: only generated name shapes with matching
 * snapshot.json metadata are deleted; snapshots referenced by a pending
 * conflict/rollback record are always kept, and unknown entries are untouched.
 */
export function pruneRuleDirectoryRecoveries(paths: EvolverPaths, now = Date.now()): string[] {
  const root = ruleDirectoryRecoveryRoot(paths);
  if (!fs.lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return [];
  const pending = readPendingRuleConflicts(paths);
  const keep = new Set([pending.connection?.recoveryId, pending.pull?.recoveryId, pending.rollback?.recoveryId]);
  const removed: string[] = [];
  for (const name of fs.readdirSync(root)) {
    if (keep.has(name)) continue;
    const compact = shortId.exec(name);
    const old = oldId.exec(name);
    const nonGit = nonGitId.exec(name);
    const timestamp = compact ? Number.parseInt(compact[1]!, 36) : old ? Number(old[1]) : nonGit ? Number(nonGit[1]) : NaN;
    if (!Number.isFinite(timestamp) || now - timestamp < RETENTION_MS) continue;
    const dir = path.join(root, name);
    // Never follow symlinks or delete non-directory entries.
    if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue;
    if (nonGit) {
      const record = readJson<{ id?: string; reason?: string }>(path.join(dir, "snapshot.json"), {});
      if (record?.id !== name || record.reason !== "non-git-pack") continue;
    } else if (!readRuleDirectorySnapshot(paths, name)) continue;
    fs.rmSync(dir, { recursive: true, force: true });
    removed.push(name);
  }
  return removed;
}

export function readRuleDirectorySnapshot(paths: EvolverPaths, id: string) {
  const compact = shortId.exec(id);
  const old = oldId.exec(id);
  if (!compact && !old) return;
  const directoryRoot = ruleDirectoryRecoveryRoot(paths);
  const root = path.join(directoryRoot, id);
  const pack = path.join(root, "pack");
  if (![directoryRoot, root, pack].every((dir) => fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory())) return;
  const record = readJson<{ id?: string; reason?: string }>(path.join(root, "snapshot.json"), {});
  if (record?.id !== id || record.reason !== reason) return;
  const timestamp = compact ? Number.parseInt(compact[1]!, 36) : Number(old![1]);
  return { pack, id, kind: "directory" as const, reason, createdAt: new Date(timestamp).toISOString(), files: [] };
}
