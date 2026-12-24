/**
 * fix-51d G4-01 (Layer A) → dispatch 229-2 接入映射：原测试直接调用 cli-process.ts 的旧
 * parsePosixPsTable/collectPosixTree；唯一实现迁至 shared/tree-termination.ts 后，改为验证
 * parsePsTable/captureClosure/signalPlan 的同等行为与安全不变量。旧“畸形行静默跳过/空表回落根 PID”
 * 断言按 r3 严格解析与 capture_missing 新口径调整（见报告断言映射表）。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { TreeTermination, captureClosure, parsePsTable, signalPlan, terminateAsync, terminateSync, verifiedLive, type PsRow } from "../shared/tree-termination.ts";

const SELF_PID = 5000;
const SELF_PGID = 5000;
const BASE = 1_800_000_000_000;

function table(rows: Array<[number, number, number, string?]>): PsRow[] {
  return rows.map(([pid, ppid, pgid, stat]) => ({ pid, ppid, pgid, stat: stat ?? "S", start: BASE }));
}

test("G4-01 parsePsTable parses valid rows and ignores only blank lines (r3: malformed non-empty => whole null)", () => {
  const text = [
    "  100     1   100 Ss Thu Dec 24 22:00:00 2026",
    "101 100 101 S Thu Dec 24 22:00:00 2026",
    "",
    "   ",
    "103 100 103 R+ Thu Dec 24 22:00:00 2026",
  ].join("\n");
  const rows = parsePsTable(text);
  assert.ok(rows !== null);
  assert.deepEqual(rows.map((r) => [r.pid, r.ppid, r.pgid, r.stat]), [[100, 1, 100, "Ss"], [101, 100, 101, "S"], [103, 100, 103, "R+"]]);
  assert.equal(parsePsTable("abc 100 101"), null);
  assert.equal(parsePsTable("101 100 101 S not-a-date"), null);
});

test("G4-01 captureClosure collects a multi-level detached tree; signalPlan targets descendant groups and all fallback PIDs", () => {
  const rows = table([[SELF_PID, 1, SELF_PGID, "Ss"], [100, SELF_PID, 100], [101, 100, 101], [102, 101, 101], [103, 100, 103], [200, 1, 200]]);
  const targets = captureClosure(rows, 100, SELF_PID);
  assert.deepEqual(targets.map((t) => t.pid).sort((a, b) => a - b), [100, 101, 102, 103]);
  const plan = signalPlan(targets, rows, SELF_PID, SELF_PGID);
  assert.deepEqual(plan.pgids, [100, 101, 103]);
  assert.deepEqual([...plan.pids].sort((a, b) => a - b), [100, 101, 102, 103]);
  assert.ok(!plan.pids.includes(200) && !plan.pgids.includes(200) && !plan.pgids.includes(SELF_PGID));
});

test("G4-01 captureClosure/signalPlan never target self PID, self PGID, or pid/pgid <= 1", () => {
  const rows = table([[SELF_PID, 1, SELF_PGID, "Ss"], [1, 0, 1], [100, SELF_PID, 100], [101, 100, SELF_PGID], [102, 100, 1]]);
  const targets = captureClosure(rows, 100, SELF_PID);
  assert.deepEqual(targets.map((t) => t.pid), [100, 101, 102]);
  const plan = signalPlan(targets, rows, SELF_PID, SELF_PGID);
  assert.deepEqual(plan.pgids, [100], "自身组/组1永不出现在可发信号组");
  assert.ok(!plan.pids.includes(SELF_PID) && !plan.pids.includes(1));
});

test("G4-01 root with no descendants returns root target and root group/PID", () => {
  const rows = table([[SELF_PID, 1, SELF_PGID, "Ss"], [100, SELF_PID, 100]]);
  const targets = captureClosure(rows, 100, SELF_PID);
  assert.deepEqual(targets.map((t) => t.pid), [100]);
  assert.deepEqual(signalPlan(targets, rows, SELF_PID, SELF_PGID), { pids: [100], pgids: [100] });
});

test("G4-01 excludes caller own group even when root shares it (fallback keeps root/child PIDs)", () => {
  const rows = table([[SELF_PID, 1, SELF_PGID, "Ss"], [100, SELF_PID, SELF_PGID], [101, 100, 101]]);
  const targets = captureClosure(rows, 100, SELF_PID);
  assert.deepEqual(targets.map((t) => t.pid), [100, 101]);
  const plan = signalPlan(targets, rows, SELF_PID, SELF_PGID);
  assert.deepEqual(plan.pgids, [101]);
  assert.ok(plan.pids.includes(100) && plan.pids.includes(101));
});

test("G4-01 empty table captures nothing (r3/capture_missing replaces old root-PID fallback); zombies are not live", () => {
  assert.deepEqual(captureClosure([], 100, SELF_PID), []);
  assert.deepEqual(signalPlan([], [], SELF_PID, SELF_PGID), { pids: [], pgids: [] });
  const zombieRows = table([[SELF_PID, 1, SELF_PGID, "Ss"], [100, SELF_PID, 100, "Z+"]]);
  const targets = captureClosure(zombieRows, 100, SELF_PID);
  assert.deepEqual(targets.map((t) => t.pid), [100]);
  assert.deepEqual(verifiedLive(targets, zombieRows), []);
  assert.deepEqual(signalPlan(targets, zombieRows, SELF_PID, SELF_PGID), { pids: [], pgids: [] });
});

test("246-R85 [建议-1]: parsePsTable validates stat vocabulary and real calendar dates, so Zgarbage/normalized dates invalidate the whole table", () => {
  const valid = [
    "  100     1   100 Ss Thu Dec 24 22:00:00 2026",
    "  101   100   101 S<l+ Thu Dec 24 22:00:00 2026",
    "  102   100   100 R+ Thu Dec 24 22:00:00 2026",
    "  103   100   100 D Thu Dec 24 22:00:00 2026",
    "  104   100   100 T Thu Dec 24 22:00:00 2026",
    "  105   100   100 t Thu Dec 24 22:00:00 2026",
    "  106   100   100 Z+ Thu Dec 24 22:00:00 2026",
  ].join("\n");
  const rows = parsePsTable(valid);
  assert.ok(rows !== null, "documented POSIX/Linux/BSD state codes and common flags stay accepted");
  assert.deepEqual(rows.map((r) => r.stat), ["Ss", "S<l+", "R+", "D", "T", "t", "Z+"]);
  const badLines = [
    "101 100 101 garbage Thu Dec 24 22:00:00 2026",
    "101 100 101 - Thu Dec 24 22:00:00 2026",
    "101 100 101 Zgarbage Thu Dec 24 22:00:00 2026",
    "101 100 101 Sgarbage Thu Dec 24 22:00:00 2026",
    "101 100 101 S? Thu Dec 24 22:00:00 2026",
    "101 100 101 S Thu Feb 30 22:00:00 2026",
    "101 100 101 S Fri Dec 24 22:00:00 2026",
    "101 100 101 S Thu Dec 24 25:00:00 2026",
    "101 100 101 S Thu Dec 24 22:00:00 1969",
    "101 100 101 S 0",
    "101 100 101 S not-a-date",
  ];
  const goodPrefix = "100 1 100 Ss Thu Dec 24 22:00:00 2026\n";
  for (const bad of badLines) {
    assert.equal(parsePsTable(goodPrefix + bad), null, `any invalid non-empty row invalidates whole table: ${bad}`);
  }
  // A syntactically valid zombie row remains a zombie only after the stat vocabulary check passed.
  const zombies = parsePsTable("106 100 100 Z<g Thu Dec 24 22:00:00 2026");
  assert.equal(zombies, null, "invalid modifier after Z is not eligible for zombie exemption");
});

test("246-R85 [建议-2]: unsafe roots (0/1/-1/selfPid/selfPgid) never emit degenerate group signals or enter sync/async/Windows drivers", async () => {
  const selfPid = 5000;
  const selfPgid = 6000;
  for (const rootPid of [0, 1, -1, selfPid, selfPgid, 1.5, Number.NaN]) {
    const engine = new TreeTermination(rootPid, { selfPid, selfPgid, initial: [{ pid: 6100, pgid: 6100, start: BASE }] });
    const first = engine.requestStop("timeout", 0, null);
    assert.deepEqual(first.signals, [], `no degenerate group signal for rootPid=${rootPid}`);
    assert.deepEqual(first.added, []);
    assert.deepEqual(first.outcome, { ok: false, reason: "capture_missing" });
    assert.equal(engine.phase, "unconfirmed");
    assert.equal(engine.captured.length, 0, "unsafe root also ignores caller-supplied initial targets");
    assert.deepEqual(engine.requestStop("abort", 10, null), { signals: [], added: [], done: true, outcome: first.outcome });
    assert.deepEqual(engine.tick(20, null), { signals: [], added: [], done: true, outcome: first.outcome });

    let touched = 0;
    const syncOutcome = terminateSync(rootPid, {
      platform: "linux", selfPid, selfPgid, reason: "timeout",
      readTable: () => { touched += 1; return null; },
      send: () => { touched += 1; }, sleep: () => { touched += 1; },
    });
    assert.deepEqual(syncOutcome, { ok: false, reason: "capture_missing" });
    const asyncOutcome = await terminateAsync(rootPid, {
      platform: "linux", selfPid, selfPgid, reason: "timeout",
      readTable: async () => { touched += 1; return null; },
      send: () => { touched += 1; }, sleep: async () => { touched += 1; },
    });
    assert.deepEqual(asyncOutcome, { ok: false, reason: "capture_missing" });
    const winSync = terminateSync(rootPid, {
      platform: "win32", selfPid, selfPgid, reason: "dispose",
      now: () => { touched += 1; return 0; }, sleep: () => { touched += 1; }, send: () => { touched += 1; },
    });
    assert.deepEqual(winSync, { ok: false, reason: "taskkill_unverified" });
    const winAsync = await terminateAsync(rootPid, {
      platform: "win32", selfPid, selfPgid, reason: "dispose",
      now: () => { touched += 1; return 0; }, sleep: async () => { touched += 1; }, send: () => { touched += 1; },
    });
    assert.deepEqual(winAsync, { ok: false, reason: "taskkill_unverified" });
    assert.equal(touched, 0, `unsafe rootPid=${rootPid} must be rejected before any table read, sleep, signal or taskkill`);
  }
});
