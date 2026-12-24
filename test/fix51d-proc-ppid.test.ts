/**
 * fix-51d G4-01 (Layer B) → dispatch 229-2 接入映射：旧版导入 ../dist/utils/posix-tree.js 的
 * parsePosixPsTable/collectPosixTree/parentDeathDetected 并源码正则锁旧 worker 内联 helper。
 * posix-tree.ts 已删除；改为验证根生成副本 dist/generated/tree-termination.js 的纯函数，以及 worker 经
 * treeTerminationPath 调用唯一异步驱动 terminateAsync（根主线程兜底才用 terminateSync）。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  TreeTermination,
  captureClosure,
  parentDeathDetected,
  parsePsTable,
  signalPlan,
  type PsRow,
} from "../dist/generated/tree-termination.js";

const SELF_PID = 5000;
const SELF_PGID = 5000;
const BASE = 1_800_000_000_000;
const row = (pid: number, ppid: number, pgid: number, stat = "S"): PsRow => ({ pid, ppid, pgid, stat, start: BASE });

test("G4-01B parsePsTable parses valid rows, ignores blank lines, and rejects any malformed non-empty row as whole null", () => {
  const rows = parsePsTable(["  100 1 100 Ss Thu Dec 24 22:00:00 2026", "101 100 101 S Thu Dec 24 22:00:00 2026", "", "   ", "103 100 103 S Thu Dec 24 22:00:00 2026"].join("\n"));
  assert.ok(rows !== null);
  assert.deepEqual(rows.map((r) => [r.pid, r.ppid, r.pgid, r.stat]), [[100, 1, 100, "Ss"], [101, 100, 101, "S"], [103, 100, 103, "S"]]);
  for (const bad of [
    "abc 1 1", "0 1 1 S Thu Dec 24 22:00:00 2026", "101 100 101 S not-a-date", "garbage",
    "101 100 101 garbage Thu Dec 24 22:00:00 2026",
    "101 100 101 Zgarbage Thu Dec 24 22:00:00 2026",
    "101 100 101 - Thu Dec 24 22:00:00 2026",
    "101 100 101 S Thu Feb 30 22:00:00 2026",
    "101 100 101 S 0",
  ]) {
    assert.equal(parsePsTable("100 1 100 Ss Thu Dec 24 22:00:00 2026\n" + bad), null, bad);
  }
});

test("G4-01B captureClosure sweeps a multi-level detached tree; signalPlan emits root+descendant groups and excludes unrelated", () => {
  const rows = [row(1, 0, 1), row(SELF_PID, 1, SELF_PGID, "Ss"), row(100, SELF_PID, 100), row(101, 100, 101), row(102, 101, 101), row(103, 100, 103), row(200, 1, 200)];
  const targets = captureClosure(rows, 100, SELF_PID);
  assert.deepEqual(targets.map((t) => t.pid).sort((a, b) => a - b), [100, 101, 102, 103]);
  const plan = signalPlan(targets, rows, SELF_PID, SELF_PGID);
  assert.deepEqual(plan.pgids, [100, 101, 103]);
  assert.deepEqual([...plan.pids].sort((a, b) => a - b), [100, 101, 102, 103]);
  assert.ok(!plan.pids.includes(200) && !plan.pgids.includes(200));
});

test("G4-01B captureClosure/signalPlan never target self PID/PGID or pid/pgid <= 1", () => {
  const rows = [row(1, 0, 1), row(SELF_PID, 1, SELF_PGID, "Ss"), row(100, SELF_PID, 100), row(101, 100, SELF_PGID), row(102, 100, 1)];
  const targets = captureClosure(rows, 100, SELF_PID);
  const plan = signalPlan(targets, rows, SELF_PID, SELF_PGID);
  assert.deepEqual(plan.pgids, [100]);
  assert.ok(!plan.pids.includes(SELF_PID) && !plan.pids.includes(1));
  assert.ok(targets.every((t) => t.pid > 1 && t.pid !== SELF_PID));
});

test("G4-01B parentDeathDetected: POSIX re-parenting aborts, same ppid / init / Windows do not", () => {
  assert.equal(parentDeathDetected(100, 1, "linux"), true, "parent died -> re-parented to init");
  assert.equal(parentDeathDetected(100, 200, "darwin"), true, "re-parented to a subreaper");
  assert.equal(parentDeathDetected(100, 100, "linux"), false, "parent still alive");
  assert.equal(parentDeathDetected(1, 1, "linux"), false, "initial ppid <= 1 is already orphaned: no signal");
  assert.equal(parentDeathDetected(0, 1, "linux"), false, "initial ppid <= 1 guard");
  assert.equal(parentDeathDetected(100, 1, "win32"), false, "Windows uses taskkill /T, no ppid supervision");
});

test("G4-01B proc.ts wiring: worker uses shared generated module through terminateAsync (never terminateSync); only main fallback uses terminateSync", () => {
  const source = fs.readFileSync(new URL("../src/utils/proc.ts", import.meta.url), "utf8");
  assert.match(source, /treeTerminationPath:\s*TREE_TERMINATION_PATH/, "worker receives compiled canonical generated module path");
  assert.match(source, /require\(workerData\.treeTerminationPath\)/, "worker requires the single generated module");
  assert.match(source, /tree\.terminateAsync\(pid,\s*\{\s*reason:\s*reason,\s*onAppend:\s*publishTargets\s*\}\)/, "worker must use non-blocking terminateAsync with SAB relay");
  assert.doesNotMatch(source, /posixTreePath|posixTreeTargets|signalPosixTargets|killTreeFromMain|publishCapturedTargets|unionTargets/, "old inline/captured snapshot logic removed");
  assert.match(source, /terminateSync\(pid,\s*\{\s*reason,/, "main-thread fallback calls shared sync driver with relayed initial targets");
  assert.match(source, /parentDeathDetected/, "main supervision uses shared parent-death decision");
  assert.match(source, /initialPpid/, "execPlanSync records initial ppid");
  const generated = fs.readFileSync(new URL("../src/generated/tree-termination.ts", import.meta.url), "utf8");
  assert.match(generated, /export function parentDeathDetected/);
  assert.equal(fs.existsSync(new URL("../src/utils/posix-tree.ts", import.meta.url)), false, "old posix-tree implementation deleted");
});

test("根生成模块引擎冒烟：根快退 detached 孙忽略 TERM，到 1500ms 升级并确认", () => {
  const rows = [row(SELF_PID, 1, SELF_PGID, "Ss"), row(4100, SELF_PID, 4100), row(4102, 4100, 4102)];
  const engine = new TreeTermination(4100, { selfPid: SELF_PID, selfPgid: SELF_PGID });
  engine.requestStop("timeout", 0, rows);
  const onlyG = [row(SELF_PID, 1, SELF_PGID, "Ss"), row(4102, 1, 4102)];
  assert.equal(engine.tick(150, onlyG).done, false);
  const forced = engine.tick(1500, onlyG);
  assert.ok(forced.signals.some((s) => s.kind === "group" && s.value === 4102 && s.signal === "SIGKILL"));
  assert.deepEqual(engine.tick(1650, rows.slice(0, 1)).outcome, { ok: true, captured: 2, escalated: true });
});
