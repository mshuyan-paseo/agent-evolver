/**
 * deep-audit-20261216 EN-E1 / EN-E2 — whole-process-tree termination for the
 * synchronous CLI executor (src/utils/proc.ts) and the UTF-8 code page fallback
 * for the Windows batch transport (src/utils/windows-batch.mjs).
 *
 * All fixtures are synthetic scripts under os.tmpdir(); no real user data, no
 * credentials, no real provider CLIs. The tree-kill tests spawn a parent that
 * spawns a grandchild and assert BOTH die on timeout — the exact orphan scenario
 * the audit found (cmd.exe wrapper killed, node grandchild kept running).
 * Windows exercises taskkill /T /F; POSIX exercises the detached process group
 * kill(-pid). Both branches live in this file and run on their native host.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { execCliSync, decodeDiagnosticBytes } from "../dist/utils/proc.js";
import { windowsBatchLine, withUtf8CodePageLine, UTF8_CODEPAGE_PREFIX } from "../dist/utils/windows-batch.mjs";

function fixture(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fix4-proc-tree-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

const GRANDCHILD_SCRIPT = "setInterval(() => {}, 1000);\n";
const PARENT_SCRIPT = [
  'const { spawn } = require("node:child_process");',
  'const fs = require("node:fs");',
  'const [grandPath, pidFile] = process.argv.slice(2);',
  'const grand = spawn(process.execPath, [grandPath], { stdio: "ignore" });',
  'fs.writeFileSync(pidFile, JSON.stringify({ parent: process.pid, grand: grand.pid }));',
  'setInterval(() => {}, 1000);',
].join("\n");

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

function readPidFile(file: string): { parent: number; grand: number } | null {
  try { return JSON.parse(fs.readFileSync(file, "utf8")) as { parent: number; grand: number }; }
  catch { return null; }
}

interface TreeFixture { root: string; parentPath: string; grandPath: string; pidFile: string; }

function treeFixture(t: TestContext): TreeFixture {
  const root = fixture(t);
  const grandPath = path.join(root, "grandchild.cjs");
  const parentPath = path.join(root, "parent.cjs");
  const pidFile = path.join(root, "pids.json");
  fs.writeFileSync(grandPath, GRANDCHILD_SCRIPT);
  fs.writeFileSync(parentPath, PARENT_SCRIPT);
  // Best-effort orphan cleanup even when an assertion fails mid-test.
  t.after(() => {
    const pids = readPidFile(pidFile);
    if (pids) { killQuietly(pids.grand); killQuietly(pids.parent); }
  });
  return { root, parentPath, grandPath, pidFile };
}

// ---- EN-E1: real subtree termination ----

test("EN-E1 timeout kills the WHOLE tree: direct spawn (Windows taskkill /T /F; POSIX process group)", async (t) => {
  const { parentPath, grandPath, pidFile } = treeFixture(t);
  let caught: (Error & { code?: string; status?: number | null; signal?: string | null }) | undefined;
  try {
    execCliSync(process.execPath, [parentPath, grandPath, pidFile], { timeout: 1500 });
  } catch (error) {
    caught = error as Error & { code?: string; status?: number | null; signal?: string | null };
  }
  assert.ok(caught, "the long-running tree must time out");
  assert.equal(caught.code, "ETIMEDOUT");
  assert.equal(caught.status, null);
  assert.equal(caught.signal, "SIGTERM");
  const pids = readPidFile(pidFile);
  assert.ok(pids, "the parent must report parent+grandchild pids before the timeout");
  assert.ok(pids.parent !== pids.grand && pids.grand > 0);
  assert.ok(await waitTreeDead([pids.parent, pids.grand], 8000),
    "parent AND grandchild must be terminated — no orphaned grandchild may survive the timeout");
});

test("EN-E1 timeout kills the WHOLE tree through a Windows cmd.exe batch wrapper (3 levels)", async (t) => {
  if (process.platform !== "win32") { t.skip("Windows-only cmd.exe batch transport"); return; }
  const { root, parentPath, grandPath, pidFile } = treeFixture(t);
  const wrapper = path.join(root, "tree wrapper.bat");
  fs.writeFileSync(wrapper,
    '@echo off\r\n"' + process.execPath + '" "' + parentPath + '" "' + grandPath + '" "' + pidFile + '"\r\n');
  let caught: (Error & { code?: string; stdout?: string }) | undefined;
  try {
    execCliSync(wrapper, [], { timeout: 2000 });
  } catch (error) {
    caught = error as Error & { code?: string; stdout?: string };
  }
  assert.ok(caught, "the batch-wrapped tree must time out");
  assert.equal(caught.code, "ETIMEDOUT");
  // EN-E2: the chcp banner must never pollute stdout (JSON contract).
  assert.equal(caught.stdout, "");
  const pids = readPidFile(pidFile);
  assert.ok(pids, "the parent must report its tree pids before the timeout");
  assert.ok(await waitTreeDead([pids.parent, pids.grand], 8000),
    "cmd.exe wrapper kill must not orphan the node parent or grandchild");
});

test("EN-E1 POSIX: a detached-group grandchild spawned by the child is swept by kill(-pid)", async (t) => {
  if (process.platform === "win32") { t.skip("POSIX process-group branch runs on POSIX hosts"); return; }
  const { root, parentPath, grandPath, pidFile } = treeFixture(t);
  // The parent stays in the child's process group (non-detached grandchild),
  // which is exactly what kill(-pid) sweeps after the leader is signalled.
  let caught: (Error & { code?: string }) | undefined;
  try {
    execCliSync(process.execPath, [parentPath, grandPath, pidFile], { timeout: 1200 });
  } catch (error) {
    caught = error as Error & { code?: string };
  }
  assert.ok(caught);
  assert.equal(caught.code, "ETIMEDOUT");
  const pids = readPidFile(pidFile);
  assert.ok(pids);
  assert.ok(await waitTreeDead([pids.parent, pids.grand], 8000));
  void root;
});

// ---- fix-51d G4-01 (Layer B): detached grandchild + parent-death supervision ----

const DETACHED_PARENT_SCRIPT = [
  'const { spawn } = require("node:child_process");',
  'const fs = require("node:fs");',
  'const [grandPath, pidFile] = process.argv.slice(2);',
  // The grandchild is detached (its OWN process group), exactly like the real runner.
  'const grand = spawn(process.execPath, [grandPath], { stdio: "ignore", detached: true });',
  'grand.unref();',
  'fs.writeFileSync(pidFile, JSON.stringify({ parent: process.pid, grand: grand.pid }));',
  'setInterval(() => {}, 1000);',
].join("\n");

test("fix-51d G4-01 POSIX: a DETACHED grandchild (own group) is swept by the ps-BFS tree kill", async (t) => {
  if (process.platform === "win32") { t.skip("POSIX ps-BFS branch runs on POSIX hosts (cage Linux gate)"); return; }
  const { root, grandPath, pidFile } = treeFixture(t);
  const parentPath = path.join(root, "detached-parent.cjs");
  fs.writeFileSync(parentPath, DETACHED_PARENT_SCRIPT);
  let caught: (Error & { code?: string }) | undefined;
  try {
    execCliSync(process.execPath, [parentPath, grandPath, pidFile], { timeout: 1500 });
  } catch (error) { caught = error as Error & { code?: string }; }
  assert.ok(caught);
  assert.equal(caught.code, "ETIMEDOUT");
  const pids = readPidFile(pidFile);
  assert.ok(pids);
  assert.ok(await waitTreeDead([pids.parent, pids.grand], 8000),
    "the detached grandchild must not survive — ps BFS must reach its separate group");
});

test("fix-51d G4-01 POSIX: parent death mid-run (ppid change) aborts and kills the runner", async (t) => {
  if (process.platform === "win32") { t.skip("POSIX ppid supervision runs on POSIX hosts (cage Linux gate)"); return; }
  const root = fixture(t);
  const pidFile = path.join(root, "child.json");
  const childPath = path.join(root, "child.cjs");
  fs.writeFileSync(
    childPath,
    'const fs=require("node:fs");const f=process.argv[2];fs.writeFileSync(f+".tmp",String(process.pid));fs.renameSync(f+".tmp",f);setInterval(()=>{},1000);',
  );
  t.after(() => {
    try {
      const pid = Number(fs.readFileSync(pidFile, "utf8").trim());
      if (Number.isInteger(pid) && pid > 0) killQuietly(pid);
    } catch { /* gone */ }
  });
  let caught: (Error & { message: string }) | undefined;
  try {
    // Wait until the runner has actually started (atomic pidFile exists), then
    // report re-parenting without passing an AbortSignal — also covers the
    // unconditional worker abortPoll self-termination path.
    execCliSync(process.execPath, [childPath, pidFile], {
      timeout: 8000,
      getPpid: () => (fs.existsSync(pidFile) ? 1 : 4242),
    });
  } catch (error) { caught = error as Error & { message: string }; }
  assert.ok(caught, "the supervision loop must abort when the parent dies");
  assert.match(caught.message, /父进程已退出/);
  const childPid = Number(fs.readFileSync(pidFile, "utf8").trim());
  assert.ok(Number.isInteger(childPid) && childPid > 0, "pidFile must contain a valid child pid");
  assert.ok(await waitTreeDead([childPid], 8000), "the runner must be killed when its parent exits");
});

test("fix-55 POSIX: parent death BEFORE spawn never leaves an orphan runner", async (t) => {
  if (process.platform === "win32") { t.skip("POSIX ppid supervision runs on POSIX hosts (cage Linux gate)"); return; }
  const root = fixture(t);
  const pidFile = path.join(root, "child.json");
  const childPath = path.join(root, "child.cjs");
  fs.writeFileSync(
    childPath,
    'const fs=require("node:fs");const f=process.argv[2];fs.writeFileSync(f+".tmp",String(process.pid));fs.renameSync(f+".tmp",f);setInterval(()=>{},1000);',
  );
  t.after(() => {
    try {
      const pid = Number(fs.readFileSync(pidFile, "utf8").trim());
      if (Number.isInteger(pid) && pid > 0) killQuietly(pid);
    } catch { /* gone */ }
  });
  let calls = 0;
  let caught: (Error & { message: string }) | undefined;
  try {
    // Report re-parenting on the very first loop iteration (before worker spawn),
    // with no AbortSignal passed.
    execCliSync(process.execPath, [childPath, pidFile], {
      timeout: 8000,
      getPpid: () => (calls++ === 0 ? 4242 : 1),
    });
  } catch (error) { caught = error as Error & { message: string }; }
  assert.ok(caught, "the supervision loop must abort when the parent dies before spawn");
  assert.match(caught.message, /父进程已退出/);
  // Give any racing worker spawn a generous window to surface if it escaped.
  await new Promise((resolve) => setTimeout(resolve, 2000));
  if (fs.existsSync(pidFile)) {
    const childPid = Number(fs.readFileSync(pidFile, "utf8").trim());
    assert.ok(Number.isInteger(childPid) && childPid > 0, "pidFile must contain a valid child pid");
    assert.ok(await waitTreeDead([childPid], 8000), "no orphan runner may survive a pre-spawn parent exit");
  }
});

// ---- executor contract compatibility (execFileSync-shaped results) ----

test("EN-E1 executor keeps the execCliSync contract: stdout, exit status, ENOENT, stdin, overflow, pre-abort", (t) => {
  const root = fixture(t);
  assert.equal(execCliSync(process.execPath, ["-e", "console.log('ok')"]), "ok\n");

  let exitError: (Error & { status?: number | null; stderr?: string }) | undefined;
  try { execCliSync(process.execPath, ["-e", "console.error('boom'); process.exit(23)"]); }
  catch (error) { exitError = error as Error & { status?: number | null; stderr?: string }; }
  assert.ok(exitError);
  assert.equal(exitError.status, 23);
  assert.match(exitError.message, /^Command failed:/);
  assert.match(exitError.stderr ?? "", /boom/);

  let missing: (Error & { code?: string }) | undefined;
  try { execCliSync("fix4-definitely-missing-executable", []); }
  catch (error) { missing = error as Error & { code?: string }; }
  assert.ok(missing);
  assert.equal(missing.code, "ENOENT");

  const stdinScript = path.join(root, "stdin.cjs");
  fs.writeFileSync(stdinScript,
    'let d="";process.stdin.on("data",c=>d+=c);process.stdin.on("end",()=>console.log(d.toUpperCase()));');
  assert.equal(execCliSync(process.execPath, [stdinScript], { input: "hello stdin" }), "HELLO STDIN\n");

  let overflow: (Error & { code?: string }) | undefined;
  try {
    execCliSync(process.execPath, ["-e", "process.stdout.write('x'.repeat(5000))"], { maxBuffer: 100 });
  } catch (error) { overflow = error as Error & { code?: string }; }
  assert.ok(overflow);
  assert.equal(overflow.code, "ENOBUFS");

  const controller = new AbortController();
  controller.abort();
  let aborted: (Error & { name?: string; code?: string }) | undefined;
  try { execCliSync(process.execPath, ["-e", ""], { signal: controller.signal }); }
  catch (error) { aborted = error as Error & { name?: string; code?: string }; }
  assert.ok(aborted);
  assert.equal(aborted.name, "AbortError");
  assert.equal(aborted.code, "ABORT_ERR");
});

// ---- EN-E2: UTF-8 code page fallback + GBK-aware diagnostics decoding ----

test("EN-E2 withUtf8CodePageLine prefixes the quoted batch line; windowsBatchLine stays twin-identical", () => {
  const line = windowsBatchLine("C:\\tools\\x.cmd", ["a|b", "示例"]);
  assert.ok(!line.includes("chcp"), "the twin-guarded batch line itself must not change");
  const prefixed = withUtf8CodePageLine(line);
  assert.equal(prefixed, '"' + UTF8_CODEPAGE_PREFIX + line.slice(1, -1) + '"');
  assert.ok(prefixed.startsWith('"chcp 65001 >nul & '));
  assert.ok(prefixed.endsWith('"'));
});

test("EN-E2 chcp 65001 fallback keeps stdout JSON clean and argv intact through a plain .bat wrapper", (t) => {
  if (process.platform !== "win32") { t.skip("Windows-only cmd.exe batch transport"); return; }
  const root = fixture(t);
  const cli = path.join(root, "cli.cjs");
  fs.writeFileSync(cli, "console.log(JSON.stringify(process.argv.slice(2)));\n");
  const wrapper = path.join(root, "plain wrapper.bat");
  fs.writeFileSync(wrapper, '@echo off\r\n"' + process.execPath + '" "%~dp0cli.cjs" %*\r\n');
  const argv = ["plain", "two words", "", 'literal "quote"', "%PATH% ^ & | < >", "trailing \\", "示例"];
  const stdout = execCliSync(wrapper, argv);
  assert.deepEqual(JSON.parse(stdout), argv, "chcp banner must not pollute stdout and argv must round-trip");
});

test("EN-E2 decodeDiagnosticBytes recovers GBK Chinese stderr and leaves valid UTF-8 untouched", () => {
  // "额度已用尽" and "未登录" in GBK (verified against Node 24 TextDecoder("gbk")).
  const gbkQuota = Buffer.from([0xB6, 0xEE, 0xB6, 0xC8, 0xD2, 0xD1, 0xD3, 0xC3, 0xBE, 0xA1]);
  const gbkAuth = Buffer.from([0xCE, 0xB4, 0xB5, 0xC7, 0xC2, 0xBC]);
  assert.equal(decodeDiagnosticBytes(gbkQuota), "额度已用尽");
  assert.equal(decodeDiagnosticBytes(gbkAuth), "未登录");
  assert.equal(decodeDiagnosticBytes(Buffer.from("valid utf8 中文", "utf8")), "valid utf8 中文");
  // Bytes invalid in BOTH encodings keep the utf8 interpretation (never throws).
  const junk = Buffer.from([0xFF, 0xFE, 0xFF]);
  assert.equal(decodeDiagnosticBytes(junk), junk.toString("utf8"));
});
