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
const TRANSPORT_NETWORK_POLICY = {
  internalHosts: true,
  ipv4: "private",
  ipv6: "private",
  internalHostPlaceholder: "<INTERNAL_HOST>",
  ipv4Placeholder: "<IP>",
  ipv6Placeholder: "<INTERNAL_HOST>",
} as const;
// R142 AE-242A4-01: raw transport tokens are no longer consumed by a single character-class regex.
// A password may legitimately contain `/ ? # " raw space TAB <` before the real `@host`; the regex
// stopped at whitespace/quotes/angles and handed a truncated credential prefix to the parser. The
// scanner below finds every transport scheme start and mirrors the root URL-credential authority
// semantics (same-line reachability to `@<valid-host>` while in an unclosed password stage).
const TRANSPORT_START_RE = /(?<![A-Za-z0-9+._-])(?:git\+ssh|ssh\+git|https?|wss?|ftp|ssh|git):\/\//gi;
const SPECIAL_NETWORK_SCHEME_RE = /^(?:https?|wss?|ftp)$/i;
const TRANSPORT_TEXT_TERMINATOR = /[\s"<>\u2026]/;
const TRANSPORT_URL_CONTROL_CHARS = /[\t\r\n]/g;
const DETAIL_MAX_LENGTH = 800;
const DETAIL_TRUNCATION_MARKER = "…";
// 240-G-neon r3 可选1: anchor the terminal end boundary so a forged placeholder prefix followed
// by path/query/word characters (e.g. `ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏]/secret/path`)
// is NOT exempted and falls through to re-redaction, while legitimate terminals followed by
// whitespace/EOF/quotes/sentence punctuation remain idempotent.
const TRANSPORT_TERMINAL_RE = /(?<![A-Za-z0-9+._-])(?:git\+ssh|ssh\+git|https?|wss?|ftp|ssh|git):\/\/(?:\[REDACTED\]@)?(?:<INTERNAL_HOST>|<IP>)(?:\[路径已隐藏\])?(?=$|[\s"'<>\u2026，。；：！？、]|[,;:.)\]]+(?=$|[\s"'<>\u2026，。；：！？、]))/gi;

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

/** Same controlled host-token validation as the root URL credential scanner (WHATWG URL based):
 * accepts IDN, percent-encoded, underscore and bracketed IPv6 hosts, rejects empty/punctuation/invalid. */
function readTransportCredentialHostToken(text: string, start: number): string | null {
  let i = start;
  if (i >= text.length) return null;
  let token: string;
  if (text[i] === "[") {
    const close = text.indexOf("]", i + 1);
    if (close < 0) return null;
    token = text.slice(i, close + 1);
  } else {
    const hostStart = i;
    while (i < text.length && !/[:/?#@\\\s"'<>()\[\]{},;\u2026]/.test(text[i]!)) i += 1;
    token = text.slice(hostStart, i);
  }
  if (!token || token.length > 1024) return null;
  const maskedPercent = token.replace(/%[0-9A-Fa-f]{2}/g, "A");
  if (!/[A-Za-z0-9]|[^\x00-\x7F]/.test(maskedPercent)) return null;
  const validateToken = token.startsWith("[")
    ? token.replace(/(?:%25|%)[A-Za-z0-9._-]+\]$/, "]")
    : token;
  try {
    const parsed = new URL("http://" + validateToken);
    if (!parsed.hostname) return null;
    const normalized = parsed.hostname.replace(/^\[|\]$/g, "");
    if (!/[A-Za-z0-9]|[^\x00-\x7F]/.test(normalized)) return null;
    return token;
  } catch {
    return null;
  }
}

function isValidTransportCredentialHostAt(text: string, start: number): boolean {
  return readTransportCredentialHostToken(text, start) !== null;
}

function canStartTransportCredentialHostCode(code: number): boolean {
  if (code <= 0x20 || code === 0x7f) return false;
  if (
    code === 58 || code === 47 || code === 63 || code === 35 || code === 64 || code === 92 ||
    code === 34 || code === 39 || code === 60 || code === 62 || code === 40 || code === 41 ||
    code === 93 || code === 123 || code === 125 || code === 44 || code === 59 || code === 0x2026
  ) {
    return false;
  }
  return true;
}

function isFreshTransportSchemeAt(text: string, pos: number): boolean {
  const n = text.length;
  if (pos >= n || !/^[A-Za-z]$/.test(text[pos]!)) return false;
  const limit = Math.min(n, pos + 32);
  let i = pos + 1;
  while (i < limit && /^[A-Za-z0-9+.-]$/.test(text[i]!)) i += 1;
  return i + 2 < n && text.charCodeAt(i) === 58 && text.charCodeAt(i + 1) === 47 && text.charCodeAt(i + 2) === 47;
}

/** A quote inside a credential password may be followed by horizontal whitespace (compound leading
 * delimiters such as `/?#" \t<>`); only a closing JSON/structural quote (`"` directly before
 * `, } ]`/end, or whitespace then one of those structural closers) terminates the candidate scan. */
/** R142 r5 必修#1: an unescaped OPENING double quote starts a REAL JSON string value shell only
 * when its left context is a genuine JSON value position: `"<key>"\s*:\s*"` with the key inside an
 * object container (`{` or `,` before the key), or an array item / post-comma value `[\[,]\s*"`.
 * Ordinary English log quotes (`fatal: "ssh://..."` — no quoted JSON key before the colon — or
 * `note "see ssh://..."`) never qualify, so URLs inside them follow the bare-URL rules. */
function isJsonStringValueOpenQuote(text: string, quotePos: number): boolean {
  const isWs = (pos: number): boolean => {
    const ch = text.charCodeAt(pos);
    return ch === 32 || ch === 9 || ch === 10 || ch === 13;
  };
  let i = quotePos - 1;
  while (i >= 0 && isWs(i)) i -= 1;
  if (i < 0) return false;
  const c = text.charCodeAt(i);
  if (c === 91 || c === 44) return true; // '[' or ',' — array item / value after a comma
  if (c !== 58) return false; // ':' — object value; a quoted key must precede the colon
  i -= 1;
  while (i >= 0 && isWs(i)) i -= 1;
  if (i < 0 || text.charCodeAt(i) !== 34) return false; // closing quote of the quoted key
  // Walk left across the key string to its unescaped opening quote (backslash-parity aware).
  i -= 1;
  while (i >= 0) {
    if (text.charCodeAt(i) === 34) {
      let b = i - 1;
      let bs = 0;
      while (b >= 0 && text.charCodeAt(b) === 92) { bs += 1; b -= 1; }
      if ((bs & 1) === 0) break; // unescaped opening quote of the key
      i = b; // escaped quote inside the key: skip the backslash run and continue left
      continue;
    }
    i -= 1;
  }
  if (i < 0) return false;
  // The key itself must sit inside an object container: '{' or ',' immediately before it.
  i -= 1;
  while (i >= 0 && isWs(i)) i -= 1;
  if (i < 0) return false;
  const cc = text.charCodeAt(i);
  return cc === 123 || cc === 44;
}

interface TransportQuoteIndex {
  /** open[i] === 1 when position i sits inside an open double-quoted string (parity model). */
  open: Uint8Array;
  /** jsonShell[i] === 1 when position i sits inside a REAL JSON string value shell. */
  jsonShell: Uint8Array;
}

/** R142 r4 ① / r5 必修#1: one forward O(n) index of the double-quote open state (backslash-parity
 * model, reset at physical newlines) plus the REAL JSON string value shell state. `open[i]` is 1
 * when position `i` sits inside an open double-quoted string; a bare `"` inside a password with no
 * enclosing open quote OPENS a string rather than closing one, so `CANARY"}SECRET TAIL@host` is
 * never truncated. `jsonShell[i]` is 1 only when the enclosing opening quote is a genuine JSON
 * value start (see isJsonStringValueOpenQuote), so only a quote that actually CLOSES a real JSON
 * string shell can terminate the scan. The authenticity verdict is computed once per opening quote
 * during the same forward pass, keeping the whole index strictly O(n). */
function buildTransportQuoteIndex(text: string): TransportQuoteIndex {
  const n = text.length;
  const open = new Uint8Array(n + 1);
  const jsonShell = new Uint8Array(n + 1);
  let quoteBsParity = -1;
  let bsRun = 0;
  let openIsJson = false;
  for (let i = 0; i < n; i += 1) {
    const c = text.charCodeAt(i);
    if (c === 10 || c === 13) {
      quoteBsParity = -1;
      bsRun = 0;
      openIsJson = false;
      open[i + 1] = 0;
      jsonShell[i + 1] = 0;
      continue;
    }
    if (c === 92) {
      bsRun += 1;
      open[i + 1] = quoteBsParity >= 0 ? 1 : 0;
      jsonShell[i + 1] = quoteBsParity >= 0 && openIsJson ? 1 : 0;
      continue;
    }
    if (c === 34) {
      const parity = bsRun & 1;
      if (quoteBsParity < 0) {
        quoteBsParity = parity;
        openIsJson = isJsonStringValueOpenQuote(text, i);
      } else if (quoteBsParity === parity) {
        quoteBsParity = -1;
        openIsJson = false;
      }
      bsRun = 0;
      open[i + 1] = quoteBsParity >= 0 ? 1 : 0;
      jsonShell[i + 1] = quoteBsParity >= 0 && openIsJson ? 1 : 0;
      continue;
    }
    bsRun = 0;
    open[i + 1] = quoteBsParity >= 0 ? 1 : 0;
    jsonShell[i + 1] = quoteBsParity >= 0 && openIsJson ? 1 : 0;
  }
  return { open, jsonShell };
}

/** A quote terminates the credential scan only when it CLOSES an enclosing open quote (real JSON
 * string shell) AND is followed by a structural boundary (`, } ]`/end, or horizontal whitespace then
 * one of those). A bare/opening/escaped quote inside the password is content, never a terminator. */
function isClosingTransportPasswordQuote(text: string, quotePos: number, quoteOpen: Uint8Array): boolean {
  if (!(quoteOpen[quotePos] === 1 && quoteOpen[quotePos + 1] === 0)) return false;
  const n = text.length;
  const next = quotePos + 1 < n ? text[quotePos + 1]! : "";
  if (next === "" || /[,}\]]/.test(next)) return true;
  let j = quotePos + 1;
  while (j < n && (text.charCodeAt(j) === 32 || text.charCodeAt(j) === 9)) j += 1;
  if (j === quotePos + 1) return false;
  const after = j < n ? text[j]! : "";
  return after === "" || /[,}\]]/.test(after);
}

/** O(n) monotone same-line reachability lookup for `@<valid-host>`: mirrors the root
 * `createSameLineValidAtLookup` (mode 0: plaintext / inside a serialized JSON string), so a password
 * delimiter, quote, raw space or TAB continues only when a real same-line `@host` follows. */
function createSameLineCredentialLookup(text: string): (pos: number) => boolean {
  const n = text.length;
  let cachedStart = -1;
  let cachedEnd = -1;
  let cachedLastValidAt = -1;
  return (pos: number): boolean => {
    if (pos < cachedStart || pos >= cachedEnd) {
      const atPositions: number[] = [];
      let i = pos;
      while (i < n) {
        const c = text.charCodeAt(i);
        if (c === 13 || c === 10) break;
        if (c === 92) { // '\'
          let runEnd = i + 1;
          while (runEnd < n && text.charCodeAt(runEnd) === 92) runEnd += 1;
          // Skip the backslash run and any immediately following quote as password content. JSON
          // field boundaries are owned by the main scan's outer-shell gate, not this reachability
          // lookup, so a paired password-internal quote never blocks finding a later `@host`.
          i = runEnd < n && text.charCodeAt(runEnd) === 34 ? runEnd + 1 : runEnd;
          continue;
        }
        if (c === 34) { i += 1; continue; } // quote is content here; outer-shell gate owns JSON stops
        if ((c === 32 || c === 9) && i + 1 < n && isFreshTransportSchemeAt(text, i + 1)) break;
        if (c === 64 && i + 1 < n && canStartTransportCredentialHostCode(text.charCodeAt(i + 1))) {
          atPositions.push(i);
        }
        i += 1;
      }
      let lastValidAt = -1;
      for (let k = atPositions.length - 1; k >= 0; k -= 1) {
        const at = atPositions[k]!;
        if (isValidTransportCredentialHostAt(text, at + 1)) {
          lastValidAt = at;
          break;
        }
      }
      cachedStart = pos;
      cachedEnd = i;
      cachedLastValidAt = lastValidAt;
    }
    return pos <= cachedLastValidAt;
  };
}

function isTransportHostLikeToken(host: string): boolean {
  const stripped = host.endsWith(".") ? host.slice(0, -1) : host;
  if (!stripped) return false;
  if (stripped.toLowerCase() === "localhost") return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(stripped)) return stripped.split(".").every((octet) => Number(octet) <= 255);
  if (/^(?:[A-Za-z0-9_](?:[A-Za-z0-9_-]*[A-Za-z0-9_])?\.)+[A-Za-z0-9_](?:[A-Za-z0-9_-]*[A-Za-z0-9_])?$/.test(stripped)) return true;
  return /^[A-Za-z0-9_](?:[A-Za-z0-9_-]*[A-Za-z0-9_])?$/.test(stripped) && /[A-Za-z]/.test(stripped);
}

/** R142 r6 (必修安全): a REAL credential-closing host is a dotted domain (Unicode-aware), a valid
 * IPv4, a bracketed IPv6 literal or `localhost`. Single-label tokens (`scope`, `SS`, `alice`) are
 * NON-real mentions: an independent npm `@scope/pkg` / bare `@username` never closes a multi-`@`
 * password, while any reachable real `@host` later on the same line always does. */
function isRealTransportHostToken(host: string): boolean {
  const stripped = host.endsWith(".") ? host.slice(0, -1) : host;
  if (!stripped) return false;
  if (stripped.toLowerCase() === "localhost") return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(stripped)) return stripped.split(".").every((octet) => Number(octet) <= 255);
  if (stripped.startsWith("[")) return true;
  if (!stripped.includes(".")) return false;
  return stripped.split(".").every((label) => label.length > 0);
}

/** R142 r3: a closed ordinary `host:port` prefix is never reclassified as `user:password`.
 * Only a non-empty pure-digit WHATWG-valid port at a word/path boundary claims host:port; digits
 * directly attached to `@` remain a password candidate. */
function isValidTransportWhatwgPort(portStr: string): boolean {
  if (!/^\d+$/.test(portStr)) return false;
  const trimmed = portStr.replace(/^0+/, "");
  if (trimmed.length === 0) return true;
  if (trimmed.length > 5) return false;
  return Number(trimmed) <= 65535;
}

function findTransportCredentialColon(text: string, restStart: number): number {
  const n = text.length;
  if (text[restStart] === "[") return -1;
  let i = restStart;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (c === 9) { i += 1; continue; }
    if (c === 58) {
      const username = text.slice(restStart, i).replace(/\t/g, "");
      return username.length > 0 ? i : -1;
    }
    if (
      c === 64 || c === 47 || c === 63 || c === 35 || c === 92 || c === 34 || c === 39 ||
      c === 60 || c === 62 || c <= 0x20 || c === 0x7f || (c > 0x7f && /\s/u.test(text[i]!))
    ) return -1;
    i += 1;
  }
  return -1;
}

function isTransportOrdinaryHostPortAtColon(text: string, restStart: number, colon: number): boolean {
  const n = text.length;
  const username = text.slice(restStart, colon).replace(/\t/g, "");
  if (!isTransportHostLikeToken(username)) return false;
  const portStart = colon + 1;
  let digitsEnd = portStart;
  while (digitsEnd < n && text.charCodeAt(digitsEnd) >= 48 && text.charCodeAt(digitsEnd) <= 57) digitsEnd += 1;
  if (digitsEnd === portStart) return false;
  if (!isValidTransportWhatwgPort(text.slice(portStart, digitsEnd))) return false;
  if (digitsEnd >= n) return true;
  const after = text.charCodeAt(digitsEnd);
  // Digits directly attached to `@` are a numeric password, not a port.
  if (after === 64) return false;
  let boundary = after <= 0x20 || after === 0x7f || after === 47 || after === 63 || after === 35 ||
    after === 92 || after === 34 || after === 39 || after === 60 || after === 62 || after === 44 ||
    after === 59 || after === 41 || after === 93 || after === 125 || after === 0x2026;
  if (!boundary && after > 0x7f &&
    /[\s\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u.test(text[digitsEnd]!)) boundary = true;
  return boundary;
}

const TRANSPORT_MAX_LINE_CONTINUATION = 262_144;
interface TransportLineBreakInfo { anyAt: boolean; nonAtStart: boolean; }
interface TransportScanContext {
  hasSameLineValidAt(pos: number): boolean;
  hasContinuationAt(nextPos: number, allowAtStart: boolean): boolean;
  quoteOpen: Uint8Array;
  jsonShell: Uint8Array;
}
interface ScannedTransport {
  parsed: ParsedTransport;
  addressEnd: number;
  suffix: string;
}

/** R142 r3 O(n) credential lookahead context: monotone same-line `@<valid-host>` cache plus an
 * amortized per-newline continuation cache and a monotone next-break pointer. A multi-line password
 * may cross newlines until a closing `@host` is found, but never across a blank-line/prose boundary
 * or an independent fresh URL scheme. Every visited character caches all newline positions crossed
 * on the way, so a 100KB multi-line flood remains strictly linear. No prefix slicing/replacing occurs
 * in the scan loop. */
function createTransportScanContext(text: string): TransportScanContext {
  const n = text.length;
  const quoteIndex = buildTransportQuoteIndex(text);
  const quoteOpen = quoteIndex.open;
  const hasSameLineValidAt = createSameLineCredentialLookup(text);
  const breakCache = new Map<number, TransportLineBreakInfo>();
  let nextBreakSearchFrom = -1;
  let nextBreakResult = -2;
  const nextBreakAtOrAfter = (from: number): number => {
    if (nextBreakSearchFrom >= 0 && from >= nextBreakSearchFrom) {
      if (nextBreakResult < 0) return -1;
      if (nextBreakResult >= from) return nextBreakResult;
    }
    let i = from;
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 13 || c === 10) {
        nextBreakSearchFrom = from;
        nextBreakResult = i;
        return i;
      }
      i += 1;
    }
    nextBreakSearchFrom = from;
    nextBreakResult = -1;
    return -1;
  };
  const lineBreakInfo = (newlinePos: number): TransportLineBreakInfo => {
    const cached = breakCache.get(newlinePos);
    if (cached) return cached;
    const pendingNewlines: number[] = [newlinePos];
    const finish = (info: TransportLineBreakInfo): TransportLineBreakInfo => {
      for (const p of pendingNewlines) breakCache.set(p, info);
      return info;
    };
    let i = newlinePos;
    const first = text.charCodeAt(i);
    if (first === 13 && text.charCodeAt(i + 1) === 10) i += 2;
    else i += 1;
    const limit = Math.min(n, newlinePos + TRANSPORT_MAX_LINE_CONTINUATION);
    let lineHasContent = false;
    let atLineStart = true;
    while (i < limit) {
      const c = text.charCodeAt(i);
      if (c === 13 || c === 10) {
        // A blank line is a hard prose boundary: never jump across it.
        if (!lineHasContent) return finish({ anyAt: false, nonAtStart: false });
        pendingNewlines.push(i);
        if (c === 13 && text.charCodeAt(i + 1) === 10) i += 2;
        else i += 1;
        lineHasContent = false;
        atLineStart = true;
        continue;
      }
      if (c === 32 || c === 9) {
        if (atLineStart) { i += 1; continue; }
        lineHasContent = true;
        i += 1;
        continue;
      }
      if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122)) {
        // A fresh independent URL scheme on a following line is an absolute boundary.
        if (isFreshTransportSchemeAt(text, i)) return finish({ anyAt: false, nonAtStart: false });
        atLineStart = false;
      } else if (atLineStart) {
        atLineStart = false;
      }
      lineHasContent = true;
      if (c === 64 && i + 1 < limit && canStartTransportCredentialHostCode(text.charCodeAt(i + 1))) {
        const hostToken = readTransportCredentialHostToken(text, i + 1);
        if (hostToken !== null) {
          const pathlike = isTransportUrlHostTailAt(text, i + 1 + hostToken.length);
          return finish({ anyAt: true, nonAtStart: pathlike });
        }
      }
      i += 1;
    }
    return finish({ anyAt: false, nonAtStart: false });
  };
  return {
    hasSameLineValidAt,
    quoteOpen,
    jsonShell: quoteIndex.jsonShell,
    hasContinuationAt(nextPos: number, allowAtStart: boolean): boolean {
      if (hasSameLineValidAt(nextPos)) return true;
      const breakPos = nextBreakAtOrAfter(nextPos);
      if (breakPos < 0) return false;
      const info = lineBreakInfo(breakPos);
      return allowAtStart ? info.anyAt : info.nonAtStart;
    },
  };
}

function isTransportUrlHostTailAt(text: string, hostEnd: number): boolean {
  const n = text.length;
  let i = hostEnd;
  if (i < n && text.charCodeAt(i) === 58) {
    let j = i + 1;
    while (j < n && text.charCodeAt(j) >= 48 && text.charCodeAt(j) <= 57) j += 1;
    if (j > i + 1) i = j;
  }
  if (i >= n) return false;
  const c = text.charCodeAt(i);
  return c === 47 || c === 63 || c === 35 || c === 92;
}

function containsFreshTransportScheme(segment: string): boolean {
  for (let i = 0; i < segment.length; i += 1) {
    const c = segment.charCodeAt(i);
    if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122)) {
      if (isFreshTransportSchemeAt(segment, i)) return true;
    }
  }
  return false;
}

function scanOrdinaryTransportTokenAt(text: string, start: number, matchedScheme: string): ScannedTransport {
  const scheme = matchedScheme.slice(0, -3);
  const restStart = start + matchedScheme.length;
  const n = text.length;
  const specialScheme = SPECIAL_NETWORK_SCHEME_RE.test(scheme);
  let authEnd = restStart;
  while (authEnd < n) {
    const ch = text[authEnd]!;
    if (text.startsWith("<INTERNAL_HOST>", authEnd)) { authEnd += "<INTERNAL_HOST>".length; continue; }
    if (text.startsWith("<IP>", authEnd)) { authEnd += "<IP>".length; continue; }
    if (TRANSPORT_TEXT_TERMINATOR.test(ch)) break;
    if (ch === "/" || ch === "?" || ch === "#") break;
    authEnd += 1;
  }
  let rawEnd = authEnd;
  while (rawEnd < n && !TRANSPORT_TEXT_TERMINATOR.test(text[rawEnd]!)) {
    if (specialScheme && rawEnd > authEnd && /^[,;]$/.test(text[rawEnd - 1] ?? "") && isFreshTransportSchemeAt(text, rawEnd)) break;
    rawEnd += 1;
  }
  const rawToken = text.slice(start, rawEnd);
  const suffix = transportTrailingSuffix(rawToken, start > 0 ? text[start - 1]! : "");
  const address = rawToken.slice(0, rawToken.length - suffix.length);
  const addressEnd = start + address.length;
  const authorityStop = Math.min(authEnd, addressEnd);
  const authority = text.slice(restStart, authorityStop);
  const tail = text.slice(authorityStop, addressEnd);
  let pathPart = tail;
  let query = "";
  let fragment = "";
  const hashAt = tail.indexOf("#");
  if (hashAt >= 0) {
    fragment = tail.slice(hashAt);
    pathPart = tail.slice(0, hashAt);
  }
  const queryAt = pathPart.indexOf("?");
  if (queryAt >= 0) {
    query = pathPart.slice(queryAt);
    pathPart = pathPart.slice(0, queryAt);
  }
  const lastAt = authority.lastIndexOf("@");
  const userinfo = lastAt >= 0 ? authority.slice(0, lastAt) : null;
  const hostport = lastAt >= 0 ? authority.slice(lastAt + 1) : authority;
  let host = hostport;
  let port = "";
  let malformedHostport = false;
  if (hostport.startsWith("[")) {
    const close = hostport.indexOf("]");
    if (close >= 0) {
      host = hostport.slice(0, close + 1);
      const after = hostport.slice(close + 1);
      if (/^:\d+$/.test(after)) port = after;
      else if (after.length > 0) malformedHostport = true;
    } else {
      malformedHostport = true;
    }
  } else {
    const colon = hostport.lastIndexOf(":");
    if (colon >= 0) {
      const after = hostport.slice(colon + 1);
      if (/^\d+$/.test(after)) {
        host = hostport.slice(0, colon);
        port = hostport.slice(colon);
      } else {
        malformedHostport = true;
      }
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
      const passwordRaw = userinfo.slice(colon + 1);
      cat = passwordRaw.replace(TRANSPORT_URL_CONTROL_CHARS, "").length === 0 ? "emptyColon" : "password";
    }
  }
  const classified = classifyTransportHost(host);
  let isPrivate = classified.isPrivate;
  let placeholder = classified.placeholder;
  if (malformedHostport && !isPrivate) {
    isPrivate = true;
    placeholder = "<INTERNAL_HOST>";
  }
  const parsed: ParsedTransport = { scheme, cat, username, host, port, path: pathPart, query, fragment, isPrivate, placeholder };
  return { parsed, addressEnd, suffix };
}

/** R142 r3 credential recovery for scheme://user:password@host. The authority is scanned once from
 * the first userinfo colon; delimiters/quotes/spaces/TAB/angle brackets and controlled line breaks
 * stay inside the password only while a later valid `@host` is reachable. The closing `@` is chosen
 * greedily among candidates that carry a URL tail, so multi-`@` passwords hide every prefix/suffix
 * segment while trailing prose e-mail addresses are never swallowed. */
function scanCredentialTransportTokenAt(
  text: string,
  start: number,
  matchedScheme: string,
  context: TransportScanContext,
): ScannedTransport | null {
  const scheme = matchedScheme.slice(0, -3);
  const restStart = start + matchedScheme.length;
  const n = text.length;
  const colon = findTransportCredentialColon(text, restStart);
  if (colon < 0) return null;
  if (isTransportOrdinaryHostPortAtColon(text, restStart, colon)) return null;
  const specialScheme = SPECIAL_NETWORK_SCHEME_RE.test(scheme);
  // R142 r5 必修#1: the outer JSON quote boundary is decided ONLY by the REAL JSON string value
  // shell enclosing `scheme://` — an unescaped opening `"` whose left context is a genuine JSON
  // value position (`"<key>"\s*:\s*"` inside an object container, or `[\[,]\s*"`). Ordinary log
  // quotes (`fatal: "ssh://..."`, `note "see ssh://..."`) never qualify, so their password-internal
  // `"}`/`"]`/`",` runs are scanned as bare-URL content. For a bare URL, paired password-internal
  // quotes (`user:"CANARY",SECRET@host`) are content and never truncate.
  const inOuterJsonShell = context.jsonShell[start] === 1;
  let end = colon + 1;
  let seenValidAtCandidate = false;
  while (end < n) {
    const ch = text[end]!;
    const c = text.charCodeAt(end);
    if (c === 9) { end += 1; continue; }
    if (c === 13 || c === 10) {
      const allowAtStart = !seenValidAtCandidate;
      if (!context.hasContinuationAt(end, allowAtStart)) break;
      if (c === 13 && text.charCodeAt(end + 1) === 10) end += 2;
      else end += 1;
      continue;
    }
    if (c === 64 && end + 1 < n && canStartTransportCredentialHostCode(text.charCodeAt(end + 1)) &&
      readTransportCredentialHostToken(text, end + 1) !== null) {
      seenValidAtCandidate = true;
    }
    if (specialScheme && c === 92) {
      let runEnd = end + 1;
      while (runEnd < n && text.charCodeAt(runEnd) === 92) runEnd += 1;
      const runLength = runEnd - end;
      if (text[runEnd] === '"') {
        if (runLength % 2 === 1 && context.hasContinuationAt(runEnd + 1, !seenValidAtCandidate)) {
          end = runEnd + 1;
          continue;
        }
        break;
      }
      if (context.hasContinuationAt(runEnd, !seenValidAtCandidate)) {
        end = runEnd;
        continue;
      }
      break;
    }
    if (c === 47 || c === 63 || c === 35) {
      if (context.hasContinuationAt(end + 1, !seenValidAtCandidate)) { end += 1; continue; }
      break;
    }
    if (TRANSPORT_TEXT_TERMINATOR.test(ch)) {
      // R142 r4 ① / r5 必修#1: only a quote that closes a REAL outer JSON string value shell
      // truncates; a bare/opening/escaped quote inside the password is content (the O(n) quote
      // index already accounts for backslash escape parity and JSON value-opening authenticity).
      if (c === 34 && inOuterJsonShell && isClosingTransportPasswordQuote(text, end, context.quoteOpen)) break;
      if (context.hasContinuationAt(end + 1, !seenValidAtCandidate)) { end += 1; continue; }
      break;
    }
    end += 1;
  }

  const authorityRaw = text.slice(restStart, end);
  const candidates: Array<{ at: number; hostToken: string; hostEnd: number }> = [];
  for (let local = 0; local < authorityRaw.length; local += 1) {
    if (authorityRaw.charCodeAt(local) !== 64) continue;
    const hostToken = readTransportCredentialHostToken(authorityRaw, local + 1);
    if (hostToken !== null) {
      const at = restStart + local;
      candidates.push({ at, hostToken, hostEnd: at + 1 + hostToken.length });
    }
  }
  if (candidates.length === 0) return null;
  let chosen = candidates[0]!;
  for (let ci = 1; ci < candidates.length; ci += 1) {
    const next = candidates[ci]!;
    // R142 r6 (必修安全): a reachable REAL host (dotted domain / IPv4 / bracketed IPv6 / localhost)
    // later on the SAME LINE always closes the multi-`@` password — single/multiple spaces, TAB,
    // `/SECRET`, `/SECRET/TAIL`, `?query`, `#hash` or a weak single-label fragment (`@SS SECRET`)
    // never stop the merge, so no plaintext suffix can survive. Independent prose is exempt ONLY
    // for non-real-host mentions (npm `@scope/pkg`, bare `@username`) and next-line independent text
    // (the `@` starts its own line). The r5 "pure-whitespace gap => stop" branch is removed.
    if (!isRealTransportHostToken(next.hostToken)) break;
    let lineStart = next.at - 1;
    while (lineStart >= 0 && (text.charCodeAt(lineStart) === 32 || text.charCodeAt(lineStart) === 9)) lineStart -= 1;
    if (lineStart < 0 || text.charCodeAt(lineStart) === 10 || text.charCodeAt(lineStart) === 13) break;
    // R142 r4 ③ (kept): an independent e-mail (`alice@example.com/path`) whose local-part is
    // whitespace-separated after a complete multi-segment URL path is prose, not a password host.
    if (isTransportUrlHostTailAt(text, chosen.hostEnd)) {
      let ls = next.at - 1;
      while (ls >= chosen.hostEnd && /[A-Za-z0-9._%+-]/.test(text[ls]!)) ls -= 1;
      if (ls >= chosen.hostEnd && ls < next.at - 1 && /\s/.test(text[ls]!)) {
        let p = chosen.hostEnd;
        if (p < n && text.charCodeAt(p) === 58) { p += 1; while (p < n && text.charCodeAt(p) >= 48 && text.charCodeAt(p) <= 57) p += 1; }
        let slashes = 0;
        while (p < next.at && !/\s/.test(text[p]!)) { if (text[p] === "/") slashes += 1; p += 1; }
        if (slashes >= 2) break;
      }
    }
    const between = text.slice(chosen.hostEnd, next.at);
    // Advance to the farthest real host (with or without a URL tail), but never jump across an
    // independent fresh URL scheme embedded in surrounding prose.
    if (!containsFreshTransportScheme(between)) chosen = next;
  }
  const passwordRaw = text.slice(colon + 1, chosen.at);
  // R142 r4 ④: a pure TAB/space password is still a credential URL and must hide the username; only
  // a truly empty password falls back to the ordinary emptyColon funnel.
  if (passwordRaw.length === 0) return null;

  let authorityEnd = chosen.hostEnd;
  if (authorityEnd < n && text.charCodeAt(authorityEnd) === 58) {
    let d = authorityEnd + 1;
    while (d < n && text.charCodeAt(d) >= 48 && text.charCodeAt(d) <= 57) d += 1;
    if (d > authorityEnd + 1) authorityEnd = d;
  }
  const host = chosen.hostToken;
  const port = authorityEnd > chosen.hostEnd ? text.slice(chosen.hostEnd, authorityEnd) : "";
  let rawEnd = authorityEnd;
  while (rawEnd < n && !TRANSPORT_TEXT_TERMINATOR.test(text[rawEnd]!)) {
    if (specialScheme && rawEnd > authorityEnd && /^[,;]$/.test(text[rawEnd - 1] ?? "") && isFreshTransportSchemeAt(text, rawEnd)) break;
    rawEnd += 1;
  }
  const rawToken = text.slice(start, rawEnd);
  const suffix = transportTrailingSuffix(rawToken, start > 0 ? text[start - 1]! : "");
  const address = rawToken.slice(0, rawToken.length - suffix.length);
  const addressEnd = start + address.length;
  const tailStart = Math.min(authorityEnd, addressEnd);
  const tail = text.slice(tailStart, addressEnd);
  let pathPart = tail;
  let query = "";
  let fragment = "";
  const hashAt = tail.indexOf("#");
  if (hashAt >= 0) {
    fragment = tail.slice(hashAt);
    pathPart = tail.slice(0, hashAt);
  }
  const queryAt = pathPart.indexOf("?");
  if (queryAt >= 0) {
    query = pathPart.slice(queryAt);
    pathPart = pathPart.slice(0, queryAt);
  }
  const username = text.slice(restStart, colon);
  const classified = classifyTransportHost(host);
  const parsed: ParsedTransport = {
    scheme, cat: "password", username, host, port, path: pathPart, query, fragment,
    isPrivate: classified.isPrivate, placeholder: classified.placeholder,
  };
  return { parsed, addressEnd, suffix };
}

function scanTransportTokenAt(
  text: string,
  start: number,
  matchedScheme: string,
  context: TransportScanContext,
): ScannedTransport {
  const credential = scanCredentialTransportTokenAt(text, start, matchedScheme, context);
  if (credential) return credential;
  return scanOrdinaryTransportTokenAt(text, start, matchedScheme);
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
function transportTrailingSuffix(token: string, preceding = ""): string {
  const closingQuote = preceding === "'" ? token.lastIndexOf("'") : -1;
  if (closingQuote >= 0 && /^[,;:.)\]]*$/.test(token.slice(closingQuote + 1))) return token.slice(closingQuote);
  const schemeEnd = token.indexOf("://");
  let authEnd = schemeEnd + 3;
  while (authEnd < token.length && !/[/?#]/.test(token[authEnd]!)) authEnd += 1;
  const authority = token.slice(schemeEnd + 3, authEnd);
  const lastAt = authority.lastIndexOf("@");
  const hostport = lastAt >= 0 ? authority.slice(lastAt + 1) : authority;
  const hasBracketHost = hostport.startsWith("[");
  // A closing `]` that terminates an atomic redaction placeholder at the end of the token
  // (`.../[REDACTED]`, `.../[邮箱已隐藏]`) is structural, not sentence punctuation. Peeling it
  // would duplicate the bracket on the second cleanDetail pass (R142 r2 idempotence).
  const protectedPlaceholder = /\[(?:邮箱已隐藏|REDACTED(?::[^\]\s]+)?|redacted|来源地址|路径已隐藏|(?:%[0-9A-Fa-f]{2})+)\](?=[,;:.)\]]*$)/.exec(token);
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

// R142 AE-242A4-03: every restored terminal is already redacted, but it may be much longer than the
// sentinel that replaced it during the shared master's 800-char budget. Cap again AFTER restore, at
// safe boundaries: never split a redaction placeholder, a surrogate pair, a %XX escape, or a public
// URL mid-path-segment. The ellipsis is part of the final budget.
const DETAIL_PLACEHOLDER_RE = /\[(?:邮箱已隐藏|REDACTED(?::[^\]\s]+)?|redacted|来源地址|路径已隐藏)\]|<(?:email|redacted|HOME|PATH|HOST_PATH|INTERNAL_HOST|IP|REDACTED:[^>\s]+)>/g;
const DETAIL_URL_SPAN_RE = /(?<![A-Za-z0-9+._-])(?:https?|wss?|ftp|file|git\+ssh|ssh\+git|ssh|git):\/\/[^\s"'<>\u2026]+/gi;

function safeDetailCut(text: string, cut: number): number {
  if (cut <= 0) return 0;
  if (cut >= text.length) return text.length;
  // If the cut lands inside a URL, keep only complete path segments: include the slash ending the
  // previous complete segment and drop the partial segment (or drop the URL when it has no path yet).
  let insideUrlStart = -1;
  let insideUrlSchemeEnd = -1;
  DETAIL_URL_SPAN_RE.lastIndex = 0;
  let urlMatch: RegExpExecArray | null;
  while ((urlMatch = DETAIL_URL_SPAN_RE.exec(text))) {
    if (urlMatch.index >= cut) break;
    if (urlMatch.index + urlMatch[0].length > cut) {
      insideUrlStart = urlMatch.index;
      insideUrlSchemeEnd = urlMatch.index + urlMatch[0].indexOf("://") + 3;
      break;
    }
  }
  if (insideUrlStart >= 0) {
    const lastSlash = text.lastIndexOf("/", cut - 1);
    cut = lastSlash >= insideUrlSchemeEnd ? lastSlash + 1 : insideUrlStart;
  }
  // Back off any rendered placeholder that the cut would tear in half (repeat because a URL backoff
  // can in principle land inside an adjacent placeholder only if malformed input; defensive).
  let moved = true;
  while (moved) {
    moved = false;
    DETAIL_PLACEHOLDER_RE.lastIndex = 0;
    let placeholder: RegExpExecArray | null;
    while ((placeholder = DETAIL_PLACEHOLDER_RE.exec(text))) {
      const start = placeholder.index;
      const end = start + placeholder[0].length;
      if (start >= cut) break;
      if (cut < end) {
        cut = start;
        moved = true;
        break;
      }
    }
  }
  // Never split a UTF-16 surrogate pair.
  if (cut > 0 && cut < text.length) {
    const code = text.charCodeAt(cut);
    if (code >= 0xdc00 && code <= 0xdfff) cut -= 1;
  }
  // Never leave a half %XX escape right before the ellipsis. The cut (head length) can fall one or
  // two characters after a complete `%XX` escape's `%`; in both cases back off to before the `%`.
  // (The earlier condition required j < i + 3, which rejected precisely the complete escapes.)
  for (let i = cut - 1; i >= Math.max(0, cut - 2); i -= 1) {
    if (text[i] !== "%") continue;
    if (i + 2 < text.length && /^[0-9A-Fa-f]{2}$/.test(text.slice(i + 1, i + 3))) cut = i;
    break;
  }
  return Math.max(0, cut);
}

function capDetailText(text: string, maxLength: number = DETAIL_MAX_LENGTH, marker: string = DETAIL_TRUNCATION_MARKER): string {
  if (text.length <= maxLength) return text;
  if (maxLength <= 0) return "";
  if (marker.length >= maxLength) return marker.slice(0, maxLength);
  const cut = safeDetailCut(text, maxLength - marker.length);
  return text.slice(0, cut).trimEnd() + marker;
}

function isolateTransportUrls(value: string, nextSentinel: () => string): { text: string; restores: Array<{ sentinel: string; terminal: string }> } {
  const restores: Array<{ sentinel: string; terminal: string }> = [];
  // Second-pass idempotence: already-redacted private terminals are preserved byte-for-byte.
  let text = value.replace(TRANSPORT_TERMINAL_RE, (m) => {
    const sentinel = nextSentinel();
    restores.push({ sentinel, terminal: m });
    return sentinel;
  });
  // First pass: scan every raw transport URL (credential-aware, not truncated at password
  // delimiters/whitespace/quotes), pre-cap its deterministic terminal, then swap in a sentinel.
  const scanContext = createTransportScanContext(text);
  let out = "";
  let last = 0;
  TRANSPORT_START_RE.lastIndex = 0;
  let startMatch: RegExpExecArray | null;
  while ((startMatch = TRANSPORT_START_RE.exec(text))) {
    const start = startMatch.index;
    if (start < last) continue;
    const matched = startMatch[0];
    let scanned: ScannedTransport;
    try {
      scanned = scanTransportTokenAt(text, start, matched, scanContext);
    } catch {
      TRANSPORT_START_RE.lastIndex = start + matched.length;
      continue;
    }
    const { parsed, addressEnd, suffix } = scanned;
    // R142 r2: the five WHATWG special network protocols (`http`, `https`, `ws`, `wss`, `ftp`) share
    // the same `user:pass@host` ambiguity as the four VCS transports. Credentialed (`password`)
    // special URLs use the deterministic terminal. On the second pass, the public terminal we
    // emitted (already userinfo/query/fragment-free, path present, no raw `@`/angle placeholder)
    // must also stay isolated so the generic master cannot fold a long clean URL path (which would
    // break idempotence). Ordinary/noncanonical/control-split inputs still use the existing funnel.
    if (SPECIAL_NETWORK_SCHEME_RE.test(parsed.scheme) && parsed.cat !== "password") {
      // R142 r3 extra contract check: only PUBLIC already-canonical special terminals (our own
      // emitted output) are re-isolated here. Credential-free loopback/LAN/internal URLs stay on
      // the pre-existing master funnel so `http://localhost:3000/health` remains byte-identical,
      // `http://127.0.0.1:3000/health` masks only the host as `<IP>:3000/health`, and internal
      // hostnames mask only as `<INTERNAL_HOST>:3000/health` (no host/path drift).
      const alreadySafeSpecialTerminal = parsed.cat === "none" && !parsed.isPrivate &&
        parsed.path.length > 0 && !parsed.query && !parsed.fragment &&
        !parsed.path.includes("@") && !/[<>]/.test(parsed.path);
      if (!alreadySafeSpecialTerminal) {
        TRANSPORT_START_RE.lastIndex = start + matched.length;
        continue;
      }
    }
    // A bare token (no userinfo, no path/query/fragment) that ends at a newline may be an unclosed
    // cross-line credential (ssh://USER\n:PASS@host); leave it to the cross-line continuation logic.
    const nextCh = text[addressEnd];
    if (parsed.cat === "none" && !parsed.path && !parsed.query && !parsed.fragment && (nextCh === "\n" || nextCh === "\r")) {
      TRANSPORT_START_RE.lastIndex = start + matched.length;
      continue;
    }
    const rendered = SPECIAL_NETWORK_SCHEME_RE.test(parsed.scheme)
      ? transportTerminal({ ...parsed, scheme: parsed.scheme.toLowerCase() })
      : transportTerminal(parsed);
    const terminal = capDetailText(rendered + suffix);
    // `terminal` already carries the peeled sentence punctuation suffix, so consume the whole raw
    // token (address + suffix) from the caller text or the suffix would be restored twice.
    const tokenEnd = addressEnd + suffix.length;
    const sentinel = nextSentinel();
    restores.push({ sentinel, terminal });
    out += text.slice(last, start) + sentinel;
    last = tokenEnd;
    TRANSPORT_START_RE.lastIndex = tokenEnd;
  }
  out += text.slice(last);
  // R142 r5 修复引入#1: the r4 JSON `"@..."` parking/restore mechanism is REMOVED. Restoring any
  // `"@..."` token verbatim re-exposed high-risk credentials (`"@ghp_..."`, `"@AKIA..."`, JWT,
  // `"@password=..."`, `"@alice@example.com"`) in plaintext. JSON field boundaries are owned solely
  // by the outer JSON string-quote lexing at the URL scan stage; a JSON value beginning with a bare
  // `@mention` is fail-closed masked by the shared master like any other `@` span.
  return { text: out, restores };
}

/** R142 r6 (修复引入): maximum recursion depth for JSON-carrier value-wise redaction. Beyond it the
 * value falls through to the ordinary fail-closed pipeline (never infinite recursion). */
const JSON_CARRIER_MAX_DEPTH = 16;

/** Lex one balanced JSON container candidate starting at `start` (`{` or `[`), string- and
 * escape-aware. Returns the exclusive end when the outermost container closes, or -1 when unbalanced
 * / a raw newline appears inside a string. Strictly O(span); full grammar is validated by JSON.parse. */
function lexJsonCandidateEnd(text: string, start: number): number {
  const n = text.length;
  const stack: number[] = [];
  let i = start;
  let inString = false;
  let bsRun = 0;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (inString) {
      if (c === 92) { bsRun += 1; i += 1; continue; }
      if (c === 34) { if ((bsRun & 1) === 0) inString = false; bsRun = 0; i += 1; continue; }
      if (c === 10 || c === 13) return -1; // raw newline inside a JSON string is invalid
      bsRun = 0; i += 1; continue;
    }
    if (c === 34) { inString = true; bsRun = 0; i += 1; continue; }
    if (c === 123 || c === 91) { stack.push(c); i += 1; continue; }
    if (c === 125 || c === 93) {
      const open = stack.pop();
      if (open === undefined) return -1;
      if ((c === 125 && open !== 123) || (c === 93 && open !== 91)) return -1;
      if (stack.length === 0) return i + 1;
      i += 1; continue;
    }
    i += 1;
  }
  return -1;
}

/** Find every complete, strictly JSON.parse-able object/array block in `text` (whole-value carriers
 * and legal blocks embedded in log lines). Single forward O(n) pass: prose double quotes are tracked
 * with per-line backslash parity so non-JSON lines never start a candidate; each balanced candidate
 * is validated once and consumed whole (failed candidates are skipped, never re-scanned), so the
 * total work stays linear and non-JSON line formatting is untouched. */
function findJsonCarrierBlocks(text: string): Array<{ start: number; end: number }> {
  const n = text.length;
  const blocks: Array<{ start: number; end: number }> = [];
  let i = 0;
  let inProseString = false;
  let proseBsRun = 0;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (c === 10 || c === 13) { inProseString = false; proseBsRun = 0; i += 1; continue; }
    if (inProseString) {
      if (c === 92) { proseBsRun += 1; i += 1; continue; }
      if (c === 34) { if ((proseBsRun & 1) === 0) inProseString = false; proseBsRun = 0; i += 1; continue; }
      proseBsRun = 0; i += 1; continue;
    }
    if (c === 34) { inProseString = true; proseBsRun = 0; i += 1; continue; }
    if (c === 123 || c === 91) {
      const end = lexJsonCandidateEnd(text, i);
      if (end > i) {
        let ok = false;
        try {
          const parsed: unknown = JSON.parse(text.slice(i, end));
          ok = parsed !== null && typeof parsed === "object";
        } catch { ok = false; }
        if (ok) blocks.push({ start: i, end });
        i = end; // consume the whole candidate (valid or not): keeps the scan strictly O(n)
        continue;
      }
      i = n; // unbalanced to EOF: no further candidate can start
      continue;
    }
    i += 1;
  }
  return blocks;
}

/** Redact one JSON string value through the full detail pipeline with the right lexical context:
 *  - A value beginning with `@` is a mention: redact it STANDALONE so the shared master's
 *    quote-pairing `@` mask (triggered only by `"` immediately before `@`) cannot collapse it;
 *    `@ghp_`/`@AKIA`/`@eyJ`/`@password=`/`@email` secrets are still masked inside the value.
 *  - Any other object value is redacted in its quoted `"key":"value"` context so the master's JSON
 *    structured-credential stage keeps key-driven precedence (`"token":"<path>"` -> `[REDACTED]`,
 *    not `<HOME>`); the redacted value is parsed back out. The fragment has no container, so it never
 *    re-triggers JSON-carrier isolation (no recursion). Array values (no key) redact standalone. */
function redactJsonValue(key: string, value: string, sources: (string | undefined)[], depth: number): string {
  if (value.startsWith("@") || key === "") return cleanDetailInternal(value, sources, depth + 1);
  const fragment = JSON.stringify(key) + ":" + JSON.stringify(value);
  const out = cleanDetailInternal(fragment, sources, depth + 1);
  try {
    const obj = JSON.parse("{" + out + "}") as Record<string, unknown>;
    if (key in obj && typeof obj[key] === "string") return obj[key] as string;
  } catch { /* unexpected shape: fall back to standalone value redaction */ }
  return cleanDetailInternal(value, sources, depth + 1);
}

/** Redact every JSON STRING VALUE of a valid JSON block independently through the full detail
 * pipeline (transport URLs + secret patterns + shared master), then write each redacted value back
 * with JSON.stringify escaping at its original span. Keys, structure, whitespace and adjacent
 * fields are preserved byte-for-byte; only value contents change. A container stack classifies each
 * string as key (left intact, remembered for value context) or value (redacted); recursion into
 * nested JSON text is depth-bounded. */
function redactJsonBlockValues(block: string, sources: (string | undefined)[], depth: number): string {
  const n = block.length;
  const stack: Array<{ obj: boolean; expectKey: boolean; key: string }> = [];
  let out = "";
  let last = 0;
  let i = 0;
  while (i < n) {
    const c = block.charCodeAt(i);
    if (c === 34) {
      let j = i + 1;
      let bsRun = 0;
      while (j < n) {
        const ch = block.charCodeAt(j);
        if (ch === 92) { bsRun += 1; j += 1; continue; }
        if (ch === 34) { if ((bsRun & 1) === 0) break; bsRun = 0; j += 1; continue; }
        bsRun = 0; j += 1;
      }
      const inner = block.slice(i + 1, j);
      let decoded: string;
      try { decoded = JSON.parse('"' + inner + '"') as string; } catch { decoded = inner; }
      const top = stack[stack.length - 1];
      const isKey = top !== undefined && top.obj && top.expectKey;
      if (isKey) {
        top.key = decoded;
        top.expectKey = false;
      } else {
        const key = top !== undefined && top.obj ? top.key : "";
        const redacted = redactJsonValue(key, decoded, sources, depth);
        out += block.slice(last, i) + JSON.stringify(redacted);
        last = j + 1;
      }
      i = j + 1;
      continue;
    }
    if (c === 123) { stack.push({ obj: true, expectKey: true, key: "" }); i += 1; continue; }
    if (c === 91) { stack.push({ obj: false, expectKey: false, key: "" }); i += 1; continue; }
    if (c === 125 || c === 93) { stack.pop(); i += 1; continue; }
    if (c === 44) { const top = stack[stack.length - 1]; if (top !== undefined && top.obj) top.expectKey = true; i += 1; continue; }
    i += 1;
  }
  out += block.slice(last);
  return out;
}

/** Isolate every legal JSON carrier block as an inert sentinel AFTER its string values have been
 * independently redacted, so the outer shared-master pass can neither re-collapse `"@..."` values
 * nor cross fields. The restored terminal is already fully redacted — this is NOT a parking/restore
 * of raw content (no `"@..."` regex anywhere). */
function isolateJsonCarriers(
  value: string,
  sources: (string | undefined)[],
  depth: number,
  nextSentinel: () => string,
): { text: string; restores: Array<{ sentinel: string; terminal: string }> } {
  const restores: Array<{ sentinel: string; terminal: string }> = [];
  if (depth >= JSON_CARRIER_MAX_DEPTH) return { text: value, restores };
  const blocks = findJsonCarrierBlocks(value);
  if (blocks.length === 0) return { text: value, restores };
  let out = "";
  let last = 0;
  for (const { start, end } of blocks) {
    const redacted = redactJsonBlockValues(value.slice(start, end), sources, depth);
    const sentinel = nextSentinel();
    restores.push({ sentinel, terminal: redacted });
    out += value.slice(last, start) + sentinel;
    last = end;
  }
  out += value.slice(last);
  return { text: out, restores };
}

export function cleanDetail(value: string, sources: (string | undefined)[] = []): string {
  return cleanDetailInternal(value, sources, 0);
}

function cleanDetailInternal(value: string, sources: (string | undefined)[], depth: number): string {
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
  // Dispatch 144 (AE-Z2-02/03): URL normalization and the spawn-line filter classify the
  // raw error BEFORE redaction; then the shared master masks every absolute path (including
  // quoted home/source spans whole, so literal known-source replacement can never expose a
  // suffix) and generic credentials (Bearer/Basic, key/value assignments, token prefixes).
  // Remaining literal sources (SCP remotes / normalized URLs) keep the legacy [来源地址] label.
  // R142 r6: one shared sentinel factory over the ORIGINAL value guarantees uniqueness across JSON
  // carriers and transport URLs (a literal sentinel-shaped substring in the input is never reused).
  const usedSentinels = new Set<string>();
  let sentinelId = 0;
  const nextSentinel = (): string => {
    let s: string;
    do { s = `xQwTr${sentinelId}x`; sentinelId += 1; } while (usedSentinels.has(s) || value.includes(s));
    usedSentinels.add(s);
    return s;
  };
  const jsonIsolated = isolateJsonCarriers(value, sources, depth, nextSentinel);
  const isolated = isolateTransportUrls(jsonIsolated.text, nextSentinel);
  const restores = [...jsonIsolated.restores, ...isolated.restores];
  const prepared = sanitizeEmbeddedUrls(isolated.text).split(/\r?\n/).map((line) => {
    if (/command failed:|\bspawn(?:sync)?(?:\s+|\s*\()/i.test(line)) return "子进程执行失败";
    // R3: the cap marker "…" terminates a URL token; credential-less addresses are kept
    // verbatim (no href normalization) so re-redacting a capped fragment is idempotent.
    return line.replace(/\b(?:https?|git\+ssh|ssh\+git|ssh|git|file):\/\/(?:(?!(?:https?|git\+ssh|ssh\+git|ssh|git|file):\/\/)[^\s"<>\u2026])+/gi, (address: string, offset: number) => {
      const suffix = trailingUrlSuffix(address, line[offset - 1] ?? "");
      const addressBase = address.slice(0, address.length - suffix.length);
      try {
        const url = new URL(addressBase);
        if ((!url.username && !url.password && !url.search && !url.hash) || isTransportUsernameOnlyUrl(url, addressBase)) return address;
        url.username = url.password = url.search = url.hash = "";
        return url.href + suffix;
      } catch {
        // 218-A / 217-M master: the RFC 5322 atext `/` can over-mask a URL-path-embedded
        // address into `https://[邮箱已隐藏]/…`; brackets in the host make a SECOND URL parse
        // throw. Keep an already-masked URL token verbatim so cleanDetail stays idempotent
        // (the shared funnel below still handles every other path/credential/email form).
        if (/\[邮箱已隐藏\]|\[REDACTED\]|\[redacted\]|<email>|<redacted>|\[来源地址\]|<INTERNAL_HOST>|<IP>/.test(address)) return address;
        return "[来源地址]" + suffix;
      }
    });
  }).join("\n");
  // Shared path scanner first (whole spans, never a prefix-then-suffix leak). Markers let us
  // preserve the repo's legacy "[来源地址]" label for configured local sources while other
  // generic homes keep "<HOME>" and foreign absolute paths keep "<PATH>".
  const HOME_MARK = "\uE100";
  const OTHER_MARK = "\uE101";
  const pathSources = sources.filter((source): source is string =>
    Boolean(source && source.trim().length >= 3 && !REMOTE_URL.test(source) && !SCP_SOURCE.test(source)));
  const marked = redactPaths(prepared, {
    mode: "all",
    homeDirs: pathSources,
    placeholder: OTHER_MARK,
    homePlaceholder: HOME_MARK,
  });
  const flat = (text: string) => text.replace(/[\\/]+/g, "/").replace(/\/+$/, "").toLowerCase();
  const normalizedSources = pathSources.map(flat).filter((source) => source.length >= 3);
  let out = "";
  let oi = 0;
  let mi = 0;
  while (mi < marked.length) {
    const mc = marked[mi]!;
    if (mc === HOME_MARK || mc === OTHER_MARK) {
      let next = mi + 1;
      while (next < marked.length && marked[next] !== HOME_MARK && marked[next] !== OTHER_MARK) next += 1;
      const literal = marked.slice(mi + 1, next);
      const found = literal.length === 0 ? -1 : prepared.indexOf(literal, oi);
      const end = found >= 0 ? found : prepared.length;
      const span = prepared.slice(oi, end);
      if (mc === HOME_MARK) {
        const spanFlat = flat(span);
        const isConfiguredSource = normalizedSources.some((source) => {
          if (!spanFlat.startsWith(source)) return false;
          const rest = spanFlat.slice(source.length);
          return rest.length === 0 || /^[/\\\s"'()[\]{},;:]/.test(rest);
        });
        out += isConfiguredSource ? "[来源地址]" : "<HOME>";
      } else {
        out += "<PATH>";
      }
      if (found >= 0) {
        out += literal;
        oi = found + literal.length;
        mi = next;
      } else {
        oi = prepared.length;
        mi = marked.length;
      }
    } else {
      out += mc;
      oi += 1;
      mi += 1;
    }
  }
  if (known) out = out.replace(known, "[来源地址]");
  out = out.replace(/[\w.+%-]+@(?:\[[\da-f:%._-]+\]|[\w.-]+):[^\s'"<>]+/gi, "[来源地址]");
  // Dispatch 229-1 + 240-G-neon r3 必修1: the single shared funnel owns the final redaction and
  // cap. Transport URLs were already isolated as inert sentinels with precomputed deterministic
  // terminals; every http(s)/ws(s)/ftp/file URL flows through the full R98 master (never bypassed).
  // Only the newline boundary directly after a credential-less authority-only special URL receives
  // a 1-char non-WHATWG-ignored whitespace guard so R98's LF-stripper cannot merge the next line's
  // `@mention`/e-mail into the authority, while preserving `\n` before line 2 for POSIX paths/PEM.
  let nlGuard: string | null = null;
  if (out.includes("\n")) {
    const candidate = chooseLineBoundaryGuard(out);
    let guarded = false;
    out = out.replace(/(?<![A-Za-z0-9+._-])(?:https?|wss?|ftp|file):\/\/((?:<INTERNAL_HOST>|<IP>|[^\s"'<>\u2026/?#@])+)(?=\n)/gi, (match, authority: string) => {
      if (!isCompleteHostAuthority(authority.replace(INVISIBLE_LINE_END_FORMAT_RE, ""))) return match;
      guarded = true;
      return match + candidate;
    });
    if (guarded) nlGuard = candidate;
  }
  out = redactPrivateText(out, {
    mode: "all",
    homeDirs: [],
    redactEmails: true,
    emailPlaceholder: EMAIL_PLACEHOLDER,
    network: TRANSPORT_NETWORK_POLICY,
    maxLength: DETAIL_MAX_LENGTH,
    truncationMarker: DETAIL_TRUNCATION_MARKER,
  });
  if (nlGuard !== null) {
    out = out.replaceAll(nlGuard, "");
  }
  for (const { sentinel, terminal } of restores) {
    out = out.replaceAll(sentinel, terminal);
  }
  // A configured remote URL normalized to its credential-free canonical terminal (for example
  // `https://fixture-user:fixture-secret@example.test/private-pack-path?key=...` ->
  // `https://example.test/private-pack-path`) was hidden behind a sentinel during the earlier
  // source pass. Re-apply the known-source mask after restore so such terminals keep the
  // established `[来源地址]` contract (R142 r2; configured pack remote diagnostics regression).
  if (known) out = out.replace(known, "[来源地址]");
  // R142 AE-242A4-03: sentinel restore can expand a short isolated token back to an arbitrarily long
  // public terminal, so the hard 800-char budget is enforced once more on the final restored text.
  return capDetailText(out.trim());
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
