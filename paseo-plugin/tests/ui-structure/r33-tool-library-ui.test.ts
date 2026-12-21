/**
 * R33 (dispatch 107-B) runtime structure scenarios for the tool library modal:
 * plain-Chinese tool/script cards with anti-misuse boundaries, script auth
 * badges, real toggle/delete presses with Confirm, host profile cards with
 * installed/remote-backflow badges, and playbook font scaling. Every state
 * asserts the U1-U7 host layout contract on the rendered tree.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement as h, type ReactElement } from "react";
import { act } from "react-test-renderer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderStructure, assertCleanStructure, unmountStructure } from "../../scripts/ui-structure/structure-check.ts";
import { harness, resetHarness } from "../../scripts/ui-structure/harness-state.ts";
import { ToolLibraryModal } from "../../client/sections/tool-library-modal.tsx";
import { evolverToolLibraryRpc } from "../../shared/contracts.ts";

const theme = {
  colors: {
    accent: "#3b82f6", accentForeground: "#ffffff", border: "#d0d0d0",
    foreground: "#101010", foregroundMuted: "#606060",
    statusDanger: "#dc2626", statusSuccess: "#16a34a", statusWarning: "#d97706",
    surface0: "#f5f5f5", surface1: "#ffffff", surface2: "#ececec",
  },
} as any;

const SCRIPT_READ = {
  id: "open-page", title: "打开页面", file: "open-page.mjs", runtime: "node",
  platforms: ["windows", "linux"], sideEffect: "read-only", requiresAuth: false, verified: true,
  status: "active", summary: "打开指定地址并输出页面标题",
  parameters: [{ name: "url", description: "页面地址", required: true }],
  usage: "node open-page.mjs <url>",
};
const SCRIPT_WRITE = {
  id: "capture-screen", title: "截图", file: "capture-screen.mjs", runtime: "node",
  platforms: ["windows"], sideEffect: "write", requiresAuth: true, verified: true,
  status: "active", summary: "截取当前页面", parameters: [], usage: "node capture-screen.mjs <url> <out>",
};

function makeState() {
  return {
    tools: [
      {
        schemaVersion: 1, id: "headless-browser", name: "无头浏览器", category: "browser",
        summary: "用真实浏览器内核跑页面验证与截图", status: "active", platforms: ["windows", "linux"],
        fingerprints: { executables: ["chrome", "msedge"] },
        notFor: ["不是接口压测工具，严禁用于并发请求轰炸"],
        scripts: [{ ...SCRIPT_READ }, { ...SCRIPT_WRITE }],
        updatedAt: "2026-12-21T00:00:00Z",
        playbook: "# 无头浏览器操作手册\n\n先确认地址再运行只读脚本。【手册末尾标记】\n",
      },
      {
        schemaVersion: 1, id: "container-cli", name: "容器命令行", category: "cli",
        summary: "管理本地容器与镜像", status: "active", platforms: ["linux"],
        fingerprints: { executables: ["docker"] },
        notFor: ["不是虚拟机管理器，严禁套用虚拟机操作"],
        scripts: [], updatedAt: "2026-12-21T00:00:00Z",
        playbook: "# 容器命令行手册\n\n只读列出容器。\n",
      },
    ],
    hosts: [
      {
        schemaVersion: 1, hostId: "office-pc", displayName: "公司台式机", os: "windows", hasEvolver: true,
        updatedAt: "2026-12-21T00:00:00Z",
        tools: [
          { toolId: "headless-browser", status: "preferred", verifiedAt: "2026-12-21T00:00:00Z" },
          { toolId: "container-cli", status: "unavailable", verifiedAt: "2026-12-21T00:00:00Z" },
        ],
      },
      {
        schemaVersion: 1, hostId: "remote-build", displayName: "远程构建机", os: "linux", hasEvolver: false,
        updatedAt: "2026-12-21T00:00:00Z",
        tools: [{ toolId: "container-cli", status: "available", verifiedAt: "2026-12-21T00:00:00Z" }],
      },
    ],
  };
}

type State = ReturnType<typeof makeState>;

function summaryOf(tool: State["tools"][number], hostStatus?: string) {
  return {
    id: tool.id, name: tool.name, category: tool.category, summary: tool.summary, status: tool.status,
    platforms: tool.platforms, updatedAt: tool.updatedAt,
    activeScriptCount: tool.scripts.filter((s) => s.status === "active").length,
    notFor: tool.notFor,
    ...(hostStatus ? { hostStatus } : {}),
  };
}

function setup(state: State): void {
  resetHarness();
  harness.rpcImpls["evolver.tool-library"] = async (input?: any) => {
    const parsed = evolverToolLibraryRpc.input.parse(input ?? {});
    if (parsed.action === "list") {
      const host = parsed.host ? state.hosts.find((h) => h.hostId === parsed.host) : undefined;
      const tools = state.tools
        .filter((tool) => !host || host.tools.some((record) => record.toolId === tool.id))
        .map((tool) => summaryOf(tool, host?.tools.find((record) => record.toolId === tool.id)?.status));
      // Mirror the real CLI list output: no mode, no error on success.
      return {
        ok: true, tools,
        hosts: state.hosts.map((h) => ({ hostId: h.hostId, displayName: h.displayName, os: h.os, hasEvolver: h.hasEvolver, toolCount: h.tools.length, updatedAt: h.updatedAt })),
      };
    }
    if (parsed.action === "read") {
      if (parsed.host) {
        const host = state.hosts.find((h) => h.hostId === parsed.host);
        if (!host) return { ok: false, error: "未找到主机「" + parsed.host + "」" };
        // Mirror the real CLI host-profile output: tool list field is `tools`.
        return {
          ok: true, mode: "host-profile", host,
          tools: host.tools.flatMap((record) => {
            const tool = state.tools.find((t) => t.id === record.toolId);
            return tool ? [{ ...summaryOf(tool), hostStatus: record.status }] : [];
          }),
        };
      }
      const tool = state.tools.find((t) => t.id === parsed.id);
      if (!tool) return { ok: false, error: "未找到工具「" + parsed.id + "」" };
      return {
        ok: true, mode: "detail", tool,
        playbook: tool.playbook,
        scripts: tool.scripts.map((s) => ({
          ...s, authNote: s.sideEffect === "read-only" ? "只读脚本，可直接复用" : "有副作用脚本，使用前必须确认在当前会话授权范围内",
        })),
        hostStatuses: state.hosts.flatMap((host) => {
          const record = host.tools.find((r) => r.toolId === tool.id);
          return record ? [{ hostId: host.hostId, displayName: host.displayName, hasEvolver: host.hasEvolver, status: record.status }] : [];
        }),
      };
    }
    if (parsed.action === "toggle") {
      const tool = state.tools.find((t) => t.id === parsed.toolId);
      if (!tool) return { ok: false, error: "未找到工具「" + parsed.toolId + "」" };
      if (parsed.scriptId) {
        const script = tool.scripts.find((s) => s.id === parsed.scriptId);
        if (!script) return { ok: false, error: "未找到脚本「" + parsed.scriptId + "」" };
        script.status = parsed.status;
      } else {
        tool.status = parsed.status;
      }
      return { ok: true, message: "已切换状态", error: null };
    }
    const tool = state.tools.find((t) => t.id === parsed.toolId);
    if (parsed.hostId) {
      const index = state.hosts.findIndex((h) => h.hostId === parsed.hostId);
      if (index < 0) return { ok: false, error: "未找到主机「" + parsed.hostId + "」" };
      state.hosts.splice(index, 1);
      return { ok: true, message: "已删除主机画像", error: null };
    }
    if (!tool) return { ok: false, error: "未找到工具「" + parsed.toolId + "」" };
    if (parsed.scriptId) {
      const index = tool.scripts.findIndex((s) => s.id === parsed.scriptId);
      if (index < 0) return { ok: false, error: "未找到脚本「" + parsed.scriptId + "」" };
      tool.scripts.splice(index, 1);
      return { ok: true, message: "已删除脚本", error: null };
    }
    state.tools.splice(state.tools.indexOf(tool), 1);
    return { ok: true, message: "已删除工具", error: null };
  };
}

function withQuery(element: ReactElement): ReactElement {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return h(QueryClientProvider, { client }, element);
}

async function settle() {
  // Macrotask turns flush the full TanStack Query notify -> React render chain
  // for queries that start AFTER a press (microtask-only loops proved flaky).
  for (let i = 0; i < 10; i++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }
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
  await settle();
}

function assertNoRawEnums(text: Set<string>): void {
  const rawEnums = ["read-only", "write", "destructive", "active", "disabled", "available", "unavailable", "degraded", "preferred", "gui", "cli", "mcp", "browser", "desktop-app", "system", "windows", "linux", "macos"];
  for (const value of text) {
    for (const raw of rawEnums) {
      assert.ok(value !== raw, "raw English enum must not render: " + raw);
    }
  }
}

test("R33 tool library modal renders plain-Chinese tool cards with anti-misuse boundaries", async () => {
  const state = makeState();
  setup(state);
  const r = await renderStructure(withQuery(h(ToolLibraryModal, { host: "h1", theme, onClose: () => {} })));
  await settle();
  assertCleanStructure(r.toJSON());
  const text = textOf(r);
  assert.ok(text.has("无头浏览器") && text.has("容器命令行"), "tool names must render");
  assert.ok(text.has("浏览器") && text.has("命令行"), "categories must use Chinese labels");
  assert.ok(text.has("已启用"), "status badge must be Chinese");
  assert.ok([...text].some((t) => t.includes("不是接口压测工具，严禁用于并发请求轰炸")), "notFor boundary must be visible");
  assert.ok([...text].some((t) => t.includes("不适用于")), "the anti-misuse section must be labelled");
  assertNoRawEnums(text);
  await unmountStructure(r);
});

test("R33 expanding a tool reveals playbook, script auth badges and real toggle/delete presses", async () => {
  const state = makeState();
  setup(state);
  const r = await renderStructure(withQuery(h(ToolLibraryModal, { host: "h1", theme, onClose: () => {} })));
  await settle();
  await clickButton(r, "展开详情");
  assertCleanStructure(r.toJSON());
  let text = textOf(r);
  assert.ok([...text].some((t) => t.includes("【手册末尾标记】")), "playbook must expand on demand");
  assert.ok(text.has("只读") && text.has("写入"), "side-effect badges must be Chinese");
  assert.ok([...text].some((t) => t.includes("只读脚本，可直接复用")), "read-only auth note must render");
  assert.ok([...text].some((t) => t.includes("有副作用脚本，使用前必须确认在当前会话授权范围内")), "write auth note must render");
  assertNoRawEnums(text);

  // Real press: disable the read-only script, then enable it again.
  await clickButton(r, "停用脚本");
  assertCleanStructure(r.toJSON());
  text = textOf(r);
  assert.ok(text.has("已停用"), "disabled script badge must render after the toggle");
  await clickButton(r, "启用脚本");
  text = textOf(r);
  assert.ok(!text.has("已停用"), "re-enabling must restore the active badge");

  // Real press: delete the first script behind a Confirm dialog.
  await clickButton(r, "删除脚本");
  assertCleanStructure(r.toJSON());
  text = textOf(r);
  assert.ok([...text].some((t) => t.includes("确认删除") || t.includes("删除")), "confirm dialog must appear");
  await clickButton(r, "确认删除");
  assertCleanStructure(r.toJSON());
  text = textOf(r);
  assert.ok(![...text].some((t) => t.includes("打开指定地址并输出页面标题")), "deleted script must disappear");
  assert.equal(state.tools[0]!.scripts.length, 1, "fixture state must reflect the deletion");
  await unmountStructure(r);
});

test("R33 host profile tab shows installed and remote-backflow badges with Chinese tool statuses", async () => {
  const state = makeState();
  setup(state);
  const r = await renderStructure(withQuery(h(ToolLibraryModal, { host: "h1", theme, onClose: () => {} })));
  await settle();
  const tabs = r.root.findAllByProps({ accessibilityRole: "tab" });
  await act(async () => { tabs[1]!.props.onPress(); });
  await settle();
  assertCleanStructure(r.toJSON());
  const text = textOf(r);
  assert.ok(text.has("公司台式机") && text.has("远程构建机"), "host display names must render");
  assert.ok(text.has("已装插件"), "installed host badge must render");
  assert.ok([...text].some((t) => t.includes("远程回流") && t.includes("未装插件")), "remote backflow badge must render");
  assert.ok(text.has("优先") && text.has("不可用") && text.has("可用"), "host tool statuses must be Chinese");
  assertNoRawEnums(text);
  await unmountStructure(r);
});

test("R33 playbook full text scales with theme.fontSize.base", async () => {
  const state = makeState();
  setup(state);
  const bigTheme = { ...theme, fontSize: { sm: 12, base: 18, lg: 16, xl: 18 } };
  const r = await renderStructure(withQuery(h(ToolLibraryModal, { host: "h1", theme: bigTheme, onClose: () => {} })));
  await settle();
  await clickButton(r, "展开详情");
  const findPlaybook = (node: any): any => {
    if (node == null) return null;
    if (Array.isArray(node)) { for (const child of node) { const found = findPlaybook(child); if (found) return found; } return null; }
    if (typeof node === "string") return null;
    if (node.type === "Text" && (node.children ?? []).some((c: any) => typeof c === "string" && c.includes("【手册末尾标记】"))) return node;
    for (const child of node.children ?? []) { const found = findPlaybook(child); if (found) return found; }
    return null;
  };
  const node = findPlaybook(r.toJSON());
  assert.ok(node, "expanded playbook text must render");
  const style = Array.isArray(node.props.style) ? Object.assign({}, ...node.props.style) : node.props.style;
  assert.equal(style.fontSize, 18, "playbook must follow the injected host font size");
  assert.equal(style.lineHeight, 28, "lineHeight must stay proportional (round(18 * 1.55))");
  await unmountStructure(r);
});

test("G3-AE-03 HostCard renders uncatalogued toolId, version/notes and status pill for independent remote backflow", async () => {
  const state = makeState();
  state.hosts[1]!.tools.push({
    toolId: "custom-linter",
    status: "degraded",
    version: "2.1.0",
    notes: "仅用于语法检查",
    verifiedAt: "2026-12-21T00:00:00Z",
  } as any);
  setup(state);
  const r = await renderStructure(withQuery(h(ToolLibraryModal, { host: "h1", theme, onClose: () => {} })));
  await settle();
  const tabs = r.root.findAllByProps({ accessibilityRole: "tab" });
  await act(async () => { tabs[1]!.props.onPress(); });
  await settle();
  assertCleanStructure(r.toJSON());
  const text = textOf(r);
  assert.ok(text.has("custom-linter"), "uncatalogued toolId must still render");
  assert.ok([...text].some((t) => t.includes("未建工具手册")), "missing manual hint must render");
  assert.ok([...text].some((t) => t.includes("2.1.0")), "version must render");
  assert.ok([...text].some((t) => t.includes("仅用于语法检查")), "notes must render");
  assert.ok(text.has("受限"), "degraded status pill must render in Chinese");
  assert.ok(!text.has("暂无工具记录"), "must not misreport empty host tools");
  assertNoRawEnums(text);
  await unmountStructure(r);
});

test("G3-AE-03 HostCard still displays referenced tool record after the tool manual is deleted", async () => {
  const state = makeState();
  setup(state);
  const r = await renderStructure(withQuery(h(ToolLibraryModal, { host: "h1", theme, onClose: () => {} })));
  await settle();
  // Delete container-cli (the only tool referenced by remote-build).
  const expandButtons = r.root.findAllByProps({ accessibilityRole: "button" })
    .filter((b: any) => b.props.accessibilityLabel === "展开详情");
  await act(async () => { expandButtons[1]!.props.onPress(); });
  await settle();
  await clickButton(r, "删除工具");
  await clickButton(r, "确认删除");
  const tabs = r.root.findAllByProps({ accessibilityRole: "tab" });
  await act(async () => { tabs[1]!.props.onPress(); });
  await settle();
  assertCleanStructure(r.toJSON());
  const text = textOf(r);
  assert.ok(text.has("container-cli"), "deleted tool reference on host profile must remain visible");
  assert.ok([...text].some((t) => t.includes("未建工具手册")), "deleted tool reference must explain missing manual");
  assert.ok(text.has("可用"), "remote-build status pill must stay visible");
  assert.ok(!text.has("暂无工具记录"), "host with retained records must not show empty placeholder");
  assertNoRawEnums(text);
  await unmountStructure(r);
});
