/**
 * R142 v11 返工#3 [必修-1] regression: rework#2's backward quote/JSON heuristic mis-read raw userinfo
 * quotes adjacent to `=` `(` `,` `:` (e.g. ssh://alice:a="CANARYP"z@github.com:443) as new string starts,
 * stopped the walk early and chopped the URL tail, leaking CANARYP. The fix retires the backward walk for
 * a LEFT-TO-RIGHT single-pass lexical split: `scheme://...` URL spans are consumed verbatim (never
 * SCP-scanned; bare URL ends only at whitespace/EOS, a quote-opened URL also at the SAME quote followed by
 * EOS/whitespace/, } ] ) >), and SCP_REPLACE_RE runs only on non-URL text. These cases lock the structural
 * char x quote userinfo matrix, cross-field JSON (URL whole + remote SCP [来源地址]), and the standalone guard.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanDetail, cleanBridgeDetail } from "../server/core-lifecycle.ts";

const cleaners = [
  ["cleanDetail", (x: string) => cleanDetail(x, [])],
  ["cleanBridgeDetail", (x: string) => cleanBridgeDetail(x, {})],
] as const;

test("R142 v11 返工#3 [必修-1]: raw userinfo quotes adjacent to = ( , : never chop the transport URL (left-to-right lexical scan)", () => {
  const schemes = ["ssh", "git", "https", "git+ssh"];
  const structs = ["=", "(", ",", ":"];
  const quotes = ['"', "'", "`"];
  const hosts = ["github.com:443", "github.com:443/r.git"];
  const wraps = [
    (x: string) => x,
    (x: string) => `'${x}'`,
    (x: string) => `"${x}"`,
    (x: string) => `\`${x}\``,
    (x: string) => `{"url":"${x}"}`,
  ];
  for (const [name, clean] of cleaners) {
    for (const s of schemes) for (const st of structs) for (const q of quotes) for (const h of hosts) for (const w of wraps) {
      const raw = w(`${s}://alice:a${st}${q}CANARYP${q}z@${h}`);
      const out = clean(raw);
      assert.ok(!/CANARY/.test(out), `${name} leaked CANARY from ${JSON.stringify(raw)}: ${out}`);
      assert.equal(clean(out), out, `${name} idempotent ${JSON.stringify(raw)}`);
      assert.ok(out.length <= 800, `${name} <=800`);
    }
  }
});

test("R142 v11 返工#3 [必修-1]: cross-field JSON keeps the URL whole and labels the remote SCP [来源地址] with zero private-path echo", () => {
  const cases = [
    `{"url":"ssh://alice:a='CANARYP'z@github.com:443","remote":"deploy@gitlab.internal:private/team/rules.git"}`,
    `{"url":"ssh://alice:a="CANARYP"z@github.com:443","remote":"git@github.com:org/repo.git"}`,
    `{"url":"https://x.com","remote":"git@github.com:org/repo.git"}`,
  ];
  for (const [name, clean] of cleaners) {
    for (const raw of cases) {
      const out = clean(raw);
      assert.ok(!/CANARY/.test(out), `${name} leaked CANARY: ${out}`);
      assert.ok(!/private\/team\/rules\.git|org\/repo\.git|gitlab\.internal/.test(out), `${name} leaked path/host: ${out}`);
      assert.ok(out.includes("[来源地址]"), `${name} remote not labelled: ${out}`);
      assert.equal(clean(out), out, `${name} idempotent`);
      assert.ok(out.length <= 800, `${name} <=800`);
    }
  }
});

test("R142 v11 返工#3 [守卫]: standalone SCP (quoted/JSON/bare) still [来源地址], not swallowed as e-mail", () => {
  for (const [name, clean] of cleaners) {
    assert.equal(clean("'git@github.com:org/repo.git'"), "'[来源地址]'", `${name} single-quoted SCP`);
    assert.equal(clean('{"remote":"git@github.com:org/repo.git"}'), '{"remote":"[来源地址]"}', `${name} JSON SCP`);
    assert.equal(clean("`git@github.com:org/repo.git`"), "`[来源地址]`", `${name} backtick SCP`);
    assert.equal(clean("git@host.example:org/repo.git"), "[来源地址]", `${name} bare SCP`);
    assert.equal(clean("alice@fd12:3456:789a::1"), "[来源地址]", `${name} bare IPv6 SCP (246-R76)`);
  }
});