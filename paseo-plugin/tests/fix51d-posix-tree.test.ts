/**
 * fix-51d G4-01 (Layer A) — pure POSIX process-tree collection helpers.
 *
 * These tests run on ANY host (incl. Windows) because they exercise only the
 * pure parsing/BFS logic over a synthetic `ps -eo pid=,ppid=,pgid=` table, not
 * the real ps spawn or signal delivery. The real POSIX detached-tree kill is
 * verified separately at the cage Linux gate (see report unverified items).
 *
 * Contract:
 *   - parsePosixPsTable parses whitespace-separated pid/ppid/pgid rows, skipping
 *     blank/malformed/non-positive lines.
 *   - collectPosixTree BFS-collects rootPid + ALL descendants (incl. detached
 *     groups reachable only via the ppid chain), returns distinct PGIDs
 *     (descendant groups first, root group last) + fallback PIDs.
 *   - Safety: never targets pid <= 1, selfPid, or selfPgid (the caller's own
 *     group), so a tree kill can never signal the plugin itself.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { collectPosixTree, parsePosixPsTable } from "../server/cli-process.ts";

const SELF_PID = 5000;
const SELF_PGID = 5000;

function table(rows: Array<[number, number, number]>): string {
  return rows.map(([pid, ppid, pgid]) => `${pid} ${ppid} ${pgid}`).join("\n") + "\n";
}

test("G4-01 parsePosixPsTable parses rows and skips blank/malformed/non-positive lines", () => {
  const text = [
    "  100     1   100",
    "101 100 101",
    "",
    "   ",
    "abc 100 101",
    "102 100",
    "0 1 0",
    "-3 1 1",
    "103 100 103",
  ].join("\n");
  const rows = parsePosixPsTable(text);
  assert.deepEqual(rows, [
    { pid: 100, ppid: 1, pgid: 100 },
    { pid: 101, ppid: 100, pgid: 101 },
    { pid: 103, ppid: 100, pgid: 103 },
  ]);
});

test("G4-01 collectPosixTree collects a multi-level detached tree (descendant PGIDs first, root last)", () => {
  // root 100 (pgid 100) -> child 101 (detached, pgid 101) -> grandchild 102 (pgid 101)
  //                     -> child 103 (detached, pgid 103)
  // unrelated 200 (pgid 200) must NOT be collected.
  const rows = parsePosixPsTable(table([
    [1, 0, 1],
    [SELF_PID, 1, SELF_PGID],
    [100, SELF_PID, 100],
    [101, 100, 101],
    [102, 101, 101],
    [103, 100, 103],
    [200, 1, 200],
  ]));
  const targets = collectPosixTree(rows, 100, SELF_PID, SELF_PGID);
  // descendant groups 101,103 first (discovery order), then root group 100.
  assert.deepEqual(targets.pgids, [101, 103, 100]);
  // fallback PIDs: root + all descendants, never self / <=1.
  assert.deepEqual([...targets.pids].sort((a, b) => a - b), [100, 101, 102, 103]);
  assert.ok(!targets.pids.includes(200), "unrelated process must not be collected");
  assert.ok(!targets.pgids.includes(200));
});

test("G4-01 collectPosixTree never targets self PID, self PGID, or pid <= 1", () => {
  // A malicious/odd table where a descendant claims the caller's PGID and a
  // child has pid 1; both must be filtered out of the kill targets.
  const rows = parsePosixPsTable(table([
    [1, 0, 1],
    [SELF_PID, 1, SELF_PGID],
    [100, SELF_PID, 100],
    [101, 100, SELF_PGID], // descendant shares the caller's own PGID
    [102, 100, 1],         // descendant claims PGID 1
  ]));
  const targets = collectPosixTree(rows, 100, SELF_PID, SELF_PGID);
  assert.ok(!targets.pgids.includes(SELF_PGID), "must never signal the caller's own group");
  assert.ok(!targets.pgids.includes(1), "must never signal PGID <= 1");
  assert.ok(!targets.pids.includes(SELF_PID), "must never signal the caller itself");
  assert.ok(!targets.pids.includes(1), "must never signal pid <= 1");
  // root group 100 is still targeted; the odd descendants remain in fallback PIDs
  // (101/102 are real descendant PIDs > 1 and not self) but their PGIDs are filtered.
  assert.deepEqual(targets.pgids, [100]);
});

test("G4-01 collectPosixTree on a root with no descendants returns just the root group/PID", () => {
  const rows = parsePosixPsTable(table([
    [SELF_PID, 1, SELF_PGID],
    [100, SELF_PID, 100],
  ]));
  const targets = collectPosixTree(rows, 100, SELF_PID, SELF_PGID);
  assert.deepEqual(targets.pgids, [100]);
  assert.deepEqual(targets.pids, [100]);
});

test("G4-01 collectPosixTree excludes the caller's own group even when root shares it (fallback keeps root PID)", () => {
  // If the root somehow sits in the caller's own PGID, the group must be excluded
  // (never signal self group) but the root PID stays a fallback target.
  const rows = parsePosixPsTable(table([
    [SELF_PID, 1, SELF_PGID],
    [100, SELF_PID, SELF_PGID],
    [101, 100, 101],
  ]));
  const targets = collectPosixTree(rows, 100, SELF_PID, SELF_PGID);
  assert.ok(!targets.pgids.includes(SELF_PGID));
  assert.deepEqual(targets.pgids, [101]);
  assert.ok(targets.pids.includes(100));
  assert.ok(targets.pids.includes(101));
});

test("G4-01 collectPosixTree handles an empty table without throwing", () => {
  const targets = collectPosixTree([], 100, SELF_PID, SELF_PGID);
  assert.deepEqual(targets.pgids, []);
  // root PID is still a fallback target even when ps listed nothing.
  assert.deepEqual(targets.pids, [100]);
});
