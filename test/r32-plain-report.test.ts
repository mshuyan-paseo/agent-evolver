/**
 * R32 (dispatch 107-A): user-facing evolution reports must be plain, concise
 * and conclusion-first. Common English internal enums (mistake classes,
 * provider/live/cached, quota exhausted) become plain Chinese labels from the
 * single authoritative plain-labels module; secondary evidence (previous
 * version coverage, account trace, push details, diagnostics) folds into ONE
 * <details> block. Redaction whitelist and manualIntervention filtering stay
 * intact. Evolution prompts must demand plain concise user-facing output.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { createDefaultConfig } from "../dist/config.js";
import { enableProject } from "../dist/commands/project.js";
import { resolvePaths } from "../dist/paths.js";
import { describeEvolutionFailure, renderEvolutionReport, type ReportRun } from "../dist/evolve/report-content.js";
import { markQuotaRunnerError } from "../dist/evolve/runner-diagnostics.js";
import { buildEvolutionPrompt } from "../dist/evolve/prompts.js";
import { buildProjectEvolutionPrompt } from "../dist/evolve/project-evolver.js";
import type { EvolveResult } from "../dist/evolve/evolver.js";
import type { PackManifest, VersionScorecard } from "../src/types.js";

const now = new Date("2026-12-21T03:00:00.000Z");
const base: ReportRun = { createdAt: now, timezone: "UTC", mode: "daily", scope: "global", trigger: "cli",
  version: "1.0.0", projects: [] };

const scorecard: VersionScorecard = {
  date: "2026-12-21", activeVersion: "1.0.0", totalSessionsScanned: 6, totalArcsScanned: 4, totalIncidents: 3,
  reach: { deployedTargets: [], sessionsAttributedToLatest: 4, sessionsAttributedToOlder: 2, sessionsUnattributed: 0 },
  positiveEfficacy: { mistakeClassCounts: { "unverified-completion": 2, "repeat-command-failure": 1 }, highSeverityCount: 0 },
  negativeSideEffects: { userCorrectionCount: 1, overrideFrictionByPrinciple: {} },
  verdicts: [], rollbackDecision: { shouldRollback: false, tier: "none", targetVersion: null, offendingPrincipleIds: [], reason: "" },
};

const result = (action: EvolveResult["action"]): EvolveResult => ({
  action, status: action, date: "2026-12-21", retroPath: "fixture", newIncidents: 2, scorecard,
});

test("R32 plain labels map common mistake classes and keep unknown keys readable", async () => {
  const { plainMistakeClassLabel, QUOTA_EXHAUSTED_LABEL, REPORT_DETAILS_SUMMARY, quotaSourceLabel } =
    await import("../dist/evolve/plain-labels.js");
  const cases: Array<[string, string]> = [
    ["unverified-completion", "未验证即宣称完成"],
    ["tool-or-permission-loop", "工具或权限反复受阻"],
    ["repeat-command-failure", "命令反复报错"],
    ["user-correction", "用户纠偏"],
    ["edit-revert-thrashing", "反复改写回退"],
    ["scope-drift", "超出任务范围"],
    ["UNVERIFIED_COMPLETION", "未验证即宣称完成"],
    ["unverified-or-stale-completion-claims", "未验证即宣称完成"],
    ["blind-retry-loops-without-convergence", "反复重试无进展"],
    ["premature-patching-without-evidence", "未核实根因就打补丁"],
    ["scope-creep-secret-leak-or-unsafe-side-effect", "越权、泄密或不安全副作用"],
    ["session-review-sample", "会话复盘抽样"],
  ];
  for (const [key, label] of cases) assert.equal(plainMistakeClassLabel(key), label, key);
  // Unknown custom classes stay readable (verbatim), never crash or empty out.
  assert.equal(plainMistakeClassLabel("my-custom-class"), "my-custom-class");
  assert.equal(plainMistakeClassLabel("自定义类别"), "自定义类别");
  assert.equal(plainMistakeClassLabel(""), "未分类");
  assert.equal(quotaSourceLabel("live"), "实时额度");
  assert.equal(quotaSourceLabel("cached"), "缓存额度");
  assert.equal(quotaSourceLabel("none"), "无");
  assert.equal(QUOTA_EXHAUSTED_LABEL, "额度用尽");
  assert.equal(REPORT_DETAILS_SUMMARY, "展开详细记录");
});

test("R32 report puts conclusions first and folds secondary sections into one details block", () => {
  const proposal = {
    analysisSummary: "摘要", bumpLevel: "patch" as const,
    changelogBullets: ["补充复核，避免误报。"], reportHighlights: ["明确完成条件，避免误报。"],
    l0ToL3Findings: [], principleChanges: [], skillUpdates: [],
    selfCritiquePass: { overfittingRisk: "low" as const, sideEffectRisk: "low" as const, leakageCheckPassed: true, notes: "" },
  };
  const global: EvolveResult = {
    ...result("published"), newVersion: "1.1.0", proposal,
    runnerUsed: "mock/fixture",
    accountTrace: { source: "provider", usedEmail: "run@b.com", quotaSource: "live", switches: [] },
    push: { pushed: true, status: "merged", aiMergedFiles: ["CORE.md"], warnings: [] },
  };
  const { markdown, metadata } = renderEvolutionReport({ ...base, global });
  // Metadata contract is unchanged.
  assert.deepEqual(Object.keys(metadata).sort(), ["autoHandling", "createdAt", "headline", "important", "mode",
    "needsAction", "outcome", "scope", "trigger", "version"]);
  assert.ok(markdown.startsWith("# ✅ 已发布新版本 1.1.0"));
  const needsIdx = markdown.indexOf("**需要你做什么**");
  const handlingIdx = markdown.indexOf("**系统会怎么处理**");
  const changesIdx = markdown.indexOf("## 这次改了什么");
  const evidenceIdx = markdown.indexOf("## 依据");
  const detailsIdx = markdown.indexOf("<details>");
  assert.ok(needsIdx > 0 && handlingIdx > needsIdx && changesIdx > handlingIdx && evidenceIdx > changesIdx,
    "conclusion-first order: needsAction -> handling -> changes -> evidence");
  assert.ok(detailsIdx > evidenceIdx, "the folded block comes after the concise evidence");
  assert.equal(markdown.split("<details>").length - 1, 1, "exactly ONE details block");
  assert.ok(markdown.includes("<details><summary>展开详细记录</summary>"));
  assert.ok(markdown.includes("</details>"));
  // Every secondary section lives INSIDE the folded block, not on the first screen.
  for (const secondary of ["## 上一版效果", "## 账号使用", "## 推送", "## 技术细节"]) {
    const idx = markdown.indexOf(secondary);
    assert.ok(idx > detailsIdx, secondary + " must be folded into the details block");
    assert.ok(idx < markdown.indexOf("</details>"), secondary + " must stay inside the block");
  }
  assert.ok(markdown.includes("明确完成条件，避免误报。"));
  // Evidence uses plain Chinese mistake-class names, never the raw English keys.
  assert.ok(markdown.includes("未验证即宣称完成（2）"));
  assert.ok(markdown.includes("命令反复报错（1）"));
  assert.ok(!markdown.includes("unverified-completion"));
  assert.ok(!markdown.includes("repeat-command-failure"));
  assert.match(markdown, /扫描 6 个会话，新增 2 个失误/);
});

test("R32 report uses plain Chinese account and quota wording without English enums", () => {
  const global: EvolveResult = {
    ...result("no_change"),
    accountTrace: {
      source: "provider", usedEmail: "run@b.com", quotaSource: "cached",
      switches: [{ email: "bad@b.com", reason: "eligibility" }],
    },
  };
  const { markdown } = renderEvolutionReport({ ...base, global });
  assert.ok(markdown.includes("来源：账号插件接口。所用账号：run@b.com。"));
  assert.ok(markdown.includes("额度数据：缓存额度（刷新超时，已注明）。"));
  assert.ok(!markdown.includes("（provider）"));
  assert.ok(!markdown.includes("（live）"));
  assert.ok(!markdown.includes("（cached"));
  const live = renderEvolutionReport({ ...base, global: {
    ...result("no_change"),
    accountTrace: { source: "provider", usedEmail: "run@b.com", quotaSource: "live", switches: [] },
  } }).markdown;
  assert.ok(live.includes("额度数据：实时额度。"));
  // Quota failure summary is plain Chinese, still inside the folded block.
  const quota = describeEvolutionFailure(markQuotaRunnerError(new Error("Your account quota has been exhausted")));
  assert.equal(quota.technicalDetail, "额度用尽");
  const failed = renderEvolutionReport({ ...base, failure: quota }).markdown;
  assert.match(failed, /错误摘要：额度用尽/);
  assert.ok(!failed.includes("quota exhausted"));
  assert.ok(failed.indexOf("错误摘要") > failed.indexOf("<details>"));
});

test("R32 report keeps redaction and manual-intervention filters intact", () => {
  const sensitive = "C:\\Users\\secret-user\\project\\.agents\\managed-targets.json";
  const error = Object.assign(
    new Error("EPERM: operation not permitted, rename '" + sensitive + "' -> '" + sensitive + ".tmp-1234'"),
    { code: "EPERM", syscall: "rename" },
  );
  const report = renderEvolutionReport({ ...base, failure: describeEvolutionFailure(error) });
  assert.match(report.markdown, /错误摘要：rename \(EPERM\)/);
  for (const leak of ["secret-user", "C:", "Users", "managed-targets", ".tmp-", "operation not permitted"]) {
    assert.ok(!report.markdown.includes(leak), "report must not contain " + leak);
  }
  // Raw messages carrying emails/keys never reach the report.
  const raw = renderEvolutionReport({ ...base, failure: describeEvolutionFailure(
    new Error("boom user@example.com token=secret-token-value /home/private/path")),
  }).markdown;
  for (const leak of ["user@example.com", "secret-token-value", "/home/private/path"]) {
    assert.ok(!raw.includes(leak), "report must not contain " + leak);
  }
  // manualIntervention filtering still removes retry instructions from diagnostics.
  const warned = renderEvolutionReport({ ...base, global: {
    ...result("no_change"), warnings: ["请手动重试后再发布"],
  } }).markdown;
  assert.ok(!warned.includes("请手动重试"));
  const manualRetry = /重试$|修正后|请.*重试|在 Paseo 重试|手动重试|人工介入|manual intervention required/i;
  const failed = renderEvolutionReport({ ...base, failure: describeEvolutionFailure(new Error("Unsupported runner adapter secret")) });
  assert.doesNotMatch(failed.markdown, manualRetry);
  assert.ok(!failed.markdown.includes("secret"));
  // Nothing provably safe to extract -> no details block at all.
  assert.ok(!failed.markdown.includes("<details>"));
});

const manifest: PackManifest = {
  schemaVersion: 1, packVersion: "1.0.0", updatedAt: "2026-12-21T00:00:00Z",
  coreBudget: { maxChineseChars: 2000, maxPrinciples: 14, maxBytes: 10000 },
  principles: [], skills: [], changelogSummary: "fixture",
};

function promptFixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r32-prompt-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, "home");
  fs.mkdirSync(home, { recursive: true });
  const paths = resolvePaths({ homeDir: home, evolverHome: path.join(dir, "data") });
  const config = createDefaultConfig(paths, { detectRunner: false });
  const projectDir = path.join(dir, "proj");
  fs.mkdirSync(projectDir, { recursive: true });
  const enabled = enableProject(config, paths, { dir: projectDir });
  return { enabled, paths };
}

test("R32 evolution prompts require plain concise user-facing output", (t) => {
  const ctx = { date: "2026-12-21", coreMarkdown: "# fixture", manifest, incidents: [], candidates: [], scorecard };
  const { enabled, paths } = promptFixture(t);
  const prompts = [
    buildEvolutionPrompt({ ...ctx, mode: "daily" }),
    buildEvolutionPrompt({ ...ctx, mode: "weekly" }),
    buildProjectEvolutionPrompt({
      ...ctx, mode: "daily", manifest: enabled.manifest, config: enabled.config, paths, project: enabled.project,
    }),
  ];
  for (const prompt of prompts) {
    assert.ok(prompt.includes("通俗"), "prompt must demand plain language");
    assert.ok(prompt.includes("重点置顶"), "prompt must demand conclusion-first output");
    assert.ok(prompt.includes("每条不超过一句话"), "prompt must cap each bullet at one sentence");
    assert.ok(prompt.includes("改了什么、有什么用"), "prompt must state the user-facing focus");
    assert.ok(!prompt.includes("用一句中文说明改了什么和为什么"), "the old verbose wording is replaced");
  }
});
