/**
 * R142 r6 (242-AE-r142 跨机终审 eedcb7e3 第二轮)：2 项阻断回归。
 *  修复引入（JSON 值塌缩）：删除 r4 "@..." 停车正则后，任意 @ 起始 JSON 字符串值被旧共享母版跨字段
 *    吞成非法 `[邮箱已隐藏]"}`。r6 架构根治：对可严格 JSON.parse 的完整 JSON 对象/数组（含日志行内嵌
 *    合法 JSON 块）逐个字符串值独立走完整脱敏管线（URL + secret-patterns + 共享母版），再按 JSON
 *    字符串安全转义外科式写回原位置——结构与邻字段 100% 合法完整，@scope/pkg / @alice 保留，
 *    @ghp_/@AKIA/@eyJ/@password=/@email 值内零明文、二遍幂等。严禁任何 "@..." 停车还原正则。
 *  必修安全（多 @ + 空白早停泄露）：撤销 r5「纯空白间隙即停」错误分支——只要同行后方仍存在可达的
 *    真实有效 @host（点分域名/IP/IPv6/localhost），无论单/多空格、TAB、/SECRET、/SECRET/TAIL、
 *    ?query、#hash 还是弱主机 @SS SECRET，一律合并遮蔽到最远有效 @host，0 明文泄露；独立正文保留
 *    只豁免非真实主机提及（npm @scope/pkg、裸 @username）、:443 端口后正文、跨行次行独立文本。
 * 全部主机、用户名与口令均为合成哨兵或公开示例。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanBridgeDetail, cleanDetail } from "../server/core-lifecycle.ts";

const CLEANERS = [
  ["cleanDetail", (value: string) => cleanDetail(value, [])],
  ["cleanBridgeDetail", (value: string) => cleanBridgeDetail(value, {})],
] as const;
const ALL = ["ssh", "git", "git+ssh", "ssh+git", "http", "https", "ws", "wss", "ftp"] as const;
const PUBLIC_TERMINAL = (scheme: string) => `${scheme}://github.com/org/repo.git`;
const PRIVATE_TERMINAL = (scheme: string) => `${scheme}://[REDACTED]@<INTERNAL_HOST>[路径已隐藏]`;

test("R142 r6 修复引入: JSON string values are redacted independently and written back legally (no parking regex)", () => {
  // @scope/pkg and bare @alice mentions survive inside legal JSON with adjacent fields intact.
  const mentionCases: Array<{ raw: string; field: string; value: string }> = [
    { raw: '{"error":"clone https://user:pass@github.com/org/repo.git failed","note":"@scope/pkg"}', field: "note", value: "@scope/pkg" },
    { raw: '{"next":"@alice"}', field: "next", value: "@alice" },
    { raw: '{"note":"@alice"}', field: "note", value: "@alice" },
    { raw: '{"error":"clone ssh://user:pass@github.com/org/repo.git failed","note":"@scope/pkg"}', field: "note", value: "@scope/pkg" },
  ];
  for (const { raw, field, value } of mentionCases) {
    for (const [name, clean] of CLEANERS) {
      const tag = `${name} [${raw.slice(0, 40)}]`;
      const first = clean(raw);
      let parsed: Record<string, string>;
      assert.doesNotThrow(() => { parsed = JSON.parse(first) as Record<string, string>; }, `${tag} must stay valid JSON: ${JSON.stringify(first)}`);
      assert.equal(parsed![field], value, `${tag} ${field} must be preserved: ${JSON.stringify(first)}`);
      assert.ok(!first.includes("user:pass") && !first.includes(":pass@"), `${tag} leaked credential: ${JSON.stringify(first)}`);
      assert.equal(clean(first), first, `${tag} must stay idempotent: first=${JSON.stringify(first)} second=${JSON.stringify(clean(first))}`);
    }
  }
  // The error field of the compound carrier is independently redacted to its canonical terminal.
  for (const [name, clean] of CLEANERS) {
    const first = clean('{"error":"clone https://user:pass@github.com/org/repo.git failed","note":"@scope/pkg"}');
    const parsed = JSON.parse(first) as { error?: string; note?: string };
    assert.equal(parsed.error, "clone https://github.com/org/repo.git failed", `${name} error terminal`);
    assert.equal(parsed.note, "@scope/pkg", `${name} note preserved`);
  }
  // Six @-secret carriers: zero plaintext inside the value, JSON stays legal, idempotent.
  const secretCases: Array<{ raw: string; forbidden: string[] }> = [
    { raw: '{"note":"@ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"}', forbidden: ["ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", "@ghp_"] },
    { raw: '{"note":"@AKIAIOSFODNN7EXAMPLE"}', forbidden: ["AKIAIOSFODNN7EXAMPLE", "@AKIA"] },
    { raw: '{"note":"@eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c"}', forbidden: ["eyJhbGciOiJIUzI1NiJ9", "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c", "@eyJ"] },
    { raw: '{"note":"@password=SUPERSECRETVALUE"}', forbidden: ["SUPERSECRETVALUE"] },
    { raw: '{"note":"@alice@example.com"}', forbidden: ["alice@example.com", "@alice"] },
    { raw: '{"error":"clone https://user:pass@github.com/org/repo.git failed","note":"@ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"}', forbidden: ["ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", "user:pass", ":pass@"] },
  ];
  for (const { raw, forbidden } of secretCases) {
    for (const [name, clean] of CLEANERS) {
      const tag = `${name} [${raw.slice(0, 40)}]`;
      const first = clean(raw);
      for (const fragment of forbidden) {
        assert.ok(!first.includes(fragment), `${tag} leaked ${JSON.stringify(fragment)}: ${JSON.stringify(first)}`);
      }
      assert.doesNotThrow(() => { JSON.parse(first); }, `${tag} must stay valid JSON: ${JSON.stringify(first)}`);
      assert.equal(clean(first), first, `${tag} must stay idempotent`);
    }
  }
  // Embedded legal JSON block inside a log line: prose format preserved, block redacted value-wise.
  for (const [name, clean] of CLEANERS) {
    const raw = 'fatal: {"error":"clone ssh://user:pass@github.com/org/repo.git failed","note":"@scope/pkg"} failed';
    const first = clean(raw);
    assert.ok(first.startsWith("fatal: ") && first.endsWith(" failed"), `${name} prose format preserved: ${JSON.stringify(first)}`);
    const block = first.slice("fatal: ".length, first.length - " failed".length);
    let parsed: { error?: string; note?: string };
    assert.doesNotThrow(() => { parsed = JSON.parse(block) as { error?: string; note?: string }; }, `${name} embedded block legal: ${JSON.stringify(first)}`);
    assert.equal(parsed!.error, "clone ssh://github.com/org/repo.git failed", `${name} embedded error terminal`);
    assert.equal(parsed!.note, "@scope/pkg", `${name} embedded note preserved`);
    assert.equal(clean(first), first, `${name} embedded idempotent`);
  }
  // Non-JSON log lines keep their format and the bare-URL rule (anti-regression).
  for (const [name, clean] of CLEANERS) {
    const raw = 'fatal: note "see ssh://user.name:CANARY"}SECRET TAIL@github.com/org/repo.git" failed';
    const first = clean(raw);
    assert.equal(first, 'fatal: note "see ssh://github.com/org/repo.git" failed', `${name} non-JSON log quote bare rule`);
    assert.equal(clean(first), first, `${name} non-JSON idempotent`);
  }
});

test("R142 r6 必修安全: multi-@ passwords with whitespace/TAB/query/hash gaps merge to the farthest real host across nine protocols", () => {
  const gaps: Array<{ gap: string; label: string }> = [
    { gap: "/SECRET ", label: "single-space" },
    { gap: "/SECRET  ", label: "double-space" },
    { gap: "/SECRET   ", label: "triple-space" },
    { gap: "/SECRET\t", label: "tab" },
    { gap: "/SECRET/TAIL ", label: "multi-segment-space" },
    { gap: "?SECRET ", label: "query-space" },
    { gap: "#SECRET ", label: "hash-space" },
  ];
  let n = 0;
  for (const scheme of ALL) {
    for (const [host, expectedBase] of [
      ["github.com", PUBLIC_TERMINAL(scheme)],
      ["gitlab.internal", PRIVATE_TERMINAL(scheme)],
    ] as const) {
      for (const { gap, label } of gaps) {
        const raw = `fatal: ${scheme}://user.name:CANARY@evil.example${gap}@${host}/org/repo.git failed`;
        const expected = `fatal: ${expectedBase} failed`;
        for (const [name, clean] of CLEANERS) {
          const tag = `${name} [${scheme}|${host}|${label}]`;
          const first = clean(raw);
          for (const fragment of ["CANARY", "SECRET", "TAIL", "user.name", "evil.example"]) {
            assert.ok(!first.includes(fragment), `${tag} leaked ${JSON.stringify(fragment)}: ${JSON.stringify(first)}`);
          }
          if (host === "gitlab.internal") assert.ok(!first.includes(host), `${tag} leaked private host: ${JSON.stringify(first)}`);
          assert.equal(first, expected, `${tag} must merge to the farthest real host`);
          assert.equal(clean(first), first, `${tag} must stay strictly idempotent`);
        }
        n += 1;
      }
      // Weak single-label host fragment @SS SECRET must also merge to the farthest real host.
      const weak = `fatal: ${scheme}://user.name:CANARY@SS SECRET @${host}/org/repo.git failed`;
      for (const [name, clean] of CLEANERS) {
        const tag = `${name} [${scheme}|${host}|weak-SS]`;
        const first = clean(weak);
        for (const fragment of ["CANARY", "SECRET", "user.name"]) {
          assert.ok(!first.includes(fragment), `${tag} leaked ${JSON.stringify(fragment)}: ${JSON.stringify(first)}`);
        }
        assert.equal(first, `fatal: ${expectedBase} failed`, `${tag} weak-host merge terminal`);
        assert.equal(clean(first), first, `${tag} weak-host idempotent`);
      }
      // Tight r3 form (no whitespace before the farthest @) keeps merging.
      const tight = `fatal: ${scheme}://user.name:CANARY@evil.example/SECRET TAIL@${host}/org/repo.git failed`;
      for (const [name, clean] of CLEANERS) {
        const tag = `${name} [${scheme}|${host}|tight]`;
        const first = clean(tight);
        for (const fragment of ["CANARY", "SECRET", "TAIL", "user.name", "evil.example"]) {
          assert.ok(!first.includes(fragment), `${tag} leaked ${JSON.stringify(fragment)}: ${JSON.stringify(first)}`);
        }
        assert.equal(first, `fatal: ${expectedBase} failed`, `${tag} tight terminal`);
        assert.equal(clean(first), first, `${tag} tight idempotent`);
      }
    }
  }
  assert.ok(n >= 126, `nine-protocol public/private gap matrix coverage ${n}`);
});

test("R142 r6 必修安全: only non-real-host mentions / next-line text are exempt; real @host after whitespace always merges", () => {
  const preserve: Array<[string, string]> = [
    ["https://user:pass@api.example.com @scope/pkg", "https://api.example.com @scope/pkg"],
    ["https://user:pass@api.example.com:443 @scope/pkg", "https://api.example.com:443 @scope/pkg"],
    ["ssh://user:pass@github.com mention @scope/pkg", "ssh://github.com mention @scope/pkg"],
    ["https://user:pass@api.example.com\n@scope/pkg", "https://api.example.com\n@scope/pkg"],
    ["ssh://user:pass@github.com/org/repo.git mention @scope/pkg in docs", "ssh://github.com/org/repo.git mention @scope/pkg in docs"],
    ["https://user:pass@api.example.com\n@github.com/other.git", "https://api.example.com\n@github.com/other.git"],
    ["https://user:pass@api.example.com/v1/path alice@example.com/path", "https://api.example.com/v1/path [邮箱已隐藏]"],
  ];
  for (const [raw, expected] of preserve) {
    for (const [name, clean] of CLEANERS) {
      const tag = `${name} [${raw.slice(0, 40)}]`;
      const first = clean(raw);
      assert.ok(!first.includes("user:pass") && !first.includes(":pass@"), `${tag} leaked credential: ${JSON.stringify(first)}`);
      assert.equal(first, expected, `${tag} must preserve the original host and independent prose`);
      assert.equal(clean(first), first, `${tag} must stay strictly idempotent`);
    }
  }
  // r6 contract change: a REAL dotted @host after whitespace is a password continuation, never prose.
  const merge: Array<[string, string]> = [
    ["https://user:pass@api.example.com @evil.example/foo", "https://evil.example/foo"],
    ["https://user:pass@api.example.com/v1/path @evil.example/foo", "https://evil.example/foo"],
  ];
  for (const [raw, expected] of merge) {
    for (const [name, clean] of CLEANERS) {
      const tag = `${name} [merge ${raw.slice(0, 40)}]`;
      const first = clean(raw);
      assert.ok(!first.includes("user:pass") && !first.includes(":pass@"), `${tag} leaked credential: ${JSON.stringify(first)}`);
      assert.equal(first, expected, `${tag} real @host after whitespace must merge`);
      assert.equal(clean(first), first, `${tag} merge idempotent`);
    }
  }
});