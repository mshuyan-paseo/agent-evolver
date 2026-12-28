/**
 * 240-G-r3 (R100): D4 占位符豁免绕过必修与跨换行误吞并修复引入回归。
 * 所有密钥均为合成 CANARY 哨兵。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanBridgeDetail, cleanDetail } from "../server/core-lifecycle.ts";

const CLEANERS = [
  ["cleanDetail", (value: string) => cleanDetail(value, [])],
  ["cleanBridgeDetail", (value: string) => cleanBridgeDetail(value, {})],
] as const;

test("240-G-r3 [必修-1]: path/query placeholders never exempt URLs that still carry raw userinfo or split controls", () => {
  const cases: Array<{ raw: string; expected: string }> = [
    {
      raw: "clone https://CANARYUSER\t:CANARYPASS@host.example/repo/[REDACTED] failed",
      expected: "clone https://host.example/repo/[REDACTED] failed",
    },
    {
      raw: "clone https://CANARYUSER\n:CANARYPASS@host.example/repo/[REDACTED] failed",
      expected: "clone https://host.example/repo/[REDACTED] failed",
    },
    {
      raw: "clone https:CANARYUSER:CANARYPASS@host.example/repo/[邮箱已隐藏] failed",
      // Cleaning normalizes the canonical href; the non-ASCII path placeholder is percent-encoded
      // but remains a placeholder and the raw userinfo/password are gone.
      expected: "clone https://host.example/repo/[%E9%82%AE%E7%AE%B1%E5%B7%B2%E9%9A%90%E8%97%8F] failed",
    },
    {
      raw: "clone https:/CANARYUSER:CANARYPASS@host.example/repo/[REDACTED:SYNTHETIC] failed",
      expected: "clone https://host.example/repo/[REDACTED:SYNTHETIC] failed",
    },
    {
      raw: "clone https://CANARYUSER\t:CANARYPASS@host.example/repo.git?next=[REDACTED] failed",
      expected: "clone https://host.example/repo.git failed",
    },
    {
      raw: "clone https:CANARYUSER:CANARYPASS@host.example/repo.git#part-[邮箱已隐藏] failed",
      expected: "clone https://host.example/repo.git failed",
    },
    {
      raw: "clone ws://CANARYUSER\t:CANARYPASS@host.example/repo/[REDACTED] failed",
      expected: "clone ws://host.example/repo/[REDACTED] failed",
    },
    {
      raw: "clone ftp:/CANARYUSER:CANARYPASS@host.example/repo/[redacted] failed",
      expected: "clone ftp://host.example/repo/[redacted] failed",
    },
  ];
  for (const { raw, expected } of cases) {
    for (const [name, clean] of CLEANERS) {
      const out = clean(raw);
      const label = `${name} ${JSON.stringify(raw)}`;
      assert.ok(!out.includes("CANARY"), `${label} leaked raw userinfo/password next to a placeholder: ${JSON.stringify(out)}`);
      assert.ok(!/[Cc][Aa][Nn][Aa][Rr][Yy]/.test(out), `${label} leaked case-folded CANARY: ${JSON.stringify(out)}`);
      assert.equal(out, expected, label);
      assert.equal(clean(out), out, `${label} must stay idempotent`);
    }
  }
  // Already-redacted trusted tokens remain stable (including the legacy shared-funnel shape).
  for (const stable of [
    "GET https:[邮箱已隐藏] failed",
    "clone ws://[REDACTED]@host.example/repo.git failed",
    "clone https://host.example/repo/[REDACTED] failed",
  ]) {
    for (const [name, clean] of CLEANERS) {
      assert.equal(clean(stable), stable, `${name} must preserve trusted redacted token: ${stable}`);
    }
  }
});

const ORDINARY_NEWLINE_CASES: Array<{ raw: string; expected: string }> = [
  // R142 v11 规则一: a line-end BARE authority (no userinfo, no path) followed by a next line that
  // starts with `@` is masked to [REDACTED] and NEVER merged with the next line. URLs that carry a
  // userinfo or a path, or whose next line is an e-mail / port-mention (not `@`-leading), stay
  // byte-for-byte; the next line is never merged and only independent e-mail/path redaction applies.
  { raw: "https://github.com\n@alice", expected: "https://[REDACTED]\n@alice" },
  { raw: "https://github.com:443\n@alice", expected: "https://[REDACTED]\n@alice" },
  { raw: "ssh://git@github.com\n@alice", expected: "ssh://[REDACTED]@github.com\n@alice" },
  { raw: "ssh://git@github.com\nuser@example.com", expected: "ssh://[REDACTED]@github.com\n[邮箱已隐藏]" },
  { raw: "http://github.com\n@alice", expected: "http://[REDACTED]\n@alice" },
  { raw: "ws://github.com\n@alice", expected: "ws://[REDACTED]\n@alice" },
  { raw: "wss://github.com\n@alice", expected: "wss://[REDACTED]\n@alice" },
  { raw: "ftp://github.com\n@alice", expected: "ftp://[REDACTED]\n@alice" },
  // Existing cleanDetail contract normalizes CRLF line endings to LF; the bare authority is masked.
  { raw: "https://github.com\r\n@alice", expected: "https://[REDACTED]\n@alice" },
  { raw: "https://github.com\n:80@example.com", expected: "https://github.com\n:[邮箱已隐藏]" },
  { raw: "https://github.com\nuser@example.com", expected: "https://github.com\n[邮箱已隐藏]" },
  { raw: "ssh://git@github.com\n:80@example.com", expected: "ssh://[REDACTED]@github.com\n:[邮箱已隐藏]" },
  { raw: "https://github.com\nuser:pass100@example.com", expected: "https://github.com\nuser:[邮箱已隐藏]" },
  { raw: "contact https://github.com/org/repo\n@alice please review", expected: "contact https://github.com/org/repo\n@alice please review" },
  { raw: "see ssh://git@github.com/org/repo\nuser@example.com now", expected: "see ssh://[REDACTED]@github.com/org/repo\n[邮箱已隐藏] now" },
];

test("240-G-r3 [修复引入R1]: cross-line userinfo continuation is restricted; ordinary newline continuation never merges (rule-1 masks bare line-end authority)", () => {
  for (const { raw, expected } of ORDINARY_NEWLINE_CASES) {
    for (const [name, clean] of CLEANERS) {
      const out = clean(raw);
      assert.equal(out, expected, `${name} must not merge/rewrite ordinary newline continuation: ${JSON.stringify(raw)} -> ${JSON.stringify(out)}`);
      // The URL line itself stays on its own line; only R141 统一共享母版既有策略 transport usernames are masked.
      const expectedUrlLine = expected.split("\n")[0]!;
      assert.ok(out.split("\n")[0]!.endsWith(expectedUrlLine), `${name} rewrote ordinary URL line ${JSON.stringify(expectedUrlLine)} -> ${JSON.stringify(out)}`);
      assert.equal(clean(out), out, `${name} ordinary newline case must stay idempotent: ${JSON.stringify(raw)}`);
    }
  }
  // Genuine unclosed-userinfo credentials split across newlines are still cleaned.
  const credentialCases: Array<{ raw: string; expected: string; secrets: string[] }> = [
    {
      raw: "clone https://CANARYUSER\n:CANARYPASS@host.example/repo.git failed",
      expected: "clone https://host.example/repo.git failed",
      secrets: ["CANARYUSER", "CANARYPASS"],
    },
    {
      raw: "clone https://CANARYUSER:CANARY\nPASS@host.example/repo.git failed",
      expected: "clone https://host.example/repo.git failed",
      secrets: ["CANARYUSER", "CANARYPASS"],
    },
    {
      raw: "clone ssh://CANARYUSER\n:CANARYPASS@host.example/repo.git failed",
      expected: "clone ssh://[REDACTED]@host.example/repo.git failed",
      secrets: ["CANARYUSER", "CANARYPASS"],
    },
  ];
  for (const { raw, expected, secrets } of credentialCases) {
    for (const [name, clean] of CLEANERS) {
      const out = clean(raw);
      for (const secret of secrets) assert.ok(!out.includes(secret), `${name} leaked ${secret} for ${JSON.stringify(raw)}: ${JSON.stringify(out)}`);
      assert.equal(out, expected, `${name} ${JSON.stringify(raw)}`);
      assert.equal(clean(out), out, `${name} idempotent for ${JSON.stringify(raw)}`);
    }
  }
});
