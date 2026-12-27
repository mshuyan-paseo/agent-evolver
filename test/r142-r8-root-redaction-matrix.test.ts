/**
 * R142 r8 / 家-pc 独立终审阻断 #1 + #3（根侧）.
 * Synthetic CANARY-only credentials. Root redactSecretTokens must unconditionally delegate
 * full credential shapes to the promoted r15 redactCredentialText (not only pure control gaps),
 * keep non-URL R100 token numbering, and remove URL #fragment payloads.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { containsSecretToken, redactSecretTokens } from "../dist/utils/secret-patterns.js";
import { redactRemoteText } from "../dist/pack/push-check.js";

const root = new URL("../", import.meta.url);
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const label = (_secret: string) => "[REDACTED]";
const render = (s: string) => redactSecretTokens(s, label);

// 6 protocols x 2 host scopes x 2 adversarial password shapes = 24 explicitly counted groups.
const CORE_SCHEMES = ["ssh", "git+ssh", "ssh+git", "git", "https", "http"] as const;
const EXTRA_SCHEMES = ["ws", "wss", "ftp", "file"] as const;
const HOSTS = ["github.com", "gitlab.internal"] as const;
const SHAPES = [
  { name: "leading-delimiters-and-control", password: `CANARY/?#" \t<>SECRET` },
  { name: "quote-brace-and-tail", password: `CANARY"}SECRET TAIL` },
] as const;

test("R142 r8 blocked-model root matrix: 24 adversarial groups x all ten URL schemes delegate to r15 with zero CANARY residue", () => {
  let coreGroups = 0;
  let allVectors = 0;
  for (const scheme of [...CORE_SCHEMES, ...EXTRA_SCHEMES]) {
    for (const host of HOSTS) {
      for (const shape of SHAPES) {
        const raw = `fatal: ${scheme}://user.name:${shape.password}@${host}/org/repo.git?access_token=CANARYQUERY failed`;
        for (const [name, fn] of [["redactSecretTokens", render], ["redactRemoteText", redactRemoteText]] as const) {
          const out = fn(raw);
          assert.ok(!/CANARY|SECRET|TAIL|QUERY/.test(out), `${name} leaked ${scheme}/${host}/${shape.name}: ${JSON.stringify(out)}`);
          assert.ok(out.includes("[REDACTED]") || out.includes("***"), `${name} must visibly mask r15 credentials: ${JSON.stringify(out)}`);
          assert.ok(!out.includes(`${scheme}://user.name:`), `${name} raw userinfo delimiter survived: ${JSON.stringify(out)}`);
          if (name === "redactSecretTokens") assert.ok(out.includes(`${scheme}://`) && out.includes(host), `${name} must keep scheme and host: ${JSON.stringify(out)}`);
          assert.equal(fn(out), out, `${name} redaction idempotent`);
        }
        allVectors += 1;
        if ((CORE_SCHEMES as readonly string[]).includes(scheme)) coreGroups += 1;
      }
    }
  }
  assert.equal(coreGroups, 24, "explicit blocking matrix count");
  assert.equal(allVectors, 40, "24 core plus 16 extra protocol groups");
});

test("R142 r8 root URL fragment: credential-free and credentialed http/ssh/vcs URL #CANARYFRAG never survives", () => {
  const cases = [
    "https://example.com/path#CANARYFRAG",
    "http://example.com/path#CANARYFRAG",
    "ssh://github.com/org/repo.git#CANARYFRAG",
    "ssh://user.name:CANARYPASS@github.com/org/repo.git#CANARYFRAG",
    "git+ssh://user.name:CANARY\"}SECRET@github.com/org/repo.git#CANARYFRAG",
    "https://user.name:CANARY/?#\" \t<>SECRET@gitlab.internal/private/path#CANARYFRAG",
    "wss://example.com/socket#CANARYFRAG",
    "ftp://example.com/file#CANARYFRAG",
  ];
  for (const raw of cases) {
    const out = render(raw);
    assert.ok(!out.includes("CANARYFRAG") && !out.includes("CANARY") && !out.includes("SECRET"), `root fragment leaked from ${JSON.stringify(raw)}: ${JSON.stringify(out)}`);
    assert.ok(!out.includes("#"), `URL fragment delimiter should be removed: ${JSON.stringify(out)}`);
    assert.equal(render(out), out, `fragment output idempotent: ${JSON.stringify(out)}`);
  }
});

test("R142 r8 root non-URL numbering authority retained: R100 provider tokens/PEM keep deterministic per-secret labels", () => {
  const seen: string[] = [];
  const numbered = (secret: string) => {
    if (!seen.includes(secret)) seen.push(secret);
    return `<REDACTED:SECRET_${seen.indexOf(secret) + 1}>`;
  };
  const a = "ghp_" + "A".repeat(36);
  const b = "ghp_" + "B".repeat(36);
  const raw = `tokens ${a} then ${b} then ${a} end`;
  const out = redactSecretTokens(raw, numbered);
  assert.ok(!out.includes(a) && !out.includes(b));
  assert.equal(out, "tokens <REDACTED:SECRET_1> then <REDACTED:SECRET_2> then <REDACTED:SECRET_1> end");
});

test("R142 r8 root per-span delegation: coexisting token, multiline log and forged [REDACTED]@ prefix never bypass r15", () => {
  const token = "ghp_" + "C".repeat(36);
  const cases = [
    `${token} ssh://user.name:CANARY/?#" \t<>SECRET@github.com/org/repo.git?access_token=CANARYQUERY`,
    `line1 ok\nssh://user.name:CANARY/?#" \t<>SECRET@github.com/org/repo.git#CANARYFRAG`,
    `https://[REDACTED]@github.com/ok ssh://user.name:CANARY"}SECRET TAIL@gitlab.internal/org/repo.git`,
    `https://u:p@example.com/a and file://user.name:CANARY"}SECRET TAIL@github.com/org/repo.git`,
  ];
  for (const raw of cases) {
    const out = render(raw);
    assert.ok(!/CANARY|SECRET|TAIL|QUERY|FRAG/.test(out) && !out.includes(token), `per-span bypass leaked in ${JSON.stringify(raw)}: ${JSON.stringify(out)}`);
    assert.equal(render(out), out, `per-span output idempotent: ${JSON.stringify(out)}`);
  }
});

test("R142 r9 leading-delimiter /?#\" password across 10 schemes + FILE case variants: redactSecretTokens, redactRemoteText and containsSecretToken stay synced", () => {
  const schemes = [...CORE_SCHEMES, ...EXTRA_SCHEMES, "FILE", "File", "fIlE", "FiLe", "fILE"] as const;
  const leadingPassword = `/?#" \t<>CANARY SECRET`;
  const token = "ghp_" + "D".repeat(36);
  for (const scheme of schemes) {
    for (const host of HOSTS) {
      const raw = `fatal: ${scheme}://user.name:${leadingPassword}@${host}/org/repo.git failed`;
      assert.equal(containsSecretToken(raw), true, `containsSecretToken missed leading-delimiter ${scheme}/${host}`);
      const outTok = render(raw);
      assert.ok(!/CANARY|SECRET/.test(outTok) && !outTok.includes("user.name:"), `redactSecretTokens leaked ${scheme}/${host}: ${JSON.stringify(outTok)}`);
      assert.ok(outTok.includes("[REDACTED]"), `redactSecretTokens must visibly mask ${scheme}/${host}: ${JSON.stringify(outTok)}`);
      assert.equal(render(outTok), outTok, `redactSecretTokens idempotent ${scheme}/${host}`);
      assert.equal(containsSecretToken(outTok), false, `containsSecretToken must be false after redaction ${scheme}/${host}: ${JSON.stringify(outTok)}`);

      const outRem = redactRemoteText(raw);
      assert.ok(!/CANARY|SECRET/.test(outRem) && !outRem.includes("user.name:"), `redactRemoteText leaked ${scheme}/${host}: ${JSON.stringify(outRem)}`);
      assert.ok(outRem.includes("***"), `redactRemoteText must visibly mask ${scheme}/${host}: ${JSON.stringify(outRem)}`);
      assert.equal(redactRemoteText(outRem), outRem, `redactRemoteText idempotent ${scheme}/${host}: ${JSON.stringify(outRem)}`);

      // Coexisting non-URL token on the same line must never mask or bypass the leading-delimiter URL.
      const mixed = `${token} ${scheme}://user.name:${leadingPassword}@${host}/org/repo.git`;
      assert.equal(containsSecretToken(mixed), true, `containsSecretToken missed mixed ${scheme}/${host}`);
      const mixedOut = render(mixed);
      assert.ok(!/CANARY|SECRET/.test(mixedOut) && !mixedOut.includes(token) && !mixedOut.includes("user.name:"), `mixed leaked ${scheme}/${host}: ${JSON.stringify(mixedOut)}`);
      assert.equal(render(mixedOut), mixedOut, `mixed idempotent ${scheme}/${host}`);
      assert.equal(containsSecretToken(mixedOut), false, `containsSecretToken must be false on redacted mixed ${scheme}/${host}: ${JSON.stringify(mixedOut)}`);
    }
  }
});

test("R142 r9 file:// case variants in redactRemoteText are strictly idempotent and leak-free", () => {
  const fileCases = ["file", "FILE", "File", "fIlE", "FiLe", "fILE"] as const;
  for (const scheme of fileCases) {
    for (const host of HOSTS) {
      for (const pass of ["CANARYPASS", `/?#" \t<>CANARY SECRET`]) {
        const raw = `fatal: ${scheme}://user.name:${pass}@${host}/org/repo.git failed`;
        const first = redactRemoteText(raw);
        const second = redactRemoteText(first);
        assert.ok(!/CANARY|SECRET/.test(first) && !first.includes("user.name:"), `redactRemoteText leaked ${scheme}/${host}: ${JSON.stringify(first)}`);
        assert.equal(second, first, `redactRemoteText must be strictly idempotent for ${scheme}/${host}: first=${JSON.stringify(first)} second=${JSON.stringify(second)}`);
      }
    }
  }
});

test("R142 r9 containsSecretToken never false-positives on fully redacted placeholders while still catching forged suffixes", () => {
  for (const safe of [
    "fatal: ssh://[REDACTED]@github.com/org/repo.git failed",
    "fatal: https://user.name:[REDACTED]@github.com/org/repo.git failed",
    "fatal: https://user.name:<redacted>@github.com/org/repo.git failed",
    "fatal: https://user.name:<REDACTED:SECRET_1>@github.com/org/repo.git failed",
    "fatal: file://***@github.com/org/repo.git failed",
  ]) {
    assert.equal(containsSecretToken(safe), false, `containsSecretToken false positive on redacted placeholder: ${safe}`);
  }
  assert.equal(containsSecretToken("fatal: https://user.name:[REDACTED]CANARY@github.com/org/repo.git failed"), true);
});

test("R142 r15 promotion pins: master/vector bytes stay exactly b3781963…/32d41b4f…", () => {
  const master = readFileSync(new URL("paseo-plugin/shared/private-text-redaction.ts", root));
  const vectorsRaw = readFileSync(new URL("paseo-plugin/tests/fixtures/path-redaction-vectors.json", root));
  assert.equal(sha(master), "b3781963ebe1a7f1499e0ac3f20822ee302c7f64422faff2eb8635321c5b7646");
  assert.equal(sha(vectorsRaw), "32d41b4f0b0aaafaa7ffbdff4da8b608f526ac70a7a36cb358a4187ab6884264");
});
