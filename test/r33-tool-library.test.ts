/**
 * R33 (dispatch 107-B): independent on-demand tool experience library
 * (tool-library/) and cross-host tool profiles.
 *
 * Red-first coverage on the untouched baseline:
 *  - dual-zone lint: software names (chrome/docker/paseo) are legal inside
 *    tool-library/ but still forbidden in CORE.md;
 *  - zero-leak hard gate inside tool-library/ (secrets, emails, PEM, the
 *    forbidden proxy port, personal paths, private IPs, UNC, internal
 *    domains, symlinks);
 *  - schema/disk consistency (notFor, fingerprints, verified, requiresAuth,
 *    orphan scripts, playbook budget, host profiles);
 *  - store list/lookup/record/toggle/delete with staging+lint+atomic apply,
 *    merge semantics and hasEvolver:false remote hosts;
 *  - lookup anti-misuse modes (detail/comparison/host-profile);
 *  - targets never deploy tool-library/, reconcile preserves it, forward
 *    revert handles it, pack-paths refuses tool-library symlinks;
 *  - evolution proposals carry tool experience without touching CORE.md.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, type TestContext } from "node:test";
import { createDefaultConfig, saveConfig } from "../dist/config.js";
import { stageGlobalProposal } from "../dist/evolve/global/artifacts.js";
import { buildEvolutionPrompt, parseEvolutionProposal } from "../dist/evolve/prompts.js";
import { runEvolve } from "../dist/evolve/evolver.js";
import { lintPack } from "../dist/pack/lint.js";
import { reversePackTree } from "../dist/pack/forward-revert.js";
import { readManifest } from "../dist/pack/manifest.js";
import { resolvePaths } from "../dist/paths.js";
import { reconcilePack } from "../dist/sync/reconcile.js";
import { validatePackPaths } from "../dist/sync/pack-paths.js";
import { subscribePack } from "../dist/sync/syncer.js";
import { syncTargets } from "../dist/sync/targets.js";
import { gitCommitAll, gitInit, gitPush, gitTag, runGit } from "../dist/utils/git.js";
import type { ToolRecordPayload } from "../dist/tool-library/types.js";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function buildMinimalPack(dest: string): void {
  fs.mkdirSync(path.join(dest, "skills", "methodology-diagnosis"), { recursive: true });
  fs.mkdirSync(path.join(dest, "skills", "methodology-verification"), { recursive: true });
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
    "### P-VERF-01 真实门禁绑定当前内容",
    "- **触发**：修改后准备声明完成前。",
    "- **动作**：最后一次修改后运行真实验证并核对终态。",
    "- **反模式**：复用旧成功记录冒充当前验收。",
    "- **自检**：最终改动后是否有零退出码实测？",
    "",
  ].join("\n");
  const manifest = {
    schemaVersion: 1,
    packVersion: "1.0.0",
    updatedAt: "2026-12-01T00:00:00Z",
    coreBudget: { maxChineseChars: 2200, maxPrinciples: 15, maxBytes: 12000 },
    principles: [
      { id: "P-DIAG-01", title: "先核实当前事实与根因，再动手修改", domain: "diagnosis", status: "active", introducedIn: "1.0.0", lastTouchedIn: "1.0.0", targetMistakeClass: "premature-patching-without-evidence", playbook: "methodology-diagnosis" },
      { id: "P-VERF-01", title: "真实门禁绑定当前内容", domain: "verification", status: "active", introducedIn: "1.0.0", lastTouchedIn: "1.0.0", targetMistakeClass: "unverified-or-stale-completion-claims", playbook: "methodology-verification" },
    ],
    skills: [
      { name: "methodology-diagnosis", path: "skills/methodology-diagnosis/SKILL.md", description: "Use when investigating failures and locating current-source evidence before designing unified fixes." },
      { name: "methodology-verification", path: "skills/methodology-verification/SKILL.md", description: "Use when running verification gates and preparing honest completion reports after changes." },
    ],
    changelogSummary: "v1.0.0: minimal legal fixture pack for portable tests.",
  };
  const skillMd = (name: string, description: string): string =>
    `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\nGeneric playbook body for portable tests.\n`;
  fs.writeFileSync(path.join(dest, "CORE.md"), core, "utf8");
  fs.writeFileSync(path.join(dest, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  fs.writeFileSync(path.join(dest, "CHANGELOG.md"), "# Changelog\n\n## [1.0.0] - 2026-12-01\n\n### Added\n- Minimal legal fixture pack for portable tests.\n", "utf8");
  fs.writeFileSync(path.join(dest, "skills", "methodology-diagnosis", "SKILL.md"), skillMd("methodology-diagnosis", manifest.skills[0]!.description), "utf8");
  fs.writeFileSync(path.join(dest, "skills", "methodology-verification", "SKILL.md"), skillMd("methodology-verification", manifest.skills[1]!.description), "utf8");
}

const SCRIPT_BODY = "#!/usr/bin/env node\n// 参数化只读脚本：打开页面并输出标题。\nconst url = process.argv[2];\nif (!url) { console.error('usage: open-page.mjs <url>'); process.exit(1); }\nconsole.log(JSON.stringify({ url, title: 'fixture' }));\n";

function toolJson(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    id: "headless-browser",
    name: "无头浏览器",
    category: "browser",
    summary: "用真实浏览器内核跑页面验证与截图",
    status: "active",
    platforms: ["windows", "linux"],
    fingerprints: { executables: ["chrome", "msedge"], detectCommands: ["chrome --version"] },
    notFor: ["不是接口压测工具，严禁用于并发请求轰炸"],
    scripts: [
      {
        id: "open-page", title: "打开页面", file: "open-page.mjs", runtime: "node",
        platforms: ["windows", "linux"], sideEffect: "read-only", requiresAuth: false,
        verified: true, status: "active", summary: "打开指定地址并输出页面标题",
        parameters: [{ name: "url", description: "要打开的页面地址", required: true }],
        usage: "node open-page.mjs <url>",
      },
    ],
    updatedAt: "2026-12-21T00:00:00Z",
    ...overrides,
  };
}

function hostJson(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    hostId: "office-pc",
    displayName: "公司台式机",
    os: "windows",
    hasEvolver: true,
    updatedAt: "2026-12-21T00:00:00Z",
    tools: [{ toolId: "headless-browser", status: "preferred", verifiedAt: "2026-12-21T00:00:00Z" }],
    ...overrides,
  };
}

function putTool(packDir: string, tool: Record<string, unknown> = toolJson(), playbook = "# 无头浏览器操作手册\n\n先确认页面地址，再运行只读脚本。\n"): string {
  const dir = path.join(packDir, "tool-library", "tools", String(tool.id));
  fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(dir, "tool.json"), JSON.stringify(tool, null, 2), "utf8");
  fs.writeFileSync(path.join(dir, "PLAYBOOK.md"), playbook, "utf8");
  for (const script of (tool.scripts as Array<{ file: string }>) ?? []) {
    fs.writeFileSync(path.join(dir, "scripts", script.file), SCRIPT_BODY, "utf8");
  }
  return dir;
}

function putHost(packDir: string, host: Record<string, unknown> = hostJson()): string {
  const dir = path.join(packDir, "tool-library", "hosts");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, String(host.hostId) + ".json");
  fs.writeFileSync(file, JSON.stringify(host, null, 2), "utf8");
  return file;
}

function packFixture(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r33-pack-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const packDir = path.join(root, "pack");
  buildMinimalPack(packDir);
  return packDir;
}

interface StoreFixture {
  root: string;
  packDir: string;
  paths: ReturnType<typeof resolvePaths>;
  config: ReturnType<typeof createDefaultConfig>;
}

function storeFixture(t: TestContext, opts?: { git?: boolean }): StoreFixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r33-store-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const packDir = path.join(root, "pack");
  buildMinimalPack(packDir);
  if (opts?.git) {
    gitInit(packDir, "main");
    runGit(["config", "user.name", "R33 Bot"], { cwd: packDir });
    runGit(["config", "user.email", "r33@example.invalid"], { cwd: packDir });
    gitCommitAll(packDir, "chore: seed pack");
  }
  const paths = resolvePaths({ homeDir: path.join(root, "home"), evolverHome: path.join(root, "data") });
  const config = createDefaultConfig(paths, { detectRunner: false });
  config.pack.localRepo = packDir;
  config.targets.enabled = [];
  config.targets.syncHooks = false;
  saveConfig(paths, config);
  return { root, packDir, paths, config };
}

async function loadStore() {
  return await import("../dist/tool-library/store.js");
}

const codes = (result: { issues: Array<{ severity: string; code: string }> }) =>
  result.issues.filter((i) => i.severity === "error").map((i) => i.code);

// ---------------------------------------------------------------------------
// Dual-zone lint
// ---------------------------------------------------------------------------

test("R33 dual-zone lint allows software names in tool-library but keeps forbidding them in CORE.md", (t) => {
  const packDir = packFixture(t);
  putTool(packDir, toolJson(), "# 无头浏览器操作手册\n\n用 chrome 或 docker 里的浏览器内核，配合 paseo 宿主验证页面。\n");
  putHost(packDir);
  const ok = lintPack(packDir);
  assert.equal(ok.ok, true, JSON.stringify(ok.issues));

  // The same software names inside CORE.md must still be rejected.
  const corePath = path.join(packDir, "CORE.md");
  const original = fs.readFileSync(corePath, "utf8");
  fs.writeFileSync(corePath, original.replace("先读当前源码与运行证据，区分根因类型。", "先读当前源码与运行证据，用 chrome 复核。"), "utf8");
  const blocked = lintPack(packDir);
  assert.equal(blocked.ok, false);
  assert.ok(codes(blocked).includes("LEAK_FORBIDDEN_TERM"), JSON.stringify(blocked.issues));
});

test("R33 tool-library zero-leak gate rejects secrets, emails, PEM, forbidden proxy port, personal paths and network leaks", (t) => {
  const packDir = packFixture(t);
  const leaks: Array<[string, string]> = [
    ["ghp_" + "A".repeat(20), "LEAK_GH_TOKEN"],
    ["联系 someone@example.com 获取帮助", "LEAK_EMAIL"],
    ["-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----", "LEAK_PRIVATE_KEY"],
    ["代理端口 7897 已禁用", "LEAK_FORBIDDEN_PORT"],
    ["脚本位于 /home/alice/tools/open.mjs", "LEAK_PERSONAL_PATH"],
    ["脚本位于 C:\\Users\\alice\\open.mjs", "LEAK_PERSONAL_PATH"],
    ["内网地址 192.168.1.10 不可写入", "LEAK_PRIVATE_IP"],
    ["共享路径 \\\\fileserver\\share 不可写入", "LEAK_UNC_PATH"],
    ["内网域名 build.corp 不可写入", "LEAK_INTERNAL_DOMAIN"],
    ["系统目录 /opt/tools 不可写入", "LEAK_SYSTEM_PATH"],
    ["地址 https://user:pass123456@example.com/x", "LEAK_URL_PASSWORD"],
  ];
  for (const [text, expectedCode] of leaks) {
    const dir = putTool(packDir, toolJson(), "# 手册\n\n" + text + "\n");
    const result = lintPack(packDir);
    // Failure messages name the expected code only: synthetic leak fixtures
    // must never be echoed into captured evidence logs.
    assert.equal(result.ok, false, `leak must be rejected: ${expectedCode}`);
    assert.ok(codes(result).includes(expectedCode), `expected issue code ${expectedCode}, got ${JSON.stringify(codes(result))}`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // Placeholders and loopback stay legal.
  putTool(packDir, toolJson(), "# 手册\n\n脚本放在 %LOCALAPPDATA%\\tools 或 $HOME/tools，验证地址 http://127.0.0.1:8080 。\n");
  const ok = lintPack(packDir);
  assert.equal(ok.ok, true, JSON.stringify(ok.issues));
});

test("R33 tool-library refuses symbolic links (filesystem and Git index)", (t) => {
  const packDir = packFixture(t);
  const dir = putTool(packDir);
  // Git-tracked symlink entry (works on Windows without symlink privilege).
  gitInit(packDir, "main");
  runGit(["config", "user.name", "R33 Bot"], { cwd: packDir });
  runGit(["config", "user.email", "r33@example.invalid"], { cwd: packDir });
  gitCommitAll(packDir, "seed");
  const blob = runGit(["hash-object", "-w", "--stdin"], { cwd: packDir, input: "../../outside.mjs" });
  runGit(["update-index", "--add", "--cacheinfo", "120000," + blob + ",tool-library/tools/headless-browser/scripts/evil.mjs"], { cwd: packDir });
  const gitLink = lintPack(packDir);
  assert.equal(gitLink.ok, false);
  assert.ok(codes(gitLink).some((code) => /SYMLINK/.test(code)), JSON.stringify(gitLink.issues));
  runGit(["rm", "--cached", "tool-library/tools/headless-browser/scripts/evil.mjs"], { cwd: packDir });

  // Real filesystem symlink when the platform allows creating one.
  const linkPath = path.join(dir, "scripts", "link.mjs");
  let created = false;
  try {
    fs.symlinkSync(path.join(packDir, "CORE.md"), linkPath);
    created = true;
  } catch { /* Windows without symlink privilege: Git-index case above covers the gate. */ }
  if (created) {
    const fsLink = lintPack(packDir);
    assert.equal(fsLink.ok, false);
    assert.ok(codes(fsLink).some((code) => /SYMLINK/.test(code)), JSON.stringify(fsLink.issues));
    fs.rmSync(linkPath, { force: true });
  }
});

test("R33 pack-paths refuses Git symlinks at tool-library like skills", () => {
  const files = new Map([["tool-library/tools/x/tool.json", { mode: "120000" }]]);
  assert.throws(() => validatePackPaths(files), /symbolic link/i);
  const nested = new Map([["tool-library", { mode: "120000" }]]);
  assert.throws(() => validatePackPaths(nested), /symbolic link/i);
  const regular = new Map([["tool-library/tools/x/tool.json", { mode: "100644" }]]);
  validatePackPaths(regular);
});

// ---------------------------------------------------------------------------
// Schema and disk consistency
// ---------------------------------------------------------------------------

test("R33 tool-library schema gate rejects missing notFor, fingerprints, verified:false and missing requiresAuth", (t) => {
  const packDir = packFixture(t);
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [toolJson({ notFor: [] }), /notFor/i],
    [toolJson({ fingerprints: {} }), /fingerprints/i],
    [toolJson({ scripts: [{ ...(toolJson().scripts as Array<Record<string, unknown>>)[0]!, verified: false }] }), /verified/i],
  ];
  // non-read-only script without requiresAuth
  const writeScript = { ...(toolJson().scripts as Array<Record<string, unknown>>)[0]!, sideEffect: "write", requiresAuth: false };
  cases.push([toolJson({ scripts: [writeScript] }), /requiresAuth/i]);
  for (const [tool, pattern] of cases) {
    const dir = putTool(packDir, tool);
    const result = lintPack(packDir);
    assert.equal(result.ok, false, JSON.stringify(tool));
    assert.ok(result.issues.some((i) => i.severity === "error" && pattern.test(i.code + " " + i.message)), JSON.stringify(result.issues));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R33 tool-library schema gate rejects orphan scripts, missing script files, unsafe names and playbook violations", (t) => {
  const packDir = packFixture(t);
  // Orphan script file on disk.
  let dir = putTool(packDir);
  fs.writeFileSync(path.join(dir, "scripts", "orphan.mjs"), "console.log('x');\n");
  let result = lintPack(packDir);
  assert.equal(result.ok, false);
  assert.ok(result.issues.some((i) => /orphan|未登记/i.test(i.code + " " + i.message)), JSON.stringify(result.issues));
  fs.rmSync(path.join(dir, "scripts", "orphan.mjs"));

  // Registered script file missing on disk.
  fs.rmSync(path.join(dir, "scripts", "open-page.mjs"));
  result = lintPack(packDir);
  assert.equal(result.ok, false);
  assert.ok(result.issues.some((i) => /script|脚本/i.test(i.message)), JSON.stringify(result.issues));
  fs.rmSync(dir, { recursive: true, force: true });

  // Unsafe script file name (path escape).
  dir = putTool(packDir, toolJson({ scripts: [{ ...(toolJson().scripts as Array<Record<string, unknown>>)[0]!, file: "../evil.mjs" }] }));
  result = lintPack(packDir);
  assert.equal(result.ok, false);
  fs.rmSync(dir, { recursive: true, force: true });

  // Playbook missing / empty / over budget.
  dir = putTool(packDir);
  fs.rmSync(path.join(dir, "PLAYBOOK.md"));
  result = lintPack(packDir);
  assert.equal(result.ok, false);
  fs.writeFileSync(path.join(dir, "PLAYBOOK.md"), "   \n");
  result = lintPack(packDir);
  assert.equal(result.ok, false);
  fs.writeFileSync(path.join(dir, "PLAYBOOK.md"), "字".repeat(16001));
  result = lintPack(packDir);
  assert.equal(result.ok, false);
  assert.ok(result.issues.some((i) => /16000/.test(i.message)), JSON.stringify(result.issues));
  fs.rmSync(dir, { recursive: true, force: true });

  // Directory name must equal tool id; host file name must equal hostId.
  dir = path.join(packDir, "tool-library", "tools", "headless-browser");
  fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(dir, "tool.json"), JSON.stringify(toolJson({ id: "other-name" }), null, 2), "utf8");
  fs.writeFileSync(path.join(dir, "PLAYBOOK.md"), "# 手册\n\n正文。\n", "utf8");
  fs.writeFileSync(path.join(dir, "scripts", "open-page.mjs"), SCRIPT_BODY, "utf8");
  result = lintPack(packDir);
  assert.equal(result.ok, false);
  assert.ok(codes(result).includes("TOOL_ID_MISMATCH"), JSON.stringify(result.issues));
  fs.rmSync(dir, { recursive: true, force: true });
  const hostsDir = path.join(packDir, "tool-library", "hosts");
  fs.mkdirSync(hostsDir, { recursive: true });
  fs.writeFileSync(path.join(hostsDir, "office-pc.json"), JSON.stringify(hostJson({ hostId: "mismatch" }), null, 2), "utf8");
  result = lintPack(packDir);
  assert.equal(result.ok, false);
  assert.ok(codes(result).includes("TOOL_HOST_ID_MISMATCH"), JSON.stringify(result.issues));
});

test("R33 host profiles support hasEvolver:false remote backflow and validate records", (t) => {
  const packDir = packFixture(t);
  putTool(packDir);
  putHost(packDir, hostJson({
    hostId: "remote-build", displayName: "远程构建机", os: "linux", hasEvolver: false,
    tools: [{ toolId: "headless-browser", status: "degraded", entrypoint: "%LOCALAPPDATA%\\tools\\chrome", verifiedAt: "2026-12-21T00:00:00Z", recordedByHost: "office-pc" }],
  }));
  const ok = lintPack(packDir);
  assert.equal(ok.ok, true, JSON.stringify(ok.issues));

  // Invalid host record status is rejected.
  putHost(packDir, hostJson({ hostId: "bad-host", tools: [{ toolId: "headless-browser", status: "broken", verifiedAt: "2026-12-21T00:00:00Z" }] }));
  const bad = lintPack(packDir);
  assert.equal(bad.ok, false);
});

// ---------------------------------------------------------------------------
// Store: record / merge / lookup / toggle / delete
// ---------------------------------------------------------------------------

test("R33 record writes a verified tool atomically and merges fingerprints, notFor, platforms and scripts", async (t) => {
  const store = await loadStore();
  const f = storeFixture(t);
  const payload: ToolRecordPayload = {
    tool: {
      id: "headless-browser", name: "无头浏览器", category: "browser",
      summary: "用真实浏览器内核跑页面验证与截图", platforms: ["windows"],
      fingerprints: { executables: ["chrome"] }, notFor: ["不是接口压测工具，严禁用于并发请求轰炸"],
      scripts: [{
        id: "open-page", title: "打开页面", file: "open-page.mjs", runtime: "node",
        platforms: ["windows"], sideEffect: "read-only", requiresAuth: false, verified: true,
        status: "active", summary: "打开指定地址并输出页面标题",
        parameters: [{ name: "url", description: "页面地址", required: true }], usage: "node open-page.mjs <url>",
      }],
      playbook: "# 无头浏览器操作手册\n\n先确认地址再运行。\n",
      scriptContents: { "open-page.mjs": SCRIPT_BODY },
    },
  };
  const first = store.recordToolLibrary(f.config, f.paths, payload);
  assert.equal(first.ok, true, first.error ?? "");
  const toolDir = path.join(f.packDir, "tool-library", "tools", "headless-browser");
  assert.ok(fs.existsSync(path.join(toolDir, "tool.json")));
  assert.ok(fs.existsSync(path.join(toolDir, "PLAYBOOK.md")));
  assert.equal(fs.readFileSync(path.join(toolDir, "scripts", "open-page.mjs"), "utf8"), SCRIPT_BODY);
  assert.equal(lintPack(f.packDir).ok, true);

  // Merge: union fingerprints/notFor/platforms, overwrite script by id, keep playbook when omitted.
  const merged = store.recordToolLibrary(f.config, f.paths, {
    tool: {
      id: "headless-browser", platforms: ["linux"],
      fingerprints: { executables: ["msedge"], mcpServers: ["browser-mcp"] },
      notFor: ["不用于登录态抓取私有数据"],
      scripts: [{
        id: "capture-screen", title: "截图", file: "capture-screen.mjs", runtime: "node",
        platforms: ["windows"], sideEffect: "write", requiresAuth: true, verified: true,
        status: "active", summary: "截取当前页面", parameters: [], usage: "node capture-screen.mjs <url> <out>",
      }],
      scriptContents: { "capture-screen.mjs": "// 参数化截图脚本\nconsole.log('capture');\n" },
    },
  });
  assert.equal(merged.ok, true, merged.error ?? "");
  const tool = JSON.parse(fs.readFileSync(path.join(toolDir, "tool.json"), "utf8"));
  assert.deepEqual(tool.platforms.sort(), ["linux", "windows"]);
  assert.deepEqual(tool.fingerprints.executables.sort(), ["chrome", "msedge"]);
  assert.deepEqual(tool.fingerprints.mcpServers, ["browser-mcp"]);
  assert.equal(tool.notFor.length, 2);
  assert.equal(tool.scripts.length, 2, "unmentioned scripts must be kept");
  assert.equal(fs.readFileSync(path.join(toolDir, "PLAYBOOK.md"), "utf8"), "# 无头浏览器操作手册\n\n先确认地址再运行。\n");

  // New playbook body replaces the old one.
  const updated = store.recordToolLibrary(f.config, f.paths, { tool: { id: "headless-browser", playbook: "# 新手册\n\n更新后的步骤。\n" } });
  assert.equal(updated.ok, true, updated.error ?? "");
  assert.match(fs.readFileSync(path.join(toolDir, "PLAYBOOK.md"), "utf8"), /新手册/);
});

test("R33 record merges host profiles by toolId and supports hasEvolver:false remote hosts", async (t) => {
  const store = await loadStore();
  const f = storeFixture(t);
  const first = store.recordToolLibrary(f.config, f.paths, {
    host: {
      hostId: "remote-build", displayName: "远程构建机", os: "linux", hasEvolver: false,
      tools: [{ toolId: "headless-browser", status: "available", verifiedAt: "2026-12-21T00:00:00Z" }],
    },
  });
  assert.equal(first.ok, true, first.error ?? "");
  const hostFile = path.join(f.packDir, "tool-library", "hosts", "remote-build.json");
  const host = JSON.parse(fs.readFileSync(hostFile, "utf8"));
  assert.equal(host.hasEvolver, false);

  const merged = store.recordToolLibrary(f.config, f.paths, {
    host: {
      hostId: "remote-build",
      tools: [
        { toolId: "headless-browser", status: "preferred", verifiedAt: "2026-12-22T00:00:00Z" },
        { toolId: "container-cli", status: "unavailable", verifiedAt: "2026-12-22T00:00:00Z" },
      ],
    },
  });
  assert.equal(merged.ok, true, merged.error ?? "");
  const after = JSON.parse(fs.readFileSync(hostFile, "utf8"));
  assert.equal(after.tools.length, 2);
  assert.equal(after.tools.find((x: { toolId: string }) => x.toolId === "headless-browser").status, "preferred");
  assert.equal(after.displayName, "远程构建机", "unmentioned fields keep their value");
  assert.equal(lintPack(f.packDir).ok, true);
});

test("R33 record fails closed with zero disk writes on lint or schema violations", async (t) => {
  const store = await loadStore();
  const f = storeFixture(t);
  const before = fs.readdirSync(f.packDir).sort();
  const bad = store.recordToolLibrary(f.config, f.paths, {
    tool: {
      id: "leaky-tool", name: "泄露工具", category: "cli", summary: "x", platforms: ["windows"],
      fingerprints: { executables: ["x"] }, notFor: ["不是通用工具"],
      scripts: [], playbook: "# 手册\n\n密钥 ghp_" + "B".repeat(20) + "\n",
    },
  });
  assert.equal(bad.ok, false);
  assert.match(bad.error ?? "", /未通过硬门禁/);
  assert.deepEqual(fs.readdirSync(f.packDir).sort(), before, "failed record must not write anything");
  assert.equal(fs.existsSync(path.join(f.packDir, "tool-library")), false);

  // Missing required fields for a brand-new tool.
  const incomplete = store.recordToolLibrary(f.config, f.paths, { tool: { id: "bare-tool" } });
  assert.equal(incomplete.ok, false);
  assert.equal(fs.existsSync(path.join(f.packDir, "tool-library")), false);
});

test("R33 lookup returns detail with auth notes, comparison without playbook dumps, and host-profile mode", async (t) => {
  const store = await loadStore();
  const f = storeFixture(t);
  putTool(f.packDir);
  putTool(f.packDir, toolJson({
    id: "container-cli", name: "容器命令行", category: "cli", summary: "管理本地容器与镜像",
    platforms: ["linux"], fingerprints: { executables: ["docker"] },
    notFor: ["不是虚拟机管理器，严禁套用虚拟机操作"],
    scripts: [{
      id: "list-containers", title: "列出容器", file: "list-containers.mjs", runtime: "node",
      platforms: ["linux"], sideEffect: "read-only", requiresAuth: false, verified: true,
      status: "active", summary: "列出本机容器", parameters: [], usage: "node list-containers.mjs",
    }],
  }), "# 容器命令行手册\n\n只读列出容器。\n");
  putHost(f.packDir);
  putHost(f.packDir, hostJson({ hostId: "remote-build", displayName: "远程构建机", os: "linux", hasEvolver: false, tools: [{ toolId: "container-cli", status: "available", verifiedAt: "2026-12-21T00:00:00Z" }] }));

  // Exact id -> detail with authNote and host statuses.
  const detail = store.lookupToolLibrary(f.packDir, { id: "headless-browser" });
  assert.equal(detail.ok, true);
  assert.equal(detail.mode, "detail");
  assert.equal(detail.tool.id, "headless-browser");
  assert.match(detail.playbook, /操作手册/);
  assert.equal(detail.scripts[0]!.authNote, "只读脚本，可直接复用");
  assert.ok(detail.hostStatuses.some((h: { hostId: string; status: string }) => h.hostId === "office-pc" && h.status === "preferred"));

  // Write script auth note.
  const writeDir = path.join(f.packDir, "tool-library", "tools", "headless-browser");
  const writeTool = JSON.parse(fs.readFileSync(path.join(writeDir, "tool.json"), "utf8"));
  writeTool.scripts.push({
    id: "capture-screen", title: "截图", file: "capture-screen.mjs", runtime: "node",
    platforms: ["windows"], sideEffect: "write", requiresAuth: true, verified: true,
    status: "active", summary: "截取页面", parameters: [], usage: "node capture-screen.mjs <url> <out>",
  });
  fs.writeFileSync(path.join(writeDir, "tool.json"), JSON.stringify(writeTool, null, 2));
  fs.writeFileSync(path.join(writeDir, "scripts", "capture-screen.mjs"), "// capture\n");
  const withWrite = store.lookupToolLibrary(f.packDir, { id: "headless-browser" });
  assert.equal(withWrite.ok, true);
  assert.equal(withWrite.mode, "detail");
  assert.equal(withWrite.scripts.find((s: { id: string }) => s.id === "capture-screen")!.authNote, "有副作用脚本，使用前必须确认在当前会话授权范围内");

  // Query hitting two tools -> comparison, never full playbook bodies.
  const comparison = store.lookupToolLibrary(f.packDir, { query: "浏览器" });
  assert.equal(comparison.ok, true);
  // "浏览器" only matches headless-browser; use a broader fingerprint query for two hits.
  const both = store.lookupToolLibrary(f.packDir, { fingerprint: "e" });
  assert.equal(both.ok, true);
  assert.equal(both.mode, "comparison");
  assert.ok(both.candidates.length >= 2);
  for (const candidate of both.candidates) {
    assert.ok(candidate.notFor.length >= 1);
    assert.equal(typeof candidate.activeScriptCount, "number");
    assert.ok(!("playbook" in candidate), "comparison must not dump playbook bodies");
  }
  assert.ok(!JSON.stringify(both).includes("操作手册"), "comparison must not leak playbook text");
  assert.equal(comparison.mode, "detail", "single hit returns detail");

  // Host-only lookup -> host-profile with hasEvolver and tool summaries.
  const profile = store.lookupToolLibrary(f.packDir, { host: "remote-build" });
  assert.equal(profile.ok, true);
  assert.equal(profile.mode, "host-profile");
  assert.equal(profile.host.hasEvolver, false);
  assert.ok(profile.tools.some((x: { id: string }) => x.id === "container-cli"));

  // Unknown id -> structured Chinese error.
  const missing = store.lookupToolLibrary(f.packDir, { id: "no-such-tool" });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /未找到工具/);
});

test("R33 lookup and list hide disabled tools/scripts by default; includeDisabled is management-only", async (t) => {
  const store = await loadStore();
  const f = storeFixture(t);
  const dir = putTool(f.packDir);
  const tool = JSON.parse(fs.readFileSync(path.join(dir, "tool.json"), "utf8"));
  tool.status = "disabled";
  fs.writeFileSync(path.join(dir, "tool.json"), JSON.stringify(tool, null, 2));
  putTool(f.packDir, toolJson({ id: "active-tool", name: "启用工具", fingerprints: { executables: ["chrome"] } }));

  const list = store.listToolLibrary(f.packDir, {});
  assert.equal(list.ok, true);
  assert.ok(!list.tools.some((x: { id: string }) => x.id === "headless-browser"));
  const managed = store.listToolLibrary(f.packDir, { includeDisabled: true });
  assert.ok(managed.tools.some((x: { id: string }) => x.id === "headless-browser"));

  const lookup = store.lookupToolLibrary(f.packDir, { query: "chrome" });
  assert.ok(!JSON.stringify(lookup).includes("headless-browser"), "disabled tools stay out of lookup");

  // Disabled scripts are hidden from detail by default.
  const activeDir = path.join(f.packDir, "tool-library", "tools", "active-tool");
  const activeTool = JSON.parse(fs.readFileSync(path.join(activeDir, "tool.json"), "utf8"));
  activeTool.scripts[0].status = "disabled";
  fs.writeFileSync(path.join(activeDir, "tool.json"), JSON.stringify(activeTool, null, 2));
  const detail = store.lookupToolLibrary(f.packDir, { id: "active-tool" });
  assert.equal(detail.ok, true);
  assert.equal(detail.mode, "detail");
  assert.equal(detail.scripts.length, 0);
});

test("R33 toggle and delete apply atomically; missing targets fail with Chinese errors and zero writes", async (t) => {
  const store = await loadStore();
  const f = storeFixture(t, { git: true });
  putTool(f.packDir);
  putHost(f.packDir);
  gitCommitAll(f.packDir, "chore(tool-library): seed library");

  const toggled = store.toggleToolLibrary(f.config, f.paths, { tool: "headless-browser", script: "open-page", status: "disabled" });
  assert.equal(toggled.ok, true, toggled.error ?? "");
  let tool = JSON.parse(fs.readFileSync(path.join(f.packDir, "tool-library", "tools", "headless-browser", "tool.json"), "utf8"));
  assert.equal(tool.scripts[0].status, "disabled");

  const enabled = store.toggleToolLibrary(f.config, f.paths, { tool: "headless-browser", status: "disabled" });
  assert.equal(enabled.ok, true, enabled.error ?? "");
  tool = JSON.parse(fs.readFileSync(path.join(f.packDir, "tool-library", "tools", "headless-browser", "tool.json"), "utf8"));
  assert.equal(tool.status, "disabled");

  const deletedScript = store.deleteToolLibrary(f.config, f.paths, { tool: "headless-browser", script: "open-page" });
  assert.equal(deletedScript.ok, true, deletedScript.error ?? "");
  assert.equal(fs.existsSync(path.join(f.packDir, "tool-library", "tools", "headless-browser", "scripts", "open-page.mjs")), false);
  tool = JSON.parse(fs.readFileSync(path.join(f.packDir, "tool-library", "tools", "headless-browser", "tool.json"), "utf8"));
  assert.equal(tool.scripts.length, 0);

  const deletedHost = store.deleteToolLibrary(f.config, f.paths, { host: "office-pc" });
  assert.equal(deletedHost.ok, true, deletedHost.error ?? "");
  assert.equal(fs.existsSync(path.join(f.packDir, "tool-library", "hosts", "office-pc.json")), false);

  const deletedTool = store.deleteToolLibrary(f.config, f.paths, { tool: "headless-browser" });
  assert.equal(deletedTool.ok, true, deletedTool.error ?? "");
  assert.equal(fs.existsSync(path.join(f.packDir, "tool-library", "tools", "headless-browser")), false);
  assert.equal(lintPack(f.packDir).ok, true);

  // Missing targets: structured Chinese errors, nothing written.
  const headBefore = runGit(["rev-parse", "HEAD"], { cwd: f.packDir });
  const missingToggle = store.toggleToolLibrary(f.config, f.paths, { tool: "ghost", status: "active" });
  assert.equal(missingToggle.ok, false);
  assert.match(missingToggle.error ?? "", /未找到工具/);
  const missingDelete = store.deleteToolLibrary(f.config, f.paths, { host: "ghost" });
  assert.equal(missingDelete.ok, false);
  assert.match(missingDelete.error ?? "", /未找到主机/);
  assert.equal(runGit(["rev-parse", "HEAD"], { cwd: f.packDir }), headBefore);
  assert.equal(runGit(["status", "--porcelain"], { cwd: f.packDir }), "");

  // Successful writes commit chore(tool-library) in a Git pack.
  const log = runGit(["log", "--format=%s", "-5"], { cwd: f.packDir });
  assert.match(log, /chore\(tool-library\)/);
});

// ---------------------------------------------------------------------------
// Sync safety: targets / reconcile / forward-revert
// ---------------------------------------------------------------------------

test("R33 syncTargets never deploys tool-library into any target directory", (t) => {
  const f = storeFixture(t);
  putTool(f.packDir);
  putHost(f.packDir);
  f.config.targets.enabled = ["claude", "shared-agents"];
  const result = syncTargets(f.packDir, f.config, f.paths);
  assert.ok(result.syncedTargets.includes("claude"));
  for (const dest of [f.paths.claudeSkillsDir, f.paths.sharedAgentsSkillsDir]) {
    if (!fs.existsSync(dest)) continue;
    assert.ok(!fs.readdirSync(dest).includes("tool-library"), "tool-library must never be deployed: " + dest);
    for (const entry of fs.readdirSync(dest, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue; // ledger files are not skills
      assert.ok(entry.name.startsWith("methodology-"), "only methodology skills deploy: " + entry.name);
    }
  }
  const rules = fs.readFileSync(f.paths.claudeRulesFile, "utf8");
  assert.ok(!rules.includes("tool-library"), "CORE rules must not reference the tool library");
});

test("R33 reconcile preserves local tool-library while merging remote rule changes", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r33-reconcile-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const gitEnv = {
    GIT_CONFIG_GLOBAL: path.join(root, "empty-git-config"), GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: "file", GIT_TEMPLATE_DIR: "",
  };
  const restore = new Map(Object.keys(gitEnv).map((key) => [key, process.env[key]]));
  Object.assign(process.env, gitEnv);
  t.after(() => {
    for (const [key, previous] of restore) {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
  });
  const upstream = path.join(root, "upstream");
  const remote = path.join(root, "remote.git");
  fs.cpSync(path.resolve("assets/starter-pack"), upstream, { recursive: true });
  gitInit(upstream);
  gitCommitAll(upstream, "seed");
  gitTag(upstream, "v1.0.0", "seed");
  runGit(["init", "--bare", "-b", "main", remote], { cwd: root });
  gitPush(upstream, "main", "v1.0.0", remote);
  const paths = resolvePaths({ homeDir: path.join(root, "home"), evolverHome: path.join(root, "data") });
  const config = createDefaultConfig(paths, { detectRunner: false });
  config.targets.enabled = ["shared-agents"];
  config.targets.syncHooks = false;
  config.runner.primary = { adapter: "mock", model: "fixture", timeoutSeconds: 5 };
  subscribePack(remote, config, paths);
  const local = config.pack.localRepo;

  // Local release adds the tool library (software names are legal there).
  putTool(local);
  putHost(local);
  const localManifest = readManifest(local);
  fs.writeFileSync(path.join(local, "manifest.json"), JSON.stringify({ ...localManifest, packVersion: "1.1.0", changelogSummary: "local tool library" }, null, 2));
  gitCommitAll(local, "local tool library");
  gitTag(local, "v1.1.0", "local tool library");

  // Remote release improves a skill.
  const skillFile = path.join(upstream, "skills", "methodology-verification", "SKILL.md");
  fs.appendFileSync(skillFile, "\nRemote improvement.\n");
  const remoteManifest = readManifest(upstream);
  fs.writeFileSync(path.join(upstream, "manifest.json"), JSON.stringify({ ...remoteManifest, packVersion: "1.2.0", changelogSummary: "remote skill" }, null, 2));
  gitCommitAll(upstream, "remote skill");
  gitTag(upstream, "v1.2.0", "remote skill");
  gitPush(upstream, "main", "v1.2.0", remote);

  const merged = await reconcilePack(config, paths, {
    reason: "test", push: false,
    mockHandler: () => assert.fail("deterministic reconciliation must not call a runner"),
  });
  assert.equal(merged.status, "merged", JSON.stringify(merged));
  assert.ok(fs.existsSync(path.join(local, "tool-library", "tools", "headless-browser", "tool.json")), "tool-library must survive reconciliation");
  assert.ok(fs.existsSync(path.join(local, "tool-library", "hosts", "office-pc.json")));
  assert.match(fs.readFileSync(skillFile.replace(upstream, local), "utf8"), /Remote improvement/);
  assert.equal(lintPack(local).ok, true);
});

test("R33 forward revert reverses tool-library additions like any other pack file", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r33-revert-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const parent = path.join(root, "parent");
  const publication = path.join(root, "publication");
  const staging = path.join(root, "staging");
  buildMinimalPack(parent);
  buildMinimalPack(publication);
  buildMinimalPack(staging);
  putTool(publication);
  putTool(staging);
  const bump = (dir: string, version: string) => {
    const manifest = readManifest(dir);
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ ...manifest, packVersion: version }, null, 2));
  };
  bump(publication, "1.1.0");
  bump(staging, "1.1.0");
  reversePackTree(staging, publication, parent, root, readManifest);
  assert.equal(fs.existsSync(path.join(staging, "tool-library", "tools", "headless-browser", "tool.json")), false, "revert must remove the published tool");
  assert.equal(fs.existsSync(path.join(staging, "tool-library", "tools", "headless-browser", "PLAYBOOK.md")), false, "revert must remove the published playbook");
  assert.equal(fs.readFileSync(path.join(staging, "CORE.md"), "utf8"), fs.readFileSync(path.join(parent, "CORE.md"), "utf8"));
});

// ---------------------------------------------------------------------------
// Evolution channel
// ---------------------------------------------------------------------------

const TOOL_PROPOSAL = {
  analysisSummary: "沉淀无头浏览器实操经验",
  l0ToL3Findings: [],
  selfCritiquePass: { overfittingRisk: "low", sideEffectRisk: "low", leakageCheckPassed: true, notes: "clean" },
  bumpLevel: "patch",
  changelogBullets: ["新增无头浏览器工具经验与远程主机画像"],
  principleChanges: [],
  skillUpdates: [],
  toolExperienceProposals: [{
    tool: {
      id: "headless-browser", name: "无头浏览器", category: "browser",
      summary: "用真实浏览器内核跑页面验证与截图", platforms: ["windows"],
      fingerprints: { executables: ["chrome"] }, notFor: ["不是接口压测工具，严禁用于并发请求轰炸"],
      scripts: [{
        id: "open-page", title: "打开页面", file: "open-page.mjs", runtime: "node",
        platforms: ["windows"], sideEffect: "read-only", requiresAuth: false, verified: true,
        status: "active", summary: "打开指定地址并输出页面标题",
        parameters: [{ name: "url", description: "页面地址", required: true }], usage: "node open-page.mjs <url>",
      }],
      playbook: "# 无头浏览器操作手册\n\n先确认地址再运行只读脚本。\n",
      scriptContents: { "open-page.mjs": SCRIPT_BODY },
    },
  }],
  hostToolProfileUpdates: [{
    host: {
      hostId: "remote-build", displayName: "远程构建机", os: "linux", hasEvolver: false,
      tools: [{ toolId: "headless-browser", status: "available", verifiedAt: "2026-12-21T00:00:00Z" }],
    },
  }],
};

test("R33 evolution prompt and parser carry tool experience proposals without CORE.md pollution", () => {
  const parsed = parseEvolutionProposal(JSON.stringify(TOOL_PROPOSAL));
  assert.equal(parsed.toolExperienceProposals?.length, 1);
  assert.equal(parsed.hostToolProfileUpdates?.length, 1);
  assert.equal(parsed.toolExperienceProposals?.[0]?.tool.id, "headless-browser");
  assert.equal(parsed.hostToolProfileUpdates?.[0]?.host.hasEvolver, false);

  // Old proposals stay 100% compatible.
  const legacy = parseEvolutionProposal(JSON.stringify({ ...TOOL_PROPOSAL, toolExperienceProposals: undefined, hostToolProfileUpdates: undefined }));
  assert.equal(legacy.toolExperienceProposals, undefined);
  assert.equal(legacy.hostToolProfileUpdates, undefined);

  // Malformed tool proposals are rejected.
  assert.throws(() => parseEvolutionProposal(JSON.stringify({ ...TOOL_PROPOSAL, toolExperienceProposals: [{ tool: 42 }] })), /toolExperienceProposals/i);
  assert.throws(() => parseEvolutionProposal(JSON.stringify({ ...TOOL_PROPOSAL, hostToolProfileUpdates: [{ host: "x" }] })), /hostToolProfileUpdates/i);

  const prompt = buildEvolutionPrompt({
    mode: "daily", date: "2026-12-21",
    coreMarkdown: "# CORE\n\n### P-DIAG-01 先核实\n- **触发**：x\n- **动作**：y\n- **反模式**：z\n- **自检**：w\n",
    manifest: readManifest(packFixtureForPrompt()),
    incidents: [], candidates: [],
    scorecard: {
      date: "2026-12-21", activeVersion: "1.0.0", totalSessionsScanned: 0, totalArcsScanned: 0, totalIncidents: 0,
      reach: { deployedTargets: [], sessionsAttributedToLatest: 0, sessionsAttributedToOlder: 0, sessionsUnattributed: 0 },
      positiveEfficacy: { mistakeClassCounts: {}, highSeverityCount: 0 },
      negativeSideEffects: { userCorrectionCount: 0, overrideFrictionByPrinciple: {} },
      verdicts: [], rollbackDecision: { shouldRollback: false, tier: "none", targetVersion: null, offendingPrincipleIds: [], reason: "ok" },
    },
  });
  assert.match(prompt, /toolExperienceProposals/);
  assert.match(prompt, /hostToolProfileUpdates/);
  assert.match(prompt, /严禁写入 CORE\.md|严禁.*CORE\.md/);
});

function packFixtureForPrompt(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r33-prompt-"));
  buildMinimalPack(dir);
  promptFixtures.push(dir);
  return dir;
}
const promptFixtures: string[] = [];
after(() => {
  for (const dir of promptFixtures) fs.rmSync(dir, { recursive: true, force: true });
});

test("R33 stageGlobalProposal stages tool-only proposals into tool-library without touching CORE.md", (t) => {
  const packDir = packFixture(t);
  const staging = path.join(packFixture(t), "staging");
  const coreBefore = fs.readFileSync(path.join(packDir, "CORE.md"), "utf8");
  const proposal = parseEvolutionProposal(JSON.stringify(TOOL_PROPOSAL));
  const version = stageGlobalProposal(packDir, staging, "2026-12-21", proposal);
  assert.equal(version, "1.0.1");
  assert.ok(fs.existsSync(path.join(staging, "tool-library", "tools", "headless-browser", "tool.json")));
  assert.ok(fs.existsSync(path.join(staging, "tool-library", "hosts", "remote-build.json")));
  assert.equal(fs.readFileSync(path.join(staging, "CORE.md"), "utf8"), coreBefore, "tool experience must never rewrite CORE.md");
  const lint = lintPack(staging);
  assert.equal(lint.ok, true, JSON.stringify(lint.issues));
});

test("R33 end-to-end evolve publishes tool-only proposals and keeps CORE.md byte-identical", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r33-evolve-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const paths = resolvePaths({ homeDir: root, evolverHome: path.join(root, ".agent-evolver") });
  const upstream = path.join(root, "upstream-pack");
  buildMinimalPack(upstream);
  gitInit(upstream, "main");
  runGit(["config", "user.name", "R33 Bot"], { cwd: upstream });
  runGit(["config", "user.email", "r33@example.invalid"], { cwd: upstream });
  gitCommitAll(upstream, "chore: seed v1.0.0");
  gitTag(upstream, "v1.0.0");
  const config = createDefaultConfig(paths, { detectRunner: false });
  config.sources.enabled = [];
  config.targets.enabled = ["dsh"];
  config.runner.primary = { adapter: "mock", model: "mock", timeoutSeconds: 30 };
  subscribePack(upstream, config, paths);
  runGit(["config", "user.name", "R33 Bot"], { cwd: paths.defaultPackRepo });
  runGit(["config", "user.email", "r33@example.invalid"], { cwd: paths.defaultPackRepo });
  const coreBefore = fs.readFileSync(path.join(paths.defaultPackRepo, "CORE.md"), "utf8");

  const result = await runEvolve(config, paths, {
    mode: "daily", force: true,
    mockHandler: () => JSON.stringify(TOOL_PROPOSAL),
  });
  assert.equal(result.action, "published", JSON.stringify({ action: result.action, warnings: result.warnings }));
  assert.ok(fs.existsSync(path.join(paths.defaultPackRepo, "tool-library", "tools", "headless-browser", "tool.json")));
  assert.ok(fs.existsSync(path.join(paths.defaultPackRepo, "tool-library", "hosts", "remote-build.json")));
  assert.equal(fs.readFileSync(path.join(paths.defaultPackRepo, "CORE.md"), "utf8"), coreBefore);
  // Deployed rules never contain the tool library.
  assert.ok(!fs.readFileSync(paths.dshAgentsMd, "utf8").includes("tool-library"));
});

// ---------------------------------------------------------------------------
// CLI subcommand
// ---------------------------------------------------------------------------

test("R33 CLI tool-library list/lookup/record/toggle/delete emit structured JSON and non-zero failures", (t) => {
  const f = storeFixture(t);
  const cli = (...args: string[]) => spawnSync(process.execPath, [path.resolve("dist/cli.js"), "tool-library", ...args], {
    env: { ...process.env, AGENT_EVOLVER_HOME: f.paths.evolverHome, AGENT_EVOLVER_TEST_HOME: f.paths.homeDir },
    encoding: "utf8", timeout: 60_000, windowsHide: true,
  });
  const record = spawnSync(process.execPath, [path.resolve("dist/cli.js"), "tool-library", "record"], {
    env: { ...process.env, AGENT_EVOLVER_HOME: f.paths.evolverHome, AGENT_EVOLVER_TEST_HOME: f.paths.homeDir },
    encoding: "utf8", timeout: 60_000, windowsHide: true,
    input: JSON.stringify({
      tool: {
        id: "headless-browser", name: "无头浏览器", category: "browser",
        summary: "用真实浏览器内核跑页面验证与截图", platforms: ["windows"],
        fingerprints: { executables: ["chrome"] }, notFor: ["不是接口压测工具，严禁用于并发请求轰炸"],
        scripts: [{
          id: "open-page", title: "打开页面", file: "open-page.mjs", runtime: "node",
          platforms: ["windows"], sideEffect: "read-only", requiresAuth: false, verified: true,
          status: "active", summary: "打开指定地址并输出页面标题",
          parameters: [], usage: "node open-page.mjs <url>",
        }],
        playbook: "# 手册\n\n先确认地址。\n",
        scriptContents: { "open-page.mjs": SCRIPT_BODY },
      },
    }),
  });
  assert.equal(record.status, 0, record.stderr);
  assert.equal(JSON.parse(record.stdout).ok, true);

  const list = cli("list");
  assert.equal(list.status, 0, list.stderr);
  const listed = JSON.parse(list.stdout);
  assert.ok(listed.tools.some((x: { id: string }) => x.id === "headless-browser"));

  const lookup = cli("lookup", "--id", "headless-browser");
  assert.equal(lookup.status, 0, lookup.stderr);
  assert.equal(JSON.parse(lookup.stdout).mode, "detail");

  const toggle = cli("toggle", "--tool", "headless-browser", "--script", "open-page", "--status", "disabled");
  assert.equal(toggle.status, 0, toggle.stderr);
  assert.equal(JSON.parse(toggle.stdout).ok, true);

  const del = cli("delete", "--tool", "headless-browser");
  assert.equal(del.status, 0, del.stderr);
  assert.equal(JSON.parse(del.stdout).ok, true);

  const missing = cli("toggle", "--tool", "ghost", "--status", "active");
  assert.notEqual(missing.status, 0);
  assert.match(JSON.parse(missing.stdout).error, /未找到工具/);

  const help = spawnSync(process.execPath, [path.resolve("dist/cli.js"), "--help"], { encoding: "utf8", windowsHide: true });
  assert.match(help.stdout, /tool-library/);
});

// ---------------------------------------------------------------------------
// AE-108A-02 (dispatch 109-A): generic catch paths must never leak raw system
// error text or absolute private paths; only a whitelisted errno + fixed
// Chinese fallback may surface. Red on the untouched baseline (raw
// error.message concatenated), green after the safe-summary helper.
// ---------------------------------------------------------------------------

const SANITIZER_TOOL: ToolRecordPayload = {
  tool: {
    id: "headless-browser", name: "无头浏览器", category: "browser",
    summary: "用真实浏览器内核跑页面验证", platforms: ["windows"],
    fingerprints: { executables: ["chrome"] }, notFor: ["不是接口压测工具，严禁用于并发请求轰炸"],
    scripts: [{
      id: "open-page", title: "打开页面", file: "open-page.mjs", runtime: "node",
      platforms: ["windows"], sideEffect: "read-only", requiresAuth: false, verified: true,
      status: "active", summary: "打开页面", parameters: [], usage: "node open-page.mjs <url>",
    }],
    playbook: "# 手册\n\n先确认地址。\n",
    scriptContents: { "open-page.mjs": SCRIPT_BODY },
  },
};

function assertNoSystemLeak(error: string | null): void {
  const text = error ?? "";
  for (const frag of ["C:\\Users", "/home/", "secret-user", "operation not permitted", "copyfile", "rename", "EPERM:", "ENOSPC:", "EBUSY:", "EACCES:"]) {
    assert.ok(!text.includes(frag), "error must not leak raw system text/path [" + frag + "]: " + text);
  }
}

test("AE-108A-02 staging fs failure keeps a safe Chinese summary + errno, never absolute paths", async (t) => {
  const f = storeFixture(t);
  const store = await loadStore();
  // recordToolLibrary is synchronous: install the failure, call, restore in the
  // same synchronous turn so the mock never leaks across an async boundary into
  // concurrently running tests.
  const original = fs.copyFileSync;
  fs.copyFileSync = (() => {
    throw Object.assign(
      new Error("EPERM: operation not permitted, copyfile 'C:\\Users\\secret-user\\pack\\CORE.md' -> '/home/secret-user/staging/CORE.md'"),
      { code: "EPERM" },
    );
  }) as typeof fs.copyFileSync;
  let result;
  try { result = store.recordToolLibrary(f.config, f.paths, SANITIZER_TOOL); }
  finally { fs.copyFileSync = original; }
  assert.equal(result.ok, false);
  assertNoSystemLeak(result.error);
  assert.match(result.error ?? "", /工具经验库写入失败/);
  assert.match(result.error ?? "", /系统错误 EPERM/);
});

test("AE-108A-02 apply (rename) failure keeps a safe Chinese summary + errno, never absolute paths", async (t) => {
  const f = storeFixture(t);
  const store = await loadStore();
  // Only the atomic apply rename INTO the live pack fails; staging temp renames
  // (writeFileAtomic under os.tmpdir) keep working so the failure is the apply path.
  const original = fs.renameSync;
  fs.renameSync = ((src: fs.PathLike, dest: fs.PathLike) => {
    if (String(dest).startsWith(f.packDir)) {
      throw Object.assign(
        new Error("ENOSPC: no space left on device, rename 'C:\\Users\\secret-user\\pack\\tool-library' -> '/home/secret-user/tmp'"),
        { code: "ENOSPC" },
      );
    }
    return original(src, dest);
  }) as typeof fs.renameSync;
  let result;
  try { result = store.recordToolLibrary(f.config, f.paths, SANITIZER_TOOL); }
  finally { fs.renameSync = original; }
  assert.equal(result.ok, false);
  assertNoSystemLeak(result.error);
  assert.match(result.error ?? "", /工具经验库落盘失败/);
  assert.match(result.error ?? "", /系统错误 ENOSPC/);
});

test("AE-108A-02 errno extraction traverses cause and AggregateError; unknown errors get a fixed fallback", async (t) => {
  const f = storeFixture(t);
  const store = await loadStore();
  const original = fs.copyFileSync;
  const runWith = (thrower: () => never) => {
    fs.copyFileSync = thrower as typeof fs.copyFileSync;
    try { return store.recordToolLibrary(f.config, f.paths, SANITIZER_TOOL); }
    finally { fs.copyFileSync = original; }
  };

  const viaCause = runWith(() => {
    throw new Error("wrapper with /home/secret-user/private/path", { cause: Object.assign(new Error("inner"), { code: "EBUSY" }) });
  });
  assert.equal(viaCause.ok, false);
  assertNoSystemLeak(viaCause.error);
  assert.match(viaCause.error ?? "", /系统错误 EBUSY/);

  const viaAggregate = runWith(() => {
    throw new AggregateError([Object.assign(new Error("C:\\Users\\secret-user\\x"), { code: "EACCES" })], "aggregate /home/secret-user/y");
  });
  assert.equal(viaAggregate.ok, false);
  assertNoSystemLeak(viaAggregate.error);
  assert.match(viaAggregate.error ?? "", /系统错误 EACCES/);

  const noErrno = runWith(() => {
    throw new Error("unknown failure mentioning /home/secret-user/path and C:\\Users\\secret-user");
  });
  assert.equal(noErrno.ok, false);
  assertNoSystemLeak(noErrno.error);
  assert.match(noErrno.error ?? "", /工具经验库写入失败/);
  assert.ok(!/系统错误/.test(noErrno.error ?? ""), "no valid errno must yield the plain fixed fallback");
});

test("AE-108A-02 ToolLibraryInputError Chinese validation messages are preserved", async (t) => {
  const f = storeFixture(t);
  const store = await loadStore();
  const result = store.recordToolLibrary(f.config, f.paths, { tool: { id: "bare-tool" } });
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /缺少必填字段/);
});
