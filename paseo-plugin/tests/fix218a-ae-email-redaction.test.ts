/**
 * Dispatch 218-A — AE plugin carries the shared redaction master (353 vectors at 217-M; 444 at
 * 220-M; 475 at 224-M; 487 at 228-M; 560 at 229-1). Covers hyphen/Chinese suffix boundary,
 * ASCII+IDN domain, RFC 5322 atext and quoted-string local-part through production `cleanBridgeDetail`.
 * Updated for approved 229-1 U1/U2 semantics; all privacy no-leak assertions are retained and strengthened.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanBridgeDetail } from "../server/core-lifecycle.ts";

const PLACEHOLDER = "[邮箱已隐藏]";
const OPTIONS = { evolverHome: "D:\\Evolver Data\\合成 测试目录", cliPath: "D:\\Evolver Data\\合成 测试目录\\bin\\evolver.js" };

test("218-A (217-M master → 229-1 U1): AE cleanBridgeDetail masks hyphen-suffix, ASCII+IDN, atext and quoted-string emails whole", () => {
  const cases: Array<[string, string]> = [
    // 229-1 U1: `-` and glued Han are outside the fixed closed boundary and swallowed whole.
    ["SMTP rejected alice@example.com-please", `SMTP rejected ${PLACEHOLDER}`],
    ["SMTP rejected alice@example.com-please.", `SMTP rejected ${PLACEHOLDER}`],
    ["user@example.com-oncall", PLACEHOLDER],
    ["alice@example.com-2fa", PLACEHOLDER],
    ["contact alice@example.com--retry", `contact ${PLACEHOLDER}`],
    ["contact alice@example.中国 now", `contact ${PLACEHOLDER} now`],
    ["alice@example.中国移动", PLACEHOLDER],
    ["联系 alice@example.中国失败", `联系 ${PLACEHOLDER}`],
    ["contact alice@sub.例子.公司 now", `contact ${PLACEHOLDER} now`],
    ["alice&bob@example.com", PLACEHOLDER],
    ["alice#tag@example.com", PLACEHOLDER],
    ["alice/tag@example.com", PLACEHOLDER],
    ["alice=tag@example.com", PLACEHOLDER],
    ["alice~tag@example.com", PLACEHOLDER],
    ['"alice ops"@example.com', PLACEHOLDER],
    ["alice!!@example.com", PLACEHOLDER],
  ];
  for (const [raw, expected] of cases) {
    const out = cleanBridgeDetail(raw, OPTIONS);
    assert.equal(out, expected, `exact masked text for ${raw}`);
    assert.equal(cleanBridgeDetail(out, OPTIONS), out, `idempotent: ${raw}`);
    // Stronger U1 check: old readable trailing `-please`/`-oncall`/`-2fa`/`--retry`/移动/失败 must be gone too.
    for (const fragment of ["alice", "bob@", "example.com", "example.中国", "user@", "-please", "-oncall", "-2fa", "--retry", "移动", "失败"]) {
      assert.ok(!out.includes(fragment), `leaked ${fragment} from ${raw}: ${out}`);
    }
  }
});

test("218-A (217-M master) under 229-1 U2/P2: asset multipliers mask whole while only allowed P2 coordinates stay readable", () => {
  const masked: Array<[string, string]> = [
    ["Cannot decode icon@2x.webp or sprite@3x.png", `Cannot decode ${PLACEHOLDER} or ${PLACEHOLDER}`],
    ["Cannot decode assets/icon@2x.png", `Cannot decode ${PLACEHOLDER}`],
    ["clip@2x.mov", PLACEHOLDER],
  ];
  for (const [raw, expected] of masked) {
    const out = cleanBridgeDetail(raw, OPTIONS);
    assert.equal(out, expected, `229-1 U2 whole mask: ${raw}`);
    assert.ok(!out.includes("@") && !/[a-z0-9]{2,}\.(?:webp|png|mov)/i.test(out), `no asset fragment survives: ${out}`);
    assert.equal(cleanBridgeDetail(out, OPTIONS), out, `idempotent: ${raw}`);
  }
  for (const raw of ["Cannot resolve package left-pad@1.3.0-rc from registry", "mypkg@1.2.3-rc.1", "left-pad@1.3.0-rc"]) {
    assert.equal(cleanBridgeDetail(raw, OPTIONS), raw, `allowed P2 stays readable: ${raw}`);
    assert.equal(cleanBridgeDetail(raw, OPTIONS), raw);
  }
});

test("220-M regressions under the 560-vector 229-1 master: AE cleanBridgeDetail masks quoted-@, domain-literal, glued Chinese-suffix and .mov exactly while allowed P2 coordinates stay readable", () => {
  const cases: Array<[string, string]> = [
    ['"alice@example.com"@example.org', PLACEHOLDER],
    ["user@[192.168.1.1]", PLACEHOLDER],
    // 229-1 U1: Han suffix glued on the right is swallowed with the address (old `优化` tail invalid).
    ["alice@example.网站优化", PLACEHOLDER],
    ["alice@example.mov", PLACEHOLDER],
    ["clip@2x.mov", PLACEHOLDER],
    ["left-pad@1.3.0-rc", "left-pad@1.3.0-rc"],
    ["mypkg@1.2.3-rc.1", "mypkg@1.2.3-rc.1"],
  ];
  for (const [raw, expected] of cases) {
    const out = cleanBridgeDetail(raw, OPTIONS);
    assert.equal(out, expected, `220-M exact masked text for ${raw}`);
    assert.equal(cleanBridgeDetail(out, OPTIONS), out, `220-M idempotent for ${raw}`);
  }
  for (const leaked of ['"alice@example.com"@example.org', "user@[192.168.1.1]", "alice@example.网站优化", "alice@example.mov", "clip@2x.mov"]) {
    const out = cleanBridgeDetail(leaked, OPTIONS);
    for (const fragment of ["alice@", "example.com", "example.org", "192.168.1.1", "example.网站", "example.mov", "clip", "2x", "优化"]) {
      assert.ok(!out.includes(fragment), `220-M leaked ${fragment} from ${leaked}: ${out}`);
    }
  }
});
