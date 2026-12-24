/**
 * fix4-20261216 PK-F7/F8/F9/F14 + SY-01 — project rollback sanitization and
 * forward guard, uninstall ownership + journal, in-section demote sink, and
 * the headless-Linux plaintext-store security warning.
 * All projects/snapshots are synthesized under os.tmpdir(); emails use
 * @example.com and every credential is a synthetic fixture value.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { enableProject } from "../dist/commands/project.js";
import { createDefaultConfig } from "../dist/config.js";
import { getRuleHttpsCredentialStatus, saveRuleHttpsCredential, type RuleCredentialRuntime } from "../dist/pack/rule-credentials.js";
import { readProjectManifest } from "../dist/pack/project/manifest.js";
import { sanitizePublicRollbackReason } from "../dist/pack/publish.js";
import {
  applyProjectChangesToStaging, rollbackProjectFromSnapshot, saveProjectSnapshot,
  stageCurrentProjectPack, syncProjectArtifacts, uninstallProjectArtifacts,
} from "../dist/pack/project/sync.js";
import { resolvePaths, resolveProjectPrivatePaths, resolveProjectRepoPaths } from "../dist/paths.js";
import type { ProjectEvolutionEntry, ProposedPrincipleChange } from "../src/types.js";

const GLPAT = "glpat-" + "aB3dEfGhIjKlMnOpQrSt";
const GLOBAL_BLOCK = "<!-- AGENT-METHODOLOGY:BEGIN -->\nExisting global guidance.\n<!-- AGENT-METHODOLOGY:END -->";
const USER_AGENTS = "# User rules\n\nKeep this prose.\n\n" + GLOBAL_BLOCK + "\n";

function fixture(t: TestContext) {
  // Match production's canonical on-disk path spelling (fs.realpathSync.native), independent of
  // whether TEMP on this host uses a short name / different letter case for the same directory.
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "evolver-fix4-project-")));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const home = path.join(tmp, "fake-home");
  const paths = resolvePaths({ homeDir: home, evolverHome: path.join(home, ".agent-evolver") });
  const config = createDefaultConfig(paths, { detectRunner: false });
  config.paseo.enabled = "off";
  config.publish.autoGitCommitTag = false;
  config.publish.autoGitPush = false;
  const root = path.join(tmp, "project");
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "AGENTS.md"), USER_AGENTS);
  const projectRoot = fs.realpathSync(root);
  const enabled = enableProject(config, paths, { dir: projectRoot, publishMode: "auto", syncClaudeProjectRules: true });
  const project = enabled.project;
  const priv = resolveProjectPrivatePaths(paths, project.id);
  const repo = resolveProjectRepoPaths(projectRoot);
  const stage = (dir: string) => stageCurrentProjectPack(project, dir);
  const publish = (version: string, changes: ProposedPrincipleChange[] = []): string => {
    const staging = path.join(tmp, "staging-" + version);
    stage(staging);
    applyProjectChangesToStaging(staging, changes, [], version);
    syncProjectArtifacts(project, priv, staging);
    return staging;
  };
  return { tmp, paths, config, project, priv, repo, projectRoot, stage, publish };
}

function principle(id: string, action: ProposedPrincipleChange["action"] = "add"): ProposedPrincipleChange {
  return {
    id, action, title: "核验订单结果", domain: "verification",
    targetMistakeClass: "verify-current-result", playbook: "verify",
    trigger: "订单状态变化时", actionText: "先核验业务结果", antiPattern: "单凭进程存活宣称成功",
    selfCheck: "是否核验独立结果？",
  };
}

test("PK-F7: project rollback reason is sanitized before it reaches .evolver/manifest.json", (t) => {
  const f = fixture(t);
  f.publish("1.0.1", [principle("PP-TEST-01")]);
  // Dispatch 246 full-suite follow-up (229-1 master order: paths before declared network): an
  // unquoted Windows path with spaces consumes following whitespace-separated diagnostics until
  // a hard boundary (comma/period do NOT stop this scanner). Keep the original adjacent input as
  // an explicit zero-leak regression: all of the raw IP is swallowed into the single <path>.
  const adjacentReason = `regression ${GLPAT} leaked by alice@example.com from C:\\Users\\bob\\secret at 10.1.2.3`;
  const adjacentSummary = sanitizePublicRollbackReason(adjacentReason);
  assert.equal(adjacentSummary, "regression <redacted> leaked by <email> from <path>");
  for (const raw of [GLPAT, "alice@example.com", "C:\\Users\\bob", "secret", "10.1.2.3", "10.1.2"]) {
    assert.ok(!adjacentSummary.includes(raw), `adjacent rollback reason leaked ${raw}: ${adjacentSummary}`);
  }
  // A semicolon is a real hard boundary for the shared path scanner, so both the path and the
  // separately following private IPv4 are independently redacted through project rollback.
  const reason = `regression ${GLPAT} leaked by alice@example.com from C:\\Users\\bob\\secret; at 10.1.2.3`;
  const result = rollbackProjectFromSnapshot(f.project, f.priv, { reason });
  assert.equal(result.restoredFromVersion, "1.0.0");
  const summary = readProjectManifest(f.repo.manifestFile).changelogSummary ?? "";
  assert.ok(summary.startsWith("Rollback to v1.0.0: "), summary);
  assert.ok(!summary.includes(GLPAT), summary);
  assert.ok(!summary.includes("alice@example.com"), summary);
  assert.ok(!summary.includes("C:\\Users\\bob"), summary);
  assert.ok(!summary.includes("10.1.2.3"), summary);
  assert.ok(summary.includes("<redacted>"), summary);
  assert.ok(summary.includes("<email>"), summary);
  assert.ok(summary.includes("<path>"), summary);
  assert.ok(summary.includes("<ip>"), summary);
  assert.equal(summary, "Rollback to v1.0.0: regression <redacted> leaked by <email> from <path>; at <ip>");
  // The staged snapshot manifest carries the same sanitized summary.
  const stagedSummary = readProjectManifest(path.join(f.priv.snapshotsDir, "v" + result.newVersion, "manifest.json")).changelogSummary;
  assert.equal(stagedSummary, summary);
});

test("PK-F9: default and explicit project rollback refuse forward targets unless forced", (t) => {
  const f = fixture(t);
  // Only v1.0.0 exists and it IS the current version: no older snapshot.
  assert.throws(() => rollbackProjectFromSnapshot(f.project, f.priv, {}), /No rollback snapshot earlier than v1\.0\.0/);
  // A newer snapshot exists: explicit --to forward is refused without force.
  const staging = path.join(f.tmp, "newer");
  f.stage(staging);
  saveProjectSnapshot(f.priv, "1.1.0", staging);
  assert.throws(() => rollbackProjectFromSnapshot(f.project, f.priv, { toVersion: "1.1.0" }), /Refusing forward rollback/);
  const forced = rollbackProjectFromSnapshot(f.project, f.priv, { toVersion: "1.1.0", force: true });
  assert.equal(forced.restoredFromVersion, "1.1.0");
  // With force and no older snapshot, the default fallback may pick a newer one.
  const f2root = path.join(f.tmp, "second");
  fs.mkdirSync(f2root, { recursive: true });
  fs.writeFileSync(path.join(f2root, "AGENTS.md"), USER_AGENTS);
  const second = enableProject(f.config, f.paths, { dir: fs.realpathSync(f2root), publishMode: "auto" }).project;
  const priv2 = resolveProjectPrivatePaths(f.paths, second.id);
  const staging2 = path.join(f.tmp, "newer2");
  stageCurrentProjectPack(second, staging2);
  saveProjectSnapshot(priv2, "1.1.0", staging2);
  // Remove the same-version baseline so ONLY a newer snapshot remains.
  fs.rmSync(path.join(priv2.snapshotsDir, "v1.0.0"), { recursive: true, force: true });
  assert.throws(() => rollbackProjectFromSnapshot(second, priv2, {}), /No rollback snapshot earlier than/);
  const fallback = rollbackProjectFromSnapshot(second, priv2, { force: true });
  assert.equal(fallback.restoredFromVersion, "1.1.0");
});

test("PK-F8: uninstall deletes only owned Claude rules, journals steps, and preserves user files", (t) => {
  const f = fixture(t);
  f.publish("1.0.1", [principle("PP-TEST-01")]);
  const rules = f.repo.claudeProjectRulesFile;
  assert.ok(fs.existsSync(rules), "managed sync must create the rules file");
  const managedContent = fs.readFileSync(rules, "utf8");
  assert.match(managedContent.split("\n")[0]!, new RegExp(`Managed by agent-evolver project evolution \\(${f.project.id} v`));

  // 1) A user-owned (unmanaged) rules file is never deleted.
  fs.writeFileSync(rules, "My own rules, not managed.\n");
  const userRemoved = uninstallProjectArtifacts(f.project);
  assert.equal(fs.readFileSync(rules, "utf8"), "My own rules, not managed.\n");
  assert.ok(!userRemoved.removedFiles.includes(rules));
  assert.equal(fs.existsSync(f.repo.manifestFile), false);
  assert.equal(fs.readFileSync(f.repo.agentsMdFile, "utf8").trimEnd(), USER_AGENTS.trimEnd());
  assert.equal(fs.existsSync(path.join(f.repo.evolverDir, "pending-uninstall-journal")), false);

  // 2) A foreign project's managed header is not ours either.
  const staging = path.join(f.tmp, "restage");
  f.stage(staging);
  syncProjectArtifacts(f.project, f.priv, staging);
  fs.writeFileSync(rules, managedContent.replace(f.project.id, "foreign-project-id"));
  const foreignRemoved = uninstallProjectArtifacts(f.project);
  assert.ok(fs.existsSync(rules));
  assert.ok(!foreignRemoved.removedFiles.includes(rules));

  // 3) The genuinely owned file is removed, and the journal is cleaned up.
  fs.writeFileSync(rules, managedContent);
  const staging2 = path.join(f.tmp, "restage2");
  f.stage(staging2);
  syncProjectArtifacts(f.project, f.priv, staging2);
  const owned = uninstallProjectArtifacts(f.project);
  assert.equal(fs.existsSync(rules), false);
  assert.ok(owned.removedFiles.includes(rules));
  assert.equal(fs.existsSync(path.join(f.repo.evolverDir, "pending-uninstall-journal")), false);

  // 4) A leftover journal blocks a blind retry.
  const staging3 = path.join(f.tmp, "restage3");
  f.stage(staging3);
  syncProjectArtifacts(f.project, f.priv, staging3);
  fs.mkdirSync(path.join(f.repo.evolverDir, "pending-uninstall-journal"), { recursive: true });
  assert.throws(() => uninstallProjectArtifacts(f.project), /Unfinished project uninstall/);
});

test("PK-F14: demoted project guidance lands inside the demoted section, not at EOF", (t) => {
  const f = fixture(t);
  const staging = path.join(f.tmp, "demote-stage");
  f.stage(staging);
  const skillDir = path.join(staging, "skills", "project-verify");
  fs.mkdirSync(skillDir, { recursive: true });
  const skillFile = path.join(skillDir, "SKILL.md");
  fs.writeFileSync(skillFile, [
    "---",
    "name: project-verify",
    "description: Fixture project playbook for verification.",
    "---",
    "",
    "# project-verify",
    "",
    "## 下沉细则（从项目核心原则迁入）",
    "",
    "### PP-OLD-01 旧条目",
    "",
    "旧指导内容",
    "",
    "## Other section",
    "",
    "keep me at the end",
    "",
  ].join("\n"));
  const manifestPath = path.join(staging, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  manifest.skills.push({ name: "project-verify", path: "skills/project-verify/SKILL.md", description: "Fixture project playbook for verification." });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  const demote: ProposedPrincipleChange = {
    ...principle("PP-TEST-02", "demote"),
    demoteToSkill: "verify",
    demotedGuidance: "新下沉指导内容",
  };
  applyProjectChangesToStaging(staging, [demote], [], "1.0.1");
  const updated = fs.readFileSync(skillFile, "utf8");
  const sectionIdx = updated.indexOf("## 下沉细则（从项目核心原则迁入）");
  const entryIdx = updated.indexOf("### PP-TEST-02");
  const otherIdx = updated.indexOf("## Other section");
  assert.ok(sectionIdx !== -1 && entryIdx !== -1 && otherIdx !== -1, updated);
  assert.ok(entryIdx > sectionIdx, "entry must sit inside the demoted section");
  assert.ok(entryIdx < otherIdx, "entry must precede the next section, not trail at EOF");
  assert.ok(updated.includes("新下沉指导内容"));
  assert.ok(updated.trimEnd().endsWith("keep me at the end"), "the trailing user section stays last");
  // Idempotent: a second demote of the same id does not duplicate the entry.
  applyProjectChangesToStaging(staging, [demote], [], "1.0.2");
  const again = fs.readFileSync(skillFile, "utf8");
  assert.equal(again.split("### PP-TEST-02").length, 2);
});

test("SY-01: headless Linux plaintext store warns prominently and reports storage private-file", (t) => {
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "evolver-fix4-cred-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const paths = resolvePaths({ homeDir: tmp, evolverHome: tmp });
  const https = "https://vcs.example.com/team/rules.git";
  const token = "fixture-only synthetic token";
  let data = "";
  let approveInput = "";
  const runtime: RuleCredentialRuntime = {
    platform: "linux",
    env: {}, // headless: no DISPLAY / WAYLAND_DISPLAY / DBUS_SESSION_BUS_ADDRESS
    helperInstalled: () => false,
    git: (args, { input }) => {
      if (args[0] === "config") return "";
      if (args[1] === "approve") { approveInput = input ?? ""; data = input ?? ""; }
      if (args[1] === "fill") {
        if (!data) throw Object.assign(new Error("git failure"), { status: 128, stderr: "terminal prompts disabled" });
        return data;
      }
      return "";
    },
  };
  let warnings = "";
  const capture = t.mock.method(process.stderr, "write", (chunk: unknown) => {
    warnings += String(chunk);
    return true;
  });
  assert.deepEqual(getRuleHttpsCredentialStatus(https, paths, runtime), { configured: false });
  const saved = saveRuleHttpsCredential(https, paths, { username: "fixture", token }, runtime);
  assert.deepEqual(saved, { configured: true, storage: "private-file", username: "fixture" });
  capture.mock.restore();
  assert.match(warnings, /安全告警|\[security\]/);
  assert.match(warnings, /明文|UNENCRYPTED/);
  assert.ok(!warnings.includes(token), "the warning must never echo the credential");
  // doctor consumes this existing export: the fallback is reported as private-file.
  assert.deepEqual(getRuleHttpsCredentialStatus(https, paths, runtime),
    { configured: true, storage: "private-file", username: "fixture" });
  const store = path.join(paths.privateDir, "git-credentials");
  assert.ok(fs.existsSync(store));
  // The mocked Git receives the token via stdin only; the private store file exists.
  assert.ok(approveInput.includes("password=" + token));
  assert.ok(approveInput.includes("username=fixture"));
});
