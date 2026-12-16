import fs from "node:fs";
import path from "node:path";
import type {
  NormalizedSession,
  NormalizedTurn,
  ToolEvent,
  TurnOrigin,
  WatermarkStore,
} from "../../types.js";
import { decompressMultiFrameZstd } from "../../utils/zstd.js";
import { extractSkillReads } from "../detectors.js";
import type { AdapterOptions } from "./claude.js";
import {
  agentIdToSessionIdFromIndex,
  collectTouchedFiles,
  extractCommandFromArgs,
  extractFilePathsFromArgs,
  extractReferencedSessionIds,
  extractText,
  isJsonObject,
  normalizeTimestamp,
  parseJsonObject,
} from "./shared.js";

/**
 * Canonical session transcript generations: `session.vN.jsonl[.zst|.zstd]`.
 * `compression: "none"` writes the bare `.jsonl` form (CO-F12); older and
 * newer generations keep the same shape, so the highest N wins (CO-F11).
 */
const CANONICAL_SESSION_RE = /^session\.v(\d+)\.jsonl(?:\.zst|\.zstd)?$/i;

interface SessionFileCandidate {
  filePath: string;
  generation: number | null;
}

/**
 * Per session directory only the highest canonical generation is collected;
 * immutable older generations left behind by format migrations would otherwise
 * duplicate the same session (CO-F11). Directories without any canonical file
 * keep the legacy `*.jsonl.zstd` / `*.jsonl.zst` behavior.
 */
function selectSessionFiles(candidates: SessionFileCandidate[]): string[] {
  const byDir = new Map<string, SessionFileCandidate[]>();
  for (const candidate of candidates) {
    const dir = path.dirname(candidate.filePath);
    const list = byDir.get(dir) ?? [];
    list.push(candidate);
    byDir.set(dir, list);
  }
  const selected: string[] = [];
  for (const list of byDir.values()) {
    const canonical = list.filter((item) => item.generation !== null);
    if (canonical.length > 0) {
      canonical.sort((a, b) =>
        (b.generation ?? 0) - (a.generation ?? 0) || b.filePath.localeCompare(a.filePath));
      selected.push(canonical[0]!.filePath);
    } else {
      for (const item of list) {
        if (item.filePath.endsWith(".jsonl.zstd") || item.filePath.endsWith(".jsonl.zst")) {
          selected.push(item.filePath);
        }
      }
    }
  }
  return selected;
}

export function collectDshSessions(
  sessionsDir: string,
  watermarks: WatermarkStore,
  opts?: AdapterOptions
): NormalizedSession[] {
  if (!fs.existsSync(sessionsDir)) return [];

  const candidates: SessionFileCandidate[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 4) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full, depth + 1);
      else if (ent.isFile() && /\.jsonl(?:\.zst|\.zstd)?$/.test(ent.name)) {
        const m = CANONICAL_SESSION_RE.exec(ent.name);
        candidates.push({ filePath: full, generation: m ? Number(m[1]) : null });
      }
    }
  };
  walk(sessionsDir, 0);

  const sessions: NormalizedSession[] = [];
  for (const filePath of selectSessionFiles(candidates)) {
    const stat = fs.statSync(filePath);
    const wmKey = `dsh:${filePath}`;
    const prevWm = watermarks.entries[wmKey];
    if (
      !opts?.ignoreWatermarks &&
      prevWm &&
      prevWm.mtimeMs === stat.mtimeMs &&
      prevWm.size === stat.size
    ) {
      continue;
    }

    const parsed = parseDshSessionFile(filePath, opts);
    if (!parsed) continue;
    if (opts?.sinceMs && Date.parse(parsed.endedAt) < opts.sinceMs) continue;

    sessions.push(parsed);
    if (!opts?.ignoreWatermarks) {
      watermarks.entries[wmKey] = {
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        lastTimestamp: parsed.endedAt,
      };
    }
  }
  return sessions;
}

/**
 * Deterministic origin attribution from the authoritative rc.3
 * `user/message.data.source.kind` (CO-F6). Unknown kinds fall through to the
 * text heuristic in normalize.classifyUserTurnOrigin.
 */
export function dshUserOriginFromSource(source: unknown): TurnOrigin | undefined {
  if (!isJsonObject(source)) return undefined;
  const kind = typeof source.kind === "string" ? source.kind : "";
  if (!kind) return undefined;
  if (kind === "user") return "human";
  if (kind === "skill-invocation") return "skill";
  if (kind === "subagent-settled" || kind === "agent-message" || kind === "team-message" ||
      kind === "subagent-report") return "subagent";
  if (kind === "runtime-context" || kind === "schedule" || kind === "compact-checkpoint" ||
      kind === "goal" || kind.startsWith("hooks-")) return "system";
  // Other known synthetic producers (compaction variants, system prompt,
  // plugin-owned injections, tool notices) are never human input.
  if (kind === "system-prompt" || kind === "compact-basic" || kind === "ptc-mode" ||
      kind === "webhook" || kind === "plan-mode" || kind === "time-context" ||
      kind === "tmux-context" || kind === "session-reference" || kind === "skill-catalog" ||
      kind === "coordinator" || kind === "agent-instructions" || kind === "model-selection" ||
      kind === "repeat-tool-reminder" || kind === "user-approval" ||
      kind.startsWith("tool-") || kind.startsWith("plugin:")) return "system";
  return undefined;
}

/** Event types that participate in the model-visible surface fold. */
const SURFACE_EVENT_TYPES = new Set([
  "user/message", "assistant/message", "tool/result", "system/message", "developer/message",
]);

/**
 * Replay surface operations (CO-F7): `surfaceOp: {op:"replace", startSeq, endSeq}`
 * shadows the inclusive seq range, so compaction summaries replace — not
 * duplicate — the original messages. Returns the seqs still on the surface.
 * Events without a numeric seq (legacy logs) are always kept.
 */
function liveSurfaceSeqs(events: Array<Record<string, unknown>>): Set<number> {
  const surface: number[] = [];
  for (const obj of events) {
    const type = typeof obj.type === "string" ? obj.type : "";
    const seq = typeof obj.seq === "number" ? obj.seq : undefined;
    if (seq === undefined || !SURFACE_EVENT_TYPES.has(type)) continue;
    const op = obj.surfaceOp;
    if (isJsonObject(op) && op.op === "replace" &&
        typeof op.startSeq === "number" && typeof op.endSeq === "number") {
      const start = op.startSeq;
      const end = op.endSeq;
      for (let i = surface.length - 1; i >= 0; i--) {
        const node = surface[i]!;
        if (node >= start && node <= end) surface.splice(i, 1);
      }
    }
    surface.push(seq);
  }
  return new Set(surface);
}

function parseDshSessionFile(
  filePath: string,
  opts?: AdapterOptions
): NormalizedSession | null {
  const paseoIndex = opts?.paseoIndex;
  let raw: string;
  if (filePath.endsWith(".jsonl")) {
    // compression: "none" — plain JSONL transcript (CO-F12).
    raw = fs.readFileSync(filePath, "utf8");
  } else {
    try {
      raw = decompressMultiFrameZstd(filePath);
    } catch (err) {
      // Surface decode failures instead of silently dropping the session.
      const detail = "failed to decompress session: " + (err instanceof Error ? err.message : String(err));
      if (opts?.reportFailure) opts.reportFailure(detail);
      else opts?.warnings?.push("dsh: " + detail);
      return null;
    }
  }

  const events: Array<Record<string, unknown>> = [];
  for (const line of raw.split("\n")) {
    const obj = parseJsonObject(line);
    if (obj) events.push(obj);
  }
  const liveSurface = liveSurfaceSeqs(events);

  const agentIdMap = agentIdToSessionIdFromIndex(paseoIndex);
  let sessionId = path.basename(path.dirname(filePath));
  let cwd: string | null = null;
  let model: string | null = null;
  let startedAt = "";
  let endedAt = "";
  const turns: NormalizedTurn[] = [];
  const callById = new Map<string, ToolEvent>();
  const refIds = new Set<string>();
  const tokens = { input: 0, output: 0, seen: false };

  for (const obj of events) {
    const type = typeof obj.type === "string" ? obj.type : "";
    // Shadowed surface events (replaced by compaction) must not double-count.
    if (SURFACE_EVENT_TYPES.has(type) && typeof obj.seq === "number" && !liveSurface.has(obj.seq)) {
      continue;
    }
    const ts = obj.time
      ? normalizeTimestamp(obj.time)
      : obj.createdAt
        ? normalizeTimestamp(obj.createdAt)
        : "";
    if (ts && (!startedAt || ts < startedAt)) startedAt = ts;
    if (ts && (!endedAt || ts > endedAt)) endedAt = ts;

    const data = (obj.data as Record<string, unknown> | undefined) ?? {};

    if (type === "session") {
      if (typeof obj.id === "string" && obj.id) sessionId = obj.id;
      if (typeof obj.cwd === "string" && obj.cwd) cwd = obj.cwd;
      // Structured parent reference from the session header (CO-F17).
      if (typeof obj.parentSession === "string" && obj.parentSession && obj.parentSession !== sessionId) {
        refIds.add(obj.parentSession);
      }
    } else if (type === "model/selection") {
      if (typeof data.model === "string") model = data.model;
    } else if (type === "user/message") {
      const text = extractText(data.content);
      const origin = dshUserOriginFromSource(data.source);
      for (const r of extractReferencedSessionIds(text, sessionId, agentIdMap)) refIds.add(r);
      if (text) {
        turns.push({
          index: turns.length,
          role: "user",
          ...(origin ? { origin } : {}),
          timestamp: ts || startedAt || new Date(0).toISOString(),
          text,
          toolCalls: [],
        });
      }
    } else if (type === "assistant/message") {
      // Token accounting travels with the assembled assistant message (CO-F9).
      // DSH counts are disjoint: billed input = uncached + cacheRead + cacheWrite.
      const usage = data.usage;
      if (isJsonObject(usage)) {
        const num = (value: unknown): number =>
          typeof value === "number" && Number.isFinite(value) ? value : 0;
        const input = num(usage.inputTokens) + num(usage.cacheReadTokens) + num(usage.cacheWriteTokens);
        const output = num(usage.outputTokens);
        if (typeof usage.inputTokens === "number" || typeof usage.outputTokens === "number") {
          tokens.input += input;
          tokens.output += output;
          tokens.seen = true;
        }
      }
      const msg = (data.message as Record<string, unknown> | undefined) ?? data;
      const text = extractText(msg.content);
      for (const r of extractReferencedSessionIds(text, sessionId, agentIdMap)) refIds.add(r);
      if (text) {
        turns.push({
          index: turns.length,
          role: "assistant",
          timestamp: ts || startedAt || new Date(0).toISOString(),
          text,
          toolCalls: [],
        });
      }
    } else if (type === "tool/call") {
      const name = typeof data.name === "string" ? data.name : "tool";
      const callId = typeof data.callId === "string" ? data.callId : undefined;
      const parsedArgs = typeof data.arguments === "string" ? parseJsonObject(data.arguments) : data.arguments;
      // Structured skill invocations carry no SKILL.md path; surface the exact
      // skill name on `command` so extractSkillReads can record reach (CO-F10).
      const skillName = name.toLowerCase() === "skill" && isJsonObject(parsedArgs) &&
        typeof parsedArgs.name === "string" && parsedArgs.name.trim()
        ? parsedArgs.name.trim() : undefined;
      const te: ToolEvent = {
        callId,
        name,
        command: skillName ?? extractCommandFromArgs(parsedArgs),
        filePaths: extractFilePathsFromArgs(parsedArgs),
        isError: false,
        timestamp: ts || undefined,
      };
      if (callId) callById.set(callId, te);

      if (turns.length > 0 && turns[turns.length - 1]!.role === "assistant") {
        turns[turns.length - 1]!.toolCalls.push(te);
      } else {
        turns.push({
          index: turns.length,
          role: "assistant",
          timestamp: ts || startedAt || new Date(0).toISOString(),
          text: "",
          toolCalls: [te],
        });
      }
    } else if (type === "tool/result") {
      const msg = (data.message as Record<string, unknown> | undefined) ?? data;
      const callId = typeof msg.toolCallId === "string" ? msg.toolCallId : undefined;
      const isError = msg.isError === true;
      const preview = extractText(msg.content).slice(0, 300);
      const existing = callId ? callById.get(callId) : undefined;
      if (existing) {
        if (isError) existing.isError = true;
        if (preview) existing.outputPreview = preview;
      } else if (isError) {
        turns.push({
          index: turns.length,
          role: "assistant",
          timestamp: ts || startedAt || new Date(0).toISOString(),
          text: "",
          toolCalls: [
            {
              callId,
              name: "tool_result",
              isError: true,
              outputPreview: preview,
              timestamp: ts || undefined,
            },
          ],
        });
      }
    }
  }

  if (turns.length === 0) return null;
  const paseoMeta = paseoIndex?.get(sessionId);
  const allTools = turns.flatMap((t) => t.toolCalls);
  const skillReads = extractSkillReads(turns);

  const session: NormalizedSession = {
    source: "dsh",
    sessionId,
    cwd: cwd ?? paseoMeta?.cwd ?? null,
    paseoWorkspaceId: paseoMeta?.workspaceId ?? null,
    startedAt: startedAt || turns[0]!.timestamp,
    endedAt: endedAt || turns[turns.length - 1]!.timestamp,
    effectiveVersion: null,
    model,
    turns,
    frictionSignals: [],
    touchedFiles: collectTouchedFiles(allTools),
    referencedSessionIds: [...refIds],
  };
  if (skillReads.length > 0) session.skillReads = skillReads;
  if (tokens.seen) session.tokenUsage = { input: tokens.input, output: tokens.output };
  return session;
}
