/**
 * Dispatch 144 (144-E): shared private-text redaction integration on the Paseo plugin
 * boundary. Closes AE-Z2-01 (apostrophe/quote/bracket/space paths), AE-Z2-02 (known-source
 * replacement must not expose a quoted suffix) and AE-Z2-03 (generic credentials), and pins
 * the synced shared-vector fixture against the master (353 at 217-M; 444 at 220-M; 475 at 224-M;
 * 487 at 228-M; 560 at 229-1; 1892 at r15 / R142 r8).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { redactPrivateText } from "../shared/private-text-redaction.ts";
import { cleanBridgeContent, cleanBridgeDetail } from "../server/core-lifecycle.ts";
import { capText } from "../server/bridge-fs.ts";
import { guardRpcThrows, sanitizeForRpc } from "../server/result-sanitize.ts";
import { redactPrivatePaths } from "../server/cli-process.ts";

interface Vector {
  id: string;
  input: string;
  mustNotContain: string[];
  mustContain: string[];
  options?: Record<string, unknown>;
}
const vectors: Vector[] = JSON.parse(
  fs.readFileSync(path.resolve(import.meta.dirname, "fixtures", "path-redaction-vectors.json"), "utf8"),
).vectors;
const CUSTOM_HOME = "D:\\Evolver Data\\私有 目录";

test("D144: all 1892 synced r15 shared vectors satisfy mustNotContain/mustContain/idempotence", () => {
  assert.equal(vectors.length, 1892, "fixture must equal the promoted r15 master vector set (superset of 229-1)");
  for (const v of vectors) {
    const out = redactPrivateText(v.input, v.options ?? {});
    for (const marker of v.mustNotContain) assert.ok(!out.includes(marker), `${v.id}: leaked ${marker} -> ${out}`);
    for (const marker of v.mustContain) assert.ok(out.includes(marker), `${v.id}: missing ${marker} -> ${out}`);
    assert.equal(redactPrivateText(out, v.options ?? {}), out, `${v.id}: idempotent`);
  }
});

test("D144 AE-Z2-01: quoted apostrophe, bracket and multi-word paths are masked whole in errors", () => {
  const cases: Array<[string, string[]]> = [
    ["custom failure at 'C:\\Users\\O'Brien\\My Docs\\a.txt'", ["O'Brien", "My Docs", "a.txt"]],
    ['custom failure at "C:\\Users\\O\'Brien\\My Docs\\a.txt"', ["O'Brien", "My Docs", "a.txt"]],
    ["git failed in 'D:\\Bob's Projects\\Annual Report\\notes.txt'", ["Bob's", "Projects", "Annual Report", "notes.txt"]],
    ["failed to launch C:\\Program Files (x86)\\SecretApp\\bin\\run.exe now", ["Program Files", "Files (x86)", "x86", "SecretApp", "run.exe"]],
    ["failed reading D:\\Secret Area\\Annual Report\\final draft now", ["Secret Area", "Annual Report", "final draft", "now"]],
  ];
  for (const [input, markers] of cases) {
    for (const opts of [{}, { evolverHome: CUSTOM_HOME }]) {
      const out = cleanBridgeDetail(input, opts);
      for (const marker of markers) assert.ok(!out.includes(marker), `AE-Z2-01 leaked ${marker} -> ${out}`);
      assert.equal(cleanBridgeDetail(out, opts), out, "idempotent: " + input);
      assert.ok(!out.includes("<PATH>T") && !out.includes("<HOME>Brien") && !out.includes("<HOME>\\"), "no quoted suffix residue");
    }
  }
  // Direct scanner helper still masks generic homes for callers that do not pass maskAbsolutePaths.
  const direct = redactPrivatePaths("failed reading C:\\Users\\bob smith\\My Docs\\a.txt now", []);
  for (const marker of ["bob smith", "My Docs", "a.txt", "now"]) assert.ok(!direct.includes(marker), direct);
  assert.ok(direct.includes("<HOME>"));
});

test("D144 AE-Z2-01 content: long display content masks quoted apostrophe home/source paths", () => {
  const out = cleanBridgeContent("手册引用 \"C:\\Users\\O'Brien\\My Docs\\a.txt\" 结束", {});
  for (const marker of ["O'Brien", "My Docs", "a.txt"]) assert.ok(!out.includes(marker), out);
  assert.ok(out.includes("手册引用") && out.includes("结束"), "content wording survives");
  const custom = cleanBridgeContent('手册引用 "D:\\Evolver Data\\私有 目录\\private\\reports\\x.json" 结束', { evolverHome: CUSTOM_HOME });
  for (const marker of ["Evolver Data", "私有 目录", "private", "reports", "x.json"]) assert.ok(!custom.includes(marker), custom);
  assert.ok(custom.includes("<HOME>"), custom);
});

test("D144 AE-Z2-02: known-source replacement happens after whole quoted path masking", () => {
  const input = `open "${CUSTOM_HOME}\\private\\reports\\x.json" failed`;
  const out = cleanBridgeDetail(input, { evolverHome: CUSTOM_HOME });
  for (const marker of ["Evolver Data", "私有 目录", "private", "reports", "x.json"]) assert.ok(!out.includes(marker), out);
  assert.equal(out, 'open "[来源地址]" failed');
  assert.equal(cleanBridgeDetail(out, { evolverHome: CUSTOM_HOME }), out);
  // Unquoted custom-source path keeps the mode-home whole-span behavior (no suffix residue).
  const unquoted = cleanBridgeContent(`cannot read ${CUSTOM_HOME}\\private\\reports\\latest.json now`, { evolverHome: CUSTOM_HOME });
  for (const marker of ["Evolver Data", "私有 目录", "private", "reports", "latest.json", "now"]) assert.ok(!unquoted.includes(marker), unquoted);
  assert.ok(unquoted.includes("<HOME>"));

  const result = sanitizeForRpc("evolver.sync", {
    ok: true, skipped: false, version: "1.2.0", syncedTargets: ["dsh"],
    warnings: [`open "${CUSTOM_HOME}\\private\\reports\\latest.json" failed`],
  }, { evolverHome: CUSTOM_HOME } as any) as any;
  const warning = String(result.warnings?.[0] ?? "");
  for (const marker of ["Evolver Data", "私有 目录", "private", "reports", "latest.json"]) assert.ok(!warning.includes(marker), warning);
  assert.ok(warning.includes("open") && warning.includes("failed"), "failure reason survives: " + warning);
});

test("D144 AE-Z2-03: generic credentials are masked at the bridge error/RPC boundary", () => {
  const cases: Array<[string, string[]]> = [
    ["upstream rejected Authorization: Bearer syntheticBearerToken1234567890", ["syntheticBearerToken1234567890"]],
    ["token=syntheticSecret000", ["syntheticSecret000"]],
    ['token="syntheticSecret123"', ["syntheticSecret123"]],
    ['{"token":"syntheticSecret789"}', ["syntheticSecret789"]],
    ["PGPASSWORD=syntheticPgPassword123 sync failed", ["syntheticPgPassword123"]],
    ["OPENAI_API_KEY=sk-syntheticKey1234567890 failed", ["sk-syntheticKey1234567890"]],
  ];
  for (const [input, secrets] of cases) {
    const out = cleanBridgeDetail(input, {});
    for (const secret of secrets) assert.ok(!out.includes(secret), `AE-Z2-03 leaked ${secret}: ${out}`);
    assert.equal(cleanBridgeDetail(out, {}), out);
  }
  // Normal URL / MIME / command words are not over-masked as credentials.
  const normal = cleanBridgeDetail("远端 https://github.com/org/repo.git 拒绝写入 audio/mpeg and/or n/a 运行 agent-evolver project enable <dir>", {});
  assert.ok(normal.includes("https://github.com/org/repo.git"));
  assert.ok(normal.includes("audio/mpeg") && normal.includes("and/or") && normal.includes("n/a"));
  assert.ok(normal.includes("agent-evolver project enable"));
});

test("D144 end-to-end: RPC error/warning exits keep failure reason and leak no path or prefixed credential", async () => {
  const spacePath = "D:\\Team Share\\私有 目录\\report final.txt";
  const apostrophePath = "D:\\Bob's Projects\\Annual Report\\notes.txt";
  const raw = `sync failed: cannot read ${spacePath} or '${apostrophePath}'; PGPASSWORD=syntheticPgPass144; OPENAI_API_KEY=syntheticApiKey144`;
  const secrets = ["Team Share", "私有 目录", "report final.txt", "Bob's", "Annual Report", "notes.txt", "syntheticPgPass144", "syntheticApiKey144"];
  const result = sanitizeForRpc("evolver.sync", {
    ok: false, skipped: false, version: null, error: raw, warnings: [raw],
  }, {} as any) as any;
  const text = String(result.error ?? "") + " " + String(result.warnings?.[0] ?? "");
  for (const marker of secrets) assert.ok(!text.includes(marker), `RPC result leaked ${marker}: ${text}`);
  assert.ok(text.includes("sync failed"), "failure reason survives: " + text);
  assert.ok(text.includes("PGPASSWORD=") || text.includes("sync failed"), "masked key or reason remains readable");

  const guarded = guardRpcThrows(async () => ({}), async () => { throw new Error(raw); });
  await assert.rejects(() => guarded({}), (error: Error) => {
    for (const marker of secrets) assert.ok(!error.message.includes(marker), `thrown RPC error leaked ${marker}: ${error.message}`);
    assert.ok(error.message.includes("sync failed"), "thrown failure reason survives");
    return true;
  });
});

test("D144 sanitizer capText: truncation-only helper composited after shared redaction leaves no sentinels", () => {
  const combined = "EACCES: permission denied, open 'C:\\Users\\SentinelUser\\Private Dir\\secret.txt'; contact sentinel.person@example.invalid; Authorization: Bearer sentinelBearerToken0123456789; token=\"sentinelTokenValue123\"";
  // capText is truncation-only and refuses a missing/invalid bound; it is not a standalone sanitizer.
  assert.throws(() => (capText as unknown as (text: string) => string)(combined), /finite non-negative max/);
  const sanitized = redactPrivateText(combined, {
    mode: "all", placeholder: "***", homePlaceholder: "***", credentialPlaceholder: "***",
    redactEmails: true, emailPlaceholder: "***",
  });
  const capped = capText(sanitized, 800);
  assert.ok(capped.length <= 800);
  for (const marker of ["SentinelUser", "Private Dir", "secret.txt", "sentinel.person@example.invalid", "sentinelBearerToken0123456789", "sentinelTokenValue123"]) {
    assert.ok(!capped.includes(marker), `capText exit leaked ${marker}: ${capped}`);
  }
  assert.ok(capped.includes("EACCES: permission denied"), "failure reason survives: " + capped);
});
