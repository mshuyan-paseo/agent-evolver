/**
 * Dispatch 144 (144-E): root CLI sanitizer behavior tests + end-to-end exit regression.
 * Synthetic sentinels only; no real rules library/user profile is touched.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { redactProjectText, redactText } from "../dist/collect/redactor.js";
import { sanitizePublicRollbackReason } from "../dist/pack/publish.js";
import { redactRemoteText } from "../dist/pack/push-check.js";
import { redactCliErrorText } from "../dist/utils/safe-error-text.js";
import { redactSecretTokens } from "../dist/utils/secret-patterns.js";

const SENTINEL = "EACCES: permission denied, open 'C:\\Users\\SentinelUser\\Private Dir\\secret.txt'; contact sentinel.person@example.invalid; Authorization: Bearer sentinelBearerToken0123456789; token=\"sentinelTokenValue123\"";
const PATH_MARKERS = ["SentinelUser", "Private Dir", "secret.txt"];
const EMAIL_MARKERS = ["sentinel.person@example.invalid"];
const CREDENTIAL_MARKERS = ["sentinelBearerToken0123456789", "sentinelTokenValue123"];
const ALL_MARKERS = [...PATH_MARKERS, ...EMAIL_MARKERS, ...CREDENTIAL_MARKERS];

function assertClean(out: string, label: string): void {
  for (const marker of ALL_MARKERS) assert.ok(!out.includes(marker), `${label} leaked sentinel ${marker}: ${out}`);
}

test("D144 sanitizer redactText: path, email and credential sentinels stay out of collector output", () => {
  const out = redactText(SENTINEL, { homeDir: os.homedir() });
  assertClean(out, "redactText");
  assert.ok(out.includes("EACCES: permission denied"), "failure reason survives: " + out);
  assert.equal(redactText(out, { homeDir: os.homedir() }), out, "idempotent");
});

test("D144 sanitizer redactProjectText: path, email and credential sentinels stay out of project output", () => {
  const out = redactProjectText(SENTINEL, "D:\\Work\\SentinelProject", { homeDir: os.homedir() });
  assertClean(out, "redactProjectText");
  assert.ok(out.includes("EACCES: permission denied"), "failure reason survives: " + out);
  assert.equal(redactProjectText(out, "D:\\Work\\SentinelProject", { homeDir: os.homedir() }), out, "idempotent");
});

test("D144 sanitizer sanitizePublicRollbackReason: path, email and credential sentinels stay out of public metadata", () => {
  const out = sanitizePublicRollbackReason(SENTINEL);
  assertClean(out, "sanitizePublicRollbackReason");
  assert.ok(out.includes("<path>") && out.includes("<email>") && out.includes("<redacted>"), out);
  assert.equal(sanitizePublicRollbackReason(out), out, "idempotent");
});

test("D144 sanitizer redactRemoteText and redactCliErrorText clean the combined sentinel", () => {
  const remote = redactRemoteText(SENTINEL);
  assertClean(remote, "redactRemoteText");
  assert.ok(remote.includes("denied"), "remote failure wording survives");
  for (const input of [SENTINEL, new Error(SENTINEL)]) {
    const cli = redactCliErrorText(input);
    assertClean(cli, "redactCliErrorText");
    assert.ok(cli.includes("EACCES: permission denied"), "CLI failure reason survives: " + cli);
  }
});

test("D144 sanitizer redactSecretTokens: credential pass plus full redactor leaves no path, email or credential sentinels", () => {
  // The exported token pass is credential-only by contract; with its label it removes the token shapes.
  const credentialsOnly = redactSecretTokens("Authorization: Bearer sentinelBearerToken0123456789", () => "[REDACTED]");
  assert.ok(!credentialsOnly.includes("sentinelBearerToken0123456789"), `redactSecretTokens leaked Bearer token: ${credentialsOnly}`);
  // The complete collector exit composes this credential pass with shared path/email redaction.
  const full = redactText(SENTINEL, { homeDir: os.homedir() });
  assertClean(full, "redactText via redactSecretTokens");
  assert.ok(full.includes("EACCES: permission denied"), "failure reason survives: " + full);
});

test("D144 end-to-end: root CLI stderr masks an apostrophe/space data path and keeps the failure reason", (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-d144-e2e-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const home = path.join(parent, "Team Share O'Brien 目录");
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, "config.json"), "[]", "utf8");
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const cli = path.join(repoRoot, "dist", "cli.js");
  const result = spawnSync(process.execPath, [cli, "logs", "--evolver-home", home], { encoding: "utf8" });
  assert.equal(result.status, 1);
  const stderr = result.stderr ?? "";
  for (const marker of ["Team Share", "O'Brien", "目录", parent]) assert.ok(!stderr.includes(marker), `stderr leaked ${marker}: ${stderr}`);
  assert.match(stderr, /Error: /, "failure reason is retained");
  // Prefixed credential + space/apostrophe paths through the same CLI error funnel.
  const combined = `failed to read '${path.join(home, "报告 final.txt")}'; PGPASSWORD=syntheticPgPass144; OPENAI_API_KEY=syntheticApiKey144`;
  const safe = redactCliErrorText(new Error(combined), { homeDirs: [home] });
  for (const marker of ["Team Share", "O'Brien", "目录", "报告 final.txt", "syntheticPgPass144", "syntheticApiKey144"]) {
    assert.ok(!safe.includes(marker), `CLI error funnel leaked ${marker}: ${safe}`);
  }
  assert.ok(safe.includes("failed to read"), "prefixed-credential failure reason survives: " + safe);
});
