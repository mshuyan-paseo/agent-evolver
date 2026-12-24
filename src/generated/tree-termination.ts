// @ts-nocheck -- AUTO-GENERATED from paseo-plugin/shared/tree-termination.ts by scripts/sync-tree-termination.mjs; do not edit.
/**
 * 派单 229-2 核心模块（待主控放行后接入 agent-evolver；本目录为唯一实现草稿）。
 * 结构：纯状态引擎 TreeTermination（不读时钟、不读进程表、不发信号）→ 异步驱动 terminateAsync
 * （根 worker 线程、插件 runCli / childOutput；ps/taskkill 全异步，绝不阻塞事件循环）与同步驱动
 * terminateSync（仅主线程失联兜底；同步等待会停掉心跳/输出，根 worker 线程禁止使用）。
 * 目标集合只追加；升级/成功只看集合内非 zombie 目标，根状态不参与裁决。
 */
// Plugin shared/* modules are also bundled by the Paseo host compiler, which forbids static
// node:* imports here. Node >=24's process.getBuiltinModule loads the built-ins lazily at runtime
// from this single shared implementation; type-only queries are erased and emit no import.
interface NodeChildProcessLike {
  pid?: number;
  stdout: { setEncoding(encoding: string): void; on(event: "data", listener: (chunk: string) => void): unknown } | null;
  once(event: string, listener: (...args: any[]) => void): unknown;
  kill(signal?: string): boolean;
}
interface NodeSpawnSyncResultLike {
  status: number | null;
  stdout?: string | Uint8Array | null;
  error?: unknown;
}
type NodeChildProcess = {
  spawn: (command: string, args: readonly string[], options?: Record<string, unknown>) => NodeChildProcessLike;
  spawnSync: (command: string, args: readonly string[], options?: Record<string, unknown>) => NodeSpawnSyncResultLike;
};
type NodePath = { join: (...parts: string[]) => string };
let childProcessModule: NodeChildProcess | undefined;
let nodePathModule: NodePath | undefined;

function getBuiltin<T>(id: string): T {
  const loader = (process as unknown as { getBuiltinModule?: (name: string) => unknown }).getBuiltinModule;
  if (typeof loader !== "function") throw new Error("process.getBuiltinModule is required (Node >=24)");
  return loader.call(process, id) as T;
}

function childProcess(): NodeChildProcess {
  childProcessModule ??= getBuiltin<NodeChildProcess>("node:child_process");
  return childProcessModule;
}

function nodePath(): NodePath {
  nodePathModule ??= getBuiltin<NodePath>("node:path");
  return nodePathModule;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}

export interface TerminationPolicy {
  /** POSIX SIGTERM 宽限；Windows 根进程直接强杀后的确认窗。 */
  confirmMs: number;
  graceMs: number;
  pollMs: number;
}

export const DEFAULT_POLICY: Readonly<TerminationPolicy> = Object.freeze({
  graceMs: 1500,
  confirmMs: 1000,
  pollMs: 150,
});

export const START_TOLERANCE_MS = 2000;
export const PS_TIMEOUT_MS = 2000;
export const WINDOWS_TASKKILL_TIMEOUT_MS = 5000;
export const WINDOWS_ROOT_EXIT_WAIT_MS = 250;

export type StopReason = "timeout" | "abort" | "overflow" | "parent_exit" | "dispose" | "unresponsive" | "unknown";
export type FailureReason = "ps_unavailable" | "capture_missing" | "targets_alive" | "taskkill_unverified" | "relay_incomplete";
export type Outcome =
  | { ok: true; captured: number; escalated: boolean }
  | { ok: false; reason: FailureReason; live?: number };
export type Phase = "running" | "graceful" | "forcing" | "stopped" | "unconfirmed";
export type Signal = "SIGTERM" | "SIGKILL";

export interface PsRow {
  pid: number;
  ppid: number;
  pgid: number;
  /** `ps stat=` 原值，如 Ss、R+、Z、Z+；以 Z 开头表示已被内核终止、仅待父进程回收。 */
  stat: string;
  /** `ps lstart=` 换算的毫秒时间戳。 */
  start: number;
}

export interface Target {
  pid: number;
  pgid: number;
  start: number;
}

export interface SignalCommand {
  kind: "pid" | "group";
  /** kind=pid 为正 PID；kind=group 为进程组号（驱动发 -value）。 */
  value: number;
  signal: Signal;
}

export interface AdvanceResult {
  /** 本轮应发出的信号；驱动按数组顺序尽力投递，ESRCH/EPERM 等失败不改变引擎裁决。 */
  signals: SignalCommand[];
  /** 本轮新追加的目标（仅追加，供根主线程 SAB 中继等观察者）。 */
  added: Target[];
  /** 非终态时距离下一次观察的毫秒数；恰好在截止时刻再观察一次。 */
  nextPollMs?: number;
  done: boolean;
  outcome?: Outcome;
}

export interface EngineOptions {
  policy?: Partial<TerminationPolicy>;
  selfPid?: number;
  selfPgid?: number;
  /** 主线程接管时从内存中继恢复的既有集合；起始闭包只能在其上追加。 */
  initial?: Target[];
}

/** 稳定的 C locale 列：pid ppid pgid stat lstart（lstart 自身含空格，必须放最后）。 */
export const PS_ARGS: readonly string[] = ["-eo", "pid=,ppid=,pgid=,stat=,lstart="];

export function isZombie(row: Pick<PsRow, "stat">): boolean {
  return row.stat.startsWith("Z");
}

export function sameInstance(pid: number, start: number, row: PsRow): boolean {
  return row.pid === pid && Math.abs(row.start - start) <= START_TOLERANCE_MS;
}

// [246-R85 建议-1] Validate the C-locale `stat` vocabulary before a leading Z may earn zombie
// exemption. First character is a POSIX/Linux/BSD state code; trailing chars are kernel/ps flags.
const PS_STAT_RE = /^[DIRSTtWXZPIU][<>{}+N*Lslx!]*$/;
const PS_LSTART_RE = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})$/;
const PS_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const PS_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** Strict C-locale `ps lstart` calendar check: rejects Date.parse normalization (Feb 30, "0", ...). */
function parsePsLstart(raw: string): number | null {
  const m = PS_LSTART_RE.exec(raw.trim());
  if (!m) return null;
  const weekday = PS_WEEKDAYS.indexOf(m[1] as (typeof PS_WEEKDAYS)[number]);
  const month = PS_MONTHS.indexOf(m[2] as (typeof PS_MONTHS)[number]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  const year = Number(m[7]);
  if (weekday < 0 || month < 0 || year < 1970 || year > 9999) return null;
  if (day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
  const date = new Date(year, month, day, hour, minute, second, 0);
  if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day ||
      date.getHours() !== hour || date.getMinutes() !== minute || date.getSeconds() !== second ||
      date.getDay() !== weekday) return null;
  const start = date.getTime();
  return Number.isFinite(start) ? start : null;
}

/**
 * 解析 `ps -eo pid=,ppid=,pgid=,stat=,lstart=`。空行忽略；只要出现任何无法解析的非空行
 * （列数/数字/stat/时间非法），整张表返回 null（调用方按 ps 不可用处理），绝不静默丢弃该行，
 * 否则该进程会被误当作“已消失”而假报成功。
 */
export function parsePsTable(text: string): PsRow[] | null {
  const rows: PsRow[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim().length === 0) continue;
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    if (!m) return null;
    const pid = Number(m[1]);
    const ppid = Number(m[2]);
    const pgid = Number(m[3]);
    const stat = m[4];
    if (!PS_STAT_RE.test(stat)) return null;
    const start = parsePsLstart(m[5]);
    if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(ppid) || !Number.isInteger(pgid)) return null;
    if (start === null) return null;
    rows.push({ pid, ppid, pgid, stat, start });
  }
  return rows;
}

function safeTargetPid(pid: number, selfPid: number): boolean {
  return Number.isInteger(pid) && pid > 1 && pid !== selfPid;
}

// [246-R85 建议-2] Shared entry-point gate for the degenerate/Windows drivers: never signal a
// root that is non-integer/<=1, our own PID, or our own process group (when known/provided).
function safeRootPid(rootPid: number, selfPid: number, selfPgid?: number): boolean {
  return Number.isInteger(rootPid) && rootPid > 1 && rootPid !== selfPid && (selfPgid === undefined || rootPid !== selfPgid);
}

/**
 * 起始闭包：根行（若仍在表）+ 所有 pgid===rootPid 的组成员作为种子（即使根行已消失/已 zombie），
 * 再沿 ppid 向下 BFS。根是组长，只要组内还有成员，组号不会被系统重新分配。
 */
export function captureClosure(rows: PsRow[], rootPid: number, selfPid: number): Target[] {
  if (!safeTargetPid(rootPid, selfPid)) return [];
  const byPid = new Map<number, PsRow>();
  const children = new Map<number, PsRow[]>();
  for (const row of rows) {
    if (!byPid.has(row.pid)) byPid.set(row.pid, row);
    const list = children.get(row.ppid) ?? [];
    list.push(row);
    children.set(row.ppid, list);
  }
  const targets: Target[] = [];
  const seen = new Set<number>();
  const queue: PsRow[] = [];
  const seed = (row: PsRow | undefined) => {
    if (!row || !safeTargetPid(row.pid, selfPid) || seen.has(row.pid)) return;
    seen.add(row.pid);
    targets.push({ pid: row.pid, pgid: row.pgid, start: row.start });
    queue.push(row);
  };
  seed(byPid.get(rootPid));
  for (const row of rows) if (row.pgid === rootPid) seed(row);
  for (let i = 0; i < queue.length; i += 1) {
    for (const child of children.get(queue[i]!.pid) ?? []) seed(child);
  }
  return targets;
}

/** 同一快照中按 `(pid,start±2s)` 且非 zombie 核对出的存活目标。 */
export function verifiedLive(targets: readonly Target[], rows: readonly PsRow[]): Target[] {
  const byPid = new Map<number, PsRow>();
  for (const row of rows) if (!byPid.has(row.pid)) byPid.set(row.pid, row);
  const live: Target[] = [];
  for (const target of targets) {
    const row = byPid.get(target.pid);
    if (row && sameInstance(target.pid, target.start, row) && !isZombie(row)) live.push(target);
  }
  return live;
}

function pushUniqueTarget(targets: Target[], candidate: Target): boolean {
  if (targets.some((t) => t.pid === candidate.pid && Math.abs(t.start - candidate.start) <= START_TOLERANCE_MS)) return false;
  targets.push(candidate);
  return true;
}

/**
 * 只追加：以已核验存活目标为种子沿 ppid 找新后代；不因快照缺失/身份不符删除任何旧记录。
 * 直接修改 targets，并返回本轮新增列表。
 */
export function appendDescendants(targets: Target[], rows: PsRow[], selfPid: number): Target[] {
  const added: Target[] = [];
  const seen = new Set<number>();
  const queue: PsRow[] = [];
  const byPid = new Map<number, PsRow>();
  const children = new Map<number, PsRow[]>();
  for (const row of rows) {
    if (!byPid.has(row.pid)) byPid.set(row.pid, row);
    const list = children.get(row.ppid) ?? [];
    list.push(row);
    children.set(row.ppid, list);
  }
  const enqueue = (row: PsRow | undefined) => {
    if (!row || !safeTargetPid(row.pid, selfPid) || seen.has(row.pid)) return;
    seen.add(row.pid);
    queue.push(row);
  };
  for (const target of verifiedLive(targets, rows)) enqueue(byPid.get(target.pid));
  for (let i = 0; i < queue.length; i += 1) {
    for (const child of children.get(queue[i]!.pid) ?? []) {
      if (!safeTargetPid(child.pid, selfPid) || seen.has(child.pid)) continue;
      seen.add(child.pid);
      queue.push(child);
      const candidate: Target = { pid: child.pid, pgid: child.pgid, start: child.start };
      if (pushUniqueTarget(targets, candidate)) added.push(candidate);
    }
  }
  return added;
}

/**
 * 个体：只输出已核验存活目标。进程组：只输出“当前快照中至少有一名已核验存活成员属于它”的组，
 * 绝不向无已核验成员的旧组号发信号；排除 pid/pgid<=1 与调用者自身 PID/PGID。
 */
export function signalPlan(
  targets: readonly Target[],
  rows: readonly PsRow[],
  selfPid: number,
  selfPgid: number,
): { pids: number[]; pgids: number[] } {
  const byPid = new Map<number, PsRow>();
  for (const row of rows) if (!byPid.has(row.pid)) byPid.set(row.pid, row);
  const pids: number[] = [];
  const pgids: number[] = [];
  for (const target of verifiedLive(targets, rows)) {
    if (safeTargetPid(target.pid, selfPid) && !pids.includes(target.pid)) pids.push(target.pid);
    const row = byPid.get(target.pid);
    const pgid = row?.pgid ?? 0;
    if (Number.isInteger(pgid) && pgid > 1 && pgid !== selfPgid && !pgids.includes(pgid)) pgids.push(pgid);
  }
  return { pids, pgids };
}

/** POSIX 父进程死亡监督：初始 ppid 必须是真实父进程(>1)，之后重挂到 init/subreaper 即证明原父已退出。 */
export function parentDeathDetected(initialPpid: number, currentPpid: number, platform: NodeJS.Platform): boolean {
  return platform !== "win32" && initialPpid > 1 && currentPpid !== initialPpid;
}

function nextPoll(now: number, deadline: number, pollMs: number): number {
  return Math.max(1, Math.min(pollMs, deadline - now));
}

/**
 * 纯 POSIX 终止状态机。每次调用由外部提供刚读取的进程表 `rows`（null=本次不可信/不可用）与时间 now；
 * 引擎只返回本轮信号与下一次观察间隔，从不自行 spawn、sleep、写文件或读取环境。
 */
export class TreeTermination {
  private readonly rootPid: number;
  private readonly selfPid: number;
  private readonly fixedSelfPgid: number | undefined;
  private readonly unsafeRoot: boolean;
  private readonly policy: TerminationPolicy;
  private readonly targets: Target[] = [];
  private _phase: Phase = "running";
  private _outcome: Outcome | undefined;
  private reason: StopReason | undefined;
  private degraded = false;
  private escalated = false;
  private graceDeadline = 0;
  private confirmDeadline = 0;
  private knownSelfPgid: number | undefined;

  constructor(rootPid: number, opts: EngineOptions = {}) {
    this.rootPid = rootPid;
    this.selfPid = opts.selfPid ?? process.pid;
    this.fixedSelfPgid = opts.selfPgid;
    this.unsafeRoot = !safeRootPid(rootPid, this.selfPid, this.fixedSelfPgid);
    this.policy = { ...DEFAULT_POLICY, ...opts.policy };
    if (!this.unsafeRoot) for (const target of opts.initial ?? []) pushUniqueTarget(this.targets, { ...target });
  }

  get phase(): Phase { return this._phase; }
  get outcome(): Outcome | undefined { return this._outcome; }
  get captured(): readonly Target[] { return this.targets; }
  get firstReason(): StopReason | undefined { return this.reason; }

  private normalize(rows: PsRow[] | null): { rows: PsRow[]; selfPgid: number } | null {
    if (rows === null) return null;
    let selfPgid = this.fixedSelfPgid ?? this.knownSelfPgid;
    if (selfPgid === undefined) {
      const selfRow = rows.find((row) => row.pid === this.selfPid);
      if (!selfRow) return null;
      selfPgid = selfRow.pgid;
      this.knownSelfPgid = selfPgid;
    }
    return { rows, selfPgid };
  }

  private add(targets: readonly Target[]): Target[] {
    const added: Target[] = [];
    for (const target of targets) if (pushUniqueTarget(this.targets, target)) added.push(target);
    return added;
  }

  private plan(rows: PsRow[], selfPgid: number, signal: Signal): SignalCommand[] {
    const plan = signalPlan(this.targets, rows, this.selfPid, selfPgid);
    return [
      ...plan.pgids.map((value): SignalCommand => ({ kind: "group", value, signal })),
      ...plan.pids.map((value): SignalCommand => ({ kind: "pid", value, signal })),
    ];
  }

  private finish(outcome: Outcome): AdvanceResult {
    this._outcome = outcome;
    this._phase = outcome.ok ? "stopped" : "unconfirmed";
    return { signals: [], added: [], done: true, outcome };
  }

  /** 首次停止请求：首因胜出；起闭包、发首轮 SIGTERM 或声明显式失败。重复请求幂等。 */
  requestStop(reason: StopReason, now: number, rows: PsRow[] | null): AdvanceResult {
    if (this._outcome) return { signals: [], added: [], done: true, outcome: this._outcome };
    if (this._phase !== "running") return { signals: [], added: [], nextPollMs: this.policy.pollMs, done: false };
    this.reason = reason;
    // No signal may be constructed for an unsafe root, even when the process table is unavailable.
    if (this.unsafeRoot) return this.finish({ ok: false, reason: "capture_missing" });
    const view = this.normalize(rows);
    if (!view) {
      this.degraded = true;
      this._phase = "graceful";
      this.graceDeadline = now + this.policy.graceMs;
      return {
        signals: [{ kind: "group", value: this.rootPid, signal: "SIGTERM" }],
        added: [],
        nextPollMs: nextPoll(now, this.graceDeadline, this.policy.pollMs),
        done: false,
      };
    }
    const added = this.add(captureClosure(view.rows, this.rootPid, this.selfPid));
    if (this.targets.length === 0) return this.finish({ ok: false, reason: "capture_missing" });
    this._phase = "graceful";
    this.graceDeadline = now + this.policy.graceMs;
    return {
      signals: this.plan(view.rows, view.selfPgid, "SIGTERM"),
      added,
      nextPollMs: nextPoll(now, this.graceDeadline, this.policy.pollMs),
      done: false,
    };
  }

  /** 外部提供新快照与时间后的纯推进；必须在每个 nextPollMs（或截止时刻）调用。 */
  tick(now: number, rows: PsRow[] | null): AdvanceResult {
    if (this._outcome) return { signals: [], added: [], done: true, outcome: this._outcome };
    if (this._phase === "running") throw new Error("TreeTermination.tick called before requestStop");
    const view = this.normalize(rows);
    if (this._phase === "graceful" && this.degraded) {
      if (now < this.graceDeadline) return { signals: [], added: [], nextPollMs: nextPoll(now, this.graceDeadline, this.policy.pollMs), done: false };
      // ps 不可用只能降级清根组，永远不能宣称整树已确认。
      const result = this.finish({ ok: false, reason: "ps_unavailable", live: 1 });
      return { signals: [{ kind: "group", value: this.rootPid, signal: "SIGKILL" }], added: result.added, done: true, outcome: result.outcome };
    }
    if (!view) {
      const deadline = this._phase === "graceful" ? this.graceDeadline : this.confirmDeadline;
      if (now < deadline) return { signals: [], added: [], nextPollMs: nextPoll(now, deadline, this.policy.pollMs), done: false };
      if (this._phase === "graceful") {
        const result = this.finish({ ok: false, reason: "ps_unavailable", live: 1 });
        return { signals: [{ kind: "group", value: this.rootPid, signal: "SIGKILL" }], added: result.added, done: true, outcome: result.outcome };
      }
      return this.finish({ ok: false, reason: "ps_unavailable" });
    }
    const added = appendDescendants(this.targets, view.rows, this.selfPid);
    const live = verifiedLive(this.targets, view.rows);
    if (live.length === 0) return { ...this.finish({ ok: true, captured: this.targets.length, escalated: this.escalated }), added };
    if (this._phase === "graceful") {
      if (now < this.graceDeadline) {
        return { signals: [], added, nextPollMs: nextPoll(now, this.graceDeadline, this.policy.pollMs), done: false };
      }
      this._phase = "forcing";
      this.escalated = true;
      this.confirmDeadline = now + this.policy.confirmMs;
      return { signals: this.plan(view.rows, view.selfPgid, "SIGKILL"), added, nextPollMs: nextPoll(now, this.confirmDeadline, this.policy.pollMs), done: false };
    }
    // forcing：对仍以同一身份存活者重发 SIGKILL 幂等；含新追加目标。
    const signals = this.plan(view.rows, view.selfPgid, "SIGKILL");
    if (now >= this.confirmDeadline) {
      const result = this.finish({ ok: false, reason: "targets_alive", live: live.length });
      return { signals, added, done: true, outcome: result.outcome };
    }
    return { signals, added, nextPollMs: nextPoll(now, this.confirmDeadline, this.policy.pollMs), done: false };
  }
}

/* ----------------------------- 同步驱动：仅主线程失联兜底 ----------------------------- */

let sleepScratch: Int32Array | undefined;
function sleepSync(ms: number): void {
  if (ms <= 0) return;
  sleepScratch ??= new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(sleepScratch, 0, 0, ms);
}

export function sendSignal(cmd: SignalCommand): void {
  // Defence in depth for the exported raw primitive: never deliver kill(-1/0/1) or a non-PID.
  if (!Number.isInteger(cmd.value) || cmd.value <= 1) return;
  try {
    process.kill(cmd.kind === "group" ? -cmd.value : cmd.value, cmd.signal);
  } catch { /* 目标已消失或无权：尽力投递，由下一轮观察裁决。 */ }
}

export function readPsSync(): PsRow[] | null {
  try {
    const result = childProcess().spawnSync("ps", [...PS_ARGS], {
      encoding: "utf8", timeout: PS_TIMEOUT_MS, windowsHide: true,
      env: { ...process.env, LC_ALL: "C" },
    });
    if (result.status !== 0 || typeof result.stdout !== "string") return null;
    const rows = parsePsTable(result.stdout);
    return rows !== null && rows.length > 0 ? rows : null;
  } catch { return null; }
}

export interface SyncTerminationOptions extends EngineOptions {
  platform?: NodeJS.Platform;
  reason?: StopReason;
  now?: () => number;
  readTable?: () => PsRow[] | null;
  send?: (cmd: SignalCommand) => void;
  sleep?: (ms: number) => void;
  onAppend?: (added: readonly Target[]) => void;
}

export interface AsyncTerminationOptions extends Omit<SyncTerminationOptions, "readTable" | "sleep"> {
  readTable?: () => Promise<PsRow[] | null>;
  sleep?: (ms: number) => Promise<void>;
}

function emit(result: AdvanceResult, send: (cmd: SignalCommand) => void, onAppend?: (added: readonly Target[]) => void): void {
  if (result.added.length > 0) onAppend?.(result.added);
  for (const cmd of result.signals) send(cmd);
}

/**
 * 同步阻塞驱动：仅供主线程失联兜底使用。根 worker 线程与插件路径一律禁止调用：
 * 同步等待会停掉 worker 心跳与 stdout/stderr 读取，可能让主线程误判失联。
 * 根 worker 线程必须使用 terminateAsync（非阻塞调度同一纯引擎，并用 onAppend 写 SAB 中继）。
 */
export function terminateSync(rootPid: number, opts: SyncTerminationOptions = {}): Outcome {
  const policy: TerminationPolicy = { ...DEFAULT_POLICY, ...opts.policy };
  const platform = opts.platform ?? process.platform;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? sleepSync;
  if (!safeRootPid(rootPid, opts.selfPid ?? process.pid, opts.selfPgid)) {
    return { ok: false, reason: platform === "win32" ? "taskkill_unverified" : "capture_missing" };
  }
  if (platform === "win32") return windowsStopSync(rootPid, policy, now, sleep);
  const read = opts.readTable ?? readPsSync;
  const send = opts.send ?? sendSignal;
  const engine = new TreeTermination(rootPid, { ...opts, policy });
  let rows = read();
  let step = engine.requestStop(opts.reason ?? "timeout", now(), rows);
  emit(step, send, opts.onAppend);
  while (!step.done) {
    sleep(step.nextPollMs ?? policy.pollMs);
    rows = read();
    step = engine.tick(now(), rows);
    emit(step, send, opts.onAppend);
  }
  return step.outcome!;
}

/* ----------------------------- 异步驱动：根 worker 线程 / 插件 runCli / childOutput ----------------------------- */

function readPsAsync(): Promise<PsRow[] | null> {
  return new Promise((resolve) => {
    let settled = false;
    let stdout = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (value: PsRow[] | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    let child: ReturnType<NodeChildProcess["spawn"]>;
    try {
      child = childProcess().spawn("ps", [...PS_ARGS], {
        env: { ...process.env, LC_ALL: "C" }, windowsHide: true, stdio: ["ignore", "pipe", "ignore"],
      });
    } catch { resolve(null); return; }
    timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch { /* ignore */ }
      finish(null);
    }, PS_TIMEOUT_MS);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => { stdout += chunk; });
    child.once("error", () => finish(null));
    child.once("close", (code) => {
      if (code !== 0) { finish(null); return; }
      const rows = parsePsTable(stdout);
      finish(rows !== null && rows.length > 0 ? rows : null);
    });
  });
}

/**
 * 异步非阻塞驱动：根 worker 线程与插件的唯一允许入口。循环严格串行——await 本次 ps/taskkill
 * 结束后才可能启动下一次；绝不在等待期间阻塞事件循环。根 worker 用非阻塞调度驱动本引擎，
 * 并通过 onAppend 把增量写入 SAB 中继；不得改用 terminateSync，也不得另写裁决。
 */
export async function terminateAsync(rootPid: number, opts: AsyncTerminationOptions = {}): Promise<Outcome> {
  const policy: TerminationPolicy = { ...DEFAULT_POLICY, ...opts.policy };
  const platform = opts.platform ?? process.platform;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => wait(ms));
  if (!safeRootPid(rootPid, opts.selfPid ?? process.pid, opts.selfPgid)) {
    return { ok: false, reason: platform === "win32" ? "taskkill_unverified" : "capture_missing" };
  }
  if (platform === "win32") return windowsStopAsync(rootPid, policy, now, sleep);
  const read = opts.readTable ?? readPsAsync;
  const send = opts.send ?? sendSignal;
  const engine = new TreeTermination(rootPid, { ...opts, policy });
  let rows = await read();
  let step = engine.requestStop(opts.reason ?? "timeout", now(), rows);
  emit(step, send, opts.onAppend);
  while (!step.done) {
    await sleep(step.nextPollMs ?? policy.pollMs);
    rows = await read();
    step = engine.tick(now(), rows);
    emit(step, send, opts.onAppend);
  }
  return step.outcome!;
}

/* ----------------------------- Windows：参数构造与判定各一份 ----------------------------- */

export interface WindowsToolResult {
  launchError: boolean;
  timedOut: boolean;
  exitCode: number | null;
}

export function windowsTaskkillArgs(pid: number): string[] {
  return ["/PID", String(pid), "/T", "/F"];
}

export function windowsTaskkillPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.SystemRoot ? nodePath().join(env.SystemRoot, "System32", "taskkill.exe") : "taskkill.exe";
}

/**
 * 现有 Windows 判定的唯一实现（同步/异步驱动共用）：
 * 启动失败或超时 → 未确认（即使根已消失）；否则根已消失即完成（退出码非零也算，子进程抢先退出常见）；
 * 根仍存活 → 未确认。Windows 不逐后代核对身份。
 */
export function decideWindowsOutcome(result: WindowsToolResult, rootGone: boolean): Outcome {
  if (result.launchError || result.timedOut || result.exitCode === null) return { ok: false, reason: "taskkill_unverified" };
  if (!rootGone) return { ok: false, reason: "taskkill_unverified" };
  return { ok: true, captured: 1, escalated: true };
}

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}

function windowsStopSync(pid: number, policy: TerminationPolicy, now: () => number, sleep: (ms: number) => void): Outcome {
  const result: WindowsToolResult = { launchError: false, timedOut: false, exitCode: null };
  try {
    const ret = childProcess().spawnSync(windowsTaskkillPath(), windowsTaskkillArgs(pid), {
      windowsHide: true, stdio: "ignore", timeout: WINDOWS_TASKKILL_TIMEOUT_MS,
    });
    result.timedOut = (ret.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
    result.launchError = Boolean(ret.error) && !result.timedOut;
    result.exitCode = typeof ret.status === "number" ? ret.status : null;
  } catch { result.launchError = true; }
  return finishWindows(pid, result, policy, now, sleep);
}

function finishWindows(pid: number, result: WindowsToolResult, policy: TerminationPolicy, now: () => number, sleep: (ms: number) => void): Outcome {
  let deadline = now() + WINDOWS_ROOT_EXIT_WAIT_MS;
  while (pidAlive(pid) && now() < deadline) sleep(Math.max(1, Math.min(40, deadline - now())));
  if (pidAlive(pid)) { try { process.kill(pid, "SIGKILL"); } catch { /* 仅尽力清根，不改变未确认判定 */ } }
  deadline = now() + policy.confirmMs;
  while (pidAlive(pid) && now() < deadline) sleep(Math.max(1, Math.min(40, deadline - now())));
  return decideWindowsOutcome(result, !pidAlive(pid));
}

async function windowsStopAsync(pid: number, policy: TerminationPolicy, now: () => number, sleep: (ms: number) => Promise<void>): Promise<Outcome> {
  const result = await new Promise<WindowsToolResult>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (value: WindowsToolResult) => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } };
    let child: ReturnType<NodeChildProcess["spawn"]>;
    try {
      child = childProcess().spawn(windowsTaskkillPath(), windowsTaskkillArgs(pid), { windowsHide: true, stdio: "ignore" });
    } catch { resolve({ launchError: true, timedOut: false, exitCode: null }); return; }
    timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      finish({ launchError: false, timedOut: true, exitCode: null });
    }, WINDOWS_TASKKILL_TIMEOUT_MS);
    child.once("error", () => finish({ launchError: true, timedOut: false, exitCode: null }));
    child.once("close", (code) => finish({ launchError: false, timedOut: false, exitCode: typeof code === "number" ? code : null }));
  });
  let deadline = now() + WINDOWS_ROOT_EXIT_WAIT_MS;
  while (pidAlive(pid) && now() < deadline) await sleep(Math.max(1, Math.min(40, deadline - now())));
  if (pidAlive(pid)) { try { process.kill(pid, "SIGKILL"); } catch { /* 仅尽力清根 */ } }
  deadline = now() + policy.confirmMs;
  while (pidAlive(pid) && now() < deadline) await sleep(Math.max(1, Math.min(40, deadline - now())));
  return decideWindowsOutcome(result, !pidAlive(pid));
}
