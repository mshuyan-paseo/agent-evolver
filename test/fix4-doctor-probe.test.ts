import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import zlib from "node:zlib";
import { runDoctor } from "../dist/commands/doctor.js";
import { createDefaultConfig } from "../dist/config.js";
import { resolvePaths } from "../dist/paths.js";
import { ensureDir } from "../dist/utils/fs.js";

// fix4 CO-F16 / SY-01 doctor side: collection-source format/existence probes
// and managed HTTPS credential storage risk reporting. Synthetic homes only.

function fixture(t: TestContext) {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-doctor-"));
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));
  const paths = resolvePaths({ homeDir });
  const config = createDefaultConfig(paths, { detectRunner: false });
  config.paseo.enabled = "off";
  return { homeDir, paths, config };
}

test("empty home reports collection sources as info, never fail", async (t) => {
  const { paths, config } = fixture(t);
  config.sources.enabled = ["claude", "antigravity", "dsh", "opencode", "codex"];
  const report = await runDoctor(config, paths, { pathEnv: "", skipPushCheck: true, skipSchedulerRefresh: true });
  for (const source of ["claude", "antigravity", "dsh", "opencode", "codex"]) {
    const check = report.checks.find((c) => c.name === `collect-source-${source}`);
    assert.ok(check, source);
    assert.equal(check!.status, "info", source);
  }
  // Absence of providers must not break doctor's overall ok gate.
  assert.equal(report.checks.some((c) => c.name.startsWith("collect-source-") && c.status === "fail"), false);
});

test("codex probe flags paginated.zstd and compressed rollouts; dsh probe flags the SQLite backend", async (t) => {
  const { paths, config } = fixture(t);
  config.sources.enabled = ["codex", "dsh"];

  ensureDir(paths.codexSessionsDir);
  fs.writeFileSync(path.join(paths.codexSessionsDir, "rollout-a.jsonl.zst"),
    zlib.zstdCompressSync(Buffer.from('{"type":"session_meta"}\n')));
  fs.writeFileSync(path.join(paths.codexSessionsDir, "rollout-b.paginated.zstd"), Buffer.from("opaque"));
  ensureDir(path.join(paths.codexSessionsDir, "rollout-migrations", "pending"));

  ensureDir(paths.dshSessionsDir);
  ensureDir(path.join(paths.dshSessionsDir, ".segments"));
  fs.writeFileSync(path.join(paths.dshSessionsDir, ".segments", "sessions.sqlite"), "");

  const report = await runDoctor(config, paths, { pathEnv: "", skipPushCheck: true, skipSchedulerRefresh: true });
  const codex = report.checks.find((c) => c.name === "collect-source-codex")!;
  assert.equal(codex.status, "warn");
  assert.match(codex.detail, /paginated\.zstd/);
  const dsh = report.checks.find((c) => c.name === "collect-source-dsh")!;
  assert.equal(dsh.status, "warn");
  assert.match(dsh.detail, /SQLite session backend/);
});

test("opencode probe counts channel variants; antigravity probe reports summaries presence", async (t) => {
  const { paths, config } = fixture(t);
  config.sources.enabled = ["opencode", "antigravity"];
  ensureDir(path.dirname(paths.opencodeDb));
  fs.writeFileSync(paths.opencodeDb, "");
  fs.writeFileSync(path.join(path.dirname(paths.opencodeDb), "opencode-nightly.db"), "");
  const logs = path.join(paths.antigravityBrainDir, "conv-1", ".system_generated", "logs");
  ensureDir(logs);
  fs.writeFileSync(path.join(logs, "transcript.jsonl"), "");
  fs.writeFileSync(path.join(path.dirname(paths.antigravityBrainDir), "conversation_summaries.db"), "");

  const report = await runDoctor(config, paths, { pathEnv: "", skipPushCheck: true, skipSchedulerRefresh: true });
  const oc = report.checks.find((c) => c.name === "collect-source-opencode")!;
  assert.equal(oc.status, "ok");
  assert.match(oc.detail, /2 database\(s\)/);
  assert.match(oc.detail, /1 channel variant/);
  const agy = report.checks.find((c) => c.name === "collect-source-antigravity")!;
  assert.equal(agy.status, "ok");
  assert.match(agy.detail, /1 conversation transcript/);
  assert.match(agy.detail, /summaries database present/);
});

test("https rule remote surfaces a credential-storage check without leaking secrets", async (t) => {
  const { paths, config } = fixture(t);
  config.sources.enabled = [];
  config.pack.remoteUrl = "https://example.com/fixtures/rules.git";
  const report = await runDoctor(config, paths, { pathEnv: "", skipPushCheck: true, skipSchedulerRefresh: true });
  const check = report.checks.find((c) => c.name === "rule-credential-storage");
  assert.ok(check, "expected a rule-credential-storage check for an https remote");
  assert.ok(["ok", "warn", "info"].includes(check!.status));
  // No credential material may appear in the report.
  assert.doesNotMatch(JSON.stringify(report), /password|token=/i);
});
