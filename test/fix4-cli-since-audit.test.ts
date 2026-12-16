import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { collectSessionsAndIncidents, parseSinceMs } from "../dist/collect/collector.js";
import { runPipelineAudit } from "../dist/commands/audit.js";
import { createDefaultConfig } from "../dist/config.js";
import { resolvePaths } from "../dist/paths.js";
import { ensureDir } from "../dist/utils/fs.js";

// fix4 CO-F14 / CO-F15: strict --since validation and failed-source audit gate.

test("parseSinceMs accepts real ISO dates/datetimes and rejects everything else", () => {
  assert.equal(parseSinceMs(undefined), undefined);
  assert.equal(parseSinceMs("2026-12-16"), Date.parse("2026-12-16"));
  assert.equal(parseSinceMs("2026-12-16T03:00:00Z"), Date.parse("2026-12-16T03:00:00Z"));
  assert.equal(parseSinceMs("2026-12-16T03:00:00+08:00"), Date.parse("2026-12-16T03:00:00+08:00"));
  assert.equal(parseSinceMs("2026-12-16T03:00:00.123Z"), Date.parse("2026-12-16T03:00:00.123Z"));
  for (const bad of ["yesterday", "last-week", "2026-13-40", "2026-02-30", "12/16/2026",
    "2026-12-16T25:00:00Z", "2026-12-16 03:00", "", "  ", "2026-12-16T03:00:00"]) {
    assert.throws(() => parseSinceMs(bad), /Invalid --since/, JSON.stringify(bad));
  }
});

function fixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-since-"));
  const paths = resolvePaths({ homeDir: tmp, evolverHome: path.join(tmp, ".agent-evolver") });
  const config = createDefaultConfig(paths, { detectRunner: false });
  config.paseo.enabled = "off";
  return { tmp, paths, config };
}

test("collectSessionsAndIncidents throws on invalid --since instead of silently collecting everything", async () => {
  const { tmp, paths, config } = fixture();
  try {
    config.sources.enabled = ["claude"];
    await assert.rejects(
      collectSessionsAndIncidents(config, paths, { since: "not-a-date", dryRun: true }),
      /Invalid --since/,
    );
    // A valid date still works (empty source set collects zero).
    const ok = await collectSessionsAndIncidents(config, paths, { since: "2026-12-16", dryRun: true });
    assert.equal(ok.sessionsCollected, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("runPipelineAudit rejects invalid --since and fails ok when a collection source fails", async () => {
  const { tmp, paths, config } = fixture();
  try {
    config.sources.enabled = ["codex"];
    await assert.rejects(runPipelineAudit(config, paths, { since: "bogus" }), /Invalid --since/);

    // A corrupt compressed rollout makes the codex source fail: the audit must
    // surface failedSources and refuse ok:true / exit 0 semantics.
    ensureDir(paths.codexSessionsDir);
    fs.writeFileSync(path.join(paths.codexSessionsDir, "rollout-broken.jsonl.zst"), Buffer.from([0x28, 0x00, 0x01]));
    const report = await runPipelineAudit(config, paths, {});
    assert.equal(report.ok, false);
    assert.equal(report.summary.failedSources.length, 1);
    assert.equal(report.summary.failedSources[0]!.source, "codex");
    const preflight = report.checks.find((c) => c.name === "runner-and-scheduler-preflight")!;
    assert.equal(preflight.status, "fail");
    assert.match(preflight.detail, /collection sources failed: codex/);
    // The eight-check contract is preserved.
    assert.equal(report.checks.length, 8);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("runPipelineAudit stays ok when every enabled source collects cleanly", async () => {
  const { tmp, paths, config } = fixture();
  try {
    config.sources.enabled = ["claude"];
    const proj = path.join(paths.claudeProjectsDir, "fixture");
    ensureDir(proj);
    fs.writeFileSync(path.join(proj, "s.jsonl"), [
      JSON.stringify({ type: "user", sessionId: "s", cwd: "/repo/demo", timestamp: "2026-12-16T08:00:00Z", message: { role: "user", content: "目标" } }),
      JSON.stringify({ type: "assistant", sessionId: "s", cwd: "/repo/demo", timestamp: "2026-12-16T08:01:00Z", message: { role: "assistant", content: "完成" } }),
    ].join("\n") + "\n");
    const report = await runPipelineAudit(config, paths, {});
    assert.deepEqual(report.summary.failedSources, []);
    assert.equal(report.ok, true, JSON.stringify(report.violations));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
