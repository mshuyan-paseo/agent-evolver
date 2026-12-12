/**
 * fix-r6-20261211 P11 — agy account marks for the settings page (plugin side).
 * Reads/clears the core's <dataHome>/private/agy-account-marks.json. Marks hold
 * ONLY permanent eligibility marks (master revision: auth/quota are never
 * permanently marked); leases are preserved verbatim on every write. Writes are
 * atomic (temp file + renameSyncWithRetry, same contract as core writeJsonAtomic).
 * Also probes the account-provider v1 discovery endpoint so the settings page
 * can show the degradation reason explicitly (never silent). The probe mirrors
 * core src/evolve/account-provider.ts semantics (F3-p11 §3.1 conventions); the
 * only account-plugin file read is the published discovery file.
 *
 * R1 B1: clear/clear-all read-modify-write runs under the SAME dedicated
 * cross-process lock as the core (<dataHome>/private/agy-account-marks.lock).
 * The lock below is a self-contained protocol twin of core src/utils/lock.ts
 * (same {pid,createdAt,token} JSON, wx+link publication, .reap stale reclaim,
 * token-scoped release, Atomics.wait polling) — the plugin package must not
 * import the root src/ across the build boundary.
 * R1 O6: a present-but-corrupt/unreadable marks file fails CLOSED (fixed Chinese
 * error, never echoing private paths) and is never overwritten with empty state.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { isRecord, renameSyncWithRetry } from "./bridge-fs.ts";
import { resolveDataHome } from "./cli-process.ts";

export interface AccountMark {
  accountId: string; email: string; reason: "eligibility";
  detail: string; markedAt: string; runId: string;
}
export interface AccountMarksFile { marks: AccountMark[]; leases: unknown[]; }

export type AccountDegradeReason =
  | "discovery-missing" | "discovery-invalid" | "pid-dead" | "connect-failed"
  | "unauthorized" | "version-mismatch" | "hello-failed";

/** Same wording as core DEGRADE_LABELS (single meaning, plugin self-contained twin). */
export const ACCOUNT_DEGRADE_LABELS: Record<AccountDegradeReason, string> = {
  "discovery-missing": "账号提供接口未启用（发现文件不存在），已降级为全局登录模式",
  "discovery-invalid": "账号提供接口发现文件无效，已降级为全局登录模式",
  "pid-dead": "账号提供接口进程已退出，已降级为全局登录模式",
  "connect-failed": "无法连接账号提供接口，已降级为全局登录模式",
  "unauthorized": "账号提供接口鉴权失败，已降级为全局登录模式",
  "version-mismatch": "账号提供接口版本不符，已降级为全局登录模式",
  "hello-failed": "账号提供接口握手失败，已降级为全局登录模式",
};

export function accountMarksFile(evolverHome: string): string {
  return path.join(resolveDataHome(evolverHome), "private", "agy-account-marks.json");
}

/**
 * R1 O7: behavioral twin of core src/evolve/account-marks.ts isMark and of the
 * RPC accountMarkSchema — all six fields are required strings with
 * reason === "eligibility". Both sides must accept/reject exactly the same entries.
 */
function isMark(value: unknown): value is AccountMark {
  return isRecord(value) && typeof value.accountId === "string" && typeof value.email === "string" &&
    value.reason === "eligibility" && typeof value.detail === "string" &&
    typeof value.markedAt === "string" && typeof value.runId === "string";
}
function isLease(value: unknown): boolean {
  return isRecord(value) && typeof value.accountId === "string" &&
    Number.isInteger(value.pid) && typeof value.startedAt === "string";
}

export function readAccountMarksFile(file: string): AccountMarksFile {
  // R1 O6: same missing/corrupt distinction as core readJsonStrict (ENOENT/ENOTDIR
  // means absent). Present-but-corrupt/unreadable/invalid throws — callers must
  // fail closed instead of overwriting permanent marks with an empty state.
  let raw: string;
  try { raw = fs.readFileSync(file, "utf8"); } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return { marks: [], leases: [] };
    throw new Error("账号标记文件不可读，拒绝以空状态覆盖（fail-closed）");
  }
  let value: unknown;
  try { value = JSON.parse(raw); } catch {
    throw new Error("账号标记文件损坏，拒绝以空状态覆盖（fail-closed）");
  }
  if (!isRecord(value) ||
      (value.marks !== undefined && !Array.isArray(value.marks)) ||
      (value.leases !== undefined && !Array.isArray(value.leases))) {
    throw new Error("账号标记文件结构非法，拒绝以空状态覆盖（fail-closed）");
  }
  return {
    marks: Array.isArray(value.marks) ? value.marks.filter(isMark) : [],
    leases: Array.isArray(value.leases) ? value.leases.filter(isLease) : [],
  };
}

/** Atomic write mirroring core writeJsonAtomic: temp + rename, 2-space JSON + newline. */
function writeMarksAtomic(file: string, value: AccountMarksFile): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.tmp-${path.basename(file)}-${process.pid}-${crypto.randomBytes(4).toString("hex")}`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", "utf8");
    renameSyncWithRetry(tmp, file);
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ }
    throw error;
  }
}

// ---- R1 B1: cross-process marks lock (protocol twin of core src/utils/lock.ts) ----
// Same lock file name, same {pid,createdAt,token} metadata, same wx+link atomic
// publication, same .reap stale reclaim, same token-scoped release, same
// Atomics.wait polling and defaults. Kept self-contained: the plugin package
// must not import the root src/ across the build boundary.

export function accountMarksLockFile(evolverHome: string): string {
  return path.join(resolveDataHome(evolverHome), "private", "agy-account-marks.lock");
}

export interface MarksLockOptions {
  staleMs?: number;
  timeoutMs?: number;
  pollMs?: number;
}

interface MarksLockInfo { pid: number; createdAt: number; token?: string; }

const LOCK_DEFAULT_STALE_MS = 15 * 60 * 1000;
const LOCK_DEFAULT_TIMEOUT_MS = 30_000;
const LOCK_DEFAULT_POLL_MS = 100;

function lockErrno(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException)?.code;
}

function parseLockInfo(raw: string): MarksLockInfo | null {
  try {
    const parsed = JSON.parse(raw) as Partial<MarksLockInfo>;
    if (Number.isSafeInteger(parsed.pid) && parsed.pid! > 0) {
      return {
        pid: parsed.pid!,
        createdAt: typeof parsed.createdAt === "number" && Number.isFinite(parsed.createdAt) ? parsed.createdAt : 0,
        token: typeof parsed.token === "string" ? parsed.token : undefined,
      };
    }
  } catch { /* Old or incomplete metadata. */ }
  return null;
}

function readLockInfo(lockPath: string): MarksLockInfo | null {
  try { return parseLockInfo(fs.readFileSync(lockPath, "utf8")); } catch { return null; }
}

/** Lock liveness uses the core lock.ts semantics: ESRCH dead, EPERM alive. */
function lockPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return lockErrno(err) !== "ESRCH";
  }
}

function isStaleLock(info: MarksLockInfo | null, mtimeMs: number, staleMs: number): boolean {
  return info ? !lockPidAlive(info.pid) : Date.now() - mtimeMs > staleMs;
}

function tryAcquireLock(lockPath: string): string | null {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const token = crypto.randomUUID();
  const pending = lockPath + "." + token + ".pending";
  const fd = fs.openSync(pending, "wx", 0o600);
  let acquired = false;
  try {
    try { fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: Date.now(), token })); }
    finally { fs.closeSync(fd); }
    try { fs.linkSync(pending, lockPath); }
    catch (error) {
      if (lockErrno(error) === "EEXIST") return null;
      throw error;
    }
    acquired = true;
    return token;
  } finally {
    try { fs.unlinkSync(pending); }
    catch (error) {
      if (lockErrno(error) !== "ENOENT") {
        if (acquired) releaseLockIfOwned(lockPath, token);
        throw error;
      }
    }
  }
}

function tryReclaimStaleLock(lockPath: string, staleMs: number): boolean {
  const snapshot = () => {
    try {
      const raw = fs.readFileSync(lockPath, "utf8");
      return isStaleLock(parseLockInfo(raw), fs.statSync(lockPath).mtimeMs, staleMs) ? raw : null;
    } catch { return null; }
  };
  const stale = snapshot();
  if (stale === null) return false;

  // Reap guards are normally held for only a few synchronous filesystem calls.
  const guard = lockPath + ".reap";
  const reapStaleMs = Math.min(staleMs, 30_000);
  let reapToken = tryAcquireLock(guard);
  if (reapToken === null) {
    try {
      const stat = fs.lstatSync(guard);
      if (!stat.isFile() && !stat.isDirectory()) return false;
      const info = stat.isFile() ? readLockInfo(guard) : null;
      if (!(info && !lockPidAlive(info.pid)) && Date.now() - (info?.createdAt || stat.mtimeMs) <= reapStaleMs) return false;
      const current = fs.lstatSync(guard);
      if (current.dev !== stat.dev || current.ino !== stat.ino || current.mtimeMs !== stat.mtimeMs ||
          (stat.isFile() && readLockInfo(guard)?.token !== info?.token)) return false;
      if (stat.isDirectory()) fs.rmdirSync(guard); // Only an empty legacy guard is ours to retire.
      else fs.unlinkSync(guard);
    } catch (error) {
      if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(lockErrno(error) ?? "")) throw error;
    }
    reapToken = tryAcquireLock(guard);
    if (reapToken === null) return false;
  }
  try {
    if (snapshot() !== stale || readLockInfo(guard)?.token !== reapToken) return false;
    fs.unlinkSync(lockPath);
    return true;
  } catch (error) {
    if (lockErrno(error) === "ENOENT") return false;
    throw error;
  } finally {
    releaseLockIfOwned(guard, reapToken);
  }
}

function releaseLockIfOwned(lockPath: string, token: string): void {
  try {
    const info = readLockInfo(lockPath);
    if (info?.pid === process.pid && info.token === token) fs.unlinkSync(lockPath);
  } catch { /* Never mask the wrapped operation's outcome. */ }
}

function lockTimeoutError(lockPath: string, timeoutMs: number): Error {
  const info = readLockInfo(lockPath);
  const holder = info
    ? ` (held by pid ${info.pid} since ${new Date(info.createdAt).toISOString()})`
    : "";
  return new Error(`Timed out after ${timeoutMs}ms waiting for file lock: ${lockPath}${holder}`);
}

/**
 * Synchronous exclusive lock on `lockPath` — identical algorithm to core
 * withFileLockSync. Exported as the test seam for cross-protocol blocking tests.
 */
export function withAccountMarksLockSync<T>(lockPath: string, fn: () => T, options?: MarksLockOptions): T {
  const staleMs = options?.staleMs ?? LOCK_DEFAULT_STALE_MS;
  const timeoutMs = options?.timeoutMs ?? LOCK_DEFAULT_TIMEOUT_MS;
  const pollMs = options?.pollMs ?? LOCK_DEFAULT_POLL_MS;
  const deadline = Date.now() + timeoutMs;
  const sleeper = new Int32Array(new SharedArrayBuffer(4));

  let token: string | null;
  for (;;) {
    token = tryAcquireLock(lockPath);
    if (token !== null) break;
    if (tryReclaimStaleLock(lockPath, staleMs)) continue;
    if (Date.now() >= deadline) throw lockTimeoutError(lockPath, timeoutMs);
    const waitMs = Math.max(1, Math.min(pollMs, deadline - Date.now()));
    Atomics.wait(sleeper, 0, 0, waitMs);
  }

  try {
    return fn();
  } finally {
    releaseLockIfOwned(lockPath, token);
  }
}

// ---- account-provider v1 probe (discovery + pid + hello; read-only) ----

export interface ProviderProbeOptions {
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  connectFn?: (address: string) => net.Socket;
}
export type ProviderProbeResult =
  | { available: true }
  | { available: false; reason: AccountDegradeReason; label: string };

/** Expand a leading `~` against the real user home (same semantics as core). */
function expandTildeHome(value: string): string {
  if (value === "~") return os.homedir();
  if (value.startsWith("~/") || value.startsWith("~\\")) return path.join(os.homedir(), value.slice(2));
  return value;
}

/** F3-p11 §3.1(6): <PASEO_HOME (trimmed, `~` expanded) else ~/.paseo>/plugin-data/antigravity-accounts/account-provider.json */
export function providerDiscoveryPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = typeof env.PASEO_HOME === "string" ? env.PASEO_HOME.trim() : "";
  const home = override ? path.resolve(expandTildeHome(override)) : path.join(os.homedir(), ".paseo");
  return path.join(home, "plugin-data", "antigravity-accounts", "account-provider.json");
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

function degraded(reason: AccountDegradeReason): ProviderProbeResult {
  return { available: false, reason, label: ACCOUNT_DEGRADE_LABELS[reason] };
}

/** Discover + hello-authenticate the provider; any failure reports its exact reason. */
export async function probeAccountProvider(opts: ProviderProbeOptions = {}): Promise<ProviderProbeResult> {
  const env = opts.env ?? process.env;
  const file = providerDiscoveryPath(env);
  let raw: string;
  try { raw = fs.readFileSync(file, "utf8"); } catch {
    // Same distinction as core: absent file vs present-but-unreadable/invalid.
    return degraded(fs.existsSync(file) ? "discovery-invalid" : "discovery-missing");
  }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return degraded("discovery-invalid"); }
  if (!isRecord(parsed) || typeof parsed.address !== "string" || typeof parsed.token !== "string" || typeof parsed.pid !== "number") {
    return degraded("discovery-invalid");
  }
  const address = parsed.address, token = parsed.token, pid = parsed.pid;
  if (parsed.contractVersion !== 1) return degraded("version-mismatch");
  if (!pidAlive(pid)) return degraded("pid-dead");
  const timeoutMs = opts.timeoutMs ?? 5000;
  let socket: net.Socket;
  try {
    socket = await new Promise<net.Socket>((resolve, reject) => {
      const s = opts.connectFn ? opts.connectFn(address) : net.connect({ path: address });
      const timer = setTimeout(() => { s.destroy(); reject(new Error("connect timeout")); }, timeoutMs);
      s.once("connect", () => { clearTimeout(timer); resolve(s); });
      s.once("error", (err) => { clearTimeout(timer); reject(err); });
    });
  } catch { return degraded("connect-failed"); }
  try {
    // F3-p11 §3.1(1): hello success answers {ok:true, contractVersion:1}.
    const hello = await new Promise<{ ok?: unknown; contractVersion?: unknown; error?: { code?: unknown } }>((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => reject(new Error("hello timeout")), timeoutMs);
      const finish = (fn: () => void) => { clearTimeout(timer); fn(); };
      socket.setEncoding("utf8");
      socket.on("data", (chunk: string) => {
        buf += chunk;
        if (buf.length > 64 * 1024) { finish(() => reject(new Error("frame too large"))); return; }
        const idx = buf.indexOf("\n");
        if (idx < 0) return;
        const line = buf.slice(0, idx);
        finish(() => {
          try { resolve(JSON.parse(line)); } catch { reject(new Error("invalid frame")); }
        });
      });
      socket.on("error", (err) => finish(() => reject(err)));
      socket.on("close", () => finish(() => reject(new Error("connection closed"))));
      socket.write(JSON.stringify({ op: "hello", token, contractVersion: 1 }) + "\n");
    });
    if (hello?.error?.code === "UNAUTHORIZED") return degraded("unauthorized");
    if (hello?.error?.code === "VERSION_MISMATCH") return degraded("version-mismatch");
    if (!hello || hello.ok !== true || hello.contractVersion !== 1) return degraded("hello-failed");
    return { available: true };
  } catch {
    return degraded("connect-failed");
  } finally {
    try { socket.end(); } catch { /* already gone */ }
    try { socket.destroy(); } catch { /* already gone */ }
  }
}

// ---- marks management (list / clear / clear-all) ----

export type AccountMarksInput =
  | { action: "list" }
  | { action: "clear"; accountId: string }
  | { action: "clear-all" };

export interface AccountMarksOptions {
  evolverHome: string;
  env?: NodeJS.ProcessEnv;
  probeTimeoutMs?: number;
  /** Test seam: replace the provider probe (default: real discovery + hello). */
  probe?: (opts: ProviderProbeOptions) => Promise<ProviderProbeResult>;
}

export interface AccountMarksResult {
  ok: boolean;
  marks: AccountMark[];
  provider: ProviderProbeResult | null;
  error: string | null;
}

export async function manageAccountMarks(input: AccountMarksInput, opts: AccountMarksOptions): Promise<AccountMarksResult> {
  const file = accountMarksFile(opts.evolverHome);
  // R1 B1: the SAME dedicated lock file the core uses (never paths.lockFile).
  const lockPath = path.join(path.dirname(file), "agy-account-marks.lock");
  try {
    let marks: AccountMark[];
    if (input.action === "clear" || input.action === "clear-all") {
      const clearId = input.action === "clear" ? input.accountId : undefined;
      // The whole read-modify-write is serialized against core lease/mark writes,
      // so a concurrent acquireLease is never lost and a cleared mark never revives.
      marks = withAccountMarksLockSync(lockPath, () => {
        const current = readAccountMarksFile(file);
        const next = clearId !== undefined
          ? current.marks.filter((m) => m.accountId !== clearId) : [];
        // Leases belong to running evolutions — clearing marks never touches them.
        writeMarksAtomic(file, { marks: next, leases: current.leases });
        return next;
      });
    } else {
      marks = readAccountMarksFile(file).marks;
    }
    const probe = opts.probe ?? probeAccountProvider;
    const provider = await probe({ env: opts.env, timeoutMs: opts.probeTimeoutMs });
    return { ok: true, marks, provider, error: null };
  } catch {
    // Fixed wording: raw fs errors can embed private paths; never echo them.
    // R1 O6: a corrupt/unreadable file lands here (fail-closed) — never overwritten.
    return {
      ok: false, marks: [], provider: null,
      error: input.action === "list" ? "无法读取账号标记，请检查数据目录是否可访问。" : "无法更新账号标记，请检查数据目录是否可写。",
    };
  }
}
