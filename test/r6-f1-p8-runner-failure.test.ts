/**
 * fix-r6-20261211 P8 items 1-3,5,6 — centralized runner-failure classification,
 * eligibility report wording + account attribution, agy absolute-path resolution,
 * and non-transient-only fallback. (Item 4 EPERM backoff: r3-f1-rename-retry.test.ts.)
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { resolvePaths } from "../dist/paths.js";
import {
  classifyRunnerFailure, RUNNER_FAILURE_GUIDANCE, runnerProcessError,
  getRunnerFailureClassification, setRunnerFailureAccount, isTransientRunnerFailure,
} from "../dist/evolve/runner-diagnostics.js";
import { describeEvolutionFailure } from "../dist/evolve/report-content.js";
import { resolveAgyExecutable, resolveAgyAccount, resolveAgyCommand, agyCliLogDir } from "../dist/utils/agy-resolve.js";
import { runWithOptionalFallback } from "../dist/evolve/runners.js";
import { writeJsonAtomic } from "../dist/utils/fs.js";

function tmpPaths(t: TestContext) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-p8-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const home = path.join(base, "home");
  fs.mkdirSync(home, { recursive: true });
  return resolvePaths({ homeDir: home, evolverHome: path.join(base, "data") });
}

// ---- item 1: classification (one case per category) ----
test("P8 classifyRunnerFailure covers all eight categories", () => {
  assert.equal(classifyRunnerFailure({ code: "ENOENT", exitCode: null, stderrTail: "" }), "command_not_found");
  assert.equal(classifyRunnerFailure({ code: "EACCES", exitCode: null, stderrTail: "" }), "permission");
  assert.equal(classifyRunnerFailure({ exitCode: 1, stderrTail: "error: Eligibility check failed: not available in your location" }), "eligibility");
  assert.equal(classifyRunnerFailure({ exitCode: 1, stderrTail: "W server_oauth.go: Account ineligible: location" }), "eligibility");
  assert.equal(classifyRunnerFailure({ exitCode: 1, stderrTail: "You are not logged into Antigravity." }), "auth");
  assert.equal(classifyRunnerFailure({ exitCode: 1, stderrTail: "your account quota has been exhausted" }), "quota");
  assert.equal(classifyRunnerFailure({ exitCode: 1, stderrTail: "ECONNRESET socket hang up" }), "network");
  assert.equal(classifyRunnerFailure({ code: "ETIMEDOUT", exitCode: null, stderrTail: "" }), "timeout");
  assert.equal(classifyRunnerFailure({ exitCode: 1, stderrTail: "some unexpected failure" }), "unknown");
  // eligibility takes precedence over auth wording
  assert.equal(classifyRunnerFailure({ exitCode: 1, stderrTail: "Eligibility check failed; please sign in again" }), "eligibility");
});

test("P8 guidance marks network/timeout transient and others non-transient", () => {
  assert.equal(RUNNER_FAILURE_GUIDANCE.network.transient, true);
  assert.equal(RUNNER_FAILURE_GUIDANCE.timeout.transient, true);
  for (const c of ["command_not_found", "permission", "eligibility", "auth", "quota", "unknown"] as const) {
    assert.equal(RUNNER_FAILURE_GUIDANCE[c].transient, false, c);
    assert.equal(RUNNER_FAILURE_GUIDANCE[c].fallbackSuitable, true, c);
  }
});

// ---- item 2: report wording + account ----
test("P8 eligibility report uses the exact account wording and never promises auto-retry", () => {
  const err = runnerProcessError("antigravity-cli",
    { status: 1, stderr: "error: Eligibility check failed: Your current account is not eligible for Antigravity, because it is not currently available in your location." }, "prompt");
  setRunnerFailureAccount(err, "fixture-account@example.com");
  const report = describeEvolutionFailure(err);
  assert.match(report.needsAction!, /agy 命令行打印模式的资格检查未通过（账号 fixture-account@example.com）/);
  assert.match(report.needsAction!, /同一账号在 Paseo 会话中可能仍可正常使用/);
  assert.match(report.needsAction!, /在 Antigravity 账号插件中把本机 agy 换到其他账号后补跑/);
  assert.match(report.needsAction!, /runner\.fallback/);
  assert.doesNotMatch(report.autoHandling, /自动重试/);
  assert.equal(getRunnerFailureClassification(err)?.category, "eligibility");
});

test("P8 eligibility report falls back to 当前账号 when account unknown", () => {
  const err = runnerProcessError("antigravity-cli", { status: 1, stderr: "Eligibility check failed" }, "p");
  const report = describeEvolutionFailure(err);
  assert.match(report.needsAction!, /账号 当前账号/);
});

test("P8 transient network failure report promises auto-retry; command-not-found does not", () => {
  const net = runnerProcessError("antigravity-cli", { status: 1, stderr: "ECONNRESET connection reset by peer" }, "fixture evolution prompt");
  assert.match(describeEvolutionFailure(net).autoHandling, /自动重试/);
  assert.equal(isTransientRunnerFailure(net), true);
  const missing = runnerProcessError("antigravity-cli", { code: "ENOENT", status: null, stderr: "" }, "fixture evolution prompt");
  assert.doesNotMatch(describeEvolutionFailure(missing).autoHandling, /自动重试/);
  assert.equal(isTransientRunnerFailure(missing), false);
});

// ---- item 2: account attribution order ----
test("P8 resolveAgyAccount prefers an email in stderr", (t) => {
  const paths = tmpPaths(t);
  assert.equal(resolveAgyAccount(paths, new Date(), "ineligible account foo@example.com"), "foo@example.com");
});

test("P8 resolveAgyAccount reads the single agy cli.log in the run time window", (t) => {
  const paths = tmpPaths(t);
  const dir = agyCliLogDir(paths);
  fs.mkdirSync(dir, { recursive: true });
  const start = new Date(2026, 11, 12, 3, 30, 5);
  fs.writeFileSync(path.join(dir, "cli-20261212_033005.log"),
    "I1212 03:30:05.1 server_oauth.go:314] applyAuthResult: email=fixture-account@example.com, authMethod=consumer\n" +
    "W1212 03:30:07.1 server_oauth.go:198] Account ineligible: location\n");
  // a stale log far outside the window must NOT be attributed
  fs.writeFileSync(path.join(dir, "cli-20261201_010101.log"),
    "applyAuthResult: email=stale@example.com, authMethod=consumer\n");
  assert.equal(resolveAgyAccount(paths, start, "Eligibility check failed"), "fixture-account@example.com");
});

test("P8 resolveAgyAccount returns 当前账号 when no log matches", (t) => {
  const paths = tmpPaths(t);
  assert.equal(resolveAgyAccount(paths, new Date(), "Eligibility check failed"), "当前账号");
});

// ---- item 5: agy absolute path ----
test("P8 resolveAgyExecutable finds a well-known install location without PATH", (t) => {
  const paths = tmpPaths(t);
  const agy = path.join(paths.homeDir, ".local", "bin", "agy");
  fs.mkdirSync(path.dirname(agy), { recursive: true });
  fs.writeFileSync(agy, "#!/bin/sh\nexit 0\n");
  assert.equal(resolveAgyExecutable(paths, { PATH: "" }), agy);
});

test("P8 resolveAgyCommand prefers the runtime.json recorded absolute path", (t) => {
  const paths = tmpPaths(t);
  const agy = path.join(paths.homeDir, "agy-bin", "agy");
  fs.mkdirSync(path.dirname(agy), { recursive: true });
  fs.writeFileSync(agy, "#!/bin/sh\nexit 0\n");
  writeJsonAtomic(paths.runtimeFile, { schemaVersion: 1, cliEntryPath: "/cli.js", nodeExecPath: "/node", agyExecPath: agy, platform: process.platform, packageVersion: "0.0.0", updatedAt: new Date().toISOString() });
  assert.equal(resolveAgyCommand(paths, { PATH: "" }), agy);
});

test("P8 resolveAgyCommand falls back to bare agy when nothing resolves", (t) => {
  const paths = tmpPaths(t);
  assert.equal(resolveAgyCommand(paths, { PATH: "" }), "agy");
});

// ---- item 3: fallback gating ----
const spec = { adapter: "codex-cli" as const, model: "default", timeoutSeconds: 5 };

test("P8 fallback fires for a non-transient eligibility failure", async (t) => {
  const paths = tmpPaths(t);
  const result = await runWithOptionalFallback({ primary: spec, fallback: { ...spec, adapter: "mock" } }, "fixture", {
    paths, mockHandler: () => "fallback-output",
    execCli() { throw Object.assign(new Error("spawn failed"), { status: 1, stderr: "Eligibility check failed: location" }); },
  });
  assert.equal(result.usedFallback, true);
  assert.equal(result.output, "fallback-output");
});

test("P8 fallback does NOT fire for a transient timeout failure", async (t) => {
  const paths = tmpPaths(t);
  let fallbackCalled = false;
  await assert.rejects(runWithOptionalFallback({ primary: spec, fallback: { ...spec, adapter: "mock" } }, "fixture", {
    paths, mockHandler: () => { fallbackCalled = true; return "fallback-output"; },
    execCli() { throw Object.assign(new Error("spawn failed"), { code: "ETIMEDOUT", signal: "SIGTERM", status: null }); },
  }), /codex-cli failed/);
  assert.equal(fallbackCalled, false);
});

test("P8 no fallback configured: failure carries attempted=false", async (t) => {
  const paths = tmpPaths(t);
  await assert.rejects(runWithOptionalFallback({ primary: spec, fallback: null }, "fixture", {
    paths,
    execCli() { throw Object.assign(new Error("spawn failed"), { status: 1, stderr: "Eligibility check failed" }); },
  }), (error: unknown) => {
    assert.match(describeEvolutionFailure(error).autoHandling, /本次未配置备用执行器/);
    return true;
  });
});
