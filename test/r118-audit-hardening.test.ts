/**
 * R118 (240-F5 independent audit): one red->green regression suite for the
 * three mandatory fixes plus the hardening suggestions in root business code.
 * Every assertion here targets production dist/ code; nothing is mocked except
 * ordinary filesystem/git fixtures and fake clocks in report-watcher tests.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { createDefaultConfig, saveConfig } from "../dist/config.js";
import { lintPack } from "../dist/pack/lint.js";
import { scanPackLeakage } from "../dist/pack/lint-shared.js";
import { resolvePaths } from "../dist/paths.js";
import { prunePackRecoveries } from "../dist/sync/recovery.js";
import {
  deleteToolLibrary,
  listToolLibrary,
  lookupToolLibrary,
  recordToolLibrary,
  toggleToolLibrary,
} from "../dist/tool-library/store.js";
import { appendJsonl, readJsonl, writeFileAtomic } from "../dist/utils/fs.js";
import { gitCommitAll, gitInit, gitIndexTreeOid, gitTreeOid, runGit } from "../dist/utils/git.js";
import { withFileLockSync } from "../dist/utils/lock.js";

const GIT_KEYS = ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_TEMPLATE_DIR", "GIT_ALLOW_PROTOCOL"] as const;

/** Keep root tests independent of the machine's global git configuration. */
function isolateGit(t: TestContext): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r118-gitenv-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const saved = new Map<string, string | undefined>();
  for (const key of GIT_KEYS) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  process.env.GIT_CONFIG_GLOBAL = path.join(dir, "empty-gitconfig");
  process.env.GIT_TEMPLATE_DIR = "";
  process.env.GIT_ALLOW_PROTOCOL = "file";
  t.after(() => {
    for (const key of GIT_KEYS) {
      const value = saved.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

interface StoreFixture {
  root: string;
  packDir: string;
  paths: ReturnType<typeof resolvePaths>;
  config: ReturnType<typeof createDefaultConfig>;
}

function storeFixture(t: TestContext, opts: { git?: boolean } = {}): StoreFixture {
  isolateGit(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r118-store-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const packDir = path.join(root, "pack");
  fs.cpSync(path.resolve("assets/starter-pack"), packDir, { recursive: true });
  if (opts.git) {
    gitInit(packDir, "main");
    runGit(["config", "user.name", "R118 Fixture"], { cwd: packDir });
    runGit(["config", "user.email", "r118@example.invalid"], { cwd: packDir });
    gitCommitAll(packDir, "chore: seed R118 pack");
  }
  const paths = resolvePaths({ homeDir: path.join(root, "home"), evolverHome: path.join(root, "data") });
  const config = createDefaultConfig(paths, { detectRunner: false });
  config.pack.localRepo = packDir;
  config.targets.enabled = [];
  config.targets.syncHooks = false;
  saveConfig(paths, config);
  return { root, packDir, paths, config };
}

function fixtureTool(id = "r118-tool"): Record<string, unknown> {
  return {
    id,
    name: "R118 合成工具",
    category: "other",
    summary: "仅用于 R118 本地回归的合成工具经验",
    status: "active",
    platforms: ["windows", "linux"],
    fingerprints: { executables: ["r118-fixture"] },
    notFor: ["严禁当作真实生产工具使用"],
    playbook: "# R118 合成手册\n\n仅用于本地测试。\n",
    scripts: [{
      id: "probe",
      title: "只读探针",
      file: "probe.mjs",
      runtime: "node",
      platforms: ["windows", "linux"],
      sideEffect: "read-only",
      requiresAuth: false,
      verified: true,
      status: "active",
      summary: "输出固定合成内容",
      parameters: [],
      usage: "node probe.mjs",
    }],
    scriptContents: { "probe.mjs": "console.log('r118-fixture');\n" },
    updatedAt: "2026-12-25T00:00:00Z",
  };
}

const BAD_IDS = [
  "..", "../escape", "..\\escape", "a/b", "a\\b", "C:\\temp\\tool", "C:/temp/tool", "C:relative",
  "Upper-Case", "under_score", "dot.tool", "-leading", "trailing-", "double--dash", "bad\nline", "bad\x00nul", "",
];

// ---------------------------------------------------------------------------
// M1: single authoritative tool-library ID validation + containment
// ---------------------------------------------------------------------------

test("R118 M1: strict kebab identifiers are enforced by store read, toggle and delete paths", (t) => {
  const f = storeFixture(t);
  const recorded = recordToolLibrary(f.config, f.paths, { tool: fixtureTool() as never });
  assert.equal(recorded.ok, true, recorded.error ?? "");

  for (const id of BAD_IDS) {
    const toggle = toggleToolLibrary(f.config, f.paths, { tool: id, status: "disabled" });
    assert.equal(toggle.ok, false, `toggle must reject ${JSON.stringify(id)}`);
    assert.match(toggle.error ?? "", /kebab/i, `toggle ${JSON.stringify(id)}: ${toggle.error}`);

    const toggleScript = toggleToolLibrary(f.config, f.paths, { tool: "r118-tool", script: id, status: "disabled" });
    assert.equal(toggleScript.ok, false, `toggle script must reject ${JSON.stringify(id)}`);
    assert.match(toggleScript.error ?? "", /kebab/i, `toggle script ${JSON.stringify(id)}: ${toggleScript.error}`);

    const deleteHost = deleteToolLibrary(f.config, f.paths, { host: id });
    assert.equal(deleteHost.ok, false, `delete host must reject ${JSON.stringify(id)}`);
    assert.match(deleteHost.error ?? "", /kebab/i, `delete host ${JSON.stringify(id)}: ${deleteHost.error}`);

    const deleteTool = deleteToolLibrary(f.config, f.paths, { tool: id });
    assert.equal(deleteTool.ok, false, `delete tool must reject ${JSON.stringify(id)}`);
    assert.match(deleteTool.error ?? "", /kebab/i, `delete tool ${JSON.stringify(id)}: ${deleteTool.error}`);

    const deleteScript = deleteToolLibrary(f.config, f.paths, { tool: "r118-tool", script: id });
    assert.equal(deleteScript.ok, false, `delete script must reject ${JSON.stringify(id)}`);
    assert.match(deleteScript.error ?? "", /kebab/i, `delete script ${JSON.stringify(id)}: ${deleteScript.error}`);

    const listed = listToolLibrary(f.packDir, { host: id });
    assert.equal(listed.ok, false, `list host must reject ${JSON.stringify(id)}`);
    assert.match(listed.error ?? "", /kebab/i, `list host ${JSON.stringify(id)}: ${listed.error}`);

    const lookupTool = lookupToolLibrary(f.packDir, { id });
    assert.equal(lookupTool.ok, false, `lookup id must reject ${JSON.stringify(id)}`);
    assert.match((lookupTool as { error?: string }).error ?? "", /kebab/i, `lookup id ${JSON.stringify(id)}`);

    const lookupHost = lookupToolLibrary(f.packDir, { host: id });
    assert.equal(lookupHost.ok, false, `lookup host must reject ${JSON.stringify(id)}`);
    assert.match((lookupHost as { error?: string }).error ?? "", /kebab/i, `lookup host ${JSON.stringify(id)}`);

    const recordBad = recordToolLibrary(f.config, f.paths, { tool: fixtureTool(id) as never });
    assert.equal(recordBad.ok, false, `record must reject ${JSON.stringify(id)}`);
    assert.match(recordBad.error ?? "", /kebab/i, `record ${JSON.stringify(id)}: ${recordBad.error}`);
    const recordBadHost = recordToolLibrary(f.config, f.paths, { host: { hostId: id } });
    assert.equal(recordBadHost.ok, false, `record host must reject ${JSON.stringify(id)}`);
    assert.match(recordBadHost.error ?? "", /kebab/i, `record host ${JSON.stringify(id)}: ${recordBadHost.error}`);
  }

  // The valid record is still intact after all rejected requests.
  const detail = lookupToolLibrary(f.packDir, { id: "r118-tool" });
  assert.equal(detail.ok, true);
  assert.equal(detail.mode, "detail");
  assert.equal(lintPack(f.packDir).ok, true);
});

function tempVictim(pathBase: string, name: string, content: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r118-victim-"));
  const victim = path.join(dir, name);
  fs.writeFileSync(victim, content, "utf8");
  return victim;
}

function makeDirectoryLink(target: string, linkPath: string): void {
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  fs.symlinkSync(path.resolve(target), linkPath, process.platform === "win32" ? "junction" : "dir");
}

test("R118 M1: traversal host/tool/script payloads never read, rewrite or delete outside the pack", (t) => {
  const f = storeFixture(t, { git: true });
  const recorded = recordToolLibrary(f.config, f.paths, { tool: fixtureTool() as never });
  assert.equal(recorded.ok, true, recorded.error ?? "");
  const headBefore = runGit(["rev-parse", "HEAD"], { cwd: f.packDir });

  // 1) delete --host: staging/tool-library/hosts/../../../../<victim>.json points at os.tmpdir().
  const hostVictim = tempVictim(os.tmpdir(), "r118-host-victim.json", JSON.stringify({ keep: "host-victim" }));
  const tAfter = (t2: TestContext) => t2.after(() => fs.rmSync(path.dirname(hostVictim), { recursive: true, force: true }));
  tAfter(t);
  const hostTraversal = path.join("..", "..", "..", "..", path.basename(hostVictim, ".json"));
  const deleted = deleteToolLibrary(f.config, f.paths, { host: hostTraversal });
  assert.equal(deleted.ok, false, "traversing host delete must be rejected");
  assert.ok(fs.existsSync(hostVictim), "external .json victim must survive");
  assert.match(fs.readFileSync(hostVictim, "utf8"), /host-victim/);

  // 2) toggle --tool: staging/tool-library/tools/../../../../<dir>/tool.json points outside staging.
  const victimDir = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r118-victimdir-"));
  t.after(() => fs.rmSync(victimDir, { recursive: true, force: true }));
  const victimTool = path.join(victimDir, "tool.json");
  const victimEntry = JSON.stringify({ ...fixtureTool("external-victim"), id: "external-victim", status: "active" }, null, 2) + "\n";
  fs.writeFileSync(victimTool, victimEntry, "utf8");
  const toolTraversal = path.join("..", "..", "..", "..", path.basename(victimDir));
  const toggled = toggleToolLibrary(f.config, f.paths, { tool: toolTraversal, status: "disabled" });
  assert.equal(toggled.ok, false, "traversing toggle must be rejected");
  assert.equal(fs.readFileSync(victimTool, "utf8"), victimEntry, "external tool.json must stay byte-identical");
  assert.equal(JSON.parse(fs.readFileSync(victimTool, "utf8")).status, "active");

  // 3) delete --script: a tampered existing record's removed.file must not escape scripts/.
  const scriptVictim = tempVictim(os.tmpdir(), "r118-script-victim.txt", "keep-script-victim");
  t.after(() => fs.rmSync(path.dirname(scriptVictim), { recursive: true, force: true }));
  const traversalFile = path.join("..", "..", "..", "..", "..", "..", path.basename(scriptVictim));
  const toolDir = path.join(f.packDir, "tool-library", "tools", "r118-script-target");
  fs.mkdirSync(path.join(toolDir, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(toolDir, "PLAYBOOK.md"), "# R118\n\nOnly a fixture.\n", "utf8");
  fs.writeFileSync(path.join(toolDir, "tool.json"), JSON.stringify({
    schemaVersion: 1, id: "r118-script-target", name: "R118 合成脚本目标", category: "other",
    summary: "仅用于验证恶意既有记录不能借删除脚本逃逸目录",
    status: "active", platforms: ["windows", "linux"], fingerprints: { executables: ["r118-fixture"] },
    notFor: ["严禁当作真实工具"], updatedAt: "2026-12-25T00:00:00Z",
    scripts: [{
      id: "evil-script", title: "恶意脚本记录", file: traversalFile, runtime: "node",
      platforms: ["windows", "linux"], sideEffect: "read-only", requiresAuth: false, verified: true,
      status: "active", summary: "测试夹具", parameters: [], usage: "node fixture",
    }],
  }, null, 2) + "\n", "utf8");
  const scriptDeleted = deleteToolLibrary(f.config, f.paths, { tool: "r118-script-target", script: "evil-script" });
  assert.equal(scriptDeleted.ok, false, "unsafe stored script file must be refused");
  assert.ok(fs.existsSync(scriptVictim), "victim outside the pack must not be deleted");
  assert.equal(fs.readFileSync(scriptVictim, "utf8"), "keep-script-victim");

  // 4) The real CLI path rejects the traversal without leaking an absolute staging path.
  const cliVictim = tempVictim(os.tmpdir(), "r118-cli-victim.json", JSON.stringify({ keep: "cli-victim" }));
  t.after(() => fs.rmSync(path.dirname(cliVictim), { recursive: true, force: true }));
  const cliHostTraversal = path.join("..", "..", "..", "..", path.basename(cliVictim, ".json"));
  const run = spawnSync(process.execPath, [path.resolve("dist/cli.js"), "tool-library", "delete", "--host=" + cliHostTraversal], {
    cwd: f.root,
    env: { ...process.env, AGENT_EVOLVER_HOME: f.paths.evolverHome, AGENT_EVOLVER_TEST_HOME: f.paths.homeDir },
    encoding: "utf8", timeout: 60_000, windowsHide: true,
  });
  assert.notEqual(run.status, 0, run.stderr);
  const output = JSON.parse(run.stdout) as { ok: boolean; error?: string };
  assert.equal(output.ok, false);
  assert.match(output.error ?? "", /kebab/i);
  assert.ok(fs.existsSync(cliVictim), "external CLI victim must survive");
  assert.ok(!run.stdout.includes(os.tmpdir()), "CLI output must not leak staging/tmp paths");
  assert.equal(runGit(["rev-parse", "HEAD"], { cwd: f.packDir }), headBefore, "rejected requests must not create commits");
});

// ---------------------------------------------------------------------------
// RM1 (r2 residual): pre-existing symlink/junction segments fail before mutation
// ---------------------------------------------------------------------------

test("R118 RM1: tools/<id> directory junction rejects toggle from store and real CLI without touching external tool.json", (t) => {
  const f = storeFixture(t, { git: true });
  const external = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r118-rm1-toggle-"));
  t.after(() => fs.rmSync(external, { recursive: true, force: true }));
  const toolFile = path.join(external, "tool.json");
  const original = Buffer.from(JSON.stringify({ ...fixtureTool("evil-link"), id: "evil-link", status: "active" }, null, 2) + "\n", "utf8");
  fs.writeFileSync(toolFile, original);
  const liveLink = path.join(f.packDir, "tool-library", "tools", "evil-link");
  makeDirectoryLink(external, liveLink);
  assert.equal(fs.lstatSync(liveLink).isSymbolicLink(), true, "fixture must be a real directory link/junction");
  const headBefore = runGit(["rev-parse", "HEAD"], { cwd: f.packDir });

  const fromStore = toggleToolLibrary(f.config, f.paths, { tool: "evil-link", status: "disabled" });
  const afterStore = fs.readFileSync(toolFile);
  const fromCli = spawnSync(process.execPath, [path.resolve("dist/cli.js"), "tool-library", "toggle", "--tool", "evil-link", "--status", "disabled"], {
    cwd: f.root,
    env: { ...process.env, AGENT_EVOLVER_HOME: f.paths.evolverHome, AGENT_EVOLVER_TEST_HOME: f.paths.homeDir },
    encoding: "utf8", timeout: 60_000, windowsHide: true,
  });
  const afterCli = fs.readFileSync(toolFile);

  assert.equal(fromStore.ok, false, "store toggle must refuse a directory link/junction");
  assert.match(fromStore.error ?? "", /符号链接|目录联接|symlink|junction/i, fromStore.error ?? "");
  assert.ok(afterStore.equals(original), "external tool.json bytes must stay unchanged after store toggle");
  assert.notEqual(fromCli.status, 0, fromCli.stderr);
  const output = JSON.parse(fromCli.stdout) as { ok: boolean; error?: string };
  assert.equal(output.ok, false, "real CLI toggle must refuse too");
  assert.match(output.error ?? "", /符号链接|目录联接|symlink|junction/i, output.error);
  assert.ok(fs.existsSync(toolFile), "external tool.json must not be deleted");
  assert.ok(afterCli.equals(original), "external tool.json bytes must stay unchanged after CLI toggle");
  assert.equal(JSON.parse(afterCli.toString("utf8")).status, "active");
  assert.equal(runGit(["rev-parse", "HEAD"], { cwd: f.packDir }), headBefore, "rejected toggle must not commit");
  assert.equal(fs.lstatSync(liveLink).isSymbolicLink(), true, "live pack link itself must remain untouched");
});

test("R118 RM1: tools/<id>/scripts junction rejects record overwrite and delete --script from store and real CLI", (t) => {
  const f = storeFixture(t, { git: true });
  const created = recordToolLibrary(f.config, f.paths, { tool: fixtureTool("script-link") as never });
  assert.equal(created.ok, true, created.error ?? "");
  const scriptsLink = path.join(f.packDir, "tool-library", "tools", "script-link", "scripts");
  const external = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r118-rm1-scripts-"));
  t.after(() => fs.rmSync(external, { recursive: true, force: true }));
  const probe = path.join(external, "probe.mjs");
  const original = Buffer.from("console.log('EXTERNAL ORIGINAL');\n", "utf8");
  fs.rmSync(scriptsLink, { recursive: true, force: true });
  fs.writeFileSync(probe, original);
  makeDirectoryLink(external, scriptsLink);
  assert.equal(fs.lstatSync(scriptsLink).isSymbolicLink(), true, "scripts fixture must be a real directory link/junction");
  const headBefore = runGit(["rev-parse", "HEAD"], { cwd: f.packDir });
  const probeTool = (fixtureTool("script-link") as { scripts: Array<Record<string, unknown>> }).scripts[0]!;
  const overwrite = {
    tool: {
      id: "script-link",
      scripts: [probeTool],
      scriptContents: { "probe.mjs": "OVERWRITTEN THROUGH JUNCTION\n" },
      playbook: "# R118 合成手册\n\n仅用于本地测试。\n",
    },
  };
  const resetProbe = () => fs.writeFileSync(probe, original);
  const readProbe = (): Buffer | null => fs.existsSync(probe) ? fs.readFileSync(probe) : null;

  resetProbe();
  const storeRecord = recordToolLibrary(f.config, f.paths, overwrite as never);
  const afterStoreRecord = readProbe();
  resetProbe();
  const storeDelete = deleteToolLibrary(f.config, f.paths, { tool: "script-link", script: "probe" });
  const afterStoreDelete = readProbe();
  resetProbe();
  const cliEnv = { ...process.env, AGENT_EVOLVER_HOME: f.paths.evolverHome, AGENT_EVOLVER_TEST_HOME: f.paths.homeDir };
  const cliRecord = spawnSync(process.execPath, [path.resolve("dist/cli.js"), "tool-library", "record"], {
    cwd: f.root, env: cliEnv, encoding: "utf8", input: JSON.stringify(overwrite), timeout: 60_000, windowsHide: true,
  });
  const afterCliRecord = readProbe();
  resetProbe();
  const cliDelete = spawnSync(process.execPath, [path.resolve("dist/cli.js"), "tool-library", "delete", "--tool", "script-link", "--script", "probe"], {
    cwd: f.root, env: cliEnv, encoding: "utf8", timeout: 60_000, windowsHide: true,
  });
  const afterCliDelete = readProbe();

  const linkPattern = /符号链接|目录联接|symlink|junction/i;
  assert.equal(storeRecord.ok, false, "store record must refuse scripts junction");
  assert.match(storeRecord.error ?? "", linkPattern, storeRecord.error ?? "");
  assert.equal(storeDelete.ok, false, "store delete --script must refuse scripts junction");
  assert.match(storeDelete.error ?? "", linkPattern, storeDelete.error ?? "");
  assert.notEqual(cliRecord.status, 0, cliRecord.stderr);
  const recordOut = JSON.parse(cliRecord.stdout) as { ok: boolean; error?: string };
  assert.equal(recordOut.ok, false, "real CLI record must refuse scripts junction");
  assert.match(recordOut.error ?? "", linkPattern, recordOut.error);
  assert.notEqual(cliDelete.status, 0, cliDelete.stderr);
  const deleteOut = JSON.parse(cliDelete.stdout) as { ok: boolean; error?: string };
  assert.equal(deleteOut.ok, false, "real CLI delete --script must refuse scripts junction");
  assert.match(deleteOut.error ?? "", linkPattern, deleteOut.error);

  for (const [label, bytes] of [
    ["store record", afterStoreRecord],
    ["store delete --script", afterStoreDelete],
    ["CLI record", afterCliRecord],
    ["CLI delete --script", afterCliDelete],
  ] as Array<[string, Buffer | null]>) {
    assert.ok(bytes !== null, `${label}: external probe.mjs must still exist`);
    assert.ok(bytes.equals(original), `${label}: external probe.mjs must stay byte-identical`);
  }
  assert.equal(runGit(["rev-parse", "HEAD"], { cwd: f.packDir }), headBefore, "rejected script mutations must not commit");
});

// ---------------------------------------------------------------------------
// M2: zero-leak personal-path hard gate (all shared lint consumers)
// ---------------------------------------------------------------------------

test("R118 M2: personal Windows drive paths are caught after =, CJK, punctuation and file URLs", (t) => {
  const leaks = [
    "set ROOT=C:\\Users\\alice\\secret\\project",
    "HOOK=--root D:\\PrivateProjects\\acme\\vault",
    "把数据放在D:\\PrivateProjects\\acme\\vault",
    "路径：E:/PrivateProjects/acme/vault",
    "ROOT=C:/Users/alice/secret/project",
    "见 file:///C:/Users/alice/secret/project",
    "{\"root\":\"C:\\\\Users\\\\alice\\\\secret\"}",
    "（C:\\Users\\alice\\secret）",
  ];
  const packDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r118-leak-")), "pack");
  t.after(() => fs.rmSync(path.dirname(packDir), { recursive: true, force: true }));
  fs.cpSync(path.resolve("assets/starter-pack"), packDir, { recursive: true });
  const toolDir = path.join(packDir, "tool-library", "tools", "leak-probe");
  fs.mkdirSync(path.join(toolDir, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(toolRootSafe(toolDir), "PLAYBOOK.md"), "# Probe\n\nSafe baseline.\n", "utf8");
  fs.writeFileSync(path.join(toolDir, "scripts", "probe.mjs"), "console.log('baseline');\n", "utf8");
  fs.writeFileSync(path.join(toolDir, "tool.json"), JSON.stringify({ ...fixtureTool("leak-probe"), scriptContents: undefined }, null, 2) + "\n", "utf8");

  for (const leak of leaks) {
    fs.writeFileSync(path.join(toolDir, "PLAYBOOK.md"), `# Probe\n\n${leak}\n`, "utf8");
    const result = lintPack(packDir);
    assert.equal(result.ok, false, `playbook bypass must be blocked: ${leak}`);
    assert.ok(result.issues.some((issue) => issue.severity === "error" && issue.code === "LEAK_PERSONAL_PATH"),
      `expected LEAK_PERSONAL_PATH for ${leak}: ${JSON.stringify(result.issues)}`);
  }

  // Script bodies take the same gate, not only PLAYBOOK.md/tool.json.
  fs.writeFileSync(path.join(toolDir, "PLAYBOOK.md"), "# Probe\n\nSafe baseline.\n", "utf8");
  fs.writeFileSync(path.join(toolDir, "scripts", "probe.mjs"), "const root = 'D:\\\\PrivateProjects\\\\acme\\\\vault';\nconsole.log(root);\n", "utf8");
  const scriptLint = lintPack(packDir);
  assert.equal(scriptLint.ok, false, "script body leak must be blocked");
  assert.ok(scriptLint.issues.some((issue) => issue.code === "LEAK_PERSONAL_PATH" && issue.file.endsWith("scripts/probe.mjs")),
    JSON.stringify(scriptLint.issues));
});

function toolRootSafe(toolDir: string): string {
  return toolDir;
}

test("R118 M2: tool-library record blocks both bypasses with zero live writes and zero auto-commit", (t) => {
  const f = storeFixture(t, { git: true });
  const headBefore = runGit(["rev-parse", "HEAD"], { cwd: f.packDir });
  const vectorPayloads = [
    fixtureTool("env-assign-bypass"),
    { ...fixtureTool("cjk-glued-bypass"), id: "cjk-glued-bypass" },
    { ...fixtureTool("script-body-bypass"), id: "script-body-bypass" },
  ];
  (vectorPayloads[0] as Record<string, unknown>).playbook = "# Env\n\nset ROOT=C:\\Users\\alice\\secret\\project\n";
  (vectorPayloads[1] as Record<string, unknown>).playbook = "# CJK\n\n把数据放在D:\\PrivateProjects\\acme\\vault\n";
  (vectorPayloads[2] as Record<string, unknown>).scriptContents = {
    "probe.mjs": "// synthetic script body\nconsole.log('E:\\\\PrivateProjects\\\\acme\\\\vault');\n",
  };

  for (const payload of vectorPayloads) {
    const id = String((payload as Record<string, unknown>).id);
    const result = recordToolLibrary(f.config, f.paths, { tool: payload as never });
    assert.equal(result.ok, false, `${id} must be rejected by the hard gate`);
    assert.match(result.error ?? "", /LEAK_PERSONAL_PATH/, `${id}: ${result.error}`);
    assert.equal(fs.existsSync(path.join(f.packDir, "tool-library", "tools", id)), false, `${id} must not reach live pack`);
  }
  assert.equal(runGit(["rev-parse", "HEAD"], { cwd: f.packDir }), headBefore, "no chore(tool-library) commit may be created");
  assert.equal(lintPack(f.packDir).ok, true);

  // Positive controls: ordinary protocol URLs and a clean synthetic record still pass.
  const clean = recordToolLibrary(f.config, f.paths, { tool: fixtureTool("clean-control") as never });
  assert.equal(clean.ok, true, clean.error ?? "");
  assert.ok(fs.existsSync(path.join(f.packDir, "tool-library", "tools", "clean-control", "PLAYBOOK.md")));
});

// ---------------------------------------------------------------------------
// RM2 (r2 residual): extended/forward UNC, drive-relative paths, link-local IP
// ---------------------------------------------------------------------------

function rm2PackFixture(t: TestContext): string {
  const packDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r118-rm2-")), "pack");
  t.after(() => fs.rmSync(path.dirname(packDir), { recursive: true, force: true }));
  fs.cpSync(path.resolve("assets/starter-pack"), packDir, { recursive: true });
  const toolDir = path.join(packDir, "tool-library", "tools", "rm2-probe");
  fs.mkdirSync(path.join(toolDir, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(toolDir, "PLAYBOOK.md"), "# Probe\n\nSafe baseline.\n", "utf8");
  fs.writeFileSync(path.join(toolDir, "scripts", "probe.mjs"), "console.log('baseline');\n", "utf8");
  fs.writeFileSync(path.join(toolDir, "tool.json"), JSON.stringify({
    schemaVersion: 1, ...fixtureTool("rm2-probe"), scriptContents: undefined,
  }, null, 2) + "\n", "utf8");
  return packDir;
}

test("R118 RM2: extended/device/forward UNC and drive-relative paths are blocked across playbook, script and tool.json", (t) => {
  const packDir = rm2PackFixture(t);
  const toolDir = path.join(packDir, "tool-library", "tools", "rm2-probe");
  const playbook = path.join(toolDir, "PLAYBOOK.md");
  const script = path.join(toolDir, "scripts", "probe.mjs");
  const toolJsonPath = path.join(toolDir, "tool.json");
  const cleanPlaybook = "# Probe\n\nSafe baseline.\n";
  const cleanScript = "console.log('baseline');\n";
  const cleanToolJson = fs.readFileSync(toolJsonPath, "utf8");
  const vectors: Array<{ label: string; text: string; code: string }> = [
    { label: "extended UNC", text: "\\\\?\\UNC\\fileserver\\share\\secret.txt", code: "LEAK_UNC_PATH" },
    { label: "extended UNC lowercase", text: "\\\\?\\unc\\fileserver\\share\\secret.txt", code: "LEAK_UNC_PATH" },
    { label: "device UNC", text: "\\\\.\\UNC\\fileserver\\share\\secret.txt", code: "LEAK_UNC_PATH" },
    { label: "forward-slash UNC", text: "//fileserver/share/secret.txt", code: "LEAK_UNC_PATH" },
    { label: "drive-relative backslash", text: "C:Users\\alice\\secret\\x.txt", code: "LEAK_PERSONAL_PATH" },
    { label: "drive-relative lowercase", text: "d:PrivateProjects\\acme\\vault", code: "LEAK_PERSONAL_PATH" },
    { label: "IPv4 link-local metadata", text: "元数据地址 169.254.169.254 不可入库", code: "LEAK_PRIVATE_IP" },
    { label: "IPv4 link-local boundary", text: "链路本地 169.254.0.1 不可入库", code: "LEAK_PRIVATE_IP" },
  ];
  for (const vector of vectors) {
    fs.writeFileSync(toolJsonPath, cleanToolJson, "utf8");
    fs.writeFileSync(script, cleanScript, "utf8");
    fs.writeFileSync(playbook, `# Probe\n\n${vector.text}\n`, "utf8");
    const result = lintPack(packDir);
    assert.equal(result.ok, false, `${vector.label} must be blocked in PLAYBOOK.md`);
    assert.ok(result.issues.some((issue) => issue.severity === "error" && issue.code === vector.code && issue.file.endsWith("PLAYBOOK.md")),
      `${vector.label} expected ${vector.code}: ${JSON.stringify(result.issues)}`);
  }

  // The script body and serialized tool.json fields take the same hard gate.
  fs.writeFileSync(playbook, cleanPlaybook, "utf8");
  fs.writeFileSync(script, "// \\\\?\\UNC\\fileserver\\share\\secret.txt\nconsole.log('leak');\n", "utf8");
  const scriptResult = lintPack(packDir);
  assert.equal(scriptResult.ok, false, "extended UNC in a script body must be blocked");
  assert.ok(scriptResult.issues.some((issue) => issue.code === "LEAK_UNC_PATH" && issue.file.endsWith("scripts/probe.mjs")),
    JSON.stringify(scriptResult.issues));
  fs.writeFileSync(script, cleanScript, "utf8");
  fs.writeFileSync(toolJsonPath, JSON.stringify({
    schemaVersion: 1, ...fixtureTool("rm2-probe"), scriptContents: undefined, summary: "共享 //fileserver/share/secret.txt 不可入库",
  }, null, 2) + "\n", "utf8");
  const jsonResult = lintPack(packDir);
  assert.equal(jsonResult.ok, false, "forward UNC in tool.json must be blocked");
  assert.ok(jsonResult.issues.some((issue) => issue.code === "LEAK_UNC_PATH" && issue.file.endsWith("tool.json")),
    JSON.stringify(jsonResult.issues));
});

test("R118 RM2: legal single-letter URL schemes, URL path/query text and non-private addresses remain allowed", (t) => {
  const packDir = rm2PackFixture(t);
  const toolDir = path.join(packDir, "tool-library", "tools", "rm2-probe");
  const legal = [
    "a://example.com/path",
    "A://example.com/path",
    "a://example.com:8080/path",
    "https://example.com/a:/b",
    "https://example.com/search?q=a:/b",
    "http://example.com/a:/b/c:/d",
    "https://github.com/org/repo",
    "http://127.0.0.1:8080/api/v1/items",
    "8.8.8.8 1.1.1.1 93.184.216.34 2606:4700:4700::1111",
    "172.32.0.1 192.169.1.1",
    "https://example.com:443/path",
    "https://example.com/foo:/bar",
    "12:30/45 3:4/5",
    "npm i pkg@1.2.3",
    "C++/Rust",
    "HKLM\\Software\\Vendor",
    "%LOCALAPPDATA%\\tool\\bin",
    "地址 169.255.1.1 不是链路本地私网地址",
  ];
  fs.writeFileSync(path.join(toolDir, "PLAYBOOK.md"), "# Probe\n\n" + legal.join("\n") + "\n", "utf8");
  const result = lintPack(packDir);
  assert.equal(result.ok, true, "legal URL/text/address controls must not be over-blocked: " + JSON.stringify(result.issues));
});

test("R118 RM2: real git tool-library record rejects extended/forward UNC and drive-relative leaks with zero persistence or commit", (t) => {
  const f = storeFixture(t, { git: true });
  const headBefore = runGit(["rev-parse", "HEAD"], { cwd: f.packDir });
  const leaks = [
    { id: "rm2-ext-unc", text: "\\\\?\\UNC\\fileserver\\share\\secret.txt", code: "LEAK_UNC_PATH" },
    { id: "rm2-forward-unc", text: "//fileserver/share/secret.txt", code: "LEAK_UNC_PATH" },
    { id: "rm2-drive-relative", text: "C:Users\\alice\\secret\\x.txt", code: "LEAK_PERSONAL_PATH" },
  ];
  for (const leak of leaks) {
    const payload = { ...fixtureTool(leak.id), id: leak.id, playbook: `# ${leak.id}\n\n${leak.text}\n` };
    const result = recordToolLibrary(f.config, f.paths, { tool: payload as never });
    assert.equal(result.ok, false, `${leak.id} must be rejected by zero-leak gate`);
    assert.match(result.error ?? "", new RegExp(leak.code), `${leak.id}: ${result.error}`);
    assert.equal(fs.existsSync(path.join(f.packDir, "tool-library", "tools", leak.id)), false, `${leak.id} must not land in live pack`);
    assert.equal(runGit(["rev-parse", "HEAD"], { cwd: f.packDir }), headBefore, `${leak.id} must not create a commit`);
    assert.equal(lintPack(f.packDir).ok, true, "live pack must remain clean");
  }
  // Residual UNC in script contents is also rejected before any record commit.
  const scriptLeak = {
    ...fixtureTool("rm2-script-unc"),
    id: "rm2-script-unc",
    scriptContents: { "probe.mjs": "// //fileserver/share/secret.txt\nconsole.log('leak');\n" },
  };
  const scriptResult = recordToolLibrary(f.config, f.paths, { tool: scriptLeak as never });
  assert.equal(scriptResult.ok, false, "UNC in script contents must be rejected");
  assert.match(scriptResult.error ?? "", /LEAK_UNC_PATH/, scriptResult.error ?? "");
  assert.equal(fs.existsSync(path.join(f.packDir, "tool-library", "tools", "rm2-script-unc")), false);
  assert.equal(runGit(["rev-parse", "HEAD"], { cwd: f.packDir }), headBefore);

  // Positive control: a real clean record containing the legal scheme/URL text still commits normally.
  const cleanPayload = {
    ...fixtureTool("rm2-clean-url"),
    id: "rm2-clean-url",
    playbook: "# Clean URL\n\na://example.com/path\nhttps://example.com/a:/b\n",
  };
  const clean = recordToolLibrary(f.config, f.paths, { tool: cleanPayload as never });
  assert.equal(clean.ok, true, clean.error ?? "");
  assert.ok(fs.existsSync(path.join(f.packDir, "tool-library", "tools", "rm2-clean-url", "PLAYBOOK.md")));
});

// ---------------------------------------------------------------------------
// r3 residuals: JSON-decoded strings, non-ASCII drive-relative paths,
// and URL-embedded real drive paths (zero-leak priority over broad W1 mask)
// ---------------------------------------------------------------------------

test("R118 r3 RM2: JSON-decoded strings and non-ASCII drive-relative paths are blocked across json, playbook and scripts", (t) => {
  const packDir = rm2PackFixture(t);
  const toolDir = path.join(packDir, "tool-library", "tools", "rm2-probe");
  const playbook = path.join(toolDir, "PLAYBOOK.md");
  const script = path.join(toolDir, "scripts", "probe.mjs");
  const toolJsonPath = path.join(toolDir, "tool.json");
  const cleanPlaybook = "# Probe\n\nSafe baseline.\n";
  const cleanScript = "console.log('baseline');\n";
  const cleanToolJson = fs.readFileSync(toolJsonPath, "utf8");
  const missed: string[] = [];
  const reset = () => {
    fs.writeFileSync(playbook, cleanPlaybook, "utf8");
    fs.writeFileSync(script, cleanScript, "utf8");
    fs.writeFileSync(toolJsonPath, cleanToolJson, "utf8");
  };
  const expectLint = (label: string, code: string, suffix: string) => {
    const result = lintPack(packDir);
    if (result.ok) missed.push(`${label}: accepted (ok:true)`);
    else if (!result.issues.some((issue) => issue.severity === "error" && issue.code === code && issue.file.endsWith(suffix))) {
      missed.push(`${label}: expected ${code}@${suffix}, got ${JSON.stringify(result.issues.map((i) => `${i.code}@${i.file}`))}`);
    }
  };
  const writeSummary = (summary: string) => {
    fs.writeFileSync(toolJsonPath, JSON.stringify({
      schemaVersion: 1, ...fixtureTool("rm2-probe"), scriptContents: undefined, summary,
    }, null, 2) + "\n", "utf8");
  };

  // JSON.stringify doubles every backslash. Raw-text scanning missed all four
  // plain serialized forms; decoded string scanning must catch every variant.
  const jsonUncVectors: Array<[string, string]> = [
    ["serialized extended UNC", "\\\\?\\UNC\\server\\share\\secret.txt"],
    ["serialized mixed-case extended UNC", "\\\\?\\uNc\\SeRvEr\\Share\\secret.txt"],
    ["serialized device UNC", "\\\\.\\UNC\\server\\share\\secret.txt"],
    ["serialized plain UNC", "\\\\server\\share\\secret.txt"],
  ];
  for (const [label, value] of jsonUncVectors) {
    reset();
    writeSummary(value);
    expectLint(`tool.json ${label}`, "LEAK_UNC_PATH", "tool.json");
  }

  // Raw JSON with unicode-escaped backslashes / colon: parsed value is a real
  // UNC or real drive-relative path even though raw text has no backslash run.
  reset();
  const placeholder = "@@RM3_JSON_STRING@@";
  const rawTemplate = JSON.stringify({
    schemaVersion: 1, ...fixtureTool("rm2-probe"), scriptContents: undefined, summary: placeholder,
  }, null, 2) + "\n";
  const rawUnicodeUnc = "\\u005c\\u005c?\\u005cUNC\\u005cserver\\u005cshare\\u005csecret.txt";
  assert.equal(rawUnicodeUnc.includes("\\\\"), false, "raw JSON must contain unicode escapes, not literal backslash pairs");
  fs.writeFileSync(toolJsonPath, rawTemplate.replace(placeholder, rawUnicodeUnc), "utf8");
  expectLint("tool.json unicode-escaped backslash UNC", "LEAK_UNC_PATH", "tool.json");
  reset();
  const rawUnicodeDrive = "C\\u003a中文\\u005csecret";
  fs.writeFileSync(toolJsonPath, rawTemplate.replace(placeholder, rawUnicodeDrive), "utf8");
  expectLint("tool.json unicode-escaped colon/backslash drive-relative path", "LEAK_PERSONAL_PATH", "tool.json");

  // Non-ASCII characters immediately after the drive colon (all three carriers).
  const nonAscii: Array<[string, string]> = [
    ["C:项目\\secret.txt", "CJK project directory"],
    ["C:中文\\secret", "CJK directory"],
    ["D:数据\\secret.txt", "CJK data directory"],
    ["C:%TEMP%\\secret.txt", "environment-token path"],
  ];
  for (const [value, label] of nonAscii) {
    reset();
    fs.writeFileSync(playbook, `# Probe\n\n${value}\n`, "utf8");
    expectLint(`PLAYBOOK ${label}`, "LEAK_PERSONAL_PATH", "PLAYBOOK.md");
    reset();
    fs.writeFileSync(script, `const target = '${value.replace(/\\/g, "\\\\")}';\nconsole.log(target);\n`, "utf8");
    expectLint(`script ${label}`, "LEAK_PERSONAL_PATH", "scripts/probe.mjs");
    reset();
    writeSummary(value);
    expectLint(`tool.json ${label}`, "LEAK_PERSONAL_PATH", "tool.json");
  }

  // Arbitrary .json carrier: recursive keys AND nested string values.
  reset();
  const keyIssues: Parameters<typeof scanPackLeakage>[1] = [];
  scanPackLeakage([{
    file: "hosts/arbitrary.json",
    text: JSON.stringify({ "\\\\?\\UNC\\fileserver\\share": { nested: "ok", "\\\\server\\share\\hidden": true } }),
  }], keyIssues, { scope: "global", checkForbiddenTerms: false, checkNetworkLeaks: true });
  const flaggedKeys = keyIssues.filter((issue) => issue.code === "LEAK_UNC_PATH" && issue.file === "hosts/arbitrary.json");
  if (flaggedKeys.length === 0) missed.push(".json decoded keys: no LEAK_UNC_PATH");
  assert.deepEqual(missed, [], "r3 RM2 leaks accepted or misclassified:\n" + missed.join("\n"));
});

test("R118 r3 W1: file URLs, double-slash drive paths and URL-embedded real drive paths are blocked in all carriers", (t) => {
  const packDir = rm2PackFixture(t);
  const toolDir = path.join(packDir, "tool-library", "tools", "rm2-probe");
  const playbook = path.join(toolDir, "PLAYBOOK.md");
  const script = path.join(toolDir, "scripts", "probe.mjs");
  const toolJsonPath = path.join(toolDir, "tool.json");
  const cleanPlaybook = "# Probe\n\nSafe baseline.\n";
  const cleanScript = "console.log('baseline');\n";
  const cleanToolJson = fs.readFileSync(toolJsonPath, "utf8");
  const missed: string[] = [];
  const reset = () => {
    fs.writeFileSync(playbook, cleanPlaybook, "utf8");
    fs.writeFileSync(script, cleanScript, "utf8");
    fs.writeFileSync(toolJsonPath, cleanToolJson, "utf8");
  };
  const expectPath = (label: string, suffix: string) => {
    const result = lintPack(packDir);
    if (result.ok) missed.push(`${label}: accepted (ok:true)`);
    else if (!result.issues.some((issue) => issue.code === "LEAK_PERSONAL_PATH" && issue.file.endsWith(suffix))) {
      missed.push(`${label}: expected LEAK_PERSONAL_PATH@${suffix}, got ${JSON.stringify(result.issues.map((i) => `${i.code}@${i.file}`))}`);
    }
  };
  const writeSummary = (summary: string) => {
    fs.writeFileSync(toolJsonPath, JSON.stringify({
      schemaVersion: 1, ...fixtureTool("rm2-probe"), scriptContents: undefined, summary,
    }, null, 2) + "\n", "utf8");
  };
  const vectors = [
    "file:///D:/PrivateProjects/acme/vault",
    "file:///C:/secret/data/file.txt",
    "file:///d:/private/data/file.txt",
    "file://D:/PrivateProjects/acme/vault",
    "C://PrivateProjects/acme/vault",
    "c://PrivateProjects/acme/vault",
    "https://example.com/D:/PrivateProjects/secret",
    "https://example.com/d:/PrivateProjects/secret",
    "https://example.com/d:/x/secret",
    "https://example.com/redirect?to=D:/PrivateProjects/secret",
    "https://example.com/redirect?to=d:/PrivateProjects/secret",
    "https://example.com/redirect?to=d:/x/secret",
    "https://example.com/a:/b/secret",
  ];
  for (const value of vectors) {
    reset();
    fs.writeFileSync(playbook, `# Probe\n\n${value}\n`, "utf8");
    expectPath(`PLAYBOOK ${value}`, "PLAYBOOK.md");
  }
  for (const value of [
    "file:///D:/PrivateProjects/acme/vault",
    "file:///C:/secret/data/file.txt",
    "https://example.com/D:/PrivateProjects/secret",
    "https://example.com/redirect?to=D:/PrivateProjects/secret",
  ]) {
    reset();
    fs.writeFileSync(script, `const target = '${value}';\nconsole.log(target);\n`, "utf8");
    expectPath(`script ${value}`, "scripts/probe.mjs");
  }
  for (const value of [
    "file:///D:/PrivateProjects/acme/vault",
    "file://D:/PrivateProjects/acme/vault",
    "C://PrivateProjects/acme/vault",
    "https://example.com/D:/PrivateProjects/secret",
    "https://example.com/redirect?to=D:/PrivateProjects/secret",
  ]) {
    reset();
    writeSummary(value);
    expectPath(`tool.json ${value}`, "tool.json");
  }
  assert.deepEqual(missed, [], "r3 W1 URL/file drive paths accepted or misclassified:\n" + missed.join("\n"));
});

test("R118 r3 RM2: real git tool-library record rejects JSON-escaped UNC, non-ASCII drive paths and URL-embedded drives with zero persistence or commit", (t) => {
  const f = storeFixture(t, { git: true });
  const initialHead = runGit(["rev-parse", "HEAD"], { cwd: f.packDir });
  const missed: string[] = [];
  type LeakCase = { id: string; payload: Record<string, unknown>; code: string; suffix: string };
  const jsonUnc = [
    "\\\\?\\UNC\\server\\share\\secret.txt",
    "\\\\?\\uNc\\SeRvEr\\Share\\secret.txt",
    "\\\\.\\UNC\\server\\share\\secret.txt",
    "\\\\server\\share\\secret.txt",
  ];
  const cases: LeakCase[] = [];
  for (const [index, summary] of jsonUnc.entries()) {
    const id = `r3-json-unc-${index}`;
    cases.push({ id, payload: { ...fixtureTool(id), id, summary }, code: "LEAK_UNC_PATH", suffix: "tool.json" });
  }
  cases.push(
    {
      id: "r3-cjk-playbook",
      payload: { ...fixtureTool("r3-cjk-playbook"), id: "r3-cjk-playbook", playbook: "# 项目\n\nC:项目\\secret.txt\n" },
      code: "LEAK_PERSONAL_PATH", suffix: "PLAYBOOK.md",
    },
    {
      id: "r3-cjk-script",
      payload: { ...fixtureTool("r3-cjk-script"), id: "r3-cjk-script", scriptContents: { "probe.mjs": "console.log('C:项目\\secret.txt');\n" } },
      code: "LEAK_PERSONAL_PATH", suffix: "scripts/probe.mjs",
    },
    {
      id: "r3-cjk-tooljson",
      payload: { ...fixtureTool("r3-cjk-tooljson"), id: "r3-cjk-tooljson", summary: "C:中文\\secret" },
      code: "LEAK_PERSONAL_PATH", suffix: "tool.json",
    },
    {
      id: "r3-percent-playbook",
      payload: { ...fixtureTool("r3-percent-playbook"), id: "r3-percent-playbook", playbook: "# Env\n\nC:%TEMP%\\secret.txt\n" },
      code: "LEAK_PERSONAL_PATH", suffix: "PLAYBOOK.md",
    },
    {
      id: "r3-file-playbook",
      payload: { ...fixtureTool("r3-file-playbook"), id: "r3-file-playbook", playbook: "# File\n\nfile:///D:/PrivateProjects/acme/vault\n" },
      code: "LEAK_PERSONAL_PATH", suffix: "PLAYBOOK.md",
    },
    {
      id: "r3-file-script",
      payload: { ...fixtureTool("r3-file-script"), id: "r3-file-script", scriptContents: { "probe.mjs": "const u = 'file:///C:/secret/data/file.txt';\nconsole.log(u);\n" } },
      code: "LEAK_PERSONAL_PATH", suffix: "scripts/probe.mjs",
    },
    {
      id: "r3-file-tooljson",
      payload: { ...fixtureTool("r3-file-tooljson"), id: "r3-file-tooljson", summary: "file://D:/PrivateProjects/acme/vault" },
      code: "LEAK_PERSONAL_PATH", suffix: "tool.json",
    },
    {
      id: "r3-double-drive-playbook",
      payload: { ...fixtureTool("r3-double-drive-playbook"), id: "r3-double-drive-playbook", playbook: "# Drive\n\nC://PrivateProjects/acme/vault\n" },
      code: "LEAK_PERSONAL_PATH", suffix: "PLAYBOOK.md",
    },
    {
      id: "r3-urlpath-playbook",
      payload: { ...fixtureTool("r3-urlpath-playbook"), id: "r3-urlpath-playbook", playbook: "# URL\n\nhttps://example.com/D:/PrivateProjects/secret\n" },
      code: "LEAK_PERSONAL_PATH", suffix: "PLAYBOOK.md",
    },
    {
      id: "r3-urlquery-script",
      payload: {
        ...fixtureTool("r3-urlquery-script"), id: "r3-urlquery-script",
        scriptContents: { "probe.mjs": "const u = 'https://example.com/redirect?to=D:/PrivateProjects/secret';\nconsole.log(u);\n" },
      },
      code: "LEAK_PERSONAL_PATH", suffix: "scripts/probe.mjs",
    },
    {
      id: "r3-url-tooljson",
      payload: { ...fixtureTool("r3-url-tooljson"), id: "r3-url-tooljson", summary: "https://example.com/redirect?to=D:/PrivateProjects/secret" },
      code: "LEAK_PERSONAL_PATH", suffix: "tool.json",
    },
    {
      id: "r3-url-short-lower",
      payload: { ...fixtureTool("r3-url-short-lower"), id: "r3-url-short-lower", playbook: "# URL\n\nhttps://example.com/d:/x/secret\n" },
      code: "LEAK_PERSONAL_PATH", suffix: "PLAYBOOK.md",
    },
  );
  for (const item of cases) {
    const headBefore = runGit(["rev-parse", "HEAD"], { cwd: f.packDir });
    const result = recordToolLibrary(f.config, f.paths, { tool: item.payload as never });
    const headAfter = runGit(["rev-parse", "HEAD"], { cwd: f.packDir });
    if (result.ok) {
      missed.push(`${item.id}: accepted (ok:true)`);
    } else if (!(result.error ?? "").includes(item.code) || !(result.error ?? "").includes(item.suffix)) {
      missed.push(`${item.id}: expected ${item.code}@${item.suffix}, got ${result.error}`);
    }
    if (fs.existsSync(path.join(f.packDir, "tool-library", "tools", item.id))) missed.push(`${item.id}: persisted into live pack`);
    if (headAfter !== headBefore) missed.push(`${item.id}: created git commit ${headAfter.slice(0, 8)}`);
  }
  // hosts/*.json is also a serialized JSON carrier; escaped UNC and non-ASCII
  // drive-relative text in its decoded string fields must be rejected too.
  const hostCases = [
    { id: "r3-host-unc", displayName: "\\\\?\\UNC\\server\\share\\secret.txt", code: "LEAK_UNC_PATH" },
    { id: "r3-host-cjk", displayName: "C:项目\\secret.txt", code: "LEAK_PERSONAL_PATH" },
  ];
  for (const item of hostCases) {
    const headBefore = runGit(["rev-parse", "HEAD"], { cwd: f.packDir });
    const result = recordToolLibrary(f.config, f.paths, {
      host: { hostId: item.id, displayName: item.displayName, os: "linux", hasEvolver: false, tools: [] },
    });
    const headAfter = runGit(["rev-parse", "HEAD"], { cwd: f.packDir });
    if (result.ok) missed.push(`${item.id}: accepted (ok:true)`);
    else if (!(result.error ?? "").includes(item.code) || !(result.error ?? "").includes(`${item.id}.json`)) {
      missed.push(`${item.id}: expected ${item.code}@${item.id}.json, got ${result.error}`);
    }
    if (fs.existsSync(path.join(f.packDir, "tool-library", "hosts", `${item.id}.json`))) missed.push(`${item.id}: persisted into live pack`);
    if (headAfter !== headBefore) missed.push(`${item.id}: created git commit ${headAfter.slice(0, 8)}`);
  }
  assert.deepEqual(missed, [], "real git pack r3 leaks accepted or misclassified:\n" + missed.join("\n"));
  assert.equal(runGit(["rev-parse", "HEAD"], { cwd: f.packDir }), initialHead, "baseline must remain the only commit when every leak is rejected");
  assert.equal(lintPack(f.packDir).ok, true, "live pack must remain clean after all rejected records");

  // Positive control: decoded JSON and raw playbook keep legal scheme/URL/domain forms.
  const clean = {
    ...fixtureTool("r3-clean-url"),
    id: "r3-clean-url",
    summary: "a://example.com/path",
    playbook: [
      "# Clean URL",
      "",
      "A://example.com/path",
      "a://example.com:8080/path",
      "https://example.com/a:/b",
      "https://example.com/search?q=a:/b",
      "http://example.com/a:/b/c:/d",
      "https://github.com/org/repo",
      "public resolver 8.8.8.8",
      "",
    ].join("\n"),
  };
  const recorded = recordToolLibrary(f.config, f.paths, { tool: clean as never });
  assert.equal(recorded.ok, true, recorded.error ?? "");
  assert.ok(fs.existsSync(path.join(f.packDir, "tool-library", "tools", "r3-clean-url", "PLAYBOOK.md")));
});

// ---------------------------------------------------------------------------
// M3: Windows 8.3 short working tree vs canonical long git dir
// ---------------------------------------------------------------------------

test("R118 M3: gitIndexTreeOid canonicalizes an 8.3 short working tree and deep path", {
  skip: process.platform !== "win32",
}, (t) => {
  isolateGit(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r118-gitindex-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const data = path.join(root, "d".repeat(Math.max(1, 230 - root.length - 1)));
  const repo = path.join(data, "pack");
  fs.mkdirSync(repo, { recursive: true });
  runGit(["init", "--quiet", "-b", "main"], { cwd: repo });
  runGit(["config", "user.name", "R118 Fixture"], { cwd: repo });
  runGit(["config", "user.email", "r118@example.invalid"], { cwd: repo });
  const file = "a".repeat(32) + ".bin";
  fs.writeFileSync(path.join(repo, file), Buffer.from([0, 1, 10, 13, 32, 255]));
  assert.ok(path.join(repo, file).length > 260);
  runGit(["add", "--", file], { cwd: repo });
  runGit(["commit", "-qm", "deep R118 fixture"], { cwd: repo });
  assert.equal(gitIndexTreeOid(repo), gitTreeOid(repo, "HEAD"), "deep short-path repo must produce the HEAD tree");

  // A second invocation with an explicitly short workingTree and canonical gitDir alias.
  const canonical = fs.realpathSync.native(repo);
  assert.equal(gitIndexTreeOid(repo, canonical), gitTreeOid(repo, "HEAD"));
});

// ---------------------------------------------------------------------------
// S1: lock timeout never exposes the absolute private lock path
// ---------------------------------------------------------------------------

test("R118 S1: file-lock timeout error carries no absolute lock path", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r118-lock-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lock = path.join(dir, "private", "nested-secret.lock");
  let caught: unknown;
  try {
    withFileLockSync(lock, () => {
      withFileLockSync(lock, () => "never", { timeoutMs: 30, pollMs: 5 });
    }, { timeoutMs: 1_000, pollMs: 5 });
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof Error, "nested lock acquisition must time out");
  assert.doesNotMatch(caught.message, /[A-Za-z]:[\\/]|\/tmp\/|\/home\/|nested-secret\.lock|private/i);
  assert.match(caught.message, /Timed out after 30ms waiting for file lock/i);
});

test("R118 S1: tool-library CLI record timeout emits safe JSON and never leaks the lock path", {
  timeout: 60_000,
}, (t) => {
  const f = storeFixture(t);
  fs.mkdirSync(f.paths.privateDir, { recursive: true });
  const before = recordToolLibrary(f.config, f.paths, { tool: fixtureTool("lock-fixture") as never });
  assert.equal(before.ok, true, before.error ?? "");
  const result = withFileLockSync(f.paths.lockFile, () => spawnSync(process.execPath, [path.resolve("dist/cli.js"), "tool-library", "record"], {
    cwd: f.root,
    env: { ...process.env, AGENT_EVOLVER_HOME: f.paths.evolverHome, AGENT_EVOLVER_TEST_HOME: f.paths.homeDir },
    encoding: "utf8", input: JSON.stringify({ tool: fixtureTool("lock-fixture") }),
    timeout: 50_000, windowsHide: true,
  }), { timeoutMs: 5_000 });
  assert.equal(result.error, undefined, String(result.error));
  assert.notEqual(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout) as { ok: boolean; error?: string };
  assert.equal(output.ok, false);
  const all = result.stdout + "\n" + result.stderr;
  for (const secret of [f.paths.lockFile, f.paths.evolverHome, f.paths.homeDir, ".lock"]) {
    assert.ok(!all.includes(secret), `CLI timeout output leaked ${secret}: ${all}`);
  }
  assert.ok(!/[A-Za-z]:[\\/]/.test(all), "no absolute Windows path may appear in timeout output: " + all);
  assert.match(output.error ?? "", /工具经验库写入失败/);
});

// ---------------------------------------------------------------------------
// S2: appendJsonl repairs a torn tail before appending
// ---------------------------------------------------------------------------

test("R118 S2: appendJsonl isolates a new record from a non-newline-terminated partial tail", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r118-jsonl-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "deployments.jsonl");
  const first = JSON.stringify({ version: "1.0.0", targets: ["claude"] });
  const torn = '{"version":"1.1.0","tar';
  fs.writeFileSync(file, first + "\n" + torn, "utf8");
  appendJsonl(file, { version: "1.2.0", targets: ["claude"] });
  const raw = fs.readFileSync(file, "utf8");
  assert.equal(raw, first + "\n" + torn + "\n" + JSON.stringify({ version: "1.2.0", targets: ["claude"] }) + "\n");
  assert.deepEqual(readJsonl<{ version: string }>(file).map((row) => row.version), ["1.0.0", "1.2.0"]);
  appendJsonl(file, { version: "1.3.0", targets: [] });
  assert.deepEqual(readJsonl<{ version: string }>(file).map((row) => row.version), ["1.0.0", "1.2.0", "1.3.0"]);
});

// ---------------------------------------------------------------------------
// S4: active pending recovery IDs protect old snapshots; missing metadata is isolated
// ---------------------------------------------------------------------------

test("R118 S4: prunePackRecoveries keeps all pending-referenced refs and skips an entry with missing DATA", (t) => {
  isolateGit(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r118-prune-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "pack");
  fs.mkdirSync(repo, { recursive: true });
  runGit(["init", "--quiet", "-b", "main"], { cwd: repo });
  runGit(["config", "user.name", "R118 Fixture"], { cwd: repo });
  runGit(["config", "user.email", "r118@example.invalid"], { cwd: repo });
  fs.writeFileSync(path.join(repo, "README.md"), "R118 recovery fixture\n");
  runGit(["add", "--", "README.md"], { cwd: repo });
  runGit(["commit", "-qm", "seed"], { cwd: repo });
  const commit = runGit(["rev-parse", "HEAD"], { cwd: repo });
  const paths = resolvePaths({ homeDir: path.join(root, "home"), evolverHome: path.join(root, "data") });
  fs.mkdirSync(paths.privateDir, { recursive: true });
  const now = Date.now();
  const old = now - 31 * 86400_000;
  const ids = {
    missingData: `${old}-missing-data-aaaaaaaaaaaa`,
    pull: `${old + 1000}-pull-pending-bbbbbbbbbbbb`,
    connection: `${old + 2000}-connection-pending-cccccccccccc`,
    rollback: `${old + 3000}-rollback-pending-dddddddddddd`,
    expired: `${old + 4000}-expired-old-eeeeeeeeeeee`,
  };
  for (const [name, id] of Object.entries(ids)) {
    runGit(["update-ref", `refs/agent-evolver/recovery/${id}`, commit], { cwd: repo });
    if (name !== "missingData") runGit(["update-ref", `refs/agent-evolver/recovery-data/${id}`, commit], { cwd: repo });
  }
  fs.writeFileSync(path.join(paths.privateDir, "pending-rule-conflicts.json"), JSON.stringify({
    pull: { local: "l", incoming: "i", base: null, recoveryId: ids.pull, attemptedAt: new Date().toISOString() },
    connection: { source: "fixture", branch: "main", policy: "fixture", binding: "fixture", incoming: "i",
      recoveryId: ids.connection, attemptedAt: new Date().toISOString() },
    rollback: { tag: "v1.0.0", target: commit, repo, branch: "main", recoveryId: ids.rollback,
      attemptedAt: new Date().toISOString(), reason: "no-accepted-decision" },
  }), "utf8");

  assert.doesNotThrow(() => prunePackRecoveries(repo, now, paths), "a missing DATA ref must not abort the prune batch");
  const remaining = runGit(["for-each-ref", "--format=%(refname)", "refs/agent-evolver/"], { cwd: repo });
  for (const [, id] of Object.entries(ids)) {
    if (id === ids.expired) {
      assert.ok(!remaining.includes(id), "unreferenced expired recovery must be pruned");
    } else {
      assert.ok(remaining.includes(`recovery/${id}`), `ref must be retained: ${id}`);
    }
  }
  for (const id of [ids.pull, ids.connection, ids.rollback]) {
    assert.ok(remaining.includes(`recovery-data/${id}`), `active pending DATA ref must survive: ${id}`);
  }
  assert.ok(!remaining.includes(`recovery-data/${ids.expired}`), "expired DATA ref must be pruned with its snapshot");
});

// ---------------------------------------------------------------------------
// W1: writeFileAtomic preserves an existing POSIX mode when mode is omitted
// ---------------------------------------------------------------------------

test("R118 W1: writeFileAtomic preserves existing POSIX 0600 mode on overwrite", {
  skip: process.platform === "win32",
}, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r118-mode-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "private-state.json");
  fs.writeFileSync(file, "{\"old\":true}\n", { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  writeFileAtomic(file, "{\"new\":true}\n");
  assert.equal(fs.readFileSync(file, "utf8"), "{\"new\":true}\n");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600, "overwrite must not widen private file permissions");
});
