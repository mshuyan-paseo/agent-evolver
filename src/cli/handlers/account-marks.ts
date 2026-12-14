/**
 * `agent-evolver account-marks <list|clear|clear-all>` — the single authoritative
 * entry point for reading/clearing agy account marks. The Paseo plugin settings
 * page delegates here through runCliJson instead of twinning the core lock and
 * provider-probe protocols in the plugin main thread (which blocked on
 * Atomics.wait). This handler reuses the authoritative core storage
 * (src/evolve/account-marks.ts, locked by src/utils/lock.ts) and the authoritative
 * provider probe (src/evolve/account-provider.ts).
 *
 * Output is structured, sanitized JSON: { ok, marks, provider, error }. Marks
 * carry only the eligibility metadata the settings page already shows; the
 * provider probe reports availability/reason/label only — never the discovery
 * token, address or any credential. A present-but-corrupt/unreadable marks file
 * fails CLOSED with a fixed Chinese message (no private paths echoed).
 */
import {
  clearAllMarks,
  clearMark,
  clearMarkByEmail,
  readAccountMarks,
  type AccountMark,
} from "../../evolve/account-marks.js";
import { DEGRADE_LABELS, loadAccountProvider } from "../../evolve/account-provider.js";
import { textFlag } from "../args.js";
import type { CliContext } from "../context.js";

type ProviderStatus =
  | { available: true }
  | { available: false; reason: string; label: string };

/** Discover + hello-authenticate the provider; any failure degrades with its reason. */
async function probeProvider(): Promise<ProviderStatus> {
  const load = await loadAccountProvider();
  if (load.mode === "provider") {
    load.connection.close();
    return { available: true };
  }
  return { available: false, reason: load.reason, label: DEGRADE_LABELS[load.reason] };
}

const READ_ERROR = "无法读取账号标记，请检查数据目录是否可访问。";
const WRITE_ERROR = "无法更新账号标记，请检查数据目录是否可写。";

function emit(value: { ok: boolean; marks: AccountMark[]; provider: ProviderStatus | null; error: string | null }): void {
  process.stdout.write(JSON.stringify(value, null, 2) + "\n");
}

export async function accountMarks({ positional, flags, paths }: CliContext): Promise<void> {
  const action = positional[1];
  if (action !== "list" && action !== "clear" && action !== "clear-all") {
    throw new Error("Usage: agent-evolver account-marks <list|clear|clear-all> [--email <addr> | --account-id <id>] --json");
  }
  const email = textFlag(flags, "email");
  const accountId = textFlag(flags, "account-id");
  if (action === "clear") {
    if (!email && !accountId) throw new Error("account-marks clear requires --email <addr> or --account-id <id>");
    if (email && accountId) throw new Error("account-marks clear accepts only one of --email / --account-id");
  } else if (email || accountId) {
    throw new Error("--email / --account-id are only valid for account-marks clear");
  }

  let marks: AccountMark[];
  try {
    if (action === "list") marks = readAccountMarks(paths).marks;
    else if (action === "clear-all") marks = clearAllMarks(paths).marks;
    else marks = (accountId !== undefined ? clearMark(paths, accountId) : clearMarkByEmail(paths, email!)).marks;
  } catch {
    // R1 O6: fail closed. Fixed wording — raw fs errors can embed private paths.
    emit({ ok: false, marks: [], provider: null, error: action === "list" ? READ_ERROR : WRITE_ERROR });
    process.exitCode = 1;
    return;
  }
  emit({ ok: true, marks, provider: await probeProvider(), error: null });
}
