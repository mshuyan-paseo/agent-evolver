/**
 * R142 r12 root closure — REV11-01..05 loss-stop refactor: zero-replacement, zero-private-use
 * pure-index single-line authority scanning + independent linear sensitive ?query redaction.
 * Synthetic CANARY only. Red on r11 f74077c (350 matrix failures); green after the r12 refactor.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as secretPatterns from "../dist/utils/secret-patterns.js";
import { containsSecretToken, redactSecretTokens } from "../dist/utils/secret-patterns.js";
import { redactRemoteText } from "../dist/pack/push-check.js";

const label = (_secret: string) => "[REDACTED]";
const render = (text: string) => redactSecretTokens(text, label);
const CANARY_FRAGMENTS = /CANARY|SECRET|\bTAIL\b|QUERY/;
const PRIVATE_USE = /[\uE000-\uF8FF]/;

function assertStableRedaction(raw: string, context: string, expectFirst?: string): { first: string; second: string; third: string } {
  assert.equal(containsSecretToken(raw), true, `${context}: containsSecretToken must report raw`);
  const first = render(raw);
  assert.ok(!PRIVATE_USE.test(first), `${context}: private-use codepoint leaked: ${JSON.stringify(first)}`);
  assert.doesNotMatch(first, CANARY_FRAGMENTS, `${context}: redaction leaked: ${JSON.stringify(first)}`);
  if (expectFirst !== undefined) assert.equal(first, expectFirst, `${context}: first pass presentation`);
  const second = render(first);
  const third = render(second);
  assert.equal(second, first, `${context}: second pass not idempotent: first=${JSON.stringify(first)} second=${JSON.stringify(second)}`);
  assert.equal(third, first, `${context}: third pass not idempotent`);
  assert.equal(containsSecretToken(first), false, `${context}: redacted output still reported: ${JSON.stringify(first)}`);
  return { first, second, third };
}

/** Credential-free / already-closed input must stay byte-identical through every pass and funnel. */
function assertInert(raw: string, context: string): void {
  const first = render(raw);
  assert.ok(!PRIVATE_USE.test(first), `${context}: private-use codepoint leaked: ${JSON.stringify(first)}`);
  assert.equal(first, raw, `${context}: inert input changed: ${JSON.stringify(first)}`);
  assert.equal(render(first), first, `${context}: second pass changed inert input`);
  assert.equal(render(render(first)), first, `${context}: third pass changed inert input`);
  assert.equal(containsSecretToken(first), false, `${context}: inert input reported`);
  const display = redactRemoteText(raw);
  assert.ok(!PRIVATE_USE.test(display), `${context}: display private-use leak: ${JSON.stringify(display)}`);
  assert.equal(redactRemoteText(display), display, `${context}: display not idempotent`);
}

test("R142 r12 REV11-01 scheme fidelity: mixed generic scheme:// lines never copy, inflate or pollute across passes or the display funnel", () => {
  const original = "ws://host/path?q=x@yftp://git@example.com/ and file://example.com/path";
  assertInert(original, "REV11-01 original");
  let cur = original;
  for (let round = 0; round < 5; round += 1) {
    const next = render(cur);
    assert.ok(next.length <= cur.length, `REV11-01 grew at round ${round}: ${cur.length} -> ${next.length}`);
    assert.equal(next, original, `REV11-01 round ${round} polluted output`);
    cur = next;
  }
  assertInert("ldaps://a.example/x?q=1,s3://b.example/y and custom://c.example/z", "REV11-01 mixed adjacent");
  assertInert("ftp://h/p?q=x@yjdbc://git@example.com/ and file://example.com/path", "REV11-01 ftp/jdbc nested");
  const display = redactRemoteText(original);
  assert.ok(!PRIVATE_USE.test(display), `REV11-01 display private-use leak: ${JSON.stringify(display)}`);
  assert.ok(display.length <= original.length, `REV11-01 display inflated: ${JSON.stringify(display)}`);
  assert.ok(display.startsWith("ws://host/path"), `REV11-01 display scheme misaligned: ${JSON.stringify(display)}`);
  assert.ok(!display.includes("yftp://example.com"), `REV11-01 display copied scheme bytes: ${JSON.stringify(display)}`);
  assert.equal(redactRemoteText(display), display, `REV11-01 display not idempotent: ${JSON.stringify(display)}`);
});

test("R142 r12 REV11-02 closed authority integrity: adjacent masked authorities keep every byte with zero private-use codepoints", () => {
  assertInert("https://example.com/path?q=hello,https://user:[REDACTED]@example.com/x", "REV11-02 original");
  assertInert("https://example.com/a,https://user:[REDACTED]@example.com:443/x", "REV11-02 closed port");
  assertInert("https://example.com/a,https://alice@example.com:[REDACTED]@example.com/x", "REV11-02 closed email username");
  assertInert("https://example.com/a,https://:[REDACTED]@example.com/x", "REV11-02 closed empty username");
  assertInert("https://a:[REDACTED]@example.com/ahttps://b:[REDACTED]@github.com/b", "REV11-02 direct adjacent closed");
  assertInert("https://a:[REDACTED]@example.com/a;https://b:[REDACTED]@github.com/b", "REV11-02 semicolon adjacent closed");
});

// 16 sensitive query keys (the r8/r10 SENSITIVE_QUERY_SLICE_RE set) x 10 schemes x 2 authority states.
const QUERY_KEYS = ["access_token", "id_token", "refresh_token", "token", "secret", "password", "passwd", "pwd", "api_key", "apikey", "auth", "bearer", "credential", "session", "sig", "signature"] as const;
const QUERY_SCHEMES = ["https", "http", "ssh", "git+ssh", "ssh+git", "git", "ws", "wss", "ftp", "file"] as const;

test("R142 r12 REV11-03 sensitive query closure: 16 keys x 10 schemes x raw/masked authorities mask the whole query idempotently with r8 contains caliber", () => {
  assert.equal(
    assertStableRedaction(
      "fatal: https://user.name:CANARYPASS@github.com/org/repo.git?token=CANARY_QUERY failed",
      "REV11-03 original",
      "fatal: https://user.name:[REDACTED]@github.com/org/repo.git?[REDACTED] failed",
    ).first,
    "fatal: https://user.name:[REDACTED]@github.com/org/repo.git?[REDACTED] failed",
  );
  let vectors = 0;
  for (const scheme of QUERY_SCHEMES) {
    for (const key of QUERY_KEYS) {
      const raw = `fatal: ${scheme}://user.name:CANARYPASS@github.com/org/repo.git?${key}=CANARY_QUERY failed`;
      const expected = `fatal: ${scheme}://user.name:[REDACTED]@github.com/org/repo.git?[REDACTED] failed`;
      const { first } = assertStableRedaction(raw, `REV11-03 raw ${scheme}/${key}`, expected);
      assert.ok(first.includes("?[REDACTED]"), `REV11-03 r15 query format ${scheme}/${key}: ${first}`);
      const display = redactRemoteText(raw);
      assert.doesNotMatch(display, CANARY_FRAGMENTS, `REV11-03 display leaked ${scheme}/${key}: ${display}`);
      assert.equal(redactRemoteText(display), display, `REV11-03 display idempotence ${scheme}/${key}`);
      // Already-masked authority + sensitive query: still masked, still not reported (r8/r10 caliber).
      const maskedRaw = `fatal: ${scheme}://user.name:[REDACTED]@github.com/org/repo.git?${key}=CANARY_QUERY failed`;
      const maskedFirst = render(maskedRaw);
      assert.ok(!PRIVATE_USE.test(maskedFirst), `REV11-03 masked PUA ${scheme}/${key}`);
      assert.equal(maskedFirst, expected, `REV11-03 masked-auth query residue ${scheme}/${key}: ${maskedFirst}`);
      assert.equal(render(maskedFirst), maskedFirst, `REV11-03 masked pass2 ${scheme}/${key}`);
      assert.equal(render(render(maskedFirst)), maskedFirst, `REV11-03 masked pass3 ${scheme}/${key}`);
      assert.equal(containsSecretToken(maskedRaw), false, `REV11-03 r8 caliber: masked auth + query alone not reported ${scheme}/${key}`);
      assert.equal(containsSecretToken(maskedFirst), false, `REV11-03 contains(redacted) ${scheme}/${key}`);
      vectors += 1;
    }
  }
  assert.equal(vectors, QUERY_KEYS.length * QUERY_SCHEMES.length, "explicit 160-vector sensitive query matrix");
  // Non-sensitive queries on credential-less URLs keep the r8/r118 presentation caliber.
  assertInert("https://example.com/search?q=a:/b", "REV11-03 non-sensitive q");
  assertInert("https://example.com/path?q=hello", "REV11-03 non-sensitive hello");
  // One sensitive key anywhere in a multi-parameter query masks the whole query run.
  assertStableRedaction(
    "https://u:CANARYPASS@github.com/o/r.git?ref=main&token=CANARY_QUERY&x=1",
    "REV11-03 multi-param",
    "https://u:[REDACTED]@github.com/o/r.git?[REDACTED]",
  );
});

test("R142 r12 REV11-04 email-style username idempotence: alice@example.com:<mask>@host never loses its username on later passes", () => {
  for (const [raw, expected] of [
    ["https://alice@example.com:CANARYPASS@github.com/org/repo.git", "https://alice@example.com:[REDACTED]@github.com/org/repo.git"],
    ["ldaps://alice@example.com:SECRET_TAIL@github.com/org/repo.git", "ldaps://alice@example.com:[REDACTED]@github.com/org/repo.git"],
  ] as const) {
    const { first, second, third } = assertStableRedaction(raw, `REV11-04 ${raw}`, expected);
    assert.equal(second, expected);
    assert.equal(third, expected);
    assert.ok(first.includes("alice@example.com:["), `REV11-04 email username swallowed: ${first}`);
    const display = redactRemoteText(raw);
    assert.doesNotMatch(display, CANARY_FRAGMENTS, `REV11-04 display leaked: ${display}`);
    assert.equal(redactRemoteText(display), display, "REV11-04 display idempotence");
  }
});

const TRUNCATION_SCHEMES = ["https", "http", "ssh", "git+ssh", "ws", "wss", "ldaps"] as const;
const TRUNCATION_CLASSES = [
  { name: "leading-slash", password: "/CANARYPASS/SECRET_TAIL" },
  { name: "leading-delimiters", password: "/?#\" \t<>CANARY SECRET TAIL" },
  { name: "quote-brace", password: "CANARY\"}SECRET TAIL" },
] as const;

test("R142 r12 REV11-05 first-closed-@ truncation: 3 delimiter password classes x 7 schemes keep the original host and path email", () => {
  let vectors = 0;
  for (const scheme of TRUNCATION_SCHEMES) {
    for (const cls of TRUNCATION_CLASSES) {
      const raw = `${scheme}://user.name:${cls.password}@github.com/org/alice@example.com/repo.git`;
      const expected = `${scheme}://[REDACTED]@github.com/org/alice@example.com/repo.git`;
      const { first } = assertStableRedaction(raw, `REV11-05 ${scheme}/${cls.name}`, expected);
      assert.ok(first.includes("@github.com/org/alice@example.com/repo.git"), `REV11-05 original host/path email swallowed: ${first}`);
      const display = redactRemoteText(raw);
      assert.doesNotMatch(display, CANARY_FRAGMENTS, `REV11-05 display leaked ${scheme}/${cls.name}: ${display}`);
      assert.equal(redactRemoteText(display), display, `REV11-05 display idempotence ${scheme}/${cls.name}`);
      vectors += 1;
    }
  }
  assert.equal(vectors, TRUNCATION_SCHEMES.length * TRUNCATION_CLASSES.length);
  // A password containing @ closes at the first @<valid-host> followed by a real boundary.
  assertStableRedaction("https://user:p@ss@github.com/org/repo.git", "REV11-05 password-@", "https://user:[REDACTED]@github.com/org/repo.git");
  // Empty username keeps its literal separator colon across the same delimiter classes.
  for (const cls of TRUNCATION_CLASSES) {
    assertStableRedaction(
      `https://:${cls.password}@github.com/org/alice@example.com/repo.git`,
      `REV11-05 empty-user ${cls.name}`,
      "https://:[REDACTED]@github.com/org/alice@example.com/repo.git",
    );
  }
});

test("R142 r12 architecture pins: zero private-use codepoints and zero scheme normalization in the source, six-entry exception table intact", () => {
  const source = readFileSync(new URL("../src/utils/secret-patterns.ts", import.meta.url), "utf8");
  assert.ok(!PRIVATE_USE.test(source), "secret-patterns.ts must contain zero U+E000..U+F8FF codepoints");
  const forbidden = ["r15Normalize" + "Schemes", "restoreNormalized" + "Schemes", "choosePrivate" + "Placeholder", "guardClosedMasked" + "Authorities"];
  for (const name of forbidden) assert.ok(!source.includes(name), `secret-patterns.ts must not contain ${name}`);
  interface RuleShape { id: string; keepExamples: readonly string[]; maskExamples: readonly string[]; }
  const table = (secretPatterns as unknown as { AUTHORITY_EXCEPTION_TABLE?: readonly RuleShape[] }).AUTHORITY_EXCEPTION_TABLE;
  assert.ok(Array.isArray(table), "AUTHORITY_EXCEPTION_TABLE must stay exported");
  assert.deepEqual(table.map((r) => r.id), [
    "already-masked-placeholder", "username-only-no-colon", "empty-port-slash-at-scope",
    "numeric-port-path-r8", "invalid-host-or-port-mention", "json-container-boundary",
  ], "exactly the six documented exception classes, no expansion");
  for (const rule of table) {
    for (const raw of rule.keepExamples) {
      assert.equal(render(raw), raw, `[${rule.id}] keep example changed`);
      assert.equal(containsSecretToken(raw), false, `[${rule.id}] keep example reported`);
    }
    for (const raw of rule.maskExamples) assertStableRedaction(raw, `[${rule.id}] counterexample`);
  }
});

test("R142 r12 3000-URL linear performance: masked, raw and generic-slash lines stay stable and linear", () => {
  const timeMs = (fn: () => unknown): number => {
    const t0 = process.hrtime.bigint();
    fn();
    return Number(process.hrtime.bigint() - t0) / 1e6;
  };
  const masked = Array.from({ length: 3000 }, (_, i) => `https://u${i}:[REDACTED]@host${i}.example.com/org/repo.git`).join(",");
  const raw = Array.from({ length: 3000 }, (_, i) => `https://u${i}:CANARYPASS${i}@host${i}.example.com/org/repo.git`).join(",");
  const generic = Array.from({ length: 3000 }, (_, i) => `ldaps://u${i}:/CANARYPASS/SECRET_TAIL@host${i}.example.com/org/repo.git`).join(",");
  for (const [name, input] of [["masked", masked], ["raw", raw], ["generic", generic]] as const) {
    const out = render(input);
    const first = timeMs(() => render(input));
    const second = timeMs(() => render(out));
    assert.ok(first < 1500, `3000-URL ${name} first pass must stay linear (<1500ms), got ${first.toFixed(1)}ms`);
    assert.ok(second < 1500, `3000-URL ${name} second pass must stay linear (<1500ms), got ${second.toFixed(1)}ms`);
    assert.equal(render(out), out, `3000-URL ${name} not idempotent`);
    assert.doesNotMatch(out, CANARY_FRAGMENTS, `3000-URL ${name} leaked`);
    assert.ok(!PRIVATE_USE.test(out), `3000-URL ${name} private-use leak`);
    assert.equal(containsSecretToken(out), false, `3000-URL ${name} still reported`);
  }
  const raw6000 = Array.from({ length: 6000 }, (_, i) => `https://u${i}:CANARYPASS${i}@host${i}.example.com/org/repo.git`).join(",");
  const t3000 = timeMs(() => render(raw));
  const t6000 = timeMs(() => render(raw6000));
  assert.ok(t6000 < Math.max(t3000, 1) * 4 + 100, `3000->6000 URL scaling must stay linear: ${t3000.toFixed(1)}ms -> ${t6000.toFixed(1)}ms`);
});
