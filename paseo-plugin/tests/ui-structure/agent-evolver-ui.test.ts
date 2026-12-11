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
import { queryRoot, configQueryKey } from "../../client/sections/common.tsx";
import { MethodologyModal } from "../../client/sections/methodology-modal.tsx";
import { ReportModal } from "../../client/sections/reports.tsx";
import {
  evolverStatusRpc, evolverConfigGetRpc, evolverConfigSchema, evolverInspectRpc,
  evolverLogsRpc, evolverProjectRpc, evolverSchedulerRpc, evolverEvolveRpc, evolverCredentialsRpc, evolverDoctorRpc,
} from "../../shared/contracts.ts";
import { evolverReportsRpc } from "../../shared/reports.ts";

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
  harness.rpcImpls["evolver.project"] = async () => evolverProjectRpc.output.parse({ ok: true, data: [], message: "", error: null });
  harness.rpcImpls["evolver.scheduler"] = async () => evolverSchedulerRpc.output.parse({ ok: true, schedulerOk: true, backend: "cron", details: [], schedule: null, warnings: [], error: null });
  harness.rpcImpls["evolver.evolve"] = async () => evolverEvolveRpc.output.parse({ ok: true, summary: "", raw: null, error: null });
  harness.rpcImpls["evolver.credentials"] = async () => evolverCredentialsRpc.output.parse({ ok: true, error: null });
  harness.rpcImpls["evolver.doctor"] = async () => evolverDoctorRpc.output.parse({ ok: true, reportOk: true, checks: [], error: null });
  harness.rpcImpls["evolver.reports"] = async () => evolverReportsRpc.output.parse({ ok: true, action: "list", reports: [], lastSeenReportId: null });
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

/** Flush act until the rendered tree stops changing (chained react-query settles). */
async function settle(renderer?: any) {
  let prev = renderer ? JSON.stringify(renderer.toJSON()) : "";
  for (let i = 0; i < 40; i++) {
    await act(async () => { await Promise.resolve(); });
    if (!renderer) continue;
    const cur = JSON.stringify(renderer.toJSON());
    if (cur === prev) break;
    prev = cur;
  }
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

test("coverage: all 14 interface files render distinctive content across tabs/modals", async () => {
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
  };
  for (const [file, marker] of Object.entries(expected)) {
    assert.ok(text.has(marker), file + " must render distinctive content: " + marker);
  }
});
