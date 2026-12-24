/**
 * Dispatch 224-A / AE-01 → dispatch 229-2 接入映射：旧版用 esbuild 私有导出 core-lifecycle.ts 的 stopTree
 * 并以虚拟 POSIX 表驱动；stopTree 已删除，同一算法迁至 shared/tree-termination.ts 的纯引擎。原 6 条行为
 * 断言逐条映射为引擎层：根快退孙抗 TERM 仍升级确认、慢退早返、即时全退零等待、抗 KILL 到期未确认、
 * 活根并集+新生 B、ps 不可用按 r3/批准决定显式 Unconfirmed（旧“正常 resolve”断言变更）。适配器接线断言
 * 留在 fix220a 与新增 fix229b 集成测试。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_POLICY, TreeTermination, type PsRow } from "../shared/tree-termination.ts";

const BASE = 1_800_000_000_000;
const SELF = 9999;
const row = (pid: number, ppid: number, pgid: number, patch: Partial<PsRow> = {}): PsRow => ({ pid, ppid, pgid, stat: "S", start: BASE, ...patch });
const table = (...rows: PsRow[]): PsRow[] => [row(SELF, 1, SELF, { stat: "Ss" }), ...rows];
const engine = (root = 4100) => new TreeTermination(root, { selfPid: SELF, selfPgid: SELF });

test("AE-01 (原 #1): root exits on SIGTERM while a detached grandchild ignores it — SIGKILL still reaches first snapshot and only resolves once it is gone", () => {
  const e = engine();
  const initial = table(row(4100, SELF, 4100), row(4101, 4100, 4100), row(4102, 4101, 4102));
  const first = e.requestStop("timeout", 0, initial);
  assert.ok(first.signals.some((s) => s.kind === "group" && s.value === 4102 && s.signal === "SIGTERM"));
  // TERM 后中间父死、根快退，只余独立组 G(4102)。
  const onlyG = table(row(4102, 1, 4102));
  assert.equal(e.tick(DEFAULT_POLICY.pollMs, onlyG).done, false);
  assert.equal(e.phase, "graceful", "根退出/根组消失不得提前确认或取消升级");
  const forced = e.tick(DEFAULT_POLICY.graceMs, onlyG);
  assert.deepEqual(forced.signals.map((s) => `${s.kind}:${s.value}:${s.signal}`), ["group:4102:SIGKILL", "pid:4102:SIGKILL"]);
  assert.equal(forced.done, false, "发出 SIGKILL 不是成功");
  const done = e.tick(DEFAULT_POLICY.graceMs + DEFAULT_POLICY.pollMs, table());
  assert.deepEqual(done.outcome, { ok: true, captured: 3, escalated: true });
  assert.equal(e.phase, "stopped");
});

test("AE-01 (原 #2): waits for a slow-but-tracked grandchild instead of returning when the root group empties", () => {
  const e = engine();
  const initial = table(row(4100, SELF, 4100), row(4102, 4100, 4102));
  e.requestStop("timeout", 0, initial);
  assert.equal(e.tick(DEFAULT_POLICY.pollMs, table(row(4102, 1, 4102))).done, false);
  const done = e.tick(200, table());
  assert.deepEqual(done.signals, [], "慢退期间不升级");
  assert.deepEqual(done.outcome, { ok: true, captured: 2, escalated: false });
});

test("AE-01 (原 #3): a target that survives SIGKILL makes outcome explicitly unconfirmed after confirmation", () => {
  const e = engine();
  const rows = table(row(4100, SELF, 4100));
  e.requestStop("timeout", 0, rows);
  e.tick(DEFAULT_POLICY.graceMs, rows);
  const retry = e.tick(DEFAULT_POLICY.graceMs + DEFAULT_POLICY.pollMs, rows);
  assert.equal(retry.done, false);
  assert.ok(retry.signals.length > 0, "确认窗内对仍存活者幂等重试 SIGKILL");
  const last = e.tick(DEFAULT_POLICY.graceMs + DEFAULT_POLICY.confirmMs, rows);
  assert.equal(last.done, true);
  assert.deepEqual(last.outcome, { ok: false, reason: "targets_alive", live: 1 });
  assert.equal(e.phase, "unconfirmed");
});

test("AE-01 (原 #4): every tracked target already gone returns promptly without extra waiting or SIGKILL", () => {
  const e = engine();
  e.requestStop("timeout", 0, table(row(4100, SELF, 4100), row(4102, 4100, 4102)));
  const done = e.tick(DEFAULT_POLICY.pollMs, table());
  assert.deepEqual(done.signals, []);
  assert.deepEqual(done.outcome, { ok: true, captured: 2, escalated: false });
});

test("AE-01 (原 #5): live root + grace-born B + rescan losing first-captured G — final SIGKILL covers first snapshot ∪ rescan", () => {
  const e = engine();
  const initial = table(row(4100, SELF, 4100), row(4101, 4100, 4100), row(4102, 4101, 4102));
  e.requestStop("timeout", 0, initial);
  const rescan = table(row(4100, SELF, 4100), row(4102, 1, 4102), row(4103, 4100, 4103));
  const mid = e.tick(DEFAULT_POLICY.pollMs, rescan);
  assert.deepEqual(mid.added.map((t) => t.pid), [4103]);
  const forced = e.tick(DEFAULT_POLICY.graceMs, rescan);
  for (const id of [4100, 4102, 4103]) {
    assert.ok(forced.signals.some((s) => s.kind === "pid" && s.value === id && s.signal === "SIGKILL"), "个体 " + id);
    assert.ok(forced.signals.some((s) => s.kind === "group" && s.value === id && s.signal === "SIGKILL"), "组 " + id);
  }
  assert.ok(!forced.signals.some((s) => s.value === 4101), "已死中间父不再发信号");
  assert.deepEqual(e.tick(DEFAULT_POLICY.graceMs + DEFAULT_POLICY.pollMs, table()).outcome, { ok: true, captured: 4, escalated: true });
});

test("AE-01 (原 #6): ps unavailable degrades to root group only and is ALWAYS Unconfirmed (r3: old normal resolve changed)", () => {
  const e = engine();
  let step = e.requestStop("timeout", 0, null);
  assert.deepEqual(step.signals.map((s) => `${s.kind}:${s.value}:${s.signal}`), ["group:4100:SIGTERM"]);
  step = e.tick(DEFAULT_POLICY.graceMs - 1, table());
  assert.deepEqual(step.signals, []);
  assert.equal(step.done, false);
  step = e.tick(DEFAULT_POLICY.graceMs, table());
  assert.deepEqual(step.signals.map((s) => `${s.kind}:${s.value}:${s.signal}`), ["group:4100:SIGKILL"]);
  assert.equal(step.done, true);
  assert.deepEqual(step.outcome, { ok: false, reason: "ps_unavailable", live: 1 });
});
