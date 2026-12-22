import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { asString, readManifest } from "./bridge-fs.ts";
import type { EvolverBridgeOptions } from "./types.ts";

const JS = /\.[cm]?js$/i;
const BATCH = /\.(cmd|bat)$/i;
export const DEFAULT_TIMEOUT_MS = 30_000;

const PATH_ESCAPE = /[.*+?^${}()|[\]\\]/g;
/** Boundary-aware concrete-prefix replacement (separator/case variants), keeping the suffix. */
function replacePrivatePrefix(input: string, prefix: string, label: string): string {
  const norm = prefix.replace(/[\\/]+/g, "/").replace(/\/+$/, "");
  if (!norm) return input;
  const body = norm.split("/").map((part) => part.replace(PATH_ESCAPE, "\\$&")).join("[/\\\\]+");
  const re = new RegExp("(?<![\\w./\\\\-])" + body + "(?=$|[/\\\\\\s\"'()\\[\\]{},;:<>\uFF0C\u3002\uFF1B\uFF1A\uFF01\uFF1F\u3001])",
    process.platform === "win32" ? "gi" : "g");
  return input.replace(re, label);
}
// R2 supplement (dispatch 137-C): generic home directories for ANY user must be masked
// WHOLE, including unquoted paths whose username/segments contain spaces
// ("C:\Users\bob smith\My Docs\a.txt" must not leave "smith\My Docs\a.txt" behind).
const GENERIC_WIN_HOME_START = /[a-z]:[\\/]+Users[\\/]+/gi;
const GENERIC_POSIX_HOME_START = /(?<![\w./\\>-])\/+(?:home|Users)\/+/gi;
// R2 supplement: absolute paths OUTSIDE the data home (e.g. E:\私有目录\文件) must not
// survive in error text either. Text fields only — long display content keeps example
// paths (cleanBridgeContent does not enable this).
const WIN_ABS_START = /(?<![\w])[a-z]:[\\/](?![\\/])/gi;
const POSIX_ABS_START = /(?<![\w./\\>-])\/(?![\/\s])/gi;
// Hard boundaries end a path run. CJK is NOT a hard boundary inside segments
// (E:\私有目录\文件 must mask whole); it only stops the space-lookahead so actionable
// Chinese guidance after a space ("… 请检查权限") survives. R3: fullwidth punctuation
// （，。；：！？、）is a hard boundary too, so "…a.txt，请检查权限后重试" keeps its guidance.
const PATH_HARD_BOUNDARY = /["'<>()[\]{},;:|?*\r\n\uFF0C\u3002\uFF1B\uFF1A\uFF01\uFF1F\u3001]/;
const CJK = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/;
// R3: UNC (\\server\share) and extended-length (\\?\, \\?\UNC\) starts.
const UNC_START = /\\\\(?!\?)[^\\/\s"'<>:|?*]+[\\/]/g;
const EXTENDED_DRIVE_START = /\\\\\?[\\/][a-z]:[\\/]/gi;
const EXTENDED_UNC_START = /\\\\\?\\UNC[\\/][^\\/\s"'<>:|?*]+[\\/]/gi;
// R3: a quoted span whose content STARTS with an absolute path is masked whole up to the
// matching quote — spaces/CJK inside quotes no longer depend on the unquoted heuristic.
const QUOTED_PATH = /(['"])((?:[a-z]:[\\/]|\\\\\?\\UNC[\\/]|\\\\\?|[\\/]{2}[^\\/\s"'<>:|?*]+[\\/]|\/)[^'"]*)\1/gi;
const HOME_LIKE_START = /^(?:[a-z]:[\\/]+(?:Users|home)[\\/]|\/+(?:home|Users)\/)/i;

/**
 * Consume a path run starting at `start` (just after a recognized prefix). Segments may
 * contain spaces; a space continues the path only when a later space-delimited token
 * still looks path-like (contains a separator or a dot), so trailing sentence words
 * ("…a.txt now") and Chinese guidance ("… 请检查权限") are preserved. `greedy` (generic
 * home paths, always private) consumes the whole run up to a hard boundary instead.
 */
function pathRunEnd(text: string, start: number, greedy: boolean): number {
  let i = start;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "\\" || ch === "/") { i += 1; continue; }
    // R3: a drive colon inside a run (… 以及 D:\…) is part of a second path, not a
    // boundary; only non-drive colons terminate the run.
    if (ch === ":" && /[a-z]/i.test(text[i - 1] ?? "") && (text[i + 1] === "\\" || text[i + 1] === "/")) { i += 1; continue; }
    if (PATH_HARD_BOUNDARY.test(ch)) break;
    if (ch === " " || ch === "\t") {
      // Look ahead over the space-delimited run up to the next hard boundary.
      let j = i;
      while (j < text.length && !PATH_HARD_BOUNDARY.test(text[j]!)) j += 1;
      const run = text.slice(i, j);
      const tokens = run.split(/\s+/).filter(Boolean);
      if (tokens.length === 0) break;
      if (greedy) {
        // Generic home paths are always private: consume the whole run up to the next
        // hard boundary (R3: CJK username/segments included; when the boundary is unclear
        // we over-mask rather than leak). Fullwidth punctuation still protects guidance.
        i = j;
        continue;
      }
      // Conservative: a space continues the path up to the LAST token that still looks
      // path-like (separator or dot — CJK filename segments qualify). A run with no
      // path-like token is guidance ("… 请检查权限"), not a path continuation.
      let lastPathLike = -1;
      for (let k = 0; k < tokens.length; k += 1) {
        if (/[./\\]/.test(tokens[k]!)) lastPathLike = k;
      }
      if (lastPathLike < 0) break;
      let consumed = 0;
      for (let k = 0; k <= lastPathLike; k += 1) {
        const idx = run.indexOf(tokens[k]!, consumed);
        consumed = idx + tokens[k]!.length;
      }
      i += consumed;
      continue;
    }
    i += 1;
  }
  return i;
}

function maskPathRuns(text: string, starter: RegExp, label: string, greedy: boolean): string {
  let out = "";
  let cursor = 0;
  starter.lastIndex = 0;
  for (let m = starter.exec(text); m; m = starter.exec(text)) {
    const end = pathRunEnd(text, m.index + m[0].length, greedy);
    if (end <= m.index + m[0].length) continue;
    out += text.slice(cursor, m.index) + label;
    cursor = end;
    starter.lastIndex = end;
  }
  return out + text.slice(cursor);
}

/** R3: mask quoted absolute-path spans whole; content mode only masks home/source spans. */
function maskQuotedPaths(text: string, sources: string[], anyAbsolute: boolean): string {
  const normalized = sources.map((source) => source.replace(/[\\/]+/g, "/").replace(/\/+$/, "").toLowerCase());
  return text.replace(QUOTED_PATH, (whole, quote: string, content: string) => {
    const homeLike = HOME_LIKE_START.test(content);
    const flat = content.replace(/[\\/]+/g, "/").toLowerCase();
    const sourceLike = normalized.some((source) => source.length >= 3 &&
      (flat === source || flat.startsWith(source + "/")));
    if (!anyAbsolute && !homeLike && !sourceLike) return whole;
    return quote + (homeLike || sourceLike ? "<HOME>" : "<PATH>") + quote;
  });
}

/**
 * G3-133-AE-02 (dispatch 134-B): the unified private-path sanitizer for every
 * non-sensitive bridge error exit. Replaces the real OS home and any configured
 * private prefixes (cliPath / evolverHome) with `<HOME>`, and generic
 * `C:\Users\<name>` / `/home/<name>` / `/Users/<name>` forms (case and separator
 * variants) with `<HOME>/…`, so private paths / OS usernames never reach a front-end
 * error toast, an agent tool result or a console log. Useful suffixes are retained.
 */
export function redactPrivatePaths(value: string, paths: (string | undefined)[] = [], maskAbsolutePaths = false): string {
  if (!value) return value;
  let out = value;
  const prefixes = [...new Set([os.homedir(), ...paths]
    .filter((p): p is string => Boolean(p && p.trim().length >= 3)))];
  prefixes.sort((a, b) => b.length - a.length);
  // R3: quoted spans are masked WHOLE before concrete-prefix replacement, so a quoted
  // private path never loses its prefix first and leaks the in-quote suffix.
  out = maskQuotedPaths(out, prefixes, maskAbsolutePaths);
  for (const prefix of prefixes) out = replacePrivatePrefix(out, prefix, "<HOME>");
  out = maskPathRuns(out, GENERIC_WIN_HOME_START, "<HOME>", true);
  out = maskPathRuns(out, GENERIC_POSIX_HOME_START, "<HOME>", true);
  if (maskAbsolutePaths) {
    out = maskPathRuns(out, EXTENDED_DRIVE_START, "<PATH>", false);
    out = maskPathRuns(out, EXTENDED_UNC_START, "<PATH>", false);
    out = maskPathRuns(out, UNC_START, "<PATH>", false);
    out = maskPathRuns(out, WIN_ABS_START, "<PATH>", false);
    out = maskPathRuns(out, POSIX_ABS_START, "<PATH>", false);
  }
  return out;
}

export function cliFlag(flag: string, value: string | number | boolean): string {
  return flag + "=" + String(value);
}

function file(candidate: string, executable = false): boolean {
  try {
    const stat = fs.statSync(candidate);
    return stat.isFile() && (!executable || (stat.mode & 0o111) !== 0);
  } catch {
    return false;
  }
}

function expand(candidate: string): string {
  return /^~(?:[\\/]|$)/.test(candidate)
    ? path.resolve(os.homedir(), candidate.slice(2))
    : path.resolve(candidate);
}

export function resolveEvolverHome(override?: string): string {
  return override?.trim() || process.env.AGENT_EVOLVER_HOME || path.join(os.homedir(), ".agent-evolver");
}

export function resolveDataHome(override?: string): string {
  return expand(resolveEvolverHome(override));
}

export type CliResolution =
  | { ok: true; entry: string; kind: "js" | "bin"; nodeExecPath?: string }
  | { ok: false; error: string };

/** Resolve the selected CLI's version from disk without starting a process. */
export function coreVersion(home: string, cli: CliResolution): string | null {
  if (!cli.ok) return null;
  const cliEntry = unwrapWindowsCmdShim(cli.entry)?.entry ?? cli.entry;
  let entry = cliEntry;
  try { entry = fs.realpathSync(cliEntry); } catch { /* The CLI may have disappeared. */ }
  const runtime = readRuntime(home);
  if (runtime?.packageVersion) {
    let recordedEntry = path.resolve(runtime.cliEntryPath);
    try { recordedEntry = fs.realpathSync(recordedEntry); } catch { /* Stale runtime metadata. */ }
    if (!path.relative(recordedEntry, entry)) return runtime.packageVersion;
  }
  const dir = path.dirname(entry);
  return asString(readManifest(path.join(dir, "package.json"))?.version) ??
    asString(readManifest(path.join(dir, "..", "package.json"))?.version);
}

export function detectCoreVersion(opts: EvolverBridgeOptions): string | null {
  const home = resolveDataHome(opts.evolverHome);
  return coreVersion(home, resolveCliEntry(opts.cliPath, { evolverHome: home }));
}

function env(key: string, windows: boolean): string | undefined {
  if (!windows) return process.env[key];
  const name = Object.keys(process.env).sort().find((k) => k.toUpperCase() === key.toUpperCase());
  return name ? process.env[name] : undefined;
}

export interface CliDiscoveryOptions {
  evolverHome?: string;
  /** Explicit source checkout directories for development and tests only. */
  sourceModuleDirs?: readonly string[];
  pathEnv?: string;
  platform?: NodeJS.Platform;
  extraCandidates?: string[];
}

export function readRuntime(home: string): { cliEntryPath: string; nodeExecPath?: string; packageVersion?: string } | undefined {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(home, "private", "runtime.json"), "utf8"));
    if (data?.schemaVersion === 1 && typeof data.cliEntryPath === "string") {
      const nodeExecPath = typeof data.nodeExecPath === "string" ? expand(data.nodeExecPath) : undefined;
      return {
        cliEntryPath: data.cliEntryPath,
        nodeExecPath: nodeExecPath && file(nodeExecPath) ? nodeExecPath : undefined,
        packageVersion: typeof data.packageVersion === "string" ? data.packageVersion : undefined,
      };
    }
  } catch { /* absent or corrupt metadata */ }
}

function readHook(home: string): string | undefined {
  try {
    const hook = fs.readFileSync(path.join(home, "hooks", "agent-evolver-session-sync.mjs"), "utf8");
    const match = /^\s*const CLI_ENTRY\s*=\s*("(?:[^"\\\r\n]|\\.)*")\s*;?/m.exec(hook);
    if (match?.[1]) return JSON.parse(match[1]) as string;
  } catch { /* legacy hook is optional */ }
}

export function resolveCliEntry(overrideCliPath?: string, opts: CliDiscoveryOptions = {}): CliResolution {
  const home = resolveDataHome(opts.evolverHome);
  const windows = (opts.platform ?? process.platform) === "win32";
  const hit = (candidate?: string, executable = false): CliResolution | undefined => {
    if (!candidate?.trim()) return;
    const entry = expand(candidate);
    if (file(entry, executable)) return { ok: true, entry, kind: JS.test(entry) ? "js" : "bin" };
  };
  const explicit = overrideCliPath?.trim();
  // G3-133-AE-02: never echo the configured private directory; keep only the basename
  // for diagnosis (the full path can embed the OS username / private home).
  if (explicit) return hit(explicit) ?? { ok: false, error: "Configured cliPath does not exist or is not a file: <CLI_PATH>/" + path.basename(expand(explicit)) };
  const runtime = readRuntime(home);
  const entry = hit(runtime?.cliEntryPath);
  if (entry?.ok) return entry.kind === "js" && runtime?.nodeExecPath ? { ...entry, nodeExecPath: runtime.nodeExecPath } : entry;
  const hook = hit(readHook(home));
  if (hook) return hook;
  const managed = hit(path.join(home, "core", "dist", "cli.js"));
  if (managed?.ok) return runtime?.nodeExecPath ? { ...managed, nodeExecPath: runtime.nodeExecPath } : managed;

  for (const dir of opts.sourceModuleDirs ?? []) {
    for (const depth of [1, 2, 3]) {
      const found = hit(path.resolve(dir, ...Array<string>(depth).fill(".."), "dist", "cli.js"));
      if (found) return found;
    }
  }

  const pathEnv = opts.pathEnv ?? env("PATH", windows) ?? "";
  const delimiter = windows && pathEnv.includes(";") ? ";" : path.delimiter;
  const extensions = windows
    ? (env("PATHEXT", true) ?? ".COM;.EXE;.BAT;.CMD").split(";").map((ext) => ext.trim()).filter(Boolean)
    : [];
  const suffixes = [...new Set([...extensions.flatMap((ext) => [ext.toLowerCase(), ext]), ""])];
  for (const dir of pathEnv.split(delimiter).filter(Boolean)) {
    for (const suffix of suffixes) {
      const found = hit(path.join(dir.replace(/^"(.*)"$/, "$1"), "agent-evolver" + suffix), !windows);
      if (found) return found;
    }
  }
  const appData = env("APPDATA", true);
  const localAppData = env("LOCALAPPDATA", true);
  const fallback = windows
    ? [
      appData && path.join(appData, "npm", "agent-evolver.cmd"),
      localAppData && path.join(localAppData, "agent-evolver", "bin", "agent-evolver.cmd"),
      localAppData && path.join(localAppData, "agent-evolver", "dist", "cli.js"),
    ]
    : [path.join(os.homedir(), ".local", "bin", "agent-evolver"), "/usr/local/bin/agent-evolver"];
  for (const candidate of fallback) {
    const found = hit(candidate, !windows);
    if (found) return found;
  }
  for (const candidate of opts.extraCandidates ?? []) {
    const found = hit(candidate);
    if (found) return found;
  }
  return {
    ok: false,
    error: "未找到 agent-evolver CLI（已探测：显式路径、运行时元数据、旧版钩子、托管核心、PATH 与用户安装目录）。请初始化独立核心或在插件设置中指定存在的 CLI 路径。",
  };
}

/** Resolve known Windows Node launchers without passing arguments through cmd.exe. */
export function unwrapWindowsCmdShim(shim: string): { entry: string; command: string } | null {
  if (!BATCH.test(shim)) return null;
  try {
    const source = fs.readFileSync(shim, "utf8");
    const invocation = /(?:^|[&|])\s*@?"?(?:node(?:\.exe)?|%_prog%|(?:%~dp0|%dp0%)[\\/]?node(?:\.exe)?)"?\s+"(?:%~dp0|%dp0%)[\\/]?((?:node_modules|\.\.)[\\/][^"\r\n]+\.[cm]?js)"\s+%\*/gim;
    if (/^rem agent-evolver-managed-shim\r?$/im.test(source)) {
      const launch = /^"([^"\r\n]+)" "([^"\r\n]+)" %\*\r?$/m.exec(source);
      if (launch) {
        const [, rawCommand, rawEntry] = launch;
        const command = rawCommand!.replaceAll("%%", "%");
        const entry = rawEntry!.replaceAll("%%", "%");
        if (path.isAbsolute(command) && path.isAbsolute(entry) && JS.test(entry) && file(command) && file(entry)) {
          return { entry, command };
        }
      }
    }
    const dir = path.dirname(shim);
    for (const match of source.matchAll(invocation)) {
      const entry = path.resolve(dir, match[1]!.replace(/\\/g, "/"));
      if (file(entry)) {
        const localNode = path.join(dir, "node.exe");
        return { entry, command: file(localNode) ? localNode : process.execPath };
      }
    }
  } catch { /* a non-npm wrapper goes through cmd.exe */ }
  return null;
}

const CMD_META = /[()[\]%!^"\x60<>&|;, *?\t]/g;

function quoteNative(arg: string): string {
  return '"' + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1") + '"';
}

/** Exported for the cross-implementation consistency test against
 * src/utils/windows-batch.mjs; runtime behavior is unchanged. */
export function batchLine(script: string, args: string[]): string {
  if ([script, ...args].some((arg) => /[\0\r\n]/.test(arg))) {
    throw new Error("Windows 批处理参数不能包含换行或空字符");
  }
  if ([script, ...args].some((arg) => arg.includes("!"))) {
    throw new Error("Windows 批处理参数不能包含 '!'（延迟展开会经批处理包装改写它）；请改用标准输入或直接指向 .exe/.js 入口");
  }
  // Protect argv both from cmd.exe /c and from a batch wrapper forwarding %*.
  const escape = (arg: string) => arg.replace(CMD_META, "^$&");
  const line = [escape(script), ...args.map((arg) => escape(escape(quoteNative(arg))))].join(" ");
  if (line.length > 8000) throw new Error("Windows 批处理参数过长，请直接配置 JavaScript CLI 路径");
  return '"' + line + '"';
}

/** Single cmd.exe switch set, byte-identical to src/utils/windows-batch.mjs. */
export const CMD_SWITCHES = ["/d", "/s", "/v:off", "/c"];

/** Complete cmd.exe argv for a batch script + arguments (flags + escaped line). */
export function cmdInvocation(script: string, args: string[]): string[] {
  return [...CMD_SWITCHES, batchLine(script, args)];
}

export function resolveCliInvocation(args: string[], opts: EvolverBridgeOptions) {
  const resolution = resolveCliEntry(opts.cliPath, { evolverHome: opts.evolverHome });
  if (!resolution.ok) throw new Error(resolution.error);
  const { entry, kind } = resolution;
  const batch = process.platform === "win32" && BATCH.test(entry);
  const shim = batch ? unwrapWindowsCmdShim(entry) : null;
  const useCmd = batch && !shim;
  const command = shim?.command ?? (useCmd ? env("ComSpec", true) || "cmd.exe" : kind === "js" ? (resolution.nodeExecPath ?? process.execPath) : entry);
  const argv = shim
    ? [shim.entry, ...args]
    : useCmd ? cmdInvocation(entry, args)
    : kind === "js" ? [entry, ...args] : args;
  return { command, argv, entry: resolution.entry, launchedEntry: shim?.entry ?? resolution.entry, windowsVerbatimArguments: useCmd };
}

export function runCliJson<T = unknown>(args: string[], opts: EvolverBridgeOptions = {}): Promise<T> {
  return runCli(args, opts, (stdout) => JSON.parse(stdout) as T);
}

export function runCliQuiet(args: string[], opts: EvolverBridgeOptions = {}): Promise<void> {
  return runCli(args, { ...opts, allowNonZeroJson: false }, () => {});
}

const IS_WINDOWS = process.platform === "win32";
const MAX_BUFFER_BYTES = 16 * 1024 * 1024;

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}

function signalGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  try { return process.kill(-pid, signal); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

/** fix-51d G4-01 (Layer A): one row of `ps -eo pid=,ppid=,pgid=`. */
export interface PosixProcRow { pid: number; ppid: number; pgid: number; }

/**
 * Pure parser for `ps -eo pid=,ppid=,pgid=` output. Skips blank/malformed lines
 * and non-positive PIDs. Exported for host-independent unit tests.
 */
export function parsePosixPsTable(text: string): PosixProcRow[] {
  const rows: PosixProcRow[] = [];
  for (const line of text.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/).filter(Boolean);
    if (parts.length < 3) continue;
    const pid = Number(parts[0]);
    const ppid = Number(parts[1]);
    const pgid = Number(parts[2]);
    if (!Number.isInteger(pid) || !Number.isInteger(ppid) || !Number.isInteger(pgid)) continue;
    if (pid <= 0) continue;
    rows.push({ pid, ppid, pgid });
  }
  return rows;
}

/** Distinct kill targets: PGIDs (descendant groups first, root group last) + fallback PIDs. */
export interface PosixTreeTargets { pgids: number[]; pids: number[]; }

/**
 * Pure BFS over the ppid chain: collect rootPid and ALL descendants, including
 * detached grandchildren that lead their OWN process groups (reachable only via
 * the parent->child ppid link, never via -rootPid). Safety: never target pid <= 1,
 * selfPid, or selfPgid (the caller's own group), so a tree kill can never signal
 * the plugin process itself. Exported for host-independent unit tests.
 */
export function collectPosixTree(rows: PosixProcRow[], rootPid: number, selfPid: number, selfPgid: number): PosixTreeTargets {
  const rowByPid = new Map<number, PosixProcRow>();
  const childrenByParent = new Map<number, number[]>();
  for (const row of rows) {
    rowByPid.set(row.pid, row);
    const siblings = childrenByParent.get(row.ppid) ?? [];
    siblings.push(row.pid);
    childrenByParent.set(row.ppid, siblings);
  }
  const descendants: number[] = [];
  const seen = new Set<number>([rootPid]);
  const queue: number[] = [rootPid];
  while (queue.length) {
    const current = queue.shift()!;
    for (const child of childrenByParent.get(current) ?? []) {
      if (seen.has(child)) continue;
      seen.add(child);
      descendants.push(child);
      queue.push(child);
    }
  }
  const pgids: number[] = [];
  const addPgid = (pgid: number) => {
    if (pgid <= 1 || pgid === selfPgid || pgids.includes(pgid)) return;
    pgids.push(pgid);
  };
  // Descendant groups first (so detached grandchildren are signalled before the
  // root group), then the root's own group.
  for (const pid of descendants) {
    const row = rowByPid.get(pid);
    if (row) addPgid(row.pgid);
  }
  const rootRow = rowByPid.get(rootPid);
  if (rootRow) addPgid(rootRow.pgid);
  const pids = [rootPid, ...descendants].filter((pid) => pid > 1 && pid !== selfPid);
  return { pgids, pids };
}

/**
 * Snapshot the live descendant tree of `pid` via a short-timeout `ps` BEFORE any
 * signal is sent (while the ppid chain is still intact). Returns null on any ps
 * failure so the caller falls back to the plain -pid group kill. Zero third-party
 * deps: node:child_process spawnSync only.
 */
export function posixTreeTargets(pid: number): PosixTreeTargets | null {
  let text: string;
  try {
    const result = spawnSync("ps", ["-eo", "pid=,ppid=,pgid="], { encoding: "utf8", timeout: 2_000, windowsHide: true });
    if (result.status !== 0 || typeof result.stdout !== "string") return null;
    text = result.stdout;
  } catch {
    return null;
  }
  const rows = parsePosixPsTable(text);
  const selfRow = rows.find((row) => row.pid === process.pid);
  // Without our own row we cannot exclude our own group safely: fall back.
  if (!selfRow) return null;
  return collectPosixTree(rows, pid, process.pid, selfRow.pgid);
}

/** Signal every collected PGID (descendant groups first) and fallback PID, then the root group. */
export function signalPosixTargets(targets: PosixTreeTargets | null, pid: number, signal: NodeJS.Signals): void {
  if (targets) {
    for (const pgid of targets.pgids) { try { process.kill(-pgid, signal); } catch { /* gone / not a leader */ } }
    for (const target of targets.pids) { try { process.kill(target, signal); } catch { /* already gone */ } }
  }
  try { signalGroup(pid, signal); } catch { /* already gone */ }
}

/** Whole-process-tree kill (the stopTree pattern from core-lifecycle.ts).
 *  Kept inline so this module stays standalone: its runtime imports must remain
 *  node:* and relative siblings only (account-marks isolation contract). */
async function killTree(pid: number): Promise<void> {
  if (IS_WINDOWS) {
    const systemRoot = process.env.SystemRoot;
    const taskkill = systemRoot ? path.join(systemRoot, "System32", "taskkill.exe") : "taskkill.exe";
    await new Promise<void>((resolve) => {
      const killer = spawn(taskkill, ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      const timer = setTimeout(() => {
        try { killer.kill(); } catch { /* The direct-child fallback below still runs. */ }
        killer.unref();
        resolve();
      }, 5_000);
      killer.once("error", () => { clearTimeout(timer); resolve(); });
      killer.once("close", () => { clearTimeout(timer); resolve(); });
    });
    const deadline = Date.now() + 1_000;
    while (pidAlive(pid) && Date.now() < deadline) await delay(40);
    if (pidAlive(pid)) { try { process.kill(pid, "SIGKILL"); } catch { /* Already gone. */ } }
    return;
  }
  try {
    // fix-51d G4-01: the child leads its own process group, but a runner it spawns
    // may itself be detached (its OWN group) — signalling -pid alone would NOT reach
    // that grandchild. Snapshot the full descendant tree via ps while the ppid chain
    // is intact, then signal every collected PGID (descendant groups first) + PID.
    const targets = posixTreeTargets(pid);
    signalPosixTargets(targets, pid, "SIGTERM");
    let deadline = Date.now() + 1_500;
    while (pidAlive(pid) && Date.now() < deadline) await delay(40);
    // If the root is still alive, rescan to catch descendants spawned during the
    // grace window, then escalate every target to SIGKILL.
    const rescan = pidAlive(pid) ? posixTreeTargets(pid) : null;
    signalPosixTargets(rescan ?? targets, pid, "SIGKILL");
    deadline = Date.now() + 1_000;
    while (pidAlive(pid) && Date.now() < deadline) await delay(40);
  } catch {
    try { process.kill(pid, "SIGKILL"); } catch { /* Already gone. */ }
  }
}

async function runCli<T>(args: string[], opts: EvolverBridgeOptions, decode: (stdout: string) => T): Promise<T> {
  const { command, argv, windowsVerbatimArguments } = resolveCliInvocation(args, opts);
  if (windowsVerbatimArguments) {
    // Non-npm batch wrapper: force the UTF-8 code page so Chinese stderr is not
    // GBK-garbled. `>nul` keeps chcp's own output out of the stdout JSON stream.
    const line = argv[argv.length - 1]!;
    argv[argv.length - 1] = '"chcp 65001 >nul & ' + line.slice(1, -1) + '"';
  }
  const childEnv: NodeJS.ProcessEnv = { ...process.env, AGENT_EVOLVER_TRIGGER: opts.trigger ?? "paseo" };
  if (opts.evolverHome?.trim() || process.env.AGENT_EVOLVER_HOME) childEnv.AGENT_EVOLVER_HOME = resolveDataHome(opts.evolverHome);
  return new Promise<T>((resolve, reject) => {
    const child = spawn(command, argv, {
      env: childEnv,
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments,
      detached: !IS_WINDOWS,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let stopped: "timeout" | "abort" | "overflow" | undefined;
    let stopping: Promise<void> | undefined;
    let spawnError: NodeJS.ErrnoException | undefined;
    let exitCode: number | null = null;
    let exitSignal: NodeJS.Signals | null = null;
    let exited = false;
    let settled = false;
    let drainTimer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      clearTimeout(timer);
      clearTimeout(drainTimer);
      opts.signal?.removeEventListener("abort", onAbort);
    };
    const guardPipeDrain = () => {
      if (!exited || !stopped || drainTimer) return;
      // Descendants may hold the inherited pipes after the child exits; once the
      // tree kill finishes, close the streams so the failure is reported promptly.
      drainTimer = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        void finalize();
      }, 500);
    };
    const stop = (reason: NonNullable<typeof stopped>) => {
      if (stopped) return;
      stopped = reason;
      // PL-F1: timeout/abort must terminate the WHOLE tree, not just the direct
      // child — an orphaned LLM runner grandchild could keep writing/publishing.
      if (child.pid !== undefined) stopping ??= killTree(child.pid);
      else { try { child.kill(); } catch { /* Spawn already failed. */ } }
      guardPipeDrain();
    };
    const onAbort = () => stop("abort");
    const timer = setTimeout(() => stop("timeout"), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    if (opts.signal?.aborted) stop("abort");

    const finalize = async () => {
      if (settled) return;
      settled = true;
      cleanup();
      // Report only after the tree kill settles, so callers can rely on the
      // descendants being gone when the failure surfaces.
      await stopping?.catch(() => { /* The original failure still owns the result. */ });
      const stdout = Buffer.concat(stdoutChunks, stdoutBytes).toString("utf8");
      const stderr = Buffer.concat(stderrChunks, stderrBytes).toString("utf8");
      const failure: { code: number | string | null; signal: string | null; killed: boolean } | null =
        stopped ? { code: null, signal: "SIGTERM", killed: true }
        : spawnError ? { code: spawnError.code ?? null, signal: null, killed: false }
        : exitSignal ? { code: null, signal: exitSignal, killed: false }
        : exitCode !== 0 ? { code: exitCode, signal: null, killed: false }
        : null;
      const mayParse = !failure || (opts.allowNonZeroJson && typeof failure.code === "number" && !failure.killed && !failure.signal &&
        (opts.sensitiveStdin === undefined || opts.parseNonZeroStdout === true));
      if (mayParse) {
        try {
          resolve(decode(stdout));
          return;
        } catch {
          if (!failure) {
            reject(new Error("无法解析 agent-evolver " + (args[0] ?? "") + " 的 JSON 输出"));
            return;
          }
        }
      }
      // Node's default message includes the complete argv (configuration can be private).
      const rawDetail = opts.signal?.aborted ? "执行已取消" : (opts.sensitiveStdin === undefined ? stderr.trim() : "") ||
        (failure?.killed ? "执行超时" : "退出码 " + String(failure?.code ?? "未知"));
      // G3-133-AE-02: raw CLI stderr can embed private home paths / OS usernames; route
      // every non-sensitive failure detail through the unified private-path sanitizer.
      // R1-2 (dispatch 137-C rework): resolve unconditionally so an AGENT_EVOLVER_HOME-only
      // data home (opts.evolverHome empty) is redacted too, not passed as undefined.
      const detail = redactPrivatePaths(rawDetail, [opts.cliPath, resolveDataHome(opts.evolverHome)]);
      reject(new Error("agent-evolver " + (args[0] ?? "") + " 执行失败：" + detail));
    };

    child.stdout.on("data", (chunk: Buffer) => {
      if (stopped) return;
      stdoutBytes += chunk.length;
      if (stdoutBytes > MAX_BUFFER_BYTES) stop("overflow");
      else stdoutChunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stopped) return;
      stderrBytes += chunk.length;
      if (stderrBytes > MAX_BUFFER_BYTES) stop("overflow");
      else stderrChunks.push(chunk);
    });
    child.once("error", (error: NodeJS.ErrnoException) => { spawnError = error; });
    child.once("exit", (code, signal) => {
      exited = true;
      exitCode = code;
      exitSignal = signal;
      guardPipeDrain();
    });
    child.once("close", () => { void finalize(); });
    child.stdin.on("error", () => { /* The operation result owns early child exits. */ });
    child.stdin.end(opts.sensitiveStdin);
  });
}
