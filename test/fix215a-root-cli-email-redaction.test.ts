/**
 * Dispatch 215-A (EMAIL-01) — root CLI funnel `redactCliErrorText` under the 229-1 master
 * (560 vectors, U1 fixed closed boundary, U2/P2 package coordinates). Covers sentence-final
 * punctuation, wrappers, long local/domain labels and the 800-char cap. Privacy assertions are
 * preserved; old “asset multipliers stay readable” expectations are intentionally reversed by U2.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { redactCliErrorText } from "../dist/utils/safe-error-text.js";

const ALICE = "alice@example.com";
const BOB = "bob@example.org";
const PLACEHOLDER = "<EMAIL>";

test("EMAIL-01 (215-A) under 229-1 U1: root CLI masks sentence-final/dash/ellipsis/Markdown/CJK-adjacent and long-label emails completely", () => {
  const longLocal = `${"a".repeat(36)}@example.com`;
  const longLocal64 = `${"a".repeat(64)}@example.com`;
  const longLabel = `alice@${"d".repeat(40)}.example.com`;
  const cases: Array<[string, string]> = [
    // 229-1 U1: `.`/`-`/`*`/single-quote/backtick-left/dash and glued Han text are outside the
    // closed boundary and are swallowed WITH the address; only the fixed ASCII/CJK punctuation
    // or whitespace stops the span.
    [`SMTP rejected ${ALICE}.`, `SMTP rejected ${PLACEHOLDER}`],
    [`SMTP rejected ${ALICE}-`, `SMTP rejected ${PLACEHOLDER}`],
    [`SMTP rejected ${ALICE}...`, `SMTP rejected ${PLACEHOLDER}`],
    [`**${ALICE}.**`, `${PLACEHOLDER}`],
    ["`" + ALICE + ".`", PLACEHOLDER + "`"],
    [`联系 ${ALICE}.谢谢`, `联系 ${PLACEHOLDER}`],
    [`“${ALICE}.”`, `“${PLACEHOLDER}”`],
    [`${ALICE}.— next`, `${PLACEHOLDER} next`],
    [`first ${ALICE}. second ${BOB}- done`, `first ${PLACEHOLDER} second ${PLACEHOLDER} done`],
    [`o'brien@example.com.`, `${PLACEHOLDER}`],
    [`alice!@example.com.`, `${PLACEHOLDER}`],
    [`contact ${longLocal}.`, `contact ${PLACEHOLDER}`],
    [`contact ${longLocal64}.`, `contact ${PLACEHOLDER}`],
    [`contact ${longLabel}.`, `contact ${PLACEHOLDER}`],
    [`user@163.com.`, `${PLACEHOLDER}`],
  ];
  for (const [raw, expected] of cases) {
    const out = redactCliErrorText(raw);
    assert.equal(out, expected, `exact masked text for ${raw}`);
    assert.equal(redactCliErrorText(out), out, `idempotent: ${raw}`);
    for (const fragment of ["alice", "bob@", "example.com", "example.org", "163.com", "aaaa", "dddddddd", "o'brien"]) {
      assert.ok(!out.includes(fragment), `no plaintext fragment ${fragment} from ${raw}: ${out}`);
    }
    assert.ok(!out.includes("[REDACTED]@"), `long emails must not be half-masked by the credential pass: ${out}`);
  }
});

test("EMAIL-01 (215-A): root CLI masks before the 800-char cap at every straddling boundary", () => {
  const filler = "进展正常。".repeat(240);
  for (let prefixLength = 750; prefixLength <= 815; prefixLength += 1) {
    const raw = `${filler.slice(0, prefixLength)} ${ALICE}.`;
    const out = redactCliErrorText(raw);
    assert.ok(out.length <= 800, `bounded at ${prefixLength}: ${out.length}`);
    for (const fragment of ["alice", "example.com", "example.co", "@ex", "lice@", "e.com"]) {
      assert.ok(!out.includes(fragment), `prefixLength=${prefixLength} leaked ${fragment}: ${out}`);
    }
    assert.ok(!out.includes("[REDACTED]@"), `prefixLength=${prefixLength} half-masked credential leak: ${out}`);
    assert.equal(redactCliErrorText(out), out, `idempotent at ${prefixLength}`);
  }
});

test("EMAIL-01 (215-A) under 229-1 U2/P2: non-package @ tokens mask whole while only allowed P2 package coordinates stay readable", () => {
  // U2: normal asset/file-name forms now mask as a whole; no multiplier/file-name fragment survives.
  const masked: Array<[string, string]> = [
    ["Cannot decode icon@2x.webp or sprite@3x.png", `Cannot decode ${PLACEHOLDER} or ${PLACEHOLDER}`],
    ["Cannot decode assets/icon@2x.png", `Cannot decode ${PLACEHOLDER}`],
    ["clip@2x.mov", PLACEHOLDER],
  ];
  for (const [raw, expected] of masked) {
    const out = redactCliErrorText(raw);
    assert.equal(out, expected, `229-1 U2 whole mask for ${raw}`);
    assert.ok(!out.includes("@") && !/[a-z0-9]{2,}\.(?:webp|png|mov)/i.test(out), `no asset fragment survives: ${out}`);
    assert.equal(redactCliErrorText(out), out, `idempotent: ${raw}`);
  }
  // P2: only the sole allowed package-coordinate form (numeric final label, no +build) stays.
  for (const raw of [
    "Cannot resolve package left-pad@1.3.0-rc from registry",
    "mypkg@1.2.3-rc.1",
  ]) {
    const out = redactCliErrorText(raw);
    assert.equal(out, raw);
    assert.ok(!out.includes(PLACEHOLDER));
    assert.equal(redactCliErrorText(out), out);
  }
});
