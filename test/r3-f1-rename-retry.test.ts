import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import * as fsUtils from "../dist/utils/fs.js";
import { copyDirAtomic, writeFileAtomic } from "../dist/utils/fs.js";
import { withQuarantine } from "../dist/sync/recovery.js";

// R3 F1 item 2: Windows can hold a transient lock on a rename target
// (EPERM/EACCES/EBUSY). Atomic writers must retry briefly instead of failing
// the whole evolution run. All retry tests inject platform/rename/sleep so
// they run fast and identically on Windows and Linux.

function fixture(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-evolver-r3f1-rename-"));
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
  jitterFn?: () => number;
}) => void {
  assert.equal(typeof fsUtils.renameSyncWithRetry, "function", "renameSyncWithRetry must be exported");
  return fsUtils.renameSyncWithRetry as never;
}

test("renameSyncWithRetry retries transient Windows EPERM twice then succeeds with short backoff", () => {
  const rename = requireHelper();
  const calls: Array<[string, string]> = [];
  const sleeps: number[] = [];
  rename("a", "b", {
    platform: "win32",
    renameFn: (src, dest) => { calls.push([src, dest]); if (calls.length <= 2) throw errno("EPERM"); },
    sleepFn: (ms) => sleeps.push(ms),
    jitterFn: () => 0,
  });
  assert.deepEqual(calls, [["a", "b"], ["a", "b"], ["a", "b"]]);
  assert.deepEqual(sleeps, [150, 250]);
});

test("renameSyncWithRetry retries EACCES and EBUSY on Windows but never other codes", () => {
  const rename = requireHelper();
  for (const code of ["EACCES", "EBUSY"]) {
    let calls = 0;
    const sleeps: number[] = [];
    rename("a", "b", {
      platform: "win32",
      renameFn: () => { if (++calls === 1) throw errno(code); },
      sleepFn: (ms) => sleeps.push(ms),
      jitterFn: () => 0,
    });
    assert.equal(calls, 2);
    assert.deepEqual(sleeps, [150]);
  }
  for (const code of ["ENOENT", "ENOTDIR", "EEXIST", "EXDEV"]) {
    let calls = 0;
    const sleeps: number[] = [];
    assert.throws(() => rename("a", "b", {
      platform: "win32",
      renameFn: () => { calls++; throw errno(code); },
      sleepFn: (ms) => sleeps.push(ms),
      jitterFn: () => 0,
    }), (error) => (error as NodeJS.ErrnoException).code === code);
    assert.equal(calls, 1, code + " must not be retried");
    assert.deepEqual(sleeps, []);
  }
});

test("renameSyncWithRetry exhausts five retries then rethrows the last error", () => {
  const rename = requireHelper();
  let calls = 0;
  const sleeps: number[] = [];
  assert.throws(() => rename("a", "b", {
    platform: "win32",
    renameFn: () => { calls++; throw errno("EPERM"); },
    sleepFn: (ms) => sleeps.push(ms),
    jitterFn: () => 0,
  }), (error) => (error as NodeJS.ErrnoException).code === "EPERM");
  assert.equal(calls, 6);
  assert.deepEqual(sleeps, [150, 250, 350, 350, 400]);
});

test("P8 item 4: backoff adds jitter and the total budget stays within ~1.5-2s", () => {
  const rename = requireHelper();
  const sleeps: number[] = [];
  assert.throws(() => rename("a", "b", {
    platform: "win32",
    renameFn: () => { throw errno("EPERM"); },
    sleepFn: (ms) => sleeps.push(ms),
    jitterFn: () => 0.5,
  }), (error) => (error as NodeJS.ErrnoException).code === "EPERM");
  // base [150,250,350,350,400] + floor(0.5*100)=50 each
  assert.deepEqual(sleeps, [200, 300, 400, 400, 450]);
  const total = sleeps.reduce((a, b) => a + b, 0);
  assert.ok(total >= 1500 && total <= 2000, "total backoff budget ~1.5-2s, got " + total);
});

test("renameSyncWithRetry never retries on non-Windows platforms", () => {
  const rename = requireHelper();
  for (const platform of ["linux", "darwin"] as const) {
    let calls = 0;
    const sleeps: number[] = [];
    assert.throws(() => rename("a", "b", {
      platform,
      renameFn: () => { calls++; throw errno("EPERM"); },
      sleepFn: (ms) => sleeps.push(ms),
    }), (error) => (error as NodeJS.ErrnoException).code === "EPERM");
    assert.equal(calls, 1);
    assert.deepEqual(sleeps, []);
  }
});

test("writeFileAtomic survives a transient Windows EPERM on the final rename", (t) => {
  windowsPlatform(t);
  const dir = fixture(t);
  const target = path.join(dir, "managed-targets.json");
  const realRename = fs.renameSync;
  let calls = 0;
  const inject = t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    if (++calls === 1) throw errno("EPERM");
    return realRename(from, to);
  });
  writeFileAtomic(target, '{"ok":true}\n');
  inject.mock.restore();
  assert.equal(calls, 2);
  assert.equal(fs.readFileSync(target, "utf8"), '{"ok":true}\n');
  assert.deepEqual(fs.readdirSync(dir), ["managed-targets.json"]);
});

test("writeFileAtomic exhausts Windows retries, rethrows and cleans the temp file", (t) => {
  windowsPlatform(t);
  const dir = fixture(t);
  const target = path.join(dir, "locked.json");
  let calls = 0;
  const inject = t.mock.method(fs, "renameSync", () => { calls++; throw errno("EPERM"); });
  assert.throws(() => writeFileAtomic(target, "x"), (error) => (error as NodeJS.ErrnoException).code === "EPERM");
  inject.mock.restore();
  assert.equal(calls, 6);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("copyDirAtomic retries the Windows directory swap and leaves no staging residue", (t) => {
  windowsPlatform(t);
  const root = fixture(t);
  const src = path.join(root, "src");
  const dest = path.join(root, "dest");
  fs.mkdirSync(src);
  fs.mkdirSync(dest);
  fs.writeFileSync(path.join(src, "new.txt"), "new");
  fs.writeFileSync(path.join(dest, "old.txt"), "old");
  const realRename = fs.renameSync;
  let calls = 0;
  const inject = t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    if (++calls === 1) throw errno("EPERM");
    return realRename(from, to);
  });
  copyDirAtomic(src, dest);
  inject.mock.restore();
  // dest→bak fails once then succeeds (2 calls), tmp→dest succeeds (1 call).
  assert.equal(calls, 3);
  assert.equal(fs.readFileSync(path.join(dest, "new.txt"), "utf8"), "new");
  assert.equal(fs.existsSync(path.join(dest, "old.txt")), false);
  assert.deepEqual(fs.readdirSync(root).sort(), ["dest", "src"]);
});

test("copyDirAtomic rollback also retries and preserves the original dest after a persistent swap failure", (t) => {
  windowsPlatform(t);
  const root = fixture(t);
  const src = path.join(root, "src");
  const dest = path.join(root, "dest");
  fs.mkdirSync(src);
  fs.mkdirSync(dest);
  fs.writeFileSync(path.join(src, "new.txt"), "new");
  fs.writeFileSync(path.join(dest, "old.txt"), "old");
  const realRename = fs.renameSync;
  let swapCalls = 0;
  const inject = t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    if (String(from).includes(".tmp-") && to === dest) { swapCalls++; throw errno("EPERM"); }
    return realRename(from, to);
  });
  assert.throws(() => copyDirAtomic(src, dest), (error) => (error as NodeJS.ErrnoException).code === "EPERM");
  inject.mock.restore();
  assert.equal(swapCalls, 6);
  assert.equal(fs.readFileSync(path.join(dest, "old.txt"), "utf8"), "old");
  assert.deepEqual(fs.readdirSync(root).sort(), ["dest", "src"]);
});

test("withQuarantine retries a transient Windows EPERM while isolating blockers", (t) => {
  windowsPlatform(t);
  const cwd = fixture(t);
  fs.writeFileSync(path.join(cwd, "blocker.md"), "user");
  const realRename = fs.renameSync;
  let calls = 0;
  const inject = t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    if (++calls === 1) throw errno("EPERM");
    return realRename(from, to);
  });
  let ran = false;
  withQuarantine(cwd, ["blocker.md"], () => {
    ran = true;
    assert.equal(fs.existsSync(path.join(cwd, "blocker.md")), false);
  });
  inject.mock.restore();
  assert.equal(ran, true);
  assert.equal(calls, 2);
});
