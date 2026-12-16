/**
 * fix4-20261216 — the SINGLE authoritative credential-pattern contract
 * (CO-F8 + PK-F1 + PK-F7, audit-C §5 root cause 1).
 *
 * Before this module the collector redactor, the publish lint gate, the public
 * rollback-reason sanitizer and the push-check display layer each maintained
 * their own partial pattern sets, so a credential could slip through one gate
 * while another caught it. Every consumer now imports THIS file:
 *
 *   - src/collect/redactor.ts        (collection excerpts)
 *   - src/pack/lint-shared.ts        (SECRET_PATTERNS publish gate)
 *   - src/pack/publish.ts            (sanitizePublicRollbackReason)
 *   - src/pack/push-check.ts         (redactRemoteText display layer)
 *   - src/pack/project/sync.ts       (project rollback reason, via publish)
 *
 * Hard contract: ZERO external dependencies (node builtins only, and this file
 * uses none). Key-name coverage includes camelCase / snake_case / kebab-case
 * credential compounds (accessToken, client_secret, session-token, ...). The
 * assignment lookbehind is deliberately kept: arbitrary underscore-prefixed
 * lookalikes such as `sub_secret` or `non-token` are NOT credentials and must
 * stay untouched (guarded by test/v070-unattended-safety.test.ts); known
 * compounds like `client_secret` match from their first character instead.
 */

/**
 * Credential key-name vocabulary (case-insensitive; `[_-]?` joins cover
 * camelCase, snake_case and kebab-case). Longest compounds first so the
 * alternation prefers the full compound over a bare stem.
 */
export const SECRET_KEY_VOCAB = [
  "personal[_-]?access[_-]?token",
  "secret[_-]?access[_-]?key",
  "access[_-]?token",
  "refresh[_-]?token",
  "session[_-]?token",
  "client[_-]?secret",
  "auth[_-]?token",
  "id[_-]?token",
  "secret[_-]?key",
  "private[_-]?key",
  "api[_-]?key",
  "access[_-]?key",
  "password",
  "passwd",
  "pwd",
  "secret",
  "token",
  "authorization",
  "cookie",
  "credentials",
  "credential",
].join("|");

/** Full-key matcher for structured (JSON) keys: `accessToken`, `client_secret`, ... */
export const SECRET_KEY_RE = new RegExp("^(?:" + SECRET_KEY_VOCAB + ")$", "i");

/**
 * Plain-text assignment matcher (`key=value`, `key: value`, `--key=value`,
 * quoted keys/values, embedded arrays). The lookbehind prevents mid-word
 * matches (`non-token`, `sub_secret`); known compounds match from word start.
 */
export const SECRET_KEY_VALUE_RE = new RegExp(
  String.raw`(?<![\w"'-])(--)?(["']?)(${SECRET_KEY_VOCAB})\2([ \t]*[:=][ \t]*)(\[[^\]\r\n]*\]|"(?:\\[^\r\n]|[^"\\\r\n]){6,}"|'[^'\r\n]{6,}'|(?!\[)[^\s'"<>,;{}]{6,})`,
  "gi",
);

export interface SecretTokenPattern {
  code: string;
  regex: RegExp;
  label: string;
}

interface TokenDef {
  code: string;
  source: string;
  flags: string;
  label: string;
  /**
   * Optional redaction-only override. The lint gate flags the mere presence of
   * a credential (e.g. a truncated PEM with only a BEGIN header), while
   * redaction masks the whole secret body when it is complete.
   */
  redactSource?: string;
}

/**
 * Token-shaped credentials. One definition feeds both the lint gate
 * (non-global `.test`) and redaction (global `.replace`), so the two can
 * never drift apart again.
 */
const TOKEN_DEFS: TokenDef[] = [
  {
    code: "LEAK_PRIVATE_KEY",
    // Lint flags any private-key header, including a truncated PEM without END
    // (the pre-consolidation lint-shared semantics); redaction masks the full
    // BEGIN…END block via redactSource.
    source: String.raw`-----BEGIN [A-Z ]*PRIVATE KEY-----`,
    redactSource: String.raw`-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----`,
    flags: "g",
    label: "PEM private key",
  },
  {
    code: "LEAK_API_KEY",
    source: String.raw`\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}(?![A-Za-z0-9_-])`,
    flags: "g",
    label: "OpenAI-style API key",
  },
  {
    code: "LEAK_GH_TOKEN",
    source: String.raw`\bgh[pousr]_[A-Za-z0-9]{16,}\b`,
    flags: "g",
    label: "GitHub token",
  },
  {
    code: "LEAK_GITHUB_PAT",
    source: String.raw`\bgithub_pat_[A-Za-z0-9_]{20,}\b`,
    flags: "g",
    label: "GitHub fine-grained PAT",
  },
  {
    code: "LEAK_GITLAB_PAT",
    source: String.raw`\bglpat-[A-Za-z0-9_-]{16,}(?![A-Za-z0-9_-])`,
    flags: "g",
    label: "GitLab personal access token",
  },
  {
    code: "LEAK_AWS_KEY",
    source: String.raw`\bAKIA[0-9A-Z]{16}\b`,
    flags: "g",
    label: "AWS access key",
  },
  {
    code: "LEAK_SLACK_TOKEN",
    source: String.raw`\bxox[baprs]-[A-Za-z0-9-]{12,}(?![A-Za-z0-9-])`,
    flags: "g",
    label: "Slack token",
  },
  {
    code: "LEAK_SLACK_APP",
    source: String.raw`\bxapp-[A-Za-z0-9-]{12,}(?![A-Za-z0-9-])`,
    flags: "g",
    label: "Slack app-level token",
  },
  {
    code: "LEAK_BEARER",
    // No trailing \b: tokens may end in non-word chars (~ + =) at end of text;
    // the greedy class already consumes the whole token (v053 denylist fixture).
    source: String.raw`\bBearer\s+[A-Za-z0-9._~+/=-]{16,}(?![A-Za-z0-9._~+/=-])`,
    flags: "gi",
    label: "Bearer credential",
  },
  {
    code: "LEAK_BASIC_AUTH",
    source: String.raw`\bBasic\s+[A-Za-z0-9+/=]{12,}`,
    flags: "gi",
    label: "Basic auth credential",
  },
];

/** Lint-gate view: non-global regexes safe for repeated `.test`. */
export const SECRET_TOKEN_PATTERNS: ReadonlyArray<SecretTokenPattern> = TOKEN_DEFS.map(
  ({ code, source, flags, label }) => ({ code, regex: new RegExp(source, flags.replace("g", "")), label }),
);

/** Redaction view: fresh global regexes (never share lastIndex with the lint view). */
export function secretRedactRegexes(): RegExp[] {
  return TOKEN_DEFS.map(({ source, redactSource, flags }) =>
    new RegExp(redactSource ?? source, flags.includes("g") ? flags : flags + "g"));
}

/**
 * URL-embedded password: `scheme://user:PASSWORD@host`. Group 1 keeps the
 * scheme and username so callers can preserve the display shape; group 2 is
 * the secret password.
 */
export const URL_USERINFO_RE = /([a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:)([^/\s@]+)@/gi;

/** Long mixed-case/digit tokens (catch-all for unknown vendor formats). */
export const HIGH_ENTROPY_TOKEN_RE = /\b(?=[A-Za-z0-9_-]{32,}\b)(?=.*[a-z])(?=.*[A-Z])(?=.*\d)[A-Za-z0-9_-]{32,}\b/g;

/**
 * Apply every shared token pattern to `text`, replacing each secret with
 * `label(secret)`. URL userinfo keeps `scheme://user:` and masks only the
 * password. Deterministic: identical input yields identical output for a
 * deterministic `label`.
 */
export function redactSecretTokens(text: string, label: (secret: string) => string): string {
  let out = text;
  for (const re of secretRedactRegexes()) out = out.replace(re, (match) => label(match));
  out = out.replace(URL_USERINFO_RE, (_full, prefix: string, password: string) => prefix + label(password) + "@");
  out = out.replace(HIGH_ENTROPY_TOKEN_RE, (match) => label(match));
  return out;
}

/** True when `text` contains any shared token-shaped credential. */
export function containsSecretToken(text: string): boolean {
  return SECRET_TOKEN_PATTERNS.some(({ regex }) => regex.test(text)) ||
    new RegExp(URL_USERINFO_RE.source, URL_USERINFO_RE.flags.replace("g", "")).test(text);
}
