/**
 * fix-65d R2-G4-01 — abandon-path pid=0 orphan window (cross-platform synthetic).
 *
 * Root cause (r2-audit-G4.md §4 R2-G4-01): when the main thread abandons a runner
 * (unresponsive / parent_exit) and its bounded wait expires while the worker is
 * still stalled between fork and the pid handshake, the old code read pid=0,
 * skipped killTreeFromMain, then terminated the worker in `finally` before the
 * worker could observe the abort flag — orphaning the already-spawned detached
 * runner. The fix adds a `spawning` flag (state[4]) plus a grace wait so a spawned
 * child is always tree-killed before the worker is terminated.
 *
 * Faithful reproduction: `__testDelayAfterSpawnMs` blocks the worker AFTER spawn
 * returns but BEFORE it stores the pid (exactly the stalled-uv_spawn handshake
 * window — the child exists, the pid is not yet published, the worker cannot
 * observe abort). `__testHeartbeatStaleMs` shortens the heartbeat-staleness
 * threshold so the REAL unresponsive-abandon path fires while pid is still 0.
 * Both hooks are test-only; production defaults are unchanged (mirrors getPpid).
 *
 * All fixtures are synthetic scripts under os.tmpdir(); no real user data, no
 * credentials, no real provider CLIs, no real evolution. Runs on Windows AND
 * POSIX; the real-host POSIX evolution measurement is deferred to the cage gate.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { execCliSync } from "../dist/utils/proc.js";

function fixture(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fix65d-proc-grace-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

function killQuietly(pid: number): void {
  try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
}

async function waitTreeDead(pids: number[], deadlineMs: number): Promise<boolean> {
  const deadline = Date.now() + deadlineMs;
  for (;;) {
    if (pids.every((pid) => !pidAlive(pid))) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

// The runner publishes its pid atomically then stays alive, exactly like the real
// LLM runner. On POSIX it is spawned detached (its OWN process group) by the worker.
const RUNNER_SCRIPT = [
  'const fs = require("node:fs");',
  'const f = process.argv[2];',
  'fs.writeFileSync(f + ".tmp", String(process.pid));',
  'fs.renameSync(f + ".tmp", f);',
  'setInterval(() => {}, 1000);',
].join("\n");

test("fix-65d R2-G4-01: a worker stalled >3s after spawn must not orphan the runner on abandon", async (t) => {
  const root = fixture(t);
  const pidFile = path.join(root, "runner.json");
  const runnerPath = path.join(root, "runner.cjs");
  fs.writeFileSync(runnerPath, RUNNER_SCRIPT);
  t.after(() => {
    try {
      const pid = Number(fs.readFileSync(pidFile, "utf8").trim());
      if (Number.isInteger(pid) && pid > 0) killQuietly(pid);
    } catch { /* gone */ }
  });

  let caught: (Error & { message: string }) | undefined;
  try {
    // Worker spawns the runner, then blocks 6s BEFORE publishing the pid. The main
    // loop sees a stale heartbeat after ~600ms and abandons; its 3s bounded wait
    // expires (~3.6s) while the pid is still 0 and the worker is still stalled.
    execCliSync(process.execPath, [runnerPath, pidFile], {
      timeout: 30_000,
      __testDelayAfterSpawnMs: 6_000,
      __testHeartbeatStaleMs: 600,
    });
  } catch (error) { caught = error as Error & { message: string }; }

  assert.ok(caught, "the supervision loop must abandon the stalled runner");
  assert.match(caught.message, /失去响应/, "the unresponsive abandon path must fire");
  // The runner WAS spawned (it published its pid before the worker stalled), so a
  // correct fix must have tree-killed it — it may not survive as an orphan.
  assert.ok(fs.existsSync(pidFile), "the runner must have spawned before the abandon");
  const runnerPid = Number(fs.readFileSync(pidFile, "utf8").trim());
  assert.ok(Number.isInteger(runnerPid) && runnerPid > 0, "pidFile must hold a valid runner pid");
  assert.ok(await waitTreeDead([runnerPid], 8_000),
    "the already-spawned runner must be tree-killed on abandon, not orphaned (pid=0 grace window)");
});

test("fix-65d R2-G4-01: normal abandon (no spawn stall) still kills the runner promptly", async (t) => {
  const root = fixture(t);
  const pidFile = path.join(root, "runner.json");
  const runnerPath = path.join(root, "runner.cjs");
  fs.writeFileSync(runnerPath, RUNNER_SCRIPT);
  t.after(() => {
    try {
      const pid = Number(fs.readFileSync(pidFile, "utf8").trim());
      if (Number.isInteger(pid) && pid > 0) killQuietly(pid);
    } catch { /* gone */ }
  });

  let caught: (Error & { message: string }) | undefined;
  try {
    // Short stall (1s < the 3s bounded wait): the worker publishes the pid and
    // self-kills WITHIN phase 1, so the grace path must NOT be needed and the
    // runner must still die promptly. The 1s stall blocks the heartbeat long enough
    // for the 600ms threshold to fire abandon reliably (no flaky 500ms/600ms race).
    execCliSync(process.execPath, [runnerPath, pidFile], {
      timeout: 30_000,
      __testDelayAfterSpawnMs: 1_000,
      __testHeartbeatStaleMs: 600,
    });
  } catch (error) { caught = error as Error & { message: string }; }
  assert.ok(caught);
  assert.match(caught.message, /失去响应/);
  assert.ok(fs.existsSync(pidFile));
  const runnerPid = Number(fs.readFileSync(pidFile, "utf8").trim());
  assert.ok(runnerPid > 0);
  assert.ok(await waitTreeDead([runnerPid], 8_000),
    "normal abandon must keep killing the runner promptly (no regression from the grace path)");
});
