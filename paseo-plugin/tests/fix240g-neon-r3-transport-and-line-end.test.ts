/**
 * R142 / r15 unification of the former 240-G-neon-r3 transport/line-end regression suite.
 * The repo-local transport pre-parser and its private helpers were intentionally deleted;
 * cleanDetail now calls the promoted r15 shared master on the original bytes. These tests retain
 * the security intent (no token/query/email/credential leakage at line ends and on transport
 * host variants, stable idempotent redacted terminals) against the sole authoritative master.
 * All credentials/hosts below are synthetic examples.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanBridgeDetail, cleanDetail } from "../server/core-lifecycle.ts";

const CLEANERS = [
  ["cleanDetail", (value: string) => cleanDetail(value, [])],
  ["cleanBridgeDetail", (value: string) => cleanBridgeDetail(value, {})],
] as const;
const TOKEN = "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const AWS_KEY = "AKIAIOSFODNN7EXAMPLE";

test("R142/r15 line-end URLs: master masks query/path tokens, cloud keys and e-mails across CRLF/LF/trailing newline idempotently", () => {
  const cases: Array<{ raw: string; forbidden: string[] }> = [
    { raw: `https://api.example.com/v1?token=${TOKEN}\nnext line`, forbidden: [TOKEN, "ghp_", "token="] },
    { raw: "https://api.example.com/v1?token=CANARYQUERY\r\nnext line", forbidden: ["CANARYQUERY", "token="] },
    { raw: `https://github.com/org/${TOKEN}/rules.git\nnext line`, forbidden: [TOKEN, "ghp_"] },
    { raw: "https://example.com/org/alice@example.com/rules.git\nnext line", forbidden: ["alice@example.com", "alice"] },
    { raw: `https://example.com/path?token=${AWS_KEY}\nnext line`, forbidden: [AWS_KEY, "AKIA", "token="] },
    { raw: "https://example.com/path?token=CANARYQUERY\n", forbidden: ["CANARYQUERY", "token="] },
    { raw: "https://example.com/path?token=CANARYQUERY\n@alice", forbidden: ["CANARYQUERY", "token="] },
    { raw: "https://gitlab.internal\n@alice", forbidden: ["gitlab.internal"] },
    { raw: "https://10.0.0.1\n@alice", forbidden: ["10.0.0.1"] },
    { raw: "x".repeat(700) + ` https://api.example.com/v1?token=${TOKEN}\nnext`, forbidden: [TOKEN, "ghp_", "token="] },
  ];
  for (const { raw, forbidden } of cases) {
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      for (const frag of forbidden) assert.ok(!first.includes(frag), `${name} leaked ${JSON.stringify(frag)} for ${JSON.stringify(raw)}: ${JSON.stringify(first)}`);
      assert.ok(first.length > 0 && first.length <= 800, `${name} owns a bounded non-empty terminal: ${first.length}`);
      assert.equal(clean(first), first, `${name} must be idempotent: ${JSON.stringify(first)}`);
    }
  }
});

test("R142/r15 transport host variants: trailing-dot, encoded and IPv4/IPv6 literal forms never leak raw userinfo and stay idempotent", () => {
  const hosts = [
    "gitlab.internal./", "internal.corp.:2222/", "localhost./", "service.local./", "10.0.0.1./", "127.0.0.1./",
    "[::ffff:a00:1]/", "[::ffff:7f00:1]/", "[::ffff:c0a8:105]/", "[::ffff:ac10:1]/", "[::ffff:a9fe:a9fe]/",
    "[0:0:0:0:0:ffff:a00:1]/", "[0:0:0:0:0:0:0:1]/", "[0000:0000:0000:0000:0000:0000:0000:0001]/", "[0:0:0:0:0:0:0:0]/", "[fec0::1]/",
    "10.1/", "127.1/", "192.168.1/", "2130706433/", "0x7f000001/", "0x7f.0.0.1/", "0177.0.0.1/", "0.0.0.0/", "100.64.0.1/",
    "gitlab.internal%2E/", "gitlab.internal%2e%2E/", "gitlab%2einternal/", "10.0.0.1%2E/", "10%2e0%2e0%2e1/", "%67itlab.internal/", "1.2.3.4.5/",
  ];
  for (const host of hosts) {
    for (const scheme of ["ssh", "git", "git+ssh", "ssh+git"]) {
      const raw = `clone ${scheme}://deploy:CANARYPASS@${host}private/team/rules.git failed`;
      for (const [name, clean] of CLEANERS) {
        const first = clean(raw);
        assert.ok(!first.includes("deploy@") && !first.includes("deploy:") && !first.includes("CANARYPASS"), `${name} raw userinfo leaked for ${scheme}/${host}: ${first}`);
        assert.ok(first.includes(`${scheme}://`) && first.includes("[REDACTED]"), `${name} must mask credential visibly: ${first}`);
        assert.ok(first.length <= 800, "bounded detail");
        assert.equal(clean(first), first, `${name} non-idempotent for ${scheme}/${host}: ${JSON.stringify(first)}`);
      }
    }
  }
});

test("R142/r15 redacted terminal stability: master placeholders and punctuation stay fixed on re-redaction", () => {
  for (const stable of [
    "fatal: ssh://[REDACTED]@<INTERNAL_HOST>/org/repo.git failed",
    "clone ssh://[REDACTED]@github.com/org/repo.git failed",
    "clone git+ssh://[REDACTED]@<IP>/org/rules.git failed",
    "https://[REDACTED]@example.com/path?[REDACTED]",
  ]) {
    for (const [name, clean] of CLEANERS) assert.equal(clean(stable), stable, `${name} must keep already-redacted terminal stable: ${stable}`);
  }
});
