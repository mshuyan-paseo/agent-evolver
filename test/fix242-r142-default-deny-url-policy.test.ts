/**
 * R142 (AE-242A4-01): 根默认拒绝 URL 凭据与敏感参数单一权威策略回归套件。
 * 覆盖：
 *  - 第 12 轮审查 4 类漏遮（非 ASCII 空白密码、"`"`/`<` 后接尾文密码、多 URL 串联/制表分隔、敏感 query/fragment 参数与带括号值）；
 *  - 第 12 轮审查 5 类回归保护（正文冒号/句点、正常 host:port + `@scope`/邮箱、JSON 边界不跨字段、5 种脱敏标签 3 轮幂等、检测与脱敏零漂移）；
 *  - `report-242-A4.md` 真实复现串（`AE-242A4-01` 与 `SH-242A4-01` 根全链路）；
 *  - 100KB 病态多 `@`/多 `:`/多 `scheme://`/多分隔符线性耗时门禁。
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
import { containsUrlSecret, scanUrlCredentials } from "../dist/utils/url-credential-policy.js";

const LABELS: Array<{ name: string; fn: (s: string) => string }> = [
  { name: "[REDACTED]", fn: () => "[REDACTED]" },
  { name: "<REDACTED:SECRET_1>", fn: () => "<REDACTED:SECRET_1>" },
  { name: "<redacted>", fn: () => "<redacted>" },
  { name: "***", fn: () => "***" },
  { name: "[邮箱已隐藏]", fn: () => "[邮箱已隐藏]" },
];

function assertZeroLeakAndConsistent(raw: string, secrets: string[]): void {
  const scan = scanUrlCredentials(raw, () => "[REDACTED]");
  assert.equal(containsUrlSecret(raw), scan.changed, `containsUrlSecret !== scan.changed for ${JSON.stringify(raw)}`);
  assert.equal(scan.changed, true, `default-deny policy must change ${JSON.stringify(raw)}`);
  assert.equal(containsSecretToken(raw), true, `containsSecretToken must detect ${JSON.stringify(raw)}`);
  for (const secret of secrets) {
    assert.ok(!scan.text.includes(secret), `scanUrlCredentials leaked ${secret} in ${JSON.stringify(scan.text)}`);
  }
  const redacted = redactSecretTokens(raw, () => "<redacted>");
  for (const secret of secrets) {
    assert.ok(!redacted.includes(secret), `redactSecretTokens leaked ${secret} in ${JSON.stringify(redacted)}`);
  }
  const collected = redactText(raw, { homeDir: os.tmpdir() });
  for (const secret of secrets) {
    assert.ok(!collected.includes(secret), `collector redactText leaked ${secret} in ${JSON.stringify(collected)}`);
  }
  // 5-label 3-pass strict idempotence.
  for (const { name, fn } of LABELS) {
    const p1 = scanUrlCredentials(raw, fn);
    const p2 = scanUrlCredentials(p1.text, fn);
    const p3 = scanUrlCredentials(p2.text, fn);
    assert.equal(p2.text, p1.text, `2nd pass not idempotent (${name}) for ${JSON.stringify(raw)} -> ${JSON.stringify(p1.text)} vs ${JSON.stringify(p2.text)}`);
    assert.equal(p3.text, p2.text, `3rd pass not idempotent (${name}) for ${JSON.stringify(raw)}`);
    for (const secret of secrets) {
      assert.ok(!p1.text.includes(secret), `label ${name} leaked ${secret} in ${JSON.stringify(p1.text)}`);
    }
  }
}

test("R142 [第12轮 4类漏遮关闭]: non-ASCII spaces, quote/angle tails, multi-URL chains/tabs and sensitive query/fragment params leave zero secret residue", () => {
  const cases: Array<{ raw: string; secrets: string[] }> = [
    // Class 1: non-ASCII spaces (NBSP U+00A0, full-width ideographic space U+3000) inside password
    { raw: "https://user:CANARY_A\u00a0CANARY_B@example.com/repo.git", secrets: ["CANARY_A", "CANARY_B"] },
    { raw: "ssh://user.name:CANARY_C\u3000CANARY_D@github.com/org/repo.git", secrets: ["CANARY_C", "CANARY_D"] },
    // Class 2: raw quotes and `<`/`>` with trailing text before @host
    { raw: 'wss://u:CANARY_Q",TAIL_Q@example.com/ws', secrets: ["CANARY_Q", "TAIL_Q"] },
    { raw: "https://u:CANARY_LT<TAIL_LT@example.com/path", secrets: ["CANARY_LT", "TAIL_LT"] },
    { raw: "https://u:CANARY_GT>TAIL_GT@example.com/path", secrets: ["CANARY_GT", "TAIL_GT"] },
    // Class 3: multi-URL chains separated by `,` / `;` / `&next=` / `\t` (including custom scheme after alphanumeric query value)
    {
      raw: "https://a:CANARY_M1@host1.example/r,https://b:CANARY_M2@host2.example/r",
      secrets: ["CANARY_M1", "CANARY_M2"],
    },
    {
      raw: "https://a:CANARY_M3@host1.example/r?token=CANARY_Q1&next=https://b:CANARY_M4@host2.example/r",
      secrets: ["CANARY_M3", "CANARY_Q1", "CANARY_M4"],
    },
    {
      raw: "mongodb+srv://bot:CANARY_M5/x@example.com/db?token=CANARY_Q2\tdocker://u:CANARY_M6@example.com/img",
      secrets: ["CANARY_M5", "CANARY_Q2", "CANARY_M6"],
    },
    // Class 4: sensitive query & fragment parameters (including bracketed/quoted values and multi-param tails)
    { raw: "https://example.com/api?access_token=CANARY_T1&api_key=CANARY_K1#signature=CANARY_S1", secrets: ["CANARY_T1", "CANARY_K1", "CANARY_S1"] },
    { raw: "https://example.com/cb?auth=(CANARY_A1)&bearer=[CANARY_B1]&sig=CANARY_G1", secrets: ["CANARY_A1", "CANARY_B1", "CANARY_G1"] },
    { raw: "https://u:CANARY_P1@example.com/x?password=CANARY_P2&session=CANARY_S2", secrets: ["CANARY_P1", "CANARY_P2", "CANARY_S2"] },
  ];
  for (const { raw, secrets } of cases) assertZeroLeakAndConsistent(raw, secrets);
});

test("R142 [第12轮 5类回归守卫]: prose colons/dots, normal host:port URLs, JSON boundaries, 5-label idempotence and contains===changed stay intact", () => {
  const cleanNegatives = [
    "https://example.com: note about deployment",
    "https://example.com:8080. contact alice@example.com",
    "https://example.com:443: see docs",
    "https://registry.npmjs.org:443/@types/node",
    "https://example.com/path?email=alice@example.com&page=2",
    "ssh://git@github.com/org/repo.git",
    "https://[REDACTED]@github.com/org/repo.git?token=[REDACTED]",
    "https://<REDACTED:SECRET_1>@github.com/org/repo.git?api_key=<REDACTED:SECRET_1>",
    "https://user:<redacted>@github.com/org/repo.git",
    "https://***@github.com/org/repo.git?sig=***",
    "https://example.com:443 @alice",
    "file:readme.txt",
    "ordinary prose without any url",
  ];
  for (const raw of cleanNegatives) {
    const scan = scanUrlCredentials(raw, () => "[REDACTED]");
    assert.equal(scan.changed, false, `must preserve clean text ${JSON.stringify(raw)}, got ${JSON.stringify(scan.text)}`);
    assert.equal(containsUrlSecret(raw), false, `containsUrlSecret false positive for ${JSON.stringify(raw)}`);
    assert.equal(containsUrlCredential(raw), false, `containsUrlCredential false positive for ${JSON.stringify(raw)}`);
    assert.equal(scan.text, raw);
  }
  // JSON field boundaries: dangling credential is masked locally while JSON stays valid and sibling email is untouched.
  const jsonDangling = '{"url":"https://user:CANARY_J1/part","email":"alice@example.com"}';
  const maskedJson = redactSecretTokens(jsonDangling, () => "<redacted>");
  assert.equal(maskedJson, '{"url":"https://<redacted>","email":"alice@example.com"}');
  assert.doesNotThrow(() => JSON.parse(maskedJson));
  assert.equal(redactSecretTokens(maskedJson, () => "<redacted>"), maskedJson);
});

test("R142 [report-242-A4 真实复现串]: AE-242A4-01 and SH-242A4-01 repros are fully masked across runtime, regex, collector and lint", () => {
  const repros: Array<{ raw: string; secret: string }> = [
    { raw: "fatal: ssh://user.name:CANARYP/SS@github.com/org/repo.git failed", secret: "CANARYP" },
    { raw: "fatal: ssh://first.last:S3cr3t-part?rest@gitlab.internal/org/repo.git failed", secret: "S3cr3t" },
    { raw: "fatal: git+ssh://a.b:CANARYP#SECRET@github.com/org/repo.git failed", secret: "CANARYP" },
    { raw: "fatal: ssh://a.b:CANARYP SS@github.com/org/repo.git failed", secret: "CANARYP" },
    { raw: '{"error":"ssh://a.b:CANARYP/SECRET@github.com/org/repo.git"}', secret: "CANARYP" },
    { raw: "send failed https://alice:CANARYP SS@github.com/org/repo.git", secret: "CANARYP" },
    { raw: "send failed https://alice:CANARYP?SS@github.com/org/repo.git", secret: "CANARYP" },
    { raw: "ssh://ops:CANARYP SS@gitlab.internal/org/repo.git", secret: "CANARYP" },
  ];
  for (const { raw, secret } of repros) {
    assertZeroLeakAndConsistent(raw, [secret]);
    URL_USERINFO_RE.lastIndex = 0;
    assert.equal(URL_USERINFO_RE.test(raw), true, `URL_USERINFO_RE must detect ${JSON.stringify(raw)}`);
    const issues: Array<{ code: string }> = [];
    scanPackLeakage([{ file: "SKILL.md", text: raw }], issues as never, { scope: "global" });
    assert.ok(issues.some((i) => i.code === "LEAK_URL_PASSWORD"), `lint must flag ${JSON.stringify(raw)}`);
  }
});

test("R142 [100KB 病态线性性能]: 100KB floods of @, :, scheme://, delimiters and JSON stay strictly linear (<150ms)", () => {
  const workloads: Array<[string, string]> = [
    ["at-flood-100k", "https://u:p" + "@".repeat(100_000)],
    ["colon-flood-100k", "https://" + "a:".repeat(50_000)],
    ["scheme-flood-100k", "https://a ".repeat(10_000)],
    ["cred-slash-100k", "https://u:p" + "/x".repeat(50_000) + "@example.com/r"],
    ["json-dangling-100k", '{"url":"https://u:p/a"},'.repeat(4_200)],
    ["query-flood-100k", "https://example.com/p?" + "k=v&".repeat(25_000) + "token=CANARY_END"],
  ];
  // Warm up JIT.
  for (const [, sample] of workloads) scanUrlCredentials(sample.slice(0, 2048), () => "[REDACTED]");

  for (const [name, sample] of workloads) {
    const t0 = process.hrtime.bigint();
    const res = scanUrlCredentials(sample, () => "[REDACTED]");
    const dt = Number(process.hrtime.bigint() - t0) / 1e6;
    assert.ok(dt < 150, `100KB workload ${name} must be linear (<150ms), got ${dt.toFixed(1)}ms`);
    assert.equal(containsUrlSecret(sample), res.changed, `consistency on ${name}`);
    if (name === "query-flood-100k") {
      assert.ok(!res.text.includes("CANARY_END"), "tail token in 100KB query must be masked");
    }
  }
});

test("R142 [复审 R142-01/02/05/06 + S1/S3]: extra slashes, bare quote-brace tails, nested/quoted/expanded query params, placeholder hosts and colon paths", () => {
  // R142-01: canonical scheme:// followed by extra / \ or whitespace (closed & unclosed)
  const r1Cases: Array<{ raw: string; secrets: string[] }> = [
    { raw: "https:///alice:ZQ7PASS", secrets: ["ZQ7PASS"] },
    { raw: "https://\t/alice:ZQ7PASS", secrets: ["ZQ7PASS"] },
    { raw: "https:// /alice:ZQ7PASS", secrets: ["ZQ7PASS"] },
    { raw: "https://\\\\/alice:ZQ7PASS", secrets: ["ZQ7PASS"] },
    { raw: "ssh:///alice:ZQ7PASS", secrets: ["ZQ7PASS"] },
    { raw: "redis:///alice:ZQ7PASS", secrets: ["ZQ7PASS"] },
    { raw: "send failed https:///alice:ZQ7A ZQ7B ZQ7C@example.com/ws failed", secrets: ["ZQ7A", "ZQ7B", "ZQ7C"] },
    { raw: "send failed redis:///alice:ZQ7A ZQ7B ZQ7C@example.com/ws failed", secrets: ["ZQ7A", "ZQ7B", "ZQ7C"] },
  ];
  for (const { raw, secrets } of r1Cases) assertZeroLeakAndConsistent(raw, secrets);
  // Benign file:/// local paths without credentials must stay untouched.
  for (const benignFile of ["file:///path/to/file.txt", "file:///C:/Users/alice/notes.md", "https:///clean/path"]) {
    const res = scanUrlCredentials(benignFile, () => "[REDACTED]");
    assert.equal(res.changed, false, `must preserve benign ${JSON.stringify(benignFile)}, got ${JSON.stringify(res.text)}`);
    assert.equal(res.text, benignFile);
  }

  // R142-02: bare text passwords with raw " followed by } / ] / ," / ,{ / ,[ (NOT inside a JSON string)
  const r2Cases: Array<{ raw: string; secrets: string[] }> = [
    { raw: 'fatal: https://user.name:ZQ7A"}}ZQ7C@example.com/org/repo.git failed', secrets: ["ZQ7A", "ZQ7C"] },
    { raw: 'fatal: https://user.name:ZQ7A"]ZQ7C@10.1.2.3/org/repo.git failed', secrets: ["ZQ7A", "ZQ7C"] },
    { raw: 'fatal: https://user.name:ZQ7A", "ZQ7C@example.com/org/repo.git failed', secrets: ["ZQ7A", "ZQ7C"] },
    { raw: 'fatal: https://user.name:ZQ7A",{"ZQ7C@example.com/org/repo.git failed', secrets: ["ZQ7A", "ZQ7C"] },
    { raw: 'fatal: https://user.name:ZQ7A",["ZQ7C@example.com/org/repo.git failed', secrets: ["ZQ7A", "ZQ7C"] },
    { raw: 'fatal: https://user.name:ZQ7A"}}ZQ7C failed', secrets: ["ZQ7A", "ZQ7C"] },
    { raw: '{"url":"ssh://user-name:ZQ7A@ZQ7B"ZQ7C@example.com","next":1}', secrets: ["ZQ7A", "ZQ7B", "ZQ7C"] },
  ];
  for (const { raw, secrets } of r2Cases) assertZeroLeakAndConsistent(raw, secrets);
  // Real JSON strings MUST still respect closing quotes without crossing fields.
  const jsonField = '{"error":"fatal: https://user:ZQ7A/part","email":"alice@example.com"}';
  const jsonMasked = redactSecretTokens(jsonField, () => "<redacted>");
  assert.equal(jsonMasked, '{"error":"fatal: https://<redacted>","email":"alice@example.com"}');
  assert.doesNotThrow(() => JSON.parse(jsonMasked));

  // R142-05: nested URL query params & double-quoted query values (scanner + lint)
  const r5Cases: Array<{ raw: string; secrets: string[] }> = [
    { raw: "https://example.com/redirect?next=https://b.example/x&token=ZQ7QUERY_SECRET", secrets: ["ZQ7QUERY_SECRET"] },
    { raw: 'https://example.com/api?token="ZQ7QUOTED_SECRET"&page=2', secrets: ["ZQ7QUOTED_SECRET"] },
    { raw: "https://example.com/api?token='ZQ7SINGLE_SECRET'&page=2", secrets: ["ZQ7SINGLE_SECRET"] },
  ];
  for (const { raw, secrets } of r5Cases) {
    assertZeroLeakAndConsistent(raw, secrets);
    const issues: Array<{ code: string }> = [];
    scanPackLeakage([{ file: "SKILL.md", text: raw }], issues as never, { scope: "global" });
    assert.ok(issues.some((i) => i.code === "LEAK_URL_PASSWORD"), `pack lint must flag ${JSON.stringify(raw)}`);
  }

  // S3: expanded sensitive query keys (sessionid/session_id, authorization, access_key/accesskeyid, x-api-key, oauth_code/auth_code, non-numeric code)
  const s3Raw =
    "https://example.com/api?sessionid=ZQ7SID&session_id=ZQ7SID2&authorization=ZQ7AZ&access_key=ZQ7AK&accesskeyid=ZQ7AKI&x-api-key=ZQ7XAK&oauth_code=ZQ7OC&auth_code=ZQ7AC&code=ZQ7CODE";
  assertZeroLeakAndConsistent(s3Raw, ["ZQ7SID", "ZQ7SID2", "ZQ7AZ", "ZQ7AK", "ZQ7AKI", "ZQ7XAK", "ZQ7OC", "ZQ7AC", "ZQ7CODE"]);
  // Numeric status/error codes (?code=200, ?code=404) must NOT be over-masked.
  for (const statusUrl of ["https://example.com/api?code=200&page=1", "https://example.com/api?code=404"]) {
    const res = scanUrlCredentials(statusUrl, () => "[REDACTED]");
    assert.equal(res.changed, false, `must preserve numeric status code ${statusUrl}, got ${res.text}`);
  }

  // R142-06: already-redacted marker + <IP> / <INTERNAL_HOST> stays idempotent; raw password + <IP> still masked.
  for (const stable of [
    "fatal: rediss://[REDACTED]@<IP> failed",
    "fatal: amqp://[REDACTED]@<INTERNAL_HOST> failed",
    "fatal: redis://[REDACTED]@<IP>:6379 failed",
    "fatal: postgresql://<REDACTED:SECRET_1>@<INTERNAL_HOST>:5432/db failed",
  ]) {
    const res = scanUrlCredentials(stable, () => "[REDACTED]");
    assert.equal(res.changed, false, `must stay idempotent for ${stable}, got ${res.text}`);
    assert.equal(res.text, stable);
  }
  assertZeroLeakAndConsistent("fatal: rediss://user:ZQ7RAW@<IP> failed", ["ZQ7RAW"]);

  // S1: legitimate credential-free URLs with colons in path/query + @ in path/query stay preserved.
  for (const cleanColon of [
    "https://example.com/org:team/alice@example.com/repo.git",
    "https://example.com/api?time=12:30&email=alice@example.com&page=2",
  ]) {
    const res = scanUrlCredentials(cleanColon, () => "[REDACTED]");
    assert.equal(res.changed, false, `S1 must preserve ${cleanColon}, got ${res.text}`);
    assert.equal(res.text, cleanColon);
  }
  // Colon-in-query URL that ALSO has a sensitive param must still mask the sensitive param while keeping time=12:30.
  const mixedS1 = "https://example.com/api?time=12:30&token=ZQ7MIX&email=alice@example.com";
  const mixedRes = scanUrlCredentials(mixedS1, () => "[REDACTED]");
  assert.equal(mixedRes.text, "https://example.com/api?time=12:30&token=[REDACTED]&email=alice@example.com");
});
