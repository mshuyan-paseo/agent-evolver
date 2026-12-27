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
 * Dispatch 146: key-name sensitivity is no longer defined here. The collector
 * asks the shared master (`isSensitiveKeyName` in the generated copy of
 * `private-text-redaction.ts`); this module keeps only the token-shaped lint
 * patterns and deterministic token redaction (PEM, provider tokens, Bearer/Basic,
 * URL credential/query policy delegated to `src/utils/url-credential-policy.ts`,
 * high-entropy runs). ZERO external dependencies.
 */
import {
  containsUrlSecret,
  findUrlCredentialSpans,
  scanUrlCredentials,
  type UrlCredentialSpan,
} from "./url-credential-policy.js";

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
 * Compatibility pattern passed to `super()` so standard RegExp clones —
 * `new RegExp(URL_USERINFO_RE)` and `new RegExp(URL_USERINFO_RE.source, flags)` —
 * match common credential URLs while the exported instance delegates every operation
 * to the single authoritative default-deny scanner (`src/utils/url-credential-policy.ts`).
 */
const URL_USERINFO_COMPAT_SOURCE = String.raw`(?<![A-Za-z0-9+._-])[A-Za-z][A-Za-z0-9+.-]*:[\/\\\t\r\n]*[^\s/?#@:]+:[^\s/?#@]*@[^\s/?#]+`;

function urlUserinfoMatchArray(text: string, span: UrlCredentialSpan): RegExpExecArray {
  const result = [
    text.slice(span.start, span.end),
    text.slice(span.start, span.prefixEnd),
    text.slice(span.prefixEnd, span.passwordEnd),
  ] as unknown as RegExpExecArray;
  result.index = span.start;
  result.input = text;
  result.groups = undefined;
  return result;
}

/** String.replace-style `$` expansion for the two capture groups (prefix=1, password=2). */
function expandUrlUserinfoReplacement(
  replacement: string,
  text: string,
  span: UrlCredentialSpan,
  full: string,
  prefix: string,
  password: string,
): string {
  let out = "";
  for (let i = 0; i < replacement.length; i += 1) {
    const ch = replacement[i]!;
    if (ch !== "$" || i + 1 >= replacement.length) { out += ch; continue; }
    const next = replacement[i + 1]!;
    if (next === "$") { out += "$"; i += 1; continue; }
    if (next === "&") { out += full; i += 1; continue; }
    if (next === "`") { out += text.slice(0, span.start); i += 1; continue; }
    if (next === "'") { out += text.slice(span.end); i += 1; continue; }
    if (next === "0") {
      const d = replacement[i + 2];
      if (d === "1" || d === "2") { out += d === "1" ? prefix : password; i += 2; continue; }
    }
    if (next >= "1" && next <= "9") {
      const after = replacement[i + 2];
      const twoDigit = after !== undefined && after >= "0" && after <= "9" ? Number(next + after) : NaN;
      if (twoDigit === 1 || twoDigit === 2) { out += twoDigit === 1 ? prefix : password; i += 2; continue; }
      const oneDigit = Number(next);
      if (oneDigit === 1 || oneDigit === 2) { out += oneDigit === 1 ? prefix : password; i += 1; continue; }
    }
    out += ch;
  }
  return out;
}

/**
 * Single-source-of-truth URL credential matcher delegating every operation to
 * `findUrlCredentialSpans` in `src/utils/url-credential-policy.ts`.
 */
export class UrlUserinfoRegExp extends RegExp {
  constructor(pattern: string | RegExp = URL_USERINFO_COMPAT_SOURCE, flags = "gi") {
    super(typeof pattern === "string" ? pattern : pattern.source, flags);
  }
  override exec(input: string): RegExpExecArray | null {
    const text = String(input);
    const spans = findUrlCredentialSpans(text);
    const from = this.global || this.sticky ? this.lastIndex : 0;
    const span = spans.find((candidate) => (this.sticky ? candidate.start === from : candidate.start >= from));
    if (!span) { if (this.global || this.sticky) this.lastIndex = 0; return null; }
    if (this.global || this.sticky) this.lastIndex = span.end;
    return urlUserinfoMatchArray(text, span);
  }
  override test(input: string): boolean {
    return this.exec(input) !== null;
  }
  override [Symbol.match](input: string): RegExpMatchArray | null {
    const text = String(input);
    if (!this.global) return this.exec(text);
    this.lastIndex = 0;
    const spans = findUrlCredentialSpans(text);
    if (spans.length === 0) return null;
    return spans.map((span) => text.slice(span.start, span.end)) as RegExpMatchArray;
  }
  override [Symbol.search](input: string): number {
    const spans = findUrlCredentialSpans(String(input));
    if (this.sticky) return spans.some((span) => span.start === 0) ? 0 : -1;
    return spans.length > 0 ? spans[0]!.start : -1;
  }
  override [Symbol.replace](
    input: string,
    replacement: string | ((substring: string, ...args: any[]) => string),
  ): string {
    const text = String(input);
    if (this.global) this.lastIndex = 0;
    const spans = findUrlCredentialSpans(text);
    const active = this.global ? spans : spans.slice(0, 1);
    if (active.length === 0) return text;
    let out = "";
    let cursor = 0;
    for (const span of active) {
      out += text.slice(cursor, span.start);
      const full = text.slice(span.start, span.end);
      const prefix = text.slice(span.start, span.prefixEnd);
      const password = text.slice(span.prefixEnd, span.passwordEnd);
      out += typeof replacement === "function"
        ? String(replacement(full, prefix, password, span.start, text))
        : expandUrlUserinfoReplacement(String(replacement), text, span, full, prefix, password);
      cursor = span.end;
    }
    return out + text.slice(cursor);
  }
  override [Symbol.matchAll](input: string): RegExpStringIterator<RegExpMatchArray> {
    if (!this.global) throw new TypeError("UrlUserinfoRegExp[Symbol.matchAll] requires the global flag");
    const text = String(input);
    const from = this.lastIndex;
    const spans = findUrlCredentialSpans(text).filter((span) => span.start >= from);
    let index = 0;
    return ({
      [Symbol.iterator]() { return this; },
      next(): IteratorResult<RegExpMatchArray> {
        if (index >= spans.length) return { done: true, value: undefined as never };
        const span = spans[index]!;
        index += 1;
        return { done: false, value: urlUserinfoMatchArray(text, span) };
      },
      [Symbol.dispose]() { /* nothing to release: spans are a plain snapshot */ },
      get [Symbol.toStringTag]() { return "RegExp String Iterator"; },
    }) as unknown as RegExpStringIterator<RegExpMatchArray>;
  }
}

/** Exported direct-matcher view (global, case-insensitive) delegating to `findUrlCredentialSpans`. */
export const URL_USERINFO_RE = new UrlUserinfoRegExp(URL_USERINFO_COMPAT_SOURCE, "gi");

/** True when text carries any URL credential or sensitive URL query parameter under the default-deny policy. */
export function containsUrlCredential(text: string): boolean {
  return containsUrlSecret(text);
}

/** Long mixed-case/digit tokens (catch-all for unknown vendor formats). */
export const HIGH_ENTROPY_TOKEN_RE = /\b(?=[A-Za-z0-9_-]{32,}\b)(?=.*[a-z])(?=.*[A-Z])(?=.*\d)[A-Za-z0-9_-]{32,}\b/g;

/**
 * Apply every shared token pattern and the default-deny URL credential/query policy
 * to `text`, replacing each secret with `label(secret)`. Deterministic: identical
 * input yields identical output for a deterministic `label`.
 */
export function redactSecretTokens(text: string, label: (secret: string) => string): string {
  let out = scanUrlCredentials(text, label).text;
  for (const re of secretRedactRegexes()) out = out.replace(re, (match) => label(match));
  out = out.replace(HIGH_ENTROPY_TOKEN_RE, (match) => label(match));
  return out;
}

/** True when `text` contains any shared token-shaped credential or URL credential/query secret. */
export function containsSecretToken(text: string): boolean {
  return SECRET_TOKEN_PATTERNS.some(({ regex }) => regex.test(text)) ||
    containsUrlSecret(text);
}
