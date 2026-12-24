/**
 * fix4-20261216 PK-F1 — the four credential gates (publish lint, public rollback
 * sanitizer, push-check display layer, collector redactor) must all consume the
 * single shared contract in src/utils/secret-patterns.ts. Cross-regression: the
 * SAME glpat- / github_pat_ / URL-password samples are caught by every gate.
 * All credentials below are synthetic fixture values; emails use @example.com.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { lintPack } from "../dist/pack/lint.js";
import { SECRET_PATTERNS } from "../dist/pack/lint-shared.js";
import { sanitizePublicRollbackReason } from "../dist/pack/publish.js";
import { redactRemoteText } from "../dist/pack/push-check.js";
import { redactText } from "../dist/collect/redactor.js";
import { containsSecretToken, redactSecretTokens } from "../dist/utils/secret-patterns.js";

const GLPAT = "glpat-" + "aB3dEfGhIjKlMnOpQrSt";
const GITHUB_PAT = "github_pat_" + "11ABCDEFG0aBcDeFgHiJkLmNoPqRs";
const URL_SECRET = "https://fixture-user:fixture-pass@git.example.com/team/rules.git";
const URL_PASSWORD = "fixture-pass";
const BASIC = "Basic " + Buffer.from("fixture-user:fixture-pass").toString("base64");
const XAPP = "xapp-" + "1-A0P-1234567890abcdef";
const SK = "sk-" + "fixturekey123456789abcdef";
const AKIA = "AKIA" + "IOSFODNN7EXAMPLE";
const XOX = "xoxb-" + "123456789012-abcdef";
const PEM = "-----BEGIN RSA PRIVATE KEY-----\nMIIfixture\n-----END RSA PRIVATE KEY-----";
const BEARER_LONG = "Bearer " + "aB3dEfGhIjKlMnOpQrStUv";

function buildMinimalPack(dest: string): void {
  fs.mkdirSync(path.join(dest, "skills", "methodology-verification"), { recursive: true });
  const core = [
    "# 工程智能体通用方法论宪章 (`CORE.md` v1.0.0)",
    "",
    "## 核心认知原则",
    "",
    "### P-VERF-01 真实门禁绑定当前内容",
    "- **触发**：修改后准备声明完成前。",
    "- **动作**：最后一次修改后运行真实验证并核对终态。",
    "- **反模式**：复用旧成功记录冒充当前验收。",
    "- **自检**：最终改动后是否有零退出码实测？",
    "",
  ].join("\n");
  const manifest = {
    schemaVersion: 1,
    packVersion: "1.0.0",
    updatedAt: "2026-12-01T00:00:00Z",
    principles: [{
      id: "P-VERF-01", title: "真实门禁绑定当前内容", domain: "verification", status: "active",
      introducedIn: "1.0.0", lastTouchedIn: "1.0.0", targetMistakeClass: "unverified-completion",
      playbook: "methodology-verification",
    }],
    skills: [{
      name: "methodology-verification",
      path: "skills/methodology-verification/SKILL.md",
      description: "Use when running verification gates and preparing honest completion reports.",
    }],
    changelogSummary: "v1.0.0: secret-contract fixture pack.",
  };
  fs.writeFileSync(path.join(dest, "CORE.md"), core, "utf8");
  fs.writeFileSync(path.join(dest, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  fs.writeFileSync(path.join(dest, "CHANGELOG.md"), "# Changelog\n\n## [1.0.0] - 2026-12-01\n\n### Added\n- Fixture.\n", "utf8");
  fs.writeFileSync(path.join(dest, "skills", "methodology-verification", "SKILL.md"),
    "---\nname: methodology-verification\ndescription: Use when running verification gates and preparing honest completion reports.\n---\n\n# methodology-verification\n\nFixture body.\n", "utf8");
}

function tempPack(): { pack: string; clean: () => void } {
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "evolver-fix4-secret-"));
  const pack = path.join(tmp, "pack");
  buildMinimalPack(pack);
  return { pack, clean: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

test("SECRET_PATTERNS is the shared contract: all ten codes, non-global regexes", () => {
  const codes = SECRET_PATTERNS.map(({ code }) => code).sort();
  assert.deepEqual(codes, [
    "LEAK_API_KEY", "LEAK_AWS_KEY", "LEAK_BASIC_AUTH", "LEAK_BEARER", "LEAK_GH_TOKEN",
    "LEAK_GITHUB_PAT", "LEAK_GITLAB_PAT", "LEAK_PRIVATE_KEY", "LEAK_SLACK_APP", "LEAK_SLACK_TOKEN",
  ]);
  for (const { regex } of SECRET_PATTERNS) {
    assert.equal(regex.global, false, "lint regexes must be non-global so .test never drifts");
    // Repeated .test on the same pattern stays stable (no lastIndex state).
    assert.equal(regex.test(SK), regex.test(SK));
  }
});

test("lintPack blocks every shared credential shape including glpat/github_pat/URL password", () => {
  const cases: Array<[string, string]> = [
    [GLPAT, "LEAK_GITLAB_PAT"],
    [GITHUB_PAT, "LEAK_GITHUB_PAT"],
    [URL_SECRET, "LEAK_URL_PASSWORD"],
    [BASIC, "LEAK_BASIC_AUTH"],
    [XAPP, "LEAK_SLACK_APP"],
    [SK, "LEAK_API_KEY"],
    [AKIA, "LEAK_AWS_KEY"],
    [XOX, "LEAK_SLACK_TOKEN"],
    [PEM, "LEAK_PRIVATE_KEY"],
    [BEARER_LONG, "LEAK_BEARER"],
  ];
  for (const [sample, code] of cases) {
    const { pack, clean } = tempPack();
    try {
      assert.equal(lintPack(pack).ok, true, "baseline fixture pack must pass lint");
      fs.appendFileSync(path.join(pack, "skills", "methodology-verification", "SKILL.md"), "\n" + sample + "\n", "utf8");
      const res = lintPack(pack);
      assert.equal(res.ok, false, sample);
      assert.ok(res.issues.some((i) => i.code === code), `${code} for ${sample}: ${JSON.stringify(res.issues)}`);
    } finally {
      clean();
    }
  }
});

test("sanitizePublicRollbackReason masks shared credentials and email/path/private-network data in one shared call", () => {
  for (const sample of [GLPAT, GITHUB_PAT, BASIC, XAPP, SK, AKIA, XOX, BEARER_LONG]) {
    const out = sanitizePublicRollbackReason(`rollback because ${sample} failed`);
    assert.ok(!out.includes(sample), `sanitizer leaked ${sample}: ${out}`);
    assert.ok(out.includes("<redacted>"), out);
  }
  // A URL password is masked in its URL context (a bare word is not a credential).
  const url = sanitizePublicRollbackReason(`clone ${URL_SECRET} failed`);
  assert.ok(!url.includes(URL_PASSWORD), url);
  assert.ok(url.includes("<redacted>"), url);
  const pem = sanitizePublicRollbackReason(`key leak ${PEM} end`);
  assert.ok(!pem.includes("MIIfixture"));
  assert.ok(pem.includes("<redacted>"));
  const mixed = sanitizePublicRollbackReason(
    "contact alice@example.com about C:\\Users\\bob\\secret and /home/alice/x and 10.1.2.3 and db.prod.internal");
  // 229-1 master stage order: the shared path span is greedy across this mixed prose and masks
  // everything from the Windows path through the trailing private IP/host as ONE <path>. That is
  // more masking, not less: retain the exact fixed point and explicitly forbid every raw fragment
  // (the old assertions demanded separate <ip>/<host> placeholders after a repo-local pre/post pass).
  assert.equal(mixed, "contact <email> about <path>");
  assert.equal(sanitizePublicRollbackReason(mixed), mixed, "mixed rollback output is idempotent");
  for (const rawSecret of ["alice@example.com", "alice", "C:\\Users\\bob", "bob", "/home/alice/x", "10.1.2.3", "db.prod.internal", "prod.internal"]) {
    assert.ok(!mixed.includes(rawSecret), `public rollback reason leaked ${rawSecret}: ${mixed}`);
  }
  assert.equal(sanitizePublicRollbackReason("   "), "Automated rollback");
  assert.equal(sanitizePublicRollbackReason("plain reason"), "plain reason");
});

test("redactRemoteText keeps aggressive display rules and layers the shared token patterns", () => {
  // Display-layer contract preserved: Bearer WITHOUT minimum length (13 chars). Dispatch 144:
  // the shared key/value pass also masks the scheme word after Authorization -> "*** ***".
  assert.equal(redactRemoteText("Authorization: Bearer secret-bearer"), "Authorization: *** ***");
  // Whole URL userinfo masked, query/fragment stripped.
  assert.equal(redactRemoteText(URL_SECRET), "https://***@git.example.com/team/rules.git");
  assert.equal(redactRemoteText("https://git.example.com/a?access_token=secret-query#frag"), "https://git.example.com/a");
  // Shared contract coverage on top of the display rules.
  for (const sample of [GLPAT, GITHUB_PAT, SK, AKIA, XOX, XAPP, BASIC, PEM, BEARER_LONG]) {
    const out = redactRemoteText(`remote said ${sample} rejected`);
    assert.ok(!out.includes(sample), `display layer leaked ${sample}: ${out}`);
    assert.ok(out.includes("***"), out);
  }
  assert.equal(redactRemoteText(URL_SECRET), redactRemoteText(URL_SECRET), "deterministic output");
});

test("shared redactSecretTokens and containsSecretToken agree with the gates", () => {
  for (const sample of [GLPAT, GITHUB_PAT, SK, AKIA, XOX, XAPP, BASIC, PEM, BEARER_LONG]) {
    assert.equal(containsSecretToken(sample), true, sample);
    const out = redactSecretTokens(sample, () => "<redacted>");
    assert.ok(!out.includes(sample));
  }
  assert.equal(containsSecretToken(URL_SECRET), true);
  assert.ok(!redactSecretTokens(URL_SECRET, () => "<redacted>").includes(URL_PASSWORD));
  assert.equal(containsSecretToken("just a normal sentence"), false);
});

test("cross-gate regression: identical glpat/github_pat/URL samples are caught by all four gates", () => {
  const samples: Array<{ name: string; text: string; secret: string }> = [
    { name: "glpat", text: `token ${GLPAT} expired`, secret: GLPAT },
    { name: "github_pat", text: `token ${GITHUB_PAT} expired`, secret: GITHUB_PAT },
    { name: "url-password", text: `clone ${URL_SECRET} failed`, secret: URL_PASSWORD },
  ];
  for (const { name, text, secret } of samples) {
    // Gate 1: publish lint.
    const { pack, clean } = tempPack();
    try {
      fs.appendFileSync(path.join(pack, "skills", "methodology-verification", "SKILL.md"), "\n" + text + "\n", "utf8");
      const res = lintPack(pack);
      assert.equal(res.ok, false, `lint must reject ${name}`);
      assert.ok(res.issues.some((i) => i.code.startsWith("LEAK_")), name);
    } finally {
      clean();
    }
    // Gate 2: public rollback sanitizer.
    assert.ok(!sanitizePublicRollbackReason(text).includes(secret), `sanitize must mask ${name}`);
    // Gate 3: push-check display layer.
    assert.ok(!redactRemoteText(text).includes(secret), `redactRemoteText must mask ${name}`);
    // Gate 4: collector redactor (CO-F8 wiring of the same shared contract).
    const redacted = redactText(text, { homeDir: os.tmpdir() });
    assert.ok(!redacted.includes(secret), `redactText must mask ${name}: ${redacted}`);
  }
});
