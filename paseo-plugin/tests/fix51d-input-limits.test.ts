/**
 * fix-51d G4-06 — unified free-text input upper bounds (single source in
 * shared/contracts.ts FREE_TEXT_LIMITS, reused by the agent tools). Oversized
 * summary/context/reason/etc. must be rejected at the zod schema boundary BEFORE
 * any CLI subprocess is spawned; valid-length requests still pass.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  FREE_TEXT_LIMITS,
  evolverCoreInstallRpc,
  evolverEvolveInputSchema,
  evolverProjectRpc,
  evolverRecordMistakeInputSchema,
  evolverReviewApplyRpc,
  evolverRollbackRpc,
} from "../shared/contracts.ts";

const over = (n: number) => "x".repeat(n + 1);
const at = (n: number) => "x".repeat(n);

test("G4-06 record-mistake: summary 1..2000, context<=8000, source/principle<=128, sessionId<=256, projectDir<=4096", () => {
  assert.equal(evolverRecordMistakeInputSchema.safeParse({ summary: at(FREE_TEXT_LIMITS.summary) }).success, true);
  assert.equal(evolverRecordMistakeInputSchema.safeParse({ summary: over(FREE_TEXT_LIMITS.summary) }).success, false);
  assert.equal(evolverRecordMistakeInputSchema.safeParse({ summary: "" }).success, false, "summary still required");
  assert.equal(evolverRecordMistakeInputSchema.safeParse({ summary: "ok", context: at(FREE_TEXT_LIMITS.context) }).success, true);
  assert.equal(evolverRecordMistakeInputSchema.safeParse({ summary: "ok", context: over(FREE_TEXT_LIMITS.context) }).success, false);
  assert.equal(evolverRecordMistakeInputSchema.safeParse({ summary: "ok", source: over(FREE_TEXT_LIMITS.label) }).success, false);
  assert.equal(evolverRecordMistakeInputSchema.safeParse({ summary: "ok", principle: over(FREE_TEXT_LIMITS.label) }).success, false);
  assert.equal(evolverRecordMistakeInputSchema.safeParse({ summary: "ok", sessionId: over(FREE_TEXT_LIMITS.identifier) }).success, false);
  assert.equal(evolverRecordMistakeInputSchema.safeParse({ summary: "ok", projectDir: over(FREE_TEXT_LIMITS.path) }).success, false);
  assert.equal(evolverRecordMistakeInputSchema.safeParse({ summary: "ok", projectDir: at(FREE_TEXT_LIMITS.path) }).success, true);
});

test("G4-06 rollback: reason<=2000, revertTag/toTag/expectedHead/projectId<=256", () => {
  const revert = { operation: "revert", revertTag: "v1.0.0", reason: at(FREE_TEXT_LIMITS.reason) };
  assert.equal(evolverRollbackRpc.input.safeParse(revert).success, true);
  assert.equal(evolverRollbackRpc.input.safeParse({ ...revert, reason: over(FREE_TEXT_LIMITS.reason) }).success, false);
  assert.equal(evolverRollbackRpc.input.safeParse({ ...revert, revertTag: over(FREE_TEXT_LIMITS.identifier) }).success, false);
  assert.equal(evolverRollbackRpc.input.safeParse({ ...revert, projectId: over(FREE_TEXT_LIMITS.identifier) }).success, false);
  const restore = { operation: "restore", toTag: "v1.0.0", reason: "r", confirmation: "a".repeat(64) };
  assert.equal(evolverRollbackRpc.input.safeParse({ ...restore, toTag: over(FREE_TEXT_LIMITS.identifier) }).success, false);
  assert.equal(evolverRollbackRpc.input.safeParse({ ...restore, expectedHead: over(FREE_TEXT_LIMITS.identifier) }).success, false);
});

test("G4-06 project: name<=256, reason<=2000, dir/dirOrId/reviewPath<=4096, toVersion<=256", () => {
  assert.equal(evolverProjectRpc.input.safeParse({ action: "enable", dir: at(FREE_TEXT_LIMITS.path), name: at(FREE_TEXT_LIMITS.identifier) }).success, true);
  assert.equal(evolverProjectRpc.input.safeParse({ action: "enable", name: over(FREE_TEXT_LIMITS.identifier) }).success, false);
  assert.equal(evolverProjectRpc.input.safeParse({ action: "rollback", dirOrId: "p", reason: over(FREE_TEXT_LIMITS.reason) }).success, false);
  assert.equal(evolverProjectRpc.input.safeParse({ action: "status", dir: over(FREE_TEXT_LIMITS.path) }).success, false);
  assert.equal(evolverProjectRpc.input.safeParse({ action: "status", dirOrId: over(FREE_TEXT_LIMITS.path) }).success, false);
  assert.equal(evolverProjectRpc.input.safeParse({ action: "apply", dirOrId: "p", reviewPath: over(FREE_TEXT_LIMITS.path) }).success, false);
  assert.equal(evolverProjectRpc.input.safeParse({ action: "rollback", dirOrId: "p", toVersion: over(FREE_TEXT_LIMITS.identifier) }).success, false);
});

test("G4-06 review-apply / core-install / evolve: reviewPath/source/packUrl/projectDir<=4096", () => {
  assert.equal(evolverReviewApplyRpc.input.safeParse({ reviewPath: at(FREE_TEXT_LIMITS.path) }).success, true);
  assert.equal(evolverReviewApplyRpc.input.safeParse({ reviewPath: over(FREE_TEXT_LIMITS.path) }).success, false);
  assert.equal(evolverCoreInstallRpc.input.safeParse({ source: over(FREE_TEXT_LIMITS.path) }).success, false);
  assert.equal(evolverCoreInstallRpc.input.safeParse({ packUrl: over(FREE_TEXT_LIMITS.path) }).success, false);
  assert.equal(evolverCoreInstallRpc.input.safeParse({ source: at(FREE_TEXT_LIMITS.path) }).success, true);
  assert.equal(evolverEvolveInputSchema.safeParse({ mode: "daily", scope: "global", projectDir: over(FREE_TEXT_LIMITS.path) }).success, false);
  assert.equal(evolverEvolveInputSchema.safeParse({ mode: "daily", scope: "global", projectDir: at(FREE_TEXT_LIMITS.path) }).success, true);
});

test("G4-06 limits are a single authoritative source shared with the agent tools", async () => {
  const { createEvolverTools } = await import("../server/agent-tools.ts");
  const tools = createEvolverTools({});
  const record = tools.find((tool) => tool.name === "evolver_record_mistake")!;
  const lookup = tools.find((tool) => tool.name === "evolver_methodology_lookup")!;
  // The tool input schemas enforce the SAME bounds as the RPC contracts.
  assert.equal(record.input.safeParse({ summary: over(FREE_TEXT_LIMITS.summary) }).success, false);
  assert.equal(record.input.safeParse({ summary: at(FREE_TEXT_LIMITS.summary) }).success, true);
  assert.equal(record.input.safeParse({ summary: "ok", context: over(FREE_TEXT_LIMITS.context) }).success, false);
  assert.equal(lookup.input.safeParse({ query: over(FREE_TEXT_LIMITS.query) }).success, false);
  assert.equal(lookup.input.safeParse({ query: at(FREE_TEXT_LIMITS.query) }).success, true);
  assert.equal(lookup.input.safeParse({ query: "ok", projectDir: over(FREE_TEXT_LIMITS.path) }).success, false);
});
