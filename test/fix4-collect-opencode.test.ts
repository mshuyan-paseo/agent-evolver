import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { collectSessionsAndIncidents } from "../dist/collect/collector.js";
import { createDefaultConfig } from "../dist/config.js";
import { listOpenCodeDbs, resolvePaths } from "../dist/paths.js";
import { ensureDir } from "../dist/utils/fs.js";

// fix4 CO-F3 / CO-F10 / CO-F18 / CO-F23: OpenCode camelCase filePath / patchText
// extraction, channel-DB enumeration and upstream-aligned env resolution.
// All fixtures synthesized under os.tmpdir().

const BASE_MS = Date.parse("2026-12-16T07:00:00Z");

async function makeDb(file: string, sessionId: string, parts: unknown[]): Promise<void> {
  ensureDir(path.dirname(file));
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(file);
  try {
    db.exec(`
      CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, path TEXT, model TEXT, time_created INTEGER, time_updated INTEGER);
      CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
      CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT);
    `);
    db.prepare("INSERT INTO session VALUES (?, ?, ?, ?, ?, ?)")
      .run(sessionId, "/repo/oc", "/repo/oc", "gpt-5", BASE_MS, BASE_MS + 60_000);
    db.prepare("INSERT INTO message VALUES (?, ?, ?, ?)")
      .run(sessionId + "-m1", sessionId, BASE_MS + 1000, JSON.stringify({ role: "user", content: "编辑文件" }));
    db.prepare("INSERT INTO message VALUES (?, ?, ?, ?)")
      .run(sessionId + "-m2", sessionId, BASE_MS + 2000, JSON.stringify({ role: "assistant", content: "完成编辑" }));
    for (const [i, part] of parts.entries()) {
      db.prepare("INSERT INTO part VALUES (?, ?, ?, ?, ?)")
        .run(`${sessionId}-p${i}`, sessionId + "-m2", sessionId, BASE_MS + 3000 + i, JSON.stringify(part));
    }
  } finally {
    db.close();
  }
}

test("opencode filePath and patchText parts contribute touched files; skill parts contribute reach", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-oc-"));
  try {
    const paths = resolvePaths({ homeDir: tmp, evolverHome: path.join(tmp, ".agent-evolver") });
    const patch = ["*** Begin Patch", "*** Update File: src/patched.ts", "@@", "-a", "+b", "*** End Patch"].join("\n");
    await makeDb(paths.opencodeDb, "oc-paths", [
      { type: "tool", tool: "edit", callID: "c1", state: { status: "completed", input: { filePath: "src/edited.ts" }, output: "ok" } },
      { type: "tool", tool: "apply_patch", callID: "c2", state: { status: "completed", input: { patchText: patch }, output: "ok" } },
      { type: "tool", tool: "skill", callID: "c3", state: { status: "completed", input: { name: "methodology-verification" }, output: "loaded" } },
    ]);
    const config = createDefaultConfig(paths, { detectRunner: false });
    config.sources.enabled = ["opencode"];
    config.paseo.enabled = "off";
    const res = await collectSessionsAndIncidents(config, paths, { dryRun: true });
    assert.equal(res.failedSources.length, 0);
    const session = res.sessions.find((s) => s.source === "opencode")!;
    assert.ok(session.touchedFiles.includes("src/edited.ts"), JSON.stringify(session.touchedFiles));
    assert.ok(session.touchedFiles.includes("src/patched.ts"), JSON.stringify(session.touchedFiles));
    assert.deepEqual(session.skillReads, ["methodology-verification"]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("channel databases are enumerated and collected alongside the main database (CO-F18)", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-oc-"));
  try {
    const paths = resolvePaths({ homeDir: tmp, evolverHome: path.join(tmp, ".agent-evolver") });
    await makeDb(paths.opencodeDb, "oc-main", []);
    const channelDb = path.join(path.dirname(paths.opencodeDb), "opencode-nightly.db");
    await makeDb(channelDb, "oc-channel", []);
    // An unrelated database must not be picked up.
    await makeDb(path.join(path.dirname(paths.opencodeDb), "other.db"), "oc-other", []);

    const dbs = listOpenCodeDbs(paths);
    assert.ok(dbs.includes(paths.opencodeDb));
    assert.ok(dbs.includes(channelDb));
    assert.equal(dbs.some((db) => db.endsWith("other.db")), false);

    const config = createDefaultConfig(paths, { detectRunner: false });
    config.sources.enabled = ["opencode"];
    config.paseo.enabled = "off";
    const res = await collectSessionsAndIncidents(config, paths, { dryRun: true });
    assert.equal(res.failedSources.length, 0);
    assert.deepEqual(res.sessions.map((s) => s.sessionId).sort(), ["oc-channel", "oc-main"]);
    assert.equal(res.bySource.opencode, 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

function stubEnv(t: TestContext, key: string, value?: string): void {
  const previous = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
}

test("OPENCODE_DB and XDG_DATA_HOME overrides align with upstream; sandboxed homes stay isolated", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-oc-env-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  t.mock.method(os, "homedir", () => home);
  stubEnv(t, "AGENT_EVOLVER_TEST_HOME");
  stubEnv(t, "OPENCODE_DB");
  stubEnv(t, "XDG_DATA_HOME");
  stubEnv(t, "LOCALAPPDATA", path.join(home, "local-appdata"));
  try {
    // Default: ~/.local/share/opencode/opencode.db
    assert.equal(resolvePaths().opencodeDb, path.join(home, ".local", "share", "opencode", "opencode.db"));

    // XDG_DATA_HOME relocates the data root.
    const xdg = path.join(home, "xdg-data");
    process.env.XDG_DATA_HOME = xdg;
    assert.equal(resolvePaths().opencodeDb, path.join(xdg, "opencode", "opencode.db"));

    // OPENCODE_DB wins over XDG.
    const override = path.join(home, "custom", "my.db");
    process.env.OPENCODE_DB = override;
    assert.equal(resolvePaths().opencodeDb, override);
    // Channel variants next to the overridden main database are still enumerated.
    ensureDir(path.dirname(override));
    fs.writeFileSync(path.join(path.dirname(override), "opencode-beta.db"), "");
    assert.ok(listOpenCodeDbs(resolvePaths()).includes(path.join(path.dirname(override), "opencode-beta.db")));

    // Sandboxed homes never consult the environment overrides.
    assert.equal(
      resolvePaths({ homeDir: home }).opencodeDb,
      path.join(home, ".local", "share", "opencode", "opencode.db"),
    );
    process.env.AGENT_EVOLVER_TEST_HOME = home;
    assert.equal(
      resolvePaths().opencodeDb,
      path.join(home, ".local", "share", "opencode", "opencode.db"),
    );
  } finally {
    delete process.env.OPENCODE_DB;
    delete process.env.XDG_DATA_HOME;
    delete process.env.AGENT_EVOLVER_TEST_HOME;
  }
});
