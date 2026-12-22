/**
 * G3-133-AE-02 (dispatch 134-B): the CLI top-level catch (src/cli.ts) must redact
 * private paths from non-scheduled stderr. A corrupt local config makes loadConfig
 * throw an error embedding the absolute config path; the old boundary wrote that
 * raw message to stderr (leaking the data home / OS username). Runs RED on pre-fix
 * code. Assertion messages stay generic so the red log never prints a real path.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("G3-133-AE-02: CLI top-level catch redacts private paths from non-scheduled stderr", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "evolver-134b-cli-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  // Valid JSON but not an object: loadConfig throws with the absolute config path.
  await writeFile(path.join(home, "config.json"), "[]", "utf8");
  const cli = path.join(repoRoot, "dist", "cli.js");
  const result = spawnSync(process.execPath, [cli, "logs", "--evolver-home", home], { encoding: "utf8" });
  assert.equal(result.status, 1, "a corrupt config must fail the CLI");
  const stderr = result.stderr ?? "";
  assert.ok(stderr.length > 0, "the failure must surface on stderr");
  assert.ok(!stderr.includes(home), "CLI stderr must not echo the private data home path");
  assert.ok(!stderr.includes(os.homedir()), "CLI stderr must not echo the OS home / username");
});
