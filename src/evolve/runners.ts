import { setTimeout as delayMs } from "node:timers/promises";
import { resolvePaths } from "../paths.js";
import type { EvolverConfig, ReviewerFeedback, RunnerSpec } from "../types.js";
import { getRunnerFailureClassification, isQuotaExhaustedText, isQuotaRunnerError, markQuotaRunnerError, RUNNER_FAILURE_GUIDANCE } from "./runner-diagnostics.js";
import { DEFAULT_QUOTA_RETRY_DELAY_MS, pokeAntigravityAccounts } from "./quota-retry.js";
import { acceptLintRepair, buildLintRepairPrompt, buildReviewerRepairPrompt, LintRepairPromptError, parseEvolutionProposal, parseLintRepairPatch, parseReviewerFeedback, selectLintRepairTargets, type LintRepairContext, type ReviewerRepairContext } from "./prompts.js";
import { attachFailedAccountTrace, getFailedAccountTrace, mergeAccountTraces, runWithAccountSelection, type AccountRunTrace } from "./account-run.js";

/**
 * P11 (§13 layered convergence, rework defect 1) — ORCHESTRATION layer.
 * The bare invocation lives in runner-invoke.ts (bottom); account-run.ts depends on the bottom;
 * this layer depends on account-run, so EVERY antigravity entry point — primary run, lint
 * repair, reviewer gate/repair, project evolution AND the sync rule-decision paths
 * (reconcile/rollback-decision) — selects/isolates an account by default. There is no
 * circular import and no per-call-site injection. The bottom-layer symbols are re-exported
 * for existing callers; runWithAccountSelection is re-exported for the sync rule-decision
 * callers (which keep ruleDecision: true and pass paths).
 */
export {
  invokeRunner,
  runnerProcessEnv,
  runnerWorkRoot,
  supportsRuleDecisions,
  assertRuleDecisionEligible,
  hasAgyExecutableCustomizations,
  buildRunnerCliInvocation,
  type RunnerExecutionOptions,
  type AccountSession,
} from "./runner-invoke.js";
export { runWithAccountSelection, type AccountRunOptions } from "./account-run.js";
import type { AccountSession, RunnerExecutionOptions } from "./runner-invoke.js";

/** Stable human-readable identifier for the runner that produced an output. */
function runnerLabel(spec: RunnerSpec): string {
  return `${spec.adapter}/${spec.model}`;
}

export interface FallbackRunOptions<T> extends RunnerExecutionOptions {
  /**
   * Optional parse/validate callback. When provided, its throw (e.g. invalid
   * JSON from the primary runner) also triggers the fallback retry, and the
   * validated value is returned as `parsed`.
   */
  parseAndValidate?: (raw: string) => T;
  /** P11: evolution run id recorded on eligibility marks / account trace. */
  runId?: string;
  /** P11: cap on account switches per evolution (default 3). */
  maxAccountSwitches?: number;
}

export interface FallbackRunResult<T> {
  output: string;
  /** Present only when `parseAndValidate` was supplied and succeeded. */
  parsed?: T;
  usedFallback: boolean;
  /** Identifier (`adapter/model`) of the runner that actually succeeded. */
  runnerUsed: string;
  /** Backward-compatible alias kept for existing callers. */
  usedRunner: RunnerSpec;
  /** P11: account-selection trace of the successful antigravity attempt. */
  accountTrace?: AccountRunTrace;
}

/**
 * Run the primary runner and fall back to `runnerConfig.fallback` when the
 * primary call throws OR the optional `parseAndValidate` callback throws
 * (e.g. the model emitted invalid JSON). Without `parseAndValidate` the
 * behavior is unchanged: raw output plus fallback bookkeeping.
 *
 * P11 (§13): every attempt goes through runWithAccountSelection — antigravity
 * selects/isolates an account (and reuses the run-scoped successful account),
 * other adapters bypass to the bare invocation. No injected executor is needed.
 */
const failedFallbackAttempts = new WeakMap<Error, boolean>();
const invalidRunnerOutput = new WeakSet<Error>();

/** Every attempted invocation completed, but none returned a valid result for this unit. */
export function isInvalidRunnerOutput(error: unknown): boolean {
  return error instanceof Error && invalidRunnerOutput.has(error);
}

export function fallbackAttemptedOnFailure(error: unknown): boolean | undefined {
  return error instanceof Error ? failedFallbackAttempts.get(error) : undefined;
}

/** R1 S7: record one stage's trace into the run-scoped session (exactly once per stage). */
function recordSessionTrace(session: AccountSession | undefined, trace: AccountRunTrace | undefined): void {
  if (session && trace) session.accountTrace = mergeAccountTraces(session.accountTrace, trace);
}

export async function runWithOptionalFallback<T = unknown>(
  runnerConfig: { primary: RunnerSpec; fallback: RunnerSpec | null },
  prompt: string,
  opts: FallbackRunOptions<T> = {}
): Promise<FallbackRunResult<T>> {
  try {
    const result = await runWithOptionalFallbackInner(runnerConfig, prompt, opts);
    recordSessionTrace(opts.accountSession, result.accountTrace);
    return result;
  } catch (error) {
    // A failed stage still contributes its switch history to the evolution trace
    // (e.g. a lint repair that marked an account before failing to produce a patch).
    recordSessionTrace(opts.accountSession, getFailedAccountTrace(error));
    throw error;
  }
}

async function runWithOptionalFallbackInner<T = unknown>(
  runnerConfig: { primary: RunnerSpec; fallback: RunnerSpec | null },
  prompt: string,
  opts: FallbackRunOptions<T> = {}
): Promise<FallbackRunResult<T>> {
  const parseFailures = new Set<unknown>();
  const attempt = async (
    spec: RunnerSpec,
    usedFallback: boolean
  ): Promise<FallbackRunResult<T>> => {
    const executed = await runWithAccountSelection(spec, prompt, opts);
    const result: FallbackRunResult<T> = {
      output: executed.output,
      usedFallback,
      runnerUsed: runnerLabel(spec),
      usedRunner: spec,
      // The account section is meaningful only for antigravity attempts (provider or degraded).
      ...(spec.adapter === "antigravity-cli" ? { accountTrace: executed.trace } : {}),
    };
    if (opts.parseAndValidate) {
      try { result.parsed = opts.parseAndValidate(result.output); }
      catch (error) {
        if (error instanceof Error && isQuotaExhaustedText(result.output)) {
          markQuotaRunnerError(error);
        } else {
          parseFailures.add(error);
        }
        // R1 S4: a provider-mode parse failure (INCLUDING quota-worded output that
        // was just marked as a quota error) carries the executed account trace, so
        // the gate below never pokes the account plugin or runs a second round.
        if (executed.trace.source === "provider") attachFailedAccountTrace(error, executed.trace);
        throw error;
      }
    }
    return result;
  };

  let primaryErr: unknown;
  try {
    return await attempt(runnerConfig.primary, false);
  } catch (err) {
    primaryErr = err;
    // Rework defect 4: in provider mode the account loop already exhausted its
    // switch budget — never poke the account plugin (it may touch the global
    // chat login) or run a second round. Only degraded global-login / non-
    // antigravity quota failures keep the original poke + delay + one retry.
    if (!parseFailures.has(err) && isQuotaRunnerError(err) && getFailedAccountTrace(err)?.source !== "provider") {
      if (runnerConfig.primary.adapter === "antigravity-cli") {
        const paths = opts.paths ?? resolvePaths();
        const poke = opts.pokeQuotaCheck ?? pokeAntigravityAccounts;
        await poke(paths, runnerConfig.primary.model).catch(() => false);
      }
      const waitMs = opts.quotaRetryDelayMs ?? DEFAULT_QUOTA_RETRY_DELAY_MS;
      if (waitMs > 0) {
        await (opts.sleep ?? delayMs)(waitMs);
      }
      try {
        return await attempt(runnerConfig.primary, false);
      } catch (retryErr) {
        primaryErr = retryErr;
      }
    }
  }

  if (!runnerConfig.fallback) {
    if (primaryErr instanceof Error) {
      failedFallbackAttempts.set(primaryErr, false);
      if (parseFailures.has(primaryErr)) invalidRunnerOutput.add(primaryErr);
    }
    throw primaryErr;
  }
  // P8 item 3: fall back only for non-transient failures. Transient ones
  // (network/timeout) auto-retry next run rather than switching runners.
  const primaryClassification = getRunnerFailureClassification(primaryErr);
  if (primaryClassification && RUNNER_FAILURE_GUIDANCE[primaryClassification.category].transient) {
    if (primaryErr instanceof Error) {
      failedFallbackAttempts.set(primaryErr, false);
      if (parseFailures.has(primaryErr)) invalidRunnerOutput.add(primaryErr);
    }
    throw primaryErr;
  }
  // P11 (dispatch §2.3): when every account failed, the report must still show
  // the primary's switch history even though the fallback produced the output.
  const primaryTrace = getFailedAccountTrace(primaryErr);
  try {
    const result = await attempt(runnerConfig.fallback, true);
    const merged = mergeAccountTraces(primaryTrace, result.accountTrace);
    if (merged) result.accountTrace = merged;
    return result;
  } catch (fallbackErr) {
    if (fallbackErr instanceof Error) {
      failedFallbackAttempts.set(fallbackErr, true);
      if (parseFailures.has(primaryErr) && parseFailures.has(fallbackErr)) invalidRunnerOutput.add(fallbackErr);
      // R1 S7: when primary AND fallback both failed, the thrown error keeps the
      // merged switch history so describeEvolutionFailure still reports the
      // primary's account trajectory.
      const merged = mergeAccountTraces(primaryTrace, getFailedAccountTrace(fallbackErr));
      if (merged) attachFailedAccountTrace(fallbackErr, merged);
    }
    throw fallbackErr;
  }
}

/**
 * Invoke the optional independent adversarial reviewer (`config.runner.reviewer`).
 * Returns null when no reviewer is configured; otherwise runs the reviewer as
 * a separate execution and returns its raw output plus runner identifier.
 * P11 (§13): the reviewer also goes through account selection (antigravity reviewer
 * selects/isolates an account; the run-scoped session prefers the successful account).
 */
export async function invokeReviewer(
  config: EvolverConfig,
  prompt: string,
  opts?: RunnerExecutionOptions
): Promise<{ output: string; runnerUsed: string; accountTrace?: AccountRunTrace } | null> {
  const spec = config.runner.reviewer;
  if (!spec) return null;
  const executed = await runWithAccountSelection(spec, prompt, opts ?? {});
  // R1 S7: the reviewer's account trace is surfaced so the gate can accumulate it
  // into the run-scoped session (antigravity attempts only; others bypass selection).
  return {
    output: executed.output, runnerUsed: runnerLabel(spec),
    ...(spec.adapter === "antigravity-cli" ? { accountTrace: executed.trace } : {}),
  };
}

/** A configured independent reviewer must explicitly approve without blockers. */
export async function runReviewerGate(
  config: EvolverConfig,
  buildPrompt: () => string,
  opts?: RunnerExecutionOptions & { propagateInvocationFailure?: boolean; runId?: string; maxAccountSwitches?: number }
): Promise<ReviewerFeedback | null> {
  if (!config.runner.reviewer) return null;
  let phase = "invocation";
  try {
    const review = await invokeReviewer(config, buildPrompt(), opts);
    if (!review) throw new Error("Configured reviewer returned no result");
    // R1 S7: the reviewer gate is a stage of the same evolution — accumulate its
    // account trace into the run-scoped session.
    recordSessionTrace(opts?.accountSession, review.accountTrace);
    phase = "response validation";
    const feedback = parseReviewerFeedback(review.output);
    if (feedback.approved && feedback.blockingIssues.length === 0) return feedback;
    return {
      ...feedback,
      approved: false,
      blockingIssues: feedback.blockingIssues.length ? feedback.blockingIssues : ["Reviewer did not explicitly approve publication"],
    };
  } catch (error) {
    recordSessionTrace(opts?.accountSession, getFailedAccountTrace(error));
    if (phase === "invocation" && opts?.propagateInvocationFailure) {
      // The ordinary gate deliberately drops raw provider text. Preserve that
      // boundary when scoped callers need a shared-failure signal instead.
      const wrapped = new Error("Configured reviewer runner invocation failed");
      const trace = getFailedAccountTrace(error);
      if (trace) attachFailedAccountTrace(wrapped, trace);
      throw wrapped;
    }
    // Runner errors can contain prompt arguments or raw model output.
    return { approved: false, blockingIssues: [`Reviewer ${phase} failed`], warnings: [], notes: "Failed closed" };
  }
}

/** One repair request, with the same parsing/fallback rules as the original run. */
export async function runLintRepair(
  runner: EvolverConfig["runner"],
  context: LintRepairContext,
  opts?: FallbackRunOptions<unknown>
) {
  return runWithOptionalFallback(runner, buildLintRepairPrompt(context), {
    ...opts,
    parseAndValidate: (raw) => acceptLintRepair(context.originalProposal, parseLintRepairPatch(raw),
      selectLintRepairTargets(context.originalProposal, context.lintIssues)),
  });
}

// Messages raised by our own validators; they never embed runner output.
const SAFE_LINT_REPAIR_ERRORS = [
  /^Invalid proposal [A-Za-z0-9]+$/,
  /^Lint repair (?:changed the proposal's (?:operation scope or principle order|skill update scope|tool experience scope|host tool profile scope)|editable proposal exceeds the prompt budget)$/,
  /^Runner response (?:must be a JSON object|is missing a recognized proposal field)$/,
  /^Could not locate JSON object in runner response$/,
];

/**
 * Retro note for a lint repair that produced no usable proposal. Runner and
 * JSON errors can echo prompt or model text, so only our own validation
 * messages are surfaced verbatim; everything else is reduced to a category.
 * Rethrows runner invocation failures when the caller propagates them.
 */
export function lintRepairFailureNote(error: unknown, firstIssues: string, propagateInvocationFailure?: boolean): string {
  if (propagateInvocationFailure && !isInvalidRunnerOutput(error) && !(error instanceof LintRepairPromptError)) throw error;
  const reason = error instanceof SyntaxError ? "runner output was not valid JSON"
    : error instanceof Error && SAFE_LINT_REPAIR_ERRORS.some((pattern) => pattern.test(error.message)) ? error.message
    : isInvalidRunnerOutput(error) ? "runner output failed validation" : "runner invocation failed";
  return "Lint repair could not produce a valid staged proposal after: " + firstIssues + " (reason: " + reason + ")";
}

/** Revise a proposal after independent reviewer rejection. */
export async function runReviewerRepair(
  runner: EvolverConfig["runner"],
  context: ReviewerRepairContext,
  opts?: FallbackRunOptions<unknown>
) {
  return runWithOptionalFallback(runner, buildReviewerRepairPrompt(context), {
    ...opts,
    parseAndValidate: parseEvolutionProposal,
  });
}