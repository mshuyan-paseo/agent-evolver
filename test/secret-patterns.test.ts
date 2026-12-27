/**
 * fix4-20261216 — regression for the single authoritative credential-pattern
 * contract (src/utils/secret-patterns.ts, CO-F8 + PK-F1 + PK-F7).
 * All credential samples are synthetic fixtures, never real secrets.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  HIGH_ENTROPY_TOKEN_RE,
  SECRET_TOKEN_PATTERNS,
  URL_USERINFO_RE,
  containsSecretToken,
  redactSecretTokens,
  secretRedactRegexes,
} from "../dist/utils/secret-patterns.js";
import { isSensitiveKeyName } from "../dist/generated/private-text-redaction.js";
import { redactText } from "../dist/collect/redactor.js";

test("secret key decision is delegated to shared isSensitiveKeyName (dispatch 146)", () => {
  for (const key of [
    "accessToken", "access_token", "access-token",
    "clientSecret", "client_secret", "client-secret",
    "sessionToken", "session_token", "refreshToken", "refresh_token",
    "secretKey", "secret_key", "apiKey", "api_key", "api-key",
    "Authorization", "authorization", "Cookie", "cookie", "pwd",
    "credential", "credentials", "password", "passwd", "secret", "token",
    "privateKey", "private_key", "idToken", "authToken",
    "personalAccessToken", "personal_access_token", "secretAccessKey", "secret_access_key",
    // Dispatch 146 contract change: the shared word-suffix decision treats prefixed
    // sensitive words (including underscore/kebab lookalikes) as credentials (mask more).
    "PASEO_TOKEN", "OPENAI_API_KEY", "DB_PASSWORD", "PGPASSWORD", "X-Auth-Token", "my-api-key",
    "AWS_SECRET_ACCESS_KEY", "sub_secret", "non-token",
  ]) {
    assert.equal(isSensitiveKeyName(key), true, key);
  }
  // Exclusions that must stay untouched (dispatch 146 explicitly lists these).
  for (const key of ["tokenizer", "tokenCount", "secretName", "maxTokens", "passwordless"]) {
    assert.equal(isSensitiveKeyName(key), false, key);
  }
});

test("collector assignment mapping uses the shared key decision for JSON, flags and Chinese labels (dispatch 146)", () => {
  const out = redactText(
    "client_secret=abcdef123456 accessToken: abcdef123456 --client-secret=abcdef123456 refresh_token='abcdef123456' " +
    "PASEO_TOKEN=abcdef123456 DB_PASSWORD=\"abcdef123456\" {\"OPENAI_API_KEY\":\"abcdef123456\"} " +
    "密码：abcdef123456 tokenizer=cl100k_base tokenCount=12345678 secretName=visible maxTokens=4096 passwordless=1 " +
    "Report a token count (then continue)",
    { homeDir: "/nonexistent-home" },
  );
  assert.equal(out.includes("abcdef123456"), false, out);
  for (const kept of ["tokenizer=cl100k_base", "tokenCount=12345678", "secretName=visible", "maxTokens=4096", "passwordless=1", "Report a token count (then continue)"]) {
    assert.ok(out.includes(kept), `unexpectedly masked ${kept}: ${out}`);
  }
  assert.ok(out.includes("<REDACTED:SECRET_"), out);
  assert.ok(out.includes("密码：<REDACTED:SECRET_"), out);
  assert.equal(redactText(out, { homeDir: "/nonexistent-home" }), out, "idempotent");
});

test("lint token patterns cover GitLab/GitHub fine-grained PATs, Slack app, Basic auth and URL passwords", () => {
  const samples: Array<[string, string]> = [
    ["sk-" + "a".repeat(20), "LEAK_API_KEY"],
    ["ghp_" + "B".repeat(20), "LEAK_GH_TOKEN"],
    ["github_pat_" + "C".repeat(22), "LEAK_GITHUB_PAT"],
    ["glpat-" + "d".repeat(20), "LEAK_GITLAB_PAT"],
    ["AKIA" + "E".repeat(16), "LEAK_AWS_KEY"],
    ["xoxb-" + "1".repeat(14), "LEAK_SLACK_TOKEN"],
    ["xapp-" + "2".repeat(14), "LEAK_SLACK_APP"],
    ["Bearer " + "f".repeat(20), "LEAK_BEARER"],
    ["Basic " + Buffer.from("fixture-user:fixture-pass").toString("base64"), "LEAK_BASIC_AUTH"],
    ["-----BEGIN RSA PRIVATE KEY-----\nMIIfixture\n-----END RSA PRIVATE KEY-----", "LEAK_PRIVATE_KEY"],
  ];
  for (const [sample, code] of samples) {
    const pattern = SECRET_TOKEN_PATTERNS.find((p) => p.code === code);
    assert.ok(pattern, code);
    assert.equal(pattern!.regex.test(sample), true, `${code}: ${sample.slice(0, 12)}...`);
    assert.equal(containsSecretToken(sample), true, code);
  }
  // A truncated PEM (BEGIN header without END) must still trip the lint gate —
  // the pre-consolidation lint-shared semantics; redaction masks full blocks.
  const truncatedPem = "-----BEGIN RSA PRIVATE KEY-----\nMIIfixture-truncated";
  assert.equal(SECRET_TOKEN_PATTERNS.find((p) => p.code === "LEAK_PRIVATE_KEY")!.regex.test(truncatedPem), true);
  assert.equal(containsSecretToken(truncatedPem), true);
  const fullPem = "-----BEGIN RSA PRIVATE KEY-----\nMIIfixture\n-----END RSA PRIVATE KEY-----";
  assert.equal(redactSecretTokens(fullPem, () => "<S>"), "<S>");
  const url = "https://fixture-user:fixture-pass@git.example.invalid/repo.git";
  assert.equal(containsSecretToken(url), true);
  assert.equal(new RegExp(URL_USERINFO_RE.source, "i").test(url), true);
  // Tokens ending in non-word characters at end of text must still be caught
  // (v053 denylist fixture: "Bearer " + "A"*13 + "~+="; no trailing \b allowed).
  const bearerTail = "Bearer " + "A".repeat(13) + "~+=";
  assert.equal(SECRET_TOKEN_PATTERNS.find((p) => p.code === "LEAK_BEARER")!.regex.test(bearerTail), true);
  assert.equal(containsSecretToken(bearerTail), true);
  assert.equal(containsSecretToken("glpat-" + "e".repeat(19) + "-"), true);
  assert.equal(containsSecretToken("xapp-" + "2".repeat(13) + "-"), true);
  // Short/ordinary strings must not trip the gate.
  for (const clean of ["glpat-short", "github_pat_tiny", "Basic abc", "Bearer tiny", "ordinary prose about tokens"]) {
    assert.equal(containsSecretToken(clean), false, clean);
  }
});

test("redactSecretTokens masks every shared shape deterministically and keeps URL username", () => {
  let n = 0;
  const numbers = new Map<string, number>();
  const label = (value: string) => {
    let id = numbers.get(value);
    if (id === undefined) { id = ++n; numbers.set(value, id); }
    return `<S${id}>`;
  };
  const basic = Buffer.from("fixture-user:fixture-pass").toString("base64");
  const input = [
    "glpat-" + "d".repeat(20),
    "github_pat_" + "C".repeat(22),
    "xapp-" + "2".repeat(14),
    `Basic ${basic}`,
    "https://fixture-user:fixture-pass@git.example.invalid/repo.git",
    "Aa1" + "b".repeat(30),
  ].join(" ");
  const out = redactSecretTokens(input, label);
  assert.ok(!out.includes("glpat-"), out);
  assert.ok(!out.includes("github_pat_"), out);
  assert.ok(!out.includes("xapp-"), out);
  assert.ok(!out.includes(basic), out);
  assert.ok(!out.includes("fixture-pass"), out);
  // R142 default-deny contract: the entire URL userinfo is masked (no plaintext username retained)
  // so email-shaped, token-shaped or forged-placeholder usernames can never leak or break idempotence.
  assert.ok(out.includes("https://<S") && out.includes("@git.example.invalid/repo.git"), out);
  assert.ok(!out.includes("Aa1" + "b".repeat(30)), out);
  // Deterministic: identical input + fresh identical label state => identical output.
  n = 0; numbers.clear();
  assert.equal(redactSecretTokens(input, label), out);
  // Global redaction regexes are fresh instances (no shared lastIndex drift).
  const first = secretRedactRegexes();
  const second = secretRedactRegexes();
  assert.notEqual(first[0], second[0]);
  assert.ok(first.every((re) => re.global));
});

test("high entropy catch-all still requires length, mixed case and a digit", () => {
  assert.equal(HIGH_ENTROPY_TOKEN_RE.test("Aa1" + "b".repeat(30)), true);
  HIGH_ENTROPY_TOKEN_RE.lastIndex = 0;
  assert.equal(HIGH_ENTROPY_TOKEN_RE.test("a".repeat(40)), false);
  HIGH_ENTROPY_TOKEN_RE.lastIndex = 0;
  assert.equal(HIGH_ENTROPY_TOKEN_RE.test("Aa1short"), false);
  HIGH_ENTROPY_TOKEN_RE.lastIndex = 0;
});
