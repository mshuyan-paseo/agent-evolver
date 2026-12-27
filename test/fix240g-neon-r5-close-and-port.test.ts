/**
 * 240-G-neon r5 (R100+R98 最终双点收口):
 *  - 必修 1：上下文感知的结构闭合字符 `}`/`]` 处理——无外层未引号容器时允许密码含 `},`/`} `/`],`/`] `/`}\n`/`]\n`（含 JSON 字符串内部），
 *    同时严格守住 JSON/容器负例与 32KB O(n) 线性性能；
 *  - 修复引入 1：`isHostPortAuthorityPrefix` 与 WHATWG 端口规范对齐——放行前导零端口、端口 `0`、空端口 `""` 及 `0..65535`，
 *    拒绝 `65536`/超界大数/非数字端口。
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
  assert.equal(containsUrlCredential(raw), true, `containsUrlCredential must detect ${JSON.stringify(raw)}`);
  assert.equal(containsSecretToken(raw), true, `containsSecretToken must detect ${JSON.stringify(raw)}`);
  assert.equal(nonGlobal().test(raw), true, `URL_USERINFO_RE must detect ${JSON.stringify(raw)}`);
  const masked = redactSecretTokens(raw, () => R);
  assert.equal(masked, expected, `redactSecretTokens output for ${JSON.stringify(raw)}`);
  assert.ok(!masked.includes(secret), `redactSecretTokens leaked ${JSON.stringify(secret)} for ${JSON.stringify(raw)}: ${JSON.stringify(masked)}`);
  assert.equal(redactSecretTokens(masked, () => R), masked, `idempotent for ${JSON.stringify(raw)}`);
  const collected = redactText(raw, { homeDir: os.tmpdir() });
  assert.ok(!collected.includes(secret), `collector leaked ${JSON.stringify(secret)} for ${JSON.stringify(raw)}: ${JSON.stringify(collected)}`);
  if (raw.startsWith("{") && !raw.startsWith("{\\")) {
    assert.doesNotThrow(() => JSON.parse(collected), `collector must keep JSON parseable for ${JSON.stringify(raw)}: ${JSON.stringify(collected)}`);
  }
  const issues: Array<{ code: string; message: string }> = [];
  scanPackLeakage([{ file: "SKILL.md", text: `remote ${raw} rejected` }], issues as never, { scope: "global" });
  assert.ok(issues.some((i) => i.code === "LEAK_URL_PASSWORD"), `lint missed ${JSON.stringify(raw)}`);
}

function assertNormalNegative(raw: string): void {
  assert.equal(containsUrlCredential(raw), false, `containsUrlCredential false positive for ${JSON.stringify(raw)}`);
  assert.equal(containsSecretToken(raw), false, `containsSecretToken false positive for ${JSON.stringify(raw)}`);
  assert.equal(nonGlobal().test(raw), false, `URL_USERINFO_RE false positive for ${JSON.stringify(raw)}`);
  assert.equal(redactSecretTokens(raw, () => R), raw, `redactSecretTokens must preserve ${JSON.stringify(raw)}`);
  const collected = redactText(raw, { homeDir: os.tmpdir() });
  assert.ok(!collected.includes("<REDACTED:SECRET_"), `collector rewrote normal URL as password for ${JSON.stringify(raw)}: ${JSON.stringify(collected)}`);
  const issues: Array<{ code: string; message: string }> = [];
  scanPackLeakage([{ file: "SKILL.md", text: `remote ${raw} rejected` }], issues as never, { scope: "global" });
  assert.ok(!issues.some((i) => i.code === "LEAK_URL_PASSWORD"), `lint false positive for ${JSON.stringify(raw)}: ${JSON.stringify(issues)}`);
}

test("240-G-neon-r5 [必修1]: context-aware }/] handling detects delimiter passwords with comma/space/newline without breaking container negatives or O(n)", () => {
  const positives: Array<{ raw: string; expected: string }> = [
    { raw: "https://user:CANARY/PA},SS@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:CANARY/PA} SS@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:CANARY/PA],SS@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:CANARY/PA] SS@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:CANARY/PA}\nSS@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:CANARY/PA]\nSS@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:CANARY/PA}\r\nSS@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:CANARY/PA]\r\nSS@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:CANARY?PA},SS@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:CANARY#PA],SS@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: `https://user:CANARY${BS}PA},SS@localhost/repo.git`, expected: `https://${R}@localhost/repo.git` },
    { raw: "ssh://user:CANARY/PA},SS@localhost/repo.git", expected: `ssh://${R}@localhost/repo.git` },
    { raw: "https://user:CANARY/PA}\"SS@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:CANARY/PA]\"SS@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:CANARY/PA{SS},TT@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:CANARY/PA[SS],TT@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    {
      raw: `{"url":"https://user:CANARY/PA},SS@localhost/repo.git","next":1}`,
      expected: `{"url":"https://${R}@localhost/repo.git","next":1}`,
    },
    {
      raw: `{"url":"https://user:CANARY/PA} SS@localhost/repo.git","next":1}`,
      expected: `{"url":"https://${R}@localhost/repo.git","next":1}`,
    },
    {
      raw: `{"url":"https://user:CANARY/PA],SS@localhost/repo.git","next":1}`,
      expected: `{"url":"https://${R}@localhost/repo.git","next":1}`,
    },
    {
      raw: `{"url":"https://user:CANARY/PA},SS@localhost/repo.git","next":"alice@example.com"}`,
      expected: `{"url":"https://${R}@localhost/repo.git","next":"alice@example.com"}`,
    },
    {
      raw: `{${BS}"url${BS}":${BS}"https://user:CANARY/PA},SS@localhost/repo.git${BS}",${BS}"next${BS}":1}`,
      expected: `{${BS}"url${BS}":${BS}"https://${R}@localhost/repo.git${BS}",${BS}"next${BS}":1}`,
    },
    {
      raw: "function deploy() {\n  run https://user:CANARY/PA},SS@localhost/repo.git\n}",
      expected: `function deploy() {\n  run https://${R}@localhost/repo.git\n}`,
    },
  ];
  for (const { raw, expected } of positives) assertPositive(raw, expected, "CANARY");

  // R142 default-deny: dangling `user:pass/...` credentials inside JSON/containers are masked
  // without crossing JSON closing quotes, unquoted container delimiters, or neighbor emails.
  const boundaryCases: Array<{ raw: string; expected: string; secret: string }> = [
    {
      raw: `{"url":"https://user:pass/a"}, "email":"alice@example.com"`,
      expected: `{"url":"https://${R}"}, "email":"alice@example.com"`,
      secret: "pass",
    },
    {
      raw: `{"url":"https://user:CANARY/PA","email":"alice@example.com"}`,
      expected: `{"url":"https://${R}","email":"alice@example.com"}`,
      secret: "CANARY",
    },
    {
      raw: `{"url":"https://user:CANARY/PA",\n"email":"alice@example.com"}`,
      expected: `{"url":"https://${R}",\n"email":"alice@example.com"}`,
      secret: "CANARY",
    },
    {
      raw: `{"url":"https://user:CANARY/PA${BS.repeat(2)}","email":"alice@example.com"}`,
      expected: `{"url":"https://${R}","email":"alice@example.com"}`,
      secret: "CANARY",
    },
    {
      raw: `{"url":"https://user:CANARY/PA","next":1}\n{"email":"alice@example.com"}`,
      expected: `{"url":"https://${R}","next":1}\n{"email":"alice@example.com"}`,
      secret: "CANARY",
    },
    {
      raw: "{url: https://user:pass/a} email alice@example.com",
      expected: `{url: https://${R}} email alice@example.com`,
      secret: "pass",
    },
    {
      raw: "{url: https://user:CANARY/PA} email alice@example.com",
      expected: `{url: https://${R}} email alice@example.com`,
      secret: "CANARY",
    },
    {
      raw: "{url: https://user:pass} email alice@example.com",
      expected: `{url: https://${R}} email alice@example.com`,
      secret: "pass",
    },
    {
      raw: "[https://user:pass/a], alice@example.com",
      expected: `[https://${R}], alice@example.com`,
      secret: "pass",
    },
    {
      raw: "[https://user:CANARY/PA], alice@example.com",
      expected: `[https://${R}], alice@example.com`,
      secret: "CANARY",
    },
    {
      raw: "[https://user:pass], alice@example.com",
      expected: `[https://${R}], alice@example.com`,
      secret: "pass",
    },
    {
      raw: "[{url: https://user:pass/a}], alice@example.com",
      expected: `[{url: https://${R}}], alice@example.com`,
      secret: "pass",
    },
    {
      raw: "{url: https://user:pass/a}\nemail: alice@example.com",
      expected: `{url: https://${R}}\nemail: alice@example.com`,
      secret: "pass",
    },
    {
      raw: "[https://user:pass/a]\nalice@example.com",
      expected: `[https://${R}]\nalice@example.com`,
      secret: "pass",
    },
    {
      raw: "{\n  url: https://user:pass/a\n}\nalice@example.com",
      expected: `{\n  url: https://${R}\n}\nalice@example.com`,
      secret: "pass",
    },
    {
      raw: `https://user:pass/a {"email":"alice@example.com"}`,
      expected: `https://${R} {"email":"alice@example.com"}`,
      secret: "pass",
    },
    {
      raw: `https://user:pass/a ["alice@example.com"]`,
      expected: `https://${R} ["alice@example.com"]`,
      secret: "pass",
    },
    {
      raw: "https://user:CANARY/PA} SS\n@localhost/repo.git",
      expected: `https://${R}@localhost/repo.git`,
      secret: "CANARY",
    },
  ];
  for (const { raw, expected, secret } of boundaryCases) {
    assert.equal(containsUrlCredential(raw), true, `default-deny must detect ${JSON.stringify(raw)}`);
    assert.equal(nonGlobal().test(raw), true, `URL_USERINFO_RE must agree on ${JSON.stringify(raw)}`);
    const masked = redactSecretTokens(raw, () => R);
    assert.equal(masked, expected, `boundary-safe masking for ${JSON.stringify(raw)}`);
    assert.ok(!masked.includes(secret), `must not leak ${secret} in ${JSON.stringify(masked)}`);
    assert.equal(redactSecretTokens(masked, () => R), masked, `idempotent for ${JSON.stringify(raw)}`);
  }

  // 32KB linear performance checks.
  const perfCases: Array<[string, string, boolean]> = [
    ["brace-close-32k", "https://user:pass" + "},".repeat(8000) + "@localhost/x", true],
    ["bracket-close-32k", "https://user:pass" + "],".repeat(8000) + "@localhost/x", true],
    ["brace-slash-nl-32k", "https://user:pass" + "/{a\n".repeat(6000) + "@localhost/x", true],
    // R142 default-deny: dangling `https://user:pass/a` inside containers is masked (true) and still O(n).
    ["unquoted-container-32k", "{url: https://user:pass/a} ".repeat(1200), true],
  ];
  for (const [, sample] of perfCases) containsUrlCredential(sample.slice(0, 1024));
  for (const [name, sample, expected] of perfCases) {
    const t0 = process.hrtime.bigint();
    const res = containsUrlCredential(sample);
    const dt = Number(process.hrtime.bigint() - t0) / 1e6;
    assert.equal(res, expected, `32KB perf result for ${name}`);
    assert.ok(dt < 150, `32KB perf ${name} must be linear (<150ms), got ${dt.toFixed(1)}ms`);
  }
});

test("240-G-neon-r5 [修复引入1]: WHATWG-valid leading-zero, zero, empty, and max (65535) ports on normal URLs are never flagged or rewritten", () => {
  const normals = [
    "https://registry.example.com:0443/@scope/pkg",
    "http://intranet:08080/@scope/pkg",
    "http://intranet:00080/@scope/pkg",
    "http://intranet:0000000000080/@scope/pkg",
    "http://intranet:0/@scope/pkg",
    "http://intranet:0000/@scope/pkg",
    "http://localhost:08080/@scope/pkg",
    "http://127.0.0.1:08080/@scope/pkg",
    "http://127.0.0.1:0/@scope/pkg",
    "http://[::1]:08080/@scope/pkg",
    "http://intranet:65535/@scope/pkg",
    "http://intranet:065535/@scope/pkg",
    "http://my-service:03000/docs/alice@example.com",
    "http://my_host:08080/path?email=alice@example.com",
    "ssh://git@intranet:022/org/alice@example.com/repo.git",
    "http://intranet:08080?email=alice@example.com",
    "http://intranet:0#alice@example.com",
  ];
  for (const raw of normals) {
    assert.doesNotThrow(() => new URL(raw), `fixture must be WHATWG-valid: ${raw}`);
    assertNormalNegative(raw);
  }
  // R142 default-deny: empty-port `:/...@` cannot be strictly distinguished from a `/`-prefixed
  // password (`https://user:/PASS@host`), so it is masked deterministically and idempotently.
  const emptyPortDefaultDeny: Array<{ raw: string; expected: string }> = [
    { raw: "http://intranet:/@scope/pkg", expected: `http://${R}@scope/pkg` },
    { raw: "https://registry.example.com:/@scope/pkg", expected: `https://${R}@scope/pkg` },
    { raw: "http://localhost:/@scope/pkg", expected: `http://${R}@scope/pkg` },
    { raw: "http://[::1]:/@scope/pkg", expected: `http://${R}@scope/pkg` },
    { raw: "ssh://git@intranet:/org/alice@example.com/repo.git", expected: `ssh://${R}@example.com/repo.git` },
  ];
  for (const { raw, expected } of emptyPortDefaultDeny) {
    assert.doesNotThrow(() => new URL(raw), `fixture must be WHATWG-valid: ${raw}`);
    assert.equal(containsUrlCredential(raw), true, `default-deny masks ambiguous empty-port ${raw}`);
    const masked = redactSecretTokens(raw, () => R);
    assert.equal(masked, expected);
    assert.equal(redactSecretTokens(masked, () => R), masked, `idempotent for ${raw}`);
  }

  // Out-of-range (>65535), huge numeric, non-digit ports, and direct credentials remain detected.
  const positives: Array<{ raw: string; expected: string; secret: string }> = [
    { raw: "https://user:65536/PASS@localhost/repo.git", expected: `https://${R}@localhost/repo.git`, secret: "65536" },
    { raw: "https://user:065536/PASS@localhost/repo.git", expected: `https://${R}@localhost/repo.git`, secret: "065536" },
    { raw: "https://user:99999999999999999999/PASS@localhost/repo.git", expected: `https://${R}@localhost/repo.git`, secret: "99999999999999999999" },
    { raw: "https://user:abc/PASS@localhost/repo.git", expected: `https://${R}@localhost/repo.git`, secret: "abc" },
    { raw: "https://user:12345abc/PASS@localhost/repo.git", expected: `https://${R}@localhost/repo.git`, secret: "12345abc" },
    { raw: "https://user:01234@localhost/repo.git", expected: `https://${R}@localhost/repo.git`, secret: "01234" },
    { raw: "http://intranet:65536/@scope/pkg", expected: `http://${R}@scope/pkg`, secret: "65536" },
    { raw: "http://intranet:abc/@scope/pkg", expected: `http://${R}@scope/pkg`, secret: "abc" },
  ];
  for (const { raw, expected, secret } of positives) assertPositive(raw, expected, secret);
});
