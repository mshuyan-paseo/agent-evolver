/**
 * fix4-20261216 PK-F6 / PK-F11 / PK-F13 — zero-leak symlink bypass, fenced
 * fake principle headings, and duplicate manifest skill names.
 * Packs are synthesized under os.tmpdir(); secrets are synthetic fixtures.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { lintPack } from "../dist/pack/lint.js";
import { parseCoreSections, patchCoreCards } from "../dist/pack/manifest.js";

const SK = "sk-" + "fixturekey123456789abcdef";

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
    changelogSummary: "v1.0.0: lint-hardening fixture pack.",
  };
  fs.writeFileSync(path.join(dest, "CORE.md"), core, "utf8");
  fs.writeFileSync(path.join(dest, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  fs.writeFileSync(path.join(dest, "CHANGELOG.md"), "# Changelog\n\n## [1.0.0] - 2026-12-01\n\n### Added\n- Fixture.\n", "utf8");
  fs.writeFileSync(path.join(dest, "skills", "methodology-verification", "SKILL.md"),
    "---\nname: methodology-verification\ndescription: Use when running verification gates and preparing honest completion reports.\n---\n\n# methodology-verification\n\nFixture body.\n", "utf8");
}

function fixture(t: TestContext): { root: string; pack: string } {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "evolver-fix4-lint-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const pack = path.join(root, "pack");
  buildMinimalPack(pack);
  return { root, pack };
}

function link(t: TestContext, target: string, linkPath: string, kind: "file" | "dir"): boolean {
  try {
    fs.symlinkSync(target, linkPath, kind);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EPERM") {
      t.skip("creating symlinks requires privilege on this host");
      return false;
    }
    throw error;
  }
}

test("PK-F6: a non-critical symlink pointing outside the pack cannot bypass the zero-leak scan", (t) => {
  const { root, pack } = fixture(t);
  assert.equal(lintPack(pack).ok, true);
  const outside = path.join(root, "outside-secret.md");
  fs.writeFileSync(outside, "external credential " + SK + "\n");
  fs.mkdirSync(path.join(pack, "notes"), { recursive: true });
  if (!link(t, outside, path.join(pack, "notes", "leak.md"), "file")) return;
  const res = lintPack(pack);
  assert.equal(res.ok, false);
  assert.ok(res.issues.some((i) => i.code === "LEAK_SYMLINK_ESCAPE"), JSON.stringify(res.issues));
});

test("PK-F6: an in-pack symlink is read through so secrets cannot hide in skipped directories", (t) => {
  const { pack } = fixture(t);
  // node_modules is skipped by the recursive walk; a link into it must still be scanned.
  fs.mkdirSync(path.join(pack, "node_modules"), { recursive: true });
  fs.writeFileSync(path.join(pack, "node_modules", "hidden.md"), "hidden credential " + SK + "\n");
  if (!link(t, path.join(pack, "node_modules", "hidden.md"), path.join(pack, "alias.md"), "file")) return;
  const res = lintPack(pack);
  assert.equal(res.ok, false);
  assert.ok(res.issues.some((i) => i.code === "LEAK_API_KEY"), JSON.stringify(res.issues));
});

test("PK-F11: a fenced fake ### P- heading neither inflates the count nor becomes a card", (t) => {
  const { pack } = fixture(t);
  const corePath = path.join(pack, "CORE.md");
  const before = lintPack(pack);
  assert.equal(before.ok, true);
  const baseCount = before.stats.principleCount;
  fs.appendFileSync(corePath, "\n```text\n### P-FAKE-99 伪造原则标题\n- **触发**：伪造\n```\n", "utf8");
  const res = lintPack(pack);
  assert.equal(res.ok, true, JSON.stringify(res.issues));
  assert.equal(res.stats.principleCount, baseCount);
  assert.ok(!res.issues.some((i) => i.message.includes("P-FAKE-99")), JSON.stringify(res.issues));

  const original = [
    "# Charter",
    "",
    "### P-TEST-01 真实标题",
    "- **触发**：旧触发",
    "- **动作**：旧动作",
    "- **反模式**：旧反模式",
    "- **自检**：旧自检",
    "",
    "```text",
    "### P-TEST-01 伪造标题",
    "- **触发**：伪造",
    "```",
    "",
  ].join("\n");
  const { cards } = parseCoreSections(original);
  assert.equal(cards.length, 1);
  assert.equal(cards[0]!.title, "真实标题");
  const patched = patchCoreCards(original, [{
    id: "P-TEST-01", title: "真实标题",
    body: "- **触发**：新触发\n- **动作**：旧动作\n- **反模式**：旧反模式\n- **自检**：旧自检",
  }]);
  assert.ok(patched.includes("- **触发**：新触发"));
  assert.ok(patched.includes("### P-TEST-01 伪造标题\n- **触发**：伪造"), "the fenced fake card must stay byte-identical");
  assert.ok(!patched.includes("### P-TEST-01 真实标题\n- **触发**：伪造"));
});

test("PK-F13: global lint rejects duplicate manifest.skills names like the project gate", (t) => {
  const { pack } = fixture(t);
  const manifestPath = path.join(pack, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  manifest.skills.push({ ...manifest.skills[0] });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  const res = lintPack(pack);
  assert.equal(res.ok, false);
  const dup = res.issues.find((i) => i.code === "DUPLICATE_SKILL_NAME");
  assert.ok(dup, JSON.stringify(res.issues));
  assert.ok(dup!.message.includes("methodology-verification"));
});
