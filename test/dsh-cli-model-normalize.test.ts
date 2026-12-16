import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { applyConfigPatch, createDefaultConfig, parseRunnerSpec } from "../dist/config.js";
import { resolvePaths } from "../dist/paths.js";

/**
 * AE-1 (v0.13.4): the dsh-cli runner ignores `model` (runner-invoke launches `dsh headless`
 * with no --model), so every save/validation entry normalizes its model to the DSH profile
 * default ("default"). Covers the CLI --runner string entry (parseRunnerSpec) and the CLI
 * --patch JSON entry (applyConfigPatch -> runnerField), which the plugin config-save forwards to.
 */
test("AE-1: dsh-cli runner model normalizes to default on every save/validation entry", async (t) => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "ae-dsh-model-"));
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));
  const paths = resolvePaths({ homeDir });
  const base = createDefaultConfig(paths, { detectRunner: false });

  // CLI --runner string entry: an explicit non-default model is normalized away.
  assert.equal(parseRunnerSpec("dsh-cli").model, "default");
  assert.equal(parseRunnerSpec("dsh-cli/some-stale-model").model, "default");
  assert.equal(parseRunnerSpec("dsh-cli/some-stale-model").adapter, "dsh-cli");
  // Other adapters keep their explicit model.
  assert.equal(parseRunnerSpec("claude-cli/sonnet").model, "sonnet");

  // CLI --patch JSON entry (the plugin save path): runnerField normalizes dsh-cli model.
  const patched = applyConfigPatch(base, JSON.stringify({
    runner: { primary: { adapter: "dsh-cli", model: "some-stale-model", timeoutSeconds: 600 } },
  }));
  assert.equal(patched.runner.primary.adapter, "dsh-cli");
  assert.equal(patched.runner.primary.model, "default");

  // A non-dsh adapter keeps its model through the same patch entry.
  const claude = applyConfigPatch(base, JSON.stringify({
    runner: { primary: { adapter: "claude-cli", model: "sonnet", timeoutSeconds: 600 } },
  }));
  assert.equal(claude.runner.primary.model, "sonnet");
});
