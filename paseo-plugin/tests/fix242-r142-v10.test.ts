/**
 * R142 v10 correction (AE-242A4-01 / AE-242A4-03).
 * The shared master now owns disruptive URL passwords and physical line boundaries; AE keeps
 * its one-way preprocessing (spawn-line replacement, internal path hiding, source labels) and
 * never restores or concatenates anything after the 800-char-capped master pass.
 * All credential-looking values are synthetic CANARY sentinels.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanBridgeDetail, cleanDetail } from "../server/core-lifecycle.ts";

test("R142-v10 [AE-242A4-01/03]: cleanDetail masks disruptive URL passwords, never restores a long terminal and stays <=800 idempotent", () => {
  const cleaners = [
    ["cleanDetail", (value: string) => cleanDetail(value, [])],
    ["cleanBridgeDetail", (value: string) => cleanBridgeDetail(value, {})],
  ] as const;
  const cases: Array<{ raw: string; forbidden: string[] }> = [
    { raw: "fatal: ssh://first.last:S3cr3t-part?rest@gitlab.internal/org/repo.git failed", forbidden: ["S3cr3t", "rest@", "first.last", "CANARYP"] },
    { raw: "fatal: ssh://user.name:CANARYP SS@github.com/org/repo.git failed", forbidden: ["CANARYP", "user.name", "SS@github.com"] },
    { raw: "fatal: ssh://user.name:CANARYP/SS@github.com/org/repo.git failed", forbidden: ["CANARYP", "user.name", "/SS@"] },
    { raw: "fatal: git+ssh://a.b:CANARYP#SECRET@github.com/org/repo.git failed", forbidden: ["CANARYP", "SECRET", "a.b"] },
    { raw: '{"error":"ssh://a.b:CANARYP/SECRET@github.com/org/repo.git"}', forbidden: ["CANARYP", "SECRET", "a.b"] },
    { raw: "fatal: https://alice:CANARYP\tSS@github.com/org/repo.git failed", forbidden: ["CANARYP", "alice:", "SS@github.com"] },
    { raw: "fatal: https://alice:CANARYP%20SS@github.com/org/repo.git failed", forbidden: ["CANARYP", "alice:", "SS@github.com"] },
    { raw: "fatal: ssh://alice:CANARYP@SS@word@github.com/org/repo.git failed", forbidden: ["CANARYP", "alice:", "@SS@", "word@"] },
  ];
  for (const { raw, forbidden } of cases) {
    for (const [name, clean] of cleaners) {
      const out = clean(raw);
      for (const token of forbidden) {
        assert.ok(!out.includes(token), `${name} leaked ${JSON.stringify(token)} for ${JSON.stringify(raw)}: ${JSON.stringify(out)}`);
      }
      assert.ok(out.length <= 800, `${name} exceeded 800 chars: ${out.length}`);
      assert.equal(clean(out), out, `${name} must be strictly idempotent: ${JSON.stringify(out)}`);
    }
  }

  for (const raw of [
    "fatal: ssh://git@github-example.com/org/" + "abc/".repeat(500) + " failed",
    Array.from({ length: 12 }, (_, i) => `ssh://git@github-example.com/org/repo-${i}/${"seg/".repeat(30)}`).join(" "),
  ]) {
    for (const [name, clean] of cleaners) {
      const out = clean(raw);
      assert.ok(out.length <= 800, `${name} restored past the 800-char cap: ${out.length}`);
      assert.ok(!out.includes("git@"), `${name} restored plaintext transport userinfo: ${JSON.stringify(out.slice(0, 120))}`);
      assert.equal(clean(out), out, `${name} capped output must be strictly idempotent`);
    }
  }

  // R141 统一共享母版既有策略: transport usernames are uniformly masked, including the historical git/hg whitelist.
  for (const scheme of ["ssh", "git", "git+ssh", "ssh+git"]) {
    const expected = `${scheme}://[REDACTED]@github.com/org/repo.git`;
    assert.equal(cleanDetail(`clone ${scheme}://git@github.com/org/repo.git failed`, []), `clone ${expected} failed`);
    assert.equal(cleanBridgeDetail(expected, {}), expected);
    assert.equal(cleanDetail(expected, []), expected);
  }
});

test("R142-v10 [AE preprocessing preserved]: spawn lines, internal paths and source labels stay active before the one-way master cap", () => {
  for (const commandLine of [
    "Command failed: node --auth=not-for-view",
    "spawnSync(powershell -secret not-for-view)",
  ]) {
    for (const [name, clean] of [
      ["cleanDetail", (value: string) => cleanDetail(value, [])],
      ["cleanBridgeDetail", (value: string) => cleanBridgeDetail(value, {})],
    ] as const) {
      const out = clean(commandLine);
      assert.equal(out, "子进程执行失败", `${name} must replace raw command/spawn lines`);
      assert.ok(!out.includes("not-for-view") && !out.includes("Command failed") && !out.includes("spawnSync"), `${name} leaked raw command: ${JSON.stringify(out)}`);
      assert.equal(clean(out), out, `${name} command replacement must be idempotent`);
    }
  }
  const privateRepo = "fatal: ssh://git@gitlab.internal/private/team/rules.git failed";
  for (const [name, clean] of [
    ["cleanDetail", (value: string) => cleanDetail(value, [])],
    ["cleanBridgeDetail", (value: string) => cleanBridgeDetail(value, {})],
  ] as const) {
    const out = clean(privateRepo);
    assert.equal(out, "fatal: ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed", `${name} internal repo path policy changed`);
    assert.ok(!out.includes("gitlab.internal") && !out.includes("private/team"), `${name} leaked private repo path: ${JSON.stringify(out)}`);
    assert.equal(clean(out), out, `${name} private terminal must be idempotent`);
  }
  const configuredSource = "/tmp/custom/private";
  assert.equal(cleanDetail("failed at /tmp/custom/private/report.txt", [configuredSource]), "failed at [来源地址]");
  assert.equal(cleanDetail("failed at [来源地址]", [configuredSource]), "failed at [来源地址]");
});
