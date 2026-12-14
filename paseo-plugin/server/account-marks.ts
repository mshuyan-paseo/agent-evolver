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
 */
import path from "node:path";
import { z } from "zod";
import { evolverAccountMarksRpc, type AccountMark } from "../shared/contracts.ts";
import { resolveDataHome, runCliJson } from "./cli-process.ts";

export type { AccountMark };
export type AccountMarksInput = z.infer<typeof evolverAccountMarksRpc.input>;
export type AccountMarksResult = z.infer<typeof evolverAccountMarksRpc.output>;

/** Path of the core marks file (kept for diagnostics/tests; the CLI owns all I/O). */
export function accountMarksFile(evolverHome: string): string {
  return path.join(resolveDataHome(evolverHome), "private", "agy-account-marks.json");
}

export interface AccountMarksOptions {
  evolverHome: string;
  /** Optional explicit CLI path (settings.cliPath). */
  cliPath?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export async function manageAccountMarks(input: AccountMarksInput, opts: AccountMarksOptions): Promise<AccountMarksResult> {
  const args = ["account-marks", input.action, "--json"];
  // The RPC selects by accountId; pass it straight through so the clear is a single
  // race-free CLI call (the core resolves it under the dedicated marks lock).
  if (input.action === "clear") args.push("--account-id", input.accountId);
  try {
    const result = await runCliJson<AccountMarksResult>(args, {
      evolverHome: opts.evolverHome,
      cliPath: opts.cliPath,
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
      // The CLI exits non-zero on a handled fail-closed result but still prints the
      // structured { ok:false, error } JSON; parse and forward it verbatim.
      allowNonZeroJson: true,
    });
    return evolverAccountMarksRpc.output.parse(result);
  } catch {
    // Fixed wording: a subprocess/parse failure must not echo private paths or raw argv.
    return {
      ok: false, marks: [], provider: null,
      error: input.action === "list" ? "无法读取账号标记，请检查数据目录是否可访问。" : "无法更新账号标记，请检查数据目录是否可写。",
    };
  }
}
