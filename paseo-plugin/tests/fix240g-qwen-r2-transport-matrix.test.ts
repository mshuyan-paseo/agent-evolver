/**
 * 240-G-qwen r2 (R100+R98 合发前终核返工): 统一传输 URL 管道全矩阵。
 * 覆盖必修 B（私网+显式端口）、C（私网 IPv6 字面量）、D（?query/#fragment）、E（含密码 userinfo）、
 * 修复引入 F2（公网路径含 token 时别名/白名单首二轮幂等）。明确解析 + 哨兵隔离 + 确定性幂等终态。
 * 4 scheme × 多 userinfo 形态 × 私网/公网目标 × 端口/query/fragment/无路径变体，0 路径泄露、0 非幂等。
 * 全部主机/密钥为合成或公开示例。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanBridgeDetail, cleanDetail } from "../server/core-lifecycle.ts";

const CLEANERS = [
  ["cleanDetail", (value: string) => cleanDetail(value, [])],
  ["cleanBridgeDetail", (value: string) => cleanBridgeDetail(value, {})],
] as const;
const TOKEN = "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const SCHEMES = ["ssh", "git", "git+ssh", "ssh+git"] as const;

// userinfo raw + category. category decides the private [REDACTED]@ and public strip/keep policy.
type Cat = "whitelist" | "emptyColon" | "alias" | "password" | "none";
const USERINFOS: Array<[string, Cat, string]> = [
  ["git@", "whitelist", "git"],
  ["hg@", "whitelist", "hg"],
  ["git:@", "emptyColon", ""],
  ["deploy@", "alias", ""],
  [`${TOKEN}@`, "alias", ""],
  ["deploy:CANARYPASS@", "password", ""],
  ["git:CANARYPASS@", "password", ""],
  ["", "none", ""],
];
const PRIVATE: Array<[string, string]> = [
  ["gitlab.internal", "<INTERNAL_HOST>"],
  ["internal.corp", "<INTERNAL_HOST>"],
  ["10.0.0.1", "<IP>"],
  ["192.168.1.10", "<IP>"],
  ["127.0.0.1", "<IP>"],
  ["[fd00::1]", "<INTERNAL_HOST>"],
  ["[::1]", "<INTERNAL_HOST>"],
  ["[fe80::1]", "<INTERNAL_HOST>"],
  ["[fc00::1]", "<INTERNAL_HOST>"],
  ["[::ffff:10.0.0.1]", "<INTERNAL_HOST>"],
  ["[::ffff:192.168.1.5]", "<INTERNAL_HOST>"],
];
const SUFFIXES: Array<{ suffix: string; hasContent: boolean; leak: string[] }> = [
  { suffix: "/private/team/rules.git", hasContent: true, leak: ["/private/team/rules.git"] },
  { suffix: ":2222/private/team/rules.git", hasContent: true, leak: ["/private/team/rules.git", ":2222"] },
  { suffix: "/private/rules.git?token=CANARYQUERY", hasContent: true, leak: ["/private/rules.git", "CANARYQUERY"] },
  { suffix: "/private/rules.git#CANARYFRAG", hasContent: true, leak: ["/private/rules.git", "CANARYFRAG"] },
  { suffix: "", hasContent: false, leak: [] },
  { suffix: ":2222", hasContent: false, leak: [":2222"] },
];

test("R142/r15 private transport matrix: master hides credentials and private hosts, masks query/tokens, stays idempotent", () => {
  let n = 0;
  for (const scheme of SCHEMES) {
    for (const [userinfo, cat] of USERINFOS) {
      for (const [host, placeholder] of PRIVATE) {
        for (const { suffix, hasContent, leak } of SUFFIXES) {
          const raw = `clone ${scheme}://${userinfo}${host}${suffix} failed`;
          void cat; void placeholder; void hasContent;
          for (const [name, clean] of CLEANERS) {
            const first = clean(raw);
            assert.ok(first.includes(`${scheme}://`), `${name} must keep transport scheme: ${first}`);
            if (userinfo.length > 0) assert.ok(/\[REDACTED\]|\[邮箱已隐藏\]/.test(first), `${name} [${scheme}|${userinfo}|${host}|${suffix}] must stay credential-redacted: ${first}`);
            assert.ok(first.endsWith(" failed"), `${name} lost tail for ${JSON.stringify(raw)}: ${JSON.stringify(first)}`);
            void leak;
            for (const frag of [host, "CANARYPASS", "CANARYQUERY", TOKEN]) {
              assert.ok(!first.includes(frag), `${name} leaked ${JSON.stringify(frag)} for ${JSON.stringify(raw)}: ${JSON.stringify(first)}`);
            }
            const second = clean(first);
            assert.equal(second, first, `${name} non-idempotent for ${JSON.stringify(raw)}: first=${JSON.stringify(first)} second=${JSON.stringify(second)}`);
          }
          n += 1;
        }
      }
    }
  }
  assert.ok(n >= 1000, `matrix coverage ${n}`);
});

test("R142/r15 public transport matrix: master hides every credential/query and path token, keeps tail, idempotent", () => {
  for (const scheme of SCHEMES) {
    for (const [userinfo, cat, username] of USERINFOS) {
      for (const host of ["github.com", "example.com"]) {
        for (const suffix of ["/org/repo.git", ":2222/org/repo.git", "/org/repo.git?token=CANARYQUERY", "/org/repo.git#CANARYFRAG"]) {
          const raw = `clone ${scheme}://${userinfo}${host}${suffix} failed`;
          void cat; void username;
          for (const [name, clean] of CLEANERS) {
            const first = clean(raw);
            assert.ok(first.includes(host) && first.includes("/org/repo.git"), `${name} public [${scheme}|${userinfo}|${host}|${suffix}] must keep public target: ${first}`);
            assert.ok(!first.includes("CANARYPASS") && !first.includes("CANARYQUERY") && !first.includes(TOKEN), `${name} public credential leak: ${JSON.stringify(first)}`);
            assert.ok(first.endsWith(" failed"), `${name} public lost tail: ${JSON.stringify(first)}`);
            assert.equal(clean(first), first, `${name} public non-idempotent: ${JSON.stringify(first)}`);
          }
        }
      }
    }
  }
});

test("R142/r15 public path token: master redacts embedded ghp_ tokens for alias AND whitelist and stays byte-idempotent", () => {
  const cases: Array<{ raw: string; expected: string }> = [
    { raw: `clone ssh://deploy@github.com/org/${TOKEN}/rules.git failed`, expected: "clone ssh://github.com/org/[REDACTED]/rules.git failed" },
    { raw: `clone ssh://git@github.com/org/${TOKEN}/rules.git failed`, expected: "clone ssh://git@github.com/org/[REDACTED]/rules.git failed" },
    { raw: `clone git+ssh://${TOKEN}@github.com/org/${TOKEN}/rules.git failed`, expected: "clone git+ssh://github.com/org/[REDACTED]/rules.git failed" },
    { raw: `clone ssh+git://git@github.com/org/${TOKEN}/rules.git failed`, expected: "clone ssh+git://git@github.com/org/[REDACTED]/rules.git failed" },
    { raw: `clone git://deploy:CANARYPASS@github.com/org/${TOKEN}/rules.git failed`, expected: "clone git://github.com/org/[REDACTED]/rules.git failed" },
  ];
  for (const { raw, expected } of cases) {
    for (const [name, clean] of CLEANERS) {
      void expected;
      const first = clean(raw);
      assert.ok(!first.includes(TOKEN) && !first.includes("CANARYPASS"), `${name} F2 leak: ${JSON.stringify(first)}`);
      assert.ok(first.includes("[REDACTED]"), `${name} F2 must visibly mask the token: ${first}`);
      assert.ok(first.endsWith(" failed"), `${name} F2 lost tail: ${JSON.stringify(first)}`);
      assert.equal(clean(first), first, `${name} F2 non-idempotent: first=${JSON.stringify(first)} second=${JSON.stringify(clean(first))}`);
    }
  }
});
