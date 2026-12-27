/**
 * R142 r10 root closure — default mask, minimal enumerable exceptions.
 * Synthetic CANARY sentinels only. Red on c97c9e83 (r9), green after the r10 table收口.
 */
import assert from "node:assert/strict";
import test from "node:test";
import * as secretPatterns from "../dist/utils/secret-patterns.js";
import { containsSecretToken, redactSecretTokens } from "../dist/utils/secret-patterns.js";
import { redactRemoteText } from "../dist/pack/push-check.js";

const label = (_secret: string) => "[REDACTED]";
const render = (text: string) => redactSecretTokens(text, label);
const CANARY_FRAGMENTS = /CANARY|SECRET|\bTAIL\b|CANARYPASS/;

interface ExceptionRuleShape {
  readonly id: string;
  readonly summary: string;
  readonly keepExamples: readonly string[];
  readonly maskExamples: readonly string[];
}

function authorityExceptionTable(): readonly ExceptionRuleShape[] {
  const table = (secretPatterns as unknown as { AUTHORITY_EXCEPTION_TABLE?: readonly ExceptionRuleShape[] }).AUTHORITY_EXCEPTION_TABLE;
  assert.ok(Array.isArray(table) && table.length > 0, "AUTHORITY_EXCEPTION_TABLE must be exported as a non-empty enumerable table");
  return table;
}

test("R142 r10 finding #1 original sample: empty-port leading-slash multi-segment password is masked and reported", () => {
  const raw = "http://user.name:/CANARYPASS/SECRET@github.com/org/repo.git";
  assert.equal(containsSecretToken(raw), true, "containsSecretToken must report the r9 empty-port leak");
  const out = render(raw);
  assert.equal(out, "http://[REDACTED]@github.com/org/repo.git", "redactSecretTokens must mask the whole userinfo span");
  assert.doesNotMatch(out, /CANARYPASS|SECRET|user\.name/, `leaked: ${out}`);
  assert.equal(render(out), out, "idempotent");
  assert.equal(containsSecretToken(out), false, "redacted output must not be reported again");
  const display = redactRemoteText(raw);
  assert.doesNotMatch(display, /CANARYPASS|SECRET|user\.name/, `redactRemoteText leaked: ${display}`);
  assert.equal(redactRemoteText(display), display, "redactRemoteText idempotent");
});

// 6 core + 4 extra protocols, plus the five mixed/upper-case file aliases (file itself is in EXTRA).
const SCHEMES = ["ssh", "git+ssh", "ssh+git", "git", "https", "http", "ws", "wss", "ftp", "file", "FILE", "File", "fIlE", "FiLe", "fILE"] as const;
const LEADING_CHARS = ["/", "?", "#", "\"", "'", " ", "\t", "<", ">"] as const;
const PASSWORD_SHAPES: ReadonlyArray<{ name: string; build: (lead: string) => string }> = [
  { name: "single-segment", build: (lead) => `${lead}CANARYPASS` },
  { name: "multi-segment", build: (lead) => `${lead}CANARYPASS/SECRET/TAIL` },
];

test("R142 r10 root matrix: 10 protocols + file case variants x leading chars x single/multi-segment passwords default to masked, idempotent and agreed by both functions", () => {
  let vectors = 0;
  for (const scheme of SCHEMES) {
    for (const lead of LEADING_CHARS) {
      for (const shape of PASSWORD_SHAPES) {
        const password = shape.build(lead);
        const raw = `fatal: ${scheme}://user.name:${password}@github.com/org/repo.git failed`;
        const tag = `${scheme}/${JSON.stringify(lead)}/${shape.name}`;
        assert.equal(containsSecretToken(raw), true, `containsSecretToken missed ${tag}: ${JSON.stringify(raw)}`);
        const out = render(raw);
        assert.doesNotMatch(out, CANARY_FRAGMENTS, `redactSecretTokens leaked ${tag}: ${JSON.stringify(out)}`);
        assert.ok(out.includes("[REDACTED]"), `redactSecretTokens must visibly mask ${tag}: ${JSON.stringify(out)}`);
        assert.ok(out.includes(`${scheme}://`), `scheme preserved for ${tag}: ${JSON.stringify(out)}`);
        assert.ok(out.includes("@github.com/org/repo.git failed"), `host and prose preserved for ${tag}: ${JSON.stringify(out)}`);
        assert.equal(render(out), out, `redactSecretTokens not idempotent for ${tag}: ${JSON.stringify(out)}`);
        assert.equal(containsSecretToken(out), false, `containsSecretToken must agree after redaction for ${tag}: ${JSON.stringify(out)}`);

        const display = redactRemoteText(raw);
        assert.doesNotMatch(display, CANARY_FRAGMENTS, `redactRemoteText leaked ${tag}: ${JSON.stringify(display)}`);
        assert.ok(display.includes("***"), `redactRemoteText must visibly mask ${tag}: ${JSON.stringify(display)}`);
        assert.equal(redactRemoteText(display), display, `redactRemoteText not idempotent for ${tag}: ${JSON.stringify(display)}`);
        vectors += 1;
      }
    }
  }
  assert.equal(vectors, 15 * 9 * 2, "explicit matrix vector count: 10 protocols + 5 file case aliases, 9 leading chars, 2 password shapes");
});

test("R142 r10 exception table is minimal, enumerable and every entry carries keep + mask examples", () => {
  const table = authorityExceptionTable();
  assert.deepEqual(
    table.map((rule) => rule.id),
    ["already-masked-placeholder", "username-only-no-colon", "empty-port-slash-at-scope", "numeric-port-path-r8", "invalid-host-or-port-mention", "json-container-boundary"],
    "only the six documented exception classes may exist",
  );
  for (const rule of table) {
    assert.ok(rule.summary.trim().length > 0, `${rule.id} must document its scope`);
    assert.ok(Array.isArray(rule.keepExamples) && rule.keepExamples.length > 0, `${rule.id} must carry at least one keep example (应保留)`);
    assert.ok(Array.isArray(rule.maskExamples) && rule.maskExamples.length > 0, `${rule.id} must carry at least one mask example (应遮住)`);
    for (const raw of rule.keepExamples) {
      assert.equal(render(raw), raw, `[${rule.id}] keep example over-masked: ${JSON.stringify(raw)}`);
      assert.equal(containsSecretToken(raw), false, `[${rule.id}] keep example reported as secret: ${JSON.stringify(raw)}`);
    }
    for (const raw of rule.maskExamples) {
      assert.equal(containsSecretToken(raw), true, `[${rule.id}] mask example missed by containsSecretToken: ${JSON.stringify(raw)}`);
      const out = render(raw);
      assert.notEqual(out, raw, `[${rule.id}] mask example survived redactSecretTokens: ${JSON.stringify(raw)}`);
      assert.ok(out.includes("[REDACTED]"), `[${rule.id}] mask example must be visibly masked: ${JSON.stringify(out)}`);
      assert.doesNotMatch(out, CANARY_FRAGMENTS, `[${rule.id}] mask example leaked: ${JSON.stringify(out)}`);
      assert.equal(render(out), out, `[${rule.id}] mask example not idempotent: ${JSON.stringify(out)}`);
      assert.equal(containsSecretToken(out), false, `[${rule.id}] mask example still reported after redaction: ${JSON.stringify(out)}`);
    }
  }
});
