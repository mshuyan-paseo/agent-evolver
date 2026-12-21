/**
 * R33 (dispatch 107-B): the independent hard gate for tool-library/.
 *
 * Dual-zone lint: files OUTSIDE tool-library/ keep the full global scan
 * (including BUILTIN_FORBIDDEN_WORD_RE). Inside tool-library/ software names
 * such as chrome/docker/paseo are legal experience data, but the zero-leak
 * contract is STRICTER in the privacy dimensions: secrets, URL passwords,
 * plaintext emails, PEM private keys, the forbidden proxy port 7897, personal
 * paths, private IPs, UNC paths, internal domains and system paths are all
 * error-level issues, plus the caller's extraDenylist. Symbolic links are
 * refused outright, and every tool/host record must match its on-disk schema.
 */
import fs from "node:fs";
import path from "node:path";
import type { LintIssue } from "../types.js";
import { gitLsTrackedSymlinks, isGitRepo } from "../utils/git.js";
import { isWindows } from "../utils/platform.js";
import { isValidIsoDateString, KEBAB_CASE_RE, scanPackLeakage } from "../pack/lint-shared.js";
import {
  HOST_TOOL_STATUSES,
  SCRIPT_SIDE_EFFECTS,
  TOOL_CATEGORIES,
  TOOL_LIBRARY_DIR,
  TOOL_PLAYBOOK_MAX_BYTES,
  TOOL_PLATFORMS,
  TOOL_STATUSES,
  type ToolEntry,
  type ToolScriptMeta,
} from "./types.js";

export interface ToolLibraryLintOptions {
  extraDenylist?: string[];
  gitEnv?: NodeJS.ProcessEnv;
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
/** The forbidden proxy port: ":7897" or a standalone 7897 literal, never inside a longer number. */
const FORBIDDEN_PORT_RE = /(?<![0-9])7897(?![0-9])/;
const PEM_HEADER_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;

const FINGERPRINT_KEYS = ["executables", "mcpServers", "windowTitles", "packages", "detectCommands"] as const;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isNonEmptyStringArray(value: unknown): value is string[] {
  return isStringArray(value) && value.length > 0 && value.every((item) => item.trim().length > 0);
}

function hasDuplicates(values: readonly string[]): boolean {
  return new Set(values).size !== values.length;
}

/** Safe single-layer script file name: no separators, no "..", no control chars. */
export function isSafeScriptFileName(name: unknown): name is string {
  return typeof name === "string" && name.length > 0 &&
    !/[/\\\x00-\x1f]/.test(name) && !name.includes("..") && name !== ".";
}

function issue(issues: LintIssue[], code: string, file: string, message: string): void {
  issues.push({ severity: "error", code, file, message });
}

function validateScript(
  script: unknown,
  toolFile: string,
  seenIds: Set<string>,
  issues: LintIssue[],
): script is ToolScriptMeta {
  if (!script || typeof script !== "object" || Array.isArray(script)) {
    issue(issues, "TOOL_SCRIPT_INVALID", toolFile, "scripts entries must be objects");
    return false;
  }
  const s = script as Record<string, unknown>;
  let valid = true;
  const fail = (code: string, message: string) => { issue(issues, code, toolFile, message); valid = false; };
  if (!isNonEmptyString(s.id) || !KEBAB_CASE_RE.test(s.id)) fail("TOOL_SCRIPT_INVALID", "script id must be lowercase kebab-case");
  else if (seenIds.has(s.id)) fail("TOOL_DUPLICATE_SCRIPT_ID", `duplicate script id "${s.id}" in one tool`);
  else seenIds.add(s.id);
  if (!isNonEmptyString(s.title)) fail("TOOL_SCRIPT_INVALID", "script title must be a non-empty string");
  if (!isSafeScriptFileName(s.file)) fail("TOOL_UNSAFE_SCRIPT_FILE", `script file must be a safe single-layer file name, got ${JSON.stringify(s.file)}`);
  if (!isNonEmptyString(s.runtime)) fail("TOOL_SCRIPT_INVALID", "script runtime must be a non-empty string");
  if (!isNonEmptyStringArray(s.platforms) || !(s.platforms as string[]).every((p) => (TOOL_PLATFORMS as readonly string[]).includes(p)) || hasDuplicates(s.platforms as string[])) {
    fail("TOOL_SCRIPT_INVALID", "script platforms must be a non-empty deduplicated list of windows|linux|macos");
  }
  if (!(SCRIPT_SIDE_EFFECTS as readonly string[]).includes(s.sideEffect as string)) {
    fail("TOOL_SCRIPT_INVALID", `script sideEffect must be read-only|write|destructive, got ${JSON.stringify(s.sideEffect)}`);
  }
  if (typeof s.requiresAuth !== "boolean") fail("TOOL_SCRIPT_INVALID", "script requiresAuth must be a boolean");
  else if (s.sideEffect !== "read-only" && s.requiresAuth !== true) {
    fail("TOOL_SCRIPT_AUTH_REQUIRED", `non-read-only script "${String(s.id)}" must set requiresAuth: true`);
  }
  if (s.verified !== true) fail("TOOL_SCRIPT_NOT_VERIFIED", `script "${String(s.id)}" must set verified: true (only exercised scripts may enter the library)`);
  if (!(TOOL_STATUSES as readonly string[]).includes(s.status as string)) fail("TOOL_SCRIPT_INVALID", "script status must be active|disabled");
  if (!isNonEmptyString(s.summary)) fail("TOOL_SCRIPT_INVALID", "script summary must be a non-empty string");
  if (!isNonEmptyString(s.usage)) fail("TOOL_SCRIPT_INVALID", "script usage must be a non-empty string");
  if (!Array.isArray(s.parameters)) fail("TOOL_SCRIPT_INVALID", "script parameters must be an array");
  else {
    for (const param of s.parameters) {
      if (!param || typeof param !== "object" || Array.isArray(param)) {
        fail("TOOL_SCRIPT_INVALID", "script parameters entries must be objects");
        continue;
      }
      const p = param as Record<string, unknown>;
      if (!isNonEmptyString(p.name) || typeof p.description !== "string" ||
          (p.required !== undefined && typeof p.required !== "boolean") ||
          (p.default !== undefined && typeof p.default !== "string")) {
        fail("TOOL_SCRIPT_INVALID", "script parameter needs name/description and optional boolean required / string default");
      }
    }
  }
  return valid;
}

function validateToolEntry(tool: unknown, dirName: string, toolFile: string, issues: LintIssue[]): tool is ToolEntry {
  if (!tool || typeof tool !== "object" || Array.isArray(tool)) {
    issue(issues, "TOOL_INVALID_JSON", toolFile, "tool.json must contain a JSON object");
    return false;
  }
  const t = tool as Record<string, unknown>;
  let valid = true;
  const fail = (code: string, message: string) => { issue(issues, code, toolFile, message); valid = false; };
  if (t.schemaVersion !== 1) fail("TOOL_SCHEMA", "tool.json schemaVersion must be 1");
  if (!isNonEmptyString(t.id) || !KEBAB_CASE_RE.test(t.id)) fail("TOOL_SCHEMA", "tool id must be lowercase kebab-case");
  else if (t.id !== dirName) fail("TOOL_ID_MISMATCH", `tool id "${t.id}" must equal directory name "${dirName}"`);
  if (!isNonEmptyString(t.name)) fail("TOOL_SCHEMA", "tool name must be a non-empty string");
  if (!(TOOL_CATEGORIES as readonly string[]).includes(t.category as string)) fail("TOOL_SCHEMA", `tool category must be one of ${TOOL_CATEGORIES.join("|")}`);
  if (!isNonEmptyString(t.summary)) fail("TOOL_SCHEMA", "tool summary must be a non-empty string");
  if (!(TOOL_STATUSES as readonly string[]).includes(t.status as string)) fail("TOOL_SCHEMA", "tool status must be active|disabled");
  if (!isNonEmptyStringArray(t.platforms) || !(t.platforms as string[]).every((p) => (TOOL_PLATFORMS as readonly string[]).includes(p)) || hasDuplicates(t.platforms as string[])) {
    fail("TOOL_SCHEMA", "tool platforms must be a non-empty deduplicated list of windows|linux|macos");
  }
  if (t.versionRange !== undefined && typeof t.versionRange !== "string") fail("TOOL_SCHEMA", "tool versionRange must be a string when present");
  if (!isNonEmptyStringArray(t.notFor)) fail("TOOL_MISSING_NOT_FOR", "tool notFor must contain at least one non-empty anti-misuse boundary");
  const fingerprints = t.fingerprints;
  if (!fingerprints || typeof fingerprints !== "object" || Array.isArray(fingerprints)) {
    fail("TOOL_MISSING_FINGERPRINTS", "tool fingerprints must be an object with at least one non-empty array");
  } else {
    const fp = fingerprints as Record<string, unknown>;
    for (const key of Object.keys(fp)) {
      if (!(FINGERPRINT_KEYS as readonly string[]).includes(key)) fail("TOOL_SCHEMA", `unknown fingerprints key "${key}"`);
      else if (fp[key] !== undefined && !isNonEmptyStringArray(fp[key])) fail("TOOL_MISSING_FINGERPRINTS", `fingerprints.${key} must be a non-empty string array when present`);
    }
    const anyNonEmpty = FINGERPRINT_KEYS.some((key) => isNonEmptyStringArray(fp[key]));
    if (!anyNonEmpty) fail("TOOL_MISSING_FINGERPRINTS", "tool fingerprints must contain at least one non-empty array");
  }
  if (!isValidIsoDateString(t.updatedAt)) fail("TOOL_INVALID_UPDATED_AT", "tool updatedAt must be a valid ISO date string");
  if (!Array.isArray(t.scripts)) fail("TOOL_SCHEMA", "tool scripts must be an array");
  else {
    const seenIds = new Set<string>();
    for (const script of t.scripts) validateScript(script, toolFile, seenIds, issues);
  }
  return valid;
}

function validateHostProfile(host: unknown, hostId: string, hostFile: string, issues: LintIssue[]): void {
  if (!host || typeof host !== "object" || Array.isArray(host)) {
    issue(issues, "TOOL_INVALID_HOST", hostFile, "host profile must contain a JSON object");
    return;
  }
  const h = host as Record<string, unknown>;
  const fail = (code: string, message: string) => issue(issues, code, hostFile, message);
  if (h.schemaVersion !== 1) fail("TOOL_INVALID_HOST", "host schemaVersion must be 1");
  if (!isNonEmptyString(h.hostId) || !KEBAB_CASE_RE.test(h.hostId)) fail("TOOL_INVALID_HOST", "hostId must be lowercase kebab-case");
  else if (h.hostId !== hostId) fail("TOOL_HOST_ID_MISMATCH", `hostId "${h.hostId}" must equal file name "${hostId}.json"`);
  if (!isNonEmptyString(h.displayName)) fail("TOOL_INVALID_HOST", "host displayName must be a non-empty string");
  if (h.serverId !== undefined && typeof h.serverId !== "string") fail("TOOL_INVALID_HOST", "host serverId must be a string when present");
  if (!(TOOL_PLATFORMS as readonly string[]).includes(h.os as string)) fail("TOOL_INVALID_HOST", "host os must be windows|linux|macos");
  if (typeof h.hasEvolver !== "boolean") fail("TOOL_INVALID_HOST", "host hasEvolver must be a boolean (false for remote backflow hosts)");
  if (!isValidIsoDateString(h.updatedAt)) fail("TOOL_INVALID_HOST", "host updatedAt must be a valid ISO date string");
  if (!Array.isArray(h.tools)) fail("TOOL_INVALID_HOST", "host tools must be an array");
  else {
    for (const record of h.tools) {
      if (!record || typeof record !== "object" || Array.isArray(record)) {
        fail("TOOL_INVALID_HOST", "host tools entries must be objects");
        continue;
      }
      const r = record as Record<string, unknown>;
      if (!isNonEmptyString(r.toolId) || !KEBAB_CASE_RE.test(r.toolId)) fail("TOOL_INVALID_HOST", "host tool record toolId must be lowercase kebab-case");
      if (!(HOST_TOOL_STATUSES as readonly string[]).includes(r.status as string)) fail("TOOL_INVALID_HOST", `host tool status must be ${HOST_TOOL_STATUSES.join("|")}`);
      if (!isValidIsoDateString(r.verifiedAt)) fail("TOOL_INVALID_HOST", "host tool record verifiedAt must be a valid ISO date string");
      for (const key of ["version", "entrypoint", "notes", "recordedByHost"] as const) {
        if (r[key] !== undefined && typeof r[key] !== "string") fail("TOOL_INVALID_HOST", `host tool record ${key} must be a string when present`);
      }
    }
  }
}

/** Refuse every symbolic link under tool-library/ (and the root itself). */
function rejectSymlinks(root: string, packDir: string, issues: LintIssue[], opts?: ToolLibraryLintOptions): void {
  const rel = (file: string) => path.relative(packDir, file).split(path.sep).join("/");
  const rootStat = fs.lstatSync(root, { throwIfNoEntry: false });
  if (rootStat?.isSymbolicLink()) {
    issue(issues, "TOOL_SYMLINK", rel(root), "Symbolic links are not allowed at tool-library/");
    return;
  }
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        issue(issues, "TOOL_SYMLINK", rel(file), "Symbolic links are not allowed inside tool-library/");
      } else if (entry.isDirectory()) walk(file);
    }
  };
  if (rootStat?.isDirectory()) walk(root);
  // On Windows, core.symlinks=false can materialize a Git symlink as text.
  // Index-only entries (no disk file yet) are refused as well: any symlink
  // under tool-library/ is forbidden, checked out or not.
  if (isWindows() && isGitRepo(packDir, { env: opts?.gitEnv })) {
    for (const tracked of gitLsTrackedSymlinks(packDir, { env: opts?.gitEnv })) {
      if (tracked !== TOOL_LIBRARY_DIR && !tracked.startsWith(TOOL_LIBRARY_DIR + "/")) continue;
      const stat = fs.lstatSync(path.join(packDir, tracked), { throwIfNoEntry: false });
      if (!stat || stat.isFile()) {
        issue(issues, "TOOL_SYMLINK", tracked, "Git symlink entries are not allowed inside tool-library/");
      }
    }
  }
}

/**
 * Validate tool-library/ structure, schema/disk consistency and zero-leak.
 * A missing tool-library/ directory is legal (the library is optional).
 */
export function lintToolLibrary(packDir: string, issues: LintIssue[], opts?: ToolLibraryLintOptions): void {
  const root = path.join(packDir, TOOL_LIBRARY_DIR);
  if (!fs.existsSync(root)) return;
  rejectSymlinks(root, packDir, issues, opts);
  const rootStat = fs.lstatSync(root, { throwIfNoEntry: false });
  if (!rootStat?.isDirectory()) return;

  const leakSources: Array<{ file: string; text: string }> = [];
  const rel = (file: string) => path.relative(packDir, file).split(path.sep).join("/");
  const readText = (file: string): string | null => {
    try {
      const text = fs.readFileSync(file, "utf8");
      leakSources.push({ file: rel(file), text });
      return text;
    } catch {
      return null;
    }
  };

  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.name !== "tools" && entry.name !== "hosts") {
      issue(issues, "TOOL_UNEXPECTED_ENTRY", rel(path.join(root, entry.name)), "tool-library/ may only contain tools/ and hosts/");
    }
  }

  const toolsRoot = path.join(root, "tools");
  if (fs.existsSync(toolsRoot)) {
    for (const entry of fs.readdirSync(toolsRoot, { withFileTypes: true })) {
      const dir = path.join(toolsRoot, entry.name);
      const toolFile = rel(path.join(dir, "tool.json"));
      if (!entry.isDirectory()) {
        issue(issues, "TOOL_UNEXPECTED_ENTRY", rel(dir), "tool-library/tools/ may only contain tool directories");
        continue;
      }
      if (!KEBAB_CASE_RE.test(entry.name)) {
        issue(issues, "TOOL_SCHEMA", toolFile, `tool directory "${entry.name}" must be lowercase kebab-case`);
      }
      for (const child of fs.readdirSync(dir, { withFileTypes: true })) {
        if (child.name !== "tool.json" && child.name !== "PLAYBOOK.md" && child.name !== "scripts") {
          issue(issues, "TOOL_UNEXPECTED_ENTRY", rel(path.join(dir, child.name)), "tool directories may only contain tool.json, PLAYBOOK.md and scripts/");
        }
      }
      const raw = readText(path.join(dir, "tool.json"));
      if (raw === null) {
        issue(issues, "TOOL_INVALID_JSON", toolFile, "tool directory is missing tool.json");
        continue;
      }
      let tool: unknown;
      try { tool = JSON.parse(raw); } catch (err) {
        issue(issues, "TOOL_INVALID_JSON", toolFile, `Failed to parse tool.json: ${(err as Error).message}`);
        continue;
      }
      const valid = validateToolEntry(tool, entry.name, toolFile, issues);

      const playbookPath = path.join(dir, "PLAYBOOK.md");
      const playbookStat = fs.lstatSync(playbookPath, { throwIfNoEntry: false });
      if (!playbookStat?.isFile()) {
        issue(issues, "TOOL_MISSING_PLAYBOOK", rel(playbookPath), "tool directory is missing PLAYBOOK.md");
      } else {
        const playbook = readText(playbookPath) ?? "";
        if (!playbook.trim()) issue(issues, "TOOL_EMPTY_PLAYBOOK", rel(playbookPath), "PLAYBOOK.md must not be empty");
        const bytes = Buffer.byteLength(playbook, "utf8");
        if (bytes > TOOL_PLAYBOOK_MAX_BYTES) {
          issue(issues, "TOOL_PLAYBOOK_TOO_LARGE", rel(playbookPath), `PLAYBOOK.md UTF-8 size ${bytes} exceeds limit ${TOOL_PLAYBOOK_MAX_BYTES}`);
        }
      }

      const scriptsRoot = path.join(dir, "scripts");
      const registered = new Map<string, string>();
      if (valid && Array.isArray((tool as ToolEntry).scripts)) {
        for (const script of (tool as ToolEntry).scripts) {
          if (isSafeScriptFileName(script.file)) registered.set(script.file, script.id);
        }
      }
      const scriptsStat = fs.lstatSync(scriptsRoot, { throwIfNoEntry: false });
      if (scriptsStat?.isDirectory()) {
        for (const child of fs.readdirSync(scriptsRoot, { withFileTypes: true })) {
          const file = path.join(scriptsRoot, child.name);
          if (!child.isFile()) {
            issue(issues, "TOOL_UNEXPECTED_ENTRY", rel(file), "scripts/ may only contain regular script files");
            continue;
          }
          readText(file);
          if (!registered.has(child.name)) {
            issue(issues, "TOOL_ORPHAN_SCRIPT", rel(file), `script file "${child.name}" is not registered in tool.json (orphan scripts are forbidden)`);
          }
        }
      }
      for (const [file, scriptId] of registered) {
        if (!fs.existsSync(path.join(scriptsRoot, file))) {
          issue(issues, "TOOL_MISSING_SCRIPT_FILE", toolFile, `script "${scriptId}" references missing file scripts/${file}`);
        }
      }
    }
  }

  const hostsRoot = path.join(root, "hosts");
  if (fs.existsSync(hostsRoot)) {
    for (const entry of fs.readdirSync(hostsRoot, { withFileTypes: true })) {
      const file = path.join(hostsRoot, entry.name);
      if (!entry.isFile() || !entry.name.endsWith(".json")) {
        issue(issues, "TOOL_UNEXPECTED_ENTRY", rel(file), "tool-library/hosts/ may only contain <hostId>.json files");
        continue;
      }
      const hostId = entry.name.slice(0, -".json".length);
      const raw = readText(file);
      if (raw === null) continue;
      let host: unknown;
      try { host = JSON.parse(raw); } catch (err) {
        issue(issues, "TOOL_INVALID_HOST", rel(file), `Failed to parse host profile: ${(err as Error).message}`);
        continue;
      }
      validateHostProfile(host, hostId, rel(file), issues);
    }
  }

  // Zero-leak scan: the shared secret/network/personal-path contract WITHOUT
  // the forbidden software-term check, plus email / forbidden-port / PEM.
  scanPackLeakage(leakSources, issues, {
    scope: "global",
    extraDenylist: opts?.extraDenylist,
    checkForbiddenTerms: false,
    checkNetworkLeaks: true,
  });
  for (const { file, text } of leakSources) {
    if (EMAIL_RE.test(text)) issue(issues, "LEAK_EMAIL", file, `Detected plaintext email address in ${file}`);
    if (FORBIDDEN_PORT_RE.test(text)) issue(issues, "LEAK_FORBIDDEN_PORT", file, `Detected forbidden proxy port 7897 in ${file}`);
    if (PEM_HEADER_RE.test(text)) issue(issues, "LEAK_PRIVATE_KEY", file, `Detected PEM private key block in ${file}`);
  }
}
