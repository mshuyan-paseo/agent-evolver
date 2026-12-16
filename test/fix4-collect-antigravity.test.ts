import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { collectAntigravitySessions } from "../dist/collect/adapters/antigravity.js";
import type { WatermarkStore } from "../dist/types.js";
import { ensureDir } from "../dist/utils/fs.js";

// fix4 CO-F5 / CO-F13 / CO-F23: USER_EXPLICIT human steps and deterministic
// parent/child links from conversation_summaries.db (read-only, schema-probed).
// All fixtures synthesized under os.tmpdir(); no real agy data is touched.

const emptyWatermarks = (): WatermarkStore => ({ schemaVersion: 1, entries: {} });

function writeTranscript(brainDir: string, convId: string, rows: unknown[]): void {
  const logs = path.join(brainDir, convId, ".system_generated", "logs");
  ensureDir(logs);
  fs.writeFileSync(path.join(logs, "transcript.jsonl"), rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
}

async function makeSummariesDb(file: string, withParentColumns: boolean): Promise<void> {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(file);
  try {
    if (withParentColumns) {
      db.exec(`CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        parent_conversation_id TEXT,
        nesting_depth INTEGER,
        step_count INTEGER
      )`);
    } else {
      db.exec(`CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        step_count INTEGER
      )`);
    }
  } finally {
    db.close();
  }
}

test("USER_EXPLICIT steps are collected as human turns alongside USER_INPUT (CO-F5)", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-agy-"));
  try {
    const brainDir = path.join(tmp, "brain");
    writeTranscript(brainDir, "conv-explicit", [
      { step_index: 0, type: "USER_INPUT", created_at: "2026-12-16T04:00:00Z", content: "开始任务" },
      { step_index: 1, type: "PLANNER_RESPONSE", created_at: "2026-12-16T04:01:00Z", content: "好的" },
      { step_index: 2, type: "USER_EXPLICIT", created_at: "2026-12-16T04:02:00Z", content: "不对，改用另一种方案" },
      { step_index: 3, type: "PLANNER_RESPONSE", created_at: "2026-12-16T04:03:00Z", content: "已调整" },
    ]);
    const [session] = collectAntigravitySessions(brainDir, emptyWatermarks());
    assert.ok(session);
    const userTurns = session!.turns.filter((t) => t.role === "user");
    assert.equal(userTurns.length, 2);
    assert.ok(userTurns.some((t) => t.text === "不对，改用另一种方案"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("parent_conversation_id links child sessions to parents when the column exists (CO-F13)", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-agy-"));
  try {
    const brainDir = path.join(tmp, "brain");
    const parentId = "aaaaaaaa-1111-4111-8111-111111111111";
    const childId = "bbbbbbbb-2222-4222-8222-222222222222";
    writeTranscript(brainDir, parentId, [
      { step_index: 0, type: "USER_INPUT", created_at: "2026-12-16T05:00:00Z", content: "父会话目标" },
      { step_index: 1, type: "PLANNER_RESPONSE", created_at: "2026-12-16T05:01:00Z", content: "父回复" },
    ]);
    writeTranscript(brainDir, childId, [
      { step_index: 0, type: "USER_INPUT", created_at: "2026-12-16T05:02:00Z", content: "子会话任务" },
      { step_index: 1, type: "PLANNER_RESPONSE", created_at: "2026-12-16T05:03:00Z", content: "子回复" },
    ]);
    const dbFile = path.join(tmp, "conversation_summaries.db");
    await makeSummariesDb(dbFile, true);
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(dbFile);
    db.prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?)").run(parentId, null, 0, 2);
    db.prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?)").run(childId, parentId, 1, 2);
    db.close();

    const sessions = collectAntigravitySessions(brainDir, emptyWatermarks());
    assert.equal(sessions.length, 2);
    const child = sessions.find((s) => s.sessionId === childId)!;
    const parent = sessions.find((s) => s.sessionId === parentId)!;
    assert.ok(child.referencedSessionIds.includes(parentId));
    assert.equal(parent.referencedSessionIds.includes(childId), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("legacy summaries schema without parent columns stays compatible (CO-F13)", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-agy-"));
  try {
    const brainDir = path.join(tmp, "brain");
    writeTranscript(brainDir, "conv-legacy", [
      { step_index: 0, type: "USER_INPUT", created_at: "2026-12-16T06:00:00Z", content: "旧库会话" },
      { step_index: 1, type: "PLANNER_RESPONSE", created_at: "2026-12-16T06:01:00Z", content: "回复" },
    ]);
    await makeSummariesDb(path.join(tmp, "conversation_summaries.db"), false);
    const sessions = collectAntigravitySessions(brainDir, emptyWatermarks());
    assert.equal(sessions.length, 1);
    assert.deepEqual(sessions[0]!.referencedSessionIds, []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
