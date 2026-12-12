/**
 * fix-r6-20261211 P11 REWORK — regression tests for the 4 confirmed defects +
 * 2 small fixes (EVOLVER-P11-REWORK.md). Fake provider over real socket/pipe,
 * injected execCli, temp dirs only — no real credentials, no real agy, no
 * writes to the real ~/.agent-evolver or the host ~/.paseo.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { resolvePaths } from "../dist/paths.js";
import { createDefaultConfig } from "../dist/config.js";
import { subscribePack } from "../dist/sync/syncer.js";
import { reconcilePack } from "../dist/sync/reconcile.js";
import { resolveForwardRevert } from "../dist/sync/rollback-decision.js";
import { ForwardRevertOverlap } from "../dist/pack/forward-revert.js";
import { gitCommitAll, gitInit, gitPush, gitTag, runGit } from "../dist/utils/git.js";
import { loadAccountProvider, providerDiscoveryPath, type ProviderAccount, type Discovery } from "../dist/evolve/account-provider.js";
import { readAccountMarks, accountMarksPath } from "../dist/evolve/account-marks.js";
import { runWithAccountSelection } from "../dist/evolve/account-run.js";
import { runWithOptionalFallback } from "../dist/evolve/runners.js";
import { createIsolatedHome } from "../dist/evolve/account-isolation.js";

const uuid = () => crypto.randomUUID();
const TOKEN = "a".repeat(64);
const spec = { adapter: "antigravity-cli" as const, model: "default", timeoutSeconds: 5 };
const ELIGIBILITY_STDERR = "error: Eligibility check failed: location";
const QUOTA_STDERR = "You have exhausted your quota on this model";

function tmpPaths(t: TestContext) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-p11-rework-"));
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

interface ReworkProvider {
  connections: () => number;
  requests: () => string[];
  setAccounts: (a: ProviderAccount[]) => void;
  close: () => void;
}

/** Fake provider with connection/request counters, optional delayed refreshQuota /
 *  listAccounts, peer-initiated destroy on refreshQuota (R1 S5) and missing
 *  credentials (NOT_FOUND). Discovery lives under discoveryHome/.paseo. */
function startReworkProvider(t: TestContext, discoveryHome: string, opts: {
  accounts?: ProviderAccount[]; delayRefreshMs?: number; delayListMs?: number;
  destroyOnRefresh?: boolean; noCredentialIds?: string[];
} = {}): ReworkProvider {
  const isWin = process.platform === "win32";
  const rand = crypto.randomBytes(4).toString("hex");
  const address = isWin ? `\\\\.\\pipe\\p11-rework-${process.pid}-${rand}` : path.join(os.tmpdir(), `p11-rework-${process.pid}-${rand}.sock`);
  let accounts = opts.accounts ?? [];
  const noCred = new Set(opts.noCredentialIds ?? []);
  const credentials = new Map(accounts.filter((a) => !noCred.has(a.id)).map((a) => [a.id, {
    token: { access_token: "FAKE_ACCESS_" + a.id, token_type: "Bearer", refresh_token: "FAKE_REFRESH_" + a.id, expiry: "2026-12-12T04:00:00.000000Z", expires_in: 3599 },
    auth_method: "consumer", id_token_email: a.email,
  }]));
  let connectionCount = 0;
  const requestLog: string[] = [];
  const server = net.createServer((socket) => {
    connectionCount++;
    let authed = false; let buf = "";
    socket.setEncoding("utf8");
    const reply = (obj: unknown) => { try { socket.write(JSON.stringify(obj) + "\n"); } catch { /* desynced client gone */ } };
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
          // R1 S5: peer-initiated disconnect (not a client timeout) — the client
          // must observe isClosed and reconnect before issuing credentials.
          if (opts.destroyOnRefresh) { socket.destroy(); continue; }
          const body = { currentAccountId: accounts.find((a) => a.isCurrent)?.id ?? null, accounts: accounts.filter((a) => (msg.ids ?? []).includes(a.id)).map((a) => ({ ...a, quota: a.quota ? { ...a.quota, stale: true } : null })) };
          if (opts.delayRefreshMs) setTimeout(() => reply(body), opts.delayRefreshMs);
          else reply(body);
        } else if (msg.op === "issueAgyCredential") {
          const acc = accounts.find((a) => a.id === msg.id);
          if (!acc || acc.status.disabled || acc.status.banned || !credentials.has(msg.id)) { reply({ error: { code: "NOT_FOUND", message: "unavailable" } }); continue; }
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
  return { connections: () => connectionCount, requests: () => requestLog, setAccounts: (a) => { accounts = a; }, close };
}

function providerEnv(paths: ReturnType<typeof resolvePaths>) {
  return { ...process.env, PASEO_HOME: path.join(paths.homeDir, ".paseo") };
}

/**
 * hasAgyExecutableCustomizations conservatively checks paths.homeDir AND
 * os.homedir(). The dev host's real home has live agy customizations, so rule
 * decision tests must point os.homedir() at the sandbox too (USERPROFILE on
 * Windows, HOME on POSIX) — restored afterwards. This isolates the environment;
 * it does not weaken the admission check itself.
 */
function useSandboxHome(t: TestContext, home: string) {
  const keys = process.platform === "win32" ? ["USERPROFILE"] : ["HOME"];
  const saved = keys.map((k) => [k, process.env[k]] as const);
  for (const k of keys) process.env[k] = home;
  t.after(() => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

function writeCliLog(cwd: string, email: string) {
  const logDir = path.join(cwd, ".gemini", "antigravity-cli", "log");
  fs.mkdirSync(logDir, { recursive: true });
  fs.writeFileSync(path.join(logDir, "cli-x.log"), `applyAuthResult: email=${email}, authMethod=consumer\n`);
}

/** execCli double: writes the isolation log, captures rule-decision args/env. */
function ruleExecCli(scenario: { output: string; failEmails?: Map<string, string>; used?: string[]; captures?: Array<{ args: string[]; env: NodeJS.ProcessEnv; cwd: string }> }) {
  return (_cmd: string, args: string[], execOpts: any) => {
    const cwd = execOpts.cwd as string;
    scenario.captures?.push({ args, env: execOpts.env ?? {}, cwd });
    const token = JSON.parse(fs.readFileSync(path.join(cwd, ".gemini", "antigravity-cli", "antigravity-oauth-token"), "utf8"));
    const email = token.id_token_email as string;
    scenario.used?.push(email);
    writeCliLog(cwd, email);
    const fail = scenario.failEmails?.get(email);
    if (fail) throw Object.assign(new Error("exit 1"), { status: 1, stderr: fail });
    return scenario.output;
  };
}

// ===========================================================================
// Defect 1: reconcile + rollback-decision rule decisions select accounts.
// ===========================================================================

function reconcileFixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-p11-rework-reconcile-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const gitEnv: Record<string, string> = {
    GIT_CONFIG_GLOBAL: path.join(root, "empty-git-config"), GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: "file", GIT_TEMPLATE_DIR: "",
  };
  const restore = new Map(Object.keys(gitEnv).map((key) => [key, process.env[key]]));
  Object.assign(process.env, gitEnv);
  t.after(() => {
    for (const [key, previous] of restore) {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
  });
  const upstream = path.join(root, "upstream");
  const remote = path.join(root, "remote.git");
  fs.cpSync(path.resolve("assets/starter-pack"), upstream, { recursive: true });
  const put = (repo: string, file: string, text: string) => {
    const dest = path.join(repo, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, text);
  };
  put(upstream, "conflict.txt", "base line\n");
  gitInit(upstream);
  gitCommitAll(upstream, "seed");
  gitTag(upstream, "v1.0.0", "seed");
  runGit(["init", "--bare", "-b", "main", remote], { cwd: root });
  gitPush(upstream, "main", "v1.0.0", remote);
  const paths = resolvePaths({ homeDir: path.join(root, "home"), evolverHome: path.join(root, "data") });
  fs.mkdirSync(paths.privateDir, { recursive: true });
  const config = createDefaultConfig(paths, { detectRunner: false });
  config.targets.enabled = ["shared-agents", "claude"];
  config.targets.syncHooks = false;
  config.runner.primary = spec;
  subscribePack(remote, config, paths);
  const local = config.pack.localRepo;
  const publish = (repo: string, version: string, note: string) => {
    const manifestFile = path.join(repo, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
    manifest.packVersion = version;
    manifest.changelogSummary = note;
    fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
    const changelog = path.join(repo, "CHANGELOG.md");
    fs.writeFileSync(changelog, `## [${version}] - 2026-12-02\n\n- ${note}\n\n` + fs.readFileSync(changelog, "utf8"));
    gitCommitAll(repo, note);
    gitTag(repo, "v" + version, note);
    if (repo === upstream) gitPush(upstream, "main", "v" + version, remote);
  };
  put(local, "conflict.txt", "local line\n");
  put(upstream, "conflict.txt", "remote line\n");
  publish(local, "1.1.0", "Local conflicting release");
  publish(upstream, "1.2.0", "Remote conflicting release");
  return { root, paths, config, local };
}

test("rework D1: reconcile antigravity rule decision selects/isolates an account with rule env + plan mode", async (t) => {
  const f = reconcileFixture(t);
  useSandboxHome(t, f.paths.homeDir);
  const id = uuid();
  const provider = startReworkProvider(t, f.paths.homeDir, { accounts: [account({ id, email: "merge@b.com" })] });
  const captures: Array<{ args: string[]; env: NodeJS.ProcessEnv; cwd: string }> = [];
  const result = await reconcilePack(f.config, f.paths, {
    reason: "test", push: false, paths: f.paths,
    execCli: ruleExecCli({ output: JSON.stringify({ files: { "conflict.txt": "merged line\n" } }), captures }),
  });
  assert.equal(result.status, "merged", JSON.stringify(result));
  assert.equal(provider.connections(), 1);
  assert.ok(provider.requests().includes("issueAgyCredential"));
  assert.equal(captures.length, 1);
  assert.ok(captures[0]!.args.includes("--mode=plan"), "rule decision must use plan mode");
  assert.ok(captures[0]!.args.includes("--settings"), "rule decision must pass restricted settings");
  assert.equal(captures[0]!.env.AGENT_EVOLVER_RULE_DECISION, "1");
  assert.equal(captures[0]!.env.HOME, captures[0]!.cwd, "isolated home must be the cwd");
  assert.equal(captures[0]!.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, "1");
});

test("rework D1: reconcile eligibility failure marks + switches, then merges", async (t) => {
  const f = reconcileFixture(t);
  useSandboxHome(t, f.paths.homeDir);
  const bad = uuid(), good = uuid();
  startReworkProvider(t, f.paths.homeDir, { accounts: [
    account({ id: bad, email: "mbad@b.com", quota: weekly(0.9) }),
    account({ id: good, email: "mgood@b.com", quota: weekly(0.7) }),
  ] });
  const used: string[] = [];
  const result = await reconcilePack(f.config, f.paths, {
    reason: "test", push: false, paths: f.paths,
    execCli: ruleExecCli({ output: JSON.stringify({ files: { "conflict.txt": "merged line\n" } }), failEmails: new Map([["mbad@b.com", ELIGIBILITY_STDERR]]), used }),
  });
  assert.equal(result.status, "merged", JSON.stringify(result));
  assert.deepEqual(used, ["mbad@b.com", "mgood@b.com"]);
  const marks = readAccountMarks(f.paths).marks;
  assert.equal(marks.length, 1);
  assert.equal(marks[0]!.email, "mbad@b.com");
});

test("rework D1: reconcile ineligible customizations fail fast BEFORE any provider contact", async (t) => {
  const f = reconcileFixture(t);
  useSandboxHome(t, f.paths.homeDir);
  const provider = startReworkProvider(t, f.paths.homeDir, { accounts: [account({ id: uuid(), email: "never@b.com" })] });
  // Unauthorized executable customization: an enabled startup hook.
  const hooksDir = path.join(f.paths.homeDir, ".gemini", "config");
  fs.mkdirSync(hooksDir, { recursive: true });
  fs.writeFileSync(path.join(hooksDir, "hooks.json"), JSON.stringify({ someHook: { enabled: true, command: "x" } }));
  let called = false;
  const outcome = await reconcilePack(f.config, f.paths, {
    reason: "test", push: false, paths: f.paths,
    execCli: () => { called = true; return JSON.stringify({ files: { "conflict.txt": "merged line\n" } }); },
  }).then((r) => ({ status: r.status as string }), (e: Error) => ({ status: "threw:" + e.message }));
  assert.notEqual(outcome.status, "merged");
  assert.equal(called, false, "no runner invocation may happen");
  assert.equal(provider.connections(), 0, "provider must not be contacted");
  assert.deepEqual(provider.requests(), []);
  assert.equal(fs.existsSync(accountMarksPath(f.paths)), false, "no lease/mark writes before admission");
});

test("rework D1: rollback-decision antigravity selects/isolates; eligibility marks + switches", async (t) => {
  const { paths } = tmpPaths(t);
  useSandboxHome(t, paths.homeDir);
  const bad = uuid(), good = uuid();
  const provider = startReworkProvider(t, paths.homeDir, { accounts: [
    account({ id: bad, email: "rbad@b.com", quota: weekly(0.9) }),
    account({ id: good, email: "rgood@b.com", quota: weekly(0.7) }),
  ] });
  const config = createDefaultConfig(paths, { detectRunner: false });
  config.runner.primary = spec;
  const conflict = { id: "c1", path: "CORE.md", current: "a", publication: "b", predecessor: "c" };
  let calls = 0;
  const captures: Array<{ args: string[]; env: NodeJS.ProcessEnv; cwd: string }> = [];
  const used: string[] = [];
  const outcome = await resolveForwardRevert(config, paths, (choices) => {
    calls++;
    if (calls === 1) throw new ForwardRevertOverlap(conflict);
    return { kept: choices.get("c1") };
  }, () => {}, {
    env: providerEnv(paths),
    execCli: ruleExecCli({ output: JSON.stringify({ choice: "keep" }), failEmails: new Map([["rbad@b.com", ELIGIBILITY_STDERR]]), used, captures }),
  });
  assert.deepEqual(outcome, { result: { kept: "keep" } });
  assert.deepEqual(used, ["rbad@b.com", "rgood@b.com"]);
  assert.equal(readAccountMarks(paths).marks[0]!.email, "rbad@b.com");
  assert.ok(captures[0]!.args.includes("--mode=plan"));
  assert.equal(captures[0]!.env.AGENT_EVOLVER_RULE_DECISION, "1");
  assert.ok(provider.connections() >= 1);
});

test("rework D1: rollback-decision ineligible customizations fail fast without provider contact", async (t) => {
  const { paths } = tmpPaths(t);
  useSandboxHome(t, paths.homeDir);
  const provider = startReworkProvider(t, paths.homeDir, { accounts: [account({ id: uuid(), email: "never@b.com" })] });
  const hooksDir = path.join(paths.homeDir, ".gemini", "config");
  fs.mkdirSync(hooksDir, { recursive: true });
  fs.writeFileSync(path.join(hooksDir, "hooks.json"), JSON.stringify({ someHook: { enabled: true } }));
  const config = createDefaultConfig(paths, { detectRunner: false });
  config.runner.primary = spec;
  const conflict = { id: "c1", path: "CORE.md", current: "a", publication: "b", predecessor: "c" };
  let calls = 0;
  const outcome = await resolveForwardRevert(config, paths, () => {
    calls++;
    if (calls === 1) throw new ForwardRevertOverlap(conflict);
    return { kept: "keep" };
  }, () => {}, { env: providerEnv(paths), execCli: () => { throw new Error("must not run"); } });
  assert.deepEqual(outcome, { pending: true, reason: "no-accepted-decision" });
  assert.equal(provider.connections(), 0);
  assert.deepEqual(provider.requests(), []);
});

// ===========================================================================
// Defect 2: timeout hygiene + refresh budget + reconnect anti-crosstalk.
// ===========================================================================

test("rework D2: quotaRetryDelayMs: 0 does not affect provider connection or selection", async (t) => {
  const { paths } = tmpPaths(t);
  const id = uuid();
  startReworkProvider(t, paths.homeDir, { accounts: [account({ id, email: "zero@b.com" })] });
  const result = await runWithAccountSelection(spec, "prompt", {
    paths, env: providerEnv(paths), quotaRetryDelayMs: 0,
    execCli: ruleExecCli({ output: "ok-output" }),
  });
  assert.equal(result.output, "ok-output");
  assert.equal(result.trace.source, "provider");
  assert.equal(result.trace.usedEmail, "zero@b.com");
});

test("rework D2: delayed refreshQuota times out, closes the desynced socket, reconnects for credentials", async (t) => {
  const { paths } = tmpPaths(t);
  const id = uuid();
  const stale = new Date(Date.now() - 10 * 60_000).toISOString();
  const provider = startReworkProvider(t, paths.homeDir, {
    accounts: [account({ id, email: "late@b.com", quota: weekly(0.8, stale) })],
    delayRefreshMs: 600,
  });
  const result = await runWithAccountSelection(spec, "prompt", {
    paths, env: providerEnv(paths), refreshTimeoutMs: 150,
    execCli: ruleExecCli({ output: "reconnected-output" }),
  });
  assert.equal(result.output, "reconnected-output");
  assert.equal(result.trace.source, "provider");
  assert.equal(result.trace.quotaSource, "cached");
  assert.equal(result.trace.usedEmail, "late@b.com", "credential must come from the NEW connection, not the late refresh reply");
  assert.equal(provider.connections(), 2, "old desynced connection closed, one reconnect");
  const ops = provider.requests();
  assert.ok(ops.includes("refreshQuota"));
  assert.ok(ops.includes("issueAgyCredential"));
});

test("rework D2: refreshQuota default budget covers the 20s server budget; send timeout closes the connection", async (t) => {
  const { paths } = tmpPaths(t);
  const id = uuid();
  const stale = new Date(Date.now() - 10 * 60_000).toISOString();
  const provider = startReworkProvider(t, paths.homeDir, {
    accounts: [account({ id, email: "budget@b.com", quota: weekly(0.8, stale) })],
    delayRefreshMs: 400,
    // R1 O1: listAccounts replies after 200ms — beyond providerTimeoutMs 100.
    // The dedicated list budget (max(timeout, 15s), aligned with the server's
    // 15s managed-backend default) must let it through instead of starving.
    delayListMs: 200,
  });
  // providerTimeoutMs 100 would once have starved refreshQuota; the dedicated
  // refresh budget (default max(timeout, 25s)) must let the 400ms reply through.
  const result = await runWithAccountSelection(spec, "prompt", {
    paths, env: providerEnv(paths), providerTimeoutMs: 100,
    execCli: ruleExecCli({ output: "budget-output" }),
  });
  assert.equal(result.trace.quotaSource, "cached"); // fake marks refreshed quota stale
  assert.equal(result.trace.usedEmail, "budget@b.com");
  assert.equal(provider.connections(), 1, "no reconnect when refresh succeeds within its own budget");
  // Direct connection-level check: a timed-out send closes the socket.
  // R1 O7 (deterministic): the fake provider delays every listAccounts reply by
  // 200ms, so a 20ms request timeout can never race a fast reply (the old 1ms
  // timeout against an immediate reply was flaky).
  const loaded = await loadAccountProvider({ env: providerEnv(paths) });
  assert.equal(loaded.mode, "provider");
  if (loaded.mode !== "provider") return;
  const conn = loaded.connection;
  await assert.rejects(conn.send({ op: "listAccounts" }, 20), /request timeout/);
  assert.equal(conn.isClosed, true);
  await assert.rejects(conn.listAccounts(), /connection closed/);
  conn.close();
});

// ===========================================================================
// Defect 3: discovery sandbox alignment + tilde expansion.
// ===========================================================================

test("rework D3: sandboxed paths never reach an external PASEO_HOME provider", async (t) => {
  const { base, paths } = tmpPaths(t);
  // A REAL-looking provider lives outside the sandbox, advertised via process.env.
  const external = path.join(base, "external-home");
  fs.mkdirSync(external, { recursive: true });
  const provider = startReworkProvider(t, external, { accounts: [account({ id: uuid(), email: "host@b.com" })] });
  const original = process.env.PASEO_HOME;
  process.env.PASEO_HOME = path.join(external, ".paseo");
  t.after(() => { if (original === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = original; });
  const result = await runWithAccountSelection(spec, "prompt", {
    paths, execCli: () => "sandbox-global-output",
  });
  assert.equal(result.output, "sandbox-global-output");
  assert.equal(result.trace.source, "global-login");
  assert.equal(result.trace.degradeReason, "discovery-missing");
  assert.equal(provider.connections(), 0, "must not contact the host provider");
  assert.deepEqual(provider.requests(), []);
});

test("rework D3: PASEO_HOME tilde expansion + trim; explicit env still overrides paseoDir", async (t) => {
  const { base, paths } = tmpPaths(t);
  const expected = path.join(os.homedir(), "paseo-x", "plugin-data", "antigravity-accounts", "account-provider.json");
  assert.equal(providerDiscoveryPath({ PASEO_HOME: "~/paseo-x" }), expected);
  assert.equal(providerDiscoveryPath({ PASEO_HOME: "  ~/paseo-x  " }), expected);
  assert.equal(providerDiscoveryPath({ PASEO_HOME: "~" }), path.join(os.homedir(), "plugin-data", "antigravity-accounts", "account-provider.json"));
  // paseoDir alone (no env) is used verbatim.
  assert.equal(providerDiscoveryPath({}, path.join(base, "sandbox-paseo")),
    path.join(base, "sandbox-paseo", "plugin-data", "antigravity-accounts", "account-provider.json"));
  // An explicit env override wins over a caller paseoDir.
  const id = uuid();
  startReworkProvider(t, paths.homeDir, { accounts: [account({ id, email: "override@b.com" })] });
  const loaded = await loadAccountProvider({ env: providerEnv(paths), paseoDir: path.join(base, "nonexistent") });
  assert.equal(loaded.mode, "provider");
  if (loaded.mode === "provider") loaded.connection.close();
});

// ===========================================================================
// Defect 4: provider-mode quota exhaustion must not poke or double the budget.
// ===========================================================================

test("rework D4: provider quota exhaustion — no poke, no sleep, exactly 3 attempts, fallback keeps trace", async (t) => {
  const { paths } = tmpPaths(t);
  const emails = ["q1@b.com", "q2@b.com", "q3@b.com"];
  startReworkProvider(t, paths.homeDir, { accounts: emails.map((email, i) => account({ id: uuid(), email, quota: weekly(0.9 - i * 0.1) })) });
  let pokes = 0, sleeps = 0;
  const used: string[] = [];
  const result = await runWithOptionalFallback(
    { primary: spec, fallback: { adapter: "mock", model: "m", timeoutSeconds: 5 } },
    "prompt",
    {
      paths, env: providerEnv(paths),
      mockHandler: () => "fallback-output",
      quotaRetryDelayMs: 50,
      pokeQuotaCheck: async () => { pokes++; return true; },
      sleep: async () => { sleeps++; },
      execCli: ruleExecCli({ output: "unused", failEmails: new Map(emails.map((e) => [e, QUOTA_STDERR])), used }),
    },
  );
  assert.equal(result.output, "fallback-output");
  assert.equal(result.usedFallback, true);
  assert.equal(pokes, 0, "provider mode must never poke the account plugin");
  assert.equal(sleeps, 0, "provider mode must never wait for a second round");
  assert.deepEqual(used, emails, "exactly 3 attempts, not 6");
  assert.deepEqual(result.accountTrace?.switches.map((s) => s.reason), ["quota", "quota", "quota"]);
  assert.equal(readAccountMarks(paths).marks.length, 0, "quota is never permanently marked");
});

test("rework D4: degraded global-login quota keeps the original poke + delay + one retry", async (t) => {
  const { paths } = tmpPaths(t);
  let pokes = 0, sleeps = 0, calls = 0;
  const result = await runWithOptionalFallback(
    { primary: spec, fallback: { adapter: "mock", model: "m", timeoutSeconds: 5 } },
    "prompt",
    {
      paths,
      quotaRetryDelayMs: 50,
      pokeQuotaCheck: async () => { pokes++; return true; },
      sleep: async () => { sleeps++; },
      execCli: () => {
        calls++;
        if (calls === 1) throw Object.assign(new Error("exit 1"), { status: 1, stderr: QUOTA_STDERR });
        return "recovered-from-primary";
      },
    },
  );
  assert.equal(result.output, "recovered-from-primary");
  assert.equal(result.usedFallback, false);
  assert.equal(pokes, 1);
  assert.equal(sleeps, 1);
  assert.equal(calls, 2);
  assert.equal(result.accountTrace?.source, "global-login");
});

// ===========================================================================
// Small fix 1: leased / NOT_FOUND skips do not consume the attempt budget.
// ===========================================================================

test("rework S1: leased and NOT_FOUND candidates do not consume maxAccounts slots", async (t) => {
  const { paths } = tmpPaths(t);
  const leased = uuid(), notFound = uuid(), c = uuid(), d = uuid(), e = uuid();
  startReworkProvider(t, paths.homeDir, {
    accounts: [
      account({ id: leased, email: "leased@b.com", quota: weekly(0.99) }),
      account({ id: notFound, email: "notfound@b.com", quota: weekly(0.95) }),
      account({ id: c, email: "c@b.com", quota: weekly(0.9) }),
      account({ id: d, email: "d@b.com", quota: weekly(0.8) }),
      account({ id: e, email: "e@b.com", quota: weekly(0.7) }),
    ],
    noCredentialIds: [notFound],
  });
  // A concurrent-process lease on the top candidate (own pid keeps it active).
  fs.writeFileSync(accountMarksPath(paths), JSON.stringify({
    marks: [], leases: [{ accountId: leased, pid: process.pid, startedAt: new Date().toISOString() }],
  }));
  const used: string[] = [];
  const result = await runWithAccountSelection(spec, "prompt", {
    paths, env: providerEnv(paths),
    execCli: ruleExecCli({ output: "budget-output", failEmails: new Map([["c@b.com", QUOTA_STDERR], ["d@b.com", QUOTA_STDERR]]), used }),
  });
  assert.equal(result.trace.usedEmail, "e@b.com", "the 3rd ACTUAL attempt must run despite 2 skips");
  assert.deepEqual(used, ["c@b.com", "d@b.com", "e@b.com"]);
  assert.deepEqual(result.trace.switches.map((s) => s.reason), ["not-found", "quota", "quota"]);
});

// ===========================================================================
// Small fix 2: ANTIGRAVITY_CONFIG_REL_DIR source alignment + env removal.
// ===========================================================================

test("rework S2: isolated home copies from a safe ANTIGRAVITY_CONFIG_REL_DIR and drops the variable", (t) => {
  const { paths } = tmpPaths(t);
  const customSrc = path.join(paths.homeDir, ".custom-gemini", "antigravity-cli");
  fs.mkdirSync(customSrc, { recursive: true });
  fs.writeFileSync(path.join(customSrc, "settings.json"), JSON.stringify({ custom: true }));
  const cred = { id: uuid(), email: "rel@b.com", agyTokenFile: { token: { access_token: "FAKE" }, id_token_email: "rel@b.com" } };
  const isolated = createIsolatedHome(paths, cred, { ...process.env, ANTIGRAVITY_CONFIG_REL_DIR: ".custom-gemini" }, process.platform);
  try {
    assert.ok(fs.existsSync(path.join(isolated.home, ".gemini", "antigravity-cli", "settings.json")), "custom source must be copied into .gemini");
    assert.equal(fs.readFileSync(path.join(isolated.home, ".gemini", "antigravity-cli", "settings.json"), "utf8"), JSON.stringify({ custom: true }));
    assert.ok(fs.existsSync(path.join(isolated.home, ".gemini", "antigravity-cli", "antigravity-oauth-token")));
    assert.equal(isolated.env.ANTIGRAVITY_CONFIG_REL_DIR, undefined, "variable must be removed from the isolated env");
    assert.equal(isolated.env.HOME, isolated.home);
  } finally { isolated.cleanup(); }
});

test("rework S2: an escaping or absolute ANTIGRAVITY_CONFIG_REL_DIR falls back to .gemini", (t) => {
  const { base, paths } = tmpPaths(t);
  const outside = path.join(base, "outside-gemini");
  fs.mkdirSync(path.join(outside, "antigravity-cli"), { recursive: true });
  fs.writeFileSync(path.join(outside, "antigravity-cli", "secret.json"), "outside");
  const defaultSrc = path.join(paths.homeDir, ".gemini", "antigravity-cli");
  fs.mkdirSync(defaultSrc, { recursive: true });
  fs.writeFileSync(path.join(defaultSrc, "settings.json"), "default");
  const cred = { id: uuid(), email: "esc@b.com", agyTokenFile: { token: { access_token: "FAKE" }, id_token_email: "esc@b.com" } };
  for (const rel of ["../outside-gemini", outside]) {
    const isolated = createIsolatedHome(paths, cred, { ...process.env, ANTIGRAVITY_CONFIG_REL_DIR: rel }, process.platform);
    try {
      assert.equal(fs.readFileSync(path.join(isolated.home, ".gemini", "antigravity-cli", "settings.json"), "utf8"), "default");
      assert.equal(fs.existsSync(path.join(isolated.home, ".gemini", "antigravity-cli", "secret.json")), false);
      assert.equal(isolated.env.ANTIGRAVITY_CONFIG_REL_DIR, undefined);
    } finally { isolated.cleanup(); }
  }
});
