/**
 * AE-F1 (dispatch 137-C) red→green regressions for src/utils/standalone-node.mjs.
 *
 * Audit-136-z2 §3.4 live-reproduced twice: under load the 3s spawnSync probe of
 * process.execPath returns status:null, the only probeable candidate is rejected,
 * and resolveStandaloneNode throws the misleading "Install Node.js and put node
 * on PATH" error while a perfectly good Node 24 is running the very process.
 *
 * Contract pinned here:
 *  (a) a non-Electron process.execPath candidate is accepted from the authoritative
 *      in-process process.versions.node WITHOUT any spawnSync probe;
 *  (b) an external candidate whose probe times out (status:null / ETIMEDOUT) is
 *      retried exactly once with a relaxed cap (8000ms) instead of being rejected;
 *  (c) a persistent probe timeout fails with a distinct "probe timed out" error,
 *      never the "Install Node.js" not-found diagnosis;
 *  (d) an incompatible (non-zero exit) candidate is NOT retried and keeps the
 *      existing not-found error when no candidate survives;
 *  (e) the in-process short-circuit still honors the Node >= 24 floor.
 *
 * spawnSync is mocked through the documented builtin-ESM sync pattern already
 * used by test/zstd-dsh.test.ts, so no real process creation (and no real load
 * sensitivity) is involved.
 */
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { resolveStandaloneNode } from "../dist/utils/standalone-node.mjs";

const windows = process.platform === "win32";
const nodeExecutable = windows ? "node.exe" : "node";

function tempDir(t: { after: (fn: () => void) => void }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-standalone-node-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function patchPath(t: { after: (fn: () => void) => void }, value: string) {
  const key = Object.keys(process.env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
  const original = process.env[key];
  process.env[key] = value;
  t.after(() => {
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  });
}

function mockSpawnSync(t: any, implementation: (...args: any[]) => any) {
  const mock = t.mock.method(childProcess, "spawnSync", implementation);
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  return mock;
}

const timeoutResult = () => ({
  status: null, signal: "SIGTERM", stdout: "", stderr: "",
  error: Object.assign(new Error("spawnSync ETIMEDOUT"), { code: "ETIMEDOUT" }),
});

/** Stage a real node binary (hardlink, else copy) so name/stat guards pass. */
function stageNodeCopy(dir: string) {
  const file = path.join(dir, nodeExecutable);
  try { fs.linkSync(process.execPath, file); }
  catch { fs.copyFileSync(process.execPath, file); }
  return file;
}

/** Point process.execPath at a non-node host name so it is guard-rejected, not probed. */
function foreignExecPath(t: { after: (fn: () => void) => void }, home: string) {
  const original = Object.getOwnPropertyDescriptor(process, "execPath")!;
  Object.defineProperty(process, "execPath", { value: path.join(home, windows ? "Paseo.exe" : "Paseo"), configurable: true });
  t.after(() => Object.defineProperty(process, "execPath", original));
}

test("AE-F1: the running non-Electron process.execPath resolves without any spawnSync probe", (t) => {
  assert.equal(process.versions.electron, undefined, "precondition: plain Node test runner");
  const home = tempDir(t);
  patchPath(t, tempDir(t)); // empty dir: no PATH candidate can survive the stat guard
  const probe = mockSpawnSync(t, () => { throw new Error("the running standalone node must not be probed via spawnSync"); });
  assert.equal(resolveStandaloneNode(home), process.execPath);
  assert.equal(probe.mock.callCount(), 0, "the in-process version is authoritative; no probe spawn");
});

test("AE-F1: a timed-out external probe is retried once with a relaxed 8000ms cap", (t) => {
  const home = tempDir(t);
  const bin = tempDir(t);
  const staged = stageNodeCopy(bin);
  foreignExecPath(t, home);
  patchPath(t, bin);
  const timeouts: number[] = [];
  const probe = mockSpawnSync(t, (_file: string, _args: string[], options: { timeout?: number }) => {
    timeouts.push(options.timeout ?? -1);
    if (timeouts.length === 1) return timeoutResult();
    return { status: 0, signal: null, stdout: process.versions.node, stderr: "" };
  });
  assert.equal(resolveStandaloneNode(home), staged);
  assert.equal(probe.mock.callCount(), 2, "exactly one relaxed retry after the timeout");
  assert.deepEqual(timeouts, [3000, 8000], "first probe keeps the 3s cap, the retry relaxes to 8s");
});

test("AE-F1: a persistent probe timeout reports 'timed out', not the Install-Node diagnosis", (t) => {
  const home = tempDir(t);
  const bin = tempDir(t);
  stageNodeCopy(bin);
  foreignExecPath(t, home);
  patchPath(t, bin);
  const probe = mockSpawnSync(t, () => timeoutResult());
  assert.throws(() => resolveStandaloneNode(home), (error: Error) => {
    assert.match(error.message, /timed out/i, "the error must name the probe timeout");
    assert.doesNotMatch(error.message, /Install Node\.js/, "a timeout is not a missing-Node diagnosis");
    return true;
  });
  assert.equal(probe.mock.callCount(), 2, "the timed-out candidate was retried once before failing");
});

test("AE-F1: an incompatible candidate is not retried and keeps the not-found error", (t) => {
  const home = tempDir(t);
  const bin = tempDir(t);
  stageNodeCopy(bin);
  foreignExecPath(t, home);
  patchPath(t, bin);
  const probe = mockSpawnSync(t, () => ({ status: 1, signal: null, stdout: "", stderr: "not node" }));
  assert.throws(() => resolveStandaloneNode(home), /No standalone Node\.js.*Electron mode off/);
  assert.equal(probe.mock.callCount(), 1, "a non-zero exit is a verdict, not a timeout; no retry");
});

test("AE-F1: a spawn failure (non-ETIMEDOUT error, status:null) is incompatible, not a timeout", (t) => {
  const home = tempDir(t);
  const bin = tempDir(t);
  stageNodeCopy(bin);
  foreignExecPath(t, home);
  patchPath(t, bin);
  // Mirrors the scheduler-refresh Electron fixture: a text file named node.exe
  // cannot spawn; spawnSync reports status:null WITH a non-ETIMEDOUT error.
  const probe = mockSpawnSync(t, () => ({
    status: null, signal: null, stdout: "", stderr: "",
    error: Object.assign(new Error("spawn UNKNOWN"), { code: "UNKNOWN" }),
  }));
  assert.throws(() => resolveStandaloneNode(home), /No standalone Node\.js.*Electron mode off/);
  assert.equal(probe.mock.callCount(), 1, "spawn failures are verdicts, not load timeouts; no retry");
});

test("AE-F1: the in-process short-circuit still honors the Node >= 24 floor", (t) => {
  const home = tempDir(t);
  patchPath(t, tempDir(t));
  const original = Object.getOwnPropertyDescriptor(process.versions, "node")!;
  Object.defineProperty(process.versions, "node", { value: "20.0.0", configurable: true });
  t.after(() => Object.defineProperty(process.versions, "node", original));
  const probe = mockSpawnSync(t, () => ({ status: 0, signal: null, stdout: "20.0.0", stderr: "" }));
  assert.throws(() => resolveStandaloneNode(home), /No standalone Node\.js/);
  assert.ok(probe.mock.callCount() >= 1, "an under-24 running process must not blind-short-circuit");
});
