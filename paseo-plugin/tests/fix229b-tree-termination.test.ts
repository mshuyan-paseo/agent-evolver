/**
 * Dispatch 229-2 接入验收（不依赖 POSIX 主机）：
 * 1. 插件唯一手写规范源与根生成副本逐字节一致（生成头除外）；
 * 2. runCli 在异步驱动返回 Unconfirmed 时保持 pending，直到 deferred stub 真正 settle 才拒绝，
 *    错误消息/字段显式，不吞成普通超时；
 * 3. core-lifecycle childOutput 同一契约：settle 前保持 pending，settle 后映射 LifecycleStopError
 *    文案，不进入成功回执分支。
 * 适配器用 esbuild 内存打包并把唯一共享模块替换为测试替身（只记录调用；不自动兑现，由用例显式
 * settle 时才结束本测试自建子进程）。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test, { after, type TestContext } from "node:test";
import { build } from "esbuild";

const SHARED = path.resolve(import.meta.dirname, "..", "shared", "tree-termination.ts");
const GENERATED = path.resolve(import.meta.dirname, "..", "..", "src", "generated", "tree-termination.ts");
const CALLS_KEY = "__AE229B_FAKE_CALLS__";
const PENDING_KEY = "__AE229B_FAKE_PENDING__";
const bundleRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ae229b-bundles-"));
after(() => { fs.rmSync(bundleRoot, { recursive: true, force: true }); });

type FakeOutcome = { ok: true; captured: number; escalated: boolean } | { ok: false; reason: string; live?: number };
interface PendingTermination { pid: number; reason: string; settled: boolean; settle(outcome: FakeOutcome): void; }
interface FakeBridge { calls: Array<{ pid: number; reason: string }>; pending: PendingTermination[]; }
function fakeBridge(): FakeBridge {
  const g = globalThis as unknown as Record<string, unknown>;
  if (!g[CALLS_KEY]) g[CALLS_KEY] = [];
  if (!g[PENDING_KEY]) g[PENDING_KEY] = [];
  return {
    calls: g[CALLS_KEY] as Array<{ pid: number; reason: string }>,
    pending: g[PENDING_KEY] as PendingTermination[],
  };
}

const stubPlugin = {
  name: "ae229b-shared-termination-stub",
  setup(b: {
    onResolve(options: { filter: RegExp }, callback: (args: { path: string }) => unknown): void;
    onLoad(options: { filter: RegExp; namespace: string }, callback: () => unknown): void;
  }) {
    b.onResolve({ filter: /tree-termination\.ts$/ }, () => ({ path: "tree-termination-stub", namespace: "ae229b-stub" }));
    b.onLoad({ filter: /.*/, namespace: "ae229b-stub" }, () => ({
      loader: "js",
      contents: [
        "export function terminateAsync(pid, options) {",
        "  const g = globalThis;",
        "  (g." + CALLS_KEY + " ||= []).push({ pid, reason: options.reason });",
        "  return new Promise((resolve) => {",
        "    const pending = { pid, reason: options.reason, settled: false, settle(outcome) {",
        "      if (pending.settled) return;",
        "      pending.settled = true;",
        "      try { process.kill(pid, 'SIGKILL'); } catch {}",
        "      resolve(outcome);",
        "    } };",
        "    (g." + PENDING_KEY + " ||= []).push(pending);",
        "  });",
        "}",
        "export function terminateSync() { throw new Error('plugin adapters must never call terminateSync'); }",
      ].join("\n"),
    }));
  },
};

const built = new Map<string, Promise<string>>();
function bundle(entry: string, trailer: string): Promise<string> {
  let pending = built.get(entry);
  if (!pending) {
    pending = build({
      entryPoints: [path.resolve(import.meta.dirname, "..", "server", entry)],
      bundle: true, platform: "node", format: "esm", write: false, plugins: [stubPlugin],
      banner: { js: ["import { createRequire as __ae229bCreateRequire } from 'node:module';", "const require = __ae229bCreateRequire(import.meta.url);"].join("\n") },
    }).then((result) => {
      // Node's createRequire needs a real file URL; bundles live only in this test's own temp dir.
      const file = path.join(bundleRoot, entry.replace(/[^a-z0-9]/gi, "_") + "-bundle.mjs");
      fs.writeFileSync(file, result.outputFiles[0]!.text + "\n" + trailer);
      return pathToFileURL(file).href;
    });
    built.set(entry, pending);
  }
  return pending;
}

async function fixture(t: TestContext, source: string): Promise<{ dir: string; script: string; live: Set<number> }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ae229b-plugin-"));
  const script = path.join(dir, "cli-fixture.mjs");
  await writeFile(script, source);
  const live = new Set<number>();
  t.after(async () => {
    for (const pid of live) { try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ } }
    await rm(dir, { recursive: true, force: true });
  });
  return { dir, script, live };
}

const realDelay = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });
async function waitFor(predicate: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for " + label);
    await realDelay(10);
  }
}
function settlePendingAfterTest(t: TestContext, bridge: FakeBridge): void {
  t.after(() => {
    for (const pending of bridge.pending) if (!pending.settled) pending.settle({ ok: true, captured: 1, escalated: false });
  });
}

test("229-2 规范源唯一：插件 shared/tree-termination.ts 与根 src/generated/tree-termination.ts（去生成头）逐字节一致", async () => {
  const canonical = await readFile(SHARED, "utf8");
  const generated = await readFile(GENERATED, "utf8");
  const firstBreak = generated.indexOf("\n");
  assert.match(generated.slice(0, firstBreak), /^\/\/ @ts-nocheck -- AUTO-GENERATED from paseo-plugins?\/shared\/tree-termination\.ts/);
  assert.equal(generated.slice(firstBreak + 1), canonical, "根副本必须由 scripts/sync-tree-termination.mjs 生成且与插件唯一源一致");
  assert.equal((canonical.match(/export (?:async )?function terminateAsync\(/g) ?? []).length, 1);
  assert.equal((canonical.match(/export function terminateSync\(/g) ?? []).length, 1);
});

test("229-2 runCli：异步驱动 Unconfirmed 显式上报且等终态后才拒绝，不吞成普通超时", async (t) => {
  const { script, live } = await fixture(t, "setInterval(() => {}, 1000);\n");
  const url = await bundle("cli-process.ts", "");
  const mod = await import(url) as { runCliJson: (args: string[], opts: Record<string, unknown>) => Promise<unknown> };
  const bridge = fakeBridge();
  bridge.calls.length = 0;
  bridge.pending.length = 0;
  settlePendingAfterTest(t, bridge);
  let settled = false;
  let failure: (Error & { terminationUnconfirmed?: boolean; terminationReason?: string }) | undefined;
  const observed = mod.runCliJson(["fixture"], { cliPath: script, timeoutMs: 180 }).then(
    () => { settled = true; return "resolved" as const; },
    (error) => { settled = true; failure = error as Error & { terminationUnconfirmed?: boolean; terminationReason?: string }; return "rejected" as const; },
  );
  await waitFor(() => bridge.pending.length === 1, "runCli to call deferred terminateAsync");
  assert.equal(bridge.calls.length, 1, "exactly one async termination driver call");
  assert.equal(bridge.calls[0]!.reason, "timeout");
  assert.ok(bridge.calls[0]!.pid > 1);
  live.add(bridge.calls[0]!.pid);
  // The stub has NOT settled and has not killed the child yet. runCli must remain pending even
  // well after the timeout fired; it may not reject on its own before the terminal Outcome.
  assert.equal(settled, false, "runCli must stay pending while terminateAsync is unsettled");
  await realDelay(120);
  assert.equal(settled, false, "runCli still pending after real asynchronous delay");
  assert.equal(bridge.pending[0]!.settled, false);
  bridge.pending[0]!.settle({ ok: false, reason: "ps_unavailable", live: 1 });
  assert.equal(await observed, "rejected", "only after the driver settles Unconfirmed does runCli reject");
  assert.ok(failure, "runCli must reject when stopped and unconfirmed");
  assert.equal(failure.terminationUnconfirmed, true);
  assert.equal(failure.terminationReason, "ps_unavailable");
  assert.match(failure.message, /未能确认进程树已终止：ps_unavailable/);
  assert.equal(bridge.calls.length, 1, "exactly one async termination driver call");
});

test("229-2 core-lifecycle childOutput：Unconfirmed 映射 LifecycleStopError 显式拒绝，不进入成功回执分支", async (t) => {
  const { script, live } = await fixture(t, "setInterval(() => {}, 1000);\n");
  const url = await bundle("core-lifecycle.ts", "export { childOutput };");
  const mod = await import(url) as {
    childOutput: (command: string, args: string[], opts: Record<string, unknown>, label: string, readJson: boolean) => Promise<unknown>;
  };
  const bridge = fakeBridge();
  bridge.calls.length = 0;
  bridge.pending.length = 0;
  settlePendingAfterTest(t, bridge);
  let settled = false;
  let failure: (Error & { exitCode?: unknown }) | undefined;
  const observed = mod.childOutput(process.execPath, [script], { timeoutMs: 180 }, "核心演练", false).then(
    () => { settled = true; return "resolved" as const; },
    (error) => { settled = true; failure = error as Error; return "rejected" as const; },
  );
  await waitFor(() => bridge.pending.length === 1, "childOutput to call deferred terminateAsync");
  assert.equal(bridge.calls.length, 1, "exactly one async termination driver call");
  assert.equal(bridge.calls[0]!.reason, "timeout");
  assert.ok(bridge.calls[0]!.pid > 1);
  live.add(bridge.calls[0]!.pid);
  assert.equal(settled, false, "childOutput must stay pending while terminateAsync is unsettled");
  await realDelay(120);
  assert.equal(settled, false, "childOutput still pending after real asynchronous delay");
  assert.equal(bridge.pending[0]!.settled, false);
  bridge.pending[0]!.settle({ ok: false, reason: "targets_alive", live: 1 });
  assert.equal(await observed, "rejected", "only after deferred Unconfirmed settle does childOutput reject");
  assert.ok(failure, "childOutput must reject explicitly");
  assert.equal(failure.constructor.name, "LifecycleStopError");
  assert.match(failure.message, /^无法确认核心操作进程树 \d+ 已终止（targets_alive）$/);
});
