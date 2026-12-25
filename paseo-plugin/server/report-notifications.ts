import type { PluginServerContext } from "@getpaseo/plugin/server";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { compareReportIds, reportHostSchema, reportOutcomeSchema, type ReportMetadata, type ReportOutcome, type ReportState } from "../shared/reports.ts";
import type { EvolverSettingsValues } from "../shared/settings.ts";
import { cleanBridgeDetail } from "./core-lifecycle.ts";
import { newestReportFileId, newestReportId } from "./reports.ts";
import type { EvolverBridgeOptions } from "./types.ts";

export type ReportNotificationDeps = {
  policy: EvolverSettingsValues["reportNotify"];
  hostname?: string;
  list(): Promise<ReportMetadata[]>;
  readState(): ReportState | null;
  advance(patch: Partial<ReportState>, initialNotified: string | null): void;
  send: PluginServerContext["notifications"]["send"];
};

const summary: Record<ReportOutcome, string> = {
  published: "发布新版本", review_pending: "待审批", no_change: "无变化", failed: "失败", rolled_back: "回滚",
};

function notificationSummary(item: ReportMetadata): string {
  return [item.headline, item.autoHandling, item.needsAction].filter((part): part is string => !!part)
    // Dispatch 207-D (AE-01): notification bodies are user-visible display text; route every
    // report field through the same error/warning funnel before composing the pushed body.
    .map((part) => cleanBridgeDetail(part))
    .map((part) => /[。！？.!?]$/.test(part) ? part : part + "。").join("");
}

export async function pollReportNotifications(deps: ReportNotificationDeps, active: () => boolean = () => true): Promise<void | "rate_limited"> {
  if (!active()) return;
  const reports = await deps.list();
  if (!active()) return;
  const newest = newestReportId(reports);
  const state = deps.readState();
  if (!state) {
    deps.advance({}, newest);
    return;
  }
  const unread = reports.filter(({ id }) => state.lastNotifiedReportId === null || compareReportIds(id, state.lastNotifiedReportId) > 0);
  if (!unread.length) return;
  const selected = deps.policy === "off" ? [] : deps.policy === "all" ? unread : unread.filter((item) => item.important);
  if (selected.length) {
    const reportId = newestReportId(selected)!;
    const item = selected.find(({ id }) => id === reportId)!;
    const parts = reportOutcomeSchema.options.flatMap((outcome) => {
      const count = selected.filter((report) => report.outcome === outcome).length;
      return count ? [count + " 次" + summary[outcome]] : [];
    });
    const body = (selected.length === 1 ? notificationSummary(item)
      : ["过去 " + selected.length + " 次进化：" + parts.join("、") + "。",
        ...selected.sort((a, b) => compareReportIds(b.id, a.id)).map(notificationSummary)].join("\n")).slice(0, 300);
    // At most 128 UTF-16 units for the hostname plus a validated report ID fits well under the 1024-byte data limit.
    const host = reportHostSchema.safeParse((deps.hostname ?? os.hostname()).replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 128)).data ?? "未知主机";
    const result = await deps.send({ title: "【" + host + "】新的进化报告", body, key: reportId, data: { reportId, host } });
    if (!active()) return;
    // Paseo 0.21.0+ notification contract: handle every terminal status explicitly.
    if (result.status === "rate_limited") return "rate_limited";
    if (result.status === "suppressed") {
      // The user is already focused on the report's target: nothing was pushed and the
      // key stays free. The report is effectively seen — advance the cursor below so we
      // do not re-notify it later. Sanitized log (report id only, no body/path).
      console.info("[agent-evolver] 报告通知：用户正聚焦相关界面，推送已抑制（reportId=" + reportId + "）");
    } else if (result.status === "deduplicated") {
      // The same key was already sent within the dedup window; the user already has this
      // notification. Advance the cursor below rather than sending it again.
      console.info("[agent-evolver] 报告通知：相同报告近期已推送，去重跳过（reportId=" + reportId + "）");
    }
  }
  // Skip ineligible entries permanently, including entries received while notifications are off.
  deps.advance({ lastNotifiedReportId: newestReportId(unread) }, null);
}

type Stop = () => void;
type WatchContext = { directory: string; notifications?: ReportNotificationDeps; bridge?: EvolverBridgeOptions };
type WatchIo = {
  watch(dir: string, event: (filename: string | null) => void, failure: (error: Error) => void): Stop;
  after(callback: () => void, ms: number): Stop;
  error(message: string): void;
};
const platformIo: WatchIo = {
  watch(dir, event, failure) {
    const watcher = fs.watch(dir, { persistent: false }, (_kind, filename) => event(filename));
    watcher.on("error", failure);
    return () => watcher.close();
  },
  after(callback, ms) {
    const timer = setTimeout(callback, ms);
    timer.unref();
    return () => clearTimeout(timer);
  },
  error(message) { console.error("[agent-evolver] 报告通知：" + message); },
};
const rebuildDelays = [1_000, 2_000, 4_000, 8_000, 16_000];
const retryDelays = [5_000, 15_000, 45_000];
// PL-F5/F6: once a backoff budget is spent, degrade to periodic recovery polling
// instead of giving up permanently (chained io.after one-shot timers only).
const recoveryIntervalMs = 60_000;

/** Deterministic schema/parse failures cannot heal by retrying; transient read/bridge/fs failures can. */
function isDeterministicSchemaError(error: unknown): boolean {
  return error instanceof SyntaxError || (error instanceof Error && error.name === "ZodError");
}

function watchableParent(target: string): string {
  for (let dir = target; ; dir = path.dirname(dir)) {
    try {
      if (fs.lstatSync(dir).isDirectory()) return dir;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (dir === path.dirname(dir)) throw new Error("找不到可监听的报告目录");
  }
}

export function startReportWatching(read: (signal: AbortSignal) => Promise<WatchContext>, io: WatchIo = platformIo) {
  const abort = new AbortController();
  let watched: { dir: string; close: Stop } | undefined;
  let target: string | undefined;
  let debounce: Stop | undefined;
  let rebuild: Stop | undefined;
  let retry: Stop | undefined;
  let rebuildCount = 0;
  let retryCount = 0;
  let running = false;
  let pending = false;
  let refresh = false;
  // R1-2: the latest bridge opts from the read callback, so fs/watch errors are
  // redacted with the effective data home (env/default resolution before first read).
  let bridge: EvolverBridgeOptions | undefined;
  // fix 218-A / AE-Z2-02: dedupe keys are scoped by failure source. A watch rebuild failure
  // can only be forgiven by a genuinely healthy watcher (bind() === true), never by a clean
  // read scan, a clean "no report" poll, or a poll recovery of a different source.
  const logged: Record<"watch" | "scan" | "poll", Set<string>> = { watch: new Set(), scan: new Set(), poll: new Set() };
  const active = () => !abort.signal.aborted;

  function log(source: keyof typeof logged, error: unknown) {
    const message = cleanBridgeDetail(error instanceof Error ? error.message : String(error), bridge);
    if (!logged[source].has(message)) { logged[source].add(message); io.error(message); }
  }
  function closeWatch() {
    const old = watched;
    watched = undefined;
    old?.close();
  }
  function restart(error: unknown) {
    if (!active()) return;
    closeWatch();
    log("watch", error);
    if (rebuild) return;
    const delay = rebuildCount < rebuildDelays.length ? rebuildDelays[rebuildCount++]! : recoveryIntervalMs;
    rebuild = io.after(() => { rebuild = undefined; check(); }, delay);
  }
  function reschedule() {
    if (!active() || retry) return;
    // The cursor still does not advance on rate_limited; keep retrying periodically.
    const delay = retryCount < retryDelays.length ? retryDelays[retryCount++]! : recoveryIntervalMs;
    retry = io.after(() => { retry = undefined; check(); }, delay);
  }
  function clearRetry() {
    retry?.();
    retry = undefined;
    retryCount = 0;
  }
  /** Returns true ONLY when a healthy watcher for this directory is established/confirmed. */
  function bind(directory: string): boolean {
    const next = path.resolve(directory);
    if (target !== next) {
      closeWatch();
      rebuild?.(); rebuild = undefined;
      debounce?.(); debounce = undefined;
      rebuildCount = 0;
      clearRetry();
      target = next;
    }
    if (rebuild) return false;
    try {
      const dir = watchableParent(next);
      if (watched?.dir === dir) {
        logged.watch.clear();
        return true;
      }
      closeWatch();
      const current = { dir, close: (() => {}) as Stop };
      watched = current;
      current.close = io.watch(dir, (filename) => {
        if (!active() || watched !== current) return;
        if (dir !== next && filename !== null && filename !== path.relative(dir, next).split(path.sep)[0]) return;
        rebuildCount = 0;
        debounce?.();
        debounce = io.after(() => { debounce = undefined; check(); }, 2_000);
      }, (error) => { if (watched === current) restart(error); });
      // A successful rebuild restores the full backoff budget for future failures.
      rebuildCount = 0;
      // Z2-211-09: recovery also resets the watch-source dedupe keys, so a watch failure
      // that recurs after a healthy watch was rebuilt is reported again.
      logged.watch.clear();
      return true;
    } catch (error) { restart(error); return false; }
  }

  async function drain() {
    if (!active() || running) return;
    running = true;
    try {
      while (active() && (pending || refresh)) {
        const scan = pending;
        pending = refresh = false;
        try {
          const { directory, notifications, bridge: nextBridge } = await read(abort.signal);
          if (nextBridge) bridge = nextBridge;
          if (!active()) return;
          bind(directory);
          if (!scan || !notifications) { logged.scan.clear(); continue; }
          const newest = newestReportFileId(directory);
          const state = notifications.readState();
          logged.scan.clear();
          if (!newest || (state?.lastNotifiedReportId && compareReportIds(newest, state.lastNotifiedReportId) <= 0)) {
            if (!newest && !state) notifications.advance({}, null);
            clearRetry();
            // AE-R3 (dispatch 228-A): this is a clean scan recovery (nothing to notify / cursor
            // already caught up by another instance). Re-arm ONLY the poll-source dedupe keys so
            // a later report hitting the same transient poll fault is logged again; watch-source
            // keys stay untouched and the rate_limited branch above never reaches this clear.
            logged.poll.clear();
            continue;
          }
          try {
            if (await pollReportNotifications(notifications, active) === "rate_limited") reschedule();
            else { clearRetry(); logged.poll.clear(); }
          } catch (error) {
            if (!active()) return;
            log("poll", error);
            // Invalid metadata or an invalid schema is not a transient delivery failure.
            if (!isDeterministicSchemaError(error)) reschedule();
          }
        } catch (error) {
          if (active()) {
            log("scan", error);
            // R118 S7: settings/bridge/read failures (including plain Errors
            // without an fs errno) are transient. Retry with the bounded
            // 5s/15s/45s/60s budget; only deterministic schema/parse errors stop.
            if (!isDeterministicSchemaError(error)) reschedule();
          }
        }
      }
    } finally { running = false; }
  }
  function check() { if (active()) { pending = true; void drain(); } }
  check();
  return {
    check,
    rebind() { if (active()) { refresh = true; void drain(); } },
    dispose() {
      abort.abort();
      closeWatch();
      debounce?.();
      rebuild?.();
      retry?.();
    },
  };
}
