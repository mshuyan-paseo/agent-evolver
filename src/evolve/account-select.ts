/**
 * fix-r6-20261211 P11 — agy account selection (master rules, EVOLVER-ACCOUNT-SELECT-IMPL §2.2).
 * Exclude marked/disabled/banned/validationBlocked/forbidden; Gemini 5h window
 * remainingFraction <= 0.02 is currently unrunnable; sort by weekly remainingFraction
 * desc, then priority desc, then id asc; the current chat account goes last when
 * other candidates exist. Quota older than 3 minutes should be refreshed first.
 */
import type { ProviderAccount } from "./account-provider.js";

export const QUOTA_FRESH_MAX_AGE_MS = 3 * 60 * 1000;
export const FIVE_HOUR_GATE_FRACTION = 0.02;

function geminiGroup(account: ProviderAccount) {
  return account.quota?.groups.find((g) => /gemini/i.test(g.name)) ?? null;
}
function windowFraction(account: ProviderAccount, pattern: RegExp): number | null {
  const group = geminiGroup(account);
  const win = group?.windows.find((w) => pattern.test(w.window));
  return win && Number.isFinite(win.remainingFraction) ? win.remainingFraction : null;
}

export function fiveHourFraction(account: ProviderAccount): number | null {
  return windowFraction(account, /5\s*h/i);
}
export function weeklyFraction(account: ProviderAccount): number | null {
  return windowFraction(account, /week|7\s*d/i);
}

/** Status + 5h availability gate (does not consider marks/leases). */
export function accountRunnable(account: ProviderAccount): boolean {
  const s = account.status;
  if (s.disabled || s.banned || s.validationBlocked || s.forbidden) return false;
  const five = fiveHourFraction(account);
  if (five !== null && five <= FIVE_HOUR_GATE_FRACTION) return false;
  return true;
}

export function quotaNeedsRefresh(account: ProviderAccount, now: number = Date.now()): boolean {
  if (!account.quota?.lastUpdated) return true;
  const updated = Date.parse(account.quota.lastUpdated);
  if (!Number.isFinite(updated)) return true;
  return now - updated > QUOTA_FRESH_MAX_AGE_MS;
}

export interface SelectionExclusions { markedIds?: Set<string>; leasedIds?: Set<string>; }

/**
 * Ordered runnable candidates. weekly fraction desc (null quota sorts last),
 * priority desc, id asc; isCurrent deferred to the end when alternatives exist.
 */
export function selectCandidates(accounts: ProviderAccount[], exclusions: SelectionExclusions = {}): ProviderAccount[] {
  const marked = exclusions.markedIds ?? new Set<string>();
  const leased = exclusions.leasedIds ?? new Set<string>();
  const runnable = accounts.filter((a) =>
    !marked.has(a.id) && !leased.has(a.id) && accountRunnable(a));
  const sortKey = (a: ProviderAccount) => weeklyFraction(a) ?? -1;
  const ordered = [...runnable].sort((a, b) => {
    const frac = sortKey(b) - sortKey(a);
    if (frac !== 0) return frac;
    const prio = (b.priority ?? 0) - (a.priority ?? 0);
    if (prio !== 0) return prio;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  const current = ordered.filter((a) => a.isCurrent);
  const rest = ordered.filter((a) => !a.isCurrent);
  return rest.length > 0 ? [...rest, ...current] : ordered;
}
