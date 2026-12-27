/**
 * R142 r11 root closure — REV10-01/02/03 unified generic single-line scheme:// coverage,
 * empty-username userinfo, and closed masked-authority idempotence. Synthetic CANARY only.
 * Red on r10 393accf; green after the r11 unified fix.
 */
import assert from "node:assert/strict";
import test from "node:test";
import * as secretPatterns from "../dist/utils/secret-patterns.js";
import { containsSecretToken, redactSecretTokens } from "../dist/utils/secret-patterns.js";
import { redactRemoteText } from "../dist/pack/push-check.js";

const label = (_secret: string) => "[REDACTED]";
const render = (text: string) => redactSecretTokens(text, label);
const CANARY_FRAGMENTS = /CANARY|SECRET|\bTAIL\b|CANARYPASS/;

function assertStableRedaction(raw: string, context: string): { first: string; second: string; third: string } {
  assert.equal(containsSecretToken(raw), true, `${context}: containsSecretToken must report raw`);
  const first = render(raw);
  assert.doesNotMatch(first, CANARY_FRAGMENTS, `${context}: redaction leaked: ${JSON.stringify(first)}`);
  assert.ok(first.includes("[REDACTED]") || first.includes("***"), `${context}: must visibly mask: ${JSON.stringify(first)}`);
  const second = render(first);
  const third = render(second);
  assert.equal(second, first, `${context}: second pass not idempotent: first=${JSON.stringify(first)} second=${JSON.stringify(second)}`);
  assert.equal(third, first, `${context}: third pass not idempotent: first=${JSON.stringify(first)} third=${JSON.stringify(third)}`);
  assert.equal(containsSecretToken(first), false, `${context}: redacted output still reported: ${JSON.stringify(first)}`);
  return { first, second, third };
}

// 18 extra RFC 3986 schemes beyond the ten legacy schemes, plus mixed-case spellings.
const EXTRA_SCHEMES = [
  "ldap", "ldaps", "s3", "redis+ssl", "jdbc", "telnet", "socks5", "urn", "custom",
  "postgresql+psycopg2", "mongodb+srv", "z39.50r", "view-source", "cap+ssh", "streamlock", "sftp", "x-custom+v1.2", "coap+ws",
] as const;
const CASED_SCHEMES = ["LdApS", "S3", "ReDiS+SSL", "URN", "X-Custom+V1.2", "JdBC", "SoCkS5"] as const;
const EXTRA_PASSWORD_CLASSES = [
  { name: "simple", password: "CANARYPASS" },
  { name: "empty-port-slash-segments", password: "/CANARYPASS/SECRET_TAIL" },
  { name: "quoted-brace-tail", password: "CANARY\"}SECRET TAIL" },
  { name: "leading-delimiters-space", password: "/?#\" \t<>CANARY SECRET TAIL" },
  { name: "multi-segment", password: "CANARYPASS/SECRET/TAIL" },
  { name: "single-quote-space", password: "'CANARY SECRET'" },
] as const;

test("R142 r11 REV10-01 original sample: ldaps generic scheme empty-port slash password is masked exactly like redis/https", () => {
  const raw = "fatal: ldaps://user.name:/CANARYPASS/SECRET_TAIL@github.com/org/repo.git failed";
  const { first } = assertStableRedaction(raw, "REV10-01 original");
  assert.equal(first, "fatal: ldaps://[REDACTED]@github.com/org/repo.git failed");
  const redis = render("fatal: redis://user.name:/CANARYPASS/SECRET_TAIL@github.com/org/repo.git failed");
  assert.equal(redis, "fatal: redis://[REDACTED]@github.com/org/repo.git failed");
});

test("R142 r11 REV10-01 generic scheme matrix: 18 extra RFC 3986 schemes + cased spellings x 6 password classes keep exact scheme prefix, leak nothing and stay stable", () => {
  let vectors = 0;
  for (const scheme of [...EXTRA_SCHEMES, ...CASED_SCHEMES]) {
    for (const cls of EXTRA_PASSWORD_CLASSES) {
      const raw = `fatal: ${scheme}://user.name:${cls.password}@github.com/org/repo.git failed`;
      const tag = `REV10-01 ${scheme}/${cls.name}`;
      const { first } = assertStableRedaction(raw, tag);
      assert.ok(first.startsWith(`fatal: ${scheme}://`), `${tag}: original scheme prefix/casing lost: ${JSON.stringify(first)}`);
      assert.ok(first.endsWith("@github.com/org/repo.git failed"), `${tag}: host/path/tail changed: ${JSON.stringify(first)}`);
      vectors += 1;
    }
  }
  assert.equal(vectors, (EXTRA_SCHEMES.length + CASED_SCHEMES.length) * EXTRA_PASSWORD_CLASSES.length);
});

// Empty username (`scheme://:<password>@valid-host`) across legacy, transport, mixed-case and generic schemes.
const EMPTY_USER_SCHEMES = [
  "https", "http", "ssh", "git+ssh", "ws", "wss", "ftp", "file", "FILE", "File",
  "redis", "rediss", "ldaps", "custom", "s3", "jdbc", "telnet", "urn", "ldap", "socks5", "ReDiS+SSL", "X-Custom+V1.2",
] as const;
const EMPTY_USER_PASSWORDS = [
  "/CANARYPASS/SECRET_TAIL",
  "/?#\" \t<>CANARY SECRET TAIL",
  "CANARY\"}SECRET TAIL",
  "'CANARY SECRET'",
  "CANARY SECRET TAIL",
  "CANARY/PA SS",
  "CANARY\\PASS/BACK",
  "?CANARY#TAIL",
  "}CANARY{SECRET",
  "CANARY,PA;SS",
] as const;

test("R142 r11 REV10-02 original samples: empty-username special-delimiter passwords produce scheme://:[REDACTED]@host", () => {
  for (const raw of [
    "https://:/?#\" \t<>CANARY SECRET TAIL@github.com/org/repo.git",
    "https://:CANARY\"}SECRET TAIL@github.com/org/repo.git",
    "https://:CANARYPASS@github.com/org/repo.git",
  ]) {
    const { first } = assertStableRedaction(raw, `REV10-02 original ${JSON.stringify(raw)}`);
    assert.equal(first, "https://:[REDACTED]@github.com/org/repo.git");
  }
});

test("R142 r11 REV10-02 empty-username matrix: 22 schemes x 10 special-delimiter passwords mask only the password, preserve scheme casing and stay strictly idempotent", () => {
  let vectors = 0;
  for (const scheme of EMPTY_USER_SCHEMES) {
    for (const password of EMPTY_USER_PASSWORDS) {
      const raw = `${scheme}://:${password}@github.com/org/repo.git`;
      const tag = `REV10-02 ${scheme}/${JSON.stringify(password)}`;
      const { first } = assertStableRedaction(raw, tag);
      assert.equal(first, `${scheme}://:[REDACTED]@github.com/org/repo.git`, `${tag}: empty-username presentation/prefix mismatch`);
      assert.ok(first.includes(":["), `${tag}: empty username colon prefix must be kept: ${JSON.stringify(first)}`);
      vectors += 1;
    }
  }
  assert.equal(vectors, EMPTY_USER_SCHEMES.length * EMPTY_USER_PASSWORDS.length);
});

test("R142 r11 REV10-03 path-email closure: first rendered authority never swallows original host, username or path email", () => {
  const raw = "https://user.name:CANARYPASS@github.com/org/alice@example.com/repo.git";
  const expected = "https://user.name:[REDACTED]@github.com/org/alice@example.com/repo.git";
  const { first, second, third } = assertStableRedaction(raw, "REV10-03 path-email raw");
  assert.equal(first, expected);
  assert.equal(second, expected);
  assert.equal(third, expected);
  // Already-rendered form is stable and is not reported again.
  assert.equal(render(expected), expected);
  assert.equal(containsSecretToken(expected), false);
  // Same closure inside a JSON string carrier.
  const json = JSON.stringify({ url: raw, next: 1 });
  const j1 = render(json);
  assert.equal(j1, JSON.stringify({ url: expected, next: 1 }));
  assert.equal(render(j1), j1);
  assert.equal(containsSecretToken(j1), false);
});

test("R142 r11 REV10-03 adjacent URLs: comma/direct/separator/other-scheme credentials mask independently and never collapse on repeated passes", () => {
  const expectedTail = "https://b:[REDACTED]@github.com/b";
  for (const join of [",", "", ";", ")", "]", "}"]) {
    const raw = `https://a:CANARYPASS@example.com/a${join}https://b:SECRET_TAIL@github.com/b`;
    const expected = `https://a:[REDACTED]@example.com/a${join}${expectedTail}`;
    const { first, second, third } = assertStableRedaction(raw, `REV10-03 adjacent join=${JSON.stringify(join)}`);
    assert.equal(first, expected, `join=${JSON.stringify(join)} first pass`);
    assert.equal(second, expected, `join=${JSON.stringify(join)} second pass`);
    assert.equal(third, expected, `join=${JSON.stringify(join)} third pass`);
  }
  const mixedRaw = "https://a:CANARYPASS@example.com/a,ldaps://b:SECRET_TAIL@github.com/b";
  const mixedExpected = "https://a:[REDACTED]@example.com/a,ldaps://b:[REDACTED]@github.com/b";
  assert.equal(assertStableRedaction(mixedRaw, "REV10-03 mixed https->ldaps").first, mixedExpected);
  const mixedReverseRaw = "ldaps://a:CANARYPASS@example.com/a,https://b:SECRET_TAIL@github.com/b";
  const mixedReverseExpected = "ldaps://a:[REDACTED]@example.com/a,https://b:[REDACTED]@github.com/b";
  assert.equal(assertStableRedaction(mixedReverseRaw, "REV10-03 mixed ldaps->https").first, mixedReverseExpected);
});

test("R142 r11 REV10-03 closed masked authority + raw second URL: first stays byte-intact, second is independently masked; both-masked input round-trips unchanged", () => {
  for (const join of [",", "", ";", ")", "]", "}"]) {
    const firstMaskedRaw = `https://a:[REDACTED]@example.com/a${join}https://b:SECRET_TAIL@github.com/b`;
    const expected = `https://a:[REDACTED]@example.com/a${join}https://b:[REDACTED]@github.com/b`;
    const { first } = assertStableRedaction(firstMaskedRaw, `closed+raw join=${JSON.stringify(join)}`);
    assert.equal(first, expected);
  }
  const bothMasked = [
    "https://a:[REDACTED]@example.com/a,https://b:[REDACTED]@github.com/b",
    "https://a:[REDACTED]@example.com/ahttps://b:[REDACTED]@github.com/b",
    "https://a:[REDACTED]@example.com/a;https://b:[REDACTED]@github.com/b",
    "https://a:[REDACTED]@example.com/a)https://b:[REDACTED]@github.com/b",
    "https://a:[REDACTED]@example.com/a]https://b:[REDACTED]@github.com/b",
    "https://a:[REDACTED]@example.com/a}https://b:[REDACTED]@github.com/b",
    "https://a:[REDACTED]@example.com:443/a,https://b:[REDACTED]@github.com/b",
    "ldaps://a:[REDACTED]@example.com/a,https://b:[REDACTED]@github.com/b",
    "https://:[REDACTED]@github.com/org/alice@example.com/repo.git",
    "https://user.name:[REDACTED]@github.com/org/alice@example.com/repo.git",
  ];
  for (const rendered of bothMasked) {
    assert.equal(render(rendered), rendered, `closed masked round-trip changed ${JSON.stringify(rendered)}`);
    assert.equal(render(render(rendered)), rendered);
    assert.equal(containsSecretToken(rendered), false, `closed masked authority must not be reported: ${JSON.stringify(rendered)}`);
  }
  const firstMaskedThenGenericRaw = "https://a:[REDACTED]@example.com/a,ldaps://b:SECRET_TAIL@github.com/b";
  const { first } = assertStableRedaction(firstMaskedThenGenericRaw, "closed+raw ldaps");
  assert.equal(first, "https://a:[REDACTED]@example.com/a,ldaps://b:[REDACTED]@github.com/b");
});

test("R142 r11 REV10-03 forged suffix after placeholder is NOT closed: [REDACTED]CANARY remains reported, masked with zero residue and stable", () => {
  const cases = [
    { raw: "fatal: https://user.name:[REDACTED]CANARY@github.com/org/repo.git failed", expected: "fatal: https://user.name:[REDACTED]@github.com/org/repo.git failed" },
    { raw: "fatal: https://user.name:[REDACTED]CANARY@github.com/org/alice@example.com/repo.git failed", expected: "fatal: https://user.name:[REDACTED]@github.com/org/alice@example.com/repo.git failed" },
    { raw: "https://a:[REDACTED]CANARY@example.com/a,https://b:SECRET_TAIL@github.com/b", expected: "https://a:[REDACTED]@example.com/a,https://b:[REDACTED]@github.com/b" },
  ];
  for (const { raw, expected } of cases) {
    assert.equal(containsSecretToken(raw), true, `forged suffix must be reported: ${JSON.stringify(raw)}`);
    const { first } = assertStableRedaction(raw, `forged ${JSON.stringify(raw)}`);
    assert.equal(first, expected);
    assert.ok(!first.includes("CANARY"), first);
    assert.equal(containsSecretToken(first), false);
  }
});

test("R142 r11 expanded invariant matrix: all six AUTHORITY_EXCEPTION_TABLE entries still preserve every keep example and mask every counterexample", () => {
  interface RuleShape { id: string; keepExamples: readonly string[]; maskExamples: readonly string[]; }
  const table = (secretPatterns as unknown as { AUTHORITY_EXCEPTION_TABLE?: readonly RuleShape[] }).AUTHORITY_EXCEPTION_TABLE;
  assert.ok(Array.isArray(table), "AUTHORITY_EXCEPTION_TABLE must stay exported");
  assert.deepEqual(table.map((r) => r.id), [
    "already-masked-placeholder", "username-only-no-colon", "empty-port-slash-at-scope",
    "numeric-port-path-r8", "invalid-host-or-port-mention", "json-container-boundary",
  ]);
  let keepCount = 0, maskCount = 0;
  for (const rule of table) {
    for (const raw of rule.keepExamples) {
      assert.equal(render(raw), raw, `[${rule.id}] keep example changed: ${JSON.stringify(raw)}`);
      assert.equal(containsSecretToken(raw), false, `[${rule.id}] keep example reported: ${JSON.stringify(raw)}`);
      keepCount += 1;
    }
    for (const raw of rule.maskExamples) {
      const { first } = assertStableRedaction(raw, `[${rule.id}] counterexample`);
      assert.doesNotMatch(first, CANARY_FRAGMENTS, `[${rule.id}] counterexample leaked: ${JSON.stringify(first)}`);
      maskCount += 1;
    }
  }
  assert.ok(keepCount >= 20 && maskCount >= 10, `expected full table examples, got keep=${keepCount} mask=${maskCount}`);
});

test("R142 r11 root display funnel: redactRemoteText consumes the unified contract for generic schemes, empty usernames and closed masked authorities with *** label, zero residue and idempotence", () => {
  for (const scheme of [...EXTRA_SCHEMES, ...CASED_SCHEMES]) {
    for (const cls of EXTRA_PASSWORD_CLASSES) {
      const raw = `fatal: ${scheme}://user.name:${cls.password}@github.com/org/repo.git failed`;
      const out = redactRemoteText(raw);
      assert.doesNotMatch(out, CANARY_FRAGMENTS, `display leaked ${scheme}/${cls.name}: ${JSON.stringify(out)}`);
      assert.ok(out.includes("***") && out.startsWith(`fatal: ${scheme}://`), `display must visibly mask and keep scheme for ${scheme}/${cls.name}: ${JSON.stringify(out)}`);
      assert.equal(redactRemoteText(out), out, `display idempotence ${scheme}/${cls.name}: ${JSON.stringify(out)}`);
    }
  }
  for (const scheme of EMPTY_USER_SCHEMES) {
    for (const password of EMPTY_USER_PASSWORDS) {
      const raw = `${scheme}://:${password}@github.com/org/repo.git`;
      const out = redactRemoteText(raw);
      assert.doesNotMatch(out, CANARY_FRAGMENTS, `display leaked empty-user ${scheme}/${JSON.stringify(password)}: ${JSON.stringify(out)}`);
      assert.equal(out, `${scheme}://***@github.com/org/repo.git`);
      assert.equal(redactRemoteText(out), out);
    }
  }
  assert.equal(redactRemoteText("fatal: ldaps://user.name:/CANARYPASS/SECRET_TAIL@github.com/org/repo.git failed"), "fatal: ldaps://***@github.com/org/repo.git failed");
  for (const raw of [
    "https://user.name:CANARYPASS@github.com/org/alice@example.com/repo.git",
    "https://a:CANARYPASS@example.com/a,https://b:SECRET_TAIL@github.com/b",
    "https://a:[REDACTED]@example.com/a,https://b:SECRET_TAIL@github.com/b",
  ]) {
    const out = redactRemoteText(raw);
    assert.doesNotMatch(out, CANARY_FRAGMENTS, `display leaked closure sample: ${JSON.stringify(out)}`);
    assert.equal(redactRemoteText(out), out, `display closure idempotence: ${JSON.stringify(out)}`);
  }
});
