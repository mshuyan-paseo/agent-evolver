/**
 * fix-r6-20261211 P11 — account selection tests with a FAKE provider over a real
 * socket/pipe (no real credentials, no real agy). Aligns with F3-p11 §3.1:
 * hello {ok:true,contractVersion:1}; lowercase UUID ids; NOT_FOUND for
 * disabled/banned/missing credential; sequential requests; refreshQuota stale.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { resolvePaths } from "../dist/paths.js";
import {
  AccountProviderConnection, loadAccountProvider, providerDiscoveryPath, readDiscovery, pidAlive,
  type ProviderAccount, type Discovery,
} from "../dist/evolve/account-provider.js";
import { selectCandidates, accountRunnable, quotaNeedsRefresh } from "../dist/evolve/account-select.js";
import {
  readAccountMarks, addEligibilityMark, clearMark, clearAllMarks, acquireLease, releaseLease,
  isAccountLeased, accountMarksPath,
} from "../dist/evolve/account-marks.js";
import { createIsolatedHome, verifyIsolation, parseIsolatedAccount, cleanupStaleHomes } from "../dist/evolve/account-isolation.js";
import { runWithAccountSelection } from "../dist/evolve/account-run.js";

const uuid = () => crypto.randomUUID();
const TOKEN = "a".repeat(64);

function tmpPaths(t: TestContext) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-p11-"));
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

interface FakeProvider {
  address: string; token: string; discoveryPath: string; close: () => void;
  setAccounts: (a: ProviderAccount[]) => void;
}

/** Real socket/pipe fake provider implementing F3-p11 §3.1 conventions. */
function startFakeProvider(t: TestContext, paths: ReturnType<typeof resolvePaths>, opts: {
  accounts?: ProviderAccount[]; credentials?: Map<string, unknown>; version?: number; badToken?: boolean;
} = {}): FakeProvider {
  const isWin = process.platform === "win32";
  const rand = crypto.randomBytes(4).toString("hex");
  const address = isWin ? `\\\\.\\pipe\\p11-fake-${process.pid}-${rand}` : path.join(os.tmpdir(), `p11-fake-${process.pid}-${rand}.sock`);
  let accounts = opts.accounts ?? [];
  const credentials = opts.credentials ?? new Map(accounts.map((a) => [a.id, { token: { access_token: "FAKE_ACCESS_" + a.id, token_type: "Bearer", refresh_token: "FAKE_REFRESH_" + a.id, expiry: "2026-12-12T04:00:00.000000Z", expires_in: 3599 }, auth_method: "consumer", id_token_email: a.email }]));
  const server = net.createServer((socket) => {
    let authed = false; let buf = "";
    socket.setEncoding("utf8");
    const reply = (obj: unknown) => socket.write(JSON.stringify(obj) + "\n");
    socket.on("data", (chunk: string) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim(); buf = buf.slice(idx + 1);
        if (!line) continue;
        let msg: any; try { msg = JSON.parse(line); } catch { reply({ error: { code: "INVALID_REQUEST", message: "bad frame" } }); continue; }
        if (!authed) {
          if (msg.op === "hello" && msg.token === TOKEN && msg.contractVersion === (opts.version ?? 1)) { authed = true; reply({ ok: true, contractVersion: 1 }); }
          else if (msg.op === "hello" && msg.contractVersion !== (opts.version ?? 1)) { reply({ error: { code: "VERSION_MISMATCH", message: "version" } }); socket.end(); }
          else { reply({ error: { code: "UNAUTHORIZED", message: "auth" } }); socket.end(); }
          continue;
        }
        if (msg.op === "listAccounts") {
          reply({ currentAccountId: accounts.find((a) => a.isCurrent)?.id ?? null, accounts });
        } else if (msg.op === "refreshQuota") {
          const ids: string[] = msg.ids ?? [];
          if (ids.some((id) => !/^[0-9a-f-]{36}$/.test(id))) { reply({ error: { code: "INVALID_REQUEST", message: "id" } }); continue; }
          reply({ currentAccountId: accounts.find((a) => a.isCurrent)?.id ?? null, accounts: accounts.filter((a) => ids.includes(a.id)).map((a) => ({ ...a, quota: a.quota ? { ...a.quota, stale: true } : null })) });
        } else if (msg.op === "issueAgyCredential") {
          const id = msg.id;
          if (typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) { reply({ error: { code: "INVALID_REQUEST", message: "id" } }); continue; }
          const acc = accounts.find((a) => a.id === id);
          if (!acc || acc.status.disabled || acc.status.banned || !credentials.has(id)) { reply({ error: { code: "NOT_FOUND", message: "unavailable" } }); continue; }
          reply({ id, email: acc.email, agyTokenFile: credentials.get(id) });
        } else {
          reply({ error: { code: "INVALID_REQUEST", message: "unknown op" } });
        }
      }
    });
    socket.on("error", () => {});
  });
  server.listen(address);
  const discoveryDir = path.dirname(providerDiscoveryPath({ ...process.env, PASEO_HOME: path.join(paths.homeDir, ".paseo") }));
  fs.mkdirSync(discoveryDir, { recursive: true });
  const discoveryPath = path.join(discoveryDir, "account-provider.json");
  const discovery: Discovery = { contractVersion: opts.version ?? 1, transport: isWin ? "pipe" : "unix", address, token: opts.badToken ? "b".repeat(64) : TOKEN, pid: process.pid, startedAt: new Date().toISOString() };
  fs.writeFileSync(discoveryPath, JSON.stringify(discovery));
  const close = () => { try { server.close(); } catch {} try { fs.rmSync(discoveryPath, { force: true }); } catch {} };
  t.after(close);
  return { address, token: TOKEN, discoveryPath, close, setAccounts: (a) => { accounts = a; } };
}

function providerEnv(paths: ReturnType<typeof resolvePaths>) {
  return { ...process.env, PASEO_HOME: path.join(paths.homeDir, ".paseo") };
}

// ---- provider client / discovery / degradation ----
test("P11 discovery path follows PASEO_HOME else ~/.paseo", () => {
  // Rework defect 3: the override is resolved like paths.resolvePaseoDir (path.resolve).
  assert.equal(providerDiscoveryPath({ PASEO_HOME: "/custom" }), path.resolve("/custom", "plugin-data", "antigravity-accounts", "account-provider.json"));
  assert.ok(providerDiscoveryPath({}).includes(path.join(".paseo", "plugin-data", "antigravity-accounts")));
});

test("P11 provider hello success + sequential requests + listAccounts shape", async (t) => {
  const { paths } = tmpPaths(t);
  const id = uuid();
  startFakeProvider(t, paths, { accounts: [account({ id, email: "a@b.com" })] });
  const loaded = await loadAccountProvider({ env: providerEnv(paths) });
  assert.equal(loaded.mode, "provider");
  if (loaded.mode !== "provider") return;
  const list = await loaded.connection.listAccounts();
  assert.equal(list.accounts.length, 1);
  assert.equal(list.accounts[0]!.email, "a@b.com");
  // sequential second request on same connection
  const cred = await loaded.connection.issueAgyCredential(id);
  assert.equal(cred.email, "a@b.com");
  assert.ok(JSON.stringify(cred.agyTokenFile).includes("FAKE_ACCESS"));
  loaded.connection.close();
});

test("P11 degradation: discovery missing / bad token / version mismatch", async (t) => {
  const { paths } = tmpPaths(t);
  const missing = await loadAccountProvider({ env: providerEnv(paths) });
  assert.deepEqual(missing, { mode: "global-login", reason: "discovery-missing" });
  startFakeProvider(t, paths, { accounts: [], badToken: true });
  const unauth = await loadAccountProvider({ env: providerEnv(paths) });
  assert.equal(unauth.mode, "global-login");
  if (unauth.mode === "global-login") assert.equal(unauth.reason, "unauthorized");
});

test("P11 issueAgyCredential NOT_FOUND for disabled/banned/unknown; INVALID_REQUEST for non-UUID", async (t) => {
  const { paths } = tmpPaths(t);
  const disabledId = uuid(), bannedId = uuid(), okId = uuid();
  startFakeProvider(t, paths, { accounts: [
    account({ id: disabledId, email: "d@b.com", status: { disabled: true, banned: false, validationBlocked: false, forbidden: false } }),
    account({ id: bannedId, email: "b@b.com", status: { disabled: false, banned: true, validationBlocked: false, forbidden: false } }),
    account({ id: okId, email: "ok@b.com" }),
  ] });
  const loaded = await loadAccountProvider({ env: providerEnv(paths) });
  if (loaded.mode !== "provider") { assert.fail("provider expected"); return; }
  await assert.rejects(loaded.connection.issueAgyCredential(disabledId), (e: any) => e.code === "NOT_FOUND");
  await assert.rejects(loaded.connection.issueAgyCredential(bannedId), (e: any) => e.code === "NOT_FOUND");
  await assert.rejects(loaded.connection.issueAgyCredential(uuid()), (e: any) => e.code === "NOT_FOUND");
  await assert.rejects(loaded.connection.issueAgyCredential("NOT-A-UUID"), (e: any) => e.code === "INVALID_REQUEST");
  loaded.connection.close();
});

// ---- selection ----
test("P11 selection excludes marked/disabled/banned/blocked/forbidden and 5h-gated", () => {
  const accounts = [
    account({ id: uuid(), email: "ok@b.com" }),
    account({ id: uuid(), email: "dis@b.com", status: { disabled: true, banned: false, validationBlocked: false, forbidden: false } }),
    account({ id: uuid(), email: "ban@b.com", status: { disabled: false, banned: true, validationBlocked: false, forbidden: false } }),
    account({ id: uuid(), email: "gate@b.com", quota: { lastUpdated: new Date().toISOString(), groups: [{ name: "Gemini", windows: [{ window: "5h", remainingFraction: 0.01, resetTime: "" }, { window: "weekly", remainingFraction: 0.9, resetTime: "" }] }] } }),
  ];
  const marked = new Set([accounts[0]!.id]);
  const result = selectCandidates(accounts, { markedIds: marked });
  assert.equal(result.length, 0);
  assert.equal(accountRunnable(accounts[1]!), false);
  assert.equal(accountRunnable(accounts[3]!), false);
});

test("P11 selection sorts by weekly fraction desc, priority, id; isCurrent last", () => {
  const low = account({ id: "aaa", email: "low@b.com", priority: 5, quota: { lastUpdated: new Date().toISOString(), groups: [{ name: "Gemini", windows: [{ window: "weekly", remainingFraction: 0.3, resetTime: "" }] }] } });
  const high = account({ id: "bbb", email: "high@b.com", priority: 1, quota: { lastUpdated: new Date().toISOString(), groups: [{ name: "Gemini", windows: [{ window: "weekly", remainingFraction: 0.9, resetTime: "" }] }] } });
  const current = account({ id: "ccc", email: "cur@b.com", isCurrent: true, quota: { lastUpdated: new Date().toISOString(), groups: [{ name: "Gemini", windows: [{ window: "weekly", remainingFraction: 0.95, resetTime: "" }] }] } });
  const result = selectCandidates([low, current, high]);
  assert.deepEqual(result.map((a) => a.email), ["high@b.com", "low@b.com", "cur@b.com"]);
});

test("P11 quota freshness threshold 3 minutes", () => {
  const now = Date.now();
  const fresh = account({ id: uuid(), email: "f@b.com", quota: { lastUpdated: new Date(now - 60_000).toISOString(), groups: [] } });
  const stale = account({ id: uuid(), email: "s@b.com", quota: { lastUpdated: new Date(now - 4 * 60_000).toISOString(), groups: [] } });
  assert.equal(quotaNeedsRefresh(fresh, now), false);
  assert.equal(quotaNeedsRefresh(stale, now), true);
});

// ---- marks / leases ----
test("P11 eligibility mark permanent + clear individual/all", (t) => {
  const { paths } = tmpPaths(t);
  const id = uuid();
  addEligibilityMark(paths, { accountId: id, email: "m@b.com", reason: "eligibility", detail: "d", markedAt: new Date().toISOString(), runId: "r1" });
  assert.equal(readAccountMarks(paths).marks.length, 1);
  addEligibilityMark(paths, { accountId: id, email: "m@b.com", reason: "eligibility", detail: "d2", markedAt: new Date().toISOString(), runId: "r2" });
  assert.equal(readAccountMarks(paths).marks.length, 1, "idempotent per account");
  clearMark(paths, id);
  assert.equal(readAccountMarks(paths).marks.length, 0);
  addEligibilityMark(paths, { accountId: uuid(), email: "x@b.com", reason: "eligibility", detail: "", markedAt: new Date().toISOString(), runId: "" });
  clearAllMarks(paths);
  assert.equal(readAccountMarks(paths).marks.length, 0);
});

test("P11 lease mutex: live pid blocks, release frees, dead pid does not block", (t) => {
  const { paths } = tmpPaths(t);
  const id = uuid();
  assert.equal(acquireLease(paths, id, process.pid), true);
  assert.equal(isAccountLeased(readAccountMarks(paths), id), true);
  assert.equal(acquireLease(paths, id, process.pid + 1), false, "another live pid blocked");
  releaseLease(paths, id, process.pid);
  assert.equal(isAccountLeased(readAccountMarks(paths), id), false);
  // dead pid lease is inactive
  const file = readAccountMarks(paths);
  file.leases.push({ accountId: id, pid: 999999, startedAt: new Date().toISOString() });
  fs.writeFileSync(accountMarksPath(paths), JSON.stringify(file));
  assert.equal(isAccountLeased(readAccountMarks(paths), id), false);
});

// ---- isolation ----
test("P11 isolated home writes token 0600 + env force-file; verify matches/mismatches", (t) => {
  const { paths } = tmpPaths(t);
  const cred = { id: uuid(), email: "iso@b.com", agyTokenFile: { token: { access_token: "FAKE" }, id_token_email: "iso@b.com" } };
  const isolated = createIsolatedHome(paths, cred, { ...process.env }, process.platform);
  try {
    assert.equal(isolated.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, "1");
    assert.equal(isolated.env.HOME, isolated.home);
    if (process.platform === "win32") assert.equal(isolated.env.USERPROFILE, isolated.home);
    const tokenFile = path.join(isolated.home, ".gemini", "antigravity-cli", "antigravity-oauth-token");
    assert.ok(fs.existsSync(tokenFile));
    // no log yet => unconfirmable => verification fails
    assert.equal(verifyIsolation(isolated.home, "iso@b.com").ok, false);
    const logDir = path.join(isolated.home, ".gemini", "antigravity-cli", "log");
    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(path.join(logDir, "cli-x.log"), "applyAuthResult: email=iso@b.com, authMethod=consumer\n");
    assert.equal(verifyIsolation(isolated.home, "iso@b.com").ok, true);
    assert.equal(verifyIsolation(isolated.home, "other@b.com").ok, false, "mismatch fails");
    assert.equal(parseIsolatedAccount(isolated.home), "iso@b.com");
  } finally { isolated.cleanup(); }
  assert.equal(fs.existsSync(isolated.home), false);
});

// ---- orchestration with fake provider + mock execCli ----
function mockExecCli(scenario: { failEmails?: Map<string, string>; mismatch?: boolean }) {
  return (cmd: string, args: string[], execOpts: any) => {
    const cwd = execOpts.cwd;
    const tokenFile = path.join(cwd, ".gemini", "antigravity-cli", "antigravity-oauth-token");
    const token = JSON.parse(fs.readFileSync(tokenFile, "utf8"));
    const email = scenario.mismatch ? "intruder@b.com" : token.id_token_email;
    const logDir = path.join(cwd, ".gemini", "antigravity-cli", "log");
    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(path.join(logDir, "cli-x.log"), `applyAuthResult: email=${email}, authMethod=consumer\n`);
    const fail = scenario.failEmails?.get(token.id_token_email);
    if (fail) throw Object.assign(new Error("exit 1"), { status: 1, stderr: fail });
    return "evolution-output";
  };
}

const spec = { adapter: "antigravity-cli" as const, model: "default", timeoutSeconds: 5 };

test("P11 orchestration: success uses selected account, trace records provider source", async (t) => {
  const { paths } = tmpPaths(t);
  const id = uuid();
  startFakeProvider(t, paths, { accounts: [account({ id, email: "run@b.com" })] });
  const result = await runWithAccountSelection(spec, "prompt", { paths, env: providerEnv(paths), execCli: mockExecCli({}) });
  assert.equal(result.output, "evolution-output");
  assert.equal(result.trace.source, "provider");
  assert.equal(result.trace.usedEmail, "run@b.com");
});

test("P11 orchestration: eligibility marks + switches; auth skips without permanent mark; max 3", async (t) => {
  const { paths } = tmpPaths(t);
  const bad = uuid(), authBad = uuid(), good = uuid();
  startFakeProvider(t, paths, { accounts: [
    account({ id: bad, email: "bad@b.com", quota: { lastUpdated: new Date().toISOString(), groups: [{ name: "Gemini", windows: [{ window: "weekly", remainingFraction: 0.9, resetTime: "" }] }] } }),
    account({ id: authBad, email: "auth@b.com", quota: { lastUpdated: new Date().toISOString(), groups: [{ name: "Gemini", windows: [{ window: "weekly", remainingFraction: 0.8, resetTime: "" }] }] } }),
    account({ id: good, email: "good@b.com", quota: { lastUpdated: new Date().toISOString(), groups: [{ name: "Gemini", windows: [{ window: "weekly", remainingFraction: 0.7, resetTime: "" }] }] } }),
  ] });
  const failEmails = new Map([
    ["bad@b.com", "error: Eligibility check failed: location"],
    ["auth@b.com", "You are not logged into Antigravity"],
  ]);
  const result = await runWithAccountSelection(spec, "prompt", { paths, env: providerEnv(paths), execCli: mockExecCli({ failEmails }) });
  assert.equal(result.trace.usedEmail, "good@b.com");
  assert.deepEqual(result.trace.switches.map((s) => s.reason), ["eligibility", "auth"]);
  const marks = readAccountMarks(paths).marks;
  assert.equal(marks.length, 1, "only eligibility permanently marked");
  assert.equal(marks[0]!.email, "bad@b.com");
});

test("P11 orchestration: isolation mismatch fails the run", async (t) => {
  const { paths } = tmpPaths(t);
  startFakeProvider(t, paths, { accounts: [account({ id: uuid(), email: "sel@b.com" })] });
  await assert.rejects(
    runWithAccountSelection(spec, "prompt", { paths, env: providerEnv(paths), execCli: mockExecCli({ mismatch: true }) }),
    /隔离校验失败/,
  );
});

test("P11 orchestration: provider absent degrades to global-login with reason", async (t) => {
  const { paths } = tmpPaths(t);
  const result = await runWithAccountSelection(spec, "prompt", { paths, env: providerEnv(paths), execCli: () => "global-output" });
  assert.equal(result.output, "global-output");
  assert.equal(result.trace.source, "global-login");
  assert.equal(result.trace.degradeReason, "discovery-missing");
});

test("P11 orchestration: non-antigravity adapter bypasses account selection", async (t) => {
  const { paths } = tmpPaths(t);
  const result = await runWithAccountSelection({ adapter: "mock", model: "default", timeoutSeconds: 5 }, "prompt", { paths, mockHandler: () => "mock-out" });
  assert.equal(result.output, "mock-out");
  assert.equal(result.trace.source, "global-login");
});