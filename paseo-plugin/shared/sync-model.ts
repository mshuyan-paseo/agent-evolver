import { z } from "zod";

const flag = z.object({ enabled: z.boolean() });
export const syncModelSchema = z.object({ evolve: flag, pull: flag.extend({ checkOnOpen: z.boolean() }), push: flag })
  .refine(({ evolve, pull, push }) => !push.enabled || (evolve.enabled && pull.enabled));
export type SyncModel = z.infer<typeof syncModelSchema>;
export type SyncSwitch = "evolve" | "pull" | "push";

export type SyncSwitchNotice = "evolve-off" | "push-on" | "push-off" | "pull-off";
type BlockedReason = "no-repository" | "requires-generation" | "requires-push";
type SyncSwitchPlan =
  | { kind: "unchanged" }
  | { kind: "blocked"; reason: BlockedReason }
  | { kind: "choose-generation"; shared: SyncModel | null; local: SyncModel }
  | { kind: "save"; model: SyncModel; notice?: SyncSwitchNotice };

// The wire schema still accepts this combination. Only new UI transitions restrict it.
export function isLegacySyncCombination(model: SyncModel): boolean {
  return model.evolve.enabled && model.pull.enabled && !model.push.enabled;
}

export function planSyncSwitch(model: SyncModel, key: SyncSwitch, enabled: boolean, hasRepository: boolean): SyncSwitchPlan {
  const { evolve, pull, push } = model;
  const next = (generate: boolean, subscribe: boolean, publish: boolean): SyncModel => ({
    evolve: { enabled: generate }, pull: { ...pull, enabled: subscribe }, push: { enabled: publish },
  });
  if (model[key].enabled === enabled) return { kind: "unchanged" };
  // Core requires a repository only while subscription is on, so turning a switch off is never blocked.
  if (key !== "evolve" && enabled && !hasRepository) return { kind: "blocked", reason: "no-repository" };
  if (key === "evolve") {
    if (enabled && pull.enabled) return {
      kind: "choose-generation", shared: hasRepository ? next(true, true, true) : null, local: next(true, false, false),
    };
    return { kind: "save", model: next(enabled, pull.enabled, false), notice: push.enabled ? "evolve-off" : undefined };
  }
  if (key === "push") {
    if (enabled && !evolve.enabled) return { kind: "blocked", reason: "requires-generation" };
    return { kind: "save", model: next(evolve.enabled, enabled, enabled), notice: enabled ? "push-on" : "push-off" };
  }
  if (enabled && evolve.enabled) return { kind: "blocked", reason: "requires-push" };
  return { kind: "save", model: next(evolve.enabled, enabled, false), notice: push.enabled ? "pull-off" : undefined };
}

const mode = z.enum(["system", "managed"]);
export const credentialModesSchema = z.object({ https: z.object({ mode }), ssh: z.object({ mode }) });
export const confirmationSchema = z.string().regex(/^[a-f0-9]{64}$/);
const revision = z.string().min(1).max(128);
export const rollbackPreviewSchema = z.object({ head: revision.optional(), current: revision.optional(), target: revision,
  releases: z.array(revision), confirmation: confirmationSchema });
export const sourcePreviewSchema = z.object({ status: z.literal("preview"), local: revision.nullable(), incoming: revision.nullable(),
  confirmRequired: z.boolean(), confirmation: confirmationSchema });
export const rolePreviewSchema = z.object({ status: z.literal("role-preview"), local: revision.nullable(), incoming: revision.nullable(),
  confirmRequired: z.literal(true), confirmation: confirmationSchema, choices: z.array(z.enum(["keep", "overwrite"])), remoteStatus: z.string(),
  localGeneration: z.object({ commits: z.number().int().nonnegative(), pendingPublication: z.boolean(),
    reviews: z.number().int().nonnegative(), worktree: z.boolean() }) });
export const configPreviewSchema = z.discriminatedUnion("status", [sourcePreviewSchema, rolePreviewSchema]);

// WHATWG-ignored bytes are removed before the URL parser locates the authority.
const RULE_URL_EDGE_C0_OR_SPACE = /^[\u0000-\u0020]+|[\u0000-\u0020]+$/g;
const RULE_URL_IGNORED_ASCII_TAB_OR_NEWLINE = /[\t\n\r]/g;
const RULE_URL_SCHEME = /^([A-Za-z][A-Za-z0-9+.-]*):/;
// Special schemes treat any run of `/` or `\` after the colon as authority separators.
const RULE_URL_SPECIAL_SCHEME = /^(?:ftp|file|https?|wss?)$/i;

/** Fail-closed authority inspection only when WHATWG parsing itself rejects the URL-like input. */
function unparseablePrivateRuleUrl(input: string, scheme: string): boolean {
  const rest = input.slice(scheme.length + 1);
  if (/[?#]/.test(rest)) return true;
  const special = RULE_URL_SPECIAL_SCHEME.test(scheme);
  // 240-G-r3 S2: even when WHATWG parsing throws (for example `https://user:PASS\@host`), a
  // malformed special-scheme string that still obviously carries a colon+@ credential shape is
  // treated as private fail-closed and never forwarded to a child process.
  if (special && rest.includes("@") && rest.includes(":")) return true;
  const candidate = special ? rest.replace(/^[\/\\]+/, "") : rest;
  const end = candidate.search(special ? /[\/\\]/ : /[\/]/);
  const authority = end >= 0 ? candidate.slice(0, end) : candidate;
  const at = authority.lastIndexOf("@");
  if (at < 0) return false;
  return scheme.toLowerCase() !== "ssh" || authority.slice(0, at).includes(":");
}

/** Reject credential-bearing repository URLs before sending them to another process. */
export function privateRuleUrl(value: string): boolean {
  // Mirror the parser's preprocessing first so ignored bytes cannot hide the scheme/authority.
  const input = value.replace(RULE_URL_EDGE_C0_OR_SPACE, "").replace(RULE_URL_IGNORED_ASCII_TAB_OR_NEWLINE, "");
  const schemeMatch = RULE_URL_SCHEME.exec(input);
  if (!schemeMatch) return false;
  try {
    const url = new URL(input);
    // Raw `?`/`#` markers are private even when the parsed search/hash component is empty.
    if (/[?#]/.test(input)) return true;
    // For ssh a bare transport username is allowed; every other URL with userinfo is private.
    if (url.protocol === "ssh:") return Boolean(url.password);
    return Boolean(url.username || url.password || url.search || url.hash);
  } catch {
    return unparseablePrivateRuleUrl(input, schemeMatch[1]!);
  }
}
