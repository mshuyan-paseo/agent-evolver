/**
 * R2 (dispatch 137-C rework): unified structured redaction at the plugin RPC / agent-tool
 * boundary, classified by FIELD PURPOSE instead of per-exit patching.
 *
 * Why: the core CLI's redactText only covers its top-level error exit and a few internal
 * flows (collector / record-mistake / prompts / reconcile / rollback-decision / run-log).
 * Structured SUCCESS JSON — push-check detail (src/pack/push-check.ts:279 interpolates
 * packDir raw), doctor checks, scheduler details/warnings (launchd/systemd/windows emit
 * directories and raw errors), evolve raw, logs details — is NOT self-redacted. The plugin
 * therefore gates every display string before it reaches a client, a tool transcript or a
 * notification, covering old cores too. Root src/ is intentionally untouched.
 *
 * Contract:
 *  - "functional" fields (ids, versions, branches, project paths, confirmation tokens,
 *    fingerprints, settings data that is passed back or used for operations) are NEVER
 *    altered — sanitizing them would break project operations and review/rollback flows.
 *  - "content" fields (long markdown / playbooks / charters) are redacted per field with
 *    cleanBridgeContent: private paths masked, length preserved (no 800-char error cap).
 *  - every other string (including arrays and display-only nested objects such as evolve
 *    raw) is redacted with cleanBridgeDetail (credential/URL masking, 800-char per-field
 *    cap, redact-before-cap order). Object keys, numbers and booleans are never changed.
 *  - unknown RPC names fall back to default-text rules, so NEW fields are caught by the
 *    contract leak test until they are explicitly classified.
 *
 * The classification table is mirrored in tests/fix137c-r2-result-sanitize.test.ts and in
 * the R2 report section of artifacts/self-check-133/fix-137c/report-137c.md.
 */
import { cleanBridgeContent, cleanBridgeDetail } from "./core-lifecycle.ts";
import type { EvolverBridgeOptions } from "./types.ts";

type BridgeOpts = Pick<EvolverBridgeOptions, "cliPath" | "evolverHome"> | null | undefined;

interface Rules {
  /** Exact dot paths ("checks[].detail") or subtree prefixes ("config.*"); arrays use []. */
  functional: string[];
  content?: string[];
}

const F_RUN = ["runId"];

/**
 * Single authority for tool-script field classification. The real core detailResult
 * returns the same script records twice: nested under tool.scripts[] and directly
 * under scripts[] (the list the management UI reads and sends back as scriptId).
 * Generate both path families from this one policy so the two exits cannot drift.
 */
const SCRIPT_FIELD_POLICY = {
  functional: ["id", "file", "runtime", "platforms[]", "sideEffect", "requiresAuth", "verified", "status", "parameters[].name"],
  content: ["usage"],
} as const;
const TOOL_SCRIPT_PREFIXES = ["tool.scripts[]", "scripts[]"] as const;
const forScriptPrefixes = (fields: readonly string[]) =>
  TOOL_SCRIPT_PREFIXES.flatMap(prefix => fields.map(field => `${prefix}.${field}`));
const TOOL_SCRIPT_FUNCTIONAL = forScriptPrefixes(SCRIPT_FIELD_POLICY.functional);
const TOOL_SCRIPT_CONTENT = forScriptPrefixes(SCRIPT_FIELD_POLICY.content);

/**
 * Approval prose is long-form display content, never an error detail: redact private
 * values without the 800-char error cap or the spawn/command-failed line replacement.
 * Identifiers, digests, fingerprints and paths used by apply stay functional above.
 */
const REVIEW_CHANGE_CONTENT_FIELDS = ["title", "playbook", "trigger", "actionText", "antiPattern", "selfCheck", "demotedGuidance"];
const GLOBAL_REVIEW_CONTENT = [
  "pendingReviews[].summary",
  ...REVIEW_CHANGE_CONTENT_FIELDS.map(field => `pendingReviews[].proposal.principleChanges[].${field}`),
  "pendingReviews[].proposal.changelogBullets[]",
  "pendingReviews[].proposal.reportHighlights[]",
];
const PROJECT_REVIEW_CONTENT = ["data.pendingReviews[]", "data.reviewSummaries[]"]
  .flatMap(prefix => ["summary", "principles[].title"].map(field => `${prefix}.${field}`));

const RULES: Record<string, Rules> = {
  "evolver.status": {
    functional: [...F_RUN, "cliPath", "evolverHome", "managedCorePath", "coreVersion", "packVersion",
      "lastSyncedAt", "lastCheckedAt", "lastPulledAt", "lastDeploymentAt", "lastRemoteHead", "publicationState",
      "deployedTargets[]", "defaultScope", "hostname", "syncModel.*", "schedule.*", "rollbackTags[]", "projects[].*",
      "coreAutoUpgrade.state", "coreAutoUpgrade.from", "coreAutoUpgrade.to", "coreAutoUpgrade.at",
      "scheduler.backend", "scheduler.schedule.*", "scheduler.platform",
      "fallbackScheduler.enabled", "fallbackScheduler.active", "fallbackScheduler.jobs[].task",
      "fallbackScheduler.jobs[].nextAt", "fallbackScheduler.jobs[].last.at",
      "latestScorecard.date", "latestScorecard.activeVersion", "latestScorecard.rollbackDecision.tier",
      "recentRetros[].date", "recentRetros[].mode"],
  },
  "evolver.sync": { functional: [...F_RUN, "version", "syncedTargets[]", "publication"] },
  "evolver.config-get": { functional: ["config.*", "workspaces[].*", "providerCatalog.*", "capabilities.*"] },
  "evolver.config-save": { functional: [...F_RUN, "config.*", "preview.*", "sourceStatus", "recoveryId"] },
  "evolver.push-check": { functional: ["result.code", "result.protocol", "result.branch"] },
  "evolver.inspect": {
    functional: ["version", "branch", "rollbackTags[]", "skills[].name", "skills[].path",
      "pendingReviews[].reviewArtifactPath", "pendingReviews[].contentSha256", "pendingReviews[].baseVersion",
      "pendingReviews[].version", "pendingReviews[].reviewCommit", "pendingReviews[].baseFingerprint",
      "pendingReviews[].publishedFingerprint", "pendingReviews[].appliedVersion", "pendingReviews[].appliedAt",
      "pendingReviews[].reviewBranch", "pendingReviews[].date", "pendingReviews[].createdAt",
      "pendingReviews[].proposal.principleChanges[].id", "pendingReviews[].proposal.principleChanges[].action",
      "pendingReviews[].proposal.principleChanges[].replacesIds[]", "pendingReviews[].proposal.principleChanges[].demoteToSkill",
      "pendingReviews[].proposal.principleChanges[].domain", "pendingReviews[].proposal.principleChanges[].targetMistakeClass",
      "pendingReviews[].failedSources[].source",
      "candidates[].mistakeClass", "candidates[].severity", "candidates[].status", "candidates[].proposedDomain",
      "candidates[].firstSeen", "candidates[].lastSeen", "candidates[].sessionIds[]",
      "hardenSuggestions[].id", "hardenSuggestions[].mechanism", "hardenSuggestions[].targetMistakeClass",
      "hardenSuggestions[].relatedPrincipleId", "hardenSuggestions[].createdAt",
      "recentRetros[].date", "recentRetros[].mode",
      "manifest.schemaVersion", "manifest.packVersion", "manifest.updatedAt",
      "manifest.principles[].id", "manifest.principles[].status", "manifest.principles[].domain",
      "manifest.principles[].introducedIn", "manifest.principles[].lastTouchedIn",
      "manifest.principles[].targetMistakeClass", "manifest.principles[].playbook",
      "manifest.skills[].name", "manifest.skills[].path",
      "manifest.revertedVersionRanges[].after", "manifest.revertedVersionRanges[].before"],
    content: ["coreMarkdown", "changelogMarkdown", "skills[].content", "recentRetros[].markdown", ...GLOBAL_REVIEW_CONTENT],
  },
  "evolver.review-apply": { functional: [...F_RUN, "appliedVersion", "reviewArtifactPath"] },
  // evolve raw is display-only diagnostic evidence: the client reads raw.action /
  // raw.newVersion / raw.proposal.analysisSummary / raw.summary for LABELS only and never
  // passes them back to an operation, so the whole raw subtree is redacted as text.
  "evolver.evolve": { functional: [...F_RUN, "action", "version"] },
  "evolver.rollback": { functional: [...F_RUN, "rolledBackTo", "preview.*"] },
  "evolver.credentials": { functional: ["status.*", "host.*", "pushCheck.code", "pushCheck.protocol", "pushCheck.branch"] },
  "evolver.https-credential-write": { functional: [] },
  "evolver.core-install": {
    functional: [...F_RUN, "installedVersion", "cliPath", "evolverHome", "coreDir", "shimPath", "packVersion", "syncedTargets[]", "scheduler"],
  },
  "evolver.core-uninstall": { functional: F_RUN },
  "evolver.doctor": { functional: F_RUN },
  "evolver.scheduler": {
    functional: ["backend", "schedule.*", "platform",
      "fallbackScheduler.enabled", "fallbackScheduler.active", "fallbackScheduler.jobs[].task",
      "fallbackScheduler.jobs[].nextAt", "fallbackScheduler.jobs[].last.at"],
  },
  "evolver.logs": {
    functional: ["entries[].id", "entries[].startedAt", "entries[].finishedAt", "entries[].command", "entries[].action",
      "entries[].scope", "entries[].trigger", "entries[].status", "entries[].versionBefore", "entries[].versionAfter",
      "entries[].runnerFailure.runner", "entries[].runnerFailure.code", "entries[].runnerFailure.signal"],
  },
  "evolver.project": {
    // data is an array for list, a single record for mutations (enable/disable/apply/
    // uninstall), and the projectDetails object for status — cover all three shapes.
    functional: [...F_RUN, "data[].id", "data[].rootPath", "data[].packVersion",
      "data.id", "data.rootPath", "data.packVersion", "data.project.*",
      // snapshots[] is sent straight back as rollback/restore tags; legacy pendingReviews[]
      // are review artifact paths, and reviewSummaries[].path is the modern equivalent.
      "data.snapshots[]", "data.pendingReviews[]",
      "data.reviewSummaries[].path", "data.reviewSummaries[].version", "data.reviewSummaries[].contentSha256",
      "data.reviewSummaries[].baseVersion", "data.reviewSummaries[].principles[].id", "data.reviewSummaries[].principles[].action",
      "data.reviewSummaries[].failedSources[].source",
      "data.pendingReviews[].reviewArtifactPath", "data.pendingReviews[].version", "data.pendingReviews[].contentSha256",
      "data.pendingReviews[].baseVersion", "data.pendingReviews[].createdAt",
      "data.pendingReviews[].principles[].id", "data.pendingReviews[].principles[].action", "data.pendingReviews[].failedSources[].source"],
    content: ["data.charter", ...PROJECT_REVIEW_CONTENT],
  },
  "evolver.account-marks": {
    functional: ["marks[].accountId", "marks[].email", "marks[].reason", "marks[].markedAt", "marks[].runId",
      "provider.available", "provider.reason"],
  },
  "evolver.reports": {
    functional: ["action", "reports[].id", "reports[].createdAt", "reports[].mode", "reports[].scope", "reports[].trigger",
      "reports[].outcome", "reports[].version", "lastSeenReportId",
      "report.id", "report.createdAt", "report.mode", "report.scope", "report.trigger", "report.outcome", "report.version"],
    content: ["markdown"],
  },
  "evolver.record-mistake": { functional: ["incidentId", "date"] },
  "evolver.evolve-dry-run": { functional: [] },
  "evolver.tool-library": {
    functional: ["mode", "tools[].id", "tools[].category", "tools[].status", "tools[].platforms[]", "tools[].updatedAt",
      "tools[].activeScriptCount", "tools[].hostStatus",
      "hosts[].hostId", "hosts[].os", "hosts[].hasEvolver", "hosts[].toolCount", "hosts[].updatedAt",
      "tool.id", "tool.schemaVersion", "tool.category", "tool.status", "tool.platforms[]", "tool.updatedAt", "tool.fingerprints.*",
      ...TOOL_SCRIPT_FUNCTIONAL,
      "hostStatuses[].hostId", "hostStatuses[].status", "hostStatuses[].hasEvolver",
      "candidates[].id", "candidates[].category", "candidates[].platforms[]", "candidates[].activeScriptCount",
      "candidates[].fingerprints.*", "candidates[].hostStatus[].hostId", "candidates[].hostStatus[].status",
      "host.hostId", "host.serverId", "host.os", "host.hasEvolver", "host.schemaVersion", "host.updatedAt",
      "host.tools[].toolId", "host.tools[].status", "host.tools[].recordedByHost", "host.tools[].verifiedAt"],
    content: ["playbook", ...TOOL_SCRIPT_CONTENT],
  },
  // Agent tool surfaces reuse the RPC classification of their underlying bridge call.
  "tool:lookup": { functional: ["query", "matches[].id", "matches[].kind", "matches[].path", "matches[].scope"] },
};

const DEFAULT_RULES: Rules = { functional: F_RUN };

function matchesPattern(pattern: string, path: string): boolean {
  if (pattern.endsWith(".*")) {
    const base = pattern.slice(0, -2);
    return path === base || path.startsWith(base + ".") || path.startsWith(base + "[");
  }
  return path === pattern;
}

function policyFor(rules: Rules, path: string[]): "functional" | "content" | "text" {
  const joined = path.join(".");
  if (rules.functional.some(pattern => matchesPattern(pattern, joined))) return "functional";
  if ((rules.content ?? []).some(pattern => matchesPattern(pattern, joined))) return "content";
  return "text";
}

function walk(value: unknown, path: string[], rules: Rules, opts: BridgeOpts): unknown {
  if (typeof value === "string") {
    const policy = policyFor(rules, path);
    if (policy === "functional") return value;
    return policy === "content" ? cleanBridgeContent(value, opts) : cleanBridgeDetail(value, opts);
  }
  if (Array.isArray(value)) {
    const base = path.length > 0 ? path[path.length - 1]! : "";
    const elementPath = [...path.slice(0, -1), base + "[]"];
    return value.map(item => walk(item, elementPath, rules, opts));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = walk(item, [...path, key], rules, opts);
    }
    return out;
  }
  return value;
}

/** Sanitize a bridge result by field purpose before it leaves the server boundary. */
export function sanitizeForRpc<T>(name: string, value: T, opts: BridgeOpts): T {
  return walk(value, [], RULES[name] ?? DEFAULT_RULES, opts) as T;
}

/**
 * R2 supplement (dispatch 137-C): the client's message() (sections/common.tsx) displays
 * the message of a REJECTED RPC invoke verbatim. Return-value redaction alone is not
 * enough — every handler throw must also be sanitized at the server boundary. Wrap each
 * registration: rethrow a cleanBridgeDetail-sanitized Error (fixed Chinese guidance
 * passes through unchanged). Host-SDK input-validation errors happen before the handler
 * and are outside this guard (they carry field names/limits, not private values).
 */
export function guardRpcThrows<I, O>(
  readOpts: () => Promise<BridgeOpts>,
  handler: (input: I, ctx?: any) => Promise<O>,
): (input: I, ctx?: any) => Promise<O> {
  return async (input, ctx) => {
    try {
      return await handler(input, ctx);
    } catch (error) {
      const opts = await readOpts().catch(() => undefined);
      throw new Error(cleanBridgeDetail(error instanceof Error ? error.message : String(error), opts));
    }
  };
}
