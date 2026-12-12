/**
 * fix-r6-20261211 P11 — account-provider v1 client (agent-evolver side).
 * Implements ACCOUNT-PROVIDER-V1.md §2 against the antigravity-accounts endpoint
 * (F3-p11 §3.1 conventions). Read-only: the only account-plugin file read is the
 * published discovery file account-provider.json. Any discovery/connect/auth/
 * version failure degrades to global-login mode with an explicit reason (never
 * silent). Tokens stay in memory and the single response; never logged.
 */
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

export interface ProviderQuotaWindow { window: string; remainingFraction: number; resetTime: string; }
export interface ProviderQuotaGroup { name: string; windows: ProviderQuotaWindow[]; }
export interface ProviderQuota { lastUpdated: string; groups: ProviderQuotaGroup[]; stale?: boolean; }
export interface ProviderAccountStatus { disabled: boolean; banned: boolean; validationBlocked: boolean; forbidden: boolean; }
export interface ProviderAccount {
  id: string; email: string; priority: number; isCurrent: boolean;
  status: ProviderAccountStatus; quota: ProviderQuota | null;
}
export interface ProviderListResult { currentAccountId: string | null; accounts: ProviderAccount[]; }
export interface ProviderCredential { id: string; email: string; agyTokenFile: unknown; }

export interface Discovery {
  contractVersion: number; transport: "unix" | "pipe"; address: string;
  token: string; pid: number; startedAt: string;
}

export type DegradeReason =
  | "discovery-missing" | "discovery-invalid" | "pid-dead" | "connect-failed"
  | "unauthorized" | "version-mismatch" | "hello-failed";

export const UUID_LOWER_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Expand a leading `~` against the real user home (same semantics as paths.expandTilde). */
function expandTildeHome(value: string): string {
  if (value === "~") return os.homedir();
  if (value.startsWith("~/") || value.startsWith("~\\")) return path.join(os.homedir(), value.slice(2));
  return value;
}

/**
 * F3-p11 §3.1(6): <PASEO_HOME else ~/.paseo>/plugin-data/antigravity-accounts/account-provider.json
 * Rework defect 3 priority: an explicit env.PASEO_HOME (trimmed, `~` expanded) wins;
 * otherwise the caller-provided sandbox-aware paseoDir (paths.paseoDir); otherwise
 * the real user home default. A sandboxed run must never reach the host's ~/.paseo.
 */
export function providerDiscoveryPath(env: NodeJS.ProcessEnv = process.env, paseoDir?: string): string {
  const override = typeof env.PASEO_HOME === "string" ? env.PASEO_HOME.trim() : "";
  const home = override ? path.resolve(expandTildeHome(override)) : (paseoDir ?? path.join(os.homedir(), ".paseo"));
  return path.join(home, "plugin-data", "antigravity-accounts", "account-provider.json");
}

export function readDiscovery(env: NodeJS.ProcessEnv = process.env, paseoDir?: string): Discovery | null {
  let raw: string;
  try { raw = fs.readFileSync(providerDiscoveryPath(env, paseoDir), "utf8"); } catch { return null; }
  try {
    const value = JSON.parse(raw) as Partial<Discovery>;
    if (typeof value.address !== "string" || typeof value.token !== "string" || typeof value.pid !== "number") return null;
    return value as Discovery;
  } catch { return null; }
}

export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

export interface ProviderError { code: string; message: string; }
export class ProviderRequestError extends Error {
  constructor(public readonly code: string, message: string) { super(message); this.name = "ProviderRequestError"; }
}

export interface ConnectOptions {
  timeoutMs?: number;
  /** Rework defect 2: dedicated refreshQuota budget override (fast unit tests). */
  refreshTimeoutMs?: number;
  connectFn?: (address: string) => net.Socket;
}

/** Sequential JSON-line connection: hello then one outstanding request at a time. */
export class AccountProviderConnection {
  private buffer = "";
  private waiter: { resolve: (v: any) => void; reject: (e: Error) => void } | null = null;
  private closed = false;
  private constructor(
    private readonly socket: net.Socket,
    private readonly timeoutMs: number,
    private readonly refreshTimeoutMs?: number,
  ) {
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => this.onData(chunk));
    socket.on("error", (err) => this.failWaiter(err));
    // R1 S5: a peer-initiated close/EOF must mark the connection closed so the
    // orchestration reconnects instead of issuing credentials on a dead socket.
    socket.on("end", () => { this.closed = true; this.failWaiter(new Error("connection closed")); });
    socket.on("close", () => { this.closed = true; this.failWaiter(new Error("connection closed")); });
  }

  /** Rework defect 2: a timed-out connection is desynced and must never be reused. */
  get isClosed(): boolean { return this.closed || this.socket.destroyed; }

  static async connect(discovery: Discovery, opts: ConnectOptions = {}): Promise<AccountProviderConnection> {
    const timeoutMs = opts.timeoutMs ?? 5000;
    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const s = opts.connectFn ? opts.connectFn(discovery.address) : net.connect({ path: discovery.address });
      const timer = setTimeout(() => { s.destroy(); reject(new Error("connect timeout")); }, timeoutMs);
      s.once("connect", () => { clearTimeout(timer); resolve(s); });
      s.once("error", (err) => { clearTimeout(timer); reject(err); });
    });
    const conn = new AccountProviderConnection(socket, timeoutMs, opts.refreshTimeoutMs);
    try {
      // F3-p11 §3.1(1): hello success answers {ok:true, contractVersion:1}.
      const hello = await conn.send({ op: "hello", token: discovery.token, contractVersion: 1 });
      if (hello?.error?.code === "UNAUTHORIZED") throw new ProviderRequestError("UNAUTHORIZED", "unauthorized");
      if (hello?.error?.code === "VERSION_MISMATCH") throw new ProviderRequestError("VERSION_MISMATCH", "version mismatch");
      if (!hello || hello.ok !== true || hello.contractVersion !== 1) throw new ProviderRequestError("HELLO_FAILED", "unexpected hello response");
      return conn;
    } catch (error) {
      // R1 S5: a failed handshake must not leak a half-open server connection.
      conn.close();
      throw error;
    }
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let idx: number;
    while ((idx = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      if (line.length > 64 * 1024) { this.failWaiter(new Error("frame too large")); this.close(); return; }
      let msg: any;
      try { msg = JSON.parse(line); } catch { this.failWaiter(new Error("invalid frame")); this.close(); return; }
      const waiter = this.waiter; this.waiter = null;
      if (waiter) waiter.resolve(msg);
    }
  }

  private failWaiter(err: Error): void {
    const waiter = this.waiter; this.waiter = null;
    if (waiter) waiter.reject(err);
  }

  /**
   * Send one request and await its single-line response (sequential per connection).
   * Rework defect 2: on timeout the socket is DESYNCED (a late reply could be
   * misdelivered to the next request's waiter) — drop the waiter, close the
   * connection immediately, then reject. The caller must reconnect.
   */
  send(payload: Record<string, unknown>, timeoutMs: number = this.timeoutMs): Promise<any> {
    if (this.closed) return Promise.reject(new Error("connection closed"));
    if (this.waiter) return Promise.reject(new Error("a request is already outstanding"));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = null;
        this.close();
        reject(new Error("request timeout"));
      }, timeoutMs);
      this.waiter = {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      };
      try { this.socket.write(JSON.stringify(payload) + "\n"); }
      catch (err) { this.waiter = null; clearTimeout(timer); reject(err as Error); }
    });
  }

  async request(op: string, payload: Record<string, unknown> = {}, timeoutMs?: number): Promise<any> {
    const response = await this.send({ op, ...payload }, timeoutMs);
    if (response?.error) throw new ProviderRequestError(response.error.code, response.error.message ?? response.error.code);
    return response;
  }

  /**
   * R1 O1: the server's managed backend allows up to 15s for listAccounts
   * (managed-backend.ts listAccountsWithCurrent default). The client budget must
   * cover it instead of starving at the generic 5s request timeout.
   */
  listAccounts(): Promise<ProviderListResult> { return this.request("listAccounts", {}, Math.max(this.timeoutMs, 15_000)); }
  /** Contract §2.3: the server budget is 8s/account, 20s total — allow headroom. */
  refreshQuota(ids: string[]): Promise<ProviderListResult> {
    return this.request("refreshQuota", { ids }, this.refreshTimeoutMs ?? Math.max(this.timeoutMs, 25_000));
  }
  issueAgyCredential(id: string): Promise<ProviderCredential> { return this.request("issueAgyCredential", { id }); }

  close(): void {
    this.closed = true;
    this.failWaiter(new Error("connection closed"));
    try { this.socket.end(); } catch { /* already gone */ }
    try { this.socket.destroy(); } catch { /* already gone */ }
  }
}

export type ProviderLoadResult =
  | { mode: "provider"; connection: AccountProviderConnection; discovery: Discovery }
  | { mode: "global-login"; reason: DegradeReason };

/**
 * Discover + authenticate the provider, degrading to global-login with an explicit
 * reason on any failure (F3-p11 §3.1). The caller owns closing the connection.
 */
export async function loadAccountProvider(opts: ConnectOptions & { env?: NodeJS.ProcessEnv; paseoDir?: string } = {}): Promise<ProviderLoadResult> {
  // Rework defect 3: an explicit env wins (its PASEO_HOME override, trimmed and
  // `~`-expanded); a caller-provided paseoDir (paths.paseoDir, sandbox-aware) is
  // used WITHOUT consulting process.env, so a sandboxed run never reaches the
  // host's real ~/.paseo; only the no-argument default uses the real environment.
  const env = opts.env ?? (opts.paseoDir !== undefined ? {} : process.env);
  const discovery = readDiscovery(env, opts.paseoDir);
  if (!discovery) {
    // Distinguish "file absent" from "file present but unreadable/invalid" so the
    // report and settings page name the real degradation cause (never silent).
    const reason: DegradeReason = fs.existsSync(providerDiscoveryPath(env, opts.paseoDir)) ? "discovery-invalid" : "discovery-missing";
    return { mode: "global-login", reason };
  }
  if (discovery.contractVersion !== 1) return { mode: "global-login", reason: "version-mismatch" };
  if (!pidAlive(discovery.pid)) return { mode: "global-login", reason: "pid-dead" };
  let connection: AccountProviderConnection;
  try {
    connection = await AccountProviderConnection.connect(discovery, opts);
  } catch (error) {
    const code = error instanceof ProviderRequestError ? error.code : "CONNECT_FAILED";
    const reason: DegradeReason =
      code === "UNAUTHORIZED" ? "unauthorized"
      : code === "VERSION_MISMATCH" ? "version-mismatch"
      : code === "HELLO_FAILED" ? "hello-failed"
      : "connect-failed";
    return { mode: "global-login", reason };
  }
  return { mode: "provider", connection, discovery };
}

export const DEGRADE_LABELS: Record<DegradeReason, string> = {
  "discovery-missing": "账号提供接口未启用（发现文件不存在），已降级为全局登录模式",
  "discovery-invalid": "账号提供接口发现文件无效，已降级为全局登录模式",
  "pid-dead": "账号提供接口进程已退出，已降级为全局登录模式",
  "connect-failed": "无法连接账号提供接口，已降级为全局登录模式",
  "unauthorized": "账号提供接口鉴权失败，已降级为全局登录模式",
  "version-mismatch": "账号提供接口版本不符，已降级为全局登录模式",
  "hello-failed": "账号提供接口握手失败，已降级为全局登录模式",
};
