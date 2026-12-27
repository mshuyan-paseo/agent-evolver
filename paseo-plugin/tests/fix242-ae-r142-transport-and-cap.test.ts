/**
 * R142 (AE-242A4-01 & AE-242A4-03): 插件 cleanDetail / cleanBridgeDetail 默认拒绝凭据防漏与 800 字硬上限回归。
 * 覆盖：
 *  - AE-242A4-01: 4 种传输协议 (ssh/git/git+ssh/ssh+git) × 带点用户名 × 密码分隔符 (/ ? # " 空格 TAB <) + JSON 包裹；
 *  - SH-242A4-01 (插件出口): https/ws 含原始空格、`?`、`/` 密码经 cleanDetail 零前缀残留；
 *  - AE-242A4-03: 公网长路径 SSH/Git URL 回填后严格 ≤800 字、含 `…`、占位符原子不截断（先脱敏后截断）、二轮幂等。
 * 所有密钥均为合成 CANARY 哨兵。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanBridgeDetail, cleanDetail } from "../server/core-lifecycle.ts";

test("R142 [AE-242A4-01]: transport URL passwords with delimiters and dotted usernames never leak prefixes in cleanDetail or cleanBridgeDetail", () => {
  // Exact repros from report-242-A4.md
  const exactRepros: Array<{ raw: string; forbidden: string[] }> = [
    { raw: "fatal: ssh://user.name:CANARYP/SS@github.com/org/repo.git failed", forbidden: ["CANARYP", "/SS"] },
    { raw: "fatal: ssh://first.last:S3cr3t-part?rest@gitlab.internal/org/repo.git failed", forbidden: ["S3cr3t", "part", "rest"] },
    { raw: "fatal: git+ssh://a.b:CANARYP#SECRET@github.com/org/repo.git failed", forbidden: ["CANARYP", "SECRET"] },
    { raw: "fatal: ssh://a.b:CANARYP SS@github.com/org/repo.git failed", forbidden: ["CANARYP", " SS"] },
    { raw: '{"error":"ssh://a.b:CANARYP/SECRET@github.com/org/repo.git"}', forbidden: ["CANARYP", "SECRET"] },
  ];
  for (const { raw, forbidden } of exactRepros) {
    for (const [label, fn] of [
      ["cleanDetail", (s: string) => cleanDetail(s, [])],
      ["cleanBridgeDetail", (s: string) => cleanBridgeDetail(s, {})],
    ] as const) {
      const out1 = fn(raw);
      const out2 = fn(out1);
      for (const token of forbidden) {
        assert.ok(!out1.includes(token), `${label} leaked ${JSON.stringify(token)} for ${JSON.stringify(raw)} -> ${JSON.stringify(out1)}`);
      }
      assert.equal(out2, out1, `${label} must be idempotent for ${JSON.stringify(raw)}: ${JSON.stringify(out1)} vs ${JSON.stringify(out2)}`);
    }
  }

  // Full 4-scheme × dotted-username × 7-delimiter matrix
  const schemes = ["ssh", "git", "git+ssh", "ssh+git"];
  const users = ["user.name", "first.last", "a.b", "svc.git"];
  const delims = ["/", "?", "#", '"', " ", "\t", "<"];
  for (const scheme of schemes) {
    for (const user of users) {
      for (const delim of delims) {
        const raw = `fatal: ${scheme}://${user}:CANARYPRE${delim}CANARYSUF@github.com/org/repo.git failed`;
        const out1 = cleanDetail(raw, []);
        const out2 = cleanDetail(out1, []);
        assert.ok(!out1.includes("CANARYPRE"), `leaked CANARYPRE for ${JSON.stringify(raw)} -> ${JSON.stringify(out1)}`);
        assert.ok(!out1.includes("CANARYSUF"), `leaked CANARYSUF for ${JSON.stringify(raw)} -> ${JSON.stringify(out1)}`);
        assert.equal(out2, out1, `not idempotent for ${JSON.stringify(raw)} -> ${JSON.stringify(out1)} vs ${JSON.stringify(out2)}`);
      }
    }
  }

  // SH-242A4-01 plugin exit coverage: raw-space / ? / / passwords in https & ws URLs
  const webRepros = [
    "send failed https://alice:CANARYP SS@github.com/org/repo.git",
    "send failed https://alice:CANARYP?SS@github.com/org/repo.git",
    "send failed https://alice:CANARYP/SS@github.com/org/repo.git",
    "send failed ws://alice:CANARYP SS@example.com/ws",
  ];
  for (const raw of webRepros) {
    const out1 = cleanDetail(raw, []);
    const out2 = cleanDetail(out1, []);
    assert.ok(!out1.includes("CANARYP"), `plugin cleanDetail leaked CANARYP for ${JSON.stringify(raw)} -> ${JSON.stringify(out1)}`);
    assert.equal(out2, out1, `plugin cleanDetail not idempotent for ${JSON.stringify(raw)}`);
  }

  // Regression guard: whitelisted public transport URL and private host behavior stay intact
  assert.equal(cleanDetail("fatal: ssh://git@github.com/org/repo.git failed", []), "fatal: ssh://git@github.com/org/repo.git failed");
  assert.equal(
    cleanDetail("fatal: ssh://deploy@gitlab.internal/org/repo.git failed", []),
    "fatal: ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
  );
});

test("R142 [AE-242A4-03]: public SSH/Git long-path restoration respects strict 800-char cap with atomic placeholder preservation and idempotence", () => {
  const longPath = "abc/".repeat(500);
  const schemes = ["ssh", "git", "git+ssh", "ssh+git"];
  for (const scheme of schemes) {
    const raw = `fatal: ${scheme}://git@github-example.com/org/${longPath} failed`;
    const out1 = cleanDetail(raw, []);
    const out2 = cleanDetail(out1, []);
    assert.ok(out1.length <= 800, `${scheme} exceeded 800 chars: got ${out1.length}`);
    assert.ok(out1.endsWith("…"), `${scheme} must end with ellipsis: ${JSON.stringify(out1.slice(-20))}`);
    assert.equal(out2, out1, `${scheme} capped output must be strictly idempotent`);
  }

  // Multi-token cumulative overflow (>800 chars) across multiple public transport URLs
  const multiRaw = Array.from({ length: 12 }, (_, idx) => `ssh://git@github-example.com/org/repo-${idx}/${"seg/".repeat(25)}`).join(" ");
  const multi1 = cleanDetail(multiRaw, []);
  const multi2 = cleanDetail(multi1, []);
  assert.ok(multi1.length <= 800, `multi-token exceeded 800 chars: got ${multi1.length}`);
  assert.ok(multi1.endsWith("…"), "multi-token must end with ellipsis");
  assert.equal(multi2, multi1, "multi-token capped output must be strictly idempotent");

  // Atomic placeholder boundary tests: sweep prefix lengths so `[REDACTED]` and `<INTERNAL_HOST>`
  // straddle the 799-char truncation boundary — NEVER emit a half-cut placeholder or leak secrets.
  for (let pad = 760; pad <= 799; pad += 1) {
    const prefix = "x".repeat(pad) + " ";
    const withToken = `${prefix}ssh://git@github-example.com/org/ghp_1234567890abcdef1234567890abcdef1234/repo.git tail`;
    const r1 = cleanDetail(withToken, []);
    assert.ok(r1.length <= 800, `pad=${pad} token exceeded 800: ${r1.length}`);
    assert.ok(!r1.includes("ghp_"), `pad=${pad} leaked ghp_ token`);
    // Ensure no half-cut `[REDACTED]` (e.g. `[RED…`)
    assert.ok(!/\[(?:R(?:E(?:D(?:A(?:C(?:T(?:E(?:D)?)?)?)?)?)?)?)…$/.test(r1), `pad=${pad} cut [REDACTED] in half: ${JSON.stringify(r1.slice(-24))}`);
    assert.equal(cleanDetail(r1, []), r1, `pad=${pad} token not idempotent`);

    const withInternal = `${prefix}ssh://deploy@gitlab.internal/secret/team/repo.git tail`;
    const i1 = cleanDetail(withInternal, []);
    assert.ok(i1.length <= 800, `pad=${pad} internal exceeded 800: ${i1.length}`);
    assert.ok(!i1.includes("gitlab.internal") && !i1.includes("secret/team"), `pad=${pad} leaked private host/path`);
    assert.ok(!/<[A-Z_]*…$/.test(i1), `pad=${pad} cut <INTERNAL_HOST> in half: ${JSON.stringify(i1.slice(-24))}`);
    assert.ok(!/\[路径[^\]]*…$/.test(i1), `pad=${pad} cut [路径已隐藏] in half: ${JSON.stringify(i1.slice(-24))}`);
    assert.equal(cleanDetail(i1, []), i1, `pad=${pad} internal not idempotent`);
  }
});
