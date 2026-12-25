/**
 * R33 (dispatch 107-B): on-demand tool experience library store.
 *
 * Read paths (list/lookup) are pure pack reads. Every write (record/toggle/
 * delete) runs under the pack write lock, stages the WHOLE pack into an
 * isolated temp directory, applies the merge there, runs the full lintPack()
 * hard gate, and only then atomically swaps tool-library/ into the live pack.
 * Any validation or sanitization failure leaves the live pack byte-identical
 * and returns a plain-Chinese error. Git packs get a chore(tool-library)
 * commit limited to tool-library paths; v2 configs record the applied change.
 *
 * Lookup is anti-misuse by construction: an exact id returns one detail; two
 * or more matches return a comparison table (never full playbook bodies); a
 * host-only query returns the host profile. Disabled tools/scripts stay out
 * of agent lookups unless a management read asks for them.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getGlobalDenylistPatterns } from "../config.js";
import { lintPack } from "../pack/lint.js";
import { expandTilde, type EvolverPaths } from "../paths.js";
import { recordAppliedRuleChange } from "../sync/rule-publication.js";
import { withPackWriteLock } from "../sync/syncer.js";
import type { EvolverConfig } from "../types.js";
import { copyDirAtomic, copyTreePreservingLinks, ensureDir, writeFileAtomic } from "../utils/fs.js";
import { gitCommitPaths, isGitRepo, runGit } from "../utils/git.js";
import { isSafeScriptFileName } from "./lint.js";
import {
  HOST_TOOL_STATUSES,
  READ_ONLY_AUTH_NOTE,
  SCRIPT_SIDE_EFFECTS,
  SIDE_EFFECT_AUTH_NOTE,
  TOOL_LIBRARY_DIR,
  TOOL_PLAYBOOK_MAX_BYTES,
  TOOL_PLATFORMS,
  ToolLibraryInputError,
  isValidToolLibraryId,
  type HostOverview,
  type HostProfile,
  type HostRecordInput,
  type HostToolRecord,
  type ToolDeleteInput,
  type ToolDetailResult,
  type ToolEntry,
  type ToolLibraryWriteResult,
  type ToolListInput,
  type ToolListResult,
  type ToolLookupInput,
  type ToolLookupResult,
  type ToolRecordPayload,
  type ToolRecordToolInput,
  type ToolScriptMeta,
  type ToolSummary,
  type ToolToggleInput,
} from "./types.js";

interface LoadedTool {
  entry: ToolEntry;
  playbook: string;
}

interface LibrarySnapshot {
  tools: Map<string, LoadedTool>;
  hosts: Map<string, HostProfile>;
}

function readJsonFile<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

/** Lenient read: malformed entries are skipped (writes are lint-gated). */
function readLibrary(packDir: string): LibrarySnapshot {
  const tools = new Map<string, LoadedTool>();
  const hosts = new Map<string, HostProfile>();
  const toolsRoot = path.join(packDir, TOOL_LIBRARY_DIR, "tools");
  if (fs.existsSync(toolsRoot)) {
    for (const entry of fs.readdirSync(toolsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(toolsRoot, entry.name);
      const parsed = readJsonFile<ToolEntry>(path.join(dir, "tool.json"));
      if (!parsed || parsed.id !== entry.name) continue;
      let playbook = "";
      try { playbook = fs.readFileSync(path.join(dir, "PLAYBOOK.md"), "utf8"); } catch { /* optional read */ }
      tools.set(entry.name, { entry: parsed, playbook });
    }
  }
  const hostsRoot = path.join(packDir, TOOL_LIBRARY_DIR, "hosts");
  if (fs.existsSync(hostsRoot)) {
    for (const entry of fs.readdirSync(hostsRoot, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const parsed = readJsonFile<HostProfile>(path.join(hostsRoot, entry.name));
      if (!parsed || parsed.hostId !== entry.name.slice(0, -".json".length)) continue;
      hosts.set(parsed.hostId, parsed);
    }
  }
  return { tools, hosts };
}

function activeScriptCount(entry: ToolEntry): number {
  return entry.scripts.filter((script) => script.status === "active").length;
}

function summarize(entry: ToolEntry, hostStatus?: HostToolRecord["status"]): ToolSummary {
  return {
    id: entry.id, name: entry.name, category: entry.category, summary: entry.summary,
    status: entry.status, platforms: entry.platforms, updatedAt: entry.updatedAt,
    activeScriptCount: activeScriptCount(entry), notFor: entry.notFor,
    ...(hostStatus ? { hostStatus } : {}),
  };
}

function hostOverview(host: HostProfile): HostOverview {
  return {
    hostId: host.hostId, displayName: host.displayName, os: host.os,
    hasEvolver: host.hasEvolver, toolCount: host.tools.length, updatedAt: host.updatedAt,
  };
}

function fingerprintValues(entry: ToolEntry): string[] {
  return Object.values(entry.fingerprints).flatMap((values) => values ?? []);
}

function matchesQuery(loaded: LoadedTool, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const haystack = [
    loaded.entry.id, loaded.entry.name, loaded.entry.summary, loaded.entry.category,
    ...loaded.entry.notFor, ...fingerprintValues(loaded.entry), loaded.playbook,
  ].join("\n").toLowerCase();
  return haystack.includes(needle);
}

function matchesFingerprint(entry: ToolEntry, fingerprint: string): boolean {
  const needle = fingerprint.trim().toLowerCase();
  if (!needle) return true;
  return fingerprintValues(entry).some((value) => value.toLowerCase().includes(needle));
}

function detailResult(loaded: LoadedTool, hosts: Map<string, HostProfile>, includeDisabled: boolean): ToolDetailResult {
  const scripts = loaded.entry.scripts
    .filter((script) => includeDisabled || script.status === "active")
    .map((script) => ({
      ...script,
      authNote: script.sideEffect === "read-only" ? READ_ONLY_AUTH_NOTE : SIDE_EFFECT_AUTH_NOTE,
    }));
  const hostStatuses = [...hosts.values()].flatMap((host) => {
    const record = host.tools.find((item) => item.toolId === loaded.entry.id);
    if (!record) return [];
    return [{
      hostId: host.hostId, displayName: host.displayName, hasEvolver: host.hasEvolver,
      status: record.status, ...(record.version ? { version: record.version } : {}),
    }];
  });
  return { ok: true, mode: "detail", tool: loaded.entry, playbook: loaded.playbook, scripts, hostStatuses };
}

export function listToolLibrary(packDir: string, input: ToolListInput = {}): ToolListResult {
  const { tools, hosts } = readLibrary(packDir);
  if (input.host !== undefined && !isValidToolLibraryId(input.host)) {
    return { ok: false, tools: [], hosts: [], error: "主机 id 必须为小写 kebab-case（如 office-pc）" };
  }
  const host = input.host ? hosts.get(input.host) : undefined;
  if (input.host && !host) return { ok: false, tools: [], hosts: [], error: `未找到主机「${input.host}」` };
  const entries = [...tools.values()]
    .filter((loaded) => input.includeDisabled || loaded.entry.status === "active")
    .filter((loaded) => !host || host.tools.some((record) => record.toolId === loaded.entry.id))
    .filter((loaded) => !input.query || matchesQuery(loaded, input.query))
    .sort((a, b) => a.entry.id.localeCompare(b.entry.id));
  return {
    ok: true,
    tools: entries.map((loaded) => summarize(loaded.entry, host?.tools.find((record) => record.toolId === loaded.entry.id)?.status)),
    hosts: [...hosts.values()].map(hostOverview).sort((a, b) => a.hostId.localeCompare(b.hostId)),
  };
}

export function lookupToolLibrary(packDir: string, input: ToolLookupInput): ToolLookupResult {
  const { tools, hosts } = readLibrary(packDir);
  const includeDisabled = input.includeDisabled === true;
  if (input.id !== undefined && !isValidToolLibraryId(input.id)) {
    return { ok: false, error: "工具 id 必须为小写 kebab-case（如 headless-browser）" };
  }
  if (input.host !== undefined && !isValidToolLibraryId(input.host)) {
    return { ok: false, error: "主机 id 必须为小写 kebab-case（如 office-pc）" };
  }
  if (input.id) {
    const loaded = tools.get(input.id);
    if (!loaded || (!includeDisabled && loaded.entry.status !== "active")) {
      return { ok: false, error: `未找到工具「${input.id}」` };
    }
    return detailResult(loaded, hosts, includeDisabled);
  }
  const hasFilter = Boolean(input.query || input.fingerprint || input.platform);
  if (input.host && !hasFilter) {
    const host = hosts.get(input.host);
    if (!host) return { ok: false, error: `未找到主机「${input.host}」` };
    const hostTools = host.tools.flatMap((record) => {
      const loaded = tools.get(record.toolId);
      if (!loaded || (!includeDisabled && loaded.entry.status !== "active")) return [];
      return [{ ...summarize(loaded.entry), hostStatus: record.status }];
    });
    return { ok: true, mode: "host-profile", host, tools: hostTools };
  }
  const matches = [...tools.values()]
    .filter((loaded) => includeDisabled || loaded.entry.status === "active")
    .filter((loaded) => !input.host || hosts.get(input.host)?.tools.some((record) => record.toolId === loaded.entry.id))
    .filter((loaded) => !input.platform || loaded.entry.platforms.includes(input.platform))
    .filter((loaded) => !input.fingerprint || matchesFingerprint(loaded.entry, input.fingerprint))
    .filter((loaded) => !input.query || matchesQuery(loaded, input.query))
    .sort((a, b) => a.entry.id.localeCompare(b.entry.id));
  if (matches.length === 0) return { ok: true, mode: "empty", candidates: [] };
  if (matches.length === 1) return detailResult(matches[0]!, hosts, includeDisabled);
  return {
    ok: true,
    mode: "comparison",
    candidates: matches.map((loaded) => ({
      id: loaded.entry.id, name: loaded.entry.name, category: loaded.entry.category,
      summary: loaded.entry.summary, platforms: loaded.entry.platforms,
      fingerprints: loaded.entry.fingerprints, notFor: loaded.entry.notFor,
      activeScriptCount: activeScriptCount(loaded.entry),
      hostStatus: [...hosts.values()].flatMap((host) => {
        const record = host.tools.find((item) => item.toolId === loaded.entry.id);
        return record ? [{ hostId: host.hostId, status: record.status }] : [];
      }),
    })),
  };
}

// ---------------------------------------------------------------------------
// Merge semantics (also used by the evolution staging channel)
// ---------------------------------------------------------------------------

function unionStrings(existing: string[] | undefined, incoming: string[] | undefined): string[] {
  return [...new Set([...(existing ?? []), ...(incoming ?? [])])];
}

function requireKebab(value: unknown, label: string, code: string): string {
  if (!isValidToolLibraryId(value)) {
    throw new ToolLibraryInputError(`${label}必须为小写 kebab-case（如 headless-browser）`, code);
  }
  return value;
}

/**
 * R118 r2 RM1 defense in depth: resolve the deepest existing ancestor with
 * native realpath while keeping not-yet-created trailing segments. Existing
 * segments under the cleared base are lstat-checked by the caller first.
 */
function canonicalProspectivePath(target: string): string {
  const missing: string[] = [];
  let current = path.resolve(target);
  for (;;) {
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (stat) {
      const real = fs.realpathSync.native(current);
      return missing.length ? path.join(real, ...missing) : real;
    }
    const parent = path.dirname(current);
    if (parent === current) return path.join(current, ...missing);
    missing.unshift(path.basename(current));
    current = parent;
  }
}

function unsafeLinkError(relative: string): ToolLibraryInputError {
  return new ToolLibraryInputError(
    `工具经验库包含符号链接或目录联接（${relative || TOOL_LIBRARY_DIR}），已拒绝写入或删除`,
    "TOOL_UNSAFE_LINK",
  );
}

/**
 * Reject any symbolic link or Windows junction anywhere in tool-library/
 * without following it. Used before staging copies and again on the staged
 * tree before mutate() can touch any path.
 */
function assertNoLinksInTree(rootDir: string): void {
  const root = path.resolve(rootDir);
  const rootStat = fs.lstatSync(root, { throwIfNoEntry: false });
  if (!rootStat) return;
  if (rootStat.isSymbolicLink()) throw unsafeLinkError(TOOL_LIBRARY_DIR);
  if (!rootStat.isDirectory()) {
    throw new ToolLibraryInputError("工具经验库根必须是真实目录，已拒绝写入或删除", "TOOL_UNSAFE_LINK");
  }
  const walk = (dir: string, relative: string): void => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      const rel = relative + "/" + name;
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) throw unsafeLinkError(rel);
      if (stat.isDirectory()) walk(full, rel);
      else if (!stat.isFile()) {
        throw new ToolLibraryInputError(`工具经验库包含不支持的条目类型（${rel}），已拒绝写入或删除`, "TOOL_UNSAFE_LINK");
      }
    }
  };
  walk(root, TOOL_LIBRARY_DIR);
}

/**
 * R118 M1 + r2 RM1: strict kebab IDs are not enough; every existing segment
 * from the authoritative base down to the target is lstat-checked for links,
 * and the real parent directory must remain inside the real base directory.
 */
function resolveContainedPath(rootDir: string, ...segments: string[]): string {
  const root = path.resolve(rootDir);
  const target = path.resolve(root, ...segments);
  const relative = path.relative(root, target);
  if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
    throw new ToolLibraryInputError("工具经验库标识解析到允许目录之外，已拒绝写入或删除", "TOOL_UNSAFE_ID");
  }
  const rootStat = fs.lstatSync(root, { throwIfNoEntry: false });
  if (rootStat?.isSymbolicLink()) throw unsafeLinkError(TOOL_LIBRARY_DIR);
  if (rootStat && !rootStat.isDirectory()) {
    throw new ToolLibraryInputError("工具经验库目录不是真实目录，已拒绝写入或删除", "TOOL_UNSAFE_LINK");
  }
  let cursor = root;
  for (const part of relative.split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, part);
    const stat = fs.lstatSync(cursor, { throwIfNoEntry: false });
    if (!stat) break;
    if (stat.isSymbolicLink()) throw unsafeLinkError(relative.split(path.sep).join("/"));
  }
  // canonicalProspectivePath resolves the deepest existing ancestor with
  // realpathSync.native and keeps missing trailing segments. The final real
  // parent directory (or the existing target itself when present) must stay
  // inside the real base; direct children of the base are allowed.
  const canonicalRoot = canonicalProspectivePath(root);
  const canonicalParent = canonicalProspectivePath(path.dirname(target));
  const realRelative = path.relative(canonicalRoot, canonicalParent);
  if (realRelative === ".." || realRelative.startsWith(".." + path.sep) || path.isAbsolute(realRelative)) {
    throw new ToolLibraryInputError("工具经验库真实路径解析到允许目录之外，已拒绝写入或删除", "TOOL_UNSAFE_ID");
  }
  return target;
}

function validateScriptInput(script: ToolScriptMeta): void {
  requireKebab(script.id, "脚本 id ", "TOOL_SCRIPT_INVALID");
  if (!isSafeScriptFileName(script.file)) {
    throw new ToolLibraryInputError(`脚本「${script.id}」的 file 必须是单层安全文件名（不含 / \\ .. 或控制字符）`, "TOOL_UNSAFE_SCRIPT_FILE");
  }
  if (script.verified !== true) {
    throw new ToolLibraryInputError(`脚本「${script.id}」未经实测跑通（verified 必须为 true），严禁入库`, "TOOL_SCRIPT_NOT_VERIFIED");
  }
  if (!(SCRIPT_SIDE_EFFECTS as readonly string[]).includes(script.sideEffect)) {
    throw new ToolLibraryInputError(`脚本「${script.id}」的 sideEffect 必须为 read-only|write|destructive`, "TOOL_SCRIPT_INVALID");
  }
  if (script.sideEffect !== "read-only" && script.requiresAuth !== true) {
    throw new ToolLibraryInputError(`脚本「${script.id}」有副作用，requiresAuth 必须为 true`, "TOOL_SCRIPT_AUTH_REQUIRED");
  }
  if (!Array.isArray(script.platforms) || script.platforms.length === 0 ||
      !script.platforms.every((p) => (TOOL_PLATFORMS as readonly string[]).includes(p))) {
    throw new ToolLibraryInputError(`脚本「${script.id}」的 platforms 必须为非空的 windows|linux|macos 列表`, "TOOL_SCRIPT_INVALID");
  }
}

/** Merge one tool record into a pack directory (staging or live). Throws before partial writes. */
export function mergeToolRecord(packDir: string, input: ToolRecordToolInput): void {
  const id = requireKebab(input?.id, "工具 id ", "TOOL_SCHEMA");
  assertNoLinksInTree(path.join(packDir, TOOL_LIBRARY_DIR));
  const toolsRoot = path.join(packDir, TOOL_LIBRARY_DIR, "tools");
  const toolDir = resolveContainedPath(toolsRoot, id);
  const toolFile = path.join(toolDir, "tool.json");
  const scriptsDir = path.join(toolDir, "scripts");
  const existing = fs.existsSync(toolFile) ? readJsonFile<ToolEntry>(toolFile) : null;
  if (fs.existsSync(toolFile) && !existing) {
    throw new ToolLibraryInputError(`工具「${id}」的 tool.json 已损坏，无法合并`, "TOOL_INVALID_JSON");
  }
  if (!existing) {
    if (!input.name?.trim() || !input.category || !input.summary?.trim() ||
        !Array.isArray(input.platforms) || input.platforms.length === 0 ||
        !input.fingerprints || !Object.values(input.fingerprints).some((values) => Array.isArray(values) && values.length > 0) ||
        !Array.isArray(input.notFor) || input.notFor.length === 0 ||
        typeof input.playbook !== "string" || !input.playbook.trim()) {
      throw new ToolLibraryInputError(`新工具「${id}」缺少必填字段：name/category/summary/platforms/fingerprints/notFor/playbook 均须非空`, "TOOL_SCHEMA");
    }
  }
  if (input.playbook !== undefined) {
    if (!input.playbook.trim()) throw new ToolLibraryInputError(`工具「${id}」的 playbook 不能为空`, "TOOL_EMPTY_PLAYBOOK");
    if (Buffer.byteLength(input.playbook, "utf8") > TOOL_PLAYBOOK_MAX_BYTES) {
      throw new ToolLibraryInputError(`工具「${id}」的 playbook 超过 ${TOOL_PLAYBOOK_MAX_BYTES} 字节硬上限`, "TOOL_PLAYBOOK_TOO_LARGE");
    }
  } else if (!existing) {
    throw new ToolLibraryInputError(`新工具「${id}」必须提供 playbook 正文`, "TOOL_MISSING_PLAYBOOK");
  }

  const incomingScripts = input.scripts ?? [];
  for (const script of incomingScripts) validateScriptInput(script);

  const contents = input.scriptContents ?? {};
  for (const [file, content] of Object.entries(contents)) {
    if (!isSafeScriptFileName(file)) {
      throw new ToolLibraryInputError(`scriptContents 的键「${file}」必须是单层安全文件名`, "TOOL_UNSAFE_SCRIPT_FILE");
    }
    if (typeof content !== "string") {
      throw new ToolLibraryInputError(`scriptContents「${file}」的内容必须是字符串`, "TOOL_SCRIPT_INVALID");
    }
  }

  const mergedScripts: ToolScriptMeta[] = existing ? [...existing.scripts] : [];
  const referencedFiles = new Set<string>();
  const oldFilesToRemove: string[] = [];
  const scriptsToWrite: Array<{ file: string; content: string }> = [];
  for (const script of incomingScripts) {
    const index = mergedScripts.findIndex((item) => item.id === script.id);
    const previous = index >= 0 ? mergedScripts[index]! : undefined;
    if (previous && previous.file !== script.file) {
      // The overwritten script's old file must not become an orphan.
      if (!isSafeScriptFileName(previous.file)) {
        throw new ToolLibraryInputError(`工具「${id}」的既有脚本「${previous.id}」file 不安全，拒绝合并`, "TOOL_UNSAFE_SCRIPT_FILE");
      }
      const oldPath = resolveContainedPath(scriptsDir, previous.file);
      if (!incomingScripts.some((item) => item.file === previous.file) && fs.existsSync(oldPath)) {
        oldFilesToRemove.push(oldPath);
      }
    }
    if (index >= 0) mergedScripts[index] = script;
    else mergedScripts.push(script);
    referencedFiles.add(script.file);
    const content = contents[script.file];
    if (content !== undefined) {
      scriptsToWrite.push({ file: script.file, content });
    } else if (!fs.existsSync(resolveContainedPath(scriptsDir, script.file))) {
      throw new ToolLibraryInputError(`脚本「${script.id}」缺少文件内容：请在 scriptContents 中提供「${script.file}」的正文`, "TOOL_MISSING_SCRIPT_FILE");
    }
  }
  for (const file of Object.keys(contents)) {
    if (!referencedFiles.has(file)) {
      throw new ToolLibraryInputError(`scriptContents「${file}」未被任何脚本引用，禁止写入孤立文件`, "TOOL_ORPHAN_SCRIPT");
    }
  }

  // All validations passed: now perform disk mutations.
  for (const oldPath of oldFilesToRemove) fs.rmSync(oldPath, { force: true });
  for (const { file, content } of scriptsToWrite) {
    writeFileAtomic(resolveContainedPath(scriptsDir, file), content);
  }

  const fingerprints = existing?.fingerprints ?? {};
  const mergedFingerprints: ToolEntry["fingerprints"] = {};
  for (const key of ["executables", "mcpServers", "windowTitles", "packages", "detectCommands"] as const) {
    const merged = unionStrings(fingerprints[key], input.fingerprints?.[key]);
    if (merged.length) mergedFingerprints[key] = merged;
  }
  const entry: ToolEntry = {
    schemaVersion: 1,
    id,
    name: input.name ?? existing?.name ?? "",
    category: input.category ?? existing?.category ?? "other",
    summary: input.summary ?? existing?.summary ?? "",
    status: input.status ?? existing?.status ?? "active",
    platforms: unionStrings(existing?.platforms, input.platforms) as ToolEntry["platforms"],
    ...(input.versionRange !== undefined ? { versionRange: input.versionRange }
      : existing?.versionRange !== undefined ? { versionRange: existing.versionRange } : {}),
    fingerprints: mergedFingerprints,
    notFor: unionStrings(existing?.notFor, input.notFor),
    scripts: mergedScripts,
    updatedAt: input.updatedAt ?? new Date().toISOString(),
  };
  writeFileAtomic(toolFile, JSON.stringify(entry, null, 2) + "\n");

  if (input.playbook !== undefined) {
    writeFileAtomic(path.join(toolDir, "PLAYBOOK.md"), input.playbook);
  }
}

function validateHostRecordInput(record: HostToolRecord): void {
  requireKebab(record.toolId, "主机工具记录 toolId ", "TOOL_INVALID_HOST");
  if (!(HOST_TOOL_STATUSES as readonly string[]).includes(record.status)) {
    throw new ToolLibraryInputError(`主机工具记录「${record.toolId}」的 status 必须为 available|unavailable|degraded|preferred`, "TOOL_INVALID_HOST");
  }
  if (typeof record.verifiedAt !== "string" || Number.isNaN(Date.parse(record.verifiedAt))) {
    throw new ToolLibraryInputError(`主机工具记录「${record.toolId}」的 verifiedAt 必须为合法 ISO 时间`, "TOOL_INVALID_HOST");
  }
}

/** Merge one host profile into a pack directory; tools merge by toolId. */
export function mergeHostRecord(packDir: string, input: HostRecordInput): void {
  const hostId = requireKebab(input?.hostId, "主机 id ", "TOOL_INVALID_HOST");
  assertNoLinksInTree(path.join(packDir, TOOL_LIBRARY_DIR));
  const hostsDir = path.join(packDir, TOOL_LIBRARY_DIR, "hosts");
  const hostFile = resolveContainedPath(hostsDir, hostId + ".json");
  const existing = fs.existsSync(hostFile) ? readJsonFile<HostProfile>(hostFile) : null;
  if (fs.existsSync(hostFile) && !existing) {
    throw new ToolLibraryInputError(`主机「${hostId}」的画像文件已损坏，无法合并`, "TOOL_INVALID_HOST");
  }
  if (!existing) {
    if (!input.displayName?.trim() || !input.os || typeof input.hasEvolver !== "boolean") {
      throw new ToolLibraryInputError(`新主机「${hostId}」缺少必填字段：displayName/os/hasEvolver（远程未装插件主机传 hasEvolver: false）`, "TOOL_INVALID_HOST");
    }
  }
  const incomingTools = input.tools ?? [];
  for (const record of incomingTools) validateHostRecordInput(record);
  const mergedTools: HostToolRecord[] = existing ? [...existing.tools] : [];
  for (const record of incomingTools) {
    const index = mergedTools.findIndex((item) => item.toolId === record.toolId);
    if (index >= 0) mergedTools[index] = record;
    else mergedTools.push(record);
  }
  const profile: HostProfile = {
    schemaVersion: 1,
    hostId,
    displayName: input.displayName ?? existing?.displayName ?? "",
    ...(input.serverId !== undefined ? { serverId: input.serverId }
      : existing?.serverId !== undefined ? { serverId: existing.serverId } : {}),
    os: input.os ?? existing?.os ?? "windows",
    hasEvolver: input.hasEvolver ?? existing?.hasEvolver ?? false,
    updatedAt: input.updatedAt ?? new Date().toISOString(),
    tools: mergedTools,
  };
  writeFileAtomic(hostFile, JSON.stringify(profile, null, 2) + "\n");
}

// ---------------------------------------------------------------------------
// Staged writes: isolate -> full lint -> atomic swap -> commit
// ---------------------------------------------------------------------------

type StageResult = { ok: true; root: string; staging: string } | { ok: false; error: string };

function stagePackWrite(packDir: string, config: EvolverConfig, mutate: (staging: string) => void): StageResult {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-evolver-tool-library-"));
  const staging = path.join(root, "pack");
  try {
    // R118 r2 RM1: fail closed before copying or letting mutate() touch any
    // link target. Check both the live subtree and the staged copy (the latter
    // also closes a race between the live check and the copy).
    assertNoLinksInTree(path.join(packDir, TOOL_LIBRARY_DIR));
    copyTreePreservingLinks(packDir, staging, (source) => path.basename(source).toLowerCase() !== ".git");
    assertNoLinksInTree(path.join(staging, TOOL_LIBRARY_DIR));
    mutate(staging);
    const lint = lintPack(staging, { extraDenylist: getGlobalDenylistPatterns(config) });
    if (!lint.ok) {
      const summary = lint.issues.filter((item) => item.severity === "error")
        .map((item) => `${item.code} (${item.file})`).join(", ");
      fs.rmSync(root, { recursive: true, force: true });
      return { ok: false, error: "工具经验未通过硬门禁：" + summary };
    }
    return { ok: true, root, staging };
  } catch (error) {
    fs.rmSync(root, { recursive: true, force: true });
    return { ok: false, error: safeWriteFailure("工具经验库写入失败", "请稍后重试", error) };
  }
}

function countFiles(dir: string): number {
  let count = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) count += countFiles(path.join(dir, entry.name));
    else if (entry.isFile()) count += 1;
  }
  return count;
}

/** Atomically swap the validated tool-library subtree into the live pack. */
function applyStagedLibrary(packDir: string, staging: string): void {
  const source = path.join(staging, TOOL_LIBRARY_DIR);
  const dest = path.join(packDir, TOOL_LIBRARY_DIR);
  if (fs.existsSync(source) && countFiles(source) > 0) {
    copyDirAtomic(source, dest);
    return;
  }
  if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
}

function commitLibraryChange(packDir: string, message: string): void {
  if (!isGitRepo(packDir)) return;
  const status = runGit(["status", "--porcelain", "--", TOOL_LIBRARY_DIR], { cwd: packDir });
  if (!status.trim()) return;
  gitCommitPaths(packDir, message, [TOOL_LIBRARY_DIR]);
}

function resolvePackDir(config: EvolverConfig, paths: EvolverPaths): string {
  return expandTilde(config.pack.localRepo, paths.homeDir);
}

function writeFailure(message: string, error: string): ToolLibraryWriteResult {
  return { ok: false, message, error };
}

/** Whitelisted structured errno code only (e.g. EPERM / EBUSY / ENOSPC). */
const ERRNO_RE = /^E[A-Z0-9]{2,12}$/;

/** Bounded traversal of code / cause / AggregateError.errors for a safe errno. */
function extractErrno(error: unknown, depth = 0): string | null {
  if (depth > 4 || !error || typeof error !== "object") return null;
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string" && ERRNO_RE.test(code)) return code;
  const cause = (error as { cause?: unknown }).cause;
  if (cause !== undefined) {
    const fromCause = extractErrno(cause, depth + 1);
    if (fromCause) return fromCause;
  }
  const errors = (error as { errors?: unknown }).errors;
  if (Array.isArray(errors)) {
    for (const item of errors.slice(0, 8)) {
      const fromItem = extractErrno(item, depth + 1);
      if (fromItem) return fromItem;
    }
  }
  return null;
}

/**
 * AE-108A-02: safe error summary for write failures. ToolLibraryInputError
 * carries our own plain-Chinese validation message and is kept verbatim. Any
 * other error (Node fs, file locks, git, unknown) NEVER contributes its raw
 * message — Node embeds absolute private paths and raw system text there — only
 * a whitelisted errno code plus a fixed Chinese fallback may surface.
 */
function safeWriteFailure(prefix: string, hint: string, error: unknown): string {
  if (error instanceof ToolLibraryInputError) return error.message;
  const errno = extractErrno(error);
  return errno ? `${prefix}（系统错误 ${errno}），${hint}` : `${prefix}，${hint}`;
}

function stagedWrite(
  config: EvolverConfig,
  paths: EvolverPaths,
  failLabel: string,
  commitMessage: string,
  mutate: (staging: string) => void,
  successMessage: string,
): ToolLibraryWriteResult {
  try {
    return withPackWriteLock(config, paths, () => {
      const packDir = resolvePackDir(config, paths);
      if (!fs.existsSync(packDir)) {
        return writeFailure(failLabel, "方法论包目录不存在，请先初始化或订阅规则仓库");
      }
      const staged = stagePackWrite(packDir, config, mutate);
      if (!staged.ok) return writeFailure(failLabel, staged.error);
      try {
        applyStagedLibrary(packDir, staged.staging);
        commitLibraryChange(packDir, commitMessage);
        if (config.schemaVersion === 2) recordAppliedRuleChange(config, paths, "generation");
        return { ok: true, message: successMessage, error: null };
      } catch (error) {
        return writeFailure(failLabel, safeWriteFailure("工具经验库落盘失败", "请检查目录占用后重试", error));
      } finally {
        fs.rmSync(staged.root, { recursive: true, force: true });
      }
    });
  } catch (error) {
    // R118 S1: lock acquisition and wait failures happen before the staging
    // callback; map them through the same no-private-path write failure funnel.
    return writeFailure(failLabel, safeWriteFailure("工具经验库写入失败", "请稍后重试", error));
  }
}

export function recordToolLibrary(config: EvolverConfig, paths: EvolverPaths, payload: ToolRecordPayload): ToolLibraryWriteResult {
  if (!payload || typeof payload !== "object" || (!payload.tool && !payload.host)) {
    return writeFailure("登记失败", "登记内容必须包含 tool（工具经验）或 host（主机画像）之一");
  }
  const target = payload.tool?.id ?? payload.host?.hostId ?? "";
  return stagedWrite(
    config, paths, "登记失败",
    `chore(tool-library): record ${target}`,
    (staging) => {
      if (payload.tool) mergeToolRecord(staging, payload.tool);
      if (payload.host) mergeHostRecord(staging, payload.host);
    },
    payload.tool
      ? `已登记工具「${payload.tool.id}」的经验与脚本（落盘前已通过脱敏与 schema 硬门禁）`
      : `已登记主机「${payload.host?.hostId}」的工具画像（落盘前已通过脱敏与 schema 硬门禁）`,
  );
}

export function toggleToolLibrary(config: EvolverConfig, paths: EvolverPaths, input: ToolToggleInput): ToolLibraryWriteResult {
  if (!input || input.tool === undefined || (input.status !== "active" && input.status !== "disabled")) {
    return writeFailure("切换失败", "切换必须指定工具 id 与目标状态 active|disabled");
  }
  let toolId: string;
  try {
    toolId = requireKebab(input.tool, "工具 id ", "TOOL_SCHEMA");
    if (input.script !== undefined) requireKebab(input.script, "脚本 id ", "TOOL_SCRIPT_INVALID");
  } catch (error) {
    return writeFailure("切换失败", safeWriteFailure("切换失败", "请检查工具或脚本标识", error));
  }
  return stagedWrite(
    config, paths, "切换失败",
    `chore(tool-library): toggle ${toolId}${input.script ? "/" + input.script : ""} -> ${input.status}`,
    (staging) => {
      const toolsRoot = path.join(staging, TOOL_LIBRARY_DIR, "tools");
      const toolDir = resolveContainedPath(toolsRoot, toolId);
      const toolFile = path.join(toolDir, "tool.json");
      const entry = fs.existsSync(toolFile) ? readJsonFile<ToolEntry>(toolFile) : null;
      if (!entry || entry.id !== toolId) throw new ToolLibraryInputError(`未找到工具「${toolId}」`);
      if (input.script) {
        const script = entry.scripts.find((item) => item.id === input.script);
        if (!script) throw new ToolLibraryInputError(`未找到脚本「${input.script}」（工具「${toolId}」）`);
        script.status = input.status;
      } else {
        entry.status = input.status;
      }
      entry.updatedAt = new Date().toISOString();
      writeFileAtomic(toolFile, JSON.stringify(entry, null, 2) + "\n");
    },
    input.script
      ? `已把脚本「${input.script}」切换为${input.status === "active" ? "启用" : "停用"}`
      : `已把工具「${toolId}」切换为${input.status === "active" ? "启用" : "停用"}`,
  );
}

export function deleteToolLibrary(config: EvolverConfig, paths: EvolverPaths, input: ToolDeleteInput): ToolLibraryWriteResult {
  const hasTool = input?.tool !== undefined;
  const hasHost = input?.host !== undefined;
  if (!hasTool && !hasHost) {
    return writeFailure("删除失败", "删除必须指定工具 id（可附脚本 id）或主机 id");
  }
  if (hasTool && hasHost) {
    return writeFailure("删除失败", "工具删除与主机删除不能同时指定");
  }
  let hostId: string | undefined;
  let toolId: string | undefined;
  let scriptId: string | undefined;
  try {
    if (hasHost) hostId = requireKebab(input.host, "主机 id ", "TOOL_INVALID_HOST");
    if (hasTool) toolId = requireKebab(input.tool, "工具 id ", "TOOL_SCHEMA");
    if (input.script !== undefined) scriptId = requireKebab(input.script, "脚本 id ", "TOOL_SCRIPT_INVALID");
  } catch (error) {
    return writeFailure("删除失败", safeWriteFailure("删除失败", "请检查主机、工具或脚本标识", error));
  }
  const target = hostId ?? `${toolId}${scriptId ? "/" + scriptId : ""}`;
  return stagedWrite(
    config, paths, "删除失败",
    `chore(tool-library): delete ${target}`,
    (staging) => {
      if (hostId) {
        const hostsRoot = path.join(staging, TOOL_LIBRARY_DIR, "hosts");
        const hostFile = resolveContainedPath(hostsRoot, hostId + ".json");
        if (!fs.existsSync(hostFile)) throw new ToolLibraryInputError(`未找到主机「${hostId}」`);
        fs.rmSync(hostFile, { force: true });
        return;
      }
      const toolsRoot = path.join(staging, TOOL_LIBRARY_DIR, "tools");
      const toolDir = resolveContainedPath(toolsRoot, toolId!);
      const toolFile = path.join(toolDir, "tool.json");
      const entry = fs.existsSync(toolFile) ? readJsonFile<ToolEntry>(toolFile) : null;
      if (!entry || entry.id !== toolId) throw new ToolLibraryInputError(`未找到工具「${toolId}」`);
      if (scriptId) {
        const index = entry.scripts.findIndex((item) => item.id === scriptId);
        if (index < 0) throw new ToolLibraryInputError(`未找到脚本「${scriptId}」（工具「${toolId}」）`);
        const [removed] = entry.scripts.splice(index, 1);
        if (!removed || !isSafeScriptFileName(removed.file)) {
          throw new ToolLibraryInputError(`脚本「${scriptId}」的 file 不是安全单层文件名，拒绝删除`, "TOOL_UNSAFE_SCRIPT_FILE");
        }
        const scriptPath = resolveContainedPath(path.join(toolDir, "scripts"), removed.file);
        fs.rmSync(scriptPath, { force: true });
        entry.updatedAt = new Date().toISOString();
        writeFileAtomic(toolFile, JSON.stringify(entry, null, 2) + "\n");
        return;
      }
      fs.rmSync(toolDir, { recursive: true, force: true });
    },
    hostId
      ? `已删除主机「${hostId}」的工具画像`
      : scriptId
        ? `已删除脚本「${scriptId}」（工具「${toolId}」）`
        : `已删除工具「${toolId}」及其全部脚本`,
  );
}
