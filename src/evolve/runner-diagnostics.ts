import { AsyncLocalStorage } from "node:async_hooks";
import { stripVTControlCharacters } from "node:util";
import type { RunnerAdapterName, RunnerFailure } from "../types.js";
import { decodeDiagnosticBytes } from "../utils/proc.js";

const failureSink = new AsyncLocalStorage<(failure: RunnerFailure) => void>();

export function withRunnerFailureSink<T>(record: (failure: RunnerFailure) => void, run: () => T): T {
  return failureSink.run(record, run);
}

export function describeRunnerFailure(failure: RunnerFailure): string {
  const reason = failure.exitCode !== null ? "exit " + failure.exitCode : failure.code ?? failure.signal;
  return failure.runner + " failed" + (reason ? " (" + reason + ")" : "");
}

function diagnosticStderr(stderr: string, prompt: string): string {
  // Child stderr may echo argv or stdin. Remove command dumps and prompt echoes
  // before the run logger applies its configured redaction and tail limit.
  const normalize = (text: string) => stripVTControlCharacters(text).replace(/\r\n/g, "\n");
  let diagnostic = normalize(stderr);
  const plainPrompt = normalize(prompt);
  if (plainPrompt) {
    for (const form of new Set([plainPrompt, JSON.stringify(plainPrompt).slice(1, -1), JSON.stringify(prompt).slice(1, -1)])) {
      if (form) diagnostic = diagnostic.replaceAll(form, "[prompt omitted]");
    }
  }
  const promptLines = new Set(plainPrompt.split("\n").map((line) => line.trim()).filter(Boolean));
  const longerPromptLines = [...promptLines].filter((line) => line.length >= 12);
  return diagnostic.split("\n").map((line) => {
    const text = line.trim();
    if (/\b(?:command failed|command line|spawnargs|argv|invocation|prompt)\s*[:=]/i.test(text) ||
        /^(?:\$\s+)?(?:codex(?:\.exe)?\s+exec|claude(?:\.exe)?\s+-p|agy(?:\.exe)?\s+-p|opencode(?:\.exe)?\s+run|dsh(?:\.exe)?\s+headless)\b/i.test(text) ||
        text.includes("[prompt omitted]") || promptLines.has(text) ||
        (text.length >= 8 && plainPrompt.includes(text)) ||
        longerPromptLines.some((part) => text.includes(part))) {
      return "[invocation or prompt omitted]";
    }
    return line.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
  }).join("\n");
}

const quotaExhaustedErrors = new WeakSet<Error>();

const NON_QUOTA_OVERLOAD_RE =
  /\b(?:overloaded(?:_error)?|(?:server|provider|model|service)\s+(?:is\s+)?(?:temporarily\s+)?at capacity|per.request token|context length|not\s+(?:an?\s+)?quota|quota\s+(?:is\s+)?not)\b/i;

const QUOTA_EXHAUSTED_PATTERNS: readonly RegExp[] = [
  /\b(?:account_quota_exhausted|account_quota_exceeded|model_quota_exhausted|model_quota_exceeded|quota[_-]exhausted|quota[_-]exceeded|insufficient[_ -]quota|usage[_-]limit[_-]exceeded|billing[_ -]hard[_ -]limit[_ -]reached)\b/i,
  /\b(?:your\s+(?:account|model)\s+quota\s+(?:has been |is )?(?:exhausted|exceeded)|you have exhausted your (?:account quota|model quota|quota on this model|capacity on this model))\b/i,
  /\b(?:quota|usage limit|usage quota|credit balance)\s+(?:(?:has|have|is|was|been|already)\s+){0,4}(?:exceeded|exhausted|depleted|used up|reached)\b/i,
  /\b(?:exceeded|exhausted|reached|hit|used up)\s+(?:(?:your|the|this|current|account|available|allowed|daily|weekly|monthly|API)\s+){0,6}(?:quota|usage limit|usage quota|credit balance)\b/i,
  /\byour quota (?:will|is scheduled to|is set to) (?:be )?reset\b/i,
  /Individual quota reached\b/i,
  /(?:额度|配额)(?:已经|已|被|已经被)?(?:用尽|耗尽|用完|超限|不足)|(?:已达|已达到|超过)(?:用量|使用|额度|配额)上限/u,
];

export function isQuotaExhaustedText(text: string): boolean {
  const snippet = text.slice(0, 32_768);
  if (!snippet || NON_QUOTA_OVERLOAD_RE.test(snippet)) return false;
  return QUOTA_EXHAUSTED_PATTERNS.some((re) => re.test(snippet));
}

export function markQuotaRunnerError<T extends Error>(error: T): T {
  quotaExhaustedErrors.add(error);
  return error;
}

export function isQuotaRunnerError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return quotaExhaustedErrors.has(error) || isQuotaExhaustedText(error.message);
}

export function runnerProcessError(runner: RunnerAdapterName, error: unknown, prompt: string): Error {
  const child = error as { status?: unknown; signal?: unknown; code?: unknown; stderr?: unknown; stdout?: unknown } | null;
  const stderr = child?.stderr;
  // EN-E2: raw bytes from a zh-CN Windows child may be GBK, not UTF-8. Decode
  // with the shared smart decoder so the Chinese classification patterns below
  // (额度/未登录/…) keep matching instead of degrading to `unknown`.
  const rawStderr = typeof stderr === "string" ? stderr : Buffer.isBuffer(stderr) ? decodeDiagnosticBytes(stderr) : "";
  const stdout = child?.stdout;
  const rawStdout = typeof stdout === "string" ? stdout : Buffer.isBuffer(stdout) ? decodeDiagnosticBytes(stdout) : "";
  const failure: RunnerFailure = {
    runner,
    exitCode: Number.isInteger(child?.status) ? child!.status as number : null,
    ...(typeof child?.code === "string" && /^E[A-Z0-9]+$/.test(child.code) ? { code: child.code } : {}),
    ...(typeof child?.signal === "string" && /^SIG[A-Z0-9]+$/.test(child.signal) ? { signal: child.signal } : {}),
    stderrTail: diagnosticStderr(rawStderr, prompt),
  };
  failureSink.getStore()?.(failure);
  // Never set the raw error as cause: it carries argv, stdin or provider data.
  const wrapped = new Error(describeRunnerFailure(failure));
  if (isQuotaExhaustedText(rawStderr) || isQuotaExhaustedText(rawStdout)) {
    markQuotaRunnerError(wrapped);
  }
  // P8 item 1: centralized classification attached to the wrapped error so CLI,
  // report, journal and notifications all derive guidance from one source.
  const category = classifyRunnerFailure(failure);
  runnerFailureClassifications.set(wrapped, { category, stderrTail: failure.stderrTail });
  return wrapped;
}

// ---------------------------------------------------------------------------
// P8 item 1: centralized runner-failure classification (single source of truth)
// ---------------------------------------------------------------------------

export type RunnerFailureCategory =
  | "command_not_found" | "permission" | "eligibility" | "auth"
  | "quota" | "network" | "timeout" | "unknown";

export interface RunnerFailureGuidance {
  /** Whether waiting and retrying the same runner can succeed. */
  retryUseful: boolean;
  /** Transient failures auto-retry next run; non-transient need user action. */
  transient: boolean;
  /** Whether switching to runner.fallback is a sensible remedy. */
  fallbackSuitable: boolean;
  /** Concrete Chinese user action (eligibility account is filled by the report). */
  userAction: string;
}

const ELIGIBILITY_RE = /Eligibility check failed|Account ineligible/i;

// EN-E5: a bare "not found" substring (e.g. "model not found", "404 page not
// found") is NOT a missing runner command. Only command-context phrases count;
// the sh-style "codex: not found" is recognized via a colon anchored at EOL.
const COMMAND_NOT_FOUND_RE =
  /\bcommand not found\b|\bnot recognized as an internal or external command\b|不是内部或外部命令|\bNo such file or directory\b|\bspawn \S+ ENOENT\b|:\s*not found\s*$/im;

// EN-E5: pure rate limiting (429 / rate limit / too many requests WITHOUT quota
// exhaustion wording) is transient. It shares the `network` category because
// RunnerFailureCategory is a cross-module contract (report-content.ts keeps a
// Record keyed by the union) and both classes mean "wait and auto-retry the
// same runner" — no runner switch, no account switch, no permanent-quota alarm.
const RATE_LIMIT_RE = /\b429\b|rate.?limit|too many requests/i;

// EN-E2: structured errno fallback — network errnos classify without relying on
// (possibly mojibake) stderr text at all.
const NETWORK_ERRNOS = new Set(["ECONNRESET", "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EPIPE", "EHOSTUNREACH", "ENETUNREACH"]);

/** Pure classification from structured failure fields + stderr features. */
export function classifyRunnerFailure(failure: Pick<RunnerFailure, "code" | "exitCode" | "signal" | "stderrTail">): RunnerFailureCategory {
  const stderr = failure.stderrTail ?? "";
  const code = failure.code ?? "";
  if (code === "ENOENT" || COMMAND_NOT_FOUND_RE.test(stderr)) return "command_not_found";
  if (code === "EPERM" || code === "EACCES") return "permission";
  if (ELIGIBILITY_RE.test(stderr)) return "eligibility";
  if (isQuotaExhaustedText(stderr)) return "quota";
  if (RATE_LIMIT_RE.test(stderr)) return "network";
  if (/not logged in|login expired|login required|re-?authenticate|sign in again|authentication failed|unauthorized|未登录|登录.{0,6}(?:失效|过期| required)/i.test(stderr)) return "auth";
  if (code === "ETIMEDOUT" || failure.signal === "SIGTERM" || failure.signal === "SIGKILL" || /timed out|timeout|ETIMEDOUT/i.test(stderr)) return "timeout";
  if (NETWORK_ERRNOS.has(code) || /ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EPIPE|network|connection (?:reset|refused|closed)|socket hang up|\b50[0-9]\b/i.test(stderr)) return "network";
  return "unknown";
}

export const RUNNER_FAILURE_GUIDANCE: Record<RunnerFailureCategory, RunnerFailureGuidance> = {
  command_not_found: { retryUseful: false, transient: false, fallbackSuitable: true,
    userAction: "找不到执行器命令。请安装该执行器，或在 doctor/安装时解析其绝对路径（记入 runtime.json 的 agyExecPath）；也可配置备用执行器 runner.fallback。" },
  permission: { retryUseful: false, transient: false, fallbackSuitable: true,
    userAction: "权限不足（EPERM/EACCES）。请检查相关文件/目录权限，或排除杀毒软件/索引服务占用；也可配置备用执行器 runner.fallback。" },
  eligibility: { retryUseful: false, transient: false, fallbackSuitable: true,
    userAction: "agy 命令行打印模式的资格检查未通过（账号 {account}）。同一账号在 Paseo 会话中可能仍可正常使用。处理办法：在 Antigravity 账号插件中把本机 agy 换到其他账号后补跑；或配置备用执行器 runner.fallback。" },
  auth: { retryUseful: false, transient: false, fallbackSuitable: true,
    userAction: "执行器需要登录或登录已失效。请重新登录后补跑；也可配置备用执行器 runner.fallback。" },
  quota: { retryUseful: true, transient: false, fallbackSuitable: true,
    userAction: "额度用尽或被限流。请等待额度重置后补跑；也可配置备用执行器 runner.fallback。" },
  network: { retryUseful: true, transient: true, fallbackSuitable: false,
    userAction: "网络或瞬时错误（含 429 限流），下次运行会自动重试。" },
  timeout: { retryUseful: true, transient: true, fallbackSuitable: false,
    userAction: "执行超时，下次运行会自动重试。" },
  unknown: { retryUseful: false, transient: false, fallbackSuitable: true,
    userAction: "请展开技术细节排查原因；也可配置备用执行器 runner.fallback。" },
};

export interface RunnerFailureClassification { category: RunnerFailureCategory; stderrTail: string; account?: string; }
const runnerFailureClassifications = new WeakMap<Error, RunnerFailureClassification>();

export function getRunnerFailureClassification(error: unknown): RunnerFailureClassification | undefined {
  return error instanceof Error ? runnerFailureClassifications.get(error) : undefined;
}

/** Attach the resolved account (P8 item 2) to an already-classified failure error. */
export function setRunnerFailureAccount(error: unknown, account: string): void {
  if (!(error instanceof Error)) return;
  const existing = runnerFailureClassifications.get(error);
  if (existing) runnerFailureClassifications.set(error, { ...existing, account });
}

/** True when the failure is transient (network/timeout) and may auto-retry. */
export function isTransientRunnerFailure(error: unknown): boolean {
  const c = getRunnerFailureClassification(error);
  return c ? RUNNER_FAILURE_GUIDANCE[c.category].transient : false;
}
