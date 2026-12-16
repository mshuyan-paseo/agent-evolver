import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { collectCodexSessions } from "../dist/collect/adapters/codex.js";
import { collectSessionsAndIncidents } from "../dist/collect/collector.js";
import { createDefaultConfig } from "../dist/config.js";
import { resolvePaths } from "../dist/paths.js";
import type { WatermarkStore } from "../dist/types.js";
import { ensureDir } from "../dist/utils/fs.js";

// fix4 CO-F1 / CO-F4 / CO-F23: Codex 0.178.0 compressed rollouts, migration
// staging exclusion, paginated-format safety, and argv-array commands.
// All fixtures are synthesized under os.tmpdir().

const emptyWatermarks = (): WatermarkStore => ({ schemaVersion: 1, entries: {} });

function rolloutLines(id: string, command: unknown): string {
  return [
    JSON.stringify({
      type: "session_meta", timestamp: "2026-12-16T02:00:00Z",
      payload: { id, cwd: "/repo/demo", model: "gpt-5-codex" },
    }),
    JSON.stringify({
      type: "response_item", timestamp: "2026-12-16T02:01:00Z",
      payload: { type: "message", role: "user", content: [{ type: "text", text: "Run the suite" }] },
    }),
    JSON.stringify({
      type: "response_item", timestamp: "2026-12-16T02:02:00Z",
      payload: { type: "function_call", call_id: "c1", name: "shell", input: JSON.stringify({ command }) },
    }),
    JSON.stringify({
      type: "response_item", timestamp: "2026-12-16T02:03:00Z",
      payload: { type: "function_call_output", call_id: "c1", output: "ok" },
    }),
  ].join("\n") + "\n";
}

function compressFrames(text: string): Buffer {
  return Buffer.concat(text.split("\n").filter(Boolean).map((line) => zlib.zstdCompressSync(Buffer.from(line + "\n"))));
}

test("codex collects .jsonl.zst and .jsonl.zstd rollouts and writes watermarks", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-codex-"));
  try {
    const dir = path.join(tmp, "sessions", "2026", "12", "16");
    ensureDir(dir);
    fs.writeFileSync(path.join(dir, "rollout-a.jsonl.zst"), compressFrames(rolloutLines("codex-zst", ["npm", "test"])));
    fs.writeFileSync(path.join(dir, "rollout-b.jsonl.zstd"), compressFrames(rolloutLines("codex-zstd", ["npm", "test"])));
    fs.writeFileSync(path.join(dir, "rollout-c.jsonl"), rolloutLines("codex-plain", ["npm", "test"]));

    const wm = emptyWatermarks();
    const sessions = collectCodexSessions(path.join(tmp, "sessions"), wm);
    assert.deepEqual(sessions.map((s) => s.sessionId).sort(), ["codex-plain", "codex-zst", "codex-zstd"]);
    assert.equal(Object.keys(wm.entries).length, 3);
    // Second pass with unchanged files collects nothing (watermark skip).
    assert.equal(collectCodexSessions(path.join(tmp, "sessions"), wm).length, 0);
    // argv array command is joined and visible for verification credit.
    const zst = sessions.find((s) => s.sessionId === "codex-zst")!;
    const tool = zst.turns.flatMap((t) => t.toolCalls).find((t) => t.name === "shell")!;
    assert.equal(tool.command, "npm test");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("codex skips rollout-migrations staging dirs, head.tmp, and warns on paginated.zstd", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-codex-"));
  try {
    const root = path.join(tmp, "sessions");
    const day = path.join(root, "2026", "12", "16");
    ensureDir(day);
    fs.writeFileSync(path.join(day, "rollout-real.jsonl"), rolloutLines("codex-real", ["npm", "test"]));
    for (const staging of ["pending", "staged"]) {
      const d = path.join(root, "rollout-migrations", staging);
      ensureDir(d);
      fs.writeFileSync(path.join(d, "rollout-staged.jsonl"), rolloutLines("codex-staged-" + staging, ["npm", "test"]));
    }
    fs.writeFileSync(path.join(root, "rollout-migrations", "head.tmp"), rolloutLines("codex-headtmp", ["npm", "test"]));
    fs.writeFileSync(path.join(day, "head.tmp"), rolloutLines("codex-headtmp2", ["npm", "test"]));
    fs.writeFileSync(path.join(day, "rollout-paginated.paginated.zstd"), compressFrames(rolloutLines("codex-paginated", ["npm", "test"])));

    const warnings: string[] = [];
    const sessions = collectCodexSessions(root, emptyWatermarks(), { warnings });
    assert.deepEqual(sessions.map((s) => s.sessionId), ["codex-real"]);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0]!, /paginated/);
    assert.match(warnings[0]!, /rollout-paginated\.paginated\.zstd/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("codex argv arrays unwrap bash -lc / sh -c / pwsh -Command / cmd /c shells", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-codex-"));
  try {
    const dir = path.join(tmp, "sessions");
    ensureDir(dir);
    const cases: Array<[string, string[], string]> = [
      ["bash-lc", ["bash", "-lc", "npm test"], "npm test"],
      ["sh-c", ["sh", "-c", "npm test"], "npm test"],
      ["pwsh-command", ["pwsh", "-Command", "npm test"], "npm test"],
      ["cmd-c", ["cmd", "/c", "npm test"], "npm test"],
      ["plain-argv", ["npm", "test"], "npm test"],
    ];
    for (const [id, argv] of cases) {
      fs.writeFileSync(path.join(dir, `rollout-${id}.jsonl`), rolloutLines(`codex-${id}`, argv));
    }
    const sessions = collectCodexSessions(dir, emptyWatermarks());
    assert.equal(sessions.length, cases.length);
    for (const [id, , expected] of cases) {
      const session = sessions.find((s) => s.sessionId === `codex-${id}`)!;
      const tool = session.turns.flatMap((t) => t.toolCalls).find((t) => t.name === "shell")!;
      assert.equal(tool.command, expected, id);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("a corrupt compressed rollout surfaces as a failed source, not a silent skip", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-codex-"));
  try {
    const paths = resolvePaths({ homeDir: tmp, evolverHome: path.join(tmp, ".agent-evolver") });
    ensureDir(paths.codexSessionsDir);
    fs.writeFileSync(path.join(paths.codexSessionsDir, "rollout-broken.jsonl.zst"), Buffer.from([0x28, 0x00, 0x01]));
    const config = createDefaultConfig(paths, { detectRunner: false });
    config.sources.enabled = ["codex"];
    config.paseo.enabled = "off";
    const res = await collectSessionsAndIncidents(config, paths, { dryRun: true });
    assert.equal(res.sessionsCollected, 0);
    assert.equal(res.failedSources.length, 1);
    assert.equal(res.failedSources[0]!.source, "codex");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
