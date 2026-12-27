/**
 * 240-G-qwen r2 (R100+R98 合发前终核返工): 根 URL 凭据扫描器边界闭合 + 线性化 + RegExp 克隆契约。
 * 覆盖必修 F（密码含原始 / ? # 与 special scheme \）、必修 G（IPv6 zone-id 主机）、建议 J（O(n) 线性扫描）、
 * 修复引入 F1（URL_USERINFO_RE 标准克隆契约）与可选 O1（sticky/search/matchAll/replace lastIndex/$01$02）。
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

function assertPositive(raw: string, expected: string, secret: string): void {
  assert.equal(containsUrlCredential(raw), true, `containsUrlCredential must detect ${JSON.stringify(raw)}`);
  assert.equal(containsSecretToken(raw), true, `containsSecretToken must detect ${JSON.stringify(raw)}`);
  const masked = redactSecretTokens(raw, () => R);
  assert.equal(masked, expected, `redactSecretTokens output for ${JSON.stringify(raw)}`);
  assert.ok(!masked.includes(secret), `redactSecretTokens leaked ${JSON.stringify(secret)} for ${JSON.stringify(raw)}: ${JSON.stringify(masked)}`);
  assert.equal(redactSecretTokens(masked, () => R), masked, `idempotent for ${JSON.stringify(raw)}`);
  const collected = redactText(raw, { homeDir: os.tmpdir() });
  assert.ok(!collected.includes(secret), `collector leaked ${JSON.stringify(secret)} for ${JSON.stringify(raw)}: ${JSON.stringify(collected)}`);
  const issues: Array<{ code: string; message: string }> = [];
  scanPackLeakage([{ file: "SKILL.md", text: `remote ${raw} rejected` }], issues as never, { scope: "global" });
  assert.ok(issues.some((i) => i.code === "LEAK_URL_PASSWORD"), `lint missed ${JSON.stringify(raw)}`);
}

test("240-G-qwen-r2 [必修F]: passwords containing raw / ? # and special-scheme \\ are detected and fully masked across schemes", () => {
  const cases: Array<{ raw: string; expected: string }> = [
    { raw: "https://user:CANARY/PASS@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:CANARY?PASS@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:CANARY#PASS@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "ssh://user:CANARY/PASS@localhost/repo.git", expected: `ssh://${R}@localhost/repo.git` },
    { raw: "ssh://user:CANARY?PASS@localhost/repo.git", expected: `ssh://${R}@localhost/repo.git` },
    { raw: "ssh://user:CANARY#PASS@localhost/repo.git", expected: `ssh://${R}@localhost/repo.git` },
    { raw: "git+ssh://user:CANARY/PASS@localhost/repo.git", expected: `git+ssh://${R}@localhost/repo.git` },
    { raw: "https://user:CANARY\\PASS@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "http://user:CANARY\\PASS@localhost/repo.git", expected: `http://${R}@localhost/repo.git` },
    { raw: "https://user:CANARY\\@localhost/repo.git", expected: `https://${R}@localhost/repo.git` },
    { raw: "https://user:CANARY\\PASS@gitlab.internal/private/team/rules.git", expected: `https://${R}@gitlab.internal/private/team/rules.git` },
  ];
  for (const { raw, expected } of cases) assertPositive(raw, expected, "CANARY");
  // No valid @host after the delimiter must NOT turn an ordinary URL into a credential.
  for (const clean of ["https://example.com:443/path", "https://example.com/path?x=1#f", "ordinary prose a/b?c#d"]) {
    assert.equal(containsUrlCredential(clean), false, `false positive for ${JSON.stringify(clean)}`);
    assert.equal(redactSecretTokens(clean, () => R), clean, `changed non-credential ${JSON.stringify(clean)}`);
  }
});

test("240-G-qwen-r2 [必修G]: IPv6 zone-id hosts [fe80::1%25eth0]/[fe80::1%eth0] are accepted; invalid [aaa%25zzz] rejected", () => {
  const cases: Array<{ raw: string; expected: string }> = [
    { raw: "https://user:CANARYPASS@[fe80::1%25eth0]/repo.git", expected: `https://${R}@[fe80::1%25eth0]/repo.git` },
    { raw: "ssh://user:CANARYPASS@[fe80::1%25eth0]/x.git", expected: `ssh://${R}@[fe80::1%25eth0]/x.git` },
    { raw: "https://user:CANARYPASS@[fe80::1%eth0]/repo.git", expected: `https://${R}@[fe80::1%eth0]/repo.git` },
  ];
  for (const { raw, expected } of cases) assertPositive(raw, expected, "CANARYPASS");
  // R142 default-deny: invalid zone-id hosts are NOT accepted as host tails (they are not preserved
  // after `@`), and the unproven `user:CANARYPASS` authority is masked instead of leaking `CANARYPASS`.
  for (const bad of ["https://user:CANARYPASS@[aaa%25zzz]/repo.git", "https://user:CANARYPASS@[gggg::1%25eth0]/repo.git"]) {
    assertPositive(bad, `https://${R}`, "CANARYPASS");
  }
});

test("240-G-qwen-r2 [建议J]: scheme-start scanning is linear; 32KB control-gap input stays in the tens-of-ms range", () => {
  const time = (input: string): number => {
    const t0 = process.hrtime.bigint();
    containsUrlCredential(input);
    return Number(process.hrtime.bigint() - t0) / 1e6;
  };
  const mk = (unit: string, n: number): string => unit.repeat(n);
  // Warm up JIT at the large size so measurements are stable.
  time(mk("a\n", 16000));
  const t8 = time(mk("a\n", 4000));      // 8KB
  const t32 = time(mk("a\n", 16000));     // 32KB
  const t32tab = time(mk("a\t", 16000));  // 32KB
  assert.ok(t32 < 400, `32KB "a\\n" must be linear (<400ms), got ${t32.toFixed(1)}ms`);
  assert.ok(t32tab < 400, `32KB "a\\t" must be linear (<400ms), got ${t32tab.toFixed(1)}ms`);
  // Near-linear growth: 4x input (8KB->32KB) must not blow up quadratically (~16x). Use a non-tiny
  // baseline and generous headroom for scheduler/CPU load; the old O(n²) regex was ~64x here.
  assert.ok(t32 / Math.max(t8, 0.1) < 12, `growth must be near-linear: 8KB=${t8.toFixed(2)}ms 32KB=${t32.toFixed(2)}ms`);
});

test("240-G-qwen-r2 [修复引入F1]: standard RegExp clones of URL_USERINFO_RE really match credentials (no fake inert source)", () => {
  const raw = "lead https://u:CANARYP1@h.example/x tail";
  assert.ok(URL_USERINFO_RE instanceof RegExp);
  // Native clone via the RegExp(regexp) overload.
  const cloneA = new RegExp(URL_USERINFO_RE);
  assert.equal(cloneA.test(raw), true, "new RegExp(URL_USERINFO_RE) must match a credential");
  // Native clone via .source + flags (the historical r2–r5 caller shape).
  const cloneB = new RegExp(URL_USERINFO_RE.source, URL_USERINFO_RE.flags.replace("g", ""));
  assert.equal(cloneB.test(raw), true, "new RegExp(URL_USERINFO_RE.source, flags) must match a credential");
  const cloneC = new RegExp(URL_USERINFO_RE.source, "i");
  assert.equal(cloneC.test(raw), true, "new RegExp(URL_USERINFO_RE.source, 'i') must match a credential");
  // The source must not be the inert delegate marker.
  assert.notEqual(URL_USERINFO_RE.source, "(?:url-userinfo-delegate)", "source must be a real compatible pattern");
  // A non-credential string must still not match the clone.
  assert.equal(cloneB.test("ordinary https://example.com/path prose"), false);
});

test("240-G-qwen-r2 [O1]: UrlUserinfoRegExp matches native RegExp lastIndex/search/matchAll/replace semantics", () => {
  const raw = "aa https://u:CANARYP1@h.example/x bb https://v:CANARYP2@h.example/y end";
  // sticky-only (y, no g): a failed match resets lastIndex to 0.
  const sticky = new (URL_USERINFO_RE.constructor as new (p?: string | RegExp, f?: string) => RegExp)(URL_USERINFO_RE.source, "y");
  sticky.lastIndex = 1; // inside the leading "aa " prose, not at a credential start -> sticky fails
  assert.equal(sticky.exec(raw), null, "sticky at non-match position must fail");
  assert.equal(sticky.lastIndex, 0, "sticky failure must reset lastIndex to 0");
  // sticky-only [Symbol.search]: native tries only position 0 -> -1 when no credential at 0.
  assert.equal(raw.search(sticky), -1, "sticky search must honour sticky semantics");
  // global replace leaves lastIndex = 0 afterwards.
  const gre = new (URL_USERINFO_RE.constructor as new (p?: string | RegExp, f?: string) => RegExp)(URL_USERINFO_RE.source, "gi");
  gre.lastIndex = 7;
  raw.replace(gre, (m) => m);
  assert.equal(gre.lastIndex, 0, "global replace must reset lastIndex to 0");
  // matchAll respects the initial lastIndex.
  const mae = new (URL_USERINFO_RE.constructor as new (p?: string | RegExp, f?: string) => RegExp)(URL_USERINFO_RE.source, "g");
  const firstSpanIndex = raw.indexOf("https://");
  mae.lastIndex = firstSpanIndex + 5; // inside/after the first credential start
  const spans = [...raw.matchAll(mae)];
  assert.ok(spans.every((s) => (s.index ?? 0) >= firstSpanIndex + 5 || (s.index ?? 0) > firstSpanIndex), "matchAll must respect initial lastIndex");
  // $01 / $02 two-digit group replacement expands to capture groups 1 / 2.
  const one = "https://u:CANARYP1@h.example/x";
  const gre2 = new (URL_USERINFO_RE.constructor as new (p?: string | RegExp, f?: string) => RegExp)(URL_USERINFO_RE.source, "g");
  const out = one.replace(gre2, "$01<$02>");
  // The matched span is `https://u:CANARYP1@`; $01=prefix, $02=password; the host tail remains.
  assert.equal(out, "https://u:<CANARYP1>h.example/x", `$01/$02 must expand to groups: ${JSON.stringify(out)}`);
});
