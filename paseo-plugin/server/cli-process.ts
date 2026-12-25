import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { asString, readManifest } from "./bridge-fs.ts";
import type { EvolverBridgeOptions } from "./types.ts";
import { redactPaths } from "../shared/private-text-redaction.ts";
import { terminateAsync, type Outcome as TerminationOutcome, type StopReason } from "../shared/tree-termination.ts";

const JS = /\.[cm]?js$/i;
const BATCH = /\.(cmd|bat)$/i;
export const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * G3-133-AE-02 (dispatch 134-B): the unified private-path sanitizer for every
 * non-sensitive bridge error exit. Replaces the real OS home and any configured
 * private prefixes (cliPath / evolverHome) with `<HOME>`, and generic
 * `C:\Users\<name>` / `/home/<name>` / `/Users/<name>` forms (case and separator
 * variants) with `<HOME>/…`, so private paths / OS usernames never reach a front-end
 * error toast, an agent tool result or a console log. Useful suffixes are retained.
 */
// Dispatch 144: path recognition and masking are delegated to the shared master
// (shared/private-text-redaction.ts); this module keeps only the legacy call shape
// (`maskAbsolutePaths=false` = home/source mode, `true` = every absolute path).
export function redactPrivatePaths(value: string, paths: (string | undefined)[] = [], maskAbsolutePaths = false): string {
  if (!value) return value;
  const homeDirs = [...new Set([os.homedir(), ...paths]
    .filter((p): p is string => Boolean(p && p.trim().length >= 3)))];
  return redactPaths(value, {
    mode: maskAbsolutePaths ? "all" : "home",
    homeDirs,
    placeholder: "<PATH>",
    homePlaceholder: "<HOME>",
  });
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
    let termination: Promise<TerminationOutcome> | undefined;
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
      // Dispatch 229-2: plugin paths MUST use the non-blocking async driver (never terminateSync).
      // It is the only termination implementation; wait for its terminal Outcome before rejecting.
      if (child.pid !== undefined) {
        const terminal = (outcome: TerminationOutcome): TerminationOutcome => {
          try { child.stdout.destroy(); } catch { /* pipes may already be closed */ }
          try { child.stderr.destroy(); } catch { /* pipes may already be closed */ }
          void finalize();
          return outcome;
        };
        termination = terminateAsync(child.pid, { reason: reason as StopReason })
          .then(terminal, () => terminal({ ok: false, reason: "ps_unavailable" }));
      } else {
        try { child.kill(); } catch { /* Spawn already failed. */ }
      }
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
      // Report only after the single async termination driver reaches a terminal Outcome.
      const outcome = termination ? await termination : undefined;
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
      // R118 W4: a process we stopped has an authoritative reason; never replace
      // it with raw stderr or mislabel an output overflow as a timeout.
      const stderrText = stderr.trim();
      const stoppedLabel = stopped === "overflow" ? "输出超出限制"
        : stopped === "timeout" ? "执行超时"
        : stopped === "abort" ? "执行已取消" : undefined;
      const stoppedSuffix = stoppedLabel && opts.sensitiveStdin === undefined && stderrText
        ? "（" + (stderrText.length > 400 ? stderrText.slice(0, 400) + "…" : stderrText) + "）"
        : "";
      const rawDetail = stoppedLabel
        ? stoppedLabel + stoppedSuffix
        : opts.signal?.aborted ? "执行已取消" : (opts.sensitiveStdin === undefined ? stderrText : "") ||
          (failure?.killed ? "执行超时" : "退出码 " + String(failure?.code ?? "未知"));
      // G3-133-AE-02: raw CLI stderr can embed private home paths / OS usernames; route
      // every non-sensitive failure detail through the unified private-path sanitizer.
      // R1-2 (dispatch 137-C rework): resolve unconditionally so an AGENT_EVOLVER_HOME-only
      // data home (opts.evolverHome empty) is redacted too, not passed as undefined.
      const detail = redactPrivatePaths(rawDetail, [opts.cliPath, resolveDataHome(opts.evolverHome)]);
      if (outcome && !outcome.ok) {
        // 未确认绝不吞：即使原失败是超时/取消，也必须带出显式未确认原因。
        const error = new Error("agent-evolver " + (args[0] ?? "") + " 执行失败：" + detail + "（未能确认进程树已终止：" + outcome.reason + "）");
        Object.assign(error, { terminationUnconfirmed: true, terminationReason: outcome.reason });
        reject(error);
        return;
      }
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
