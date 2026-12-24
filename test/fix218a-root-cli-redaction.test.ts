/**
 * Dispatch 218-A / AE-Z2-03 — the root CLI exits (top-level catch, context.warn, sync
 * emitWarnings) must all funnel through the shared generated 217-M redaction master.
 * Real `spawnSync(dist/cli.js, …)` subprocesses exercise the unknown-command top-level catch
 * and a real warn-injection path (run-log persistence failure whose raw error embeds the
 * private evolver home path containing an email).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createDefaultConfig, saveConfig } from "../dist/config.js";
import { resolvePaths } from "../dist/paths.js";
import { redactCliErrorText } from "../dist/utils/safe-error-text.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(repoRoot, "dist", "cli.js");

test("218-A (217-M master): root redactCliErrorText masks hyphen-suffix, ASCII+IDN, atext and quoted-string emails", () => {
  const cases: Array<[string, string]> = [
    ["SMTP rejected alice@example.com-please", "SMTP rejected <EMAIL>-please"],
    ["user@example.com-oncall", "<EMAIL>-oncall"],
    ["alice@example.com-2fa", "<EMAIL>-2fa"],
    ["contact alice@example.中国 now", "contact <EMAIL> now"],
    ["联系 alice@example.中国失败", "联系 <EMAIL>失败"],
    ["contact alice@sub.例子.公司 now", "contact <EMAIL> now"],
    ["alice&bob@example.com", "<EMAIL>"],
    ["alice#tag@example.com", "<EMAIL>"],
    ["alice=tag@example.com", "<EMAIL>"],
    ['"alice ops"@example.com', "<EMAIL>"],
    ["alice!!@example.com", "<EMAIL>"],
  ];
  for (const [raw, expected] of cases) {
    const out = redactCliErrorText(raw);
    assert.equal(out, expected, `exact masked text for ${raw}`);
    assert.equal(redactCliErrorText(out), out, `idempotent: ${raw}`);
    // The trailing `-oncall`/`-2fa` suffix is surrounding prose kept after the masked address.
    for (const fragment of ["alice", "bob@", "example.com", "example.中国"]) {
      assert.ok(!out.includes(fragment), `leaked ${fragment} from ${raw}: ${out}`);
    }
    assert.ok(!out.includes("[REDACTED]@"), `never half-mask a credential placeholder before the domain: ${out}`);
  }
  for (const raw of [
    "Cannot decode icon@2x.webp or sprite@3x.png",
    "Cannot resolve package left-pad@1.3.0-rc from registry",
  ]) {
    assert.equal(redactCliErrorText(raw), raw, `must keep readable: ${raw}`);
  }
});

test("218-A (AE-Z2-03): real dist/cli.js top-level unknown command masks every email shape and keeps icon@2x.webp readable", () => {
  const cases: Array<{ raw: string; expected: string; forbidden: string[] }> = [
    { raw: "alice!@example.com.", expected: "<EMAIL>", forbidden: ["alice!", "alice@", "example.com"] },
    { raw: "alice@example.com-please", expected: "<EMAIL>-please", forbidden: ["alice@", "alice", "example.com"] },
    { raw: "contact alice@example.中国", expected: "<EMAIL>", forbidden: ["alice", "example.中国", "example."] },
    { raw: "alice&bob@example.com", expected: "<EMAIL>", forbidden: ["alice", "bob@", "example.com"] },
    { raw: '"alice ops"@example.com', expected: "<EMAIL>", forbidden: ["alice ops", "alice", "example.com"] },
  ];
  for (const item of cases) {
    const result = spawnSync(process.execPath, [cli, item.raw], { encoding: "utf8", windowsHide: true, timeout: 30_000 });
    assert.equal(result.status, 1, `unknown command must fail: ${item.raw} stderr=${result.stderr}`);
    const stderr = result.stderr ?? "";
    assert.match(stderr, /Error: Unknown command: /, `top-level catch handles unknown command: ${stderr}`);
    assert.ok(stderr.includes(item.expected), `expected ${item.expected} in stderr for ${item.raw}: ${stderr}`);
    for (const marker of item.forbidden) {
      assert.ok(!stderr.includes(marker), `stderr leaked ${marker} for ${item.raw}: ${stderr}`);
    }
    assert.ok(!stderr.includes("[REDACTED]@") && !stderr.includes("<EMAIL>@"), `half-masked email in stderr: ${stderr}`);
  }
  // Legacy collector redactText over-masked asset multipliers as <EMAIL>; the shared master keeps them.
  const readable = spawnSync(process.execPath, [cli, "icon@2x.webp"], { encoding: "utf8", windowsHide: true, timeout: 30_000 });
  assert.equal(readable.status, 1);
  const readableErr = readable.stderr ?? "";
  assert.ok(readableErr.includes("Unknown command: icon@2x.webp."), `asset multiplier must stay readable: ${readableErr}`);
  assert.ok(!readableErr.includes("<EMAIL>"), `asset multiplier must not be masked as an email: ${readableErr}`);
});

test("218-A (AE-Z2-03): real dist/cli.js warn-injection path masks private path and email inside run-log failure warnings", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-218a-warn-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  // Both the private data home path and the project argument carry synthetic email sentinels.
  const evolverHome = path.join(root, "alice@example.com-please-home");
  const paths = resolvePaths({ homeDir: home, evolverHome });
  saveConfig(paths, createDefaultConfig(paths, { detectRunner: false }));
  // run-log persistence fails because `<evolverHome>/private/logs` is occupied by a regular file;
  // the raw Node error embeds that private absolute path (with the email inside it).
  fs.mkdirSync(path.join(evolverHome, "private"), { recursive: true });
  fs.writeFileSync(path.join(evolverHome, "private", "logs"), "blocker");
  const result = spawnSync(process.execPath, [
    cli, "project", "disable", "--evolver-home", evolverHome, "--project", "alice@example.com-please",
  ], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 30_000,
    env: { ...process.env, AGENT_EVOLVER_TEST_HOME: home, AGENT_EVOLVER_HOME: evolverHome },
  });
  assert.equal(result.status, 1, `fixture must fail and report on stderr: ${result.stderr}`);
  const stderr = result.stderr ?? "";
  assert.match(stderr, /Warning: Failed to record run: /, `real context.warn run-log failure path executed: ${stderr}`);
  assert.match(stderr, /Error: Project is not registered: /, `top-level catch also executed: ${stderr}`);
  assert.ok(stderr.includes("<EMAIL>"), `email sentinel in the project argument is masked as <EMAIL>: ${stderr}`);
  assert.ok(stderr.includes("<HOME>") || stderr.includes("<PATH>"), `private path is replaced by a placeholder: ${stderr}`);
  for (const marker of [
    "alice", "example.com", "alice@example.com-please", evolverHome, root, os.homedir(), "AppData",
  ]) {
    assert.ok(!stderr.includes(marker), `stderr leaked ${marker}: ${stderr}`);
  }
});

test("220-M regressions under the 475-vector 224-M master: root CLI redactCliErrorText masks quoted-@, domain-literal, Chinese-suffix and .mov exactly and keeps clip@2x.mov readable", () => {
  const cases: Array<[string, string]> = [
    ['"alice@example.com"@example.org', "<EMAIL>"],
    ["user@[192.168.1.1]", "<EMAIL>"],
    ["alice@example.网站优化", "<EMAIL>优化"],
    ["alice@example.mov", "<EMAIL>"],
    ["clip@2x.mov", "clip@2x.mov"],
  ];
  for (const [raw, expected] of cases) {
    const out = redactCliErrorText(raw);
    assert.equal(out, expected, `220-M root CLI exact masked text for ${raw}`);
    assert.equal(redactCliErrorText(out), out, `220-M root CLI idempotent for ${raw}`);
  }
  for (const raw of ['"alice@example.com"@example.org', "user@[192.168.1.1]", "alice@example.网站优化", "alice@example.mov"]) {
    const out = redactCliErrorText(raw);
    for (const fragment of ["alice@", "example.com", "example.org", "192.168.1.1", "example.网站", "example.mov"]) {
      assert.ok(!out.includes(fragment), `220-M root CLI leaked ${fragment} from ${raw}: ${out}`);
    }
  }
});
