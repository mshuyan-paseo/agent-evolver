/**
 * Fix-4 PL-F4 regression: while an auto-upgrade swaps the core directory, write
 * RPCs/tools must wait for the upgrade (or refuse explicitly) instead of racing
 * the two-step rename. lifecycleQueue only serializes lifecycle operations
 * against each other; createCoreWriteGate is the write-side gate fed by the
 * autoUpgradeManagedCore onState state machine. Pure unit tests + a static
 * wiring guard (module mocks are unavailable under the plain `node --test`
 * runner used by this package).
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { createCoreWriteGate } from "../server/control-plane.ts";
import type { CoreAutoUpgrade } from "../shared/contracts.ts";

const state = (value: CoreAutoUpgrade["state"]): CoreAutoUpgrade => ({
  state: value, from: "0.13.4", to: "0.13.5", at: new Date().toISOString(),
});
const HOME_A = path.resolve("home-a");
const HOME_B = path.resolve("home-b");

test("PL-F4: running blocks writes to the upgraded home only", async () => {
  const gate = createCoreWriteGate();
  assert.equal(await gate.waitIdle(HOME_A, 20), true, "idle gate passes immediately");
  gate.note(state("running"), HOME_A);
  assert.equal(await gate.waitIdle(HOME_A, 40), false, "writes to the upgrading home time out");
  assert.equal(await gate.waitIdle(HOME_B, 40), true, "a different home is unaffected");
  gate.note(state("succeeded"), HOME_A);
  assert.equal(await gate.waitIdle(HOME_A, 20), true, "terminal state reopens the gate");
  gate.dispose();
});

test("PL-F4: pending writers are released when the upgrade finishes", async () => {
  const gate = createCoreWriteGate();
  gate.note(state("running"), HOME_A);
  const waiters = [gate.waitIdle(HOME_A, 5_000), gate.waitIdle(HOME_A, 5_000), gate.waitIdle(HOME_B, 5_000)];
  gate.note(state("failed"), HOME_A);
  assert.deepEqual(await Promise.all(waiters), [true, true, true]);
  gate.dispose();
});

test("PL-F4: every terminal state opens the gate and a new upgrade closes it again", async () => {
  const gate = createCoreWriteGate();
  for (const terminal of ["succeeded", "failed", "skipped"] as const) {
    gate.note(state("running"), HOME_A);
    const pending = gate.waitIdle(HOME_A, 5_000);
    gate.note(state(terminal), HOME_A);
    assert.equal(await pending, true, terminal + " must release writers");
  }
  // A terminal note without a running upgrade is a no-op.
  gate.note(state("skipped"), HOME_A);
  assert.equal(await gate.waitIdle(HOME_A, 20), true);
  gate.dispose();
});

test("PL-F4: dispose releases pending writers instead of hanging them", async () => {
  const gate = createCoreWriteGate();
  gate.note(state("running"), HOME_A);
  const pending = gate.waitIdle(HOME_A, 5_000);
  gate.dispose();
  assert.equal(await pending, false);
  assert.equal(await gate.waitIdle(HOME_A, 20), true, "disposed gate is inert");
});

test("PL-F4: index.server wires the upgrade state machine into the write gate", async () => {
  const source = await readFile(path.resolve(import.meta.dirname, "..", "index.server.ts"), "utf8");
  // The gate is fed by autoUpgradeManagedCore's onState callback with the resolved home.
  assert.match(source, /writeGate\.note\(state, home\)/);
  // R118 S6: writes acquire an atomic shared lease (not a check-then-act waitIdle),
  // keep it across the compatibility probe and caller operation, and release in finally.
  const acquire = source.slice(source.indexOf("async function acquireCoreWrites"), source.indexOf("const reports"));
  assert.match(acquire, /writeGate\.acquire\(resolveDataHome\(values\.evolverHome\), 10_000\)/);
  assert.match(acquire, /核心正在自动升级，写操作已暂停，请稍后重试/);
  assert.match(acquire, /lease\.release\(\)/);
  assert.match(source, /async function withCoreWrites[\s\S]*?finally \{\s*lease\.release\(\);\s*\}/);
  // Auto-upgrade, manual install and uninstall hold the exclusive side of the same gate.
  assert.match(source, /writeGate\.withUpgrade\(home/);
  assert.match(source, /withSettings:/);
  // Plugin cleanup releases pending writers.
  assert.match(source, /writeGate\.dispose\(\)/);
});
