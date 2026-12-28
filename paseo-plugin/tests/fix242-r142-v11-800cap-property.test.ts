/**
 * R142 v11 规则二 性质测试（复审 probe-ae3 构造）：混合公/私 transport token + 行末裸 authority 的长串，
 * n 取 24..60 步长 3，真正让首轮输出触顶 800 字。断言：首轮 ≤800、零泄露、且 clean(clean(x))===clean(x)
 * 强幂等（必修-7：截断标记 `…` 前的半个 transport token 必须被识别为已截断终态，不得二轮再规整/扩张）。
 * 全部主机/密钥为合成哨兵或公开示例。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanBridgeDetail, cleanDetail } from "../server/core-lifecycle.ts";

const CLEANERS = [
  ["cleanDetail", (value: string) => cleanDetail(value, [])],
  ["cleanBridgeDetail", (value: string) => cleanBridgeDetail(value, {})],
] as const;

const buildMixed = (n: number): string => Array.from({ length: n }, (_, i) =>
    i % 4 === 0 ? `ssh://git@github-example.com/org/r-${i}/` + "abc/".repeat(80)
  : i % 4 === 1 ? `git+ssh://deploy:CANARYP@github.com/org/r-${i}.git`
  : i % 4 === 2 ? `ssh://git@gitlab.internal/private/r-${i}/x`
  :               `https://github.com:443\n@alice-${i}`).join(" ");

test("R142 v11 规则二 probe-ae3: mixed long strings hit the 800 cap on first pass, zero-leak, strongly idempotent", () => {
  let capped = 0;
  for (let n = 24; n <= 60; n += 3) {
    const raw = buildMixed(n);
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      assert.ok(first.length <= 800, `${name} n=${n} first pass exceeded 800: ${first.length}`);
      for (const secret of ["CANARYP", "gitlab.internal", "deploy@", "/private/r-", "abc/abc/"]) {
        assert.ok(!first.includes(secret), `${name} n=${n} leaked ${JSON.stringify(secret)}: ${JSON.stringify(first.slice(-120))}`);
      }
      const second = clean(first);
      assert.equal(second, first, `${name} n=${n} truncated-terminal not strongly idempotent: len ${first.length}->${second.length}`);
      if (first.length === 800) capped += 1;
    }
  }
  // The construction must genuinely reach the cap (the old 515-char multi-token case never did).
  assert.ok(capped > 0, `probe-ae3 construction never reached the 800 cap (capped=${capped})`);
});

test("R142 v11 规则二 必修-7: a half transport token immediately before the truncation marker is a terminal", () => {
  for (const [name, clean] of CLEANERS) {
    for (const tail of ["git+ssh://g…", "ssh://git@github.com/org/r…", "git+ssh://deploy:CANARYP@github.com/org/r-23.git…"]) {
      const input = `prefix ${tail}`;
      const first = clean(input);
      assert.equal(clean(first), first, `${name} half-token before … must be idempotent: ${JSON.stringify(input)}`);
      assert.ok(first.length <= 800, `${name} exceeded 800 for ${JSON.stringify(input)}`);
    }
  }
});

test("R142 v11 规则二 必修-5/8: password with leading space/TAB after colon or an apostrophe is fully masked by the master (no AE pre-split)", () => {
  const cases: Array<{ raw: string; expected: string }> = [
    { raw: "fatal: ssh://alice: CANARYP SS@github.com/org/repo.git failed", expected: "fatal: ssh://[REDACTED]@github.com/org/repo.git failed" },
    { raw: "fatal: ssh://alice:\tCANARYP SS@github.com/org/repo.git failed", expected: "fatal: ssh://[REDACTED]@github.com/org/repo.git failed" },
    { raw: "fatal: git+ssh://alice: CANARYP SS@github.com/org/repo.git failed", expected: "fatal: git+ssh://[REDACTED]@github.com/org/repo.git failed" },
    { raw: "fatal: git://alice: CANARYP SS@github.com/org/repo.git failed", expected: "fatal: git://[REDACTED]@github.com/org/repo.git failed" },
    { raw: "fatal: ssh+git://alice: CANARYP SS@github.com/org/repo.git failed", expected: "fatal: ssh+git://[REDACTED]@github.com/org/repo.git failed" },
    { raw: "fatal: ssh://alice:CANARY'PASS@github.com/org/repo.git failed", expected: "fatal: ssh://[REDACTED]@github.com/org/repo.git failed" },
    { raw: "fatal: git+ssh://alice:CANARY'PASS@github.com/org/repo.git failed", expected: "fatal: git+ssh://[REDACTED]@github.com/org/repo.git failed" },
  ];
  for (const { raw, expected } of cases) {
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      assert.ok(!first.includes("CANARYP") && !first.includes("CANARY'PASS"), `${name} leaked password for ${JSON.stringify(raw)}: ${JSON.stringify(first)}`);
      assert.equal(first, expected, `${name} 必修-5/8 output for ${JSON.stringify(raw)}`);
      assert.ok(first.endsWith(" failed"), `${name} lost tail for ${JSON.stringify(raw)}`);
      assert.equal(clean(first), first, `${name} 必修-5/8 idempotent for ${JSON.stringify(raw)}`);
    }
  }
});
