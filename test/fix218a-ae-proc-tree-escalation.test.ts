/**
 * Dispatch 218-A / AE-Z2-01 → dispatch 229-2 接入映射：旧版 VM 断言 worker 内联 posix-tree 的
 * publishCapturedTargets/1000ms escalation/pendingResult/finalize 形态。接入后 worker 不再含任何杀树算法，
 * 只调用唯一异步驱动 tree.terminateAsync(pid,{reason,onAppend})，按其终态 Outcome 决定 finalize；
 * SAB 中继改由 onAppend 追加 (pid,pgid,start)。以下在 VM 中运行真实 eval worker 字符串并注入假
 * terminateAsync：验证 (1) root close 后绝不提前写结果，异步驱动终态后才 finalize；(2) onAppend 与主线程
 * 解码一致且保留启动时刻；(3) Unconfirmed 显式写入结果，不再只报 ETIMEDOUT。
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import vm from "node:vm";
import { __execWorkerSourceForTest, decodeWorkerTargetRelay, WORKER_CONTROL_WORDS } from "../dist/utils/proc.js";

interface FakeTimer { fn: () => void; ms: number; cleared: boolean; kind: "timeout" | "interval"; }
interface TerminationCall { pid: number; options: { reason: string; onAppend?: (added: Array<{ pid: number; pgid: number; start: number }>) => void }; }
interface Outcome { ok: boolean; reason?: string; live?: number; captured?: number; escalated?: boolean; }

function runWorker(timeout = 5000) {
  const sab = new SharedArrayBuffer(WORKER_CONTROL_WORDS * 4);
  const state = new Int32Array(sab);
  const timers: FakeTimer[] = [];
  let nextTimerId = 1;
  const timerById = new Map<number, FakeTimer>();
  const written: Array<{ file: string; data: string }> = [];
  const calls: TerminationCall[] = [];
  let resolveTermination: ((outcome: Outcome) => void) | undefined;
  const tree = {
    terminateAsync(pid: number, options: TerminationCall["options"]): Promise<Outcome> {
      calls.push({ pid, options });
      return new Promise<Outcome>((resolve) => { resolveTermination = resolve; });
    },
  };
  const child = Object.assign(new EventEmitter(), { pid: 4100, stdout: null, stderr: null, stdin: null, kill(): boolean { return true; }, unref(): void {} });
  const workerData = {
    command: process.execPath, args: [], sab,
    resultFile: "/virtual/evolver-exec-result.json",
    treeTerminationPath: "/virtual/tree-termination.js",
    opts: { stdio: "ignore", timeout, killSignal: "SIGTERM", maxBuffer: 1024 * 1024 },
  };
  const fakeRequire = (id: string): unknown => {
    if (id === "node:fs") return { writeFileSync(file: string, data: string) { written.push({ file, data }); } };
    if (id === "node:child_process") return { spawn: () => child };
    if (id === "node:worker_threads") return { workerData };
    if (id === workerData.treeTerminationPath) return tree;
    throw new Error("unexpected worker require: " + id);
  };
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
  const context: Record<string, unknown> = {
    require: fakeRequire,
    process: { platform: "linux", env: {} as Record<string, string>, pid: 999_999, kill(): boolean { return true; } },
    workerData, Buffer, TextDecoder, console, Atomics, SharedArrayBuffer, Int32Array,
    setTimeout: fakeTimers.setTimeout, clearTimeout: fakeTimers.clearTimeout,
    setInterval: fakeTimers.setInterval, clearInterval: fakeTimers.clearInterval,
  };
  vm.createContext(context);
  vm.runInContext(__execWorkerSourceForTest(), context, { filename: "evolver-exec-worker.js" });
  return {
    state, written, calls, child, timers,
    triggerTimeout() {
      const due = timers.filter((t) => t.kind === "timeout" && t.ms === timeout && !t.cleared);
      assert.equal(due.length, 1, "worker installed exactly one timeout timer");
      due[0]!.fn();
    },
    async resolve(outcome: Outcome) {
      assert.ok(resolveTermination, "worker must have called terminateAsync");
      resolveTermination(outcome);
      await Promise.resolve();
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

const BASE = 1_800_000_000_000;

test("AE-Z2-01 worker → 229-2: timeout calls terminateAsync(pid,{reason:'timeout',onAppend}); root close alone never finalizes", async () => {
  const w = runWorker();
  w.triggerTimeout();
  assert.equal(w.calls.length, 1);
  assert.equal(w.calls[0]!.pid, 4100);
  assert.equal(w.calls[0]!.options.reason, "timeout");
  assert.equal(typeof w.calls[0]!.options.onAppend, "function");
  w.calls[0]!.options.onAppend!([
    { pid: 4100, pgid: 4100, start: BASE },
    { pid: 4102, pgid: 4102, start: BASE + 1234 },
  ]);
  // 主机 main-thread 解码同一 SAB 中继：追加目标含精确启动时刻。
  assert.deepEqual(decodeWorkerTargetRelay(w.state), {
    targets: [{ pid: 4100, pgid: 4100, start: BASE }, { pid: 4102, pgid: 4102, start: BASE + 1234 }],
    complete: true,
  });
  // Root exits on SIGTERM immediately; worker is still awaiting terminal Outcome -> must not write result.
  w.child.emit("close", null, "SIGTERM");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(w.written.length, 0, "root close is not terminal while terminateAsync still pending");
  assert.equal(Atomics.load(w.state, 0), 0);
  await w.resolve({ ok: true, captured: 2, escalated: true });
  assert.equal(w.written.length, 1, "result written exactly once after terminal outcome");
  const result = JSON.parse(w.written[0]!.data) as { ok: boolean; error: { code: string; terminationUnconfirmed?: boolean } };
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "ETIMEDOUT");
  assert.equal(result.error.terminationUnconfirmed, undefined, "confirmed termination keeps original failure shape");
  assert.equal(Atomics.load(w.state, 0), 1);
  assert.ok(w.calls.length === 1, "single async termination driver invocation");
});

test("AE-Z2-01 worker → 229-2: Unconfirmed outcome is surfaced explicitly on the original timeout error", async () => {
  const w = runWorker(5000);
  w.triggerTimeout();
  w.child.emit("close", null, "SIGTERM");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(w.written.length, 0);
  await w.resolve({ ok: false, reason: "targets_alive", live: 1 });
  assert.equal(w.written.length, 1);
  const result = JSON.parse(w.written[0]!.data) as { error: { message: string; terminationUnconfirmed?: boolean; terminationReason?: string } };
  assert.equal(result.error.terminationUnconfirmed, true);
  assert.equal(result.error.terminationReason, "targets_alive");
  assert.match(result.error.message, /未能确认进程树已终止（targets_alive）/);
});

test("229-2 worker source no longer embeds any kill/BFS/escalation implementation", () => {
  const source = __execWorkerSourceForTest();
  for (const forbidden of ["publishCapturedTargets", "resolvePosixEscalationTargets", "unionTargets", "killTree", "signalPosixTargets", "posixTreeTargets", "spawnSync(taskkill"]) {
    assert.ok(!source.includes(forbidden), "worker must not embed old implementation: " + forbidden);
  }
  assert.match(source, /tree\.terminateAsync\(pid,\s*\{\s*reason:\s*reason,\s*onAppend:\s*publishTargets\s*\}\)/);
  assert.match(source, /terminationOutcome\.ok === false/);
});
