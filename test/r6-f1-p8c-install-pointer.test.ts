/**
 * fix-r6-20261211 P8c — runtime.json install-pointer protection must be decided
 * by the INSTALL REGISTRATION (install-meta.json, the same judgment the plugin
 * core-lifecycle uses), not by "a recorded path still exists":
 *   - dev copy first, install copy second  → pointer is the install copy;
 *   - install copy first, dev copy second  → the WHOLE record stays byte-identical;
 *   - install migration (registration coreDir changes) → the new install updates;
 *   - no registration at all (source-only env) → writes are allowed (boundary);
 *   - a non-install copy never creates a half record when none exists.
 * The P8b runner-smoke byte-unchanged case stays in r6-f1-p8b-runtime-pointer.test.ts.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { resolvePaths } from "../dist/paths.js";
import { recordRuntimeMetadata } from "../dist/utils/run-log.js";
import { writeJsonAtomic } from "../dist/utils/fs.js";

function tmpPaths(t: TestContext) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-p8c-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const home = path.join(base, "home");
  const evolverHome = path.join(base, "data");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(evolverHome, { recursive: true });
  const paths = resolvePaths({ homeDir: home, evolverHome });
  fs.mkdirSync(paths.privateDir, { recursive: true });
  return { base, home, evolverHome, paths };
}

/** Create the managed install registration the plugin core-lifecycle validates. */
function registerInstall(evolverHome: string, coreDir?: string) {
  const core = coreDir ?? path.join(evolverHome, "core");
  const cli = path.join(core, "dist", "cli.js");
  fs.mkdirSync(path.dirname(cli), { recursive: true });
  fs.writeFileSync(cli, "// installed core\n");
  fs.writeFileSync(path.join(core, "install-meta.json"), JSON.stringify({
    schemaVersion: 1,
    coreDir: core,
    cliEntryPath: cli,
    managedShims: [],
    installId: "install-fixture",
  }, null, 2) + "\n");
  return { core, cli };
}

function devCopy(base: string, name = "dev-repo") {
  const cli = path.join(base, name, "dist", "cli.js");
  fs.mkdirSync(path.dirname(cli), { recursive: true });
  fs.writeFileSync(cli, "// dev copy\n");
  return cli;
}

test("P8c dev copy first, install copy second: the pointer ends at the installed copy", (t) => {
  const { base, evolverHome, paths } = tmpPaths(t);
  const install = registerInstall(evolverHome);
  const devCli = devCopy(base);
  // The dev copy runs first: with a registration present it must write NOTHING.
  recordRuntimeMetadata(paths, { cliEntryPath: devCli, packageVersion: "0.0.0-dev" });
  assert.equal(fs.existsSync(paths.runtimeFile), false, "dev copy must not create a record");
  // The installed copy runs second and owns the pointer.
  const meta = recordRuntimeMetadata(paths, { cliEntryPath: install.cli, packageVersion: "1.0.0" });
  assert.equal(meta.cliEntryPath, install.cli);
  assert.equal(JSON.parse(fs.readFileSync(paths.runtimeFile, "utf8")).cliEntryPath, install.cli);
});

test("P8c install copy first, dev copy second: the whole record stays byte-identical", (t) => {
  const { base, evolverHome, paths } = tmpPaths(t);
  const install = registerInstall(evolverHome);
  const devCli = devCopy(base);
  recordRuntimeMetadata(paths, { cliEntryPath: install.cli, packageVersion: "1.0.0" });
  const before = fs.readFileSync(paths.runtimeFile);
  const returned = recordRuntimeMetadata(paths, { cliEntryPath: devCli, packageVersion: "0.0.0-dev" });
  assert.deepEqual(fs.readFileSync(paths.runtimeFile), before, "no half-update: every field stays the install copy's");
  assert.equal(returned.cliEntryPath, install.cli, "the effective record is the persisted install pointer");
});

test("P8c install migration: a changed registered coreDir lets the new install update the pointer", (t) => {
  const { base, evolverHome, paths } = tmpPaths(t);
  // Old install recorded in runtime.json; its file still exists (the P8b rule
  // would freeze the pointer here forever).
  const oldCli = path.join(base, "old-install", "core", "dist", "cli.js");
  fs.mkdirSync(path.dirname(oldCli), { recursive: true });
  fs.writeFileSync(oldCli, "// old install\n");
  writeJsonAtomic(paths.runtimeFile, {
    schemaVersion: 1, cliEntryPath: oldCli, nodeExecPath: "/usr/bin/node",
    platform: process.platform, packageVersion: "1.0.0", updatedAt: "2026-01-01T00:00:00.000Z",
  });
  // The registration now points at the NEW managed core.
  const install = registerInstall(evolverHome);
  const meta = recordRuntimeMetadata(paths, { cliEntryPath: install.cli, packageVersion: "2.0.0" });
  assert.equal(meta.cliEntryPath, install.cli, "the registered install wins over an existing old path");
  assert.equal(JSON.parse(fs.readFileSync(paths.runtimeFile, "utf8")).cliEntryPath, install.cli);
});

test("P8c no install registration (source-only environment): writes are allowed", (t) => {
  const { base, paths } = tmpPaths(t);
  const devCli = devCopy(base);
  const meta = recordRuntimeMetadata(paths, { cliEntryPath: devCli, packageVersion: "0.0.0" });
  assert.equal(meta.cliEntryPath, devCli);
  assert.equal(JSON.parse(fs.readFileSync(paths.runtimeFile, "utf8")).cliEntryPath, devCli);
});

test("P8c a non-install copy never creates a half record when none exists", (t) => {
  const { base, evolverHome, paths } = tmpPaths(t);
  registerInstall(evolverHome);
  const devCli = devCopy(base);
  recordRuntimeMetadata(paths, { cliEntryPath: devCli, packageVersion: "0.0.0-dev" });
  assert.equal(fs.existsSync(paths.runtimeFile), false);
});

test("P8c an invalid registration (wrong schemaVersion) falls back to the no-registration boundary", (t) => {
  const { base, evolverHome, paths } = tmpPaths(t);
  const install = registerInstall(evolverHome);
  fs.writeFileSync(path.join(install.core, "install-meta.json"), JSON.stringify({
    schemaVersion: 2, coreDir: install.core, cliEntryPath: install.cli,
  }));
  const devCli = devCopy(base);
  const meta = recordRuntimeMetadata(paths, { cliEntryPath: devCli, packageVersion: "0.0.0" });
  assert.equal(meta.cliEntryPath, devCli, "no valid registration → source-only behavior");
});
