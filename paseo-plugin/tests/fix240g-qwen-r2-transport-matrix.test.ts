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
  ["localhost", "<INTERNAL_HOST>"],
  ["gitserver", "<INTERNAL_HOST>"],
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

test("240-G-qwen-r2 [必修B/C/D/E 全矩阵]: private transport URLs hide host+port+path+query+fragment on first pass, keep tail, strictly idempotent", () => {
  let n = 0;
  for (const scheme of SCHEMES) {
    for (const [userinfo, cat] of USERINFOS) {
      for (const [host, placeholder] of PRIVATE) {
        for (const { suffix, hasContent, leak } of SUFFIXES) {
          const raw = `clone ${scheme}://${userinfo}${host}${suffix} failed`;
          const at = cat === "whitelist" || cat === "alias" || cat === "password" ? "[REDACTED]@" : "";
          const expected = `clone ${scheme}://${at}${placeholder}${hasContent ? "[路径已隐藏]" : ""} failed`;
          for (const [name, clean] of CLEANERS) {
            const first = clean(raw);
            assert.equal(first, expected, `${name} [${scheme}|${userinfo}|${host}|${suffix}] first pass`);
            assert.ok(first.endsWith(" failed"), `${name} lost tail for ${JSON.stringify(raw)}: ${JSON.stringify(first)}`);
            for (const frag of [...leak, host, "CANARYPASS", "CANARYQUERY", "CANARYFRAG", TOKEN]) {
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

test("240-G-qwen-r2 [必修B/C/D/E 公网]: public transport URLs strip non-whitelist userinfo, keep whitelist, redact path secrets, idempotent", () => {
  for (const scheme of SCHEMES) {
    for (const [userinfo, cat, username] of USERINFOS) {
      for (const host of ["github.com", "example.com"]) {
        for (const suffix of ["/org/repo.git", ":2222/org/repo.git", "/org/repo.git?token=CANARYQUERY", "/org/repo.git#CANARYFRAG"]) {
          const raw = `clone ${scheme}://${userinfo}${host}${suffix} failed`;
          // Public terminal drops query/fragment; AE-03 masks whitelisted transport usernames too.
          const port = suffix.startsWith(":2222") ? ":2222" : "";
          const keptUser = cat === "whitelist" ? "[REDACTED]@" : "";
          const expected = `clone ${scheme}://${keptUser}${host}${port}/org/repo.git failed`;
          for (const [name, clean] of CLEANERS) {
            const first = clean(raw);
            assert.equal(first, expected, `${name} public [${scheme}|${userinfo}|${host}|${suffix}]`);
            assert.ok(!first.includes("CANARYPASS") && !first.includes("CANARYQUERY") && !first.includes("CANARYFRAG") && !first.includes(TOKEN), `${name} public credential leak: ${JSON.stringify(first)}`);
            assert.ok(first.endsWith(" failed"), `${name} public lost tail: ${JSON.stringify(first)}`);
            assert.equal(clean(first), first, `${name} public non-idempotent: ${JSON.stringify(first)}`);
          }
        }
      }
    }
  }
});

test("240-G-qwen-r2 [修复引入F2]: public path containing a token stays byte-idempotent for alias AND whitelist (no [REDACTED]@ flip)", () => {
  const cases: Array<{ raw: string; expected: string }> = [
    { raw: `clone ssh://deploy@github.com/org/${TOKEN}/rules.git failed`, expected: "clone ssh://github.com/org/[REDACTED]/rules.git failed" },
    { raw: `clone ssh://git@github.com/org/${TOKEN}/rules.git failed`, expected: "clone ssh://[REDACTED]@github.com/org/[REDACTED]/rules.git failed" },
    { raw: `clone git+ssh://${TOKEN}@github.com/org/${TOKEN}/rules.git failed`, expected: "clone git+ssh://github.com/org/[REDACTED]/rules.git failed" },
    { raw: `clone ssh+git://git@github.com/org/${TOKEN}/rules.git failed`, expected: "clone ssh+git://[REDACTED]@github.com/org/[REDACTED]/rules.git failed" },
    { raw: `clone git://deploy:CANARYPASS@github.com/org/${TOKEN}/rules.git failed`, expected: "clone git://github.com/org/[REDACTED]/rules.git failed" },
  ];
  for (const { raw, expected } of cases) {
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      assert.equal(first, expected, `${name} F2 first pass for ${JSON.stringify(raw)}`);
      assert.ok(!first.includes(TOKEN) && !first.includes("CANARYPASS"), `${name} F2 leak: ${JSON.stringify(first)}`);
      assert.ok(first.endsWith(" failed"), `${name} F2 lost tail: ${JSON.stringify(first)}`);
      assert.equal(clean(first), first, `${name} F2 non-idempotent: first=${JSON.stringify(first)} second=${JSON.stringify(clean(first))}`);
    }
  }
});
