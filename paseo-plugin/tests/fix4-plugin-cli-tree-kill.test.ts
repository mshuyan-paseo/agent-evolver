/**
 * Fix-4 PL-F1 regression: runCli must terminate the WHOLE process tree on
 * timeout/abort (an orphaned LLM runner grandchild could keep writing/publishing
 * after the plugin already reported failure), keep the zero-third-party runtime
 * import discipline, and keep the Windows batch transport contract intact
 * (UTF-8 code page fallback without polluting the stdout JSON stream).
 * All fixtures live in os.tmpdir(); no real user data is touched.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { runCliJson } from "../server/cli-process.ts";

const IS_WINDOWS = process.platform === "win32";

/** CLI fixture: spawn a grandchild that ignores SIGTERM, record both pids, stay alive. */
const TREE_CLI_SOURCE = [
  'import { spawn } from "node:child_process";',
  'import fs from "node:fs";',
  'const pidFile = process.argv[process.argv.length - 1];',
  'fs.writeFileSync(pidFile + ".boot", "started");',
  'const grand = spawn(process.execPath, ["-e", "process.on(\'SIGTERM\', () => {}); setInterval(() => {}, 1000);"], { stdio: "ignore" });',
  'grand.unref();',
  'fs.writeFileSync(pidFile, JSON.stringify({ self: process.pid, grand: grand.pid }));',
  'process.on("SIGTERM", () => {});',
  'setInterval(() => {}, 1000);',
].join("\n");

/**
 * fix-51d G4-01 regression fixture: the grandchild is DETACHED on POSIX (leads its
 * OWN process group, exactly like src/utils/proc.ts spawns the real LLM runner), so
 * a plain kill(-cliPid) group signal cannot reach it — only the ps-BFS descendant
 * sweep (Layer A) or Windows taskkill /T does. On Windows detached still creates a
 * new group but taskkill /T /F kills by parent-child tree, so this runs on both hosts.
 * The real POSIX detached-group sweep is verified at the cage Linux gate.
 */
const TREE_CLI_DETACHED_SOURCE = [
  'import { spawn } from "node:child_process";',
  'import fs from "node:fs";',
  'const pidFile = process.argv[process.argv.length - 1];',
  'fs.writeFileSync(pidFile + ".boot", "started");',
  'const grand = spawn(process.execPath, ["-e", "process.on(\'SIGTERM\', () => {}); setInterval(() => {}, 1000);"], { stdio: "ignore", detached: process.platform !== "win32" });',
  'grand.unref();',
  'fs.writeFileSync(pidFile, JSON.stringify({ self: process.pid, grand: grand.pid }));',
  'process.on("SIGTERM", () => {});',
  'setInterval(() => {}, 1000);',
].join("\n");

async function makeTreeFixture(t: TestContext, source: string = TREE_CLI_SOURCE) {
  const home = await mkdtemp(path.join(os.tmpdir(), "evolver-fix4-tree-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const cliPath = path.join(home, "tree-cli.mjs");
  await writeFile(cliPath, source);
  const pidFile = path.join(home, "pids.json");
  const pids: { self?: number; grand?: number } = {};
  t.after(() => {
    for (const pid of [pids.self, pids.grand]) {
      if (pid === undefined) continue;
      try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
    }
  });
  const readPids = async () => {
    const deadline = Date.now() + 10_000;
    for (;;) {
      try {
        const parsed = JSON.parse(await readFile(pidFile, "utf8")) as { self: number; grand: number };
        pids.self = parsed.self;
        pids.grand = parsed.grand;
        return parsed;
      } catch {
        if (Date.now() > deadline) {
          const booted = existsSync(pidFile + ".boot");
          throw new Error("fixture CLI never recorded its pids (booted=" + booted + ")");
        }
        await delay(25);
      }
    }
  };
  const waitDead = async (pid: number) => {
    const deadline = Date.now() + 8_000;
    for (;;) {
      try { process.kill(pid, 0); } catch (error) {
        assert.equal((error as NodeJS.ErrnoException).code, "ESRCH");
        return;
      }
      if (Date.now() > deadline) assert.fail("process " + pid + " survived the tree kill");
      await delay(40);
    }
  };
  return { home, cliPath, pidFile, readPids, waitDead };
}

test("PL-F1: timeout kills the direct child AND the grandchild tree", { timeout: 40_000 }, async (t) => {
  const f = await makeTreeFixture(t);
  const pending = runCliJson(["spawn-grand", f.pidFile], { cliPath: f.cliPath, timeoutMs: 4_000 });
  // Attach the rejection handler before awaiting the fixture so a slow Windows
  // node startup can never surface as an unhandled rejection.
  const rejection = assert.rejects(pending, /执行超时/);
  const pids = await f.readPids();
  await rejection;
  // The rejection must only surface once the whole tree is gone.
  await f.waitDead(pids.self);
  await f.waitDead(pids.grand);
});

test("PL-F1: abort kills the direct child AND the grandchild tree", { timeout: 40_000 }, async (t) => {
  const f = await makeTreeFixture(t);
  const aborter = new AbortController();
  const pending = runCliJson(["spawn-grand", f.pidFile], { cliPath: f.cliPath, timeoutMs: 60_000, signal: aborter.signal });
  const rejection = assert.rejects(pending, /执行已取消/);
  let pids: { self: number; grand: number };
  try { pids = await f.readPids(); }
  catch (error) { aborter.abort(); await rejection; throw error; }
  aborter.abort();
  await rejection;
  await f.waitDead(pids.self);
  await f.waitDead(pids.grand);
});

test("PL-F1: an already-aborted signal refuses without leaving a running child", { timeout: 20_000 }, async (t) => {
  const f = await makeTreeFixture(t);
  const aborter = new AbortController();
  aborter.abort();
  await assert.rejects(
    runCliJson(["spawn-grand", f.pidFile], { cliPath: f.cliPath, signal: aborter.signal }),
    /执行已取消/,
  );
  // Give any briefly-spawned child a moment to be reaped, then confirm nothing survives.
  await delay(300);
  let pids: { self: number; grand: number } | undefined;
  try { pids = JSON.parse(await readFile(f.pidFile, "utf8")) as { self: number; grand: number }; } catch { /* never started */ }
  if (pids) {
    await f.waitDead(pids.self);
    await f.waitDead(pids.grand);
  }
});

// fix-51d G4-01: a DETACHED grandchild (own process group on POSIX, like the real
// LLM runner) must also die. Windows taskkill /T covers it by tree; POSIX relies on
// the ps-BFS descendant sweep (real POSIX runtime verified at the cage Linux gate).
test("fix-51d G4-01: timeout kills a DETACHED grandchild (own process group) too", { timeout: 40_000 }, async (t) => {
  const f = await makeTreeFixture(t, TREE_CLI_DETACHED_SOURCE);
  const pending = runCliJson(["spawn-grand", f.pidFile], { cliPath: f.cliPath, timeoutMs: 4_000 });
  const rejection = assert.rejects(pending, /执行超时/);
  const pids = await f.readPids();
  await rejection;
  await f.waitDead(pids.self);
  await f.waitDead(pids.grand);
});

test("fix-51d G4-01: abort kills a DETACHED grandchild (own process group) too", { timeout: 40_000 }, async (t) => {
  const f = await makeTreeFixture(t, TREE_CLI_DETACHED_SOURCE);
  const aborter = new AbortController();
  const pending = runCliJson(["spawn-grand", f.pidFile], { cliPath: f.cliPath, timeoutMs: 60_000, signal: aborter.signal });
  const rejection = assert.rejects(pending, /执行已取消/);
  let pids: { self: number; grand: number };
  try { pids = await f.readPids(); }
  catch (error) { aborter.abort(); await rejection; throw error; }
  aborter.abort();
  await rejection;
  await f.waitDead(pids.self);
  await f.waitDead(pids.grand);
});

test("PL-F1: sensitiveStdin failures still hide stderr and raw details", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "evolver-fix4-stdin-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const cliPath = path.join(home, "stdin-cli.mjs");
  await writeFile(cliPath, [
    'let data = "";',
    'process.stdin.on("data", (chunk) => { data += chunk; });',
    'process.stdin.on("end", () => { process.stderr.write("secret=" + data); process.exit(1); });',
  ].join("\n"));
  await assert.rejects(
    runCliJson(["credential"], { cliPath, sensitiveStdin: "token-abc", allowNonZeroJson: true }),
    (error: Error) => {
      assert.match(error.message, /退出码 1/);
      assert.doesNotMatch(error.message, /token-abc|secret=/);
      return true;
    },
  );
});

test("PL-F1: structured non-zero JSON still parses (allowNonZeroJson contract)", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "evolver-fix4-nonzero-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const cliPath = path.join(home, "nonzero-cli.mjs");
  await writeFile(cliPath, 'console.log(JSON.stringify({ ok: false, action: "lint_rejected" })); process.exit(1);');
  const parsed = await runCliJson<{ ok: boolean; action: string }>(["evolve"], { cliPath, allowNonZeroJson: true });
  assert.deepEqual(parsed, { ok: false, action: "lint_rejected" });
  await assert.rejects(runCliJson(["evolve"], { cliPath }), /退出码 1/);
});

if (IS_WINDOWS) {
  test("PL-F1: Windows batch wrapper gets the UTF-8 code page without polluting stdout JSON", { timeout: 30_000 }, async (t) => {
    const home = await mkdtemp(path.join(os.tmpdir(), "evolver-fix4-cp-"));
    t.after(() => rm(home, { recursive: true, force: true }));
    await mkdir(path.join(home, "sub"), { recursive: true });
    const entry = path.join(home, "sub", "cli.mjs");
    const wrapper = path.join(home, "wrapper.bat");
    // Success path: chcp's own output must never reach the stdout JSON stream.
    await writeFile(entry, 'console.log(JSON.stringify({ args: process.argv.slice(2), ok: true }));');
    await writeFile(wrapper, '@echo off\r\necho 中文提示 1>&2\r\n"' + process.execPath + '" "' + entry + '" %*\r\n');
    assert.deepEqual(await runCliJson(["config", "--patch", "中文 参数"], { cliPath: wrapper }), {
      args: ["config", "--patch", "中文 参数"], ok: true,
    });
    // Failure path: Chinese stderr emitted by cmd itself must decode as UTF-8,
    // not GBK mojibake (the code page fallback is the fix under test).
    await writeFile(entry, "process.exit(1);");
    await assert.rejects(runCliJson(["config"], { cliPath: wrapper }), /中文提示/);
  });
}

test("PL-F1: cli-process.ts keeps zero third-party runtime imports (isolation sibling contract)", async () => {
  const source = await readFile(path.resolve(import.meta.dirname, "..", "server", "cli-process.ts"), "utf8");
  const runtimeImports = [...source.matchAll(/^import\s(?!type\b)([^;]+?)\sfrom\s["']([^"']+)["'];/gm)].map((m) => m[2]!);
  assert.ok(runtimeImports.length > 0);
  for (const specifier of runtimeImports) {
    assert.ok(specifier.startsWith("node:") || specifier.startsWith("."), "unexpected runtime import: " + specifier);
  }
  // The tree kill stays self-contained: only bridge-fs plus the zero-dependency shared
  // private-text master (dispatch 144) and the single shared termination engine (dispatch 229-2)
  // may be imported at runtime.
  const siblings = runtimeImports.filter((specifier) => specifier.startsWith("."));
  assert.deepEqual(siblings, ["./bridge-fs.ts", "../shared/private-text-redaction.ts", "../shared/tree-termination.ts"]);
  assert.doesNotMatch(source, /\bexecFile\b/);
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(code, /\bspawnSync\b|\btaskkill\b|\bposixTreeTargets\b|\bfunction killTree\b/);
  assert.match(code, /terminateAsync\(child\.pid/);
  assert.doesNotMatch(code, /\bterminateSync\b/, "插件 runCli 只能走异步驱动");
  const canonical = await readFile(path.resolve(import.meta.dirname, "..", "shared", "tree-termination.ts"), "utf8");
  assert.equal((canonical.match(/function windowsTaskkillArgs\(/g) ?? []).length, 1, "taskkill 参数构造只有一份");
  assert.equal((canonical.match(/function decideWindowsOutcome\(/g) ?? []).length, 1, "Windows 判定只有一份");
  assert.match(canonical, /taskkill\.exe/);
});
