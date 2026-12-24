/**
 * Dispatch 218-A — AE plugin carries the shared redaction master (353 vectors at 217-M; 444 at 220-M; 475 at 224-M; 487 at 228-M).
 * Covers the hyphen-suffix, ASCII+IDN domain, RFC 5322 atext and quoted-string local-part
 * regressions through the real production exit `cleanBridgeDetail`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanBridgeDetail } from "../server/core-lifecycle.ts";

const PLACEHOLDER = "[邮箱已隐藏]";
const OPTIONS = { evolverHome: "D:\\Evolver Data\\合成 测试目录", cliPath: "D:\\Evolver Data\\合成 测试目录\\bin\\evolver.js" };

test("218-A (217-M master): AE cleanBridgeDetail masks hyphen-suffix, ASCII+IDN, atext and quoted-string emails whole", () => {
  const cases: Array<[string, string]> = [
    ["SMTP rejected alice@example.com-please", `SMTP rejected ${PLACEHOLDER}-please`],
    ["SMTP rejected alice@example.com-please.", `SMTP rejected ${PLACEHOLDER}-please.`],
    ["user@example.com-oncall", `${PLACEHOLDER}-oncall`],
    ["alice@example.com-2fa", `${PLACEHOLDER}-2fa`],
    ["contact alice@example.com--retry", `contact ${PLACEHOLDER}--retry`],
    ["contact alice@example.中国 now", `contact ${PLACEHOLDER} now`],
    ["alice@example.中国移动", `${PLACEHOLDER}移动`],
    ["联系 alice@example.中国失败", `联系 ${PLACEHOLDER}失败`],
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
    // The trailing `-oncall`/`-2fa` suffix is surrounding prose kept after the masked address.
    for (const fragment of ["alice", "bob@", "example.com", "example.中国", "user@"]) {
      assert.ok(!out.includes(fragment), `leaked ${fragment} from ${raw}: ${out}`);
    }
  }
});

test("218-A (217-M master): AE keeps asset multipliers and semver coordinates readable", () => {
  for (const raw of [
    "Cannot decode icon@2x.webp or sprite@3x.png",
    "Cannot decode assets/icon@2x.png",
    "Cannot resolve package left-pad@1.3.0-rc from registry",
    "mypkg@1.2.3-rc.1",
  ]) {
    assert.equal(cleanBridgeDetail(raw, OPTIONS), raw, `must keep readable: ${raw}`);
  }
});

test("220-M regressions under the 487-vector 228-M master: AE cleanBridgeDetail masks quoted-@, domain-literal, Chinese-suffix and .mov addresses exactly, keeps clip@2x.mov readable", () => {
  const cases: Array<[string, string]> = [
    ['"alice@example.com"@example.org', PLACEHOLDER],
    ["user@[192.168.1.1]", PLACEHOLDER],
    ["alice@example.网站优化", `${PLACEHOLDER}优化`],
    ["alice@example.mov", PLACEHOLDER],
    ["clip@2x.mov", "clip@2x.mov"],
  ];
  for (const [raw, expected] of cases) {
    const out = cleanBridgeDetail(raw, OPTIONS);
    assert.equal(out, expected, `220-M exact masked text for ${raw}`);
    assert.equal(cleanBridgeDetail(out, OPTIONS), out, `220-M idempotent for ${raw}`);
  }
  for (const leaked of ['"alice@example.com"@example.org', "user@[192.168.1.1]", "alice@example.网站优化", "alice@example.mov"]) {
    const out = cleanBridgeDetail(leaked, OPTIONS);
    for (const fragment of ["alice@", "example.com", "example.org", "192.168.1.1", "example.网站", "example.mov"]) {
      assert.ok(!out.includes(fragment), `220-M leaked ${fragment} from ${leaked}: ${out}`);
    }
  }
});
