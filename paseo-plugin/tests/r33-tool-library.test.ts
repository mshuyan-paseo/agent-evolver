/**
 * R33 (dispatch 107-B) plugin-side red-first coverage:
 *  - evolver_tool_lookup / evolver_tool_record injection, capability trimming
 *    and dynamic per-capability guidance;
 *  - the thin tool-library bridge (arg marshalling, stdin payload, failure
 *    sanitization, structured non-zero stdout errors);
 *  - evolver.tool-library RPC contract (list/read/toggle/delete) and handler
 *    read/write gating;
 *  - cli-process parseNonZeroStdout keeps sensitiveStdin stderr hidden.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { AgentToolDefinition, PluginHandlerContext } from "@getpaseo/plugin/server";
import contribute from "../index.server.ts";
import * as contracts from "../shared/contracts.ts";
import {
  buildEvolverToolsHint,
  createEvolverTools,
  EVOLVER_TOOLS_HINT,
  selectEvolverTools,
  shouldInjectEvolverTools,
  type EvolverToolCapabilities,
} from "../server/agent-tools.ts";
import { runCliJson } from "../server/cli-process.ts";

type PaseoApi = PluginHandlerContext["paseo"];

const ALL_TOOLS = [
  "evolver_record_mistake", "evolver_methodology_lookup", "evolver_sync_methodology",
  "evolver_tool_lookup", "evolver_tool_record",
];

// ---------------------------------------------------------------------------
// Sandbox + mock CLI
// ---------------------------------------------------------------------------

const DETAIL_TOOL = {
  schemaVersion: 1, id: "headless-browser", name: "无头浏览器", category: "browser",
  summary: "用真实浏览器内核跑页面验证与截图", status: "active", platforms: ["windows", "linux"],
  fingerprints: { executables: ["chrome", "msedge"] },
  notFor: ["不是接口压测工具，严禁用于并发请求轰炸"],
  scripts: [{
    id: "open-page", title: "打开页面", file: "open-page.mjs", runtime: "node",
    platforms: ["windows", "linux"], sideEffect: "read-only", requiresAuth: false, verified: true,
    status: "active", summary: "打开指定地址并输出页面标题",
    parameters: [{ name: "url", description: "页面地址", required: true }],
    usage: "node open-page.mjs <url>",
  }],
  updatedAt: "2026-12-21T00:00:00Z",
};
const DETAIL_RESULT = {
  ok: true, mode: "detail", tool: DETAIL_TOOL,
  playbook: "# 无头浏览器操作手册\n\n先确认地址再运行。\n",
  scripts: [{ ...DETAIL_TOOL.scripts[0], authNote: "只读脚本，可直接复用" }],
  hostStatuses: [{ hostId: "office-pc", displayName: "公司台式机", hasEvolver: true, status: "preferred" }],
};
const LIST_RESULT = {
  ok: true,
  tools: [{
    id: "headless-browser", name: "无头浏览器", category: "browser",
    summary: "用真实浏览器内核跑页面验证与截图", status: "active", platforms: ["windows", "linux"],
    updatedAt: "2026-12-21T00:00:00Z", activeScriptCount: 1,
    notFor: ["不是接口压测工具，严禁用于并发请求轰炸"],
  }],
  hosts: [{ hostId: "office-pc", displayName: "公司台式机", os: "windows", hasEvolver: true, toolCount: 1, updatedAt: "2026-12-21T00:00:00Z" }],
};
const COMPARISON_RESULT = {
  ok: true, mode: "comparison",
  candidates: [
    { id: "headless-browser", name: "无头浏览器", category: "browser", summary: "用真实浏览器内核跑页面验证与截图", platforms: ["windows", "linux"], fingerprints: { executables: ["chrome"] }, notFor: ["不是接口压测工具，严禁用于并发请求轰炸"], activeScriptCount: 1, hostStatus: [{ hostId: "office-pc", status: "preferred" }] },
    { id: "container-cli", name: "容器命令行", category: "cli", summary: "管理本地容器与镜像", platforms: ["linux"], fingerprints: { executables: ["docker"] }, notFor: ["不是虚拟机管理器，严禁套用虚拟机操作"], activeScriptCount: 1, hostStatus: [] },
  ],
};
const HOST_PROFILE_RESULT = {
  ok: true, mode: "host-profile",
  host: {
    schemaVersion: 1, hostId: "remote-build", displayName: "远程构建机", os: "linux", hasEvolver: false,
    updatedAt: "2026-12-21T00:00:00Z",
    tools: [{ toolId: "headless-browser", status: "available", verifiedAt: "2026-12-21T00:00:00Z" }],
  },
  tools: [{
    id: "headless-browser", name: "无头浏览器", category: "browser",
    summary: "用真实浏览器内核跑页面验证与截图", status: "active", platforms: ["windows", "linux"],
    updatedAt: "2026-12-21T00:00:00Z", activeScriptCount: 1,
    notFor: ["不是接口压测工具，严禁用于并发请求轰炸"], hostStatus: "available",
  }],
};

function mockCliSource(): string {
  return [
    "const args = process.argv.slice(2);",
    "const flag = (name) => args.find(a => a.startsWith(name + '='))?.slice(name.length + 1) ?? (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);",
    "const out = (obj, code = 0) => { process.stdout.write(JSON.stringify(obj) + '\\n'); process.exit(code); };",
    "const sub = args[1];",
    "if (args[0] === 'config' && args.includes('--capabilities')) {",
    "  out({ ok: true, capabilities: {} });",
    "} else if (args[0] !== 'tool-library') {",
    "  process.stderr.write('Error: unknown command ' + args[0] + '\\n'); process.exit(1);",
    "} else if (sub === 'record') {",
    "  let data = '';",
    "  process.stdin.on('data', (c) => { data += c; });",
    "  process.stdin.on('end', () => {",
    "    let payload = null; try { payload = JSON.parse(data); } catch {}",
    "    const id = payload?.tool?.id ?? payload?.host?.hostId ?? '';",
    "    if (id === 'stderr-fail') { process.stderr.write('secret=' + data); process.exit(1); }",
    "    if (id === 'leaky') out({ ok: false, message: '登记失败', error: '工具经验未通过硬门禁：LEAK_GH_TOKEN' }, 1);",
    "    out({ ok: true, message: '已登记', receivedToolId: id, error: null });",
    "  });",
    "} else if (sub === 'lookup') {",
    "  if (flag('--id') === 'headless-browser') out(" + JSON.stringify(DETAIL_RESULT) + ");",
    "  if (flag('--host') === 'remote-build') out(" + JSON.stringify(HOST_PROFILE_RESULT) + ");",
    "  if (flag('--query') === 'multi') out(" + JSON.stringify(COMPARISON_RESULT) + ");",
    "  if (flag('--id') === 'ghost') out({ ok: false, error: '未找到工具「ghost」' }, 1);",
    "  out({ ok: true, mode: 'empty', candidates: [] });",
    "} else if (sub === 'list') {",
    "  out(" + JSON.stringify(LIST_RESULT) + ");",
    "} else if (sub === 'toggle') {",
    "  if (flag('--tool') === 'ghost') out({ ok: false, error: '未找到工具「ghost」' }, 1);",
    "  out({ ok: true, message: '已切换', toggled: { tool: flag('--tool'), script: flag('--script') ?? null, status: flag('--status') }, error: null });",
    "} else if (sub === 'delete') {",
    "  if (flag('--tool') === 'ghost' || flag('--host') === 'ghost') out({ ok: false, error: '未找到目标' }, 1);",
    "  out({ ok: true, message: '已删除', deleted: { tool: flag('--tool') ?? null, script: flag('--script') ?? null, host: flag('--host') ?? null }, error: null });",
    "} else {",
    "  process.stderr.write('Error: unknown tool-library subcommand ' + sub + '\\n'); process.exit(1);",
    "}",
  ].join("\n");
}

interface Sandbox { root: string; home: string; cli: string }

async function makeSandbox(t: TestContext): Promise<Sandbox> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r33-plugin-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "evolver-home");
  fs.mkdirSync(path.join(home, "private"), { recursive: true });
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({
    schemaVersion: 1,
    pack: { localRepo: path.join(home, "pack"), remoteUrl: null, branch: "main", syncTtlHours: 4 },
    targets: { enabled: [], claudeMode: "rules", syncHooks: false },
    schedule: { timezone: "Asia/Shanghai" },
  }));
  const cli = path.join(root, "mock-cli.mjs");
  fs.writeFileSync(cli, mockCliSource());
  return { root, home, cli };
}

async function loadBridge() {
  return await import("../server/tool-library.ts");
}

// ---------------------------------------------------------------------------
// Agent tool injection and capability trimming
// ---------------------------------------------------------------------------

test("R33 createEvolverTools injects evolver_tool_lookup and evolver_tool_record alongside the three existing tools", () => {
  const tools = createEvolverTools();
  const names = tools.map((tool) => tool.name);
  for (const name of ALL_TOOLS) assert.ok(names.includes(name), "missing tool: " + name);
  assert.equal(names.length, ALL_TOOLS.length);
  const lookup = tools.find((tool) => tool.name === "evolver_tool_lookup")!;
  const record = tools.find((tool) => tool.name === "evolver_tool_record")!;
  assert.ok(lookup.description.length > 0);
  assert.ok(record.description.length > 0);
  // Free-text limits are reused from the single authoritative source.
  assert.equal(lookup.input.safeParse({ query: "x".repeat(contracts.FREE_TEXT_LIMITS.query + 1) }).success, false);
  assert.equal(lookup.input.safeParse({ query: "浏览器" }).success, true);
  assert.equal(record.input.safeParse({}).success, false, "record needs a tool or host payload");
});

test("R33 tool guidance covers the two new tools and stays capability-dynamic", () => {
  const lines = EVOLVER_TOOLS_HINT.split("\n");
  assert.equal(lines.length, 5);
  assert.match(EVOLVER_TOOLS_HINT, /evolver_tool_lookup/);
  assert.match(EVOLVER_TOOLS_HINT, /evolver_tool_record/);
  assert.ok(!EVOLVER_TOOLS_HINT.includes("### P-"));
  const onlyLookup = buildEvolverToolsHint(["evolver_tool_lookup"]);
  assert.equal(onlyLookup.split("\n").length, 1);
  assert.match(onlyLookup, /evolver_tool_lookup/);
  assert.doesNotMatch(onlyLookup, /evolver_tool_record|evolver_record_mistake|evolver_methodology_lookup|evolver_sync_methodology/);
  const onlyRecord = buildEvolverToolsHint(["evolver_tool_record"]);
  assert.match(onlyRecord, /evolver_tool_record/);
  assert.doesNotMatch(onlyRecord, /evolver_tool_lookup/);
});

test("R33 capability trimming removes the new tools and their guidance", () => {
  const tools = createEvolverTools();
  const caps = (patch: Partial<EvolverToolCapabilities>): EvolverToolCapabilities =>
    ({ tools: true, disabledTools: [], appendSystemPrompt: true, mcpServers: false, ...patch });
  assert.deepEqual(selectEvolverTools(tools, caps({ tools: false })), []);
  const trimmed = selectEvolverTools(tools, caps({ disabledTools: ["evolver_tool_lookup", "evolver_tool_record"] }));
  assert.deepEqual(trimmed.map((tool) => tool.name), ALL_TOOLS.slice(0, 3));
  const hint = buildEvolverToolsHint(trimmed.map((tool) => tool.name));
  assert.doesNotMatch(hint, /evolver_tool_lookup|evolver_tool_record/);
  assert.deepEqual(selectEvolverTools(tools, caps({ disabledTools: ALL_TOOLS })), []);
});

test("R33 shouldInjectEvolverTools still filters background, non-interactive and subagent sessions", () => {
  const top = { background: false, purpose: "interactive", labels: {} };
  assert.equal(shouldInjectEvolverTools(top), true);
  assert.equal(shouldInjectEvolverTools({ ...top, background: true }), false);
  assert.equal(shouldInjectEvolverTools({ ...top, purpose: "history" }), false);
  assert.equal(shouldInjectEvolverTools({ ...top, labels: { "paseo.parent-agent-id": "agent-parent" } }), false);
});

test("R33 agent.open.before injects five tools with matching guidance for interactive roots", async (t) => {
  const sandbox = await makeSandbox(t);
  type OpenRequest = { background: boolean; purpose: string; tools: AgentToolDefinition[]; capabilities: EvolverToolCapabilities; appendSystemPrompt?: string[] };
  type Hook = (input: { request: OpenRequest }) => Promise<{ tools: AgentToolDefinition[]; appendSystemPrompt?: string[] } | undefined>;
  let hook!: Hook;
  const stop = contribute({
    registerSettings: () => ({ read: async () => ({ status: "ready", values: { cliPath: sandbox.cli, evolverHome: sandbox.home, injectTools: true } }) }),
    addHook: (_name: string, callback: Hook) => { hook = callback; return () => {}; },
    handle: () => {},
  } as unknown as Parameters<typeof contribute>[0]);
  t.after(stop);
  const full: EvolverToolCapabilities = { tools: true, disabledTools: [], appendSystemPrompt: true, mcpServers: false };
  const open = await hook({ request: { background: false, purpose: "interactive", tools: [], appendSystemPrompt: ["existing"], capabilities: full } });
  assert.deepEqual(open?.tools.map((tool) => tool.name), ALL_TOOLS);
  assert.deepEqual(open?.appendSystemPrompt, ["existing", EVOLVER_TOOLS_HINT]);
  const partial = await hook({ request: { background: false, purpose: "interactive", tools: [], capabilities: { ...full, disabledTools: ["evolver_tool_record"] } } });
  assert.deepEqual(partial?.tools.map((tool) => tool.name), ALL_TOOLS.filter((name) => name !== "evolver_tool_record"));
  assert.doesNotMatch(partial!.appendSystemPrompt!.at(-1)!, /evolver_tool_record/);
});

// ---------------------------------------------------------------------------
// Thin bridge
// ---------------------------------------------------------------------------

test("R33 lookup bridge marshals id/query/fingerprint/host/platform and parses detail/comparison/host-profile", async (t) => {
  const bridge = await loadBridge();
  const sandbox = await makeSandbox(t);
  const opts = { cliPath: sandbox.cli, evolverHome: sandbox.home };
  const detail = await bridge.lookupToolLibrary({ id: "headless-browser" }, opts);
  assert.equal(detail.ok, true);
  assert.equal(detail.mode, "detail");
  assert.equal(detail.tool?.id, "headless-browser");
  assert.equal(detail.scripts?.[0]?.authNote, "只读脚本，可直接复用");
  const comparison = await bridge.lookupToolLibrary({ query: "multi" }, opts);
  assert.equal(comparison.mode, "comparison");
  assert.equal(comparison.candidates?.length, 2);
  assert.ok(!JSON.stringify(comparison).includes("操作手册"));
  const profile = await bridge.lookupToolLibrary({ targetHost: "remote-build" }, opts);
  assert.equal(profile.mode, "host-profile");
  assert.equal(profile.host?.hasEvolver, false);
  const missing = await bridge.lookupToolLibrary({ id: "ghost" }, opts);
  assert.equal(missing.ok, false);
  assert.match(missing.error ?? "", /未找到工具/);
});

test("R33 list/toggle/delete bridges marshal flags and surface structured Chinese failures", async (t) => {
  const bridge = await loadBridge();
  const sandbox = await makeSandbox(t);
  const opts = { cliPath: sandbox.cli, evolverHome: sandbox.home };
  const list = await bridge.listToolLibrary({ host: "office-pc", includeDisabled: true }, opts);
  assert.equal(list.ok, true);
  assert.equal(list.tools?.length, 1);
  assert.equal(list.hosts?.length, 1);
  const toggled = await bridge.toggleToolLibrary({ toolId: "headless-browser", scriptId: "open-page", status: "disabled" }, opts);
  assert.equal(toggled.ok, true);
  const deleted = await bridge.deleteToolLibrary({ toolId: "headless-browser", scriptId: "open-page" }, opts);
  assert.equal(deleted.ok, true);
  const hostDelete = await bridge.deleteToolLibrary({ hostId: "remote-build" }, opts);
  assert.equal(hostDelete.ok, true);
  const missing = await bridge.toggleToolLibrary({ toolId: "ghost", status: "active" }, opts);
  assert.equal(missing.ok, false);
  assert.match(missing.error ?? "", /未找到工具/);
});

test("R33 record bridge passes the payload via stdin and surfaces sanitized structured errors", async (t) => {
  const bridge = await loadBridge();
  const sandbox = await makeSandbox(t);
  const opts = { cliPath: sandbox.cli, evolverHome: sandbox.home };
  const ok = await bridge.recordToolLibrary({ tool: { id: "headless-browser" } }, opts);
  assert.equal(ok.ok, true);
  // Structured non-zero stdout error is surfaced (CLI already sanitized it).
  const leaky = await bridge.recordToolLibrary({ tool: { id: "leaky" } }, opts);
  assert.equal(leaky.ok, false);
  assert.match(leaky.error ?? "", /未通过硬门禁/);
  // Raw stderr/stdin must never leak on the secret-bearing route.
  const stderrFail = await bridge.recordToolLibrary({ tool: { id: "stderr-fail" } }, opts);
  assert.equal(stderrFail.ok, false);
  assert.doesNotMatch(stderrFail.error ?? "", /secret=|stderr-fail/);
});

test("R33 record bridge propagates abort signals", async (t) => {
  const bridge = await loadBridge();
  const sandbox = await makeSandbox(t);
  const aborter = new AbortController();
  aborter.abort();
  const result = await bridge.recordToolLibrary({ tool: { id: "headless-browser" } }, {
    cliPath: sandbox.cli, evolverHome: sandbox.home, signal: aborter.signal,
  });
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /取消/);
});

test("R33 cli-process parseNonZeroStdout reads structured stdout while sensitiveStdin still hides stderr", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r33-stdin-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cliPath = path.join(root, "stdin-cli.mjs");
  fs.writeFileSync(cliPath, [
    'let data = "";',
    'process.stdin.on("data", (chunk) => { data += chunk; });',
    'process.stdin.on("end", () => {',
    '  process.stderr.write("secret=" + data);',
    '  process.stdout.write(JSON.stringify({ ok: false, error: "工具经验未通过硬门禁" }) + "\\n");',
    '  process.exit(1);',
    '});',
  ].join("\n"));
  const parsed = await runCliJson<{ ok: boolean; error: string }>(["tool-library", "record"], {
    cliPath, sensitiveStdin: "token-xyz", allowNonZeroJson: true, parseNonZeroStdout: true,
  });
  assert.equal(parsed.ok, false);
  assert.match(parsed.error, /未通过硬门禁/);
  // Without the opt-in the historical fail-closed behavior is unchanged.
  await assert.rejects(
    runCliJson(["tool-library", "record"], { cliPath, sensitiveStdin: "token-xyz", allowNonZeroJson: true }),
    (error: Error) => {
      assert.match(error.message, /退出码 1/);
      assert.doesNotMatch(error.message, /token-xyz|secret=/);
      return true;
    },
  );
});

// ---------------------------------------------------------------------------
// RPC contract and handlers
// ---------------------------------------------------------------------------

test("R33 evolver.tool-library RPC contract validates list/read/toggle/delete inputs and outputs", () => {
  const rpc = (contracts as Record<string, unknown>).evolverToolLibraryRpc as { name: string; input: { safeParse: (v: unknown) => { success: boolean } }; output: { safeParse: (v: unknown) => { success: boolean } } } | undefined;
  assert.ok(rpc, "evolverToolLibraryRpc must be exported");
  assert.equal(rpc!.name, "evolver.tool-library");
  assert.equal(rpc!.input.safeParse({ action: "list", host: "office-pc", includeDisabled: true }).success, true);
  assert.equal(rpc!.input.safeParse({ action: "read", id: "headless-browser" }).success, true);
  assert.equal(rpc!.input.safeParse({ action: "read", host: "remote-build" }).success, true);
  assert.equal(rpc!.input.safeParse({ action: "toggle", toolId: "headless-browser", scriptId: "open-page", status: "disabled" }).success, true);
  assert.equal(rpc!.input.safeParse({ action: "toggle", toolId: "headless-browser", status: "broken" }).success, false);
  assert.equal(rpc!.input.safeParse({ action: "delete", toolId: "headless-browser" }).success, true);
  assert.equal(rpc!.input.safeParse({ action: "delete", hostId: "remote-build" }).success, true);
  assert.equal(rpc!.input.safeParse({ action: "list", query: "x".repeat(contracts.FREE_TEXT_LIMITS.query + 1) }).success, false);
  assert.equal(rpc!.output.safeParse(DETAIL_RESULT).success, true);
  assert.equal(rpc!.output.safeParse(COMPARISON_RESULT).success, true);
  assert.equal(rpc!.output.safeParse(HOST_PROFILE_RESULT).success, true);
  assert.equal(rpc!.output.safeParse(LIST_RESULT).success, true);
  assert.equal(rpc!.output.safeParse({ ok: false, error: "未找到工具「ghost」" }).success, true);
});

test("R33 contribute registers evolver.tool-library and gates reads vs writes", async (t) => {
  const sandbox = await makeSandbox(t);
  const handlers = new Map<string, (input: unknown, ctx: { paseo: PaseoApi }) => Promise<unknown>>();
  let settingsState: { status: string; values: unknown } = {
    status: "ready", values: { cliPath: sandbox.cli, evolverHome: sandbox.home, injectTools: true },
  };
  const stop = contribute({
    registerSettings: () => ({ read: async () => settingsState, subscribe: () => () => {} }),
    addHook: () => () => {},
    handle: (contract: { name: string }, handler: (input: unknown, ctx: { paseo: PaseoApi }) => Promise<unknown>) => {
      handlers.set(contract.name, handler);
    },
  } as unknown as Parameters<typeof contribute>[0]);
  t.after(stop);
  const handler = handlers.get("evolver.tool-library");
  assert.ok(handler, "evolver.tool-library must be registered");
  const ctx = { paseo: {} as PaseoApi };

  const list = await handler!({ action: "list" }, ctx) as { ok: boolean; tools?: unknown[] };
  assert.equal(list.ok, true);
  assert.equal(list.tools?.length, 1);
  const read = await handler!({ action: "read", id: "headless-browser" }, ctx) as { ok: boolean; mode?: string };
  assert.equal(read.ok, true);
  assert.equal(read.mode, "detail");
  const readHost = await handler!({ action: "read", host: "remote-build" }, ctx) as { ok: boolean; mode?: string };
  assert.equal(readHost.mode, "host-profile");
  const toggle = await handler!({ action: "toggle", toolId: "headless-browser", status: "disabled" }, ctx) as { ok: boolean };
  assert.equal(toggle.ok, true);
  const del = await handler!({ action: "delete", hostId: "remote-build" }, ctx) as { ok: boolean };
  assert.equal(del.ok, true);

  // Invalid settings: isolate AGENT_EVOLVER_HOME to a failing sandbox stub so
  // readValues()'s fallback never escapes into a real host installation.
  const fallbackHome = path.join(sandbox.root, "fallback-home");
  const fallbackCli = path.join(fallbackHome, "stub-fail-cli.mjs");
  fs.mkdirSync(path.join(fallbackHome, "private"), { recursive: true });
  fs.writeFileSync(
    fallbackCli,
    "process.stdout.write(JSON.stringify({ ok: false, error: '核心未初始化' }) + '\\n'); process.exit(1);\n",
  );
  fs.writeFileSync(
    path.join(fallbackHome, "private", "runtime.json"),
    JSON.stringify({ schemaVersion: 1, cliEntryPath: fallbackCli }),
  );
  const previousHome = process.env.AGENT_EVOLVER_HOME;
  process.env.AGENT_EVOLVER_HOME = fallbackHome;
  t.after(() => {
    if (previousHome === undefined) delete process.env.AGENT_EVOLVER_HOME;
    else process.env.AGENT_EVOLVER_HOME = previousHome;
  });
  settingsState = { status: "invalid", values: null };
  const degraded = await handler!({ action: "list" }, ctx) as { ok: boolean; error?: string };
  assert.equal(degraded.ok, false);
  assert.ok((degraded.error ?? "").length > 0);
  await assert.rejects(handler!({ action: "toggle", toolId: "headless-browser", status: "active" }, ctx), /设置/);
  await assert.rejects(handler!({ action: "delete", toolId: "headless-browser" }, ctx), /设置/);
});
