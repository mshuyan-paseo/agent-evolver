/**
 * 137-C 验收返工 R2（先红后绿）：插件 RPC / 智能体工具返回值的结构化脱敏契约。
 *
 * 反证（主控已核实，本轮源码复核成立）：核心 redactText 只覆盖 cli.ts 顶层报错与
 * collector/record-mistake/prompts/reconcile/rollback-decision/run-log；push-check detail
 * （src/pack/push-check.ts:279 直拼 packDir）、doctor checks、scheduler details/warnings
 * （launchd/systemd/windows 输出目录与原始错误）等结构化成功 JSON 均不经脱敏。
 * R1 报告"插件信任核心输出"的排除依据不成立，R2 在插件 server 端按字段用途统一把关。
 *
 * 契约级泄漏测试：假 CLI 在每个 RPC 回执的每个字符串字段注入自定义数据目录标记与
 * cliPath 标记，经真实 contribute 处理器调用后递归扫描返回值——只有字段分类表中
 * "功能数据"白名单路径允许保留标记，其余出现即失败。新增字段默认按展示文本脱敏，
 * 未更新白名单的功能字段会被功能不回归用例抓到。
 *
 * 功能数据（项目路径/id/版本/分支/确认令牌/指纹等会被回传或用于操作）不得脱敏；
 * 长展示内容（markdown/playbook/charter）按单字段脱敏但不截断（REQ-04/REQ-14）。
 */
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import contribute from "../index.server.ts";
import { createEvolverTools } from "../server/agent-tools.ts";

const HOME_MARKER = "evolver-137c-r2-home";
const CONFIRMATION = "b".repeat(64);
const SHA = "c".repeat(64);
const FINGERPRINT = "SHA256:" + "A".repeat(43);
const ISO = "2026-12-22T10:30:00.000Z";

const customHome = () => {
  const home = path.join(path.parse(os.homedir()).root, HOME_MARKER);
  assert.ok(!home.startsWith(os.homedir() + path.sep), "precondition: outside OS home");
  return home;
};

type Values = { cliPath: string; evolverHome?: string; injectTools: boolean; fallbackScheduler: boolean };

function makeServer(values: Values) {
  const handlers = new Map<string, (input: any, ctx?: any) => Promise<any>>();
  const cleanup = contribute({
    registerSettings: () => ({ read: async () => ({ status: "ready", values }), subscribe: () => () => {} }),
    addHook: () => () => {},
    handle: (contract: { name: string }, handler: any) => { handlers.set(contract.name, handler); },
  } as unknown as Parameters<typeof contribute>[0]);
  return { handlers, cleanup };
}

/** Fake CLI: every receipt string field carries the injected markers (recipe-driven). */
function fakeCliSource() {
  return [
    "import { readFileSync } from 'node:fs';",
    "const args = process.argv.slice(2);",
    "const recipe = JSON.parse(readFileSync(new URL('./recipe.json', import.meta.url), 'utf8'));",
    "const cmd = args[0];",
    "const out = (v) => process.stdout.write(JSON.stringify(v) + '\\n');",
    "const sub = cmd === 'credentials' ? ':' + args.slice(1, 3).filter(a => a && !a.startsWith('-')).join(':') : (args[1] && !args[1].startsWith('-') ? ':' + args[1] : '');",
    "const key = cmd + sub + (args.includes('--capabilities') ? ':capabilities' : '') + (args.includes('--sync-model') ? ':sync-model' : '') + (args.includes('--patch') ? ':patch' : '') + (args.includes('--check-push') ? ':check-push' : '') + (args.includes('--preview') ? ':preview' : '') + (args.some(a => a.startsWith('--confirm=')) ? ':confirm' : '') + (cmd === 'report' ? (args.includes('--list') ? ':list' : args.includes('--json') ? ':json' : '') : '');",
    "const receipt = recipe[key] ?? recipe[cmd];",
    "if (receipt === undefined) { process.stderr.write('unknown command ' + key + '\\n'); process.exit(1); }",
    "out(receipt);",
  ].join("\n");
}

async function sandbox(t: TestContext, markerHome: string, overrides: Record<string, unknown> = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "evolver-137c-r2-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const core = path.join(root, "core");
  await mkdir(path.join(core, "dist"), { recursive: true });
  await writeFile(path.join(core, "package.json"), JSON.stringify({ name: "agent-evolver", version: "0.14.1" }), "utf8");
  const cli = path.join(core, "dist", "cli.mjs");
  const mark = path.join(markerHome, "marker-dir");
  await writeFile(cli, fakeCliSource(), "utf8");
  await writeFile(path.join(core, "dist", "recipe.json"), JSON.stringify({ ...receipts(mark, cli), ...overrides }), "utf8");
  return { root, cli, mark, sandboxHome: path.join(root, "sandbox-home") };
}

/** Recursively collect dot paths (arrays as []) of strings still carrying a marker. */
function markerPaths(value: unknown, markers: string[], prefix: string[] = []): string[] {
  if (typeof value === "string") {
    return markers.some(m => value.includes(m)) ? [prefix.join(".")] : [];
  }
  if (Array.isArray(value)) {
    const last = prefix[prefix.length - 1] ?? "";
    return value.flatMap(item => markerPaths(item, markers, [...prefix.slice(0, -1), last + "[]"]));
  }
  if (value !== null && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => markerPaths(v, markers, [...prefix, k]));
  }
  return [];
}

function whitelisted(pathStr: string, functional: string[]): boolean {
  return functional.some(pattern => {
    if (pattern.endsWith(".*")) {
      const base = pattern.slice(0, -2);
      return pathStr === base || pathStr.startsWith(base + ".") || pathStr.startsWith(base + "[");
    }
    return pathStr === pattern;
  });
}

async function callRpc(t: TestContext, rpc: string, input: unknown, opts: {
  home?: string; envHome?: string; recipe?: Record<string, unknown>; functional: string[];
}) {
  // home: "sandbox" → a tmpdir data home (for flows that write plugin state);
  // a concrete path → the synthetic custom home; envHome → AGENT_EVOLVER_HOME-only.
  const probe = await sandbox(t, opts.envHome ?? (opts.home && opts.home !== "sandbox" ? opts.home : path.join(os.tmpdir(), "evolver-137c-r2-probe")));
  const effectiveHome = opts.home === "sandbox" ? probe.sandboxHome : (opts.home ?? probe.sandboxHome);
  const { cli, mark } = await sandbox(t, opts.envHome ?? effectiveHome, opts.recipe ?? {});
  if (opts.envHome) {
    const previous = process.env.AGENT_EVOLVER_HOME;
    process.env.AGENT_EVOLVER_HOME = opts.envHome;
    t.after(() => { if (previous === undefined) delete process.env.AGENT_EVOLVER_HOME; else process.env.AGENT_EVOLVER_HOME = previous; });
  }
  const values: Values = { cliPath: cli, evolverHome: opts.envHome ? undefined : effectiveHome, injectTools: true, fallbackScheduler: false };
  if (opts.envHome) delete values.evolverHome;
  const { handlers, cleanup } = makeServer(values);
  t.after(cleanup);
  const result = await handlers.get(rpc)!(input, { paseo: undefined });
  const markers = [mark, cli];
  const leaked = markerPaths(result, markers).filter(p => !whitelisted(p, opts.functional));
  assert.deepEqual(leaked, [], rpc + " display fields must not carry private markers; leaked: " + leaked.join(", "));
  return { result, mark, cli, effectiveHome };
}

// --- 字段分类表（功能数据白名单；与报告 R2 表一致） -------------------------------------------

const F_STATUS = ["cliPath", "evolverHome", "managedCorePath", "coreVersion", "packVersion",
  "lastSyncedAt", "lastCheckedAt", "lastPulledAt", "lastDeploymentAt", "lastRemoteHead", "publicationState",
  "deployedTargets[]", "defaultScope", "hostname", "syncModel.*", "schedule.*", "rollbackTags[]", "projects[].*",
  "coreAutoUpgrade.state", "coreAutoUpgrade.from", "coreAutoUpgrade.to", "coreAutoUpgrade.at",
  "scheduler.backend", "scheduler.schedule.*", "scheduler.platform",
  "fallbackScheduler.enabled", "fallbackScheduler.active", "fallbackScheduler.jobs[].task", "fallbackScheduler.jobs[].nextAt", "fallbackScheduler.jobs[].last.at",
  "latestScorecard.date", "latestScorecard.activeVersion", "latestScorecard.rollbackDecision.tier",
  "recentRetros[].date", "recentRetros[].mode"];
const F_SYNC = ["version", "syncedTargets[]", "publication", "runId"];
const F_CONFIG_GET = ["config.*", "workspaces[].*", "providerCatalog.*", "capabilities.*"];
const F_CONFIG_SAVE = ["config.*", "preview.*", "sourceStatus", "recoveryId", "runId"];
const F_PUSH_CHECK = ["result.code", "result.protocol", "result.branch"];
const F_INSPECT = ["version", "branch", "rollbackTags[]", "skills[].name", "skills[].path",
  "pendingReviews[].reviewArtifactPath", "pendingReviews[].contentSha256", "pendingReviews[].baseVersion",
  "pendingReviews[].version", "pendingReviews[].reviewCommit", "pendingReviews[].baseFingerprint",
  "pendingReviews[].publishedFingerprint", "pendingReviews[].appliedVersion", "pendingReviews[].appliedAt",
  "pendingReviews[].reviewBranch", "pendingReviews[].date", "pendingReviews[].createdAt",
  "pendingReviews[].proposal.principleChanges[].id", "pendingReviews[].proposal.principleChanges[].action",
  "pendingReviews[].proposal.principleChanges[].replacesIds[]", "pendingReviews[].proposal.principleChanges[].demoteToSkill",
  "pendingReviews[].proposal.principleChanges[].domain", "pendingReviews[].proposal.principleChanges[].targetMistakeClass",
  "pendingReviews[].failedSources[].source",
  "candidates[].mistakeClass", "candidates[].severity", "candidates[].status", "candidates[].proposedDomain",
  "candidates[].firstSeen", "candidates[].lastSeen", "candidates[].sessionIds[]",
  "hardenSuggestions[].id", "hardenSuggestions[].mechanism", "hardenSuggestions[].targetMistakeClass",
  "hardenSuggestions[].relatedPrincipleId", "hardenSuggestions[].createdAt",
  "recentRetros[].date", "recentRetros[].mode",
  "manifest.schemaVersion", "manifest.packVersion", "manifest.updatedAt",
  "manifest.principles[].id", "manifest.principles[].status", "manifest.principles[].domain",
  "manifest.principles[].introducedIn", "manifest.principles[].lastTouchedIn", "manifest.principles[].targetMistakeClass", "manifest.principles[].playbook",
  "manifest.skills[].name", "manifest.skills[].path", "manifest.revertedVersionRanges[].after", "manifest.revertedVersionRanges[].before"];
const F_REVIEW_APPLY = ["appliedVersion", "reviewArtifactPath", "runId"];
const F_EVOLVE = ["action", "version", "runId"];
const F_ROLLBACK = ["rolledBackTo", "preview.*", "runId"];
const F_CREDENTIALS = ["status.*", "host.*", "pushCheck.code", "pushCheck.protocol", "pushCheck.branch"];
const F_INSTALL = ["installedVersion", "cliPath", "evolverHome", "coreDir", "shimPath", "packVersion", "syncedTargets[]", "scheduler", "runId"];
const F_UNINSTALL = ["runId"];
const F_DOCTOR = ["runId"];
const F_SCHEDULER = ["backend", "schedule.*", "platform",
  "fallbackScheduler.enabled", "fallbackScheduler.active", "fallbackScheduler.jobs[].task", "fallbackScheduler.jobs[].nextAt", "fallbackScheduler.jobs[].last.at"];
const F_LOGS = ["entries[].id", "entries[].startedAt", "entries[].finishedAt", "entries[].command", "entries[].action",
  "entries[].scope", "entries[].trigger", "entries[].status", "entries[].versionBefore", "entries[].versionAfter",
  "entries[].runnerFailure.runner", "entries[].runnerFailure.code", "entries[].runnerFailure.signal"];
const F_PROJECT = ["data[].id", "data[].rootPath", "data[].packVersion",
  "data.id", "data.rootPath", "data.packVersion", "data.project.*",
  "data.snapshots[]", "data.pendingReviews[]",
  "data.reviewSummaries[].path", "data.reviewSummaries[].version", "data.reviewSummaries[].contentSha256", "data.reviewSummaries[].baseVersion",
  "data.reviewSummaries[].principles[].id", "data.reviewSummaries[].principles[].action", "data.reviewSummaries[].failedSources[].source",
  "data.pendingReviews[].reviewArtifactPath", "data.pendingReviews[].version", "data.pendingReviews[].contentSha256",
  "data.pendingReviews[].baseVersion", "data.pendingReviews[].createdAt",
  "data.pendingReviews[].principles[].id", "data.pendingReviews[].principles[].action", "data.pendingReviews[].failedSources[].source",
  "runId"];
const F_MARKS = ["marks[].accountId", "marks[].email", "marks[].reason", "marks[].markedAt", "marks[].runId", "provider.available", "provider.reason"];
const F_REPORTS = ["action", "reports[].id", "reports[].createdAt", "reports[].mode", "reports[].scope", "reports[].trigger",
  "reports[].outcome", "reports[].version", "lastSeenReportId",
  "report.id", "report.createdAt", "report.mode", "report.scope", "report.trigger", "report.outcome", "report.version"];
const F_RECORD = ["incidentId", "date"];
const F_TOOL_LIBRARY = ["mode", "tools[].id", "tools[].category", "tools[].status", "tools[].platforms[]", "tools[].updatedAt", "tools[].activeScriptCount", "tools[].hostStatus",
  "hosts[].hostId", "hosts[].os", "hosts[].hasEvolver", "hosts[].toolCount", "hosts[].updatedAt",
  "tool.id", "tool.schemaVersion", "tool.category", "tool.status", "tool.platforms[]", "tool.updatedAt", "tool.fingerprints.*",
  "tool.scripts[].id", "tool.scripts[].file", "tool.scripts[].runtime", "tool.scripts[].platforms[]", "tool.scripts[].sideEffect",
  "tool.scripts[].requiresAuth", "tool.scripts[].verified", "tool.scripts[].status", "tool.scripts[].parameters[].name",
  "scripts[].id", "scripts[].file", "scripts[].runtime", "scripts[].platforms[]", "scripts[].sideEffect",
  "scripts[].requiresAuth", "scripts[].verified", "scripts[].status", "scripts[].parameters[].name",
  "hostStatuses[].hostId", "hostStatuses[].status", "hostStatuses[].hasEvolver",
  "candidates[].id", "candidates[].category", "candidates[].platforms[]", "candidates[].activeScriptCount", "candidates[].fingerprints.*",
  "candidates[].hostStatus[].hostId", "candidates[].hostStatus[].status",
  "host.hostId", "host.serverId", "host.os", "host.hasEvolver", "host.schemaVersion", "host.updatedAt",
  "host.tools[].toolId", "host.tools[].status", "host.tools[].recordedByHost", "host.tools[].verifiedAt"];

// --- 回执构造：每个字符串字段注入标记 ---------------------------------------------------------

const pushCheckReceipt = (mark: string, cli: string) => ({
  ok: false, code: "no_repo", protocol: "local", remoteDisplay: null, branch: "main",
  detail: `本地规则仓库尚未初始化：${mark}（CLI ${cli}）`,
  guidance: `请先完成规则同步或初始化本地规则仓库，再开启推送。${mark}`,
});

function receipts(mark: string, cli: string) {
  const config = { schemaVersion: 2, syncModel: { evolve: { enabled: true }, pull: { enabled: true, checkOnOpen: false }, push: { enabled: false } },
    pack: { remoteUrl: "https://example.test/repo.git", branch: "main" }, targets: { enabled: ["dsh"] }, schedule: { timezone: "Asia/Shanghai" } };
  const schedule = { timezone: "Asia/Shanghai", syncCron: "0 */6 * * *", dailyEvolveCron: "0 3 * * *", weeklyEvolveCron: "0 4 * * 0" };
  const health = { ok: true, backend: "windows-task", details: [`任务检测 ${mark} ${cli}`], schedule, available: true, platform: "win32", unavailableReason: `后端不可用 ${mark}` };
  return {
    "config:capabilities": { ok: true, capabilities: { syncModel: 1, verifyPush: true, checkPush: true } },
    "config:sync-model": config,
    config,
    "config:patch": config,
    "config:check-push": pushCheckReceipt(mark, cli),
    "subscribe:preview": { status: "preview", local: null, incoming: null, confirmRequired: true, confirmation: CONFIRMATION },
    "subscribe:confirm": { status: "connected", recoveryId: `rec-${mark}` },
    inspect: { ok: true, version: "1.2.0", remoteUrl: `https://example.test/repo.git?x=${mark}`, branch: "main", packDir: mark,
      coreMarkdown: `# CORE ${mark} ${cli}`, manifest: { schemaVersion: 1, packVersion: "1.2.0", updatedAt: ISO,
        coreBudget: { maxChineseChars: 2200, maxPrinciples: 15, maxBytes: 12000 },
        principles: [{ id: "P-TEST-01", title: `标题 ${mark}`, domain: "verification", status: "active", introducedIn: "1.0.0", lastTouchedIn: "1.2.0", targetMistakeClass: "x", playbook: "methodology-verification" }],
        skills: [{ name: "methodology-verification", path: "skills/methodology-verification/SKILL.md", description: `描述 ${mark}` }],
        changelogSummary: `摘要 ${mark}` },
      skills: [{ name: "methodology-verification", path: "skills/methodology-verification/SKILL.md", description: `描述 ${mark}`, content: `技能全文 ${mark} ${cli}` }],
      changelogMarkdown: `# 更新日志 ${mark}`,
      pendingReviews: [{ schemaVersion: 1, date: "2026-12-22", createdAt: ISO, version: "1.3.0", summary: `评审摘要 ${mark}`,
        repoDir: mark, reviewBranch: "review/x", reviewArtifactPath: path.join(mark, "review.json"),
        proposal: { principleChanges: [{ action: "add", id: "P-NEW-01", title: `新原则 ${mark}`, actionText: `动作 ${mark}` }], changelogBullets: [`条目 ${mark}`], reportHighlights: [`亮点 ${mark}`] },
        scorecard: { note: `评分 ${mark}` }, contentSha256: SHA, baseVersion: "1.2.0",
        failedSources: [{ source: "claude", error: `采集失败 ${mark}` }] }],
      hardenSuggestions: [{ id: "h1", title: `加固 ${mark}`, targetMistakeClass: "x", mechanism: "hook", description: `描述 ${mark}` }],
      candidates: [{ mistakeClass: "x", severity: "normal", occurrences: 1, sessionIds: ["s1"], firstSeen: ISO, lastSeen: ISO, status: "observing", proposedDomain: "verification", summary: `候选 ${mark}`, l3RootCause: `根因 ${mark}` }],
      recentRetros: [{ date: "2026-12-22", mode: "daily", summary: `复盘 ${mark}` }],
      rollbackTags: ["v1.2.0"] },
    "review:apply": { ok: true, appliedVersion: "1.3.0", reviewArtifactPath: path.join(mark, "review.json"), reviewBranch: "review/x", synced: true },
    evolve: { ok: true, action: "published", newVersion: "1.3.0", summary: `进化摘要 ${mark} ${cli}`,
      proposal: { analysisSummary: `分析 ${mark}`, principleChanges: [{ action: "add", id: "P-NEW-01", title: `标题 ${mark}`, actionText: `动作 ${mark}` }], changelogBullets: [`条目 ${mark}`], reportHighlights: [`亮点 ${mark}`] },
      publish: { newVersion: "1.3.0", tag: "v1.3.0", note: `发布 ${mark}` },
      projects: [{ projectDir: mark, result: { action: "published", newVersion: "1.3.0", summary: `项目 ${mark}` } }] },
    "rollback:preview": { head: "abc123", current: "abc123", target: "v1.2.0", releases: ["v1.2.0", "v1.1.0"], confirmation: CONFIRMATION },
    rollback: { rollback: { restoredFromTag: "v1.2.0", newVersion: "1.2.1" }, synced: { warnings: [`同步告警 ${mark}`], incompleteTargets: [] }, pushed: true, push: { warnings: [`推送告警 ${mark} ${cli}`] } },
    "credentials:ssh:status": { configured: true, username: `user-${mark}`, publicKey: `ssh-ed25519 AAAA ${mark}`, fingerprint: FINGERPRINT },
    "credentials:test": { ...pushCheckReceipt(mark, cli), ok: false, status: `检测 ${mark}` },
    "credentials:ssh:inspect-host": { host: "example.test", port: 22, fingerprints: [FINGERPRINT] },
    doctor: { ok: true, checks: [{ name: "node", status: "warn", detail: `Node 检测 ${mark} ${cli}` }, { name: "pack", status: "fail", detail: `规则包检测 ${mark}` }] },
    "scheduler:status": { ok: true, backend: "windows-task", details: [`任务检测 ${mark} ${cli}`], schedule, available: true, platform: "win32", unavailableReason: `后端不可用 ${mark}`, warnings: [`定时告警 ${mark}`] },
    "scheduler:install": { ok: true, backend: "windows-task", health, schedule, warnings: [`安装告警 ${mark} ${cli}`] },
    logs: { ok: true, logFile: path.join(mark, "runs.jsonl"), total: 1, entries: [{ id: "r1", startedAt: ISO, finishedAt: ISO, durationMs: 100,
      command: "sync", action: `动作 ${mark}`, trigger: "paseo", status: "ok", versionBefore: "1.1.0", versionAfter: "1.2.0",
      summary: `运行摘要 ${mark}`, error: `运行错误 ${mark}`, details: { note: `明细 ${mark} ${cli}` },
      runnerFailure: { runner: "mock", exitCode: 1, code: "E1", signal: "SIGTERM", stderrTail: `执行器 stderr ${mark}` } }] },
    "project:list": [{ id: "proj-1", name: `项目名 ${mark}`, rootPath: mark, enabled: true, publishMode: "auto", syncClaudeProjectRules: true, syncSkills: false, packVersion: "1.2.0", principleCount: 1, pendingReviewsCount: 1, snapshotCount: 0 }],
    "project:status": { ok: true, project: { id: "proj-1", name: `项目名 ${mark}`, rootPath: mark, enabled: true, publishMode: "auto", syncClaudeProjectRules: true, syncSkills: false },
      manifest: { note: `清单 ${mark}` }, packVersion: "1.2.0", snapshots: [`快照 ${mark}`],
      pendingReviews: [{ reviewArtifactPath: path.join(mark, "review.json"), version: "1.3.0", createdAt: ISO, summary: `评审 ${mark}`,
        principles: [{ id: "P-NEW-01", action: "add", title: `标题 ${mark}` }], contentSha256: SHA, baseVersion: "1.2.0",
        failedSources: [{ source: "claude", error: `失败 ${mark}` }] }],
      pendingReviewsCount: 1, latestScorecard: { note: `评分 ${mark}` }, reviewSummaries: [] },
    "project:enable": { ok: true, id: "proj-1", rootPath: mark, name: `项目名 ${mark}` },
    "account-marks:list": { ok: true, marks: [{ accountId: "acc-1", email: `user@example.test-${mark}`, reason: "eligibility", detail: `标记详情 ${mark} ${cli}`, markedAt: ISO, runId: "r1" }], provider: { available: true }, error: null },
    "report:json": { report: { id: "2026-12-22-103000-daily", createdAt: ISO, mode: "daily", scope: "global", trigger: "paseo", outcome: "published", headline: `标题 ${mark}`, needsAction: `需要 ${mark}`, autoHandling: `处理 ${mark}`, version: "1.3.0", important: true }, markdown: `# 报告全文 ${mark} ${cli}` },
    "report:list": [],
    "record-mistake": { id: "inc-1", date: "2026-12-22", summary: `失误 ${mark}`, severity: "normal", sources: ["paseo"], sessionId: null, scope: "global", project: null, signalType: "MANUAL_RECORD" },
    collect: { sessionsCollected: 1, arcsStitched: 1, incidentsCreated: 1, bySource: { dsh: 1 }, dryRun: true },
    sync: { skipped: false, version: "1.2.0", syncedTargets: ["dsh"], warnings: [`同步告警 ${mark} ${cli}`], reason: `原因 ${mark}` },
    uninstall: { ok: false, error: `卸载失败 ${mark} ${cli}`, warnings: [`卸载告警 ${mark}`], preservedPaths: [mark] },
    "tool-library:list": { ok: true, mode: "list", tools: [{ id: "tool-a", name: `工具名 ${mark}`, category: "cli", summary: `摘要 ${mark}`, status: "active", platforms: ["windows"], updatedAt: ISO, activeScriptCount: 1, notFor: [`边界 ${mark}`] }],
      hosts: [{ hostId: "host-1", displayName: `主机 ${mark}`, os: "windows", hasEvolver: true, toolCount: 1, updatedAt: ISO }] },
    "tool-library:lookup": { ok: true, mode: "detail", tool: { schemaVersion: 1, id: "tool-a", name: `工具名 ${mark}`, category: "cli", summary: `摘要 ${mark}`, status: "active", platforms: ["windows"],
      fingerprints: { executables: ["git"] }, notFor: [`边界 ${mark}`],
      scripts: [{ id: "s1", title: `脚本 ${mark}`, file: "scripts/run.ps1", runtime: "pwsh", platforms: ["windows"], sideEffect: "read-only", requiresAuth: false, verified: true, status: "active", summary: `脚本摘要 ${mark}`, parameters: [{ name: "p", description: `参数 ${mark}`, default: `默认 ${mark}` }], usage: `用法全文 ${mark} ${cli}` }],
      updatedAt: ISO }, playbook: `手册全文 ${mark} ${cli}`, scripts: [{ id: "s1", title: `脚本 ${mark}`, file: "scripts/run.ps1", runtime: "pwsh", platforms: ["windows"], sideEffect: "read-only", requiresAuth: false, verified: true, status: "active", summary: `脚本摘要 ${mark}`, parameters: [], usage: `用法 ${mark}`, authNote: `授权说明 ${mark}` }] },
    "tool-library:toggle": { ok: true },
    "tool-library:delete": { ok: true },
  };
}

// --- 契约级逐 RPC 泄漏扫描 ---------------------------------------------------------------------

test("R2: evolver.sync display fields are sanitized, functional fields survive", async (t) => {
  const home = customHome();
  const { result, mark } = await callRpc(t, "evolver.sync", {}, { home, recipe: {}, functional: F_SYNC });
  void mark;
  assert.equal(result.ok, true);
});

test("R2: evolver.status forwards sanitized scheduler details and keeps functional data", async (t) => {
  const home = customHome();
  const { result, mark, cli } = await callRpc(t, "evolver.status", { includeScheduler: true }, { home, recipe: {}, functional: F_STATUS });
  assert.equal(result.ok, true);
  assert.equal(result.evolverHome, home);
  assert.equal(result.cliPath, cli);
  assert.ok(result.scheduler.details[0].includes("任务检测"), "guidance wording survives");
  assert.ok(!result.scheduler.details[0].includes(mark));
});

test("R2: evolver.config-get keeps the functional config subtree", async (t) => {
  const home = customHome();
  const { result } = await callRpc(t, "evolver.config-get", {}, { home, recipe: {}, functional: F_CONFIG_GET });
  assert.equal(result.ok, true);
  assert.equal(result.config.pack.branch, "main");
});

test("R2: evolver.config-save patch keeps config, sanitizes error surface", async (t) => {
  const home = customHome();
  const { result } = await callRpc(t, "evolver.config-save", { patch: { syncModel: { pull: { enabled: true } } } }, { home, recipe: {}, functional: F_CONFIG_SAVE });
  assert.equal(result.ok, true);
});

test("R2: evolver.push-check no_repo detail is masked but guidance still actionable", async (t) => {
  const home = customHome();
  const { result, mark } = await callRpc(t, "evolver.push-check", {}, { home, recipe: {}, functional: F_PUSH_CHECK });
  assert.equal(result.ok, false, "no_repo push check is a negative result");
  assert.equal(result.result.code, "no_repo");
  assert.ok(result.result.detail.includes("本地规则仓库尚未初始化"), "the actionable wording survives");
  assert.ok(!result.result.detail.includes(mark), "packDir must be masked");
  assert.ok(result.result.guidance.includes("请先完成规则同步"), "guidance survives");
  assert.ok(!String(result.error).includes(mark), "the forwarded detail error is masked too");
});

test("R2: evolver.inspect masks display text, keeps review tokens and long content", async (t) => {
  const home = customHome();
  const { result, mark } = await callRpc(t, "evolver.inspect", {}, { home, recipe: {}, functional: F_INSPECT });
  assert.equal(result.ok, true);
  assert.equal(result.pendingReviews[0].contentSha256, SHA);
  assert.ok(result.pendingReviews[0].reviewArtifactPath.includes(mark), "review path is functional (passed to review-apply)");
  assert.ok(result.coreMarkdown.includes("# CORE"), "long content survives");
  assert.ok(!result.coreMarkdown.includes(mark), "long content is redacted without truncation");
  assert.ok(result.coreMarkdown.length > 800 || !result.coreMarkdown.includes(mark));
});

test("R2: evolver.review-apply keeps functional tokens", async (t) => {
  const home = customHome();
  const { result } = await callRpc(t, "evolver.review-apply", { reviewPath: path.join(customHome(), "review.json"), expectedDigest: SHA }, { home, recipe: {}, functional: F_REVIEW_APPLY });
  assert.equal(result.ok, true);
  assert.equal(result.appliedVersion, "1.3.0");
});

test("R2: evolver.evolve masks error/raw display strings, keeps action/version", async (t) => {
  const home = customHome();
  const { result, mark, cli } = await callRpc(t, "evolver.evolve", { mode: "daily", scope: "global" }, { home, recipe: {}, functional: F_EVOLVE });
  assert.equal(result.ok, true);
  assert.equal(result.action, "published");
  assert.equal(result.version, "1.3.0");
  assert.ok(result.raw, "evolve detail raw survives");
  assert.equal(result.raw.action, "published");
  assert.deepEqual(markerPaths(result.raw, [mark, cli]), [], "raw display strings are redacted (value-level scan)");
  assert.ok(!result.summary.includes(mark));
});

test("R2: evolver.rollback preview tokens survive, restore warnings masked", async (t) => {
  const home = customHome();
  const preview = await callRpc(t, "evolver.rollback", { operation: "preview", toTag: "v1.2.0" }, { home, recipe: {}, functional: F_ROLLBACK });
  assert.equal(preview.result.preview.confirmation, CONFIRMATION);
  const restore = await callRpc(t, "evolver.rollback", { operation: "restore", toTag: "v1.2.0", expectedHead: "abc123", confirmation: CONFIRMATION, reason: "fixture" }, { home, recipe: {}, functional: F_ROLLBACK });
  assert.equal(restore.result.ok, true);
  assert.ok(restore.result.warnings.length >= 1);
});

test("R2: evolver.credentials keeps fingerprints/publicKey, masks push-check detail", async (t) => {
  const home = customHome();
  const status = await callRpc(t, "evolver.credentials", { action: "ssh-status" }, { home, recipe: {}, functional: F_CREDENTIALS });
  assert.equal(status.result.status.fingerprint, FINGERPRINT);
  const host = await callRpc(t, "evolver.credentials", { action: "ssh-inspect-host", source: "example.test" }, { home, recipe: {}, functional: F_CREDENTIALS });
  assert.deepEqual(host.result.host.fingerprints, [FINGERPRINT]);
  const check = await callRpc(t, "evolver.credentials", { action: "test", source: "example.test" }, { home, recipe: {}, functional: F_CREDENTIALS });
  assert.ok(!String(check.result.pushCheck?.detail ?? "").includes(customHome()));
});

test("R2: evolver.core-install keeps install paths, masks doctor/warnings", async (t) => {
  const home = customHome();
  const { root, cli, mark } = await sandbox(t, home, {});
  const source = path.join(root, "installer-source");
  await mkdir(path.join(source, "scripts"), { recursive: true });
  const receipt = { ok: false, packageVersion: "0.14.1", cliEntryPath: cli, coreDir: path.join(home, "core"),
    shimPath: path.join(home, "bin", "agent-evolver.cmd"),
    init: { sync: { version: "1.2.0", syncedTargets: ["dsh"], warnings: [`同步告警 ${mark}`] }, starterPack: { version: "1.2.0" }, scheduler: "windows-task" },
    doctor: { ok: false, checks: [{ name: "pack", status: "fail", detail: `体检 ${mark} ${cli}` }] },
    warnings: [`安装告警 ${mark}`], error: `安装失败 ${mark} ${cli}` };
  await writeFile(path.join(source, "scripts", "install.mjs"), `console.log(${JSON.stringify(JSON.stringify(receipt))}); process.exitCode = 1;\n`);
  const values: Values = { cliPath: cli, evolverHome: home, injectTools: true, fallbackScheduler: false };
  const { handlers, cleanup } = makeServer(values);
  t.after(cleanup);
  const result = await handlers.get("evolver.core-install")!({ source });
  assert.equal(result.ok, false);
  assert.equal(result.cliPath, cli, "install cliPath is functional data");
  assert.equal(result.evolverHome, home);
  for (const warning of result.warnings) assert.ok(!warning.includes(mark));
  for (const check of result.doctor?.checks ?? []) assert.ok(!check.detail.includes(mark));
  assert.ok(!String(result.error).includes(mark));
});

test("R2: evolver.core-uninstall masks receipt error/warnings/preservedPaths", async (t) => {
  const home = customHome();
  const { result } = await callRpc(t, "evolver.core-uninstall", {}, { home, recipe: {}, functional: F_UNINSTALL });
  assert.equal(result.ok, false);
});

test("R2: evolver.doctor masks check details", async (t) => {
  const home = customHome();
  const { result, mark } = await callRpc(t, "evolver.doctor", {}, { home, recipe: {}, functional: F_DOCTOR });
  assert.equal(result.ok, true);
  assert.equal(result.checks.length, 2);
  for (const check of result.checks) {
    assert.ok(!check.detail.includes(mark));
    assert.ok(check.detail.includes("检测"), "check guidance survives");
  }
});

test("R2: evolver.scheduler status/install details and warnings masked, schedule kept", async (t) => {
  const home = customHome();
  const status = await callRpc(t, "evolver.scheduler", { action: "status" }, { home, recipe: {}, functional: F_SCHEDULER });
  assert.equal(status.result.schedule.timezone, "Asia/Shanghai");
  assert.ok(!status.result.details[0].includes(customHome()));
  const install = await callRpc(t, "evolver.scheduler", { action: "install" }, { home, recipe: {}, functional: F_SCHEDULER });
  assert.ok(install.result.warnings.length >= 1);
});

test("R2: evolver.logs masks summary/error/details/stderrTail, keeps entry identifiers", async (t) => {
  const home = customHome();
  const { result, mark } = await callRpc(t, "evolver.logs", {}, { home, recipe: {}, functional: F_LOGS });
  assert.equal(result.ok, true);
  const entry = result.entries[0];
  assert.equal(entry.id, "r1");
  assert.equal(entry.command, "sync");
  assert.ok(!entry.summary.includes(mark));
  assert.ok(!entry.details.note.includes(mark));
  assert.ok(!entry.runnerFailure.stderrTail.includes(mark));
});

test("R2: evolver.project list/status/enable keep real paths and ids", async (t) => {
  const home = customHome();
  const list = await callRpc(t, "evolver.project", { action: "list" }, { home, recipe: {}, functional: F_PROJECT });
  assert.equal(list.result.data[0].rootPath, list.mark, "project rootPath must stay real for operations");
  assert.equal(list.result.data[0].id, "proj-1");
  const status = await callRpc(t, "evolver.project", { action: "status", dirOrId: "proj-1" }, { home, recipe: {}, functional: F_PROJECT });
  assert.equal(status.result.data.project.rootPath, status.mark);
  assert.equal(status.result.data.reviewSummaries[0].contentSha256, SHA);
  assert.ok(status.result.data.reviewSummaries[0].path.includes(status.mark), "review path functional for apply");
  const enable = await callRpc(t, "evolver.project", { action: "enable", dir: path.join(home, "marker-dir"), name: "fixture" }, { home, recipe: {}, functional: F_PROJECT });
  assert.equal(enable.result.ok, true);
  assert.equal(enable.result.data.rootPath, enable.mark);
});

test("R2: evolver.account-marks keeps accountId/email, masks detail", async (t) => {
  const home = customHome();
  const { result, mark } = await callRpc(t, "evolver.account-marks", { action: "list" }, { home, recipe: {}, functional: F_MARKS });
  assert.equal(result.ok, true);
  assert.equal(result.marks[0].accountId, "acc-1");
  assert.ok(result.marks[0].email.includes(mark), "email is a functional account identifier");
  assert.ok(!result.marks[0].detail.includes(mark));
});

test("R2: evolver.reports read masks headline/markdown, keeps id tokens", async (t) => {
  // reports read writes plugin state under the data home: use the sandbox home (tmpdir)
  // so no directory is created at a drive root; markers derive from that effective home.
  const { result, mark } = await callRpc(t, "evolver.reports", { action: "read", id: "2026-12-22-103000-daily" }, { home: "sandbox", functional: F_REPORTS });
  assert.equal(result.ok, true);
  assert.equal(result.report.id, "2026-12-22-103000-daily");
  assert.ok(!result.report.headline.includes(mark));
  assert.ok(result.markdown.includes("# 报告全文"), "long report content survives");
  assert.ok(!result.markdown.includes(mark));
});

test("R2: evolver.record-mistake masks message echo, keeps incidentId/date", async (t) => {
  const home = customHome();
  const { result } = await callRpc(t, "evolver.record-mistake", { summary: "fixture" }, { home, recipe: {}, functional: F_RECORD });
  assert.equal(result.ok, true);
  assert.equal(result.incidentId, "inc-1");
});

test("R2: evolver.evolve-dry-run sanitizes error surface", async (t) => {
  const home = customHome();
  const { result } = await callRpc(t, "evolver.evolve-dry-run", {}, { home, recipe: {}, functional: [] });
  assert.equal(result.ok, true);
});

test("R2: evolver.tool-library list/read keep ids and fingerprints, mask display text", async (t) => {
  const home = customHome();
  const list = await callRpc(t, "evolver.tool-library", { action: "list" }, { home, recipe: {}, functional: F_TOOL_LIBRARY });
  assert.equal(list.result.tools[0].id, "tool-a");
  assert.ok(!list.result.tools[0].summary.includes(list.mark));
  const read = await callRpc(t, "evolver.tool-library", { action: "read", id: "tool-a" }, { home, recipe: {}, functional: F_TOOL_LIBRARY });
  assert.equal(read.result.tool.id, "tool-a");
  assert.equal(read.result.tool.scripts[0].id, "s1");
  assert.ok(read.result.playbook.includes("手册全文"), "playbook long content survives");
  assert.ok(!read.result.playbook.includes(read.mark));
  assert.ok(!read.result.scripts[0].authNote.includes(read.mark));
});

test("R2: AGENT_EVOLVER_HOME-only sync warnings are sanitized", async (t) => {
  const home = customHome();
  const { result } = await callRpc(t, "evolver.sync", {}, { envHome: home, functional: F_SYNC });
  assert.equal(result.ok, true);
  assert.ok(!result.warnings[0].includes(home), "env-only data home must be masked");
});

test("R2: agent tool results are sanitized with the live bridge opts", async (t) => {
  const home = customHome();
  const { cli, mark } = await sandbox(t, home);
  const tools = createEvolverTools({ cliPath: cli, evolverHome: home, readSettings: async () => ({ cliPath: cli, evolverHome: home, injectTools: true }) });
  const context = { agent: { id: "agent-1", cwd: null }, signal: new AbortController().signal } as any;
  const syncTool = tools.find(tool => tool.name === "evolver_sync_methodology")!;
  const result: any = await syncTool.execute({}, context);
  assert.equal(result.structuredContent.ok, true);
  assert.deepEqual(markerPaths(result.structuredContent, [mark, cli]).filter(p => !whitelisted(p, F_SYNC)), [],
    "tool sync display fields must be masked (value-level scan)");
  const recordTool = tools.find(tool => tool.name === "evolver_record_mistake")!;
  const recorded: any = await recordTool.execute({ summary: "fixture" }, context);
  assert.equal(recorded.structuredContent.ok, true);
  assert.deepEqual(markerPaths(recorded.structuredContent, [mark, cli]).filter(p => !whitelisted(p, F_RECORD)), [],
    "tool record display fields must be masked");
});

test("R2: long display content is redacted per field without the 800-char error cap", async (t) => {
  const home = customHome();
  const long = "方法论正文段落。".repeat(3000) + ` 私有目录 ${path.join(home, "marker-dir")} 结尾`;
  const { result } = await callRpc(t, "evolver.inspect", {}, { home, recipe: { inspect: { ok: true, version: "1.2.0", remoteUrl: null, branch: "main", packDir: home,
    coreMarkdown: long, manifest: null, skills: [], changelogMarkdown: null, pendingReviews: [], hardenSuggestions: [], candidates: [], recentRetros: [], rollbackTags: [] } }, functional: F_INSPECT });
  assert.ok(result.coreMarkdown.length > 800, "long content must not be truncated to the error cap");
  assert.ok(!result.coreMarkdown.includes(home), "the trailing private path is still redacted");
  assert.ok(result.coreMarkdown.startsWith("方法论正文段落"), "content wording survives");
});
