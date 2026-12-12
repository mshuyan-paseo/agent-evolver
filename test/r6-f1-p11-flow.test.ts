/**
 * fix-r6-20261211 P11 (§13 + §12.3) — layered account-selection coverage:
 * lint repair / reviewer gate / reviewer repair / project evolution / global
 * evolution all select+isolate+mark+switch; run-scoped session reuse; fallback
 * keeps the failed switch history; report/retro/journal wording; degradation
 * triggers; credential signature strings never leak. Fake provider over a real
 * socket/pipe + injected execCli — no real credentials, no real agy.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { resolvePaths, resolveProjectPrivatePaths } from "../dist/paths.js";
import { createDefaultConfig, saveConfig } from "../dist/config.js";
import { enableProject } from "../dist/commands/project.js";
import { loadAccountProvider, providerDiscoveryPath, DEGRADE_LABELS, type ProviderAccount, type Discovery } from "../dist/evolve/account-provider.js";
import { readAccountMarks, accountMarksPath } from "../dist/evolve/account-marks.js";
import { runWithAccountSelection } from "../dist/evolve/account-run.js";
import { runWithOptionalFallback, runLintRepair, runReviewerRepair, runReviewerGate, type AccountSession } from "../dist/evolve/runners.js";
import { runEvolve } from "../dist/evolve/evolver.js";
import { runProjectEvolve } from "../dist/evolve/project-evolver.js";
import { renderEvolutionReport, describeEvolutionFailure, type ReportRun } from "../dist/evolve/report-content.js";
import { writeRetroReport } from "../dist/evolve/global/artifacts.js";
import { appendRunLog, readRunLogs } from "../dist/utils/run-log.js";
import { appendJsonl } from "../dist/utils/fs.js";
import { formatDateInTimezone } from "../dist/utils/time.js";
import type { EvolutionProposal, PackManifest, ProjectEvolutionEntry, RedactedIncident, VersionScorecard } from "../src/types.js";

const uuid = () => crypto.randomUUID();
const TOKEN = "a".repeat(64);
const TOKEN_SIGNATURE_ACCESS = "FAKE_ACCESS_P11_SIGNATURE";
const TOKEN_SIGNATURE_REFRESH = "FAKE_REFRESH_P11_SIGNATURE";

function tmpPaths(t: TestContext) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-p11-flow-"));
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
const weekly = (fraction: number) => ({ lastUpdated: new Date().toISOString(), groups: [{ name: "Gemini", windows: [
  { window: "weekly", remainingFraction: fraction, resetTime: "" },
] }] });

interface FakeProvider { close: () => void; setAccounts: (a: ProviderAccount[]) => void; }

/** Real socket/pipe fake provider (F3-p11 §3.1 conventions); signature fake tokens. */
function startFakeProvider(t: TestContext, paths: ReturnType<typeof resolvePaths>, opts: {
  accounts?: ProviderAccount[]; version?: number;
} = {}): FakeProvider {
  const isWin = process.platform === "win32";
  const rand = crypto.randomBytes(4).toString("hex");
  const address = isWin ? `\\\\.\\pipe\\p11-flow-${process.pid}-${rand}` : path.join(os.tmpdir(), `p11-flow-${process.pid}-${rand}.sock`);
  let accounts = opts.accounts ?? [];
  const credentials = new Map(accounts.map((a) => [a.id, {
    token: { access_token: TOKEN_SIGNATURE_ACCESS + "_" + a.id, token_type: "Bearer", refresh_token: TOKEN_SIGNATURE_REFRESH + "_" + a.id, expiry: "2026-12-12T04:00:00.000000Z", expires_in: 3599 },
    auth_method: "consumer", id_token_email: a.email,
  }]));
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
          reply({ currentAccountId: accounts.find((a) => a.isCurrent)?.id ?? null, accounts: accounts.filter((a) => (msg.ids ?? []).includes(a.id)) });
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
  const discoveryDir = path.dirname(providerDiscoveryPath({ ...process.env, PASEO_HOME: path.join(paths.homeDir, ".paseo") }));
  fs.mkdirSync(discoveryDir, { recursive: true });
  const discoveryPath = path.join(discoveryDir, "account-provider.json");
  const discovery: Discovery = { contractVersion: opts.version ?? 1, transport: isWin ? "pipe" : "unix", address, token: TOKEN, pid: process.pid, startedAt: new Date().toISOString() };
  fs.writeFileSync(discoveryPath, JSON.stringify(discovery));
  const close = () => { try { server.close(); } catch {} try { fs.rmSync(discoveryPath, { force: true }); } catch {} };
  t.after(close);
  return { close, setAccounts: (a) => { accounts = a; } };
}

function providerEnv(paths: ReturnType<typeof resolvePaths>) {
  return { ...process.env, PASEO_HOME: path.join(paths.homeDir, ".paseo") };
}

/** Integration tests run the real evolve flow: point PASEO_HOME at the temp discovery. */
function useProviderEnv(t: TestContext, paths: ReturnType<typeof resolvePaths>) {
  const original = process.env.PASEO_HOME;
  process.env.PASEO_HOME = path.join(paths.homeDir, ".paseo");
  t.after(() => { if (original === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = original; });
}

const spec = { adapter: "antigravity-cli" as const, model: "default", timeoutSeconds: 5 };

/** Injected CLI executor: writes the isolation cli.log, optionally fails per account. */
function mockExecCli(scenario: { output?: string; failEmails?: Map<string, string>; used?: string[] }) {
  return (_cmd: string, _args: string[], execOpts: any) => {
    const cwd = execOpts.cwd as string;
    const tokenFile = path.join(cwd, ".gemini", "antigravity-cli", "antigravity-oauth-token");
    const token = JSON.parse(fs.readFileSync(tokenFile, "utf8"));
    const email = token.id_token_email as string;
    scenario.used?.push(email);
    const logDir = path.join(cwd, ".gemini", "antigravity-cli", "log");
    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(path.join(logDir, "cli-x.log"), `applyAuthResult: email=${email}, authMethod=consumer\n`);
    const fail = scenario.failEmails?.get(email);
    if (fail) throw Object.assign(new Error("exit 1"), { status: 1, stderr: fail });
    return scenario.output ?? "evolution-output";
  };
}

const noChangeProposal: EvolutionProposal = {
  analysisSummary: "Fixture summary", l0ToL3Findings: [],
  selfCritiquePass: { overfittingRisk: "low", sideEffectRisk: "low", leakageCheckPassed: true, notes: "fixture" },
  bumpLevel: "none", changelogBullets: [], principleChanges: [], skillUpdates: [],
};
const manifest: PackManifest = {
  schemaVersion: 1, packVersion: "1.0.0", updatedAt: "2026-12-01T00:00:00Z",
  coreBudget: { maxChineseChars: 2000, maxPrinciples: 14, maxBytes: 10000 },
  principles: [], skills: [], changelogSummary: "fixture",
};
const scorecard: VersionScorecard = {
  date: "2026-12-12", activeVersion: "1.0.0", totalSessionsScanned: 4, totalArcsScanned: 3, totalIncidents: 2,
  reach: { deployedTargets: [], sessionsAttributedToLatest: 3, sessionsAttributedToOlder: 1, sessionsUnattributed: 0 },
  positiveEfficacy: { mistakeClassCounts: {}, highSeverityCount: 0 },
  negativeSideEffects: { userCorrectionCount: 0, overrideFrictionByPrinciple: {} },
  verdicts: [], rollbackDecision: { shouldRollback: false, tier: "none", targetVersion: null, offendingPrincipleIds: [], reason: "" },
};
const ELIGIBILITY_STDERR = "error: Eligibility check failed: location";
const AUTH_STDERR = "You are not logged into Antigravity";

// ---- repair / reviewer paths select accounts (§13) ----

test("P11 lint repair selects an account; eligibility marks + switches to the next", async (t) => {
  const { paths } = tmpPaths(t);
  const bad = uuid(), good = uuid();
  startFakeProvider(t, paths, { accounts: [
    account({ id: bad, email: "bad@b.com", quota: weekly(0.9) }),
    account({ id: good, email: "good@b.com", quota: weekly(0.7) }),
  ] });
  const used: string[] = [];
  const repair = await runLintRepair({ primary: spec, fallback: null, reviewer: null }, {
    mode: "daily", date: "2026-12-12", originalProposal: noChangeProposal,
    lintIssues: [{ severity: "error", code: "BUDGET", message: "over budget", file: "CORE.md" }],
    coreMarkdown: "# CORE", manifest,
  }, { paths, env: providerEnv(paths), runId: "2026-12-12", execCli: mockExecCli({ output: JSON.stringify({ principleChanges: [] }), failEmails: new Map([["bad@b.com", ELIGIBILITY_STDERR]]), used }) });
  assert.deepEqual(used, ["bad@b.com", "good@b.com"]);
  assert.equal(repair.accountTrace?.usedEmail, "good@b.com");
  assert.deepEqual(repair.accountTrace?.switches.map((s) => s.reason), ["eligibility"]);
  const marks = readAccountMarks(paths).marks;
  assert.equal(marks.length, 1);
  assert.equal(marks[0]!.email, "bad@b.com");
  assert.equal(marks[0]!.runId, "2026-12-12");
});

test("P11 reviewer repair selects an account and records the trace", async (t) => {
  const { paths } = tmpPaths(t);
  const id = uuid();
  startFakeProvider(t, paths, { accounts: [account({ id, email: "rev@b.com" })] });
  const revision = await runReviewerRepair({ primary: spec, fallback: null, reviewer: null }, {
    mode: "daily", date: "2026-12-12", scope: "global", originalProposal: noChangeProposal,
    reviewerFeedback: { approved: false, blockingIssues: ["missing evidence"], warnings: [], notes: "" },
    coreMarkdown: "# CORE", manifest,
  }, { paths, env: providerEnv(paths), runId: "2026-12-12", execCli: mockExecCli({ output: JSON.stringify(noChangeProposal) }) });
  assert.equal(revision.accountTrace?.source, "provider");
  assert.equal(revision.accountTrace?.usedEmail, "rev@b.com");
});

test("P11 reviewer gate selects an account; eligibility failure marks and fails closed", async (t) => {
  const { paths } = tmpPaths(t);
  const bad = uuid(), good = uuid();
  const provider = startFakeProvider(t, paths, { accounts: [
    account({ id: bad, email: "rbad@b.com", quota: weekly(0.9) }),
    account({ id: good, email: "rgood@b.com", quota: weekly(0.8) }),
  ] });
  const config = createDefaultConfig(paths, { detectRunner: false });
  config.runner.reviewer = spec;
  const used: string[] = [];
  const feedback = await runReviewerGate(config, () => "review prompt", {
    paths, env: providerEnv(paths), runId: "2026-12-12",
    execCli: mockExecCli({ output: JSON.stringify({ approved: true, blockingIssues: [], warnings: [], notes: "ok" }), used }),
  });
  assert.equal(feedback?.approved, true);
  assert.deepEqual(used, ["rbad@b.com"]);
  // Now make the selected account fail eligibility: mark + switch, then approve.
  provider.setAccounts([
    account({ id: bad, email: "rbad@b.com", quota: weekly(0.9) }),
    account({ id: good, email: "rgood@b.com", quota: weekly(0.8) }),
  ]);
  const used2: string[] = [];
  const feedback2 = await runReviewerGate(config, () => "review prompt", {
    paths, env: providerEnv(paths), runId: "2026-12-12",
    execCli: mockExecCli({ output: JSON.stringify({ approved: true, blockingIssues: [], warnings: [], notes: "ok" }), failEmails: new Map([["rbad@b.com", ELIGIBILITY_STDERR]]), used: used2 }),
  });
  assert.equal(feedback2?.approved, true);
  assert.deepEqual(used2, ["rbad@b.com", "rgood@b.com"]);
  assert.equal(readAccountMarks(paths).marks[0]!.email, "rbad@b.com");
});

test("P11 run-scoped session reuses the successful account for later repairs", async (t) => {
  const { paths } = tmpPaths(t);
  const a = uuid(), b = uuid();
  const provider = startFakeProvider(t, paths, { accounts: [account({ id: a, email: "first@b.com", quota: weekly(0.5) })] });
  const accountSession: AccountSession = {};
  const used: string[] = [];
  const main = await runWithOptionalFallback({ primary: spec, fallback: null }, "prompt", {
    paths, env: providerEnv(paths), accountSession, runId: "2026-12-12", execCli: mockExecCli({ used }),
  });
  assert.equal(main.accountTrace?.usedEmail, "first@b.com");
  // A higher-quota account appears; the repair must STILL prefer the successful one.
  provider.setAccounts([
    account({ id: a, email: "first@b.com", quota: weekly(0.5) }),
    account({ id: b, email: "higher@b.com", quota: weekly(0.95) }),
  ]);
  const repair = await runLintRepair({ primary: spec, fallback: null, reviewer: null }, {
    mode: "daily", date: "2026-12-12", originalProposal: noChangeProposal,
    lintIssues: [{ severity: "error", code: "BUDGET", message: "over budget", file: "CORE.md" }],
    coreMarkdown: "# CORE", manifest,
  }, { paths, env: providerEnv(paths), accountSession, runId: "2026-12-12", execCli: mockExecCli({ output: JSON.stringify({ principleChanges: [] }), used }) });
  assert.equal(repair.accountTrace?.usedEmail, "first@b.com");
  assert.deepEqual(used, ["first@b.com", "first@b.com"]);
});

test("P11 all accounts fail: fallback keeps the switch history in the trace", async (t) => {
  const { paths } = tmpPaths(t);
  const ids = [uuid(), uuid(), uuid()];
  const emails = ["one@b.com", "two@b.com", "three@b.com"];
  startFakeProvider(t, paths, { accounts: ids.map((id, i) => account({ id, email: emails[i]!, quota: weekly(0.9 - i * 0.1) })) });
  const failEmails = new Map(emails.map((e) => [e, ELIGIBILITY_STDERR]));
  const result = await runWithOptionalFallback({ primary: spec, fallback: { adapter: "mock", model: "m", timeoutSeconds: 5 } }, "prompt", {
    paths, env: providerEnv(paths), mockHandler: () => "fallback-output", execCli: mockExecCli({ failEmails }),
  });
  assert.equal(result.output, "fallback-output");
  assert.equal(result.usedFallback, true);
  assert.equal(result.accountTrace?.source, "provider");
  assert.equal(result.accountTrace?.usedEmail, undefined);
  assert.deepEqual(result.accountTrace?.switches.map((s) => s.email), emails);
  assert.equal(readAccountMarks(paths).marks.length, 3);
});

test("P11 all accounts fail without fallback: failure description carries the switch history", async (t) => {
  const { paths } = tmpPaths(t);
  const id = uuid();
  startFakeProvider(t, paths, { accounts: [account({ id, email: "only@b.com" })] });
  try {
    await runWithOptionalFallback({ primary: spec, fallback: null }, "prompt", {
      paths, env: providerEnv(paths), execCli: mockExecCli({ failEmails: new Map([["only@b.com", ELIGIBILITY_STDERR]]) }),
    });
    assert.fail("expected failure");
  } catch (error) {
    const failure = describeEvolutionFailure(error);
    assert.match(failure.optionalHint ?? "", /本次 agy 换号轨迹：only@b\.com（资格失败，已永久标记）/);
  }
});

// ---- degradation triggers (§2.1) ----

test("P11 degradation triggers: pid-dead / connect-failed / version-mismatch / discovery-invalid", async (t) => {
  const { base, paths } = tmpPaths(t);
  const env = providerEnv(paths);
  const discoveryPath = providerDiscoveryPath(env);
  fs.mkdirSync(path.dirname(discoveryPath), { recursive: true });
  const write = (over: Partial<Discovery>) => fs.writeFileSync(discoveryPath, JSON.stringify({
    contractVersion: 1, transport: process.platform === "win32" ? "pipe" : "unix",
    address: process.platform === "win32" ? `\\\\.\\pipe\\p11-dead-${process.pid}` : path.join(base, "dead.sock"),
    token: TOKEN, pid: process.pid, startedAt: new Date().toISOString(), ...over,
  }));
  write({ pid: 999999 });
  assert.deepEqual(await loadAccountProvider({ env, timeoutMs: 1000 }), { mode: "global-login", reason: "pid-dead" });
  write({});
  assert.deepEqual(await loadAccountProvider({ env, timeoutMs: 1000 }), { mode: "global-login", reason: "connect-failed" });
  write({ contractVersion: 2 });
  assert.deepEqual(await loadAccountProvider({ env, timeoutMs: 1000 }), { mode: "global-login", reason: "version-mismatch" });
  fs.writeFileSync(discoveryPath, "{not valid JSON");
  assert.deepEqual(await loadAccountProvider({ env, timeoutMs: 1000 }), { mode: "global-login", reason: "discovery-invalid" });
  fs.rmSync(discoveryPath);
  assert.deepEqual(await loadAccountProvider({ env, timeoutMs: 1000 }), { mode: "global-login", reason: "discovery-missing" });
});

// ---- global evolution integration ----

function globalFixture(t: TestContext) {
  const { paths } = tmpPaths(t);
  const config = createDefaultConfig(paths, { detectRunner: false });
  config.schedule.timezone = "Asia/Shanghai";
  config.paseo.enabled = "off";
  config.sources.enabled = ["claude"];
  config.runner.primary = spec;
  config.publish.autoGitCommitTag = false;
  config.publish.autoGitPush = false;
  fs.mkdirSync(paths.defaultPackRepo, { recursive: true });
  fs.writeFileSync(path.join(paths.defaultPackRepo, "manifest.json"), JSON.stringify(manifest));
  fs.writeFileSync(path.join(paths.defaultPackRepo, "CORE.md"), "# Global methodology\n");
  saveConfig(paths, config);
  const date = formatDateInTimezone(new Date(), config.schedule.timezone);
  const incident: RedactedIncident = {
    id: "p11-global-incident", date, arcId: "p11-arc", sources: ["claude"], sessionIds: ["s1"],
    effectiveVersion: "1.0.0", signalType: "MANUAL_RECORD", severity: "high",
    inferredMistakeClass: "unverified-completion", summary: "Claimed done without verification",
    contextExcerpt: "check the result", createdAt: new Date().toISOString(), occurredAt: new Date().toISOString(),
    scope: "global",
  };
  appendJsonl(path.join(paths.incidentsDir, date + ".jsonl"), incident);
  return { paths, config, date };
}

test("P11 global evolve selects an account; retro + result carry the trace", async (t) => {
  const { paths, config, date } = globalFixture(t);
  useProviderEnv(t, paths);
  const id = uuid();
  startFakeProvider(t, paths, { accounts: [account({ id, email: "global@b.com" })] });
  const result = await runEvolve(config, paths, {
    mode: "daily", force: true, skipCollect: true,
    execCli: mockExecCli({ output: JSON.stringify(noChangeProposal) }),
  });
  assert.equal(result.action, "no_change");
  assert.equal(result.accountTrace?.source, "provider");
  assert.equal(result.accountTrace?.usedEmail, "global@b.com");
  const retro = fs.readFileSync(path.join(paths.retrosDir, date + "-daily.md"), "utf8");
  assert.match(retro, /## 账号使用/);
  assert.match(retro, /所用账号：global@b\.com/);
});

test("P11 global evolve eligibility failure marks + switches; retro shows the trajectory", async (t) => {
  const { paths, config, date } = globalFixture(t);
  useProviderEnv(t, paths);
  const bad = uuid(), good = uuid();
  startFakeProvider(t, paths, { accounts: [
    account({ id: bad, email: "gbad@b.com", quota: weekly(0.9) }),
    account({ id: good, email: "ggood@b.com", quota: weekly(0.7) }),
  ] });
  const result = await runEvolve(config, paths, {
    mode: "daily", force: true, skipCollect: true,
    execCli: mockExecCli({ output: JSON.stringify(noChangeProposal), failEmails: new Map([["gbad@b.com", ELIGIBILITY_STDERR]]) }),
  });
  assert.equal(result.accountTrace?.usedEmail, "ggood@b.com");
  assert.deepEqual(result.accountTrace?.switches.map((s) => s.reason), ["eligibility"]);
  assert.equal(readAccountMarks(paths).marks[0]!.email, "gbad@b.com");
  const retro = fs.readFileSync(path.join(paths.retrosDir, date + "-daily.md"), "utf8");
  assert.match(retro, /换号轨迹：gbad@b\.com（资格失败，已永久标记）/);
});

test("P11 global evolve without provider degrades explicitly in result + retro", async (t) => {
  const { paths, config, date } = globalFixture(t);
  useProviderEnv(t, paths);
  const result = await runEvolve(config, paths, {
    mode: "daily", force: true, skipCollect: true,
    execCli: () => JSON.stringify(noChangeProposal),
  });
  assert.equal(result.accountTrace?.source, "global-login");
  assert.equal(result.accountTrace?.degradeReason, "discovery-missing");
  const retro = fs.readFileSync(path.join(paths.retrosDir, date + "-daily.md"), "utf8");
  assert.match(retro, /来源：全局登录（降级）/);
  assert.ok(retro.includes(DEGRADE_LABELS["discovery-missing"]));
});

// ---- project evolution integration (§13: project-evolver.ts:502 covered) ----

const PROJECT_GLOBAL_BLOCK = "<!-- AGENT-METHODOLOGY:BEGIN -->\nExisting global guidance.\n<!-- AGENT-METHODOLOGY:END -->";

function projectFixture(t: TestContext) {
  const { base: tmp, paths } = tmpPaths(t);
  const config = createDefaultConfig(paths, { detectRunner: false });
  config.schedule.timezone = "Asia/Shanghai";
  config.paseo.enabled = "off";
  config.sources.enabled = ["claude"];
  config.runner.primary = spec;
  config.publish.autoGitCommitTag = false;
  config.publish.autoGitPush = false;
  fs.mkdirSync(paths.defaultPackRepo, { recursive: true });
  fs.writeFileSync(path.join(paths.defaultPackRepo, "manifest.json"), JSON.stringify(manifest));
  fs.writeFileSync(path.join(paths.defaultPackRepo, "CORE.md"), "# Global methodology\n");
  saveConfig(paths, config);
  const root = path.join(tmp, "project");
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "AGENTS.md"), "# User rules\n\nKeep this prose.\n\n" + PROJECT_GLOBAL_BLOCK + "\n");
  const enabled = enableProject(config, paths, { dir: fs.realpathSync(root), publishMode: "auto" });
  const date = formatDateInTimezone(new Date(), config.schedule.timezone);
  const privatePaths = resolveProjectPrivatePaths(paths, enabled.project.id);
  const incident: RedactedIncident = {
    id: "p11-project-evidence", date, arcId: "p11-project-arc", sources: ["claude"], sessionIds: ["ps1"],
    effectiveVersion: "1.0.0", signalType: "MANUAL_RECORD", severity: "high",
    inferredMistakeClass: "verify-current-result", summary: "The result was not verified",
    contextExcerpt: "Check the current result", createdAt: new Date().toISOString(), occurredAt: new Date().toISOString(),
    scope: "project", projectId: enabled.project.id, projectRoot: enabled.project.rootPath,
  };
  appendJsonl(path.join(privatePaths.incidentsDir, date + ".jsonl"), incident);
  return { paths, config: enabled.config, project: enabled.project, date, privatePaths };
}

test("P11 project evolve selects an account; result + retro carry the trace", async (t) => {
  const { paths, config, project, date, privatePaths } = projectFixture(t);
  useProviderEnv(t, paths);
  const id = uuid();
  startFakeProvider(t, paths, { accounts: [account({ id, email: "proj@b.com" })] });
  const patch: EvolutionProposal = {
    ...noChangeProposal, bumpLevel: "patch",
    principleChanges: [{
      id: "PP-TEST-01", action: "add", title: "核验订单结果", domain: "verification",
      targetMistakeClass: "verify-current-result", playbook: "project-verify",
      trigger: "订单状态变化时", actionText: "先核验 src/orders/checkout.ts 的业务结果",
      antiPattern: "单凭进程存活宣称成功", selfCheck: "是否核验独立结果？",
    }],
    skillUpdates: [{
      name: "project-verify", description: "Verify the business outcome of project changes",
      appendSectionMarkdown: "## Check the order result\n\nInspect src/orders/checkout.ts before claiming completion.",
    }],
  };
  const result = await runProjectEvolve(config, paths, project, {
    mode: "daily", skipCollect: true, force: true,
    execCli: mockExecCli({ output: JSON.stringify(patch) }),
  });
  assert.equal(result.action, "published", JSON.stringify(result.lint));
  assert.equal(result.accountTrace?.source, "provider");
  assert.equal(result.accountTrace?.usedEmail, "proj@b.com");
  const retro = fs.readFileSync(path.join(privatePaths.retrosDir, date + "-daily.md"), "utf8");
  assert.match(retro, /## 账号使用/);
  assert.match(retro, /所用账号：proj@b\.com/);
});

test("P11 project evolve eligibility failure marks + switches before publishing", async (t) => {
  const { paths, config, project } = projectFixture(t);
  useProviderEnv(t, paths);
  const bad = uuid(), good = uuid();
  startFakeProvider(t, paths, { accounts: [
    account({ id: bad, email: "pbad@b.com", quota: weekly(0.9) }),
    account({ id: good, email: "pgood@b.com", quota: weekly(0.7) }),
  ] });
  const result = await runProjectEvolve(config, paths, project, {
    mode: "daily", skipCollect: true, force: true,
    execCli: mockExecCli({ output: JSON.stringify(noChangeProposal), failEmails: new Map([["pbad@b.com", ELIGIBILITY_STDERR]]) }),
  });
  assert.equal(result.action, "no_change");
  assert.equal(result.accountTrace?.usedEmail, "pgood@b.com");
  assert.deepEqual(result.accountTrace?.switches.map((s) => s.reason), ["eligibility"]);
  assert.equal(readAccountMarks(paths).marks[0]!.email, "pbad@b.com");
});

// ---- report / retro / journal wording + credential zero-leak ----

const baseReport: ReportRun = {
  createdAt: new Date("2026-12-12T03:00:00Z"), timezone: "UTC", mode: "daily", scope: "global",
  trigger: "cli", version: "1.0.0", projects: [],
};
const resultFixture = (action: "no_change" | "published") => ({
  action, status: action, date: "2026-12-12", retroPath: "fixture", scorecard,
});

test("P11 report account section: provider wording, switches, cached quota; tokens never appear", () => {
  const global = {
    ...resultFixture("no_change"),
    accountTrace: {
      source: "provider" as const, usedEmail: "run@b.com", quotaSource: "cached" as const,
      switches: [
        { email: "bad@b.com", reason: "eligibility" },
        { email: "auth@b.com", reason: "auth" },
        { email: "gone@b.com", reason: "not-found" },
      ],
    },
  };
  const { markdown } = renderEvolutionReport({ ...baseReport, global });
  assert.match(markdown, /## 账号使用/);
  assert.match(markdown, /来源：账号插件接口（provider）。所用账号：run@b\.com。/);
  assert.match(markdown, /额度数据：缓存值（cached，刷新超时，已注明）。/);
  assert.match(markdown, /换号轨迹：bad@b\.com（资格失败，已永久标记） → auth@b\.com（凭据失效，请在账号插件重新登录） → gone@b\.com（本次不可用，跳过）。/);
  assert.ok(!markdown.includes(TOKEN_SIGNATURE_ACCESS) && !markdown.includes(TOKEN_SIGNATURE_REFRESH));
});

test("P11 report account section: degradation reason is explicit; project traces render with prefixes", () => {
  const degraded = {
    ...resultFixture("no_change"),
    accountTrace: { source: "global-login" as const, degradeReason: "discovery-missing" as const, quotaSource: "none" as const, switches: [] },
  };
  const markdown = renderEvolutionReport({ ...baseReport, global: degraded }).markdown;
  assert.ok(markdown.includes(DEGRADE_LABELS["discovery-missing"]));
  // global + project both traced → each prefixed with its name.
  const project = {
    ...resultFixture("published"),
    accountTrace: { source: "provider" as const, usedEmail: "pj@b.com", quotaSource: "live" as const, switches: [] },
  };
  const both = renderEvolutionReport({
    ...baseReport, scope: "all", global: degraded,
    projects: [{ projectName: "Project One", result: project }],
  }).markdown;
  assert.match(both, /全局：来源：全局登录（降级）/);
  assert.match(both, /Project One：来源：账号插件接口（provider）。所用账号：pj@b\.com。/);
});

test("P11 retro account section: degraded wording from the shared renderer", (t) => {
  const { paths } = tmpPaths(t);
  const retroPath = path.join(paths.privateDir, "retro.md");
  writeRetroReport(retroPath, {
    date: "2026-12-12", mode: "daily", action: "published", scorecard, note: "fixture",
    runnerUsed: "antigravity-cli/default",
    accountTrace: { source: "global-login", degradeReason: "pid-dead", quotaSource: "none", switches: [{ email: "x@b.com", reason: "quota" }] },
  });
  const retro = fs.readFileSync(retroPath, "utf8");
  assert.match(retro, /## 账号使用/);
  assert.ok(retro.includes(DEGRADE_LABELS["pid-dead"]));
  assert.match(retro, /换号轨迹：x@b\.com（额度不足，换号）/);
});

test("P11 journal stores the account trace in run-log details (no tokens)", (t) => {
  const { paths } = tmpPaths(t);
  const config = createDefaultConfig(paths, { detectRunner: false });
  const trace = { source: "provider" as const, usedEmail: "j@b.com", quotaSource: "live" as const, switches: [{ email: "old@b.com", reason: "quota" }] };
  appendRunLog(paths, config, {
    command: "evolve", action: "daily", scope: "global", trigger: "cli",
    startedAt: "2026-12-12T03:00:00.000Z", finishedAt: "2026-12-12T03:01:00.000Z", durationMs: 60000,
    status: "ok", summary: "Evolution: no_change", details: { accountTrace: trace },
  });
  const { entries } = readRunLogs(paths, { command: "evolve" });
  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0]!.details?.accountTrace, trace);
  assert.ok(!JSON.stringify(entries[0]).includes(TOKEN_SIGNATURE_ACCESS));
});

test("P11/R1 O7 plugin/core twin consistency: labels, discovery formula and marks BEHAVIOR matrix", async (t) => {
  const coreSrc = fs.readFileSync(path.resolve(import.meta.dirname, "../src/evolve/account-provider.ts"), "utf8");
  const pluginSrc = fs.readFileSync(path.resolve(import.meta.dirname, "../paseo-plugin/server/account-marks.ts"), "utf8");
  const extractLabels = (src: string, name: string): Record<string, string> => {
    const start = src.indexOf(name);
    assert.ok(start >= 0, name + " must exist");
    const end = src.indexOf("};", start);
    assert.ok(end > start, name + " must be an object literal");
    const entries = [...src.slice(start, end).matchAll(/"([a-z-]+)":\s*"([^"]+)"/g)].map((m) => [m[1]!, m[2]!]);
    assert.ok(entries.length >= 7, "all seven degradation reasons must be extracted");
    return Object.fromEntries(entries);
  };
  assert.deepEqual(extractLabels(pluginSrc, "ACCOUNT_DEGRADE_LABELS"), extractLabels(coreSrc, "DEGRADE_LABELS"));
  for (const src of [coreSrc, pluginSrc]) {
    assert.ok(src.includes('typeof env.PASEO_HOME === "string" ? env.PASEO_HOME.trim() : ""'), "PASEO_HOME trim formula must match");
    assert.ok(src.includes('value.startsWith("~/") || value.startsWith("~\\\\")'), "tilde expansion must match");
    assert.ok(src.includes('"plugin-data", "antigravity-accounts", "account-provider.json"'), "discovery subpath must match");
    assert.ok(src.includes('fs.existsSync(') && src.includes('"discovery-invalid"'), "missing/invalid distinction must match");
  }
  const coreMarks = fs.readFileSync(path.resolve(import.meta.dirname, "../src/evolve/account-marks.ts"), "utf8");
  assert.ok(coreMarks.includes('"agy-account-marks.json"') && pluginSrc.includes('"agy-account-marks.json"'), "marks file name must match");
  assert.ok(coreMarks.includes('"agy-account-marks.lock"') && pluginSrc.includes('"agy-account-marks.lock"'),
    "R1 B1: both sides must lock the SAME dedicated agy-account-marks.lock file");

  // R1 O7: upgrade from substring assertions to a BEHAVIORAL deepEqual matrix —
  // the core (dist) and the plugin (self-contained server module, loaded at
  // runtime via Node type stripping) must accept/reject exactly the same data.
  const plugin = await import(pathToFileURL(path.resolve(import.meta.dirname, "../paseo-plugin/server/account-marks.ts")).href);
  const { paths } = tmpPaths(t);
  const file = accountMarksPath(paths);
  assert.equal(plugin.accountMarksFile(paths.evolverHome), file, "both sides must address the same marks file");
  assert.equal(plugin.accountMarksLockFile(paths.evolverHome), path.join(paths.privateDir, "agy-account-marks.lock"),
    "both sides must address the same lock file");
  const full = { accountId: uuid(), email: "twin@b.com", reason: "eligibility", detail: "Eligibility check failed", markedAt: "2026-12-12T03:00:00.000Z", runId: "2026-12-12" };
  const lease = { accountId: full.accountId, pid: process.pid, startedAt: new Date().toISOString() };
  const omit = (key: string) => { const copy: Record<string, unknown> = { ...full }; delete copy[key]; return copy; };
  const scenarios: Array<{ name: string; marks: unknown[]; leases: unknown[]; wantMarks: unknown[]; wantLeases: unknown[] }> = [
    { name: "normal mark + lease", marks: [full], leases: [lease], wantMarks: [full], wantLeases: [lease] },
    { name: "missing detail", marks: [omit("detail")], leases: [], wantMarks: [], wantLeases: [] },
    { name: "missing markedAt", marks: [omit("markedAt")], leases: [], wantMarks: [], wantLeases: [] },
    { name: "missing runId", marks: [omit("runId")], leases: [], wantMarks: [], wantLeases: [] },
    { name: "missing email", marks: [omit("email")], leases: [], wantMarks: [], wantLeases: [] },
    { name: "missing accountId", marks: [omit("accountId")], leases: [], wantMarks: [], wantLeases: [] },
    { name: "wrong reason", marks: [{ ...full, reason: "auth" }], leases: [], wantMarks: [], wantLeases: [] },
    { name: "non-string accountId", marks: [{ ...full, accountId: 123 }], leases: [], wantMarks: [], wantLeases: [] },
    { name: "non-string detail", marks: [{ ...full, detail: null }], leases: [], wantMarks: [], wantLeases: [] },
    { name: "null / primitive entries", marks: [null, "mark", 7], leases: [null, 7], wantMarks: [], wantLeases: [] },
    { name: "mixed valid + invalid", marks: [full, { ...full, accountId: uuid(), reason: "auth" }, null], leases: [{ bad: true }, lease], wantMarks: [full], wantLeases: [lease] },
    { name: "invalid lease shapes", marks: [], leases: [{ accountId: "x", pid: 1.5, startedAt: "s" }, { accountId: "x", pid: 1, startedAt: 5 }, { accountId: 9, pid: 1, startedAt: "s" }], wantMarks: [], wantLeases: [] },
    { name: "absent arrays default empty", marks: [], leases: [], wantMarks: [], wantLeases: [] },
  ];
  for (const s of scenarios) {
    const content = s.name === "absent arrays default empty" ? "{}" : JSON.stringify({ marks: s.marks, leases: s.leases });
    fs.writeFileSync(file, content);
    const core = readAccountMarks(paths);
    const plug = plugin.readAccountMarksFile(file);
    assert.deepEqual(core.marks, plug.marks, s.name + ": core/plugin marks must behave identically");
    assert.deepEqual(core.leases, plug.leases, s.name + ": core/plugin leases must behave identically");
    assert.deepEqual(core.marks, s.wantMarks, s.name + ": expected marks");
    assert.deepEqual(core.leases, s.wantLeases, s.name + ": expected leases");
  }
  // R1 O6: corrupt / invalid-type files fail CLOSED on BOTH sides, bytes preserved.
  for (const bad of ["{bad json", "[]", "null", '"str"', '{"marks": "x", "leases": []}', '{"marks": [], "leases": {}}']) {
    fs.writeFileSync(file, bad);
    assert.throws(() => readAccountMarks(paths), /fail-closed/, "core must reject: " + bad);
    assert.throws(() => plugin.readAccountMarksFile(file), /fail-closed/, "plugin must reject: " + bad);
    assert.equal(fs.readFileSync(file, "utf8"), bad, "corrupt content must never be overwritten");
  }
  // Missing file means empty on both sides.
  fs.rmSync(file, { force: true });
  assert.deepEqual(readAccountMarks(paths), { marks: [], leases: [] });
  assert.deepEqual(plugin.readAccountMarksFile(file), { marks: [], leases: [] });
});

test("P11 end-to-end credential zero-leak: report, retro and journal never contain token signatures", async (t) => {
  const { paths, config, date } = globalFixture(t);
  useProviderEnv(t, paths);
  const bad = uuid(), good = uuid();
  startFakeProvider(t, paths, { accounts: [
    account({ id: bad, email: "zbad@b.com", quota: weekly(0.9) }),
    account({ id: good, email: "zgood@b.com", quota: weekly(0.7) }),
  ] });
  const result = await runEvolve(config, paths, {
    mode: "daily", force: true, skipCollect: true,
    execCli: mockExecCli({ output: JSON.stringify(noChangeProposal), failEmails: new Map([["zbad@b.com", ELIGIBILITY_STDERR]]) }),
  });
  const report = renderEvolutionReport({ ...baseReport, global: result }).markdown;
  const retro = fs.readFileSync(path.join(paths.retrosDir, date + "-daily.md"), "utf8");
  const journal = JSON.stringify(readRunLogs(paths, {}));
  for (const text of [report, retro, journal]) {
    assert.ok(!text.includes(TOKEN_SIGNATURE_ACCESS), "access token signature leaked");
    assert.ok(!text.includes(TOKEN_SIGNATURE_REFRESH), "refresh token signature leaked");
    assert.ok(!text.includes(TOKEN), "discovery token leaked");
  }
  assert.match(report, /所用账号：zgood@b\.com/);
});
