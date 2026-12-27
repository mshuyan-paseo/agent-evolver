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
// Declarative policy only: all URL/userinfo parsing is owned by the promoted shared master.
const TRANSPORT_NETWORK_POLICY = {
  internalHosts: true,
  ipv4: "private",
  ipv6: "private",
  internalHostPlaceholder: "<INTERNAL_HOST>",
  ipv4Placeholder: "<IP>",
  ipv6Placeholder: "<INTERNAL_HOST>",
} as const;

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
const URL_TOKEN_TERMINATOR = /[\s"<>\u2026]/;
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
  String.raw`(?<![A-Za-z0-9+._-])(?:(?:${urlSchemeWithControlGaps("http")}s?${URL_SCHEME_CONTROL_GAP}:|${urlSchemeWithControlGaps("ws")}s?${URL_SCHEME_CONTROL_GAP}:|${urlSchemeWithControlGaps("ftp")}:|${urlSchemeWithControlGaps("file")}:)[\/\\\t\r\n]*|(?:${urlSchemeWithControlGaps("ssh")}:|${urlSchemeWithControlGaps("git")}:)\/\/)`,
  "gi",
);

// 240-G-r3修复引入R1: only continue across CR/LF while the break is genuinely inside an unclosed
// userinfo/credential structure. A completed host (dot-labelled, bracketed IPv6), an already
// closed userinfo (`@` in the prefix), or a numeric `:port` prefix never continues; nor does a
// next line that starts with `@` (ordinary mention/e-mail continuation).
function closedHostOrPortPrefix(authoritySoFar: string): boolean {
  const compact = authoritySoFar.replace(/[\t\r\n]/g, "");
  if (!compact) return false;
  if (compact.includes("@") || compact.includes("]") || compact.includes(".")) return true;
  const colon = compact.lastIndexOf(":");
  if (colon < 0) return false;
  const suffix = compact.slice(colon + 1);
  return suffix.length > 0 && /^\d+$/.test(suffix);
}

function unclosedUserinfoPasswordPrefix(authoritySoFar: string): boolean {
  const compact = authoritySoFar.replace(/[\t\r\n]/g, "");
  if (!compact || compact.includes("@") || compact.includes("]") || compact.includes(".")) return false;
  const colon = compact.lastIndexOf(":");
  if (colon < 0) return false;
  const suffix = compact.slice(colon + 1);
  return suffix.length === 0 || !/^\d+$/.test(suffix);
}

function lineBreakContinuesUserinfo(value: string, pos: number, special: boolean, authoritySoFar: string): boolean {
  let i = pos;
  while (i < value.length && (value[i] === "\t" || value[i] === "\r" || value[i] === "\n")) i += 1;
  // Never treat a next line beginning with @ as part of this URL (e.g. `https://host\n@alice`).
  if (i >= value.length || value[i] === "@") return false;
  let colonIndex = -1;
  for (; i < value.length; i += 1) {
    const ch = value[i]!;
    if (ch === "\t" || ch === "\r" || ch === "\n") continue;
    if (ch === "@") {
      if (colonIndex >= 0) {
        // `:80@example.com` / `:443@alice` style mention continuation is not userinfo.
        const afterColon = value.slice(colonIndex + 1, i).replace(/[\t\r\n]/g, "");
        if (afterColon.length > 0 && /^\d+$/.test(afterColon)) return false;
        return !closedHostOrPortPrefix(authoritySoFar);
      }
      // Continuation has no colon: only a prefix already inside `user:partial-password` may join.
      return unclosedUserinfoPasswordPrefix(authoritySoFar);
    }
    if (ch === "/" || ch === "?" || ch === "#" || (special && ch === "\\") || URL_TOKEN_TERMINATOR.test(ch)) return false;
    if (ch === ":" && colonIndex < 0) colonIndex = i;
  }
  return false;
}

function scanUrlTokenEnd(value: string, start: number, special: boolean): number {
  let i = start;
  while (i < value.length) {
    const ch = value[i]!;
    if (ch === "\t") { i += 1; continue; }
    if (ch === "\r" || ch === "\n") {
      if (lineBreakContinuesUserinfo(value, i, special, value.slice(start, i))) { i += 1; continue; }
      break;
    }
    if (ch === "/" || (special && ch === "\\") || ch === "?" || ch === "#") break;
    if (URL_TOKEN_TERMINATOR.test(ch)) break;
    i += 1;
  }
  while (i < value.length && !URL_TOKEN_TERMINATOR.test(value[i]!)) i += 1;
  return i;
}

// 240-G-r4修复引入1: only fixed, well-known non-credential VCS transport usernames may be
// preserved. Arbitrary usernames, service-account names or token-shaped values (`ghp_…`) are
// never treated as ordinary transport shape.
const TRANSPORT_USERNAMES = new Set(["git", "hg"]);
const TRANSPORT_PROTOCOLS = /^(?:ssh|git|git\+ssh|ssh\+git):$/i;

/** Raw authority userinfo for a whitelisted transport username, allowing an explicit empty
 * password colon (`git:@`) only so it can be redacted to a stable placeholder instead of restored. */
function transportRawUserinfo(raw: string): string | null {
  const schemeEnd = raw.indexOf("://");
  if (schemeEnd < 0) return null;
  let authorityEnd = schemeEnd + 3;
  while (authorityEnd < raw.length && !/[/?#]/.test(raw[authorityEnd]!)) authorityEnd += 1;
  const rawAuthority = raw.slice(schemeEnd + 3, authorityEnd);
  const at = rawAuthority.indexOf("@");
  if (at <= 0 || rawAuthority.indexOf("@", at + 1) !== -1) return null;
  const userinfo = rawAuthority.slice(0, at);
  return /^(?:git|hg):?$/i.test(userinfo) ? userinfo : null;
}

const isTransportUsernameOnlyUrl = (url: URL, rawAddress?: string): boolean =>
  TRANSPORT_PROTOCOLS.test(url.protocol) && TRANSPORT_USERNAMES.has(url.username.toLowerCase()) &&
  !url.password && !url.search && !url.hash &&
  (rawAddress === undefined || transportRawUserinfo(rawAddress) !== null);

function sanitizeMatchedUrlToken(raw: string, preceding: string): string {
  const suffix = trailingUrlSuffix(raw, preceding);
  const address = raw.slice(0, raw.length - suffix.length);
  try {
    const url = new URL(address);
    if ((!url.username && !url.password && !url.search && !url.hash) || isTransportUsernameOnlyUrl(url, address)) return raw;
    url.username = url.password = url.search = url.hash = "";
    return url.href + suffix;
  } catch {
    if (isTrustedRedactedUrlToken(address)) return raw;
    // r15 emits angle private-network placeholders for ws/wss/ftp too. WHATWG cannot parse the
    // placeholder host; keep the already-redacted token for AE's fragment strip/normalizer.
    if (/^(?:wss?|ftp):\/\/(?:\[REDACTED\]@|<redacted>@)(?:<INTERNAL_HOST>|<IP>)/i.test(address)) return raw;
    return "[来源地址]" + suffix;
  }
}

/** Trailing punctuation belongs to the sentence, except a `]` closing a redaction placeholder. */
function trailingUrlSuffix(raw: string, preceding: string): string {
  const closingQuote = preceding === "'" ? raw.lastIndexOf("'") : -1;
  if (closingQuote >= 0 && /^[,;:.)\]]*$/.test(raw.slice(closingQuote + 1))) return raw.slice(closingQuote);
  const protectedPlaceholder = /(?:\[(?:邮箱已隐藏|REDACTED(?::[^\]\s]+)?|redacted|来源地址)\]|<(?:email|redacted|HOME|PATH|HOST_PATH|INTERNAL_HOST|IP|REDACTED:[^>\s]+)>)(?=[,;:.)\]]*$)/.exec(raw);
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

function sanitizeEmbeddedUrls(value: string): string {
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
    const legacyCanonical = /^(?:https?|ssh|git|file):\/\/$/i.test(prefix) && !/[\t\r\n]/.test(raw);
    out += legacyCanonical || isTrustedRedactedUrlToken(raw)
      ? raw : sanitizeMatchedUrlToken(raw, start > 0 ? value[start - 1]! : "");
    last = end;
  }
  out += value.slice(last);
  return out;
}

// 240-G-qwen r2 必修-2/B/C/D/E + 修复引入F2: the transport URL pipeline no longer shields a username
// slice and guesses whether the shared master left the body unchanged. Every ssh/git/git+ssh/ssh+git
// token is explicitly parsed (scheme / userinfo class / host / port / path / query / fragment), its
// deterministic idempotent terminal is computed UP FRONT, and the raw token is swapped for an inert
// pure-ASCII sentinel so the shared master only redacts the surrounding prose (never swallowing the
// tail after [路径已隐藏]). The terminal is restored in place afterwards. Private hosts hide
// host+port+path+query+fragment; public hosts strip non-whitelist userinfo and independently redact
// path secrets. Terminals are re-detected on the second pass and preserved byte-for-byte.
type TransportUserinfoClass = "whitelist" | "emptyColon" | "alias" | "password" | "none";
interface ParsedTransport {
  scheme: string; cat: TransportUserinfoClass; username: string;
  host: string; port: string; path: string; query: string; fragment: string;
  isPrivate: boolean; placeholder: string;
}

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

function parseTransportToken(address: string): ParsedTransport {
  const schemeEnd = address.indexOf("://");
  const scheme = address.slice(0, schemeEnd);
  const rest = address.slice(schemeEnd + 3);
  let authEnd = 0;
  while (authEnd < rest.length && !/[/?#]/.test(rest[authEnd]!)) authEnd += 1;
  const authority = rest.slice(0, authEnd);
  let path = rest.slice(authEnd);
  let query = "";
  let fragment = "";
  const h = path.indexOf("#");
  if (h >= 0) { fragment = path.slice(h); path = path.slice(0, h); }
  const q = path.indexOf("?");
  if (q >= 0) { query = path.slice(q); path = path.slice(0, q); }
  const lastAt = authority.lastIndexOf("@");
  const userinfo = lastAt >= 0 ? authority.slice(0, lastAt) : null;
  const hostport = lastAt >= 0 ? authority.slice(lastAt + 1) : authority;
  let host = hostport;
  let port = "";
  if (hostport.startsWith("[")) {
    const close = hostport.indexOf("]");
    if (close >= 0) {
      host = hostport.slice(0, close + 1);
      const after = hostport.slice(close + 1);
      if (/^:\d+$/.test(after)) port = after;
    }
  } else {
    const colon = hostport.lastIndexOf(":");
    if (colon >= 0 && /^\d+$/.test(hostport.slice(colon + 1))) {
      host = hostport.slice(0, colon);
      port = hostport.slice(colon);
    }
  }
  let cat: TransportUserinfoClass;
  let username = "";
  if (userinfo === null || userinfo.length === 0) {
    cat = "none";
  } else {
    const colon = userinfo.indexOf(":");
    if (colon < 0) {
      username = userinfo;
      cat = /^(?:git|hg)$/i.test(userinfo) ? "whitelist" : "alias";
    } else {
      username = userinfo.slice(0, colon);
      cat = userinfo.slice(colon + 1).length === 0 ? "emptyColon" : "password";
    }
  }
  const { isPrivate, placeholder } = classifyTransportHost(host);
  return { scheme, cat, username, host, port, path, query, fragment, isPrivate, placeholder };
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

function transportTerminal(p: ParsedTransport): string {
  if (p.isPrivate) {
    const at = p.cat === "whitelist" || p.cat === "alias" || p.cat === "password" ? "[REDACTED]@" : "";
    const hasContent = p.path.length > 0 || p.query.length > 0 || p.fragment.length > 0;
    return `${p.scheme}://${at}${p.placeholder}${hasContent ? "[路径已隐藏]" : ""}`;
  }
  const keptUser = p.cat === "whitelist" ? `${p.username}@` : "";
  return `${p.scheme}://${keptUser}${p.host}${p.port}${redactPublicTransportPath(p.path)}`;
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
  let end = token.length;
  while (end > 0) {
    const ch = token[end - 1]!;
    if (!",;:.)]".includes(ch)) break;
    if (ch === "]" && (hasBracketHost || /\[[^\[\]\s]+\]$/.test(token.slice(0, end)))) break;
    end -= 1;
  }
  return token.slice(end);
}

/** True when the authority is a complete credential-less host (dotted name / IPv4 / bracketed IPv6 /
 * localhost / already-redacted network placeholder), not a bare unclosed username such as
 * `CANARYUSER` whose password may sit on the next line. */
function isCompleteHostAuthority(authority: string): boolean {
  if (authority.includes("@")) return false;
  let host = authority;
  const colon = authority.lastIndexOf(":");
  if (colon >= 0 && /^\d{1,5}$/.test(authority.slice(colon + 1))) {
    const port = Number(authority.slice(colon + 1));
    if (port >= 1 && port <= 65535) host = authority.slice(0, colon);
  }
  const stripped = host.endsWith(".") ? host.slice(0, -1) : host;
  if (stripped === "<INTERNAL_HOST>" || stripped === "<IP>") return true;
  if (host.startsWith("[")) return true;
  if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(stripped)) return true;
  if (stripped.toLowerCase() === "localhost") return true;
  return /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}$/.test(stripped);
}

// 240-G-neon r4 可选1: Unicode invisible format/zero-width characters that JS `/\s/u` does not
// classify as whitespace (e.g. U+200B ZWSP, U+180E MVS); strip them when testing whether a
// line-ending special-scheme URL authority is complete so R98 cannot merge across `\n` to `@mention`.
const INVISIBLE_LINE_END_FORMAT_RE = /[\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]+$/;

/** Pick a 1-char non-WHATWG-ignored whitespace boundary not present in `text` to stop R98's
 * WHATWG LF-stripper from merging a credential-less authority-only URL line with the next line's
 * `@mention`/e-mail, WITHOUT ever bypassing R98 redaction for the URL itself (240-G-neon r3 必修1). */
function chooseLineBoundaryGuard(text: string): string {
  for (const ch of ["\f", "\v", "\u2028", "\u2029"]) {
    if (!text.includes(ch)) return ch;
  }
  let idx = 0;
  while (text.includes(` \uE102${idx}`)) idx += 1;
  return ` \uE102${idx}`;
}


// R142 r8 (家-pc 独立终审 #2/#3/#4): ONE-WAY layered AE policy.
//   command/spawn + known-source labels -> boundary guard / safe transport annotations
//   -> promoted r15 credential+network master on original bytes (NO maxLength here)
//   -> AE post-policy: private hosts/paths, public terminals, canonical URLs, URL fragments
//   -> absolute final 800-char cap. There is no credential sentinel/restore table and nothing
//      can expand or rewrite the terminal after the cap.
const POST_TRANSPORT_TOKEN_RE = /(?<![A-Za-z0-9+._-])(?:git\+ssh|ssh\+git|ssh|git):\/\/(?:<INTERNAL_HOST>|<IP>|[^\s"'<>\u2026])+/gi;
const LEGIT_TRANSPORT_TERMINAL = /^(?:git\+ssh|ssh\+git|ssh|git):\/\/(?:\[REDACTED\]@)?(?:<INTERNAL_HOST>|<IP>)(?:\[路径已隐藏\])?$/i;
const LEGIT_TRANSPORT_TOKEN_FULL = /^(?:git\+ssh|ssh\+git|ssh|git):\/\/(?:\[REDACTED\]@)?(?:<INTERNAL_HOST>|<IP>)(?:\[路径已隐藏\])?[,;:.)\]]*$/i;
const SPAWN_COMMAND_LINE_RE = /command failed:|\bspawn(?:sync)?(?:\s+|\s*\()/i;
const QUOTED_QUERY_URL_RE = /(?:https?|wss?|ftp):\/\/[^\s/'"]+:[^\s/'"]+@[^\s'",]+\?(?:(?!(?:https?|wss?|ftp):\/\/)[^\s<>])*?(?=\s|$|[),.;:](?:\s|$)|,(?:https?|wss?|ftp):\/\/|'(?:[,;:.)\]]*(?:\s|$)))/gi;
const HAS_TRANSPORT_SCHEME_RE = /(?:git\+ssh|ssh\+git|ssh|git):\/\//i;
const CROSS_LINE_TRANSPORT_RE = /((?:git\+ssh|ssh\+git|ssh|git):\/\/[^\s@]+)\n(?=[^\s@]+@)/gi;
const SCP_STANDALONE_RE = /(?<![\/\w.+%:-])[\w.+%-]+@(?:\[[\da-f:%._-]+\]|[\w.-]+):[^\s'"<>]+/gi;
const IPV4_EMPTY_PORT_RE = /(\b(?:\d{1,3}\.){3}\d{1,3}):\/(?!\/)/g;
const TRANSPORT_PERCENT_HOST_RE = /(?:git\+ssh|ssh\+git|ssh|git):\/\/[^\s"'<>]+/gi;
const INVISIBLE_PORT_LINE_END_RE = /(?<![A-Za-z0-9+._-])https?:\/\/[^\s"'<>/?#@]+:\d+[\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]+(?=\n@)/gi;
const FILE_AUTH_URL_RE = /\bfile:\/\/(?=[^\n]*@[A-Za-z0-9.<>\[\]_:-]+(?:[/?#\[]|\s|$))/gi;
const KEEP_TRANSPORT_USER_RE = /(?<![A-Za-z0-9+._-])((?:git\+ssh|ssh\+git|ssh|git):\/\/)(git|hg)(:?)@(?=[A-Za-z0-9\[])/gi;
const ALREADY_FINAL_TRANSPORT_RE = /(?:git\+ssh|ssh\+git|ssh|git):\/\/(?:\[REDACTED\]@)?(?:<INTERNAL_HOST>|<IP>)(?:\[路径已隐藏\])?(?=$|[\s"'<>\u2026,;:.)\]])/gi;
const PREEXISTING_TRUSTED_NON_HTTP_RE = /(?<![A-Za-z0-9+._-])(?:wss?|ftp|file):\/\/\[REDACTED\]@([^\s"'<>\u2026/?#]+)(?:\/[^\s"'<>\u2026?#]*)?(?=$|[\s"'<>\u2026,;:.)\]])/gi;
const LINE_END_COMPLETE_HOST_RE = /(?<![A-Za-z0-9+._-])(?:https?|wss?|ftp|file):\/\/((?:<INTERNAL_HOST>|<IP>|[^\s"'<>\u2026/?#@])+)(?=\n)/gi;
const EMITTED_PRIVATE_NON_TRANSPORT_RE = /(?<![A-Za-z0-9+._-])(?:wss?|ftp|file):\/\/(?:\[REDACTED\]@|<redacted>@)?(?:<INTERNAL_HOST>|<IP>)[^\s"'\u2026]*/gi;
const PREPARED_CANONICAL_URL_RE = /\b(?:https?|wss?|ftp|git\+ssh|ssh\+git|ssh|git|file):\/\/[^\s"<>\u2026]+/gi;
const POST_FRAGMENT_STRIP_RE = /([A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s#"'<>]*<[^<>\s]+>[^\s#"'<>]*|[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s#"'<>]+)#[^\s"']*/g;
const NON_CANONICAL_URL_HINT_RE = /[\t\r\n]|(?:https?|wss?|ftp|file):(?:\\|\/(?!\/)|\/\/\/)/i;
const DETAIL_BUDGET_EARLY_STOP = 860;
const SAFE_WINDOW_THRESHOLD = 4096;
const SAFE_WINDOW_MIN_CUT = 3200;
const SAFE_WINDOW_MAX_SCAN = 4800;

/**
 * Find a mathematically safe element/line prefix >= 3200 chars in a long input so r15 only
 * needs to process a complete prefix window when that window already saturates the 800-char
 * final budget (if the redacted window shrinks to <= 800 chars, the caller falls back to full).
 * For JSON string arrays (`["...", ...]`), emits a valid JSON closed prefix (`..."]`) verified by
 * `JSON.parse` so r15's JSON-carrier parser operates identically to the full array while the
 * temporary `]` sits far past the 800-char cap. Never splits inside quotes, PEM blocks, single
 * long tokens/paths/URLs, or an unclosed `scheme://user:pass` waiting for a later `@host`.
 */
function findSafeDetailWindow(text: string): string | null {
  if (text.length <= SAFE_WINDOW_THRESHOLD) return null;
  const limit = Math.min(text.length, SAFE_WINDOW_MAX_SCAN);
  if (text.slice(0, limit).includes("-----BEGIN")) return null;
  const isJsonArrayCandidate = text.charCodeAt(0) === 91 && text.charCodeAt(text.length - 1) === 93;
  // Never slice mid-way through a JSON object literal `{...}` without balanced closing.
  if (text.charCodeAt(0) === 123) return null;
  let inDouble = false;
  let inSingle = false;
  let bsRun = 0;
  let inUrl = false;
  let urlHasCredColon = false;
  let urlSeenAt = false;
  for (let i = 0; i < limit; i += 1) {
    const c = text.charCodeAt(i);
    if (c === 92) { bsRun += 1; continue; }
    if (c === 34 && !inSingle && (bsRun & 1) === 0) {
      inDouble = !inDouble;
      if (!inDouble && inUrl && (!urlHasCredColon || urlSeenAt)) {
        inUrl = false;
        urlHasCredColon = false;
        urlSeenAt = false;
      }
      bsRun = 0;
      if (
        isJsonArrayCandidate &&
        !inDouble &&
        !inUrl &&
        i >= SAFE_WINDOW_MIN_CUT &&
        i + 2 < text.length &&
        text.charCodeAt(i + 1) === 44 && // ','
        text.charCodeAt(i + 2) === 34 // '"'
      ) {
        const closed = text.slice(0, i + 1) + "]";
        try {
          const parsed: unknown = JSON.parse(closed);
          if (Array.isArray(parsed) && parsed.every((item) => typeof item === "string")) {
            return closed;
          }
        } catch {
          return null;
        }
      }
      continue;
    }
    if (c === 39 && !inDouble && (bsRun & 1) === 0) {
      inSingle = !inSingle;
      bsRun = 0;
      continue;
    }
    bsRun = 0;
    if (c === 58 && i + 2 < limit && text.charCodeAt(i + 1) === 47 && text.charCodeAt(i + 2) === 47) {
      inUrl = true;
      urlHasCredColon = false;
      urlSeenAt = false;
      i += 2;
      continue;
    }
    if (inUrl) {
      if (c === 64) {
        urlSeenAt = true;
      } else if (c === 58 && !urlSeenAt) {
        urlHasCredColon = true;
      } else if ((c === 32 || c === 10 || c === 13) && !inDouble && !inSingle && (!urlHasCredColon || urlSeenAt)) {
        inUrl = false;
        urlHasCredColon = false;
        urlSeenAt = false;
      }
    }
    if (!isJsonArrayCandidate && !inDouble && !inSingle && !inUrl && i >= SAFE_WINDOW_MIN_CUT) {
      if (c === 10) {
        // Never split right before a cross-line `@mention` or `user:pass@` continuation.
        const nextCh = i + 1 < text.length ? text[i + 1]! : "";
        if (nextCh && nextCh !== "@" && nextCh !== ":") return text.slice(0, i + 1);
      } else if (c === 32 && i + 1 < text.length) {
        const prevCh = i > 0 ? text[i - 1]! : "";
        const nextCh = text[i + 1]!;
        if (prevCh !== ":" && prevCh !== "@" && nextCh !== "@" && nextCh !== ":") return text.slice(0, i + 1);
      }
    }
  }
  return null;
}

function pickFreePrivateChar(text: string, from: number, exclude = -1): string {
  for (let c = from; c <= 0xf8ff; c += 1) {
    if (c === exclude) continue;
    const ch = String.fromCharCode(c);
    if (!text.includes(ch)) return ch;
  }
  return String.fromCharCode(from);
}

function canonicalizeUrlTokenInLine(
  address: string,
  preceding: string,
  preexistingTrustedNonHttp: Set<string>,
): string {
  const suffix = trailingUrlSuffix(address, preceding);
  const addressBase = address.slice(0, address.length - suffix.length);
  try {
    const url = new URL(addressBase);
    if ((!url.username && !url.password && !url.search && !url.hash) ||
        isTransportUsernameOnlyUrl(url, addressBase) ||
        (!url.search && !url.hash && preexistingTrustedNonHttp.has(addressBase))) {
      return address;
    }
    url.username = url.password = url.search = url.hash = "";
    return url.href + suffix;
  } catch {
    if (/^file:\/\/\[REDACTED\]@/i.test(addressBase)) {
      return addressBase.replace(/[?#].*$/, "") + suffix;
    }
    if (/\[邮箱已隐藏\]|\[REDACTED\]|\[redacted\]|<email>|<redacted>|\[来源地址\]|<INTERNAL_HOST>|<IP>/.test(address)) return address;
    return "[来源地址]" + suffix;
  }
}

/** Single-pass bounded URL canonicalizer over already r15-redacted text. Stops once >= 860
 * finalized characters have been emitted (left-to-right per-URL rewrites never shorten earlier
 * output), avoiding thousands of redundant `new URL()` calls on long inputs beyond the 800 cap. */
function canonicalizeLinesBounded(
  text: string,
  preexistingTrustedNonHttp: Set<string>,
): string {
  const hasNewline = text.includes("\n") || text.includes("\r");
  const lines = hasNewline ? text.split(/\r?\n/) : [text];
  const outLines: string[] = [];
  let emitted = 0;
  for (let li = 0; li < lines.length; li += 1) {
    const line = lines[li]!;
    if (SPAWN_COMMAND_LINE_RE.test(line)) {
      outLines.push("子进程执行失败");
      emitted += 8;
      if (emitted > DETAIL_BUDGET_EARLY_STOP) break;
      continue;
    }
    if (!line.includes("://")) {
      outLines.push(line);
      emitted += line.length + 1;
      if (emitted > DETAIL_BUDGET_EARLY_STOP) break;
      continue;
    }
    PREPARED_CANONICAL_URL_RE.lastIndex = 0;
    let outLine = "";
    let last = 0;
    let match: RegExpExecArray | null;
    while ((match = PREPARED_CANONICAL_URL_RE.exec(line))) {
      const start = match.index;
      if (start < last) continue;
      const chunk = match[0];
      outLine += line.slice(last, start);
      // Split adjacent `url1,https://url2` without an expensive per-char negative lookahead.
      const innerScheme = chunk.indexOf("://", 3);
      let token = chunk;
      let tokenEnd = start + chunk.length;
      if (innerScheme > 0) {
        let splitAt = innerScheme - 1;
        while (splitAt > 0 && /[A-Za-z0-9+.-]/.test(chunk[splitAt - 1]!)) splitAt -= 1;
        if (splitAt > 0 && /[,;]/.test(chunk[splitAt - 1]!)) {
          token = chunk.slice(0, splitAt);
          tokenEnd = start + splitAt;
          PREPARED_CANONICAL_URL_RE.lastIndex = tokenEnd;
        }
      }
      outLine += canonicalizeUrlTokenInLine(token, start > 0 ? line[start - 1]! : "", preexistingTrustedNonHttp);
      last = tokenEnd;
      if (emitted + outLine.length > DETAIL_BUDGET_EARLY_STOP) break;
    }
    if (emitted + outLine.length <= DETAIL_BUDGET_EARLY_STOP) {
      outLine += line.slice(last);
    }
    outLines.push(outLine);
    emitted += outLine.length + 1;
    if (emitted > DETAIL_BUDGET_EARLY_STOP) break;
  }
  return hasNewline ? outLines.join("\n") : (outLines[0] ?? "");
}

function capCleanDetailFinal(text: string): string {
  if (text.length <= 800) return text.trim();
  let end = 799; // append counted ellipsis inside 800
  const prefix = text.slice(0, end);
  // Only back off when the 799-char boundary actually slices through a redaction placeholder
  // (never back off to an ordinary JSON array `[` at index 0).
  const torn = /(?:\[[^\]\s]{0,24}|<[^>\s]{0,24})$/.exec(prefix);
  if (torn && /^(?:\[(?:R|r|邮|路|来)|<(?:I|H|P|e|r|R))/.test(torn[0])) {
    end = torn.index;
  }
  return (text.slice(0, end) + "…").trim();
}

export function cleanDetail(value: string, sources: (string | undefined)[] = []): string {
  // Fast safe-window prefix optimization for huge multi-element logs (e.g. 3000 URLs):
  // run the exact same full r15 + AE pipeline on a cleanly closed >=3200-char prefix; accept it
  // ONLY when the redacted prefix already exceeds the 800-char final cap (so bytes after the
  // window can never enter the output). Otherwise fall back to the full input.
  const windowPrefix = findSafeDetailWindow(value);
  if (windowPrefix !== null) {
    const windowResult = cleanDetailUncapped(windowPrefix, sources);
    if (windowResult.length > 800) {
      return capCleanDetailFinal(windowResult);
    }
  }
  return capCleanDetailFinal(cleanDetailUncapped(value, sources));
}

function cleanDetailUncapped(value: string, sources: (string | undefined)[]): string {
  // ---- 1. Error-detail semantics + configured remote literal labels (no credential parsing) ----
  let known: RegExp | null = null;
  if (sources.length > 0) {
    const variants = new Set<string>();
    for (const source of sources) {
      if (!source || source.length < 3 || !REMOTE_URL.test(source)) continue;
      variants.add(source);
      try {
        const withoutAuth = new URL(source);
        withoutAuth.username = withoutAuth.password = withoutAuth.search = withoutAuth.hash = "";
        variants.add(withoutAuth.href);
      } catch { /* literal source still redacted */ }
    }
    if (variants.size > 0) {
      const pattern = [...variants].sort((a, b) => b.length - a.length).map((source) => source.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&")).join("|");
      known = new RegExp(pattern, IS_WINDOWS ? "gi" : "g");
    }
  }
  // Presentation boundary for legacy quoted-query diagnostics: canonicalize ONLY the specific
  // credentialed http(s)/ws(s)/ftp URL token carrying an apostrophe in its query so r15 does not
  // eat the surrounding prose's closing single quote; NEVER skip redactPrivateText for the text.
  const presentationValue = value.includes("?") && value.includes("'")
    ? value.replace(QUOTED_QUERY_URL_RE, (tok: string, offset: number, full: string) =>
        sanitizeMatchedUrlToken(tok, offset > 0 ? full[offset - 1]! : ""))
    : value;
  const hasNewline = presentationValue.includes("\n") || presentationValue.includes("\r");
  let base = hasNewline
    ? presentationValue.split(/\r?\n/).map((line) => (SPAWN_COMMAND_LINE_RE.test(line) ? "子进程执行失败" : line)).join("\n")
    : (SPAWN_COMMAND_LINE_RE.test(presentationValue) ? "子进程执行失败" : presentationValue);
  if (known) base = base.replace(known, "[来源地址]");
  const hasTransport = HAS_TRANSPORT_SCHEME_RE.test(base);
  // Cross-line transport passwords: r15 recognises HTTPS userinfo across LF but not the VCS
  // schemes. Join only an unclosed credential split (no @ before the break; next line ends @),
  // never the ordinary newline @mention/whitelist shapes; r15 then sanitizes the full form raw.
  if (hasTransport && hasNewline) {
    base = base.replace(CROSS_LINE_TRANSPORT_RE, "$1");
  }
  // AE legacy label for standalone SCP/e-mail:port forms, before r15 can reclassify them as mail.
  if (base.includes("@") && base.includes(":")) {
    base = base.replace(SCP_STANDALONE_RE, "[来源地址]");
  }
  // r15's path recognizer misreads the empty port in IPv4 `10.0.0.1:/path` as a drive prefix and
  // eats the last host digit. A transient inert char after the colon (absent from input) keeps
  // r15 processing the full credential/network and is removed immediately after its pass.
  let portGuard: string | null = null;
  if (base.includes(":/")) {
    IPV4_EMPTY_PORT_RE.lastIndex = 0;
    if (IPV4_EMPTY_PORT_RE.test(base)) {
      portGuard = pickFreePrivateChar(base, 0xe210);
      base = base.replace(IPV4_EMPTY_PORT_RE, "$1:" + portGuard + "/");
    }
  }
  // r15 handles ordinary %2E host escapes, but `%67itlab.internal` is misread as `%<HOST><PATH>`.
  // Normalize only percent-encoded bytes inside the transport authority host before r15; raw
  // userinfo is untouched and still flows through the master. AE's validated classifier then
  // decides public/private exactly as in e47.
  if (hasTransport && base.includes("%")) {
    base = base.replace(TRANSPORT_PERCENT_HOST_RE, (token) => {
      const sep = token.indexOf("://");
      const start = sep + 3;
      let end = start;
      while (end < token.length && !/[/?\uE100\uE101]/.test(token[end]!)) end += 1;
      const authority = token.slice(start, end);
      const at = Math.max(authority.lastIndexOf("@"), -1);
      if (at < 0 || authority.startsWith("[")) return token;
      const hostSegment = authority.slice(at + 1);
      const colon = hostSegment.indexOf(":");
      const hostOnly = colon >= 0 ? hostSegment.slice(0, colon) : hostSegment;
      if (!hostOnly.includes("%")) return token;
      const decoded = hostOnly.replace(/%([0-9A-Fa-f]{2})/g, (_m, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
      const suffix = token.slice(start + at + 1 + hostOnly.length);
      return token.slice(0, start + at + 1) + decoded + suffix;
    });
  }
  // Legacy presentation for a port-bearing URL followed by invisible format chars before a
  // newline @mention: canonicalize to the source label before r15 can fold the next line.
  if (hasNewline && base.includes("\n@")) {
    base = base.replace(INVISIBLE_PORT_LINE_END_RE, "[来源地址]");
  }
  // r15's full funnel handles authority schemes, but its file:// path recognizer swallows
  // authority-bearing `file://user:pass@host/...` (and re-run `file://[REDACTED]@host/...`).
  // Route authority-bearing file URLs through an absent mixed-case HTTP alias so r15 sanitizes
  // credentials/network on the original bytes and stays strictly idempotent; plain `file:///path`
  // without `@host` stays on r15's path redactor untouched.
  let fileSchemeGuard: string | null = null;
  if (base.includes("@") && /\bfile:\/\//i.test(base)) {
    FILE_AUTH_URL_RE.lastIndex = 0;
    if (FILE_AUTH_URL_RE.test(base)) {
      FILE_AUTH_URL_RE.lastIndex = 0;
      fileSchemeGuard = ["HTTP", "HtTp", "HTtp", "hTtp", "HttP", "httP"].find((candidate) => !base.includes(candidate + "://")) ?? "HTTP";
      base = base.replace(FILE_AUTH_URL_RE, fileSchemeGuard + "://");
    }
  }
  const rawForMarkers = base;

  // ---- 2a. Restore narrow non-secret transport preservation: fixed git@/hg@ and explicit
  // empty-password git:@/hg:@ only (never arbitrary usernames/tokens or git:pass@). r15 sees a
  // unique absent `<REDACTED:AEKEEP...>@` tag (never a generic `<redacted>@` that could collide
  // with input text), and original bytes are restored right after. ----
  let annStart = "";
  let annEnd = "";
  const ensureAnnDelims = (): void => {
    if (annStart) return;
    const s = pickFreePrivateChar(base, 0xe200);
    annStart = s;
    annEnd = pickFreePrivateChar(base, 0xe201, s.charCodeAt(0));
  };
  const annotations: string[] = [];
  const annotate = (prefix: string): string => {
    ensureAnnDelims();
    const token = annStart + annotations.length.toString(36) + annEnd;
    annotations.push(prefix);
    return token;
  };
  let stamped = base;
  let keepTags: { empty: string; git: string; hg: string; GIT: string; HG: string } | null = null;
  const insertedKeepTags = new Set<"empty" | "git" | "hg" | "GIT" | "HG">();
  if (hasTransport) {
    let keepIdx = 0;
    while (base.includes(`AEKEEP${keepIdx}_`)) keepIdx += 1;
    const kp = `AEKEEP${keepIdx}_`;
    keepTags = {
      empty: `<REDACTED:${kp}E>`,
      git: `<REDACTED:${kp}g>`,
      hg: `<REDACTED:${kp}h>`,
      GIT: `<REDACTED:${kp}G>`,
      HG: `<REDACTED:${kp}H>`,
    };
    const kt = keepTags;
    stamped = stamped.replace(KEEP_TRANSPORT_USER_RE, (_match, prefix: string, user: string, colon: string) => {
      if (colon) { insertedKeepTags.add("empty"); return prefix + kt.empty + "@"; }
      if (user === "git") { insertedKeepTags.add("git"); return prefix + kt.git + "@"; }
      if (user === "hg") { insertedKeepTags.add("hg"); return prefix + kt.hg + "@"; }
      if (user.toUpperCase() === "HG") { insertedKeepTags.add("HG"); return prefix + kt.HG + "@"; }
      insertedKeepTags.add("GIT"); return prefix + kt.GIT + "@";
    });
    if (stamped.includes("<INTERNAL_HOST>") || stamped.includes("<IP>")) {
      stamped = stamped.replace(ALREADY_FINAL_TRANSPORT_RE, (match) => annotate(match));
    }
  }
  // Final-token annotations are ONLY populated AFTER r15 has redacted the input (never pre-r15),
  // preventing forged `ws://[REDACTED]@.../secret` inputs from bypassing redaction.
  const finalAnnotations: string[] = [];
  const protectEmittedPrivateNonTransport = (token: string): string => {
    ensureAnnDelims();
    const suffix = transportTrailingSuffix(token);
    const address = token.slice(0, token.length - suffix.length);
    const sep = address.indexOf("://");
    const scheme = address.slice(0, sep);
    const rest = address.slice(sep + 3);
    const hasRedacted = rest.startsWith("[REDACTED]@") || rest.startsWith("<redacted>@");
    const afterAt = hasRedacted ? rest.slice(rest.indexOf("@") + 1) : rest;
    const hostPlaceholder = afterAt.startsWith("<IP>") ? "<IP>" : "<INTERNAL_HOST>";
    const tail = afterAt.slice(hostPlaceholder.length);
    const normalized = `${scheme}://${hasRedacted ? "[REDACTED]@" : ""}${hostPlaceholder}${tail.length > 0 ? "[路径已隐藏]" : ""}`;
    const placeholder = annStart + "f" + finalAnnotations.length.toString(36) + annEnd;
    finalAnnotations.push(normalized + suffix);
    return placeholder;
  };
  // Record already-clean public non-HTTP `[REDACTED]@` URLs (strictly no query/fragment and
  // provably public host) WITHOUT ever hiding them from r15; Step 4b uses this set only to avoid
  // stripping a preexisting clean `[REDACTED]@` token while still stripping freshly redacted URLs.
  const preexistingTrustedNonHttp = new Set<string>();
  if (base.includes("[REDACTED]@")) {
    for (const m of base.matchAll(PREEXISTING_TRUSTED_NON_HTTP_RE)) {
      const token = m[0];
      const hostpart = m[1]!;
      if (!classifyTransportHost(hostpart).isPrivate) preexistingTrustedNonHttp.add(token);
    }
  }

  // ---- 2b. Credential-less complete-host line end guard: stop r15 LF merging next-line @mention.
  // The guard is an ordinary non-WHATWG-ignored whitespace char absent from input, removed later. ----
  let boundaryGuard: string | null = null;
  if (hasNewline && stamped.includes("\n")) {
    const candidate = chooseLineBoundaryGuard(stamped);
    let guarded = false;
    stamped = stamped.replace(LINE_END_COMPLETE_HOST_RE, (match, authority: string) => {
      if (!isCompleteHostAuthority(authority.replace(INVISIBLE_LINE_END_FORMAT_RE, ""))) return match;
      guarded = true;
      return match + candidate;
    });
    if (guarded) boundaryGuard = candidate;
  }

  // ---- 3. Promoted r15 on the original bytes: full credentials + declared network, NO cap ----
  const pathSources = sources.length > 0
    ? sources.filter((source): source is string => Boolean(source && source.trim().length >= 3 && !REMOTE_URL.test(source) && !SCP_SOURCE.test(source)))
    : [];
  const HOME_MARK = "\uE100";
  const OTHER_MARK = "\uE101";
  let out = redactPrivateText(stamped, {
    mode: "all",
    homeDirs: pathSources,
    placeholder: OTHER_MARK,
    homePlaceholder: HOME_MARK,
    redactEmails: true,
    emailPlaceholder: EMAIL_PLACEHOLDER,
    network: TRANSPORT_NETWORK_POLICY,
  });
  if (boundaryGuard !== null) out = out.split(boundaryGuard).join("");
  if (keepTags !== null && insertedKeepTags.size > 0) {
    if (insertedKeepTags.has("empty")) out = out.split(keepTags.empty + "@").join("git:@");
    if (insertedKeepTags.has("git")) out = out.split(keepTags.git + "@").join("git@");
    if (insertedKeepTags.has("hg")) out = out.split(keepTags.hg + "@").join("hg@");
    if (insertedKeepTags.has("GIT")) out = out.split(keepTags.GIT + "@").join("GIT@");
    if (insertedKeepTags.has("HG")) out = out.split(keepTags.HG + "@").join("HG@");
  }
  for (let i = 0; i < annotations.length; i += 1) out = out.split(annStart + i.toString(36) + annEnd).join(annotations[i]!);
  if (portGuard !== null) out = out.split(portGuard).join("");
  if (fileSchemeGuard !== null) out = out.split(fileSchemeGuard + "://").join("file://");
  // Normalize r15-emitted private ws/wss/ftp/file URLs (hiding private paths/query/fragment)
  // and keep them opaque through WHATWG canonicalization so they stay idempotent without
  // ever exempting untrusted pre-r15 inputs.
  if (out.includes("<INTERNAL_HOST>") || out.includes("<IP>")) {
    out = out.replace(EMITTED_PRIVATE_NON_TRANSPORT_RE, protectEmittedPrivateNonTransport);
  }

  // r15 used inert private-use path markers and also sanitized surrounding URLs/emails. Map each
  // marker back to AE's legacy labels NOW, using the original span prefix rather than assuming
  // the whole following literal is byte-unchanged by r15.
  if (out.includes(HOME_MARK) || out.includes(OTHER_MARK)) {
    const flatPath = (text: string) => text.replace(/[\\/]+/g, "/").replace(/\/+$/, "").toLowerCase();
    const normalizedSources = pathSources.map(flatPath).filter((source) => source.length >= 3);
    if (normalizedSources.length === 0) {
      out = out.split(HOME_MARK).join("<HOME>").split(OTHER_MARK).join("<PATH>");
    } else {
      let mapped = "";
      let oi = 0;
      let mi = 0;
      while (mi < out.length) {
        const nextHome = out.indexOf(HOME_MARK, mi);
        const nextOther = out.indexOf(OTHER_MARK, mi);
        const hit = nextHome < 0 ? nextOther : nextOther < 0 ? nextHome : Math.min(nextHome, nextOther);
        if (hit < 0) { mapped += out.slice(mi); break; }
        mapped += out.slice(mi, hit);
        oi += hit - mi;
        const mc = out[hit]!;
        let next = hit + 1;
        while (next < out.length && out[next] !== HOME_MARK && out[next] !== OTHER_MARK) next += 1;
        const literal = out.slice(hit + 1, next);
        let candidate = -1;
        let used = 0;
        for (let len = Math.min(literal.length, 64); len >= 1; len -= 1) {
          const found = rawForMarkers.indexOf(literal.slice(0, len), oi);
          if (found >= 0) { candidate = found; used = len; break; }
        }
        if (candidate < 0) { candidate = rawForMarkers.length; used = 0; }
        const spanFlat = flatPath(rawForMarkers.slice(oi, candidate));
        const isConfiguredSource = normalizedSources.some((source) => spanFlat.includes(source));
        mapped += isConfiguredSource ? "[来源地址]" : mc === HOME_MARK ? "<HOME>" : "<PATH>";
        mapped += literal;
        oi = candidate + used;
        mi = next;
      }
      out = mapped;
    }
  }

  // ---- 4a. AE post-policy: deterministic public/private transport terminals (validated e47 rules).
  // r15 has already removed every credential; this pass only enforces AE private-host/path policy,
  // safe public-whitelist presentation and forged-placeholder suffix stripping. O(n) scan. ----
  if (hasTransport || HAS_TRANSPORT_SCHEME_RE.test(out)) {
    out = out.replace(POST_TRANSPORT_TOKEN_RE, (token) => {
      if (LEGIT_TRANSPORT_TOKEN_FULL.test(token)) return token;
      const suffix = transportTrailingSuffix(token);
      const address = token.slice(0, token.length - suffix.length);
      if (LEGIT_TRANSPORT_TERMINAL.test(address)) return token;
      let parsed: ParsedTransport;
      try { parsed = parseTransportToken(address); } catch { return token; }
      return transportTerminal(parsed) + suffix;
    });
  }

  // ---- 4b. Canonicalize remaining non-transport URLs and remove query/fragment payloads. ----
  const canonical = NON_CANONICAL_URL_HINT_RE.test(out) ? sanitizeEmbeddedUrls(out) : out;
  let finalMapped = canonicalizeLinesBounded(canonical, preexistingTrustedNonHttp);

  // ---- 4c. Standalone SCP remote label only; never consume URL authority with :port. ----
  if (finalMapped.includes("@") && finalMapped.includes(":")) {
    finalMapped = finalMapped.replace(SCP_STANDALONE_RE, "[来源地址]");
  }
  // Belt-and-suspenders AE fragment strip on any canonical URL that survived (post-master only).
  if (finalMapped.includes("#")) {
    finalMapped = finalMapped.replace(POST_FRAGMENT_STRIP_RE, "$1");
  }
  for (let i = 0; i < finalAnnotations.length; i += 1) finalMapped = finalMapped.split(annStart + "f" + i.toString(36) + annEnd).join(finalAnnotations[i]!);

  return finalMapped;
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
