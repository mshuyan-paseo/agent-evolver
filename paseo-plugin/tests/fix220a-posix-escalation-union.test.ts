/**
 * Dispatch 220-A / AE-Z2-01-R1 → dispatch 229-2 接入映射：旧版直接断言 cli-process.ts 导出的
 * resolvePosixEscalationTargets(T1,T2) 纯函数与两处源码正则；唯一算法迁至 shared/tree-termination.ts 后，
 * 改为验证同一语义的纯引擎行为：集合只追加、重扫丢 G 不删 G、新增 B 追加、升级同时覆盖 G 与 B；
 * 两处适配器只允许调用异步驱动 terminateAsync，不再各自实现裁决。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { DEFAULT_POLICY, TreeTermination, type PsRow } from "../shared/tree-termination.ts";

const BASE = 1_800_000_000_000;
const SELF_PID = 9000;
const row = (pid: number, ppid: number, pgid: number): PsRow => ({ pid, ppid, pgid, stat: "S", start: BASE });
const table = (...rows: PsRow[]): PsRow[] => [row(SELF_PID, 1, SELF_PID), ...rows];

test("AE-Z2-01-R1 union behaviour: escalation keeps first-captured G, appends grace-born B, never replaces with rescan", () => {
  // 首快照 T1: R=4100, middle=4101, detached G=4102(pgid 4102).
  const t1 = table(row(4100, SELF_PID, 4100), row(4101, 4100, 4100), row(4102, 4101, 4102));
  const engine = new TreeTermination(4100, { selfPid: SELF_PID, selfPgid: SELF_PID });
  const first = engine.requestStop("timeout", 0, t1);
  assert.deepEqual(first.signals.map((s) => `${s.kind}:${s.value}:${s.signal}`), [
    "group:4100:SIGTERM", "group:4102:SIGTERM", "pid:4100:SIGTERM", "pid:4101:SIGTERM", "pid:4102:SIGTERM",
  ]);
  // SIGTERM 后：中间父 4101 死、G 被 init 收养（重扫从根不可达），根仍活且宽限内新生 B=4103。
  const rescan = table(row(4100, SELF_PID, 4100), row(4102, 1, 4102), row(4103, 4100, 4103));
  const mid = engine.tick(DEFAULT_POLICY.pollMs, rescan);
  assert.deepEqual(mid.added.map((t) => t.pid), [4103], "新后代只追加");
  assert.deepEqual(engine.captured.map((t) => t.pid), [4100, 4101, 4102, 4103], "重扫缺 G 不得删首快照 G");
  assert.deepEqual(mid.signals, []);
  // 恰在宽限截止用同一张新快照核验身份后 KILL：G 与 B 都在集合内，已死 4101 不重发。
  const forced = engine.tick(DEFAULT_POLICY.graceMs, rescan);
  assert.deepEqual(forced.signals.map((s) => `${s.kind}:${s.value}:${s.signal}`), [
    "group:4100:SIGKILL", "group:4102:SIGKILL", "group:4103:SIGKILL",
    "pid:4100:SIGKILL", "pid:4102:SIGKILL", "pid:4103:SIGKILL",
  ]);
  const done = engine.tick(DEFAULT_POLICY.graceMs + DEFAULT_POLICY.pollMs, table());
  assert.deepEqual(done.outcome, { ok: true, captured: 4, escalated: true });
});

test("AE-Z2-01-R1 全表模式下重扫不会丢存活目标；若整表真的只剩根，则只杀已核验存活的根且仍按首快照数确认", () => {
  const t1 = table(row(4100, SELF_PID, 4100), row(4101, 4100, 4100), row(4102, 4101, 4102));
  const engine = new TreeTermination(4100, { selfPid: SELF_PID, selfPgid: SELF_PID });
  engine.requestStop("timeout", 0, t1);
  // 新引擎输入的是完整 ps 表：若 G 真存活，表内必有同身份行（见上一条）；这里模拟 G 确实已消失、全表只剩根。
  const rootOnly = table(row(4100, SELF_PID, 4100));
  const forced = engine.tick(DEFAULT_POLICY.graceMs, rootOnly);
  assert.deepEqual(forced.signals.map((s) => `${s.kind}:${s.value}:${s.signal}`), ["group:4100:SIGKILL", "pid:4100:SIGKILL"], "已消失的 G 不领信号，集合记录仍保留用于确认计数");
  assert.deepEqual(engine.tick(DEFAULT_POLICY.graceMs + DEFAULT_POLICY.pollMs, table()).outcome, { ok: true, captured: 3, escalated: true });
});

test("AE-Z2-01-R1 plugin wiring: both adapters use only terminateAsync from the single shared implementation", () => {
  const cli = readFileSync(resolve(import.meta.dirname, "..", "server", "cli-process.ts"), "utf8");
  const core = readFileSync(resolve(import.meta.dirname, "..", "server", "core-lifecycle.ts"), "utf8");
  for (const [name, source] of [["cli-process", cli], ["core-lifecycle", core]]) {
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    assert.doesNotMatch(code, /resolvePosixEscalationTargets|mergePosixTreeTargets|posixTreeTargets|signalPosixTargets|collectPosixTree|parsePosixPsTable/, name + " 不得残留旧裁决/旧 BFS");
    assert.doesNotMatch(code, /\bkillTree\b|\bstopTree\b|\btaskkill\b/, name + " 不得保留旧杀树或 taskkill 自实现");
    assert.match(code, /terminateAsync\(/, name + " 必须接入共享异步驱动");
    assert.doesNotMatch(code, /\bterminateSync\b/, name + " 不得使用仅限主线程兜底的同步驱动");
  }
});
