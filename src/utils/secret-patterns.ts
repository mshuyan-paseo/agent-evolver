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
 * URL userinfo, high-entropy runs). ZERO external dependencies.
 */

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

// WHATWG removes ASCII tab/CR/LF before parsing. The runtime authority scanner
// (findUrlCredentialSpans below) is the SINGLE source of truth for URL-embedded credentials:
// the last `@` in the authority splits userinfo from host, the first `:` inside userinfo splits
// username/password. 240-G-qwen 根治1: the exported URL_USERINFO_RE is no longer a parallel
// hand-written ~500-char regex; it is a RegExp subclass whose every matching operation delegates
// to findUrlCredentialSpans, so the exported view and runtime contains/redact/lint/collector can
// never diverge again (backslash passwords, trailing raw spaces and pseudo-hosts included).
const URL_CONTROL_CHARS = /[\t\r\n]/g;

/**
 * 240-G-qwen r2 修复引入F1: a REAL, valid compatibility pattern passed to `super()` so that standard
 * RegExp clones — `new RegExp(URL_USERINFO_RE)` and `new RegExp(URL_USERINFO_RE.source, flags)` —
 * genuinely match standard/common credential URLs instead of silently never matching an inert marker.
 * The exported instance itself still delegates every operation to findUrlCredentialSpans (the single
 * runtime authority); this source is only the native-clone compatibility view.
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
function expandUrlUserinfoReplacement(replacement: string, text: string, span: UrlCredentialSpan, full: string, prefix: string, password: string): string {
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
      // O1: two-digit `$01`/`$02` expand to capture groups 1/2 exactly like a native RegExp.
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
 * Single-source-of-truth URL userinfo matcher (240-G-qwen 根治1). Every operation delegates to the
 * runtime authority scanner findUrlCredentialSpans, guaranteeing 100% agreement with
 * contains/redact/lint/collector. match[0] is the credential span `scheme://user:password@`
 * (through the `@`, host excluded — exactly the span redaction replaces); match[1] is the prefix
 * `scheme://user:`; match[2] is the complete secret password. `instanceof RegExp` holds and the
 * global/sticky `lastIndex` reset/advance semantics match a native RegExp.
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
    // O1: a failed global OR sticky match resets lastIndex to 0 (native RegExpBuiltinExec).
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
    // O1: sticky search only attempts a match at position 0 (String.search resets lastIndex to 0).
    if (this.sticky) return spans.some((span) => span.start === 0) ? 0 : -1;
    return spans.length > 0 ? spans[0]!.start : -1;
  }
  override [Symbol.replace](input: string, replacement: string | ((substring: string, ...args: any[]) => string)): string {
    const text = String(input);
    // O1: a global replace starts from 0 and leaves lastIndex = 0 (native semantics).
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
    // O1: matchAll honours the initial lastIndex, skipping spans that start before it.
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

/** Exported direct-matcher view (global, case-insensitive) delegating to findUrlCredentialSpans. Its
 * `.source` is a real compatibility pattern so standard RegExp clones match credentials (F1). */
export const URL_USERINFO_RE = new UrlUserinfoRegExp(URL_USERINFO_COMPAT_SOURCE, "gi");

/** Present userinfo in canonical `scheme://username:` shape without split controls. */
function canonicalUrlUserinfoPrefix(prefix: string): string {
  const compact = prefix.replace(URL_CONTROL_CHARS, "");
  const special = /^([A-Za-z][A-Za-z0-9+.-]*):[\/\\]*(.*)$/s.exec(compact);
  if (special && /^(?:https?|wss?|ftp|file)$/i.test(special[1]!)) return `${special[1]}://${special[2]!}`;
  const hierarchical = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/(.*)$/s.exec(compact);
  return hierarchical ? `${hierarchical[1]}://${hierarchical[2]!}` : prefix;
}

const URL_TEXT_TERMINATOR = /[\s"<>\u2026]/;

const compactAuthority = (authoritySoFar: string): string => authoritySoFar.replace(URL_CONTROL_CHARS, "");

function closedAuthorityPrefix(authoritySoFar: string): boolean {
  const compact = compactAuthority(authoritySoFar);
  if (!compact) return false;
  if (compact.includes("@") || compact.includes("]") || compact.includes(".")) return true;
  const colon = compact.lastIndexOf(":");
  if (colon < 0) return false;
  const suffix = compact.slice(colon + 1);
  return suffix.length > 0 && /^\d+$/.test(suffix);
}

/**
 * The prefix is already inside an unclosed userinfo password. A first colon is the
 * username/password separator; `@` before that colon is part of a username containing `@`, while
 * an `@` after it already closed the userinfo. Numeric-leading values are still passwords until
 * the final candidate classifier proves a complete `host:port` + independent e-mail false positive.
 */
function authorityPasswordStage(authoritySoFar: string): boolean {
  const compact = compactAuthority(authoritySoFar);
  if (!compact || compact.includes("]")) return false;
  const colon = compact.indexOf(":");
  if (colon < 0) return false;
  const firstAt = compact.indexOf("@");
  if (firstAt >= 0 && firstAt > colon) return false;
  return true;
}

/**
 * Read the raw host candidate after an `@` up to authority/punctuation boundaries and validate it
 * with Node's native WHATWG URL parser. This deliberately accepts IDN (for example `例え.jp`),
 * percent-encoded hosts (`%67ithub.com`), underscore hosts (`_git.example`) and `[IPv6]` while
 * rejecting empty/obviously-punctuation fake hosts or invalid percent escapes.
 */
function readCredentialHostToken(text: string, start: number): string | null {
  let i = start;
  if (i >= text.length) return null;
  let token: string;
  if (text[i] === "[") {
    const close = text.indexOf("]", i + 1);
    if (close < 0) return null;
    token = text.slice(i, close + 1);
  } else {
    const hostStart = i;
    while (i < text.length && !/[:/?#@\\\s"'<>()\[\]{},;\u2026]/.test(text[i]!)) i += 1;
    token = text.slice(hostStart, i);
  }
  if (!token) return null;
  const maskedPercent = token.replace(/%[0-9A-Fa-f]{2}/g, "A");
  if (!/[A-Za-z0-9]|[^\x00-\x7F]/.test(maskedPercent)) return null;
  // 240-G-qwen r2 必修G: strip an RFC 6874 zone-id (`%25eth0` / `%eth0`) before WHATWG validation,
  // which rejects it, but keep the full original token as the host. `[aaa%25zzz]` still fails because
  // the zone-less body is not a valid IPv6 literal.
  const validateToken = token.startsWith("[")
    ? token.replace(/(?:%25|%)[A-Za-z0-9._-]+\]$/, "]")
    : token;
  try {
    const parsed = new URL("http://" + validateToken);
    if (!parsed.hostname) return null;
    const normalized = parsed.hostname.replace(/^\[|\]$/g, "");
    if (!/[A-Za-z0-9]|[^\x00-\x7F]/.test(normalized)) return null;
    return token;
  } catch {
    return null;
  }
}

function isValidCredentialHostAt(text: string, start: number): boolean {
  return readCredentialHostToken(text, start) !== null;
}

const HOSTLIKE_PREFIX_RE = /^(?:[A-Za-z0-9_](?:[A-Za-z0-9_-]*[A-Za-z0-9_])?\.)+[A-Za-z0-9_](?:[A-Za-z0-9_-]*[A-Za-z0-9_])?$/;
const HOSTLIKE_PORT_PREFIX_RE = /^(?:[^@\s]+@)?(?:[A-Za-z0-9_](?:[A-Za-z0-9_-]*[A-Za-z0-9_])?\.)+[A-Za-z0-9_](?:[A-Za-z0-9_-]*[A-Za-z0-9_])?$/;

/**
 * Distinguish real numeric-leading passwords from `host:port` followed by prose/mention or an
 * independent e-mail. 240-G-qwen 根治2 — the single runtime authority applies three explicit
 * semantic boundaries (the exported regex delegates here, so both engines always agree):
 *  1. An authority whose `@host` continues directly into `/path`, `?query`, `#hash` or `:port`
 *     (afterHost, WHATWG control gaps tolerated) is a complete credential URL — never prose.
 *  2. Sentence punctuation glued directly to password characters (no whitespace separator) is a
 *     real password; only punctuation FOLLOWED BY whitespace can open a prose delimiter.
 *  3. A dotted host-like prefix + valid port (1..65535) followed by PURE whitespace and a bare
 *     `@token` with no path is an independent mention/host, not a credential.
 * Only a dotted host-like prefix, a pure valid port and a sentence delimiter followed by multiple
 * words / a direct public e-mail / a single-label mention are rejected as false positives.
 */
function isHostPortProseFalsePositive(userinfoRaw: string, hostToken: string | null, afterHost: string): boolean {
  const tail = afterHost.replace(/^[\t\r\n]+/, "");
  if (/^[/?#]/.test(tail) || /^:[0-9]/.test(tail)) return false;
  const firstColon = userinfoRaw.indexOf(":");
  if (firstColon < 0) return false;
  const rawPrefix = userinfoRaw.slice(0, firstColon);
  const prefix = rawPrefix.replace(URL_CONTROL_CHARS, "");
  if (!HOSTLIKE_PREFIX_RE.test(prefix) && !HOSTLIKE_PORT_PREFIX_RE.test(prefix)) return false;
  const postColon = userinfoRaw.slice(firstColon + 1);
  if (postColon.includes("@")) return false;
  const portMatch = /^(\d{1,5})([\s\S]*)$/.exec(postColon);
  if (!portMatch) return false;
  if (Number(portMatch[1]!) > 65535) return false;
  let rest = portMatch[2]!;
  if (rest.length === 0) return false;
  if (/^[,;.:]/.test(rest)) {
    const afterPunctuation = rest.slice(1);
    if (!/^[\t\r\n ]/.test(afterPunctuation)) return false;
    rest = afterPunctuation;
  }
  if (!/^[\t\r\n ]/.test(rest)) return false;
  const trimmed = rest.replace(/^[\t\r\n ]+/, "");
  if (trimmed.length === 0) return hostToken !== null;
  if (/[\t\r\n ]/.test(trimmed)) return true;
  const singleLabelAfterNewline = /[\r\n]/.test(rest) && hostToken !== null && !/[.:[\]]/.test(hostToken) && hostToken.toLowerCase() !== "localhost";
  if (singleLabelAfterNewline) return true;
  if (!/[\r\n]/.test(rest) && hostToken !== null) {
    const localOrIpHost = hostToken.toLowerCase() === "localhost" || hostToken.startsWith("[") || /^[0-9.]+$/.test(hostToken);
    if (!localOrIpHost) return true;
  }
  return false;
}

/** Same restricted CR/LF continuation rule as cleanDetail for ordinary mentions; r4 additionally
 * permits `@<valid-host>` right after the break whenever the prefix is already an unclosed
 * userinfo password (including dotted/@ usernames). */
function lineBreakContinuesUrlUserinfo(text: string, pos: number, special: boolean, authoritySoFar: string): boolean {
  let i = pos;
  while (i < text.length && (text[i] === "\t" || text[i] === "\r" || text[i] === "\n")) i += 1;
  if (i >= text.length) return false;
  if (text[i] === "@") {
    return authorityPasswordStage(authoritySoFar) && isValidCredentialHostAt(text, i + 1);
  }
  const firstNonControl = i;
  let colonIndex = -1;
  for (; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === "\t" || ch === "\r" || ch === "\n") continue;
    if (ch === "@") {
      if (isValidCredentialHostAt(text, i + 1)) {
        if (authorityPasswordStage(authoritySoFar)) return true;
        if (colonIndex >= 0) {
          const afterColon = text.slice(colonIndex + 1, i).replace(URL_CONTROL_CHARS, "");
          if (afterColon.length > 0 && /^\d+$/.test(afterColon)) return false;
          if (colonIndex === firstNonControl) {
            const compact = compactAuthority(authoritySoFar);
            return compact.length > 0 && !compact.includes("]") && !compact.includes(":");
          }
          return !closedAuthorityPrefix(authoritySoFar);
        }
        return false;
      }
      continue;
    }
    if (ch === "/" || ch === "?" || ch === "#" || (special && ch === "\\") || URL_TEXT_TERMINATOR.test(ch)) return false;
    if (ch === ":" && colonIndex < 0) colonIndex = i;
  }
  return false;
}

/** Controlled same-line probe for legal userinfo characters (raw space, quote, <, >, …) inside
 * an unclosed password: only continue across such a character when a later `@` on the same
 * physical line is followed by a valid host. Never crosses CR/LF or JSON structural boundaries. */
function controlledUserinfoContinuation(text: string, pos: number, authorityStart: number): boolean {
  const prefix = compactAuthority(text.slice(authorityStart, pos));
  if (!authorityPasswordStage(prefix)) return false;
  const ch = text[pos]!;
  if (ch === '"') {
    const next = text[pos + 1] ?? "";
    if (next === "" || /[\s,}\]]/.test(next)) return false;
  }
  for (let i = pos; i < text.length; i += 1) {
    const current = text[i]!;
    if (current === "\r" || current === "\n" || current === "{" || current === "}" || current === "[" || current === "]") return false;
    if (current === '"') {
      const next = text[i + 1] ?? "";
      if (next === "" || /[\s,}\]]/.test(next)) return false;
    }
    if (current === "@" && isValidCredentialHostAt(text, i + 1)) return true;
  }
  return false;
}

/**
 * Serialized JSON password containing an escaped double quote (`\"`). Only an odd run of
 * backslashes before the quote escapes it; an even run leaves an unescaped JSON closing quote and
 * therefore terminates the candidate. The probe stays on the same physical line and stops at
 * structural braces/brackets or an unescaped quote, so it can never cross a JSON field boundary.
 */
function controlledJsonEscapedQuoteContinuation(text: string, pos: number, runLength: number, authorityStart: number): boolean {
  const prefix = compactAuthority(text.slice(authorityStart, pos));
  if (!authorityPasswordStage(prefix)) return false;
  let i = pos + runLength + 1;
  for (; i < text.length; i += 1) {
    const current = text[i]!;
    if (current === "\r" || current === "\n" || current === "{" || current === "}" || current === "[" || current === "]") return false;
    if (current === '"') return false;
    if (current === "\\") {
      let runEnd = i;
      while (runEnd < text.length && text[runEnd] === "\\") runEnd += 1;
      const innerRun = runEnd - i;
      if (text[runEnd] === '"') {
        if (innerRun % 2 === 0) return false;
        i = runEnd;
        continue;
      }
      i = runEnd - 1;
      continue;
    }
    if (current === "@" && isValidCredentialHostAt(text, i + 1)) return true;
  }
  return false;
}

interface UrlCredentialSpan {
  start: number;
  prefixEnd: number;
  passwordEnd: number;
  end: number;
}

/**
 * 240-G-qwen r2 必修F: an unclosed password may legitimately contain the authority/path separators
 * `/ ? #` (and, for special schemes, `\`). From just after such a separator, probe right on the same
 * physical line for an `@<valid host>` without crossing whitespace, line ends or JSON structural
 * boundaries; backslash runs obey the JSON `\"` odd/even escape parity so an unescaped closing quote
 * still terminates the candidate. A hit means the separator is part of the password, not a terminator.
 */
function controlledSeparatorContinuation(text: string, pos: number, authorityStart: number): boolean {
  const prefix = compactAuthority(text.slice(authorityStart, pos));
  if (!authorityPasswordStage(prefix)) return false;
  let i = pos;
  while (i < text.length) {
    const c = text[i]!;
    if (c === "\r" || c === "\n" || c === " " || c === "\t") return false;
    if (c === "{" || c === "}" || c === "[" || c === "]") return false;
    if (c === "\\") {
      let runEnd = i;
      while (runEnd < text.length && text[runEnd] === "\\") runEnd += 1;
      const run = runEnd - i;
      if (text[runEnd] === '"') {
        if (run % 2 === 0) return false;   // unescaped JSON closing quote
        i = runEnd + 1;                     // escaped quote stays inside the password
        continue;
      }
      i = runEnd;                           // backslash run is password content
      continue;
    }
    if (c === '"') return false;
    if (c === "@" && isValidCredentialHostAt(text, i + 1)) return true;
    i += 1;
  }
  return false;
}

/**
 * 240-G-qwen r2 建议J: strict O(n) scheme-start discovery. Scan once for `:` and, for each, walk left
 * a BOUNDED number of characters (schemes are short) validating scheme letters/digits/`+.-` with
 * optional tab/CR/LF gaps. Long control-gap runs WITHOUT a colon cost a single linear pass instead of
 * the former per-position backtracking regex (which was O(n²)).
 */
function findSchemeStartsLinear(text: string): Array<{ index: number; schemeRaw: string; colonEnd: number }> {
  const out: Array<{ index: number; schemeRaw: string; colonEnd: number }> = [];
  const n = text.length;
  const isCtrl = (c: string): boolean => c === "\t" || c === "\r" || c === "\n";
  const isScheme = (c: string): boolean => /[A-Za-z0-9+.-]/.test(c);
  for (let i = 0; i < n; i += 1) {
    if (text[i] !== ":") continue;
    let j = i - 1;
    let budget = 64;
    while (j >= 0 && budget > 0 && isCtrl(text[j]!)) { j -= 1; budget -= 1; }
    if (j < 0 || !isScheme(text[j]!)) continue;
    const last = j;
    let k = j;
    while (k >= 0 && budget > 0) {
      const c = text[k]!;
      if (isScheme(c) || isCtrl(c)) { k -= 1; budget -= 1; } else break;
    }
    let start = k + 1;
    while (start <= last && isCtrl(text[start]!)) start += 1;
    if (start > last || !/[A-Za-z]/.test(text[start]!)) continue;
    if (start > 0 && /[A-Za-z0-9+._-]/.test(text[start - 1]!)) continue;
    out.push({ index: start, schemeRaw: text.slice(start, i + 1), colonEnd: i + 1 });
  }
  return out;
}

function findUrlCredentialSpans(text: string): UrlCredentialSpan[] {
  const spans: UrlCredentialSpan[] = [];
  let cursor = 0;
  for (const { index, schemeRaw: rawScheme, colonEnd } of findSchemeStartsLinear(text)) {
    if (index < cursor) continue;
    const scheme = rawScheme.replace(URL_CONTROL_CHARS, "").slice(0, -1).toLowerCase();
    const special = /^(?:ftp|file|https?|wss?)$/.test(scheme);
    let pos = colonEnd;
    if (special) {
      while (pos < text.length && /[\/\\\t\r\n]/.test(text[pos]!)) pos += 1;
    } else {
      while (pos < text.length && /[\t\r\n]/.test(text[pos]!)) pos += 1;
      if (text[pos] !== "/") continue;
      pos += 1;
      while (pos < text.length && /[\t\r\n]/.test(text[pos]!)) pos += 1;
      if (text[pos] !== "/") continue;
      pos += 1;
      while (pos < text.length && /[\t\r\n]/.test(text[pos]!)) pos += 1;
    }
    const authorityStart = pos;
    let end = authorityStart;
    while (end < text.length) {
      const ch = text[end]!;
      if (ch === "\t") { end += 1; continue; }
      if (ch === "\r" || ch === "\n") {
        if (lineBreakContinuesUrlUserinfo(text, end, special, text.slice(authorityStart, end))) { end += 1; continue; }
        break;
      }
      if (special && ch === "\\") {
        let runEnd = end;
        while (runEnd < text.length && text[runEnd] === "\\") runEnd += 1;
        const runLength = runEnd - end;
        if (text[runEnd] === '"' && runLength % 2 === 1 &&
            controlledJsonEscapedQuoteContinuation(text, end, runLength, authorityStart)) {
          end = runEnd + 1;
          continue;
        }
        // 必修F: a backslash run inside an unclosed password may continue to an @<valid host>.
        if (controlledSeparatorContinuation(text, runEnd, authorityStart)) {
          end = runEnd;
          continue;
        }
        break;
      }
      if (ch === "/" || ch === "?" || ch === "#") {
        // 必修F: these separators can be part of an unclosed password that continues to @<valid host>.
        if (controlledSeparatorContinuation(text, end + 1, authorityStart)) {
          end += 1;
          continue;
        }
        break;
      }
      if (URL_TEXT_TERMINATOR.test(ch)) {
        if (controlledUserinfoContinuation(text, end, authorityStart)) { end += 1; continue; }
        break;
      }
      end += 1;
    }
    cursor = Math.max(cursor, end);
    const authorityRaw = text.slice(authorityStart, end);
    const lastAt = authorityRaw.lastIndexOf("@");
    if (lastAt <= 0) continue;
    const hostToken = readCredentialHostToken(authorityRaw, lastAt + 1);
    if (hostToken === null) continue;
    const userinfoRaw = authorityRaw.slice(0, lastAt);
    // 240-G-qwen 根治2: the text directly after the host decides whether this authority continues
    // into a real URL path/query/fragment/port (credential) or ends at prose/mention (negative).
    const hostEnd = authorityStart + lastAt + 1 + hostToken.length;
    if (isHostPortProseFalsePositive(userinfoRaw, hostToken, text.slice(hostEnd, hostEnd + 32))) continue;
    const colon = userinfoRaw.indexOf(":");
    if (colon < 0) continue;
    const passwordRaw = userinfoRaw.slice(colon + 1);
    if (passwordRaw.replace(URL_CONTROL_CHARS, "").length === 0) continue;
    spans.push({
      start: index,
      prefixEnd: authorityStart + colon + 1,
      passwordEnd: authorityStart + lastAt,
      end: authorityStart + lastAt + 1,
    });
  }
  return spans;
}

/** True when text carries any WHATWG-shaped URL with a non-empty userinfo password. */
export function containsUrlCredential(text: string): boolean {
  return findUrlCredentialSpans(text).length > 0;
}

function redactUrlCredentials(text: string, label: (secret: string) => string): string {
  const spans = findUrlCredentialSpans(text);
  if (spans.length === 0) return text;
  let out = "";
  let cursor = 0;
  for (const span of spans) {
    if (span.start < cursor) continue;
    out += text.slice(cursor, span.start);
    const prefix = text.slice(span.start, span.prefixEnd);
    const password = text.slice(span.prefixEnd, span.passwordEnd);
    out += canonicalUrlUserinfoPrefix(prefix) + label(password) + "@";
    cursor = span.end;
  }
  return out + text.slice(cursor);
}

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
  out = redactUrlCredentials(out, label);
  out = out.replace(HIGH_ENTROPY_TOKEN_RE, (match) => label(match));
  return out;
}

/** True when `text` contains any shared token-shaped credential. */
export function containsSecretToken(text: string): boolean {
  return SECRET_TOKEN_PATTERNS.some(({ regex }) => regex.test(text)) ||
    containsUrlCredential(text);
}
