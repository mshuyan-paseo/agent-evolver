import type { ExecFileSyncOptions } from "node:child_process";
import { Worker } from "node:worker_threads";
import crypto from "node:crypto";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { getEnvCaseInsensitive, isWindows } from "./platform.js";
import {
  parentDeathDetected,
  readPsSync,
  terminateSync,
  type Outcome,
  type Target,
} from "../generated/tree-termination.js";
import fs from "node:fs";
import path from "node:path";
import { quoteWindowsNativeArg, windowsCmdInvocation, CMD_SWITCHES, withUtf8CodePageLine } from "./windows-batch.mjs";

// Dispatch 229-2: the eval'd worker requires the SAME compiled canonical module as the plugin
// (paseo-plugin/shared/tree-termination.ts -> scripts/sync-tree-termination.mjs -> src/generated).
const TREE_TERMINATION_PATH = fileURLToPath(new URL("../generated/tree-termination.js", import.meta.url));

// SharedArrayBuffer relay layout for the root worker -> main-thread fallback (append-only, bounded in memory).
export const WORKER_TARGETS_MAX_ENTRIES = 64;
export const WORKER_TARGET_COUNT_SLOT = 5;
export const WORKER_TARGET_PID_BASE = 6;
export const WORKER_TARGET_PGID_BASE = WORKER_TARGET_PID_BASE + WORKER_TARGETS_MAX_ENTRIES;
export const WORKER_TARGET_START_LOW_BASE = WORKER_TARGET_PGID_BASE + WORKER_TARGETS_MAX_ENTRIES;
export const WORKER_TARGET_START_HIGH_BASE = WORKER_TARGET_START_LOW_BASE + WORKER_TARGETS_MAX_ENTRIES;
export const WORKER_TARGET_OVERFLOW_SLOT = WORKER_TARGET_START_HIGH_BASE + WORKER_TARGETS_MAX_ENTRIES;
export const WORKER_CONTROL_WORDS = WORKER_TARGET_OVERFLOW_SLOT + 1;

/** Decode the worker-published append-only target relay. Overflow/partial entries are never reported complete. */
export function decodeWorkerTargetRelay(state: ArrayLike<number>): { targets: Target[]; complete: boolean } {
  if (!state || state.length < WORKER_CONTROL_WORDS) return { targets: [], complete: false };
  const rawCount = Atomics.load(state as Int32Array, WORKER_TARGET_COUNT_SLOT);
  if (!Number.isInteger(rawCount) || rawCount < 0 || rawCount > WORKER_TARGETS_MAX_ENTRIES) return { targets: [], complete: false };
  const targets: Target[] = [];
  for (let i = 0; i < rawCount; i += 1) {
    const pid = Atomics.load(state as Int32Array, WORKER_TARGET_PID_BASE + i);
    const pgid = Atomics.load(state as Int32Array, WORKER_TARGET_PGID_BASE + i);
    const low = Atomics.load(state as Int32Array, WORKER_TARGET_START_LOW_BASE + i) >>> 0;
    const high = Atomics.load(state as Int32Array, WORKER_TARGET_START_HIGH_BASE + i);
    if (!(pid > 1) || !(pgid > 0) || high < 0) return { targets, complete: false };
    targets.push({ pid, pgid, start: high * 4294967296 + low });
  }
  const complete = Atomics.load(state as Int32Array, WORKER_TARGET_OVERFLOW_SLOT) === 0;
  return { targets, complete };
}

/**
 * [246-R85 建议-3] Main-thread fallback verdict: an incomplete/overflowed SAB relay can NEVER
 * report confirmed success, even if the best-effort termination of the partial targets returned
 * ok. Otherwise preserve the synchronous driver's explicit Unconfirmed reason.
 */
export function relayTerminationFailure(complete: boolean, outcome: Outcome): string | undefined {
  if (!complete) return "relay_incomplete";
  return outcome.ok ? undefined : outcome.reason;
}

export { quoteWindowsCmdArg } from "./windows-batch.mjs";

interface ExecutableOptions {
  pathEnv?: string;
  platform?: NodeJS.Platform;
  pathExt?: string;
  /** Effective environment for PATH/PATHEXT and %VAR% expansion; defaults to process.env. */
  env?: NodeJS.ProcessEnv;
}

const BATCH_EXTENSION = /\.(?:cmd|bat)$/i;
const JS_EXTENSION = /\.[cm]?js$/i;

function isFile(candidate: string, executable = false): boolean {
  try {
    const stat = fs.statSync(candidate);
    return stat.isFile() && (!executable || (stat.mode & 0o111) !== 0);
  } catch {
    return false;
  }
}

export function findExecutable(cmd: string, opts?: ExecutableOptions): string | null {
  if (!cmd) return null;
  const platform = opts?.platform ?? process.platform;
  const windows = isWindows(platform);
  const env = opts?.env ?? process.env;
  const extensions = windows
    ? (opts?.pathExt ?? getEnvCaseInsensitive(env, "PATHEXT", platform) ?? ".COM;.EXE;.BAT;.CMD")
      .split(";").map((ext) => ext.trim()).filter(Boolean)
    : [];
  const hasExtension = extensions.some((ext) => cmd.toLowerCase().endsWith(ext.toLowerCase()));
  const direct = /[/\\]/.test(cmd);
  const variants = windows && !hasExtension
    ? extensions.flatMap((ext) => isWindows() ? [ext] : [ext, ext.toLowerCase()])
    : [];
  const suffixes = direct ? ["", ...variants] : [...variants, ""];
  const pathEnv = opts?.pathEnv ?? getEnvCaseInsensitive(env, "PATH", platform);
  // Accept a Windows PATH on non-Windows hosts when testing lookup.
  const delimiter = windows && pathEnv?.includes(";") ? ";" : path.delimiter;
  const directories = direct ? [""] : pathEnv?.split(delimiter) ?? [];
  for (const dir of directories) {
    // A REG_SZ user Path can reach scheduled tasks with literal %VAR% entries.
    // Expand once against the effective env; never recurse into expanded values.
    const expanded = windows
      ? dir.replace(/%([^%]+)%/g, (match, name: string) => getEnvCaseInsensitive(env, name, platform) ?? match)
      : dir;
    const base = path.resolve(expanded.replace(/^"(.*)"$/, "$1"), cmd);
    for (const ext of suffixes) {
      const candidate = base + ext;
      if (isFile(candidate, !windows && !direct)) return candidate;
    }
  }
  return null;
}

export function commandExists(cmd: string): boolean {
  return findExecutable(cmd) !== null;
}

interface CliInvocation {
  command: string;
  prefixArgs: string[];
  viaShell: boolean;
}

export function unwrapWindowsCmdShim(cmdPath: string): CliInvocation {
  if (BATCH_EXTENSION.test(cmdPath)) {
    try {
      const script = fs.readFileSync(cmdPath, "utf8");
      // npm cmd-shim uses %~dp0 or a local %dp0% variable. Match the
      // actual Node call, not paths found in comments or echoes.
      const entry = /(?:^|[&|])\s*@?"?(?:node(?:\.exe)?|%_prog%|(?:%~dp0|%dp0%)[\\/]?node(?:\.exe)?)"?\s+"(?:%~dp0|%dp0%)[\\/]?(node_modules[\\/][^"\r\n]+\.[cm]?js)"\s+%\*/gim;
      for (const match of script.matchAll(entry)) {
        const js = path.resolve(path.dirname(cmdPath), match[1]!.replace(/\\/g, "/"));
        if (isFile(js)) return { command: process.execPath, prefixArgs: [js], viaShell: false };
      }
    } catch {
      // Non-npm batch wrappers (including unreadable shims) go through cmd.exe.
    }
    return {
      command: process.env.ComSpec || "cmd.exe",
      prefixArgs: [...CMD_SWITCHES, cmdPath],
      viaShell: true,
    };
  }
  if (JS_EXTENSION.test(cmdPath)) {
    return { command: process.execPath, prefixArgs: [cmdPath], viaShell: false };
  }
  return { command: cmdPath, prefixArgs: [], viaShell: false };
}

export interface ExecCliSyncOptions extends ExecFileSyncOptions, ExecutableOptions {
  /** Use these stdin arguments for a batch shim, long prompt, or option-like prompt. */
  windowsPrompt?: { text: string; stdinArgs?: string[] };
  /**
   * A pre-aborted signal fails fast with AbortError. Like Node's own sync exec
   * APIs, a running synchronous call blocks its thread's event loop, so an abort
   * raised on that same thread cannot be observed mid-flight; an abort stored
   * from another thread before/while the worker runs IS honored (tree kill).
   */
  signal?: AbortSignal;
  /**
   * fix-51d G4-01 (Layer B): internal test hook overriding how the supervision loop
   * reads the current ppid (defaults to process.ppid). Lets a unit test simulate the
   * parent process dying mid-run without actually killing a real parent. POSIX-only
   * effect; ignored on Windows (taskkill /T needs no ppid supervision).
   */
  getPpid?: () => number;
  /**
   * fix-65d R2-G4-01 test-only hooks (no production effect; defaults unchanged).
   * `__testDelayAfterSpawnMs` blocks the worker between fork and the pid handshake
   * to reproduce a stalled uv_spawn; `__testHeartbeatStaleMs` shortens the main
   * loop's heartbeat-staleness threshold so a regression can trigger the real
   * unresponsive-abandon path quickly. Mirrors the existing getPpid test hook.
   */
  __testDelayAfterSpawnMs?: number;
  __testHeartbeatStaleMs?: number;
}

/**
 * Plan the actual transport without executing it. The audit and the runner
 * use exactly the same argument quoting, stdin routing and Windows limits.
 */
export function planCliInvocation(
  executable: string,
  args: string[],
  windowsPrompt?: ExecCliSyncOptions["windowsPrompt"],
  platform = process.platform,
): { command: string; args: string[]; viaShell: boolean; input?: string } {
  const { command, prefixArgs, viaShell } = unwrapWindowsCmdShim(executable);
  let input: string | undefined;
  if (windowsPrompt?.stdinArgs &&
      (viaShell || windowsPrompt.text.length > 6000 || windowsPrompt.text.startsWith("-"))) {
    args = windowsPrompt.stdinArgs;
    input = windowsPrompt.text;
  }

  if (viaShell) {
    if (windowsPrompt && !windowsPrompt.stdinArgs) {
      throw new Error("A prompt cannot be passed safely through a Windows batch wrapper; provide stdinArgs (stdin) or point directly at the .exe/.js entry");
    }
    const script = prefixArgs.at(-1)!;
    // Shared cmd argv constructor: /d /s /v:off /c + double-layer escaped line.
    return { command, args: windowsCmdInvocation(script, args), viaShell, input };
  }
  const fullArgs = [...prefixArgs, ...args];
  if (isWindows(platform) &&
      [command, ...fullArgs].map(quoteWindowsNativeArg).join(" ").length >= 32767) {
    throw new Error("Arguments exceed the Windows native command-line limit");
  }
  return { command, args: fullArgs, viaShell, input };
}

/**
 * EN-E2: decode child output bytes for diagnostics. UTF-8 first; when the text
 * contains replacement characters (the signature of a GBK/ANSI code page on
 * zh-CN Windows), retry with TextDecoder("gbk") and prefer it when it decodes
 * cleanly. Node >= 24 ships full ICU, so "gbk" is available; the try/catch keeps
 * stripped-ICU builds working (utf8 fallback). Never throws.
 */
export function decodeDiagnosticBytes(bytes: Buffer): string {
  const utf8 = bytes.toString("utf8");
  if (!utf8.includes("\uFFFD")) return utf8;
  try {
    const gbk = new TextDecoder("gbk").decode(bytes);
    if (!gbk.includes("\uFFFD")) return gbk;
  } catch { /* ICU without gbk support: keep the utf8 interpretation. */ }
  return utf8;
}

// ---------------------------------------------------------------------------
// EN-E1: whole-process-tree termination for the synchronous CLI executor.
//
// execFileSync's timeout/kill only terminates the DIRECT child: under a Windows
// cmd.exe batch wrapper the node grandchild (the actual LLM runner) survives as
// an orphan and keeps consuming quota/writing files. The executor below keeps
// the exact execCliSync contract (synchronous string return, execFileSync-shaped
// errors) but runs the child from a dedicated worker thread so a timer can kill
// the WHOLE tree while the calling thread blocks:
//   - Dispatch 229-2: the worker calls terminateAsync from the single shared
//     paseo-plugin/shared/tree-termination.ts (copied to src/generated/tree-termination.ts).
//     Windows uses async taskkill /PID <pid> /T /F; POSIX spawns detached and captures the
//     full process-table closure (root row + root-group members, append-only descendant BFS),
//     then drives the pure engine SIGTERM -> 1500ms grace -> idempotent SIGKILL -> confirmed exit.
//     Targets reach the main thread append-only through the SAB relay. The worker's supervision
//     loop aborts on parent death (ppid re-parenting), so a plugin crash/SIGKILL cannot orphan
//     the runner. Only the main-thread last-resort fallback uses terminateSync on the same engine.
// The main thread waits with Atomics.wait (same primitive as utils/lock.ts) and
// supervises the worker with a heartbeat + hard deadline so a dead worker can
// never hang the caller; on supervision failure it best-effort kills the tree.
// ---------------------------------------------------------------------------

const EXEC_WORKER_SOURCE = `
"use strict";
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const { workerData } = require("node:worker_threads");
const command = workerData.command;
const args = workerData.args;
const opts = workerData.opts;
// Int32 slots: 0=state (0 running, 1 result ready, 2 fatal), 1=heartbeat,
// 2=child pid, 3=abort flag, 4=spawning flag, 5=published target count (0..64),
// 6..69 pid, 70..133 pgid, 134..197 start low32, 198..261 start high32, 262=relay overflow.
const state = new Int32Array(workerData.sab);
const windows = process.platform === "win32";
const killSignal = typeof opts.killSignal === "string" && opts.killSignal ? opts.killSignal : "SIGTERM";
const TARGET_MAX = 64;
const TARGET_COUNT_SLOT = 5;
const TARGET_PID_BASE = 6;
const TARGET_PGID_BASE = 70;
const TARGET_START_LOW_BASE = 134;
const TARGET_START_HIGH_BASE = 198;
const TARGET_OVERFLOW_SLOT = 262;
// The single termination implementation is compiled from src/generated/tree-termination.ts.
const tree = require(workerData.treeTerminationPath);
let finished = false;
let timer = null;
let abortPoll = null;
let pendingResult = null;
let terminationStarted = false;
let terminationOutcome = null;
let terminationReason = null;
let childRef = null;
const chunks = { stdout: [], stderr: [] };
const heartbeat = setInterval(() => { Atomics.add(state, 1, 1); }, 500);
function decode(buf) {
  const utf8 = buf.toString("utf8");
  if (!utf8.includes(String.fromCharCode(0xFFFD))) return utf8;
  try { const gbk = new TextDecoder("gbk").decode(buf); if (!gbk.includes(String.fromCharCode(0xFFFD))) return gbk; } catch (e) {}
  return utf8;
}
function abortErrorResult(stdout, stderr) {
  return { ok: false, error: { message: "The operation was aborted", name: "AbortError", code: "ABORT_ERR", status: null, signal: killSignal, stdout: stdout, stderr: stderr } };
}
function publishTargets(added) {
  if (!Array.isArray(added)) return;
  for (let i = 0; i < added.length; i += 1) {
    const target = added[i];
    const count = Atomics.load(state, TARGET_COUNT_SLOT);
    if (count < 0 || count >= TARGET_MAX) { Atomics.store(state, TARGET_OVERFLOW_SLOT, 1); continue; }
    const low = target.start >>> 0;
    const high = Math.floor(target.start / 4294967296);
    // Fields first, count last: main reads only entries below the observed count.
    Atomics.store(state, TARGET_PID_BASE + count, target.pid | 0);
    Atomics.store(state, TARGET_PGID_BASE + count, target.pgid | 0);
    Atomics.store(state, TARGET_START_LOW_BASE + count, low | 0);
    Atomics.store(state, TARGET_START_HIGH_BASE + count, high | 0);
    Atomics.store(state, TARGET_COUNT_SLOT, count + 1);
  }
}
function finalize(result) {
  if (finished) return;
  finished = true;
  clearInterval(heartbeat);
  if (timer) { clearTimeout(timer); timer = null; }
  if (abortPoll) { clearInterval(abortPoll); abortPoll = null; }
  try { fs.writeFileSync(workerData.resultFile, JSON.stringify(result)); Atomics.store(state, 0, 1); }
  catch (e) { Atomics.store(state, 0, 2); }
  Atomics.notify(state, 0);
}
function markUnconfirmed(result, outcome) {
  if (result && result.ok === false && result.error) {
    const reason = outcome && outcome.reason ? String(outcome.reason) : "termination_error";
    result.error.message = String(result.error.message || "") + "；未能确认进程树已终止（" + reason + "）";
    result.error.terminationUnconfirmed = true;
    result.error.terminationReason = reason;
  }
  return result;
}
// Dispatch 246-R85 [必修-2]: synthesize the ORIGINAL trigger failure when terminateAsync reaches
// Unconfirmed while the root is still alive and may never emit close. Category is taken from the
// first stop reason (timeout/abort/overflow), never only from whichever flag happens to be set last.
function triggerFailureResult(reason) {
  const stdout = Buffer.concat(chunks.stdout).toString("utf8");
  const stderr = decode(Buffer.concat(chunks.stderr));
  if (reason === "abort") return abortErrorResult(stdout, stderr);
  if (reason === "timeout") {
    return { ok: false, error: { message: "spawnSync " + command + " ETIMEDOUT", code: "ETIMEDOUT", killed: true, status: null, signal: killSignal, stdout: stdout, stderr: stderr } };
  }
  if (reason === "overflow") {
    return { ok: false, error: { message: "spawnSync " + command + " ENOBUFS", code: "ENOBUFS", killed: true, status: null, signal: killSignal, stdout: stdout, stderr: stderr } };
  }
  return { ok: false, error: { message: "spawnSync " + command + " terminated before producing a result", status: null, signal: null, stdout: stdout, stderr: stderr } };
}
function finish(result) {
  if (finished || pendingResult) return;
  // A stop was requested: never finalize before the single async termination driver reaches a terminal outcome.
  if (terminationStarted && terminationOutcome === null) { pendingResult = result; return; }
  if (terminationOutcome && terminationOutcome.ok === false) result = markUnconfirmed(result, terminationOutcome);
  finalize(result);
}
function settleTermination(outcome) {
  if (finished) return;
  terminationOutcome = outcome && typeof outcome.ok === "boolean" ? outcome : { ok: false, reason: "termination_error" };
  if (pendingResult) {
    const result = pendingResult;
    pendingResult = null;
    finish(result);
    return;
  }
  // Unconfirmed is terminal even without a child close: write the explicit structured error now.
  // A later close/error is ignored by finished/pendingResult single-write guards. A confirmed
  // outcome with no pendingResult still waits for the real close to deliver normal output.
  if (terminationOutcome.ok === false) finish(triggerFailureResult(terminationReason));
}
function startTermination(reason) {
  if (terminationStarted) return;
  terminationStarted = true;
  terminationReason = reason;
  const pid = childRef && typeof childRef.pid === "number" ? childRef.pid : 0;
  if (pid <= 0) { settleTermination({ ok: false, reason: "relay_incomplete" }); return; }
  try {
    const running = tree.terminateAsync(pid, { reason: reason, onAppend: publishTargets });
    running.then(function (outcome) {
      settleTermination(outcome);
    }, function () {
      settleTermination({ ok: false, reason: "termination_error" });
    });
  } catch (e) {
    settleTermination({ ok: false, reason: "termination_error" });
  }
}
function spawnErrorResult(e) {
  return { ok: false, error: { message: "spawnSync " + command + " " + (e.code || e.message || "ERROR"),
    code: e.code, errno: e.errno, syscall: e.syscall, path: e.path, status: null, signal: null, stdout: "", stderr: "" } };
}
try {
  // Check abort flag before spawning so a main-thread abandon (parent exit / unresponsive / AbortSignal) never forks unnecessarily.
  if (Atomics.load(state, 3) === 1) {
    finish(abortErrorResult("", ""));
  } else {
    const stdio = opts.stdio === undefined ? "pipe" : opts.stdio;
    const stdinMode = Array.isArray(stdio) ? stdio[0] : stdio;
    // Publish spawning around fork so main can grace-wait for pid instead of orphaning a just-spawned child.
    Atomics.store(state, 4, 1);
    const child = spawn(command, args, {
      cwd: opts.cwd, env: opts.env, uid: opts.uid, gid: opts.gid,
      shell: false, windowsHide: true,
      windowsVerbatimArguments: opts.windowsVerbatimArguments === true,
      detached: !windows,
      stdio: [opts.input !== undefined ? "pipe" : stdinMode,
        Array.isArray(stdio) ? stdio[1] : stdio,
        Array.isArray(stdio) ? stdio[2] : stdio],
    });
    childRef = child;
    if (typeof opts.__testDelayAfterSpawnMs === "number" && opts.__testDelayAfterSpawnMs > 0) {
      const __delayEnd = Date.now() + opts.__testDelayAfterSpawnMs;
      while (Date.now() < __delayEnd) { /* test-only stall between fork and pid handshake */ }
    }
    if (typeof child.pid === "number") Atomics.store(state, 2, child.pid);
    Atomics.store(state, 4, 0);
    const abortedAtSpawn = Atomics.load(state, 3) === 1;
    const maxBuffer = typeof opts.maxBuffer === "number" && opts.maxBuffer > 0 ? opts.maxBuffer : 1024 * 1024;
    const sizes = { stdout: 0, stderr: 0 };
    let overflow = false;
    let timedOut = false;
    let aborted = false;
    let spawnError = null;
    const collect = (name, stream) => {
      if (!stream) return;
      stream.on("data", (d) => {
        if (finished) return;
        sizes[name] += d.length;
        if (sizes[name] > maxBuffer) { if (!overflow) { overflow = true; startTermination("overflow"); } return; }
        chunks[name].push(d);
      });
      stream.on("error", () => {});
    };
    collect("stdout", child.stdout);
    collect("stderr", child.stderr);
    if (child.stdin) {
      child.stdin.on("error", () => {});
      if (abortedAtSpawn) child.stdin.end();
      else if (opts.input !== undefined) child.stdin.end(opts.input);
      else if (stdinMode === "pipe") child.stdin.end();
    }
    child.on("error", (e) => {
      if (finished) return;
      spawnError = e;
      setTimeout(() => { if (!finished) finish(spawnErrorResult(e)); }, 1000);
    });
    timer = typeof opts.timeout === "number" && opts.timeout > 0 && Number.isFinite(opts.timeout)
      ? setTimeout(() => { timedOut = true; startTermination("timeout"); }, opts.timeout)
      : null;
    // Always poll abort flag (parent death and external aborts reuse slot 3), even without an AbortSignal.
    abortPoll = setInterval(() => {
      if (Atomics.load(state, 3) === 1 && !aborted) { aborted = true; startTermination("abort"); }
    }, 50);
    child.on("close", (code, signal) => {
      if (finished) return;
      if (timer) { clearTimeout(timer); timer = null; }
      if (abortPoll) { clearInterval(abortPoll); abortPoll = null; }
      if (spawnError) { finish(spawnErrorResult(spawnError)); return; }
      if (terminationStarted && terminationReason) { finish(triggerFailureResult(terminationReason)); return; }
      const stdout = Buffer.concat(chunks.stdout).toString("utf8");
      const stderr = decode(Buffer.concat(chunks.stderr));
      if (aborted) { finish(abortErrorResult(stdout, stderr)); return; }
      if (timedOut) { finish({ ok: false, error: { message: "spawnSync " + command + " ETIMEDOUT", code: "ETIMEDOUT", killed: true, status: null, signal: killSignal, stdout: stdout, stderr: stderr } }); return; }
      if (overflow) { finish({ ok: false, error: { message: "spawnSync " + command + " ENOBUFS", code: "ENOBUFS", killed: true, status: null, signal: killSignal, stdout: stdout, stderr: stderr } }); return; }
      if (code !== 0) { finish({ ok: false, error: { message: "Command failed: " + [command].concat(args).join(" ") + "\\n" + stderr, status: code, signal: signal, stdout: stdout, stderr: stderr } }); return; }
      finish({ ok: true, stdout: stdout });
    });
    if ((abortedAtSpawn || Atomics.load(state, 3) === 1) && !aborted) {
      aborted = true;
      startTermination("abort");
    }
  }
} catch (e) {
  finish({ ok: false, error: { message: String((e && e.message) || e), status: null, signal: null, stdout: "", stderr: "" } });
}
`;

interface ExecWorkerError {
  message: string;
  name?: string;
  code?: string | number;
  errno?: number;
  syscall?: string;
  path?: string;
  status: number | null;
  signal: string | null;
  killed?: boolean;
  stdout: string;
  stderr: string;
  terminationUnconfirmed?: boolean;
  terminationReason?: string;
}
type ExecWorkerResult = { ok: true; stdout: string } | { ok: false; error: ExecWorkerError };

/** 主线程失联兜底：只在这里使用同步驱动 terminateSync（根 worker 线程一律用异步 terminateAsync）。 */
function terminateFromMain(pid: number, state: Int32Array, reason: "unresponsive" | "parent_exit"): string | undefined {
  const relay = decodeWorkerTargetRelay(state);
  // 即使中继不完整也尽力终止已知目标；但最终结论必须显式未确认，绝不把部分集合的成功当整树成功。
  const outcome: Outcome = terminateSync(pid, {
    reason,
    ...(relay.targets.length > 0 ? { initial: relay.targets } : {}),
  });
  return relayTerminationFailure(relay.complete, outcome);
}

/** 极端永久 spawn 卡死且 worker 始终未公布 PID：POSIX 下以本进程直接子进程为根逐个走同一同步兜底。 */
function terminateUnknownSpawnedDescendants(): string | undefined {
  if (isWindows()) return "relay_incomplete";
  const rows = readPsSync();
  if (rows === null) return "ps_unavailable";
  const children = rows.filter((row) => row.ppid === process.pid && row.pid !== process.pid).map((row) => row.pid);
  if (children.length === 0) return "relay_incomplete";
  let failure: string | undefined;
  for (const childPid of children) {
    const outcome = terminateSync(childPid, { reason: "unresponsive" });
    if (!outcome.ok) failure = outcome.reason;
  }
  return failure;
}

function workerReportedUnconfirmed(resultFile: string): boolean {
  try {
    const result = JSON.parse(fs.readFileSync(resultFile, "utf8")) as { ok?: boolean; error?: { terminationUnconfirmed?: boolean } };
    return result.ok === false && result.error?.terminationUnconfirmed === true;
  } catch { return false; }
}

type ExecPlanOptions = ExecFileSyncOptions & { signal?: AbortSignal; windowsVerbatimArguments?: boolean; getPpid?: () => number; __testDelayAfterSpawnMs?: number; __testHeartbeatStaleMs?: number };

function execPlanSync(command: string, args: string[], execOpts: ExecPlanOptions): string {
  // Slots 0..4: state/heartbeat/pid/abort/spawning (fix-65d R2-G4-01). Slots 5..: append-only
  // target relay (pid/pgid/start low/high, count last; overflow flag). Worker -> main only, in memory.
  const sab = new SharedArrayBuffer(WORKER_CONTROL_WORDS * 4);
  const state = new Int32Array(sab);
  const resultFile = path.join(os.tmpdir(), `evolver-exec-${process.pid}-${crypto.randomBytes(6).toString("hex")}.json`);
  const timeout = typeof execOpts.timeout === "number" && execOpts.timeout > 0 && Number.isFinite(execOpts.timeout)
    ? execOpts.timeout
    : undefined;
  const worker = new Worker(EXEC_WORKER_SOURCE, {
    eval: true,
    workerData: {
      command, args, sab, resultFile, treeTerminationPath: TREE_TERMINATION_PATH,
      opts: {
        cwd: execOpts.cwd, env: execOpts.env, uid: execOpts.uid, gid: execOpts.gid,
        stdio: execOpts.stdio, input: execOpts.input, timeout, killSignal: execOpts.killSignal,
        maxBuffer: execOpts.maxBuffer, windowsVerbatimArguments: execOpts.windowsVerbatimArguments === true,
        __testDelayAfterSpawnMs: execOpts.__testDelayAfterSpawnMs,
      },
    },
  });
  // A worker 'error'/'exit' without a result is handled by the heartbeat
  // watchdog below; swallow the events so they cannot crash the caller later.
  worker.on("error", () => {});
  worker.on("exit", () => {});
  const onAbort = () => { Atomics.store(state, 3, 1); Atomics.notify(state, 3); };
  execOpts.signal?.addEventListener("abort", onAbort, { once: true });
  // Both abandon paths converge here under sequentially-consistent Atomics:
  //   Main:   Atomics.store(abort=1) -> bounded wait for terminal state -> Atomics.load(pid)
  //   Worker: Atomics.load(abort) before spawn; Atomics.store(pid) -> Atomics.load(abort) after spawn
  // The worker terminates through terminateAsync (never blocking its heartbeat/output loop).
  // Only if it cannot reach a terminal state in time does the main thread take over with terminateSync,
  // seeded from the append-only SAB relay; relay overflow/incomplete is reported as explicitly unconfirmed.
  // fix-65d R2-G4-01: the bounded wait alone could expire while the worker is still
  // stalled between fork and the pid handshake (pid=0, spawning=1); terminating the
  // worker then orphaned the already-spawned detached child. When pid=0 && spawning=1
  // we grace-wait for the worker to publish the pid (then tree-kill) or reach a
  // terminal state (it self-killed), so a spawned child is always killed before
  // terminate. Only an extreme permanent spawn stall (grace expired, still spawning,
  // pid unknown) falls back to terminating this process's directly spawned children on POSIX.
  const ABANDON_WAIT_MS = 3_000;
  const ABANDON_SLICE_MS = 50;
  const SPAWN_GRACE_MS = 10_000;
  const abandonRunner = (reason: "unresponsive" | "parent_exit"): never => {
    Atomics.store(state, 3, 1);
    Atomics.notify(state, 3);
    const waitDeadline = Date.now() + ABANDON_WAIT_MS;
    while (Atomics.load(state, 0) === 0) {
      const remaining = waitDeadline - Date.now();
      if (remaining <= 0) break;
      Atomics.wait(state, 0, 0, Math.min(ABANDON_SLICE_MS, remaining));
    }
    let finishedByWorker = Atomics.load(state, 0) !== 0;
    let pid = Atomics.load(state, 2);
    if (!finishedByWorker && pid === 0 && Atomics.load(state, 4) === 1) {
      const graceDeadline = Date.now() + SPAWN_GRACE_MS;
      while (Date.now() < graceDeadline) {
        if (Atomics.load(state, 0) !== 0) { finishedByWorker = true; break; }
        pid = Atomics.load(state, 2);
        if (pid !== 0) break;
        Atomics.wait(state, 0, 0, ABANDON_SLICE_MS);
      }
    }
    let unconfirmed: string | undefined;
    if (!finishedByWorker) {
      if (pid !== 0) unconfirmed = terminateFromMain(pid, state, reason);
      else if (Atomics.load(state, 4) === 1 && !isWindows()) unconfirmed = terminateUnknownSpawnedDescendants();
      else unconfirmed = "capture_missing";
    } else if (workerReportedUnconfirmed(resultFile)) {
      unconfirmed = "worker_unconfirmed";
    }
    if (reason === "parent_exit") {
      if (unconfirmed) throw new Error("CLI 父进程已退出，未能确认其执行器进程树已终止（pid " + pid + "，" + unconfirmed + "）");
      throw new Error("CLI 父进程已退出，已终止其执行器进程树（pid " + pid + "）");
    }
    if (unconfirmed) throw new Error("CLI 执行器失去响应，未能确认其进程树已终止（pid " + pid + "，" + unconfirmed + "）");
    throw new Error("CLI 执行器失去响应，已尝试终止其进程树（pid " + pid + "）");
  };
  try {
    const started = Date.now();
    // fix-51d G4-01 (Layer B): on POSIX, watch for the parent process dying mid-run
    // (plugin crash / SIGKILL). Re-parenting (ppid change) proves the original parent
    // exited; sweep the runner tree and abort instead of orphaning it. initialPpid > 1
    // guards against an already-orphaned CLI; Windows uses taskkill /T (no supervision).
    const readPpid = execOpts.getPpid ?? (() => process.ppid);
    const initialPpid = readPpid();
    let lastHeartbeat = Atomics.load(state, 1);
    let lastHeartbeatChange = started;
    const hardDeadline = timeout !== undefined ? started + timeout + 60_000 : Infinity;
    const heartbeatStaleMs = typeof execOpts.__testHeartbeatStaleMs === "number" && execOpts.__testHeartbeatStaleMs > 0
      ? execOpts.__testHeartbeatStaleMs : 15_000;
    for (;;) {
      if (Atomics.load(state, 0) !== 0) break;
      const heartbeat = Atomics.load(state, 1);
      if (heartbeat !== lastHeartbeat) { lastHeartbeat = heartbeat; lastHeartbeatChange = Date.now(); }
      const now = Date.now();
      if (now - lastHeartbeatChange > heartbeatStaleMs || now > hardDeadline) {
        abandonRunner("unresponsive");
      }
      if (parentDeathDetected(initialPpid, readPpid(), process.platform)) {
        abandonRunner("parent_exit");
      }
      Atomics.wait(state, 0, 0, 250);
    }
    if (Atomics.load(state, 0) !== 1) throw new Error("CLI 执行器异常终止，未能返回执行结果");
    const result = JSON.parse(fs.readFileSync(resultFile, "utf8")) as ExecWorkerResult;
    if (result.ok) return result.stdout;
    const info = result.error;
    const error = new Error(info.message);
    if (info.name) error.name = info.name;
    const fields: Record<string, unknown> = {
      code: info.code, errno: info.errno, syscall: info.syscall, path: info.path,
      status: info.status, signal: info.signal, killed: info.killed, stdout: info.stdout, stderr: info.stderr,
      terminationUnconfirmed: info.terminationUnconfirmed, terminationReason: info.terminationReason,
    };
    for (const [key, value] of Object.entries(fields)) {
      if (value !== undefined) (error as unknown as Record<string, unknown>)[key] = value;
    }
    throw error;
  } finally {
    execOpts.signal?.removeEventListener("abort", onAbort);
    void worker.terminate();
    try { fs.rmSync(resultFile, { force: true }); } catch { /* best effort */ }
  }
}

export function execCliSync(cmd: string, args: string[], opts?: ExecCliSyncOptions): string {
  const { platform = process.platform, pathEnv, pathExt, windowsPrompt, signal, ...execOpts } = opts ?? {};
  if (signal?.aborted) {
    throw Object.assign(new Error("The operation was aborted"), { name: "AbortError", code: "ABORT_ERR" });
  }
  const env = execOpts.env ?? process.env;
  const executable = findExecutable(cmd, {
    platform,
    env,
    pathEnv: pathEnv ?? getEnvCaseInsensitive(env, "PATH", platform),
    pathExt: pathExt ?? getEnvCaseInsensitive(env, "PATHEXT", platform),
  });
  if (!executable) throw Object.assign(new Error("Executable not found: " + cmd), { code: "ENOENT" });
  const plan = planCliInvocation(executable, args, windowsPrompt, platform);
  if (plan.input !== undefined) {
    execOpts.input = plan.input;
    execOpts.stdio = ["pipe", "pipe", "pipe"];
  }
  let command = plan.command;
  let fullArgs = plan.args;
  if (plan.viaShell) {
    // EN-E2: UTF-8 code page fallback for the cmd.exe wrapper layer. Applied at
    // execution only — planCliInvocation stays byte-identical to the plugin
    // transport twin (guarded by r6-f1-escape-consistency). `>nul` keeps the
    // chcp banner out of stdout; argument quoting/limits are unchanged.
    fullArgs = [...fullArgs.slice(0, -1), withUtf8CodePageLine(fullArgs[fullArgs.length - 1]!)];
  }
  return execPlanSync(command, fullArgs, { ...execOpts, signal, windowsVerbatimArguments: plan.viaShell });
}

/**
 * Test-only (dispatch 218-A / AE-Z2-01): expose the real eval'd worker source so a
 * host-independent VM harness can drive its timers, child events and posix-tree module with
 * injected mocks on every platform (including Windows). Not a public API.
 */
export function __execWorkerSourceForTest(): string {
  return EXEC_WORKER_SOURCE;
}
