/**
 * Fix-4 sync state regressions: SY-07 (structured warnings for pending
 * retries), SY-08 (repo-matched publication receipt guards), SY-09 (directory
 * recovery snapshot retention).
 *
 * Safety: every fixture is a synthetic repo/sandbox under os.tmpdir(); no real
 * user directory is read; no OS scheduler or plugin is touched.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createDefaultConfig } from "../dist/config.js";
import { resolvePaths, type EvolverPaths } from "../dist/paths.js";
import { pruneRuleDirectoryRecoveries, ruleDirectoryRecoveryRoot, snapshotRuleDirectory } from "../dist/sync/directory-recovery.js";
import { readAppliedRuleChange } from "../dist/sync/rule-publication.js";
import { applyPullOnlyOverwriteLocked, previewPullOnlyRole, subscribePack, syncWithReconciliation } from "../dist/sync/syncer.js";
import type { EvolverConfig } from "../dist/types.js";
import { gitCommitAll, gitHeadHash, gitInit, gitPush, gitTag, runGit } from "../dist/utils/git.js";

const options = { reason: "test", push: false };
const head = (repo: string) => gitHeadHash(repo);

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

function sandbox(t: TestContext) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-state-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  isolateGit(t, base);
  const paths = resolvePaths({ homeDir: path.join(base, "home"), evolverHome: path.join(base, "data") });
  return { base, paths, evolverHome: path.join(base, "data") };
}

function starterSource(base: string, name: string): string {
  const source = path.join(base, name);
  fs.cpSync(path.resolve("assets/starter-pack"), source, { recursive: true });
  gitInit(source, "main");
  gitCommitAll(source, "seed");
  return source;
}

/** v1 subscribed fixture for the pending-retry warning regressions. */
function syncFixture(t: TestContext) {
  const { base, paths } = sandbox(t);
  const source = starterSource(base, "upstream");
  const remote = path.join(base, "remote.git");
  runGit(["init", "--bare", "-b", "main", remote], { cwd: base });
  gitTag(source, "v1.0.0", "seed");
  gitPush(source, "main", "v1.0.0", remote);
  const config = createDefaultConfig(paths, { detectRunner: false });
  config.targets.enabled = ["shared-agents"];
  config.targets.syncHooks = false;
  config.runner.primary = { adapter: "mock", model: "fixture", timeoutSeconds: 5 };
  subscribePack(remote, config, paths);
  return { root: base, local: config.pack.localRepo, remote, paths, config };
}

const pendingFile = (paths: EvolverPaths) => path.join(paths.privateDir, "pending-rule-conflicts.json");
const receiptFile = (paths: EvolverPaths) => path.join(paths.privateDir, "pending-rule-publication.json");

test("SY-07: a failed pending connection retry surfaces a structured warning and keeps the snapshot record", async (t) => {
  const f = syncFixture(t);
  fs.mkdirSync(f.paths.privateDir, { recursive: true });
  const record = { connection: { source: "https://example.com/repo.git?x=1", branch: "main", policy: "p",
    binding: "b", incoming: "i", recoveryId: "s-00000000-aaaaaa", attemptedAt: new Date().toISOString() } };
  fs.writeFileSync(pendingFile(f.paths), JSON.stringify(record));
  const res = await syncWithReconciliation(f.config, f.paths, { quiet: true }, { ...options, mockHandler: () => assert.fail("no runner expected") });
  assert.ok(res.warnings?.some((warning) => warning.includes("Pending rule connection retry failed")),
    JSON.stringify(res.warnings));
  assert.ok(res.warnings!.some((warning) => warning.includes("Rule repository URL must not embed credentials")));
  // The pending record is retained for the next retry; the existing subscription still syncs.
  assert.deepEqual(JSON.parse(fs.readFileSync(pendingFile(f.paths), "utf8")), record);
  assert.equal(typeof res.skipped, "boolean");
});

test("SY-07: a failed pending rollback retry surfaces a structured warning and keeps the current version", async (t) => {
  const f = syncFixture(t);
  f.config.syncModel = { evolve: { enabled: true }, pull: { enabled: false, checkOnOpen: false }, push: { enabled: false } };
  fs.mkdirSync(f.paths.privateDir, { recursive: true });
  const record = { rollback: { tag: "v9.9.9", target: "0".repeat(40), repo: f.local, branch: "main",
    recoveryId: "s-00000000-aaaaaa", attemptedAt: new Date().toISOString() } };
  fs.writeFileSync(pendingFile(f.paths), JSON.stringify(record));
  const res = await syncWithReconciliation(f.config, f.paths, { quiet: true }, { ...options, mockHandler: () => assert.fail("no runner expected") });
  assert.equal(res.reason, "pull-disabled");
  assert.ok(res.warnings?.some((warning) => warning.includes("Pending rule rollback retry failed")),
    JSON.stringify(res.warnings));
  assert.deepEqual(JSON.parse(fs.readFileSync(pendingFile(f.paths), "utf8")), record);
  assert.equal(head(f.local), head(f.remote), "the existing version must be retained");
});

function v2Config(paths: EvolverPaths, localRepo: string, remoteUrl: string): EvolverConfig {
  const config = createDefaultConfig(paths, { detectRunner: false });
  config.schemaVersion = 2;
  config.targets.enabled = ["shared-agents"];
  config.targets.syncHooks = false;
  config.pack.localRepo = localRepo;
  config.pack.remoteUrl = remoteUrl;
  config.pack.credentials = { https: { mode: "system" }, ssh: { mode: "system" } };
  config.syncModel = { evolve: { enabled: true }, pull: { enabled: true, checkOnOpen: false }, push: { enabled: false } };
  return config;
}

function pullOnlyFixture(t: TestContext) {
  const { base, paths, evolverHome } = sandbox(t);
  const source = starterSource(base, "source");
  const liveRepo = path.join(evolverHome, "pack");
  fs.cpSync(path.resolve("assets/starter-pack"), liveRepo, { recursive: true });
  gitInit(liveRepo, "main");
  gitCommitAll(liveRepo, "seed");
  // An uncommitted local edit is the local-generation evidence for the preview.
  fs.writeFileSync(path.join(liveRepo, "local-note.txt"), "local generation\n");
  const previous = v2Config(paths, liveRepo, source);
  const next = { ...previous, syncModel: { evolve: { enabled: false }, pull: { enabled: true, checkOnOpen: false }, push: { enabled: false } } };
  return { base, paths, liveRepo, previous, next };
}

test("SY-08: pull-only overwrite never clears or archives another repository's publication receipt", (t) => {
  const f = pullOnlyFixture(t);
  const otherRepo = starterSource(f.base, "other-pack");
  const receipt = { repo: otherRepo, head: head(otherRepo)!, kind: "generation" as const, appliedAt: new Date().toISOString() };
  fs.mkdirSync(f.paths.privateDir, { recursive: true });
  fs.writeFileSync(receiptFile(f.paths), JSON.stringify(receipt));
  // The receipt participates in the preview binding, so write it BEFORE previewing.
  const confirmed = previewPullOnlyRole(f.previous, f.next, f.paths);
  assert.ok(confirmed?.incoming, "preview must observe the remote commit");
  const id = applyPullOnlyOverwriteLocked(f.previous, f.next, f.paths, confirmed);
  // The other repo's receipt survives untouched...
  assert.deepEqual(readAppliedRuleChange(f.paths), receipt);
  // ...and is not mis-archived into this repo's recovery snapshot.
  assert.ok(!fs.existsSync(path.join(ruleDirectoryRecoveryRoot(f.paths), id, "publication.json")));
  assert.equal(head(f.liveRepo), confirmed.incoming, "the overwrite itself still happened");
});

test("SY-08: pull-only overwrite still backs up and clears a receipt owned by the overwritten repository", (t) => {
  const f = pullOnlyFixture(t);
  const receipt = { repo: f.liveRepo, head: head(f.liveRepo)!, kind: "generation" as const, appliedAt: new Date().toISOString() };
  fs.mkdirSync(f.paths.privateDir, { recursive: true });
  fs.writeFileSync(receiptFile(f.paths), JSON.stringify(receipt));
  const confirmed = previewPullOnlyRole(f.previous, f.next, f.paths);
  assert.ok(confirmed?.incoming, "preview must observe the remote commit");
  const id = applyPullOnlyOverwriteLocked(f.previous, f.next, f.paths, confirmed);
  assert.equal(readAppliedRuleChange(f.paths), null);
  const backed = JSON.parse(fs.readFileSync(path.join(ruleDirectoryRecoveryRoot(f.paths), id, "publication.json"), "utf8")) as unknown;
  assert.deepEqual(backed, receipt);
});

test("SY-09: prune removes only expired owned snapshots, keeping pending references and unknown entries", (t) => {
  const { paths } = sandbox(t);
  const root = ruleDirectoryRecoveryRoot(paths);
  fs.mkdirSync(root, { recursive: true });
  const now = Date.now();
  const old = now - 31 * 86400_000;
  const mk = (name: string, reason: string, id = name) => {
    fs.mkdirSync(path.join(root, name, "pack"), { recursive: true });
    fs.writeFileSync(path.join(root, name, "snapshot.json"), JSON.stringify({ id, reason }));
  };
  const compactOld = "s-" + old.toString(36).padStart(8, "0") + "-aaaaaa";
  const compactFresh = "s-" + now.toString(36).padStart(8, "0") + "-bbbbbb";
  const legacyOld = old + "-connection-de5d3a15-6840-4359-8b8d-090a13a151da";
  const nonGitOld = old + "-non-git-pack-0123456789ab";
  const pendingId = "s-" + old.toString(36).padStart(8, "0") + "-cccccc";
  const mismatchId = "s-" + old.toString(36).padStart(8, "0") + "-dddddd";
  mk(compactOld, "rule-source-connection");
  mk(compactFresh, "rule-source-connection");
  mk(legacyOld, "rule-source-connection");
  mk(nonGitOld, "non-git-pack");
  mk(pendingId, "rule-source-connection");
  mk(mismatchId, "rule-source-connection", "wrong-id");
  fs.mkdirSync(path.join(root, "user-notes"));
  fs.writeFileSync(path.join(root, "user-notes", "keep.txt"), "user data\n");
  // A symlinked entry must never be followed or deleted.
  const linkName = "s-" + old.toString(36).padStart(8, "0") + "-eeeeee";
  try { fs.symlinkSync(path.join(root, compactFresh), path.join(root, linkName), "dir"); } catch { /* symlink privilege unavailable */ }
  fs.writeFileSync(pendingFile(paths), JSON.stringify({
    pull: { local: "l", incoming: "i", base: null, recoveryId: pendingId, attemptedAt: new Date().toISOString() },
  }));
  const removed = pruneRuleDirectoryRecoveries(paths, now);
  assert.deepEqual(removed.sort(), [compactOld, legacyOld, nonGitOld].sort());
  for (const kept of [compactFresh, pendingId, mismatchId, "user-notes", linkName]) {
    assert.ok(fs.existsSync(path.join(root, kept)), kept);
  }
  assert.deepEqual(pruneRuleDirectoryRecoveries(paths, now), [], "a second pass is a no-op");
});

test("SY-09: snapshotRuleDirectory prunes expired snapshots on creation", (t) => {
  const { base, paths } = sandbox(t);
  const repo = starterSource(base, "repo");
  const root = ruleDirectoryRecoveryRoot(paths);
  fs.mkdirSync(root, { recursive: true });
  const old = Date.now() - 31 * 86400_000;
  const oldId = "s-" + old.toString(36).padStart(8, "0") + "-aaaaaa";
  fs.mkdirSync(path.join(root, oldId, "pack"), { recursive: true });
  fs.writeFileSync(path.join(root, oldId, "snapshot.json"), JSON.stringify({ id: oldId, reason: "rule-source-connection" }));
  const warnings: string[] = [];
  const id = snapshotRuleDirectory(repo, paths, undefined, warnings);
  assert.deepEqual(warnings, []);
  assert.ok(!fs.existsSync(path.join(root, oldId)), "the expired snapshot must be pruned");
  assert.ok(fs.existsSync(path.join(root, id, "pack", "CORE.md")));
});

test("SY-09: non-git bootstrap prunes expired recovery backups and reports the new backup", (t) => {
  const { base, paths } = sandbox(t);
  const source = starterSource(base, "source");
  const oldPack = path.join(base, "old-pack");
  fs.mkdirSync(oldPack, { recursive: true });
  fs.writeFileSync(path.join(oldPack, "unmanaged-note.txt"), "Existing unmanaged data\r\n");
  const root = ruleDirectoryRecoveryRoot(paths);
  fs.mkdirSync(root, { recursive: true });
  const old = Date.now() - 31 * 86400_000;
  const oldBackup = old + "-non-git-pack-0123456789ab";
  fs.mkdirSync(path.join(root, oldBackup, "pack"), { recursive: true });
  fs.writeFileSync(path.join(root, oldBackup, "snapshot.json"), JSON.stringify({ id: oldBackup, source: oldPack, reason: "non-git-pack" }));
  const config = createDefaultConfig(paths, { detectRunner: false });
  config.targets.enabled = ["shared-agents"];
  config.targets.syncHooks = false;
  config.pack.localRepo = oldPack;
  const res = subscribePack(source, config, paths);
  assert.equal(res.skipped, false);
  assert.ok(res.warnings?.some((warning) => warning.includes("已自动初始化 Git 规则包")), JSON.stringify(res.warnings));
  assert.ok(!fs.existsSync(path.join(root, oldBackup)), "the expired bootstrap backup must be pruned");
  const backup = res.warnings!.find((warning) => warning.includes("备份至 "))!.split("备份至 ")[1]!;
  assert.deepEqual(fs.readFileSync(path.join(backup, "pack", "unmanaged-note.txt")), Buffer.from("Existing unmanaged data\r\n"));
});
