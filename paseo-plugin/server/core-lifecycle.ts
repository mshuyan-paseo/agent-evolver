import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  evolverCoreInstallRpc, evolverCoreUninstallRpc,
  type CoreAutoUpgrade, type EvolverCoreInstallInput, type EvolverCoreInstallResult,
  type EvolverCoreUninstallInput, type EvolverCoreUninstallResult,
} from "../shared/contracts.ts";
import { redactPaths, redactPrivateText } from "../shared/private-text-redaction.ts";
import { compareSemver, pluginVersion } from "../shared/version.ts";
import { asString, asStringArray, errorMessage, expandHome, isFile, isRecord, readLooseConfig, readManifest } from "./bridge-fs.ts";
import { coreVersion, resolveCliEntry, resolveCliInvocation, resolveDataHome, unwrapWindowsCmdShim } from "./cli-process.ts";
import { terminateAsync, type Outcome as TerminationOutcome, type StopReason } from "../shared/tree-termination.ts";
import { belongsToRegisteredCore, managedInstallRegistration } from "./install-registration.ts";
import type { EvolverBridgeOptions } from "./types.ts";

export interface EvolverCoreLifecycleOptions extends EvolverBridgeOptions {
  binDir?: string;
  /** Explicit source checkout directories for development and tests only. */
  sourceModuleDirs?: readonly string[];
  runSourceGit?: (args: string[]) => Promise<void>;
}

const REPOSITORY = "https://github.com/mshuyan-paseo/agent-evolver.git";
const TIMEOUT_MS = 180_000;
const LOCK_WAIT_MS = 15_000;
const MAX_STDOUT_BYTES = 4 * 1024 * 1024;
const MAX_GIT_STDERR_BYTES = 16 * 1024;
const SHIM_MARKER = "agent-evolver-managed-shim";
const IS_WINDOWS = process.platform === "win32";
const REMOTE_URL = /^(?:https?|ssh|git|file):\/\//i;
const SCP_SOURCE = /^[^/\\\s]+@[^/\\:\s]+:[^\s]+$/;
const EMAIL_PLACEHOLDER = "[邮箱已隐藏]";
// R142 v11 返工#2 必修-1: SCP-style source remotes (`user@host:path`) are a display source label, not a
// credential/transport parse. The left boundary again ADMITS the quote delimiters apostrophe / double-
// quote / backtick (shell/JSON/YAML/Markdown wrapping of a standalone source): it is markStandaloneScp's
// context check — not the regex — that rejects a candidate sitting inside a `scheme://...` transport URL
// (even one wrapped in quotes/JSON). A renders the inert mark as [来源地址] AFTER the master; the master
// remains the sole credential parser for every URL; standalone SCP sources are not swallowed as e-mail.
const SCP_REPLACE_RE = /(?<![\w+.\/%@-])[\w.+%-]+@(?:\[[\da-f:%._-]+\]|[\w.-]+):[^\s'"<>`]+/gi;
const SCP_MARK = "\uE102";

let lifecycleQueue = Promise.resolve();

class LifecycleStopError extends Error {}

/** Install and uninstall share a queue, including when they resolve to the same home via different paths. */
function withLifecycleLock<T>(work: () => Promise<T>): Promise<T> {
  const operation = lifecycleQueue.then(work);
  lifecycleQueue = operation.then(() => {}, () => {});
  return operation;
}

function siblingScript(action: "install" | "uninstall", directories: readonly string[] | undefined): string | undefined {
  for (const dir of directories ?? []) {
    for (let depth = 0; depth <= 4; depth++) {
      const root = path.resolve(dir, ...Array<string>(depth).fill(".."));
      const script = path.join(root, "scripts", action + ".mjs");
      if (isFile(script) && (action === "uninstall" ||
        (isFile(path.join(root, "src", "cli.ts")) && isFile(path.join(root, "assets", "starter-pack", "CORE.md"))))) {
        return script;
      }
    }
  }
}

/** 锁回收等非终止用途的轻量存活检查；终止裁决一律由 shared/tree-termination.ts 纯引擎负责。 */
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}

type LockOwner = { pid: number; token: string; createdAt: number };

function readLock(lockPath: string): LockOwner | null {
  try {
    if (!existingEntry(lockPath)?.isFile()) return null;
    const owner: Partial<LockOwner> | null = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    return typeof owner?.pid === "number" && Number.isInteger(owner.pid) && owner.pid > 0 && owner.pid <= 0x7fffffff &&
      typeof owner.token === "string" && owner.token.length > 0 && typeof owner.createdAt === "number" &&
      Number.isFinite(owner.createdAt) ? { pid: owner.pid, token: owner.token, createdAt: owner.createdAt } : null;
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function sameLockEntry(before: fs.Stats, after?: fs.Stats): boolean {
  return Boolean(after?.isFile() && before.dev === after.dev && before.ino === after.ino &&
    before.birthtimeMs === after.birthtimeMs && before.mtimeMs === after.mtimeMs);
}

function unlinkIfPresent(file: string): void {
  try { fs.unlinkSync(file); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}

// Keep the on-disk lock protocol in sync with scripts/lib/installer.mjs.
function reapStaleLock(lockPath: string): void {
  const stat = existingEntry(lockPath);
  if (!stat?.isFile()) return;
  const owner = readLock(lockPath);
  if (owner ? pidAlive(owner.pid) : Date.now() - stat.mtimeMs < 250) return;

  const reapPath = lockPath + ".reap";
  const reapToken = randomUUID();
  let fd: number;
  try { fd = fs.openSync(reapPath, "wx", 0o600); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const stat = existingEntry(reapPath);
    if (!stat?.isFile()) return;
    const owner = readLock(reapPath);
    if (owner ? pidAlive(owner.pid) : Date.now() - stat.mtimeMs < 250) return;
    if (sameLockEntry(stat, existingEntry(reapPath)) && (readLock(reapPath)?.token ?? null) === (owner?.token ?? null)) {
      try { unlinkIfPresent(reapPath); }
      catch (error) {
        if (!["EBUSY", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      }
    }
    return;
  }
  try {
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, token: reapToken, createdAt: Date.now() }) + "\n");
    if (!sameLockEntry(stat, existingEntry(lockPath))) return;
    const currentOwner = readLock(lockPath);
    if ((owner ? currentOwner?.token === owner.token && !pidAlive(currentOwner.pid) : currentOwner === null) &&
        readLock(reapPath)?.token === reapToken) {
      unlinkIfPresent(lockPath);
    }
  } finally {
    try { fs.closeSync(fd); }
    finally { if (readLock(reapPath)?.token === reapToken) unlinkIfPresent(reapPath); }
  }
}

function publishLock(lockPath: string, body: string): boolean {
  const pending = lockPath + ".tmp-" + randomUUID();
  let tmpCreated = false;
  try {
    const fd = fs.openSync(pending, "wx", 0o600);
    tmpCreated = true;
    try { fs.writeFileSync(fd, body); }
    finally { fs.closeSync(fd); }
    try {
      fs.linkSync(pending, lockPath);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EEXIST") return false;
      if (code !== "EPERM" && code !== "ENOTSUP" && code !== "EXDEV" && code !== "ENOSYS") throw error;
    }
  } finally {
    if (tmpCreated) unlinkIfPresent(pending);
  }
  try {
    const fd = fs.openSync(lockPath, "wx", 0o600);
    try { fs.writeFileSync(fd, body); }
    finally { fs.closeSync(fd); }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

async function withLifecycleFileLock<T>(evolverHome: string, work: () => Promise<T>): Promise<T> {
  const lockPath = path.join(evolverHome, ".lifecycle.lock");
  const owner = { pid: process.pid, token: randomUUID(), createdAt: Date.now() };
  const body = JSON.stringify(owner) + "\n";
  const deadline = Date.now() + LOCK_WAIT_MS;
  const busy = () => new Error("另一项核心安装或卸载操作正在进行，请稍后重试");
  while (true) {
    const home = existingEntry(evolverHome);
    if (!home?.isDirectory() || home.isSymbolicLink()) throw new Error("等待核心锁期间安装位置发生变化，已停止操作");
    if (publishLock(lockPath, body)) {
      if (readLock(lockPath)?.token === owner.token) break;
      if (Date.now() >= deadline) throw busy();
      continue;
    }
    reapStaleLock(lockPath);
    if (Date.now() >= deadline) throw busy();
    await delay(50);
  }
  try { return await work(); }
  finally {
    if (readLock(lockPath)?.token === owner.token) unlinkIfPresent(lockPath);
  }
}

/**
 * Dispatch 229-2: core lifecycle child runner. Termination is delegated to the single shared
 * async driver terminateAsync (never terminateSync, never an inline ps BFS / taskkill).
 * Normal exit keeps its existing behaviour: only if a POSIX root process group is still alive
 * does close trigger the same termination engine to reap leftovers.
 */
function childOutput(
  command: string, args: string[], opts: EvolverCoreLifecycleOptions, label: string, readJson: boolean,
  windowsVerbatimArguments = false,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return reject(new Error(label + "已取消，请刷新状态确认实际结果"));
    const env: NodeJS.ProcessEnv = { ...process.env, AGENT_EVOLVER_TRIGGER: "paseo", GIT_TERMINAL_PROMPT: "0" };
    if (!readJson) {
      // Git and credential-manager tracing can print request headers and command lines.
      for (const key of Object.keys(env)) {
        if (/^(?:GIT_TRACE|GIT_CURL_VERBOSE$|GCM_TRACE)/i.test(key)) delete env[key];
      }
      env.LC_ALL = "C";
    }
    const child = spawn(command, args, {
      env: opts.evolverHome ? { ...env, AGENT_EVOLVER_HOME: resolveDataHome(opts.evolverHome) } : env,
      shell: false, windowsHide: true, detached: !IS_WINDOWS, windowsVerbatimArguments,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks: Buffer[] = [];
    let stderr = Buffer.alloc(0);
    let bytes = 0;
    let stopped: "abort" | "timeout" | "overflow" | undefined;
    let termination: Promise<TerminationOutcome> | undefined;
    let stopError: unknown;
    let spawnError: NodeJS.ErrnoException | undefined;
    let settled = false;
    const destroyPipes = () => {
      try { child.stdout.destroy(); } catch { /* pipes may already be closed */ }
      try { child.stderr.destroy(); } catch { /* pipes may already be closed */ }
    };
    const cleanup = () => {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
    };
    const succeed = (value: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const stoppedError = () => {
      if (stopError) return stopError;
      if (opts.signal?.aborted) return new Error(label + "已取消，请刷新状态确认实际结果");
      if (stopped === "timeout") return new Error(label + "超时，请刷新状态确认实际结果");
      if (stopped === "overflow") return new Error(label + "输出超出限制，请刷新状态确认实际结果");
    };
    const reap = (reason: StopReason) => {
      if (child.pid === undefined || termination) return;
      const pid = child.pid;
      termination = terminateAsync(pid, { reason })
        .then((outcome) => outcome, (): TerminationOutcome => ({ ok: false, reason: "ps_unavailable" }))
        .then((outcome) => {
          if (!outcome.ok && !stopError) {
            stopError = new LifecycleStopError("无法确认核心操作进程树 " + pid + " 已终止（" + outcome.reason + "）");
          }
          // On timeout/abort/overflow reject only after the termination driver has a terminal Outcome.
          // Unconfirmed is surfaced explicitly even if the child never emits close.
          if (stopped) {
            destroyPipes();
            try { child.unref(); } catch { /* already closed */ }
            fail(stoppedError() ?? new Error(label + "未能确认输出流已关闭"));
          }
          return outcome;
        });
    };
    const stop = (reason: NonNullable<typeof stopped>) => {
      if (stopped) return;
      stopped = reason;
      reap(reason);
    };
    const onAbort = () => stop("abort");
    const timer = setTimeout(() => stop("timeout"), opts.timeoutMs ?? TIMEOUT_MS);
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      if (stopped) return;
      bytes += chunk.length;
      if (bytes > MAX_STDOUT_BYTES) stop("overflow");
      else chunks.push(chunk);
    });
    if (readJson) child.stderr.resume();
    else child.stderr.on("data", (chunk: Buffer) => {
      stderr = Buffer.concat([stderr, chunk.subarray(-MAX_GIT_STDERR_BYTES)]).subarray(-MAX_GIT_STDERR_BYTES);
    });
    child.once("error", (error: NodeJS.ErrnoException) => { spawnError = error; });
    child.once("close", (code, signal) => {
      void (async () => {
        // Preserve existing core-lifecycle behaviour: a normal POSIX close whose root group still has
        // members triggers the same termination engine to reap leftovers; Windows/empty group do not.
        if (!IS_WINDOWS && stopped === undefined && child.pid !== undefined) {
          let groupAlive = false;
          try { process.kill(-child.pid, 0); groupAlive = true; }
          catch (error) { groupAlive = (error as NodeJS.ErrnoException).code !== "ESRCH"; }
          if (groupAlive) reap("unknown");
        }
        if (termination) await termination;
        if (settled) return;
        const error = stoppedError();
        if (error) throw error;
        if (readJson && !spawnError && !signal && code !== null) {
          try {
            const receipt: unknown = JSON.parse(Buffer.concat(chunks, bytes).toString("utf8"));
            if (code === 0 || (isRecord(receipt) && receipt.ok === false)) return receipt;
          } catch { /* Never expose the child command line or unstructured output. */ }
          throw new Error(label + "未返回有效的 JSON 结果");
        }
        if (code === 0 && !spawnError) return;
        const detail = readJson ? "" : spawnError?.code === "ENOENT" ? "找不到 Git 可执行文件" :
          stderr.toString("utf8").split(/\r?\n/).filter((line) => /^(?:fatal|error|ssh):\s/i.test(line))
            .slice(-4).join("\n").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
        throw Object.assign(new Error(label + "未完成（退出状态 " + String(spawnError?.code ?? code ?? signal ?? "未知") + "）" +
          (detail ? "：" + detail : "")),
          { exitCode: spawnError ? undefined : code });
      })().then(succeed, fail);
    });
  });
}
// 240-G-r2 D4: locate URL tokens with WHATWG-style preprocessing before the shared redaction
// funnel. Special schemes may omit slashes or use any run of `/`/`\`, and tab/CR/LF inside
// userinfo are ignored by the parser. Canonical legacy forms without split controls still flow
// through the existing per-line pass below unchanged.
const URL_TOKEN_TERMINATOR = /[\s"<>\u2026]/;
const URL_SCHEME_BOUNDARY_RE = /^(?:https?|wss?|ftp|file|git\+ssh|ssh\+git|ssh|git):[\/\\]/i;
// Already-redacted URL tokens must pass through untouched so cleanDetail stays idempotent.
// 240-G-r3必修-1: this is an anchored whole-token shape, never an unanchored "contains a
// placeholder somewhere" exemption: raw userinfo/control gaps are always sanitized even when a
// path, query or fragment contains a placeholder (for example `.../[REDACTED]`).
const REDACTED_URL_MARK_SOURCE = String.raw`(?:\[邮箱已隐藏\]|\[REDACTED(?::[^\]\s]+)?\]|\[redacted\]|<(?:email|redacted|HOME|PATH|HOST_PATH|INTERNAL_HOST|IP|REDACTED:[^>\s]+)>|\[来源地址\])`;
const TRUSTED_REDACTED_URL_TOKEN = new RegExp(
  String.raw`^[A-Za-z][A-Za-z0-9+.-]*:[\/\\]*${REDACTED_URL_MARK_SOURCE}(?:@[A-Za-z0-9._~%\-\[\]:]+)?(?:[\/?#][^\s"<>\u2026]*)?$`,
);
const isTrustedRedactedUrlToken = (raw: string): boolean =>
  !/[\t\r\n]/.test(raw) && TRUSTED_REDACTED_URL_TOKEN.test(raw);
const URL_SCHEME_CONTROL_GAP = String.raw`[\t\r\n]*`;
const urlSchemeWithControlGaps = (word: string): string =>
  [...word].map((letter) => letter + URL_SCHEME_CONTROL_GAP).join("");
const EMBEDDED_URL_START = new RegExp(
  // R142 v11 Rule 2: transport schemes (ssh/git/git+ssh/ssh+git) are owned by normalizeTransportSafe
  // on the master's safe output; this special-scheme scanner only does href display cleanup.
  String.raw`(?<![A-Za-z0-9+._-])(?:${urlSchemeWithControlGaps("http")}s?${URL_SCHEME_CONTROL_GAP}:|${urlSchemeWithControlGaps("ws")}s?${URL_SCHEME_CONTROL_GAP}:|${urlSchemeWithControlGaps("ftp")}:|${urlSchemeWithControlGaps("file")}:)[\/\\\t\r\n]*`,
  "gi",
);

function scanUrlTokenEnd(value: string, start: number, special: boolean): number {
  let i = start;
  while (i < value.length) {
    const ch = value[i]!;
    if (ch === "\t") { i += 1; continue; }
    if (ch === "\r" || ch === "\n") {
      // R142 v11 Rule 2: cross-line credential continuation is the master's sole domain; AE URL
      // tokens never span a line break (the old lineBreakContinuesUserinfo merge is removed).
      break;
    }
    if (ch === "/" || (special && ch === "\\") || ch === "?" || ch === "#") break;
    if (URL_TOKEN_TERMINATOR.test(ch)) break;
    i += 1;
  }
  // R142 v11: the path/query/fragment tail must not swallow an adjacent URL that follows without
  // whitespace (`…?first=1,https://…?second=2`); stop at the next scheme boundary.
  while (i < value.length && !URL_TOKEN_TERMINATOR.test(value[i]!) && !URL_SCHEME_BOUNDARY_RE.test(value.slice(i, i + 12))) i += 1;
  return i;
}

function sanitizeMatchedUrlToken(raw: string, preceding: string): string {
  const suffix = trailingUrlSuffix(raw, preceding);
  let address = raw.slice(0, raw.length - suffix.length);
  // R142 v11 Rule 2: the master already masked any userinfo to `[REDACTED]@`. For special schemes A
  // strips that userinfo plus query/fragment (href display cleanup), keeping the path. new URL cannot
  // parse the bracketed placeholder, so remove it before parsing.
  const hadRedactedUser = /:\/\/\[REDACTED\]@/.test(address);
  if (hadRedactedUser) address = address.replace(/:\/\/\[REDACTED\]@/, "://");
  try {
    const url = new URL(address);
    if (!url.username && !url.password && !url.search && !url.hash && !hadRedactedUser) {
      // Canonical clean tokens stay byte-for-byte (idempotence); non-canonical forms — uppercase
      // scheme (`HTTPS://`), single separator (`https:/host`), control-split (`ht\ttps://`) or
      // invisible format characters in the authority — are normalized to the canonical href.
      return /^[a-z][a-z0-9+.-]*:\/\//.test(address) && !/[\t\r\n​᠎‌‍⁠﻿]/.test(address) ? raw : url.href + suffix;
    }
    url.username = url.password = url.search = url.hash = "";
    return url.href + suffix;
  } catch {
    if (hadRedactedUser) return address + suffix;
    if (isTrustedRedactedUrlToken(address)) return raw;
    return "[来源地址]" + suffix;
  }
}

/** Trailing punctuation belongs to the sentence, except a `]` closing a redaction placeholder. */
function trailingUrlSuffix(raw: string, preceding: string): string {
  const closingQuote = preceding === "'" ? raw.lastIndexOf("'") : -1;
  if (closingQuote >= 0 && /^[,;:.)\]]*$/.test(raw.slice(closingQuote + 1))) return raw.slice(closingQuote);
  const protectedPlaceholder = /(?:\[(?:邮箱已隐藏|REDACTED(?::[^\]\s]+)?|redacted|来源地址|路径已隐藏)\]|<(?:email|redacted|HOME|PATH|HOST_PATH|INTERNAL_HOST|IP|REDACTED:[^>\s]+)>)(?=[,;:.)\]]*$)/.exec(raw);
  const protectedEnd = protectedPlaceholder ? protectedPlaceholder.index + protectedPlaceholder[0].length : -1;
  let suffixStart = raw.length;
  while (suffixStart > 0) {
    const ch = raw[suffixStart - 1]!;
    if (!",;:.)]".includes(ch)) break;
    if (ch === "]" && suffixStart === protectedEnd) break;
    suffixStart -= 1;
  }
  return raw.slice(suffixStart);
}

function sanitizeEmbeddedUrls(value: string, rawValue: string): string {
  // R142 v11 Rule 2: the master masks special-scheme userinfo to `[REDACTED]@`. A strips that userinfo
  // plus query/fragment (href display cleanup) for URLs that carried REAL credentials, but keeps a
  // URL whose RAW input was already the canonical `[REDACTED]@` mask (trusted-terminal idempotence).
  // The raw special-scheme tokens are matched in order to make that distinction; no credential value
  // is ever parsed here.
  const rawTokens: string[] = [];
  EMBEDDED_URL_START.lastIndex = 0;
  let rm: RegExpExecArray | null;
  while ((rm = EMBEDDED_URL_START.exec(rawValue))) {
    const special = /^(?:https?|wss?|ftp|file):/i.test(rm[0].replace(/[\t\r\n]/g, ""));
    const end = scanUrlTokenEnd(rawValue, rm.index + rm[0].length, special);
    rawTokens.push(rawValue.slice(rm.index, end));
    EMBEDDED_URL_START.lastIndex = end;
  }
  let rawIdx = 0;
  let out = "";
  let last = 0;
  EMBEDDED_URL_START.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = EMBEDDED_URL_START.exec(value))) {
    const start = match.index;
    if (start < last) continue;
    const prefix = match[0];
    const special = /^(?:https?|wss?|ftp|file):/i.test(prefix.replace(/[\t\r\n]/g, ""));
    const end = scanUrlTokenEnd(value, start + prefix.length, special);
    const raw = value.slice(start, end);
    EMBEDDED_URL_START.lastIndex = end;
    out += value.slice(last, start);
    const rawTok = rawTokens[rawIdx++];
    const rawAlreadyRedacted = rawTok !== undefined && /:\/\/\[REDACTED\]@/.test(rawTok);
    const legacyCanonical = /^(?:https?|ssh|git|file):\/\/$/i.test(raw) && !/[\t\r\n]/.test(raw);
    out += legacyCanonical || rawAlreadyRedacted
      ? raw : sanitizeMatchedUrlToken(raw, start > 0 ? value[start - 1]! : "");
    last = end;
  }
  out += value.slice(last);
  return out;
}

// R142 v11 Rule 2 (display pre-normalization): the master's credential/query scanners can swallow the
// surrounding quote/punctuation structure of special-scheme URLs (e.g. `quoted '<url>?a=1'`). The
// legacy pipeline performed special-scheme href cleanup (strip userinfo + query/fragment) BEFORE the
// master; under M-first A reproduces that display cleanup up front so the master never sees these
// raw hrefs. This is standard href display normalization (no credential shape-guessing, no transport
// parsing); transport URLs and e-mails are untouched and remain the master's sole credential domain.
// An already-canonical `[REDACTED]@` terminal keeps its userinfo (trusted-terminal idempotence).
function stripSpecialQueryFragment(value: string): string {
  let out = "";
  let last = 0;
  EMBEDDED_URL_START.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = EMBEDDED_URL_START.exec(value))) {
    const start = match.index;
    if (start < last) continue;
    const special = /^(?:https?|wss?|ftp|file):/i.test(match[0].replace(/[\t\r\n]/g, ""));
    const end = scanUrlTokenEnd(value, start + match[0].length, special);
    const raw = value.slice(start, end);
    EMBEDDED_URL_START.lastIndex = end;
    out += value.slice(last, start);
    const suffix = trailingUrlSuffix(raw, start > 0 ? value[start - 1]! : "");
    let address = raw.slice(0, raw.length - suffix.length);
    if (!/:\/\/\[REDACTED\]@/.test(address)) address = address.replace(/:\/\/[^\/?#]*@/, "://");
    const qf = address.search(/[?#]/);
    out += (qf >= 0 ? address.slice(0, qf) : address) + suffix;
    last = end;
  }
  out += value.slice(last);
  return out;
}

// R142 v11 规则二 (M→A→M800): the shared master runs FIRST and is the sole credential parser, so every
// transport userinfo is already the uniform `[REDACTED]@` (R141 统一共享母版既有策略; whitelist/alias/
// emptyColon no longer differ). normalizeTransportSafe is a DISPLAY-only A-step on that already-safe
// output — there is NO sentinel swap and NO restore. Private hosts hide host+port+path+query+fragment
// behind <INTERNAL_HOST>/<IP> + [路径已隐藏]; public hosts keep host+port, drop query/fragment and redact
// path secrets segment by segment. A raw-token cross-reference (never a credential parse) only recovers
// path presence / trailing prose the master's path scanner may have folded. Idempotent; a half-token
// glued to the truncation marker `…` is an already-capped terminal and is left byte-for-byte untouched.
const TRANSPORT_NETWORK_POLICY = {
  internalHosts: true,
  ipv4: "private",
  ipv6: "private",
  internalHostPlaceholder: "<INTERNAL_HOST>",
  ipv4Placeholder: "<IP>",
  ipv6Placeholder: "<INTERNAL_HOST>",
} as const;
// R142 v11 返工#1 必修-1: apostrophe is RFC 3986 userinfo-legal, so the raw-token cross-reference must
// NOT stop at `'` (a truncated raw token mis-recovers the trailing prose and duplicates/leaks it).
const TRANSPORT_TOKEN_RE = /(?<![A-Za-z0-9+._-])(?:git\+ssh|ssh\+git|ssh|git):\/\/(?:<INTERNAL_HOST>|<IP>|[^\s"<>\u2026])+/gi;

function isPrivateIpv4Octets(a: number, b: number, c: number, d: number): boolean {
  void c;
  void d;
  return (
    a === 0 ||                                // 0.0.0.0/8 unspecified / this network
    a === 10 ||                               // 10.0.0.0/8 RFC 1918
    (a === 100 && b >= 64 && b <= 127) ||     // 100.64.0.0/10 RFC 6598 shared/CGNAT
    a === 127 ||                              // 127.0.0.0/8 loopback
    (a === 169 && b === 254) ||               // 169.254.0.0/16 link-local / cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||      // 172.16.0.0/12 RFC 1918
    (a === 192 && b === 168)                  // 192.168.0.0/16 RFC 1918
  );
}

/** Parse standard 4-octet or WHATWG/inet_aton non-canonical IPv4 (shorthand/octal/hex/single-int). */
function parseTransportIpv4(stripped: string): [number, number, number, number] | null {
  const parts = stripped.split(".");
  if (parts.length < 1 || parts.length > 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (part.length === 0) return null;
    let val: number;
    if (/^0[xX][0-9A-Fa-f]+$/.test(part)) {
      val = Number.parseInt(part.slice(2), 16);
    } else if (/^0[0-7]+$/.test(part)) {
      val = Number.parseInt(part, 8);
    } else if (/^(?:0|[1-9][0-9]*)$/.test(part)) {
      val = Number.parseInt(part, 10);
    } else {
      return null;
    }
    if (!Number.isSafeInteger(val) || val < 0) return null;
    nums.push(val);
  }
  const lastIdx = nums.length - 1;
  for (let i = 0; i < lastIdx; i += 1) {
    if (nums[i]! > 255) return null;
  }
  const maxLast = 256 ** (5 - nums.length);
  if (nums[lastIdx]! >= maxLast) return null;
  let ipv4 = nums[lastIdx]!;
  for (let i = 0; i < lastIdx; i += 1) {
    ipv4 += nums[i]! * (256 ** (3 - i));
  }
  return [(ipv4 >>> 24) & 0xff, (ipv4 >>> 16) & 0xff, (ipv4 >>> 8) & 0xff, ipv4 & 0xff];
}

function parseIpv6HextetSide(side: string, allowIpv4Tail: boolean): number[] | null {
  if (side === "") return [];
  const pieces = side.split(":");
  const out: number[] = [];
  for (let i = 0; i < pieces.length; i += 1) {
    const piece = pieces[i]!;
    if (piece.length === 0) return null;
    if (allowIpv4Tail && i === pieces.length - 1 && piece.includes(".")) {
      const octets = piece.split(".");
      if (octets.length !== 4) return null;
      const vals: number[] = [];
      for (const octet of octets) {
        if (!/^(?:0|[1-9][0-9]{0,2})$/.test(octet)) return null;
        const n = Number(octet);
        if (n > 255) return null;
        vals.push(n);
      }
      out.push((vals[0]! << 8) | vals[1]!);
      out.push((vals[2]! << 8) | vals[3]!);
    } else {
      if (!/^[0-9A-Fa-f]{1,4}$/.test(piece)) return null;
      out.push(Number.parseInt(piece, 16));
    }
  }
  return out;
}

/** Deterministic RFC 4291 8-hextet IPv6 expansion (supports `::`, leading zeros, dotted/hex IPv4-mapped). */
function parseIpv6Hextets(raw: string): Uint16Array | null {
  if (raw.length === 0) return null;
  const split = raw.split("::");
  if (split.length > 2) return null;
  const out = new Uint16Array(8);
  if (split.length === 2) {
    const left = parseIpv6HextetSide(split[0]!, false);
    const right = parseIpv6HextetSide(split[1]!, true);
    if (left === null || right === null || left.length + right.length >= 8) return null;
    for (let i = 0; i < left.length; i += 1) out[i] = left[i]!;
    const rightOffset = 8 - right.length;
    for (let i = 0; i < right.length; i += 1) out[rightOffset + i] = right[i]!;
    return out;
  }
  const full = parseIpv6HextetSide(raw, true);
  if (full === null || full.length !== 8) return null;
  for (let i = 0; i < 8; i += 1) out[i] = full[i]!;
  return out;
}

function isPrivateIpv6Hextets(h: Uint16Array): boolean {
  const zero0to4 = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0;
  // Unspecified :: and loopback ::1 (any compressed/expanded/zero-padded representation).
  if (zero0to4 && h[5] === 0 && h[6] === 0 && (h[7] === 0 || h[7] === 1)) return true;
  // IPv4-mapped ::ffff:0:0/96 (both dotted ::ffff:10.0.0.1 and hex ::ffff:a00:1 / 0:0:0:0:0:ffff:a00:1).
  if (zero0to4 && h[5] === 0xffff) {
    return isPrivateIpv4Octets(h[6]! >>> 8, h[6]! & 0xff, h[7]! >>> 8, h[7]! & 0xff);
  }
  // IPv4-translated ::ffff:0:0:0/96 and deprecated IPv4-compatible ::a.b.c.d.
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && ((h[4] === 0xffff && h[5] === 0) || (h[4] === 0 && h[5] === 0))) {
    return isPrivateIpv4Octets(h[6]! >>> 8, h[6]! & 0xff, h[7]! >>> 8, h[7]! & 0xff);
  }
  if ((h[0]! & 0xfe00) === 0xfc00) return true; // ULA fc00::/7
  if ((h[0]! & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((h[0]! & 0xffc0) === 0xfec0) return true; // deprecated site-local fec0::/10
  return false;
}

/**
 * 240-G-neon r3/r4 必修3: normalized transport host classifier. Strips any trailing colon/port
 * suffix (empty, non-numeric or multi-colon) from non-bracket hosts, safely percent-decodes ASCII
 * escapes (e.g. `%2E` trailing/interior dots, `%67` host letters; malformed `%` fails closed),
 * strips trailing FQDN dots, expands bracketed IPv6 into 8 16-bit hextets (dotted & hex
 * IPv4-mapped, expanded loopback, unspecified, ULA, link-local, deprecated site-local), parses
 * standard and WHATWG/inet_aton IPv4, and fails closed on malformed/placeholder hosts.
 */
function classifyTransportHost(host: string): { isPrivate: boolean; placeholder: string } {
  if (host.startsWith("[")) {
    const close = host.lastIndexOf("]");
    const inner = close > 0 ? host.slice(1, close) : host.slice(1);
    const ipv6 = inner.split("%")[0]!; // strip RFC 6874 zone-id (%25eth0 / %eth0)
    const hextets = parseIpv6Hextets(ipv6);
    if (hextets === null) return { isPrivate: true, placeholder: "<INTERNAL_HOST>" };
    const priv = isPrivateIpv6Hextets(hextets);
    return { isPrivate: priv, placeholder: priv ? "<INTERNAL_HOST>" : "" };
  }
  if (host.includes("<") || host.includes(">")) {
    return { isPrivate: true, placeholder: host.startsWith("<IP>") ? "<IP>" : "<INTERNAL_HOST>" };
  }
  const firstColon = host.indexOf(":");
  let candidate = firstColon >= 0 ? host.slice(0, firstColon) : host;
  if (candidate.includes("%")) {
    try {
      candidate = decodeURIComponent(candidate);
    } catch {
      return { isPrivate: true, placeholder: "<INTERNAL_HOST>" };
    }
    const decodedColon = candidate.indexOf(":");
    if (decodedColon >= 0) candidate = candidate.slice(0, decodedColon);
  }
  const stripped = candidate.replace(/\.+$/, "");
  if (!stripped) return { isPrivate: true, placeholder: "<INTERNAL_HOST>" };
  const ipv4 = parseTransportIpv4(stripped);
  if (ipv4 !== null) {
    if (isPrivateIpv4Octets(ipv4[0], ipv4[1], ipv4[2], ipv4[3])) {
      return { isPrivate: true, placeholder: "<IP>" };
    }
    if (!stripped.includes(".")) return { isPrivate: true, placeholder: "<INTERNAL_HOST>" };
    return { isPrivate: false, placeholder: "" };
  }
  // All-numeric / hex-like dotted host that failed IPv4 parsing (e.g. invalid octal 0178.0.0.1 or
  // 5-part 1.2.3.4.5) cannot be a public DNS TLD; fail closed as private IP.
  const dotParts = stripped.split(".");
  if (dotParts.every((p) => /^(?:0[xX][0-9A-Fa-f]*|[0-9]+)$/.test(p))) {
    return { isPrivate: true, placeholder: "<IP>" };
  }
  const lower = stripped.toLowerCase();
  if (lower === "localhost") return { isPrivate: true, placeholder: "<INTERNAL_HOST>" };
  if (/\.(?:internal|local|localhost|corp|lan)$/.test(lower)) return { isPrivate: true, placeholder: "<INTERNAL_HOST>" };
  if (!stripped.includes(".")) return { isPrivate: true, placeholder: "<INTERNAL_HOST>" }; // dotless internal short host
  return { isPrivate: false, placeholder: "" };
}

/** Independently redact secrets (tokens/e-mails) inside a PUBLIC transport path, segment by segment,
 * so an embedded e-mail/token is masked without the shared e-mail stage folding the host+path prefix
 * into a single address local-part. Placeholders are atomic, so the result is idempotent. */
function redactPublicTransportPath(path: string): string {
  if (!path) return "";
  return path.split("/").map((segment) => redactPrivateText(segment, {
    mode: "all", homeDirs: [], redactEmails: true, emailPlaceholder: EMAIL_PLACEHOLDER,
    network: TRANSPORT_NETWORK_POLICY,
  })).join("/");
}

/** Trailing sentence punctuation for a transport token, but never the `]` that closes a bracketed
 * IPv6 host (which is structural, not sentence punctuation, when no path follows). */
function transportTrailingSuffix(token: string): string {
  const schemeEnd = token.indexOf("://");
  let authEnd = schemeEnd + 3;
  while (authEnd < token.length && !/[/?#]/.test(token[authEnd]!)) authEnd += 1;
  const authority = token.slice(schemeEnd + 3, authEnd);
  const lastAt = authority.lastIndexOf("@");
  const hostport = lastAt >= 0 ? authority.slice(lastAt + 1) : authority;
  const hasBracketHost = hostport.startsWith("[");
  // R142 v10: a completed private terminal may itself end in the `[路径已隐藏]` placeholder;
  // its closing `]` is structural and must not be peeled off as sentence punctuation.
  const protectedPlaceholder = /(?:\[(?:邮箱已隐藏|REDACTED(?::[^\]\s]+)?|redacted|来源地址|路径已隐藏)\]|<(?:email|redacted|HOME|PATH|HOST_PATH|INTERNAL_HOST|IP|REDACTED:[^>\s]+)>)(?=[,;:.)\]]*$)/.exec(token);
  const protectedEnd = protectedPlaceholder ? protectedPlaceholder.index + protectedPlaceholder[0].length : -1;
  let end = token.length;
  while (end > 0) {
    const ch = token[end - 1]!;
    if (!",;:.)]".includes(ch)) break;
    if (ch === "]" && (hasBracketHost || end === protectedEnd)) break;
    end -= 1;
  }
  return token.slice(end);
}

/**
 * R142 v11 Rule 2 (A-step, display-only): normalize transport URLs that the shared master has
 * ALREADY made safe. There is NO credential parsing here — the userinfo is already the master's
 * `[REDACTED]@` and the host is already a network placeholder (`<INTERNAL_HOST>`/`<IP>`) or a public
 * host. A treats `[REDACTED]@` as ordinary input (the v10 early-return exemption is deleted) and
 * still strips query/fragment and sanitizes the path:
 *   - private host: hide host+port+path+query+fragment behind the placeholder + `[路径已隐藏]`;
 *   - public host: keep host+port, drop query/fragment, redact path secrets segment by segment.
 * The transport userinfo display is the master's uniform `[REDACTED]@` (R141 shared-master policy,
 * whitelist/alias/emptyColon no longer distinguished). Idempotent; a half-token glued to the
 * truncation marker `…` is an already-capped terminal and is left byte-for-byte untouched.
 */
function normalizeTransportSafe(value: string, rawValue: string): string {
  // The master may fold an empty-port private authority into its path scanner (e.g. `10.0.0.1:`),
  // dropping the path AND the trailing prose before A sees it. Cross-reference the raw transport
  // tokens (in order) ONLY to recover path/query/fragment presence and the dropped trailing prose;
  // credentials are never parsed here.
  const rawMatches = [...rawValue.matchAll(TRANSPORT_TOKEN_RE)];
  let rawIndex = 0;
  return value.replace(TRANSPORT_TOKEN_RE, (token, offset: number) => {
    const rawMatch = rawMatches[rawIndex];
    const nextRawMatch = rawMatches[rawIndex + 1];
    rawIndex += 1;
    const rawToken = rawMatch?.[0];
    // R142 v11 必修-7: a token immediately followed by the cap marker `…` is a truncated terminal.
    if (value[offset + token.length] === "\u2026") return token;
    const suffix = transportTrailingSuffix(token);
    const address = token.slice(0, token.length - suffix.length);
    const schemeEnd = address.indexOf("://");
    if (schemeEnd < 0) return token;
    const scheme = address.slice(0, schemeEnd);
    const rest = address.slice(schemeEnd + 3);
    const hasUser = rest.startsWith("[REDACTED]@");
    const afterUser = hasUser ? rest.slice("[REDACTED]@".length) : rest;
    let hostEnd = 0;
    while (hostEnd < afterUser.length && !/[/?#\uE100\uE101]/.test(afterUser[hostEnd]!)) hostEnd += 1;
    const hostport = afterUser.slice(0, hostEnd);
    const tail = afterUser.slice(hostEnd);
    const at = hasUser ? "[REDACTED]@" : "";
    // Already a private terminal (`<placeholder>[路径已隐藏]`): keep it byte-for-byte (idempotence).
    const terminal = /^(<INTERNAL_HOST>|<IP>)(\[路径已隐藏\])?$/.exec(hostport);
    if (terminal) {
      return `${scheme}://${at}${terminal[1]}${terminal[2] ?? (tail.length > 0 ? "[路径已隐藏]" : "")}` + suffix;
    }
    // Private-host marking is a display classification (not credential parsing): the shared master's
    // network policy already masks standard private hosts/IPs, and classifyTransportHost additionally
    // fails closed on trailing-dot FQDNs, non-canonical IPv4, expanded IPv6 and %2E encodings.
    const { isPrivate, placeholder } = classifyTransportHost(hostport);
    if (isPrivate) {
      const ph = placeholder || "<INTERNAL_HOST>";
      let hasContent = tail.length > 0;
      if (!hasContent && rawToken) hasContent = rawTransportHasContent(rawToken);
      const base = `${scheme}://${at}${ph}${hasContent ? "[路径已隐藏]" : ""}` + suffix;
      // Recover trailing prose the master's path scanner may have consumed with the folded path.
      const rawTail = rawMatch ? rawTransportTrailingProse(rawValue, rawMatch, nextRawMatch) : "";
      if (rawTail && !value.slice(offset + token.length).startsWith(rawTail)) return base + rawTail;
      return base;
    }
    const pathOnly = tail.split(/[?#]/)[0]!;
    return `${scheme}://${at}${hostport}${redactPublicTransportPath(pathOnly)}` + suffix;
  });
}

/** True when a raw transport URL carries any path/query/fragment after its authority (display-only). */
function rawTransportHasContent(rawToken: string): boolean {
  const schemeEnd = rawToken.indexOf("://");
  if (schemeEnd < 0) return false;
  const rest = rawToken.slice(schemeEnd + 3);
  let authEnd = 0;
  while (authEnd < rest.length && !/[/?#]/.test(rest[authEnd]!)) authEnd += 1;
  return authEnd < rest.length;
}

/** The prose immediately after a raw transport token, up to the next transport token or line break. */
function rawTransportTrailingProse(rawValue: string, rawMatch: RegExpMatchArray, nextRawMatch: RegExpMatchArray | undefined): string {
  const rawEnd = (rawMatch.index ?? 0) + rawMatch[0].length;
  let tailEnd = rawValue.length;
  if (nextRawMatch && (nextRawMatch.index ?? 0) > rawEnd) tailEnd = nextRawMatch.index ?? tailEnd;
  const nl = rawValue.slice(rawEnd, tailEnd).search(/[\r\n]/);
  if (nl >= 0) tailEnd = rawEnd + nl;
  return rawValue.slice(rawEnd, tailEnd);
}

/**
 * R142 v11 Rule 2 (A-step): the ordered display label for every path marker in a PATH-ONLY marking
 * of the raw input. Because redactPaths masks paths but never credentials, the marked text and the
 * raw input agree on every non-path byte, so each marked span is recovered exactly and classified:
 * a home-class span under a configured source -> [来源地址]; any other home-class span -> <HOME>;
 * a foreign path -> <PATH>. The labels are then applied to the master's markers in order.
 */
function sourceLabelSequence(
  pathMarked: string,
  prepared: string,
  normalizedSources: readonly string[],
  flat: (text: string) => string,
  homeMark: string,
  otherMark: string,
): string[] {
  const labels: string[] = [];
  let oi = 0;
  let mi = 0;
  while (mi < pathMarked.length) {
    const mc = pathMarked[mi]!;
    if (mc === homeMark || mc === otherMark) {
      let next = mi + 1;
      while (next < pathMarked.length && pathMarked[next] !== homeMark && pathMarked[next] !== otherMark) next += 1;
      const literal = pathMarked.slice(mi + 1, next);
      const found = literal.length === 0 ? -1 : prepared.indexOf(literal, oi);
      const end = found >= 0 ? found : prepared.length;
      const span = prepared.slice(oi, end);
      if (mc === homeMark) {
        const spanFlat = flat(span);
        const isConfiguredSource = normalizedSources.some((source) => {
          if (!spanFlat.startsWith(source)) return false;
          const rest = spanFlat.slice(source.length);
          return rest.length === 0 || /^[/\\\s"'()[\]{},;:]/.test(rest);
        });
        labels.push(isConfiguredSource ? "[来源地址]" : "<HOME>");
      } else {
        labels.push("<PATH>");
      }
      if (found >= 0) {
        oi = found + literal.length;
        mi = next;
      } else {
        oi = prepared.length;
        mi = pathMarked.length;
      }
    } else {
      oi += 1;
      mi += 1;
    }
  }
  return labels;
}

/**
 * R142 v11 返工#3 必修-1: LEFT-TO-RIGHT single-pass lexical split (retires the rework#1/#2 backward
 * lookbehind/walk, which kept mis-reading raw userinfo quotes adjacent to `=` `(` `,` `:` as string
 * starts and chopping the URL tail). The pass partitions the input into `scheme://...` URL spans —
 * consumed VERBATIM and never SCP-scanned, so the master stays the sole credential parser — and non-URL
 * text, where SCP_REPLACE_RE labels every standalone `user@host:path` source as SCP_MARK. A URL ends at
 * whitespace/EOS when bare; when opened by a quote (only if that quote sits at start/after whitespace or
 * a JSON/container lead char) it also ends at the SAME UNESCAPED quote followed by EOS/whitespace/`,` `}` `]` `)` `>` `:`
 * (an odd backslash run makes a quote escaped content, never a closer — rework#4).
 * Display-only source labelling; never a credential/transport parse.
 */
/** R142 v11 返工#4 必修-1: a quote preceded by an ODD run of backslashes is escaped JSON string
 * content, never the outer closing delimiter; an EVEN run is a literal backslash then the real closer. */
function isEscaped(value: string, idx: number): boolean {
  let k = idx - 1;
  let count = 0;
  while (k >= 0 && value[k] === "\\") { count += 1; k -= 1; }
  return count % 2 === 1;
}

function markStandaloneScp(value: string): string {
  const n = value.length;
  const schemeRe = /[A-Za-z][A-Za-z0-9+.-]*:\/\//g;
  let out = "";
  let cursor = 0;
  let m: RegExpExecArray | null;
  while ((m = schemeRe.exec(value)) !== null) {
    const i = m.index;
    if (i < cursor) continue;
    let openQuote: string | null = null;
    if (i > 0) {
      const q = value[i - 1]!;
      if (q === '"' || q === "'" || q === '`') {
        const before = i >= 2 ? value[i - 2]! : "";
        if (i - 1 === 0 || /[\s:,=([{<]/.test(before)) openQuote = q;
      }
    }
    let j = i;
    let urlEnd = n;
    while (j < n) {
      const c = value[j]!;
      if (/\s/.test(c)) { urlEnd = j; break; }
      if (openQuote !== null && c === openQuote && !isEscaped(value, j)) {
        const next = j + 1 < n ? value[j + 1]! : "";
        if (next === "" || /[\s,}\])>:]/.test(next)) { urlEnd = j; break; }
      }
      j += 1;
    }
    out += value.slice(cursor, i).replace(SCP_REPLACE_RE, SCP_MARK);
    out += value.slice(i, urlEnd);
    cursor = urlEnd;
    schemeRe.lastIndex = urlEnd;
  }
  out += value.slice(cursor).replace(SCP_REPLACE_RE, SCP_MARK);
  return out;
}

export function cleanDetail(value: string, sources: (string | undefined)[] = []): string {
  const variants = new Set<string>();
  for (const source of sources) {
    if (!source || source.length < 3) continue;
    variants.add(source);
    if (REMOTE_URL.test(source)) {
      try {
        const withoutAuth = new URL(source);
        withoutAuth.username = withoutAuth.password = withoutAuth.search = withoutAuth.hash = "";
        variants.add(withoutAuth.href);
      } catch { /* The literal source is still redacted. */ }
    } else if (!SCP_SOURCE.test(source)) {
      if (IS_WINDOWS) {
        variants.add(source.replaceAll("/", "\\"));
        variants.add(source.replaceAll("\\", "/"));
      }
    }
  }
  const pattern = [...variants].sort((a, b) => b.length - a.length).map((source) => source.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&")).join("|");
  const known = pattern ? new RegExp(pattern, IS_WINDOWS ? "gi" : "g") : null;
  // R142 v11 Rule 2: cleanDetail is the fixed three-step pipeline M -> A -> M800. The shared master
  // is the ONLY credential parser and runs FIRST on the raw input (no truncation). A then performs
  // display-only rewrites on the already-safe text; M800 applies the 800-char cap. No AE credential
  // or transport-URL parsing happens before A.
  const HOME_MARK = "\uE100";
  const OTHER_MARK = "\uE101";
  const pathSources = sources.filter((source): source is string =>
    Boolean(source && source.trim().length >= 3 && !REMOTE_URL.test(source) && !SCP_SOURCE.test(source)));
  const flat = (text: string) => text.replace(/[\\/]+/g, "/").replace(/\/+$/, "").toLowerCase();
  const normalizedSources = pathSources.map(flat).filter((source) => source.length >= 3);
  // M: full master, no truncation. homeDirs + private-use path markers preserve the legacy
  // "[来源地址]" label for configured local sources while generic homes keep "<HOME>" and foreign
  // absolute paths keep "<PATH>".
  const masterOut = redactPrivateText(stripSpecialQueryFragment(markStandaloneScp(value)), {
    mode: "all",
    homeDirs: pathSources,
    placeholder: OTHER_MARK,
    homePlaceholder: HOME_MARK,
    redactEmails: true,
    emailPlaceholder: EMAIL_PLACEHOLDER,
    network: TRANSPORT_NETWORK_POLICY,
  });
  // A (transport): normalize on the master's safe output while the path markers are still present,
  // so a private URL whose path the master folded into its path scanner is still claimed whole.
  const marked = normalizeTransportSafe(masterOut, value);
  // A (source labels): recover each path span from a PATH-ONLY marking of the raw input (redactPaths
  // does not redact credentials, so span recovery is exact even when the master masked credentials),
  // then apply those labels to the master's markers in order. Configured sources -> [来源地址];
  // other home-class spans -> <HOME>; foreign paths -> <PATH>.
  const pathMarked = redactPaths(value, {
    mode: "all",
    homeDirs: pathSources,
    placeholder: OTHER_MARK,
    homePlaceholder: HOME_MARK,
  });
  const labels = sourceLabelSequence(pathMarked, value, normalizedSources, flat, HOME_MARK, OTHER_MARK);
  let labelIndex = 0;
  let out = marked.replace(/[\uE100\uE101]/g, (m) => labels[labelIndex++] ?? (m === HOME_MARK ? "<HOME>" : "<PATH>"));
  out = out.replace(/\uE102/g, "[来源地址]");
  // A (display): special-scheme href cleanup, spawn filter.
  out = sanitizeEmbeddedUrls(out, value);
  out = out.split(/\r?\n/).map((line) => {
    if (/command failed:|\bspawn(?:sync)?(?:\s+|\s*\()/i.test(line)) return "子进程执行失败";
    return line.replace(/\b(?:https?|git\+ssh|ssh\+git|ssh|git|file):\/\/(?:(?!(?:https?|git\+ssh|ssh\+git|ssh|git|file):\/\/)[^\s"<>\u2026])+/gi, (address: string, offset: number) => {
      const suffix = trailingUrlSuffix(address, line[offset - 1] ?? "");
      const addressBase = address.slice(0, address.length - suffix.length);
      try {
        const url = new URL(addressBase);
        if ((!url.username && !url.password && !url.search && !url.hash) ||
          /^(?:https?|file|git\+ssh|ssh\+git|ssh|git):\/\/\[REDACTED\]@/i.test(addressBase)) return address;
        url.username = url.password = url.search = url.hash = "";
        return url.href + suffix;
      } catch {
        if (/\[邮箱已隐藏\]|\[REDACTED\]|\[redacted\]|<email>|<redacted>|\[来源地址\]|<INTERNAL_HOST>|<IP>|\[路径已隐藏\]/.test(address)) return address;
        return "[来源地址]" + suffix;
      }
    });
  }).join("\n");
  // Configured remote/URL source literals are matched only AFTER href cleanup has produced their
  // canonical form (the master masked their userinfo/query, so the raw literal would not match).
  if (known) out = out.replace(known, "[来源地址]");
  // M800: the shared master owns the final redaction AND the 800-char cap; nothing is appended,
  // restored or re-expanded afterwards.
  out = redactPrivateText(out, {
    mode: "all",
    homeDirs: [],
    redactEmails: true,
    emailPlaceholder: EMAIL_PLACEHOLDER,
    network: TRANSPORT_NETWORK_POLICY,
    maxLength: 800,
    truncationMarker: "…",
  });
  return out.trim();
}

/**
 * R1-2 (dispatch 137-C rework): the unified redaction exit for every bridge error /
 * warning surface. Resolves the EFFECTIVE data home (opts.evolverHome →
 * AGENT_EVOLVER_HOME → ~/.agent-evolver, ~ expanded) plus the configured cliPath as
 * private sources, then delegates to cleanDetail — credential/URL/e-mail masking, the
 * redact-before-cap order and the 800-char cap are all preserved. Exits that cannot
 * see bridge opts pass undefined and still get the env/default home resolution.
 */
export function cleanBridgeDetail(value: string, opts?: Pick<EvolverBridgeOptions, "cliPath" | "evolverHome"> | null): string {
  return cleanDetail(value, [resolveDataHome(opts?.evolverHome), opts?.cliPath]);
}

/**
 * R2 (dispatch 137-C rework): long display content (rule markdown, playbooks, charters,
 * report bodies) gets the SAME private-source resolution as cleanBridgeDetail but WITHOUT
 * the 800-char error cap and the spawn-line filter — those are error-detail semantics and
 * would destroy legitimate long-form content (REQ-04 long-text scroll, REQ-14 playbooks).
 * Per-field redaction only; never truncates.
 */
export function cleanBridgeContent(value: string, opts?: Pick<EvolverBridgeOptions, "cliPath" | "evolverHome"> | null): string {
  const homeDirs = [resolveDataHome(opts?.evolverHome), opts?.cliPath]
    .filter((source): source is string => Boolean(source && source.trim().length >= 3));
  return redactPrivateText(value, {
    mode: "home",
    homeDirs,
    placeholder: "<PATH>",
    homePlaceholder: "<HOME>",
  });
}

function runSourceGit(args: string[], opts: EvolverCoreLifecycleOptions): Promise<void> {
  if (opts.signal?.aborted) return Promise.reject(new Error("已取消获取核心源码"));
  return opts.runSourceGit ? opts.runSourceGit(args) : childOutput("git", args, opts, "获取核心安装源", false).then(() => {});
}

async function cloneReleaseSource(temp: string, opts: EvolverCoreLifecycleOptions, allowDefaultFallback: boolean) {
  const tag = "v" + pluginVersion;
  const tagged = path.join(temp, "release");
  const unavailable = (cause: unknown) => new Error("无法获取核心 " + tag + " 源码：" + errorMessage(cause));
  try {
    await runSourceGit(["clone", "--depth", "1", "--branch", tag, "--", REPOSITORY, tagged], opts);
    // --branch also accepts branch names. A tag checkout must be detached.
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(fs.readFileSync(path.join(tagged, ".git", "HEAD"), "utf8").trim())) {
      throw new Error("核心源码未检出为发布标签");
    }
  } catch (error) {
    if (error instanceof LifecycleStopError) throw error;
    if (!allowDefaultFallback || opts.signal?.aborted) throw unavailable(error);
    // Git uses exit 2 for no matching refs. Network/auth/spawn failures do not prove the tag is missing.
    let missing = false;
    try {
      await runSourceGit(["ls-remote", "--exit-code", "--refs", "--", REPOSITORY, "refs/tags/" + tag], opts);
    } catch (probeError) {
      if (probeError instanceof LifecycleStopError) throw probeError;
      missing = isRecord(probeError) && probeError.exitCode === 2;
      if (!missing) throw unavailable(probeError);
    }
    if (!missing || opts.signal?.aborted) throw unavailable(error);
    const fallback = path.join(temp, "default");
    await runSourceGit(["clone", "--depth", "1", "--", REPOSITORY, fallback], opts);
    return fallback;
  }
  if (readManifest(path.join(tagged, "package.json"))?.version !== pluginVersion) {
    throw new Error("核心 " + tag + " 源码的包版本与插件不一致。");
  }
  return tagged;
}

function installFailure(evolverHome: string, error: string): EvolverCoreInstallResult {
  return {
    ok: false, installedVersion: null, cliPath: null, evolverHome, coreDir: null, shimPath: null,
    packVersion: null, syncedTargets: [], scheduler: null, doctor: null, warnings: [], error,
  };
}

export function installOrUpdateCore(input: EvolverCoreInstallInput, opts: EvolverCoreLifecycleOptions = {}): Promise<EvolverCoreInstallResult> {
  return withLifecycleLock(() => installCoreLocked(input, opts));
}

function upgradeState(state: CoreAutoUpgrade["state"], from: string | null, details: Pick<CoreAutoUpgrade, "reason" | "error"> = {}): CoreAutoUpgrade {
  return { state, from, to: pluginVersion, ...details, at: new Date().toISOString() };
}

export function planCoreAutoUpgrade(facts: {
  cliFound: boolean; managed: boolean; installed: string | null; sourceFound: boolean; sourceVersion: string | null; target: string;
}) {
  const order = facts.installed ? compareSemver(facts.installed, facts.target) : null;
  const reason = !facts.cliFound ? "not-installed" : !facts.managed ? "unmanaged" : order === null ? "unknown-version" :
    order === 0 ? "current" : order === 1 ? "newer" : null;
  const source: "sibling" | "tag" = facts.sourceFound && facts.sourceVersion === facts.target ? "sibling" : "tag";
  return reason ? { upgrade: false as const, reason } : { upgrade: true as const, source };
}

export function autoUpgradeManagedCore(opts: EvolverCoreLifecycleOptions, onState: (state: CoreAutoUpgrade) => void): Promise<EvolverCoreInstallResult> {
  return withLifecycleLock(async () => {
    const home = resolveDataHome(opts.evolverHome);
    let installed: string | null = null;
    try {
      if (opts.signal?.aborted) return installFailure(home, "插件已停止");
      const cli = resolveCliEntry(opts.cliPath, { evolverHome: home });
      const owner = managedInstallRegistration(home);
      const managed = Boolean(owner?.installId && cli.ok && isFile(owner.cli) &&
        samePath(fs.realpathSync(unwrapWindowsCmdShim(cli.entry)?.entry ?? cli.entry), fs.realpathSync(owner.cli)) &&
        relativeTo(fs.realpathSync(owner.core), fs.realpathSync(owner.cli)));
      installed = owner && managed ? asString(readManifest(path.join(owner.core, "package.json"))?.version) : coreVersion(home, cli);
      const script = siblingScript("install", opts.sourceModuleDirs);
      const source = script ? path.dirname(path.dirname(script)) : undefined;
      const plan = planCoreAutoUpgrade({
        cliFound: cli.ok, managed, installed, sourceFound: Boolean(source),
        sourceVersion: source ? asString(readManifest(path.join(source, "package.json"))?.version) : null, target: pluginVersion,
      });
      if (!plan.upgrade) {
        onState(upgradeState("skipped", installed, { reason: plan.reason }));
        return installFailure(home, "已跳过自动升级");
      }
      onState(upgradeState("running", installed));
      const result = await installCoreLocked({
        source: plan.source === "sibling" ? source : undefined,
      }, opts, { installId: owner!.installId!, source: plan.source });
      const ok = result.ok && result.installedVersion === pluginVersion;
      const error = ok ? undefined : cleanBridgeDetail(result.error ?? "安装结果与插件版本不一致", opts);
      if (!opts.signal?.aborted) onState(upgradeState(ok ? "succeeded" : "failed", installed, { error }));
      return ok ? result : { ...result, ok, error: error ?? null };
    } catch (error) {
      // G3-133-AE-02: pass the configured private sources so fs/realpath errors during
      // auto-upgrade never leak the data home / cliPath into the failed state (console.error)
      // or the install result; cleanDetail also masks generic home paths.
      const detail = cleanDetail(errorMessage(error), [opts.cliPath, home]);
      if (!opts.signal?.aborted) onState(upgradeState("failed", installed, { error: detail }));
      return installFailure(home, detail);
    }
  });
}

async function installCoreLocked(
  input: EvolverCoreInstallInput, opts: EvolverCoreLifecycleOptions, upgrade?: { installId: string; source: "sibling" | "tag" },
): Promise<EvolverCoreInstallResult> {
    const evolverHome = resolveDataHome(opts.evolverHome);
    const source = input.source?.trim();
    const packUrl = input.packUrl?.trim();
    const expandedPackUrl = packUrl && !REMOTE_URL.test(packUrl) && !SCP_SOURCE.test(packUrl) ? expandHome(packUrl) : packUrl;
    let remoteUrl: string | undefined;
    let explicitSource: string | undefined;
    let repoSource: string | undefined;
    let clone: string | undefined;
    // AE-F3 (dispatch 137-C): evolverHome is a configured private source — fs errors
    // and installer receipts carrying a custom non-OS-home data home must be masked.
    const details = (value: string) => cleanDetail(value, [evolverHome, source, explicitSource, packUrl, expandedPackUrl, clone, repoSource, remoteUrl ?? undefined]);
    let result = installFailure(evolverHome, "未能确认核心安装成功");
    try {
      if (opts.signal?.aborted) throw new Error("操作已取消");
      remoteUrl = configuredPackRemote(evolverHome);
      const isRemote = source && (REMOTE_URL.test(source) || SCP_SOURCE.test(source));
      explicitSource = source && (isRemote ? source : expandHome(source));
      const explicitScript = explicitSource && !isRemote ? path.join(explicitSource, "scripts", "install.mjs") : undefined;
      let script = source ? (explicitScript && isFile(explicitScript) ? explicitScript : undefined) :
        upgrade?.source === "tag" ? undefined : siblingScript("install", opts.sourceModuleDirs);
      if (!script) {
        if (upgrade?.source === "sibling") throw new Error("当前插件检出目录没有可用的核心安装源");
        clone = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-plugin-source-"));
        if (explicitSource) {
          repoSource = path.join(clone, "source");
          await runSourceGit(["clone", "--depth", "1", "--", explicitSource, repoSource], opts);
        } else {
          repoSource = await cloneReleaseSource(clone, opts, !upgrade);
        }
        script = path.join(repoSource, "scripts", "install.mjs");
        if (!isFile(script)) throw new Error("核心安装源没有 scripts/install.mjs");
      }
      repoSource ??= explicitSource ?? path.dirname(path.dirname(script));
      if (!input.allowDowngrade) {
        const installed = asString(readManifest(path.join(evolverHome, "core", "package.json"))?.version);
        const candidate = asString(readManifest(path.join(repoSource, "package.json"))?.version);
        if (installed && candidate && compareSemver(installed, candidate) === 1) {
          throw new Error("已安装的核心版本（" + installed + "）高于安装源版本（" + candidate + "），拒绝降级。如需降级，请显式设置 allowDowngrade: true。");
        }
      }
      const args = [script, "--json", "--yes", "--source", repoSource, "--evolver-home", evolverHome,
        ...(upgrade ? ["--upgrade-install-id", upgrade.installId, "--upgrade-version", pluginVersion,
          "--no-seed-pack", "--no-sync", "--no-shim"] : []),
        ...(packUrl ? ["--pack", packUrl] : []), ...(input.installScheduler === false ? ["--no-scheduler"] : []),
        ...(input.allowDowngrade === true ? ["--allow-downgrade"] : []),
        ...(input.force === true ? ["--force"] : []), ...(opts.binDir ? ["--bin-dir", opts.binDir] : [])];
      // Use the host to bootstrap the installer. The installer separately resolves
      // and verifies the standalone Node used by core commands and persisted launchers.
      const receipt = await childOutput(process.execPath, args, opts, "安装核心", true);
      if (!isRecord(receipt) || typeof receipt.ok !== "boolean") throw new Error("核心安装结果不符合预期");
      const init = isRecord(receipt.init) ? receipt.init : {};
      const sync = isRecord(init.sync) ? init.sync : {};
      const starterPack = isRecord(init.starterPack) ? init.starterPack : {};
      const parsedDoctor = evolverCoreInstallRpc.output.shape.doctor.safeParse(receipt.doctor);
      const report = parsedDoctor.success ? parsedDoctor.data : null;
      const doctor = report && { ...report, checks: report.checks.map((check) => ({ ...check, detail: details(check.detail) })) };
      const installedVersion = asString(receipt.packageVersion);
      const cliPath = asString(receipt.cliEntryPath);
      const ok = receipt.ok && doctor?.ok === true && installedVersion !== null && cliPath !== null;
      result = evolverCoreInstallRpc.output.parse({
        ok, installedVersion, cliPath, evolverHome,
        coreDir: asString(receipt.coreDir), shimPath: asString(receipt.shimPath),
        packVersion: asString(sync.version) ?? asString(starterPack.version),
        syncedTargets: asStringArray(sync.syncedTargets), scheduler: asString(init.scheduler), doctor,
        warnings: [...new Set([...asStringArray(receipt.warnings), ...asStringArray(sync.warnings)].map(details))],
        error: ok ? null : details(asString(receipt.error) ?? (receipt.rolledBack === true ? "核心升级体检未通过，已恢复上一版核心" :
          doctor?.ok === false ? "核心已安装，但体检未通过" : "未能确认核心安装及体检成功")),
      });
    } catch (error) {
      result = installFailure(evolverHome, opts.signal?.aborted && !(error instanceof LifecycleStopError)
        ? "安装已取消，请刷新状态确认实际结果" : details(errorMessage(error)));
    } finally {
      if (clone) {
        try { fs.rmSync(clone, { recursive: true, force: true }); }
        catch { result.warnings.push("未能清理临时安装源"); }
      }
    }
    return result;
}

function uninstallFailure(error: string): EvolverCoreUninstallResult {
  return {
    ok: false, configRemoved: false, dataRemoved: false, coreRemoved: false, removedDataPaths: [],
    removedShims: [], preservedPaths: [], warnings: [], error,
  };
}

function requireUninstallResult(receipt: unknown): Record<string, unknown> {
  if (!isRecord(receipt) || typeof receipt.ok !== "boolean") throw new Error("核心卸载结果不符合预期");
  if (!receipt.ok) return receipt;
  if (typeof receipt.configRemoved !== "boolean" || typeof receipt.dataRemoved !== "boolean" ||
    !Array.isArray(receipt.removedDataPaths) || !Array.isArray(receipt.preservedPaths)) {
    throw new Error("此 CLI 未返回可信的配置和数据保留结果，已停止进一步清理");
  }
  return receipt;
}

function existingEntry(file: string) {
  try { return fs.lstatSync(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function configuredPackRemote(home: string): string | undefined {
  const homeEntry = existingEntry(home);
  if (!homeEntry?.isDirectory() || homeEntry.isSymbolicLink()) return;
  return asString(readLooseConfig(home).config?.pack?.remoteUrl) ?? undefined;
}

function relativeTo(root: string, child: string): boolean {
  const relative = path.relative(root, child);
  return relative !== "" && relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}

function samePath(a: string, b: string): boolean {
  const normalized = (file: string) => IS_WINDOWS ? path.resolve(file).toLowerCase() : path.resolve(file);
  if (normalized(a) === normalized(b)) return true;
  try { return normalized(fs.realpathSync(a)) === normalized(fs.realpathSync(b)); }
  catch { return false; }
}

function prospectiveRealPath(file: string): string {
  if (existingEntry(file)) return fs.realpathSync(file);
  const parent = path.dirname(file);
  if (parent === file) throw new Error("找不到安装所在的文件系统根目录");
  return path.join(prospectiveRealPath(parent), path.basename(file));
}

function overlaps(a: string, b: string): boolean {
  const resolve = (file: string) => {
    const real = prospectiveRealPath(path.resolve(file));
    return IS_WINDOWS ? real.toLowerCase() : real;
  };
  const left = resolve(a);
  const right = resolve(b);
  return left === right || relativeTo(left, right) || relativeTo(right, left);
}

function extractManagedShimTarget(file: string): string | null {
  if (!existingEntry(file)?.isFile()) return null;
  const lines = fs.readFileSync(file, "utf8").trimEnd().split(/\r?\n/);
  if (lines.length !== 3) return null;
  const header = lines[0]!;
  const marker = lines[1]!;
  const invocation = lines[2]!;
  let target: string | undefined;
  if (header.toLowerCase() === "@echo off" && marker.toLowerCase() === "rem " + SHIM_MARKER) {
    target = /^"[^"\r\n]+" "([^"\r\n]+)" %\*$/.exec(invocation)?.[1]?.replaceAll("%%", "%");
  } else if (header === "#!/bin/sh" && marker === "# " + SHIM_MARKER) {
    target = /^exec '((?:[^'\r\n]|'\\'')*)' '((?:[^'\r\n]|'\\'')*)' "\$@"$/.exec(invocation)?.[2]?.replaceAll("'\\''", "'");
  }
  return target && path.isAbsolute(target) ? target : null;
}

function isManagedShim(shim: string, cli: string): boolean {
  const target = extractManagedShimTarget(shim);
  return target !== null && samePath(target, cli);
}

export function uninstallCoreFromPlugin(input: EvolverCoreUninstallInput, opts: EvolverCoreLifecycleOptions = {}): Promise<EvolverCoreUninstallResult> {
  return withLifecycleLock(async () => {
    const evolverHome = resolveDataHome(opts.evolverHome);
    const deleteConfig = input.deleteConfig === true;
    const deleteData = input.deleteData === true;
    const keepCore = input.keepCore === true;
    let remoteUrl: string | undefined;
    // AE-F3 (dispatch 137-C): include evolverHome so uninstall fs/realpath errors and
    // receipt details never leak a custom non-OS-home data home (REQ-11).
    const details = (value: string) => cleanDetail(value, [evolverHome, remoteUrl ?? undefined]);
    const flags = [deleteConfig ? "--delete-config" : "--keep-config", deleteData ? "--delete-data" : "--keep-data"];
    let result = uninstallFailure("核心未确认卸载成功");
    try {
      if (opts.signal?.aborted) throw new Error("操作已取消");
      const script = siblingScript("uninstall", opts.sourceModuleDirs);
      const unsafeHome = () => {
        const stat = existingEntry(evolverHome);
        return stat && (!stat.isDirectory() || stat.isSymbolicLink());
      };
      const refusedHome = () => ({
        ...uninstallFailure("已拒绝清理链接或非目录的安装位置"), preservedPaths: [evolverHome],
        warnings: ["已保留链接或非目录的安装位置"],
      });
      if (!script && unsafeHome()) return refusedHome();
      const args = ["--json", "--yes", "--evolver-home", evolverHome, ...flags,
        ...(keepCore ? ["--keep-core"] : []), ...(opts.binDir ? ["--bin-dir", opts.binDir] : [])];
      const runUninstall = async () => {
        if (!script && unsafeHome()) return refusedHome();
        if (opts.signal?.aborted) throw new Error("操作已取消");
        remoteUrl = configuredPackRemote(evolverHome);
        const core = path.join(evolverHome, "core");
        if (!script) {
          const localRepo = asString(readLooseConfig(evolverHome).config?.pack?.localRepo);
          if (localRepo && overlaps(expandHome(localRepo), core)) {
            return { ...uninstallFailure("已拒绝卸载：配置的方法论包路径与托管核心目录重叠"), preservedPaths: [core] };
          }
        }
        const installation = !script ? managedInstallRegistration(evolverHome) : null;
        const invocation = script ? { command: process.execPath, argv: [script, ...args], entry: script, launchedEntry: script, windowsVerbatimArguments: false } :
          resolveCliInvocation(["uninstall", ...flags], { ...opts, evolverHome });
        if (!script && !installation && existingEntry(core)) {
          const resolvedEntry = (() => {
            try { return fs.realpathSync(invocation.entry); }
            catch { return invocation.entry; }
          })();
          const shimTarget = extractManagedShimTarget(invocation.entry) ?? extractManagedShimTarget(resolvedEntry);
          if (belongsToRegisteredCore(core, invocation.entry) || belongsToRegisteredCore(core, resolvedEntry) ||
              belongsToRegisteredCore(core, invocation.launchedEntry) || (shimTarget && belongsToRegisteredCore(core, shimTarget))) {
            return { ...uninstallFailure("无法确认托管核心归属，已停止执行并保留现有核心目录"), preservedPaths: [core],
              warnings: ["无法安全确认托管核心的归属，已保留：" + core] };
          }
        }
        const receipt = requireUninstallResult(await childOutput(
          invocation.command, invocation.argv, { ...opts, evolverHome }, "卸载核心", true, invocation.windowsVerbatimArguments,
        ));
        if (!receipt.ok) {
          return { ...uninstallFailure(details(asString(receipt.error) ?? "核心未确认卸载成功")),
            preservedPaths: [...new Set(asStringArray(receipt.preservedPaths).map(details))],
            warnings: asStringArray(receipt.warnings).map(details) };
        }
        result = {
          ok: true, configRemoved: receipt.configRemoved === true, dataRemoved: receipt.dataRemoved === true,
          coreRemoved: Boolean(script && receipt.coreRemoved === true), removedDataPaths: asStringArray(receipt.removedDataPaths),
          removedShims: asStringArray(receipt.removedShims), preservedPaths: asStringArray(receipt.preservedPaths),
          warnings: asStringArray(receipt.warnings).map(details), error: null,
        };
        if (!script) {
          const stillOwned = () => {
            const current = managedInstallRegistration(evolverHome);
            return installation && current && (installation.installId !== null ? current.installId === installation.installId
              : current.ino === installation.ino && current.dev === installation.dev);
          };
          if (installation && stillOwned()) {
            const shimName = IS_WINDOWS ? "agent-evolver.cmd" : "agent-evolver";
            const shims = new Set(installation.shims);
            if (opts.binDir) shims.add(path.resolve(opts.binDir, shimName));
            for (const shim of shims) {
              if (!path.isAbsolute(shim) || path.basename(shim) !== shimName || !existingEntry(shim)) continue;
              if (isManagedShim(shim, installation.cli)) {
                fs.unlinkSync(shim);
                result.removedShims.push(shim);
              } else {
                result.preservedPaths.push(shim);
                result.warnings.push("未移除归属不明的启动器：" + shim);
              }
            }
            if (!keepCore && stillOwned()) {
              fs.rmSync(installation.core, { recursive: true });
              result.coreRemoved = true;
            }
          }
          if (!result.coreRemoved && (installation || existingEntry(core))) {
            result.preservedPaths.push(core);
            if (!keepCore || (installation && !stillOwned())) {
              result.warnings.push("无法安全确认托管核心的归属，已保留：" + core);
            }
          }
        }
        result.preservedPaths = [...new Set(result.preservedPaths)];
        return result;
      };
      result = !script && existingEntry(evolverHome) ? await withLifecycleFileLock(evolverHome, runUninstall) : await runUninstall();
    } catch (error) {
      result.ok = false;
      result.error = opts.signal?.aborted && !(error instanceof LifecycleStopError)
        ? "卸载已取消，请刷新状态确认实际结果" : details(errorMessage(error));
    }
    return evolverCoreUninstallRpc.output.parse(result);
  });
}
