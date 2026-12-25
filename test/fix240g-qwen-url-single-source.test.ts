/**
 * 240-G-qwen (R100 止损重设计收口): 单一真相源 URL_USERINFO_RE 委托契约 + 语义边界根治。
 * 覆盖必修-1（13 条数字前导带点/@ 用户名 + 路径/查询/片段/端口）、必修-3（非 special 反斜杠密码、
 * 尾部原始空格）、R1（host:port + 纯空白直跟 @token 负例）、S1（伪主机 @- 与含空格主机 @exa mple.com），
 * 并断言导出 URL_USERINFO_RE 与运行时 findUrlCredentialSpans 100% 同口径（instanceof/test/exec/
 * lastIndex/match/replace/matchAll 与分组 match[0]/[1]/[2]/index/input）。
 * 所有密钥均为合成 CANARY 哨兵。
 */
import assert from "node:assert/strict";
import os from "node:os";
import test from "node:test";
import { redactText } from "../dist/collect/redactor.js";
import { scanPackLeakage } from "../dist/pack/lint-shared.js";
import {
  URL_USERINFO_RE,
  UrlUserinfoRegExp,
  containsSecretToken,
  containsUrlCredential,
  redactSecretTokens,
} from "../dist/utils/secret-patterns.js";

const R = "<redacted>";
// 240-G-qwen 根治1: 非全局视图必须构造委托子类实例（单一真相源），绝不从 source 重建平行正则。
const nonGlobal = () => new UrlUserinfoRegExp(URL_USERINFO_RE.source, URL_USERINFO_RE.flags.replace("g", ""));
const globalView = () => new UrlUserinfoRegExp(URL_USERINFO_RE.source, URL_USERINFO_RE.flags);

function assertLintHit(raw: string): void {
  const issues: Array<{ code: string; message: string }> = [];
  scanPackLeakage([{ file: "SKILL.md", text: `remote ${raw} rejected` }], issues as never, { scope: "global" });
  assert.ok(issues.some((issue) => issue.code === "LEAK_URL_PASSWORD"), `lint missed ${JSON.stringify(raw)}: ${JSON.stringify(issues)}`);
}

function assertPositive(raw: string, expected: string, secret: string): void {
  const runtime = containsUrlCredential(raw);
  const regex = nonGlobal().test(raw);
  assert.equal(runtime, true, `containsUrlCredential must detect ${JSON.stringify(raw)}`);
  assert.equal(containsSecretToken(raw), true, `containsSecretToken must detect ${JSON.stringify(raw)}`);
  assert.equal(regex, runtime, `URL_USERINFO_RE and runtime must agree true on ${JSON.stringify(raw)} (regex=${regex}, runtime=${runtime})`);
  const masked = redactSecretTokens(raw, () => R);
  assert.equal(masked, expected, `redactSecretTokens output for ${JSON.stringify(raw)}`);
  assert.ok(!masked.includes(secret), `redactSecretTokens leaked ${JSON.stringify(secret)} for ${JSON.stringify(raw)}: ${JSON.stringify(masked)}`);
  assert.equal(redactSecretTokens(masked, () => R), masked, `redactSecretTokens must be idempotent for ${JSON.stringify(raw)}`);
  const collected = redactText(raw, { homeDir: os.tmpdir() });
  assert.ok(!collected.includes(secret), `collector leaked ${JSON.stringify(secret)} for ${JSON.stringify(raw)}: ${JSON.stringify(collected)}`);
  assertLintHit(raw);
}

function assertNegative(raw: string): void {
  const runtime = containsUrlCredential(raw);
  const regex = nonGlobal().test(raw);
  assert.equal(runtime, false, `containsUrlCredential false positive for ${JSON.stringify(raw)}`);
  assert.equal(containsSecretToken(raw), false, `containsSecretToken false positive for ${JSON.stringify(raw)}`);
  assert.equal(regex, runtime, `URL_USERINFO_RE and runtime must agree false on ${JSON.stringify(raw)} (regex=${regex}, runtime=${runtime})`);
  assert.equal(redactSecretTokens(raw, () => R), raw, `redactSecretTokens must preserve non-credential text ${JSON.stringify(raw)}`);
  const issues: Array<{ code: string; message: string }> = [];
  scanPackLeakage([{ file: "SKILL.md", text: raw }], issues as never, { scope: "global" });
  assert.ok(!issues.some((issue) => issue.code === "LEAK_URL_PASSWORD"), `lint false positive for ${JSON.stringify(raw)}`);
}

test("240-G-qwen [必修-1]: 13 numeric-leading dotted/@ usernames with path/query/fragment/port authority are real credentials in both engines", () => {
  const cases: Array<{ raw: string; expected: string }> = [
    { raw: "https://user.name:12345 CANARYPASS@example.com/repo.git", expected: `https://user.name:${R}@example.com/repo.git` },
    { raw: "https://user.name:12345,CANARYPASS@localhost/repo.git", expected: `https://user.name:${R}@localhost/repo.git` },
    { raw: "https://a.b.c:54321 CANARYPASS@public.example/repo.git", expected: `https://a.b.c:${R}@public.example/repo.git` },
    { raw: "ssh://user.name:12345 CANARYPASS@example.com/x.git", expected: `ssh://user.name:${R}@example.com/x.git` },
    { raw: "https://user.name:12345;CANARYPASS@localhost/repo.git", expected: `https://user.name:${R}@localhost/repo.git` },
    { raw: "https://user.name:12345.CANARYPASS@localhost/repo.git", expected: `https://user.name:${R}@localhost/repo.git` },
    { raw: "https://user.name:12345:CANARYPASS@localhost/repo.git", expected: `https://user.name:${R}@localhost/repo.git` },
    { raw: "https://user.name:12345 CANARYPASS@example.com:8443/repo.git", expected: `https://user.name:${R}@example.com:8443/repo.git` },
    { raw: "https://user.name:12345 CANARYPASS@example.com?x=1", expected: `https://user.name:${R}@example.com?x=1` },
    { raw: "https://user.name:12345 CANARYPASS@example.com#frag", expected: `https://user.name:${R}@example.com#frag` },
    { raw: "git+ssh://user.name:12345 CANARYPASS@example.com/repo.git", expected: `git+ssh://user.name:${R}@example.com/repo.git` },
    { raw: "https://user@name:12345 CANARYPASS@example.com/repo.git", expected: `https://user@name:${R}@example.com/repo.git` },
    { raw: "https://user.name:12345\tCANARYPASS@example.com/repo.git", expected: `https://user.name:${R}@example.com/repo.git` },
  ];
  assert.equal(cases.length, 13);
  for (const { raw, expected } of cases) assertPositive(raw, expected, "CANARYPASS");
});

test("240-G-qwen [必修-3/S1]: non-special backslash password and trailing raw-space password agree between runtime and exported regex", () => {
  const cases: Array<{ raw: string; expected: string; secret: string }> = [
    { raw: "ssh://user:CANARY\\PASS@host.example/x.git", expected: `ssh://user:${R}@host.example/x.git`, secret: "CANARY" },
    { raw: "git+ssh://user:CANARY\\PASS@host.example/x.git", expected: `git+ssh://user:${R}@host.example/x.git`, secret: "CANARY" },
    { raw: "https://user:CANARYPASS240G @localhost/repo.git", expected: `https://user:${R}@localhost/repo.git`, secret: "CANARYPASS240G" },
    { raw: "https://user.name:CANARYPASS240G @localhost/repo.git", expected: `https://user.name:${R}@localhost/repo.git`, secret: "CANARYPASS240G" },
  ];
  for (const { raw, expected, secret } of cases) assertPositive(raw, expected, secret);
});

test("240-G-qwen [R1]: host:port + pure-whitespace + bare @token (no path) is a negative in both engines and byte-preserved", () => {
  const negatives = [
    "https://example.com:443 @alice",
    "https://example.com:443 @example.com",
    "https://example.com:8080 @alice",
    "https://example.com:443\t@alice",
    "https://example.com:443 @127.0.0.1",
    "https://example.com:443 @localhost",
  ];
  for (const raw of negatives) assertNegative(raw);
  // With a path after the @host the same shape stays a real credential (rule 1 boundary).
  assertPositive("https://user:12345 @localhost/repo.git", `https://user:${R}@localhost/repo.git`, "12345");
  assertPositive("https://user.name:12345 @localhost/repo.git", `https://user.name:${R}@localhost/repo.git`, "12345");
});

test("240-G-qwen [S1]: pseudo-host @- is rejected by both engines; space-split host keeps runtime/regex consistent without half-swallow", () => {
  assertNegative("https://user:CANARYPASS@-");
  // `exa mple.com` is not a legal single host; the scanner may only accept the WHATWG-valid `exa`
  // token. Whatever the decision, runtime and exported regex MUST agree and the password must be
  // fully masked (no half-masked credential, no leftover CANARY).
  const raw = "https://user:CANARYPASS@exa mple.com";
  const runtime = containsUrlCredential(raw);
  const regex = nonGlobal().test(raw);
  assert.equal(regex, runtime, `runtime/regex must agree on ${JSON.stringify(raw)} (regex=${regex}, runtime=${runtime})`);
  const masked = redactSecretTokens(raw, () => R);
  assert.ok(!masked.includes("CANARYPASS"), `password must never leak for ${JSON.stringify(raw)}: ${JSON.stringify(masked)}`);
  if (runtime) {
    assert.equal(masked, `https://user:${R}@exa mple.com`, `full password masked, host token untouched: ${JSON.stringify(masked)}`);
    assert.equal(redactSecretTokens(masked, () => R), masked, "idempotent");
  } else {
    assert.equal(masked, raw, "negative must be byte-preserved");
  }
});

test("240-G-qwen [根治1]: URL_USERINFO_RE is a RegExp whose exec/test/match/replace/matchAll delegate to the runtime scanner with prefix/password groups", () => {
  assert.ok(URL_USERINFO_RE instanceof RegExp, "URL_USERINFO_RE must remain instanceof RegExp");
  const raw = "lead https://user.name:CANARYPASS240G@host.example/repo.git tail ssh://u:CANARY\\PASS@h.example/x end";
  // exec (global) walks spans with lastIndex semantics and exposes group1=prefix, group2=password.
  URL_USERINFO_RE.lastIndex = 0;
  const first = URL_USERINFO_RE.exec(raw);
  assert.ok(first, "first exec must match");
  assert.equal(first![0], "https://user.name:CANARYPASS240G@", `match[0] is the credential span through @: ${JSON.stringify(first![0])}`);
  assert.equal(first![1], "https://user.name:", `match[1] prefix: ${JSON.stringify(first![1])}`);
  assert.equal(first![2], "CANARYPASS240G", `match[2] password: ${JSON.stringify(first![2])}`);
  assert.equal(first!.index, raw.indexOf("https://"));
  assert.equal(first!.input, raw);
  assert.equal(URL_USERINFO_RE.lastIndex, first!.index + first![0].length, "global lastIndex advances to span end");
  const second = URL_USERINFO_RE.exec(raw);
  assert.ok(second, "second exec must match the ssh span");
  assert.equal(second![0], "ssh://u:CANARY\\PASS@");
  assert.equal(second![2], "CANARY\\PASS");
  assert.equal(URL_USERINFO_RE.exec(raw), null, "third exec exhausts spans");
  assert.equal(URL_USERINFO_RE.lastIndex, 0, "global lastIndex resets after exhaustion");
  // test honours lastIndex for the global flag.
  URL_USERINFO_RE.lastIndex = 0;
  assert.equal(URL_USERINFO_RE.test(raw), true);
  assert.ok(URL_USERINFO_RE.lastIndex > 0);
  URL_USERINFO_RE.lastIndex = 0;
  // non-global match returns the first span with groups.
  const ng = nonGlobal();
  const m = raw.match(ng);
  assert.ok(m);
  assert.equal(m![0], "https://user.name:CANARYPASS240G@");
  assert.equal(m![1], "https://user.name:");
  assert.equal(m![2], "CANARYPASS240G");
  // global match returns every full span.
  const all = raw.match(globalView());
  assert.deepEqual(all, ["https://user.name:CANARYPASS240G@", "ssh://u:CANARY\\PASS@"]);
  // replace with a function receives (match, prefix, password, offset, string).
  const replaced = raw.replace(nonGlobal(), (match, prefix, password, offset, whole) => {
    assert.equal(prefix + password + "@", match);
    assert.equal(whole, raw);
    assert.equal(typeof offset, "number");
    return `${prefix}${R}@`;
  });
  assert.equal(replaced, "lead https://user.name:<redacted>@host.example/repo.git tail ssh://u:CANARY\\PASS@h.example/x end");
  // global replace masks every span.
  const globalReplaced = raw.replace(globalView(), (_m, prefix, password) => `${prefix}${R}@`);
  assert.equal(globalReplaced, "lead https://user.name:<redacted>@host.example/repo.git tail ssh://u:<redacted>@h.example/x end");
  // matchAll iterates every span with groups.
  const spans = [...raw.matchAll(globalView())];
  assert.equal(spans.length, 2);
  assert.equal(spans[0]![2], "CANARYPASS240G");
  assert.equal(spans[1]![2], "CANARY\\PASS");
  // No credential -> test false, exec null, match null, replace unchanged.
  const clean = "ordinary https://example.com/path prose";
  URL_USERINFO_RE.lastIndex = 0;
  assert.equal(URL_USERINFO_RE.test(clean), false);
  assert.equal(nonGlobal().exec(clean), null);
  assert.equal(clean.match(nonGlobal()), null);
  assert.equal(clean.replace(nonGlobal(), "X"), clean);
});
