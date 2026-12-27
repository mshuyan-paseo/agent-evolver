import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { collectSessionsAndIncidents } from "../dist/collect/collector.js";
import { redactText } from "../dist/collect/redactor.js";
import { createDefaultConfig } from "../dist/config.js";
import { resolvePaths } from "../dist/paths.js";
import { ensureDir } from "../dist/utils/fs.js";

// fix4 CO-F8 / CO-F23: the collector redactor must reuse the single shared
// credential contract (utils/secret-patterns.ts). All fixtures are synthetic;
// any email-shaped fixture uses the RFC2606 reserved domain example.com.

const opts = { homeDir: "" };

test("shared contract masks camelCase and snake_case credential keys in JSON and plain assignments", () => {
  const json = JSON.stringify({
    accessToken: "sampleAccessToken01",
    clientSecret: "sampleClientSecret01",
    sessionToken: "sampleSessionToken01",
    client_secret: "sampleClientSecret02",
    refresh_token: "sampleRefreshToken01",
    authorization: "Bearer sampleBearerValue01",
    cookie: "session=sampleCookieValue01",
    pwd: "samplePwdValue001",
    credential: "sampleCredential001",
    note: "ordinary text stays",
  });
  const out = redactText(json, opts);
  const parsed = JSON.parse(out) as Record<string, unknown>;
  for (const key of ["accessToken", "clientSecret", "sessionToken", "client_secret",
    "refresh_token", "authorization", "cookie", "pwd", "credential"]) {
    assert.match(String(parsed[key]), /^<REDACTED:SECRET_\d+>$/, key);
  }
  assert.equal(parsed.note, "ordinary text stays");

  const flags = "--access-token=sampleAccessToken02 --client-secret=sampleClientSecret03 " +
    "sessionToken=sampleSessionToken02 client_secret=sampleClientSecret04";
  const maskedFlags = redactText(flags, opts);
  assert.equal(maskedFlags.includes("sampleAccessToken02"), false);
  assert.equal(maskedFlags.includes("sampleClientSecret03"), false);
  assert.equal(maskedFlags.includes("sampleSessionToken02"), false);
  assert.equal(maskedFlags.includes("sampleClientSecret04"), false);
});

test("shared contract masks glpat-, github_pat_, xapp-, Basic and URL-embedded passwords", () => {
  const input = [
    "gitlab glpat-abcdefghijklmnop1234",
    "github github_pat_abcdefghijklmnopqrst123456",
    "slack xapp-1-A0000000000-0000000000000-abcdefghijklmnop",
    "header Basic dXNlcjpwYXNzd29yZDEyMw==",
    "clone https://alice:superSecretUrlPass@example.com/repo.git",
  ].join("\n");
  const out = redactText(input, opts);
  assert.equal(out.includes("glpat-abcdefghijklmnop1234"), false);
  assert.equal(out.includes("github_pat_abcdefghijklmnopqrst123456"), false);
  assert.equal(out.includes("xapp-1-A0000000000"), false);
  assert.equal(out.includes("dXNlcjpwYXNzd29yZDEyMw=="), false);
  assert.equal(out.includes("superSecretUrlPass"), false);
  // R142 default-deny contract: masks the complete URL userinfo head (no plaintext username retained)
  // while keeping scheme and host/path intact.
  assert.ok(out.includes("https://<REDACTED:SECRET_"));
  assert.ok(out.includes("@example.com/repo.git"));
  assert.ok(out.includes("<REDACTED:SECRET_1>"));
});

test("prefixed sensitive keys are masked while non-sensitive lookalikes and numeric values stay untouched (dispatch 146)", () => {
  const input = "sub_secret=notasecret non-token=notasecret tokenCount=12345678 count: 42";
  const out = redactText(input, opts);
  // Dispatch 146 contract change: sub_secret / non-token are sensitive keys under the shared
  // word-suffix rule (mask more); tokenCount / count / numeric values remain untouched.
  assert.ok(out.includes("sub_secret=<REDACTED:SECRET_1>"), out);
  // Identical secret values reuse the same deterministic per-call number.
  assert.ok(out.includes("non-token=<REDACTED:SECRET_1>"), out);
  assert.equal(out.includes("notasecret"), false, out);
  assert.ok(out.includes("tokenCount=12345678"));
  assert.ok(out.includes("count: 42"));
  assert.ok(out.includes("12345678"));
  const numericJson = '{"token":[123456,7],"note":"non-secret structure"}';
  assert.equal(redactText(numericJson, opts), numericJson);
});

test("collection excerpts mask shared-contract credentials end to end (codex .jsonl.zst fixture)", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-redact-"));
  try {
    const paths = resolvePaths({ homeDir: tmp, evolverHome: path.join(tmp, ".agent-evolver") });
    const day = path.join(paths.codexSessionsDir, "2026", "12", "16");
    ensureDir(day);
    const lines = [
      JSON.stringify({
        type: "session_meta", timestamp: "2026-12-16T01:00:00Z",
        payload: { id: "codex-redact-1", cwd: "/repo/demo", model: "gpt-5-codex" },
      }),
      JSON.stringify({
        type: "response_item", timestamp: "2026-12-16T01:01:00Z",
        payload: { type: "message", role: "user", content: [{ type: "text", text: "Fix the login bug" }] },
      }),
      JSON.stringify({
        type: "response_item", timestamp: "2026-12-16T01:02:00Z",
        payload: {
          type: "message", role: "assistant",
          content: [{
            type: "text",
            text: 'Debug output: accessToken=sampleAccessToken99 client_secret=sampleClientSecret99 ' +
              'glpat-abcdefghijklmnop9999 Basic dXNlcjpwYXNzd29yZDk5OTk= https://bob:superSecretUrlPass99@example.com/x.git',
          }],
        },
      }),
      JSON.stringify({
        type: "response_item", timestamp: "2026-12-16T01:03:00Z",
        payload: { type: "message", role: "user", content: [{ type: "text", text: "不对，方向搞错了，重新来" }] },
      }),
    ].join("\n") + "\n";
    // Multi-frame compressed rollout, synthesized on the spot.
    const frames = lines.split("\n").filter(Boolean).map((line) => zlib.zstdCompressSync(Buffer.from(line + "\n")));
    fs.writeFileSync(path.join(day, "rollout-redact-1.jsonl.zst"), Buffer.concat(frames));

    const config = createDefaultConfig(paths, { detectRunner: false });
    config.sources.enabled = ["codex"];
    config.paseo.enabled = "off";
    const res = await collectSessionsAndIncidents(config, paths, { dryRun: true });
    assert.equal(res.sessionsCollected, 1);
    assert.equal(res.failedSources.length, 0);
    const correction = res.incidents.find((incident) => incident.signalType === "USER_CORRECTION");
    assert.ok(correction, "expected a USER_CORRECTION incident carrying the assistant excerpt");
    const excerpt = correction!.contextExcerpt;
    for (const secret of ["sampleAccessToken99", "sampleClientSecret99", "glpat-abcdefghijklmnop9999",
      "dXNlcjpwYXNzd29yZDk5OTk=", "superSecretUrlPass99"]) {
      assert.equal(excerpt.includes(secret), false, secret);
    }
    assert.ok(excerpt.includes("<REDACTED:SECRET_"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
