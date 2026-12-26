/**
 * R142 r5 (242-AE-r142 极简架构收口)：家-pc 独立审查 eedcb7e3 指出的全部 4 项阻断回归。
 *  修复引入 #1（高安全）：彻底删除 r4 的 JSON `"@..."` 停车/还原机制——已命中的高危凭据
 *    （GitHub token / AWS key / JWT / password= / 邮箱）绝不允许被恢复成明文；JSON 字段边界
 *    只由外层 JSON 字符串引号词法在 URL 扫描阶段精确止步，绝不靠事后停车还原。
 *  修复引入 #2（高安全）：撤销 r4「前一个 @host 带路径尾且下一 @ 前有空白即停止」错误分支——
 *    `CANARY@evil.example/SECRET TAIL @github.com/org/repo.git` 必须继续合并脱敏到最远有效
 *    @host，9 协议公/私网零明文泄露。
 *  必修 #1（安全残留）：严格收紧 inOuterJsonShell——仅当 scheme:// 位于真实 JSON 字符串值
 *    外壳（"<key>"\s*:\s*" 或 [\[,]\s*" 容器内开引号）才启用闭合引号停点；普通英文日志引号
 *    `fatal: "ssh://..."` / `fatal: note "see ssh://..."` 按裸 URL 规则整段脱敏，零泄露。
 *  必修 #2（功能残留）：完整合法凭据 URL 后空白直接紧跟的独立 `@scope/pkg` / 次行 `@scope/pkg` /
 *    `mention @scope/pkg` / `@evil.example/foo` 绝不误吞，原公网 URL 主机完整保留。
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

test('R142 r5 修复引入#1: JSON "@..." parking never restores high-risk credentials to plaintext', () => {
  const cases: Array<{ raw: string; forbidden: string[] }> = [
    { raw: '{"note":"@ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"}', forbidden: ["ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", "@ghp_"] },
    { raw: '{"note":"@AKIAIOSFODNN7EXAMPLE"}', forbidden: ["AKIAIOSFODNN7EXAMPLE", "@AKIA"] },
    { raw: '{"note":"@eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c"}', forbidden: ["eyJhbGciOiJIUzI1NiJ9", "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c", "@eyJ"] },
    { raw: '{"val":"@password=SUPERSECRETVALUE"}', forbidden: ["SUPERSECRETVALUE"] },
    { raw: '{"contact":"@alice@example.com"}', forbidden: ["alice@example.com", "@alice"] },
    { raw: 'see "@ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789" here', forbidden: ["ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", "@ghp_"] },
  ];
  for (const { raw, forbidden } of cases) {
    for (const [name, clean] of CLEANERS) {
      const tag = `${name} [${raw.slice(0, 32)}]`;
      const first = clean(raw);
      for (const fragment of forbidden) {
        assert.ok(!first.includes(fragment), `${tag} leaked ${JSON.stringify(fragment)}: ${JSON.stringify(first)}`);
      }
      assert.equal(clean(first), first, `${tag} must stay idempotent: first=${JSON.stringify(first)} second=${JSON.stringify(clean(first))}`);
    }
  }
  // No parking/restore regex anywhere: r6 redacts each JSON string value through the full pipeline
  // and writes it back legally, so a bare `@mention` value survives inside valid JSON with adjacent
  // fields intact, while a BARE prose mention outside any JSON carrier stays untouched.
  for (const [name, clean] of CLEANERS) {
    const carrier = clean('{"note":"@scope/pkg"}');
    let parsed: { note?: string };
    assert.doesNotThrow(() => { parsed = JSON.parse(carrier) as { note?: string }; }, `${name} JSON @mention carrier must stay valid: ${JSON.stringify(carrier)}`);
    assert.equal(parsed!.note, "@scope/pkg", `${name} JSON @mention value preserved legally: ${JSON.stringify(carrier)}`);
    assert.equal(clean(carrier), carrier, `${name} JSON @mention carrier must stay idempotent`);
    const bare = clean("see @scope/pkg in docs");
    assert.equal(bare, "see @scope/pkg in docs", `${name} bare prose @scope/pkg must stay untouched`);
  }
});

test("R142 r5 修复引入#2: multi-@ password with whitespace before the farthest @host merges with zero leak across nine protocols", () => {
  let n = 0;
  for (const scheme of ALL) {
    for (const [host, expectedBase] of [
      ["github.com", PUBLIC_TERMINAL(scheme)],
      ["gitlab.internal", PRIVATE_TERMINAL(scheme)],
    ] as const) {
      // r5 canonical: raw space between the password words and the farthest valid @host.
      const raw = `fatal: ${scheme}://user.name:CANARY@evil.example/SECRET TAIL @${host}/org/repo.git failed`;
      const expected = `fatal: ${expectedBase} failed`;
      for (const [name, clean] of CLEANERS) {
        const tag = `${name} [${scheme}|${host}|spaced-multi-at]`;
        const first = clean(raw);
        for (const fragment of ["CANARY", "SECRET", "TAIL", "user.name", "evil.example"]) {
          assert.ok(!first.includes(fragment), `${tag} leaked ${JSON.stringify(fragment)}: ${JSON.stringify(first)}`);
        }
        if (host === "gitlab.internal") assert.ok(!first.includes(host), `${tag} leaked private host: ${JSON.stringify(first)}`);
        assert.equal(first, expected, `${tag} must merge to the farthest valid host`);
        assert.equal(clean(first), first, `${tag} must stay strictly idempotent`);
      }
      // r3 canonical (no space before the farthest @) must keep merging as well.
      const tight = `fatal: ${scheme}://user.name:CANARY@evil.example/SECRET TAIL@${host}/org/repo.git failed`;
      for (const [name, clean] of CLEANERS) {
        const tag = `${name} [${scheme}|${host}|tight-multi-at]`;
        const first = clean(tight);
        for (const fragment of ["CANARY", "SECRET", "TAIL", "user.name", "evil.example"]) {
          assert.ok(!first.includes(fragment), `${tag} leaked ${JSON.stringify(fragment)}: ${JSON.stringify(first)}`);
        }
        assert.equal(first, expected, `${tag} tight multi-at terminal`);
        assert.equal(clean(first), first, `${tag} tight multi-at idempotent`);
      }
      n += 1;
    }
  }
  assert.ok(n >= 18, `nine-protocol public/private spaced multi-at coverage ${n}`);
});

test("R142 r5 必修#1: ordinary log quotes are not JSON shells; real JSON value shells still stop at the closing quote", () => {
  for (const scheme of ALL) {
    const publicTerminal = PUBLIC_TERMINAL(scheme);
    // `fatal: "` is NOT a legal JSON key/value opening (no quoted "<key>": before the colon).
    const colonQuote = `fatal: "${scheme}://user.name:CANARY"}SECRET TAIL@github.com/org/repo.git" failed`;
    // `note "see ...` is an ordinary log quote with prose before the scheme.
    const noteSee = `fatal: note "see ${scheme}://user.name:CANARY"}SECRET TAIL@github.com/org/repo.git" failed`;
    for (const [name, clean] of CLEANERS) {
      for (const [label, raw, expected] of [
        ["fatal-colon-quote", colonQuote, `fatal: "${publicTerminal}" failed`],
        ["note-see-quote", noteSee, `fatal: note "see ${publicTerminal}" failed`],
      ] as const) {
        const tag = `${name} [${scheme}|${label}]`;
        const first = clean(raw);
        for (const fragment of ["CANARY", "SECRET", "TAIL", "user.name"]) {
          assert.ok(!first.includes(fragment), `${tag} leaked ${JSON.stringify(fragment)}: ${JSON.stringify(first)}`);
        }
        assert.equal(first, expected, `${tag} bare-URL rule must mask the whole password`);
        assert.equal(clean(first), first, `${tag} must stay strictly idempotent`);
      }
    }
  }
  // Positive: REAL JSON object/array value shells still truncate at the matching closing quote and
  // never cross fields (URL directly after the opening quote, and prose-prefixed values alike).
  for (const scheme of ALL) {
    const publicTerminal = PUBLIC_TERMINAL(scheme);
    const shells: Array<{ raw: string; field: string; value: string }> = [
      { raw: `{"url":"${scheme}://user:pass@github.com/org/repo.git","next":"keep"}`, field: "url", value: publicTerminal },
      { raw: `{"error":"clone ${scheme}://user:pass@github.com/org/repo.git failed","next":"keep"}`, field: "error", value: `clone ${publicTerminal} failed` },
    ];
    for (const { raw, field, value } of shells) {
      for (const [name, clean] of CLEANERS) {
        const tag = `${name} [${scheme}|json-shell|${field}]`;
        const first = clean(raw);
        let parsed: Record<string, string>;
        assert.doesNotThrow(() => { parsed = JSON.parse(first) as Record<string, string>; }, `${tag} must stay valid JSON: ${JSON.stringify(first)}`);
        assert.equal(parsed![field], value, `${tag} JSON value terminal`);
        assert.equal(parsed!.next, "keep", `${tag} adjacent field must not be swallowed: ${JSON.stringify(first)}`);
        assert.ok(!first.includes("user:pass") && !first.includes(":pass@"), `${tag} leaked credential: ${JSON.stringify(first)}`);
        assert.equal(clean(first), first, `${tag} must stay idempotent`);
      }
    }
    const arrayRaw = `["${scheme}://user:pass@github.com/org/repo.git","keep"]`;
    for (const [name, clean] of CLEANERS) {
      const tag = `${name} [${scheme}|json-array-shell]`;
      const first = clean(arrayRaw);
      let parsed: string[];
      assert.doesNotThrow(() => { parsed = JSON.parse(first) as string[]; }, `${tag} must stay valid JSON: ${JSON.stringify(first)}`);
      assert.equal(parsed![0], publicTerminal, `${tag} array item terminal`);
      assert.equal(parsed![1], "keep", `${tag} adjacent array item must not be swallowed`);
      assert.equal(clean(first), first, `${tag} must stay idempotent`);
    }
  }
});

test("R142 r5 必修#2: a complete credential URL followed by whitespace + independent @scope/@host is never over-merged", () => {
  const cases: Array<[string, string]> = [
    ["https://user:pass@api.example.com @scope/pkg", "https://api.example.com @scope/pkg"],
    ["https://user:pass@api.example.com:443 @scope/pkg", "https://api.example.com:443 @scope/pkg"],
    ["ssh://user:pass@github.com mention @scope/pkg", "ssh://github.com mention @scope/pkg"],
    ["https://user:pass@api.example.com\n@scope/pkg", "https://api.example.com\n@scope/pkg"],
  ];
  for (const [raw, expected] of cases) {
    for (const [name, clean] of CLEANERS) {
      const tag = `${name} [${raw.slice(0, 40)}]`;
      const first = clean(raw);
      assert.ok(!first.includes("user:pass") && !first.includes(":pass@"), `${tag} leaked credential: ${JSON.stringify(first)}`);
      assert.equal(first, expected, `${tag} must preserve the original credential URL host and the independent token`);
      assert.equal(clean(first), first, `${tag} must stay strictly idempotent: first=${JSON.stringify(first)} second=${JSON.stringify(clean(first))}`);
    }
  }
});
