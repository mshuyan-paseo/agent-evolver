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
 */
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { isRecord, readJsonSafe, renameSyncWithRetry } from "./bridge-fs.ts";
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
  const result = readJsonSafe(file);
  const value = result.ok && isRecord(result.value) ? result.value : {};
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
  try {
    if (input.action === "clear" || input.action === "clear-all") {
      const current = readAccountMarksFile(file);
      const marks = input.action === "clear"
        ? current.marks.filter((m) => m.accountId !== input.accountId) : [];
      // Leases belong to running evolutions — clearing marks never touches them.
      writeMarksAtomic(file, { marks, leases: current.leases });
    }
    const marks = readAccountMarksFile(file).marks;
    const probe = opts.probe ?? probeAccountProvider;
    const provider = await probe({ env: opts.env, timeoutMs: opts.probeTimeoutMs });
    return { ok: true, marks, provider, error: null };
  } catch {
    // Fixed wording: raw fs errors can embed private paths; never echo them.
    return {
      ok: false, marks: [], provider: null,
      error: input.action === "list" ? "无法读取账号标记，请检查数据目录是否可访问。" : "无法更新账号标记，请检查数据目录是否可写。",
    };
  }
}
