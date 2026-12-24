/**
 * Dispatch 246-R85 [必修-1] end-to-end: the root push-check structured SCP host formatter may
 * return ONLY a validated safe ASCII hostname, standard IPv4 or bracketed IPv6 literal.
 * Malformed/credential-shaped host positions are hidden before the value reaches the plugin
 * bridge; cleanBridgeDetail must keep the safe/generic placeholder intact and never expose
 * query, fragment, token-shaped or bracketed-slash payloads.
 */
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { cleanBridgeDetail } from "../server/core-lifecycle.ts";

const rootPushCheck = path.resolve(import.meta.dirname, "..", "..", "dist", "pack", "push-check.js");

test("246-R85 [必修-1]: malicious SCP host tokens are hidden by root redactRemoteText and stay hidden through plugin cleanBridgeDetail", async () => {
  const { redactRemoteText } = await import(pathToFileURL(rootPushCheck).href) as { redactRemoteText(text: string): string };
  const dangerous = [
    "alice@host?foo=TOPSECRET:path",
    "alice@host#TOPSECRET:path",
    "alice@[host/SECRET]:path",
    "alice@[host?foo=TOPSECRET]:path",
    "alice@ghp_ABCDEF123456789012345678901234567890:path",
    "alice@host%2FSECRET:path",
    "alice@host=TOPSECRET:path",
    "alice@[not-ipv6]:path",
    "alice@[fe80::1%eth0]:path",
    "alice@-bad.example:path",
    "alice@bad_label.example:path",
    "alice@999.1.1.1:path",
  ];
  for (const raw of dangerous) {
    const rootDisplay = redactRemoteText(raw);
    assert.equal(rootDisplay, "***", `root must hide unsafe SCP host for ${raw}`);
    const viaBridge = cleanBridgeDetail(rootDisplay, {});
    assert.equal(viaBridge, "***", `plugin bridge must preserve the fixed placeholder for ${raw}`);
    // Even if a caller passes the raw malformed target directly to the bridge, the unified
    // funnel must not surface token/query/fragment/username fragments.
    const directBridge = cleanBridgeDetail(raw, {});
    for (const [layer, output] of [["root", rootDisplay], ["bridge(root)", viaBridge], ["bridge(raw)", directBridge]] as const) {
      for (const fragment of ["TOPSECRET", "SECRET", "ghp_ABCDEF", "host?", "host#", "host/SECRET", "%2F", "not-ipv6", "fe80::1", "bad_label", "999.1.1.1", "alice@"]) {
        assert.ok(!output.includes(fragment), `${layer} leaked ${fragment} from ${raw}: ${output}`);
      }
    }
  }
  // Safe host tokens still survive root -> bridge end-to-end; the AE bridge additionally masks
  // a valid internal-domain host through its declarative network policy.
  assert.equal(redactRemoteText("git@github.com:org/repo.git"), "github.com");
  assert.equal(cleanBridgeDetail("github.com", {}), "github.com");
  assert.equal(redactRemoteText("deploy@gitlab.internal:team/rules.git"), "gitlab.internal");
  assert.equal(cleanBridgeDetail("gitlab.internal", {}), "<INTERNAL_HOST>");
});
