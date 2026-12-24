/**
 * fix-51d G4-01 (Layer B) — POSIX process-tree collection + parent-death detection
 * for the synchronous CLI executor (src/utils/proc.ts).
 *
 * The pure parsing/BFS/decision functions are host-independent (unit-tested on any
 * platform, incl. Windows). The real ps spawn + signal delivery only runs on POSIX;
 * the real detached-tree sweep is verified at the cage Linux gate.
 *
 * Mirrors the plugin-side helpers in paseo-plugin/server/cli-process.ts (Layer A);
 * the EXEC_WORKER_SOURCE in proc.ts inlines the same ps command + safety filters
 * because the eval'd worker cannot import this module.
 */
import { spawnSync } from "node:child_process";

export interface PosixProcRow { pid: number; ppid: number; pgid: number; }

/** Pure parser for `ps -eo pid=,ppid=,pgid=`; skips blank/malformed/non-positive rows. */
export function parsePosixPsTable(text: string): PosixProcRow[] {
  const rows: PosixProcRow[] = [];
  for (const line of text.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/).filter(Boolean);
    if (parts.length < 3) continue;
    const pid = Number(parts[0]);
    const ppid = Number(parts[1]);
    const pgid = Number(parts[2]);
    if (!Number.isInteger(pid) || !Number.isInteger(ppid) || !Number.isInteger(pgid)) continue;
    if (pid <= 0) continue;
    rows.push({ pid, ppid, pgid });
  }
  return rows;
}

export interface PosixTreeTargets { pgids: number[]; pids: number[]; }

/*
 * fix 218-A / AE-Z2-01: shared-memory relay layout for the FIRST descendant snapshot captured
 * by the worker's SIGTERM/kill escalation. The main thread's supervision loop is synchronous
 * (Atomics.wait), so worker `postMessage` events cannot be consumed while it waits; the worker
 * publishes the captured PGIDs/PIDs into the same Int32Array control block instead. Slots 0..4
 * keep their existing meaning (state/heartbeat/pid/abort/spawning).
 */
export const WORKER_TARGETS_MAX_ENTRIES = 64;
export const WORKER_TARGETS_PGID_COUNT_SLOT = 5;
export const WORKER_TARGETS_PID_COUNT_SLOT = 6;
export const WORKER_TARGETS_PGID_BASE_SLOT = 7;
export const WORKER_TARGETS_PID_BASE_SLOT = WORKER_TARGETS_PGID_BASE_SLOT + WORKER_TARGETS_MAX_ENTRIES;
export const WORKER_CONTROL_WORDS = WORKER_TARGETS_PID_BASE_SLOT + WORKER_TARGETS_MAX_ENTRIES;

/** Read the worker-published first snapshot from the shared control block; null when none captured. */
export function decodeWorkerCapturedTargets(slots: ArrayLike<number>): PosixTreeTargets | null {
  if (!slots || slots.length < WORKER_CONTROL_WORDS) return null;
  const clamp = (value: number): number => (Number.isInteger(value) && value > 0 ? Math.min(value, WORKER_TARGETS_MAX_ENTRIES) : 0);
  const pgidCount = clamp(Number(slots[WORKER_TARGETS_PGID_COUNT_SLOT]));
  const pidCount = clamp(Number(slots[WORKER_TARGETS_PID_COUNT_SLOT]));
  if (pgidCount === 0 && pidCount === 0) return null;
  const pgids: number[] = [];
  const pids: number[] = [];
  for (let i = 0; i < pgidCount; i += 1) pgids.push(Number(slots[WORKER_TARGETS_PGID_BASE_SLOT + i]));
  for (let i = 0; i < pidCount; i += 1) pids.push(Number(slots[WORKER_TARGETS_PID_BASE_SLOT + i]));
  return { pgids, pids };
}

/**
 * Union of two target snapshots, deduped independently for PGIDs and PIDs (first snapshot order
 * first, then any target only the second snapshot knows about). Returns null only when both are null.
 */
export function mergePosixTreeTargets(
  first: PosixTreeTargets | null,
  second: PosixTreeTargets | null,
): PosixTreeTargets | null {
  if (!first && !second) return null;
  const pgids: number[] = [];
  const pids: number[] = [];
  for (const targets of [first, second]) {
    if (!targets) continue;
    for (const pgid of targets.pgids) if (!pgids.includes(pgid)) pgids.push(pgid);
    for (const pid of targets.pids) if (!pids.includes(pid)) pids.push(pid);
  }
  return { pgids, pids };
}

/**
 * Pure SIGKILL-escalation target choice aligned with the plugin-side cli-process.ts.
 * fix 220-A / AE-Z2-01-R1: the SIGKILL target set is ALWAYS "first captured snapshot ∪ live-root
 * rescan". A rescan after SIGTERM may lose a detached grandchild whose intermediate parent
 * already died and was re-parented to init, even while the root is still alive; it may only add
 * descendants spawned during the grace window, never replace the first snapshot. Once the root
 * has exited (close fires early because it had no stdio pipes) the first captured snapshot wins.
 */
export function resolvePosixEscalationTargets(
  rootAlive: boolean,
  rescan: PosixTreeTargets | null,
  captured: PosixTreeTargets | null,
): PosixTreeTargets | null {
  if (rootAlive && rescan) return mergePosixTreeTargets(captured, rescan);
  return captured ?? rescan;
}

/**
 * Pure main-thread hard-deadline fallback choice: union the targets the worker already captured
 * for its escalation with a fresh live-root ps BFS; either side may be null. The captured
 * snapshot is never dropped, and a rescan can only add targets.
 */
export function resolvePosixFallbackTargets(
  captured: PosixTreeTargets | null,
  live: PosixTreeTargets | null,
): PosixTreeTargets | null {
  return mergePosixTreeTargets(captured, live);
}

/**
 * Pure BFS over the ppid chain: rootPid + ALL descendants (incl. detached groups).
 * Safety: never target pid <= 1, selfPid, or selfPgid (the caller's own group).
 */
export function collectPosixTree(rows: PosixProcRow[], rootPid: number, selfPid: number, selfPgid: number): PosixTreeTargets {
  const rowByPid = new Map<number, PosixProcRow>();
  const childrenByParent = new Map<number, number[]>();
  for (const row of rows) {
    rowByPid.set(row.pid, row);
    const siblings = childrenByParent.get(row.ppid) ?? [];
    siblings.push(row.pid);
    childrenByParent.set(row.ppid, siblings);
  }
  const descendants: number[] = [];
  const seen = new Set<number>([rootPid]);
  const queue: number[] = [rootPid];
  while (queue.length) {
    const current = queue.shift()!;
    for (const child of childrenByParent.get(current) ?? []) {
      if (seen.has(child)) continue;
      seen.add(child);
      descendants.push(child);
      queue.push(child);
    }
  }
  const pgids: number[] = [];
  const addPgid = (pgid: number) => {
    if (pgid <= 1 || pgid === selfPgid || pgids.includes(pgid)) return;
    pgids.push(pgid);
  };
  for (const pid of descendants) {
    const row = rowByPid.get(pid);
    if (row) addPgid(row.pgid);
  }
  const rootRow = rowByPid.get(rootPid);
  if (rootRow) addPgid(rootRow.pgid);
  const pids = [rootPid, ...descendants].filter((pid) => pid > 1 && pid !== selfPid);
  return { pgids, pids };
}

/**
 * Pure parent-death decision for the execPlanSync supervision loop. POSIX only;
 * the initial ppid must be a real parent (> 1, i.e. not already init-orphaned) and
 * the current ppid must differ (re-parenting proves the original parent exited).
 */
export function parentDeathDetected(initialPpid: number, currentPpid: number, platform: NodeJS.Platform): boolean {
  return platform !== "win32" && initialPpid > 1 && currentPpid !== initialPpid;
}

/** Snapshot the live descendant tree via short-timeout ps; null on failure (fallback to -pid). */
export function posixTreeTargets(pid: number): PosixTreeTargets | null {
  let text: string;
  try {
    const result = spawnSync("ps", ["-eo", "pid=,ppid=,pgid="], { encoding: "utf8", timeout: 2_000, windowsHide: true });
    if (result.status !== 0 || typeof result.stdout !== "string") return null;
    text = result.stdout;
  } catch {
    return null;
  }
  const rows = parsePosixPsTable(text);
  const selfRow = rows.find((row) => row.pid === process.pid);
  if (!selfRow) return null;
  return collectPosixTree(rows, pid, process.pid, selfRow.pgid);
}

/** Signal collected PGIDs (descendant groups first) + fallback PIDs + the root group. */
export function signalPosixTargets(targets: PosixTreeTargets | null, pid: number, signal: NodeJS.Signals): void {
  if (targets) {
    for (const pgid of targets.pgids) { try { process.kill(-pgid, signal); } catch { /* gone / not a leader */ } }
    for (const target of targets.pids) { try { process.kill(target, signal); } catch { /* already gone */ } }
  }
  try { process.kill(-pid, signal); } catch { /* already gone */ }
}
