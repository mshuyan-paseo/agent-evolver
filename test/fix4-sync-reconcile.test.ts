/**
 * Fix-4 reconcile regressions: SY-05 (oversized merge inputs + output
 * integrity), SY-06 (knownGood budget), SY-10 (lost push confirmation).
 *
 * Safety: every fixture is a synthetic Git repo under os.tmpdir(); identities
 * come from per-command overrides; no real user directory is read; the push
 * failure simulations use local hooks on the synthetic repos only.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createDefaultConfig } from "../dist/config.js";
import { lintPack } from "../dist/pack/lint.js";
import { prependChangelogEntry, readManifest, writeManifest } from "../dist/pack/manifest.js";
import { resolvePaths } from "../dist/paths.js";
import { reconcilePack, reconcilePackLocked, withPackReconcileLock } from "../dist/sync/reconcile.js";
import { subscribePack } from "../dist/sync/syncer.js";
import { gitCommitAll, gitHeadHash, gitInit, gitPush, gitTag, gitTagExists, runGit } from "../dist/utils/git.js";

const skill = "skills/methodology-verification/SKILL.md";
const noModel = () => assert.fail("this reconciliation must not call a merge runner");
const options = { reason: "test", push: false };

function put(repo: string, file: string, text: string) {
  const dest = path.join(repo, file);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, text);
}
const get = (repo: string, file: string) => fs.readFileSync(path.join(repo, file), "utf8");
const append = (repo: string, file: string, text: string) => put(repo, file, get(repo, file) + text);
const head = (repo: string) => gitHeadHash(repo);
const blob = (cwd: string, object: string) => execFileSync("git", ["cat-file", "blob", object], { cwd, windowsHide: true });
const savedRef = (warnings: string[] = []) => {
  const ref = warnings.join("\n").match(/refs\/agent-evolver\/recovery\/[^\s，。]+/)?.[0];
  assert.ok(ref, warnings.join("\n"));
  return ref;
};

function isolateGit(t: TestContext, root: string) {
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
}

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-reconcile-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  isolateGit(t, root);
  const upstream = path.join(root, "upstream");
  const remote = path.join(root, "remote.git");
  fs.cpSync(path.resolve("assets/starter-pack"), upstream, { recursive: true });
  put(upstream, "conflict.txt", "base line\n");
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
  function publish(repo: string, version: string, note: string) {
    writeManifest(repo, { ...readManifest(repo), packVersion: version, changelogSummary: note });
    prependChangelogEntry(path.join(repo, "CHANGELOG.md"), version, "2026-12-02", [note]);
    gitCommitAll(repo, note);
    gitTag(repo, "v" + version, note);
    if (repo === upstream) gitPush(upstream, "main", "v" + version, remote);
  }
  return { local, remote, upstream, paths, config, root, publish };
}

/** Both sides replace the whole base line with >64KB of divergent text. */
function bigConflict(f: ReturnType<typeof fixture>) {
  const big = "x".repeat(70_000);
  const localText = "local start\n" + big + "\nlocal tail\n";
  const remoteText = "remote start\n" + big + "\nremote tail\n";
  put(f.local, "conflict.txt", localText);
  put(f.upstream, "conflict.txt", remoteText);
  f.publish(f.local, "1.1.0", "Local big release");
  f.publish(f.upstream, "1.2.0", "Remote big release");
  return { localText, remoteText };
}

test("SY-05: oversized conflict input skips the AI merge and falls back deterministically with full bytes", async (t) => {
  const f = fixture(t);
  const { localText, remoteText } = bigConflict(f);
  const merged = await reconcilePack(f.config, f.paths, { ...options, mockHandler: noModel });
  assert.equal(merged.status, "merged", JSON.stringify(merged));
  assert.deepEqual(merged.aiMergedFiles, []);
  assert.match(merged.warnings.join("\n"), /归并输入超过 64KB/);
  assert.match(merged.warnings.join("\n"), /确定性兜底/);
  // The remote version is adopted WHOLE — no silent tail loss.
  assert.equal(get(f.local, "conflict.txt"), remoteText);
  assert.ok(get(f.local, "conflict.txt").endsWith("remote tail\n"));
  // The superseded local bytes stay recoverable in the snapshot.
  const ref = savedRef(merged.warnings);
  assert.deepEqual(blob(f.local, ref + ":conflict.txt"), Buffer.from(localText));
  assert.equal(lintPack(f.local).ok, true);
});

test("SY-05: strict pull fails closed on oversized inputs and records the pending conflict", async (t) => {
  const f = fixture(t);
  const { localText } = bigConflict(f);
  const before = head(f.local);
  const failed = await reconcilePack(f.config, f.paths, { ...options, strictPull: true, mockHandler: noModel });
  assert.equal(failed.status, "failed", JSON.stringify(failed));
  assert.equal(failed.reason, "ai-conflict-pending");
  assert.match(failed.warnings.join("\n"), /64KB/);
  assert.equal(head(f.local), before);
  assert.equal(get(f.local, "conflict.txt"), localText);
  const pending = JSON.parse(fs.readFileSync(path.join(f.paths.privateDir, "pending-rule-conflicts.json"), "utf8")) as
    { pull?: { recoveryId?: string } };
  assert.ok(pending.pull?.recoveryId, "the pending conflict must reference a recovery snapshot");
});

test("SY-05: truncated or oversized merge output is rejected and retried with feedback", async (t) => {
  const f = fixture(t);
  const remoteText = "A".repeat(300) + "\n";
  const localText = "B".repeat(300) + "\n";
  put(f.local, "conflict.txt", localText);
  put(f.upstream, "conflict.txt", remoteText);
  f.publish(f.local, "1.1.0", "Local");
  f.publish(f.upstream, "1.2.0", "Remote");
  const prompts: string[] = [];
  const merged = await reconcilePack(f.config, f.paths, { ...options, mockHandler(prompt) {
    prompts.push(prompt);
    if (prompts.length === 1) return JSON.stringify({ files: { "conflict.txt": remoteText.slice(0, 50) } });
    if (prompts.length === 2) return JSON.stringify({ files: { "conflict.txt": "C".repeat(300_000) } });
    return JSON.stringify({ files: { "conflict.txt": "merged line\n" } });
  } });
  assert.equal(merged.status, "merged", JSON.stringify(merged));
  assert.equal(prompts.length, 3);
  assert.match(prompts[1]!, /Previous attempt failed: .*truncated/i);
  assert.match(prompts[2]!, /Previous attempt failed: .*size limit/i);
  assert.equal(get(f.local, "conflict.txt"), "merged line\n");
  assert.deepEqual(merged.aiMergedFiles, ["conflict.txt"]);
});

test("SY-06: knownGood history verification fails closed once the commit budget is exhausted", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-budget-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  isolateGit(t, root);
  const local = path.join(root, "local");
  fs.mkdirSync(local);
  // 120 commits whose packs all fail lint: the recovery scan must stop at the
  // 100-commit budget instead of holding the lock through the whole history.
  for (let i = 0; i < 120; i++) {
    fs.writeFileSync(path.join(local, "CORE.md"), "# Test rules\nnote " + i + "\n");
    if (i === 0) gitInit(local, "main");
    gitCommitAll(local, "invalid pack " + i);
  }
  const remote = path.join(root, "remote.git");
  runGit(["init", "--bare", "-b", "main", remote], { cwd: root });
  runGit(["push", remote, "main:main"], { cwd: local });
  // An uncommitted file forces the self-heal path that consults knownGood.
  fs.writeFileSync(path.join(local, "dirty.txt"), "uncommitted\n");
  const paths = resolvePaths({ homeDir: path.join(root, "home"), evolverHome: path.join(root, "data") });
  const config = createDefaultConfig(paths, { detectRunner: false });
  config.pack.localRepo = local;
  config.pack.remoteUrl = remote;
  const before = head(local);
  const failed = await reconcilePack(config, paths, { ...options, mockHandler: noModel });
  assert.equal(failed.status, "failed", JSON.stringify(failed));
  // Under parallel test load either budget may fire first; both are fail-closed.
  assert.match(failed.warnings.join("\n"), /历史规则验证超出(?:提交数预算（100 个提交）|时间预算（30 秒）)/);
  assert.match(failed.warnings.join("\n"), /未完成自愈/);
  assert.equal(head(local), before);
  assert.equal(get(local, "dirty.txt"), "uncommitted\n");
});

test("SY-10: a lost push confirmation with remote live===next reports pushed and avoids a duplicate push", async (t) => {
  const f = fixture(t);
  f.config.publish.autoGitPush = true;
  append(f.local, skill, "\nLocal release.\n");
  f.publish(f.local, "1.1.0", "Local release");
  const marker = path.join(f.root, "hook-calls");
  const shell = (file: string) => "'" + file.replaceAll("\\", "/").replaceAll("'", "'\\''") + "'";
  const hook = path.join(f.local, ".git", "hooks", "pre-push");
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  // Simulate "landed but confirmation lost": the hook performs the exact push
  // itself (--no-verify prevents recursion), then declines the outer push.
  fs.writeFileSync(hook, "#!/bin/sh\n" +
    "echo call >> " + shell(marker) + "\n" +
    "args=\"\"\n" +
    "while read lref lsha rref rsha; do args=\"$args $lsha:$rref\"; done\n" +
    "git -C " + shell(f.local) + " push --no-verify " + shell(f.remote) + " $args || exit 1\n" +
    "exit 1\n", { mode: 0o755 });
  const next = head(f.local)!;
  const outcome = await withPackReconcileLock(f.paths, () =>
    reconcilePackLocked(f.config, f.paths, { ...options, push: true, mockHandler: noModel }));
  assert.equal(outcome.result.status, "ahead", JSON.stringify(outcome.result));
  assert.equal(outcome.result.pushed, true, JSON.stringify(outcome.result));
  assert.equal(outcome.remote?.head, next);
  assert.equal(outcome.remote?.tag, "v1.1.0");
  assert.match(outcome.result.warnings.join("\n"), /推送确认丢失/);
  assert.equal(head(f.remote), next);
  assert.equal(gitTagExists(f.remote, "v1.1.0"), true);
  // The next check sees an up-to-date remote and never re-pushes.
  const again = await reconcilePack(f.config, f.paths, { ...options, push: true, mockHandler: noModel });
  assert.equal(again.status, "up-to-date", JSON.stringify(again));
  assert.equal(again.pushed, false);
  assert.equal(fs.readFileSync(marker, "utf8").trim().split("\n").length, 1);
});

test("SY-10: a genuinely rejected push still reports unconfirmed and retains the local pack", async (t) => {
  const f = fixture(t);
  f.config.publish.autoGitPush = true;
  append(f.local, skill, "\nLocal release.\n");
  f.publish(f.local, "1.1.0", "Local release");
  const hook = path.join(f.remote, "hooks", "pre-receive");
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const failed = await reconcilePack(f.config, f.paths, { ...options, push: true, mockHandler: noModel });
  assert.equal(failed.status, "ahead", JSON.stringify(failed));
  assert.equal(failed.pushed, false);
  assert.match(failed.warnings.join("\n"), /push could not be confirmed/);
  assert.notEqual(head(f.local), head(f.remote));
});
