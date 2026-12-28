/**
 * 240-G-neon r4 (R100+R98 最终收口): 插件私网主机非法/空端口及 %2E 编码规范化与不可见格式字符行末守卫回归。
 * 覆盖：
 *  - 必修 3：私网主机搭配空端口、非数字端口（:ssh/:22x/:abc）或 %2E/%XX 编码点/字母绝不降级判公网，稳定隐藏主机与路径并幂等；
 *  - 可选 1：行末 URL 与 \n 之间夹 \u200b/\u180e/\u200d 等不可见格式字符时不误合并次行 @mention，严格幂等。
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

test("240-G-neon-r4 [必修3]: private hosts with empty/non-numeric ports or %2E/%XX encodings never downgrade to public", () => {
  const privateCases: Array<{ raw: string; expected: string; forbidden: string[] }> = [
    {
      raw: "clone ssh://deploy@gitlab.internal:/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["gitlab.internal", "private/team"],
    },
    {
      raw: "clone ssh://deploy@gitlab.internal:ssh/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["gitlab.internal", ":ssh", "private/team"],
    },
    {
      raw: "clone ssh://deploy@gitlab.internal:22x/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["gitlab.internal", ":22x", "private/team"],
    },
    {
      raw: "clone ssh://deploy@gitlab.internal:abc/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["gitlab.internal", ":abc", "private/team"],
    },
    {
      raw: "clone ssh://deploy@gitlab.internal.:abc/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["gitlab.internal", ":abc", "private/team"],
    },
    {
      raw: "clone ssh://deploy@gitlab.internal.:/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["gitlab.internal", "private/team"],
    },
    {
      raw: "clone ssh://deploy@10.0.0.1:abc/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<IP>[路径已隐藏] failed",
      forbidden: ["10.0.0.1", ":abc", "private/team"],
    },
    {
      raw: "clone ssh://deploy@10.0.0.1:/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<IP>[路径已隐藏] failed",
      forbidden: ["10.0.0.1", "private/team"],
    },
    {
      raw: "clone ssh://deploy@10.0.0.1.:abc/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<IP>[路径已隐藏] failed",
      forbidden: ["10.0.0.1", ":abc", "private/team"],
    },
    {
      raw: "clone ssh://deploy@service.local:foo:bar/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["service.local", "foo:bar", "private/team"],
    },
    {
      raw: "clone ssh://deploy@gitlab.internal%2E/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["gitlab.internal", "%2E", "private/team"],
    },
    {
      raw: "clone ssh://deploy@gitlab.internal%2e%2E/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["gitlab.internal", "%2e", "private/team"],
    },
    {
      raw: "clone ssh://deploy@gitlab%2einternal/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["gitlab", "private/team"],
    },
    {
      raw: "clone ssh://deploy@10.0.0.1%2E/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<IP>[路径已隐藏] failed",
      forbidden: ["10.0.0.1", "%2E", "private/team"],
    },
    {
      raw: "clone ssh://deploy@10%2e0%2e0%2e1/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<IP>[路径已隐藏] failed",
      forbidden: ["10%2e", "private/team"],
    },
    {
      raw: "clone ssh://deploy@%67itlab.internal/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["%67itlab", "private/team"],
    },
    {
      raw: "clone ssh://deploy@1.2.3.4.5/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<IP>[路径已隐藏] failed",
      forbidden: ["1.2.3.4.5", "private/team"],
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
  // Public hosts remain unaffected and idempotent. R142 v11 类别统一 (用户 2026-12-28 确认 c-118 +
  // R141 统一共享母版既有策略): transport userinfo uniformly displays as [REDACTED]@.
  for (const [raw, expected] of [
    ["clone ssh://git@github.com:22/org/rules.git failed", "clone ssh://[REDACTED]@github.com:22/org/rules.git failed"],
    ["clone ssh://deploy@public.example.com./org/rules.git failed", "clone ssh://[REDACTED]@public.example.com./org/rules.git failed"],
    ["clone ssh://deploy@8.8.8.8./org/rules.git failed", "clone ssh://[REDACTED]@8.8.8.8./org/rules.git failed"],
  ] as const) {
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      assert.equal(first, expected, `${name} public host for ${JSON.stringify(raw)}`);
      assert.equal(clean(first), first, `${name} public host idempotent for ${JSON.stringify(raw)}`);
    }
  }
});

test("240-G-neon-r4 [可选1]: invisible format characters (U+200B/U+180E/U+200D/U+2060) before newline never trigger cross-line merge or break idempotence", () => {
  const cases: Array<{ raw: string; expected: string; forbidden?: string[] }> = [
    { raw: "https://github.com\u200b\n@alice", expected: "https://[REDACTED]\n@alice" },
    { raw: "https://github.com\u180e\n@alice", expected: "https://[REDACTED]\n@alice" },
    // R142 v11 规则一: invisible format characters are ignored for the line-end authority grammar, so the
    // bare authority (host or host:numeric-port) is masked to [REDACTED] and NEVER merged with the next-line
    // @mention. This supersedes the older IDNA fail-closed-to-[来源地址] terminal.
    { raw: "https://github.com\u200c\n@alice", expected: "https://[REDACTED]\n@alice" },
    { raw: "https://github.com\u200d\n@alice", expected: "https://[REDACTED]\n@alice" },
    { raw: "https://github.com\u2060\n@alice", expected: "https://[REDACTED]\n@alice" },
    { raw: "https://github.com:443\u200b\n@alice", expected: "https://[REDACTED]\n@alice" },
    {
      raw: "https://gitlab.internal\u200b\n@alice",
      expected: "https://[REDACTED]\n@alice",
      forbidden: ["gitlab.internal"],
    },
    {
      raw: `https://api.example.com\u200b/v1?token=${TOKEN}\nnext`,
      expected: "https://api.example.com/v1\nnext",
      forbidden: [TOKEN, "ghp_", "token="],
    },
  ];
  for (const { raw, expected, forbidden } of cases) {
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      for (const frag of forbidden ?? []) {
        assert.ok(!first.includes(frag), `${name} leaked ${JSON.stringify(frag)} for ${JSON.stringify(raw)}: ${JSON.stringify(first)}`);
      }
      assert.equal(first, expected, `${name} first pass for ${JSON.stringify(raw)}`);
      const second = clean(first);
      assert.equal(second, first, `${name} non-idempotent for ${JSON.stringify(raw)}: first=${JSON.stringify(first)} second=${JSON.stringify(second)}`);
    }
  }
});
