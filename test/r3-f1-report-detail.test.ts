import assert from "node:assert/strict";
import test from "node:test";
import { describeEvolutionFailure, renderEvolutionReport, type ReportRun } from "../dist/evolve/report-content.js";
import { markQuotaRunnerError } from "../dist/evolve/runner-diagnostics.js";

// R3 F1 item 3: failure reports must carry a redacted technical summary
// (error code / stage) inside <details> without ever copying raw paths,
// command-line arguments, prompts, model output, emails or keys.

const base: ReportRun = {
  createdAt: new Date("2026-12-10T03:29:00.000Z"),
  timezone: "UTC",
  mode: "daily",
  scope: "global",
  trigger: "scheduler",
  version: "0.11.11",
  projects: [],
};

const METADATA_KEYS = ["autoHandling", "createdAt", "headline", "important", "mode", "needsAction",
  "outcome", "scope", "trigger", "version"];

test("runner ENOENT and exit failures produce an adapter+code summary in the details block", () => {
  for (const [message, detail] of [
    ["antigravity-cli failed (ENOENT)", "antigravity-cli failed (ENOENT)"],
    ["codex-cli failed (exit 1)", "codex-cli failed (exit 1)"],
    ["antigravity-cli failed (SIGTERM)", "antigravity-cli failed (SIGTERM)"],
    ["mock failed", "mock failed"],
  ] as const) {
    const failure = describeEvolutionFailure(new Error(message));
    assert.equal(failure.technicalDetail, detail, message);
    const report = renderEvolutionReport({ ...base, failure });
    // R32 wording sync: the folded block now uses the single plain summary title.
    assert.match(report.markdown, /<details><summary>展开详细记录<\/summary>/);
    assert.match(report.markdown, new RegExp("错误摘要：" + detail.replace(/[()]/g, "\\$&")));
    assert.deepEqual(Object.keys(report.metadata).sort(), METADATA_KEYS);
  }
});

test("a Windows EPERM rename failure shows syscall+code and never leaks the sensitive path", () => {
  const sensitive = "C:\\Users\\secret-user\\project\\.agents\\skills\\managed-targets.json";
  const error = Object.assign(
    new Error("EPERM: operation not permitted, rename '" + sensitive + "' -> '" + sensitive + ".tmp-1234-abcd'"),
    { code: "EPERM", syscall: "rename" },
  );
  const failure = describeEvolutionFailure(error);
  assert.equal(failure.reason, "运行未能完成");
  assert.equal(failure.technicalDetail, "rename (EPERM)");
  const report = renderEvolutionReport({ ...base, failure });
  assert.match(report.markdown, /错误摘要：rename \(EPERM\)/);
  for (const leak of ["secret-user", "C:", "Users", "managed-targets", ".tmp-", "operation not permitted", "rename '"]) {
    assert.ok(!report.markdown.includes(leak), "report must not contain " + leak);
  }
});

test("errno summaries use only structured fields: bare codes, unsafe syscalls and fake formats stay safe", () => {
  const bare = Object.assign(new Error("EACCES: permission denied, open '/home/secret-user/.agent-evolver/config.json'"), { code: "EACCES" });
  assert.equal(describeEvolutionFailure(bare).technicalDetail, "系统错误 (EACCES)");
  // child_process syscalls embed the command name ("spawn agy"); never echo them.
  const spawn = Object.assign(new Error("spawn agy ENOENT"), { code: "ENOENT", syscall: "spawn agy" });
  assert.equal(describeEvolutionFailure(spawn).technicalDetail, "系统错误 (ENOENT)");
  const unlink = Object.assign(new Error("unlink failed"), { code: "EBUSY", syscall: "unlink" });
  assert.equal(describeEvolutionFailure(unlink).technicalDetail, "unlink (EBUSY)");
  // Unanchored or unknown formats must not become a summary.
  for (const message of [
    "evil-cli failed (ENOENT)",
    "antigravity-cli failed (C:\\Users\\secret-user)",
    "antigravity-cli failed (ENOENT) and then something else",
    "Unexpected error",
    "Unsupported runner adapter secret",
  ]) {
    const failure = describeEvolutionFailure(new Error(message));
    assert.equal(failure.technicalDetail, undefined, message);
    const report = renderEvolutionReport({ ...base, failure });
    assert.ok(!report.markdown.includes("错误摘要"), message);
    assert.ok(!report.markdown.includes("<details>"), message);
    assert.ok(!report.markdown.includes("secret"), message);
  }
});

test("HTTP and quota failures get a category summary without the response body", () => {
  const http = describeEvolutionFailure(new Error("Runner HTTP 401: expired login token=secret-token-value"));
  assert.equal(http.technicalDetail, "HTTP 401");
  assert.equal(http.optionalHint !== undefined, true);
  const report = renderEvolutionReport({ ...base, failure: http });
  assert.match(report.markdown, /错误摘要：HTTP 401/);
  assert.ok(!report.markdown.includes("secret-token-value"));
  assert.ok(!report.markdown.includes("expired login token"));
  const quota = describeEvolutionFailure(markQuotaRunnerError(new Error("Your account quota has been exhausted")));
  // R32 wording sync: the fixed-format quota summary is plain Chinese now.
  assert.equal(quota.technicalDetail, "额度用尽");
  assert.match(renderEvolutionReport({ ...base, failure: quota }).markdown, /错误摘要：额度用尽/);
});

test("weekly failure keeps the troubleshooting hint and still shows the redacted summary", () => {
  const error = Object.assign(new Error("EPERM: operation not permitted, rename 'C:\\Users\\secret-user\\x.json'"), { code: "EPERM", syscall: "rename" });
  const report = renderEvolutionReport({ ...base, mode: "weekly", failure: describeEvolutionFailure(error) });
  assert.match(report.markdown, /\*\*可选\*\*：可展开下方技术细节排查原因/);
  assert.match(report.markdown, /错误摘要：rename \(EPERM\)/);
  assert.ok(!report.markdown.includes("secret-user"));
});
