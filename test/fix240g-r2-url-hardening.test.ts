/**
 * 240-G-r2 (R100):存量同类 WHATWG URL 非规范分隔/控制字符绕过根治回归。
 * 所有密钥均为合成哨兵或公开示例形态，不含真实凭据；先红后绿。
 */
import assert from "node:assert/strict";
import os from "node:os";
import test from "node:test";
import { redactText } from "../dist/collect/redactor.js";
import { scanPackLeakage } from "../dist/pack/lint-shared.js";
import { validateRuleAddress } from "../dist/pack/rule-credentials.js";
import {
  URL_USERINFO_RE,
  UrlUserinfoRegExp,
  containsSecretToken,
  redactSecretTokens,
} from "../dist/utils/secret-patterns.js";

test("240-G-r2 [D2]: validateRuleAddress parses every scheme-like absolute URL and rejects noncanonical special-scheme credentials, queries and fragments", () => {
  const rejected = [
    "https:user:pass@host.example/repo.git",
    "https:/user:pass@host.example/repo.git",
    "https:///user:pass@host.example/repo.git",
    "https:////user:pass@host.example/repo.git",
    "https:\\\\user:pass@host.example/repo.git",
    "https:/\\user:pass@host.example/repo.git",
    "https://\\user:pass@host.example/repo.git",
    "http:user:pass@host.example/repo.git",
    "https:user@host.example/repo.git",
    "https:/user@host.example/repo.git",
    "https:host.example/repo.git?token=CANARYQUERY",
    "https:/host.example/repo.git?token=CANARYQUERY",
    "https:host.example/repo.git#CANARYFRAG",
    "https:/host.example/repo.git#CANARYFRAG",
    "https://host.example/repo.git?token=CANARYQUERY",
    "https://host.example/repo.git#CANARYFRAG",
    "https://user:pass@host.example/repo.git",
    " https://user:pass@host.example/repo.git",
    "ws:user:pass@host.example/repo.git",
    "ftp:user:pass@host.example/repo.git",
    "https:user:pass@host.example:badport/repo.git",
    "git.example.com:team/rules.git",
  ];
  for (const raw of rejected) {
    assert.throws(
      () => validateRuleAddress(raw),
      /Rule repository URL|Invalid rule repository URL|Invalid rule repository address/,
      raw,
    );
  }
  // Credential-less canonical and normalized noncanonical forms, explicit SCP syntax and file URLs
  // remain usable; only credential/query/fragment forms are rejected.
  const allowed = [
    "https://github.com/org/rules.git",
    "http://vcs.example.com/repo",
    "https://github.com:8443/org/rules.git",
    "https:github.com/org/rules.git",
    "https:/github.com/org/rules.git",
    "https:\\\\github.com\\org\\rules.git",
    "ssh://git@github.com/org/rules.git",
    "ssh://git@github.com:22/org/rules.git",
    "git@github.com:org/rules.git",
    "deploy@gitlab.internal:team/rules.git",
    "file:///tmp/rules.git",
    "C:\\repo",
    "D:/work/rules.git",
  ];
  for (const raw of allowed) assert.doesNotThrow(() => validateRuleAddress(raw), raw);
});

const D5_SAMPLES: Array<{ raw: string; secret: string }> = [
  { raw: "https:user:PASS@localhost/repo.git", secret: "PASS" },
  { raw: "https:/user:PASS@localhost/repo.git", secret: "PASS" },
  { raw: "https:///user:PASS@localhost/repo.git", secret: "PASS" },
  { raw: "https:////user:PASS@localhost/repo.git", secret: "PASS" },
  { raw: "https:\\\\user:PASS@localhost/repo.git", secret: "PASS" },
  { raw: "https:\\\\\\user:PASS@localhost/repo.git", secret: "PASS" },
  { raw: "https://\\user:PASS@localhost/repo.git", secret: "PASS" },
  { raw: "https:/\\user:PASS@localhost/repo.git", secret: "PASS" },
  { raw: "http:user:PASS@localhost/repo.git", secret: "PASS" },
  { raw: "ws:user:PASS@localhost/repo.git", secret: "PASS" },
  { raw: "wss:/user:PASS@localhost/repo.git", secret: "PASS" },
  { raw: "ftp:\\user:PASS@localhost/repo.git", secret: "PASS" },
  { raw: "https://user:PASS!@localhost/repo.git", secret: "PASS!" },
  { raw: "https://user:PASS!word@localhost/repo.git", secret: "PASS!word" },
  { raw: "https:user:PASS!@localhost/repo.git", secret: "PASS!" },
  { raw: "https:/user:PASS!@localhost/repo.git", secret: "PASS!" },
  { raw: "https://USER\t:PASS@localhost/repo.git", secret: "PASS" },
  { raw: "https://USER\n:PASS@localhost/repo.git", secret: "PASS" },
  { raw: "https://USER\r:PASS@localhost/repo.git", secret: "PASS" },
  { raw: "https://US\tER:PASS@localhost/repo.git", secret: "PASS" },
  { raw: "https://US\nER:PASS@localhost/repo.git", secret: "PASS" },
  { raw: "https://US\rER:PASS@localhost/repo.git", secret: "PASS" },
  { raw: "https://USER:PA\tSS@localhost/repo.git", secret: "PA\tSS" },
  { raw: "https://USER:PA\nSS@localhost/repo.git", secret: "PA\nSS" },
  { raw: "https://USER:PA\rSS@localhost/repo.git", secret: "PA\rSS" },
  { raw: "https://USER:PA\tSS!@localhost/repo.git", secret: "PA\tSS!" },
  { raw: "https:\t//user:PASS@localhost/repo.git", secret: "PASS" },
  { raw: "ht\ttps:user:PASS@localhost/repo.git", secret: "PASS" },
];

test("240-G-r2 [D5]: URL credential contract catches noncanonical special schemes, controls and punctuation passwords", () => {
  const nonGlobal = () => new UrlUserinfoRegExp(URL_USERINFO_RE.source, URL_USERINFO_RE.flags.replace("g", ""));
  for (const { raw, secret } of D5_SAMPLES) {
    assert.equal(containsSecretToken(raw), true, `containsSecretToken must detect ${JSON.stringify(raw)}`);
    assert.equal(nonGlobal().test(raw), true, `URL_USERINFO_RE must detect ${JSON.stringify(raw)}`);
    const out = redactSecretTokens(raw, () => "<redacted>");
    assert.ok(!out.includes(secret), `redactSecretTokens leaked ${JSON.stringify(secret)} from ${JSON.stringify(raw)}: ${JSON.stringify(out)}`);
    assert.ok(out.includes("<redacted>@"), `password must be replaced with the label: ${JSON.stringify(raw)} -> ${JSON.stringify(out)}`);
    assert.ok(!/[\t\r\n]/.test(out), `masked URL output must not retain split controls: ${JSON.stringify(raw)} -> ${JSON.stringify(out)}`);
    assert.equal(redactSecretTokens(out, () => "<redacted>"), out, `idempotent redaction for ${JSON.stringify(raw)}`);
    const collected = redactText(raw, { homeDir: os.tmpdir() });
    assert.ok(!collected.includes(secret), `collector leaked ${JSON.stringify(secret)} from ${JSON.stringify(raw)}: ${JSON.stringify(collected)}`);
  }
  for (const clean of ["https://github.com/org/repo.git", "https://user@localhost/repo.git", "ordinary prose about tokens"]) {
    assert.equal(containsSecretToken(clean), false, clean);
  }
});

test("240-G-r2 [D5]: lint-shared URL-embedded password gate rejects the same noncanonical and control-split forms", () => {
  for (const { raw } of D5_SAMPLES) {
    const issues: Array<{ code: string; message: string }> = [];
    const text = `remote ${raw} rejected`;
    scanPackLeakage([{ file: "SKILL.md", text }], issues as never, { scope: "global" });
    assert.ok(issues.some((issue) => issue.code === "LEAK_URL_PASSWORD"), `lint gate missed ${JSON.stringify(raw)}: ${JSON.stringify(issues)}`);
  }
});
