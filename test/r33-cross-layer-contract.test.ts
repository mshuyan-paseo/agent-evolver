/**
 * AE-108A-01 (dispatch 109-A): real cross-layer contract regression.
 *
 * The CLI store (src/tool-library/store.ts, built to dist/) is the SINGLE
 * authoritative producer of tool-library results. This test feeds the REAL
 * store outputs (list / lookup detail / comparison / host-profile / empty /
 * failure, plus real record/toggle/delete write returns) straight into the
 * REAL plugin RPC output schema (paseo-plugin/shared/contracts.ts) and asserts
 * every one parses. No hand-built fixture may bypass the real producer.
 *
 * It also locks the host-profile tool list field name to `tools` (the real
 * store output) so the plugin read path / HostCard consumes a non-empty list.
 *
 * Red on the untouched baseline: the old schema required `error` and invented
 * `hostTools`, so real read successes failed safeParse and host-profile tools
 * were dropped. Green after the contract is aligned to the real CLI output.
 *
 * NOTE: contracts.ts is imported via a computed dynamic import so the root
 * NodeNext typecheck program does not pull the plugin's Bundler-style `.ts`
 * imports into root compilation (plugin independent compilation stays intact).
 * At runtime Node type-stripping loads the real plugin module; its own bare
 * imports resolve from paseo-plugin/node_modules.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import * as store from "../dist/tool-library/store.js";
import type { ToolRecordPayload } from "../dist/tool-library/types.js";
import { createDefaultConfig, saveConfig } from "../dist/config.js";
import { resolvePaths } from "../dist/paths.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const contractsUrl = new URL("../paseo-plugin/shared/contracts.ts", import.meta.url).href;
// Computed specifier: TypeScript treats this as any and does not statically
// resolve the plugin module into the root program; runtime loads the real one.
const contracts: any = await import(contractsUrl);
const outputSchema = contracts.evolverToolLibraryRpc.output;

function buildPack(dest: string): void {
  fs.mkdirSync(path.join(dest, "skills", "methodology-diagnosis"), { recursive: true });
  const core = [
    "# 工程智能体通用方法论宪章 (`CORE.md` v1.0.0)", "",
    "## 核心认知原则", "",
    "### P-DIAG-01 先核实当前事实与根因", "",
    "- **触发**：准备修 Bug 前。", "- **动作**：先读当前源码与运行证据。",
    "- **反模式**：凭记忆臆测原因。", "- **自检**：动手前是否看到第一手证据？", "",
  ].join("\n");
  const manifest = {
    schemaVersion: 1, packVersion: "1.0.0", updatedAt: "2026-12-01T00:00:00Z",
    coreBudget: { maxChineseChars: 2200, maxPrinciples: 15, maxBytes: 12000 },
    principles: [{ id: "P-DIAG-01", title: "先核实当前事实与根因", domain: "diagnosis", status: "active", introducedIn: "1.0.0", lastTouchedIn: "1.0.0", targetMistakeClass: "premature-patching-without-evidence", playbook: "methodology-diagnosis" }],
    skills: [{ name: "methodology-diagnosis", path: "skills/methodology-diagnosis/SKILL.md", description: "Use when investigating failures and locating current-source evidence before fixes." }],
    changelogSummary: "v1.0.0: minimal legal fixture pack.",
  };
  fs.writeFileSync(path.join(dest, "CORE.md"), core, "utf8");
  fs.writeFileSync(path.join(dest, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  fs.writeFileSync(path.join(dest, "CHANGELOG.md"), "# Changelog\n\n## [1.0.0] - 2026-12-01\n\n### Added\n- Minimal legal fixture pack.\n", "utf8");
  fs.writeFileSync(path.join(dest, "skills", "methodology-diagnosis", "SKILL.md"), "---\nname: methodology-diagnosis\ndescription: Use when investigating failures and locating current-source evidence before fixes.\n---\n\n# methodology-diagnosis\n\nGeneric playbook body.\n", "utf8");
}

const TOOL_PAYLOAD: ToolRecordPayload = {
  tool: {
    id: "headless-browser", name: "无头浏览器", category: "browser",
    summary: "用真实浏览器内核跑页面验证与截图", platforms: ["windows", "linux"],
    fingerprints: { executables: ["chrome", "msedge"] },
    notFor: ["不是接口压测工具，严禁用于并发请求轰炸"],
    scripts: [{
      id: "open-page", title: "打开页面", file: "open-page.mjs", runtime: "node",
      platforms: ["windows", "linux"], sideEffect: "read-only", requiresAuth: false, verified: true,
      status: "active", summary: "打开指定地址并输出页面标题",
      parameters: [{ name: "url", description: "页面地址", required: true }], usage: "node open-page.mjs <url>",
    }],
    playbook: "# 无头浏览器操作手册\n\n先确认地址再运行。\n",
    scriptContents: { "open-page.mjs": "const url = process.argv[2];\nconsole.log(JSON.stringify({ url }));\n" },
  },
};
const SECOND_TOOL: ToolRecordPayload = {
  tool: {
    id: "container-cli", name: "容器命令行", category: "cli", summary: "管理本地容器与镜像",
    platforms: ["linux"], fingerprints: { executables: ["docker"] },
    notFor: ["不是虚拟机管理器，严禁套用虚拟机操作"], scripts: [],
    playbook: "# 容器命令行手册\n\n只读列出容器。\n",
  },
};
const HOST_PAYLOAD: ToolRecordPayload = {
  host: {
    hostId: "remote-build", displayName: "远程构建机", os: "linux", hasEvolver: false,
    tools: [{ toolId: "headless-browser", status: "available", verifiedAt: "2026-12-21T00:00:00Z" }],
  },
};

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ae-cross-layer-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const packDir = path.join(root, "pack");
  fs.mkdirSync(packDir, { recursive: true });
  buildPack(packDir);
  const paths = resolvePaths({ homeDir: path.join(root, "home"), evolverHome: path.join(root, "data") });
  const config = createDefaultConfig(paths, { detectRunner: false });
  config.pack.localRepo = packDir;
  config.targets.enabled = [];
  config.targets.syncHooks = false;
  saveConfig(paths, config);
  return { root, packDir, paths, config };
}

/** Every real producer output must satisfy the real plugin output contract. */
function assertParses(label: string, value: unknown): any {
  const parsed = outputSchema.safeParse(value);
  assert.equal(parsed.success, true, label + " must parse against the real RPC output schema: " +
    (parsed.success ? "" : JSON.stringify(parsed.error.issues)));
  return parsed.data;
}

test("AE-108A-01 real store read outputs all satisfy the real plugin RPC output schema", (t) => {
  const f = fixture(t);
  assert.equal(store.recordToolLibrary(f.config, f.paths, TOOL_PAYLOAD).ok, true);
  assert.equal(store.recordToolLibrary(f.config, f.paths, SECOND_TOOL).ok, true);
  assert.equal(store.recordToolLibrary(f.config, f.paths, HOST_PAYLOAD).ok, true);

  // list success: real shape has NO mode and NO error.
  const list = store.listToolLibrary(f.packDir, {});
  assert.equal(list.ok, true);
  assert.ok(!("error" in list), "real list success must not carry error");
  assert.ok(!("mode" in list), "real list success must not carry mode");
  const listParsed = assertParses("list", list);
  assert.ok(Array.isArray(listParsed.tools) && listParsed.tools.length === 2);
  assert.ok(Array.isArray(listParsed.hosts) && listParsed.hosts.length === 1);

  // detail success: no error.
  const detail = store.lookupToolLibrary(f.packDir, { id: "headless-browser" });
  assert.equal(detail.ok, true);
  assert.ok(!("error" in detail));
  const detailParsed = assertParses("detail", detail);
  assert.equal(detailParsed.mode, "detail");
  assert.equal(detailParsed.tool.id, "headless-browser");
  assert.ok(detailParsed.scripts[0].authNote.length > 0);

  // comparison success: no error, no playbook dump.
  const comparison = store.lookupToolLibrary(f.packDir, { fingerprint: "e" });
  assert.equal(comparison.ok, true);
  assert.equal((comparison as any).mode, "comparison");
  assert.ok(!("error" in comparison));
  const compParsed = assertParses("comparison", comparison);
  assert.ok(compParsed.candidates.length >= 2);

  // host-profile success: tool list field is `tools` (NOT hostTools), no error.
  const profile = store.lookupToolLibrary(f.packDir, { host: "remote-build" });
  assert.equal(profile.ok, true);
  assert.ok(!("error" in profile));
  assert.ok(Array.isArray((profile as any).tools) && (profile as any).tools.length > 0,
    "real host-profile must expose a non-empty tools array");
  assert.ok(!("hostTools" in profile), "real host-profile must not invent hostTools");
  const profileParsed = assertParses("host-profile", profile);
  assert.equal(profileParsed.mode, "host-profile");
  assert.ok(Array.isArray(profileParsed.tools) && profileParsed.tools.length > 0,
    "the plugin read path / HostCard must consume a non-empty host tool list via tools");
  assert.ok(profileParsed.tools.every((tool: any) => typeof tool.hostStatus === "string"));

  // empty success: no error.
  const empty = store.lookupToolLibrary(f.packDir, { query: "不存在的关键词xyz" });
  assert.equal(empty.ok, true);
  assert.ok(!("error" in empty));
  const emptyParsed = assertParses("empty", empty);
  assert.equal(emptyParsed.mode, "empty");

  // failure: structured Chinese error.
  const missing = store.lookupToolLibrary(f.packDir, { id: "ghost" });
  assert.equal(missing.ok, false);
  const missingParsed = assertParses("lookup-failure", missing);
  assert.match(missingParsed.error, /未找到工具/);
});

test("AE-108A-01 real store write returns satisfy the real plugin RPC output schema", (t) => {
  const f = fixture(t);
  const recorded = store.recordToolLibrary(f.config, f.paths, TOOL_PAYLOAD);
  assert.equal(recorded.ok, true);
  assertParses("record-success", recorded);
  const toggled = store.toggleToolLibrary(f.config, f.paths, { tool: "headless-browser", script: "open-page", status: "disabled" });
  assert.equal(toggled.ok, true);
  assertParses("toggle-success", toggled);
  const deleted = store.deleteToolLibrary(f.config, f.paths, { tool: "headless-browser", script: "open-page" });
  assert.equal(deleted.ok, true);
  assertParses("delete-success", deleted);
  const missingToggle = store.toggleToolLibrary(f.config, f.paths, { tool: "ghost", status: "active" });
  assert.equal(missingToggle.ok, false);
  const missingParsed = assertParses("toggle-failure", missingToggle);
  assert.match(missingParsed.error, /未找到工具/);
});
