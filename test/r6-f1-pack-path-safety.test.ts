/**
 * fix-r6-20261211 F1 phase 2 — EV-L5: the legacy (v1) subscribePack staging
 * path must reject the same unsafe pack paths as the v2 reconcile validator,
 * including symbolic links at CORE.md / manifest.json / CHANGELOG* / skills
 * that point outside the pack. Before the fix, staging only ran lint (which
 * reads through symlinks) and copyDirAtomic preserved the link into the live
 * pack, so an out-of-repo CORE.md symlink was activated.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createDefaultConfig } from "../dist/config.js";
import { resolvePaths } from "../dist/paths.js";
import { collectStagingPackPaths, validatePackPaths } from "../dist/sync/pack-paths.js";
import { subscribePack } from "../dist/sync/syncer.js";

const repo = path.resolve(import.meta.dirname, "..");

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r6-pack-path-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const paths = resolvePaths({ homeDir: path.join(root, "home"), evolverHome: path.join(root, "data") });
  const config = createDefaultConfig(paths, { detectRunner: false });
  config.targets.enabled = ["shared-agents"];
  config.targets.syncHooks = false;
  const source = path.join(root, "source");
  fs.cpSync(path.join(repo, "assets", "starter-pack"), source, { recursive: true });
  const outside = path.join(root, "outside");
  fs.mkdirSync(outside);
  return { root, paths, config, source, outside };
}

/** Replace a pack entry with a symlink pointing outside the pack; skip gracefully when unprivileged. */
function linkOutside(t: TestContext, source: string, outside: string, name: string, kind: "file" | "dir"): boolean {
  const target = path.join(outside, name);
  const entry = path.join(source, name);
  if (kind === "dir") fs.cpSync(entry, target, { recursive: true });
  else fs.copyFileSync(entry, target);
  fs.rmSync(entry, { recursive: true, force: true });
  try {
    fs.symlinkSync(target, entry, kind === "dir" ? "junction" : "file");
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EPERM") {
      t.skip("creating symlinks requires privilege on this host");
      return false;
    }
    throw error;
  }
}

test("v1 subscribePack refuses a CORE.md symlink pointing outside the pack", (t) => {
  const f = fixture(t);
  if (!linkOutside(t, f.source, f.outside, "CORE.md", "file")) return;
  assert.throws(() => subscribePack(f.source, f.config, f.paths), /symbolic link at CORE\.md/i);
  assert.equal(fs.existsSync(path.join(f.paths.defaultPackRepo, "CORE.md")), false, "the linked pack must not be activated");
});

test("v1 subscribePack refuses a manifest.json symlink pointing outside the pack", (t) => {
  const f = fixture(t);
  if (!linkOutside(t, f.source, f.outside, "manifest.json", "file")) return;
  assert.throws(() => subscribePack(f.source, f.config, f.paths), /symbolic link at manifest\.json/i);
});

test("v1 subscribePack refuses a skills directory symlink pointing outside the pack", (t) => {
  const f = fixture(t);
  if (!linkOutside(t, f.source, f.outside, "skills", "dir")) return;
  // Baseline lint already rejects escaped skill symlinks; the shared validator
  // must reject the link itself before any content is read.
  assert.throws(() => subscribePack(f.source, f.config, f.paths), /symbolic link at skills|SKILL_SYMLINK_ESCAPE/i);
});

test("v1 subscribePack still activates a clean starter pack", (t) => {
  const f = fixture(t);
  const result = subscribePack(f.source, f.config, f.paths);
  assert.equal(result.skipped, false);
  assert.equal(result.version, "1.0.0");
  assert.ok(fs.lstatSync(path.join(f.paths.defaultPackRepo, "CORE.md")).isFile());
});

test("the shared validator rejects unsafe components, collisions and critical symlinks", () => {
  const file = { mode: "100644" };
  const link = { mode: "120000" };
  const ok = new Map([["CORE.md", file], ["manifest.json", file], ["skills/a/SKILL.md", file], ["CHANGELOG.md", file]]);
  validatePackPaths(ok);
  for (const bad of ["../escape.md", "a/../../escape.md", ".git/config", "a//b.md", "a/./b.md"]) {
    assert.throws(() => validatePackPaths(new Map([[bad, file]])), /Unsafe Git pack path/);
  }
  assert.throws(() => validatePackPaths(new Map([["a", file], ["a/b.md", file]])), /Colliding Git pack paths/);
  for (const critical of ["CORE.md", "manifest.json", "CHANGELOG.md", "CHANGELOG-extra.md", "skills", "skills/a/SKILL.md", "core.md", "SKILLS/x"]) {
    assert.throws(() => validatePackPaths(new Map([[critical, link]])), /symbolic link at/);
  }
  // Non-critical symlinks pass the path validator itself (content reads reject them separately).
  validatePackPaths(new Map([["notes/link.md", link]]));
});

test("the staging walker sees symlinks as links, skips top-level .git and never follows links", (t) => {
  const f = fixture(t);
  fs.mkdirSync(path.join(f.source, ".git"));
  fs.writeFileSync(path.join(f.source, ".git", "HEAD"), "ref: refs/heads/main\n");
  if (!linkOutside(t, f.source, f.outside, "CORE.md", "file")) return;
  const tree = collectStagingPackPaths(f.source);
  assert.equal(tree.get("CORE.md")?.mode, "120000");
  assert.equal(tree.has(".git/HEAD"), false);
  assert.equal(tree.get("manifest.json")?.mode, "100644");
  assert.ok(tree.has("skills/methodology-verification/SKILL.md"));
  assert.throws(() => validatePackPaths(tree), /symbolic link at CORE\.md/);
});
