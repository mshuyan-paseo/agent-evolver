/**
 * dispatch 120-D (G3-AE-01): red-first regressions for the evolution channel
 * tool-library validation, lint-repair loop, and reviewer dual-zone contract.
 *
 * Red on untouched baseline:
 *  1. Malformed toolExperienceProposals / hostToolProfileUpdates throw
 *     ToolLibraryInputError straight out of stageGlobalProposal, crashing the
 *     entire evolution instead of entering lint_rejected / repair;
 *  2. LintRepairPatch / selectLintRepairTargets / buildLintRepairPrompt /
 *     parseLintRepairPatch / acceptLintRepair do not cover tool-library/ items;
 *  3. Unrepairable tool-library issues still burn an LLM repair call;
 *  4. buildReviewerPrompt misses dual-zone tool-library/ rules, and
 *     buildReviewerRepairPrompt misses clearing tool/host arrays on full retreat.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { createDefaultConfig } from "../dist/config.js";
import { runEvolve } from "../dist/evolve/evolver.js";
import {
  acceptLintRepair,
  buildLintRepairPrompt,
  buildReviewerPrompt,
  buildReviewerRepairPrompt,
  parseEvolutionProposal,
  parseLintRepairPatch,
  selectLintRepairTargets,
} from "../dist/evolve/prompts.js";
import { readManifest } from "../dist/pack/manifest.js";
import { resolvePaths } from "../dist/paths.js";
import { subscribePack } from "../dist/sync/syncer.js";
import { gitCommitAll, gitInit, gitTag, runGit } from "../dist/utils/git.js";
import type { EvolutionProposal, LintIssue, VersionScorecard } from "../src/types.js";

const SCRIPT_BODY = "#!/usr/bin/env node\nconsole.log('ok');\n";

function buildMinimalPack(dest: string): void {
  fs.mkdirSync(path.join(dest, "skills", "methodology-diagnosis"), { recursive: true });
  const core = [
    "# 工程智能体通用方法论宪章 (`CORE.md` v1.0.0)",
    "",
    "## 核心认知原则",
    "",
    "### P-DIAG-01 先核实当前事实与根因，再动手修改",
    "- **触发**：准备修 Bug 或改配置前。",
    "- **动作**：先读当前源码与运行证据，区分根因类型。",
    "- **反模式**：凭记忆或单条报错臆测原因后直接改代码。",
    "- **自检**：动手前是否看到第一手证据？",
    "",
  ].join("\n");
  const manifest = {
    schemaVersion: 1,
    packVersion: "1.0.0",
    updatedAt: "2026-12-01T00:00:00Z",
    coreBudget: { maxChineseChars: 2200, maxPrinciples: 15, maxBytes: 12000 },
    principles: [
      { id: "P-DIAG-01", title: "先核实当前事实与根因，再动手修改", domain: "diagnosis", status: "active", introducedIn: "1.0.0", lastTouchedIn: "1.0.0", targetMistakeClass: "premature-patching-without-evidence", playbook: "methodology-diagnosis" },
    ],
    skills: [
      { name: "methodology-diagnosis", path: "skills/methodology-diagnosis/SKILL.md", description: "Use when investigating failures and locating current-source evidence." },
    ],
    changelogSummary: "v1.0.0: fixture pack.",
  };
  fs.writeFileSync(path.join(dest, "CORE.md"), core, "utf8");
  fs.writeFileSync(path.join(dest, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  fs.writeFileSync(path.join(dest, "CHANGELOG.md"), "# Changelog\n\n## [1.0.0] - 2026-12-01\n\n### Added\n- Fixture pack.\n", "utf8");
  fs.writeFileSync(
    path.join(dest, "skills", "methodology-diagnosis", "SKILL.md"),
    "---\nname: methodology-diagnosis\ndescription: Use when investigating failures and locating current-source evidence.\n---\n\n# methodology-diagnosis\n\nGeneric playbook.\n",
    "utf8",
  );
}

function setupEvolveFixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-120d-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const paths = resolvePaths({ homeDir: root, evolverHome: path.join(root, ".agent-evolver") });
  const upstream = path.join(root, "upstream-pack");
  buildMinimalPack(upstream);
  gitInit(upstream, "main");
  runGit(["config", "user.name", "Fix120d Bot"], { cwd: upstream });
  runGit(["config", "user.email", "bot@example.invalid"], { cwd: upstream });
  gitCommitAll(upstream, "chore: seed v1.0.0");
  gitTag(upstream, "v1.0.0");
  const config = createDefaultConfig(paths, { detectRunner: false });
  config.sources.enabled = [];
  config.targets.enabled = ["dsh"];
  config.runner.primary = { adapter: "mock", model: "mock", timeoutSeconds: 30 };
  subscribePack(upstream, config, paths);
  runGit(["config", "user.name", "Fix120d Bot"], { cwd: paths.defaultPackRepo });
  runGit(["config", "user.email", "bot@example.invalid"], { cwd: paths.defaultPackRepo });
  return { root, paths, config, packDir: paths.defaultPackRepo };
}

function validTool(overrides: Record<string, unknown> = {}) {
  return {
    tool: {
      id: "headless-browser",
      name: "无头浏览器",
      category: "browser" as const,
      summary: "用真实浏览器内核跑页面验证与截图",
      platforms: ["windows" as const],
      fingerprints: { executables: ["chrome"] },
      notFor: ["不是接口压测工具，严禁用于并发请求轰炸"],
      scripts: [{
        id: "open-page",
        title: "打开页面",
        file: "open-page.mjs",
        runtime: "node",
        platforms: ["windows" as const],
        sideEffect: "read-only" as const,
        requiresAuth: false,
        verified: true as const,
        status: "active" as const,
        summary: "打开指定地址并输出页面标题",
        parameters: [{ name: "url", description: "页面地址", required: true }],
        usage: "node open-page.mjs <url>",
      }],
      playbook: "# 无头浏览器操作手册\n\n先确认地址再运行只读脚本。\n",
      scriptContents: { "open-page.mjs": SCRIPT_BODY },
      ...overrides,
    },
  };
}

function validHost(overrides: Record<string, unknown> = {}) {
  return {
    host: {
      hostId: "remote-build",
      displayName: "远程构建机",
      os: "linux" as const,
      hasEvolver: false,
      tools: [{ toolId: "headless-browser", status: "available" as const, verifiedAt: "2026-12-21T00:00:00Z" }],
      ...overrides,
    },
  };
}

function baseProposal(extra: Record<string, unknown> = {}) {
  return {
    analysisSummary: "沉淀工具经验",
    l0ToL3Findings: [],
    selfCritiquePass: { overfittingRisk: "low", sideEffectRisk: "low", leakageCheckPassed: true, notes: "clean" },
    bumpLevel: "patch",
    changelogBullets: ["更新工具经验"],
    principleChanges: [],
    skillUpdates: [],
    ...extra,
  };
}

function emptyScorecard(): VersionScorecard {
  return {
    date: "2026-12-21",
    activeVersion: "1.0.0",
    totalSessionsScanned: 0,
    totalArcsScanned: 0,
    totalIncidents: 0,
    reach: { deployedTargets: [], sessionsAttributedToLatest: 0, sessionsAttributedToOlder: 0, sessionsUnattributed: 0 },
    positiveEfficacy: { mistakeClassCounts: {}, highSeverityCount: 0 },
    negativeSideEffects: { userCorrectionCount: 0, overrideFrictionByPrinciple: {} },
    verdicts: [],
    rollbackDecision: { shouldRollback: false, tier: "none", targetVersion: null, offendingPrincipleIds: [], reason: "ok" },
  };
}

function sectionJson(prompt: string, heading: string): unknown {
  const lines = prompt.split("\n");
  const index = lines.indexOf("## " + heading);
  assert.ok(index >= 0, `missing prompt section: ${heading}`);
  return JSON.parse(lines[index + 1]!);
}

test("G3-AE-01: unrepairable malformed tool/host proposals become lint_rejected without crashing or wasting repair calls", async (t) => {
  const f = setupEvolveFixture(t);
  const cases = [
    { name: "uppercase tool id", payload: baseProposal({ toolExperienceProposals: [validTool({ id: "HeadlessBrowser" })] }) },
    {
      name: "unverified script",
      payload: baseProposal({
        toolExperienceProposals: [validTool({
          scripts: [{ ...validTool().tool.scripts[0], verified: false }],
        })],
      }),
    },
    { name: "missing host displayName with invalid id", payload: baseProposal({ hostToolProfileUpdates: [validHost({ hostId: "RemoteHost", displayName: "" })] }) },
  ];

  for (const item of cases) {
    let calls = 0;
    const result = await runEvolve(f.config, f.paths, {
      mode: "daily",
      force: true,
      mockHandler: () => {
        calls += 1;
        return JSON.stringify(item.payload);
      },
    });
    assert.equal(result.action, "lint_rejected", `${item.name}: expected lint_rejected`);
    assert.equal(result.lint?.ok, false, `${item.name}: expected lint.ok === false`);
    assert.ok((result.lint?.issues.length ?? 0) > 0, `${item.name}: expected structured lint issues`);
    assert.equal(calls, 1, `${item.name}: unrepairable issue must skip the wasted lint repair round`);
    assert.equal(fs.existsSync(path.join(f.packDir, "tool-library")), false, `${item.name}: live pack must stay untouched`);
  }
});

test("G3-AE-01: staging ToolLibraryInputError (missing notFor / bad verifiedAt) is converted into structured LintIssue and repaired to published", async (t) => {
  const f = setupEvolveFixture(t);
  const coreBefore = fs.readFileSync(path.join(f.packDir, "CORE.md"), "utf8");
  const badTool = validTool({ notFor: [] });
  const badHost = validHost({
    tools: [{ toolId: "headless-browser", status: "available" as const, verifiedAt: "not-a-date" }],
  });
  let calls = 0;
  const result = await runEvolve(f.config, f.paths, {
    mode: "daily",
    force: true,
    mockHandler: (prompt) => {
      calls += 1;
      if (calls === 1) {
        return JSON.stringify(baseProposal({
          toolExperienceProposals: [badTool],
          hostToolProfileUpdates: [badHost],
        }));
      }
      assert.match(prompt, /toolExperienceProposals/);
      assert.match(prompt, /hostToolProfileUpdates/);
      return JSON.stringify({
        toolExperienceProposals: [validTool()],
        hostToolProfileUpdates: [validHost()],
      });
    },
  });
  assert.equal(calls, 2, "repairable staging errors should run exactly one lint repair call");
  assert.equal(result.action, "published", JSON.stringify({ action: result.action, lint: result.lint }));
  assert.ok(fs.existsSync(path.join(f.packDir, "tool-library", "tools", "headless-browser", "tool.json")));
  assert.ok(fs.existsSync(path.join(f.packDir, "tool-library", "hosts", "remote-build.json")));
  assert.equal(fs.readFileSync(path.join(f.packDir, "CORE.md"), "utf8"), coreBefore);
});

test("G3-AE-01: tool-library LEAK_EMAIL lint error targets only the failing tool/host and publishes after repair", async (t) => {
  const f = setupEvolveFixture(t);
  const coreBefore = fs.readFileSync(path.join(f.packDir, "CORE.md"), "utf8");
  const leakyTool = validTool({ playbook: "# 无头浏览器操作手册\n\n联系 leak@example.com 获取脚本。\n" });
  const siblingSkill = { name: "methodology-diagnosis", appendSectionMarkdown: "## 新增检查\n- 保持核实。" };
  let calls = 0;
  const result = await runEvolve(f.config, f.paths, {
    mode: "daily",
    force: true,
    mockHandler: (prompt) => {
      calls += 1;
      if (calls === 1) {
        return JSON.stringify(baseProposal({
          skillUpdates: [siblingSkill],
          toolExperienceProposals: [leakyTool],
          hostToolProfileUpdates: [validHost()],
        }));
      }
      const editable = sectionJson(prompt, "Editable proposal") as Record<string, unknown>;
      assert.deepEqual(editable.skillUpdates, [], "unrelated skill must NOT be dragged into tool lint repair");
      assert.equal((editable.toolExperienceProposals as unknown[]).length, 1);
      assert.equal(editable.hostToolProfileUpdates, undefined, "clean host must not be offered for edit");
      return JSON.stringify({
        toolExperienceProposals: [validTool()],
      });
    },
  });
  assert.equal(calls, 2);
  assert.equal(result.action, "published", JSON.stringify({ action: result.action, lint: result.lint }));
  assert.equal(fs.readFileSync(path.join(f.packDir, "CORE.md"), "utf8"), coreBefore);
  const playbook = fs.readFileSync(path.join(f.packDir, "tool-library", "tools", "headless-browser", "PLAYBOOK.md"), "utf8");
  assert.ok(!playbook.includes("leak@example.com"));
});

test("G3-AE-01: selectLintRepairTargets / parseLintRepairPatch / acceptLintRepair enforce tool and host scope boundaries", () => {
  const original: EvolutionProposal = parseEvolutionProposal(JSON.stringify(baseProposal({
    skillUpdates: [{ name: "methodology-diagnosis", appendSectionMarkdown: "## Keep" }],
    toolExperienceProposals: [validTool(), validTool({ id: "second-tool" })],
    hostToolProfileUpdates: [validHost(), validHost({ hostId: "second-host" })],
  })));
  const toolIssue: LintIssue = {
    severity: "error",
    code: "LEAK_EMAIL",
    file: "tool-library/tools/headless-browser/PLAYBOOK.md",
    message: "email leak",
  };
  const hostIssue: LintIssue = {
    severity: "error",
    code: "TOOL_INVALID_HOST",
    file: "tool-library/hosts/remote-build.json",
    message: "invalid verifiedAt",
  };
  const unknownToolIssue: LintIssue = {
    severity: "error",
    code: "LEAK_EMAIL",
    file: "tool-library/tools/existing-other/PLAYBOOK.md",
    message: "outside proposal",
  };

  const targets = selectLintRepairTargets(original, [toolIssue, hostIssue]);
  assert.deepEqual(targets.skillNames, []);
  assert.equal(targets.changelog, false);
  assert.deepEqual(targets.toolIds, ["headless-browser"]);
  assert.deepEqual(targets.hostIds, ["remote-build"]);
  assert.equal(targets.unrepairable, undefined);

  const unrepairableTargets = selectLintRepairTargets(original, [unknownToolIssue]);
  assert.equal(unrepairableTargets.unrepairable, true, "existing tool outside proposal cannot be repaired by this patch");

  const prompt = buildLintRepairPrompt({
    mode: "daily",
    date: "2026-12-21",
    originalProposal: original,
    lintIssues: [toolIssue, hostIssue],
    coreMarkdown: "# CORE\n",
    manifest: {
      schemaVersion: 1,
      packVersion: "1.0.0",
      updatedAt: "2026-12-01T00:00:00Z",
      coreBudget: { maxChineseChars: 2200, maxPrinciples: 15, maxBytes: 12000 },
      principles: [],
      skills: [],
      changelogSummary: "fixture",
    },
  });
  const editable = sectionJson(prompt, "Editable proposal") as Record<string, unknown>;
  assert.equal((editable.toolExperienceProposals as Array<{ tool: { id: string } }>).map((x) => x.tool.id).join(","), "headless-browser");
  assert.equal((editable.hostToolProfileUpdates as Array<{ host: { hostId: string } }>).map((x) => x.host.hostId).join(","), "remote-build");

  const patch = parseLintRepairPatch(JSON.stringify({
    toolExperienceProposals: [validTool({ summary: "已修复摘要" }), validTool({ id: "second-tool", summary: "越权回显" })],
    hostToolProfileUpdates: [validHost({ displayName: "已修复主机" }), validHost({ hostId: "second-host", displayName: "越权主机" })],
  }));
  const merged = acceptLintRepair(original, patch, targets);
  assert.equal(merged.toolExperienceProposals?.[0]?.tool.summary, "已修复摘要");
  assert.equal(merged.toolExperienceProposals?.[1]?.tool.summary, validTool().tool.summary, "untouched tool echoed back must keep original");
  assert.equal(merged.hostToolProfileUpdates?.[0]?.host.displayName, "已修复主机");
  assert.equal(merged.hostToolProfileUpdates?.[1]?.host.displayName, validHost().host.displayName, "untouched host echoed back must keep original");

  assert.throws(
    () => acceptLintRepair(original, { toolExperienceProposals: [validTool({ id: "invented-tool" })] }, targets),
    /tool experience scope/,
  );
  assert.throws(
    () => acceptLintRepair(original, { hostToolProfileUpdates: [validHost({ hostId: "invented-host" })] }, targets),
    /host tool profile scope/,
  );
});

test("G3-AE-01: reviewer and reviewer-repair prompts specify dual-zone tool-library rules and full retreat clearing", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-120d-rev-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  buildMinimalPack(tmp);
  const manifest = readManifest(tmp);
  const proposal = parseEvolutionProposal(JSON.stringify(baseProposal({
    toolExperienceProposals: [validTool()],
    hostToolProfileUpdates: [validHost()],
  })));
  const reviewerPrompt = buildReviewerPrompt({
    proposal,
    currentCore: "# CORE\n",
    stagedCore: "# CORE\n",
    stagedManifest: manifest,
    scorecard: emptyScorecard(),
  });
  assert.match(reviewerPrompt, /tool-library\//);
  assert.match(reviewerPrompt, /软件名/);
  assert.match(reviewerPrompt, /notFor/);
  assert.match(reviewerPrompt, /requiresAuth/);

  const repairPrompt = buildReviewerRepairPrompt({
    mode: "daily",
    date: "2026-12-21",
    scope: "global",
    originalProposal: proposal,
    reviewerFeedback: { approved: false, blockingIssues: ["证据不足"], warnings: [], notes: "" },
    coreMarkdown: "# CORE\n",
    manifest,
  });
  assert.match(repairPrompt, /toolExperienceProposals/);
  assert.match(repairPrompt, /hostToolProfileUpdates/);
});
