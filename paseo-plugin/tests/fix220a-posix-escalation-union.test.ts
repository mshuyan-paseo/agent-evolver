/**
 * Dispatch 220-A / AE-Z2-01-R1 (plugin side sweep): both plugin-side POSIX tree killers
 * (cli-process.ts killTree and core-lifecycle.ts stopTree) must escalate to SIGKILL with
 * "first captured snapshot ∪ live-root rescan", deduped per PID/PGID list. A rescan after
 * SIGTERM can lose a detached grandchild whose intermediate parent already died and was
 * re-parented to init; it may only add newly spawned descendants, never drop the first snapshot.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { resolvePosixEscalationTargets, type PosixTreeTargets } from "../server/cli-process.ts";

const T1: PosixTreeTargets = { pgids: [7001, 7002], pids: [4100, 4101, 4102] };
// SIGTERM killed the middle parent; the detached grandchild G (7002/4102) is re-parented
// and gone from the root's ppid BFS, while a new child (7003/4103) appeared in the window.
const T2: PosixTreeTargets = { pgids: [7001, 7003], pids: [4100, 4103] };
const UNION: PosixTreeTargets = { pgids: [7001, 7002, 7003], pids: [4100, 4101, 4102, 4103] };
const ROOT_ONLY: PosixTreeTargets = { pgids: [7001], pids: [4100] };

test("AE-Z2-01-R1 plugin pure helper: escalation is captured ∪ live-root rescan, deduped, never less than captured", () => {
  assert.deepEqual(resolvePosixEscalationTargets(false, T2, T1), T1, "dead root: first captured snapshot is authoritative");
  assert.deepEqual(resolvePosixEscalationTargets(false, null, T1), T1, "dead root + failed rescan still escalates captured targets");
  assert.deepEqual(resolvePosixEscalationTargets(true, T2, T1), UNION, "live root: captured G stays, rescan only adds new descendants");
  assert.deepEqual(resolvePosixEscalationTargets(true, ROOT_ONLY, T1), T1, "rescan losing the detached grandchild cannot shrink SIGKILL targets");
  assert.deepEqual(resolvePosixEscalationTargets(true, null, T1), T1, "live root + failed rescan falls back to captured");
  assert.deepEqual(resolvePosixEscalationTargets(true, T2, null), T2, "no captured snapshot: use the live rescan");
  assert.deepEqual(resolvePosixEscalationTargets(true, T1, T1), T1, "overlapping snapshots dedupe PID and PGID separately");
  assert.deepEqual(resolvePosixEscalationTargets(true, { pgids: [7001, 7001], pids: [4100, 4100] }, { pgids: [7002, 7001], pids: [4102, 4100] }),
    { pgids: [7002, 7001], pids: [4102, 4100] }, "captured order first with rescan-only entries appended");
  assert.equal(resolvePosixEscalationTargets(false, null, null), null, "nothing captured and nothing rescanned stays null");
});

test("AE-Z2-01-R1 plugin wiring: killTree and stopTree both route SIGKILL through the shared union helper", () => {
  const cli = readFileSync(resolve(import.meta.dirname, "..", "server", "cli-process.ts"), "utf8");
  const core = readFileSync(resolve(import.meta.dirname, "..", "server", "core-lifecycle.ts"), "utf8");
  assert.doesNotMatch(cli, /signalPosixTargets\(\s*rescan\s*\?\?\s*targets/, "cli-process killTree must not replace the first snapshot with the rescan");
  assert.doesNotMatch(core, /signalPosixTargets\(\s*rescan\s*\?\?\s*targets/, "core-lifecycle stopTree must not replace the first snapshot with the rescan");
  assert.match(cli, /resolvePosixEscalationTargets\([^)]*rescan[^)]*\)/, "cli-process killTree uses the union resolver");
  assert.match(core, /resolvePosixEscalationTargets\([^)]*rescan[^)]*\)/, "core-lifecycle stopTree uses the union resolver");
});
