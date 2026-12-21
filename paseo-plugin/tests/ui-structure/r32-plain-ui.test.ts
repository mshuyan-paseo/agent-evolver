/**
 * R32 (dispatch 107-A) runtime structure scenarios: the report modal renders
 * conclusion-first cards with secondary details folded behind a real toggle,
 * legacy <details> reports never expose raw HTML tags, the methodology modal
 * shows plain Chinese labels (no bare English enums) with expandable principle
 * cards / candidate details, and the history tab groups versions into cards
 * with older versions and the raw changelog folded. Every state asserts the
 * U1-U7 host layout contract on the rendered tree.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement as h, type ReactElement } from "react";
import { act } from "react-test-renderer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderStructure, assertCleanStructure, unmountStructure } from "../../scripts/ui-structure/structure-check.ts";
import { harness, resetHarness } from "../../scripts/ui-structure/harness-state.ts";
import { MethodologyModal } from "../../client/sections/methodology-modal.tsx";
import { ReportModal } from "../../client/sections/reports.tsx";
import { evolverInspectRpc, evolverEvolveRpc } from "../../shared/contracts.ts";
import { evolverReportsRpc, reportMetadataSchema } from "../../shared/reports.ts";

const theme = {
  colors: {
    accent: "#3b82f6", accentForeground: "#ffffff", border: "#d0d0d0",
    foreground: "#101010", foregroundMuted: "#606060",
    statusDanger: "#dc2626", statusSuccess: "#16a34a", statusWarning: "#d97706",
    surface0: "#f5f5f5", surface1: "#ffffff", surface2: "#ececec",
  },
} as any;

const reportMeta = reportMetadataSchema.parse({
  id: "2026-12-21-030000-daily", createdAt: "2026-12-21T03:00:00+08:00", mode: "daily", scope: "global",
  trigger: "scheduler", outcome: "published", headline: "已发布新版本 1.6.0", needsAction: null,
  autoHandling: "已发布新版本。", version: "1.6.0", important: true,
});

const NEW_REPORT_MARKDOWN = [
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
  "",
  "## 依据",
  "",
  "- 扫描 6 个会话，新增 2 个失误。",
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
  "## 技术细节",
  "",
  "- 执行器：mock/fixture（未用备用执行器）",
  "",
  "</details>",
  "",
].join("\n");

const LEGACY_REPORT_MARKDOWN = [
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

const changelogSevenVersions = [
  "# Changelog",
  "",
  ...[
    ["1.6.0", "2026-12-20", "Added", "新增完成校验钩子。"],
    ["1.5.0", "2026-12-13", "Changed", "精简原则表述。"],
    ["1.4.0", "2026-12-06", "Rollback", "回滚到 1.3.0。"],
    ["1.3.0", "2026-11-29", "Added", "新增验证门禁。"],
    ["1.2.0", "2026-11-22", "Changed", "合并重复原则。"],
    ["1.1.0", "2026-11-15", "Added", "补充诊断手册。"],
    ["1.0.0", "2026-11-08", "Added", "初始种子包。"],
  ].flatMap(([version, date, section, bullet]) => [
    `## [${version}] - ${date}`, "", `### ${section}`, `- ${bullet}`, "",
  ]),
].join("\n");

const coreWithCards = [
  "# CORE 方法论全文",
  "",
  "## 核心认知原则",
  "",
  "### P-DIAG-01 先核实当前事实与根因",
  "- **触发**：准备修 Bug 前。",
  "- **动作**：先读当前源码与运行证据。",
  "- **反模式**：凭记忆臆测原因。",
  "- **自检**：动手前是否看到第一手证据？",
  "",
  "### P-VERF-01 真实门禁绑定当前内容",
  "- **触发**：声明完成前。",
  "- **动作**：末次改动后跑真实门禁。",
  "- **反模式**：复用旧成功记录。",
  "- **自检**：是否亲自看到通过输出？",
  "",
].join("\n");

const inspectRich = evolverInspectRpc.output.parse({
  ok: true, version: "1.6.0", remoteUrl: null, branch: "main", packDir: "/pack",
  coreMarkdown: coreWithCards,
  manifest: {
    schemaVersion: 1, packVersion: "1.6.0", updatedAt: "2026-12-20",
    coreBudget: { maxChineseChars: 6000, maxPrinciples: 20, maxBytes: 24000 },
    principles: [
      { id: "P-DIAG-01", title: "先核实当前事实与根因", domain: "diagnosis", status: "active", introducedIn: "1.0.0", lastTouchedIn: "1.5.0", targetMistakeClass: "premature-patching-without-evidence", playbook: "methodology-diagnosis" },
      { id: "P-VERF-01", title: "真实门禁绑定当前内容", domain: "verification", status: "probation", introducedIn: "1.3.0", lastTouchedIn: "1.6.0", targetMistakeClass: "unverified-completion", playbook: "methodology-verification" },
    ],
    skills: [{ name: "methodology-diagnosis", path: "skills/methodology-diagnosis/SKILL.md", description: "问题定界与根因归类" }],
    changelogSummary: "init",
  },
  skills: [{ name: "methodology-diagnosis", path: "skills/methodology-diagnosis/SKILL.md", description: "问题定界与根因归类", content: "# skill 全文" }],
  changelogMarkdown: changelogSevenVersions, pendingReviews: [],
  hardenSuggestions: [{ id: "h1", title: "把完成校验固化为自动检查", targetMistakeClass: "unverified-completion", mechanism: "hook", description: "提交前自动运行验证命令", relatedPrincipleId: "P-VERF-01" }],
  candidates: [{ mistakeClass: "unverified-completion", severity: "normal", occurrences: 2, sessionIds: ["s1", "s2"], firstSeen: "2026-12-15", lastSeen: "2026-12-20", status: "observing", proposedDomain: "verification", summary: "未验证就宣称完成", l3RootCause: "把演示成功当成稳定可靠" }],
  recentRetros: [], rollbackTags: ["v1.5.0", "v1.4.0"], error: null,
});

function setup(): void {
  resetHarness();
  harness.rpcImpls["evolver.evolve"] = async () => evolverEvolveRpc.output.parse({ ok: true, summary: "", raw: null, error: null });
  harness.rpcImpls["evolver.reports"] = async (input?: any) => input?.action === "read"
    ? evolverReportsRpc.output.parse({ ok: true, action: "read", report: reportMeta, markdown: NEW_REPORT_MARKDOWN })
    : evolverReportsRpc.output.parse({ ok: true, action: "list", reports: [reportMeta], lastSeenReportId: null });
}

function withQuery(element: ReactElement): ReactElement {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return h(QueryClientProvider, { client }, element);
}

async function settle(renderer?: any) {
  // R33 hardening: macrotask turns flush the full TanStack Query notify ->
  // React render chain deterministically even under parallel-suite CPU load
  // (fixed microtask rounds proved flaky there). Assertions are unchanged.
  for (let i = 0; i < 10; i++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }
  void renderer;
}

function collectText(node: any, out: Set<string>): void {
  if (node == null) return;
  if (typeof node === "string") { out.add(node); return; }
  if (Array.isArray(node)) { for (const child of node) collectText(child, out); return; }
  for (const key of ["label", "title", "actionLabel", "hint"]) {
    if (typeof node.props?.[key] === "string") out.add(node.props[key]);
  }
  for (const child of node.children ?? []) collectText(child, out);
}

function textOf(renderer: any): Set<string> {
  const out = new Set<string>();
  collectText(renderer.toJSON(), out);
  return out;
}

async function clickButton(renderer: any, label: string) {
  const buttons = renderer.root.findAllByProps({ accessibilityRole: "button" });
  const target = buttons.find((b: any) => b.props.accessibilityLabel === label);
  assert.ok(target, "expected a button labelled " + label);
  await act(async () => { target.props.onPress(); });
  await settle(renderer);
}

async function switchInnerTab(renderer: any, index: number) {
  const tabs = renderer.root.findAllByProps({ accessibilityRole: "tab" });
  await act(async () => { tabs[index].props.onPress(); });
  await settle(renderer);
}

function assertNoRawTags(text: Set<string>): void {
  for (const value of text) {
    for (const tag of ["<details", "</details>", "<summary", "</summary>"]) {
      assert.ok(!value.includes(tag), "rendered text must not expose raw HTML: " + value.slice(0, 80));
    }
  }
}

test("R32 report modal renders conclusion cards with details collapsed and expands on real press", async () => {
  setup();
  const r = await renderStructure(withQuery(h(ReportModal, {
    host: "h1", id: reportMeta.id, sourceHost: "h1", currentHostname: "office", canRetry: false, close: () => {}, theme,
  })));
  await settle(r);
  assertCleanStructure(r.toJSON());
  let text = textOf(r);
  assert.ok(text.has("已发布新版本 1.6.0"), "conclusion card must show the headline");
  assert.ok(text.has("需要你做什么") && text.has("系统怎么处理"), "conclusion card must show both action rows");
  assert.ok(text.has("本次变化"), "changes card must render");
  assert.ok([...text].some((t) => t.includes("明确完成条件，避免误报。")), "changes bullets must render");
  assert.ok(![...text].some((t) => t.includes("账号使用")), "secondary details must stay collapsed by default");
  assert.ok(![...text].some((t) => t.includes("上一版效果")), "previous-version coverage must stay collapsed");
  assertNoRawTags(text);
  await clickButton(r, "详细依据与技术细节: 展开");
  assertCleanStructure(r.toJSON());
  text = textOf(r);
  assert.ok([...text].some((t) => t.includes("账号使用")), "expanding must reveal the account section");
  assert.ok([...text].some((t) => t.includes("上一版效果")), "expanding must reveal previous-version coverage");
  assert.ok([...text].some((t) => t.includes("mock/fixture")), "expanding must reveal diagnostics");
  assertNoRawTags(text);
  await clickButton(r, "详细依据与技术细节: 收起");
  text = textOf(r);
  assert.ok(![...text].some((t) => t.includes("账号使用")), "collapsing must hide the details again");
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

test("R32 report modal renders legacy details reports without raw HTML tags", async () => {
  setup();
  harness.rpcImpls["evolver.reports"] = async (input?: any) => input?.action === "read"
    ? evolverReportsRpc.output.parse({ ok: true, action: "read", report: { ...reportMeta, outcome: "failed", headline: "进化失败", important: true }, markdown: LEGACY_REPORT_MARKDOWN })
    : evolverReportsRpc.output.parse({ ok: true, action: "list", reports: [reportMeta], lastSeenReportId: null });
  const r = await renderStructure(withQuery(h(ReportModal, {
    host: "h1", id: reportMeta.id, sourceHost: "h1", currentHostname: "office", canRetry: false, close: () => {}, theme,
  })));
  await settle(r);
  assertCleanStructure(r.toJSON());
  let text = textOf(r);
  assert.ok(text.has("进化失败"), "legacy headline must render");
  assertNoRawTags(text);
  await clickButton(r, "详细依据与技术细节: 展开");
  text = textOf(r);
  assert.ok([...text].some((t) => t.includes("保留旧证据")), "legacy evidence must render after expanding");
  assert.ok([...text].some((t) => t.includes("错误摘要：rename (EPERM)")), "legacy technical summary must render");
  assertNoRawTags(text);
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
  // Unrecognized custom markdown falls back to full Markdown, still tag-free.
  setup();
  harness.rpcImpls["evolver.reports"] = async (input?: any) => input?.action === "read"
    ? evolverReportsRpc.output.parse({ ok: true, action: "read", report: reportMeta, markdown: "# 自定义报告\n\n随便一段文字。\n\n<details><summary>补充</summary>\n\n- 细节一\n\n</details>" })
    : evolverReportsRpc.output.parse({ ok: true, action: "list", reports: [reportMeta], lastSeenReportId: null });
  const fallback = await renderStructure(withQuery(h(ReportModal, {
    host: "h1", id: reportMeta.id, sourceHost: "h1", currentHostname: "office", canRetry: false, close: () => {}, theme,
  })));
  await settle(fallback);
  assertCleanStructure(fallback.toJSON());
  const fallbackText = textOf(fallback);
  assert.ok([...fallbackText].some((t) => t.includes("随便一段文字。")), "fallback must render the full custom markdown");
  assertNoRawTags(fallbackText);
  await unmountStructure(fallback);
});

test("R32 methodology principles show Chinese status and expand four elements", async () => {
  setup();
  const r = await renderStructure(h(MethodologyModal, {
    data: inspectRich, loading: false, error: null, theme, onClose: () => {}, refresh: () => {},
  }));
  assertCleanStructure(r.toJSON());
  let text = textOf(r);
  assert.ok(text.has("先核实当前事实与根因"), "principle title must render");
  assert.ok(text.has("生效中") && text.has("观察中"), "Chinese status badges must render");
  assert.ok(text.has("诊断") && text.has("验证"), "Chinese domain labels must render");
  assert.ok(![...text].some((t) => t.includes("diagnosis · active")), "no bare English enum row");
  assert.ok(![...text].some((t) => t === "diagnosis" || t === "active" || t === "probation"), "no raw enum values");
  await clickButton(r, "展开要点");
  assertCleanStructure(r.toJSON());
  text = textOf(r);
  for (const element of ["触发", "动作", "反模式", "自检"]) {
    assert.ok([...text].some((t) => t.includes(element)), "expanded principle must show " + element);
  }
  assert.ok([...text].some((t) => t.includes("先读当前源码与运行证据")), "the parsed action text must render");
  // The full CORE.md document stays available behind its own toggle (REQ-04).
  await clickButton(r, "CORE.md: 查看全文");
  text = textOf(r);
  assert.ok([...text].some((t) => t.includes("CORE 方法论全文")), "CORE.md full text must still expand");
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

test("R32 methodology candidates and hardening show plain Chinese labels", async () => {
  setup();
  const r = await renderStructure(h(MethodologyModal, {
    data: inspectRich, loading: false, error: null, theme, onClose: () => {}, refresh: () => {},
  }));
  await switchInnerTab(r, 2);
  assertCleanStructure(r.toJSON());
  let text = textOf(r);
  assert.ok(text.has("未验证就宣称完成"), "candidate summary must be the main title");
  assert.ok(text.has("观察中"), "Chinese candidate status badge must render");
  assert.ok([...text].some((t) => t.includes("出现 2 次")), "occurrence count must render");
  assert.ok([...text].some((t) => t.includes("自动钩子")), "hardening mechanism must use the Chinese label");
  assert.ok(![...text].some((t) => t === "observing" || t === "hook" || t === "unverified-completion"),
    "raw English enums must stay folded");
  await clickButton(r, "展开详情");
  assertCleanStructure(r.toJSON());
  text = textOf(r);
  assert.ok([...text].some((t) => t.includes("unverified-completion")), "the raw class is available on demand");
  assert.ok([...text].some((t) => t.includes("把演示成功当成稳定可靠")), "the L3 root cause is available on demand");
  await unmountStructure(r);
});

test("R32 history tab shows five version cards with older versions and raw changelog folded", async () => {
  setup();
  const r = await renderStructure(h(MethodologyModal, {
    data: inspectRich, loading: false, error: null, theme, onClose: () => {}, refresh: () => {},
  }));
  await switchInnerTab(r, 3);
  assertCleanStructure(r.toJSON());
  let text = textOf(r);
  for (const version of ["1.6.0", "1.5.0", "1.4.0", "1.3.0", "1.2.0"]) {
    assert.ok(text.has(version), "recent version card must render: " + version);
  }
  assert.ok(!text.has("1.1.0") && !text.has("1.0.0"), "older versions must stay folded by default");
  assert.ok(text.has("新增") && text.has("优化") && text.has("回滚"), "Chinese type badges must render");
  assert.ok([...text].some((t) => t.includes("新增完成校验钩子。")), "version bullets must render");
  assert.ok(text.has("可回滚标签"), "rollback tags row must stay");
  assert.ok(![...text].some((t) => t.includes("### Added")), "raw changelog must stay folded");
  await clickButton(r, "更早的历史版本（2）: 展开");
  assertCleanStructure(r.toJSON());
  text = textOf(r);
  assert.ok(text.has("1.1.0") && text.has("1.0.0"), "expanding must reveal the older version cards");
  await clickButton(r, "查看原始更新记录（CHANGELOG.md）: 查看全文");
  assertCleanStructure(r.toJSON());
  text = textOf(r);
  assert.ok([...text].some((t) => t.includes("### Added")), "the raw changelog full text must expand on demand");
  await unmountStructure(r);
});
