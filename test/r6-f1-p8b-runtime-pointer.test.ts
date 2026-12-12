/**
 * fix-r6-20261211 P8b — the runner smoke script must write NO persistent state
 * (runtime.json bytes unchanged), and recordRuntimeMetadata must not let a
 * non-install copy redirect the installed CLI pointer.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { createDefaultConfig } from "../dist/config.js";
import { resolvePaths } from "../dist/paths.js";
import { recordRuntimeMetadata } from "../dist/utils/run-log.js";
import { writeJsonAtomic } from "../dist/utils/fs.js";

const repo = path.resolve(import.meta.dirname, "..");

function tmpPaths(t: TestContext) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-p8b-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const home = path.join(base, "home");
  const evolverHome = path.join(base, "data");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(evolverHome, { recursive: true });
  const paths = resolvePaths({ homeDir: home, evolverHome });
  fs.mkdirSync(paths.privateDir, { recursive: true });
  return { base, home, evolverHome, paths };
}

test("P8b runner-smoke writes no persistent state: runtime.json bytes unchanged", (t) => {
  const { home, evolverHome, paths } = tmpPaths(t);
  // A mock runner so the smoke invokes no real CLI / model.
  const mockResponse = path.join(evolverHome, "mock-response.txt");
  fs.writeFileSync(mockResponse, "OK");
  const config = createDefaultConfig(paths, { detectRunner: false });
  config.runner.primary = { adapter: "mock", model: "default", timeoutSeconds: 5, mockResponsePath: mockResponse };
  writeJsonAtomic(paths.configFile, config);
  // Sentinel runtime.json that must survive the smoke run byte-for-byte.
  const sentinel = JSON.stringify({ schemaVersion: 1, cliEntryPath: "/installed/core/dist/cli.js", nodeExecPath: "/usr/bin/node", agyExecPath: "/installed/bin/agy", platform: "linux", packageVersion: "9.9.9", updatedAt: "2026-01-01T00:00:00.000Z" }, null, 2) + "\n";
  fs.writeFileSync(paths.runtimeFile, sentinel);
  const before = fs.readFileSync(paths.runtimeFile);

  const result = spawnSync(process.execPath, [path.join(repo, "scripts", "runner-smoke.mjs")], {
    encoding: "utf8",
    env: { ...process.env, AGENT_EVOLVER_HOME: evolverHome, AGENT_EVOLVER_TEST_HOME: home },
    timeout: 60000,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.status, "ok");
  assert.equal(parsed.runner, "mock");
  // runtime.json must be byte-identical (smoke writes nothing).
  assert.deepEqual(fs.readFileSync(paths.runtimeFile), before);
  assert.equal(fs.readFileSync(paths.runtimeFile, "utf8"), sentinel);
});

test("P8b/P8c recordRuntimeMetadata keeps the registered install record byte-identical against a dev copy", (t) => {
  const { base, evolverHome, paths } = tmpPaths(t);
  // P8c: the guard is the INSTALL REGISTRATION (install-meta.json), not merely
  // a recorded path that happens to exist. Register the managed core first.
  const core = path.join(evolverHome, "core");
  const installCli = path.join(core, "dist", "cli.js");
  fs.mkdirSync(path.dirname(installCli), { recursive: true });
  fs.writeFileSync(installCli, "// installed\n");
  fs.writeFileSync(path.join(core, "install-meta.json"), JSON.stringify({
    schemaVersion: 1, coreDir: core, cliEntryPath: installCli, managedShims: [], installId: "p8b-fixture",
  }));
  recordRuntimeMetadata(paths, { cliEntryPath: installCli, packageVersion: "1.0.0" });
  const before = fs.readFileSync(paths.runtimeFile);
  // A dev/temp copy at a different path must NOT touch the record at all.
  const devCli = path.join(base, "dev-repo", "dist", "cli.js");
  fs.mkdirSync(path.dirname(devCli), { recursive: true });
  fs.writeFileSync(devCli, "// dev copy\n");
  const meta = recordRuntimeMetadata(paths, { cliEntryPath: devCli, packageVersion: "0.0.0-dev" });
  assert.equal(meta.cliEntryPath, installCli, "install pointer preserved");
  assert.deepEqual(fs.readFileSync(paths.runtimeFile), before, "whole record byte-identical (no half-update)");
});

test("P8b recordRuntimeMetadata writes the running path when no valid install pointer exists", (t) => {
  const { base, paths } = tmpPaths(t);
  const devCli = path.join(base, "dev-repo", "dist", "cli.js");
  fs.mkdirSync(path.dirname(devCli), { recursive: true });
  fs.writeFileSync(devCli, "// dev copy\n");
  // No prior runtime.json: the running path is recorded.
  const meta = recordRuntimeMetadata(paths, { cliEntryPath: devCli, packageVersion: "0.0.0" });
  assert.equal(meta.cliEntryPath, devCli);
  // A recorded pointer whose file no longer exists is stale: allow update.
  const newCli = path.join(base, "new", "cli.js");
  fs.mkdirSync(path.dirname(newCli), { recursive: true });
  fs.writeFileSync(newCli, "// new\n");
  writeJsonAtomic(paths.runtimeFile, { schemaVersion: 1, cliEntryPath: path.join(base, "gone", "cli.js"), nodeExecPath: "/n", platform: process.platform, packageVersion: "1", updatedAt: "2026-01-01T00:00:00.000Z" });
  const updated = recordRuntimeMetadata(paths, { cliEntryPath: newCli, packageVersion: "2" });
  assert.equal(updated.cliEntryPath, newCli, "stale pointer (missing file) may be replaced");
});
