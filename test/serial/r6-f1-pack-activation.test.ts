/**
 * fix-r6-20261211 F1 phase 4 — P4-1 (R1-B1): every "staging becomes the live
 * pack" entry must refuse out-of-repo CORE.md / manifest.json / skills symlinks
 * and leave the live pack unchanged. Reuses the R1 probe construction: a Git
 * source tracks the critical file as a 120000 symlink to a valid copy outside
 * the pack; process-level GIT_CONFIG_* enables core.symlinks for the app's
 * clone WITHOUT touching global git config. Serial suite so the shared
 * process.env mutation is safe. Plus a structural guard: the only copyDirAtomic
 * in syncer.ts lives inside the single activatePack function.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import ts from "typescript";
import { createDefaultConfig, saveSyncModelConfig } from "../../dist/config.js";
import type { EvolverConfigV2 } from "../../dist/types.js";
import { resolvePaths } from "../../dist/paths.js";
import { applyPullOnlyOverwriteLocked, connectRuleSource, previewPullOnlyRole, subscribePack } from "../../dist/sync/syncer.js";
import { gitCommitAll, gitInit, runGit } from "../../dist/utils/git.js";

const repo = path.resolve(import.meta.dirname, "..", "..");
const git = (args: string[], cwd: string) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

function sandbox(t: TestContext) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r6-activation-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const home = path.join(base, "home");
  const evolverHome = path.join(base, "data");
  fs.mkdirSync(home, { recursive: true });
  const paths = resolvePaths({ homeDir: home, evolverHome });
  return { base, home, evolverHome, paths };
}

/** Enable core.symlinks for the app's git clone via process-level config only. */
function enableSymlinks(t: TestContext) {
  const saved = { ...process.env };
  process.env.GIT_CONFIG_COUNT = "1";
  process.env.GIT_CONFIG_KEY_0 = "core.symlinks";
  process.env.GIT_CONFIG_VALUE_0 = "true";
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  process.env.GIT_CONFIG_GLOBAL = path.join(os.tmpdir(), "evolver-r6-empty-gitconfig");
  fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, "");
  t.after(() => {
    for (const key of ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0", "GIT_CONFIG_NOSYSTEM", "GIT_CONFIG_GLOBAL"]) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
  });
}

/** Build a Git source whose `name` is a symlink to a valid copy outside the pack. */
function symlinkSource(t: TestContext, base: string, name: "CORE.md" | "manifest.json" | "skills"): string {
  const source = path.join(base, "source-" + name.replace(/\W/g, ""));
  fs.cpSync(path.join(repo, "assets", "starter-pack"), source, { recursive: true });
  const outside = path.join(base, "outside-" + name.replace(/\W/g, ""));
  fs.mkdirSync(outside, { recursive: true });
  const entry = path.join(source, name);
  if (name === "skills") {
    fs.cpSync(entry, path.join(outside, "skills"), { recursive: true });
    fs.rmSync(entry, { recursive: true, force: true });
    // A real directory symlink (not a junction) so git tracks it as 120000.
    fs.symlinkSync(path.join(outside, "skills"), entry, "dir");
  } else {
    fs.copyFileSync(entry, path.join(outside, name));
    fs.rmSync(entry);
    fs.symlinkSync(path.join(outside, name), entry, "file");
  }
  git(["init", "-q", "-b", "main"], source);
  git(["config", "core.symlinks", "true"], source);
  git(["-c", "user.name=probe", "-c", "user.email=probe@example.invalid", "add", "-A"], source);
  git(["-c", "user.name=probe", "-c", "user.email=probe@example.invalid", "commit", "-q", "-m", "probe"], source);
  return source;
}

function v2Config(paths: ReturnType<typeof resolvePaths>, localRepo: string, remoteUrl?: string) {
  const config = createDefaultConfig(paths, { detectRunner: false });
  config.schemaVersion = 2;
  config.targets.enabled = ["shared-agents"];
  config.targets.syncHooks = false;
  config.pack.localRepo = localRepo;
  config.pack.credentials = { https: { mode: "system" }, ssh: { mode: "system" } };
  if (remoteUrl) config.pack.remoteUrl = remoteUrl;
  config.syncModel = { evolve: { enabled: true }, pull: { enabled: true, checkOnOpen: false }, push: { enabled: false } };
  return config;
}

function assertNotSymlink(file: string) {
  const lstat = fs.lstatSync(file, { throwIfNoEntry: false });
  assert.ok(!lstat?.isSymbolicLink(), "live pack entry must not be a symlink: " + file);
}

test("P4-1 connectRuleSource (no local pack) refuses an out-of-repo CORE.md symlink", async (t) => {
  const { base, evolverHome, paths } = sandbox(t);
  enableSymlinks(t);
  const source = symlinkSource(t, base, "CORE.md");
  const config = v2Config(paths, path.join(evolverHome, "pack"), source);
  saveSyncModelConfig(paths, config as EvolverConfigV2);
  await assert.rejects(
    connectRuleSource(source, paths, { cliEntryPath: path.join(evolverHome, "core", "dist", "cli.js") }),
    /symbolic link at CORE\.md/i);
  assertNotSymlink(path.join(evolverHome, "pack", "CORE.md"));
});

test("P4-1 bootstrapWithRecovery (v1 archiveOnly subscribe) refuses an out-of-repo CORE.md symlink", (t) => {
  const { base, evolverHome, paths } = sandbox(t);
  enableSymlinks(t);
  const source = symlinkSource(t, base, "CORE.md");
  const config = createDefaultConfig(paths, { detectRunner: false });
  config.schemaVersion = 1;
  config.targets.enabled = ["shared-agents"];
  config.targets.syncHooks = false;
  const liveRepo = path.join(evolverHome, "pack");
  fs.mkdirSync(liveRepo, { recursive: true });
  fs.writeFileSync(path.join(liveRepo, "notes.txt"), "unowned legacy folder\n");
  config.pack.localRepo = liveRepo;
  assert.throws(() => subscribePack(source, config, paths), /symbolic link at CORE\.md/i);
  assertNotSymlink(path.join(liveRepo, "CORE.md"));
});

test("P4-1 applyPullOnlyOverwriteLocked refuses an out-of-repo CORE.md symlink", (t) => {
  const { base, evolverHome, paths } = sandbox(t);
  enableSymlinks(t);
  const source = symlinkSource(t, base, "CORE.md");
  // Local git pack with an uncommitted change so a local generation exists.
  const liveRepo = path.join(evolverHome, "pack");
  fs.cpSync(path.join(repo, "assets", "starter-pack"), liveRepo, { recursive: true });
  gitInit(liveRepo, "main");
  gitCommitAll(liveRepo, "seed");
  fs.writeFileSync(path.join(liveRepo, "local-note.txt"), "local generation\n");
  const previous = v2Config(paths, liveRepo, source);
  const next = { ...previous, syncModel: { evolve: { enabled: false }, pull: { enabled: true, checkOnOpen: false }, push: { enabled: false } } };
  const confirmed = previewPullOnlyRole(previous, next, paths);
  assert.ok(confirmed?.incoming, "preview must observe the remote commit");
  assert.throws(() => applyPullOnlyOverwriteLocked(previous, next, paths, confirmed), /symbolic link at CORE\.md/i);
  assertNotSymlink(path.join(liveRepo, "CORE.md"));
});

for (const name of ["manifest.json", "skills"] as const) {
  test(`P4-1 subscribePack refuses an out-of-repo ${name} symlink`, (t) => {
    const { base, evolverHome, paths } = sandbox(t);
    enableSymlinks(t);
    const source = symlinkSource(t, base, name);
    const config = createDefaultConfig(paths, { detectRunner: false });
    config.schemaVersion = 1;
    config.targets.enabled = ["shared-agents"];
    config.targets.syncHooks = false;
    config.pack.localRepo = path.join(evolverHome, "pack");
    assert.throws(() => subscribePack(source, config, paths), new RegExp("symbolic link at " + name.replace(".", "\\."), "i"));
    assertNotSymlink(path.join(evolverHome, "pack", name));
  });
}

test("P4-1 structural guard: the only copyDirAtomic in syncer.ts is inside activatePack", () => {
  const file = path.join(repo, "src", "sync", "syncer.ts");
  const ast = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const offenders: string[] = [];
  let fnStack: string[] = [];
  const walk = (node: ts.Node): void => {
    const isFn = ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node);
    if (isFn) {
      const name = ts.isFunctionDeclaration(node) && node.name ? node.name.text
        : ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name) ? node.parent.name.text : "<anonymous>";
      fnStack.push(name);
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "copyDirAtomic") {
      if (fnStack.at(-1) !== "activatePack") {
        offenders.push("copyDirAtomic outside activatePack in " + (fnStack.at(-1) ?? "<top>") +
          " at line " + (ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1));
      }
    }
    ts.forEachChild(node, walk);
    if (isFn) fnStack.pop();
  };
  walk(ast);
  assert.deepEqual(offenders, [], "live-pack activation must go through activatePack only");
  // activatePack must validate before it copies.
  const activate = ast.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === "activatePack");
  assert.ok(activate, "activatePack must exist");
  const body = activate!.getText(ast);
  assert.ok(body.indexOf("validatePackPaths(collectStagingPackPaths(staging))") < body.indexOf("copyDirAtomic(staging, dest)"),
    "activatePack must validate paths before copying");
});
