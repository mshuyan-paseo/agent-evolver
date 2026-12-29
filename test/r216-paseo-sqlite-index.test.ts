import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import * as paseoShared from "../dist/collect/adapters/shared.js";

const { agentIdToSessionIdFromIndex, loadPaseoAgentIndex } = paseoShared;

const SNAPSHOT_PREFIX = "agent-evolver-paseo-index-";

function makeTempHome(name: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `r216-${name}-`));
}

function paseoHomeOf(home: string): string {
  return path.join(home, ".paseo");
}

function agentsDirOf(home: string): string {
  return path.join(paseoHomeOf(home), "agents");
}

/**
 * Column definitions copied from the live Paseo 0.23.0 database's
 * `sqlite_master.sql` for `agents` (the only table this index reads).
 */
function createReal023AgentsTable(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE agents (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      cwd TEXT NOT NULL,
      workspace_id TEXT,
      title TEXT,
      last_status TEXT NOT NULL,
      internal INTEGER NOT NULL DEFAULT 0,
      background INTEGER NOT NULL DEFAULT 0,
      owner_daemon_id TEXT,
      owner_execution_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_activity_at TEXT,
      last_user_message_at TEXT,
      archived_at TEXT,
      record_json TEXT NOT NULL
    )
  `);
}

interface AgentRecordFixture {
  id: string;
  cwd: string;
  workspaceId: string | null;
  sessionId: string;
}

function makeAgentRecord(fixture: AgentRecordFixture): Record<string, unknown> {
  return {
    id: fixture.id,
    provider: "claude",
    cwd: fixture.cwd,
    workspaceId: fixture.workspaceId,
    createdAt: "2026-12-29T01:00:00.000Z",
    updatedAt: "2026-12-29T01:01:00.000Z",
    lastActivityAt: "2026-12-29T01:01:00.000Z",
    lastUserMessageAt: "2026-12-29T01:00:00.000Z",
    title: "fixture",
    labels: {},
    metadata: {},
    lastStatus: "idle",
    internal: false,
    config: {},
    controls: {},
    persistence: {
      provider: "claude",
      sessionId: fixture.sessionId,
      metadata: {},
    },
  };
}

function insertAgent(db: DatabaseSync, fixture: AgentRecordFixture): void {
  const record = makeAgentRecord(fixture);
  db.prepare(
    `INSERT INTO agents (
      id, provider, cwd, workspace_id, title, last_status, internal, background,
      owner_daemon_id, owner_execution_id, created_at, updated_at,
      last_activity_at, last_user_message_at, archived_at, record_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    fixture.id,
    "claude",
    fixture.cwd,
    fixture.workspaceId,
    "fixture",
    "idle",
    0,
    0,
    null,
    null,
    "2026-12-29T01:00:00.000Z",
    "2026-12-29T01:01:00.000Z",
    "2026-12-29T01:01:00.000Z",
    "2026-12-29T01:00:00.000Z",
    null,
    JSON.stringify(record),
  );
}

function pluginSession(innerId: string): string {
  return "plugin:" + JSON.stringify({ version: 1, data: { sessionId: innerId } });
}

function sha256File(file: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function snapshotDirectory(dir: string): Record<string, string> {
  const entries = (
    fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry): [string, string] => [entry.name, sha256File(path.join(dir, entry.name))])
  );
  entries.sort((a, b) => a[0].localeCompare(b[0]));
  return Object.fromEntries(entries);
}

function snapshotTempDirs(): string[] {
  return fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith(SNAPSHOT_PREFIX)).sort();
}

function captureWarnings(run: () => void): string[] {
  const messages: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => {
    messages.push(args.map(String).join(" "));
  };
  try {
    run();
  } finally {
    console.warn = original;
  }
  return messages;
}

test("R216 SQLite-only 0.23.0 paseo.db returns workspace, agent-to-session handoff and cwd metadata without legacy agents dir", () => {
  const home = makeTempHome("sqlite-only");
  try {
    const paseoHome = paseoHomeOf(home);
    fs.mkdirSync(paseoHome, { recursive: true });
    // A stale snapshot must never become the primary source.
    fs.mkdirSync(path.join(paseoHome, "agents.migrated", "stale"), { recursive: true });
    fs.writeFileSync(
      path.join(paseoHome, "agents.migrated", "stale", "stale.json"),
      JSON.stringify(makeAgentRecord({
        id: "agent-stale",
        cwd: "/repo/stale",
        workspaceId: "wks-stale",
        sessionId: "session-stale",
      })),
    );
    const dbPath = path.join(paseoHome, "paseo.db");
    const writer = new DatabaseSync(dbPath);
    try {
      createReal023AgentsTable(writer);
      insertAgent(writer, {
        id: "agent-plain",
        cwd: "/repo/plain",
        workspaceId: "wks-plain",
        sessionId: "session-plain",
      });
      insertAgent(writer, {
        id: "agent-plugin",
        cwd: "/repo/plugin",
        workspaceId: "wks-plugin",
        sessionId: pluginSession("session-inner"),
      });
    } finally {
      writer.close();
    }
    assert.equal(fs.existsSync(agentsDirOf(home)), false, "fixture must not contain a legacy agents directory");

    const index = loadPaseoAgentIndex(agentsDirOf(home));

    assert.deepEqual(index.get("session-plain"), {
      sessionId: "session-plain",
      cwd: "/repo/plain",
      workspaceId: "wks-plain",
    });
    assert.deepEqual(index.get("agent-plain"), {
      sessionId: "session-plain",
      cwd: "/repo/plain",
      workspaceId: "wks-plain",
      agentId: "agent-plain",
    });
    const rawPlugin = pluginSession("session-inner");
    assert.deepEqual(index.get(rawPlugin), {
      sessionId: rawPlugin,
      cwd: "/repo/plugin",
      workspaceId: "wks-plugin",
    });
    assert.deepEqual(index.get("session-inner"), {
      sessionId: "session-inner",
      cwd: "/repo/plugin",
      workspaceId: "wks-plugin",
    });
    assert.deepEqual(index.get("agent-plugin"), {
      sessionId: "session-inner",
      cwd: "/repo/plugin",
      workspaceId: "wks-plugin",
      agentId: "agent-plugin",
    });
    assert.deepEqual(
      Object.fromEntries(agentIdToSessionIdFromIndex(index)),
      { "agent-plain": "session-plain", "agent-plugin": "session-inner" },
    );
    assert.equal(index.has("agent-stale"), false);
    assert.equal(index.has("session-stale"), false);
    assert.equal(index.size, 5);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("R216 legacy-only 0.22.4 agents JSON directory still loads when paseo.db is absent", () => {
  const home = makeTempHome("legacy-only");
  try {
    const agentsDir = agentsDirOf(home);
    fs.mkdirSync(path.join(agentsDir, "slug"), { recursive: true });
    fs.writeFileSync(
      path.join(agentsDir, "slug", "legacy.json"),
      JSON.stringify(makeAgentRecord({
        id: "agent-legacy",
        cwd: "/repo/legacy",
        workspaceId: "wks-legacy",
        sessionId: "session-legacy",
      })),
    );
    fs.writeFileSync(
      path.join(agentsDir, "slug", "broken.json"),
      "{not-json",
    );
    assert.equal(fs.existsSync(path.join(paseoHomeOf(home), "paseo.db")), false);

    const index = loadPaseoAgentIndex(agentsDir);

    assert.deepEqual(index.get("session-legacy"), {
      sessionId: "session-legacy",
      cwd: "/repo/legacy",
      workspaceId: "wks-legacy",
    });
    assert.deepEqual(index.get("agent-legacy"), {
      sessionId: "session-legacy",
      cwd: "/repo/legacy",
      workspaceId: "wks-legacy",
      agentId: "agent-legacy",
    });
    assert.deepEqual(
      Object.fromEntries(agentIdToSessionIdFromIndex(index)),
      { "agent-legacy": "session-legacy" },
    );
    assert.equal(index.size, 2);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("R216 shared pure parser parses id, cwd, workspaceId and plugin sessionId for both sources", () => {
  const parse = (paseoShared as Record<string, unknown>).parsePaseoAgentRecord as
    | ((record: Record<string, unknown>) => {
      id: string | null;
      cwd: string | null;
      workspaceId: string | null;
      rawSessionId: string | null;
      sessionId: string | null;
    })
    | undefined;
  assert.equal(typeof parse, "function", "shared pure parser must be exported");

  const rawPlugin = pluginSession("inner-42");
  assert.deepEqual(parse!({
    id: "agent-42",
    cwd: "/repo/42",
    workspaceId: "wks-42",
    persistence: { sessionId: rawPlugin, provider: "claude" },
  }), {
    id: "agent-42",
    cwd: "/repo/42",
    workspaceId: "wks-42",
    rawSessionId: rawPlugin,
    sessionId: "inner-42",
  });
  assert.deepEqual(parse!({
    id: "agent-plain",
    cwd: "/repo/plain",
    workspaceId: null,
    persistence: { sessionId: "plain-session" },
  }), {
    id: "agent-plain",
    cwd: "/repo/plain",
    workspaceId: null,
    rawSessionId: "plain-session",
    sessionId: "plain-session",
  });
  assert.deepEqual(parse!({
    id: 7,
    cwd: null,
    workspaceId: "",
    persistence: { sessionId: "plugin:{broken-json" },
  }), {
    id: null,
    cwd: null,
    workspaceId: "",
    rawSessionId: "plugin:{broken-json",
    sessionId: "plugin:{broken-json",
  });
  assert.deepEqual(parse!({}), {
    id: null,
    cwd: null,
    workspaceId: null,
    rawSessionId: null,
    sessionId: null,
  });
});

test("R216 missing-column paseo.db falls back to legacy JSON with one sanitized degradation warning", () => {
  const home = makeTempHome("missing-column");
  try {
    const paseoHome = paseoHomeOf(home);
    const agentsDir = agentsDirOf(home);
    fs.mkdirSync(path.join(agentsDir, "slug"), { recursive: true });
    fs.writeFileSync(
      path.join(agentsDir, "slug", "legacy.json"),
      JSON.stringify(makeAgentRecord({
        id: "agent-fallback",
        cwd: "/repo/fallback",
        workspaceId: "wks-fallback",
        sessionId: "session-fallback",
      })),
    );
    // A real-looking table missing record_json: schema validation must reject it
    // before any row query is attempted.
    const db = new DatabaseSync(path.join(paseoHome, "paseo.db"));
    try {
      db.exec("CREATE TABLE agents (id TEXT PRIMARY KEY, provider TEXT NOT NULL, cwd TEXT NOT NULL, workspace_id TEXT, last_status TEXT NOT NULL)");
      db.exec("INSERT INTO agents VALUES ('agent-db', 'claude', '/repo/db', 'wks-db', 'idle')");
    } finally {
      db.close();
    }

    const collected: string[] = [];
    const messages = captureWarnings(() => {
      const index = loadPaseoAgentIndex(agentsDir, { warnings: collected } as never);
      assert.equal(index.get("session-fallback")?.workspaceId, "wks-fallback");
      assert.equal(index.get("agent-fallback")?.sessionId, "session-fallback");
      assert.equal(index.get("agent-fallback")?.cwd, "/repo/fallback");
      assert.equal(index.has("agent-db"), false, "schema-invalid SQLite rows must not be used");
    });
    assert.equal(messages.length, 1, "first degradation must log exactly once");
    assert.equal(collected.length, 1);
    assert.equal(collected[0], messages[0]);
    assert.match(messages[0]!, /sqlite/i);
    assert.match(messages[0]!, /legacy|fallback|degrad/i);
    for (const secret of ["R216", home, paseoHome, path.basename(home)]) {
      assert.equal(messages[0]!.includes(secret), false, `warning must not include private path token ${secret}`);
    }
    assert.equal(/[A-Za-z]:[\\/]/.test(messages[0]!), false);
    assert.ok(messages[0]!.length <= 400);

    const secondCollected: string[] = [];
    const secondMessages = captureWarnings(() => {
      const index = loadPaseoAgentIndex(agentsDir, { warnings: secondCollected } as never);
      assert.equal(index.get("session-fallback")?.workspaceId, "wks-fallback");
    });
    assert.equal(secondMessages.length, 0, "same degradation state must not log again");
    assert.equal(secondCollected.length, 0);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("R216 corrupt paseo.db falls back to legacy JSON and then degrades to empty map without leaks or uncaught errors", () => {
  const home = makeTempHome("corrupt");
  try {
    const paseoHome = paseoHomeOf(home);
    const agentsDir = agentsDirOf(home);
    const canaryPath = "C:\\Users\\R216-Private-Canary\\secret-home\\paseo.db";
    fs.mkdirSync(path.join(agentsDir, "slug"), { recursive: true });
    fs.writeFileSync(
      path.join(agentsDir, "slug", "legacy.json"),
      JSON.stringify(makeAgentRecord({
        id: "agent-rescue",
        cwd: "/repo/rescue",
        workspaceId: "wks-rescue",
        sessionId: pluginSession("session-rescue"),
      })),
    );
    fs.writeFileSync(
      path.join(paseoHome, "paseo.db"),
      Buffer.concat([Buffer.from("SQLite format 3\0"), Buffer.from(canaryPath.repeat(20))]),
    );
    const beforeTemp = snapshotTempDirs();

    const collected: string[] = [];
    const messages = captureWarnings(() => {
      const index = loadPaseoAgentIndex(agentsDir, { warnings: collected } as never);
      assert.equal(index.get("session-rescue")?.workspaceId, "wks-rescue");
      assert.equal(index.get("agent-rescue")?.sessionId, "session-rescue");
      assert.equal(index.get("agent-rescue")?.cwd, "/repo/rescue");
      assert.equal(index.get(pluginSession("session-rescue"))?.workspaceId, "wks-rescue");
    });
    assert.equal(messages.length, 1, "corrupt database must emit one sanitized degradation warning");
    assert.equal(collected.length, 1);
    assert.equal(collected[0], messages[0]);
    for (const secret of ["R216-Private-Canary", "secret-home", "R216", home, paseoHome, path.basename(home)]) {
      assert.equal(messages[0]!.includes(secret), false, `warning must not include sensitive token ${secret}`);
    }
    assert.equal(/[A-Za-z]:[\\/]/.test(messages[0]!), false);
    assert.ok(messages[0]!.length <= 400);

    const secondCollected: string[] = [];
    const secondMessages = captureWarnings(() => {
      const index = loadPaseoAgentIndex(agentsDir, { warnings: secondCollected } as never);
      assert.equal(index.get("session-rescue")?.workspaceId, "wks-rescue");
    });
    assert.equal(secondMessages.length, 0, "second corrupt read must not spam the ring buffer");
    assert.equal(secondCollected.length, 0);

    // Same corrupt primary with no legacy directory: safe empty Map, still no throw,
    // no duplicate warning, and no leaked database snapshots/handles.
    fs.rmSync(agentsDir, { recursive: true, force: true });
    const thirdCollected: string[] = [];
    const thirdMessages = captureWarnings(() => {
      const index = loadPaseoAgentIndex(agentsDir, { warnings: thirdCollected } as never);
      assert.ok(index instanceof Map);
      assert.equal(index.size, 0);
    });
    assert.equal(thirdMessages.length, 0);
    assert.equal(thirdCollected.length, 0);
    assert.deepEqual(snapshotTempDirs(), beforeTemp, "read-only snapshots must be deleted in finally");
    // No handle keeps the corrupt source locked: native Windows rename would fail if open.
    const moved = path.join(paseoHome, "paseo.db.after-close");
    fs.renameSync(path.join(paseoHome, "paseo.db"), moved);
    fs.rmSync(moved);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("R216 WAL-mode paseo.db is read with zero source writes including main, WAL and SHM bytes", () => {
  const home = makeTempHome("wal");
  let writer: DatabaseSync | undefined;
  try {
    const paseoHome = paseoHomeOf(home);
    fs.mkdirSync(paseoHome, { recursive: true });
    const dbPath = path.join(paseoHome, "paseo.db");
    writer = new DatabaseSync(dbPath);
    writer.exec("PRAGMA journal_mode=WAL");
    writer.exec("PRAGMA wal_autocheckpoint=0");
    createReal023AgentsTable(writer);
    insertAgent(writer, {
      id: "agent-wal",
      cwd: "/repo/wal",
      workspaceId: "wks-wal",
      sessionId: pluginSession("session-wal"),
    });
    for (let i = 0; i < 40; i++) {
      insertAgent(writer, {
        id: `agent-wal-${i}`,
        cwd: `/repo/wal-${i}`,
        workspaceId: `wks-wal-${i}`,
        sessionId: `session-wal-${i}`,
      });
    }
    assert.ok(fs.existsSync(`${dbPath}-wal`), "WAL sidecar must exist before read");
    assert.ok(fs.existsSync(`${dbPath}-shm`), "SHM sidecar must exist before read");
    const before = snapshotDirectory(paseoHome);
    assert.deepEqual(Object.keys(before), ["paseo.db", "paseo.db-shm", "paseo.db-wal"]);
    const beforeTemp = snapshotTempDirs();

    const index = loadPaseoAgentIndex(agentsDirOf(home));

    assert.equal(index.get("agent-wal")?.sessionId, "session-wal");
    assert.equal(index.get("agent-wal")?.cwd, "/repo/wal");
    assert.equal(index.get("agent-wal")?.workspaceId, "wks-wal");
    assert.equal(index.get("agent-wal-39")?.workspaceId, "wks-wal-39");
    assert.equal(index.get("session-wal-39")?.cwd, "/repo/wal-39");
    assert.deepEqual(snapshotDirectory(paseoHome), before, "main, WAL and SHM must be byte-identical after read");
    assert.deepEqual(snapshotTempDirs(), beforeTemp, "WAL snapshot must be cleaned up");
  } finally {
    try {
      writer?.close();
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  }
});
