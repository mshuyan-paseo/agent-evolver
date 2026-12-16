/**
 * deep-audit-20261216 EN-E6 / EN-E7 — account-marks invalid-entry quarantine
 * with structured warning (root side; the plugin twin only mirrors the file
 * name) and cleanupStaleHomes liveness guards. Synthetic fixtures under
 * os.tmpdir() only; all emails are @example.com; no real credentials.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { resolvePaths } from "../dist/paths.js";
import {
  readAccountMarks, accountMarksPath, accountMarksQuarantinePath, addEligibilityMark,
  type AccountMark,
} from "../dist/evolve/account-marks.js";
import { createIsolatedHome, cleanupStaleHomes } from "../dist/evolve/account-isolation.js";
import { runnerWorkRoot } from "../dist/evolve/runner-invoke.js";

const uuid = () => crypto.randomUUID();

function tmpPaths(t: TestContext) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "fix4-marks-quarantine-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const home = path.join(base, "home");
  fs.mkdirSync(home, { recursive: true });
  const paths = resolvePaths({ homeDir: home, evolverHome: path.join(base, "data") });
  fs.mkdirSync(paths.privateDir, { recursive: true });
  return { base, home, paths };
}

const validMark = (over: Partial<AccountMark> = {}): AccountMark => ({
  accountId: uuid(), email: "valid@example.com", reason: "eligibility",
  detail: "Eligibility check failed", markedAt: "2026-12-16T00:00:00.000Z", runId: "2026-12-16",
  ...over,
});

interface QuarantineFile { entries: Array<{ kind: "mark" | "lease"; value: unknown; quarantinedAt: string }>; }
const readQuarantine = (paths: ReturnType<typeof resolvePaths>): QuarantineFile =>
  JSON.parse(fs.readFileSync(accountMarksQuarantinePath(paths), "utf8")) as QuarantineFile;

// ---- EN-E6: quarantine + warning, never silent, never touching main bytes ----

test("EN-E6 invalid marks/leases are quarantined with a counts-only warning; valid entries and main bytes untouched", (t) => {
  const { paths } = tmpPaths(t);
  const errors: string[] = [];
  t.mock.method(console, "error", (message: string) => { errors.push(message); });
  const good = validMark();
  const badEmailMark = { ...validMark({ email: "pii-probe@example.com" }), reason: "auth" };
  const missingFieldMark = { accountId: uuid(), email: "missing@example.com", reason: "eligibility" };
  const badLease = { accountId: uuid(), pid: 1.5, startedAt: "2026-12-16T00:00:00.000Z" };
  const goodLease = { accountId: good.accountId, pid: process.pid, startedAt: new Date().toISOString() };
  const content = JSON.stringify({ marks: [good, badEmailMark, missingFieldMark, null], leases: [goodLease, badLease] });
  fs.writeFileSync(accountMarksPath(paths), content);

  const result = readAccountMarks(paths);
  assert.deepEqual(result.marks, [good], "only valid marks are returned");
  assert.deepEqual(result.leases, [goodLease], "only valid leases are returned");
  assert.equal(fs.readFileSync(accountMarksPath(paths), "utf8"), content, "a read must never modify the main marks file");

  const quarantine = readQuarantine(paths);
  assert.equal(quarantine.entries.length, 4, "3 invalid marks + 1 invalid lease");
  assert.deepEqual(quarantine.entries.filter((e) => e.kind === "mark").map((e) => e.value),
    [badEmailMark, missingFieldMark, null]);
  assert.deepEqual(quarantine.entries.filter((e) => e.kind === "lease").map((e) => e.value), [badLease]);
  for (const entry of quarantine.entries) assert.ok(typeof entry.quarantinedAt === "string" && entry.quarantinedAt);

  assert.ok(errors.length >= 1, "a structured warning must be emitted");
  const warning = errors.join("\n");
  assert.match(warning, /非法条目/);
  assert.match(warning, /agy-account-marks\.quarantine\.json/);
  assert.match(warning, /mark 3 条/);
  assert.match(warning, /lease 1 条/);
  // PII guard: the warning reports counts/category only, never entry content.
  assert.ok(!warning.includes("pii-probe@example.com"), "warning must not echo emails");
  assert.ok(!warning.includes("Eligibility check failed"), "warning must not echo entry details");
  assert.ok(!warning.includes(paths.privateDir), "warning must not echo the private path");
});

test("EN-E6 repeated reads dedup by content (including key reordering); no duplicate quarantine growth", (t) => {
  const { paths } = tmpPaths(t);
  t.mock.method(console, "error", () => {});
  const bad = { ...validMark(), reason: "auth" };
  fs.writeFileSync(accountMarksPath(paths), JSON.stringify({ marks: [bad], leases: [] }));
  readAccountMarks(paths);
  const first = readQuarantine(paths);
  assert.equal(first.entries.length, 1);
  readAccountMarks(paths);
  readAccountMarks(paths);
  assert.equal(readQuarantine(paths).entries.length, 1, "repeated reads must not re-append");
  // Same content, reordered keys → still deduplicated (canonical content key).
  const reordered = Object.fromEntries(Object.entries(bad).reverse());
  fs.writeFileSync(accountMarksPath(paths), JSON.stringify({ marks: [reordered], leases: [] }));
  readAccountMarks(paths);
  assert.equal(readQuarantine(paths).entries.length, 1, "key reordering must not create a duplicate");
  // A genuinely new invalid entry is appended once.
  const another = { ...validMark({ accountId: uuid() }), reason: "quota" };
  fs.writeFileSync(accountMarksPath(paths), JSON.stringify({ marks: [bad, another], leases: [] }));
  readAccountMarks(paths);
  assert.equal(readQuarantine(paths).entries.length, 2);
});

test("EN-E6 quarantine write failure is best-effort: main flow unaffected, warning still emitted", (t) => {
  const { paths } = tmpPaths(t);
  const errors: string[] = [];
  t.mock.method(console, "error", (message: string) => { errors.push(message); });
  const good = validMark();
  const bad = { ...validMark({ accountId: uuid() }), reason: "auth" };
  fs.writeFileSync(accountMarksPath(paths), JSON.stringify({ marks: [good, bad], leases: [] }));
  // A directory at the quarantine path makes the atomic write fail portably.
  fs.mkdirSync(accountMarksQuarantinePath(paths));
  const result = readAccountMarks(paths);
  assert.deepEqual(result.marks, [good], "quarantine failure must not break the read");
  assert.match(errors.join("\n"), /隔离写入失败/);
  assert.match(errors.join("\n"), /不影响主流程/);
  // The locked write path also survives the quarantine failure.
  const added = addEligibilityMark(paths, validMark({ accountId: uuid(), email: "new@example.com" }));
  assert.equal(added.marks.length, 2, "good + newly added (invalid entry filtered, not lost silently)");
  fs.rmSync(accountMarksQuarantinePath(paths), { recursive: true, force: true });
});

test("EN-E6 corrupt/invalid-structure files still fail closed and never create a quarantine", (t) => {
  const { paths } = tmpPaths(t);
  for (const bad of ["{bad json", "[]", "null", '{"marks": "x", "leases": []}']) {
    fs.writeFileSync(accountMarksPath(paths), bad);
    assert.throws(() => readAccountMarks(paths), /fail-closed/);
    assert.equal(fs.readFileSync(accountMarksPath(paths), "utf8"), bad);
    assert.equal(fs.existsSync(accountMarksQuarantinePath(paths)), false);
  }
});

test("EN-E6 a valid-only file creates no quarantine and emits no warning", (t) => {
  const { paths } = tmpPaths(t);
  const errors: string[] = [];
  t.mock.method(console, "error", (message: string) => { errors.push(message); });
  fs.writeFileSync(accountMarksPath(paths), JSON.stringify({ marks: [validMark()], leases: [] }));
  readAccountMarks(paths);
  assert.equal(fs.existsSync(accountMarksQuarantinePath(paths)), false);
  assert.equal(errors.length, 0);
});

// ---- EN-E7: cleanupStaleHomes liveness guards ----

const HOUR = 60 * 60 * 1000;

function ageDir(dir: string, hours: number): void {
  const when = new Date(Date.now() - hours * HOUR);
  fs.utimesSync(dir, when, when);
}

function makeDir(root: string, name: string, owner?: { pid: number } | "corrupt"): string {
  const full = path.join(root, name);
  fs.mkdirSync(full, { recursive: true });
  if (owner === "corrupt") fs.writeFileSync(path.join(full, ".evolver-owner.json"), "{not json");
  else if (owner) fs.writeFileSync(path.join(full, ".evolver-owner.json"), JSON.stringify(owner));
  return full;
}

function deadPid(): number {
  const child = spawnSync(process.execPath, ["-e", ""], { windowsHide: true });
  assert.equal(child.status, 0);
  return child.pid!;
}

test("EN-E7 createIsolatedHome records an owner marker with the live pid", (t) => {
  const { paths } = tmpPaths(t);
  const credential = { id: uuid(), email: "iso@example.com", agyTokenFile: { token: { access_token: "FAKE" }, id_token_email: "iso@example.com" } };
  const isolated = createIsolatedHome(paths, credential, { ...process.env }, process.platform);
  try {
    const marker = JSON.parse(fs.readFileSync(path.join(isolated.home, ".evolver-owner.json"), "utf8")) as { pid: number };
    assert.equal(marker.pid, process.pid);
  } finally { isolated.cleanup(); }
  assert.equal(fs.existsSync(isolated.home), false);
});

test("EN-E7 stale homes with a LIVE owner pid survive; dead owners are swept; unknown markers fail safe", (t) => {
  const { paths } = tmpPaths(t);
  const root = runnerWorkRoot(paths);
  fs.mkdirSync(root, { recursive: true });
  const live = makeDir(root, "home-live", { pid: process.pid });
  const dead = makeDir(root, "home-dead", { pid: deadPid() });
  const unknown = makeDir(root, "home-unknown", "corrupt");
  const fresh = makeDir(root, "home-fresh", { pid: process.pid });
  for (const dir of [live, dead, unknown]) ageDir(dir, 25);
  const removed = cleanupStaleHomes(paths);
  assert.deepEqual(removed, [dead], "only the provably-dead stale home is removed");
  assert.ok(fs.existsSync(live), "a suspended-but-live run (>24h) must NOT be deleted");
  assert.ok(fs.existsSync(unknown), "an unreadable owner marker fails safe");
  assert.ok(fs.existsSync(fresh), "fresh homes are never touched");
});

test("EN-E7 legacy dirs without a marker are kept while any lease pid is alive, swept otherwise", (t) => {
  const { paths } = tmpPaths(t);
  const root = runnerWorkRoot(paths);
  fs.mkdirSync(root, { recursive: true });
  const legacy = makeDir(root, "run-legacy");
  ageDir(legacy, 25);
  // A live lease (this process) protects unattributable legacy dirs.
  fs.writeFileSync(accountMarksPath(paths), JSON.stringify({
    marks: [], leases: [{ accountId: uuid(), pid: process.pid, startedAt: new Date().toISOString() }],
  }));
  assert.deepEqual(cleanupStaleHomes(paths), [], "live lease pid → conservative skip");
  assert.ok(fs.existsSync(legacy));
  // An expired-but-live pid still protects (suspended run): TTL must not defeat liveness.
  fs.writeFileSync(accountMarksPath(paths), JSON.stringify({
    marks: [], leases: [{ accountId: uuid(), pid: process.pid, startedAt: new Date(Date.now() - 3 * HOUR).toISOString() }],
  }));
  assert.deepEqual(cleanupStaleHomes(paths), [], "live pid beyond the 2h lease TTL still protects");
  // Dead lease pid → sweep proceeds.
  fs.writeFileSync(accountMarksPath(paths), JSON.stringify({
    marks: [], leases: [{ accountId: uuid(), pid: deadPid(), startedAt: new Date().toISOString() }],
  }));
  assert.deepEqual(cleanupStaleHomes(paths), [legacy]);
  assert.equal(fs.existsSync(legacy), false);
});

test("EN-E7 a corrupt marks file makes cleanup fail safe (sweep nothing)", (t) => {
  const { paths } = tmpPaths(t);
  const root = runnerWorkRoot(paths);
  fs.mkdirSync(root, { recursive: true });
  const stale = makeDir(root, "run-stale");
  ageDir(stale, 25);
  fs.writeFileSync(accountMarksPath(paths), "{corrupt");
  assert.deepEqual(cleanupStaleHomes(paths), [], "unknown lease state must never trigger deletion");
  assert.ok(fs.existsSync(stale));
});
