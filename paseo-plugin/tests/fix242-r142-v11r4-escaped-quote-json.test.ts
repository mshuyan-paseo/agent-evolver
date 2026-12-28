/**
 * R142 v11 返工#4 [必修-1] regression: rework#3's left-to-right URL span matched the opening quote by raw
 * character only, so in valid RFC 8259 JSON an ESCAPED quote \" inside the URL password followed by a
 * closing-successor (, } ] ) >) was mis-read as the outer string closer, truncating the URL and echoing
 * CANARYP + the private remote path. The fix adds isEscaped (odd backslash run = escaped content, never a
 * closer; even run = literal backslash then the real closer) and admits ':' as a closing successor, and the
 * SCP left boundary now admits ':' so a colon-separated standalone source after a closing quote is labelled.
 * Shared master a9fc4d76 and src/ are untouched.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanDetail, cleanBridgeDetail } from "../server/core-lifecycle.ts";

const cleaners = [
  ["cleanDetail", (x: string) => cleanDetail(x, [])],
  ["cleanBridgeDetail", (x: string) => cleanBridgeDetail(x, {})],
] as const;

test("R142 v11 返工#4 [必修-1]: escaped JSON quote (odd backslash) before , } ] ) > never closes the URL span", () => {
  const cases = [
    `{"url":"ssh://alice:a=\\"CANARYP\\",z@github.com:443","remote":"deploy@gitlab.internal:private/team/rules.git"}`,
    `{"url":"ssh://alice:a=\\"CANARYP\\"}z@github.com:443","remote":"git@github.com:org/repo.git"}`,
    `{"url":"ssh://alice:a=\\"CANARYP\\"]z@github.com:443","remote":"git@github.com:org/repo.git"}`,
    `{"url":"ssh://alice:a=\\"CANARYP\\")z@github.com:443","remote":"git@github.com:org/repo.git"}`,
    `{"url":"ssh://alice:a=\\"CANARYP\\">z@github.com:443","remote":"git@github.com:org/repo.git"}`,
    `{"url":"git://alice:a=\\"CANARYP\\",z@github.com:9418/r.git","remote":"deploy@gitlab.internal:private/team/rules.git"}`,
    `{"url":"https://alice:a=\\"CANARYP\\",z@github.com:443","remote":"git@github.com:org/repo.git"}`,
  ];
  for (const [name, clean] of cleaners) {
    for (const raw of cases) {
      const out = clean(raw);
      assert.ok(!/CANARY/.test(out), `${name} leaked CANARY: ${out}`);
      assert.ok(!/private\/team\/rules\.git|org\/repo\.git|gitlab\.internal/.test(out), `${name} leaked path/host: ${out}`);
      assert.ok(out.includes("[来源地址]"), `${name} remote SCP not labelled: ${out}`);
      assert.equal(clean(out), out, `${name} idempotent`);
      assert.ok(out.length <= 800, `${name} <=800`);
    }
  }
});

test("R142 v11 返工#4 [必修-1]: EVEN backslash run is a literal backslash then the REAL closing quote", () => {
  const cases = [
    `{"url":"https://x.com/a\\\\","remote":"git@github.com:org/repo.git"}`,
    `{"url":"ssh://alice:pass\\\\@github.com:443","remote":"git@github.com:org/repo.git"}`,
    `{"url":"ssh://alice:pass\\\\@github.com:443","remote":"deploy@gitlab.internal:private/team/rules.git"}`,
  ];
  for (const [name, clean] of cleaners) {
    for (const raw of cases) {
      const out = clean(raw);
      assert.ok(!/CANARY/.test(out), `${name} leaked CANARY: ${out}`);
      assert.ok(!/org\/repo\.git|private\/team\/rules\.git|gitlab\.internal/.test(out), `${name} leaked path/host: ${out}`);
      assert.ok(out.includes("[来源地址]"), `${name} remote SCP not labelled: ${out}`);
      assert.equal(clean(out), out, `${name} idempotent`);
      assert.ok(out.length <= 800, `${name} <=800`);
    }
  }
});

test("R142 v11 返工#4 [必修-1]: colon after the closing quote leaves a standalone SCP that is labelled [来源地址]", () => {
  const cases = [
    `"https://x.com":deploy@gitlab.internal:private/team/rules.git`,
    `"https://x.com":deploy@github.com:org/repo.git`,
    `"https://x.com": deploy@github.com:org/repo.git`,
  ];
  for (const [name, clean] of cleaners) {
    for (const raw of cases) {
      const out = clean(raw);
      assert.ok(!/private\/team\/rules\.git|org\/repo\.git|gitlab\.internal/.test(out), `${name} leaked path/host: ${out}`);
      assert.ok(out.includes("[来源地址]"), `${name} SCP not labelled: ${out}`);
      assert.equal(clean(out), out, `${name} idempotent`);
      assert.ok(out.length <= 800, `${name} <=800`);
    }
  }
});

test("R142 v11 返工#4 [守卫]: standalone SCP (quoted/JSON/bare) still [来源地址], not swallowed as e-mail", () => {
  for (const [name, clean] of cleaners) {
    assert.equal(clean("'git@github.com:org/repo.git'"), "'[来源地址]'", `${name} single-quoted SCP`);
    assert.equal(clean('{"remote":"git@github.com:org/repo.git"}'), '{"remote":"[来源地址]"}', `${name} JSON SCP`);
    assert.equal(clean("git@host.example:org/repo.git"), "[来源地址]", `${name} bare SCP`);
    assert.equal(clean("alice@fd12:3456:789a::1"), "[来源地址]", `${name} bare IPv6 SCP (246-R76)`);
  }
});