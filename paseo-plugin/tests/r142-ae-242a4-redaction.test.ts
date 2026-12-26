/**
 * R142 / 派单 242-AE-r7 — AE-242A4-01/03 regressions.
 * Every credential is a synthetic canary, never a real secret.
 * The application funnel must directly consume the promoted r15 shared master:
 * no repo-local URL/userinfo/VCS/TAB pre-parser may filter the password before the master sees it.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanDetail } from "../server/core-lifecycle.ts";

const SCHEMES = ["ssh", "git", "git+ssh", "ssh+git"] as const;
const USERNAMES = ["user.name", "first.last", "deploy"] as const;
const PASSWORDS = [
  "CANARYP/SS",
  "CANARYP?SECRET",
  "CANARYP#SECRET",
  "CANARYP SS",
  "CANARYP\tSS",
  "CANARYP\"SS",
  "CANARYP<SS",
] as const;

test("R142 AE-242A4-01: four VCS userinfo schemes x passwords never leak a password prefix", () => {
  for (const scheme of SCHEMES) {
    for (const user of USERNAMES) {
      for (const password of PASSWORDS) {
        for (const [host, prefix] of [["github.com", "ssh://[REDACTED]@github.com/"], ["gitlab.internal", "ssh://[REDACTED]@<INTERNAL_HOST>/"]] as const) {
          const input = `fatal: ${scheme}://${user}:${password}@${host}/org/repo.git failed`;
          const out = cleanDetail(input, []);
          assert.doesNotMatch(out, /CANARY|SECRET|S3cr3t/i, `${scheme}/${JSON.stringify(password)} must not expose any credential bytes: ${out}`);
          assert.ok(!out.includes(`${user}:`), `${scheme}/${JSON.stringify(password)} must not leave the username/password delimiter: ${out}`);
          assert.ok(out.includes("[REDACTED]@"), `${scheme}/${JSON.stringify(password)} must use the master credential placeholder: ${out}`);
          assert.ok(out.includes(prefix.replace(/^ssh:/, `${scheme}:`)), `${scheme}/${JSON.stringify(password)} must retain scheme and redacted host: ${out}`);
          assert.ok(out.length <= 800, "bounded detail");
          assert.equal(cleanDetail(out, []), out, "idempotent");
        }
      }
    }
  }
});

test("R142 AE-242A4-01: pure TAB/password in every VCS scheme is hidden including its username", () => {
  for (const scheme of SCHEMES) {
    for (const [host, want] of [["github.com", `${scheme}://[REDACTED]@github.com/org/repo.git`], ["gitlab.internal", `${scheme}://[REDACTED]@<INTERNAL_HOST>/org/repo.git`]] as const) {
      const input = `${scheme}://user.name:\t@${host}/org/repo.git`;
      const out = cleanDetail(input, []);
      assert.equal(out, want);
      assert.ok(!out.includes("user.name"));
      assert.equal(cleanDetail(out, []), out);
    }
  }
});

test("R142 AE-242A4-01: JSON-wrapped credentials never collapse @scope/pkg values and stay valid JSON", () => {
  const carrier = JSON.stringify({ error: "fatal: ssh://a.b:CANARYP/SECRET@github.com/org/repo.git", note: "@scope/pkg" });
  const cleaned = cleanDetail(carrier, []);
  assert.ok(!/CANARY|SECRET/.test(cleaned));
  assert.equal(JSON.parse(cleaned).note, "@scope/pkg");
  assert.equal(JSON.parse(cleaned).error, "fatal: ssh://[REDACTED]@github.com/org/repo.git");
  assert.equal(cleanDetail(cleaned, []), cleaned);
  for (const source of ['{"error":"clone URL failed","note":"@scope/pkg"}', '{"next":"@alice"}', 'mail alice@example.com and note "@scope/pkg"']) {
    const out = cleanDetail(source, []);
    assert.ok(out.includes("@scope/pkg") || out.includes("@alice"));
    assert.equal(cleanDetail(out, []), out);
  }
  assert.equal(JSON.parse(cleanDetail('{"error":"clone URL failed","note":"@scope/pkg"}', [])).note, "@scope/pkg");
});

test("R142 AE-242A4-03: long public SSH terminal stays <=800 and idempotent without damaged placeholders", () => {
  for (const scheme of SCHEMES) {
    const input = `fatal: ${scheme}://git@github.com/org/${"abc/".repeat(500)} failed`;
    const out = cleanDetail(input, []);
    assert.ok(out.length <= 800, `len=${out.length}`);
    assert.ok(!out.includes("abc/".repeat(20)), "long raw remote path must not survive the 800-char budget");
    assert.ok(out.includes("…") || /\[REDACTED\]/.test(out));
    assert.equal(cleanDetail(out, []), out, `${scheme} bounded output must be idempotent`);
    assert.doesNotMatch(out, /\[REDACTED(?:[: ][^]]*)?$|\[<[^>]*$|\[邮箱已隐$|\[路径已隐$/, "no torn placeholder suffix");
  }
  const privateLong = `fatal: ssh://git@gitlab.internal/org/${"segment/".repeat(600)}leaf failed`;
  const pout = cleanDetail(privateLong, []);
  assert.ok(pout.length <= 800);
  assert.ok(!pout.includes("segment/".repeat(20)));
  assert.equal(cleanDetail(pout, []), pout);
});
