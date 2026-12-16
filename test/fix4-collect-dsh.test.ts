import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { collectDshSessions, dshUserOriginFromSource } from "../dist/collect/adapters/dsh.js";
import { detectFrictionSignals } from "../dist/collect/detectors.js";
import type { WatermarkStore } from "../dist/types.js";
import { ensureDir } from "../dist/utils/fs.js";

// fix4 CO-F6 / F7 / F9 / F10 / F11 / F12 / F17 / F23: DSH rc.3 authoritative
// origin attribution, surface replacement, token usage, canonical generation
// selection and compression:"none". All fixtures synthesized under os.tmpdir().

const emptyWatermarks = (): WatermarkStore => ({ schemaVersion: 1, entries: {} });
const BASE = Date.parse("2026-12-16T03:00:00Z");

function compress(text: string): Buffer {
  return Buffer.concat(text.split("\n").filter(Boolean).map((line) => zlib.zstdCompressSync(Buffer.from(line + "\n"))));
}

function writeSession(dir: string, name: string, rows: unknown[], compressed = true): string {
  ensureDir(dir);
  const file = path.join(dir, name);
  const text = rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
  fs.writeFileSync(file, compressed ? compress(text) : text);
  return file;
}

const header = (id: string, extra: Record<string, unknown> = {}) => ({
  type: "session", id, createdAt: BASE, cwd: "/repo/demo", version: 4, ...extra,
});
const userMsg = (seq: number, text: string, kind?: string, extra: Record<string, unknown> = {}) => ({
  type: "user/message", seq, time: BASE + seq * 1000,
  data: { role: "user", content: [{ type: "text", text }], ...(kind ? { source: { kind } } : {}) },
  surfaceOp: "append", ...extra,
});
const assistantMsg = (seq: number, text: string, usage?: Record<string, unknown>) => ({
  type: "assistant/message", seq, time: BASE + seq * 1000,
  data: {
    turn: 1, step: 1,
    message: { role: "assistant", content: [{ type: "text", text }] },
    ...(usage ? { usage } : {}),
  },
  surfaceOp: "append",
});

test("source.kind deterministically maps origins; unknown kinds fall back to heuristics", () => {
  assert.equal(dshUserOriginFromSource({ kind: "user" }), "human");
  assert.equal(dshUserOriginFromSource({ kind: "skill-invocation" }), "skill");
  for (const kind of ["subagent-settled", "agent-message", "team-message"]) {
    assert.equal(dshUserOriginFromSource({ kind }), "subagent", kind);
  }
  for (const kind of ["runtime-context", "schedule", "hooks-codex", "hooks-claude-code", "compact-checkpoint", "goal"]) {
    assert.equal(dshUserOriginFromSource({ kind }), "system", kind);
  }
  assert.equal(dshUserOriginFromSource({ kind: "totally-unknown-producer" }), undefined);
  assert.equal(dshUserOriginFromSource(undefined), undefined);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-dsh-"));
  try {
    const dir = path.join(tmp, "proj", "sess-origin");
    writeSession(dir, "session.v4.jsonl.zstd", [
      header("dsh-origin"),
      userMsg(1, "真实人类指令：修复登录", "user"),
      userMsg(2, "<subagent_notification>不对，重做</subagent_notification>", "subagent-settled"),
      userMsg(3, "不对，这是合成注入不是人类纠正", "runtime-context"),
      userMsg(4, "Base directory for this skill: methodology-fix", "skill-invocation"),
      assistantMsg(5, "收到"),
    ]);
    const [session] = collectDshSessions(tmp, emptyWatermarks());
    assert.ok(session);
    const byText = (fragment: string) => session!.turns.find((t) => t.text.includes(fragment))!;
    assert.equal(byText("真实人类指令").origin, "human");
    assert.equal(byText("subagent_notification").origin, "subagent");
    assert.equal(byText("合成注入").origin, "system");
    assert.equal(byText("Base directory").origin, "skill");
    // Synthetic injections must not produce USER_CORRECTION signals.
    const signals = detectFrictionSignals(session!);
    assert.equal(signals.some((s) => s.type === "USER_CORRECTION"), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("a genuine human correction with source.kind=user still signals USER_CORRECTION", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-dsh-"));
  try {
    const dir = path.join(tmp, "proj", "sess-human");
    writeSession(dir, "session.v4.jsonl.zstd", [
      header("dsh-human"),
      userMsg(1, "修复登录问题", "user"),
      assistantMsg(2, "已经改好了"),
      userMsg(3, "不对，方向搞错了，撤回改动", "user"),
    ]);
    const [session] = collectDshSessions(tmp, emptyWatermarks());
    const signals = detectFrictionSignals(session!);
    assert.ok(signals.some((s) => s.type === "USER_CORRECTION"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("surfaceOp replace drops shadowed seqs: compaction summary never double-counts", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-dsh-"));
  try {
    const dir = path.join(tmp, "proj", "sess-compact");
    writeSession(dir, "session.v4.jsonl.zstd", [
      header("dsh-compact"),
      userMsg(1, "原始目标：重构采集层", "user"),
      assistantMsg(2, "开始重构"),
      userMsg(3, "不对，先别动 normalize", "user"),
      assistantMsg(4, "好的，暂停"),
      // Compaction replaces seq 1..4 with a checkpoint summary at seq 5.
      {
        type: "user/message", seq: 5, time: BASE + 5000,
        data: {
          role: "user",
          content: [{ type: "text", text: "会话摘要：用户要求重构采集层，并纠正不要动 normalize。不对的地方已记录。" }],
          source: { kind: "compact-checkpoint" },
        },
        surfaceOp: { op: "replace", startSeq: 1, endSeq: 4 },
        sourceEventSeqs: [1, 2, 3, 4],
      },
      userMsg(6, "继续完成剩余部分", "user"),
      assistantMsg(7, "完成"),
    ]);
    const [session] = collectDshSessions(tmp, emptyWatermarks());
    assert.ok(session);
    // Shadowed originals are gone; the summary survives exactly once as system.
    assert.equal(session!.turns.some((t) => t.text.includes("原始目标")), false);
    assert.equal(session!.turns.some((t) => t.text.includes("先别动 normalize")), false);
    const summaries = session!.turns.filter((t) => t.text.includes("会话摘要"));
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0]!.origin, "system");
    assert.ok(session!.turns.some((t) => t.text.includes("继续完成剩余部分")));
    // The summary's quoted correction is not a human correction signal.
    assert.equal(detectFrictionSignals(session!).some((s) => s.type === "USER_CORRECTION"), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("assistant/message usage accumulates disjoint token counters (CO-F9)", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-dsh-"));
  try {
    const dir = path.join(tmp, "proj", "sess-usage");
    writeSession(dir, "session.v4.jsonl.zstd", [
      header("dsh-usage"),
      userMsg(1, "跑测试", "user"),
      assistantMsg(2, "第一轮", { inputTokens: 100, outputTokens: 20, cacheReadTokens: 30, cacheWriteTokens: 5 }),
      assistantMsg(3, "第二轮", { inputTokens: 50, outputTokens: 10 }),
    ]);
    const [session] = collectDshSessions(tmp, emptyWatermarks());
    assert.deepEqual(session!.tokenUsage, { input: 185, output: 30 });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("only the highest canonical generation per session directory is collected (CO-F11)", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-dsh-"));
  try {
    const dir = path.join(tmp, "proj", "sess-gens");
    writeSession(dir, "session.v3.jsonl.zstd", [header("dsh-gens"), userMsg(1, "旧代际内容", "user"), assistantMsg(2, "旧回复")]);
    writeSession(dir, "session.v4.jsonl.zstd", [header("dsh-gens"), userMsg(1, "新代际内容", "user"), assistantMsg(2, "新回复")]);
    writeSession(dir, "session.v4.jsonl.zst", [header("dsh-gens"), userMsg(1, "新代际 zst 变体", "user"), assistantMsg(2, "回复")]);
    const sessions = collectDshSessions(tmp, emptyWatermarks());
    assert.equal(sessions.length, 1);
    // Highest generation wins; deterministic tie-break between equal generations.
    assert.ok(sessions[0]!.turns.some((t) => t.text.includes("新代际")));
    assert.equal(sessions[0]!.turns.some((t) => t.text.includes("旧代际")), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("compression:none bare session.vN.jsonl is collected alongside the compressed main format (CO-F12)", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-dsh-"));
  try {
    const plainDir = path.join(tmp, "proj", "sess-plain");
    writeSession(plainDir, "session.v4.jsonl", [header("dsh-plain"), userMsg(1, "裸 jsonl 会话", "user"), assistantMsg(2, "回复")], false);
    const compressedDir = path.join(tmp, "proj", "sess-zstd");
    writeSession(compressedDir, "session.v4.jsonl.zstd", [header("dsh-zstd"), userMsg(1, "压缩会话", "user"), assistantMsg(2, "回复")]);
    const sessions = collectDshSessions(tmp, emptyWatermarks());
    assert.deepEqual(sessions.map((s) => s.sessionId).sort(), ["dsh-plain", "dsh-zstd"]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("structured skill invocations and parentSession headers become reach/link evidence (CO-F10/F17)", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-dsh-"));
  try {
    const dir = path.join(tmp, "proj", "sess-skill");
    const parentId = "2b075ce3-37f8-4f7b-a9c0-8042dcbbb4ad";
    writeSession(dir, "session.v4.jsonl.zstd", [
      header("dsh-skill", { parentSession: parentId }),
      userMsg(1, "加载方法论", "user"),
      {
        type: "tool/call", seq: 2, time: BASE + 2000,
        data: { turn: 1, step: 1, callId: "t1", name: "skill", arguments: JSON.stringify({ name: "methodology-diagnosis" }) },
      },
      {
        type: "tool/result", seq: 3, time: BASE + 3000,
        data: { message: { role: "tool", toolCallId: "t1", content: [{ type: "text", text: "loaded" }] } },
        surfaceOp: "append",
      },
      assistantMsg(4, "已加载"),
    ]);
    const [session] = collectDshSessions(tmp, emptyWatermarks());
    assert.deepEqual(session!.skillReads, ["methodology-diagnosis"]);
    assert.ok(session!.referencedSessionIds.includes(parentId));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
