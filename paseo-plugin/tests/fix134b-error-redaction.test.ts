/**
 * G3-133-AE-02 (dispatch 134-B) red→green regressions: non-sensitive bridge error
 * exits must never echo private paths / OS usernames. Covers a stale configured
 * cliPath, raw CLI stderr carrying Windows/POSIX home paths, the autoUpgradeManagedCore
 * failure surface, corrupt-config status errors, missing-pack lookup errors and agent
 * tool errorResult — all through the unified private-path sanitizer. These run RED on
 * the pre-fix code. Assertion messages stay generic so the red log never prints a real
 * private path.
 */
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import contribute from "../index.server.ts";
import { autoUpgradeManagedCore, cleanDetail } from "../server/core-lifecycle.ts";
import { createEvolverTools } from "../server/agent-tools.ts";
import { lookupMethodology } from "../server/lookup.ts";
import { getEvolverStatus } from "../server/status.ts";

const cliProcessModule = () => import("../server/cli-process.ts");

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

async function makeHome(t: any) {
  const home = await mkdtemp(path.join(os.tmpdir(), "evolver-134b-redact-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
}

test("G3-133-AE-02: redactPrivatePaths masks Windows/POSIX home variants and configured paths", async () => {
  const mod = await cliProcessModule();
  const redact = (mod as any).redactPrivatePaths;
  assert.equal(typeof redact, "function", "a unified private-path sanitizer must exist in the shared CLI layer");
  const samples = [
    "Error: EACCES C:\\Users\\fixture-user\\private\\pack",
    "Error: EACCES C:/Users/fixture-user/private/pack",
    "Error: EACCES c:\\users\\Fixture-User\\private\\pack",
    "Error: ENOENT /home/fixture-user/.agent-evolver/private",
    "Error: ENOENT /Users/fixture-user/.agent-evolver/private",
  ];
  for (const sample of samples) {
    const out = redact(sample, []);
    assert.ok(!out.includes("fixture-user"), "generic home paths must be masked regardless of case or separator");
    assert.ok(!/fixture-user/i.test(out), "the OS username must not survive any home-path variant");
  }
  const home = os.homedir();
  const out = redact("failed at " + path.join(home, "secret", "file"), []);
  assert.ok(!out.includes(home), "the real OS home prefix must be replaced with <HOME>");
  const cliOut = redact("missing " + path.join(home, "bin", "cli.js"), [path.join(home, "bin", "cli.js")]);
  assert.ok(!cliOut.includes(home), "a configured cliPath must be replaced with <CLI_PATH>");
});

test("G3-133-AE-02: a stale configured cliPath never echoes the private path in RPC errors", async (t) => {
  const home = await makeHome(t);
  const stale = "C:\\Users\\fixture-user\\missing\\cli.mjs";
  const { handlers, cleanup } = makeServer({ cliPath: stale, evolverHome: home, injectTools: true, fallbackScheduler: false });
  t.after(cleanup);
  const record = await handlers.get("evolver.record-mistake")!({ summary: "fixture" });
  assert.equal(record.ok, false);
  assert.ok(!String(record.error).includes("fixture-user"), "record-mistake error must not echo the configured private cliPath");
  const doctor = await handlers.get("evolver.doctor")!({});
  assert.equal(doctor.ok, false);
  assert.ok(!String(doctor.error).includes("fixture-user"), "doctor error must not echo the configured private cliPath");
});

test("G3-133-AE-02: non-sensitive CLI stderr private paths are redacted from bridge errors", async (t) => {
  const home = await makeHome(t);
  const cli = path.join(home, "cli.mjs");
  await writeFile(cli, [
    "process.stderr.write('Error: ENOENT C:\\\\Users\\\\fixture-user\\\\secret\\\\pack /home/fixture-user/.agent-evolver/private\\n');",
    "process.exitCode = 1;",
  ].join("\n"), "utf8");
  const { handlers, cleanup } = makeServer({ cliPath: cli, evolverHome: home, injectTools: true, fallbackScheduler: false });
  t.after(cleanup);
  const record = await handlers.get("evolver.record-mistake")!({ summary: "fixture" });
  assert.equal(record.ok, false);
  assert.ok(!String(record.error).includes("fixture-user"), "raw CLI stderr private paths must be redacted from the bridge error");
});

test("G3-133-AE-02: cleanDetail redacts generic home paths for install/uninstall/sync exits", () => {
  const out = cleanDetail("EACCES C:\\Users\\fixture-user\\a /home/fixture-user/b /Users/fixture-user/c");
  assert.ok(!/fixture-user/i.test(out), "cleanDetail must mask generic home paths even without explicit sources");
});

test("G3-133-AE-02: autoUpgradeManagedCore failure redacts private paths in state and result", async (t) => {
  const home = await makeHome(t);
  const core = path.join(home, "core");
  const cli = path.join(core, "dist", "cli.js");
  await mkdir(path.dirname(cli), { recursive: true });
  await writeFile(cli, "// fixture core entry\n", "utf8");
  await writeFile(path.join(core, "package.json"), JSON.stringify({ version: "0.0.1" }), "utf8");
  await writeFile(path.join(core, "install-meta.json"), JSON.stringify({
    schemaVersion: 1, coreDir: core, cliEntryPath: cli, installId: "install-1", managedShims: [],
  }), "utf8");
  const states: any[] = [];
  const result = await autoUpgradeManagedCore({
    cliPath: cli, evolverHome: home,
    runSourceGit: async () => { throw new Error("fatal: unable to access 'C:\\Users\\fixture-user\\private\\repo.git/': Could not resolve host"); },
  }, (state) => { states.push(state); });
  assert.equal(result.ok, false);
  const failed = states.find((s) => s.state === "failed");
  assert.ok(failed, "the auto-upgrade must report a failed state");
  assert.ok(!/fixture-user/i.test(String(result.error)), "autoUpgrade result.error must not leak the private source path");
  assert.ok(!/fixture-user/i.test(String(failed.error)), "autoUpgrade failed state.error (console.error surface) must not leak the private path");
  assert.ok(!String(result.error).includes(os.homedir()), "autoUpgrade result.error must not leak the OS home");
});

test("G3-133-AE-02: status corrupt-config error does not echo the private data home", async (t) => {
  const home = await makeHome(t);
  const cli = path.join(home, "cli.mjs");
  await writeFile(cli, "// fixture\n", "utf8");
  await writeFile(path.join(home, "config.json"), "[]", "utf8");
  const status = await getEvolverStatus({ cliPath: cli, evolverHome: home });
  assert.ok(String(status.error ?? "").length > 0, "a corrupt config must surface an error");
  assert.ok(!String(status.error).includes(home), "the corrupt-config error must not echo the private data home path");
});

test("G3-133-AE-02: lookup missing-pack error does not echo the private pack path", async (t) => {
  const home = await makeHome(t);
  const result = await lookupMethodology("门禁", { evolverHome: home });
  assert.equal(result.ok, false);
  assert.ok(!String(result.error).includes(home), "the missing-pack error must not echo the private pack path");
});

test("G3-133-AE-02: agent tool errorResult redacts private paths from tool results", async () => {
  const tools = createEvolverTools({
    readSettings: async () => { throw new Error("ENOENT: no such file C:\\Users\\fixture-user\\private\\settings.json"); },
  });
  const context = { agent: { id: "agent-1", cwd: null }, signal: new AbortController().signal } as any;
  const result: any = await tools[0]!.execute({ summary: "fixture" }, context);
  assert.equal(result.isError, true);
  const error = String(result.structuredContent?.error ?? result.text ?? "");
  assert.ok(!/fixture-user/i.test(error), "agent tool results (session transcripts) must not leak private paths");
});
