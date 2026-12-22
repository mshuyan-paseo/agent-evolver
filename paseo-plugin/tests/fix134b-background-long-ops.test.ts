/**
 * G3-133-AE-01 (dispatch 134-B) red→green regressions: the AE-1 background paradigm
 * must cover the four long CLI RPCs that 100-D left bare-awaited — review-apply,
 * project mutating actions, doctor and core-uninstall. With background:true they
 * return { pending, runId } immediately (never awaiting a slow pack-lock / probe /
 * push CLI inside the host 30s invoke cap), operation:"status" polls the structured
 * result, single-flight refuses a second trigger, dispose aborts the in-flight CLI
 * tree, and the internal CLI timeout budgets exceed the 15-minute pack-lock wait.
 * These run RED on the pre-fix code.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import contribute from "../index.server.ts";
import * as controlPlane from "../server/control-plane.ts";
import { DEFAULT_TIMEOUT_MS } from "../server/cli-process.ts";

type Values = { cliPath: string; evolverHome: string; injectTools: boolean; fallbackScheduler: boolean };

function makeServer(values: Values) {
  const handlers = new Map<string, (input: any, ctx?: any) => Promise<any>>();
  const cleanup = contribute({
    registerSettings: () => ({ read: async () => ({ status: "ready", values }), subscribe: () => () => {} }),
    addHook: () => () => {},
    handle: (contract: { name: string }, handler: any) => { handlers.set(contract.name, handler); },
  } as unknown as Parameters<typeof contribute>[0]);
  return { handlers, cleanup };
}

/** Fake core CLI: every long command is deliberately slow so a background trigger
 *  must not await it inside the RPC. Mirrors the real structured stdout shapes. */
const SLOW_CLI = [
  "const argv = process.argv.slice(2);",
  "const slow = () => new Promise((r) => setTimeout(r, 800));",
  "if (argv[0] === 'config' && argv[1] === '--capabilities') { console.log(JSON.stringify({ ok: true, capabilities: {} })); }",
  "else if (argv[0] === 'review' && argv[1] === 'apply') { await slow(); console.log(JSON.stringify({ ok: true, appliedVersion: '9.9.9', reviewArtifactPath: '/pack/reviews/r.json', reviewBranch: null, synced: true })); }",
  "else if (argv[0] === 'project') { await slow(); console.log(JSON.stringify({ ok: true, data: { id: 'p1' } })); }",
  "else if (argv[0] === 'doctor') { await slow(); console.log(JSON.stringify({ ok: true, checks: [{ name: 'node-runtime', status: 'ok', detail: 'Node 24 available' }] })); }",
  "else if (argv[0] === 'uninstall') { await slow(); console.log(JSON.stringify({ ok: true, configRemoved: false, dataRemoved: false, coreRemoved: false, removedDataPaths: [], removedShims: [], preservedPaths: [], warnings: [] })); }",
  "else { process.exitCode = 2; }",
].join("\n");

async function makeSandbox(t: any, script = SLOW_CLI) {
  const home = await mkdtemp(path.join(os.tmpdir(), "evolver-134b-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const cli = path.join(home, "cli.mjs");
  await writeFile(cli, script, "utf8");
  return { home, cli };
}

async function pollToCompletion(rpc: (input: any) => Promise<any>, maxRounds = 40) {
  let result: any;
  for (let i = 0; i < maxRounds; i += 1) {
    result = await rpc({ operation: "status" });
    if (!result.pending) return result;
    await delay(100);
  }
  return result;
}

test("G3-133-AE-01: review-apply background:true returns pending immediately under a slow pack-lock CLI", async (t) => {
  const { home, cli } = await makeSandbox(t);
  const { handlers, cleanup } = makeServer({ cliPath: cli, evolverHome: home, injectTools: true, fallbackScheduler: false });
  t.after(cleanup);
  const rpc = handlers.get("evolver.review-apply")!;
  const outcome: any = await Promise.race([rpc({ background: true }), delay(250).then(() => ({ __timeout: true }))]);
  assert.equal(outcome.__timeout, undefined, "review-apply must return immediately instead of awaiting the slow CLI inside the 30s cap");
  assert.equal(outcome.pending, true);
  assert.ok(outcome.runId, "the pending response carries a runId for polling");
  const result = await pollToCompletion(rpc);
  assert.equal(result.pending, false);
  assert.equal(result.ok, true);
  assert.equal(result.appliedVersion, "9.9.9", "polling delivers the full structured review-apply result");
});

test("G3-133-AE-01: a second review-apply while one is running is refused single-flight", async (t) => {
  const { home, cli } = await makeSandbox(t);
  const { handlers, cleanup } = makeServer({ cliPath: cli, evolverHome: home, injectTools: true, fallbackScheduler: false });
  t.after(cleanup);
  const rpc = handlers.get("evolver.review-apply")!;
  const first: any = await rpc({ background: true });
  assert.equal(first.pending, true);
  const second: any = await Promise.race([rpc({ background: true }), delay(250).then(() => ({ __timeout: true }))]);
  assert.equal(second.__timeout, undefined, "the busy refusal must be immediate");
  assert.equal(second.ok, false);
  assert.match(second.error ?? "", /运行/);
});

test("G3-133-AE-01: project enable background:true returns pending immediately and polls to completion", async (t) => {
  const { home, cli } = await makeSandbox(t);
  const { handlers, cleanup } = makeServer({ cliPath: cli, evolverHome: home, injectTools: true, fallbackScheduler: false });
  t.after(cleanup);
  const rpc = handlers.get("evolver.project")!;
  const outcome: any = await Promise.race([
    rpc({ action: "enable", dir: home, background: true }),
    delay(250).then(() => ({ __timeout: true })),
  ]);
  assert.equal(outcome.__timeout, undefined, "a project mutation must return immediately under background:true");
  assert.equal(outcome.pending, true);
  assert.ok(outcome.runId);
  const result = await pollToCompletion(rpc);
  assert.equal(result.pending, false);
  assert.equal(result.ok, true);
});

test("G3-133-AE-01: project operation:status is a polling entry, not a second CLI", async (t) => {
  const { home, cli } = await makeSandbox(t);
  const { handlers, cleanup } = makeServer({ cliPath: cli, evolverHome: home, injectTools: true, fallbackScheduler: false });
  t.after(cleanup);
  const rpc = handlers.get("evolver.project")!;
  const first: any = await rpc({ action: "enable", dir: home, background: true });
  assert.equal(first.pending, true);
  const status: any = await rpc({ operation: "status" });
  assert.equal(status.pending, true, "status polls the in-flight run instead of starting another CLI");
  assert.equal(status.runId, first.runId);
  const result = await pollToCompletion(rpc);
  assert.equal(result.pending, false);
});

test("G3-133-AE-01: project read actions (list/status) stay direct, not background", async (t) => {
  const { home, cli } = await makeSandbox(t);
  const { handlers, cleanup } = makeServer({ cliPath: cli, evolverHome: home, injectTools: true, fallbackScheduler: false });
  t.after(cleanup);
  const rpc = handlers.get("evolver.project")!;
  const list: any = await rpc({ action: "list" });
  assert.equal(list.pending, undefined, "reads keep the legacy direct-return semantics");
  assert.equal(list.ok, true);
});

test("G3-133-AE-01: doctor background:true returns pending immediately under slow serial probes", async (t) => {
  const { home, cli } = await makeSandbox(t);
  const { handlers, cleanup } = makeServer({ cliPath: cli, evolverHome: home, injectTools: true, fallbackScheduler: false });
  t.after(cleanup);
  const rpc = handlers.get("evolver.doctor")!;
  const outcome: any = await Promise.race([rpc({ background: true }), delay(250).then(() => ({ __timeout: true }))]);
  assert.equal(outcome.__timeout, undefined, "doctor must return immediately instead of awaiting slow probes inside the 30s cap");
  assert.equal(outcome.pending, true);
  assert.ok(outcome.runId);
  const result = await pollToCompletion(rpc);
  assert.equal(result.pending, false);
  assert.equal(result.ok, true);
  assert.equal(result.reportOk, true);
  assert.ok(Array.isArray(result.checks));
});

test("G3-133-AE-01: core-uninstall background:true returns pending immediately and polls to completion", async (t) => {
  const { home, cli } = await makeSandbox(t);
  const { handlers, cleanup } = makeServer({ cliPath: cli, evolverHome: home, injectTools: true, fallbackScheduler: false });
  t.after(cleanup);
  const rpc = handlers.get("evolver.core-uninstall")!;
  const outcome: any = await Promise.race([rpc({ background: true }), delay(250).then(() => ({ __timeout: true }))]);
  assert.equal(outcome.__timeout, undefined, "uninstall must return immediately instead of awaiting the lifecycle queue inside the 30s cap");
  assert.equal(outcome.pending, true);
  assert.ok(outcome.runId);
  const result = await pollToCompletion(rpc);
  assert.equal(result.pending, false);
  assert.equal(result.ok, true);
});

test("G3-133-AE-01: long-write CLI timeout budgets exceed the 15-minute pack-lock wait plus push margin", () => {
  const review = (controlPlane as any).REVIEW_APPLY_TIMEOUT_MS;
  const project = (controlPlane as any).PROJECT_WRITE_TIMEOUT_MS;
  const doctor = (controlPlane as any).DOCTOR_TIMEOUT_MS;
  for (const [name, value] of [["REVIEW_APPLY_TIMEOUT_MS", review], ["PROJECT_WRITE_TIMEOUT_MS", project], ["DOCTOR_TIMEOUT_MS", doctor]] as const) {
    assert.equal(typeof value, "number", name + " must be an explicit bounded constant (not the 30s CLI default)");
    assert.ok(value > DEFAULT_TIMEOUT_MS, name + " must exceed the default 30s cap that kills lock-waiting CLIs");
    assert.ok(value >= 15 * 60_000 + 30_000, name + " must cover the 15-minute pack-lock wait plus a push/probe margin");
  }
});

test("G3-133-AE-01: dispose aborts an in-flight background doctor CLI (no orphan finishes)", async (t) => {
  const script = [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    "const home = process.env.AGENT_EVOLVER_HOME;",
    "const argv = process.argv.slice(2);",
    "if (argv[0] === 'doctor') {",
    "  fs.writeFileSync(path.join(home, 'started.txt'), '1');",
    "  await new Promise((r) => setTimeout(r, 30000));",
    "  fs.writeFileSync(path.join(home, 'finished.txt'), '1');",
    "  console.log(JSON.stringify({ ok: true, checks: [] }));",
    "} else if (argv[0] === 'config' && argv[1] === '--capabilities') { console.log(JSON.stringify({ ok: true, capabilities: {} })); }",
    "else { process.exitCode = 2; }",
  ].join("\n");
  const { home, cli } = await makeSandbox(t, script);
  const { handlers, cleanup } = makeServer({ cliPath: cli, evolverHome: home, injectTools: true, fallbackScheduler: false });
  const rpc = handlers.get("evolver.doctor")!;
  const trigger = rpc({ background: true });
  for (let i = 0; i < 40 && !existsSync(path.join(home, "started.txt")); i += 1) await delay(50);
  assert.ok(existsSync(path.join(home, "started.txt")), "the slow doctor CLI must have started");
  cleanup();
  await trigger.catch(() => {});
  await delay(2000);
  assert.ok(!existsSync(path.join(home, "finished.txt")), "dispose must abort the in-flight CLI tree so the orphan never finishes");
});
