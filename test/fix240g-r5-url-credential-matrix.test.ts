/**
 * 240-G-r5 (R100): D5 全局架构收口对抗矩阵。
 * 覆盖数字前导密码、WHATWG IDN/百分号/下划线主机、序列化 JSON \" 转义引号、端口+正文邮箱假阳性，
 * 并逐条断言运行时 contains/redact/collector/lint 与导出 URL_USERINFO_RE 的检测口径完全一致。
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

function assertLintHit(raw: string): void {
  const issues: Array<{ code: string; message: string }> = [];
  scanPackLeakage([{ file: "SKILL.md", text: `remote ${raw} rejected` }], issues as never, { scope: "global" });
  assert.ok(issues.some((issue) => issue.code === "LEAK_URL_PASSWORD"), `lint missed ${JSON.stringify(raw)}: ${JSON.stringify(issues)}`);
}

function assertPositive(raw: string, expected: string, secret: string): void {
  const runtime = containsUrlCredential(raw);
  const contains = containsSecretToken(raw);
  const regex = nonGlobal().test(raw);
  assert.equal(runtime, true, `containsUrlCredential must detect ${JSON.stringify(raw)}`);
  assert.equal(contains, true, `containsSecretToken must detect ${JSON.stringify(raw)}`);
  assert.equal(regex, runtime, `URL_USERINFO_RE and runtime must agree true on ${JSON.stringify(raw)} (regex=${regex}, runtime=${runtime})`);
  const masked = redactSecretTokens(raw, () => R);
  assert.equal(masked, expected, `redactSecretTokens output for ${JSON.stringify(raw)}`);
  assert.ok(!masked.includes(secret), `redactSecretTokens leaked ${JSON.stringify(secret)} for ${JSON.stringify(raw)}: ${JSON.stringify(masked)}`);
  assert.equal(redactSecretTokens(masked, () => R), masked, `redactSecretTokens must be idempotent for ${JSON.stringify(raw)}`);
  const collected = redactText(raw, { homeDir: os.tmpdir() });
  assert.ok(!collected.includes(secret), `collector leaked ${JSON.stringify(secret)} for ${JSON.stringify(raw)}: ${JSON.stringify(collected)}`);
  if (raw.startsWith("{")) {
    assert.doesNotThrow(() => JSON.parse(collected), `collector must leave JSON serialization parseable for ${JSON.stringify(raw)}: ${JSON.stringify(collected)}`);
  }
  assertLintHit(raw);
}

function assertNegative(raw: string): void {
  const runtime = containsUrlCredential(raw);
  const contains = containsSecretToken(raw);
  const regex = nonGlobal().test(raw);
  assert.equal(runtime, false, `containsUrlCredential false positive for ${JSON.stringify(raw)}`);
  assert.equal(contains, false, `containsSecretToken false positive for ${JSON.stringify(raw)}`);
  assert.equal(regex, runtime, `URL_USERINFO_RE and runtime must agree false on ${JSON.stringify(raw)} (regex=${regex}, runtime=${runtime})`);
  assert.equal(redactSecretTokens(raw, () => R), raw, `redactSecretTokens must preserve non-credential text ${JSON.stringify(raw)}`);
  const issues: Array<{ code: string; message: string }> = [];
  scanPackLeakage([{ file: "SKILL.md", text: raw }], issues as never, { scope: "global" });
  assert.ok(!issues.some((issue) => issue.code === "LEAK_URL_PASSWORD"), `lint false positive for ${JSON.stringify(raw)}: ${JSON.stringify(issues)}`);
}

test("240-G-r5 [必修-1]: numeric-leading passwords across newline/CR/quote/space and dotted/@ usernames are detected and fully masked", () => {
  const cases: Array<{ raw: string; expected: string }> = [
    { raw: "https://user:12345\n@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:12345\r\n@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:12345\nabc@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:12345\"dq@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:12345 spaced@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:12345abc@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:12345abc spaced@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:12345abc\"dq@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:12345abc\r@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:12345abc\r@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:12345\n@localhost:8080/repo.git", expected: `https://${R}@localhost:8080/repo.git` },
    { raw: "https://user.name:12345\n@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user@name:12345\r\n@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user.name:12345\"dq@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user@name:12345 spaced@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user.name:12345abc\n@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user@name:12345abc\"dq@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user.name:12345 spaced@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:12345 spaced@example.com/repo.git", expected: `https://${R}@example.com/repo.git` },
  ];
  for (const { raw, expected } of cases) assertPositive(raw, expected, "12345");
});

test("240-G-r5 [必修-2]: WHATWG host validation accepts IDN/percent-encoded/underscore/IPv6 hosts in runtime and exported regex", () => {
  const cases: Array<{ raw: string; expected: string }> = [
    { raw: "https://user:CANARYPASS240G@例え.jp/repo.git", expected: `https://${R}@例え.jp/repo.git` },
    { raw: "https://user:CANARY PASS@例え.jp/repo.git", expected: `https://${R}@例え.jp/repo.git` },
    { raw: "https://user:CANARY\n@%67ithub.com/repo.git", expected: `https://${R}@%67ithub.com/repo.git` },
    { raw: "https://user:CANARY\n@_git.example/repo.git", expected: `https://${R}@_git.example/repo.git` },
    { raw: "https://user:CANARY PASS@%67ithub.com/repo.git", expected: `https://${R}@%67ithub.com/repo.git` },
    { raw: "https://user:CANARY\t@_git.example/repo.git", expected: `https://${R}@_git.example/repo.git` },
    { raw: "https://user:CANARYPASS240G@[2001:db8::1]/repo.git", expected: `https://${R}@[2001:db8::1]/repo.git` },
    { raw: "https://user:CANARYPASS240G@例え.jp/repo.git", expected: `https://${R}@例え.jp/repo.git` },
    {
      raw: `{"url":"https://user:CANARYPASS240G@例え.jp/repo.git","next":1}`,
      expected: `{"url":"https://${R}@例え.jp/repo.git","next":1}`,
    },
    {
      raw: `{"url":"https://user:CANARY PASS@%67ithub.com/repo.git","next":1}`,
      expected: `{"url":"https://${R}@%67ithub.com/repo.git","next":1}`,
    },
  ];
  for (const { raw, expected } of cases) assertPositive(raw, expected, "CANARY");
});

test("240-G-r5 [必修-3]: serialized JSON escaped-quote passwords with odd backslash runs are detected/masked without crossing fields", () => {
  const cases: Array<{ raw: string; expected: string; secret: string }> = [
    {
      raw: `{"url":"https://user:CANARY${BS}"dq@localhost/repo.git","next":1}`,
      expected: `{"url":"https://${R}@localhost/repo.git","next":1}`,
      secret: "CANARY",
    },
    {
      raw: `{"url":"https://user:CANARY${BS.repeat(3)}"dq@例え.jp/repo.git","next":1}`,
      expected: `{"url":"https://${R}@例え.jp/repo.git","next":1}`,
      secret: "CANARY",
    },
    {
      raw: `{"url":"https://user:12345${BS}"dq@localhost/repo.git","next":1}`,
      expected: `{"url":"https://${R}@localhost/repo.git","next":1}`,
      secret: "12345",
    },
    {
      raw: `{"url":"https://user.name:CANARY${BS}"dq@localhost/repo.git","next":1}`,
      expected: `{"url":"https://${R}@localhost/repo.git","next":1}`,
      secret: "CANARY",
    },
    {
      raw: `{"url":"https://user:CANARY${BS}"dq${BS}"end@localhost/repo.git","next":1}`,
      expected: `{"url":"https://${R}@localhost/repo.git","next":1}`,
      secret: "CANARY",
    },
    {
      raw: `{"url":"https://user:CANARY${BS.repeat(3)}"dq@_git.example/repo.git","next":1}`,
      expected: `{"url":"https://${R}@_git.example/repo.git","next":1}`,
      secret: "CANARY",
    },
  ];
  for (const { raw, expected, secret } of cases) {
    assert.doesNotThrow(() => JSON.parse(raw), `fixture itself must be valid JSON serialization: ${JSON.stringify(raw)}`);
    assertPositive(raw, expected, secret);
  }
});

test("240-G-r5 [S2]: 30 adversarial negative classes (host:port+prose/email, mentions, JSON, multiline) are false and byte-preserved in both engines", () => {
  const negatives: string[] = [
    "https://github.com\n@alice",
    "https://github.com:443\n@alice",
    "ssh://git@github.com\n@alice",
    "ssh://git@github.com:443\n@alice",
    "https://github.com\n:80@example.com",
    "https://github.com\nuser@example.com",
    "https://github.com\nuser:pass@example.com",
    "https://user.name\nuser:pass@example.com",
    "https://user.\nname:pass@example.com",
    "{\"url\":\"https://example.com/a\", \"next\": 1}",
    "{\"url\":\"https://example.com/a\"}",
    "{\"url\":\"https://example.com\",\"email\":\"alice@example.com\"}",
    "ordinary sentence https://example.com/path has no password here",
    "ordinary sentence https://example.com: note without an at-host in this line",
    "plain multiline\ntext with a:colon and user@example.com",
    "https://example.com:443 email alice@example.com",
    "https://example.com:8080, contact alice@example.com",
    "https://example.com:8080; contact alice@example.com",
    "https://example.com:8080. contact alice@example.com",
    "https://example.com:443\temail alice@example.com",
    "https://example.com:443\nemail alice@example.com",
    "https://example.com:443, contact alice@example.com",
    "https://example.com:8443 please email alice@example.com",
    "https://example.com:443 email@example.com",
    "https://example.com:443: contact alice@example.com",
  ];
  assert.equal(negatives.length, 25);
  for (const raw of negatives) assertNegative(raw);
  // R142 default-deny contract: the 5 previously-exempted dangling/truncated/space+newline
  // credential shapes are now masked (never leaked in plaintext) while still respecting JSON
  // closing quote boundaries and preserving neighboring JSON fields.
  for (const [raw, expected] of [
    ["{\"url\":\"https://user:pass\",\"email\":\"alice@example.com\"}", `{"url":"https://${R}","email":"alice@example.com"}`],
    ["{\"url\":\"https://user:pass with space\",\"email\":\"alice@example.com\"}", `{"url":"https://${R} with space","email":"alice@example.com"}`],
    ["{\"url\":\"https://user:CANARYPASS240G\",\"next\":1}", `{"url":"https://${R}","next":1}`],
    [`{"url":"https://user:CANARY${BS.repeat(2)}","email":"alice@example.com"}`, `{"url":"https://${R}","email":"alice@example.com"}`],
    ["https://user:CANARYPASS240G spaced\n@localhost/repo.git", `https://${R}@localhost/repo.git`],
  ] as const) {
    assert.equal(containsUrlCredential(raw), true, `default-deny masks ${raw}`);
    const out = redactSecretTokens(raw, () => R);
    assert.equal(out, expected);
    if (raw.startsWith("{")) assert.doesNotThrow(() => JSON.parse(out), `JSON preserved: ${out}`);
    assert.equal(redactSecretTokens(out, () => R), out, "idempotent");
  }
  // Runtime/collector must not mutate the URL part into a password redaction for port+prose samples.
  for (const raw of [
    "https://example.com:443 email alice@example.com",
    "https://example.com:8080, contact alice@example.com",
    "https://example.com:443 email@example.com",
    "https://example.com:8080; alice@example.com",
  ]) {
    const collected = redactText(raw, { homeDir: os.tmpdir() });
    assert.ok(collected.startsWith("https://example.com:"), `collector changed URL part for ${JSON.stringify(raw)}: ${JSON.stringify(collected)}`);
    assert.ok(!collected.includes("SECRET_"), `collector treated false-positive text as URL password for ${JSON.stringify(raw)}: ${JSON.stringify(collected)}`);
  }
});
