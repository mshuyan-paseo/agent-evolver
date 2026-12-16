/**
 * agy account marks for the settings page — a THIN wrapper over the authoritative
 * `agent-evolver account-marks` CLI subcommand (src/cli/handlers/account-marks.ts).
 *
 * Historically this file twinned the core's cross-process file lock (with
 * Atomics.wait, blocking the plugin main thread up to 30s) and the account-provider
 * probe protocol (~400 lines duplicated across the build boundary). Both now live
 * once in the core CLI: this wrapper only marshals the RPC input to CLI arguments
 * and validates the structured, sanitized JSON the CLI returns through runCliJson
 * (an async subprocess — no main-thread blocking). The core owns the locked
 * read-modify-write of <dataHome>/private/agy-account-marks.json (preserving leases)
 * and the provider discovery/hello probe; a corrupt/unreadable marks file fails
 * CLOSED there with a fixed Chinese message (no private paths echoed).
 * EN-E6 (deep-audit-20261216): invalid single entries inside a structurally-valid
 * marks file are quarantined and warned about by the CORE CLI (appended to
 * <dataHome>/private/agy-account-marks.quarantine.json, content-deduplicated,
 * best-effort, counts-only Chinese warning — no entry content/PII). This wrapper
 * only mirrors the quarantine file NAME for diagnostics/tests; it never reads or
 * writes marks/quarantine state itself and parseAccountMarksResult stays strict.
 *
 * ZERO third-party runtime dependencies (v0.13.0): the root repository tests import
 * this module directly without `paseo-plugin/node_modules` installed, so every import
 * is `node:*`, a relative sibling with the same discipline, or `import type`. The
 * output contract is enforced by `parseAccountMarksResult`, a hand-written structural
 * validator kept 1:1 with `evolverAccountMarksRpc.output` (shared/contracts.ts), which
 * is referenced here as a TYPE only.
 */
import path from "node:path";
import type { z } from "zod";
import type { evolverAccountMarksRpc, AccountMark, AccountProviderStatus } from "../shared/contracts.ts";
import { resolveDataHome, runCliJson } from "./cli-process.ts";

export type { AccountMark };
export type AccountMarksInput = z.infer<typeof evolverAccountMarksRpc.input>;
export type AccountMarksResult = z.infer<typeof evolverAccountMarksRpc.output>;

/** Path of the core marks file (kept for diagnostics/tests; the CLI owns all I/O). */
export function accountMarksFile(evolverHome: string): string {
  return path.join(resolveDataHome(evolverHome), "private", "agy-account-marks.json");
}

/**
 * EN-E6 twin of the core's accountMarksQuarantinePath (src/evolve/account-marks.ts):
 * the file name MUST stay identical on both sides (guarded by the root
 * r6-f1-p11-flow twin assertions). Invalid entries are quarantined by the core
 * CLI; this helper only addresses the file for diagnostics/tests.
 */
export function accountMarksQuarantineFile(evolverHome: string): string {
  return path.join(resolveDataHome(evolverHome), "private", "agy-account-marks.quarantine.json");
}

export interface AccountMarksOptions {
  evolverHome: string;
  /** Optional explicit CLI path (settings.cliPath). */
  cliPath?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

const PROVIDER_DEGRADED_REASONS = [
  "discovery-missing", "discovery-invalid", "pid-dead", "connect-failed", "unauthorized", "version-mismatch", "hello-failed",
] as const;

type DegradedReason = typeof PROVIDER_DEGRADED_REASONS[number];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isDegradedReason(value: unknown): value is DegradedReason {
  return (PROVIDER_DEGRADED_REASONS as readonly unknown[]).includes(value);
}

/**
 * Structural twin of `evolverAccountMarksRpc.output` (zod): same shape, same
 * strictness on every field, and the same object-stripping semantics (only the
 * declared keys are copied out). Anything else throws, exactly like `.parse`.
 */
export function parseAccountMarksResult(raw: unknown): AccountMarksResult {
  if (!isPlainObject(raw)) throw new Error("Invalid account-marks CLI output");
  if (typeof raw.ok !== "boolean" || !Array.isArray(raw.marks)) throw new Error("Invalid account-marks CLI output");
  if (raw.error !== null && !isString(raw.error)) throw new Error("Invalid account-marks CLI output");

  const marks: AccountMark[] = [];
  for (const item of raw.marks) {
    if (!isPlainObject(item)) throw new Error("Invalid account-marks CLI output");
    if (!isString(item.accountId) || !isString(item.email) || item.reason !== "eligibility") throw new Error("Invalid account-marks CLI output");
    if (!isString(item.detail) || !isString(item.markedAt) || !isString(item.runId)) throw new Error("Invalid account-marks CLI output");
    marks.push({
      accountId: item.accountId, email: item.email, reason: "eligibility",
      detail: item.detail, markedAt: item.markedAt, runId: item.runId,
    });
  }

  const p = raw.provider;
  let provider: AccountProviderStatus | null;
  if (p === null) {
    provider = null;
  } else if (isPlainObject(p) && p.available === true) {
    provider = { available: true };
  } else if (
    isPlainObject(p) && p.available === false && isDegradedReason(p.reason) && isString(p.label)
  ) {
    provider = { available: false, reason: p.reason, label: p.label };
  } else {
    throw new Error("Invalid account-marks CLI output");
  }

  return { ok: raw.ok, marks, provider, error: raw.error };
}

export async function manageAccountMarks(input: AccountMarksInput, opts: AccountMarksOptions): Promise<AccountMarksResult> {
  const args = ["account-marks", input.action, "--json"];
  // The RPC selects by accountId; pass it straight through so the clear is a single
  // race-free CLI call (the core resolves it under the dedicated marks lock).
  if (input.action === "clear") args.push("--account-id", input.accountId);
  try {
    const result = await runCliJson<unknown>(args, {
      evolverHome: opts.evolverHome,
      cliPath: opts.cliPath,
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
      // The CLI exits non-zero on a handled fail-closed result but still prints the
      // structured { ok:false, error } JSON; parse and forward it verbatim.
      allowNonZeroJson: true,
    });
    return parseAccountMarksResult(result);
  } catch {
    // Fixed wording: a subprocess/parse failure must not echo private paths or raw argv.
    return {
      ok: false, marks: [], provider: null,
      error: input.action === "list" ? "无法读取账号标记，请检查数据目录是否可访问。" : "无法更新账号标记，请检查数据目录是否可写。",
    };
  }
}
