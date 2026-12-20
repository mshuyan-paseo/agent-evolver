/**
 * AE-1 (dispatch 100-D) red→green regressions: long CLI RPCs (manual sync, core
 * install/upgrade, rule-source switch, whole-repo restore) must support background:true
 * (immediate { pending, runId }) + operation:"status" polling, bind the plugin
 * lifecycleAbort signal so dispose() aborts the in-flight CLI (no orphans), and configGet
 * must stay under the host's 30s invoke RPC cap. These run RED on the pre-fix code.
 */
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import contribute from "../index.server.ts";
import * as controlPlane from "../server/control-plane.ts";

// Loaded lazily so the contribute-level regressions above still run (and fail on their
// assertions) against the pre-fix code, where the background-session module is absent.
const sessionModule = () => import("../server/background-session.ts");

type Values = { cliPath: string; evolverHome: string; injectTools: boolean; fallbackScheduler: boolean };

/** A fake plugin server that captures the real RPC handlers and serves ready settings. */
function makeServer(values: Values) {
  const handlers = new Map<string, (input: any, ctx?: any) => Promise<any>>();
  const cleanup = contribute({
    registerSettings: () => ({ read: async () => ({ status: "ready", values }), subscribe: () => () => {} }),
    addHook: () => () => {},
    handle: (contract: { name: string }, handler: any) => { handlers.set(contract.name, handler); },
  } as unknown as Parameters<typeof contribute>[0]);
  return { handlers, cleanup };
}

/** Fake core CLI: `sync` is deliberately slow so a background trigger must not await it. */
const SLOW_SYNC_CLI = [
  "const argv = process.argv.slice(2);",
  "if (argv[0] === 'config' && argv[1] === '--capabilities') { console.log(JSON.stringify({ ok: true, capabilities: {} })); }",
  "else if (argv[0] === 'sync') {",
  "  await new Promise((r) => setTimeout(r, 800));",
  "  console.log(JSON.stringify({ skipped: false, version: '9.9.9', syncedTargets: ['claude'], warnings: [] }));",
  "} else { process.exitCode = 2; }",
].join("\n");

async function makeSyncSandbox(t: any) {
  const home = await mkdtemp(path.join(os.tmpdir(), "evolver-100d-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await writeFile(path.join(home, "config.json"), JSON.stringify({ schemaVersion: 1, pack: { remoteUrl: null, branch: "main" }, targets: { enabled: ["claude"] } }), "utf8");
  const cli = path.join(home, "cli.mjs");
  await writeFile(cli, SLOW_SYNC_CLI, "utf8");
  return { home, cli };
}

test("AE-1: manual sync background:true returns pending immediately and polling reaches the structured result", async (t) => {
  const { home, cli } = await makeSyncSandbox(t);
  const { handlers, cleanup } = makeServer({ cliPath: cli, evolverHome: home, injectTools: true, fallbackScheduler: false });
  t.after(cleanup);
  const sync = handlers.get("evolver.sync")!;
  const outcome: any = await Promise.race([
    sync({ background: true }),
    delay(250).then(() => ({ __timeout: true })),
  ]);
  assert.equal(outcome.__timeout, undefined, "a background sync must return immediately instead of awaiting the slow CLI inside the 30s RPC cap");
  assert.equal(outcome.pending, true);
  assert.ok(outcome.runId, "the pending response carries a runId for polling");
  let result: any;
  for (let i = 0; i < 30; i += 1) {
    result = await sync({ operation: "status" });
    if (!result.pending) break;
    await delay(150);
  }
  assert.equal(result.pending, false);
  assert.equal(result.ok, true);
  assert.equal(result.version, "9.9.9", "polling delivers the full structured sync result");
  assert.deepEqual(result.syncedTargets, ["claude"]);
});

test("AE-1: a second manual sync while one is running is refused single-flight (not a second CLI)", async (t) => {
  const { home, cli } = await makeSyncSandbox(t);
  const { handlers, cleanup } = makeServer({ cliPath: cli, evolverHome: home, injectTools: true, fallbackScheduler: false });
  t.after(cleanup);
  const sync = handlers.get("evolver.sync")!;
  const first: any = await sync({ background: true });
  assert.equal(first.pending, true);
  const second: any = await Promise.race([sync({ background: true }), delay(250).then(() => ({ __timeout: true }))]);
  assert.equal(second.__timeout, undefined, "the busy refusal must be immediate");
  assert.equal(second.ok, false);
  assert.match(second.error ?? "", /运行/);
});

test("AE-1: configGet worst-case budget stays strictly under the host 30s invoke RPC cap", () => {
  const capability = (controlPlane as any).CONFIG_GET_CAPABILITY_TIMEOUT_MS;
  const read = (controlPlane as any).CONFIG_GET_READ_TIMEOUT_MS;
  assert.equal(typeof capability, "number", "the capability probe budget must be an explicit bounded constant");
  assert.equal(typeof read, "number", "the config read budget must be an explicit bounded constant (not the 30s CLI default)");
  assert.ok(capability + read <= 25_000, "capability probe + config read must fit <= 25s");
  assert.ok(capability + read < 30_000, "configGet total must stay under the host 30s cap");
});

// ---------------------------------------------------------------------------
// The generalized background session paradigm (mirrors evolution-session / PL-F3).
// ---------------------------------------------------------------------------

type Result = { ok: boolean; summary: string; error: string | null; pending?: boolean; runId?: string };
const idle: Result = { ok: true, summary: "", error: null };
const done: Result = { ok: true, summary: "完成", error: null };

function fakeRun() {
  const state: { signal?: AbortSignal; settle?: (value: Result) => void; calls: number } = { calls: 0 };
  const run = (_input: unknown, opts: { signal?: AbortSignal }): Promise<Result> => {
    state.calls += 1;
    state.signal = opts.signal;
    return new Promise<Result>((resolve, reject) => {
      state.settle = resolve;
      const cancel = () => reject(new Error("执行已取消"));
      if (opts.signal?.aborted) cancel();
      else opts.signal?.addEventListener("abort", cancel, { once: true });
    });
  };
  return { state, run };
}

test("AE-1 session: background:true returns pending and operation status polls the finished result", async () => {
  const { createBackgroundSession } = await sessionModule();
  const { state, run } = fakeRun();
  const session = createBackgroundSession(run, idle);
  const pending = await session.invoke({}, {}, true);
  assert.equal(pending.pending, true);
  assert.ok(pending.runId);
  assert.equal(session.status().pending, true);
  state.settle!(done);
  await delay(0);
  const finished = session.status();
  assert.equal(finished.pending, false);
  assert.equal(finished.ok, true);
  assert.equal(finished.summary, "完成");
  assert.equal(finished.runId, pending.runId);
  session.dispose();
});

test("AE-1 session: omitting background keeps the legacy await-the-result semantics", async () => {
  const { createBackgroundSession } = await sessionModule();
  const { state, run } = fakeRun();
  const session = createBackgroundSession(run, idle);
  const promise = session.invoke({}, {});
  state.settle!(done);
  const result = await promise;
  assert.equal(result.ok, true);
  assert.equal(result.pending, false);
  session.dispose();
});

test("AE-1 session: an external (lifecycleAbort) abort reaches the run and frees the session", async () => {
  const { createBackgroundSession } = await sessionModule();
  const { state, run } = fakeRun();
  const session = createBackgroundSession(run, idle);
  const external = new AbortController();
  const pending = session.invoke({}, { signal: external.signal }, true);
  assert.ok(state.signal);
  assert.equal(state.signal!.aborted, false);
  external.abort();
  await delay(0);
  assert.equal(state.signal!.aborted, true, "the plugin lifecycle abort must reach the in-flight CLI");
  const result = session.status();
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /执行已取消/);
  assert.equal(result.pending, false);
  // Reusable after a cancelled run.
  const next = session.invoke({}, {});
  state.settle!(done);
  assert.equal((await next).ok, true);
  session.dispose();
});

test("AE-1 session: dispose aborts the in-flight run, fires no completion hook, and refuses further work", async () => {
  const { createBackgroundSession } = await sessionModule();
  const { state, run } = fakeRun();
  let completed = 0;
  const session = createBackgroundSession(run, idle, () => { completed += 1; });
  const pending = await session.invoke({}, {}, true);
  assert.equal(pending.pending, true);
  assert.ok(state.signal);
  session.dispose();
  assert.equal(state.signal!.aborted, true, "dispose must abort the run so no orphan CLI survives unload/reload");
  assert.equal(completed, 0, "disposed sessions do not fire completion hooks");
  const after = await session.invoke({}, {});
  assert.equal(after.ok, false);
  assert.match(after.error ?? "", /插件已停止/);
});

test("AE-1 session: a second invoke while active is refused single-flight", async () => {
  const { createBackgroundSession } = await sessionModule();
  const { state, run } = fakeRun();
  const session = createBackgroundSession(run, idle);
  const first = await session.invoke({}, {}, true);
  assert.equal(first.pending, true);
  const second = await session.invoke({}, {});
  assert.equal(second.ok, false);
  assert.match(second.error ?? "", /运行/);
  assert.equal(state.calls, 1, "no second CLI is started while one is active");
  state.settle!(done);
  session.dispose();
});
