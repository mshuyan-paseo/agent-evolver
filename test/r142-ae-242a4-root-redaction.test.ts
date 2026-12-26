/**
 * R142 / 242-AE-r7 — root CLI/package side of AE-242A4-01.
 * Synthetic canaries only. Root generated private-text redactor must be the promoted r15 bytes
 * (+ generated header), and root redactSecretTokens/redactRemoteText must agree on VCS userinfo.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { redactRemoteText } from "../dist/pack/push-check.js";
import { redactSecretTokens } from "../dist/utils/secret-patterns.js";

const GROOT = new URL("../", import.meta.url);
const master = readFileSync(new URL("paseo-plugin/shared/private-text-redaction.ts", GROOT));
const generated = readFileSync(new URL("src/generated/private-text-redaction.ts", GROOT));
const header = Buffer.from("// @ts-nocheck -- AUTO-GENERATED from paseo-plugin/shared/private-text-redaction.ts by scripts/sync-shared-redaction.mjs; do not edit.\n", "utf8");
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const label = (_s: string) => "[REDACTED]";

test("R142 root r15: promoted master exact SHA, CR=0, generated is header + identical body", () => {
  assert.equal(master.length, 287019);
  assert.equal(master.includes(0x0d), false);
  assert.equal(sha(master), "b3781963ebe1a7f1499e0ac3f20822ee302c7f64422faff2eb8635321c5b7646");
  assert.equal(generated.subarray(0, header.length).equals(header), true);
  assert.equal(generated.subarray(header.length).equals(master), true);
});

test("R142 root VCS userinfo: redactSecretTokens & redactRemoteText never expose password prefix for /?#spaceTAB", () => {
  for (const scheme of ["ssh", "git", "git+ssh", "ssh+git"]) {
    for (const password of ["CANARYP/SS", "CANARYP?SECRET", "CANARYP#SECRET", "CANARYP SS", "CANARYP\tSS", "CANARYP\"SS", "CANARYP<SS"]) {
      for (const [kind, render] of [
        ["secret-patterns", (s: string) => redactSecretTokens(s, label)],
        ["remote-display", (s: string) => redactRemoteText(s)],
      ] as const) {
        const input = `fatal: ${scheme}://first.last:${password}@github.com/org/repo.git failed`;
        const out = render(input);
        assert.doesNotMatch(out, /CANARY|SECRET/i, `${scheme} ${JSON.stringify(password)} leaked: ${out}`);
        assert.ok(out.includes("[REDACTED]@github.com") || out.includes("***@github.com"), `${scheme} ${JSON.stringify(password)} ${kind} must mask password at the authority: ${out}`);
        if (kind === "remote-display") assert.ok(!out.includes("first.last"), `r15 display funnel hides whole userinfo: ${out}`);
        assert.ok(out.length <= 800);
        assert.equal(render(out), out, "idempotent");
      }
    }
  }
});

test("R142 root: four VCS pure TAB passwords and JSON @scope/pkg stay aligned with r15", () => {
  for (const scheme of ["ssh", "git", "git+ssh", "ssh+git"]) {
    const input = `${scheme}://user.name:\t@github.com/org/repo.git`;
    for (const [kind, render] of [["secret-patterns", (s: string) => redactSecretTokens(s, label)], ["remote-display", (s: string) => redactRemoteText(s)]] as const) {
      const out = render(input);
      assert.ok(out.includes("[REDACTED]@github.com") || out.includes("***@github.com"), `${scheme}/${kind}: ${out}`);
      assert.ok(!out.includes("CANARY") && !out.includes("\t@github"), `${scheme}/${kind}: raw TAB/userinfo must not survive: ${out}`);
      if (kind === "remote-display") assert.ok(!out.includes("user.name"), `${scheme} r15 hides username: ${out}`);
      assert.equal(render(out), out);
    }
  }
  for (const input of ['{"error":"clone URL failed","note":"@scope/pkg"}', '{"next":"@alice"}']) {
    for (const render of [(s: string) => redactSecretTokens(s, label), (s: string) => redactRemoteText(s)]) {
      const out = render(input);
      assert.equal(JSON.parse(out).note ?? JSON.parse(out).next, input.includes("@scope") ? "@scope/pkg" : "@alice");
      assert.equal(render(out), out);
    }
  }
});
