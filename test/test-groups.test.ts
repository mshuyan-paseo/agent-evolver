import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

// Each installer run from this checkout compiles all of src with TypeScript. Under the parallel
// test group that compile outlasts the per-process 30s budget of the installer tests, so those
// tests belong to test/serial, which `npm test` runs alone with --test-concurrency=1.
const repo = path.resolve(import.meta.dirname, "..");
const testDir = path.join(repo, "test");
const installerScript = /(?<![\w-])install\.(?:mjs|ps1|sh)\b/;
const phases = (script: string) => script.split("&&").map((part) => part.trim()).filter((part) => part.startsWith("node --test"));

test("npm test runs the parallel group and then the serial installer group alone", () => {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(repo, "package.json"), "utf8"));
  // AE-F2 (dispatch 137-C): the parallel group runs with controlled concurrency=2 so
  // git-heavy CLI fixtures do not false-fail under load (audit-136-z2 §3.4, reproduced
  // twice at the default concurrency); the 90s caps are NOT raised to mask the problem.
  assert.deepEqual(phases(scripts.test), [
    "node --test --test-concurrency=2 test/*.test.ts",
    "node --test --test-concurrency=1 test/serial/*.test.ts",
  ]);
});

test("tests that spawn the installer live in the serial group, which stays type-checked", () => {
  const parallelGroup = fs.readdirSync(testDir, { withFileTypes: true });
  assert.ok(parallelGroup.some((entry) => entry.isDirectory() && entry.name === "serial"), "test/serial must exist");
  for (const entry of parallelGroup) {
    if (!entry.isFile() || !entry.name.endsWith(".test.ts")) continue;
    const source = fs.readFileSync(path.join(testDir, entry.name), "utf8");
    assert.doesNotMatch(source, installerScript, entry.name + " spawns the installer and must live in test/serial");
  }
  const { include } = JSON.parse(fs.readFileSync(path.join(repo, "tsconfig.test.json"), "utf8"));
  assert.ok(include.includes("test/**/*.ts"), "typecheck must still cover test/serial");
});
