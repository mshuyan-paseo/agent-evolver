/**
 * fix-r6-20261211 P11 — agy account marks + leases storage.
 * Marks: only eligibility failures are permanently marked (master revision: auth
 * is NOT permanently marked, quota is not marked). Leases prevent two concurrent
 * evolutions from using the same account (pid liveness + 2h expiry). Atomic writes
 * via writeJsonAtomic; all state lives under privateDir (per-host isolation).
 */
import fs from "node:fs";
import path from "node:path";
import type { EvolverPaths } from "../paths.js";
import { readJson, writeJsonAtomic } from "../utils/fs.js";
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

export function readAccountMarks(paths: EvolverPaths): AccountMarksFile {
  const value = readJson<Partial<AccountMarksFile>>(accountMarksPath(paths), {});
  return {
    marks: Array.isArray(value.marks) ? value.marks.filter(isMark) : [],
    leases: Array.isArray(value.leases) ? value.leases.filter(isLease) : [],
  };
}

function isMark(value: unknown): value is AccountMark {
  const m = value as AccountMark;
  return Boolean(m && typeof m.accountId === "string" && typeof m.email === "string" && m.reason === "eligibility");
}
function isLease(value: unknown): value is AccountLease {
  const l = value as AccountLease;
  return Boolean(l && typeof l.accountId === "string" && Number.isInteger(l.pid) && typeof l.startedAt === "string");
}

export function writeAccountMarks(paths: EvolverPaths, file: AccountMarksFile): void {
  writeJsonAtomic(accountMarksPath(paths), file);
}

export function isMarked(file: AccountMarksFile, accountId: string): boolean {
  return file.marks.some((m) => m.accountId === accountId);
}

/** Permanently mark an account for an eligibility failure (idempotent per account). */
export function addEligibilityMark(paths: EvolverPaths, mark: AccountMark): AccountMarksFile {
  const file = readAccountMarks(paths);
  const existing = file.marks.find((m) => m.accountId === mark.accountId);
  if (existing) {
    Object.assign(existing, mark);
  } else {
    file.marks.push(mark);
  }
  writeAccountMarks(paths, file);
  return file;
}

export function clearMark(paths: EvolverPaths, accountId: string): AccountMarksFile {
  const file = readAccountMarks(paths);
  file.marks = file.marks.filter((m) => m.accountId !== accountId);
  writeAccountMarks(paths, file);
  return file;
}

export function clearAllMarks(paths: EvolverPaths): AccountMarksFile {
  const file = readAccountMarks(paths);
  file.marks = [];
  writeAccountMarks(paths, file);
  return file;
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
  const file = readAccountMarks(paths);
  if (file.leases.some((l) => l.accountId === accountId && l.pid !== pid && isLeaseActive(l, now))) return false;
  file.leases = file.leases.filter((l) => l.accountId !== accountId && isLeaseActive(l, now));
  file.leases.push({ accountId, pid, startedAt: new Date(now).toISOString() });
  writeAccountMarks(paths, file);
  return true;
}

export function releaseLease(paths: EvolverPaths, accountId: string, pid: number = process.pid): void {
  const file = readAccountMarks(paths);
  file.leases = file.leases.filter((l) => !(l.accountId === accountId && l.pid === pid));
  writeAccountMarks(paths, file);
}

/** Drop expired/dead leases (called at evolution startup). */
export function pruneLeases(paths: EvolverPaths, now: number = Date.now()): void {
  const file = readAccountMarks(paths);
  const active = file.leases.filter((l) => isLeaseActive(l, now));
  if (active.length !== file.leases.length) {
    file.leases = active;
    writeAccountMarks(paths, file);
  }
}

export function marksFileExists(paths: EvolverPaths): boolean {
  return fs.existsSync(accountMarksPath(paths));
}
