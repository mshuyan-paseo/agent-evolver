/**
 * 240-G-neon r3 (R100+R98 止损升级最终封箱): 插件传输层与行末 URL 脱敏根治回归。
 * 覆盖：
 *  - 必修 1：移除行末整条 URL 绕过 R98 母版的哨兵旁路，确保行末 query/path/email/AWS/PAT/CRLF/尾随换行全脱敏且首二轮幂等；
 *  - 必修 3：`classifyTransportHost` 尾点 FQDN/私网 IP、8-hextet IPv6 展开（hex/dotted IPv4-mapped、展开回环、ULA/link-local/::/fec0）与非常规 IPv4 简写/八进制/十六进制/保留段统一判私网；
 *  - 可选 1：`TRANSPORT_TERMINAL_RE` 补充结束边界，防止占位符前缀注入透传路径或查询后缀。
 * 全部主机与密钥均为合成哨兵或公开示例。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanBridgeDetail, cleanDetail } from "../server/core-lifecycle.ts";

const CLEANERS = [
  ["cleanDetail", (value: string) => cleanDetail(value, [])],
  ["cleanBridgeDetail", (value: string) => cleanBridgeDetail(value, {})],
] as const;
const TOKEN = "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const AWS_KEY = "AKIAIOSFODNN7EXAMPLE";

test("240-G-neon-r3 [必修1]: line-end URLs never bypass R98 redaction (query/path tokens, AWS keys, emails, CRLF, trailing LF) and stay strictly idempotent", () => {
  const cases: Array<{ raw: string; expected: string; forbidden: string[] }> = [
    {
      raw: `https://api.example.com/v1?token=${TOKEN}\nnext line`,
      expected: "https://api.example.com/v1\nnext line",
      forbidden: [TOKEN, "ghp_", "token="],
    },
    {
      raw: `https://api.example.com/v1?token=CANARYQUERY\r\nnext line`,
      expected: "https://api.example.com/v1\nnext line",
      forbidden: ["CANARYQUERY", "token="],
    },
    {
      raw: `https://github.com/org/${TOKEN}/rules.git\nnext line`,
      expected: "https://github.com/org/[REDACTED]/rules.git\nnext line",
      forbidden: [TOKEN, "ghp_"],
    },
    {
      raw: "https://example.com/org/alice@example.com/rules.git\nnext line",
      expected: "https:[邮箱已隐藏]\nnext line",
      forbidden: ["alice@example.com", "alice"],
    },
    {
      raw: `https://example.com/path?token=${AWS_KEY}\nnext line`,
      expected: "https://example.com/path\nnext line",
      forbidden: [AWS_KEY, "AKIA", "token="],
    },
    {
      raw: "https://example.com/path?token=CANARYQUERY\n",
      expected: "https://example.com/path",
      forbidden: ["CANARYQUERY", "token="],
    },
    {
      raw: "https://example.com/path?token=CANARYQUERY\n@alice",
      expected: "https://example.com/path\n@alice",
      forbidden: ["CANARYQUERY", "token="],
    },
    {
      raw: "https://gitlab.internal\n@alice",
      // R142 v11 规则一: line-end bare authority + next-line @ -> masked, never merged.
      expected: "https://[REDACTED]\n@alice",
      forbidden: ["gitlab.internal"],
    },
    {
      raw: "https://10.0.0.1\n@alice",
      expected: "https://[REDACTED]\n@alice",
      forbidden: ["10.0.0.1"],
    },
    {
      raw: "x".repeat(700) + ` https://api.example.com/v1?token=${TOKEN}\nnext`,
      expected: "[REDACTED] https://api.example.com/v1\nnext",
      forbidden: [TOKEN, "ghp_", "token="],
    },
  ];
  for (const { raw, expected, forbidden } of cases) {
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      for (const frag of forbidden) {
        assert.ok(!first.includes(frag), `${name} leaked ${JSON.stringify(frag)} for ${JSON.stringify(raw)}: ${JSON.stringify(first)}`);
      }
      assert.equal(first, expected, `${name} first pass for ${JSON.stringify(raw)}`);
      const second = clean(first);
      assert.equal(second, first, `${name} non-idempotent for ${JSON.stringify(raw)}: first=${JSON.stringify(first)} second=${JSON.stringify(second)}`);
    }
  }
  // R142 v11 规则一: line-end BARE authorities followed by a next-line @ are masked to [REDACTED]
  // (never merged). Path-bearing line-end URLs and next lines that are not @-leading (e-mail / POSIX
  // path) still stay intact; next-line POSIX paths / emails are still redacted.
  const preservedLineEnd: Array<{ raw: string; expected: string }> = [
    { raw: "https://github.com\n@alice", expected: "https://[REDACTED]\n@alice" },
    { raw: "https://github.com:443\n@alice", expected: "https://[REDACTED]\n@alice" },
    { raw: "https://github.com\r\n@alice", expected: "https://[REDACTED]\n@alice" },
    { raw: "https://github.com\nuser@example.com", expected: "https://github.com\n[邮箱已隐藏]" },
    { raw: "https://github.com\n/etc/passwd", expected: "https://github.com\n<PATH>" },
  ];
  for (const { raw, expected } of preservedLineEnd) {
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      assert.equal(first, expected, `${name} preserved line-end URL for ${JSON.stringify(raw)}`);
      assert.equal(clean(first), first, `${name} idempotent for ${JSON.stringify(raw)}`);
    }
  }
});

test("240-G-neon-r3 [必修3]: classifyTransportHost normalizes trailing-dot FQDNs, expanded/hex-mapped IPv6, and non-canonical IPv4", () => {
  const privateCases: Array<{ raw: string; expected: string; forbidden: string[] }> = [
    // Trailing-dot FQDN / localhost / private IPv4
    {
      raw: "clone ssh://deploy@gitlab.internal./private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["gitlab.internal", "private/team"],
    },
    {
      raw: "clone git+ssh://git@internal.corp.:2222/private/team/rules.git failed",
      expected: "clone git+ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["internal.corp", ":2222", "private/team"],
    },
    {
      raw: "clone ssh://deploy@localhost./private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["localhost", "private/team"],
    },
    {
      raw: "clone ssh://deploy@service.local./private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["service.local", "private/team"],
    },
    {
      raw: "clone ssh://deploy@10.0.0.1./private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<IP>[路径已隐藏] failed",
      forbidden: ["10.0.0.1", "private/team"],
    },
    {
      raw: "clone ssh://deploy@127.0.0.1./private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<IP>[路径已隐藏] failed",
      forbidden: ["127.0.0.1", "private/team"],
    },
    // IPv6: hex IPv4-mapped, expanded IPv4-mapped, expanded loopback, unspecified, deprecated fec0::/10
    {
      raw: "clone ssh://deploy@[::ffff:a00:1]/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["a00:1", "private/team"],
    },
    {
      raw: "clone ssh://deploy@[::ffff:7f00:1]/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["7f00:1", "private/team"],
    },
    {
      raw: "clone ssh://deploy@[::ffff:c0a8:105]/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["c0a8:105", "private/team"],
    },
    {
      raw: "clone ssh://deploy@[::ffff:ac10:1]/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["ac10:1", "private/team"],
    },
    {
      raw: "clone ssh://deploy@[::ffff:a9fe:a9fe]/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["a9fe:a9fe", "private/team"],
    },
    {
      raw: "clone ssh://deploy@[0:0:0:0:0:ffff:a00:1]/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["a00:1", "private/team"],
    },
    {
      raw: "clone ssh://deploy@[0:0:0:0:0:0:0:1]/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["0:0:0:0:0:0:0:1", "private/team"],
    },
    {
      raw: "clone ssh://deploy@[0000:0000:0000:0000:0000:0000:0000:0001]/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["0000:0000", "private/team"],
    },
    {
      raw: "clone ssh://deploy@[0:0:0:0:0:0:0:0]/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["0:0:0:0", "private/team"],
    },
    {
      raw: "clone ssh://deploy@[fec0::1]/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["fec0::1", "private/team"],
    },
    // Non-canonical IPv4 (shorthand / hex / octal / single-int / 0.0.0.0 / 100.64.0.0/10)
    {
      raw: "clone ssh://deploy@10.1/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<IP>[路径已隐藏] failed",
      forbidden: ["10.1", "private/team"],
    },
    {
      raw: "clone ssh://deploy@127.1/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<IP>[路径已隐藏] failed",
      forbidden: ["127.1", "private/team"],
    },
    {
      raw: "clone ssh://deploy@192.168.1/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<IP>[路径已隐藏] failed",
      forbidden: ["192.168.1", "private/team"],
    },
    {
      raw: "clone ssh://deploy@2130706433/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<IP>[路径已隐藏] failed",
      forbidden: ["2130706433", "private/team"],
    },
    {
      raw: "clone ssh://deploy@0x7f000001/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<IP>[路径已隐藏] failed",
      forbidden: ["0x7f000001", "private/team"],
    },
    {
      raw: "clone ssh://deploy@0x7f.0.0.1/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<IP>[路径已隐藏] failed",
      forbidden: ["0x7f.0.0.1", "private/team"],
    },
    {
      raw: "clone ssh://deploy@0177.0.0.1/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<IP>[路径已隐藏] failed",
      forbidden: ["0177.0.0.1", "private/team"],
    },
    {
      raw: "clone ssh://deploy@0.0.0.0/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<IP>[路径已隐藏] failed",
      forbidden: ["0.0.0.0", "private/team"],
    },
    {
      raw: "clone ssh://deploy@100.64.0.1/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<IP>[路径已隐藏] failed",
      forbidden: ["100.64.0.1", "private/team"],
    },
  ];
  for (const { raw, expected, forbidden } of privateCases) {
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      for (const frag of forbidden) {
        assert.ok(!first.includes(frag), `${name} leaked ${JSON.stringify(frag)} for ${JSON.stringify(raw)}: ${JSON.stringify(first)}`);
      }
      assert.equal(first, expected, `${name} first pass for ${JSON.stringify(raw)}`);
      assert.ok(first.endsWith(" failed"), `${name} lost tail for ${JSON.stringify(raw)}`);
      assert.equal(clean(first), first, `${name} non-idempotent for ${JSON.stringify(raw)}: ${JSON.stringify(first)}`);
    }
  }
  // Public hosts (including trailing dot, public IPv4, public IPv6 and public IPv4-mapped IPv6) stay
  // public. R142 v11 类别统一 (用户 2026-12-28 确认 c-118 + R141 统一共享母版既有策略): every transport
  // userinfo displays as the master's [REDACTED]@ (whitelist / alias / empty-colon no longer differ);
  // the public host, port and path are still preserved.
  const publicCases: Array<{ raw: string; expected: string }> = [
    { raw: "clone ssh://deploy@public.example.com./org/rules.git failed", expected: "clone ssh://[REDACTED]@public.example.com./org/rules.git failed" },
    { raw: "clone ssh://git@8.8.8.8/org/rules.git failed", expected: "clone ssh://[REDACTED]@8.8.8.8/org/rules.git failed" },
    { raw: "clone ssh://git@[2001:db8::1]/org/rules.git failed", expected: "clone ssh://[REDACTED]@[2001:db8::1]/org/rules.git failed" },
    { raw: "clone ssh://deploy@[::ffff:808:808]/org/rules.git failed", expected: "clone ssh://[REDACTED]@[::ffff:808:808]/org/rules.git failed" },
  ];
  for (const { raw, expected } of publicCases) {
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      assert.equal(first, expected, `${name} public host for ${JSON.stringify(raw)}`);
      assert.equal(clean(first), first, `${name} public host idempotent for ${JSON.stringify(raw)}`);
    }
  }
});

test("240-G-neon-r3 [可选1]: TRANSPORT_TERMINAL_RE end boundary blocks placeholder-prefix injection of path/query suffixes", () => {
  const spoofedCases: Array<{ raw: string; expected: string; forbidden: string[] }> = [
    {
      raw: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏]/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["private/team", "rules.git"],
    },
    {
      raw: "clone ssh://<INTERNAL_HOST>[路径已隐藏]/private/team/rules.git failed",
      expected: "clone ssh://<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["private/team", "rules.git"],
    },
    {
      raw: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏]extra/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["extra", "private/team"],
    },
    {
      raw: "clone ssh://[REDACTED]@<IP>[路径已隐藏]/secret/path failed",
      expected: "clone ssh://[REDACTED]@<IP>[路径已隐藏] failed",
      forbidden: ["secret/path"],
    },
    {
      raw: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏]?token=CANARY failed",
      expected: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["CANARY", "token="],
    },
  ];
  for (const { raw, expected, forbidden } of spoofedCases) {
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      for (const frag of forbidden) {
        assert.ok(!first.includes(frag), `${name} spoof leaked ${JSON.stringify(frag)} for ${JSON.stringify(raw)}: ${JSON.stringify(first)}`);
      }
      assert.equal(first, expected, `${name} spoof output for ${JSON.stringify(raw)}`);
      assert.equal(clean(first), first, `${name} spoof idempotent for ${JSON.stringify(raw)}`);
    }
  }
  // Legitimate terminals with trailing sentence punctuation remain byte-for-byte idempotent.
  for (const legit of [
    "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
    "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏].",
    "clone ssh://[REDACTED]@<IP>[路径已隐藏], retry",
    "clone ssh://[REDACTED]@<INTERNAL_HOST> failed",
  ]) {
    for (const [name, clean] of CLEANERS) {
      assert.equal(clean(legit), legit, `${name} must preserve legitimate terminal ${JSON.stringify(legit)}`);
    }
  }
});
