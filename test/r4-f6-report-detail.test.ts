import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { describeEvolutionFailure, renderEvolutionReport, type ReportRun } from "../dist/evolve/report-content.js";
import { markQuotaRunnerError } from "../dist/evolve/runner-diagnostics.js";
import { copyDirAtomic, writeFileAtomic } from "../dist/utils/fs.js";

// R4 F6 item 1: failureTechnicalDetail must traverse wrapped errors
// (Error.cause chains and AggregateError.errors) with bounded depth and node
// count, cycle protection, and the exact same structured-only extraction so
// raw messages, paths, argv, prompts, emails or keys never reach a report.

const base: ReportRun = {
  createdAt: new Date("2026-12-11T03:29:00.000Z"),
  timezone: "UTC",
  mode: "daily",
  scope: "global",
  trigger: "scheduler",
  version: "0.11.12",
  projects: [],
};

function fixture(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-evolver-r4f6-detail-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function windowsPlatform(t: TestContext): void {
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...descriptor, value: "win32" });
  t.after(() => Object.defineProperty(process, "platform", descriptor));
}

function errno(code: string, syscall: string, sensitive: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code + ": operation not permitted, " + syscall + " '" + sensitive + "'"), { code, syscall });
}

const SENSITIVE = "C:\\Users\\secret-user\\project\\.agents\\managed-targets.json";

function assertNoLeak(markdown: string): void {
  for (const leak of ["secret-user", "C:", "Users", "managed-targets", ".tmp-", "operation not permitted",
    "Atomic write", "cleanup failed", "Directory swap", "recovery failed", "spawn agy", "secret-token-value"]) {
    assert.ok(!markdown.includes(leak), "report must not contain " + leak);
  }
}

test("real writeFileAtomic cleanup-failure AggregateError still summarizes rename (EPERM) without leaking paths", (t) => {
  windowsPlatform(t);
  const dir = fixture(t);
  const target = path.join(dir, "secret-user-managed-targets.json");
  const renameError = errno("EPERM", "rename", target);
  const cleanupError = errno("EPERM", "unlink", target + ".tmp-secret-user");
  const renameMock = t.mock.method(fs, "renameSync", () => { throw renameError; });
  const rmMock = t.mock.method(fs, "rmSync", () => { throw cleanupError; });
  let caught: unknown;
  try { writeFileAtomic(target, "x"); } catch (error) { caught = error; }
  renameMock.mock.restore();
  rmMock.mock.restore();
  assert.ok(caught instanceof AggregateError, "persistent rename + failed cleanup must wrap into AggregateError");
  assert.equal(caught.errors.length, 2);
  assert.equal(caught.cause, renameError);
  const failure = describeEvolutionFailure(caught);
  assert.equal(failure.reason, "运行未能完成");
  assert.equal(failure.technicalDetail, "rename (EPERM)");
  const report = renderEvolutionReport({ ...base, failure });
  assert.match(report.markdown, /错误摘要：rename \(EPERM\)/);
  assertNoLeak(report.markdown);
});

test("real copyDirAtomic swap+restore+cleanup AggregateError keeps the primary rename summary", (t) => {
  windowsPlatform(t);
  const root = fixture(t);
  const src = path.join(root, "src");
  const dest = path.join(root, "dest");
  fs.mkdirSync(src);
  fs.mkdirSync(dest);
  fs.writeFileSync(path.join(src, "new.txt"), "new");
  fs.writeFileSync(path.join(dest, "old.txt"), "old");
  const realRename = fs.renameSync;
  const swapError = errno("EPERM", "rename", SENSITIVE);
  t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    // dest→bak succeeds; tmp→dest and the bak→dest restore both fail persistently.
    if (String(from) === dest && String(to).includes(".bak-")) return realRename(from, to);
    throw swapError;
  });
  t.mock.method(fs, "rmSync", () => { throw errno("EPERM", "unlink", SENSITIVE + ".tmp-secret-user"); });
  let caught: unknown;
  try { copyDirAtomic(src, dest); } catch (error) { caught = error; }
  t.mock.restoreAll();
  assert.ok(caught instanceof AggregateError);
  assert.equal(caught.errors.length, 3);
  const failure = describeEvolutionFailure(caught);
  assert.equal(failure.technicalDetail, "rename (EPERM)");
  const report = renderEvolutionReport({ ...base, failure });
  assert.match(report.markdown, /错误摘要：rename \(EPERM\)/);
  assertNoLeak(report.markdown);
});

test("nested cause chains are traversed within the depth bound and stop beyond it", () => {
  const inner = errno("EPERM", "rename", SENSITIVE);
  const depth2 = new Error("outer", { cause: new Error("middle", { cause: inner }) });
  assert.equal(describeEvolutionFailure(depth2).technicalDetail, "rename (EPERM)");
  assertNoLeak(renderEvolutionReport({ ...base, failure: describeEvolutionFailure(depth2) }).markdown);
  // Root is level 1; level 4 (depth 3) must not be inspected.
  const depth3 = new Error("l1", { cause: new Error("l2", { cause: new Error("l3", { cause: inner }) }) });
  assert.equal(describeEvolutionFailure(depth3).technicalDetail, undefined);
  assert.ok(!renderEvolutionReport({ ...base, failure: describeEvolutionFailure(depth3) }).markdown.includes("错误摘要"));
  // The root's own extractable value always wins over nested ones.
  const rootWins = Object.assign(new Error("root"), { code: "EBUSY", syscall: "unlink", cause: inner });
  assert.equal(describeEvolutionFailure(rootWins).technicalDetail, "unlink (EBUSY)");
});

test("AggregateError.errors fan-out is bounded and cyclic references terminate", () => {
  const inner = errno("EPERM", "rename", SENSITIVE);
  // Root + 14 plain errors + inner = 16 inspected nodes; the 16th node is reached.
  const atLimit = new AggregateError([...Array.from({ length: 14 }, (_, i) => new Error("plain " + i)), inner], "many");
  assert.equal(describeEvolutionFailure(atLimit).technicalDetail, "rename (EPERM)");
  const beyondLimit = new AggregateError([...Array.from({ length: 15 }, (_, i) => new Error("plain " + i)), inner], "many");
  assert.equal(describeEvolutionFailure(beyondLimit).technicalDetail, undefined);
  // Cycles: cause loop and an AggregateError containing itself must terminate.
  const a = new Error("a") as Error & { cause?: unknown };
  const b = new Error("b") as Error & { cause?: unknown };
  a.cause = b; b.cause = a;
  assert.equal(describeEvolutionFailure(a).technicalDetail, undefined);
  const self = new AggregateError([], "self");
  self.errors.push(self);
  assert.equal(describeEvolutionFailure(self).technicalDetail, undefined);
  const cyclicWithCode = new AggregateError([], "cycle");
  const partner = new Error("partner") as Error & { cause?: unknown };
  cyclicWithCode.errors.push(partner);
  partner.cause = cyclicWithCode;
  Object.assign(cyclicWithCode, { code: "EACCES" });
  assert.equal(describeEvolutionFailure(cyclicWithCode).technicalDetail, "系统错误 (EACCES)");
});

test("wrapped runner, HTTP, quota and argv-bearing errno errors keep the structured-only contract", () => {
  const runner = new AggregateError([new Error("codex-cli failed (exit 1)")], "runner batch");
  assert.equal(describeEvolutionFailure(runner).technicalDetail, "codex-cli failed (exit 1)");
  const http = new Error("wrap", { cause: new Error("Runner HTTP 401: expired login token=secret-token-value") });
  const httpFailure = describeEvolutionFailure(http);
  assert.equal(httpFailure.technicalDetail, "HTTP 401");
  assertNoLeak(renderEvolutionReport({ ...base, failure: httpFailure }).markdown);
  const quota = new Error("wrap", { cause: markQuotaRunnerError(new Error("Your account quota has been exhausted")) });
  // R32 wording sync: plain Chinese quota summary (structured-only contract unchanged).
  assert.equal(describeEvolutionFailure(quota).technicalDetail, "额度用尽");
  const spawn = new Error("wrap", { cause: Object.assign(new Error("spawn agy ENOENT"), { code: "ENOENT", syscall: "spawn agy" }) });
  const spawnFailure = describeEvolutionFailure(spawn);
  assert.equal(spawnFailure.technicalDetail, "系统错误 (ENOENT)");
  assertNoLeak(renderEvolutionReport({ ...base, failure: spawnFailure }).markdown);
  // Structured fields on a plain-object cause are safe to extract; raw text is not.
  const plainCause = new Error("wrap", { cause: { code: "EPERM", syscall: "rename", message: SENSITIVE } });
  assert.equal(describeEvolutionFailure(plainCause).technicalDetail, "rename (EPERM)");
  const unsafe = new Error("wrap", { cause: new Error("antigravity-cli failed (C:\\Users\\secret-user)") });
  assert.equal(describeEvolutionFailure(unsafe).technicalDetail, undefined);
  // Non-object errors behave exactly as before.
  assert.equal(describeEvolutionFailure("plain string").technicalDetail, undefined);
  assert.equal(describeEvolutionFailure(null).technicalDetail, undefined);
});
