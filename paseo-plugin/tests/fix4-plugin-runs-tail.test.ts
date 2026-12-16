/**
 * Fix-4 PL-F7 regression: countRecentRuns must only read a bounded tail window
 * of runs.jsonl (the status hot path polls every 3s during upgrades) while
 * keeping the per-line validation semantics: malformed lines are skipped, a
 * missing trailing newline still counts, and a window starting mid-line drops
 * that partial first line. Files within the window keep the exact full count.
 * All fixtures are synthesized in os.tmpdir().
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { getEvolverStatus } from "../server/status.ts";

const WINDOW = 1024 * 1024;

async function makeHome(t: TestContext) {
  const home = await mkdtemp(path.join(os.tmpdir(), "evolver-fix4-runs-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(path.join(home, "private", "logs"), { recursive: true });
  const runsFile = path.join(home, "private", "logs", "runs.jsonl");
  // A missing explicit CLI keeps the status read local-only (no PATH probing).
  const opts = { evolverHome: home, cliPath: path.join(home, "missing-cli.js") };
  const count = async () => (await getEvolverStatus(opts)).recentRunCount;
  return { home, runsFile, count };
}

/** A valid run entry line of exactly `bytes` characters including the newline. */
function sizedLine(bytes: number): string {
  const base = {
    id: "abcdef", startedAt: "2026-12-12T03:00:00Z", finishedAt: "2026-12-12T03:01:00Z",
    durationMs: 60000, command: "sync", trigger: "paseo", status: "ok", summary: "",
  };
  const pad = bytes - 1 - JSON.stringify(base).length;
  assert.ok(pad >= 0, "line size too small");
  return JSON.stringify({ ...base, summary: "x".repeat(pad) }) + "\n";
}

test("PL-F7: small files keep the exact count (malformed skipped, no trailing newline counted)", async (t) => {
  const f = await makeHome(t);
  const line = sizedLine(200);
  await writeFile(f.runsFile, line + line + "{corrupt\n" + line.trimEnd());
  assert.equal(await f.count(), 3);
  await writeFile(f.runsFile, "");
  assert.equal(await f.count(), 0);
});

test("PL-F7: missing runs.jsonl degrades to zero", async (t) => {
  const f = await makeHome(t);
  assert.equal(await f.count(), 0);
});

test("PL-F7: a large file is counted from the tail window only (aligned boundary)", async (t) => {
  const f = await makeHome(t);
  const line = sizedLine(1024);
  const total = 2000; // 2,048,000 bytes > 1 MiB window
  await writeFile(f.runsFile, line.repeat(total));
  // start = 2,048,000 - 1,048,576 = 999,424 = 976 * 1024: the window begins on a
  // line boundary and holds exactly 1024 complete lines.
  assert.equal(WINDOW % 1024, 0);
  assert.equal(await f.count(), WINDOW / 1024);
});

test("PL-F7: a mid-line window start drops the partial line and keeps the unterminated tail", async (t) => {
  const f = await makeHome(t);
  const line = sizedLine(1024);
  const tail = sizedLine(701).trimEnd(); // 700-byte valid final line WITHOUT newline
  await writeFile(f.runsFile, line.repeat(2000) + tail);
  // size = 2,048,700; start = 1,000,124 sits 700 bytes into line 976. The first
  // partial line (324 bytes) is dropped; the window then holds lines 977..1999
  // (1023 complete) plus the 700-byte unterminated final line => 1024.
  assert.equal(await f.count(), 1024);
});
