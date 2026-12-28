/**
 * 240-G-qwen (R100 止损重设计收口) 必修-2: ssh/git/git+ssh/ssh+git 全部带 authority userinfo 的
 * 传输 URL（白名单 git/hg、空密码 git:/hg:、非白名单 deploy/ghp_/任意用户名）统一走同一管道与
 * 尾部 delimiter 保护：私网主机/私网 IP 首轮即同步隐藏主机与内部路径、保留 ` failed` 尾文、
 * 首二轮 100% 严格幂等（无任何 <INTERNAL_HOST> 条件跳过分支）。全部主机/密钥为合成或公开示例。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanBridgeDetail, cleanDetail } from "../server/core-lifecycle.ts";

const CLEANERS = [
  ["cleanDetail", (value: string) => cleanDetail(value, [])],
  ["cleanBridgeDetail", (value: string) => cleanBridgeDetail(value, {})],
] as const;
const TOKEN = "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

test("240-G-qwen [必修-2a]: non-whitelisted transport usernames on private hosts/IPs hide host AND internal path on the FIRST pass, keep the tail, and are strictly idempotent", () => {
  const cases: Array<{ raw: string; expected: string; forbidden: string[] }> = [
    {
      raw: `clone git+ssh://${TOKEN}@gitlab.internal/private/team/rules.git failed`,
      expected: "clone git+ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: [TOKEN, "ghp_", "gitlab.internal", "/private/team/rules.git"],
    },
    {
      raw: `clone ssh+git://${TOKEN}@10.0.0.1/private/team/rules.git failed`,
      expected: "clone ssh+git://[REDACTED]@<IP>[路径已隐藏] failed",
      forbidden: [TOKEN, "ghp_", "10.0.0.1", "/private/team/rules.git"],
    },
    {
      raw: "clone ssh://deploy@gitlab.internal/private/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["deploy@", "gitlab.internal", "/private/team/rules.git"],
    },
    {
      raw: "clone git://deploy@gitlab.internal/private/team/rules.git failed",
      expected: "clone git://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["deploy@", "gitlab.internal", "/private/team/rules.git"],
    },
    {
      raw: `fatal: git+ssh://${TOKEN}@gitlab.internal/team/rules.git failed`,
      expected: "fatal: git+ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: [TOKEN, "gitlab.internal", "/team/rules.git"],
    },
    {
      raw: `fatal: ssh+git://${TOKEN}@192.168.1.10/team/rules.git failed`,
      expected: "fatal: ssh+git://[REDACTED]@<IP>[路径已隐藏] failed",
      forbidden: [TOKEN, "192.168.1.10", "/team/rules.git"],
    },
    {
      raw: "fatal: ssh://deploy@internal.corp/private/team/rules.git failed",
      expected: "fatal: ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["deploy@", "internal.corp", "/private/team"],
    },
    {
      raw: "fatal: ssh://deploy@127.0.0.1/home/alice/private/rules.git failed",
      // 240-G-qwen r2: 私网终态整体隐藏 host+path（含 home 私径），不再经母版归一为 ~。
      expected: "fatal: ssh://[REDACTED]@<IP>[路径已隐藏] failed",
      forbidden: ["deploy@", "127.0.0.1", "/home/alice"],
    },
    {
      raw: `git clone git+ssh://${TOKEN}@10.20.30.40/private/path/repo.git failed`,
      expected: "git clone git+ssh://[REDACTED]@<IP>[路径已隐藏] failed",
      forbidden: [TOKEN, "10.20.30.40", "/private/path"],
    },
  ];
  for (const { raw, expected, forbidden } of cases) {
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      for (const fragment of forbidden) {
        assert.ok(!first.includes(fragment), `${name} first pass leaked ${JSON.stringify(fragment)} for ${JSON.stringify(raw)}: ${JSON.stringify(first)}`);
      }
      assert.equal(first, expected, `${name} first pass output for ${JSON.stringify(raw)}`);
      assert.ok(first.endsWith(" failed"), `${name} lost trailing ' failed' for ${JSON.stringify(raw)}: ${JSON.stringify(first)}`);
      const second = clean(first);
      assert.equal(second, first, `${name} first/second pass must be identical for ${JSON.stringify(raw)}: first=${JSON.stringify(first)} second=${JSON.stringify(second)}`);
    }
  }
});

test("240-G-qwen [必修-2b]: transport usernames on public hosts uniformly display [REDACTED]@, keep host/path and tail, and are strictly idempotent", () => {
  // R142 v11 类别统一 (用户 2026-12-28 确认 c-118 + R141 统一共享母版既有策略): every transport userinfo
  // displays as the master's [REDACTED]@ (whitelist / alias / empty-colon no longer differ). The public
  // host, path and tail are preserved; no plaintext username/password may remain; idempotent; <=800.
  const cases: Array<{ raw: string; expected: string }> = [
    { raw: `clone git+ssh://${TOKEN}@github.com/team/rules.git failed`, expected: "clone git+ssh://[REDACTED]@github.com/team/rules.git failed" },
    { raw: `clone ssh+git://${TOKEN}@github.com/team/rules.git failed`, expected: "clone ssh+git://[REDACTED]@github.com/team/rules.git failed" },
    { raw: "clone ssh://deploy@github.com/org/repo.git failed", expected: "clone ssh://[REDACTED]@github.com/org/repo.git failed" },
    { raw: "clone git://deploy@github.com/org/repo.git failed", expected: "clone git://[REDACTED]@github.com/org/repo.git failed" },
    { raw: "clone ssh://CANARYUSER@github.com/org/repo.git failed", expected: "clone ssh://[REDACTED]@github.com/org/repo.git failed" },
  ];
  for (const { raw, expected } of cases) {
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      assert.ok(!first.includes(TOKEN), `${name} leaked ghp token: ${JSON.stringify(first)}`);
      assert.ok(!first.includes("deploy@"), `${name} preserved deploy username: ${JSON.stringify(first)}`);
      assert.ok(!first.includes("CANARYUSER"), `${name} leaked arbitrary username: ${JSON.stringify(first)}`);
      assert.equal(first, expected, `${name} public alias output for ${JSON.stringify(raw)}`);
      assert.ok(first.endsWith(" failed"), `${name} lost trailing text: ${JSON.stringify(first)}`);
      assert.ok(first.length <= 800, `${name} exceeded 800 chars: ${first.length}`);
      assert.equal(clean(first), first, `${name} public alias first/second pass must be identical: ${JSON.stringify(first)}`);
    }
  }
});

test("240-G-qwen [必修-2c]: whitelisted and empty-password transport shapes reach the uniform [REDACTED]@ stable terminals across all four schemes", () => {
  const whitelistMasked = [
    "fatal: ssh://git@github.com/team/rules.git failed",
    "clone git://git@github.com/team/rules.git failed",
    "clone git+ssh://hg@github.com/team/rules.git failed",
    "clone ssh+git://GIT@github.com/team/rules.git failed",
  ];
  for (const raw of whitelistMasked) {
    const expected = raw.replace(/\/\/[^@/]+@/, "//[REDACTED]@");
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      assert.equal(first, expected, `${name} must mask whitelisted public transport username per R141 统一共享母版既有策略: ${raw}`);
      assert.ok(!/\/\/(?:git|hg|GIT)@/.test(first), `${name} restored plaintext transport username: ${JSON.stringify(first)}`);
      assert.equal(clean(first), first, `${name} whitelisted public idempotent: ${raw}`);
    }
  }
  const privateWhitelist: Array<{ raw: string; expected: string }> = [
    { raw: "fatal: ssh://git@gitlab.internal/team/rules.git failed", expected: "fatal: ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed" },
    { raw: "fatal: git+ssh://git@10.0.0.1/team/rules.git failed", expected: "fatal: git+ssh://[REDACTED]@<IP>[路径已隐藏] failed" },
    { raw: "fatal: ssh+git://hg@gitlab.internal/team/rules.git failed", expected: "fatal: ssh+git://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed" },
    { raw: "fatal: git://git@gitlab.internal/team/rules.git failed", expected: "fatal: git://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed" },
  ];
  const privateEmptyColon: Array<{ raw: string; expected: string }> = [
    // R142 v11 类别统一 (c-118 + R141): empty-password colon shapes also display [REDACTED]@ now.
    { raw: "fatal: ssh://git:@gitlab.internal/team/rules.git failed", expected: "fatal: ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed" },
    { raw: "fatal: git+ssh://git:@gitlab.internal/team/rules.git failed", expected: "fatal: git+ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed" },
    { raw: "fatal: ssh+git://hg:@10.0.0.1/team/rules.git failed", expected: "fatal: ssh+git://[REDACTED]@<IP>[路径已隐藏] failed" },
    { raw: "fatal: git://hg:@gitlab.internal/team/rules.git failed", expected: "fatal: git://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed" },
  ];
  for (const { raw, expected } of [...privateWhitelist, ...privateEmptyColon]) {
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      assert.equal(first, expected, `${name} private terminal for ${JSON.stringify(raw)}`);
      assert.ok(!/\/\/(?:git|hg|deploy|CANARYUSER)(?::[^@\s]*)?@/.test(first), `${name} leaked plaintext transport userinfo: ${JSON.stringify(first)}`);
      assert.ok(first.endsWith(" failed"), `${name} lost tail for ${JSON.stringify(raw)}`);
      assert.ok(first.length <= 800, `${name} exceeded 800 chars: ${first.length}`);
      assert.equal(clean(first), first, `${name} private terminal idempotent for ${JSON.stringify(raw)}`);
    }
  }
});
