/**
 * fix-r6-20261211 P11 — agy account marks + leases storage.
 * Marks: only eligibility failures are permanently marked (master revision: auth
 * is NOT permanently marked, quota is not marked). Leases prevent two concurrent
 * evolutions from using the same account (pid liveness + 2h expiry). Atomic writes
 * via writeJsonAtomic; all state lives under privateDir (per-host isolation).
 *
 * R1 B1: every read-modify-write is serialized by a DEDICATED cross-process lock
 * (<privateDir>/agy-account-marks.lock). It must never reuse paths.lockFile:
 * sync/reconcile holds paths.lockFile while calling runWithAccountSelection, so
 * reusing it would deadlock in-process. The plugin settings page no longer twins
 * this protocol: it delegates to the `agent-evolver account-marks` CLI subcommand
 * (src/cli/handlers/account-marks.ts), which reuses these locked helpers, so there
 * is a single authoritative lock implementation.
 * R1 O6: a present-but-corrupt/unreadable marks file fails CLOSED (throw) — never
 * silently treated as empty, which would let the next write wipe permanent marks.
 * EN-E6 (deep-audit-20261216): structurally-valid files may still contain single
 * invalid mark/lease entries (e.g. written by an older schema). Those entries are
 * no longer silently dropped: they are appended (content-deduplicated, atomic,
 * best-effort) to <privateDir>/agy-account-marks.quarantine.json and a structured
 * Chinese warning is emitted (counts + file category only, never entry content or
 * emails). The returned value still contains ONLY valid entries, the main marks
 * file bytes are never touched by a read, and corrupt/invalid-structure files
 * still fail closed. The plugin twin (paseo-plugin/server/account-marks.ts)
 * delegates all I/O to the core CLI and mirrors the quarantine file name.
 */
import fs from "node:fs";
import path from "node:path";
import type { EvolverPaths } from "../paths.js";
import { readJsonStrict, writeJsonAtomic } from "../utils/fs.js";
import { withFileLockSync } from "../utils/lock.js";
import { pidAlive } from "./account-provider.js";

export interface AccountMark {
  accountId: string; email: string; reason: "eligibility";
  detail: string; markedAt: string; runId: string;
}
export interface AccountLease { accountId: string; pid: number; startedAt: string; }
export interface AccountMarksFile { marks: AccountMark[]; leases: AccountLease[]; }

const LEASE_TTL_MS = 2 * 60 * 60 * 1000;

export function accountMarksPath(paths: EvolverPaths): string {
  return path.join(paths.privateDir, "agy-account-marks.json");
}

/** EN-E6: quarantine file for invalid entries (twin name on the plugin side). */
export function accountMarksQuarantinePath(paths: EvolverPaths): string {
  return path.join(paths.privateDir, "agy-account-marks.quarantine.json");
}

/** R1 B1: dedicated marks lock — distinct from paths.lockFile (see module header). */
export function accountMarksLockPath(paths: EvolverPaths): string {
  return path.join(paths.privateDir, "agy-account-marks.lock");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

interface QuarantineEntry { kind: "mark" | "lease"; value: unknown; quarantinedAt: string; }

/** Canonical content key (sorted object keys) so dedup survives key reordering. */
function quarantineKey(kind: "mark" | "lease", value: unknown): string {
  const canonical = JSON.stringify(value, (_key, item: unknown) =>
    isRecord(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
  return kind + ":" + canonical;
}

/**
 * EN-E6: append invalid entries to the quarantine file and warn. BEST-EFFORT:
 * any failure here is reported but must never break the main read/write flow,
 * and the main marks file is never modified. No entry content, email or other
 * PII is ever echoed — only counts and the quarantine file name/category.
 * Runs without the marks lock (readAccountMarks is also called INSIDE the lock;
 * re-locking would deadlock); writeJsonAtomic keeps the file itself consistent.
 */
function quarantineInvalidEntries(paths: EvolverPaths, invalidMarks: unknown[], invalidLeases: unknown[]): void {
  const total = invalidMarks.length + invalidLeases.length;
  if (total === 0) return;
  const summary = "账号标记文件发现 " + total + " 条非法条目（mark " + invalidMarks.length +
    " 条、lease " + invalidLeases.length + " 条）";
  try {
    const file = accountMarksQuarantinePath(paths);
    const existing = readJsonStrict<{ entries?: unknown }>(file);
    const prior: QuarantineEntry[] = existing.ok && isRecord(existing.value) && Array.isArray(existing.value.entries)
      ? existing.value.entries.filter((entry): entry is QuarantineEntry =>
          isRecord(entry) && (entry.kind === "mark" || entry.kind === "lease") && typeof entry.quarantinedAt === "string")
      : [];
    const seen = new Set(prior.map((entry) => quarantineKey(entry.kind, entry.value)));
    const added: QuarantineEntry[] = [];
    const quarantinedAt = new Date().toISOString();
    for (const [kind, values] of [["mark", invalidMarks], ["lease", invalidLeases]] as const) {
      for (const value of values) {
        const key = quarantineKey(kind, value);
        if (seen.has(key)) continue;
        seen.add(key);
        added.push({ kind, value, quarantinedAt });
      }
    }
    if (added.length > 0) writeJsonAtomic(file, { entries: [...prior, ...added] });
    console.error("[agent-evolver] " + summary + "，已隔离留存至 private 目录隔离文件 agy-account-marks.quarantine.json；合法条目不受影响，主标记文件未被修改。");
  } catch {
    console.error("[agent-evolver] " + summary + "，隔离写入失败（best-effort，不影响主流程）；请检查 private 目录的可写性。");
  }
}

export function readAccountMarks(paths: EvolverPaths): AccountMarksFile {
  const file = accountMarksPath(paths);
  const result = readJsonStrict<unknown>(file);
  if (!result.ok) {
    // R1 O6: only a genuinely absent file means "no marks yet". Corrupt/unreadable
    // fails closed so no caller can overwrite permanent marks with an empty state.
    if (result.missing) return { marks: [], leases: [] };
    throw new Error("账号标记文件损坏或不可读，拒绝以空状态覆盖（fail-closed）: " + result.error);
  }
  const value = result.value;
  if (!isRecord(value) ||
      (value.marks !== undefined && !Array.isArray(value.marks)) ||
      (value.leases !== undefined && !Array.isArray(value.leases))) {
    throw new Error("账号标记文件结构非法，拒绝以空状态覆盖（fail-closed）: " + file);
  }
  const rawMarks = Array.isArray(value.marks) ? value.marks : [];
  const rawLeases = Array.isArray(value.leases) ? value.leases : [];
  const marks = rawMarks.filter(isMark);
  const leases = rawLeases.filter(isLease);
  if (marks.length !== rawMarks.length || leases.length !== rawLeases.length) {
    quarantineInvalidEntries(paths, rawMarks.filter((mark) => !isMark(mark)), rawLeases.filter((lease) => !isLease(lease)));
  }
  return { marks, leases };
}

/**
 * R1 O7: behavioral twin of the RPC accountMarkSchema (paseo-plugin/shared/contracts.ts)
 * — all six fields are required strings with reason === "eligibility". The CLI
 * subcommand and the RPC must accept/reject exactly the same entries.
 */
function isMark(value: unknown): value is AccountMark {
  return isRecord(value) && typeof value.accountId === "string" && typeof value.email === "string" &&
    value.reason === "eligibility" && typeof value.detail === "string" &&
    typeof value.markedAt === "string" && typeof value.runId === "string";
}
function isLease(value: unknown): value is AccountLease {
  return isRecord(value) && typeof value.accountId === "string" &&
    Number.isInteger(value.pid) && typeof value.startedAt === "string";
}

export function writeAccountMarks(paths: EvolverPaths, file: AccountMarksFile): void {
  writeJsonAtomic(accountMarksPath(paths), file);
}

export function isMarked(file: AccountMarksFile, accountId: string): boolean {
  return file.marks.some((m) => m.accountId === accountId);
}

/** Permanently mark an account for an eligibility failure (idempotent per account). */
export function addEligibilityMark(paths: EvolverPaths, mark: AccountMark): AccountMarksFile {
  return withFileLockSync(accountMarksLockPath(paths), () => {
    const file = readAccountMarks(paths);
    const existing = file.marks.find((m) => m.accountId === mark.accountId);
    if (existing) {
      Object.assign(existing, mark);
    } else {
      file.marks.push(mark);
    }
    writeAccountMarks(paths, file);
    return file;
  });
}

export function clearMark(paths: EvolverPaths, accountId: string): AccountMarksFile {
  return withFileLockSync(accountMarksLockPath(paths), () => {
    const file = readAccountMarks(paths);
    file.marks = file.marks.filter((m) => m.accountId !== accountId);
    writeAccountMarks(paths, file);
    return file;
  });
}

/**
 * Clear every mark whose email matches (trimmed, case-insensitive). Used by the
 * `account-marks clear --email` CLI path; the whole read-modify-write runs under
 * the same dedicated lock so a concurrent lease/mark write is never lost.
 */
export function clearMarkByEmail(paths: EvolverPaths, email: string): AccountMarksFile {
  const target = email.trim().toLowerCase();
  return withFileLockSync(accountMarksLockPath(paths), () => {
    const file = readAccountMarks(paths);
    file.marks = file.marks.filter((m) => m.email.trim().toLowerCase() !== target);
    writeAccountMarks(paths, file);
    return file;
  });
}

export function clearAllMarks(paths: EvolverPaths): AccountMarksFile {
  return withFileLockSync(accountMarksLockPath(paths), () => {
    const file = readAccountMarks(paths);
    file.marks = [];
    writeAccountMarks(paths, file);
    return file;
  });
}

/** A lease is active when its pid is alive and it has not expired (2h). */
export function isLeaseActive(lease: AccountLease, now: number = Date.now()): boolean {
  const started = Date.parse(lease.startedAt);
  if (!Number.isFinite(started) || now - started > LEASE_TTL_MS) return false;
  return pidAlive(lease.pid);
}

export function isAccountLeased(file: AccountMarksFile, accountId: string, now: number = Date.now()): boolean {
  return file.leases.some((l) => l.accountId === accountId && isLeaseActive(l, now));
}

/** Acquire a lease for this process; returns false when another live process holds it. */
export function acquireLease(paths: EvolverPaths, accountId: string, pid: number = process.pid, now: number = Date.now()): boolean {
  return withFileLockSync(accountMarksLockPath(paths), () => {
    const file = readAccountMarks(paths);
    if (file.leases.some((l) => l.accountId === accountId && l.pid !== pid && isLeaseActive(l, now))) return false;
    file.leases = file.leases.filter((l) => l.accountId !== accountId && isLeaseActive(l, now));
    file.leases.push({ accountId, pid, startedAt: new Date(now).toISOString() });
    writeAccountMarks(paths, file);
    return true;
  });
}

export function releaseLease(paths: EvolverPaths, accountId: string, pid: number = process.pid): void {
  withFileLockSync(accountMarksLockPath(paths), () => {
    const file = readAccountMarks(paths);
    file.leases = file.leases.filter((l) => !(l.accountId === accountId && l.pid === pid));
    writeAccountMarks(paths, file);
  });
}

/** Drop expired/dead leases (called at evolution startup). */
export function pruneLeases(paths: EvolverPaths, now: number = Date.now()): void {
  withFileLockSync(accountMarksLockPath(paths), () => {
    const file = readAccountMarks(paths);
    const active = file.leases.filter((l) => isLeaseActive(l, now));
    if (active.length !== file.leases.length) {
      file.leases = active;
      writeAccountMarks(paths, file);
    }
  });
}

export function marksFileExists(paths: EvolverPaths): boolean {
  return fs.existsSync(accountMarksPath(paths));
}
