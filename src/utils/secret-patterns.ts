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

// R142 r12: zero-replacement, zero-private-use-area architecture. Single-line authorities are
// decided by a pure-index scanner over the original string (no scheme normalization, no PUA
// dummy/guard sentinels, no restore passes); sensitive ?query parameters are masked by an
// independent linear pass. The r8 legacy control-gap/cross-line scanner (findUrlCredentialSpans)
// is unchanged: it keeps the original r8 cross-line behavior and runs before the single-line
// scanner, whose closed/produced spans never overlap its output.
const R12_SCHEME_RE = /[A-Za-z][A-Za-z0-9+.-]*:\/\//g;
const R12_MASKED_PLACEHOLDER_RE = /(?:\[REDACTED(?::[^\]]+)?\]|<redacted>|<REDACTED:[^>]+>|\[redacted\]|\[邮箱已隐藏\]|\*\*\*)/y;
const R12_AUTHORITY_CLOSERS = new Set([47, 63, 35, 44, 59, 41, 93, 125]); // / ? # , ; ) ] }

/** R142 r12 closed already-masked authority boundary (REV11-02 / REV11-04 / REV10-03). Returns the
 * end index after `@<valid-host>` (+ optional valid numeric port) when `uStart` begins a CLOSED
 * masked authority: `<placeholder>@host`, `user:<placeholder>@host`, email-style username
 * `alice@example.com:<placeholder>@host`, or empty-username `:<placeholder>@host`, with the host
 * followed by `/ ? # , ; ) ] }`, whitespace/EOL (or a valid port then one of those). A forged
 * suffix such as `[REDACTED]CANARY@host` never matches: the placeholder must end exactly at `@`.
 * Pure index inspection — zero string rewriting, zero private-use characters. */
function r12ClosedMaskedAuthorityEnd(text: string, uStart: number, lineEnd: number): number {
  if (uStart >= lineEnd) return -1;
  let phStart = uStart;
  R12_MASKED_PLACEHOLDER_RE.lastIndex = uStart;
  let match = R12_MASKED_PLACEHOLDER_RE.exec(text);
  if (match === null) {
    // Optional username before the placeholder separator colon. Usernames may contain `@`
    // (email-style) and any non-whitespace non-`/` character except `:` itself.
    let i = uStart;
    while (i < lineEnd) {
      const code = text.charCodeAt(i);
      if (code === 58) break; // ':'
      if (code === 47 || code === 63 || code === 35 || isR15WhitespaceAt(text, i)) return -1;
      i += 1;
    }
    if (i >= lineEnd || text.charCodeAt(i) !== 58 || i + 1 >= lineEnd) return -1;
    phStart = i + 1;
    R12_MASKED_PLACEHOLDER_RE.lastIndex = phStart;
    match = R12_MASKED_PLACEHOLDER_RE.exec(text);
    if (match === null) return -1;
  }
  const phEnd = phStart + match[0].length;
  if (phEnd >= lineEnd || text.charCodeAt(phEnd) !== 64) return -1; // '@'
  const hostToken = readCredentialHostToken(text, phEnd + 1);
  if (hostToken === null) return -1;
  let end = phEnd + 1 + hostToken.length;
  if (end < lineEnd && text.charCodeAt(end) === 58) { // optional valid numeric port
    let portEnd = end + 1;
    while (portEnd < lineEnd && isDigitCode(text.charCodeAt(portEnd))) portEnd += 1;
    if (!isValidWhatwgPort(text.slice(end + 1, portEnd))) return -1;
    end = portEnd;
  }
  if (end < lineEnd) {
    const code = text.charCodeAt(end);
    if (!R12_AUTHORITY_CLOSERS.has(code) && !isR15WhitespaceAt(text, end)) return -1;
  }
  return end;
}

interface R12AuthoritySpan {
  kind: "closed" | "mask";
  schemeStart: number;
  uStart: number;
  replaceStart: number;
  replaceEnd: number;
  authorityEnd: number;
}

/** R142 r12 pure-index single-line authority scanner (REV11-05 / REV10-01 / REV10-02). Walks every
 * physical line (never across `\r`/`\n`) for any RFC 3986 `scheme://`, preserving the original
 * scheme bytes/casing. Closed masked authorities are skipped byte-for-byte; otherwise the FIRST
 * `@<valid-host>` whose userinfo slice carries a password colon, ends at a clear boundary and is
 * not preserved by the six-entry AUTHORITY_EXCEPTION_TABLE truncates the mask exactly there —
 * path e-mails and later URLs on the same line are never swallowed. Only `[replaceStart,
 * replaceEnd)` index ranges are reported; nothing is copied, normalized or restored. */
function r12ScanSingleLineAuthorities(text: string, excluded: ReadonlyArray<{ start: number; end: number }>): R12AuthoritySpan[] {
  const spans: R12AuthoritySpan[] = [];
  const n = text.length;
  const getContainerMode = createEnclosingContainerLookup(text);
  const isInsideDoubleQuote = createInsideDoubleQuoteLookup(text);
  let exclPtr = 0;
  let lineStart = 0;
  while (lineStart < n) {
    let lineEnd = lineStart;
    while (lineEnd < n && text.charCodeAt(lineEnd) !== 10 && text.charCodeAt(lineEnd) !== 13) lineEnd += 1;
    R12_SCHEME_RE.lastIndex = lineStart;
    let cursor = lineStart;
    let scheme: RegExpExecArray | null;
    while ((scheme = R12_SCHEME_RE.exec(text)) !== null && scheme.index < lineEnd) {
      const schemeStart = scheme.index;
      const uStart = R12_SCHEME_RE.lastIndex;
      if (uStart > lineEnd) break;
      if (schemeStart < cursor) continue;
      if (schemeStart > lineStart && isPrevDisallowedCode(text.charCodeAt(schemeStart - 1))) continue;
      while (exclPtr < excluded.length && excluded[exclPtr]!.end <= schemeStart) exclPtr += 1;
      const excl = excluded[exclPtr];
      if (excl && schemeStart >= excl.start && schemeStart < excl.end) { // legacy-produced masked authority: keep byte-for-byte
        cursor = excl.end;
        R12_SCHEME_RE.lastIndex = Math.max(R12_SCHEME_RE.lastIndex, excl.end);
        continue;
      }
      const closedEnd = r12ClosedMaskedAuthorityEnd(text, uStart, lineEnd);
      if (closedEnd >= 0) {
        spans.push({ kind: "closed", schemeStart, uStart, replaceStart: uStart, replaceEnd: uStart, authorityEnd: closedEnd });
        cursor = closedEnd;
        R12_SCHEME_RE.lastIndex = Math.max(R12_SCHEME_RE.lastIndex, closedEnd);
        continue;
      }
      let decision: R12AuthoritySpan | null = null;
      let at = uStart;
      while (at < lineEnd) {
        const code = text.charCodeAt(at);
        if (code === 64) { // '@' candidate: try to close the authority here
          at += 1;
          if (at >= lineEnd || !canStartCredentialHostCode(text.charCodeAt(at))) continue;
          const hostToken = readCredentialHostToken(text, at);
          if (hostToken === null) continue;
          const origSlice = text.slice(uStart, at - 1);
          // An already-exact masked userinfo (any username shape, including email-style) is terminal
          // for this scheme: never re-mask it and never let a later path/query @ steal the host.
          if (ALREADY_MASKED_USERINFO_RE.test(origSlice)) break;
          const colonIdx = origSlice.indexOf(":");
          if (colonIdx < 0 || origSlice.length === colonIdx + 1) continue; // no password
          // `user@host:port` authority: an @ before the colon closes a credential-less username@host
          // when the colon is a port separator (empty or numeric port, then a URL delimiter). An
          // email-style username whose colon leads real password characters stays a credential.
          const atBeforeColon = origSlice.lastIndexOf("@", colonIdx - 1);
          if (atBeforeColon >= 0) {
            const hostPart = origSlice.slice(atBeforeColon + 1, colonIdx);
            const afterColon = origSlice.slice(colonIdx + 1);
            const portEnd = afterColon.search(/[/?#]/);
            const portStr = portEnd < 0 ? afterColon : afterColon.slice(0, portEnd);
            if ((portStr.length === 0 || /^\d+$/.test(portStr)) && isValidWhatwgPort(portStr) && readCredentialHostToken(hostPart, 0) !== null) continue;
          }
          const delimIdx = origSlice.search(/[/?#]/);
          if (delimIdx >= 0 && delimIdx < colonIdx) continue; // URL delimiter before the password colon
          if (delimIdx >= 0) {
            // A complete `host:port` authority (including `[IPv6]:port`) before the first URL
            // delimiter means the colon is a port separator, never a username:password split.
            const beforeDelim = origSlice.slice(0, delimIdx);
            const hostPort = beforeDelim.includes("@") ? beforeDelim.slice(beforeDelim.lastIndexOf("@") + 1) : beforeDelim;
            const hostPrefix = readCredentialHostToken(hostPort, 0);
            if (hostPrefix !== null) {
              const rest = hostPort.slice(hostPrefix.length);
              if (rest.length > 1 && rest.charCodeAt(0) === 58 && isValidWhatwgPort(rest.slice(1))) continue;
            }
          }
          const hostEnd = at + hostToken.length;
          let authorityEnd = hostEnd;
          if (authorityEnd < lineEnd && text.charCodeAt(authorityEnd) === 58) { // optional port
            let portEnd = authorityEnd + 1;
            while (portEnd < lineEnd && isDigitCode(text.charCodeAt(portEnd))) portEnd += 1;
            const portStr = text.slice(authorityEnd + 1, portEnd);
            const emptyPortClosed = portStr.length === 0 &&
              (portEnd >= lineEnd || R12_AUTHORITY_CLOSERS.has(text.charCodeAt(portEnd)) || isR15WhitespaceAt(text, portEnd));
            if ((portStr.length > 0 && isValidWhatwgPort(portStr)) || emptyPortClosed) {
              authorityEnd = portEnd;
            } else {
              // Invalid port (`:abc`, `:65536`, overflow): fail-closed like r8/r15 — the credential
              // still masks; consume the invalid suffix up to the next clear authority boundary.
              let suffixEnd = portEnd;
              while (suffixEnd < lineEnd && !R12_AUTHORITY_CLOSERS.has(text.charCodeAt(suffixEnd)) && !isR15WhitespaceAt(text, suffixEnd)) suffixEnd += 1;
              authorityEnd = suffixEnd;
            }
          }
          if (authorityEnd < lineEnd) {
            const boundary = text.charCodeAt(authorityEnd);
            if (!R12_AUTHORITY_CLOSERS.has(boundary) && !isR15WhitespaceAt(text, authorityEnd)) continue;
          }
          if (excluded.some((r) => uStart < r.end && r.start < at - 1)) continue; // never overlap legacy output
          const ctx: AuthorityExceptionContext = {
            source: text, origStart: uStart, origEnd: at - 1, origSlice, hostToken, hostEnd,
            schemeStart, containerMode: () => getContainerMode(schemeStart),
            insideDoubleQuote: () => isInsideDoubleQuote(schemeStart),
          };
          if (AUTHORITY_EXCEPTION_TABLE.some((rule) => rule.preserves(ctx))) continue;
          decision = {
            kind: "mask", schemeStart, uStart,
            replaceStart: uStart + (origSlice.charCodeAt(0) === 58 ? 1 : 0), // empty username keeps ':'
            replaceEnd: at - 1, authorityEnd,
          };
          break;
        }
        if (isAlphaCode(code) && isFreshUrlSchemeAt(text, at)) break; // a fresh URL starts a new authority
        at += 1;
      }
      if (decision !== null) {
        spans.push(decision);
        cursor = decision.authorityEnd;
        R12_SCHEME_RE.lastIndex = Math.max(R12_SCHEME_RE.lastIndex, decision.authorityEnd);
      } else {
        cursor = Math.max(cursor, uStart);
      }
    }
    if (lineEnd >= n) break;
    lineStart = lineEnd + 1;
    if (text.charCodeAt(lineEnd) === 13 && lineStart < n && text.charCodeAt(lineStart) === 10) lineStart += 1;
  }
  return spans;
}

const URL_AUTHORITY_CREDENTIAL_RE = /:\/\/[^/?#\s]+@/;
const R15_FRAGMENT_SCHEME_RE = /[A-Za-z][A-Za-z0-9+.-]*:\/\//g;
const SENSITIVE_FRAGMENT_KEY_RE =
  /(?:^|[&;])(?:access_token|id_token|refresh_token|token|secret|password|passwd|pwd|api_?key|auth|bearer|credential|session|code|sig|signature)=|canary|secret/i;
const SENSITIVE_FRAGMENT_SHAPE_RE =
  /[A-Z]{6,}|^(?=[A-Za-z0-9._~%-]{8,}$)(?=.*[a-z])(?=.*[A-Z])(?=.*\d)|^[A-Za-z0-9._~%+/-]{16,}$/;
const isR15WhitespaceAt = (text: string, index: number): boolean => {
  const code = text.charCodeAt(index);
  return code === 32 || (code >= 9 && code <= 13) || (code > 127 && /\s/.test(text[index]!));
};
/** Strip sensitive or credentialed URL #fragment payloads after r15 credential masking.
 * Preserves short non-sensitive anchors (`#f`, `#frag`) and e-mail anchors (`#alice@example.com`)
 * asserted by R100 regression tests while stripping `#CANARYFRAG`, query-like token fragments,
 * and long/high-entropy opaque fragments. R142 r11: single linear forward scan (no greedy regex
 * backtracking on thousands of URL prefixes without `#`; 3000-URL lines stay linear). */
function stripUrlFragmentsAfterR15(text: string): string {
  if (!text.includes("#")) return text;
  const n = text.length;
  let out = "";
  let last = 0;
  R15_FRAGMENT_SCHEME_RE.lastIndex = 0;
  let scheme: RegExpExecArray | null;
  while ((scheme = R15_FRAGMENT_SCHEME_RE.exec(text))) {
    const start = scheme.index;
    let end = R15_FRAGMENT_SCHEME_RE.lastIndex;
    let units = 0;
    while (end < n) {
      const code = text.charCodeAt(end);
      if (code === 60) { // '<': only a complete `<[^>\s]+>` counts as one base unit
        let close = end + 1;
        while (close < n && text.charCodeAt(close) !== 62 && !isR15WhitespaceAt(text, close)) close += 1;
        if (close > end + 1 && close < n && text.charCodeAt(close) === 62) { end = close + 1; units += 1; continue; }
        break;
      }
      if (code === 35 || code === 34 || code === 39 || code === 62 || isR15WhitespaceAt(text, end)) break;
      end += 1;
      units += 1;
    }
    if (end < n && text.charCodeAt(end) === 35 && units > 0) {
      const base = text.slice(start, end);
      let fragEnd = end + 1;
      while (fragEnd < n) {
        const code = text.charCodeAt(fragEnd);
        if (code === 34 || code === 39 || code === 60 || code === 62 || isR15WhitespaceAt(text, fragEnd)) break;
        if ((code === 125 || code === 93) && isStructuralCloseAt(text, fragEnd)) break; // keep container/JSON braces
        fragEnd += 1;
      }
      const fragment = text.slice(end + 1, fragEnd);
      let strip = false;
      if (fragment) {
        if (SENSITIVE_FRAGMENT_KEY_RE.test(fragment)) strip = true;
        else if (!fragment.includes("@") && SENSITIVE_FRAGMENT_SHAPE_RE.test(fragment)) strip = true;
        else if (URL_AUTHORITY_CREDENTIAL_RE.test(base) && fragment.length >= 6 && !fragment.includes("@")) strip = true;
      }
      if (strip) out += text.slice(last, start) + base;
      else out += text.slice(last, fragEnd);
      last = fragEnd;
      R15_FRAGMENT_SCHEME_RE.lastIndex = fragEnd;
    } else {
      // Any later scheme candidate before `end` would stop at the same non-`#` delimiter.
      R15_FRAGMENT_SCHEME_RE.lastIndex = Math.max(end, start + 1);
    }
  }
  return last === 0 ? text : out + text.slice(last);
}

const ALREADY_MASKED_PASSWORD_RE = /^(?:\[REDACTED(?::[^\]]+)?\]|<redacted>|<REDACTED:[^>]+>|\[redacted\]|\[邮箱已隐藏\]|\*\*\*)$/;
const ALREADY_MASKED_USERINFO_RE = /^(?:[^\s:/]*:)?(?:\[REDACTED(?::[^\]]+)?\]|<redacted>|<REDACTED:[^>]+>|\[redacted\]|\[邮箱已隐藏\]|\*\*\*)$/;
const SENSITIVE_QUERY_SLICE_RE = /(?:^|[?&;])(?:access_token|id_token|refresh_token|token|secret|password|passwd|pwd|api_?key|auth|bearer|credential|session|sig|signature)=/i;

/** True when `text[index]` is inside a double-quoted string on the current line. */
function isInsideDoubleQuoteOnLine(text: string, index: number): boolean {
  let start = index;
  while (start > 0 && text.charCodeAt(start - 1) !== 10 && text.charCodeAt(start - 1) !== 13) start -= 1;
  let quoteBsParity = -1;
  let bsRun = 0;
  for (let i = start; i < index; i += 1) {
    const c = text.charCodeAt(i);
    if (c === 92) { bsRun += 1; continue; }
    if (c === 34) {
      const parity = bsRun & 1;
      if (quoteBsParity < 0) quoteBsParity = parity;
      else if (quoteBsParity === parity) quoteBsParity = -1;
      bsRun = 0;
      continue;
    }
    bsRun = 0;
  }
  return quoteBsParity >= 0;
}

/** True when `slice` crosses a closing quote of a surrounding JSON string literal. */
function crossesClosingDoubleQuote(slice: string): boolean {
  let bsRun = 0;
  for (let i = 0; i < slice.length; i += 1) {
    const c = slice.charCodeAt(i);
    if (c === 92) { bsRun += 1; continue; }
    if (c === 34) {
      if ((bsRun & 1) === 0) {
        const next = slice[i + 1] ?? "";
        if (next === "" || /[\s,}\]:]/.test(next)) return true;
      }
      bsRun = 0;
      continue;
    }
    bsRun = 0;
  }
  return false;
}

export interface AuthorityExceptionContext { source: string; origStart: number; origEnd: number; origSlice: string; hostToken: string | null; hostEnd: number; schemeStart: number; containerMode: () => number; insideDoubleQuote?: () => boolean; }
/** keepExamples＝应保留正例（必须逐字节保留且两个入口均不报出）；maskExamples＝应遮住反例（仍须遮住、报出并幂等）。 */
export interface AuthorityExceptionRule { id: string; summary: string; keepExamples: readonly string[]; maskExamples: readonly string[]; preserves: (ctx: AuthorityExceptionContext) => boolean; }

function authorityHostPortCandidate(origSlice: string, slashIdx: number): string {
  const beforeSlash = compactAuthority(origSlice.slice(0, slashIdx));
  return beforeSlash.includes("@") ? beforeSlash.slice(beforeSlash.lastIndexOf("@") + 1) : beforeSlash;
}

/** R142 r10 — the ONLY exceptions to “单行内 scheme://…:…@有效主机 默认一律遮住”; 集中可枚举，每条附应保留正例与应遮住反例，不得追加表外例外。 */
export const AUTHORITY_EXCEPTION_TABLE: readonly AuthorityExceptionRule[] = [
  { id: "already-masked-placeholder", summary: "已脱敏的占位符（幂等）",
    keepExamples: ["fatal: ssh://[REDACTED]@github.com/org/repo.git failed", "fatal: https://user.name:[REDACTED]@github.com/org/repo.git failed", "fatal: https://user.name:<redacted>@github.com/org/repo.git failed", "fatal: https://user.name:<REDACTED:SECRET_1>@github.com/org/repo.git failed", "fatal: file://***@github.com/org/repo.git failed"],
    maskExamples: ["fatal: https://user.name:[REDACTED]CANARY@github.com/org/repo.git failed"], preserves: (c) => ALREADY_MASKED_USERINFO_RE.test(c.origSlice) },
  { id: "username-only-no-colon", summary: "没有冒号，即只有用户名",
    keepExamples: ["ssh://git@github.com/org/repo.git", "https://user@github.com/org/repo.git", "git+ssh://deploy@github.com/org/repo.git"],
    maskExamples: ["fatal: ssh://git:CANARYPASS@github.com/org/repo.git"], preserves: (c) => !c.origSlice.includes(":") },
  { id: "empty-port-slash-at-scope", summary: "主机:/@scope/...：空端口后紧跟 /@；空端口的其他形态一律遮住",
    keepExamples: ["http://intranet:/@scope/pkg", "https://registry.example.com:/@scope/pkg", "http://localhost:/@scope/pkg"],
    maskExamples: ["http://user.name:/CANARYPASS/SECRET@github.com/org/repo.git", "http://intranet:/CANARYPASS/SECRET@github.com/org/repo.git"], preserves: (c) => { const slash = c.origSlice.indexOf("/"); return slash > 0 && c.origSlice.slice(slash) === "/" && authorityHostPortCandidate(c.origSlice, slash).endsWith(":"); } },
  { id: "numeric-port-path-r8", summary: "主机:数字端口/路径：沿用 r8 规则，不放宽（合法 WHATWG 端口；“数字/”开头密码歧义为已声明残余）",
    keepExamples: ["https://my-service:3000/docs/alice@example.com", "ssh://git@intranet:022/org/alice@example.com/repo.git", "http://my_host:8080/path?email=alice@example.com", "http://127.0.0.1:8080/docs/alice@example.com"],
    maskExamples: ["http://intranet:65536/@scope/pkg", "http://intranet:abc/@scope/pkg"], preserves: (c) => { const slash = c.origSlice.indexOf("/"); if (slash <= 0) return false; const candidate = authorityHostPortCandidate(c.origSlice, slash); return !candidate.endsWith(":") && isHostPortAuthorityPrefix(candidate); } },
  { id: "invalid-host-or-port-mention", summary: "@ 后不是有效主机，或 host:port 后的纯空白普通 @提及：沿用现有判断",
    keepExamples: ["https://user:CANARYPASS@-", "https://example.com:443 @alice", "https://example.com:443\t@alice", "https://example.com:443 @127.0.0.1", "https://example.com:8080 @alice"],
    maskExamples: ["https://user.name:12345 CANARYPASS@example.com?x=1", "fatal: https://user:CANARYPASS@github.com/org/repo.git failed"], preserves: (c) => c.hostToken === null || isHostPortProseFalsePositive(c.origSlice, c.hostToken, c.source.slice(c.hostEnd, c.hostEnd + 32)) },
  { id: "json-container-boundary", summary: "JSON 或容器边界：沿用 r8 规则，不放宽",
    keepExamples: ['{"url":"https://user:pass","email":"alice@example.com"}', "{url: https://user:pass/a} email alice@example.com", "[https://user:pass/a], alice@example.com", '{"url":"https://user:pass with space","email":"alice@example.com"}'],
    maskExamples: ['fatal: ssh://user.name:CANARY"}SECRET TAIL@gitlab.internal/org/repo.git', 'fatal: https://user.name:CANARY"}SECRET TAIL@github.com/org/repo.git failed'], preserves: isR8ContainerBoundary },
];

/** r8 JSON quote / unquoted container close / structural-open boundary, unchanged (不放宽). */
function isR8ContainerBoundary(c: AuthorityExceptionContext): boolean {
  const inQuote = c.insideDoubleQuote ? c.insideDoubleQuote() : isInsideDoubleQuoteOnLine(c.source, c.schemeStart);
  if (inQuote && crossesClosingDoubleQuote(c.origSlice)) return true;
  const mode = c.containerMode();
  if (mode !== 0) for (let i = 0; i < c.origSlice.length; i += 1) {
    const code = c.origSlice.charCodeAt(i);
    if ((((mode & 1) !== 0 && code === 125) || ((mode & 2) !== 0 && code === 93)) && isStructuralCloseAt(c.source, c.origStart + i)) return true;
  }
  return /\s[\{\[]\s*"/.test(c.origSlice);
}

/** R142 r12: incremental O(n) forward-only equivalent of isInsideDoubleQuoteOnLine for
 * monotonically ascending scheme indices (same line-reset/backslash-parity semantics), so the
 * six-entry exception table never rescans the line prefix per candidate on 3000-URL lines. */
function createInsideDoubleQuoteLookup(text: string): (index: number) => boolean {
  let cursor = 0;
  let quoteBsParity = -1;
  let bsRun = 0;
  return (index: number): boolean => {
    while (cursor < index) {
      const c = text.charCodeAt(cursor);
      if (c === 10 || c === 13) { quoteBsParity = -1; bsRun = 0; cursor += 1; continue; }
      if (c === 92) { bsRun += 1; cursor += 1; continue; }
      if (c === 34) {
        const parity = bsRun & 1;
        if (quoteBsParity < 0) quoteBsParity = parity;
        else if (quoteBsParity === parity) quoteBsParity = -1;
        bsRun = 0;
        cursor += 1;
        continue;
      }
      bsRun = 0;
      cursor += 1;
    }
    return quoteBsParity >= 0;
  };
}

/** True iff some suffix of text[colon-16, colon) matches `[A-Za-z][A-Za-z0-9+.-]{0,15}` (ASCII). */
function r12HasSchemeBeforeColon(text: string, colon: number): boolean {
  let start = colon;
  let steps = 0;
  let hasLetter = false;
  while (start > 0 && steps < 16) {
    const code = text.charCodeAt(start - 1);
    const isLetter = (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
    const isSchemeChar = isLetter || (code >= 48 && code <= 57) || code === 43 || code === 45 || code === 46;
    if (!isSchemeChar) break;
    if (isLetter) hasLetter = true;
    start -= 1;
    steps += 1;
  }
  return hasLetter;
}

/** R142 r12 independent single-pass linear sensitive ?query redaction (REV11-03). Runs after
 * authority masking and alongside stripUrlFragmentsAfterR15; it does NOT depend on whether the
 * URL authority is raw, freshly masked or already masked. Every `scheme://base?query` whose query
 * carries a sensitive key (the r8/r10 SENSITIVE_QUERY_SLICE_RE set: access_token, id_token,
 * refresh_token, token, secret, password, passwd, pwd, api_key/apikey, auth, bearer, credential,
 * session, sig, signature) has its whole query run replaced in the r15 output format
 * `?token=CANARY_QUERY` -> `?[REDACTED]`. One monotonic forward scan, O(n), no backtracking. */
function r12RedactSensitiveQueriesLinear(text: string, label: (secret: string) => string): string {
  if (!text.includes("://") || !text.includes("?")) return text;
  const n = text.length;
  let out = "";
  let last = 0;
  let search = 0;
  while (search < n) {
    const colon = text.indexOf("://", search);
    if (colon < 0) break;
    if (!r12HasSchemeBeforeColon(text, colon)) { search = colon + 1; continue; }
    let j = colon + 3;
    while (j < n) {
      const code = text.charCodeAt(j);
      if (code === 63 || isR15WhitespaceAt(text, j)) break;
      j += 1;
    }
    if (j >= n || text.charCodeAt(j) !== 63) { search = j; continue; }
    if (j === colon + 3) { search = colon + 1; continue; } // `scheme://?q` has no base
    let e = j + 1;
    while (e < n) {
      const code = text.charCodeAt(e);
      if (code === 35 || code === 34 || code === 39 || code === 60 || code === 62 || isR15WhitespaceAt(text, e)) break;
      if ((code === 125 || code === 93) && isStructuralCloseAt(text, e)) break; // keep container/JSON braces
      e += 1;
    }
    if (SENSITIVE_QUERY_SLICE_RE.test("?" + text.slice(j + 1, e))) {
      out += text.slice(last, j + 1) + label(text.slice(j + 1, e));
      last = e;
    }
    search = e;
  }
  return last === 0 ? text : out + text.slice(last);
}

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

const SPECIAL_URL_SCHEME_RE = /^(?:ftp|file|https?|wss?)$/;
const KNOWN_URL_SCHEME_RE = /^(?:ftp|file|https?|wss?|ssh|git|git\+ssh|ssh\+git)$/;
const MAX_KNOWN_URL_SCHEME_LEN = 7; // "git+ssh" / "ssh+git"
const compactAuthority = (authoritySoFar: string): string => authoritySoFar.replace(URL_CONTROL_CHARS, "");

function isCtrlCode(code: number): boolean {
  return code === 9 || code === 10 || code === 13;
}

function isAlphaCode(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isDigitCode(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isSchemeTailCode(code: number): boolean {
  return isAlphaCode(code) || isDigitCode(code) || code === 43 || code === 45 || code === 46; // + - .
}

function isPrevDisallowedCode(code: number): boolean {
  return isSchemeTailCode(code) || code === 95; // _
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
const HOSTLIKE_IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const HOSTLIKE_LABEL_RE = /^[A-Za-z0-9_](?:[A-Za-z0-9_-]*[A-Za-z0-9_])?$/;

function isHostLikeToken(host: string): boolean {
  const stripped = host.endsWith(".") ? host.slice(0, -1) : host;
  if (!stripped) return false;
  if (stripped.toLowerCase() === "localhost") return true;
  if (HOSTLIKE_IPV4_RE.test(stripped)) {
    return stripped.split(".").every((octet) => Number(octet) <= 255);
  }
  if (HOSTLIKE_PREFIX_RE.test(stripped)) return true;
  // 240-G-neon r4 修复引入1: accept single-label intranet/service hostnames (letters/digits with
  // optional interior `-`/`_`, at least one ASCII letter) so `http://intranet:8080/@scope/pkg` and
  // `https://my-service:3000/docs/alice@example.com` are never flagged as credentials.
  return HOSTLIKE_LABEL_RE.test(stripped) && /[A-Za-z]/.test(stripped);
}

/**
 * 240-G-neon r5 修复引入1: WHATWG URL Standard §4.3 port state accepts an empty port (`""`), `"0"`,
 * and ASCII decimal digits with arbitrary leading zeros whose numeric value is in `0..65535`
 * (rejecting `65536`, overflow digit runs, and any non-digit suffix like `:abc`).
 */
function isValidWhatwgPort(portStr: string): boolean {
  if (portStr.length === 0) return true;
  if (!/^\d+$/.test(portStr)) return false;
  const trimmed = portStr.replace(/^0+/, "");
  if (trimmed.length === 0) return true;
  if (trimmed.length > 5) return false;
  return Number(trimmed) <= 65535;
}

/**
 * 240-G-neon r3/r4/r5 修复引入1: recognize a complete `host:port` (or `user@host:port`, e.g.
 * `ssh://git@github.com:22/org/alice@example.com`) prefix right before `/ ? # \`. Dotted hosts,
 * single-label intranet/service names, localhost and IPv4 paired with any WHATWG-valid port
 * (empty `""`, `0`, or decimal digits with optional leading zeros in `0..65535`) match;
 * terminating there prevents normal URLs from being rewritten as credentials.
 */
function isHostPortAuthorityPrefix(compact: string): boolean {
  const colon = compact.indexOf(":");
  if (colon <= 0) return false;
  if (compact.indexOf(":", colon + 1) >= 0) return false;
  const portStr = compact.slice(colon + 1);
  if (!isValidWhatwgPort(portStr)) return false;
  const hostPart = compact.slice(0, colon);
  const at = hostPart.indexOf("@");
  if (at >= 0) {
    if (hostPart.indexOf("@", at + 1) >= 0) return false;
    return isHostLikeToken(hostPart.slice(at + 1));
  }
  return isHostLikeToken(hostPart);
}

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
  const portMatch = /^(\d+)([\s\S]*)$/.exec(postColon);
  if (!portMatch) return false;
  if (!isValidWhatwgPort(portMatch[1]!)) return false;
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

/**
 * Restricted CR/LF continuation rule for WHATWG URL userinfo. Returns the index of the reachable
 * `@<valid-host>` (so callers can cache the verified cross-line span in O(1) without rescanning
 * repeated newlines), or -1 if the break terminates the authority.
 */
function findLineBreakContinuationTarget(
  text: string,
  pos: number,
  special: boolean,
  inPasswordStage: boolean,
  hasVisibleAuthChar: boolean,
  seenBracketClose: boolean,
  hasColon: boolean,
  closedPrefix: boolean,
): number {
  let i = pos;
  while (i < text.length && isCtrlCode(text.charCodeAt(i))) i += 1;
  if (i >= text.length) return -1;
  if (text.charCodeAt(i) === 64) { // '@'
    return inPasswordStage && isValidCredentialHostAt(text, i + 1) ? i : -1;
  }
  const firstNonControl = i;
  let colonIndex = -1;
  for (; i < text.length; i += 1) {
    const ch = text[i]!;
    const code = text.charCodeAt(i);
    if (isCtrlCode(code)) continue;
    if (code === 64) { // '@'
      if (isValidCredentialHostAt(text, i + 1)) {
        if (inPasswordStage) return i;
        if (colonIndex >= 0) {
          const afterColon = text.slice(colonIndex + 1, i).replace(URL_CONTROL_CHARS, "");
          if (afterColon.length > 0 && /^\d+$/.test(afterColon)) return -1;
          if (colonIndex === firstNonControl) {
            return hasVisibleAuthChar && !seenBracketClose && !hasColon ? i : -1;
          }
          return !closedPrefix ? i : -1;
        }
        return -1;
      }
      continue;
    }
    if (ch === "/" || ch === "?" || ch === "#" || (special && ch === "\\") || URL_TEXT_TERMINATOR.test(ch)) return -1;
    if (code === 58 && colonIndex < 0) colonIndex = i;
  }
  return -1;
}

interface UrlCredentialSpan {
  start: number;
  prefixEnd: number;
  passwordEnd: number;
  end: number;
}

/** Fast O(1) check whether a fresh `[A-Za-z][A-Za-z0-9+.-]{0,31}://` URL begins at `pos`. */
function isFreshUrlSchemeAt(text: string, pos: number): boolean {
  const n = text.length;
  if (pos >= n || !isAlphaCode(text.charCodeAt(pos))) return false;
  const limit = Math.min(n, pos + 32);
  let i = pos + 1;
  while (i < limit && isSchemeTailCode(text.charCodeAt(i))) i += 1;
  return i + 2 < n && text.charCodeAt(i) === 58 && text.charCodeAt(i + 1) === 47 && text.charCodeAt(i + 2) === 47;
}

/** True when `code` could be the first character of a valid credential host token (including `[` for IPv6). */
function canStartCredentialHostCode(code: number): boolean {
  if (code <= 0x20 || code === 0x7f) return false;
  // Reject punctuation that terminates host tokens (`: / ? # @ \ " ' < > ( ) ] { } , ; …`).
  if (
    code === 58 || code === 47 || code === 63 || code === 35 || code === 64 || code === 92 ||
    code === 34 || code === 39 || code === 60 || code === 62 || code === 40 || code === 41 ||
    code === 93 || code === 123 || code === 125 || code === 44 || code === 59 || code === 0x2026
  ) {
    return false;
  }
  return true;
}

/** True when `}` or `]` at `i` closes a surrounding JSON/container structure rather than appearing
 * inside a plaintext password (e.g. `PA}SS@localhost`, `PA]SS@localhost`, `PA{SS}@localhost`). */
function isStructuralCloseAt(text: string, i: number): boolean {
  if (i + 1 >= text.length) return true;
  const next = text[i + 1]!;
  return /[\s,}\]"']/.test(next);
}

/** True when `{` or `[` at `i` opens a fresh JSON/container structure rather than appearing inside
 * a plaintext password (e.g. `PA{SS@localhost`, `PA[SS@localhost`, or `@[2001:db8::1]`). */
function isStructuralOpenAt(text: string, i: number): boolean {
  const prevCode = i > 0 ? text.charCodeAt(i - 1) : -1;
  const prevBound =
    prevCode < 0 || prevCode <= 0x20 || prevCode === 44 || prevCode === 58 || prevCode === 123 || prevCode === 91;
  if (!prevBound) return false;
  const nextCode = i + 1 < text.length ? text.charCodeAt(i + 1) : -1;
  return nextCode < 0 || nextCode === 34 || nextCode === 123 || nextCode === 91 || nextCode <= 0x20;
}

/**
 * 240-G-neon r5 必修1: incremental O(n) per-line enclosing-container tracker for monotonically
 * ascending scheme start indices. Returns a 2-bit mask:
 *   - bit 0 (1): enclosed in an unquoted `{` on the current line (structural `}` closes container)
 *   - bit 1 (2): enclosed in an unquoted `[` on the current line (structural `]` closes container)
 * Inside a double-quoted string (`"..."` or serialized JSON `\"...\"`), returns 0 because only
 * a matching closing quote — never `}` or `]` — can end the string literal.
 */
function createEnclosingContainerLookup(text: string): (index: number) => number {
  let cursor = 0;
  let braceDepth = 0;
  let bracketDepth = 0;
  // -1 = outside double quotes; 0 = entered via even-backslash `"`; 1 = entered via odd-backslash `\"`.
  let quoteBsParity = -1;
  let bsRun = 0;
  return (index: number): number => {
    while (cursor < index) {
      const c = text.charCodeAt(cursor);
      if (c === 10 || c === 13) {
        braceDepth = 0;
        bracketDepth = 0;
        quoteBsParity = -1;
        bsRun = 0;
        cursor += 1;
        continue;
      }
      if (c === 92) { // '\'
        bsRun += 1;
        cursor += 1;
        continue;
      }
      if (c === 34) { // '"'
        const parity = bsRun & 1;
        if (quoteBsParity < 0) quoteBsParity = parity;
        else if (quoteBsParity === parity) quoteBsParity = -1;
        bsRun = 0;
        cursor += 1;
        continue;
      }
      bsRun = 0;
      if (quoteBsParity < 0) {
        if (c === 123) braceDepth += 1;
        else if (c === 125 && braceDepth > 0) braceDepth -= 1;
        else if (c === 91) bracketDepth += 1;
        else if (c === 93 && bracketDepth > 0) bracketDepth -= 1;
      }
      cursor += 1;
    }
    if (quoteBsParity >= 0) return 0;
    return (braceDepth > 0 ? 1 : 0) | (bracketDepth > 0 ? 2 : 0);
  };
}

/**
 * 240-G-neon r3/r4/r5 修复引入2 + 必修4/r4必修2/r5必修1: unified strict O(n) same-line segment
 * pre-scanner shared across `/ ? # \`, raw space, interior quote, and JSON escaped-quote password
 * continuations.
 *
 * Partitioned into 4 constant enclosing-container modes (0..3) so each mode visits every character
 * at most once (<= 4n = O(n) total): structural `}` / `]` only terminate the scan when the URL is
 * actually wrapped inside an unquoted `{` / `[` container on the current line; plaintext URLs and
 * double-quoted JSON strings allow `},`, `} `, `],`, `] ` inside passwords while stopping cleanly
 * at closing quotes and fresh structural `{`/`[` openings.
 */
function createSameLineValidAtLookup(text: string): (pos: number, mode: number) => boolean {
  const n = text.length;
  const cachedStart = new Int32Array(4).fill(-1);
  const cachedEnd = new Int32Array(4).fill(-1);
  const cachedLastValidAt = new Int32Array(4).fill(-1);
  return (pos: number, mode: number): boolean => {
    const m = mode & 3;
    if (pos < cachedStart[m]! || pos >= cachedEnd[m]!) {
      const stopBrace = (m & 1) !== 0;
      const stopBracket = (m & 2) !== 0;
      const atPositions: number[] = [];
      let i = pos;
      while (i < n) {
        const c = text.charCodeAt(i);
        if (c === 13 || c === 10) break;
        if (((stopBrace && c === 125) || (stopBracket && c === 93)) && isStructuralCloseAt(text, i)) break;
        if ((c === 123 || c === 91) && isStructuralOpenAt(text, i)) break;
        if (c === 92) { // '\'
          let runEnd = i + 1;
          while (runEnd < n && text.charCodeAt(runEnd) === 92) runEnd += 1;
          if (runEnd < n && text.charCodeAt(runEnd) === 34) { // '"'
            if (((runEnd - i) & 1) === 0) break; // even backslashes => unescaped JSON closing quote
            i = runEnd + 1;                      // odd backslashes => escaped quote stays inside password
            continue;
          }
          i = runEnd;
          continue;
        }
        if (c === 34) { // bare '"'
          const next = i + 1 < n ? text[i + 1]! : "";
          if (next === "" || /[\s,}\]]/.test(next)) break;
          i += 1;
          continue;
        }
        if ((c === 32 || c === 9) && i + 1 < n && isFreshUrlSchemeAt(text, i + 1)) break;
        if (c === 64 && i + 1 < n && canStartCredentialHostCode(text.charCodeAt(i + 1))) {
          atPositions.push(i);
        }
        i += 1;
      }
      let lastValidAt = -1;
      for (let k = atPositions.length - 1; k >= 0; k -= 1) {
        const at = atPositions[k]!;
        if (isValidCredentialHostAt(text, at + 1)) {
          lastValidAt = at;
          break;
        }
      }
      cachedStart[m] = pos;
      cachedEnd[m] = i;
      cachedLastValidAt[m] = lastValidAt;
    }
    return pos <= cachedLastValidAt[m]!;
  };
}

/**
 * 240-G-neon r4/r5 必修2/r5必修1: strict O(n) 4-mode cached cross-line whitespace-free
 * `@<validHost>` lookup for `/ ? # \` delimiter continuation across `\r`/`\n` (e.g.
 * `https://user:CANARY/PA}\nSS@localhost/repo.git`). Strictly forbids raw spaces, quotes,
 * angle brackets, enclosing container closures, standalone closing-brace lines (`\n}\n`), and
 * fresh `scheme://` lines while keeping total scans <= 4n = O(n).
 */
function createCrossLineNoSpaceAtLookup(text: string): (pos: number, mode: number) => number {
  const n = text.length;
  const cachedStart = new Int32Array(4).fill(-1);
  const cachedEnd = new Int32Array(4).fill(-1);
  const cachedLastValidAt = new Int32Array(4).fill(-1);
  return (pos: number, mode: number): number => {
    const m = mode & 3;
    if (pos < cachedStart[m]! || pos >= cachedEnd[m]!) {
      const stopBrace = (m & 1) !== 0;
      const stopBracket = (m & 2) !== 0;
      const atPositions: number[] = [];
      let i = pos;
      while (i < n) {
        const c = text.charCodeAt(i);
        if (c === 13 || c === 10) {
          let next = i + 1;
          while (next < n && isCtrlCode(text.charCodeAt(next))) next += 1;
          if (next < n) {
            const nc = text.charCodeAt(next);
            if (isFreshUrlSchemeAt(text, next)) break;
            if ((nc === 125 || nc === 93) && isStructuralCloseAt(text, next)) break;
          }
          i = next;
          continue;
        }
        if (c === 9) { i += 1; continue; }
        // Stop on raw space, quotes, angle brackets, ellipsis, or non-tab/CR/LF whitespace.
        if (c === 32 || c === 34 || c === 60 || c === 62 || c === 0x2026 || c === 11 || c === 12) break;
        if (c > 0x7f && /\s/u.test(text[i]!)) break;
        if (((stopBrace && c === 125) || (stopBracket && c === 93)) && isStructuralCloseAt(text, i)) break;
        if ((c === 123 || c === 91) && isStructuralOpenAt(text, i)) break;
        if (c === 64 && i + 1 < n && canStartCredentialHostCode(text.charCodeAt(i + 1))) {
          atPositions.push(i);
        }
        i += 1;
      }
      let lastValidAt = -1;
      for (let k = atPositions.length - 1; k >= 0; k -= 1) {
        const at = atPositions[k]!;
        if (isValidCredentialHostAt(text, at + 1)) {
          lastValidAt = at;
          break;
        }
      }
      cachedStart[m] = pos;
      cachedEnd[m] = i;
      cachedLastValidAt[m] = lastValidAt;
    }
    return pos <= cachedLastValidAt[m]! ? cachedLastValidAt[m]! : -1;
  };
}

/**
 * 240-G-neon r3/r4 必修1+必修2: true O(n) forward linear state machine for URL scheme-start
 * discovery with ZERO length/control-gap budget. Uses an O(1) 8-slot circular buffer of trailing
 * non-control segments to match known WHATWG special & transport schemes (`http`/`https`/`ws`/
 * `wss`/`ftp`/`file`/`ssh`/`git`/`git+ssh`/`ssh+git`) across arbitrary internal control gaps
 * without swallowing an earlier line's word (`hello\nh\t…ttps:…` → starts at `h`, preserving
 * `hello\n`), and tracks the current line's scheme start (`lineRunStart`) for custom schemes
 * (`hello\nht\t…ps://…` → starts at `ht`, preserving `hello\n`).
 */
function findSchemeStartsLinear(text: string): Array<{ index: number; colonEnd: number }> {
  const out: Array<{ index: number; colonEnd: number }> = [];
  const n = text.length;
  const RING = 8;
  const segStarts = new Int32Array(RING);
  const segEnds = new Int32Array(RING);
  const segAlpha = new Uint8Array(RING);
  let segCount = 0;
  let segWrite = 0;
  let runStart = -1;
  let lineRunStart = -1;
  let sawLineBreakInRun = false;
  let afterCtrl = false;
  const reset = (): void => {
    runStart = -1;
    lineRunStart = -1;
    segCount = 0;
    segWrite = 0;
    sawLineBreakInRun = false;
    afterCtrl = false;
  };
  for (let i = 0; i < n; i += 1) {
    const c = text.charCodeAt(i);
    if (c === 58) { // ':'
      if (runStart >= 0) {
        let chosen = -1;
        // 1. Check the trailing segments (up to MAX_KNOWN_URL_SCHEME_LEN chars) for the longest
        //    known special/transport scheme split by arbitrary control gaps.
        const inspect = Math.min(segCount, RING);
        let suffix = "";
        for (let k = 0; k < inspect; k += 1) {
          const slot = (segWrite - 1 - k + RING * 2) & (RING - 1);
          const partLen = segEnds[slot]! - segStarts[slot]!;
          if (suffix.length + partLen > MAX_KNOWN_URL_SCHEME_LEN) break;
          suffix = text.slice(segStarts[slot]!, segEnds[slot]!).toLowerCase() + suffix;
          if (segAlpha[slot] === 1 && KNOWN_URL_SCHEME_RE.test(suffix)) {
            chosen = segStarts[slot]!;
          }
        }
        // 2. For arbitrary/custom schemes preceded by a word on an earlier line, start on the
        //    current physical line when it has a valid alpha-led scheme prefix.
        if (chosen < 0) {
          chosen = sawLineBreakInRun && lineRunStart > runStart ? lineRunStart : runStart;
        }
        out.push({ index: chosen, colonEnd: i + 1 });
      }
      reset();
      continue;
    }
    if (isCtrlCode(c)) {
      if (runStart >= 0) {
        afterCtrl = true;
        if (c === 10 || c === 13) {
          sawLineBreakInRun = true;
          lineRunStart = -1;
        }
      }
      continue;
    }
    if (isSchemeTailCode(c)) {
      if (runStart < 0) {
        if (isAlphaCode(c) && (i === 0 || !isPrevDisallowedCode(text.charCodeAt(i - 1)))) {
          runStart = i;
          lineRunStart = i;
          segStarts[0] = i;
          segEnds[0] = i + 1;
          segAlpha[0] = 1;
          segCount = 1;
          segWrite = 1;
          sawLineBreakInRun = false;
          afterCtrl = false;
        }
      } else if (afterCtrl) {
        const slot = segWrite & (RING - 1);
        const alpha = isAlphaCode(c) ? 1 : 0;
        segStarts[slot] = i;
        segEnds[slot] = i + 1;
        segAlpha[slot] = alpha;
        segWrite = (slot + 1) & (RING - 1);
        if (segCount < RING) segCount += 1;
        if (lineRunStart < 0 && alpha === 1) lineRunStart = i;
        afterCtrl = false;
      } else {
        const prevSlot = (segWrite - 1 + RING) & (RING - 1);
        segEnds[prevSlot] = i + 1;
      }
      continue;
    }
    reset();
  }
  return out;
}

function findUrlCredentialSpans(text: string): UrlCredentialSpan[] {
  const spans: UrlCredentialSpan[] = [];
  const getEnclosingContainerMode = createEnclosingContainerLookup(text);
  const hasSameLineValidAt = createSameLineValidAtLookup(text);
  const findCrossLineValidAt = createCrossLineNoSpaceAtLookup(text);
  let cursor = 0;
  for (const { index, colonEnd } of findSchemeStartsLinear(text)) {
    if (index < cursor) continue;
    const containerMode = getEnclosingContainerMode(index);
    const rawScheme = text.slice(index, colonEnd);
    const scheme = rawScheme.replace(URL_CONTROL_CHARS, "").slice(0, -1).toLowerCase();
    const special = SPECIAL_URL_SCHEME_RE.test(scheme);
    let pos = colonEnd;
    if (special) {
      while (pos < text.length && /[\/\\\t\r\n]/.test(text[pos]!)) pos += 1;
    } else {
      while (pos < text.length && isCtrlCode(text.charCodeAt(pos))) pos += 1;
      if (text[pos] !== "/") continue;
      pos += 1;
      while (pos < text.length && isCtrlCode(text.charCodeAt(pos))) pos += 1;
      if (text[pos] !== "/") continue;
      pos += 1;
      while (pos < text.length && isCtrlCode(text.charCodeAt(pos))) pos += 1;
    }
    const authorityStart = pos;
    let end = authorityStart;
    // Incremental O(1) prefix state: eliminates repeated O(k) slice/compact inside the scan loop.
    const authorityStartsBracket = authorityStart < text.length && text.charCodeAt(authorityStart) === 91;
    let seenAtBracket = false;
    let seenBracketClose = false;
    let colonPos = -1;
    let atAfterColon = false;
    let hasVisibleAuthChar = false;
    let hasDotInAuth = false;
    let hasAtInAuth = false;
    let checkedHostPortAtDelim = false;
    let nlValidThrough = -1;
    const inPasswordStage = (): boolean => !seenBracketClose && colonPos >= 0 && !atAfterColon;
    const isOrdinaryHostPortAtDelim = (): boolean => {
      if (checkedHostPortAtDelim) return false;
      checkedHostPortAtDelim = true;
      if (end - authorityStart > 320) return false;
      return isHostPortAuthorityPrefix(compactAuthority(text.slice(authorityStart, end)));
    };
    const delimiterContinues = (nextPos: number): boolean => {
      if (!inPasswordStage() || isOrdinaryHostPortAtDelim()) return false;
      if (nextPos <= nlValidThrough) return true;
      if (hasSameLineValidAt(nextPos, containerMode)) return true;
      const crossTarget = findCrossLineValidAt(nextPos, containerMode);
      if (crossTarget >= 0) {
        nlValidThrough = Math.max(nlValidThrough, crossTarget);
        return true;
      }
      return false;
    };
    while (end < text.length) {
      const ch = text[end]!;
      const code = text.charCodeAt(end);
      if (code === 9) { end += 1; continue; } // '\t'
      if (code === 13 || code === 10) { // '\r' | '\n'
        if (end < nlValidThrough && inPasswordStage()) {
          while (end < text.length && isCtrlCode(text.charCodeAt(end))) end += 1;
          continue;
        }
        const closedPrefix = hasAtInAuth || seenBracketClose || hasDotInAuth;
        const targetAt = findLineBreakContinuationTarget(
          text,
          end,
          special,
          inPasswordStage(),
          hasVisibleAuthChar,
          seenBracketClose,
          colonPos >= 0,
          closedPrefix,
        );
        if (targetAt >= 0) {
          nlValidThrough = targetAt;
          while (end < text.length && isCtrlCode(text.charCodeAt(end))) end += 1;
          continue;
        }
        break;
      }
      if (special && code === 92) { // '\'
        let runEnd = end + 1;
        while (runEnd < text.length && text.charCodeAt(runEnd) === 92) runEnd += 1;
        const runLength = runEnd - end;
        if (text[runEnd] === '"') {
          if (runLength % 2 === 1 && inPasswordStage() && hasSameLineValidAt(runEnd + 1, containerMode)) {
            hasVisibleAuthChar = true;
            end = runEnd + 1;
            continue;
          }
          break;
        }
        // 必修4 + r4必修2 + 修复引入1 + 修复引入2: exclude normal host:port, support same-line and cross-line continuation.
        if (delimiterContinues(runEnd)) {
          hasVisibleAuthChar = true;
          end = runEnd;
          continue;
        }
        break;
      }
      if (code === 47 || code === 63 || code === 35) { // '/' | '?' | '#'
        // 必修4 + r4必修2 + 修复引入1 + 修复引入2: exclude normal host:port, support same-line and cross-line continuation.
        if (delimiterContinues(end + 1)) {
          hasVisibleAuthChar = true;
          end += 1;
          continue;
        }
        break;
      }
      if (
        (((containerMode & 1) !== 0 && code === 125) || ((containerMode & 2) !== 0 && code === 93)) &&
        isStructuralCloseAt(text, end)
      ) {
        break;
      }
      if (URL_TEXT_TERMINATOR.test(ch)) {
        if (!inPasswordStage()) break;
        if (code === 34) { // '"'
          // Count immediately preceding backslashes (non-special schemes consume `\` char by char).
          let bsBefore = 0;
          let b = end - 1;
          while (b >= authorityStart && text.charCodeAt(b) === 92) { bsBefore += 1; b -= 1; }
          if (bsBefore > 0) {
            if (bsBefore % 2 === 0) break; // even backslashes => unescaped JSON closing quote
          } else {
            const next = text[end + 1] ?? "";
            if (next === "" || /[\s,}\]]/.test(next)) break;
          }
        }
        if (hasSameLineValidAt(end + 1, containerMode)) {
          hasVisibleAuthChar = true;
          end += 1;
          continue;
        }
        break;
      }
      hasVisibleAuthChar = true;
      if (code === 93 && (authorityStartsBracket || seenAtBracket)) seenBracketClose = true;
      else if (code === 46) hasDotInAuth = true;
      else if (code === 58 && colonPos < 0) colonPos = end;
      else if (code === 64) {
        hasAtInAuth = true;
        if (colonPos >= 0) atAfterColon = true;
        if (end + 1 < text.length && text.charCodeAt(end + 1) === 91) seenAtBracket = true;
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
    const compactPassword = passwordRaw.replace(URL_CONTROL_CHARS, "");
    if (compactPassword.length === 0 || ALREADY_MASKED_PASSWORD_RE.test(compactPassword)) continue;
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

function redactUrlCredentialsTrackRanges(
  text: string,
  label: (secret: string) => string,
): { text: string; maskedAuthorities: Array<{ start: number; end: number; value: string }> } {
  const spans = findUrlCredentialSpans(text);
  if (spans.length === 0) return { text, maskedAuthorities: [] };
  const maskedAuthorities: Array<{ start: number; end: number; value: string }> = [];
  let out = "";
  let cursor = 0;
  for (const span of spans) {
    if (span.start < cursor) continue;
    out += text.slice(cursor, span.start);
    const prefix = text.slice(span.start, span.prefixEnd);
    const password = text.slice(span.prefixEnd, span.passwordEnd);
    const canonical = canonicalUrlUserinfoPrefix(prefix);
    const sepIdx = canonical.indexOf("://");
    const schemePrefix = sepIdx >= 0 ? canonical.slice(0, sepIdx + 3) : "";
    const userPart = sepIdx >= 0 ? canonical.slice(sepIdx + 3) : canonical;
    const authorityPart = userPart + label(password) + "@";
    out += schemePrefix;
    const start = out.length;
    out += authorityPart;
    maskedAuthorities.push({ start, end: out.length, value: authorityPart });
    cursor = span.end;
  }
  return { text: out + text.slice(cursor), maskedAuthorities };
}

/** Long mixed-case/digit tokens (catch-all for unknown vendor formats). */
export const HIGH_ENTROPY_TOKEN_RE = /\b(?=[A-Za-z0-9_-]{32,}\b)(?=.*[a-z])(?=.*[A-Z])(?=.*\d)[A-Za-z0-9_-]{32,}\b/g;

/**
 * Apply every shared token pattern to `text`, replacing each secret with `label(secret)`.
 * R142 r12 pipeline (zero replacement/restoration, zero private-use characters):
 *   1. token-shaped credentials (PEM/provider/Bearer/Basic),
 *   2. the unchanged r8 legacy URL userinfo scanner (control gaps, cross-line continuation,
 *      JSON escaped quotes) keeps `scheme://user:` and masks only the password,
 *   3. HIGH_ENTROPY catch-all outside every legacy-masked authority range (pure index exclusion),
 *   4. the pure-index single-line authority scanner (closed masked authorities stay byte-intact;
 *      the first closed `@<valid-host>` truncates the mask, original scheme bytes preserved),
 *   5. the independent linear sensitive ?query pass, then sensitive/credentialed #fragment strip.
 * `containsSecretToken` shares exactly the same scanner and six-entry exception table.
 */
export function redactSecretTokens(text: string, label: (secret: string) => string): string {
  let out = text;
  for (const re of secretRedactRegexes()) out = out.replace(re, (match) => label(match));
  const tracked = redactUrlCredentialsTrackRanges(out, label);
  out = tracked.text;
  // HIGH_ENTROPY_TOKEN_RE runs on the original bytes outside every masked authority range; its
  // lookaheads never observe synthetic characters (exact R100 semantics, no shield tags).
  if (tracked.maskedAuthorities.length === 0) {
    out = out.replace(HIGH_ENTROPY_TOKEN_RE, (match) => label(match));
  } else {
    let rebuilt = "";
    let cursor = 0;
    for (const auth of tracked.maskedAuthorities) {
      rebuilt += out.slice(cursor, auth.start).replace(HIGH_ENTROPY_TOKEN_RE, (match) => label(match));
      rebuilt += out.slice(auth.start, auth.end);
      cursor = auth.end;
    }
    out = rebuilt + out.slice(cursor).replace(HIGH_ENTROPY_TOKEN_RE, (match) => label(match));
  }
  const spans = r12ScanSingleLineAuthorities(out, tracked.maskedAuthorities);
  let rebuilt = "";
  let cursor = 0;
  let maskedAny = false;
  for (const span of spans) {
    if (span.kind !== "mask") continue;
    maskedAny = true;
    rebuilt += out.slice(cursor, span.replaceStart);
    rebuilt += label(out.slice(span.replaceStart, span.replaceEnd));
    cursor = span.replaceEnd;
  }
  if (maskedAny) out = rebuilt + out.slice(cursor);
  out = r12RedactSensitiveQueriesLinear(out, label);
  return stripUrlFragmentsAfterR15(out);
}

/** True when `text` contains any shared token-shaped credential. Shares the pure-index
 * single-line scanner and the six-entry AUTHORITY_EXCEPTION_TABLE with redactSecretTokens;
 * sensitive query parameters alone keep the r8/r10 caliber (not reported without a credential). */
export function containsSecretToken(text: string): boolean {
  if (SECRET_TOKEN_PATTERNS.some(({ regex }) => regex.test(text)) || containsUrlCredential(text)) return true;
  if (!text.includes("://")) return false;
  return r12ScanSingleLineAuthorities(text, []).some((span) => span.kind === "mask");
}
