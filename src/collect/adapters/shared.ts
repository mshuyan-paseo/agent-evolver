import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ToolEvent } from "../../types.js";
import { redactCliErrorText } from "../../utils/safe-error-text.js";

export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function parseJsonObject(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.replace(/^\uFEFF/, "").trim();
  if (!trimmed) return undefined;
  try {
    const value: unknown = JSON.parse(trimmed);
    return isJsonObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

export function normalizeTimestamp(raw: unknown): string {
  if (typeof raw === "string" && raw.trim()) {
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const ms = raw > 1e12 ? raw : raw * 1000;
    return new Date(ms).toISOString();
  }
  return new Date(0).toISOString();
}

const INTERNAL_TEXT_TYPES = new Set(["thinking", "reasoning", "redacted_thinking"]);

export function unquoteJsonString(raw: string): string {
  let value = raw.trim();
  for (let pass = 0; pass < 2 && value.startsWith('"') && value.endsWith('"'); pass++) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (typeof parsed !== "string") break;
      value = parsed.trim();
    } catch {
      break;
    }
  }
  return value;
}

export function normalizeFilePath(raw: string): string {
  let value = unquoteJsonString(raw);
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if (
      (first === '"' || first === "'") &&
      last === first &&
      value.indexOf(first, 1) === value.length - 1
    ) {
      value = value.slice(1, -1).trim();
    }
  }
  return value;
}

export function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (typeof item === "string") {
        parts.push(item);
      } else if (item && typeof item === "object") {
        const obj = item as Record<string, unknown>;
        if (typeof obj.type === "string" && INTERNAL_TEXT_TYPES.has(obj.type)) continue;
        if (typeof obj.text === "string") parts.push(obj.text);
        else if (typeof obj.content === "string") parts.push(obj.content);
      }
    }
    return parts.join("\n").trim();
  }
  if (content && typeof content === "object") {
    const obj = content as Record<string, unknown>;
    if (typeof obj.type === "string" && INTERNAL_TEXT_TYPES.has(obj.type)) return "";
    if (typeof obj.text === "string") return obj.text;
    if (typeof obj.content === "string") return obj.content;
  }
  return "";
}

/** Headers declared at line start inside apply_patch-style patch text. */
const PATCH_BEGIN_RE = /^\*\*\* Begin Patch[ \t]*\r?$/m;
const PATCH_FILE_RE = /^\*\*\* (?:(?:Update|Add|Delete) File|Move to): ([^\r\n]+)\r?$/gm;

function extractPatchPaths(text: string, opts?: { requireBegin?: boolean }): string[] {
  if (opts?.requireBegin && !PATCH_BEGIN_RE.test(text)) return [];
  const out: string[] = [];
  for (const m of text.matchAll(PATCH_FILE_RE)) {
    const p = m[1] ? normalizeFilePath(m[1]) : "";
    if (p) out.push(p);
  }
  return out;
}

export function extractFilePathsFromArgs(args: unknown, opts?: { toolName?: string }): string[] {
  const isPatchTool = Boolean(opts?.toolName && /patch/i.test(opts.toolName));
  // apply_patch arguments may be the raw patch text itself.
  if (typeof args === "string") {
    return [...new Set(extractPatchPaths(unquoteJsonString(args), { requireBegin: !isPatchTool }))];
  }
  if (!args || typeof args !== "object") return [];
  const obj = args as Record<string, unknown>;
  const out: string[] = [];
  for (const key of [
    "file_path",
    "filePath",
    "path",
    "Path",
    "target_file",
    "TargetFile",
    "file",
    "notebook_path",
    "dir_path",
  ]) {
    const v = obj[key];
    if (typeof v === "string" && v.trim()) out.push(normalizeFilePath(v));
  }
  for (const arrKey of ["paths", "files", "filePaths"]) {
    const arr = obj[arrKey];
    if (Array.isArray(arr)) {
      for (const item of arr) {
        if (typeof item === "string" && item.trim()) out.push(normalizeFilePath(item));
      }
    }
  }
  // Patch text embedded in object arguments (apply_patch / shell heredocs).
  // OpenCode apply_patch carries the patch under `patchText` (CO-F3).
  for (const key of ["patch", "patchText", "input", "command"]) {
    const v = obj[key];
    if (typeof v === "string" && v.includes("*** ")) {
      out.push(
        ...extractPatchPaths(unquoteJsonString(v), {
          requireBegin: key === "command" || (!isPatchTool && key !== "patch"),
        })
      );
    }
  }
  return [...new Set(out.filter(Boolean))];
}

/**
 * Strip one outer shell wrapper (`bash -lc "..."`, `sh -c '...'`,
 * `pwsh -Command "..."`, `cmd /c "..."`) so command normalization and
 * verification detection see the real command (CO-F4). Non-wrapper input is
 * returned unchanged; at most a few nested layers are unwrapped.
 */
const SHELL_WRAPPER_RE = /^(bash|sh|zsh|pwsh|powershell|cmd)(?:\.exe)?\s+((?:-[^\s]+\s+|\/[cC]\s+)+)([\s\S]*)$/i;

function stripOuterQuotes(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if (first === '"' && last === '"') return unquoteJsonString(trimmed);
    if (first === "'" && last === "'") return trimmed.slice(1, -1);
  }
  return trimmed;
}

function unwrapShellOnce(value: string): string {
  const m = SHELL_WRAPPER_RE.exec(value);
  if (!m) return value;
  const leader = m[1]!.toLowerCase();
  const flags = m[2]!;
  const inner = stripOuterQuotes(m[3] ?? "");
  if (!inner) return value;
  if (leader === "bash" || leader === "sh" || leader === "zsh") {
    if (!/(?:^|\s)-[a-z]*c[a-z]*(?:\s|$)/i.test(flags)) return value;
  } else if (leader === "pwsh" || leader === "powershell") {
    if (!/(?:^|\s)-(?:command|c)(?:\s|$)/i.test(flags)) return value;
  } else if (leader === "cmd") {
    if (!/\/[cC]\s/.test(flags)) return value;
  }
  return inner;
}

export function unwrapShellCommand(command: string): string {
  let value = command.trim();
  for (let pass = 0; pass < 4; pass++) {
    const next = unwrapShellOnce(value);
    if (next === value) break;
    value = next.trim();
  }
  return value;
}

/** Join an argv-style command array, unwrapping a leading shell wrapper. */
function commandFromArgv(argv: readonly string[]): string | undefined {
  if (argv.length === 0) return undefined;
  const leader = (argv[0] ?? "").toLowerCase().replace(/\.exe$/, "").split(/[/\\]/).pop() ?? "";
  const rest = argv.slice(1);
  if (leader === "bash" || leader === "sh" || leader === "zsh") {
    const idx = rest.findIndex((a) => /^-[a-z]*c[a-z]*$/i.test(a));
    const inner = idx !== -1 ? rest[idx + 1] : undefined;
    if (typeof inner === "string" && inner.trim()) return unwrapShellCommand(inner);
  } else if (leader === "pwsh" || leader === "powershell") {
    const idx = rest.findIndex((a) => /^-(?:command|c)$/i.test(a));
    if (idx !== -1) {
      const inner = rest.slice(idx + 1).join(" ").trim();
      if (inner) return unwrapShellCommand(inner);
    }
  } else if (leader === "cmd" && rest[0] && /^\/[cC]$/i.test(rest[0])) {
    const inner = rest.slice(1).join(" ").trim();
    if (inner) return unwrapShellCommand(stripOuterQuotes(inner));
  }
  return argv.join(" ") || undefined;
}

export function extractCommandFromArgs(args: unknown, opts?: { toolName?: string }): string | undefined {
  if (typeof args === "string") {
    if (
      opts?.toolName &&
      /(?:exec|shell|bash|command|terminal|powershell|pwsh|cmd)/i.test(opts.toolName) &&
      !/patch/i.test(opts.toolName)
    ) {
      const value = unquoteJsonString(args);
      return value ? unwrapShellCommand(value) || undefined : undefined;
    }
    return undefined;
  }
  if (!args || typeof args !== "object") return undefined;
  const obj = args as Record<string, unknown>;
  for (const key of ["command", "CommandLine", "cmd"]) {
    const v = obj[key];
    // Codex shell actions carry `command` as an argv array (CO-F4).
    if (Array.isArray(v)) {
      const argv = v.filter((item): item is string => typeof item === "string");
      const joined = commandFromArgv(argv);
      if (joined) return joined;
    }
    if (typeof v === "string" && v.trim()) {
      const value = unquoteJsonString(v);
      return value ? unwrapShellCommand(value) || undefined : undefined;
    }
  }
  return undefined;
}

const SOURCE_AGENT_RE = /source-agent-id="([^"]+)"/gi;
/**
 * Explicit session-reference syntaxes only (CO-F17): the keyword must directly
 * label the UUID (`session <id>`, `sessionId=<id>`, `会话：<id>`, `handoff → <id>`).
 * Prose merely mentioning "session"/"会话"/"handoff" no longer sweeps every UUID
 * in the text into handoff arcs.
 */
const SESSION_REF_RE = new RegExp(
  String.raw`(?:\b(?:session(?:[_-]?id)?|handoff|source-session-id|parent-session-id)\b|会话|接力|接管)` +
  String.raw`[ \t]*(?:id\b[ \t]*)?(?:[:=→>：]|to\b|到|给)?[ \t]*["'\x60]?` +
  String.raw`([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b`,
  "gi",
);

export function extractReferencedSessionIds(
  text: string,
  ownSessionId: string,
  agentIdToSessionId?: Map<string, string>
): string[] {
  const refs = new Set<string>();
  for (const match of text.matchAll(SOURCE_AGENT_RE)) {
    const raw = match[1];
    if (!raw) continue;
    // `<paseo-message source-agent-id="...">` carries an agent id; resolve it
    // to the underlying session id when the Paseo metadata index knows it.
    const resolved = agentIdToSessionId?.get(raw) ?? raw;
    if (resolved !== ownSessionId) refs.add(resolved);
  }
  for (const match of text.matchAll(SESSION_REF_RE)) {
    const id = match[1];
    if (id && id !== ownSessionId) refs.add(id);
  }
  return [...refs];
}

export function collectTouchedFiles(toolCalls: ToolEvent[]): string[] {
  const files = new Set<string>();
  for (const tc of toolCalls) {
    for (const fp of tc.filePaths ?? []) files.add(fp);
  }
  return [...files];
}

export interface PaseoAgentIndexEntry {
  sessionId: string;
  cwd: string | null;
  workspaceId: string | null;
  /** Paseo agent id when this entry was keyed by (or derived from) an agent record. */
  agentId?: string;
}

export interface ParsedPaseoAgentRecord {
  id: string | null;
  cwd: string | null;
  workspaceId: string | null;
  /** Raw `persistence.sessionId` as stored by Paseo (possibly a `plugin:{...}` envelope). */
  rawSessionId: string | null;
  /** Underlying session id: unwrapped from a valid `plugin:{...}` envelope when present. */
  sessionId: string | null;
}

export interface LoadPaseoAgentIndexOptions {
  /** Existing collector warning sink; the degradation message is also emitted once to stderr. */
  warnings?: string[];
}

/**
 * Shared pure projection for both Paseo 0.23.0 SQLite `record_json` rows and the
 * legacy agents JSON records. Keep this the only place that interprets an
 * agent record's id/cwd/workspaceId/persistence.sessionId shape.
 */
export function parsePaseoAgentRecord(obj: Record<string, unknown>): ParsedPaseoAgentRecord {
  const id = typeof obj.id === "string" ? obj.id : null;
  const cwd = typeof obj.cwd === "string" ? obj.cwd : null;
  const workspaceId = typeof obj.workspaceId === "string" ? obj.workspaceId : null;
  const persistence = isJsonObject(obj.persistence) ? obj.persistence : undefined;
  const raw = persistence?.sessionId;
  const rawSessionId = typeof raw === "string" ? raw : null;
  let sessionId = rawSessionId;
  if (rawSessionId !== null && rawSessionId.startsWith("plugin:")) {
    const payload = parseJsonObject(rawSessionId.slice("plugin:".length))?.data;
    const innerId = isJsonObject(payload) ? payload.sessionId : undefined;
    if (typeof innerId === "string" && innerId) sessionId = innerId;
  }
  return { id, cwd, workspaceId, rawSessionId, sessionId };
}

function addParsedPaseoAgentRecord(
  index: Map<string, PaseoAgentIndexEntry>,
  record: ParsedPaseoAgentRecord,
): void {
  const { id, cwd, workspaceId, rawSessionId, sessionId } = record;
  if (rawSessionId !== null) {
    index.set(rawSessionId, { sessionId: rawSessionId, cwd, workspaceId });
    if (sessionId !== null && sessionId !== rawSessionId) {
      index.set(sessionId, { sessionId, cwd, workspaceId });
    }
  }
  if (id !== null) {
    // Agent-id key: point at the real underlying session when known, and
    // record the agentId so handoff anchors can be resolved.
    index.set(id, { sessionId: sessionId ?? id, cwd, workspaceId, agentId: id });
  }
}

function addPaseoAgentRecord(
  index: Map<string, PaseoAgentIndexEntry>,
  obj: Record<string, unknown>,
): void {
  addParsedPaseoAgentRecord(index, parsePaseoAgentRecord(obj));
}

const PASEO_SQLITE_INDEX_SNAPSHOT_PREFIX = "agent-evolver-paseo-index-";
const PASEO_AGENT_COLUMNS = ["id", "cwd", "workspace_id", "record_json"] as const;
const emittedPaseoIndexFallbackStates = new Set<string>();

interface PaseoAgentSqliteRow {
  id?: unknown;
  cwd?: unknown;
  workspace_id?: unknown;
  record_json?: unknown;
}

function fileSignature(file: string): string {
  try {
    const stat = fs.statSync(file);
    return `${stat.isFile() ? "f" : "o"}:${stat.size}:${stat.mtimeMs}`;
  } catch {
    return "absent";
  }
}

/**
 * Paseo 0.23.0 keeps its database in WAL mode while the daemon is alive. SQLite
 * updates WAL shared-memory read marks even through a `readOnly` connection (and
 * recreates -shm/-wal for a clean WAL database), so opening `paseo.db` in place
 * would mutate the user's metadata directory. Read a private byte snapshot in a
 * fresh temporary directory instead; SQLite may rebuild its transient sidecars
 * there, never beside the real database. The directory is removed by the caller's
 * finally block. Both files are checked for a stable stat signature around the
 * copy so an in-flight WAL append is retried rather than trusted.
 */
function snapshotPaseoDatabase(sourceDb: string): { dir: string; file: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), PASEO_SQLITE_INDEX_SNAPSHOT_PREFIX));
  const file = path.join(dir, "paseo.db");
  const sourceWal = sourceDb + "-wal";
  const targetWal = file + "-wal";
  try {
    let lastError: unknown;
    let copied = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      const before = `${fileSignature(sourceDb)}|${fileSignature(sourceWal)}`;
      try {
        fs.copyFileSync(sourceDb, file);
        if (fs.existsSync(sourceWal)) fs.copyFileSync(sourceWal, targetWal);
        else fs.rmSync(targetWal, { force: true });
        copied = true;
        const after = `${fileSignature(sourceDb)}|${fileSignature(sourceWal)}`;
        if (before === after) break;
        // Source was checkpointed or appended to mid-copy: discard and retry.
        lastError = new Error("Paseo metadata changed while snapshotting");
        fs.rmSync(targetWal, { force: true });
        copied = false;
      } catch (error) {
        lastError = error;
        copied = false;
        fs.rmSync(file, { force: true });
        fs.rmSync(targetWal, { force: true });
      }
    }
    if (!copied) throw lastError instanceof Error ? lastError : new Error("Paseo metadata snapshot failed");
    return { dir, file };
  } catch (error) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup of our own temporary directory.
    }
    throw error;
  }
}

type SqlitePaseoIndexResult =
  | { ok: true; index: Map<string, PaseoAgentIndexEntry> }
  | { ok: false; stateKey: string };

function loadPaseoIndexFromSqlite(sourceDb: string): SqlitePaseoIndexResult {
  let snapshotDir: string | undefined;
  let db: DatabaseSync | undefined;
  try {
    const snapshot = snapshotPaseoDatabase(sourceDb);
    snapshotDir = snapshot.dir;
    db = new DatabaseSync(snapshot.file, { readOnly: true, timeout: 1000 });
    db.exec("PRAGMA busy_timeout = 1000");
    db.exec("PRAGMA query_only = ON");

    // Validate the real 0.23.0 table/columns before issuing the row query.
    const columns = db.prepare("PRAGMA table_info(agents)").all() as Array<{ name?: unknown }>;
    if (columns.length === 0) return { ok: false, stateKey: "missing-table:agents" };
    const available = new Set(
      columns.map((column) => (typeof column.name === "string" ? column.name : "")),
    );
    const missing = PASEO_AGENT_COLUMNS.filter((column) => !available.has(column));
    if (missing.length > 0) return { ok: false, stateKey: `missing-columns:${missing.join(",")}` };

    const rows = db
      .prepare("SELECT id, cwd, workspace_id, record_json FROM agents")
      .all() as unknown as PaseoAgentSqliteRow[];
    const index = new Map<string, PaseoAgentIndexEntry>();
    for (const row of rows) {
      const record = parseJsonObject(row.record_json);
      if (!record) continue;
      // record_json is Paseo's full AgentRecord. The table's id/cwd/workspace_id
      // columns are denormalized mirrors; only use them when the JSON omits a
      // textual value, and always pass through the same pure projection as JSON.
      const merged: Record<string, unknown> = { ...record };
      if (typeof merged.id !== "string" && typeof row.id === "string") merged.id = row.id;
      if (typeof merged.cwd !== "string" && typeof row.cwd === "string") merged.cwd = row.cwd;
      if (typeof merged.workspaceId !== "string" && typeof row.workspace_id === "string") {
        merged.workspaceId = row.workspace_id;
      }
      addPaseoAgentRecord(index, merged);
    }
    return { ok: true, index };
  } catch {
    return { ok: false, stateKey: "open-or-query-failed" };
  } finally {
    try {
      db?.close();
    } catch {
      // Nothing useful can be done if closing a failed read-only handle errors.
    }
    if (snapshotDir) {
      try {
        fs.rmSync(snapshotDir, { recursive: true, force: true });
      } catch {
        // Best-effort removal; never mask the index result with cleanup failure.
      }
    }
  }
}

function reportPaseoIndexFallback(stateKey: string, paseoHome: string, warnings?: string[]): void {
  if (emittedPaseoIndexFallbackStates.has(stateKey)) return;
  emittedPaseoIndexFallbackStates.add(stateKey);
  // Fixed template + static state key: no raw SQLite/fs error, path, or record content.
  const safeWarning = redactCliErrorText(
    `[agent-evolver] Paseo SQLite metadata index degraded (${stateKey}); falling back to legacy agents/*.json lookup.`,
    { homeDirs: [paseoHome], maxLength: 400 },
  );
  warnings?.push(safeWarning);
  console.warn(safeWarning);
}

/**
 * Optional read-only Paseo agent metadata enrichment; returns empty map when Paseo is absent.
 *
 * Paseo 0.23.0+ stores agent metadata in `<paseoHome>/paseo.db` (`agents.record_json`)
 * and migrates the old `agents/*.json` directory to `agents.migrated` (a stale
 * snapshot that is never a data source here). Read SQLite first; only when the
 * database is absent, lacks the expected table/columns, or cannot be opened or
 * queried do we walk the legacy agents JSON directory for 0.22.4 compatibility.
 * The returned map is keyed by session id AND by agent id; agent-keyed entries
 * carry the resolved underlying sessionId plus the originating `agentId`.
 */
export function loadPaseoAgentIndex(
  paseoAgentsDir: string,
  opts?: LoadPaseoAgentIndexOptions,
): Map<string, PaseoAgentIndexEntry> {
  const paseoHome = path.dirname(paseoAgentsDir);
  const databasePath = path.join(paseoHome, "paseo.db");
  if (fs.existsSync(databasePath)) {
    const sqlite = loadPaseoIndexFromSqlite(databasePath);
    if (sqlite.ok) return sqlite.index;
    reportPaseoIndexFallback(sqlite.stateKey, paseoHome, opts?.warnings);
  }

  // Legacy Paseo 0.22.4 fallback (never agents.migrated).
  const index = new Map<string, PaseoAgentIndexEntry>();
  // paseo-runtime-contract-allow: legacy-json-fallback (agent-evolver)
  if (!fs.existsSync(paseoAgentsDir)) return index;

  const walk = (dir: string, depth: number) => {
    if (depth > 2) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile() && ent.name.endsWith(".json")) {
        try {
          const obj = parseJsonObject(fs.readFileSync(full, "utf8"));
          if (!obj) continue;
          addPaseoAgentRecord(index, obj);
        } catch {
          // Ignore malformed agent metadata JSON
        }
      }
    }
  };
  walk(paseoAgentsDir, 0);
  return index;
}

/**
 * Build the `agentId -> sessionId` translation table from a Paseo agent index.
 * Used to resolve `<paseo-message source-agent-id="...">` handoff anchors into
 * session ids that the arc stitcher can link.
 */
export function agentIdToSessionIdFromIndex(
  index?: Map<string, PaseoAgentIndexEntry>
): Map<string, string> {
  const out = new Map<string, string>();
  if (!index) return out;
  for (const entry of index.values()) {
    if (entry.agentId && entry.sessionId && entry.agentId !== entry.sessionId) {
      out.set(entry.agentId, entry.sessionId);
    }
  }
  return out;
}
