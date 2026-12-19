import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { resolvePaths } from "../dist/paths.js";
import { ensureDir } from "../dist/utils/fs.js";

/**
 * 27B (26B item 5): the `agent1.json` test fixture once leaked into the real
 * `~/.paseo/agents/slug/` (found 2026-12-10, written by an intermediate/stale-dist
 * state of collectors.test.ts before the PASEO_HOME sandbox guard landed).
 * These regressions prove the fixture WRITE path is sandbox-contained: with a
 * sandboxed home, the resolved Paseo agents directory stays inside the sandbox
 * even when PASEO_HOME points at the real user's Paseo directory, so the exact
 * fixture write collectors.test.ts performs can never reach real user data.
 * `npm test` rebuilds dist before running, so a stale dist cannot bypass this.
 */

const realHome = path.resolve(os.homedir());
const realPaseoAgentsDir = path.join(realHome, ".paseo", "agents");

function withEnv(overrides: Record<string, string | undefined>, run: () => void): void {
  const original: Record<string, string | undefined> = {};
  for (const key of Object.keys(overrides)) {
    original[key] = process.env[key];
    if (overrides[key] === undefined) delete process.env[key];
    else process.env[key] = overrides[key];
  }
  try {
    run();
  } finally {
    for (const key of Object.keys(original)) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
  }
}

function isInside(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/** Byte-equivalent to the fixture collectors.test.ts writes into paseoAgentsDir/slug. */
const FIXTURE = JSON.stringify({
  id: "agent1",
  cwd: "/repo/demo",
  workspaceId: "wks_shared",
  persistence: {
    sessionId: 'plugin:{"version":1,"data":{"sessionId":"agy-1"}}',
  },
});

function writeFixtureLikeCollectorsTest(paseoAgentsDir: string): string {
  ensureDir(path.join(paseoAgentsDir, "slug"));
  const target = path.join(paseoAgentsDir, "slug", "agent1.json");
  fs.writeFileSync(target, FIXTURE);
  return target;
}

test("the agent1 fixture write stays inside the sandbox even when PASEO_HOME targets the real Paseo dir", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-sandbox-write-"));
  try {
    withEnv({ PASEO_HOME: path.join(realHome, ".paseo"), AGENT_EVOLVER_TEST_HOME: undefined }, () => {
      const paths = resolvePaths({ homeDir: tmp, evolverHome: path.join(tmp, ".agent-evolver") });
      assert.ok(isInside(tmp, paths.paseoDir), `paseoDir must stay in the sandbox: ${paths.paseoDir}`);
      assert.ok(isInside(tmp, paths.paseoAgentsDir), `paseoAgentsDir must stay in the sandbox: ${paths.paseoAgentsDir}`);
      const target = writeFixtureLikeCollectorsTest(paths.paseoAgentsDir);
      assert.ok(isInside(tmp, target), `the fixture write must land in the sandbox: ${target}`);
      assert.ok(!isInside(realPaseoAgentsDir, target), `the fixture write must never target the real agents dir: ${target}`);
      assert.notEqual(path.resolve(target), path.resolve(realPaseoAgentsDir, "slug", "agent1.json"));
      assert.equal(fs.readFileSync(path.join(tmp, ".paseo", "agents", "slug", "agent1.json"), "utf8"), FIXTURE);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("AGENT_EVOLVER_TEST_HOME sandboxes the fixture write without an explicit homeDir", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-sandbox-env-"));
  try {
    withEnv({ AGENT_EVOLVER_TEST_HOME: tmp, PASEO_HOME: path.join(realHome, ".paseo") }, () => {
      const paths = resolvePaths();
      assert.ok(isInside(tmp, paths.paseoDir), `paseoDir must stay in the sandbox: ${paths.paseoDir}`);
      assert.ok(isInside(tmp, paths.paseoAgentsDir), `paseoAgentsDir must stay in the sandbox: ${paths.paseoAgentsDir}`);
      const target = writeFixtureLikeCollectorsTest(paths.paseoAgentsDir);
      assert.ok(isInside(tmp, target), `the fixture write must land in the sandbox: ${target}`);
      assert.ok(!isInside(realPaseoAgentsDir, target), `the fixture write must never target the real agents dir: ${target}`);
      assert.equal(fs.readFileSync(target, "utf8"), FIXTURE);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("a hostile PASEO_HOME outside the sandbox never redirects a sandboxed fixture write", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-sandbox-hostile-"));
  try {
    // An absolute override pointing at the REAL agents dir's parent must be ignored
    // for a sandboxed home; the write stays under tmp/.paseo/agents.
    withEnv({ PASEO_HOME: realPaseoAgentsDir, AGENT_EVOLVER_TEST_HOME: undefined }, () => {
      const paths = resolvePaths({ homeDir: tmp });
      assert.equal(paths.paseoAgentsDir, path.join(tmp, ".paseo", "agents"));
      const target = writeFixtureLikeCollectorsTest(paths.paseoAgentsDir);
      assert.equal(path.resolve(target), path.resolve(tmp, ".paseo", "agents", "slug", "agent1.json"));
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});