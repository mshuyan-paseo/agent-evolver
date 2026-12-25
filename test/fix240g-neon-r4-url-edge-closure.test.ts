/**
 * 240-G-neon r4 (R100+R98 最终收口): 根 URL 凭据扫描器深度对抗闭合回归。
 * 覆盖：
 *  - 必修 1：普通单词 + 换行 + special/transport/自定义 scheme 内部带控制间隙时精确选中 scheme 起点并保留前文；
 *  - 必修 2：分隔符 / ? # \ 后无空白折行续接（LF/CRLF）及纯文本密码含 {} / [] 上下文感知识别（严守 JSON 边界且 32KB 线性）；
 *  - 修复引入 1：单标签/连字符/下划线/大小写正常 host:port URL 路径/查询含 @ 零误报零改写。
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
  if (raw.startsWith("{")) {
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

test("240-G-neon-r4 [必修1]: word + newline + control-gapped special/transport/custom scheme selects true scheme start and preserves preceding text", () => {
  const cases: Array<{ raw: string; expected: string }> = [
    {
      raw: `hello\nh${"\t".repeat(5)}ttps:user:CANARY@localhost/repo.git`,
      expected: `hello\nhttps://user:${R}@localhost/repo.git`,
    },
    {
      raw: `hello\nh${"\t".repeat(70)}ttps:user:CANARY@localhost/repo.git`,
      expected: `hello\nhttps://user:${R}@localhost/repo.git`,
    },
    {
      raw: `hello\nh${"\t".repeat(70)}ttps://user:CANARY@localhost/repo.git`,
      expected: `hello\nhttps://user:${R}@localhost/repo.git`,
    },
    {
      raw: `hello\nht${"\t".repeat(5)}tps:user:CANARY@localhost/repo.git`,
      expected: `hello\nhttps://user:${R}@localhost/repo.git`,
    },
    {
      raw: `hello\nht${"\t".repeat(5)}ps://user:CANARY@localhost/repo.git`,
      expected: `hello\nhtps://user:${R}@localhost/repo.git`,
    },
    {
      raw: `hello\nh\nttps:user:CANARY@localhost/repo.git`,
      expected: `hello\nhttps://user:${R}@localhost/repo.git`,
    },
    {
      raw: `hello\nh\nt\nt\np\ns:user:CANARY@localhost/repo.git`,
      expected: `hello\nhttps://user:${R}@localhost/repo.git`,
    },
    {
      raw: `hello\nh${"\t".repeat(5)}ttps:user:CANARY@localhost/repo.git tail`,
      expected: `hello\nhttps://user:${R}@localhost/repo.git tail`,
    },
    {
      raw: `hello\thttps:user:CANARY@localhost/repo.git`,
      expected: `hello\thttps://user:${R}@localhost/repo.git`,
    },
    {
      raw: `hello\ngit+\tssh://user:CANARY@localhost/repo.git`,
      expected: `hello\ngit+ssh://user:${R}@localhost/repo.git`,
    },
    {
      raw: `hello\ns${"\n".repeat(70)}sh://user:CANARY@localhost/repo.git`,
      expected: `hello\nssh://user:${R}@localhost/repo.git`,
    },
  ];
  for (const { raw, expected } of cases) assertPositive(raw, expected, "CANARY");
  assertNormalNegative("word\nuser:CANARY@localhost/repo.git");
});

test("240-G-neon-r4 [必修2]: delimiter + newline continuation and plaintext {}/[] passwords are detected without crossing JSON boundaries or breaking O(n)", () => {
  const positives: Array<{ raw: string; expected: string }> = [
    { raw: "https://user:CANARY/PA\nSS@localhost/repo.git", expected: `https://user:${R}@localhost/repo.git` },
    { raw: "https://user:CANARY?PA\nSS@localhost/repo.git", expected: `https://user:${R}@localhost/repo.git` },
    { raw: "https://user:CANARY#PA\nSS@localhost/repo.git", expected: `https://user:${R}@localhost/repo.git` },
    { raw: "https://user:CANARY\\PA\nSS@localhost/repo.git", expected: `https://user:${R}@localhost/repo.git` },
    { raw: "https://user:CANARY/PA\r\nSS@localhost/repo.git", expected: `https://user:${R}@localhost/repo.git` },
    { raw: "https://user:CANARY/\nPASS@localhost/repo.git", expected: `https://user:${R}@localhost/repo.git` },
    { raw: "https://user:CANARY/PA\nSS/TT@localhost/repo.git", expected: `https://user:${R}@localhost/repo.git` },
    { raw: "https://user:CANARY/PA{SS@localhost/repo.git", expected: `https://user:${R}@localhost/repo.git` },
    { raw: "https://user:CANARY/PA}SS@localhost/repo.git", expected: `https://user:${R}@localhost/repo.git` },
    { raw: "https://user:CANARY/PA[SS@localhost/repo.git", expected: `https://user:${R}@localhost/repo.git` },
    { raw: "https://user:CANARY/PA]SS@localhost/repo.git", expected: `https://user:${R}@localhost/repo.git` },
    { raw: "https://user:CANARY]PASS/FOO@localhost/repo.git", expected: `https://user:${R}@localhost/repo.git` },
    {
      raw: `{"url":"https://user:CANARY/PA{SS}@localhost/repo.git","next":1}`,
      expected: `{"url":"https://user:${R}@localhost/repo.git","next":1}`,
    },
    {
      raw: "https://user:CANARY/PASS\nhttps://user:CANARY2@localhost/repo.git",
      expected: `https://user:CANARY/PASS\nhttps://user:${R}@localhost/repo.git`,
    },
  ];
  for (const { raw, expected } of positives) {
    assertPositive(raw, expected, raw.includes("CANARY2") ? "CANARY2" : "CANARY");
  }

  // Strict negatives: space + newline, JSON field boundaries, container boundaries.
  const negatives = [
    "https://user:CANARY/PA SS\n@localhost/repo.git",
    `{"url":"https://user:CANARY/PA",\n"email":"alice@example.com"}`,
    "https://user:pass/path\nnext line alice@example.com",
    "{url: https://user:pass/a} email alice@example.com",
    "[https://user:pass/a], alice@example.com",
    `https://user:pass/a {"email":"alice@example.com"}`,
    `https://user:pass/a ["alice@example.com"]`,
  ];
  for (const raw of negatives) {
    assert.equal(containsUrlCredential(raw), false, `false positive for boundary ${JSON.stringify(raw)}`);
    assert.equal(nonGlobal().test(raw), false, `URL_USERINFO_RE false positive for boundary ${JSON.stringify(raw)}`);
    assert.equal(redactSecretTokens(raw, () => R), raw, `must preserve boundary negative ${JSON.stringify(raw)}`);
  }

  // 32KB delimiter + newline flood must remain strictly O(n) linear.
  const input32k = "https://user:pass" + "/a\n".repeat(10000) + "@localhost/x";
  containsUrlCredential("https://user:pass" + "/a\n".repeat(500) + "@localhost/x");
  const t0 = process.hrtime.bigint();
  const hit = containsUrlCredential(input32k);
  const dt = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.equal(hit, true);
  assert.ok(dt < 150, `32KB delimiter+newline must be linear (<150ms), got ${dt.toFixed(1)}ms`);
});

test("240-G-neon-r4 [修复引入1]: single-label, hyphenated and underscored host:port URLs are never flagged or rewritten", () => {
  const normals = [
    "http://intranet:8080/@scope/pkg",
    "https://my-service:3000/docs/alice@example.com",
    "http://my_host:8080/path?email=alice@example.com",
    "http://Intranet:8080/@scope/pkg",
    "http://api-v2.:8080/@scope/pkg",
    "ssh://git@intranet:22/org/alice@example.com/repo.git",
    "http://intranet:8080/@scope/pkg docs",
    "http://intranet:8080/docs/alice@example.com docs",
    "http://[::1]:3000/@scope/pkg",
    "ssh://git@[::1]:22/org/alice@example.com",
  ];
  for (const raw of normals) assertNormalNegative(raw);

  // Genuine credentials with non-port / out-of-range passwords remain detected (r5 aligns leading-zero
  // WHATWG ports 0..65535 such as :08080/:01234 with normal URLs; >65535 like :065536/:99999 stay flagged).
  assertPositive("https://user:CANARY/PASS@localhost/repo.git", `https://user:${R}@localhost/repo.git`, "CANARY");
  assertPositive("https://user:12345abc/PASS@localhost/repo.git", `https://user:${R}@localhost/repo.git`, "12345abc");
  assertPositive("https://user:065536/PASS@localhost/repo.git", `https://user:${R}@localhost/repo.git`, "065536");
  assertPositive("https://user:99999/PASS@localhost/repo.git", `https://user:${R}@localhost/repo.git`, "99999");
});
