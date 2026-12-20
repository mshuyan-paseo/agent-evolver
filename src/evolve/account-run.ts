/**
 * fix-r6-20261211 P11 — account-selection orchestration for antigravity evolution.
 * Selects an account from the provider, runs agy in an isolated home, verifies the
 * isolation actually used the selected account, and handles failures per the P8
 * classifier: eligibility => permanent mark + switch; quota => switch (no mark);
 * auth => skip this run (no permanent mark) + switch; other categories => no
 * switch (existing retry/fallback). At most N accounts per evolution (default 3).
 * Provider unavailable => global-login degradation with an explicit reason.
 */
import { resolvePaths, type EvolverPaths } from "../paths.js";
import { assertRuleDecisionEligible, invokeRunner, type RunnerExecutionOptions } from "./runner-invoke.js";
import { getRunnerFailureClassification } from "./runner-diagnostics.js";
import {
  AccountProviderConnection, DEGRADE_LABELS, loadAccountProvider,
  type DegradeReason, type ProviderAccount, type ProviderListResult,
} from "./account-provider.js";
import { selectCandidates, quotaNeedsRefresh } from "./account-select.js";
import {
  readAccountMarks, addEligibilityMark, acquireLease, releaseLease, pruneLeases, isLeaseActive,
} from "./account-marks.js";
import { createIsolatedHome, verifyIsolation, cleanupStaleHomes, type IsolatedHome } from "./account-isolation.js";
import type { RunnerSpec, AccountRunTrace, AccountSwitch } from "../types.js";
import { quotaSourceLabel } from "./plain-labels.js";

// §13: the trace types live in the neutral types module (acyclic graph); re-exported here so
// existing callers (runners/report-content) keep importing them from account-run.
export type { AccountRunTrace, AccountSwitch } from "../types.js";
export interface AccountRunResult { output: string; trace: AccountRunTrace; }

/**
 * Partial selection trace attached to a FAILED antigravity run (WeakMap, same
 * pattern as runner-diagnostics). When every account fails and the existing
 * fallback chain takes over, the report still shows the switch history
 * (dispatch §2.3: "全部失败按既有 fallback 链并在报告写出换号轨迹").
 */
const failedAccountTraces = new WeakMap<object, AccountRunTrace>();
export function getFailedAccountTrace(error: unknown): AccountRunTrace | undefined {
  return error instanceof Error ? failedAccountTraces.get(error) : undefined;
}

/**
 * R1 S4/S7: associate an account trace with a failed attempt's error (e.g. a
 * provider-mode parse failure, or the merged primary+fallback trace when both
 * failed) so gating and failure reports keep the switch history.
 */
export function attachFailedAccountTrace(error: unknown, trace: AccountRunTrace): void {
  if (error instanceof Error) failedAccountTraces.set(error, trace);
}

/**
 * R1 S7: pure merge of two stage traces from ONE evolution (main proposal →
 * lint repair → reviewer gate → reviewer repair). Switches accumulate in order;
 * the final usedEmail/source/degradeReason/quotaSource come from the latest
 * SUCCESSFUL stage (a provider trace with usedEmail, or a degraded global-login
 * trace). A failed stage contributes its switches without overwriting the last
 * successful attribution. Never contains tokens.
 */
export function mergeAccountTraces(
  base: AccountRunTrace | undefined, next: AccountRunTrace | undefined,
): AccountRunTrace | undefined {
  if (!base) return next ? { ...next, switches: [...next.switches] } : undefined;
  if (!next) return { ...base, switches: [...base.switches] };
  const nextSucceeded = next.source === "global-login" || next.usedEmail !== undefined;
  const winner = nextSucceeded ? next : base;
  return {
    source: winner.source,
    ...(winner.degradeReason !== undefined ? { degradeReason: winner.degradeReason } : {}),
    ...(winner.usedEmail !== undefined ? { usedEmail: winner.usedEmail } : {}),
    switches: [...base.switches, ...next.switches],
    quotaSource: winner.quotaSource,
  };
}

/** Shared Chinese wording for account-switch reasons (report + retro/journal use one source). */
export const ACCOUNT_SWITCH_LABELS: Record<string, string> = {
  eligibility: "资格失败，已永久标记",
  quota: "额度不足，换号",
  auth: "凭据失效，请在账号插件重新登录",
  "not-found": "本次不可用，跳过",
};
/**
 * Shared retro/journal "账号使用" markdown lines — global retros (artifacts) and
 * project retros render from this ONE source so the wording cannot drift.
 * The trace carries no tokens; nothing here can leak credential material.
 */
export function renderAccountTraceLines(trace: AccountRunTrace): string[] {
  const lines = ["", "## 账号使用"];
  if (trace.source === "provider") {
    // R32: plain Chinese wording, shared with the evolution report via plain-labels.
    lines.push("- 来源：账号插件接口。" + (trace.usedEmail ? "所用账号：" + trace.usedEmail + "。" : "未选出可用账号。"));
    lines.push("- 额度数据：" + (trace.quotaSource === "cached"
      ? quotaSourceLabel("cached") + "（刷新超时，已注明）。"
      : quotaSourceLabel(trace.quotaSource) + "。"));
  } else {
    lines.push("- 来源：全局登录（降级）。原因：" + (trace.degradeReason ? DEGRADE_LABELS[trace.degradeReason] : "未知") + "。");
  }
  if (trace.switches.length) {
    lines.push("- 换号轨迹：" + trace.switches
      .map((s) => s.email + "（" + (ACCOUNT_SWITCH_LABELS[s.reason] ?? s.reason) + "）")
      .join(" → ") + "。");
  }
  return lines;
}

export interface AccountRunOptions extends RunnerExecutionOptions {
  maxAccountSwitches?: number;
  runId?: string;
  now?: number;
  /** Rework defect 2: dedicated provider connect/request timeout (default 5s). */
  providerTimeoutMs?: number;
  /** Rework defect 2: dedicated refreshQuota budget override (default max(timeout, 25s)). */
  refreshTimeoutMs?: number;
}

function mergeQuota(list: ProviderListResult, refreshed: ProviderListResult): ProviderListResult {
  const byId = new Map(refreshed.accounts.map((a) => [a.id, a]));
  return {
    currentAccountId: refreshed.currentAccountId ?? list.currentAccountId,
    accounts: list.accounts.map((a) => byId.get(a.id) ?? a),
  };
}

export async function runWithAccountSelection(
  spec: RunnerSpec, prompt: string, opts: AccountRunOptions = {},
): Promise<AccountRunResult> {
  const paths: EvolverPaths = opts.paths ?? resolvePaths();
  const now = opts.now ?? Date.now();
  if (spec.adapter !== "antigravity-cli") {
    const output = await invokeRunner(spec, prompt, opts);
    return { output, trace: { source: "global-login", quotaSource: "none", switches: [] } };
  }

  // Rework defect 1: rule-decision admission is checked BEFORE any provider
  // connection, lease write or credential issuance (single authority shared
  // with invokeRunner). An ineligible configuration fails fast.
  if (opts.ruleDecision) assertRuleDecisionEligible(spec, paths);

  pruneLeases(paths, now);
  cleanupStaleHomes(paths, now);
  // Rework defect 2: never reuse quotaRetryDelayMs as a provider timeout.
  // Rework defect 3: discovery follows paths.paseoDir (sandbox-aware); an
  // explicit opts.env (its PASEO_HOME) overrides, never the bare host home.
  const loaded = await loadAccountProvider({
    ...(opts.env ? { env: opts.env } : {}),
    paseoDir: paths.paseoDir,
    timeoutMs: opts.providerTimeoutMs,
    refreshTimeoutMs: opts.refreshTimeoutMs,
  });
  if (loaded.mode === "global-login") {
    const output = await invokeRunner(spec, prompt, opts);
    return { output, trace: { source: "global-login", degradeReason: loaded.reason, quotaSource: "none", switches: [] } };
  }

  let conn = loaded.connection;
  try {
    let list = await conn.listAccounts();
    let quotaSource: AccountRunTrace["quotaSource"] = "live";
    const staleIds = list.accounts.filter((a) => quotaNeedsRefresh(a, now)).map((a) => a.id);
    if (staleIds.length > 0) {
      try {
        const refreshed = await conn.refreshQuota(staleIds);
        list = mergeQuota(list, refreshed);
        if (refreshed.accounts.some((a) => a.quota?.stale)) quotaSource = "cached";
      } catch {
        quotaSource = "cached";
        // Rework defect 2: a timed-out request closed the desynced connection.
        // Reconnect BEFORE issuing credentials so a late refreshQuota reply can
        // never be misdelivered to issueAgyCredential's waiter.
        if (conn.isClosed) {
          try {
            conn = await AccountProviderConnection.connect(loaded.discovery, {
              timeoutMs: opts.providerTimeoutMs, refreshTimeoutMs: opts.refreshTimeoutMs,
            });
          } catch {
            // No candidate has been attempted yet: degrade explicitly.
            const output = await invokeRunner(spec, prompt, opts);
            return { output, trace: { source: "global-login", degradeReason: "connect-failed", quotaSource: "none", switches: [] } };
          }
        }
      }
    }
    const marks = readAccountMarks(paths);
    const markedIds = new Set(marks.marks.map((m) => m.accountId));
    const leasedIds = new Set(marks.leases.filter((l) => isLeaseActive(l, now)).map((l) => l.accountId));
    const candidates = selectCandidates(list.accounts, { markedIds, leasedIds });
    // §13: within one evolution run, prefer the account that already succeeded (e.g. the main
    // proposal's account for later lint/reviewer repairs). Only reorder among still-runnable
    // candidates — a since-marked/leased/disabled account is absent and never preferred.
    const preferredId = opts.accountSession?.lastSuccessful?.id;
    if (preferredId) {
      const idx = candidates.findIndex((a) => a.id === preferredId);
      if (idx > 0) {
        const [preferred] = candidates.splice(idx, 1);
        candidates.unshift(preferred!);
      }
    }
    const maxAccounts = Math.max(1, opts.maxAccountSwitches ?? 3);
    const switches: AccountSwitch[] = [];
    let lastError: unknown;
    const failWithTrace: (error: unknown) => never = (error) => {
      if (error instanceof Error) failedAccountTraces.set(error, { source: "provider", switches: [...switches], quotaSource });
      throw error;
    };

    // Rework small fix 1: budget counts ACTUAL isolated attempts. A candidate
    // skipped for a concurrent lease or a NOT_FOUND credential does not consume
    // a slot; the finite candidate list guarantees termination.
    let attempts = 0;
    for (const account of candidates) {
      if (attempts >= maxAccounts) break;
      if (!acquireLease(paths, account.id, process.pid, now)) continue;
      let credential;
      try {
        credential = await conn.issueAgyCredential(account.id);
      } catch (error) {
        releaseLease(paths, account.id);
        // F3-p11 §3.1(3): NOT_FOUND => unavailable this run, skip, no permanent mark.
        if ((error as { code?: string }).code === "NOT_FOUND") {
          switches.push({ email: account.email, reason: "not-found" });
          continue;
        }
        failWithTrace(error);
      }
      attempts += 1;
      // R1 S3: createIsolatedHome lives INSIDE the try so a creation failure still
      // releases the lease; the nested finally guarantees cleanup even when
      // releaseLease throws (no live token residue in runner-work).
      let isolated: IsolatedHome | null = null;
      try {
        isolated = createIsolatedHome(paths, credential, opts.env ?? process.env);
        const output = await invokeRunner(spec, prompt, { ...opts, isolatedHome: isolated, isolatedAccount: account.email });
        const verification = verifyIsolation(isolated.home, account.email);
        if (!verification.ok) {
          throw new Error("隔离校验失败：隔离运行实际账号 " + (verification.actual ?? "无法确认")
            + " 与所选账号 " + account.email + " 不一致，本次运行判为失败");
        }
        if (opts.accountSession) opts.accountSession.lastSuccessful = { id: account.id, email: account.email };
        return { output, trace: { source: "provider", usedEmail: account.email, switches, quotaSource } };
      } catch (error) {
        // R1 S1: the FAILURE branch must verify isolation BEFORE classification,
        // marking or switching. Proof that another account actually ran => always
        // an isolation failure; eligibility/quota without proof of the selected
        // account (no cli.log) => never mark, never switch. auth / non-switch
        // categories keep their behavior when nothing can be confirmed.
        const verification = isolated ? verifyIsolation(isolated.home, account.email) : null;
        const category = getRunnerFailureClassification(error)?.category;
        if (verification && !verification.ok &&
            (verification.actual !== null || category === "eligibility" || category === "quota")) {
          failWithTrace(new Error("隔离校验失败：隔离运行实际账号 " + (verification.actual ?? "无法确认")
            + " 与所选账号 " + account.email + " 不一致或无法证实，本次运行判为失败"));
        }
        if (category === "eligibility") {
          addEligibilityMark(paths, {
            accountId: account.id, email: account.email, reason: "eligibility",
            detail: (getRunnerFailureClassification(error)?.stderrTail ?? "").slice(0, 200),
            markedAt: new Date(now).toISOString(), runId: opts.runId ?? "",
          });
          switches.push({ email: account.email, reason: "eligibility" });
          lastError = error; continue;
        }
        if (category === "quota") { switches.push({ email: account.email, reason: "quota" }); lastError = error; continue; }
        if (category === "auth") { switches.push({ email: account.email, reason: "auth" }); lastError = error; continue; }
        // other categories (network/timeout/unknown) or isolation failure: no switch.
        failWithTrace(error);
      } finally {
        try { releaseLease(paths, account.id); } finally { isolated?.cleanup(); }
      }
    }
    failWithTrace(lastError ?? new Error("没有可用的 agy 账号（全部被排除、标记或租用）"));
  } finally {
    conn.close();
  }
}
