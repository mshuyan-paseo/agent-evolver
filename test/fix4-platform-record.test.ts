import assert from "node:assert/strict";
import { execFileSync, spawnSync, type ExecFileSyncOptionsWithStringEncoding } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { enableProject } from "../dist/commands/project.js";
import { recordMistake } from "../dist/commands/record-mistake.js";
import { findRegisteredProject, resolveCanonicalProjectRoot } from "../dist/commands/project.js";
import { createDefaultConfig } from "../dist/config.js";
import {
  readProjectManifest, saveProjectSnapshot, stageCurrentProjectPack, writeProjectManifest,
} from "../dist/pack/project-pack.js";
import { computeProjectId, resolvePaths, resolveProjectPrivatePaths, resolveProjectRepoPaths } from "../dist/paths.js";
import type { EvolverConfig } from "../dist/types.js";
import { quoteHookCommandArg } from "../dist/utils/platform.js";
import { ensureDir } from "../dist/utils/fs.js";

// fix4 CO-F20 / CO-F21 / CO-F22 regressions and verification.

test("quoteHookCommandArg escapes embedded quotes MSVCRT-style on Windows and rejects untransportable values", () => {
  // Existing contract: single quotes pass through inside double quotes.
  assert.equal(quoteHookCommandArg("a b'c", "win32"), '"a b\'c"');
  // Embedded double quotes are escaped for CommandLineToArgvW.
  assert.equal(quoteHookCommandArg('a"b', "win32"), '"a\\"b"');
  // Backslashes before a quote double; trailing backslashes double before the closing quote.
  assert.equal(quoteHookCommandArg('a\\b', "win32"), '"a\\b"');
  assert.equal(quoteHookCommandArg('a\\', "win32"), '"a\\\\"');
  assert.equal(quoteHookCommandArg('a\\"b', "win32"), '"a\\\\\\"b"');
  // %VAR% cannot be safely transported through cmd.exe: fail closed.
  assert.throws(() => quoteHookCommandArg("C:\\tools%PATH%\\node.exe", "win32"), /%/);
  assert.throws(() => quoteHookCommandArg("a\r\nb", "win32"), /line breaks/);
  // POSIX behavior unchanged.
  assert.equal(quoteHookCommandArg("a b'c", "linux"), "'a b'\\''c'");
  assert.equal(quoteHookCommandArg('a"b', "linux"), "'a\"b'");
});

function fixture(t: TestContext) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-record-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const paths = resolvePaths({ homeDir: tmp, evolverHome: path.join(tmp, ".agent-evolver") });
  const config = createDefaultConfig(paths, { detectRunner: false });
  return { tmp, paths, config };
}

test("recordMistake refuses a disabled evolution policy (CO-F22)", (t) => {
  const { paths, config } = fixture(t);
  (config as EvolverConfig).syncModel = {
    evolve: { enabled: false },
    pull: { enabled: false, checkOnOpen: false },
    push: { enabled: false },
  } as EvolverConfig["syncModel"];
  assert.throws(
    () => recordMistake({ config, paths, summary: "manual evidence" }),
    /Evolution is disabled/,
  );
});

test("recordMistake validates --principle against a verifiable local pack (CO-F22)", (t) => {
  const { paths, config } = fixture(t);
  // No local pack yet: unverifiable, the record proceeds (backward compatible).
  const ok = recordMistake({ config, paths, summary: "no pack yet", suspectedPrincipleId: "P-VERF-01" });
  assert.equal(ok.signalType, "MANUAL_RECORD");

  // Seed a minimal verifiable global pack manifest.
  ensureDir(paths.defaultPackRepo);
  fs.writeFileSync(path.join(paths.defaultPackRepo, "manifest.json"), JSON.stringify({
    schemaVersion: 1, packVersion: "0.1.0",
    principles: [{ id: "P-VERF-01" }], skills: [],
  }));
  const known = recordMistake({ config, paths, summary: "known principle", suspectedPrincipleId: "P-VERF-01" });
  assert.equal(known.violatedPrincipleId, "P-VERF-01");
  assert.throws(
    () => recordMistake({ config, paths, summary: "typo principle", suspectedPrincipleId: "P-VERF-99" }),
    /Unknown --principle "P-VERF-99"/,
  );
});

test("CO-F21 verification: canonical root resolution neutralizes case/8.3 aliases without changing the hash formula", (t) => {
  const { tmp, paths, config } = fixture(t);
  const repo = path.join(tmp, "CaseRepo");
  ensureDir(repo);
  const canonical = resolveCanonicalProjectRoot(repo);
  assert.equal(canonical, fs.realpathSync.native(repo));

  // The hash formula is locked: sha256(path.resolve(root)) — never change it.
  const expected = "caserepo-" + crypto.createHash("sha256").update(path.resolve(canonical)).digest("hex").slice(0, 8);
  assert.equal(computeProjectId(canonical), expected);

  // Registration lookup tolerates case variants and subdirectories.
  config.projects!.registered = [{
    id: expected, rootPath: canonical, name: "CaseRepo", enabled: true,
    publishMode: "review", syncClaudeProjectRules: false, syncSkills: true,
    createdAt: "2026-12-16T00:00:00Z",
  }];
  const variant = process.platform === "win32" ? canonical.toLowerCase() : canonical;
  assert.equal(findRegisteredProject(config, variant)?.id, expected);
  if (process.platform === "win32") {
    assert.equal(findRegisteredProject(config, canonical.toUpperCase())?.id, expected);
    // resolveCanonicalProjectRoot must map a lowercase alias back to the canonical
    // case, so enableProject computes the identical projectId for either spelling.
    assert.equal(resolveCanonicalProjectRoot(variant), canonical);
    assert.equal(computeProjectId(resolveCanonicalProjectRoot(variant)), expected);

    // 8.3 short-name alias (when the volume generates short names).
    let short = "";
    try {
      short = execFileSync("cmd", ["/d", "/s", "/c", `for %I in ("${canonical}") do @echo %~sI`],
        { encoding: "utf8", windowsHide: true, windowsVerbatimArguments: true } as ExecFileSyncOptionsWithStringEncoding & { windowsVerbatimArguments: boolean }).trim();
    } catch { /* cmd unavailable */ }
    if (short && short.toLowerCase() !== canonical.toLowerCase()) {
      assert.equal(resolveCanonicalProjectRoot(short), canonical);
      assert.equal(findRegisteredProject(config, short)?.id, expected);
    }
  }
  // A child directory resolves to the registered root via containment.
  const child = path.join(repo, "sub");
  ensureDir(child);
  assert.equal(findRegisteredProject(config, child)?.id, expected);
  void paths;
});

test("CLI project rollback refuses forward targets without --force and honors --force (PK-F9)", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-projrb-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const paths = resolvePaths({ homeDir: path.join(root, "home"), evolverHome: path.join(root, "state") });
  const config = createDefaultConfig(paths, { detectRunner: false });
  config.paseo.enabled = "off";
  const repo = path.join(root, "repo");
  ensureDir(repo);
  const { project } = enableProject(config, paths, { dir: repo });
  const priv = resolveProjectPrivatePaths(paths, project.id);

  // Seed a NEWER snapshot (1.1.0) while the live manifest stays at the seeded
  // 1.0.0, so --to 1.1.0 is a forward rollback.
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-projrb-stage-"));
  try {
    const base = stageCurrentProjectPack(project, staging);
    writeProjectManifest(path.join(staging, "manifest.json"), { ...base, packVersion: "1.1.0" });
    saveProjectSnapshot(priv, "1.1.0", staging);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
  const live = readProjectManifest(resolveProjectRepoPaths(project.rootPath).manifestFile);
  assert.notEqual(live.packVersion, "1.1.0");

  const cli = (...args: string[]) => spawnSync(process.execPath, [
    path.resolve(import.meta.dirname, "../dist/cli.js"), ...args,
  ], {
    env: { ...process.env, AGENT_EVOLVER_TEST_HOME: paths.homeDir, AGENT_EVOLVER_HOME: paths.evolverHome },
    encoding: "utf8",
  });

  const denied = cli("project", "rollback", repo, "--to", "1.1.0");
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr + denied.stdout, /Refusing forward rollback/);

  const forced = cli("project", "rollback", repo, "--to", "1.1.0", "--force");
  assert.equal(forced.status, 0, forced.stderr || forced.stdout);
  const result = JSON.parse(forced.stdout) as { newVersion: string; restoredFromVersion: string };
  assert.equal(result.restoredFromVersion, "1.1.0");
  assert.notEqual(result.newVersion, "1.1.0");
});
