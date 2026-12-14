/**
 * fix-r6-20261211 R1 rework (F1e) — concentrated regressions for the cross-model
 * review findings: B1 (real multi-process lease mutex + plugin/core lock protocol),
 * O6 (corrupt marks fail-closed), O7 (twin behavior is covered in the flow test),
 * S1 (failure-branch isolation verification), S2 (isolated source hardening),
 * S3 (lease + token double cleanup), S4 (provider parse-failure never pokes),
 * S5/O1 (peer disconnect isClosed + hello cleanup + list budget), S7 (multi-stage
 * trace merge + double-failure primary trace). Fake provider over real socket/pipe,
 * injected execCli, real child processes, temp dirs only — no real credentials,
 * no real agy, no writes to the real ~/.agent-evolver or the host ~/.paseo.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { resolvePaths } from "../dist/paths.js";
import { createDefaultConfig, saveConfig } from "../dist/config.js";
import {
  AccountProviderConnection, loadAccountProvider, providerDiscoveryPath,
  type ProviderAccount, type Discovery,
} from "../dist/evolve/account-provider.js";
import {
  readAccountMarks, addEligibilityMark, clearMark, clearAllMarks, acquireLease, releaseLease, pruneLeases,
  accountMarksPath, accountMarksLockPath,
} from "../dist/evolve/account-marks.js";
import { runWithAccountSelection, getFailedAccountTrace, mergeAccountTraces } from "../dist/evolve/account-run.js";
import { runWithOptionalFallback } from "../dist/evolve/runners.js";
import { createIsolatedHome } from "../dist/evolve/account-isolation.js";
import { runEvolve } from "../dist/evolve/evolver.js";
import { describeEvolutionFailure, renderEvolutionReport, type ReportRun } from "../dist/evolve/report-content.js";
import { appendJsonl } from "../dist/utils/fs.js";
import { formatDateInTimezone } from "../dist/utils/time.js";
import type { EvolutionProposal, PackManifest, RedactedIncident } from "../src/types.js";

const uuid = () => crypto.randomUUID();
const TOKEN = "a".repeat(64);
const spec = { adapter: "antigravity-cli" as const, model: "default", timeoutSeconds: 5 };
const ELIGIBILITY_STDERR = "error: Eligibility check failed: location";
const QUOTA_STDERR = "You have exhausted your quota on this model";
const DIST_ROOT = path.resolve(import.meta.dirname, "../dist");
const PLUGIN_MARKS_FILE = path.resolve(import.meta.dirname, "../paseo-plugin/server/account-marks.ts");

function tmpPaths(t: TestContext) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r1fix-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const home = path.join(base, "home");
  fs.mkdirSync(home, { recursive: true });
  const paths = resolvePaths({ homeDir: home, evolverHome: path.join(base, "data") });
  fs.mkdirSync(paths.privateDir, { recursive: true });
  return { base, home, paths };
}

function account(over: Partial<ProviderAccount> & { id: string; email: string }): ProviderAccount {
  return {
    priority: 0, isCurrent: false,
    status: { disabled: false, banned: false, validationBlocked: false, forbidden: false },
    quota: { lastUpdated: new Date().toISOString(), groups: [{ name: "Gemini", windows: [
      { window: "5h", remainingFraction: 0.9, resetTime: "" },
      { window: "weekly", remainingFraction: 0.8, resetTime: "" },
    ] }] },
    ...over,
  };
}
const weekly = (fraction: number, lastUpdated = new Date().toISOString()) => ({ lastUpdated, groups: [{ name: "Gemini", windows: [
  { window: "weekly", remainingFraction: fraction, resetTime: "" },
] }] });

interface R1Provider {
  connections: () => number;
  requests: () => string[];
  close: () => void;
}

/** Fake provider with counters + optional delayed list/refresh and peer destroy. */
function startR1Provider(t: TestContext, discoveryHome: string, opts: {
  accounts?: ProviderAccount[]; delayListMs?: number; delayRefreshMs?: number; destroyOnRefresh?: boolean;
} = {}): R1Provider {
  const isWin = process.platform === "win32";
  const rand = crypto.randomBytes(4).toString("hex");
  const address = isWin ? `\\\\.\\pipe\\r1fix-${process.pid}-${rand}` : path.join(os.tmpdir(), `r1fix-${process.pid}-${rand}.sock`);
  const accounts = opts.accounts ?? [];
  const credentials = new Map(accounts.map((a) => [a.id, {
    token: { access_token: "FAKE_ACCESS_" + a.id, token_type: "Bearer", refresh_token: "FAKE_REFRESH_" + a.id, expiry: "2026-12-12T04:00:00.000000Z", expires_in: 3599 },
    auth_method: "consumer", id_token_email: a.email,
  }]));
  let connectionCount = 0;
  const requestLog: string[] = [];
  const server = net.createServer((socket) => {
    connectionCount++;
    let authed = false; let buf = "";
    socket.setEncoding("utf8");
    const reply = (obj: unknown) => { try { socket.write(JSON.stringify(obj) + "\n"); } catch { /* client gone */ } };
    socket.on("data", (chunk: string) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim(); buf = buf.slice(idx + 1);
        if (!line) continue;
        let msg: any; try { msg = JSON.parse(line); } catch { reply({ error: { code: "INVALID_REQUEST", message: "bad frame" } }); continue; }
        requestLog.push(msg.op);
        if (!authed) {
          if (msg.op === "hello" && msg.token === TOKEN && msg.contractVersion === 1) { authed = true; reply({ ok: true, contractVersion: 1 }); }
          else { reply({ error: { code: "UNAUTHORIZED", message: "auth" } }); socket.end(); }
          continue;
        }
        if (msg.op === "listAccounts") {
          const body = { currentAccountId: accounts.find((a) => a.isCurrent)?.id ?? null, accounts };
          if (opts.delayListMs) setTimeout(() => reply(body), opts.delayListMs);
          else reply(body);
        } else if (msg.op === "refreshQuota") {
          if (opts.destroyOnRefresh) { socket.destroy(); continue; }
          const body = { currentAccountId: accounts.find((a) => a.isCurrent)?.id ?? null, accounts: accounts.filter((a) => (msg.ids ?? []).includes(a.id)).map((a) => ({ ...a, quota: a.quota ? { ...a.quota, stale: true } : null })) };
          if (opts.delayRefreshMs) setTimeout(() => reply(body), opts.delayRefreshMs);
          else reply(body);
        } else if (msg.op === "issueAgyCredential") {
          const acc = accounts.find((a) => a.id === msg.id);
          if (!acc || !credentials.has(msg.id)) { reply({ error: { code: "NOT_FOUND", message: "unavailable" } }); continue; }
          reply({ id: acc.id, email: acc.email, agyTokenFile: credentials.get(msg.id) });
        } else {
          reply({ error: { code: "INVALID_REQUEST", message: "unknown op" } });
        }
      }
    });
    socket.on("error", () => {});
  });
  server.listen(address);
  const discoveryDir = path.join(discoveryHome, ".paseo", "plugin-data", "antigravity-accounts");
  fs.mkdirSync(discoveryDir, { recursive: true });
  const discoveryPath = path.join(discoveryDir, "account-provider.json");
  const discovery: Discovery = { contractVersion: 1, transport: isWin ? "pipe" : "unix", address, token: TOKEN, pid: process.pid, startedAt: new Date().toISOString() };
  fs.writeFileSync(discoveryPath, JSON.stringify(discovery));
  const close = () => { try { server.close(); } catch {} try { fs.rmSync(discoveryPath, { force: true }); } catch {} };
  t.after(close);
  return { connections: () => connectionCount, requests: () => requestLog, close };
}

function providerEnv(paths: ReturnType<typeof resolvePaths>) {
  return { ...process.env, PASEO_HOME: path.join(paths.homeDir, ".paseo") };
}

function writeCliLog(cwd: string, email: string) {
  const logDir = path.join(cwd, ".gemini", "antigravity-cli", "log");
  fs.mkdirSync(logDir, { recursive: true });
  fs.writeFileSync(path.join(logDir, "cli-x.log"), `applyAuthResult: email=${email}, authMethod=consumer\n`);
}

/** execCli double: writes the REAL isolation log for the selected account, then fails per scenario. */
function mockExecCli(scenario: { output?: string; failEmails?: Map<string, string>; used?: string[]; noLog?: boolean; logEmail?: string }) {
  return (_cmd: string, _args: string[], execOpts: any) => {
    const cwd = execOpts.cwd as string;
    const token = JSON.parse(fs.readFileSync(path.join(cwd, ".gemini", "antigravity-cli", "antigravity-oauth-token"), "utf8"));
    const email = token.id_token_email as string;
    scenario.used?.push(email);
    if (!scenario.noLog) writeCliLog(cwd, scenario.logEmail ?? email);
    const fail = scenario.failEmails?.get(email);
    if (fail) throw Object.assign(new Error("exit 1"), { status: 1, stderr: fail });
    return scenario.output ?? "evolution-output";
  };
}

async function waitForFile(file: string, timeoutMs = 20000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!fs.existsSync(file)) {
    if (Date.now() > deadline) assert.fail("timeout waiting for " + file);
    await delay(10);
  }
}

async function waitFor(cond: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) assert.fail("timeout waiting for condition");
    await delay(10);
  }
}

// ===========================================================================
// B1: real multi-process barrier race + the single shared core marks lock.
// ===========================================================================

/**
 * Worker run in a REAL child process. Operations:
 *  acquire / release / mark — barrier-synchronized marks RMW against the core dist;
 *  hold-core               — hold the dedicated marks lock via the core protocol for
 *                            holdMs, proving the CLI clear (which the plugin delegates
 *                            to) blocks on the same lock.
 */
const WORKER_SRC = `
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const [distRoot, pluginMarksFile, homeDir, evolverHome, accountId, barrierDir, workerId, operation, holdMsArg] = process.argv.slice(2);
const { resolvePaths } = await import(pathToFileURL(path.join(distRoot, "paths.js")).href);
const marks = await import(pathToFileURL(path.join(distRoot, "evolve", "account-marks.js")).href);
const paths = resolvePaths({ homeDir, evolverHome });
const sleeper = new Int32Array(new SharedArrayBuffer(4));
const waitFile = (file, timeoutMs) => {
  const deadline = Date.now() + timeoutMs;
  while (!fs.existsSync(file)) {
    if (Date.now() > deadline) { console.error("barrier timeout: " + file); process.exit(3); }
    Atomics.wait(sleeper, 0, 0, 5);
  }
};
if (operation === "hold-core") {
  const lockPath = path.join(paths.privateDir, "agy-account-marks.lock");
  const holdMs = Number(holdMsArg || 400);
  const { withFileLockSync } = await import(pathToFileURL(path.join(distRoot, "utils", "lock.js")).href);
  withFileLockSync(lockPath, () => {
    fs.writeFileSync(path.join(barrierDir, "held-" + workerId), String(process.pid));
    Atomics.wait(sleeper, 0, 0, holdMs);
  }, { timeoutMs: 10000 });
  fs.writeFileSync(path.join(barrierDir, "released-" + workerId), "1");
  process.exit(0);
}
fs.writeFileSync(path.join(barrierDir, "ready-" + workerId), String(process.pid));
waitFile(path.join(barrierDir, "go"), 20000);
let result;
if (operation === "acquire") {
  result = { ok: marks.acquireLease(paths, accountId), pid: process.pid };
} else if (operation === "release") {
  marks.releaseLease(paths, accountId);
  result = { ok: true, pid: process.pid };
} else if (operation === "mark") {
  marks.addEligibilityMark(paths, { accountId, email: "race@b.com", reason: "eligibility", detail: "race", markedAt: new Date().toISOString(), runId: "race" });
  result = { ok: true, pid: process.pid };
}
fs.writeFileSync(path.join(barrierDir, "result-" + workerId), JSON.stringify(result));
waitFile(path.join(barrierDir, "finish"), 20000);
if (operation === "acquire") marks.releaseLease(paths, accountId);
`;

interface Worker {
  child: ChildProcess;
  exit: Promise<number>;
  stderr: () => string;
}

function spawnWorker(t: TestContext, base: string, paths: ReturnType<typeof resolvePaths>, accountId: string, barrierDir: string, workerId: string, operation: string, holdMs?: number): Worker {
  const workerFile = path.join(base, "r1fix-worker.mjs");
  if (!fs.existsSync(workerFile)) fs.writeFileSync(workerFile, WORKER_SRC);
  fs.mkdirSync(barrierDir, { recursive: true });
  const child = spawn(process.execPath, [
    workerFile, DIST_ROOT, PLUGIN_MARKS_FILE, paths.homeDir, paths.evolverHome, accountId, barrierDir, workerId, operation, String(holdMs ?? 400),
  ], { stdio: ["ignore", "pipe", "pipe"] });
  let err = "";
  child.stderr!.on("data", (chunk) => { err += String(chunk); });
  const exit = new Promise<number>((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? -1));
  });
  t.after(() => { try { child.kill(); } catch { /* already gone */ } });
  return { child, exit, stderr: () => err };
}

const CLI_ENTRY = path.resolve(import.meta.dirname, "../dist/cli.js");

/**
 * Run the authoritative `account-marks` CLI subcommand in a real child process —
 * the same path the plugin wrapper now delegates to (the in-process plugin lock /
 * probe twin was removed). PASEO_HOME is isolated so the probe never touches the
 * host ~/.paseo; with no discovery file it degrades to global-login.
 */
function runCliMarks(paths: ReturnType<typeof resolvePaths>, ...args: string[]): Promise<{ ok: boolean; marks: any[]; provider: any; error: string | null; status: number | null }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI_ENTRY, "account-marks", ...args, "--json", "--evolver-home", paths.evolverHome], {
      env: { ...process.env, PASEO_HOME: path.join(paths.homeDir, ".paseo") },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout!.on("data", (d) => { out += String(d); });
    child.on("error", () => resolve({ ok: false, marks: [], provider: null, error: "spawn failed", status: null }));
    child.on("close", (code) => {
      let parsed: any;
      try { parsed = JSON.parse(out); } catch { parsed = { ok: false, marks: [], provider: null, error: "unparseable" }; }
      resolve({ ...parsed, status: code });
    });
  });
}

const fullMark = (accountId: string, email: string) => ({
  accountId, email, reason: "eligibility" as const, detail: "Eligibility check failed",
  markedAt: new Date().toISOString(), runId: "r1fix",
});

test("R1 B1: two REAL processes race acquireLease on the same account through a file barrier — exactly one wins", async (t) => {
  const { base, paths } = tmpPaths(t);
  const accountId = uuid();
  const barrierDir = path.join(base, "barrier-race");
  const w1 = spawnWorker(t, base, paths, accountId, barrierDir, "w1", "acquire");
  const w2 = spawnWorker(t, base, paths, accountId, barrierDir, "w2", "acquire");
  await waitForFile(path.join(barrierDir, "ready-w1"));
  await waitForFile(path.join(barrierDir, "ready-w2"));
  // Synchronous file barrier: both processes poll for the go file and rush in.
  fs.writeFileSync(path.join(barrierDir, "go"), "1");
  await waitForFile(path.join(barrierDir, "result-w1"));
  await waitForFile(path.join(barrierDir, "result-w2"));
  const r1 = JSON.parse(fs.readFileSync(path.join(barrierDir, "result-w1"), "utf8"));
  const r2 = JSON.parse(fs.readFileSync(path.join(barrierDir, "result-w2"), "utf8"));
  assert.equal([r1.ok, r2.ok].filter(Boolean).length, 1, "exactly one process may acquire the lease: " + JSON.stringify([r1, r2]));
  const winner = r1.ok ? r1 : r2;
  const file = readAccountMarks(paths);
  const leases = file.leases.filter((l) => l.accountId === accountId);
  assert.equal(leases.length, 1, "the file must keep exactly one lease for the account");
  assert.equal(leases[0]!.pid, winner.pid, "the surviving lease belongs to the winner");
  fs.writeFileSync(path.join(barrierDir, "finish"), "1");
  assert.equal(await w1.exit, 0, w1.stderr());
  assert.equal(await w2.exit, 0, w2.stderr());
  assert.equal(readAccountMarks(paths).leases.filter((l) => l.accountId === accountId).length, 0, "winner released after the barrier");
});

test("R1 B1: CLI clear-all racing core acquireLease never loses the concurrent lease (5 rounds)", async (t) => {
  const { base, paths } = tmpPaths(t);
  for (let round = 0; round < 5; round++) {
    const markId = uuid(), leaseId = uuid();
    fs.writeFileSync(accountMarksPath(paths), JSON.stringify({ marks: [fullMark(markId, "clearme@b.com")], leases: [] }));
    const barrierDir = path.join(base, `barrier-clear-${round}`);
    const worker = spawnWorker(t, base, paths, leaseId, barrierDir, "w", "acquire");
    await waitForFile(path.join(barrierDir, "ready-w"));
    // The plugin now delegates to this CLI subcommand, which clears under the SAME
    // core lock the worker uses — so a concurrent acquireLease is never lost.
    const clearing = runCliMarks(paths, "clear-all");
    fs.writeFileSync(path.join(barrierDir, "go"), "1");
    const cleared = await clearing;
    await waitForFile(path.join(barrierDir, "result-w"));
    const acquired = JSON.parse(fs.readFileSync(path.join(barrierDir, "result-w"), "utf8"));
    assert.equal(cleared.ok, true, "round " + round + ": clear-all must succeed");
    assert.equal(acquired.ok, true, "round " + round + ": the fresh account must be acquirable");
    const file = readAccountMarks(paths);
    assert.deepEqual(file.marks, [], "round " + round + ": marks cleared");
    assert.ok(file.leases.some((l) => l.accountId === leaseId && l.pid === acquired.pid),
      "round " + round + ": the concurrently acquired lease must NOT be lost by clear-all");
    fs.writeFileSync(path.join(barrierDir, "finish"), "1");
    assert.equal(await worker.exit, 0, worker.stderr());
  }
});

test("R1 B1: CLI clear racing core releaseLease never revives the cleared mark (5 rounds)", async (t) => {
  const { base, paths } = tmpPaths(t);
  for (let round = 0; round < 5; round++) {
    const markId = uuid(), leaseId = uuid();
    const barrierDir = path.join(base, `barrier-revive-${round}`);
    const worker = spawnWorker(t, base, paths, leaseId, barrierDir, "w", "release");
    await waitForFile(path.join(barrierDir, "ready-w"));
    const childPid = Number(fs.readFileSync(path.join(barrierDir, "ready-w"), "utf8"));
    fs.writeFileSync(accountMarksPath(paths), JSON.stringify({
      marks: [fullMark(markId, "revive@b.com")],
      leases: [{ accountId: leaseId, pid: childPid, startedAt: new Date().toISOString() }],
    }));
    const clearing = runCliMarks(paths, "clear", "--account-id", markId);
    fs.writeFileSync(path.join(barrierDir, "go"), "1");
    const cleared = await clearing;
    await waitForFile(path.join(barrierDir, "result-w"));
    assert.equal(cleared.ok, true, "round " + round + ": clear must succeed");
    const file = readAccountMarks(paths);
    assert.ok(!file.marks.some((m) => m.accountId === markId), "round " + round + ": the cleared mark must NOT revive");
    assert.ok(!file.leases.some((l) => l.accountId === leaseId), "round " + round + ": the released lease must stay released");
    fs.writeFileSync(path.join(barrierDir, "finish"), "1");
    assert.equal(await worker.exit, 0, worker.stderr());
  }
});

test("R1 B1: the CLI clear shares the core marks lock — a held core lock blocks it until release", async (t) => {
  const { base, paths } = tmpPaths(t);
  const lockPath = accountMarksLockPath(paths);
  fs.writeFileSync(accountMarksPath(paths), JSON.stringify({ marks: [fullMark(uuid(), "lock@b.com")], leases: [] }));
  // There is now a SINGLE lock protocol (the core's). The plugin delegates to the CLI,
  // which locks the identical file: a held core lock must block the CLI clear.
  const dir = path.join(base, "barrier-hold-core");
  const holder = spawnWorker(t, base, paths, uuid(), dir, "h", "hold-core", 2000);
  await waitForFile(path.join(dir, "held-h"));
  const clearing = runCliMarks(paths, "clear-all");
  await delay(800); // the CLI has started and must be blocked on the held lock
  assert.equal(readAccountMarks(paths).marks.length, 1, "the CLI clear must block while the core holds the lock");
  await waitForFile(path.join(dir, "released-h"));
  const cleared = await clearing;
  assert.equal(cleared.ok, true);
  assert.deepEqual(cleared.marks, []);
  assert.equal(await holder.exit, 0, holder.stderr());
  assert.equal(fs.existsSync(lockPath), false, "the lock is released after the CLI clear");
  assert.deepEqual(readAccountMarks(paths).marks, []);
});

// ===========================================================================
// O6: corrupt marks file fails CLOSED on both sides, bytes preserved.
// ===========================================================================

test("R1 O6: every core marks RMW refuses a corrupt file and preserves its bytes", (t) => {
  const { paths } = tmpPaths(t);
  const file = accountMarksPath(paths);
  const corrupt = "{corrupt permanent marks — do not overwrite";
  fs.writeFileSync(file, corrupt);
  const id = uuid();
  assert.throws(() => readAccountMarks(paths), /fail-closed/);
  assert.throws(() => acquireLease(paths, id), /fail-closed/);
  assert.throws(() => releaseLease(paths, id), /fail-closed/);
  assert.throws(() => pruneLeases(paths), /fail-closed/);
  assert.throws(() => addEligibilityMark(paths, fullMark(id, "x@b.com")), /fail-closed/);
  assert.throws(() => clearMark(paths, id), /fail-closed/);
  assert.throws(() => clearAllMarks(paths), /fail-closed/);
  assert.equal(fs.readFileSync(file, "utf8"), corrupt, "core must never overwrite the corrupt file");
});

test("R1 O6: CLI list/clear/clear-all fail closed on a corrupt file with fixed wording, bytes preserved", async (t) => {
  const { paths } = tmpPaths(t);
  const file = accountMarksPath(paths);
  const corrupt = "{corrupt permanent marks — do not overwrite";
  fs.writeFileSync(file, corrupt);
  const id = uuid();
  for (const args of [["list"], ["clear", "--account-id", id], ["clear-all"]]) {
    const result = await runCliMarks(paths, ...args);
    assert.equal(result.ok, false, args[0] + " must fail closed");
    assert.deepEqual(result.marks, []);
    assert.equal(result.provider, null);
    const expected = args[0] === "list" ? "无法读取账号标记，请检查数据目录是否可访问。" : "无法更新账号标记，请检查数据目录是否可写。";
    assert.equal(result.error, expected);
    assert.ok(!result.error.includes(paths.privateDir), "error must not echo private paths");
    assert.equal(fs.readFileSync(file, "utf8"), corrupt, "the CLI must never overwrite the corrupt file");
  }
});

// ===========================================================================
// S1: the failure branch verifies isolation before marking / switching.
// ===========================================================================

test("R1 S1: eligibility failure with a FOREIGN account in cli.log — isolation failure, selected account NOT marked", async (t) => {
  const { paths } = tmpPaths(t);
  const id = uuid();
  startR1Provider(t, paths.homeDir, { accounts: [account({ id, email: "selected@b.com" })] });
  let error: unknown;
  try {
    await runWithAccountSelection(spec, "prompt", {
      paths, env: providerEnv(paths),
      execCli: mockExecCli({ logEmail: "wrong@example.com", failEmails: new Map([["selected@b.com", ELIGIBILITY_STDERR]]) }),
    });
    assert.fail("expected isolation failure");
  } catch (e) { error = e; }
  assert.match((error as Error).message, /隔离校验失败/);
  assert.match((error as Error).message, /wrong@example\.com/);
  assert.deepEqual(readAccountMarks(paths).marks, [], "the innocent selected account must NOT be permanently marked");
  assert.deepEqual(getFailedAccountTrace(error)?.switches ?? [], [], "no switch may happen on an isolation failure");
  assert.deepEqual(readAccountMarks(paths).leases, [], "lease released");
});

test("R1 S1: eligibility failure WITHOUT any cli.log — unconfirmable, isolation failure, no mark, no switch", async (t) => {
  const { paths } = tmpPaths(t);
  const id = uuid();
  startR1Provider(t, paths.homeDir, { accounts: [account({ id, email: "selected@b.com" })] });
  let error: unknown;
  try {
    await runWithAccountSelection(spec, "prompt", {
      paths, env: providerEnv(paths),
      execCli: mockExecCli({ noLog: true, failEmails: new Map([["selected@b.com", ELIGIBILITY_STDERR]]) }),
    });
    assert.fail("expected isolation failure");
  } catch (e) { error = e; }
  assert.match((error as Error).message, /隔离校验失败/);
  assert.deepEqual(readAccountMarks(paths).marks, [], "unconfirmable eligibility must NOT mark the selected account");
  assert.deepEqual(getFailedAccountTrace(error)?.switches ?? [], []);
});

test("R1 S1: quota failure without cli.log is also unconfirmable — no switch; auth without log keeps its skip behavior", async (t) => {
  const { paths } = tmpPaths(t);
  const q = uuid(), a = uuid();
  startR1Provider(t, paths.homeDir, { accounts: [
    account({ id: q, email: "quota@b.com", quota: weekly(0.9) }),
    account({ id: a, email: "auth@b.com", quota: weekly(0.8) }),
  ] });
  // Quota without proof => isolation failure (never switch on an unconfirmable quota).
  await assert.rejects(
    runWithAccountSelection(spec, "prompt", {
      paths, env: providerEnv(paths),
      execCli: mockExecCli({ noLog: true, failEmails: new Map([["quota@b.com", QUOTA_STDERR]]) }),
    }),
    /隔离校验失败/,
  );
  assert.deepEqual(readAccountMarks(paths).marks, []);
  // Auth without proof keeps the existing skip+switch behavior (no permanent mark).
  // The quota account here DOES write its log (confirmed quota => switch); the
  // auth account writes none (unconfirmable auth keeps its skip behavior).
  const used: string[] = [];
  let error: unknown;
  try {
    await runWithAccountSelection(spec, "prompt", {
      paths, env: providerEnv(paths),
      execCli: (_cmd: string, _args: string[], execOpts: any) => {
        const token = JSON.parse(fs.readFileSync(path.join(execOpts.cwd, ".gemini", "antigravity-cli", "antigravity-oauth-token"), "utf8"));
        const email = token.id_token_email as string;
        used.push(email);
        if (email === "quota@b.com") {
          writeCliLog(execOpts.cwd, email);
          throw Object.assign(new Error("exit 1"), { status: 1, stderr: QUOTA_STDERR });
        }
        throw Object.assign(new Error("exit 1"), { status: 1, stderr: "You are not logged into Antigravity" });
      },
    });
    assert.fail("expected all accounts to fail");
  } catch (e) { error = e; }
  assert.deepEqual(used, ["quota@b.com", "auth@b.com"]);
  assert.deepEqual(getFailedAccountTrace(error)?.switches.map((s) => s.reason), ["quota", "auth"],
    "confirmed quota switches; unconfirmable auth keeps its skip+switch behavior");
  assert.deepEqual(readAccountMarks(paths).marks, [], "neither quota nor auth is permanently marked");
});

// ===========================================================================
// S2: isolated source directory hardening.
// ===========================================================================

function seedSensitiveHome(home: string) {
  fs.mkdirSync(path.join(home, ".paseo", "plugin-data", "antigravity-accounts"), { recursive: true });
  fs.writeFileSync(path.join(home, ".paseo", "plugin-data", "antigravity-accounts", "account-provider.json"),
    JSON.stringify({ token: "FAKE_DISCOVERY_TOKEN", address: "x", pid: 1 }));
  fs.mkdirSync(path.join(home, ".ssh"), { recursive: true });
  fs.writeFileSync(path.join(home, ".ssh", "id_rsa"), "FAKE_PRIVATE_KEY_MATERIAL");
  fs.mkdirSync(path.join(home, ".gemini", "antigravity-cli"), { recursive: true });
  fs.writeFileSync(path.join(home, ".gemini", "antigravity-cli", "settings.json"), "default-settings");
}

const cred = (email: string) => ({ id: uuid(), email, agyTokenFile: { token: { access_token: "FAKE" }, id_token_email: email } });

test("R1 S2: ANTIGRAVITY_CONFIG_REL_DIR '.' or 'sub/..' is rejected — home secrets never copied", (t) => {
  const { paths } = tmpPaths(t);
  seedSensitiveHome(paths.homeDir);
  for (const rel of [".", "sub/.."]) {
    const isolated = createIsolatedHome(paths, cred("s2@b.com"), { ...process.env, ANTIGRAVITY_CONFIG_REL_DIR: rel });
    try {
      const dst = path.join(isolated.home, ".gemini");
      assert.equal(fs.existsSync(path.join(dst, ".paseo")), false, rel + ": discovery token dir must not be copied");
      assert.equal(fs.existsSync(path.join(dst, ".ssh")), false, rel + ": ssh keys must not be copied");
      assert.equal(fs.existsSync(path.join(dst, ".agent-evolver")), false);
      assert.equal(fs.readFileSync(path.join(dst, "antigravity-cli", "settings.json"), "utf8"), "default-settings",
        rel + ": falls back to the real .gemini recipe");
      assert.ok(fs.existsSync(path.join(dst, "antigravity-cli", "antigravity-oauth-token")), "token still written");
      assert.equal(isolated.env.ANTIGRAVITY_CONFIG_REL_DIR, undefined);
    } finally { isolated.cleanup(); }
  }
});

test("R1 S2: a symlinked .gemini root skips the copy entirely — link target secrets never copied", (t) => {
  const { base, paths } = tmpPaths(t);
  const outside = path.join(base, "outside-target");
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, "secret.json"), "outside-secret");
  fs.writeFileSync(path.join(outside, "antigravity-oauth-token"), "stolen-global-token");
  fs.symlinkSync(outside, path.join(paths.homeDir, ".gemini"), process.platform === "win32" ? "junction" : "dir");
  const isolated = createIsolatedHome(paths, cred("link@b.com"), { ...process.env });
  try {
    const dst = path.join(isolated.home, ".gemini");
    assert.equal(fs.existsSync(path.join(dst, "secret.json")), false, "symlink root must not be followed");
    assert.ok(fs.existsSync(path.join(dst, "antigravity-cli", "antigravity-oauth-token")), "clean token-only home");
    assert.equal(fs.readFileSync(path.join(dst, "antigravity-cli", "antigravity-oauth-token"), "utf8").includes("stolen-global-token"), false);
  } finally { isolated.cleanup(); }
});

test("R1 S2: a symlinked custom source falls back to .gemini; a non-directory source is rejected", (t) => {
  const { base, paths } = tmpPaths(t);
  seedSensitiveHome(paths.homeDir);
  const outside = path.join(base, "outside-custom");
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, "secret.json"), "outside-secret");
  fs.symlinkSync(outside, path.join(paths.homeDir, ".link-gemini"), process.platform === "win32" ? "junction" : "dir");
  const isolated = createIsolatedHome(paths, cred("custom@b.com"), { ...process.env, ANTIGRAVITY_CONFIG_REL_DIR: ".link-gemini" });
  try {
    const dst = path.join(isolated.home, ".gemini");
    assert.equal(fs.existsSync(path.join(dst, "secret.json")), false);
    assert.equal(fs.readFileSync(path.join(dst, "antigravity-cli", "settings.json"), "utf8"), "default-settings");
  } finally { isolated.cleanup(); }
  // A regular FILE posed as the config dir is not a directory recipe.
  fs.writeFileSync(path.join(paths.homeDir, ".file-gemini"), "not a dir");
  const isolated2 = createIsolatedHome(paths, cred("file@b.com"), { ...process.env, ANTIGRAVITY_CONFIG_REL_DIR: ".file-gemini" });
  try {
    assert.equal(fs.existsSync(path.join(isolated2.home, ".gemini", "not a dir")), false);
    assert.ok(fs.existsSync(path.join(isolated2.home, ".gemini", "antigravity-cli", "antigravity-oauth-token")));
  } finally { isolated2.cleanup(); }
});

// ===========================================================================
// S3: exception paths release the lease AND remove the token home.
// ===========================================================================

function homeDirs(paths: ReturnType<typeof resolvePaths>): string[] {
  const root = path.join(paths.privateDir, "runner-work");
  try { return fs.readdirSync(root).filter((n) => n.startsWith("home-")); } catch { return []; }
}

test("R1 S3: createIsolatedHome failure releases the lease and leaves no temp home", async (t) => {
  const { paths } = tmpPaths(t);
  // .gemini/antigravity-cli exists as a FILE in the recipe source => the copied
  // entry blocks mkdirSync(tokenDir) inside createIsolatedHome.
  fs.mkdirSync(path.join(paths.homeDir, ".gemini"), { recursive: true });
  fs.writeFileSync(path.join(paths.homeDir, ".gemini", "antigravity-cli"), "i am a file, not a dir");
  const id = uuid();
  startR1Provider(t, paths.homeDir, { accounts: [account({ id, email: "s3@b.com" })] });
  await assert.rejects(
    runWithAccountSelection(spec, "prompt", {
      paths, env: providerEnv(paths),
      execCli: () => { throw new Error("the runner must never be invoked"); },
    }),
  );
  assert.deepEqual(readAccountMarks(paths).leases, [], "the lease must be released even when creation fails");
  assert.deepEqual(homeDirs(paths), [], "no half-built isolated home may linger");
});

test("R1 S3: releaseLease failure still cleans the isolated home and its token", async (t) => {
  const { paths } = tmpPaths(t);
  const id = uuid();
  startR1Provider(t, paths.homeDir, { accounts: [account({ id, email: "s3b@b.com" })] });
  const execCli = (_cmd: string, _args: string[], execOpts: any) => {
    writeCliLog(execOpts.cwd, "s3b@b.com");
    // Sabotage the marks file mid-run: releaseLease in finally will fail closed.
    fs.rmSync(accountMarksPath(paths), { force: true });
    fs.mkdirSync(accountMarksPath(paths), { recursive: true });
    return "output";
  };
  await assert.rejects(
    runWithAccountSelection(spec, "prompt", { paths, env: providerEnv(paths), execCli }),
    /fail-closed/,
  );
  assert.deepEqual(homeDirs(paths), [], "cleanup must run even when releaseLease throws (no live token residue)");
});

// ===========================================================================
// S4: provider-mode parse failure with quota wording never pokes / retries.
// ===========================================================================

test("R1 S4: provider output 'quota exceeded' + parse failure — zero poke, zero sleep, one attempt, fallback keeps the trace", async (t) => {
  const { paths } = tmpPaths(t);
  const id = uuid();
  const provider = startR1Provider(t, paths.homeDir, { accounts: [account({ id, email: "parse@b.com" })] });
  let pokes = 0, sleeps = 0, calls = 0;
  const result = await runWithOptionalFallback(
    { primary: spec, fallback: { adapter: "mock", model: "m", timeoutSeconds: 5 } },
    "prompt",
    {
      paths, env: providerEnv(paths),
      parseAndValidate: (raw) => JSON.parse(raw),
      mockHandler: () => JSON.stringify({ fallback: true }),
      quotaRetryDelayMs: 50,
      pokeQuotaCheck: async () => { pokes++; return true; },
      sleep: async () => { sleeps++; },
      execCli: (cmd: string, args: string[], execOpts: any) => {
        calls++;
        return mockExecCli({ output: "Sorry — quota exceeded for this model. This is not JSON." })(cmd, args, execOpts);
      },
    },
  );
  assert.equal(result.output, JSON.stringify({ fallback: true }));
  assert.equal(result.usedFallback, true);
  assert.equal(pokes, 0, "provider mode must never poke the account plugin on a parse failure");
  assert.equal(sleeps, 0, "provider mode must never wait for a second round");
  assert.equal(calls, 1, "exactly one primary attempt — no 3+3 doubling");
  assert.equal(provider.connections(), 1);
  assert.equal(result.accountTrace?.source, "provider");
  assert.equal(result.accountTrace?.usedEmail, "parse@b.com", "fallback keeps the provider attribution");
});

// ===========================================================================
// S5 + O1: peer disconnect, hello cleanup, list budget.
// ===========================================================================

test("R1 S5: peer destroys the socket on refreshQuota — isClosed true, orchestration reconnects and completes", async (t) => {
  const { paths } = tmpPaths(t);
  const id = uuid();
  const stale = new Date(Date.now() - 10 * 60_000).toISOString();
  startR1Provider(t, paths.homeDir, {
    accounts: [account({ id, email: "drop@b.com", quota: weekly(0.8, stale) })],
    destroyOnRefresh: true,
  });
  // Connection-level: the peer-initiated close marks the connection closed.
  const loaded = await loadAccountProvider({ env: providerEnv(paths) });
  assert.equal(loaded.mode, "provider");
  if (loaded.mode !== "provider") return;
  await assert.rejects(loaded.connection.refreshQuota([id]), /connection closed/);
  assert.equal(loaded.connection.isClosed, true, "peer destroy must surface as isClosed (not a client timeout)");
  loaded.connection.close();
  // Orchestration-level: reconnect before issuing credentials, run succeeds.
  const result = await runWithAccountSelection(spec, "prompt", {
    paths, env: providerEnv(paths), execCli: mockExecCli({ output: "recovered-output" }),
  });
  assert.equal(result.output, "recovered-output");
  assert.equal(result.trace.quotaSource, "cached");
  assert.equal(result.trace.usedEmail, "drop@b.com");
});

test("R1 S5: hello answered {ok:false} — the client closes the connection (server observes the close)", async (t) => {
  const { base, paths } = tmpPaths(t);
  const isWin = process.platform === "win32";
  const rand = crypto.randomBytes(4).toString("hex");
  const address = isWin ? `\\\\.\\pipe\\r1fix-hello-${process.pid}-${rand}` : path.join(base, `hello-${rand}.sock`);
  let closes = 0;
  const server = net.createServer((socket) => {
    socket.setEncoding("utf8");
    socket.on("data", () => { try { socket.write(JSON.stringify({ ok: false }) + "\n"); } catch { /* gone */ } });
    socket.on("close", () => { closes++; });
    socket.on("error", () => {});
  });
  await new Promise<void>((resolve) => server.listen(address, resolve));
  t.after(() => { try { server.close(); } catch { /* already closed */ } });
  const discovery: Discovery = {
    contractVersion: 1, transport: isWin ? "pipe" : "unix", address, token: TOKEN,
    pid: process.pid, startedAt: new Date().toISOString(),
  };
  await assert.rejects(
    AccountProviderConnection.connect(discovery, { timeoutMs: 3000 }),
    (e: any) => e.code === "HELLO_FAILED",
  );
  await waitFor(() => closes >= 1);
  assert.ok(closes >= 1, "a failed handshake must not leak the server-side connection");
});

test("R1 O1: listAccounts budget covers the server 15s default even with a tiny request timeout", async (t) => {
  const { paths } = tmpPaths(t);
  const id = uuid();
  const provider = startR1Provider(t, paths.homeDir, {
    accounts: [account({ id, email: "slowlist@b.com" })],
    delayListMs: 250,
  });
  // providerTimeoutMs 50 would starve a 250ms list reply under the old generic
  // budget; the dedicated max(timeout, 15s) list budget must let it through.
  const result = await runWithAccountSelection(spec, "prompt", {
    paths, env: providerEnv(paths), providerTimeoutMs: 50,
    execCli: mockExecCli({ output: "list-budget-output" }),
  });
  assert.equal(result.output, "list-budget-output");
  assert.equal(result.trace.usedEmail, "slowlist@b.com");
  assert.equal(provider.connections(), 1, "no timeout, no reconnect");
});

// ===========================================================================
// S7: multi-stage trace merge + double-failure primary trace.
// ===========================================================================

test("R1 S7: mergeAccountTraces pure matrix — switches accumulate, successful stage owns attribution", () => {
  const sw = (email: string, reason: string) => ({ email, reason });
  const okA = { source: "provider" as const, usedEmail: "a@b.com", switches: [sw("x@b.com", "quota")], quotaSource: "live" as const };
  const okB = { source: "provider" as const, usedEmail: "b@b.com", switches: [sw("a@b.com", "eligibility")], quotaSource: "cached" as const };
  const failP = { source: "provider" as const, switches: [sw("p1@b.com", "eligibility"), sw("p2@b.com", "quota")], quotaSource: "live" as const };
  const degraded = { source: "global-login" as const, degradeReason: "pid-dead" as const, switches: [], quotaSource: "none" as const };
  assert.deepEqual(mergeAccountTraces(undefined, undefined), undefined);
  assert.deepEqual(mergeAccountTraces(undefined, okA), okA);
  assert.deepEqual(mergeAccountTraces(okA, undefined), okA);
  assert.deepEqual(mergeAccountTraces(okA, okB), {
    source: "provider", usedEmail: "b@b.com", quotaSource: "cached",
    switches: [sw("x@b.com", "quota"), sw("a@b.com", "eligibility")],
  });
  // A failed later stage keeps the last successful attribution, adds its switches.
  assert.deepEqual(mergeAccountTraces(okA, failP), {
    source: "provider", usedEmail: "a@b.com", quotaSource: "live",
    switches: [sw("x@b.com", "quota"), sw("p1@b.com", "eligibility"), sw("p2@b.com", "quota")],
  });
  // Failed primary + successful fallback: fallback owns attribution.
  assert.deepEqual(mergeAccountTraces(failP, okB), {
    source: "provider", usedEmail: "b@b.com", quotaSource: "cached",
    switches: [sw("p1@b.com", "eligibility"), sw("p2@b.com", "quota"), sw("a@b.com", "eligibility")],
  });
  // Both failed: no usedEmail, all switches preserved.
  const mergedFail = mergeAccountTraces(failP, { source: "provider", switches: [sw("f1@b.com", "auth")], quotaSource: "live" })!;
  assert.equal(mergedFail.usedEmail, undefined);
  assert.deepEqual(mergedFail.switches.map((s) => s.email), ["p1@b.com", "p2@b.com", "f1@b.com"]);
  // Degraded success owns source/degradeReason.
  assert.deepEqual(mergeAccountTraces(okA, degraded), {
    source: "global-login", degradeReason: "pid-dead", quotaSource: "none",
    switches: [sw("x@b.com", "quota")],
  });
  // Inputs are never mutated.
  assert.deepEqual(okA.switches, [sw("x@b.com", "quota")]);
});

const noChangeProposal: EvolutionProposal = {
  analysisSummary: "Fixture summary", l0ToL3Findings: [],
  selfCritiquePass: { overfittingRisk: "low", sideEffectRisk: "low", leakageCheckPassed: true, notes: "fixture" },
  bumpLevel: "none", changelogBullets: [], principleChanges: [], skillUpdates: [],
};
const s7SkillDescription = "Use when running verification gates and preparing honest completion reports after changes.";
const s7Manifest: PackManifest = {
  schemaVersion: 1, packVersion: "1.0.0", updatedAt: "2026-12-01T00:00:00Z",
  coreBudget: { maxChineseChars: 2000, maxPrinciples: 14, maxBytes: 10000 },
  principles: [],
  skills: [{ name: "methodology-verification", path: "skills/methodology-verification/SKILL.md", description: s7SkillDescription }],
  changelogSummary: "fixture",
};

function s7Fixture(t: TestContext) {
  const { paths } = tmpPaths(t);
  const config = createDefaultConfig(paths, { detectRunner: false });
  config.schedule.timezone = "Asia/Shanghai";
  config.paseo.enabled = "off";
  config.sources.enabled = ["claude"];
  config.runner.primary = spec;
  config.runner.reviewer = null;
  config.publish.autoGitCommitTag = false;
  config.publish.autoGitPush = false;
  config.publish.mode = "review";
  fs.mkdirSync(paths.defaultPackRepo, { recursive: true });
  fs.writeFileSync(path.join(paths.defaultPackRepo, "manifest.json"), JSON.stringify(s7Manifest));
  fs.writeFileSync(path.join(paths.defaultPackRepo, "CORE.md"), "# Global methodology\n");
  // The proposed principle's playbook must exist in manifest.skills + on disk
  // (lintPack cross-references it); only the secret leak may fail lint.
  fs.mkdirSync(path.join(paths.defaultPackRepo, "skills", "methodology-verification"), { recursive: true });
  fs.writeFileSync(path.join(paths.defaultPackRepo, "skills", "methodology-verification", "SKILL.md"),
    `---\nname: methodology-verification\ndescription: ${s7SkillDescription}\n---\n\n# methodology-verification\n\nGeneric playbook body for the R1 S7 fixture.\n`);
  saveConfig(paths, config);
  const date = formatDateInTimezone(new Date(), config.schedule.timezone);
  const incident: RedactedIncident = {
    id: "r1fix-incident", date, arcId: "r1fix-arc", sources: ["claude"], sessionIds: ["s1"],
    effectiveVersion: "1.0.0", signalType: "MANUAL_RECORD", severity: "high",
    inferredMistakeClass: "unverified_completion", summary: "Claimed done without verification",
    contextExcerpt: "check the result", createdAt: new Date().toISOString(), occurredAt: new Date().toISOString(),
    scope: "global",
  };
  appendJsonl(path.join(paths.incidentsDir, date + ".jsonl"), incident);
  return { paths, config, date };
}

test("R1 S7: main proposal on A, lint repair marks A and switches to B — result/report/retro show B + the full trajectory", async (t) => {
  const { paths, config, date } = s7Fixture(t);
  const a = uuid(), b = uuid();
  startR1Provider(t, paths.homeDir, { accounts: [
    account({ id: a, email: "main-a@b.com", quota: weekly(0.9) }),
    account({ id: b, email: "repair-b@b.com", quota: weekly(0.7) }),
  ] });
  const principle = {
    action: "add" as const, id: "P-VERF-09", title: "最终回复前强制核对命令退出码", domain: "verification",
    targetMistakeClass: "unverified_completion", playbook: "methodology-verification",
    trigger: "修改文件后准备总结交付", antiPattern: "凭改前测试或口头估计宣称通过", selfCheck: "最终改动后是否有零退出码实测记录？",
  };
  // Main proposal leaks a secret-looking token => deterministic lint failure.
  const leakyProposal = JSON.stringify({
    ...noChangeProposal,
    analysisSummary: "Add pre-claim verification",
    l0ToL3Findings: [{
      mistakeClass: "unverified_completion",
      l0Symptom: "Claimed tests pass without running test command",
      l1ActionError: "Skipped test execution after final edit",
      l2ProcessGap: "Missing exit checklist before final reply",
      l3CognitiveRootCause: "Optimism bias equating edit completion with runtime correctness",
      severity: "high", recommendedAction: "promote_principle",
    }],
    bumpLevel: "patch", changelogBullets: ["Add P-VERF-09 pre-claim check"],
    principleChanges: [{ ...principle, actionText: "先检查 sk-secretkey1234567890 再交付" }],
    skillUpdates: [],
  });
  const repairPatch = JSON.stringify({
    principleChanges: [{ ...principle, actionText: "在最后编辑后执行验证命令并核对实际返回码" }],
  });
  const used: string[] = [];
  let calls = 0;
  const execCli = (cmd: string, args: string[], execOpts: any) => {
    calls++;
    const token = JSON.parse(fs.readFileSync(path.join(execOpts.cwd, ".gemini", "antigravity-cli", "antigravity-oauth-token"), "utf8"));
    const email = token.id_token_email as string;
    used.push(email);
    writeCliLog(execOpts.cwd, email);
    if (calls === 1) return leakyProposal;              // main proposal succeeds on A
    if (calls === 2) throw Object.assign(new Error("exit 1"), { status: 1, stderr: ELIGIBILITY_STDERR }); // A fails eligibility during repair
    return repairPatch;                                  // B produces the clean repair
  };
  const result = await runEvolve(config, paths, {
    mode: "daily", force: true, skipCollect: true, execCli,
  });
  assert.equal(result.action, "review_pending", JSON.stringify(result.lint ?? {}));
  assert.deepEqual(used, ["main-a@b.com", "main-a@b.com", "repair-b@b.com"]);
  assert.equal(result.accountTrace?.source, "provider");
  assert.equal(result.accountTrace?.usedEmail, "repair-b@b.com", "final attribution is the account that produced the accepted output");
  assert.deepEqual(result.accountTrace?.switches, [{ email: "main-a@b.com", reason: "eligibility" }]);
  const marks = readAccountMarks(paths).marks;
  assert.equal(marks.length, 1);
  assert.equal(marks[0]!.email, "main-a@b.com");
  const retro = fs.readFileSync(path.join(paths.retrosDir, date + "-daily.md"), "utf8");
  assert.match(retro, /所用账号：repair-b@b\.com/);
  assert.match(retro, /换号轨迹：main-a@b\.com（资格失败，已永久标记）/);
  const baseReport: ReportRun = {
    createdAt: new Date(), timezone: "Asia/Shanghai", mode: "daily", scope: "global",
    trigger: "cli", version: "1.0.0", projects: [],
  };
  const report = renderEvolutionReport({ ...baseReport, global: result }).markdown;
  assert.match(report, /所用账号：repair-b@b\.com/);
  assert.match(report, /换号轨迹：main-a@b\.com（资格失败，已永久标记）/);
});

test("R1 S7: primary AND fallback both fail — describeEvolutionFailure keeps the primary switch trajectory", async (t) => {
  const { paths } = tmpPaths(t);
  const ids = [uuid(), uuid()];
  const emails = ["p1@b.com", "p2@b.com"];
  startR1Provider(t, paths.homeDir, { accounts: ids.map((id, i) => account({ id, email: emails[i]!, quota: weekly(0.9 - i * 0.1) })) });
  let error: unknown;
  try {
    await runWithOptionalFallback(
      { primary: spec, fallback: { adapter: "mock", model: "m", timeoutSeconds: 5 } },
      "prompt",
      {
        paths, env: providerEnv(paths),
        mockHandler: () => { throw new Error("fallback runner exploded"); },
        execCli: mockExecCli({ failEmails: new Map(emails.map((e) => [e, ELIGIBILITY_STDERR])) }),
      },
    );
    assert.fail("expected double failure");
  } catch (e) { error = e; }
  const trace = getFailedAccountTrace(error);
  assert.deepEqual(trace?.switches.map((s) => s.email), emails, "the thrown fallback error carries the merged primary trajectory");
  const failure = describeEvolutionFailure(error);
  assert.match(failure.optionalHint ?? "", /本次 agy 换号轨迹：p1@b\.com（资格失败，已永久标记） → p2@b\.com（资格失败，已永久标记）/);
});
