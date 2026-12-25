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

// WHATWG removes ASCII tab/CR/LF before parsing. Special schemes additionally accept zero, one or
// many `/` or `\` after the colon before the authority; any legal scheme may carry control gaps
// between its letters/colon and, for hierarchical non-special schemes, between the two `/` chars.
// 240-G-r3必修-2/3: runtime redaction/contains/lint use an authority scanner (last `@` splits
// userinfo from host; first `:` inside userinfo splits username/password) so `@` in either part is
// handled per WHATWG. URL_USERINFO_RE remains the exported direct-matcher view of the same rules.
const URL_CONTROL_GAP = String.raw`[\t\r\n]*`;
const URL_CONTROL_CHARS = /[\t\r\n]/g;
const withUrlControlGaps = (word: string): string => [...word].map((letter) => letter + URL_CONTROL_GAP).join("");
const URL_SPECIAL_SCHEME_SOURCE = [
  `${withUrlControlGaps("http")}s?${URL_CONTROL_GAP}:`,
  `${withUrlControlGaps("ws")}s?${URL_CONTROL_GAP}:`,
  `${withUrlControlGaps("ftp")}:`,
  `${withUrlControlGaps("file")}:`,
].join("|");
const URL_ANY_SCHEME_SOURCE = String.raw`[A-Za-z](?:[\t\r\n]*[A-Za-z0-9+.-])*[\t\r\n]*:`;
const URL_HIERARCHICAL_PREFIX_SOURCE = String.raw`${URL_ANY_SCHEME_SOURCE}${URL_CONTROL_GAP}\/${URL_CONTROL_GAP}\/${URL_CONTROL_GAP}`;
const URL_USERINFO_PREFIX_SOURCE = String.raw`(?:(?:${URL_SPECIAL_SCHEME_SOURCE})[\/\\\t\r\n]*|${URL_HIERARCHICAL_PREFIX_SOURCE})`;
const URL_USERNAME_NOCTRL_SOURCE = String.raw`(?:[^/\s:@\"{},]|[@])+`;
const URL_USERNAME_SIMPLE_CTRL_SOURCE = String.raw`(?:[A-Za-z0-9_~%+-]|[\t\r\n])+`;
const URL_USERNAME_TRAILING_CTRL_SOURCE = String.raw`[A-Za-z0-9._@~%+-]+[\t\r\n]+`;
// 240-G-r4: quotes and raw ASCII spaces are legal WHATWG userinfo characters. A raw space or
// quote is accepted only when an `@` follows on the same physical line (no newline/blank-line
// cross), and a quote immediately followed by JSON closing punctuation is never consumed.
const URL_PASSWORD_UNIT_SOURCE = String.raw`(?:[^/\s"\\]|[\t\r\n]|(?:[\\][\\])*[\\]"(?=[^\r\n]*@)|(?![0-9]*[\t\r\n][0-9\t\r\n]*@)"(?=[^\r\n]*@)(?![\t\r ]*[,}\]])|(?![0-9]*[ \t][0-9 \t]*@) (?=[^\r\n]*@))+`;
const URL_HOST_UNIT_SOURCE = String.raw`(?:[A-Za-z0-9_-]|%[0-9A-Fa-f]{2}|[^\x00-\x7F])`;
const URL_CREDENTIAL_HOST_SOURCE = String.raw`(?:\[[0-9A-Fa-f:.]+\]|${URL_HOST_UNIT_SOURCE}+(?:\.${URL_HOST_UNIT_SOURCE}+)*\.?)(?::[0-9]{1,5})?`;
const URL_HOSTLIKE_PORT_PREFIX_SOURCE = String.raw`(?:[A-Za-z0-9_](?:[A-Za-z0-9_-]*[A-Za-z0-9_])?\.)+[A-Za-z0-9_](?:[A-Za-z0-9_-]*[A-Za-z0-9_])?`;
const URL_VALID_PORT_SOURCE = String.raw`(?:6553[0-5]|655[0-2][0-9]|65[0-4][0-9]{2}|6[0-3][0-9]{3}|[1-5]?[0-9]{1,4})`;
const URL_HOST_PORT_FALSE_POSITIVE_SOURCE = String.raw`(?:${URL_USERINFO_PREFIX_SOURCE})(?:[^@\s]+@)?${URL_HOSTLIKE_PORT_PREFIX_SOURCE}:${URL_VALID_PORT_SOURCE}(?:(?:[ \t]*[,;.:][ \t]*|[ \t]+|\r?\n)[^\r\n@]*[ \t]+[^\s@]+@|[\t\r\n]+@(?!localhost(?:[:/?#]|$))[A-Za-z0-9]|[ \t]*[,;.:][ \t]*[^\s@]+@|[ \t]+[^\s@]+@(?!localhost(?:[:/?#]|$)|[0-9]|\[))|(?:${URL_USERINFO_PREFIX_SOURCE})${URL_HOSTLIKE_PORT_PREFIX_SOURCE}[\t\r\n]+:${URL_VALID_PORT_SOURCE}@`;

/**
 * URL-embedded password matcher view: `scheme://user:PASSWORD@host`, special-scheme
 * noncanonical separators, tab/CR/LF gaps in scheme/separators/userinfo, dotted/@ usernames,
 * `@` in passwords, quote passwords and controlled same-line raw-space passwords. Group 1
 * keeps the scheme, separators and username; group 2 is the complete secret password. Runtime
 * redaction uses the authority scanner below with the same detection rules.
 */
export const URL_USERINFO_RE = new RegExp(
  String.raw`(?<![A-Za-z0-9+._-])(?!${URL_HOST_PORT_FALSE_POSITIVE_SOURCE})(?:(?:(?:${URL_USERINFO_PREFIX_SOURCE})${URL_USERNAME_NOCTRL_SOURCE}:${URL_PASSWORD_UNIT_SOURCE})|(?:(?:${URL_USERINFO_PREFIX_SOURCE})(?:${URL_USERNAME_SIMPLE_CTRL_SOURCE}|${URL_USERNAME_TRAILING_CTRL_SOURCE}):${URL_PASSWORD_UNIT_SOURCE}))@${URL_CREDENTIAL_HOST_SOURCE}`,
  "gi",
);

/** Present userinfo in canonical `scheme://username:` shape without split controls. */
function canonicalUrlUserinfoPrefix(prefix: string): string {
  const compact = prefix.replace(URL_CONTROL_CHARS, "");
  const special = /^([A-Za-z][A-Za-z0-9+.-]*):[\/\\]*(.*)$/s.exec(compact);
  if (special && /^(?:https?|wss?|ftp|file)$/i.test(special[1]!)) return `${special[1]}://${special[2]!}`;
  const hierarchical = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/(.*)$/s.exec(compact);
  return hierarchical ? `${hierarchical[1]}://${hierarchical[2]!}` : prefix;
}

const URL_TEXT_TERMINATOR = /[\s"<>\u2026]/;
const URL_SCHEME_START_RE = new RegExp(String.raw`(?<![A-Za-z0-9+._-])${URL_ANY_SCHEME_SOURCE}`, "g");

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
  try {
    const parsed = new URL("http://" + token);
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
 * independent e-mail. Only a dotted host-like prefix, a pure valid port 0..65535 and a sentence
 * delimiter followed by multiple words / punctuation / a single-label mention is rejected.
 */
function isHostPortProseFalsePositive(userinfoRaw: string, hostToken: string | null): boolean {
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
  const rest = portMatch[2]!;
  if (rest.length === 0) return false;
  if (/^[,;.:]/.test(rest)) return true;
  if (!/^[\t\r\n ]/.test(rest)) return false;
  const trimmed = rest.replace(/^[\t\r\n ]+/, "");
  if (trimmed.length === 0) {
    const singleLabelMention = hostToken !== null && !/[.:[\]]/.test(hostToken) && hostToken.toLowerCase() !== "localhost";
    return /[\r\n]/.test(rest) && singleLabelMention;
  }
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

function findUrlCredentialSpans(text: string): UrlCredentialSpan[] {
  const spans: UrlCredentialSpan[] = [];
  const re = new RegExp(URL_SCHEME_START_RE.source, "g");
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    const schemeRaw = match[0].replace(URL_CONTROL_CHARS, "");
    const scheme = schemeRaw.slice(0, -1).toLowerCase();
    const special = /^(?:ftp|file|https?|wss?)$/.test(scheme);
    let pos = re.lastIndex;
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
        break;
      }
      if (ch === "/" || ch === "?" || ch === "#") break;
      if (URL_TEXT_TERMINATOR.test(ch)) {
        if (controlledUserinfoContinuation(text, end, authorityStart)) { end += 1; continue; }
        break;
      }
      end += 1;
    }
    re.lastIndex = Math.max(re.lastIndex, end);
    const authorityRaw = text.slice(authorityStart, end);
    const lastAt = authorityRaw.lastIndexOf("@");
    if (lastAt <= 0) continue;
    const hostToken = readCredentialHostToken(authorityRaw, lastAt + 1);
    if (hostToken === null) continue;
    const userinfoRaw = authorityRaw.slice(0, lastAt);
    if (isHostPortProseFalsePositive(userinfoRaw, hostToken)) continue;
    const colon = userinfoRaw.indexOf(":");
    if (colon < 0) continue;
    const passwordRaw = userinfoRaw.slice(colon + 1);
    if (passwordRaw.replace(URL_CONTROL_CHARS, "").length === 0) continue;
    spans.push({
      start: match.index,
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
