/**
 * Dispatch 218-A / AE-Z2-03 — the root CLI exits (top-level catch, context.warn, sync
 * emitWarnings) must all funnel through the shared generated redaction master (229-1 at 560 vectors).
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

test("218-A (217-M master → 229-1 U1/U2): root redactCliErrorText masks hyphen-suffix, ASCII+IDN, atext and quoted-string emails", () => {
  const cases: Array<[string, string]> = [
    // 229-1 U1: `-` and glued Han text are outside the fixed closed boundary and are swallowed
    // with the address as one private span (previously the suffix survived as readable prose).
    ["SMTP rejected alice@example.com-please", "SMTP rejected <EMAIL>"],
    ["user@example.com-oncall", "<EMAIL>"],
    ["alice@example.com-2fa", "<EMAIL>"],
    ["contact alice@example.中国 now", "contact <EMAIL> now"],
    ["联系 alice@example.中国失败", "联系 <EMAIL>"],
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
    // Stronger U1 privacy check: old trailing `-please`/`-oncall`/`-2fa`/`失败` must not survive.
    for (const fragment of ["alice", "bob@", "example.com", "example.中国", "-please", "oncall", "2fa", "失败"]) {
      assert.ok(!out.includes(fragment), `leaked ${fragment} from ${raw}: ${out}`);
    }
    assert.ok(!out.includes("[REDACTED]@"), `never half-mask a credential placeholder before the domain: ${out}`);
  }
  // 229-1 U2: asset multipliers now mask whole; only the allowed P2 package coordinate remains readable.
  assert.equal(redactCliErrorText("Cannot decode icon@2x.webp or sprite@3x.png"), "Cannot decode <EMAIL> or <EMAIL>");
  assert.equal(redactCliErrorText("clip@2x.mov"), "<EMAIL>");
  assert.equal(redactCliErrorText("Cannot resolve package left-pad@1.3.0-rc from registry"), "Cannot resolve package left-pad@1.3.0-rc from registry");
});

test("218-A (AE-Z2-03) under 229-1 U1/U2: real dist/cli.js top-level unknown command masks every email shape and asset multipliers whole", () => {
  const cases: Array<{ raw: string; expected: string; forbidden: string[] }> = [
    { raw: "alice!@example.com.", expected: "<EMAIL>", forbidden: ["alice!", "alice@", "example.com"] },
    { raw: "alice@example.com-please", expected: "<EMAIL>", forbidden: ["alice@", "alice", "example.com", "-please"] },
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
  // 229-1 U2/P2: asset multipliers (previously kept readable) and file-name coordinates mask whole.
  for (const asset of ["icon@2x.webp", "clip@2x.mov"]) {
    const masked = spawnSync(process.execPath, [cli, asset], { encoding: "utf8", windowsHide: true, timeout: 30_000 });
    assert.equal(masked.status, 1);
    const maskedErr = masked.stderr ?? "";
    assert.ok(maskedErr.includes("Unknown command: <EMAIL> Run"), `asset multiplier must mask whole: ${maskedErr}`);
    for (const fragment of [asset, "icon@", "clip@", "2x", ".webp", ".mov"]) {
      assert.ok(!maskedErr.includes(fragment), `asset leaked ${fragment}: ${maskedErr}`);
    }
    assert.ok(!maskedErr.includes("<EMAIL>@") && !maskedErr.includes("[REDACTED]@"), `half mask: ${maskedErr}`);
  }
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

test("220-M regressions under the 560-vector 229-1 master: root CLI redactCliErrorText masks quoted-@, domain-literal, glued Chinese-suffix and .mov exactly while allowed P2 coordinates stay readable", () => {
  const cases: Array<[string, string]> = [
    ['"alice@example.com"@example.org', "<EMAIL>"],
    ["user@[192.168.1.1]", "<EMAIL>"],
    // 229-1 U1: Han suffix glued on the right is swallowed with the address (old `<EMAIL>优化` invalid).
    ["alice@example.网站优化", "<EMAIL>"],
    ["alice@example.mov", "<EMAIL>"],
    // 229-1 U2/P2: .mov asset coordinate no longer passes the sole allowed package-coordinate form.
    ["clip@2x.mov", "<EMAIL>"],
    // Sole allowed P2 form remains readable.
    ["left-pad@1.3.0-rc", "left-pad@1.3.0-rc"],
    ["mypkg@1.2.3-rc.1", "mypkg@1.2.3-rc.1"],
  ];
  for (const [raw, expected] of cases) {
    const out = redactCliErrorText(raw);
    assert.equal(out, expected, `220-M root CLI exact masked text for ${raw}`);
    assert.equal(redactCliErrorText(out), out, `220-M root CLI idempotent for ${raw}`);
  }
  for (const raw of ['"alice@example.com"@example.org', "user@[192.168.1.1]", "alice@example.网站优化", "alice@example.mov", "clip@2x.mov"]) {
    const out = redactCliErrorText(raw);
    for (const fragment of ["alice@", "example.com", "example.org", "192.168.1.1", "example.网站", "example.mov", "clip", "2x", "优化"]) {
      assert.ok(!out.includes(fragment), `220-M root CLI leaked ${fragment} from ${raw}: ${out}`);
    }
  }
});
