/**
 * R142 v11 返工#2 [必修-1] regression: rework#1 over-tightened SCP_REPLACE_RE's negative lookbehind to
 * exclude `'` `"` and backtick, so quote/backtick/JSON-wrapped STANDALONE SCP sources stopped being
 * labelled [来源地址] and the master's e-mail stage echoed private repo paths. The fix restores those
 * quote delimiters as acceptable left boundaries and relies on markStandaloneScp's quote/JSON-aware
 * context walk to reject only candidates that truly sit inside a `scheme://...` transport URL.
 * These cases lock: quoted/backtick/JSON public/private/IPv6 sources -> [来源地址] with zero path/host
 * echo, and quoted/JSON-wrapped apostrophe transport URLs -> zero credential echo; all idempotent, <=800.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanDetail, cleanBridgeDetail } from "../server/core-lifecycle.ts";

const cleaners = [
  ["cleanDetail", (x: string) => cleanDetail(x, [])],
  ["cleanBridgeDetail", (x: string) => cleanBridgeDetail(x, {})],
] as const;

test("R142 v11 返工#2 [必修-1]: quote/backtick/JSON-wrapped standalone SCP sources stay [来源地址] with zero path/host echo", () => {
  const exact: Array<[string, string]> = [
    ["'git@github.com:org/repo.git'", "'[来源地址]'"],
    ['"git@github.com:org/repo.git"', '"[来源地址]"'],
    ['`git@github.com:org/repo.git`', '`[来源地址]`'],
    ['{"remote":"git@github.com:org/repo.git"}', '{"remote":"[来源地址]"}'],
    ["'deploy@gitlab.internal:private/team/rules.git'", "'[来源地址]'"],
    ['fatal: "git@gitlab.internal:private/team/rules.git" failed', 'fatal: "[来源地址]" failed'],
    ['"git@[2001:db8::1]:org/repo.git"', '"[来源地址]"'],
    ['{"url":"https://x.com","remote":"git@github.com:org/repo.git"}', '{"url":"https://x.com","remote":"[来源地址]"}'],
    ["'git@github.com:org/repo.git' and 'git@gitlab.internal:private/x'", "'[来源地址]' and '[来源地址]'"],
  ];
  for (const [name, clean] of cleaners) {
    for (const [raw, want] of exact) {
      const out = clean(raw);
      assert.equal(out, want, `${name} quoted SCP ${JSON.stringify(raw)}`);
      assert.ok(!/org\/repo\.git|private\/team\/rules\.git|private\/x|gitlab\.internal/.test(out), `${name} leaked path/host: ${out}`);
      assert.equal(clean(out), out, `${name} idempotent ${JSON.stringify(raw)}`);
      assert.ok(out.length <= 800, `${name} <=800`);
    }
    // Paren/angle/embedded/clone wrappers: source labelled, no path/host echo (trailing delimiter may be
    // absorbed by the SCP path class exactly as in the parent commit; assert label + zero-leak, not bytes).
    for (const raw of ["(git@github.com:org/repo.git)", "<git@github.com:org/repo.git>", "git clone git@github.com:org/repo.git", "remote=git@github.com:org/repo.git", "fatal: git@gitlab.internal:private/team/rules.git failed"]) {
      const out = clean(raw);
      assert.ok(out.includes("[来源地址]"), `${name} wrapper lost source label ${JSON.stringify(raw)}: ${out}`);
      assert.ok(!/org\/repo\.git|private\/team\/rules\.git|gitlab\.internal/.test(out), `${name} wrapper leaked path/host: ${out}`);
      assert.equal(clean(out), out, `${name} wrapper idempotent ${JSON.stringify(raw)}`);
      assert.ok(out.length <= 800, `${name} wrapper <=800`);
    }
  }
});

test("R142 v11 返工#2 [必修-1]: quote/JSON-wrapped apostrophe transport URLs stay zero-leak and idempotent", () => {
  const urls = [
    "ssh://alice:CANARYP'SS@github.com:443",
    "ssh://o'neil:CANARYP'SS@github.com:2222/org/repo.git",
    "ssh://alice:a'CANARYP'z@github.com:443/r.git",
    "https://o'neil:CANARYP'SS@github.com:443",
    "git+ssh://o'neil:CANARYP'SS@github.com:2222/org/repo.git",
  ];
  const wraps = [
    (x: string) => x,
    (x: string) => `'${x}'`,
    (x: string) => `"${x}"`,
    (x: string) => `\`${x}\``,
    (x: string) => `{"url":"${x}"}`,
    (x: string) => `clone '${x}' failed`,
  ];
  for (const [name, clean] of cleaners) {
    for (const u of urls) for (const w of wraps) {
      const raw = w(u);
      const out = clean(raw);
      assert.ok(!/CANARY|o'neil|'neil|deploy@/.test(out), `${name} leaked cred from ${JSON.stringify(raw)}: ${out}`);
      assert.equal(clean(out), out, `${name} idempotent ${JSON.stringify(raw)}`);
      assert.ok(out.length <= 800, `${name} <=800`);
    }
  }
});

test("R142 v11 返工#2 [守卫]: unquoted standalone SCP (246-R76) still [来源地址], not swallowed as e-mail", () => {
  for (const [name, clean] of cleaners) {
    assert.equal(clean("alice@fd12:3456:789a::1"), "[来源地址]", `${name} bare IPv6 SCP`);
    assert.equal(clean("contact alice@fd12:3456:789a::1 now"), "contact [来源地址] now", `${name} embedded SCP`);
    assert.equal(clean("git@host.example:org/repo.git"), "[来源地址]", `${name} SCP with path`);
  }
});