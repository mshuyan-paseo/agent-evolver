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

test("246-R85-r2 [必修-1残留]: six pure-LDH credential-shaped SCP hosts plus JWT/ghp are hidden root->bridge end-to-end while legitimate hosts survive", async () => {
  const { redactRemoteText } = await import(pathToFileURL(rootPushCheck).href) as { redactRemoteText(text: string): string };
  const credentialHosts = [
    "AKIAIOSFODNN7EXAMPLE",
    "ASIAIOSFODNN7EXAMPLE",
    "glpat-" + "aB3dEfGhIjKlMnOpQrSt",
    "sk-proj-abcdef1234567890",
    "xoxb-123456789012-abcdefghij",
    "AIzaSyA1234567890abcdefghijklmnopqrstu",
    "ghp_ABCDEF123456789012345678901234567890",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnopqrstuvwxyzABCDEFGH",
  ] as const;
  for (const token of credentialHosts) {
    const raw = `alice@${token}:path`;
    const rootDisplay = redactRemoteText(raw);
    assert.equal(rootDisplay, "***", `root must hide credential-shaped SCP host ${token}`);
    const viaBridge = cleanBridgeDetail(rootDisplay, {});
    assert.equal(viaBridge, "***", `plugin bridge must preserve fixed placeholder for ${token}`);
    // Direct raw target through the unified bridge funnel still must not emit the token.
    const directBridge = cleanBridgeDetail(raw, {});
    for (const [layer, output] of [["root", rootDisplay], ["bridge(root)", viaBridge], ["bridge(raw)", directBridge]] as const) {
      assert.ok(!output.toLowerCase().includes(token.toLowerCase()), `${layer} leaked credential-shaped host ${token}: ${output}`);
    }
  }
  // Safe host positives survive root -> bridge; internal domain is masked only by AE's declared
  // network policy, not by the credential semantic gate.
  for (const host of ["github.com", "build-01.example-corp.test", "localhost"]) {
    assert.equal(redactRemoteText(`git@${host}:org/repo.git`), host);
    assert.equal(cleanBridgeDetail(host, {}), host);
  }
  assert.equal(redactRemoteText("git@gitlab.internal:org/repo.git"), "gitlab.internal");
  assert.equal(cleanBridgeDetail("gitlab.internal", {}), "<INTERNAL_HOST>");
});
