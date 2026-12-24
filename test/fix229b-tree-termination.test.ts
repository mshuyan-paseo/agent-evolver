/**
 * Dispatch 229-2 root-side integration checks that do not depend on a POSIX host:
 * - the hand-written authority remains paseo-plugin/shared/tree-termination.ts; the root copy is generated;
 * - the worker -> main SAB relay carries exact (pid,pgid,start) identities and overflow is never "complete";
 * - proc.ts contains no second termination implementation (static wiring is also asserted in fix51d/fix218a).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  WORKER_CONTROL_WORDS,
  WORKER_TARGET_COUNT_SLOT,
  WORKER_TARGET_OVERFLOW_SLOT,
  WORKER_TARGET_PGID_BASE,
  WORKER_TARGET_PID_BASE,
  WORKER_TARGET_START_HIGH_BASE,
  WORKER_TARGET_START_LOW_BASE,
  decodeWorkerTargetRelay,
  relayTerminationFailure,
} from "../dist/utils/proc.js";

test("229-2 根生成副本与插件唯一手写规范源逐字节一致（仅生成头不同）", () => {
  const canonical = fs.readFileSync(new URL("../paseo-plugin/shared/tree-termination.ts", import.meta.url), "utf8");
  const generated = fs.readFileSync(new URL("../src/generated/tree-termination.ts", import.meta.url), "utf8");
  const firstBreak = generated.indexOf("\n");
  assert.match(generated.slice(0, firstBreak), /^\/\/ @ts-nocheck -- AUTO-GENERATED from paseo-plugin\/shared\/tree-termination\.ts by scripts\/sync-tree-termination\.mjs; do not edit\.$/);
  assert.equal(generated.slice(firstBreak + 1), canonical);
});

test("229-2 SAB relay: append-only targets decode exact start ms; overflow flag makes relay explicitly incomplete", () => {
  const state = new Int32Array(new SharedArrayBuffer(WORKER_CONTROL_WORDS * 4));
  const BASE = 1_800_000_000_000;
  const write = (i: number, pid: number, pgid: number, start: number) => {
    state[WORKER_TARGET_PID_BASE + i] = pid;
    state[WORKER_TARGET_PGID_BASE + i] = pgid;
    state[WORKER_TARGET_START_LOW_BASE + i] = start >>> 0;
    state[WORKER_TARGET_START_HIGH_BASE + i] = Math.floor(start / 4294967296);
  };
  write(0, 4100, 4100, BASE);
  write(1, 4102, 4102, BASE + 1234);
  state[WORKER_TARGET_COUNT_SLOT] = 2;
  assert.deepEqual(decodeWorkerTargetRelay(state), {
    targets: [{ pid: 4100, pgid: 4100, start: BASE }, { pid: 4102, pgid: 4102, start: BASE + 1234 }],
    complete: true,
  });
  state[WORKER_TARGET_OVERFLOW_SLOT] = 1;
  const overflowed = decodeWorkerTargetRelay(state);
  assert.equal(overflowed.complete, false, "溢出不得报告完整，主线程只能显式 Unconfirmed(relay_incomplete)");
  assert.equal(overflowed.targets.length, 2, "已写入的目标仍可尽力清理，但不能冒充完整集合");
  state[WORKER_TARGET_COUNT_SLOT] = 65;
  assert.deepEqual(decodeWorkerTargetRelay(state), { targets: [], complete: false });
});

test("246-R85 [建议-3]: incomplete/overflowed relay never reports success even when best-effort partial termination returned ok", () => {
  const ok = { ok: true as const, captured: 3, escalated: true };
  assert.equal(relayTerminationFailure(true, ok), undefined, "complete relay + confirmed termination is the only success");
  assert.equal(relayTerminationFailure(false, ok), "relay_incomplete", "partial success is forced to explicit unconfirmed");
  assert.equal(relayTerminationFailure(false, { ok: false, reason: "ps_unavailable" }), "relay_incomplete", "relay incompleteness has precedence");
  assert.equal(relayTerminationFailure(true, { ok: false, reason: "targets_alive", live: 2 }), "targets_alive");
  assert.equal(relayTerminationFailure(true, { ok: false, reason: "taskkill_unverified" }), "taskkill_unverified");
});

test("229-2 proc.ts 只有一处终止接入：worker 用 terminateAsync，仅主线程失联兜底用 terminateSync", () => {
  const source = fs.readFileSync(new URL("../src/utils/proc.ts", import.meta.url), "utf8");
  assert.equal((source.match(/terminateAsync\(pid,\s*\{\s*reason:\s*reason,\s*onAppend:\s*publishTargets\s*\}\)/g) ?? []).length, 1);
  assert.equal((source.match(/=\s*terminateSync\(/g) ?? []).length, 2, "两处均在主线程：已知 pid 兜底与极端未知 pid 子进程兜底");
  assert.doesNotMatch(source.slice(source.indexOf("const EXEC_WORKER_SOURCE = `"), source.indexOf("interface ExecWorkerError")), /terminateSync\s*\(/, "worker 字符串内禁止同步驱动调用");
  assert.ok(!fs.existsSync(new URL("../src/utils/posix-tree.ts", import.meta.url)));
});
