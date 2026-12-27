/**
 * R142 r10 plugin regression pins — red on c97c9e83 (r9 fast-path gates), green on the exact
 * bf6a303a (r8) core-lifecycle.ts restoration. Synthetic CANARY sentinels only.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanDetail } from "../server/core-lifecycle.ts";

test("R142 r10 finding #2: adjacent credentialed query URL never merges with the following private VCS URL or re-exposes its private path", () => {
  const cases: Array<{ raw: string; expected: string }> = [
    {
      raw: "https://u:p@example.com/a?x=1,git+ssh://git@gitlab.internal/private/team/rules.git",
      expected: "https://example.com/a",
    },
    {
      raw: "https://u:p@example.com/a?x=1,ssh+git://git@gitlab.internal/private/team/rules.git",
      expected: "https://example.com/a",
    },
    {
      raw: "https://u:p@example.com/a?token=CANARYQUERY,ssh://deploy:CANARYPASS@gitlab.internal/private/team/rules.git",
      expected: "https://example.com/a",
    },
  ];
  for (const { raw, expected } of cases) {
    const out = cleanDetail(raw, []);
    assert.equal(out, expected, `r8 full preprocessing output differs for ${JSON.stringify(raw)}`);
    assert.doesNotMatch(out, /CANARY|gitlab\.internal|\/private|team\/rules/i, `merged private VCS path leaked: ${out}`);
    assert.equal(cleanDetail(out, []), out, "idempotent");
  }
  // r8 keeps an independent adjacent public URL instead of folding it into the first query.
  const adjacentPublic = "https://u:p@example.com/a?x=1,https://github.com/org/repo.git";
  assert.equal(cleanDetail(adjacentPublic, []), "https://example.com/a,https://github.com/org/repo.git");
});

test("R142 r10 finding #3: non-canonical backslash URL shapes stay byte-equivalent to r8 full sanitizeEmbeddedUrls", () => {
  const cases: Array<{ raw: string; expected: string }> = [
    { raw: "http:\\\\host\\x plain", expected: "[来源地址]:<PATH>" },
    { raw: "https:\\\\host\\x plain", expected: "[来源地址]:<PATH>" },
    { raw: "ws:\\\\host\\x plain", expected: "[来源地址]:<PATH>" },
    { raw: "see http:\\\\10.0.0.1\\private\\secret plain now", expected: "see [来源地址]:<PATH>" },
  ];
  for (const { raw, expected } of cases) {
    const out = cleanDetail(raw, []);
    assert.equal(out, expected, `r9 gated sanitize output is not equivalent to r8 full processing for ${JSON.stringify(raw)}`);
    assert.equal(cleanDetail(out, []), out, "idempotent");
  }
});
