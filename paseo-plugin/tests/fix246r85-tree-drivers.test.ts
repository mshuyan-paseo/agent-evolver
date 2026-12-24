/**
 * Dispatch 246-R85 [建议-3] direct real-driver smoke: unlike the VM/deferred-stub tests, this
 * file calls the actual canonical terminateAsync AND terminateSync against short-lived Node
 * children created by this test only. It locks both drivers to the real process table/signals
 * (POSIX ps + SIGTERM/SIGKILL) or taskkill (Windows). No unrelated PID is ever targeted.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import test, { type TestContext } from "node:test";
import { terminateAsync, terminateSync } from "../shared/tree-termination.ts";

async function ownSleepingChild(t: TestContext): Promise<ChildProcess> {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    detached: process.platform !== "win32",
    windowsHide: true,
    stdio: "ignore",
  });
  assert.ok(child.pid !== undefined && child.pid > 1, "own child must have a real PID");
  t.after(() => { try { process.kill(child.pid!, "SIGKILL"); } catch { /* already gone */ } });
  await once(child, "spawn");
  return child;
}

test("246-R85 [建议-3]: real terminateAsync stops an own Node child and confirms its terminal Outcome", async (t) => {
  const child = await ownSleepingChild(t);
  const outcome = await terminateAsync(child.pid!, {
    reason: "abort",
    policy: { graceMs: 600, confirmMs: 800, pollMs: 50 },
  });
  assert.equal(outcome.ok, true, `real async driver must confirm own child gone: ${JSON.stringify(outcome)}`);
  assert.ok(outcome.ok && outcome.captured >= 1, "real process table captured at least the own child");
});

test("246-R85 [建议-3]: real terminateSync stops an own Node child and confirms its terminal Outcome", async (t) => {
  const child = await ownSleepingChild(t);
  const outcome = terminateSync(child.pid!, {
    reason: "dispose",
    policy: { graceMs: 600, confirmMs: 800, pollMs: 50 },
  });
  assert.equal(outcome.ok, true, `real sync driver must confirm own child gone: ${JSON.stringify(outcome)}`);
  assert.ok(outcome.ok && outcome.captured >= 1, "real process table captured at least the own child");
});
