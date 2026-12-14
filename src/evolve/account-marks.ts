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

/** R1 B1: dedicated marks lock — distinct from paths.lockFile (see module header). */
export function accountMarksLockPath(paths: EvolverPaths): string {
  return path.join(paths.privateDir, "agy-account-marks.lock");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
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
  return {
    marks: Array.isArray(value.marks) ? value.marks.filter(isMark) : [],
    leases: Array.isArray(value.leases) ? value.leases.filter(isLease) : [],
  };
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
