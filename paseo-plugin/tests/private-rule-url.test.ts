import assert from "node:assert/strict";
import test from "node:test";
import { privateRuleUrl } from "../shared/sync-model.ts";

// 240-G (R100) same-class sweep: paseo-plugin/shared/sync-model.ts splits authority text itself
// before deciding whether a repository URL carries credentials/query bytes. It must recognize the
// same authority the WHATWG URL parser consumes instead of letting parser-ignored bytes bypass it.
test("240-G [同类根治]: privateRuleUrl closes parser-ignored controls and ssh backslash-authority credential bypasses", () => {
  const privateUrls = [
    // Existing ordinary shapes stay private.
    "https://user:pass@github.com/org/rules.git",
    "https://user@github.com/org/rules.git",
    "https://token@github.com/org/rules.git?x=1",
    "https://github.com/org/rules.git#fragment",
    "ssh://user:pass@github.com/org/rules.git",
    // WHATWG strips ASCII tab/newline anywhere and leading/trailing C0 controls or spaces before parsing.
    "ht\ttps://user:pass@github.com/org/rules.git",
    "ht\ntps://user:pass@github.com/org/rules.git",
    "https:\t//user:pass@github.com/org/rules.git",
    "https:/\t/user:pass@github.com/org/rules.git",
    "\u0001https://user:pass@github.com/org/rules.git",
    " https://user:pass@github.com/org/rules.git",
    // ssh is a non-special scheme: the backslash belongs to userinfo, and a password is present.
    "ssh://user:pass\\@github.com/org/rules.git",
  ];
  for (const value of privateUrls) {
    assert.equal(privateRuleUrl(value), true, `credential-bearing URL must stay private: ${JSON.stringify(value)}`);
  }
});

test("240-G [回归]: privateRuleUrl keeps ordinary credential-free GitHub, SSH and SCP-style addresses usable", () => {
  const publicUrls = [
    "https://github.com/org/rules.git",
    "https://github.com:8443/org/rules.git",
    " https://github.com/org/rules.git",
    "git@github.com:org/rules.git",
    "ssh://git@github.com/org/rules.git",
    "ssh://git@github.com:22/org/rules.git",
    "ssh://user@github.com/org/rules.git",
    "ssh://git@github.com\\@evil.example/org/rules.git", // Parsed as ssh username only, no password.
    "https://github.com\\@evil.example/org/rules.git", // Special scheme: backslash ends authority before any userinfo.
  ];
  for (const value of publicUrls) {
    assert.equal(privateRuleUrl(value), false, `credential-free URL must stay usable: ${JSON.stringify(value)}`);
  }
});
