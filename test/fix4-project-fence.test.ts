/**
 * fix4-20261216 — PK-F11 project-side parity: principle heading parsing in
 * project/manifest.ts and project/lint.ts must ignore `### ` headings inside
 * code fences, using the same authoritative splitter as the global lint.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { parseProjectCoreCards } from "../dist/pack/project/manifest.js";
import { lintProjectPack } from "../dist/pack/project/lint.js";

const REAL_CARD = [
  "### PP-ARCH-01 真实卡片",
  "- **触发**：修改契约时",
  "- **动作**：核对全部调用方",
  "- **反模式**：按名称猜测字段",
  "- **自检**：调用方是否都已核验？",
].join("\n");

const FORGED_FENCE = [
  "```markdown",
  "### PP-ARCH-01 围栏内伪造重复卡",
  "- **触发**：伪造",
  "### 非原则标题",
  "```",
].join("\n");

function charter(extra: string): string {
  return ["# 项目约定", "", "## 项目工程约定", "", REAL_CARD, "", extra, ""].join("\n");
}

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-project-fence-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("parseProjectCoreCards ignores forged headings inside code fences and keeps fenced bytes", () => {
  const { preamble, cards } = parseProjectCoreCards(charter(FORGED_FENCE));
  assert.match(preamble, /## 项目工程约定/);
  assert.equal(cards.length, 1);
  assert.equal(cards[0]!.id, "PP-ARCH-01");
  assert.equal(cards[0]!.title, "真实卡片");
  // The fenced content stays part of the real card body (bytes preserved).
  assert.ok(cards[0]!.body.includes("### PP-ARCH-01 围栏内伪造重复卡"));
  assert.ok(cards[0]!.body.includes("```"));
});

test("project lint does not inflate cards or flag headings forged inside fences", (t) => {
  const dir = fixture(t);
  fs.mkdirSync(path.join(dir, "skills"));
  fs.writeFileSync(path.join(dir, "CORE.md"), charter(FORGED_FENCE));
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({
    schemaVersion: 1, projectId: "fixture-12345678", projectName: "fixture",
    packVersion: "1.0.0", updatedAt: "2026-12-16T00:00:00.000Z",
    budget: { maxChineseChars: 1500, maxPrinciples: 10, maxBytes: 8000 },
    principles: [{
      id: "PP-ARCH-01", title: "真实卡片", domain: "architecture", status: "active",
      introducedIn: "1.0.0", lastTouchedIn: "1.0.0", targetMistakeClass: "verify-current-result", playbook: "verify",
    }],
    skills: [],
    changelogSummary: "fixture",
  }, null, 2));
  const res = lintProjectPack(dir, { layout: "staged" });
  assert.equal(res.ok, true, JSON.stringify(res.issues));
  assert.equal(res.stats.principleCount, 1);
  assert.ok(!res.issues.some((i) => i.code === "DUPLICATE_PROJECT_PRINCIPLE_ID"));
  assert.ok(!res.issues.some((i) => i.code === "INVALID_PROJECT_HEADING"));
  assert.ok(!res.issues.some((i) => i.code === "INVALID_PROJECT_PRINCIPLE_ID"));
});

test("control: the same forged heading OUTSIDE a fence is still rejected (assertion discriminates)", (t) => {
  const dir = fixture(t);
  fs.mkdirSync(path.join(dir, "skills"));
  const outsideForge = "### PP-ARCH-01 围栏外重复卡\n- **触发**：重复\n- **动作**：x\n- **反模式**：y\n- **自检**：z";
  fs.writeFileSync(path.join(dir, "CORE.md"), charter(outsideForge));
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({
    schemaVersion: 1, projectId: "fixture-12345678", projectName: "fixture",
    packVersion: "1.0.0", updatedAt: "2026-12-16T00:00:00.000Z",
    budget: { maxChineseChars: 1500, maxPrinciples: 10, maxBytes: 8000 },
    principles: [{
      id: "PP-ARCH-01", title: "真实卡片", domain: "architecture", status: "active",
      introducedIn: "1.0.0", lastTouchedIn: "1.0.0", targetMistakeClass: "verify-current-result", playbook: "verify",
    }],
    skills: [],
    changelogSummary: "fixture",
  }, null, 2));
  const res = lintProjectPack(dir, { layout: "staged" });
  assert.equal(res.ok, false);
  assert.ok(res.issues.some((i) => i.code === "DUPLICATE_PROJECT_PRINCIPLE_ID"));
});
