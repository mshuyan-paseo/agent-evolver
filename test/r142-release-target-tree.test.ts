/**
 * R142 (242-A4 深审 AE-242A4-02) 根发布脚本目标树回归。
 * release.mjs 必须先物化即将发布的目标树（版本/锁/清单/version.ts/CHANGELOG 全部应用），
 * 再在隔离工作树内运行全部门禁；负向夹具只在目标版本下变红，旧实现因检查 base 树而漏放。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/release.mjs", import.meta.url));
const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";

function fixture(t: TestContext) {
  const temp = realpathSync(tmpdir());
  const cwd = realpathSync(mkdtempSync(join(temp, "evolver-r142-release-")));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(cwd, ".git", "empty-global") };
  const git = (...args: string[]) => {
    const p = spawnSync("git", args, { cwd, env, encoding: "utf8", windowsHide: true });
    assert.equal(p.status, 0, p.stderr || p.error?.message);
    return p.stdout.trim();
  };
  const write = (file: string, value: unknown) => {
    const target = join(cwd, file);
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, typeof value === "string" ? value : json(value));
  };
  const read = (file: string) => JSON.parse(readFileSync(join(cwd, file), "utf8")) as Record<string, any>;
  git("init", "-q", "-b", "dev");
  git("config", "user.name", "Release Target Test");
  git("config", "user.email", "release-target-test@example.invalid");
  git("config", "core.autocrlf", "false");
  write("package.json", { name: "agent-evolver", version: "0.10.5" });
  write("paseo-plugin/package.json", { name: "paseo-plugin-agent-evolver", version: "0.10.5" });
  write("package-lock.json", {
    name: "agent-evolver", version: "0.10.5", lockfileVersion: 3,
    packages: { "": { name: "agent-evolver", version: "0.10.5" } },
  });
  write("paseo-plugin/package-lock.json", {
    name: "paseo-plugin-agent-evolver", version: "0.10.5", lockfileVersion: 3,
    packages: { "": { name: "paseo-plugin-agent-evolver", version: "0.10.5" } },
  });
  write("paseo-plugin/paseo-plugin.json", {
    id: "agent-evolver", name: "Agent 自我进化", description: "v0.10.5 · 在 Paseo 管理自我进化。",
  });
  write("paseo-plugin/shared/version.ts", 'export const pluginVersion = "0.10.5";\n');
  write("CHANGELOG.md", "# Changelog\n\n## Unreleased\n\n- dev changes\n\n## v0.10.5\n\n- baseline\n");
  let before = "";
  const commit = (message: string) => {
    git("add", ".");
    git("commit", "-qm", message);
    before = git("rev-parse", "HEAD");
  };
  commit("Initial fixture");
  const run = (argument: string, extraArgs: string[] = []) =>
    spawnSync(process.execPath, [script, ...extraArgs, argument], { cwd, env, encoding: "utf8", windowsHide: true });
  const unchanged = () => {
    assert.equal(git("rev-parse", "HEAD"), before, "HEAD must not move on an aborted release");
    assert.equal(git("tag", "--list"), "", "no tag may be created on an aborted release");
    assert.equal(git("status", "--porcelain"), "", "the caller worktree must stay clean");
    assert.equal(read("package.json").version, "0.10.5", "the caller worktree version must stay untouched");
  };
  return { cwd, git, write, read, commit, before, run, unchanged };
}

test("R142 AE-242A4-02: release aborts when a version-sensitive target-tree test fails only at the new version", (t) => {
  const f = fixture(t);
  const pkg = f.read("package.json");
  // Passes on the base tree (0.10.5) but fails on the materialized target tree (0.10.6).
  pkg.scripts = {
    test: "node -e \"const p=require('./package.json'); if(p.version==='0.10.6'){console.error('target-only-version-red');process.exit(1)}\"",
  };
  f.write("package.json", pkg);
  f.commit("Version-sensitive target-tree red fixture");
  const result = f.run("patch");
  assert.notEqual(result.status, 0, "release must fail when the materialized target tree fails its own gates: " + result.stdout + result.stderr);
  assert.match(result.stderr, /Root test failed/);
  assert.match(result.stderr, /target-only-version-red/);
  f.unchanged();
});

test("R142 AE-242A4-02: release aborts when the materialized target tree emits check-ae-consistency warnings", (t) => {
  const f = fixture(t);
  f.write("paseo-plugin/scripts/check-ae-consistency.mjs", [
    "import { readFileSync } from 'node:fs';",
    "const pkg = JSON.parse(readFileSync('package.json', 'utf8'));",
    "const warnings = pkg.version === '0.10.6' ? ['版本漂移告警：target version 0.10.6 still cited by an active requirement'] : [];",
    "console.log(JSON.stringify({ status: 'PASS', version: pkg.version, errors: [], warnings, driftWarnings: warnings }));",
    "",
  ].join("\n"));
  f.commit("Target-tree consistency warning fixture");
  const result = f.run("patch");
  assert.notEqual(result.status, 0, "release must fail when the target tree reports consistency warnings: " + result.stdout + result.stderr);
  assert.match(result.stderr, /check-ae-consistency failed|版本漂移告警/);
  assert.match(result.stderr, /0\.10\.6/);
  f.unchanged();
});

test("R142 AE-242A4-02: release passes the consistency gate only when the materialized target tree is warning-free", (t) => {
  const f = fixture(t);
  f.write("paseo-plugin/scripts/check-ae-consistency.mjs", [
    "import { readFileSync } from 'node:fs';",
    "const pkg = JSON.parse(readFileSync('package.json', 'utf8'));",
    "const warnings = pkg.version === '0.10.6' ? [] : ['版本漂移告警：consistency gate did not read the target tree'];",
    "console.log(JSON.stringify({ status: 'PASS', version: pkg.version, errors: [], warnings, driftWarnings: warnings }));",
    "",
  ].join("\n"));
  f.commit("Target-tree consistency clean fixture");
  const result = f.run("patch");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(f.read("package.json").version, "0.10.6");
  assert.equal(f.git("tag", "--list"), "v0.10.6");
  assert.equal(f.git("rev-parse", "v0.10.6^{}"), f.git("rev-parse", "HEAD"));
});

test("R142 AE-242A4-02: --dry-run validates the exact target tree without moving refs and aborts on target-tree test failure", (t) => {
  const f = fixture(t);
  const pkg = f.read("package.json");
  // Only the target version (0.10.6) passes, proving --dry-run really checks the materialized target bytes.
  pkg.scripts = {
    test: "node -e \"const p=require('./package.json'); if(p.version!=='0.10.6'){console.error('wrong-tree-version:'+p.version);process.exit(1)}\"",
  };
  f.write("package.json", pkg);
  f.commit("Target-version-only passing fixture");
  const dry = f.run("patch", ["--dry-run"]);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /dry-run|validated target tree/i);
  f.unchanged();
  assert.equal(f.git("tag", "--list"), "");

  const bad = fixture(t);
  const badPkg = bad.read("package.json");
  badPkg.scripts = {
    test: "node -e \"const p=require('./package.json'); if(p.version==='0.10.6'){console.error('dry-run-target-red');process.exit(1)}\"",
  };
  bad.write("package.json", badPkg);
  bad.commit("Target-tree dry-run red fixture");
  const failed = bad.run("patch", ["--dry-run"]);
  assert.notEqual(failed.status, 0, "dry-run must also fail on a red target tree: " + failed.stdout + failed.stderr);
  assert.match(failed.stderr, /Root test failed/);
  assert.match(failed.stderr, /dry-run-target-red/);
  bad.unchanged();
});
