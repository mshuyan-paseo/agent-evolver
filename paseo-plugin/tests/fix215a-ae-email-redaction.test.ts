/**
 * Dispatch 215-A (EMAIL-01) — AE plugin coverage under the 229-1 560-vector master.
 * Every production exit below is imported as-is; assertions are synthetic only and lock:
 * U1 fixed closed boundary (`.`/`-`/ellipsis/Markdown/backticks/glued Han swallowed with the
 * whole address), long local parts/labels, 800-char cap, and U2/P2 (asset multipliers mask
 * whole; only the sole allowed package-coordinate form stays readable). Functional
 * marks[].email business data stays untouched; privacy no-leak assertions are preserved.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanBridgeDetail } from "../server/core-lifecycle.ts";
import { sanitizeForRpc } from "../server/result-sanitize.ts";

const ALICE = "alice@example.com";
const BOB = "bob@example.org";
const PLACEHOLDER = "[邮箱已隐藏]";
const OPTIONS = { evolverHome: "D:\\Evolver Data\\合成 测试目录", cliPath: "D:\\Evolver Data\\合成 测试目录\\bin\\evolver.js" };

test("EMAIL-01 (215-A) under 229-1 U1: AE cleanBridgeDetail masks sentence-final/dash/ellipsis/Markdown/CJK-adjacent and long-label emails completely", () => {
  const longLocal = `${"a".repeat(36)}@example.com`;
  const longLocal64 = `${"a".repeat(64)}@example.com`;
  const longLabel = `${ALICE.slice(0, 5)}@${"d".repeat(40)}.example.com`;
  const cases: Array<[string, string]> = [
    // 229-1 U1: these dots/dashes/asterisks/single-quote/backtick-left/glued Han are outside
    // the fixed closed boundary and are swallowed with the address (old kept punctuation invalid).
    [`SMTP rejected ${ALICE}.`, `SMTP rejected ${PLACEHOLDER}`],
    [`SMTP rejected ${ALICE}-`, `SMTP rejected ${PLACEHOLDER}`],
    [`SMTP rejected ${ALICE}...`, `SMTP rejected ${PLACEHOLDER}`],
    [`**${ALICE}.**`, PLACEHOLDER],
    ["`" + ALICE + ".`", PLACEHOLDER + "`"],
    [`联系 ${ALICE}.谢谢`, `联系 ${PLACEHOLDER}`],
    [`“${ALICE}.”`, `“${PLACEHOLDER}”`],
    [`${ALICE}.— next`, `${PLACEHOLDER} next`],
    [`first ${ALICE}. second ${BOB}- done`, `first ${PLACEHOLDER} second ${PLACEHOLDER} done`],
    [`o'brien@example.com.`, PLACEHOLDER],
    [`alice!@example.com.`, PLACEHOLDER],
    [`contact ${longLocal}.`, `contact ${PLACEHOLDER}`],
    [`contact ${longLocal64}.`, `contact ${PLACEHOLDER}`],
    [`contact ${longLabel}.`, `contact ${PLACEHOLDER}`],
    [`user@163.com.`, PLACEHOLDER],
  ];
  for (const [raw, expected] of cases) {
    const out = cleanBridgeDetail(raw, OPTIONS);
    assert.equal(out, expected, `exact masked text for ${raw}`);
    assert.equal(cleanBridgeDetail(out, OPTIONS), out, `idempotent: ${raw}`);
    for (const fragment of ["alice", "bob@", "example.com", "example.org", "163.com", "aaaa", "dddddddd", "o'brien"]) {
      assert.ok(!out.includes(fragment), `no plaintext fragment ${fragment} from ${raw}: ${out}`);
    }
    assert.ok(!out.includes("[REDACTED]@"), `long emails must not be half-masked by the credential pass: ${out}`);
  }
});

test("EMAIL-01 (215-A): AE cleanBridgeDetail masks before the strict 800-char cap at every straddling boundary", () => {
  const filler = "进展正常。".repeat(240);
  for (let prefixLength = 750; prefixLength <= 815; prefixLength += 1) {
    const raw = `${filler.slice(0, prefixLength)} ${ALICE}.`;
    const out = cleanBridgeDetail(raw, OPTIONS);
    assert.ok(out.length <= 800, `bounded at ${prefixLength}: ${out.length}`);
    for (const fragment of ["alice", "example.com", "example.co", "@ex", "lice@", "e.com"]) {
      assert.ok(!out.includes(fragment), `prefixLength=${prefixLength} leaked ${fragment}: ${out}`);
    }
    assert.ok(!out.includes("[REDACTED]@"), `prefixLength=${prefixLength} half-masked credential leak: ${out}`);
    assert.equal(cleanBridgeDetail(out, OPTIONS), out, `idempotent at ${prefixLength}`);
  }
});

test("EMAIL-01 (215-A) under 229-1 U2/P2: non-package @ tokens mask whole while only allowed P2 coordinates stay readable", () => {
  const masked: Array<[string, string]> = [
    ["Cannot decode icon@2x.webp or sprite@3x.png", `Cannot decode ${PLACEHOLDER} or ${PLACEHOLDER}`],
    ["Cannot decode assets/icon@2x.png", `Cannot decode ${PLACEHOLDER}`],
    ["clip@2x.mov", PLACEHOLDER],
  ];
  for (const [raw, expected] of masked) {
    const out = cleanBridgeDetail(raw, OPTIONS);
    assert.equal(out, expected, `229-1 U2 whole mask for ${raw}`);
    assert.ok(!out.includes("@") && !/[a-z0-9]{2,}\.(?:webp|png|mov)/i.test(out), `no asset fragment survives: ${out}`);
    assert.equal(cleanBridgeDetail(out, OPTIONS), out, `idempotent: ${raw}`);
  }
  for (const raw of ["Cannot resolve package left-pad@1.3.0-rc from registry", "mypkg@1.2.3-rc.1"]) {
    const out = cleanBridgeDetail(raw, OPTIONS);
    assert.equal(out, raw);
    assert.ok(!out.includes(PLACEHOLDER));
    assert.equal(cleanBridgeDetail(out, OPTIONS), out);
  }
});

test("EMAIL-01 (215-A): AE marks[].email stays functional business data while diagnostics around it are fully masked", () => {
  const marks = {
    ok: true,
    marks: [{
      accountId: "acc-215a",
      email: ALICE,
      reason: "eligibility",
      detail: `marked after quota failure for ${BOB}.`,
      markedAt: "2026-12-24T00:00:00.000Z",
      runId: "run-215a",
    }],
    provider: { available: true, reason: "fixture provider ready" },
    error: `provider note for ${ALICE}.`,
  };
  const kept = sanitizeForRpc("evolver.account-marks", marks, OPTIONS);
  assert.equal(kept.marks[0]!.email, ALICE, "functional marks[].email must remain untouched");
  assert.equal(kept.marks[0]!.accountId, "acc-215a");
  assert.equal(kept.marks[0]!.reason, "eligibility");
  assert.equal(kept.marks[0]!.markedAt, "2026-12-24T00:00:00.000Z");
  assert.equal(kept.marks[0]!.runId, "run-215a");
  // 229-1 U1: the sentence-final dot is outside the closed boundary and is swallowed with the address.
  assert.equal(kept.marks[0]!.detail, `marked after quota failure for ${PLACEHOLDER}`);
  assert.equal(kept.provider.reason, "fixture provider ready");
  assert.equal(kept.error, `provider note for ${PLACEHOLDER}`);
  for (const fragment of ["bob@", "bob", "example.org"]) {
    assert.ok(!kept.marks[0]!.detail.includes(fragment), `mark detail leaked ${fragment}`);
  }
});
