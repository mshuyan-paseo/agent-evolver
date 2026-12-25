/**
 * R33 (dispatch 107-B): type contract for the independent on-demand tool
 * experience library (tool-library/) and cross-host tool profiles.
 *
 * The library lives beside CORE.md and skills/ in the methodology pack but is
 * NEVER deployed into always-on agent rules: sync targets only copy CORE.md
 * and methodology-* skills. Tool experience is looked up on demand through the
 * CLI / plugin tools, with explicit anti-misuse boundaries (notFor) and script
 * authorization notes.
 *
 * This module is a leaf (no runtime imports) so src/types.ts can reference it
 * without creating an import cycle.
 */

export const TOOL_LIBRARY_DIR = "tool-library";
export const TOOL_PLAYBOOK_MAX_BYTES = 16000;

export type ToolCategory = "gui" | "cli" | "mcp" | "desktop-app" | "browser" | "system" | "other";
export type ToolPlatform = "windows" | "linux" | "macos";
export type ToolStatus = "active" | "disabled";
export type ScriptSideEffect = "read-only" | "write" | "destructive";
export type HostToolStatus = "available" | "unavailable" | "degraded" | "preferred";

export const TOOL_CATEGORIES: readonly ToolCategory[] = ["gui", "cli", "mcp", "desktop-app", "browser", "system", "other"];
export const TOOL_PLATFORMS: readonly ToolPlatform[] = ["windows", "linux", "macos"];
export const TOOL_STATUSES: readonly ToolStatus[] = ["active", "disabled"];
export const SCRIPT_SIDE_EFFECTS: readonly ScriptSideEffect[] = ["read-only", "write", "destructive"];
export const HOST_TOOL_STATUSES: readonly HostToolStatus[] = ["available", "unavailable", "degraded", "preferred"];

/**
 * R118 M1: the single authoritative identifier contract for every tool-library
 * tool/script/host id (CLI, RPC, MCP and direct store calls). IDs are lowercase
 * kebab-case only; separators, drive letters, control characters and dotted
 * traversal forms are structurally impossible.
 */
export const TOOL_LIBRARY_KEBAB_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isValidToolLibraryId(value: unknown): value is string {
  return typeof value === "string" && TOOL_LIBRARY_KEBAB_RE.test(value);
}

export const READ_ONLY_AUTH_NOTE = "只读脚本，可直接复用";
export const SIDE_EFFECT_AUTH_NOTE = "有副作用脚本，使用前必须确认在当前会话授权范围内";

export interface ToolScriptParameter {
  name: string;
  description: string;
  required?: boolean;
  default?: string;
}

export interface ToolScriptMeta {
  id: string;
  title: string;
  /** Safe single-layer file name under scripts/ (no separators, no ".."). */
  file: string;
  runtime: string;
  platforms: ToolPlatform[];
  sideEffect: ScriptSideEffect;
  /** Must be true whenever sideEffect is not "read-only". */
  requiresAuth: boolean;
  /** Only scripts actually exercised end-to-end may enter the library. */
  verified: true;
  status: ToolStatus;
  summary: string;
  parameters: ToolScriptParameter[];
  usage: string;
}

export interface ToolFingerprints {
  executables?: string[];
  mcpServers?: string[];
  windowTitles?: string[];
  packages?: string[];
  detectCommands?: string[];
}

export interface ToolEntry {
  schemaVersion: 1;
  id: string;
  name: string;
  category: ToolCategory;
  summary: string;
  status: ToolStatus;
  platforms: ToolPlatform[];
  versionRange?: string;
  fingerprints: ToolFingerprints;
  /** Mandatory anti-misuse boundaries: what this tool is NOT for. */
  notFor: string[];
  scripts: ToolScriptMeta[];
  updatedAt: string;
}

export interface HostToolRecord {
  toolId: string;
  status: HostToolStatus;
  version?: string;
  /** Command name, MCP name or placeholder (%LOCALAPPDATA%, $HOME); never private paths. */
  entrypoint?: string;
  notes?: string;
  verifiedAt: string;
  recordedByHost?: string;
}

export interface HostProfile {
  schemaVersion: 1;
  hostId: string;
  displayName: string;
  serverId?: string;
  os: ToolPlatform;
  /** False for remote hosts without agent-evolver: the controller backflows their profile. */
  hasEvolver: boolean;
  updatedAt: string;
  tools: HostToolRecord[];
}

// ---------------------------------------------------------------------------
// Record payloads (CLI stdin / --file JSON, agent tool input, evolution proposals)
// ---------------------------------------------------------------------------

export interface ToolRecordToolInput {
  id: string;
  name?: string;
  category?: ToolCategory;
  summary?: string;
  status?: ToolStatus;
  platforms?: ToolPlatform[];
  versionRange?: string;
  fingerprints?: ToolFingerprints;
  notFor?: string[];
  scripts?: ToolScriptMeta[];
  updatedAt?: string;
  /** New PLAYBOOK.md body; omitted keeps the existing playbook on merge. */
  playbook?: string;
  /** Inline content for script files, keyed by the safe single-layer file name. */
  scriptContents?: Record<string, string>;
}

export interface HostRecordInput {
  hostId: string;
  displayName?: string;
  serverId?: string;
  os?: ToolPlatform;
  hasEvolver?: boolean;
  updatedAt?: string;
  tools?: HostToolRecord[];
}

export interface ToolRecordPayload {
  tool?: ToolRecordToolInput;
  host?: HostRecordInput;
}

/** Evolution channel: tool experience never goes into CORE.md. */
export interface ToolExperienceProposal {
  tool: ToolRecordToolInput;
}

export interface HostToolProfileUpdate {
  host: HostRecordInput;
}

// ---------------------------------------------------------------------------
// Read results
// ---------------------------------------------------------------------------

export interface ToolSummary {
  id: string;
  name: string;
  category: ToolCategory;
  summary: string;
  status: ToolStatus;
  platforms: ToolPlatform[];
  updatedAt: string;
  activeScriptCount: number;
  notFor: string[];
  /** Present when the list/lookup is filtered to one host. */
  hostStatus?: HostToolStatus;
}

export interface HostOverview {
  hostId: string;
  displayName: string;
  os: ToolPlatform;
  hasEvolver: boolean;
  toolCount: number;
  updatedAt: string;
}

export interface ToolScriptWithAuth extends ToolScriptMeta {
  authNote: string;
}

export interface ToolHostStatus {
  hostId: string;
  displayName: string;
  hasEvolver: boolean;
  status: HostToolStatus;
  version?: string;
}

export interface ToolDetailResult {
  ok: true;
  mode: "detail";
  tool: ToolEntry;
  playbook: string;
  scripts: ToolScriptWithAuth[];
  hostStatuses: ToolHostStatus[];
}

export interface ToolComparisonCandidate {
  id: string;
  name: string;
  category: ToolCategory;
  summary: string;
  platforms: ToolPlatform[];
  fingerprints: ToolFingerprints;
  notFor: string[];
  activeScriptCount: number;
  hostStatus: Array<{ hostId: string; status: HostToolStatus }>;
}

export interface ToolComparisonResult {
  ok: true;
  mode: "comparison";
  candidates: ToolComparisonCandidate[];
}

export interface HostProfileResult {
  ok: true;
  mode: "host-profile";
  host: HostProfile;
  tools: Array<ToolSummary & { hostStatus: HostToolStatus }>;
}

export interface ToolLookupEmptyResult {
  ok: true;
  mode: "empty";
  candidates: [];
}

export interface ToolLookupFailure {
  ok: false;
  error: string;
}

export type ToolLookupResult =
  | ToolDetailResult
  | ToolComparisonResult
  | HostProfileResult
  | ToolLookupEmptyResult
  | ToolLookupFailure;

export interface ToolListResult {
  ok: boolean;
  tools: ToolSummary[];
  hosts: HostOverview[];
  error?: string;
}

export interface ToolLibraryWriteResult {
  ok: boolean;
  message: string;
  error: string | null;
}

export interface ToolLookupInput {
  id?: string;
  query?: string;
  fingerprint?: string;
  host?: string;
  platform?: ToolPlatform;
  /** Management reads may include disabled tools/scripts; agent lookups default to active only. */
  includeDisabled?: boolean;
}

export interface ToolListInput {
  host?: string;
  query?: string;
  includeDisabled?: boolean;
}

export interface ToolToggleInput {
  tool: string;
  script?: string;
  status: ToolStatus;
}

export interface ToolDeleteInput {
  tool?: string;
  script?: string;
  host?: string;
}

/** A rejected input has performed zero live writes. */
export class ToolLibraryInputError extends Error {
  constructor(message: string, public readonly code?: string) {
    super(message);
    this.name = "ToolLibraryInputError";
  }
}
