/**
 * 240-G-r3 (R100): D5 authority 内最后一个 @ / 首个 : 语义与任意合法 scheme 控制间隙回归。
 * 所有密钥均为合成 CANARY 哨兵。
 */
import assert from "node:assert/strict";
import os from "node:os";
import test from "node:test";
import { redactText } from "../dist/collect/redactor.js";
import { scanPackLeakage } from "../dist/pack/lint-shared.js";
import {
  URL_USERINFO_RE,
  containsSecretToken,
  redactSecretTokens,
} from "../dist/utils/secret-patterns.js";

const R = "<redacted>";

const MULTI_AT_CASES: Array<{ raw: string; expected: string }> = [
  // R142 default-deny contract: complete userinfo head is masked to `${R}@` (zero username/password leak).
  {
    raw: "https://user:CANARYP@SS240G@localhost/repo.git",
    expected: `https://${R}@localhost/repo.git`,
  },
  {
    raw: "https://user@name:CANARYPASS240G@localhost/repo.git",
    expected: `https://${R}@localhost/repo.git`,
  },
  {
    raw: "https://user@@name:CANARYPASS240G@localhost/repo.git",
    expected: `https://${R}@localhost/repo.git`,
  },
  {
    raw: "https://user:CANARY@@PASS240G@localhost/repo.git",
    expected: `https://${R}@localhost/repo.git`,
  },
  {
    raw: "https://user:CANARY@PASS240G@@localhost/repo.git",
    expected: `https://${R}@localhost/repo.git`,
  },
  {
    raw: "https:user:CANARY@PASS240G@localhost/repo.git",
    expected: `https://${R}@localhost/repo.git`,
  },
  {
    raw: "ssh://user:CANARY@PASS240G@localhost/repo.git",
    expected: `ssh://${R}@localhost/repo.git`,
  },
  {
    raw: "https://user@name:CANARY@PASS240G@localhost/repo.git",
    expected: `https://${R}@localhost/repo.git`,
  },
];

const NON_SPECIAL_CONTROL_CASES: Array<{ raw: string; expected: string }> = [
  {
    raw: "ssh:\t//user:CANARYPASS240G@localhost/repo.git",
    expected: `ssh://${R}@localhost/repo.git`,
  },
  {
    raw: "git+ssh:/\n/user:CANARYPASS240G@localhost/repo.git",
    expected: `git+ssh://${R}@localhost/repo.git`,
  },
  {
    raw: "ssh+git:\r//user:CANARYPASS240G@localhost/repo.git",
    expected: `ssh+git://${R}@localhost/repo.git`,
  },
  {
    raw: "SSH:\t//user:CANARYPASS240G@localhost/repo.git",
    expected: `SSH://${R}@localhost/repo.git`,
  },
  {
    raw: "Git+Ssh:/\r\n/user:CANARYPASS240G@localhost/repo.git",
    expected: `Git+Ssh://${R}@localhost/repo.git`,
  },
  {
    raw: "ss\nh://user:CANARYPASS240G@localhost/repo.git",
    expected: `ssh://${R}@localhost/repo.git`,
  },
  {
    raw: "git+\tssh:\n//user:CANARYPASS240G@localhost/repo.git",
    expected: `git+ssh://${R}@localhost/repo.git`,
  },
  {
    raw: "SSH+Git:\t/\n/user:CANARYPASS240G@localhost/repo.git",
    expected: `SSH+Git://${R}@localhost/repo.git`,
  },
];

const ALL_CONTROL_AND_AT_CASES = [...MULTI_AT_CASES, ...NON_SPECIAL_CONTROL_CASES];

test("240-G-r3 [必修-2]: multi-@ URL authority masks the complete password and detects @ in username/password", () => {
  const nonGlobal = () => (URL_USERINFO_RE.lastIndex = 0, URL_USERINFO_RE);
  for (const { raw, expected } of MULTI_AT_CASES) {
    assert.equal(containsSecretToken(raw), true, `containsSecretToken must detect ${JSON.stringify(raw)}`);
    assert.equal(nonGlobal().test(raw), true, `URL_USERINFO_RE must detect ${JSON.stringify(raw)}`);
    const out = redactSecretTokens(raw, () => R);
    assert.equal(out, expected, `multi-@ redaction ${JSON.stringify(raw)}`);
    assert.ok(!out.includes("CANARY"), `leaked part of multi-@ password for ${JSON.stringify(raw)}: ${JSON.stringify(out)}`);
    assert.equal(redactSecretTokens(out, () => R), out, `idempotent multi-@ redaction for ${JSON.stringify(raw)}`);
    const collected = redactText(raw, { homeDir: os.tmpdir() });
    assert.ok(!collected.includes("CANARY"), `collector leaked multi-@ password for ${JSON.stringify(raw)}: ${JSON.stringify(collected)}`);
  }
  // Ordinary prose and single-`@` colon-free transport URLs remain untouched; multi-`@` authority
  // (`https://user@name@localhost/repo.git`) cannot be strictly proven credential-free under the
  // R142 default-deny policy and is safely masked to `https://<redacted>@localhost/repo.git`.
  for (const clean of ["ordinary prose about user@example.com", "https://user@localhost/repo.git"]) {
    assert.equal(containsSecretToken(clean), false, clean);
    assert.equal(redactSecretTokens(clean, () => R), clean, clean);
  }
  assert.equal(redactSecretTokens("https://user@name@localhost/repo.git", () => R), `https://${R}@localhost/repo.git`);
});

test("240-G-r3 [必修-3]: non-special scheme letters, colon and // separators accept WHATWG control gaps across case variants", () => {
  const nonGlobal = () => (URL_USERINFO_RE.lastIndex = 0, URL_USERINFO_RE);
  for (const { raw, expected } of NON_SPECIAL_CONTROL_CASES) {
    assert.equal(containsSecretToken(raw), true, `containsSecretToken must detect ${JSON.stringify(raw)}`);
    assert.equal(nonGlobal().test(raw), true, `URL_USERINFO_RE must detect ${JSON.stringify(raw)}`);
    const out = redactSecretTokens(raw, () => R);
    assert.equal(out, expected, `non-special control-gap redaction ${JSON.stringify(raw)}`);
    assert.ok(!out.includes("CANARY"), `leaked password for ${JSON.stringify(raw)}: ${JSON.stringify(out)}`);
    assert.ok(!/[\t\r\n]/.test(out), `masked output retained split controls for ${JSON.stringify(raw)}: ${JSON.stringify(out)}`);
    assert.equal(redactSecretTokens(out, () => R), out, `idempotent non-special redaction for ${JSON.stringify(raw)}`);
    const collected = redactText(raw, { homeDir: os.tmpdir() });
    assert.ok(!collected.includes("CANARY"), `collector leaked non-special control-gap password for ${JSON.stringify(raw)}: ${JSON.stringify(collected)}`);
  }
  // Ordinary credential-free URLs / multiline prose remain untouched.
  for (const clean of [
    "ssh://git@localhost/repo.git",
    "git+ssh://github.com/org/repo.git\nnext line user@example.com",
    "ssh://github.com/org/repo.git\n@alice",
    "plain multiline\ntext with a:colon and user@example.com",
  ]) {
    assert.equal(containsSecretToken(clean), false, clean);
    assert.equal(redactSecretTokens(clean, () => R), clean, clean);
  }
});

test("240-G-r3 [必修-2/3]: lint-shared URL-embedded password gate covers multi-@ and non-special control-gap forms", () => {
  for (const { raw } of ALL_CONTROL_AND_AT_CASES) {
    const issues: Array<{ code: string; message: string }> = [];
    scanPackLeakage([{ file: "SKILL.md", text: `remote ${raw} rejected` }], issues as never, { scope: "global" });
    assert.ok(issues.some((issue) => issue.code === "LEAK_URL_PASSWORD"), `lint gate missed ${JSON.stringify(raw)}: ${JSON.stringify(issues)}`);
  }
});
