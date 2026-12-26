/**
 * R142 / r15 unification of the former 240-G-neon-r4 host/line-end regression suite.
 * The deleted repo-local classifyTransportHost/transport shield is replaced by the promoted
 * r15 master on raw bytes; retain adversarial synthetic cases for empty/non-numeric ports,
 * percent-encoded hosts and invisible format characters, asserting no raw credential or token
 * survives and every output is idempotent. No real secrets are used.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanBridgeDetail, cleanDetail } from "../server/core-lifecycle.ts";

const CLEANERS = [
  ["cleanDetail", (value: string) => cleanDetail(value, [])],
  ["cleanBridgeDetail", (value: string) => cleanBridgeDetail(value, {})],
] as const;
const TOKEN = "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

test("R142/r15 private-host variants: empty/non-numeric ports and percent-encoded hosts never expose raw userinfo/password and stay idempotent", () => {
  const hosts = [
    "gitlab.internal:", "gitlab.internal:ssh", "gitlab.internal:22x", "gitlab.internal:abc", "gitlab.internal.:abc",
    "gitlab.internal.:", "10.0.0.1:abc", "10.0.0.1:", "10.0.0.1.:abc", "service.local:foo:bar",
    "gitlab.internal%2E", "gitlab.internal%2e%2E", "gitlab%2einternal", "10.0.0.1%2E", "10%2e0%2e0%2e1", "%67itlab.internal", "1.2.3.4.5",
  ];
  for (const host of hosts) {
    const raw = `clone ssh://deploy:CANARYPASS@${host}/private/team/rules.git failed`;
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      assert.ok(!first.includes("CANARYPASS") && !first.includes("CANARY") && !first.includes("deploy:"), `${name} leaked raw credential for ${host}: ${first}`);
      assert.ok(first.includes("ssh://") && first.includes("[REDACTED]"), `${name} must visibly apply r15 credential masking for ${host}: ${first}`);
      assert.ok(first.length <= 800, "bounded detail");
      assert.equal(clean(first), first, `${name} non-idempotent for ${host}: ${JSON.stringify(first)}`);
    }
  }
});

test("R142/r15 invisible-format-character line ends: tokens stay masked and output is strictly idempotent", () => {
  const cases: Array<{ raw: string; forbidden: string[] }> = [
    { raw: "https://github.com\u200b\n@alice", forbidden: ["CANARY"] },
    { raw: "https://github.com\u180e\n@alice", forbidden: ["CANARY"] },
    { raw: "https://github.com\u200c\n@alice", forbidden: ["CANARY"] },
    { raw: "https://github.com\u200d\n@alice", forbidden: ["CANARY"] },
    { raw: "https://github.com\u2060\n@alice", forbidden: ["CANARY"] },
    { raw: `https://api.example.com\u200b/v1?token=${TOKEN}\nnext`, forbidden: [TOKEN, "ghp_", "token="] },
    { raw: `https://user:CANARYPASS@github.com\u200b/v1?token=${TOKEN}\nnext`, forbidden: [TOKEN, "ghp_", "CANARYPASS", "token="] },
  ];
  for (const { raw, forbidden } of cases) {
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      for (const frag of forbidden) assert.ok(!first.includes(frag), `${name} leaked ${JSON.stringify(frag)} for ${JSON.stringify(raw)}: ${JSON.stringify(first)}`);
      assert.ok(first.length <= 800, "bounded detail");
      assert.equal(clean(first), first, `${name} first pass for ${JSON.stringify(raw)}: ${JSON.stringify(first)}`);
    }
  }
});
