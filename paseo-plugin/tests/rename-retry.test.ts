import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import * as bridgeFs from "../server/bridge-fs.ts";
import { advanceReportState, readReportState } from "../server/reports.ts";

// R3 F1 item 2 (plugin side): the report-state atomic rename must share the
// Windows transient-lock retry contract with the core. The helper mirrors
// src/utils/fs.ts renameSyncWithRetry; the plugin package stays self-contained.

function fixture(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r3f1-rename-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function windowsPlatform(t: TestContext): void {
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...descriptor, value: "win32" });
  t.after(() => Object.defineProperty(process, "platform", descriptor));
}

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code + ": injected transient lock"), { code });
}

function requireHelper(): (src: string, dest: string, opts?: {
  platform?: NodeJS.Platform;
  renameFn?: (src: string, dest: string) => void;
  sleepFn?: (ms: number) => void;
}) => void {
  assert.equal(typeof bridgeFs.renameSyncWithRetry, "function", "renameSyncWithRetry must be exported");
  return bridgeFs.renameSyncWithRetry as never;
}

test("plugin renameSyncWithRetry retries transient Windows locks with short backoff and exhausts safely", () => {
  const rename = requireHelper();
  const calls: Array<[string, string]> = [];
  const sleeps: number[] = [];
  rename("a", "b", {
    platform: "win32",
    renameFn: (src, dest) => { calls.push([src, dest]); if (calls.length <= 2) throw errno("EPERM"); },
    sleepFn: (ms) => sleeps.push(ms),
  });
  assert.deepEqual(calls, [["a", "b"], ["a", "b"], ["a", "b"]]);
  assert.deepEqual(sleeps, [20, 40]);

  let persistent = 0;
  const persistentSleeps: number[] = [];
  assert.throws(() => rename("a", "b", {
    platform: "win32",
    renameFn: () => { persistent++; throw errno("EBUSY"); },
    sleepFn: (ms) => persistentSleeps.push(ms),
  }), (error) => (error as NodeJS.ErrnoException).code === "EBUSY");
  assert.equal(persistent, 6);
  assert.deepEqual(persistentSleeps, [20, 40, 80, 120, 160]);
});

test("plugin renameSyncWithRetry never retries non-transient codes or non-Windows platforms", () => {
  const rename = requireHelper();
  for (const [platform, code] of [["win32", "ENOENT"], ["linux", "EPERM"], ["darwin", "EACCES"]] as const) {
    let calls = 0;
    const sleeps: number[] = [];
    assert.throws(() => rename("a", "b", {
      platform,
      renameFn: () => { calls++; throw errno(code); },
      sleepFn: (ms) => sleeps.push(ms),
    }), (error) => (error as NodeJS.ErrnoException).code === code);
    assert.equal(calls, 1, platform + "/" + code);
    assert.deepEqual(sleeps, []);
  }
});

test("advanceReportState survives a transient Windows EPERM on the state rename", (t) => {
  windowsPlatform(t);
  const home = fixture(t);
  const opts = { evolverHome: home };
  const realRename = fs.renameSync;
  let calls = 0;
  const inject = t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    if (++calls === 1) throw errno("EPERM");
    return realRename(from, to);
  });
  advanceReportState(opts, { lastSeenReportId: "2026-12-10-032900-daily" }, null);
  inject.mock.restore();
  assert.equal(calls, 2);
  assert.deepEqual(readReportState(opts), { lastSeenReportId: "2026-12-10-032900-daily", lastNotifiedReportId: null });
  // No temp residue next to the state file.
  const privateDir = path.join(home, "private");
  assert.deepEqual(fs.readdirSync(privateDir), ["paseo-plugin-state.json"]);
});
