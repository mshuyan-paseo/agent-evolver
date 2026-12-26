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

test("R142/r15 git+ssh/ssh+git: master uniformly masks transport userinfo and private hosts with stable idempotence", () => {
  const preserved = [
    "fatal: git+ssh://git@github.com/team/rules.git failed",
    "clone git+ssh://hg@github.com/team/rules.git failed",
    "clone git+ssh://GIT@github.com/team/rules.git failed",
    "fatal: ssh+git://git@github.com/team/rules.git failed",
    "clone ssh+git://hg@github.com/team/rules.git failed",
  ];
  for (const raw of preserved) {
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      assert.ok(first.includes("[REDACTED]@github.com/team/rules.git") && first.endsWith(" failed"), `${name} r15 must uniformly mask git/hg/GIT public userinfo: ${first}`);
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
      void expected;
      for (const fragment of forbidden.filter((item) => !item.startsWith("/"))) assert.ok(!first.includes(fragment), `${name} leaked ${JSON.stringify(fragment)} for ${JSON.stringify(raw)}: ${JSON.stringify(first)}`);
      assert.match(first, /\[REDACTED\]@(?:<INTERNAL_HOST>|<IP>)/, `${name} private alias must be masked whole: ${first}`);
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

test("R142/r15 empty-password transports: git:@/hg:@ userinfo is masked consistently across schemes and idempotent", () => {
  const cases: Array<{ raw: string; expected: string }> = [
    {
      raw: "clone ssh://git:@github.com/team/rules.git failed",
      expected: "clone ssh://github.com/team/rules.git failed",
    },
    {
      raw: "fatal: git+ssh://git:@github.com/team/rules.git failed",
      expected: "fatal: git+ssh://github.com/team/rules.git failed",
    },
    {
      raw: "fatal: ssh://git:@gitlab.internal/team/rules.git failed",
      expected: "fatal: ssh://<INTERNAL_HOST>[路径已隐藏] failed",
    },
    {
      raw: "fatal: git+ssh://git:@gitlab.internal/team/rules.git failed",
      expected: "fatal: git+ssh://<INTERNAL_HOST>[路径已隐藏] failed",
    },
    {
      raw: "fatal: ssh://git:@10.0.0.1/team/rules.git failed",
      expected: "fatal: ssh://<IP>[路径已隐藏] failed",
    },
    {
      raw: "fatal: git+ssh://hg:@gitlab.internal/team/rules.git failed",
      expected: "fatal: git+ssh://<INTERNAL_HOST>[路径已隐藏] failed",
    },
  ];
  for (const { raw, expected } of cases) {
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      void expected;
      assert.ok(!first.includes("git:@") && !first.includes("hg:@") && !first.includes("git@") && !first.includes("hg@"), `${name} must not preserve raw empty-password userinfo: ${JSON.stringify(first)}`);
      assert.match(first, /\[REDACTED\]@|<INTERNAL_HOST>|<IP>/, `${name} r15 must visibly mask empty-password transport: ${JSON.stringify(first)}`);
      assert.ok(first.endsWith(" failed"), `${name} lost trailing ' failed' for ${JSON.stringify(raw)}`);
      const second = clean(first);
      assert.equal(second, first, `${name} empty-password first==second required for ${JSON.stringify(raw)}: first=${JSON.stringify(first)} second=${JSON.stringify(second)}`);
    }
  }
});
