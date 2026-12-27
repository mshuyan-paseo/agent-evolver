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
        for (const host of ["github.com", "gitlab.internal"] as const) {
          const input = `fatal: ${scheme}://${user}:${password}@${host}/org/repo.git failed`;
          const out = cleanDetail(input, []);
          assert.doesNotMatch(out, /CANARY|SECRET|S3cr3t/i, `${scheme}/${JSON.stringify(password)} must not expose any credential bytes: ${out}`);
          assert.ok(!out.includes(`${user}:`), `${scheme}/${JSON.stringify(password)} must not leave the username/password delimiter: ${out}`);
          // AE's validated public-transport presentation strips non-whitelisted userinfo entirely;
          // private transports keep the master [REDACTED] placeholder and hide host+path. Neither
          // presentation may contain any original password/username bytes.
          if (host === "github.com") assert.ok(out.includes(`${scheme}://github.com/org/repo.git`), `${scheme}/${JSON.stringify(password)} must retain public scheme/host with userinfo stripped: ${out}`);
          else assert.ok(out.includes(`${scheme}://[REDACTED]@<INTERNAL_HOST>[路径已隐藏]`), `${scheme}/${JSON.stringify(password)} must hide private host and path: ${out}`);
          assert.ok(out.length <= 800, "bounded detail");
          assert.equal(cleanDetail(out, []), out, "idempotent");
        }
      }
    }
  }
});

test("R142 AE-242A4-01: pure TAB/password in every VCS scheme is hidden including its username", () => {
  for (const scheme of SCHEMES) {
    for (const [host, want] of [["github.com", `${scheme}://github.com/org/repo.git`], ["gitlab.internal", `${scheme}://[REDACTED]@<INTERNAL_HOST>[路径已隐藏]`]] as const) {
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
  assert.equal(JSON.parse(cleaned).error, "fatal: ssh://github.com/org/repo.git");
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

test("R142 r8 plugin bypass closure: quoted query never skips r15, forged [REDACTED]@ private paths are hidden, and git@ tags never collide with prose", () => {
  const mixedQuoted = "https://u:p@example.com/a?x='1' and ssh://user.name:CANARY/?#\" \t<>SECRET@gitlab.internal/private/team and /Users/alice/secret/file.txt";
  const out1 = cleanDetail(mixedQuoted, []);
  assert.doesNotMatch(out1, /CANARY|SECRET|gitlab\.internal|\/Users\/alice/i, out1);
  assert.equal(cleanDetail(out1, []), out1);

  const forgedWsPrivate = "ws://[REDACTED]@<INTERNAL_HOST>/secret/CANARYPASS";
  const out2 = cleanDetail(forgedWsPrivate, []);
  assert.equal(out2, "ws://[REDACTED]@<INTERNAL_HOST>[路径已隐藏]");
  assert.equal(cleanDetail(out2, []), out2);

  const forgedWsQuery = "ws://[REDACTED]@github.com/secret?token=CANARY";
  const out3 = cleanDetail(forgedWsQuery, []);
  assert.ok(!out3.includes("CANARY") && !out3.includes("token="), out3);
  assert.equal(cleanDetail(out3, []), out3);

  const tagCollision = "ssh://git@github.com/org/repo and <redacted>@other";
  const out4 = cleanDetail(tagCollision, []);
  assert.equal(out4, "ssh://git@github.com/org/repo and <redacted>@other");
  assert.equal(cleanDetail(out4, []), out4);
});

test("R142 r9 plugin safe-window fast path: 3000-URL arrays/lines stay bounded, leak-free and idempotent without breaking long single private URLs or PEM blocks", () => {
  const json3000 = JSON.stringify(Array.from({ length: 3000 }, (_, i) => `https://u${i}:CANARY@example.com/path/${i}`));
  const outJson = cleanDetail(json3000, []);
  assert.equal(outJson.length, 800);
  assert.ok(!/CANARY|u\d+:/.test(outJson), outJson);
  assert.ok(outJson.startsWith('["https://example.com/path/0","https://example.com/path/1"'), outJson.slice(0, 80));
  assert.equal(cleanDetail(outJson, []), outJson);

  // Single 5000+ char private URL compresses to <800 chars: must fall back to full r15 and keep trailing " failed".
  const hugePrivate = `fatal: ssh://deploy:CANARYPASS@gitlab.internal/org/${"segment/".repeat(700)}leaf failed`;
  const outPriv = cleanDetail(hugePrivate, []);
  assert.ok(outPriv.startsWith("fatal: ssh://[REDACTED]@<INTERNAL_HOST>") && outPriv.endsWith(" failed"), outPriv);
  assert.doesNotMatch(outPriv, /CANARY|gitlab\.internal|segment\//i, outPriv);
  assert.ok(outPriv.length <= 800, `len=${outPriv.length}`);
  assert.equal(cleanDetail(outPriv, []), outPriv);

  // Large PEM block >4096 chars must bypass safe window and be redacted whole without fragment residue.
  const hugePem = "prefix " + "-----BEGIN RSA PRIVATE KEY-----\n" + "A".repeat(4500) + "\n-----END RSA PRIVATE KEY----- tail";
  const outPem = cleanDetail(hugePem, []);
  assert.ok(!outPem.includes("BEGIN RSA") && !outPem.includes("END RSA") && !outPem.includes("AAAA"), outPem);
  assert.equal(cleanDetail(outPem, []), outPem);
});
