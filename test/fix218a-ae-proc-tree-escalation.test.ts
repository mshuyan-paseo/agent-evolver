/**
 * Dispatch 218-A / AE-Z2-01 — the synchronous root CLI executor must keep its SIGKILL
 * escalation alive after a fast-exiting root closes, and must escalate using the FIRST
 * captured descendant snapshot (never conditioned on the root still being alive).
 *
 * Windows cannot fork detached POSIX grandchildren or rely on `ps`, so the real generated
 * worker source is executed in a VM with injected timers / child / posix-tree mocks. Every
 * assertion runs on every platform (nothing is skipped). The pure target-resolution helpers
 * exercised here are the same ones the compiled worker and main-thread fallback call.
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import vm from "node:vm";
import { __execWorkerSourceForTest } from "../dist/utils/proc.js";
import {
  decodeWorkerCapturedTargets,
  resolvePosixEscalationTargets,
  resolvePosixFallbackTargets,
  WORKER_CONTROL_WORDS,
  type PosixTreeTargets,
} from "../dist/utils/posix-tree.js";

interface FakeTimer { fn: () => void; ms: number; cleared: boolean; kind: "timeout" | "interval"; }
interface SignalCall { targets: PosixTreeTargets | null; pid: number; signal: string; }

function cloneTargets(targets: PosixTreeTargets | null): PosixTreeTargets | null {
  return targets ? { pgids: [...targets.pgids], pids: [...targets.pids] } : null;
}

function runWorker(opts: { timeout: number; initialTargets: PosixTreeTargets; afterTermTargets?: PosixTreeTargets | null; withResolver?: boolean }) {
  const sab = new SharedArrayBuffer(WORKER_CONTROL_WORDS * 4);
  const state = new Int32Array(sab);
  const timers: FakeTimer[] = [];
  let nextTimerId = 1;
  const timerById = new Map<number, FakeTimer>();
  const written: Array<{ file: string; data: string }> = [];
  const treeCalls: number[] = [];
  const signalCalls: SignalCall[] = [];
  let liveTargets: PosixTreeTargets | null = cloneTargets(opts.initialTargets);
  const pt: {
    posixTreeTargets(pid: number): PosixTreeTargets | null;
    signalPosixTargets(targets: PosixTreeTargets | null, pid: number, signal: string): void;
    resolvePosixEscalationTargets?: typeof resolvePosixEscalationTargets;
  } = {
    posixTreeTargets(pid: number): PosixTreeTargets | null {
      treeCalls.push(pid);
      return cloneTargets(liveTargets);
    },
    signalPosixTargets(targets: PosixTreeTargets | null, pid: number, signal: string): void {
      signalCalls.push({ targets: cloneTargets(targets), pid, signal });
      // Once SIGTERM is delivered the root may die immediately, leaving its detached
      // grandchildren alive and re-parented; a fresh ppid BFS then finds nothing.
      if (signal === "SIGTERM") liveTargets = cloneTargets(opts.afterTermTargets ?? null);
    },
    resolvePosixEscalationTargets,
  };
  if (opts.withResolver === false) delete pt.resolvePosixEscalationTargets;
  const child = Object.assign(new EventEmitter(), {
    pid: 4100,
    exitCode: null as number | null,
    signalCode: null as string | null,
    stdout: null,
    stderr: null,
    stdin: null,
    kill(): boolean { return true; },
  });
  const fakeFs = {
    writeFileSync(file: string, data: string) { written.push({ file, data }); },
  };
  const fakeProcess = { platform: "linux", env: {} as Record<string, string>, pid: 999_999, kill(): boolean { return true; } };
  const fakeTimers = {
    setTimeout(fn: () => void, ms: number): number {
      const id = nextTimerId++;
      const entry: FakeTimer = { fn, ms, cleared: false, kind: "timeout" };
      timers.push(entry); timerById.set(id, entry);
      return id;
    },
    clearTimeout(id: number): void { const entry = timerById.get(id); if (entry) entry.cleared = true; },
    setInterval(fn: () => void, ms: number): number {
      const id = nextTimerId++;
      const entry: FakeTimer = { fn, ms, cleared: false, kind: "interval" };
      timers.push(entry); timerById.set(id, entry);
      return id;
    },
    clearInterval(id: number): void { const entry = timerById.get(id); if (entry) entry.cleared = true; },
  };
  const workerData = {
    command: process.execPath,
    args: [],
    sab,
    resultFile: "/virtual/evolver-exec-result.json",
    posixTreePath: "/virtual/posix-tree.js",
    opts: { stdio: "ignore", timeout: opts.timeout, killSignal: "SIGTERM", maxBuffer: 1024 * 1024 },
  };
  const fakeRequire = (id: string): unknown => {
    if (id === "node:fs") return fakeFs;
    if (id === "node:path") return { join: (...parts: string[]) => parts.join("/") };
    if (id === "node:child_process") return { spawn: () => child, spawnSync: () => ({ status: 1 }) };
    if (id === "node:worker_threads") return { workerData };
    if (id === workerData.posixTreePath) return pt;
    throw new Error("unexpected worker require: " + id);
  };
  const context: Record<string, unknown> = {
    require: fakeRequire,
    process: fakeProcess,
    workerData,
    Buffer,
    TextDecoder,
    console,
    Atomics,
    SharedArrayBuffer,
    Int32Array,
    setTimeout: fakeTimers.setTimeout,
    clearTimeout: fakeTimers.clearTimeout,
    setInterval: fakeTimers.setInterval,
    clearInterval: fakeTimers.clearInterval,
  };
  vm.createContext(context);
  vm.runInContext(__execWorkerSourceForTest(), context, { filename: "evolver-exec-worker.js" });
  const pending = (kind: FakeTimer["kind"], ms: number) => timers.filter((t) => t.kind === kind && t.ms === ms && !t.cleared);
  return {
    state, timers, written, treeCalls, signalCalls, child,
    pending,
    triggerTimeout() {
      const timeout = pending("timeout", opts.timeout);
      assert.equal(timeout.length, 1, "worker installed exactly one timeout timer");
      timeout[0]!.fn();
    },
    fireEscalation() {
      const escalation = pending("timeout", 1000);
      assert.equal(escalation.length, 1, "SIGKILL escalation timer is still armed and pending");
      escalation[0]!.fn();
    },
  };
}

const T1: PosixTreeTargets = { pgids: [7001, 7002], pids: [4100, 4101, 4102] };
// After SIGTERM kills the intermediate parent A (4101) the detached grandchild G (7002/4102)
// is re-parented to init and disappears from the root's ppid BFS; the rescan only still sees
// the root group plus a newly spawned child (7003/4103).
const T2: PosixTreeTargets = { pgids: [7001, 7003], pids: [4100, 4103] };
const UNION: PosixTreeTargets = { pgids: [7001, 7002, 7003], pids: [4100, 4101, 4102, 4103] };
// Rescan that lost G and saw nothing new at all (only the live root remains reachable).
const T_RESCAN_ROOT_ONLY: PosixTreeTargets = { pgids: [7001], pids: [4100] };

test("AE-Z2-01-R1 pure helpers: escalation is captured ∪ live-root rescan (deduped per list), never less than captured", () => {
  assert.deepEqual(resolvePosixEscalationTargets(false, T2, T1), T1, "dead root: captured snapshot wins over a rescan");
  assert.deepEqual(resolvePosixEscalationTargets(false, null, T1), T1, "dead root + failed rescan still escalates captured targets");
  assert.deepEqual(resolvePosixEscalationTargets(true, T2, T1), UNION, "live root: captured G survives and the fresh rescan only adds new descendants");
  assert.deepEqual(resolvePosixEscalationTargets(true, T_RESCAN_ROOT_ONLY, T1), T1, "live root whose rescan lost the detached grandchild still escalates the captured PGID/PID");
  assert.deepEqual(resolvePosixEscalationTargets(true, null, T1), T1, "live root + failed rescan falls back to captured targets");
  assert.deepEqual(resolvePosixEscalationTargets(true, T2, null), T2, "without a captured snapshot the live rescan is used");
  assert.deepEqual(resolvePosixEscalationTargets(true, T1, T1), T1, "overlapping snapshots are deduped per PID/PGID list");
  assert.deepEqual(resolvePosixFallbackTargets(T1, T2), UNION, "main-thread hard-deadline fallback is captured ∪ live-root rescan");
  assert.deepEqual(resolvePosixFallbackTargets(T1, null), T1, "without a live rescan the captured snapshot is reused");
  assert.deepEqual(resolvePosixFallbackTargets(null, T2), T2, "without a captured snapshot the live BFS is used");
});

test("AE-Z2-01 worker: a fast-exiting root no longer cancels SIGKILL escalation of captured detached grandchildren", () => {
  const w = runWorker({ timeout: 120, initialTargets: T1 });
  assert.equal(w.child.listenerCount("close"), 1, "worker attached its close handler");
  w.triggerTimeout();
  assert.equal(w.signalCalls.length, 1, "SIGTERM sent once to the initial tree");
  assert.equal(w.signalCalls[0]!.signal, "SIGTERM");
  assert.deepEqual(w.signalCalls[0]!.targets, T1);
  assert.equal(w.pending("timeout", 1000).length, 1, "SIGKILL escalation is armed for the captured tree");

  // The worker published the FIRST snapshot into shared memory for the main-thread fallback.
  assert.deepEqual(decodeWorkerCapturedTargets(w.state), T1, "captured targets relayed through shared control block");
  assert.deepEqual(resolvePosixFallbackTargets(decodeWorkerCapturedTargets(w.state), null), T1,
    "main-thread fallback would still reach the descendants after the root exited");

  // Root ignores nothing or exits on SIGTERM immediately: stdio was ignored, so close fires now.
  w.child.exitCode = 0;
  w.child.signalCode = "SIGTERM";
  w.child.emit("close", 0, "SIGTERM");
  assert.equal(w.pending("timeout", 1000).length, 1, "finish() must NOT cancel the pending SIGKILL escalation");
  assert.equal(w.written.length, 0, "terminal result is held until the escalation actually signals the descendants");

  const treeCallsBefore = w.treeCalls.length;
  w.fireEscalation();
  assert.equal(w.treeCalls.length, treeCallsBefore, "dead root is not re-scanned with a futile ppid BFS");
  const kill = w.signalCalls.at(-1)!;
  assert.equal(kill.signal, "SIGKILL");
  assert.equal(kill.pid, 4100);
  assert.deepEqual(kill.targets, T1, "SIGKILL uses the FIRST captured PGIDs/PIDs even though the root is dead");
  assert.equal(w.written.length, 1, "result written only after the SIGKILL escalation ran");
  assert.equal(Atomics.load(w.state, 0), 1, "worker reaches its terminal state");
  const result = JSON.parse(w.written[0]!.data) as { ok: boolean; error?: { code?: string; signal?: string } };
  assert.equal(result.ok, false);
  assert.equal(result.error?.code, "ETIMEDOUT");
  assert.equal(result.error?.signal, "SIGTERM");
  assert.equal(w.timers.filter((t) => t.kind === "interval" && !t.cleared).length, 0, "heartbeat/poll intervals are cleared on finalize");
});

test("AE-Z2-01-R1 worker adversarial: live root + dead middle parent + rescan losing the detached grandchild still SIGKILLs the captured G PGID/PID", () => {
  const w = runWorker({ timeout: 120, initialTargets: T1, afterTermTargets: T2 });
  w.triggerTimeout();
  assert.equal(w.child.exitCode, null, "root is still alive at escalation time");
  assert.equal(w.pending("timeout", 1000).length, 1, "escalation armed");
  w.fireEscalation();
  const kill = w.signalCalls.at(-1)!;
  assert.equal(kill.signal, "SIGKILL");
  assert.deepEqual(kill.targets, UNION, "SIGKILL keeps the captured G (PGID 7002 / PID 4102) and adds the rescan's new descendants");
  assert.ok(kill.targets?.pgids.includes(7002), "captured detached grandchild process group is still targeted");
  assert.ok(kill.targets?.pids.includes(4102), "captured detached grandchild PID is still targeted");
  assert.ok(kill.targets?.pgids.includes(7003) && kill.targets?.pids.includes(4103), "new descendants found during the grace window are added");
  assert.equal(w.treeCalls.length, 2, "a live root is re-scanned once during escalation");
  assert.equal(w.written.length, 0, "without a close event the result awaits the child's own close");
  // The shared relay still carries the FIRST snapshot for main's fallback.
  assert.deepEqual(decodeWorkerCapturedTargets(w.state), T1);
});

test("AE-Z2-01-R1 worker adversarial: a rescan that sees only the live root never shrinks SIGKILL below the first captured snapshot", () => {
  const w = runWorker({ timeout: 120, initialTargets: T1, afterTermTargets: T_RESCAN_ROOT_ONLY });
  w.triggerTimeout();
  assert.equal(w.child.exitCode, null);
  w.fireEscalation();
  const kill = w.signalCalls.at(-1)!;
  assert.equal(kill.signal, "SIGKILL");
  assert.deepEqual(kill.targets, T1, "captured detached grandchild PGID/PID stays in the SIGKILL target set");
  assert.equal(w.treeCalls.length, 2, "rescan attempted once for the live root");
});

test("AE-Z2-01-R1 worker compatibility: the inline fallback (posix-tree without the resolver helper) also unions captured with a live-root rescan", () => {
  const w = runWorker({ timeout: 120, initialTargets: T1, afterTermTargets: T2, withResolver: false });
  w.triggerTimeout();
  assert.equal(w.child.exitCode, null);
  w.fireEscalation();
  const kill = w.signalCalls.at(-1)!;
  assert.equal(kill.signal, "SIGKILL");
  assert.deepEqual(kill.targets, UNION, "inline fallback must not replace the first snapshot with the rescan");
});

test("AE-Z2-01 worker: a live root whose rescan is unavailable still escalates the first captured snapshot", () => {
  const w = runWorker({ timeout: 120, initialTargets: T1, afterTermTargets: null });
  w.triggerTimeout();
  assert.equal(w.child.exitCode, null);
  w.fireEscalation();
  const kill = w.signalCalls.at(-1)!;
  assert.equal(kill.signal, "SIGKILL");
  assert.deepEqual(kill.targets, T1);
  assert.equal(w.treeCalls.length, 2, "rescan attempted once for the live root");
});
