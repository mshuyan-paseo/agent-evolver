/**
 * 240-G-neon r3 (R100+R98 止损升级最终封箱): 根 URL 凭据扫描器架构根治回归。
 * 覆盖：
 *  - 必修 2：取消 64 字符固定预算，正向 O(n) 线性状态机支持任意长度 scheme 与控制间隙；
 *  - 修复引入 1：排除显式 host:port 正常 URL 在路径/查询/片段含 @ 时的凭据误报；
 *  - 修复引入 2：统一 O(n) 线性同行预扫描消除 / ? # \ 与空格续接的二次方性能回归；
 *  - 必修 4：真实未闭合密码阶段的受控同行 / ? # \ + 空格 + 未闭合/转义引号组合收口。
 * 所有密钥均为合成 CANARY 哨兵。
 */
import assert from "node:assert/strict";
import os from "node:os";
import test from "node:test";
import { redactText } from "../dist/collect/redactor.js";
import { scanPackLeakage } from "../dist/pack/lint-shared.js";
import {
  URL_USERINFO_RE,
  containsSecretToken,
  containsUrlCredential,
  redactSecretTokens,
} from "../dist/utils/secret-patterns.js";

const R = "<redacted>";
const BS = "\\";
const nonGlobal = () => (URL_USERINFO_RE.lastIndex = 0, URL_USERINFO_RE);

function assertPositive(raw: string, expected: string, secret: string): void {
  const runtime = containsUrlCredential(raw);
  const regex = nonGlobal().test(raw);
  assert.equal(runtime, true, `containsUrlCredential must detect ${JSON.stringify(raw)}`);
  assert.equal(containsSecretToken(raw), true, `containsSecretToken must detect ${JSON.stringify(raw)}`);
  assert.equal(regex, true, `URL_USERINFO_RE must detect ${JSON.stringify(raw)}`);
  const masked = redactSecretTokens(raw, () => R);
  assert.equal(masked, expected, `redactSecretTokens output for ${JSON.stringify(raw)}`);
  assert.ok(!masked.includes(secret), `redactSecretTokens leaked ${JSON.stringify(secret)} for ${JSON.stringify(raw)}: ${JSON.stringify(masked)}`);
  assert.equal(redactSecretTokens(masked, () => R), masked, `idempotent for ${JSON.stringify(raw)}`);
  const collected = redactText(raw, { homeDir: os.tmpdir() });
  assert.ok(!collected.includes(secret), `collector leaked ${JSON.stringify(secret)} for ${JSON.stringify(raw)}: ${JSON.stringify(collected)}`);
  if (raw.startsWith("{")) {
    assert.doesNotThrow(() => JSON.parse(collected), `collector must keep JSON parseable for ${JSON.stringify(raw)}: ${JSON.stringify(collected)}`);
  }
  const issues: Array<{ code: string; message: string }> = [];
  scanPackLeakage([{ file: "SKILL.md", text: `remote ${raw} rejected` }], issues as never, { scope: "global" });
  assert.ok(issues.some((i) => i.code === "LEAK_URL_PASSWORD"), `lint missed ${JSON.stringify(raw)}`);
}

function assertNormalHostPortNegative(raw: string): void {
  const runtime = containsUrlCredential(raw);
  const regex = nonGlobal().test(raw);
  assert.equal(runtime, false, `containsUrlCredential false positive on normal URL ${JSON.stringify(raw)}`);
  assert.equal(containsSecretToken(raw), false, `containsSecretToken false positive on normal URL ${JSON.stringify(raw)}`);
  assert.equal(regex, false, `URL_USERINFO_RE false positive on normal URL ${JSON.stringify(raw)}`);
  assert.equal(redactSecretTokens(raw, () => R), raw, `redactSecretTokens must preserve normal URL ${JSON.stringify(raw)}`);
  const collected = redactText(raw, { homeDir: os.tmpdir() });
  assert.ok(!collected.includes("<REDACTED:SECRET_"), `collector must not rewrite host:port as URL password for ${JSON.stringify(raw)}: ${JSON.stringify(collected)}`);
  const issues: Array<{ code: string; message: string }> = [];
  scanPackLeakage([{ file: "SKILL.md", text: `remote ${raw} rejected` }], issues as never, { scope: "global" });
  assert.ok(!issues.some((i) => i.code === "LEAK_URL_PASSWORD"), `lint false positive LEAK_URL_PASSWORD on normal URL ${JSON.stringify(raw)}: ${JSON.stringify(issues)}`);
}

test("240-G-neon-r3 [必修2]: arbitrary-length scheme and >64 control-gap scheme are detected linearly without 64-char truncation", () => {
  const longScheme = "a".repeat(70);
  const longCustomScheme = "x".repeat(60) + "+ssh";
  const cases: Array<{ raw: string; expected: string }> = [
    {
      raw: `${longScheme}://user:CANARY@localhost/repo.git`,
      expected: `${longScheme}://${R}@localhost/repo.git`,
    },
    {
      raw: `${longCustomScheme}://user:CANARY@localhost/repo.git`,
      expected: `${longCustomScheme}://${R}@localhost/repo.git`,
    },
    {
      raw: `h${"\t".repeat(70)}ttps:user:CANARY@localhost/repo.git`,
      expected: `https://${R}@localhost/repo.git`,
    },
    {
      raw: `h${"\t".repeat(70)}ttps://user:CANARY@localhost/repo.git`,
      expected: `https://${R}@localhost/repo.git`,
    },
    {
      raw: `ht${"\t".repeat(70)}tps://user:CANARY@localhost/repo.git`,
      expected: `https://${R}@localhost/repo.git`,
    },
    {
      raw: `h${"\r\n".repeat(40)}ttps:user:CANARY@localhost/repo.git`,
      expected: `https://${R}@localhost/repo.git`,
    },
    {
      raw: `s${"\n".repeat(70)}sh://user:CANARY@localhost/repo.git`,
      expected: `ssh://${R}@localhost/repo.git`,
    },
    {
      raw: `hello\nhttps:user:CANARY@localhost/repo.git`,
      expected: `hello\nhttps://${R}@localhost/repo.git`,
    },
  ];
  for (const { raw, expected } of cases) assertPositive(raw, expected, "CANARY");
});

test("240-G-neon-r3 [修复引入1]: normal host:port URLs with @scope/email/mention in path/query/fragment are never flagged or rewritten", () => {
  const normals = [
    "https://registry.example.com:443/@scope/pkg",
    "https://registry.npmjs.org:443/@types/node",
    "https://example.com:443/docs/alice@example.com",
    "https://example.com:8443/path?email=alice@example.com",
    "https://example.com:8443/path#user@example.com",
    "https://example.com:443/contact?to=bob@example.org&x=1",
    "https://example.com:443/path/@alice",
    "https://example.com:443/path/user@localhost",
    "https://example.com:443/path?x=@alice",
    "ssh://github.com:22/org/user@example.com/repo.git",
    "ssh://git@github.com:22/org/user@example.com/repo.git",
    "https://example.com:443/path/user@example.com.",
    "https://example.com:443/path/(user@example.com)",
    "http://localhost:3000/@scope/pkg",
    "http://127.0.0.1:8080/docs/alice@example.com",
    "https://example.com.:443/@scope/pkg",
    "https://example.com:443?email=alice@example.com",
    "https://example.com:443#user@example.com",
  ];
  for (const raw of normals) assertNormalHostPortNegative(raw);
});

test("240-G-neon-r3 [必修4]: unclosed passwords combining / ? # \\ with spaces and interior/escaped quotes are detected without crossing JSON boundaries", () => {
  const positives: Array<{ raw: string; expected: string }> = [
    { raw: "https://user:CANARY/PA SS@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:CANARY/ PASS@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:CANARY/  PASS@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:CANARY\\PA SS@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:CANARY/PA\"SS@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:CANARY?PA SS@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:CANARY#PA SS@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "ssh://user:CANARY/PA SS@localhost/repo.git", expected: `ssh://${R}@localhost/repo.git` },
    {
      raw: `{"url":"https://user:CANARY/PA${BS}"SS@localhost/repo.git","next":1}`,
      expected: `{"url":"https://${R}@localhost/repo.git","next":1}`,
    },
    {
      raw: "https://user:CANARY/PASS@localhost/repo.git next https://user:CANARY2/PA SS@localhost/x",
      expected: `https://${R}@localhost/repo.git next https://${R}@localhost/x`,
    },
  ];
  for (const { raw, expected } of positives) assertPositive(raw, expected, "CANARY");

  // R142 default-deny: dangling/unclosed credentials and invalid hosts MUST be masked instead of
  // leaking `CANARY`, while strictly respecting JSON closing quotes (no field crossing, valid JSON).
  const defaultDenyCases: Array<{ raw: string; expected: string }> = [
    {
      raw: `{"url":"https://user:CANARY/PA","email":"alice@example.com"}`,
      expected: `{"url":"https://${R}","email":"alice@example.com"}`,
    },
    {
      raw: `{"url":"https://user:CANARY/PA${BS.repeat(2)}","email":"alice@example.com"}`,
      expected: `{"url":"https://${R}","email":"alice@example.com"}`,
    },
    { raw: "https://user:CANARY/PASS@-", expected: `https://${R}` },
    { raw: "https://user:CANARY/PASS@[aaa%25zzz]/x", expected: `https://${R}` },
    { raw: "https://user:CANARY/PA SS\n@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
  ];
  for (const { raw, expected } of defaultDenyCases) assertPositive(raw, expected, "CANARY");
});

test("240-G-neon-r3 [修复引入2]: / ? # \\ and space password continuations plus scheme/colon floods stay strictly O(n) linear at 16KB and 32KB", () => {
  const measure = (fn: () => void): number => {
    const t0 = process.hrtime.bigint();
    fn();
    return Number(process.hrtime.bigint() - t0) / 1e6;
  };
  const generators: Array<[string, (n: number) => string, boolean]> = [
    ["slash-to-at", (n) => "https://user:pass" + "/a".repeat(n) + "@localhost/x", true],
    ["query-to-at", (n) => "https://user:pass" + "?a".repeat(n) + "@localhost/x", true],
    ["hash-to-at", (n) => "https://user:pass" + "#a".repeat(n) + "@localhost/x", true],
    ["backslash-to-at", (n) => "https://user:pass" + "\\a".repeat(n) + "@localhost/x", true],
    ["space-to-at", (n) => "https://user:pass" + " a".repeat(n) + "@localhost/x", true],
    // R142 default-deny: dangling `https://user:pass/...` without `@` is masked (true) and still O(n).
    ["slash-no-at", (n) => "https://user:pass" + "/a".repeat(n), true],
    ["multi-url-no-at", (n) => "https://u:p/a ".repeat(Math.floor(n / 7)), true],
    ["newline-to-at", (n) => "https://user:pass" + "\na".repeat(n) + "@localhost/x", true],
    ["scheme-ctrl-gap", (n) => "a\n".repeat(n), false],
  ];
  // Warm up JIT.
  for (const [, gen] of generators) containsUrlCredential(gen(500));

  for (const [name, gen, expected] of generators) {
    const input16k = gen(8000);
    const input32k = gen(16000);
    let res16 = false;
    let res32 = false;
    const ms16 = measure(() => { res16 = containsUrlCredential(input16k); });
    const ms32 = measure(() => { res32 = containsUrlCredential(input32k); });
    assert.equal(res16, expected, `${name} 16KB detection result`);
    assert.equal(res32, expected, `${name} 32KB detection result`);
    assert.ok(ms16 < 100, `${name} 16KB must be linear (<100ms), got ${ms16.toFixed(1)}ms`);
    assert.ok(ms32 < 200, `${name} 32KB must be linear (<200ms), got ${ms32.toFixed(1)}ms`);
  }
  const redactInput = "https://user:pass" + "/a".repeat(8000) + "@localhost/x";
  let redacted = "";
  const redactMs = measure(() => { redacted = redactSecretTokens(redactInput, () => R); });
  assert.equal(redacted, `https://${R}@localhost/x`);
  assert.ok(redactMs < 100, `redactSecretTokens 16KB slash-to-at must be linear (<100ms), got ${redactMs.toFixed(1)}ms`);
});
