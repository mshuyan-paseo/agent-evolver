import type { EvolveResult, ScopedEvolveResult, ScopedEvolveUnit } from "./evolver.js";
import type { ProjectEvolveResult } from "./project-evolver.js";
import type { ReportContent, ReportMetadata, ReportOutcome } from "./reports.js";
import { isQuotaRunnerError, getRunnerFailureClassification, RUNNER_FAILURE_GUIDANCE, type RunnerFailureCategory } from "./runner-diagnostics.js";
import { fallbackAttemptedOnFailure } from "./runners.js";
import { DEGRADE_LABELS } from "./account-provider.js";
// P11: one shared wording source for report + retro/journal (account-run).
import { ACCOUNT_SWITCH_LABELS, getFailedAccountTrace } from "./account-run.js";
// R32: single authoritative plain-Chinese labels for user-facing enums.
import { plainMistakeClassLabel, quotaSourceLabel, QUOTA_EXHAUSTED_LABEL, REPORT_DETAILS_SUMMARY } from "./plain-labels.js";

type Result = EvolveResult | ProjectEvolveResult;
type Mode = ReportMetadata["mode"];
export interface ReportRun {
  mode: Mode;
  scope: ReportMetadata["scope"];
  trigger: ReportMetadata["trigger"];
  createdAt: Date;
  timezone: string;
  version: string | null;
  global?: EvolveResult;
  projects: Array<{ projectName: string; result: ProjectEvolveResult }>;
  units?: ScopedEvolveUnit[];
  scopedStatus?: ScopedEvolveResult["status"];
  push?: EvolveResult["push"];
  failure?: { reason: string; autoHandling: string; optionalHint?: string; technicalDetail?: string; needsAction?: string };
}

const labels: Record<ReportOutcome, { icon: string; title: string }> = {
  published: { icon: "✅", title: "已发布新版本" },
  review_pending: { icon: "📝", title: "有新版本待审批" },
  no_change: { icon: "⏸", title: "本次未修改规则" },
  failed: { icon: "❌", title: "进化失败" },
  rolled_back: { icon: "↩️", title: "已回滚规则" },
};

const triggerLabel: Record<ReportMetadata["trigger"], string> = {
  cli: "命令行", scheduler: "定时任务", paseo: "Paseo", hook: "会话钩子",
};
const risk = { low: "低", medium: "中", high: "高" };
const rejectionHandling = "本次改动未发布，现有规则照常生效；下次进化会重新分析。";
const unavailableHandling = "现有规则与配置未改动；下次运行会自动重试。";
const runnerHandling = "现有规则照常生效；下次定时进化会自动重试。";
const manualIntervention = /重试$|修正后|请.*重试|在 Paseo 重试|手动重试|人工介入|manual intervention required/i;
const unitFailures: Record<Extract<ScopedEvolveUnit, { status: "failed" }>["failure"], string> = {
  project_unavailable: "项目目录不可用",
  project_base_changed: "项目规则在运行期间发生变化",
  invalid_runner_output: "执行器未返回有效进化结果",
  lint_rejected: "规则检查未通过",
  reviewer_rejected: "独立复核未通过",
  publication_failed: "本机规则应用未完成",
};

function line(value: string, limit = 160): string {
  return value.replace(/[\x00-\x1f\x7f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, " ").replace(/\s+/g, " ").trim().slice(0, limit);
}

function text(value: string, limit?: number): string {
  return line(value, limit).replace(/[\\<>&*_[\]`~|!]/g, "\\$&");
}

function resultOutcome(result: Result): ReportOutcome {
  switch (result.action) {
    case "reviewer_rejected": case "lint_rejected": return "failed";
    case "published": case "review_pending": case "rolled_back": return result.action;
    default: return "no_change";
  }
}

function failureFromResult(result: Result): NonNullable<ReportRun["failure"]> {
  return result.action === "lint_rejected"
    ? { reason: "规则检查未通过", autoHandling: rejectionHandling }
    : { reason: "独立复核未通过", autoHandling: rejectionHandling };
}

// Fixed-format diagnostics produced by our own code (describeRunnerFailure).
// The adapter whitelist and reason grammar keep arbitrary text out of reports.
const RUNNER_FAILURE_DETAIL =
  /^(claude-cli|antigravity-cli|opencode-cli|dsh-cli|codex-cli|openai-compatible|mock) failed(?: \((exit -?\d{1,10}|E[A-Z0-9]{1,12}|SIG[A-Z0-9]{1,12})\))?$/;
const ERRNO_CODE_DETAIL = /^E[A-Z0-9]{2,12}$/;
// Single-word fs syscalls only: child_process syscalls embed the command name
// ("spawn agy") and must never be echoed.
const SAFE_SYSCALL_DETAIL = /^[a-z][a-z0-9_]{0,23}$/i;

/** Per-node extraction: only structured fields and our own fixed formats. */
function safeDetailFrom(node: unknown): string | undefined {
  if (node instanceof Error) {
    const runner = RUNNER_FAILURE_DETAIL.exec(node.message);
    if (runner) return runner[0];
  }
  const code = (node as NodeJS.ErrnoException | null)?.code;
  if (typeof code === "string" && ERRNO_CODE_DETAIL.test(code)) {
    const syscall = (node as NodeJS.ErrnoException).syscall;
    return typeof syscall === "string" && SAFE_SYSCALL_DETAIL.test(syscall)
      ? syscall + " (" + code + ")"
      : "系统错误 (" + code + ")";
  }
  const message = node instanceof Error ? node.message : "";
  const http = /^Runner HTTP (\d{3})\b/.exec(message);
  if (http) return "HTTP " + http[1];
  if (isQuotaRunnerError(node)) return QUOTA_EXHAUSTED_LABEL;
  return undefined;
}

// Wrapped errors (writeFileAtomic/copyDirAtomic AggregateError, Error.cause
// chains) must not lose the structured summary. Traversal is bounded in depth
// and total nodes, and cycle-safe; every node reuses the same whitelist
// extractor, so raw messages are never copied at any level.
const DETAIL_MAX_DEPTH = 3; // inspected levels: root + two wrapper levels
const DETAIL_MAX_NODES = 16; // total inspected errors, bounds AggregateError fan-out

/**
 * Redacted error summary for the technical-details block. Only structured
 * error fields and our own fixed diagnostic formats are surfaced; raw messages
 * can carry paths, argv, prompts, model output, emails or keys and are never
 * copied. Returns undefined when nothing provably safe can be extracted.
 */
function failureTechnicalDetail(error: unknown): string | undefined {
  const seen = new Set<object>();
  let visited = 0;
  const visit = (node: unknown, depth: number): string | undefined => {
    if (node === null || typeof node !== "object" || depth >= DETAIL_MAX_DEPTH ||
        visited >= DETAIL_MAX_NODES || seen.has(node)) return undefined;
    seen.add(node);
    visited++;
    const direct = safeDetailFrom(node);
    if (direct !== undefined) return direct;
    const fromCause = visit((node as { cause?: unknown }).cause, depth + 1);
    if (fromCause !== undefined) return fromCause;
    const errors = (node as { errors?: unknown }).errors;
    if (Array.isArray(errors)) {
      for (const inner of errors) {
        const found = visit(inner, depth + 1);
        if (found !== undefined) return found;
      }
    }
    return undefined;
  };
  return visit(error, 0);
}

const CATEGORY_REASON: Record<RunnerFailureCategory, string> = {
  command_not_found: "找不到执行器命令",
  permission: "执行器权限不足",
  eligibility: "agy 打印模式资格检查未通过",
  auth: "执行器需要登录",
  quota: "执行器额度用尽或限流",
  network: "执行器网络瞬时错误",
  timeout: "执行器超时",
  unknown: "执行器未能完成进化",
};

/** Find the centralized classification, traversing wrapper cause/errors chains. */
function findRunnerClassification(error: unknown): ReturnType<typeof getRunnerFailureClassification> {
  const seen = new Set<object>();
  const visit = (node: unknown, depth: number): ReturnType<typeof getRunnerFailureClassification> => {
    if (node === null || typeof node !== "object" || depth >= 4 || seen.has(node)) return undefined;
    seen.add(node);
    const direct = getRunnerFailureClassification(node);
    if (direct) return direct;
    const fromCause = visit((node as { cause?: unknown }).cause, depth + 1);
    if (fromCause) return fromCause;
    const errors = (node as { errors?: unknown }).errors;
    if (Array.isArray(errors)) for (const inner of errors) { const found = visit(inner, depth + 1); if (found) return found; }
    return undefined;
  };
  return visit(error, 0);
}

export function describeEvolutionFailure(error: unknown): NonNullable<ReportRun["failure"]> {
  const message = error instanceof Error ? error.message : String(error);
  const attempted = fallbackAttemptedOnFailure(error);
  const technicalDetail = failureTechnicalDetail(error);
  // P11 (dispatch §2.3): a failed run still reports its agy switch history.
  const failedTrace = getFailedAccountTrace(error);
  const switchNote = failedTrace?.switches.length
    ? "本次 agy 换号轨迹：" + failedTrace.switches
      .map((s) => text(s.email) + "（" + (ACCOUNT_SWITCH_LABELS[s.reason] ?? text(s.reason)) + "）").join(" → ") + "。"
    : undefined;
  const withDetail = (failure: { reason: string; autoHandling: string; optionalHint?: string; needsAction?: string }) => {
    const optionalHint = [failure.optionalHint, switchNote].filter(Boolean).join(" ") || undefined;
    return { ...failure, ...(technicalDetail ? { technicalDetail } : {}), ...(optionalHint ? { optionalHint } : {}) };
  };
  // P8 items 1-2: centralized classification drives reason, handling and the
  // concrete user action. Non-transient failures never promise auto-retry.
  const classification = findRunnerClassification(error);
  if (classification) {
    const guidance = RUNNER_FAILURE_GUIDANCE[classification.category];
    const account = classification.account ?? "当前账号";
    const needsAction = guidance.userAction.replaceAll("{account}", account);
    const fallbackNote = attempted === true ? "本次已尝试备用执行器。" : attempted === false ? "本次未配置备用执行器。" : "";
    const autoHandling = (guidance.transient ? "现有规则照常生效；下次运行会自动重试。" : "现有规则照常生效。") + fallbackNote;
    return withDetail({ reason: CATEGORY_REASON[classification.category], autoHandling, needsAction });
  }
  // Do not copy raw process arguments, paths, or model output into a user-facing report.
  if (/automatic rollback failed/i.test(message)) return withDetail({
    reason: "发布后的自动恢复未完成", autoHandling: "本机规则与部署状态尚未确认；下次同步会重新检查。",
  });
  if (/Failed to load agent-evolver config/i.test(message)) return withDetail({
    reason: "无法读取核心配置", autoHandling: unavailableHandling,
  });
  if (/Unsupported runner adapter|Invalid runner|Unknown runner/i.test(message)) return withDetail({
    reason: "执行器配置无效",
    autoHandling: runnerHandling + (attempted === true ? "本次已尝试备用执行器。" : "本次未尝试备用执行器。"),
  });
  if (/Methodology pack repo not found|Project directory does not exist|Project is not registered|Project evolution is disabled/i.test(message)) return withDetail({
    reason: "规则包或项目不可用", autoHandling: unavailableHandling,
  });
  if (/^Invalid (?:--|evolution (?:scope|date)|project evolution date)|^Missing value|^--[\w-]+ requires a value/i.test(message)) return withDetail({
    reason: "运行参数无效", autoHandling: "本次未运行，现有规则不受影响。",
  });
  if (attempted !== undefined || /runner|spawn|timed out|login|auth/i.test(message)) return withDetail({
    reason: "执行器未能完成进化",
    autoHandling: runnerHandling + (attempted === true ? "本次已尝试备用执行器。" : attempted === false ? "本次未配置备用执行器。" : ""),
    ...(/expired login|login expired|re-?authenticate|sign in again|重新登录|登录.{0,6}(?:失效|过期)/i.test(message)
      ? { optionalHint: "如果执行器登录已失效，重新登录后，系统会在后续运行中自动使用恢复的会话。" } : {}),
  });
  return withDetail({ reason: "运行未能完成", autoHandling: "本次进化未完成；下次运行会自动重试。" });
}

function technical(result: Result): string[] {
  const items: string[] = [];
  if (result.runnerUsed) items.push("执行器：" + text(result.runnerUsed) + (result.usedFallback ? "（使用了备用执行器）" : "（未用备用执行器）"));
  if (result.reviewerOutcome) {
    items.push("独立复核：" + (result.reviewerOutcome.approved ? "通过" : "未通过"));
    for (const item of [...result.reviewerOutcome.blockingIssues, ...result.reviewerOutcome.warnings].slice(0, 5)) items.push(text(item));
  }
  if (result.lint) {
    items.push("规则检查：" + (result.lint.ok ? "通过" : "未通过"));
    for (const item of result.lint.issues.slice(0, 5)) items.push(text(item.code + " · " + item.message));
  }
  const check = result.proposal?.selfCritiquePass;
  if (check) items.push(check.missing ? "模型未提供自检结果" : "自检：过拟合风险" + risk[check.overfittingRisk] +
    "，副作用风险" + risk[check.sideEffectRisk] + "，泄露检查" + (check.leakageCheckPassed ? "通过" : "未通过"));
  if (result.failedSources?.length) items.push("有 " + result.failedSources.length + " 个来源未能读取，依据可能不完整");
  if ("warnings" in result) for (const warning of new Set(result.warnings ?? [])) items.push("运行提示：" + text(warning));
  // Runner and reviewer free text is diagnostic evidence, not a source of user instructions.
  return items.filter((item) => !manualIntervention.test(item));
}

function rollbackHandling(result: Result): string {
  if ("rolledBackFromVersion" in result && result.rolledBackFromVersion) return "已自动恢复上一稳定版本的项目规则。";
  const deployed = "rollbackRedeployed" in result ? result.rollbackRedeployed : undefined;
  return "已自动回滚到上一个稳定版本" + (deployed === true ? "并重新部署。"
    : deployed === false ? "，但部署尚未完成；下次同步会重新检查。" : "。");
}

export function renderEvolutionReport(run: ReportRun): ReportContent {
  const results = [...(run.global ? [run.global] : []), ...run.projects.map(({ result }) => result)];
  const outcomes = results.map(resultOutcome);
  const failed = results.find((result) => resultOutcome(result) === "failed");
  const failedUnit = run.units?.find((unit) => unit.status === "failed");
  const baseFailure = run.failure ?? (failed ? failureFromResult(failed) : failedUnit?.status === "failed"
    ? { reason: unitFailures[failedUnit.failure], autoHandling: "已记录各单元结果；独立单元继续执行。" }
    : run.scopedStatus && run.scopedStatus !== "ok"
      ? { reason: "发布未通过", autoHandling: "未确认远端发布成功。" } : undefined);
  const failure = baseFailure && run.mode === "weekly" && !baseFailure.optionalHint
    ? { ...baseFailure, optionalHint: "可展开下方技术细节排查原因；排查后可主动重新运行周度进化，或等待下次定时任务自动执行。" }
    : baseFailure;
  const outcome = failure ? "failed" : (["rolled_back", "review_pending", "published"] as const)
    .find((candidate) => outcomes.includes(candidate)) ?? "no_change";
  const pending = outcomes.filter((candidate) => candidate === "review_pending").length;
  const matching = results.filter((result) => resultOutcome(result) === outcome);
  const version = matching.length === 1 ? matching[0]?.newVersion ?? run.version
    : results.length <= 1 ? run.version : null;
  const headline = failure ? (run.scopedStatus === "partial_failure" ? "进化部分失败" : labels.failed.title) + "：" + line(failure.reason)
    : labels[outcome].title + ((outcome === "published" || outcome === "rolled_back") && version ? " " + line(version) : "");
  const needsAction = failure?.needsAction ?? (pending ? "有 " + pending + " 个版本等你审批。" : null);
  const push = run.global?.push ?? run.push;
  const pushFailed = push && !push.pushed && push.reason !== "no-remote" &&
    (push.warnings.length > 0 || push.status === "failed" || push.status === "diverged-unrelated");
  const handling: string[] = [];
  if (failure) handling.push(results.length && failure.autoHandling === unavailableHandling
    ? "无法处理的范围未改动；下次运行会自动重试。" : failure.autoHandling);
  handling.push(...results.filter((result) => result.action === "rolled_back").map(rollbackHandling));
  if (pushFailed) handling.push("本机已发布；下次检查会自动再推送。");
  if (!handling.length) handling.push(outcome === "published" ? "已发布新版本。"
    : outcome === "review_pending" ? "已保存待审批版本，现有规则照常生效。"
    : "现有规则照常生效。");
  const autoHandling = [...new Set(handling)].join("");
  const metadata: ReportContent["metadata"] = { createdAt: run.createdAt.toISOString(), mode: run.mode, scope: run.scope,
    trigger: run.trigger, outcome, headline, needsAction, autoHandling, version, important: outcome !== "no_change" };
  const time = new Intl.DateTimeFormat("zh-CN", { timeZone: run.timezone, dateStyle: "medium", timeStyle: "medium", hourCycle: "h23" });
  const lines = ["# " + labels[outcome].icon + " " + text(headline), "",
    (run.mode === "daily" ? "日常" : "周度") + "进化 · " + time.format(run.createdAt) + " · " + triggerLabel[run.trigger],
    "", "**需要你做什么**：" + (needsAction ? text(needsAction, 220) : "无"),
    "", "**系统会怎么处理**：" + text(autoHandling, 300)];
  if (failure?.optionalHint) lines.push("", "**可选**：" + text(failure.optionalHint));
  const section = (title: string, items: string[]) => {
    if (items.length) lines.push("", "## " + title, "", ...items.map((item) => "- " + item));
  };
  // R32: secondary evidence (previous-version coverage, account trace, push
  // details, diagnostics) folds into ONE details block instead of filling the
  // first screen. The metadata contract and redaction filters are unchanged.
  const detailSections: Array<{ title: string; items: string[] }> = [];
  const detailSection = (title: string, items: string[]) => {
    if (items.length) detailSections.push({ title, items });
  };
  const changes = results.flatMap((result) => {
    if ((result.action !== "published" && result.action !== "review_pending") || !result.proposal) return [];
    const highlights = result.proposal.reportHighlights?.filter((item) => item.trim());
    return (highlights?.length ? highlights : result.proposal.changelogBullets)
      .map((item) => text(item)).filter((item) => item && !manualIntervention.test(item));
  });
  section("这次改了什么", [...new Set(changes)].slice(0, 5));
  const named = [...(run.global ? [{ projectName: "全局", result: run.global }] : []), ...run.projects];
  const windowTime = new Intl.DateTimeFormat("zh-CN", { timeZone: run.timezone, dateStyle: "short", timeStyle: "short", hourCycle: "h23" });
  const formatWindowBound = (iso: string) => {
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? windowTime.format(new Date(ms)) : iso;
  };
  section("依据", named.map(({ projectName, result }) => {
    const counts = Object.entries(result.scorecard.positiveEfficacy.mistakeClassCounts)
      .filter(([, count]) => count > 0).sort((a, b) => b[1] - a[1]).slice(0, 3);
    const windowText = result.reviewWindow
      ? "，复盘时段 " + text(formatWindowBound(result.reviewWindow.from) + " 至 " + formatWindowBound(result.reviewWindow.to)) +
      (result.reviewWindow.truncated ? "（已按 30 天上限截断）" : "")
      : "";
    return (named.length > 1 || !run.global ? text(projectName) + "：" : "") +
      "扫描 " + result.scorecard.totalSessionsScanned + " 个会话" +
      (result.newIncidents === undefined ? "" : "，新增 " + result.newIncidents + " 个失误") +
      windowText +
      (counts.length ? "。观察期内常见类别：" + counts.map(([key, count]) => text(plainMistakeClassLabel(key), 80) + "（" + count + "）").join("、") : "。");
  }));
  detailSection("上一版效果", named.flatMap(({ projectName, result }) => {
    const { activeVersion, reach, totalIncidents, negativeSideEffects } = result.scorecard;
    if (!activeVersion || !reach.sessionsAttributedToLatest) return [];
    return [(named.length > 1 || !run.global ? text(projectName) + "：" : "") +
      "评分版本 " + text(activeVersion) + " 覆盖 " + reach.sessionsAttributedToLatest + " 个会话，更早版本覆盖 " +
      reach.sessionsAttributedToOlder + " 个。观察期共记录 " + totalIncidents + " 个失误、" +
      negativeSideEffects.userCorrectionCount + " 次用户纠正，未按版本计算失误率。"];
  }));
  // P11 (§13): account usage covers global AND project evolution results.
  const accountItems = named.flatMap(({ projectName, result }) => {
    const accountTrace = result.accountTrace;
    if (!accountTrace) return [];
    const prefix = named.length > 1 ? text(projectName) + "：" : "";
    const items: string[] = [];
    if (accountTrace.source === "provider") {
      items.push(prefix + "来源：账号插件接口。" +
        (accountTrace.usedEmail ? "所用账号：" + text(accountTrace.usedEmail) + "。" : "未选出可用账号。"));
      items.push("额度数据：" + (accountTrace.quotaSource === "cached"
        ? quotaSourceLabel("cached") + "（刷新超时，已注明）。"
        : quotaSourceLabel(accountTrace.quotaSource) + "。"));
    } else {
      items.push(prefix + "来源：全局登录（降级）。原因：" +
        text(accountTrace.degradeReason ? DEGRADE_LABELS[accountTrace.degradeReason] : "未知") + "。");
    }
    if (accountTrace.switches.length) {
      items.push("换号轨迹：" + accountTrace.switches
        .map((s) => text(s.email) + "（" + (ACCOUNT_SWITCH_LABELS[s.reason] ?? text(s.reason)) + "）")
        .join(" → ") + "。");
    }
    return items;
  });
  detailSection("账号使用", accountItems);
  if (push) {
    const merged = push.status === "merged" ? "已合并后推送" : "已推送";
    const mergedFiles = push.aiMergedFiles.length ? "。AI 合并：" + push.aiMergedFiles.map((file) => text(file)).join("、") : "";
    const status = push.pushed ? merged + mergedFiles
      : push.reason === "no-remote" ? "未推送，尚未配置远端规则仓库"
      : push.warnings.length || ["failed", "diverged-unrelated"].includes(push.status) ? "未确认推送成功" + (push.status === "merged" ? "，本地已完成合并" + mergedFiles : "")
      : push.status === "up-to-date" ? "本地与远端已一致，无需推送"
      : push.status === "fast-forward" ? "已拉取远端更新，无需推送" : "未开启或无需推送";
    detailSection("推送", [status + "。", ...push.warnings.filter((warning) => warning !== "Publication push skipped: no-remote" && !manualIntervention.test(warning))
      .map((warning) => text(warning, 240))]);
  } else if (run.global?.action === "published") {
    detailSection("推送", ["未开启。"]);
  }
  section("项目", run.projects.map(({ projectName, result }) => text(projectName) + "：" +
    (resultOutcome(result) === "failed" ? failureFromResult(result).reason : labels[resultOutcome(result)].title) +
    (result.newVersion ? " " + text(result.newVersion) : "")));
  section("未完成单元", (run.units ?? []).flatMap((unit) => unit.status === "failed" ?
    [(unit.unit === "project" ? text(unit.projectName) : "全局") + "：" + unitFailures[unit.failure]] : []));
  const details = named.flatMap(({ projectName, result }) => technical(result).map((item) =>
    (named.length > 1 ? text(projectName) + " · " : "") + item));
  if (failure?.technicalDetail && !manualIntervention.test(failure.technicalDetail)) {
    details.unshift("错误摘要：" + text(failure.technicalDetail));
  }
  detailSection("技术细节", details);
  if (detailSections.length) {
    lines.push("", "<details><summary>" + REPORT_DETAILS_SUMMARY + "</summary>");
    for (const { title, items } of detailSections) lines.push("", "## " + title, "", ...items.map((item) => "- " + item));
    lines.push("", "</details>");
  }
  return { metadata, markdown: lines.join("\n") + "\n" };
}
