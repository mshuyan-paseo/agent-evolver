/**
 * fix-51d G4-01 (Layer B) — pure POSIX tree collection + parent-death detection for
 * the CLI executor (src/utils/proc.ts). Runs on ANY host (pure logic over synthetic
 * ps tables); the real POSIX detached-tree sweep + ppid re-parenting abort is
 * verified at the cage Linux gate (see report unverified items).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { collectPosixTree, parentDeathDetected, parsePosixPsTable } from "../dist/utils/posix-tree.js";

const SELF_PID = 5000;
const SELF_PGID = 5000;
const table = (rows: Array<[number, number, number]>) => rows.map(([a, b, c]) => `${a} ${b} ${c}`).join("\n") + "\n";

test("G4-01B parsePosixPsTable parses rows and skips blank/malformed/non-positive lines", () => {
  const rows = parsePosixPsTable(["  100 1 100", "101 100 101", "", "abc 1 1", "102 100", "0 1 0", "103 100 103"].join("\n"));
  assert.deepEqual(rows, [
    { pid: 100, ppid: 1, pgid: 100 },
    { pid: 101, ppid: 100, pgid: 101 },
    { pid: 103, ppid: 100, pgid: 103 },
  ]);
});

test("G4-01B collectPosixTree sweeps a multi-level detached tree, descendant PGIDs first", () => {
  const rows = parsePosixPsTable(table([[1, 0, 1], [SELF_PID, 1, SELF_PGID], [100, SELF_PID, 100], [101, 100, 101], [102, 101, 101], [103, 100, 103], [200, 1, 200]]));
  const targets = collectPosixTree(rows, 100, SELF_PID, SELF_PGID);
  assert.deepEqual(targets.pgids, [101, 103, 100]);
  assert.deepEqual([...targets.pids].sort((a, b) => a - b), [100, 101, 102, 103]);
  assert.ok(!targets.pids.includes(200) && !targets.pgids.includes(200));
});

test("G4-01B collectPosixTree never targets self PID/PGID or pid <= 1", () => {
  const rows = parsePosixPsTable(table([[1, 0, 1], [SELF_PID, 1, SELF_PGID], [100, SELF_PID, 100], [101, 100, SELF_PGID], [102, 100, 1]]));
  const targets = collectPosixTree(rows, 100, SELF_PID, SELF_PGID);
  assert.ok(!targets.pgids.includes(SELF_PGID) && !targets.pgids.includes(1));
  assert.ok(!targets.pids.includes(SELF_PID) && !targets.pids.includes(1));
  assert.deepEqual(targets.pgids, [100]);
});

test("G4-01B parentDeathDetected: POSIX re-parenting aborts, same ppid / init / Windows do not", () => {
  assert.equal(parentDeathDetected(100, 1, "linux"), true, "parent died -> re-parented to init");
  assert.equal(parentDeathDetected(100, 200, "darwin"), true, "re-parented to a subreaper");
  assert.equal(parentDeathDetected(100, 100, "linux"), false, "parent still alive");
  assert.equal(parentDeathDetected(1, 1, "linux"), false, "initial ppid <= 1 is already orphaned: no signal");
  assert.equal(parentDeathDetected(0, 1, "linux"), false, "initial ppid <= 1 guard");
  assert.equal(parentDeathDetected(100, 1, "win32"), false, "Windows uses taskkill /T, no ppid supervision");
});

test("G4-01B proc.ts worker uses the shared ps BFS module and parent-death supervision", () => {
  const source = fs.readFileSync(new URL("../src/utils/proc.ts", import.meta.url), "utf8");
  // The eval'd worker requires the shared posix-tree module (single source for the
  // ps command + safety filters) rather than duplicating the BFS inline.
  assert.match(source, /posixTreePath/, "worker must receive the shared posix-tree module path");
  assert.match(source, /posixTreeTargets/, "worker/killTreeFromMain must use the shared ps BFS");
  assert.match(source, /parentDeathDetected/, "execPlanSync must use the shared parent-death decision");
  assert.match(source, /initialPpid/, "execPlanSync must record the initial ppid");
  const helper = fs.readFileSync(new URL("../src/utils/posix-tree.ts", import.meta.url), "utf8");
  assert.match(helper, /ps -eo pid=,ppid=,pgid=/, "the shared helper must scan via ps");
});
