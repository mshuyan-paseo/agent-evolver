/**
 * 240-G-r5 (R100) S1: git+ssh/ssh+git 白名单传输用户名幂等，以及 ssh://git:@ 空密码冒号首轮即达稳定终态。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanBridgeDetail, cleanDetail } from "../server/core-lifecycle.ts";

const CLEANERS = [
  ["cleanDetail", (value: string) => cleanDetail(value, [])],
  ["cleanBridgeDetail", (value: string) => cleanBridgeDetail(value, {})],
] as const;
const TOKEN = "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

test("240-G-r5 [S1]: git+ssh and ssh+git transport usernames follow the same uniform [REDACTED]@ masking and private-host redaction as ssh", () => {
  const whitelistMasked = [
    "fatal: git+ssh://git@github.com/team/rules.git failed",
    "clone git+ssh://hg@github.com/team/rules.git failed",
    "clone git+ssh://GIT@github.com/team/rules.git failed",
    "fatal: ssh+git://git@github.com/team/rules.git failed",
    "clone ssh+git://hg@github.com/team/rules.git failed",
  ];
  for (const raw of whitelistMasked) {
    const expected = raw.replace(/\/\/[^@/]+@/, "//[REDACTED]@");
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      assert.equal(first, expected, `${name} must mask whitelisted public transport username per R141 统一共享母版既有策略: ${raw}`);
      assert.ok(!/\/\/(?:git|hg|GIT)@/.test(first), `${name} restored plaintext transport username: ${JSON.stringify(first)}`);
      assert.equal(clean(first), first, `${name} first/second pass must be identical: ${raw}`);
    }
  }
  const privateCases: Array<{ raw: string; expected: string; forbidden: string[] }> = [
    {
      raw: "fatal: git+ssh://git@gitlab.internal/team/rules.git failed",
      expected: "fatal: git+ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["gitlab.internal", "git@", "/team/rules.git"],
    },
    {
      raw: "fatal: git+ssh://git@10.0.0.1/team/rules.git failed",
      expected: "fatal: git+ssh://[REDACTED]@<IP>[路径已隐藏] failed",
      forbidden: ["10.0.0.1", "git@", "/team/rules.git"],
    },
    {
      raw: "fatal: ssh+git://hg@gitlab.internal/team/rules.git failed",
      expected: "fatal: ssh+git://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["gitlab.internal", "hg@", "/team/rules.git"],
    },
  ];
  for (const { raw, expected, forbidden } of privateCases) {
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      for (const fragment of forbidden) assert.ok(!first.includes(fragment), `${name} leaked ${JSON.stringify(fragment)} for ${JSON.stringify(raw)}: ${JSON.stringify(first)}`);
      assert.equal(first, expected, `${name} private alias output for ${JSON.stringify(raw)}`);
      assert.ok(first.endsWith(" failed"), `${name} lost trailing text for ${JSON.stringify(raw)}`);
      assert.equal(clean(first), first, `${name} private alias first/second pass must be identical: ${JSON.stringify(first)}`);
    }
  }
  for (const raw of [
    `clone git+ssh://${TOKEN}@github.com/team/rules.git failed`,
    `clone git+ssh://${TOKEN}@gitlab.internal/team/rules.git failed`,
    "clone git+ssh://deploy@github.com/team/rules.git failed",
  ]) {
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      assert.ok(!first.includes(TOKEN), `${name} leaked ghp token alias username: ${JSON.stringify(first)}`);
      assert.ok(!first.includes("deploy@"), `${name} preserved arbitrary alias username: ${JSON.stringify(first)}`);
      assert.ok(first.endsWith(" failed"), `${name} lost trailing text for alias token: ${JSON.stringify(first)}`);
      // 240-G-qwen 必修-2: 私网首轮即隐藏主机与路径并保留尾文，首二轮无条件严格幂等（删除原
      // `if (!first.includes("<INTERNAL_HOST>"))` 跳过分支，强制全覆盖断言）。
      assert.equal(clean(first), first, `${name} alias first/second pass must be identical: ${JSON.stringify(first)}`);
    }
  }
});

test("240-G-r5 [S1]: explicit empty-password ssh://git:@ and git+ssh://git:@ are not preserved and reach a stable first-pass terminal form", () => {
  // R142 v11 类别统一 (用户 2026-12-28 确认 c-118 + R141 统一共享母版既有策略): empty-password colon
  // userinfo now displays as the master's [REDACTED]@ like every other category. Plaintext git:@/hg:@
  // must never remain; idempotent; <=800.
  const cases: Array<{ raw: string; expected: string }> = [
    {
      raw: "clone ssh://git:@github.com/team/rules.git failed",
      expected: "clone ssh://[REDACTED]@github.com/team/rules.git failed",
    },
    {
      raw: "fatal: git+ssh://git:@github.com/team/rules.git failed",
      expected: "fatal: git+ssh://[REDACTED]@github.com/team/rules.git failed",
    },
    {
      raw: "fatal: ssh://git:@gitlab.internal/team/rules.git failed",
      expected: "fatal: ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
    },
    {
      raw: "fatal: git+ssh://git:@gitlab.internal/team/rules.git failed",
      expected: "fatal: git+ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
    },
    {
      raw: "fatal: ssh://git:@10.0.0.1/team/rules.git failed",
      expected: "fatal: ssh://[REDACTED]@<IP>[路径已隐藏] failed",
    },
    {
      raw: "fatal: git+ssh://hg:@gitlab.internal/team/rules.git failed",
      expected: "fatal: git+ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
    },
  ];
  for (const { raw, expected } of cases) {
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      assert.equal(first, expected, `${name} empty-password first pass for ${JSON.stringify(raw)}`);
      assert.ok(!first.includes("git:@") && !first.includes("hg:@"), `${name} must not preserve plaintext empty-password userinfo: ${JSON.stringify(first)}`);
      assert.ok(!/\/\/(?:git|hg|deploy|CANARYUSER)(?::[^@\s]*)?@/.test(first), `${name} leaked plaintext transport userinfo: ${JSON.stringify(first)}`);
      assert.ok(first.endsWith(" failed"), `${name} lost trailing ' failed' for ${JSON.stringify(raw)}`);
      assert.ok(first.length <= 800, `${name} exceeded 800 chars: ${first.length}`);
      const second = clean(first);
      assert.equal(second, first, `${name} empty-password first==second required for ${JSON.stringify(raw)}: first=${JSON.stringify(first)} second=${JSON.stringify(second)}`);
    }
  }
});
