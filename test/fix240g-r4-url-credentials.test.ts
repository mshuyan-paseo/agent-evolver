/**
 * 240-G-r4 (R100 终审追加): D5 换行紧邻 @、带点/@ 用户名跨行、引号密码与原始空格密码。
 * 所有密钥均为合成 CANARY 哨兵；运行时、URL_USERINFO_RE、lint 与 collector 必须同口径。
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

function assertDetectedAndMasked(raw: string, expected: string, secret: string): void {
  assert.equal(containsUrlCredential(raw), true, `containsUrlCredential must detect ${JSON.stringify(raw)}`);
  assert.equal(containsSecretToken(raw), true, `containsSecretToken must detect ${JSON.stringify(raw)}`);
  assert.equal(nonGlobal().test(raw), true, `URL_USERINFO_RE must detect ${JSON.stringify(raw)}`);
  const out = redactSecretTokens(raw, () => R);
  assert.equal(out, expected, `redaction output for ${JSON.stringify(raw)}`);
  assert.ok(!out.includes(secret), `redaction leaked ${JSON.stringify(secret)} for ${JSON.stringify(raw)}: ${JSON.stringify(out)}`);
  assert.equal(redactSecretTokens(out, () => R), out, `redaction must be idempotent for ${JSON.stringify(raw)}`);
  const collected = redactText(raw, { homeDir: os.tmpdir() });
  assert.ok(!collected.includes(secret), `collector leaked ${JSON.stringify(secret)} for ${JSON.stringify(raw)}: ${JSON.stringify(collected)}`);
  const issues: Array<{ code: string; message: string }> = [];
  scanPackLeakage([{ file: "SKILL.md", text: `remote ${raw} rejected` }], issues as never, { scope: "global" });
  assert.ok(issues.some((issue) => issue.code === "LEAK_URL_PASSWORD"), `lint gate missed ${JSON.stringify(raw)}: ${JSON.stringify(issues)}`);
}

function assertNotDetected(raw: string): void {
  assert.equal(containsUrlCredential(raw), false, `containsUrlCredential false positive for ${JSON.stringify(raw)}`);
  assert.equal(containsSecretToken(raw), false, `containsSecretToken false positive for ${JSON.stringify(raw)}`);
  assert.equal(nonGlobal().test(raw), false, `URL_USERINFO_RE false positive for ${JSON.stringify(raw)}`);
  assert.equal(redactSecretTokens(raw, () => R), raw, `redaction changed non-credential ${JSON.stringify(raw)}`);
  const issues: Array<{ code: string; message: string }> = [];
  scanPackLeakage([{ file: "SKILL.md", text: raw }], issues as never, { scope: "global" });
  assert.ok(!issues.some((issue) => issue.code === "LEAK_URL_PASSWORD"), `lint false positive for ${JSON.stringify(raw)}: ${JSON.stringify(issues)}`);
}

test("240-G-r4 [修复引入2a]: newline or CR immediately before @valid-host is detected across 8 schemes and dotted/@ usernames", () => {
  const schemes = ["http", "https", "ws", "wss", "ftp", "ssh", "git+ssh", "ssh+git"] as const;
  for (const scheme of schemes) {
    for (const nl of ["\n", "\r"] as const) {
      const raw = `${scheme}://user:CANARY!PASS240G${nl}@localhost/repo.git`;
      assertDetectedAndMasked(raw, `${scheme}://${R}@localhost/repo.git`, "CANARY!PASS240G");
    }
  }
  const dotted: Array<{ raw: string; expected: string }> = [
    {
      raw: "https://user.name:CANARY!PASS240G\n@localhost/repo.git",
      expected: `https://${R}@localhost/repo.git`,
    },
    {
      raw: "https://user@name:CANARY!PASS240G\n@localhost/repo.git",
      expected: `https://${R}@localhost/repo.git`,
    },
    {
      raw: "https://user.name:CANARY!PASS240G\r@localhost/repo.git",
      expected: `https://${R}@localhost/repo.git`,
    },
    {
      raw: "https://user@name:CANARY!PASS240G\r@localhost/repo.git",
      expected: `https://${R}@localhost/repo.git`,
    },
    {
      raw: "ssh://user.name@team:CANARY!PASS240G\r\n@127.0.0.1/repo.git",
      expected: `ssh://${R}@127.0.0.1/repo.git`,
    },
    {
      raw: "git+ssh://user.name:CANARY!PA\nSS240G@localhost/repo.git",
      expected: `git+ssh://${R}@localhost/repo.git`,
    },
    {
      raw: "ssh+git://user@name:CANARY!PA\r\nSS240G@localhost/repo.git",
      expected: `ssh+git://${R}@localhost/repo.git`,
    },
    {
      raw: "https://user.name\n:CANARYPASS240G@localhost/repo.git",
      expected: `https://${R}@localhost/repo.git`,
    },
    {
      raw: "https://user@name\n:CANARYPASS240G@localhost/repo.git",
      expected: `https://${R}@localhost/repo.git`,
    },
  ];
  for (const { raw, expected } of dotted) assertDetectedAndMasked(raw, expected, "CANARY!PA");
  for (const ordinary of [
    "https://github.com\n@alice",
    "https://github.com:443\n@alice",
    "ssh://git@github.com\n@alice",
    "ssh://git@github.com:443\n@alice",
    "https://github.com\n:80@example.com",
    "https://github.com\nuser@example.com",
    "https://github.com\nuser:pass@example.com",
    "https://user.name\nuser:pass@example.com",
    "https://user.\nname:pass@example.com",
  ]) {
    assertNotDetected(ordinary);
  }
});

test("240-G-r4 [修复引入2b]: quotes in WHATWG userinfo passwords are detected/redacted without crossing JSON field boundaries", () => {
  const cases: Array<{ raw: string; expected: string }> = [
    {
      raw: "https://user:CANARYPASS240G\"dquote@localhost/repo.git",
      expected: `https://${R}@localhost/repo.git`,
    },
    {
      raw: "https://user.name:CANARYPASS240G\"dq@localhost/repo.git",
      expected: `https://${R}@localhost/repo.git`,
    },
    {
      raw: "ssh://user:CANARYPASS240G\"q\"@localhost/repo.git",
      expected: `ssh://${R}@localhost/repo.git`,
    },
  ];
  for (const { raw, expected } of cases) assertDetectedAndMasked(raw, expected, "CANARY");
  for (const ordinary of [
    "{\"url\":\"https://example.com/a\", \"next\": 1}",
    "{\"url\":\"https://example.com/a\"}",
    "{\"url\":\"https://example.com\",\"email\":\"alice@example.com\"}",
  ]) {
    assertNotDetected(ordinary);
  }
  // R142 default-deny contract: dangling/truncated credentials inside JSON strings are masked
  // (never left in plaintext) WITHOUT crossing the closing quote into neighboring JSON fields.
  for (const [raw, expected] of [
    ["{\"url\":\"https://user:pass\",\"email\":\"alice@example.com\"}", `{"url":"https://${R}","email":"alice@example.com"}`],
    ["{\"url\":\"https://user:pass with space\",\"email\":\"alice@example.com\"}", `{"url":"https://${R} with space","email":"alice@example.com"}`],
    ["{\"url\":\"https://user:CANARYPASS240G\",\"next\":1}", `{"url":"https://${R}","next":1}`],
  ] as const) {
    assert.equal(containsUrlCredential(raw), true, `default-deny masks dangling credential ${raw}`);
    const out = redactSecretTokens(raw, () => R);
    assert.equal(out, expected);
    assert.doesNotThrow(() => JSON.parse(out), `must keep JSON valid and preserve neighbor fields: ${out}`);
    assert.equal(redactSecretTokens(out, () => R), out, "idempotent");
  }
});

test("240-G-r4 [必修残余3]: raw spaces inside same-line URL passwords are detected/masked by runtime, regex, lint and collector", () => {
  const cases: Array<{ raw: string; expected: string }> = [
    {
      raw: "https://user:CANARYPASS240G spaced@localhost/repo.git",
      expected: `https://${R}@localhost/repo.git`,
    },
    {
      raw: "https://user:CANARYPASS240G two words@localhost/repo.git",
      expected: `https://${R}@localhost/repo.git`,
    },
    {
      raw: "https://user.name:CANARYPASS240G with space@127.0.0.1/repo.git",
      expected: `https://${R}@127.0.0.1/repo.git`,
    },
    {
      raw: "ssh://user:CANARYPASS240G spaced@[2001:db8::1]/repo.git",
      expected: `ssh://${R}@[2001:db8::1]/repo.git`,
    },
  ];
  for (const { raw, expected } of cases) assertDetectedAndMasked(raw, expected, "CANARYPASS240G");
  for (const ordinary of [
    "ordinary sentence https://example.com/path has no password here",
    "ordinary sentence https://example.com: note without an at-host in this line",
    "plain multiline\ntext with a:colon and user@example.com",
  ]) {
    assertNotDetected(ordinary);
  }
  // R142 default-deny contract: space + newline password (`user:CANARYPASS240G spaced\n@localhost/repo.git`)
  // is now detected and fully masked instead of leaking `CANARYPASS240G`.
  assertDetectedAndMasked(
    "https://user:CANARYPASS240G spaced\n@localhost/repo.git",
    `https://${R}@localhost/repo.git`,
    "CANARYPASS240G",
  );
});
