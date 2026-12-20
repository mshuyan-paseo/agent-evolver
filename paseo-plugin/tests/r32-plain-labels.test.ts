/**
 * R32 (dispatch 107-A): the plugin-side single authoritative plain-label module
 * and the report/changelog/principle parsers. Covers full label mappings with
 * unknown fallbacks, new-format AND legacy on-disk reports (including <details>
 * stripping so React Native Markdown never shows raw HTML tags), old and new
 * CHANGELOG version sections, and the four-element CORE.md principle cards.
 */
import assert from "node:assert/strict";
import test from "node:test";

// Dynamic import so the wording/parsing assertions still run (and fail) on the
// pre-R32 baseline instead of dying at module-resolution time.
const load = () => import("../shared/plain-labels.ts");

const NEW_REPORT = [
  "# ✅ 已发布新版本 1.6.0",
  "",
  "日常进化 · 2026/12/21 11:00:00 · 定时任务",
  "",
  "**需要你做什么**：无",
  "",
  "**系统会怎么处理**：已发布新版本。",
  "",
  "## 这次改了什么",
  "",
  "- 明确完成条件，避免误报。",
  "- 修复 \\[接口\\] 猜测问题。",
  "",
  "## 依据",
  "",
  "- 扫描 6 个会话，新增 2 个失误。观察期内常见类别：未验证即宣称完成（2）",
  "",
  "<details><summary>展开详细记录</summary>",
  "",
  "## 上一版效果",
  "",
  "- 评分版本 1.5.0 覆盖 4 个会话",
  "",
  "## 账号使用",
  "",
  "- 来源：账号插件接口。所用账号：run@b.com。",
  "",
  "## 推送",
  "",
  "- 已合并后推送。",
  "",
  "## 技术细节",
  "",
  "- 执行器：mock/fixture（未用备用执行器）",
  "",
  "</details>",
  "",
].join("\n");

const LEGACY_REPORT = [
  "# 进化失败",
  "",
  "**需要你做什么**：无",
  "",
  "**系统会怎么处理**：旧版报告未记录系统处理情况。",
  "",
  "## 依据",
  "",
  "- 保留旧证据",
  "",
  "<details><summary>技术细节</summary>",
  "",
  "- 错误摘要：rename (EPERM)",
  "",
  "</details>",
  "",
].join("\n");

function assertNoRawTags(text: string): void {
  for (const tag of ["<details", "</details>", "<summary", "</summary>"]) {
    assert.ok(!text.includes(tag), "must not expose raw HTML tag: " + tag);
  }
}

test("R32 label maps cover domains statuses candidates mechanisms and unknown fallbacks", async () => {
  const {
    domainLabel, principleStatusLabel, candidateStatusLabel, hardenMechanismLabel,
    principleActionLabel, mistakeClassLabel, evolveActionLabel,
    runCommandLabels, runTriggerLabels, runScopeLabels, runStatusLabels,
  } = await load();
  const domains: Array<[string, string]> = [
    ["goal", "目标"], ["diagnosis", "诊断"], ["architecture", "架构"], ["knowledge", "知识"],
    ["verification", "验证"], ["healing", "自愈"], ["safety", "安全"], ["collaboration", "协作"],
  ];
  for (const [key, label] of domains) assert.equal(domainLabel(key), label, key);
  assert.equal(domainLabel("通用"), "通用");
  assert.equal(domainLabel("custom-domain"), "custom-domain");
  assert.equal(principleStatusLabel("active"), "生效中");
  assert.equal(principleStatusLabel("probation"), "观察中");
  assert.equal(principleStatusLabel("deprecated"), "已停用");
  assert.equal(principleStatusLabel("future-status"), "future-status");
  assert.equal(candidateStatusLabel("observing"), "观察中");
  assert.equal(candidateStatusLabel("ready"), "待采用");
  assert.equal(candidateStatusLabel("promoted"), "已采纳");
  assert.equal(candidateStatusLabel("rejected"), "已忽略");
  assert.equal(candidateStatusLabel("unknown"), "unknown");
  assert.equal(hardenMechanismLabel("hook"), "自动钩子");
  assert.equal(hardenMechanismLabel("lint"), "静态检查");
  assert.equal(hardenMechanismLabel("script"), "自动脚本");
  assert.equal(hardenMechanismLabel("ci"), "流水线检查");
  assert.equal(hardenMechanismLabel("other"), "other");
  assert.equal(principleActionLabel("add"), "新增");
  assert.equal(principleActionLabel("update"), "更新");
  assert.equal(principleActionLabel("merge"), "合并");
  assert.equal(principleActionLabel("demote"), "下沉");
  assert.equal(principleActionLabel("deprecate"), "弃用");
  assert.equal(principleActionLabel("promote"), "转正");
  assert.equal(mistakeClassLabel("unverified-completion"), "未验证即宣称完成");
  assert.equal(mistakeClassLabel("tool-or-permission-loop"), "工具或权限反复受阻");
  assert.equal(mistakeClassLabel("repeat-command-failure"), "命令反复报错");
  assert.equal(mistakeClassLabel("user-correction"), "用户纠偏");
  assert.equal(mistakeClassLabel("edit-revert-thrashing"), "反复改写回退");
  assert.equal(mistakeClassLabel("scope-drift"), "超出任务范围");
  assert.equal(mistakeClassLabel("my-custom-class"), "my-custom-class");
  assert.equal(evolveActionLabel("published"), "已发布新版本");
  assert.equal(evolveActionLabel("review_pending"), "有新版本待审批");
  assert.equal(evolveActionLabel("no_change"), "本次未修改规则");
  assert.equal(evolveActionLabel("no_incidents"), "本次未修改规则");
  assert.equal(evolveActionLabel("rolled_back"), "已回滚规则");
  assert.equal(evolveActionLabel("lint_rejected"), "规则检查未通过");
  assert.equal(evolveActionLabel("reviewer_rejected"), "独立复核未通过");
  assert.equal(evolveActionLabel("unexpected"), "unexpected");
  // Run-log labels stay the single Chinese authority for schedule-logs.
  assert.equal(runCommandLabels.evolve, "进化");
  assert.equal(runCommandLabels.sync, "同步");
  assert.equal(runTriggerLabels.scheduler, "定时");
  assert.equal(runTriggerLabels.hook, "打开会话");
  assert.equal(runScopeLabels.all, "全局与项目");
  assert.equal(runStatusLabels.ok, "成功");
});

test("R32 report parser handles new-format reports with folded details", async () => {
  const { parseEvolutionReportMarkdown } = await load();
  const parsed = parseEvolutionReportMarkdown(NEW_REPORT);
  assert.equal(parsed.recognized, true);
  assert.equal(parsed.title, "已发布新版本 1.6.0");
  assert.equal(parsed.subtitle, "日常进化 · 2026/12/21 11:00:00 · 定时任务");
  assert.equal(parsed.needsAction, "无");
  assert.equal(parsed.autoHandling, "已发布新版本。");
  assert.deepEqual(parsed.changes, ["明确完成条件，避免误报。", "修复 [接口] 猜测问题。"]);
  for (const section of ["## 依据", "## 上一版效果", "## 账号使用", "## 推送", "## 技术细节"]) {
    assert.ok(parsed.detailsMarkdown.includes(section), "details must keep " + section);
  }
  assert.ok(parsed.detailsMarkdown.includes("展开详细记录"));
  assert.ok(!parsed.detailsMarkdown.includes("## 这次改了什么"));
  assert.ok(!parsed.detailsMarkdown.includes("明确完成条件"));
  assertNoRawTags(parsed.detailsMarkdown);
  assertNoRawTags(parsed.fullMarkdown);
});

test("R32 report parser handles legacy reports with details blocks and old labels", async () => {
  const { parseEvolutionReportMarkdown } = await load();
  const legacy = parseEvolutionReportMarkdown(LEGACY_REPORT);
  assert.equal(legacy.recognized, true);
  assert.equal(legacy.title, "进化失败");
  assert.equal(legacy.needsAction, "无");
  assert.equal(legacy.autoHandling, "旧版报告未记录系统处理情况。");
  assert.deepEqual(legacy.changes, []);
  assert.ok(legacy.detailsMarkdown.includes("保留旧证据"));
  assert.ok(legacy.detailsMarkdown.includes("错误摘要：rename (EPERM)"));
  assert.ok(legacy.detailsMarkdown.includes("技术细节"));
  assertNoRawTags(legacy.detailsMarkdown);
  assertNoRawTags(legacy.fullMarkdown);
  // The newer wording variants are equally recognized.
  const variant = parseEvolutionReportMarkdown(
    "# ⏸ 本次未修改规则\n\n日常进化 · 时间 · 命令行\n\n**需要你做什么**：无\n\n**系统已怎么处理**：现有规则照常生效。\n\n## 本次改了什么\n\n- 无改动。\n");
  assert.equal(variant.recognized, true);
  assert.equal(variant.autoHandling, "现有规则照常生效。");
  assert.deepEqual(variant.changes, ["无改动。"]);
  // Optional hint line is captured when present.
  const hinted = parseEvolutionReportMarkdown(LEGACY_REPORT.replace("**系统会怎么处理**：旧版报告未记录系统处理情况。",
    "**系统会怎么处理**：现有规则照常生效。\n\n**可选**：可展开下方技术细节排查原因。"));
  assert.equal(hinted.optionalHint, "可展开下方技术细节排查原因。");
});

test("R32 report parser falls back gracefully for unrecognized markdown without raw tags", async () => {
  const { parseEvolutionReportMarkdown, stripDetailsTags } = await load();
  const custom = "# 自定义报告\n\n随便一段文字。\n\n<details><summary>补充</summary>\n\n- 细节一\n\n</details>\n";
  const parsed = parseEvolutionReportMarkdown(custom);
  assert.equal(parsed.recognized, false);
  assertNoRawTags(parsed.fullMarkdown);
  assert.ok(parsed.fullMarkdown.includes("随便一段文字。"));
  assert.ok(parsed.fullMarkdown.includes("细节一"));
  assert.ok(parsed.fullMarkdown.includes("补充"));
  assert.equal(parseEvolutionReportMarkdown("").recognized, false);
  assert.equal(stripDetailsTags("<details>\n<summary>多行</summary>\n内容\n</details>").includes("<"), false);
});

test("R32 changelog parser extracts versions badges and bullets across formats", async () => {
  const { parseChangelogVersions } = await load();
  const keepAChangelog = [
    "# Changelog",
    "",
    "## [1.6.0] - 2026-12-20",
    "",
    "### Added",
    "- 新增完成校验钩子。",
    "",
    "### Changed",
    "- 精简原则表述。",
    "  - 合并重复条目。",
    "",
    "## [1.5.0] - 2026-12-13",
    "",
    "### Rollback",
    "- 回滚到 1.4.0。",
    "",
    "## [1.0.0]",
    "",
    "### Added",
    "- 初始种子包。",
    "",
  ].join("\n");
  const parsed = parseChangelogVersions(keepAChangelog);
  assert.equal(parsed.recognized, true);
  assert.deepEqual(parsed.versions.map((v) => v.version), ["1.6.0", "1.5.0", "1.0.0"]);
  assert.equal(parsed.versions[0]!.date, "2026-12-20");
  assert.deepEqual(parsed.versions[0]!.sections.map((s) => s.label), ["新增", "优化"]);
  assert.deepEqual(parsed.versions[0]!.sections[0]!.bullets, ["新增完成校验钩子。"]);
  assert.deepEqual(parsed.versions[0]!.sections[1]!.bullets, ["精简原则表述。合并重复条目。"]);
  assert.equal(parsed.versions[1]!.sections[0]!.label, "回滚");
  assert.equal(parsed.versions[2]!.date, null);
  // Legacy root-style headings (## vX.Y.Z（date） with bare bullets) also parse.
  const rootStyle = "# 更新日志\n\n## v0.13.11（2026-12-20）\n\n- 修复某问题。\n- 同步文档。\n\n## v0.13.10\n\n-  earlier fix。\n";
  const legacy = parseChangelogVersions(rootStyle);
  assert.equal(legacy.recognized, true);
  assert.deepEqual(legacy.versions.map((v) => v.version), ["0.13.11", "0.13.10"]);
  assert.equal(legacy.versions[0]!.date, "2026-12-20");
  assert.deepEqual(legacy.versions[0]!.sections[0]!.bullets, ["修复某问题。", "同步文档。"]);
  assert.equal(legacy.versions[1]!.date, null);
  // Empty / null / unrecognized input degrades to the raw-document fallback.
  assert.equal(parseChangelogVersions(null).recognized, false);
  assert.equal(parseChangelogVersions("").recognized, false);
  assert.equal(parseChangelogVersions("# CHANGELOG\n\n版本历史内容").recognized, false);
});

test("R32 principle card parser extracts the four elements from CORE.md", async () => {
  const { parsePrincipleCard } = await load();
  const core = [
    "# CORE",
    "",
    "## 核心认知原则",
    "",
    "### P-DIAG-01 先核实当前事实与根因",
    "- **触发**：准备修 Bug 前。",
    "- **动作**：先读当前源码与运行证据。",
    "- **反模式**：凭记忆臆测原因。",
    "- **自检**：动手前是否看到第一手证据？",
    "",
    "### P-VERF-01 真实门禁",
    "- **触发**：声明完成前。",
    "",
  ].join("\n");
  const card = parsePrincipleCard(core, "P-DIAG-01");
  assert.ok(card);
  assert.equal(card!.trigger, "准备修 Bug 前。");
  assert.equal(card!.action, "先读当前源码与运行证据。");
  assert.equal(card!.antiPattern, "凭记忆臆测原因。");
  assert.equal(card!.selfCheck, "动手前是否看到第一手证据？");
  const partial = parsePrincipleCard(core, "P-VERF-01");
  assert.ok(partial);
  assert.equal(partial!.trigger, "声明完成前。");
  assert.equal(partial!.action, null);
  assert.equal(parsePrincipleCard(core, "P-NOPE-01"), null);
  assert.equal(parsePrincipleCard(null, "P-DIAG-01"), null);
  assert.equal(parsePrincipleCard("", "P-DIAG-01"), null);
});
