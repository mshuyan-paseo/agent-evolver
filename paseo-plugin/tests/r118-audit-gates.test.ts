/**
 * R118 (240-F5 audit) documentation/requirements gate regressions:
 * S8 retires superseded dispatch entries, binds the current remediation,
 * and warns when active entries drift from the current version/master hash;
 * W2 makes check-docs verify every release metadata source together.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

const pluginRoot = path.resolve(import.meta.dirname, "..");
const docsGate = path.join(pluginRoot, "scripts", "check-docs.mjs");
const requirementsGate = path.join(pluginRoot, "scripts", "check-requirements.mjs");

function write(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value, null, 2) + "\n", "utf8");
}

function docsFixture(t: TestContext): { root: string; plugin: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r118-docs-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const plugin = path.join(root, "paseo-plugin");
  write(path.join(root, "package.json"), { name: "agent-evolver", version: "0.14.3" });
  write(path.join(root, "package-lock.json"), {
    name: "agent-evolver", version: "0.14.3", lockfileVersion: 3, packages: { "": { name: "agent-evolver", version: "0.14.3" } },
  });
  write(path.join(root, "CHANGELOG.md"), "# Changelog\n\n## v0.14.3 — fixture release\n\n- fixture.\n");
  write(path.join(root, "README.md"), "要求 Paseo `0.22.4` 或更新版本（与插件清单 `requirements.paseo >=0.22.4` 一致）。\n");
  write(path.join(plugin, "package.json"), {
    name: "paseo-plugin-agent-evolver", version: "0.14.3", devDependencies: { "@getpaseo/plugin": "0.22.4" },
  });
  write(path.join(plugin, "package-lock.json"), {
    name: "paseo-plugin-agent-evolver", version: "0.14.3", lockfileVersion: 3,
    packages: { "": { name: "paseo-plugin-agent-evolver", version: "0.14.3" }, "node_modules/@getpaseo/plugin": { version: "0.22.4" } },
  });
  write(path.join(plugin, "paseo-plugin.json"), {
    id: "agent-evolver", name: "Fixture", description: "v0.14.3 · fixture", requirements: { paseo: ">=0.22.4" },
  });
  write(path.join(plugin, "shared", "version.ts"), 'export const pluginVersion = "0.14.3";\n');
  write(path.join(plugin, "OVERVIEW.md"), [
    "# Fixture",
    "",
    "插件要求 Paseo 0.22.4 或更新版本（运行底线 `>=0.22.4`）。当前 SDK `@getpaseo/plugin` 版本 `0.22.4`。",
    "",
  ].join("\n"));
  return { root, plugin };
}

function runDocs(plugin: string) {
  const res = spawnSync(process.execPath, [docsGate, plugin, "--json"], { encoding: "utf8", windowsHide: true, timeout: 30_000 });
  assert.equal(res.error, undefined, String(res.error));
  const body = JSON.parse(res.stdout) as { status: string; errors?: string[]; version?: string };
  assert.equal(res.status === 0, body.status === "PASS", res.stdout + res.stderr);
  return body;
}

test("R118 W2: check-docs rejects single-source drift in plugin version, version.ts, manifest description, lockfiles and README floor", (t) => {
  const baseline = docsFixture(t);
  const ok = runDocs(baseline.plugin);
  assert.equal(ok.status, "PASS", JSON.stringify(ok));

  const cases: Array<{ name: string; mutate(root: string, plugin: string): void; expected: RegExp }> = [
    {
      name: "plugin package.json version drift",
      mutate(_root, plugin) {
        const file = path.join(plugin, "package.json");
        const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
        pkg.version = "0.14.4";
        write(file, pkg);
      },
      expected: /paseo-plugin\/package\.json.*0\.14\.4.*root package\.json.*0\.14\.3|plugin.*version.*0\.14\.4/i,
    },
    {
      name: "shared/version.ts pluginVersion drift",
      mutate(_root, plugin) {
        write(path.join(plugin, "shared", "version.ts"), 'export const pluginVersion = "0.14.4";\n');
      },
      expected: /shared\/version\.ts.*0\.14\.4|pluginVersion.*0\.14\.4/i,
    },
    {
      name: "manifest description prefix drift",
      mutate(_root, plugin) {
        const file = path.join(plugin, "paseo-plugin.json");
        const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
        manifest.description = "v0.14.4 · fixture";
        write(file, manifest);
      },
      expected: /paseo-plugin\.json description.*0\.14\.4|description.*prefix/i,
    },
    {
      name: "root package-lock version drift",
      mutate(root) {
        const file = path.join(root, "package-lock.json");
        const lock = JSON.parse(fs.readFileSync(file, "utf8"));
        lock.version = "0.14.4";
        lock.packages[""].version = "0.14.4";
        write(file, lock);
      },
      expected: /root package-lock\.json.*0\.14\.4|package-lock\.json.*version.*0\.14\.4/i,
    },
    {
      name: "plugin package-lock version drift",
      mutate(_root, plugin) {
        const file = path.join(plugin, "package-lock.json");
        const lock = JSON.parse(fs.readFileSync(file, "utf8"));
        lock.version = "0.14.4";
        lock.packages[""].version = "0.14.4";
        write(file, lock);
      },
      expected: /paseo-plugin\/package-lock\.json.*0\.14\.4|package-lock\.json.*version.*0\.14\.4/i,
    },
    {
      name: "README Paseo floor drift",
      mutate(root) {
        const file = path.join(root, "README.md");
        fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("要求 Paseo `0.22.4`", "要求 Paseo `0.20.3`"), "utf8");
      },
      expected: /README\.md.*Paseo.*0\.20\.3|README.*0\.22\.4|Paseo floor/i,
    },
    {
      name: "OVERVIEW present-tense Paseo floor drift",
      mutate(_root, plugin) {
        const file = path.join(plugin, "OVERVIEW.md");
        fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("运行底线 `>=0.22.4`", "运行底线 `>=0.20.3`"), "utf8");
      },
      expected: /OVERVIEW\.md.*0\.20\.3|运行底线.*0\.20\.3|Paseo floor/i,
    },
  ];
  for (const item of cases) {
    const fixture = docsFixture(t);
    item.mutate(fixture.root, fixture.plugin);
    const result = runDocs(fixture.plugin);
    assert.equal(result.status, "FAIL", item.name + " must fail check-docs: " + JSON.stringify(result));
    assert.ok((result.errors ?? []).some((line) => item.expected.test(line)),
      item.name + " must explain the drift: " + JSON.stringify(result.errors));
  }
});

function requirementsFixture(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r118-req-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const plugin = path.join(root, "paseo-plugin");
  write(path.join(root, "package.json"), { name: "agent-evolver", version: "1.2.3", scripts: { test: "node --test test/*.test.ts" } });
  write(path.join(root, "test", "dummy.test.ts"), 'import test from "node:test";\ntest("dummy active binding", () => {});\n');
  write(path.join(plugin, "paseo-plugin.json"), { id: "agent-evolver", name: "Fixture", description: "v1.2.3 · fixture" });
  write(path.join(plugin, "package.json"), { name: "fixture-plugin", version: "1.2.3", scripts: { test: "node --test tests/*.test.ts" } });
  write(path.join(plugin, "shared", "private-text-redaction.ts"), "export const currentMasterFixture = true;\n");
  write(path.join(plugin, "REQUIREMENTS.md"), [
    "# Fixture requirements",
    "- 插件 ID：`agent-evolver`",
    "- 最后更新：`2026-12-25`",
    "",
    "## 需求条目",
    "",
    "### REQ-01：版本与母版漂移告警夹具",
    "- 状态：`active`",
    "- 来源：用户原始指令（夹具）。当前基线保持版本 `0.9.9`；母版 SHA-256 `aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`。",
    "- 原始需求：门禁在现行需求条目中检测过期版本与母版摘要。",
    "- 验收场景与真实宿主契约：",
    "  1. 当前版本为 1.2.3，夹具仍写旧版本与旧摘要时给出告警但仍 PASS。",
    "- 验证级别：`auto`",
    "- 自动化验证：",
    "  - `../test/dummy.test.ts` :: `dummy active binding`",
    "",
    "## 非目标与显式取舍",
    "",
    "- fixture only",
    "",
    "## 需求变更记录",
    "",
    "- fixture only",
    "",
  ].join("\n"));
  return plugin;
}

test("R118 S8: check-requirements warns when active entries drift from current version or shared-master hash", (t) => {
  const plugin = requirementsFixture(t);
  const res = spawnSync(process.execPath, [requirementsGate, plugin, "--json"], { encoding: "utf8", windowsHide: true, timeout: 30_000 });
  assert.equal(res.error, undefined, String(res.error));
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const body = JSON.parse(res.stdout) as { status: string; warnings: string[]; driftWarnings?: string[] };
  assert.equal(body.status, "PASS");
  const drift = body.driftWarnings ?? body.warnings;
  assert.ok(drift.some((line) => /版本漂移/.test(line) && line.includes("0.9.9") && line.includes("1.2.3")),
    "outdated active version must warn: " + JSON.stringify(body));
  assert.ok(drift.some((line) => /母版漂移|摘要漂移/.test(line) && line.includes("aaaaaaaa")),
    "outdated active master hash must warn: " + JSON.stringify(body));
});

test("R118 S8: the real REQUIREMENTS ledger retires superseded dispatch entries and has no active drift warnings", () => {
  const res = spawnSync(process.execPath, [requirementsGate, "--json"], {
    cwd: pluginRoot, encoding: "utf8", windowsHide: true, timeout: 45_000,
  });
  assert.equal(res.error, undefined, String(res.error));
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const body = JSON.parse(res.stdout) as { status: string; active: number; retired: number; warnings: string[]; driftWarnings?: string[]; bindings: number };
  assert.equal(body.status, "PASS", JSON.stringify(body));
  assert.equal(body.active, 16, "REQ-01..14 + current REQ-26 + new R118 REQ-27 remain active");
  assert.equal(body.retired, 11, "historical dispatch entries REQ-15..25 are explicitly retired");
  assert.deepEqual(body.warnings, [], "current-tree gate must not report stale-version/hash or binding warnings: " + JSON.stringify(body));
  assert.ok(body.bindings > 0);
});
