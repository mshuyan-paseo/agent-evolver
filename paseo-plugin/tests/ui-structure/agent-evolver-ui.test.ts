/**
 * fix-r6-20261211 canonical-v3 G2 runtime structure scenarios (agent-evolver).
 * Renders the real client through the faithful host doubles (scripts/ui-structure)
 * and asserts U1/U2/U3/U4/U5 on the rendered host tree. Covers every interface
 * file across loading / empty / full / error / collapsible expand+collapse /
 * disabled / compact. Stub data is built with the repo's real zod schemas.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement as h, type ReactElement } from "react";
import { act } from "react-test-renderer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderStructure, assertCleanStructure, structureStats, unmountStructure } from "../../scripts/ui-structure/structure-check.ts";
import { harness, resetHarness } from "../../scripts/ui-structure/harness-state.ts";
import { EvolverSettingsScreen } from "../../client/settings-screen.tsx";
import { queryRoot, configQueryKey, Confirm } from "../../client/sections/common.tsx";
import { ModelSection } from "../../client/sections/core-settings.tsx";
import { MethodologyModal } from "../../client/sections/methodology-modal.tsx";
import { ReportModal } from "../../client/sections/reports.tsx";
import { RecentRuns } from "../../client/sections/schedule-logs.tsx";
import { SettingsCard, SettingsRow } from "@getpaseo/plugin/client/ui";
import {
  evolverStatusRpc, evolverConfigGetRpc, evolverConfigSchema, evolverInspectRpc,
  evolverLogsRpc, evolverProjectRpc, evolverSchedulerRpc, evolverEvolveRpc, evolverCredentialsRpc, evolverDoctorRpc,
  evolverAccountMarksRpc, evolverSyncRpc, evolverCoreInstallRpc, evolverCoreUninstallRpc, evolverReviewApplyRpc,
  evolverConfigSaveRpc, evolverRollbackRpc,
  projectListEntrySchema, runLogEntrySchema,
} from "../../shared/contracts.ts";
import { evolverReportsRpc, reportMetadataSchema } from "../../shared/reports.ts";

const theme = {
  colors: {
    accent: "#3b82f6", accentForeground: "#ffffff", border: "#d0d0d0",
    foreground: "#101010", foregroundMuted: "#606060",
    statusDanger: "#dc2626", statusSuccess: "#16a34a", statusWarning: "#d97706",
    surface0: "#f5f5f5", surface1: "#ffffff", surface2: "#ececec",
  },
} as any;
const host = { id: "h1", label: "Host" } as any;
const layout = (compact: boolean) => ({ compact, platform: "web" }) as any;

const statusFull = evolverStatusRpc.output.parse({
  ok: true, installed: true, cliPath: "/core/dist/cli.js", coreVersion: "0.11.14",
  evolverHome: "/home/.agent-evolver", packVersion: "1.0.0",
  lastSyncedAt: "2026-12-01T00:00:00Z", lastCheckedAt: "2026-12-01T00:00:00Z",
  deployedTargets: ["claude"], principleCount: 12, skillCount: 4, latestScorecard: null,
  recentRetros: [], hardenSuggestionsCount: 0, defaultScope: "global", projectsCount: 0,
  projects: [], error: null, hostname: "office", rollbackTags: ["v1.0.0"], recentRunCount: 3,
});
const statusNotInstalled = evolverStatusRpc.output.parse({
  ok: true, installed: false, cliPath: null, evolverHome: "/home/.agent-evolver",
  packVersion: null, lastSyncedAt: null, lastCheckedAt: null, deployedTargets: [],
  principleCount: 0, skillCount: 0, latestScorecard: null, recentRetros: [],
  hardenSuggestionsCount: 0, defaultScope: "global", projectsCount: 0, projects: [], error: null,
});
const configV2 = evolverConfigSchema.parse({
  schemaVersion: 2,
  syncModel: { evolve: { enabled: true }, pull: { enabled: true, checkOnOpen: false }, push: { enabled: false } },
  targets: { enabled: ["claude", "shared-agents"], syncHooks: false },
  sources: { enabled: ["claude"] },
});
const configGetFull = evolverConfigGetRpc.output.parse({
  ok: true, config: configV2,
  workspaces: [{ workspaceId: "w1", title: "Workspace", cwd: "/ws" }],
  providerCatalog: {}, capabilities: { syncModel: 1, checkPush: true }, error: null,
});
const inspectFull = evolverInspectRpc.output.parse({
  ok: true, version: "1.0.0", remoteUrl: null, branch: "main", packDir: "/pack",
  coreMarkdown: "# CORE\n\n## PP-01 · 标题\n\n内容",
  manifest: {
    schemaVersion: 1, packVersion: "1.0.0", updatedAt: "2026-12-01",
    coreBudget: { maxChineseChars: 6000, maxPrinciples: 20, maxBytes: 24000 },
    principles: [{ id: "PP-01", title: "标题", domain: "通用", status: "active", introducedIn: "1.0.0", lastTouchedIn: "1.0.0", targetMistakeClass: "x", playbook: "methodology-diagnosis" }],
    skills: [{ name: "methodology-diagnosis", path: "skills/methodology-diagnosis/SKILL.md", description: "d" }],
    changelogSummary: "init",
  },
  skills: [{ name: "methodology-diagnosis", path: "skills/methodology-diagnosis/SKILL.md", description: "d", content: "# skill" }],
  changelogMarkdown: "# CHANGELOG", pendingReviews: [], hardenSuggestions: [],
  candidates: [{ mistakeClass: "x", severity: "normal", occurrences: 1, sessionIds: ["s"], firstSeen: "2026-12-01", lastSeen: "2026-12-01", status: "observing", proposedDomain: "通用", summary: "摘要" }],
  recentRetros: [], rollbackTags: ["v1.0.0"], error: null,
});

// P11: agy account marks stubs (real zod schemas; provider available / degraded).
const p11MarkA = {
  accountId: "11111111-1111-4111-8111-111111111111", email: "marked-a@example.com", reason: "eligibility",
  detail: "Eligibility check failed", markedAt: "2026-12-12T03:00:00Z", runId: "2026-12-12",
};
const p11MarkB = {
  accountId: "22222222-2222-4222-8222-222222222222", email: "marked-b@example.com", reason: "eligibility",
  detail: "Eligibility check failed", markedAt: "2026-12-11T03:00:00Z", runId: "2026-12-11",
};
const marksEmpty = evolverAccountMarksRpc.output.parse({ ok: true, marks: [], provider: { available: true }, error: null });
const marksFull = evolverAccountMarksRpc.output.parse({ ok: true, marks: [p11MarkA, p11MarkB], provider: { available: true }, error: null });
const marksDegraded = evolverAccountMarksRpc.output.parse({
  ok: true, marks: [],
  provider: { available: false, reason: "discovery-missing", label: "账号提供接口未启用（发现文件不存在），已降级为全局登录模式" },
  error: null,
});
// R1 O6/O7: the server-side fail-closed result (corrupt/unreadable marks file).
const marksRpcFailed = evolverAccountMarksRpc.output.parse({
  ok: false, marks: [], provider: null, error: "无法读取账号标记，请检查数据目录是否可访问。",
});

function setup(opts: { status?: any; config?: any; inspect?: any; statusThrows?: boolean; configThrows?: boolean } = {}) {
  resetHarness();
  harness.rpcImpls["evolver.status"] = async () => {
    if (opts.statusThrows) throw new Error("daemon offline");
    return opts.status ?? statusFull;
  };
  harness.rpcImpls["evolver.config-get"] = async () => {
    if (opts.configThrows) throw new Error("config unavailable");
    return opts.config ?? configGetFull;
  };
  harness.rpcImpls["evolver.inspect"] = async () => opts.inspect ?? inspectFull;
  // Read-path RPCs the visible sections query on mount: valid empty results so
  // components render their empty/loading branches instead of crashing on {}.
  harness.rpcImpls["evolver.logs"] = async () => evolverLogsRpc.output.parse({ ok: true, logFile: null, total: 0, entries: [], error: null });
  harness.rpcImpls["evolver.project"] = async (input?: any) => evolverProjectRpc.output.parse(
    input?.background ? { ok: true, data: [], message: "", error: null, pending: true, runId: "project-run" }
      : { ok: true, data: [], message: "", error: null, pending: false, runId: "project-run" });
  harness.rpcImpls["evolver.scheduler"] = async () => evolverSchedulerRpc.output.parse({ ok: true, schedulerOk: true, backend: "cron", details: [], schedule: null, warnings: [], error: null });
  harness.rpcImpls["evolver.evolve"] = async () => evolverEvolveRpc.output.parse({ ok: true, summary: "", raw: null, error: null });
  harness.rpcImpls["evolver.credentials"] = async () => evolverCredentialsRpc.output.parse({ ok: true, error: null });
  harness.rpcImpls["evolver.doctor"] = async (input?: any) => evolverDoctorRpc.output.parse(
    input?.background ? { ok: true, reportOk: true, checks: [], error: null, pending: true, runId: "doctor-run" }
      : { ok: true, reportOk: true, checks: [], error: null, pending: false, runId: "doctor-run" });
  harness.rpcImpls["evolver.reports"] = async () => evolverReportsRpc.output.parse({ ok: true, action: "list", reports: [], lastSeenReportId: null });
  harness.rpcImpls["evolver.account-marks"] = async () => marksEmpty;
  // AE-1 (dispatch 100-D): background operations poll operation:"status" on mount; valid
  // idle results so the overview/subscription sync and lifecycle sections render their idle
  // branches instead of crashing on {} (same pattern as the read-path RPCs above).
  harness.rpcImpls["evolver.sync"] = async () => evolverSyncRpc.output.parse({ ok: true, skipped: false, reason: null, version: null, syncedTargets: [], warnings: [], error: null });
  harness.rpcImpls["evolver.core-install"] = async () => evolverCoreInstallRpc.output.parse({ ok: true, installedVersion: null, cliPath: null, evolverHome: "", coreDir: null, shimPath: null, packVersion: null, syncedTargets: [], scheduler: null, doctor: null, warnings: [], error: null });
  harness.rpcImpls["evolver.config-save"] = async () => evolverConfigSaveRpc.output.parse({ ok: true, config: null, error: null });
  harness.rpcImpls["evolver.rollback"] = async () => evolverRollbackRpc.output.parse({ ok: true, summary: "", error: null });
  // G3-133-AE-01: review-apply / core-uninstall are now background-capable; faithful idle
  // and pending shapes so the overview/maintenance status polls render their idle branches.
  harness.rpcImpls["evolver.review-apply"] = async (input?: any) => evolverReviewApplyRpc.output.parse(
    input?.background ? { ok: true, summary: "", error: null, pending: true, runId: "review-run" }
      : { ok: true, summary: "", error: null, pending: false, runId: "review-run" });
  harness.rpcImpls["evolver.core-uninstall"] = async (input?: any) => {
    const idle = { ok: true, configRemoved: false, dataRemoved: false, coreRemoved: false,
      removedDataPaths: [], removedShims: [], preservedPaths: [], warnings: [], error: null };
    return evolverCoreUninstallRpc.output.parse(input?.background
      ? { ...idle, pending: true, runId: "uninstall-run" } : { ...idle, pending: false, runId: "uninstall-run" });
  };
}

function withQuery(element: ReactElement): ReactElement {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return h(QueryClientProvider, { client }, element);
}

function screen(compact = false): ReactElement {
  return withQuery(h(EvolverSettingsScreen, { theme, host, layout: layout(compact) }));
}

/**
 * Deterministic full-data render: pre-warm the status + config queries into a
 * fresh cache (staleTime Infinity) so the screen renders its full content
 * synchronously, independent of chained-query microtask timing.
 */
async function renderFullScreen(compact = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity } } });
  await client.fetchQuery({ queryKey: [...queryRoot(host.id), "status"], queryFn: () => harness.rpcImpls["evolver.status"]({}) });
  await client.fetchQuery({ queryKey: configQueryKey(host.id), queryFn: () => harness.rpcImpls["evolver.config-get"]({}) });
  return renderStructure(h(QueryClientProvider, { client }, h(EvolverSettingsScreen, { theme, host, layout: layout(compact) })));
}

/** Flush act until chained queries settle deterministically (macrotask turns
 * stay reliable under parallel-suite CPU load; R33 hardening, assertions unchanged). */
async function settle(renderer?: any) {
  for (let i = 0; i < 10; i++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }
  void renderer;
}

async function switchTab(renderer: any, index: number) {
  const tabs = renderer.root.findAllByProps({ accessibilityRole: "tab" });
  await act(async () => { tabs[index].props.onPress(); });
  await settle(renderer);
}

async function toggleCollapsible(renderer: any, action: "展开" | "收起") {
  const buttons = renderer.root.findAllByProps({ accessibilityRole: "button" });
  const toggle = buttons.find((b: any) => typeof b.props.accessibilityLabel === "string" && b.props.accessibilityLabel.endsWith(": " + action));
  assert.ok(toggle, "expected a collapsible toggle labelled *: " + action);
  await act(async () => { toggle.props.onPress(); });
}

// ---- overview (settings-screen + overview + reports LatestReport + common) ----
test("overview full data: structure clean", async () => {
  setup();
  const r = await renderFullScreen();
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

test("overview loading: structure clean", async () => {
  setup();
  harness.rpcImpls["evolver.status"] = () => new Promise(() => {}); // never resolves => loading
  const r = await renderStructure(screen());
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

test("overview error: structure clean", async () => {
  setup({ statusThrows: true });
  const r = await renderStructure(screen());
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

test("overview not-installed (empty): structure clean", async () => {
  setup({ status: statusNotInstalled });
  const r = await renderStructure(screen());
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

test("overview compact: structure clean", async () => {
  setup();
  const r = await renderFullScreen(true);
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

// ---- generation tab (plugin-settings + core-settings + sync-roles + projects + reports + schedule-logs) ----
test("generation tab full data: structure clean", async () => {
  setup();
  const r = await renderFullScreen();
  await switchTab(r, 1);
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

test("generation tab collapsible expand then collapse: structure clean", async () => {
  setup();
  const r = await renderFullScreen();
  await switchTab(r, 1);
  await toggleCollapsible(r, "展开");
  assertCleanStructure(r.toJSON());
  await toggleCollapsible(r, "收起");
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

test("generation tab config error: structure clean", async () => {
  setup({ configThrows: true });
  const r = await renderStructure(screen());
  await switchTab(r, 1);
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

test("generation tab disabled (evolve off): structure clean", async () => {
  const config = evolverConfigSchema.parse({ ...configV2, syncModel: { evolve: { enabled: false }, pull: { enabled: true, checkOnOpen: false }, push: { enabled: false } } });
  setup({ config: evolverConfigGetRpc.output.parse({ ...configGetFull, config }) });
  const r = await renderFullScreen();
  await switchTab(r, 1);
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

// ---- subscription tab (rule-actions + core-settings DeploySection + sync-roles + schedule-logs) ----
test("subscription tab full data: structure clean", async () => {
  setup();
  const r = await renderFullScreen();
  await switchTab(r, 2);
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

test("subscription tab compact: structure clean", async () => {
  setup();
  const r = await renderFullScreen(true);
  await switchTab(r, 2);
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

// ---- maintenance tab (core-lifecycle + rule-settings + rule-credentials + schedule-logs) ----
test("maintenance tab full data: structure clean", async () => {
  setup();
  const r = await renderFullScreen();
  await switchTab(r, 3);
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

test("maintenance tab collapsible expand then collapse: structure clean", async () => {
  setup();
  const r = await renderFullScreen();
  await switchTab(r, 3);
  await toggleCollapsible(r, "展开");
  assertCleanStructure(r.toJSON());
  await toggleCollapsible(r, "收起");
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

test("maintenance tab not-installed (empty): structure clean", async () => {
  setup({ status: statusNotInstalled });
  const r = await renderStructure(screen());
  await switchTab(r, 3);
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

test("maintenance tab settings invalid (locked): structure clean", async () => {
  setup();
  harness.settingsOverride = { status: "invalid", values: { cliPath: "", evolverHome: "", injectTools: true, reportNotify: "important", fallbackScheduler: false }, saving: false, saveError: "损坏", revision: "1", save: async () => false, reload: async () => {}, reset: async () => true };
  const r = await renderFullScreen();
  await switchTab(r, 3);
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

// ---- methodology-modal (rendered directly across states) ----
test("methodology modal full data: structure clean", async () => {
  setup();
  const r = await renderStructure(h(MethodologyModal, { data: inspectFull, loading: false, error: null, theme, onClose: () => {}, refresh: () => {} }));
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

test("methodology modal loading: structure clean", async () => {
  setup();
  const r = await renderStructure(h(MethodologyModal, { data: undefined, loading: true, error: null, theme, onClose: () => {}, refresh: () => {} }));
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

test("methodology modal error: structure clean", async () => {
  setup();
  const r = await renderStructure(h(MethodologyModal, { data: undefined, loading: false, error: "无法读取", theme, onClose: () => {}, refresh: () => {} }));
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

// ---- reports modal (rendered directly across states) ----
test("report modal loading: structure clean", async () => {
  setup();
  harness.rpcImpls["evolver.reports"] = () => new Promise(() => {});
  const r = await renderStructure(withQuery(h(ReportModal, { host: "h1", id: "r1", sourceHost: "h1", currentHostname: "office", canRetry: false, close: () => {}, theme })));
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

test("report modal error: structure clean", async () => {
  setup();
  harness.rpcImpls["evolver.reports"] = async () => { throw new Error("报告不存在"); };
  const r = await renderStructure(withQuery(h(ReportModal, { host: "h1", id: "r1", sourceHost: "h1", currentHostname: "office", canRetry: false, close: () => {}, theme })));
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

// ---- stats sanity: full screen actually renders host cards/rows ----
test("full screen renders host settings cards and rows (stats sanity)", async () => {
  setup();
  const r = await renderFullScreen();
  await switchTab(r, 3);
  const stats = structureStats(r.toJSON());
  assert.ok(stats.cards > 0, "expected host SettingsCard slots");
  assert.ok(stats.rows > 0, "expected host settings rows");
  await unmountStructure(r);
});

// ---- coverage proof: every one of the 14 interface files renders distinctive content ----
function collectText(node: any, out: Set<string>): void {
  if (node == null) return;
  if (typeof node === "string") { out.add(node); return; }
  if (Array.isArray(node)) { for (const child of node) collectText(child, out); return; }
  for (const key of ["label", "title", "actionLabel", "hint"]) {
    if (typeof node.props?.[key] === "string") out.add(node.props[key]);
  }
  for (const child of node.children ?? []) collectText(child, out);
}

test("coverage: all 15 interface files render distinctive content across tabs/modals", async () => {
  setup();
  const text = new Set<string>();
  const r = await renderFullScreen();
  await settle(r);
  for (const tab of [0, 1, 2, 3]) { await switchTab(r, tab); collectText(r.toJSON(), text); }
  await unmountStructure(r);

  const m = await renderStructure(h(MethodologyModal, { data: inspectFull, loading: false, error: null, theme, onClose: () => {}, refresh: () => {} }));
  collectText(m.toJSON(), text);
  await unmountStructure(m);

  // HTTPS repository so rule-credentials renders its HTTPS credential management.
  const configHttps = evolverConfigSchema.parse({
    schemaVersion: 2,
    syncModel: { evolve: { enabled: true }, pull: { enabled: true, checkOnOpen: false }, push: { enabled: false } },
    targets: { enabled: ["claude"], syncHooks: false },
    pack: { remoteUrl: "https://example.com/repo.git", branch: "main", credentials: { https: { mode: "managed" }, ssh: { mode: "system" } } },
  });
  setup({ config: evolverConfigGetRpc.output.parse({ ok: true, config: configHttps, workspaces: [], providerCatalog: {}, capabilities: { syncModel: 1 }, error: null }) });
  const https = await renderFullScreen();
  await settle(https);
  await switchTab(https, 3);
  collectText(https.toJSON(), text);
  await unmountStructure(https);

  const expected: Record<string, string> = {
    "settings-screen.tsx": "概览",
    "overview.tsx": "状态",
    "plugin-settings.tsx": "对话 AI 工具",
    "core-settings.tsx": "采集",
    "core-lifecycle.tsx": "核心",
    "rule-settings.tsx": "规则仓库",
    "rule-credentials.tsx": "HTTPS 凭据",
    "rule-actions.tsx": "订阅设置",
    "schedule-logs.tsx": "最近运行",
    "sync-roles.tsx": "本机生成",
    "projects.tsx": "项目",
    "reports.tsx": "进化报告",
    "methodology-modal.tsx": "核心原则",
    "common.tsx": "规则生成",
    "agy-accounts.tsx": "账号提供接口",
  };
  for (const [file, marker] of Object.entries(expected)) {
    assert.ok(text.has(marker), file + " must render distinctive content: " + marker);
  }
});

// ===========================================================================
// P9 / R4 S3: real FULL-data injection (non-empty project/logs/scheduler/
// reports/doctor) with per-state structure assertions + feature-content
// assertions. The earlier "full" scenarios used empty stubs; these prove the
// full branches actually render their lists/details/dialogs.
// ===========================================================================

const projectFull = projectListEntrySchema.parse({
  id: "proj-1", name: "Project One", rootPath: "/ws/one", enabled: true, publishMode: "review",
  syncClaudeProjectRules: false, syncSkills: true, packVersion: "1.2.0", principleCount: 5,
  pendingReviewsCount: 1, snapshotCount: 3,
});
const runEntry = (id: string, command: "evolve" | "sync" | "collect", status: "ok" | "error") =>
  runLogEntrySchema.parse({
    id, startedAt: "2026-12-12T03:00:00Z", finishedAt: "2026-12-12T03:01:00Z", durationMs: 60000,
    command, trigger: "scheduler", status, summary: "fixture run " + command,
    versionBefore: "1.0.0", versionAfter: "1.1.0",
  });
const logsFull = evolverLogsRpc.output.parse({
  ok: true, logFile: "/logs/runs.jsonl", total: 3,
  entries: [runEntry("aaa111", "evolve", "ok"), runEntry("bbb222", "sync", "ok"), runEntry("ccc333", "collect", "error")],
  error: null,
});
const schedulerFull = evolverSchedulerRpc.output.parse({
  ok: true, schedulerOk: false, backend: "cron",
  details: ["定时服务正常运行", "下次进化 03:00"],
  schedule: { timezone: "Asia/Shanghai", syncCron: "0 * * * *", dailyEvolveCron: "0 3 * * *", weeklyEvolveCron: "0 4 * * 0" },
  warnings: [], error: null,
});
const reportMeta = reportMetadataSchema.parse({
  id: "2026-12-12-030000-daily", createdAt: "2026-12-12T03:00:00+08:00", mode: "daily", scope: "global",
  trigger: "scheduler", outcome: "published", headline: "每日进化完成", needsAction: null,
  autoHandling: "已发布新版本", version: "1.1.0", important: true,
});
const reportsListFull = evolverReportsRpc.output.parse({ ok: true, action: "list", reports: [reportMeta], lastSeenReportId: null });
const reportReadFull = evolverReportsRpc.output.parse({ ok: true, action: "read", report: reportMeta, markdown: "# 进化报告\n\nREPORT_FULL_MARKER 已发布 1.1.0" });
const doctorFull = evolverDoctorRpc.output.parse({ ok: true, reportOk: true, checks: [{ name: "node-runtime", status: "ok", detail: "Node 24 available" }], error: null });

function setupFull() {
  setup();
  harness.rpcImpls["evolver.project"] = async (input?: any) => evolverProjectRpc.output.parse(
    input?.background ? { ok: true, data: [projectFull], message: "", error: null, pending: true, runId: "project-run" }
      : { ok: true, data: [projectFull], message: "", error: null, pending: false, runId: "project-run" });
  harness.rpcImpls["evolver.logs"] = async () => logsFull;
  harness.rpcImpls["evolver.scheduler"] = async () => schedulerFull;
  harness.rpcImpls["evolver.reports"] = async (input?: any) => input?.action === "read" ? reportReadFull : reportsListFull;
  harness.rpcImpls["evolver.doctor"] = async (input?: any) => evolverDoctorRpc.output.parse(
    input?.background ? { ...doctorFull, pending: true, runId: "doctor-run" } : { ...doctorFull, pending: false, runId: "doctor-run" });
}

/** Flush act until a feature-content predicate holds (deterministic convergence). */
async function settleUntil(renderer: any, predicate: (text: Set<string>) => boolean, maxRounds = 100) {
  for (let i = 0; i < maxRounds; i++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    const text = new Set<string>(); collectText(renderer.toJSON(), text);
    if (predicate(text)) return;
  }
}

async function clickButton(renderer: any, labelMatch: string | RegExp) {
  const buttons = renderer.root.findAllByProps({ accessibilityRole: "button" });
  const target = buttons.find((b: any) => {
    const label = b.props.accessibilityLabel;
    return typeof label === "string" && (typeof labelMatch === "string" ? label === labelMatch : labelMatch.test(label));
  });
  assert.ok(target, "expected a button labelled " + labelMatch);
  await act(async () => { target.props.onPress(); });
  await settle(renderer);
}

test("P9 projects full: Project One card renders, structure clean", async () => {
  setupFull();
  const r = await renderFullScreen();
  await switchTab(r, 1);
  await settleUntil(r, (t) => t.has("Project One"));
  assertCleanStructure(r.toJSON());
  const text = new Set<string>(); collectText(r.toJSON(), text);
  assert.ok(text.has("Project One"), "full project list must render Project One");
  await unmountStructure(r);
});

test("P9 logs full: RunRow list renders in maintenance, structure clean", async () => {
  setupFull();
  const r = await renderFullScreen();
  await switchTab(r, 3);
  await settleUntil(r, (t) => [...t].some((x) => x.includes("fixture run evolve")));
  assertCleanStructure(r.toJSON());
  const text = new Set<string>(); collectText(r.toJSON(), text);
  assert.ok([...text].some((t) => t.includes("fixture run evolve")), "full logs must render a RunRow summary");
  await unmountStructure(r);
});

test("P9 scheduler full: health details render in maintenance, structure clean", async () => {
  setupFull();
  const r = await renderFullScreen();
  await switchTab(r, 3);
  await settleUntil(r, (t) => t.has("定时服务正常运行"));
  assertCleanStructure(r.toJSON());
  const text = new Set<string>(); collectText(r.toJSON(), text);
  assert.ok(text.has("定时服务正常运行"), "full scheduler must render health details");
  await unmountStructure(r);
});

test("P9 reports full: ReportModal renders Markdown content, structure clean", async () => {
  setupFull();
  const r = await renderStructure(withQuery(h(ReportModal, { host: "h1", id: "2026-12-12-030000-daily", sourceHost: "h1", currentHostname: "office", canRetry: false, close: () => {}, theme })));
  await settle(r);
  assertCleanStructure(r.toJSON());
  const text = new Set<string>(); collectText(r.toJSON(), text);
  assert.ok([...text].some((t) => t.includes("REPORT_FULL_MARKER")), "ReportModal full must render the report Markdown");
  await unmountStructure(r);
});

test("P9 AllRuns full + RunDetail: RunRow list and detail dialog render, structure clean", async () => {
  setupFull();
  const r = await renderStructure(withQuery(h(RecentRuns, { host: "h1", cliReady: true, commands: ["evolve", "sync", "collect"], theme })));
  await settle(r);
  assertCleanStructure(r.toJSON());
  // Open the full filterable history (AllRuns modal).
  await clickButton(r, "全部记录");
  assertCleanStructure(r.toJSON());
  const allText = new Set<string>(); collectText(r.toJSON(), allText);
  assert.ok(allText.has("结果") && allText.has("触发方式"), "AllRuns filter rows must render");
  assert.ok([...allText].some((t) => t.includes("fixture run sync")), "AllRuns must render RunRow entries");
  // Open a RunDetail dialog from a RunRow.
  await clickButton(r, /: 详情$/);
  assertCleanStructure(r.toJSON());
  const detailText = new Set<string>(); collectText(r.toJSON(), detailText);
  assert.ok(detailText.has("摘要") && detailText.has("版本"), "RunDetail dialog fields must render");
  await unmountStructure(r);
});

test("P9 Confirm dialog with explicit card rows: structure clean", async () => {
  setupFull();
  const r = await renderStructure(h(Confirm, {
    title: "确认更换规则来源", note: "核心会先备份本机规则。", theme, confirmLabel: "确认更换",
    onClose: () => {}, onConfirm: () => {},
  }, h(SettingsCard, null, h(SettingsRow, { label: "新来源" }), h(SettingsRow, { label: "本机版本提交" }))));
  assertCleanStructure(r.toJSON());
  const text = new Set<string>(); collectText(r.toJSON(), text);
  assert.ok(text.has("新来源") && text.has("确认更换") && [...text].some((t) => t.includes("备份")), "Confirm dialog must render card rows, note and confirm action");
  await unmountStructure(r);
});

test("P9 plugin-settings generation tab: not-installed (empty) and config-loading states, structure clean", async () => {
  setupFull();
  harness.rpcImpls["evolver.status"] = async () => statusNotInstalled;
  const empty = await renderFullScreen();
  await switchTab(empty, 1);
  assertCleanStructure(empty.toJSON());
  await unmountStructure(empty);
  // config loading: status ready but config query never resolves.
  setupFull();
  harness.rpcImpls["evolver.config-get"] = () => new Promise(() => {});
  const loading = await renderStructure(screen());
  await switchTab(loading, 1);
  assertCleanStructure(loading.toJSON());
  await unmountStructure(loading);
});

// ===========================================================================
// P11: agy 账号标记分区 G2 scenarios — empty / with marks / clearing / error /
// degraded / compact, plus the real clear + clear-all interactions.
// ===========================================================================

function setupMarks(impl: (input?: any) => Promise<any>) {
  setupFull();
  harness.rpcImpls["evolver.account-marks"] = impl;
}

test("P11 agy accounts empty: provider running hint + empty state, structure clean", async () => {
  setupMarks(async () => marksEmpty);
  const r = await renderFullScreen();
  await switchTab(r, 3);
  await settleUntil(r, (t) => t.has("暂无被标记账号"));
  assertCleanStructure(r.toJSON());
  const text = new Set<string>(); collectText(r.toJSON(), text);
  assert.ok(text.has("账号提供接口"), "provider status row must render");
  assert.ok(text.has("运行中：进化前自动选择额度充足的账号"), "available provider hint must render");
  await unmountStructure(r);
});

test("P11 agy accounts with marks: email/reason/time/source-run render, structure clean", async () => {
  setupMarks(async () => marksFull);
  const r = await renderFullScreen();
  await switchTab(r, 3);
  await settleUntil(r, (t) => t.has("marked-a@example.com"));
  assertCleanStructure(r.toJSON());
  const text = new Set<string>(); collectText(r.toJSON(), text);
  assert.ok(text.has("marked-a@example.com") && text.has("marked-b@example.com"));
  assert.ok([...text].some((x) => x.includes("资格失败，已永久标记") && x.includes("来源运行 2026-12-12")),
    "mark hint must carry reason + source run");
  assert.ok([...text].some((x) => x.includes("来源运行 2026-12-11")));
  assert.ok(text.has("全部清除"), "clear-all action must render when marks exist");
  await unmountStructure(r);
});

test("P11 agy accounts clear interaction: per-account clear and clear-all call the RPC and refresh", async () => {
  const calls: any[] = [];
  let marks = [p11MarkA, p11MarkB];
  setupMarks(async (input) => {
    calls.push(input);
    if (input?.action === "clear") marks = marks.filter((m) => m.accountId !== input.accountId);
    if (input?.action === "clear-all") marks = [];
    return evolverAccountMarksRpc.output.parse({ ok: true, marks, provider: { available: true }, error: null });
  });
  const r = await renderFullScreen();
  await switchTab(r, 3);
  await settleUntil(r, (t) => t.has("marked-a@example.com"));
  await clickButton(r, "marked-a@example.com: 清除");
  await settleUntil(r, (t) => !t.has("marked-a@example.com"));
  assert.ok(calls.some((c) => c.action === "clear" && c.accountId === p11MarkA.accountId), "clear RPC must carry the accountId");
  const text = new Set<string>(); collectText(r.toJSON(), text);
  assert.ok(text.has("marked-b@example.com"), "the other mark must remain");
  assertCleanStructure(r.toJSON());
  await clickButton(r, "清除全部标记: 全部清除");
  await settleUntil(r, (t) => t.has("暂无被标记账号"));
  assert.ok(calls.some((c) => c.action === "clear-all"), "clear-all RPC must fire");
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

test("P11 agy accounts clearing state: busy label while the mutation is pending, structure clean", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  setupMarks(async (input) => {
    if (input?.action === "clear") {
      await gate;
      return evolverAccountMarksRpc.output.parse({ ok: true, marks: [p11MarkB], provider: { available: true }, error: null });
    }
    return marksFull;
  });
  const r = await renderFullScreen();
  await switchTab(r, 3);
  await settleUntil(r, (t) => t.has("marked-a@example.com"));
  const buttons = r.root.findAllByProps({ accessibilityRole: "button" });
  const target = buttons.find((b: any) => b.props.accessibilityLabel === "marked-a@example.com: 清除");
  assert.ok(target, "clear button must exist");
  await act(async () => { target.props.onPress(); await Promise.resolve(); });
  // Deterministic convergence: flush until the pending-mutation label renders
  // (the gate stays unresolved, so the busy state cannot disappear on its own).
  await settleUntil(r, (t) => t.has("清除中…"));
  const text = new Set<string>(); collectText(r.toJSON(), text);
  assert.ok(text.has("清除中…"), "busy label must render while clearing");
  assertCleanStructure(r.toJSON());
  await act(async () => { release(); await Promise.resolve(); });
  await settle(r);
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

test("P11 agy accounts error: RPC failure renders an error row, structure clean", async () => {
  setupMarks(async () => { throw new Error("daemon offline"); });
  const r = await renderFullScreen();
  await switchTab(r, 3);
  await settleUntil(r, (t) => t.has("无法读取账号标记"));
  assertCleanStructure(r.toJSON());
  // The row double is opaque: the error detail lives in the row's error prop.
  assert.ok(r.root.findAllByProps({ error: "daemon offline" }).length > 0, "error detail must render");
  // R1 O7: the provider hint must switch to the explicit unknown state instead of
  // showing "读取中…" forever next to the error row.
  const text = new Set<string>(); collectText(r.toJSON(), text);
  assert.ok(text.has("状态未知（读取失败）"), "error-state provider hint must render");
  assert.ok(!text.has("读取中…"), "the loading hint must not persist after a read failure");
  await unmountStructure(r);
});

test("P11/R1 O7 agy accounts ok:false result: fixed error row + unknown-state hint, structure clean", async () => {
  setupMarks(async () => marksRpcFailed);
  const r = await renderFullScreen();
  await switchTab(r, 3);
  await settleUntil(r, (t) => t.has("无法读取账号标记"));
  assertCleanStructure(r.toJSON());
  assert.ok(r.root.findAllByProps({ error: "无法读取账号标记，请检查数据目录是否可访问。" }).length > 0,
    "the server's fixed fail-closed error must render");
  const text = new Set<string>(); collectText(r.toJSON(), text);
  assert.ok(text.has("状态未知（读取失败）"), "error-state provider hint must render");
  assert.ok(!text.has("读取中…"), "the loading hint must not persist after a read failure");
  await unmountStructure(r);
});

test("P11 agy accounts degraded (antigravity configured): explicit degradation reason renders, structure clean", async () => {
  setupMarks(async () => marksDegraded);
  // With antigravity configured, a degraded provider is a real warning and must stay explicit.
  harness.rpcImpls["evolver.config-get"] = async () => evolverConfigGetRpc.output.parse({
    ok: true, config: configV2, workspaces: [], providerCatalog: { "antigravity-cli": { available: true, models: [] } },
    capabilities: { syncModel: 1, checkPush: true }, error: null,
  });
  const r = await renderFullScreen();
  await switchTab(r, 3);
  await settleUntil(r, (t) => t.has("账号提供接口未启用（发现文件不存在），已降级为全局登录模式"));
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

test("P11 agy accounts inactive (no antigravity, no provider, no marks): restrained neutral hint, no alarm", async () => {
  setupMarks(async () => marksDegraded); // setupFull leaves providerCatalog empty → antigravity unconfigured
  const r = await renderFullScreen();
  await switchTab(r, 3);
  await settleUntil(r, (t) => t.has("未启用 Antigravity 账号"));
  assertCleanStructure(r.toJSON());
  const text = new Set<string>(); collectText(r.toJSON(), text);
  assert.ok(text.has("未启用 Antigravity 账号"), "restrained neutral hint must render");
  assert.ok(!text.has("账号提供接口未启用（发现文件不存在），已降级为全局登录模式"),
    "the degradation alarm must not render when antigravity is unconfigured and nothing is marked");
  await unmountStructure(r);
});

test("P11 agy accounts compact with marks: structure clean", async () => {
  setupMarks(async () => marksFull);
  const r = await renderFullScreen(true);
  await switchTab(r, 3);
  await settleUntil(r, (t) => t.has("marked-a@example.com"));
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

// ---- v0.13.1: uncontrolled InputRow remount must keep the draft visual value ----

test("add-project dialog keeps the typed path draft when switching back to manual entry", async () => {
  setup();
  const r = await renderFullScreen();
  await switchTab(r, 1);
  await act(async () => { r.root.findAllByProps({ accessibilityLabel: "添加项目" })[0].props.onPress(); });
  const pathInput = () => r.root.findAll((n: any) => n.type === "TextInput" && n.props?.accessibilityLabel === "项目路径")[0];
  const radioByText = (label: string) => {
    const node = r.root.findAll((n: any) =>
      n.type === "Text" && n.props?.children === label && n.parent?.props?.accessibilityRole === "radio")[0];
    assert.ok(node, `expected a radio choice labelled ${label}`);
    assert.ok(node.parent, `the radio choice ${label} must have a pressable parent`);
    return node.parent;
  };
  assert.ok(pathInput(), "the manual path input renders");
  await act(async () => { pathInput().props.onChangeText("/draft/project"); });
  // Selecting a workspace replaces the manual input with a read-only row.
  await act(async () => { r.root.findAllByProps({ accessibilityLabel: "工作区: 手动填写路径" })[0].props.onPress(); });
  await act(async () => { radioByText("Workspace").props.onPress(); });
  assert.equal(pathInput(), undefined, "selecting a workspace unmounts the manual input");
  // Switching back to manual remounts the input: it must show the preserved draft, not "".
  await act(async () => { r.root.findAllByProps({ accessibilityLabel: "工作区: Workspace" })[0].props.onPress(); });
  await act(async () => { radioByText("手动填写路径").props.onPress(); });
  assert.ok(pathInput(), "the manual input remounts");
  assert.equal(pathInput().props.defaultValue, "/draft/project",
    "the remounted input must show the typed draft, not an empty value");
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

test("collapsing and re-expanding custom paths keeps the unsaved path drafts", async () => {
  setup();
  const r = await renderFullScreen();
  await switchTab(r, 3);
  const input = (label: string) => r.root.findAll((n: any) => n.type === "TextInput" && n.props?.accessibilityLabel === label)[0];
  await act(async () => { r.root.findAllByProps({ accessibilityLabel: "自定义路径: 展开" })[0].props.onPress(); });
  assert.ok(input("核心命令路径"), "expanding reveals the path inputs");
  await act(async () => { input("核心命令路径").props.onChangeText("/custom/cli.js"); });
  await act(async () => { input("数据目录").props.onChangeText("/custom/home"); });
  await act(async () => { r.root.findAllByProps({ accessibilityLabel: "自定义路径: 收起" })[0].props.onPress(); });
  assert.equal(input("核心命令路径"), undefined, "collapsing unmounts the inputs");
  await act(async () => { r.root.findAllByProps({ accessibilityLabel: "自定义路径: 展开" })[0].props.onPress(); });
  assert.equal(input("核心命令路径").props.defaultValue, "/custom/cli.js",
    "the remounted input must show the unsaved draft, not the stale saved value");
  assert.equal(input("数据目录").props.defaultValue, "/custom/home");
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

// ---- AE-1: dsh-cli runner hides the model picker and normalizes model to "default" ----
test("AE-1: dsh-cli runner hides the model picker and shows the DSH-profile-default hint", async () => {
  const config = evolverConfigSchema.parse({
    ...configV2,
    runner: { primary: { adapter: "dsh-cli", model: "default", timeoutSeconds: 600 } },
  });
  const providerCatalog = {
    "dsh-cli": {
      available: true,
      models: [
        { id: "default", label: "默认", isDefault: true, thinkingOptions: [] },
        { id: "dsh-x", label: "DSH X", thinkingOptions: [] },
      ],
    },
  };
  setup({ config: evolverConfigGetRpc.output.parse({ ...configGetFull, config, providerCatalog }) });
  const r = await renderFullScreen();
  await switchTab(r, 1);
  const text = new Set<string>();
  collectText(r.toJSON(), text);
  assert.ok(text.has("模型跟随 DSH profile 默认配置"), "dsh-cli must show the DSH-profile-default hint");
  const modelPickers = r.root.findAll((n: any) =>
    typeof n.props?.accessibilityLabel === "string" &&
    (n.props.accessibilityLabel === "模型" || n.props.accessibilityLabel === "模型名称" || n.props.accessibilityLabel.startsWith("模型: ")));
  assert.equal(modelPickers.length, 0, "dsh-cli must not render a model selector or custom model input");
  assertCleanStructure(r.toJSON());
  await unmountStructure(r);
});

test("AE-1: saving a dsh-cli runner normalizes model to default", async () => {
  setup();
  harness.rpcImpls["evolver.config-save"] = async () => ({ ok: true, config: null, error: null });
  const config = evolverConfigSchema.parse({
    ...configV2,
    runner: { primary: { adapter: "dsh-cli", model: "stale-model", timeoutSeconds: 600 } },
  });
  const providerCatalog = evolverConfigGetRpc.output.parse({
    ...configGetFull, config,
    providerCatalog: { "dsh-cli": { available: true, models: [{ id: "default", label: "默认", isDefault: true, thinkingOptions: [] }] } },
  }).providerCatalog;
  const r = await renderStructure(withQuery(h(ModelSection, { config, host: host.id, providerCatalog, theme })));
  // Expand advanced and change the timeout so the form is dirty, then save.
  await toggleCollapsible(r, "展开");
  const timeoutInput = r.root.findAll((n: any) => n.type === "TextInput" && n.props?.accessibilityLabel === "超时（秒）")[0];
  assert.ok(timeoutInput, "expanding advanced reveals the timeout input");
  await act(async () => { timeoutInput.props.onChangeText("700"); });
  const saveButton = r.root.findAll((n: any) => n.props?.accessibilityLabel === "保存")[0];
  assert.ok(saveButton, "a dirty form shows the save button");
  await act(async () => { saveButton.props.onPress(); });
  await settle(r);
  const saveCall = harness.rpcCalls.find((c) => c.name === "evolver.config-save");
  assert.ok(saveCall, "expected a config-save RPC");
  assert.equal(saveCall.input.patch.runner.primary.adapter, "dsh-cli");
  assert.equal(saveCall.input.patch.runner.primary.model, "default", "dsh-cli model must normalize to default on save");
  await unmountStructure(r);
});
