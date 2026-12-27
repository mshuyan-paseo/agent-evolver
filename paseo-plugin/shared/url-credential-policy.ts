// AUTO-GENERATED from src/utils/url-credential-policy.ts by scripts/sync-url-credential-policy.mjs; do not edit.
/**
 * R142 default-deny single-line/bounded-multiline linear URL credential & sensitive query policy.
 *
 * Single authoritative engine (P-ARCH-04) consumed by both root `src/utils/secret-patterns.ts`
 * and plugin `paseo-plugin/server/core-lifecycle.ts` (synced byte-for-byte via
 * `scripts/sync-url-credential-policy.mjs`). Zero external dependencies; Node built-ins only.
 *
 * Security model ("default-deny"):
 *   Every URL candidate (`scheme://`, WHATWG special-scheme noncanonical separators, or
 *   WHATWG control-gapped schemes) is judged once in linear O(n) time. Only strictly proven
 *   credential-free or already-masked URLs are preserved; any unclosed, ambiguous, or
 *   credential-bearing head is masked, and sensitive query/fragment parameter values are masked.
 *
 * Public API:
 *   scanUrlCredentials(text, label) -> UrlPolicyScanResult
 *   findUrlCredentialSpans(text)    -> UrlCredentialSpan[]
 *   containsUrlSecret(text)         -> boolean (exact same scan as redaction; zero drift)
 */

export interface UrlCredentialSpan {
  start: number;
  end: number;
  prefixEnd: number;
  passwordEnd: number;
}

export interface UrlPolicyScanResult {
  text: string;
  changed: boolean;
  credentialMasked: boolean;
  queryMasked: boolean;
  credentialSpans: UrlCredentialSpan[];
}

const MARKER_SRC = String.raw`(?:\[REDACTED(?::[^\]]+)?\]|<redacted>|<REDACTED:[^>]+>|\[redacted\]|\[邮箱已隐藏\]|\*\*\*)`;
const MARKER_RE = new RegExp(MARKER_SRC, "y");
const PLACEHOLDER_HOST_RE = /(?:<IP>|<INTERNAL_HOST>)/y;
const ALREADY_USERINFO_RE = new RegExp(String.raw`^(?:[^\s:/]*:)?${MARKER_SRC}$`);
const SENSITIVE_ENDS = [
  "token",
  "secret",
  "password",
  "passwd",
  "pwd",
  "apikey",
  "signature",
  "credential",
  "session",
  "sessionid",
  "authorization",
  "accesskey",
  "accesskeyid",
  "oauthcode",
  "authcode",
];
const SENSITIVE_EXACT = new Set(["auth", "sig", "bearer"]);
const BRACKET_OR_QUOTE = new Set("()[]{}'\"".split(""));
const TRAILING_PUNCT = new Set(",;)]}'`。，；！？、）】》”’".split(""));
const CLEAN_URL_TRAILING_PUNCT = new Set(".,;:)]}'`。，；！？、）】》”’".split(""));
const MULTI_URL_SEP = new Set(",;，；)]}".split(""));
const OPEN_WRAPPERS = new Set("([{'`".split(""));
const LABEL_HOST = /^[A-Za-z0-9_](?:[A-Za-z0-9_-]{0,61}[A-Za-z0-9_])?$/;
const IPV4_PART = /^(?:0|[1-9]\d{0,2})$/;
const DANGLING_USER_RE = /^[^/?#@:\s]*:/;
const SPECIAL_URL_SCHEME_RE = /^(?:ftp|file|https?|wss?)$/;
const KNOWN_URL_SCHEME_RE = /^(?:ftp|file|https?|wss?|ssh|git|git\+ssh|ssh\+git)$/;
const MAX_KNOWN_URL_SCHEME_LEN = 7; // "git+ssh" / "ssh+git"
const URL_CONTROL_CHARS = /[\t\r\n]/g;

function isAlpha(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
}
function isDigit(c: number): boolean {
  return c >= 48 && c <= 57;
}
function isCtrlCode(c: number): boolean {
  return c === 9 || c === 10 || c === 13;
}
function isSchemeTail(c: number): boolean {
  return isAlpha(c) || isDigit(c) || c === 43 || c === 45 || c === 46; // + - .
}
function isPrevDisallowed(c: number): boolean {
  return isSchemeTail(c) || c === 95; // _
}
/** Whitespace characters (explicitly excluding U+FEFF BOM and zero-width format chars). */
function isSpaceCode(c: number): boolean {
  return (
    c === 32 ||
    (c >= 9 && c <= 13) ||
    c === 0x00a0 ||
    c === 0x1680 ||
    (c >= 0x2000 && c <= 0x200a) ||
    c === 0x2028 ||
    c === 0x2029 ||
    c === 0x202f ||
    c === 0x205f ||
    c === 0x3000
  );
}
function isLineBreak(c: number): boolean {
  return c === 10 || c === 13 || c === 0x2028 || c === 0x2029;
}
/** Rule 1 terminators: whitespace, `"`, `<`, `>`, or EOL. */
function isFragmentTerminator(c: number): boolean {
  return c === 34 || c === 60 || c === 62 || isSpaceCode(c);
}
function isContinuationDelimiter(c: number): boolean {
  return c === 34 || c === 60 || c === 62 || isSpaceCode(c);
}
function isHostChar(c: number): boolean {
  if (c < 128) return isAlpha(c) || isDigit(c) || c === 46 || c === 45 || c === 95 || c === 37; // allow % for percent-encoded hosts
  if (isSpaceCode(c)) return false;
  if ((c >= 0x2000 && c <= 0x206f) || c === 0xfeff) return false;
  if (
    (c >= 0x3000 && c <= 0x303f) ||
    (c >= 0xff00 && c <= 0xff20) ||
    (c >= 0xff3b && c <= 0xff40) ||
    (c >= 0xff5b && c <= 0xffef)
  ) {
    return false;
  }
  return true;
}
function isOnlyTrailingPunct(text: string, from: number, to: number): boolean {
  for (let i = from; i < to; i += 1) {
    if (!TRAILING_PUNCT.has(text[i]!)) return false;
  }
  return true;
}
function isOnlyCleanTrailingPunct(text: string, from: number, to: number): boolean {
  for (let i = from; i < to; i += 1) {
    const c = text.charCodeAt(i);
    if (CLEAN_URL_TRAILING_PUNCT.has(text[i]!)) continue;
    // Invisible Unicode format chars (ZWSP/MVS/WJ/BOM) at end of a clean authority before EOL.
    if (c === 0x180e || (c >= 0x200b && c <= 0x200f) || (c >= 0x202a && c <= 0x202e) || (c >= 0x2060 && c <= 0x206f) || c === 0xfeff) {
      continue;
    }
    return false;
  }
  return true;
}

function countPrecedingBackslashes(text: string, pos: number, floor: number): number {
  let n = 0;
  let i = pos - 1;
  while (i >= floor && text.charCodeAt(i) === 92) {
    n += 1;
    i -= 1;
  }
  return n;
}

function markerAt(text: string, i: number, end: number): string | null {
  MARKER_RE.lastIndex = i;
  const m = MARKER_RE.exec(text);
  return m !== null && MARKER_RE.lastIndex <= end ? m[0] : null;
}

/** Matches `<IP>` or `<INTERNAL_HOST>` placeholder hosts produced by plugin network redaction. */
function placeholderHostAt(text: string, i: number, end: number): string | null {
  PLACEHOLDER_HOST_RE.lastIndex = i;
  const m = PLACEHOLDER_HOST_RE.exec(text);
  return m !== null && PLACEHOLDER_HOST_RE.lastIndex <= end ? m[0] : null;
}

/**
 * Bounded O(1) check whether index `s` lies inside an open double-quoted string on the same
 * physical line (e.g. JSON `"url":"https://..."` or `"error":"fatal: https://..."`).
 */
function isInsideDoubleQuotedString(text: string, s: number): boolean {
  if (s <= 0) return false;
  if (text.charCodeAt(s - 1) === 34 && countPrecedingBackslashes(text, s - 1, Math.max(0, s - 32)) % 2 === 0) {
    return true;
  }
  const floor = Math.max(0, s - 256);
  let lineStart = s;
  while (lineStart > floor && !isLineBreak(text.charCodeAt(lineStart - 1))) lineStart -= 1;
  let inDoubleQuote = false;
  for (let i = lineStart; i < s; i += 1) {
    if (text.charCodeAt(i) === 34 && countPrecedingBackslashes(text, i, lineStart) % 2 === 0) {
      inDoubleQuote = !inDoubleQuote;
    }
  }
  return inDoubleQuote;
}

/** Returns index right after canonical `scheme://` starting at `pos`, else -1. */
function schemeAt(text: string, pos: number, limit: number): number {
  if (pos >= limit || !isAlpha(text.charCodeAt(pos))) return -1;
  const maxK = Math.min(limit, pos + 64);
  let k = pos + 1;
  while (k < maxK && isSchemeTail(text.charCodeAt(k))) k += 1;
  if (
    k + 2 < limit &&
    text.charCodeAt(k) === 58 &&
    text.charCodeAt(k + 1) === 47 &&
    text.charCodeAt(k + 2) === 47
  ) {
    return k + 3;
  }
  return -1;
}

/**
 * Checks whether a separator at `pos` (in `,;，；)]}`) immediately precedes another
 * `scheme://` URL (optionally wrapped by opening brackets/quotes or a short `label：` / `url=` prefix).
 */
function hasSchemeAfterSeparator(text: string, pos: number, limit: number): boolean {
  let p = pos + 1;
  while (p < limit && OPEN_WRAPPERS.has(text[p]!)) p += 1;
  if (schemeAt(text, p, limit) >= 0) return true;
  const scanEnd = Math.min(limit, p + 16);
  for (let q = p; q < scanEnd; q += 1) {
    const ch = text[q]!;
    if (
      isFragmentTerminator(text.charCodeAt(q)) ||
      ch === "/" ||
      ch === "@" ||
      ch === "?" ||
      ch === "#" ||
      ch === ":"
    ) {
      break;
    }
    if (ch === "：" || ch === "=") {
      let r = q + 1;
      while (r < limit && OPEN_WRAPPERS.has(text[r]!)) r += 1;
      return schemeAt(text, r, limit) >= 0;
    }
  }
  return false;
}

function validIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  for (const part of parts) if (!IPV4_PART.test(part) || Number(part) > 255) return false;
  return true;
}

/** Strict host proof: DNS labels (ASCII/IDN/WHATWG percent-encoded), dotted IPv4, or bracketed IPv6 (with optional zone-id). */
export function validHost(host: string): boolean {
  if (!host) return false;
  if (host[0] === "[") {
    if (host[host.length - 1] !== "]") return false;
    let inner = host.slice(1, -1);
    const zone = inner.indexOf("%");
    if (zone >= 0) {
      const zonePart = inner.slice(zone);
      if (!/^(?:%25|%)[A-Za-z0-9._-]+$/.test(zonePart)) return false;
      inner = inner.slice(0, zone);
    }
    if (!inner || !inner.includes(":") || /[\s/?#@\\[\]]/.test(inner)) return false;
    try {
      const parsed = new URL("http://[" + inner + "]");
      return parsed.hostname.startsWith("[") && parsed.hostname.endsWith("]");
    } catch {
      return false;
    }
  }
  if (/[\s/?#:@\\]/.test(host)) return false;
  if (host.includes("%")) {
    // Allow valid WHATWG percent-encoded host tokens (e.g. `%67ithub.com`), reject malformed escapes.
    if (/%(?![0-9A-Fa-f]{2})/.test(host)) return false;
    if (host.length > 253) return false;
    const masked = host.replace(/%[0-9A-Fa-f]{2}/g, "A");
    if (!/[A-Za-z0-9]/.test(masked)) return false;
    try {
      const parsed = new URL("http://" + host);
      if (!parsed.hostname) return false;
      return validHost(parsed.hostname);
    } catch {
      return false;
    }
  }
  let ascii = host;
  if (/[^\x00-\x7f]/.test(host)) {
    try {
      const parsed = new URL("http://" + host);
      if (parsed.port || parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) {
        return false;
      }
      ascii = parsed.hostname;
    } catch {
      return false;
    }
    if (!ascii || /[^\x00-\x7f]/.test(ascii)) return false;
  }
  if (ascii.length > 253) return false;
  if (ascii.endsWith(".")) ascii = ascii.slice(0, -1);
  if (!ascii || !/[A-Za-z0-9]/.test(ascii)) return false;
  if (/^[0-9.]+$/.test(ascii)) return validIpv4(ascii);
  const labels = ascii.split(".");
  for (const label of labels) {
    if (label.length === 0 || label.length > 63 || !LABEL_HOST.test(label)) return false;
  }
  return true;
}

function readHostToken(text: string, start: number, limit: number): { token: string; end: number } | null {
  if (start >= limit) return null;
  if (text[start] === "[") {
    const maxClose = Math.min(limit, start + 64);
    const close = text.indexOf("]", start + 1);
    if (close < 0 || close >= maxClose) return null;
    const token = text.slice(start, close + 1);
    return validHost(token) ? { token, end: close + 1 } : null;
  }
  const maxEnd = Math.min(limit, start + 260);
  let end = start;
  while (end < maxEnd && isHostChar(text.charCodeAt(end))) end += 1;
  if (end === start) return null;
  const token = text.slice(start, end);
  return validHost(token) ? { token, end } : null;
}

/** WHATWG decimal port (0..65535, arbitrary leading zeros allowed; rejects 65536/overflow/non-digits). */
function isValidDecimalPort(portStr: string): boolean {
  if (portStr.length === 0) return false;
  let i = 0;
  while (i < portStr.length && portStr.charCodeAt(i) === 48) i += 1;
  if (i === portStr.length) return true; // all zeros -> port 0
  const sig = portStr.slice(i);
  if (sig.length > 5) return false;
  const port = Number(sig);
  return Number.isSafeInteger(port) && port >= 0 && port <= 65535;
}

/** `host[:0-65535]`; returns null when no strict authority proof exists. */
export function parseAuthority(text: string, start: number, limit: number): { end: number; hasPort: boolean } | null {
  const host = readHostToken(text, start, limit);
  if (host === null) return null;
  let end = host.end;
  let hasPort = false;
  if (end < limit && text.charCodeAt(end) === 58) {
    // ':'
    let p = end + 1;
    while (p < limit && isDigit(text.charCodeAt(p))) p += 1;
    if (p === end + 1) return null;
    // Allow sentence-final `.` right after digits (e.g. `https://example.com:8080. contact ...`),
    // while still rejecting host-like suffixes such as `:80abc` or `:80.com`.
    if (p < limit && isHostChar(text.charCodeAt(p))) {
      if (!(text.charCodeAt(p) === 46 && isOnlyCleanTrailingPunct(text, p, limit))) return null;
    }
    if (!isValidDecimalPort(text.slice(end + 1, p))) return null;
    end = p;
    hasPort = true;
  }
  return { end, hasPort };
}

export function isSensitiveKey(rawKey: string): boolean {
  const key = rawKey.toLowerCase().replace(/[-_]/g, "");
  if (SENSITIVE_EXACT.has(key)) return true;
  for (const suffix of SENSITIVE_ENDS) if (key.endsWith(suffix)) return true;
  return false;
}

function isShortNumericStatusCode(rawValue: string): boolean {
  let inner = rawValue;
  if (
    inner.length >= 2 &&
    ((inner[0] === '"' && inner[inner.length - 1] === '"') || (inner[0] === "'" && inner[inner.length - 1] === "'"))
  ) {
    inner = inner.slice(1, -1);
  }
  return /^\d{1,5}$/.test(inner);
}

/**
 * Finds `[vs, ve)` value spans of sensitive query/fragment parameters (`[?&;#]key=val`)
 * inside `[start, end)`, including double-quoted parameter values (`?token="SECRET"`).
 */
function findSensitiveParamValues(
  text: string,
  start: number,
  end: number,
  allowAmpStart: boolean,
): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let i = start;
  let seenQueryOrHash = allowAmpStart;
  while (i < end) {
    const ch = text[i]!;
    if (ch === "?" || ch === "#") {
      seenQueryOrHash = true;
    } else if ((ch === "&" || ch === ";") && seenQueryOrHash) {
      // valid parameter delimiter
    } else {
      i += 1;
      continue;
    }
    const keyStart = i + 1;
    let eq = keyStart;
    const keyMax = Math.min(end, keyStart + 48);
    while (eq < keyMax) {
      const kc = text.charCodeAt(eq);
      if (kc === 61) break; // '='
      if (!(isAlpha(kc) || isDigit(kc) || kc === 45 || kc === 95)) {
        eq = -1;
        break;
      }
      eq += 1;
    }
    if (eq > keyStart && eq < end && text.charCodeAt(eq) === 61) {
      const key = text.slice(keyStart, eq);
      let ve = eq + 1;
      if (ve < end && text.charCodeAt(ve) === 34) {
        // Double-quoted query value (e.g. `?token="SECRET"&page=2`): step to matching closing `"`.
        let qEnd = ve + 1;
        while (qEnd < end && !isSpaceCode(text.charCodeAt(qEnd))) {
          if (text.charCodeAt(qEnd) === 34 && countPrecedingBackslashes(text, qEnd, ve) % 2 === 0) {
            qEnd += 1;
            break;
          }
          qEnd += 1;
        }
        ve = qEnd;
      } else {
        while (ve < end) {
          const vc = text[ve]!;
          if (vc === "&" || vc === ";" || vc === "#" || isFragmentTerminator(text.charCodeAt(ve))) break;
          ve += 1;
        }
      }
      if (ve > eq + 1) {
        const val = text.slice(eq + 1, ve);
        const sensitive =
          isSensitiveKey(key) || (key.toLowerCase() === "code" && !isShortNumericStatusCode(val));
        if (sensitive) ranges.push([eq + 1, ve]);
      }
      i = ve;
      continue;
    }
    i += 1;
  }
  return ranges;
}

function indexInRanges(pos: number, ranges: ReadonlyArray<[number, number]>): boolean {
  for (let i = 0; i < ranges.length; i += 1) {
    const r = ranges[i]!;
    if (pos >= r[0] && pos < r[1]) return true;
  }
  return false;
}

/** Rule 5: mask every non-bracket/quote run of a sensitive value; keep markers/brackets/trailing punct idempotent. */
function maskValue(value: string, label: (secret: string) => string): { value: string; changed: boolean } {
  let out = "";
  let i = 0;
  let run = -1;
  let changed = false;
  const flush = (to: number) => {
    if (run < 0) return;
    let end = to;
    while (end > run && TRAILING_PUNCT.has(value[end - 1]!)) end -= 1;
    if (end > run) {
      const raw = value.slice(run, end);
      const masked = label(raw);
      if (masked !== raw) changed = true;
      out += masked;
    }
    if (end < to) out += value.slice(end, to);
    run = -1;
  };
  while (i < value.length) {
    const marker = markerAt(value, i, value.length);
    if (marker !== null) {
      flush(i);
      out += marker;
      i += marker.length;
      continue;
    }
    const ch = value[i]!;
    if (BRACKET_OR_QUOTE.has(ch)) {
      flush(i);
      out += ch;
      i += 1;
      continue;
    }
    if (run < 0) run = i;
    i += 1;
  }
  flush(value.length);
  return { value: out, changed };
}

/** Rule 5 inside one URL fragment or tail. */
function maskQuery(
  fragment: string,
  label: (secret: string) => string,
  allowAmpStart = false,
): { text: string; changed: boolean } {
  const ranges = findSensitiveParamValues(fragment, 0, fragment.length, allowAmpStart);
  if (ranges.length === 0) return { text: fragment, changed: false };
  let out = "";
  let last = 0;
  let changed = false;
  for (const [vs, ve] of ranges) {
    const res = maskValue(fragment.slice(vs, ve), label);
    if (res.changed) {
      out += fragment.slice(last, vs) + res.value;
      last = ve;
      changed = true;
    }
  }
  return changed ? { text: out + fragment.slice(last), changed: true } : { text: fragment, changed: false };
}

/**
 * Last `@<valid host>` candidate inside [start,end), skipping any `@` inside a sensitive
 * query value range and rejecting email-style username `@domain:PASSWORD`.
 */
function lastValidAt(text: string, start: number, end: number, hasPriorColon = false): number {
  const sensitiveRanges = findSensitiveParamValues(text, start, end, true);
  for (let i = end - 1; i >= start; i -= 1) {
    if (text.charCodeAt(i) !== 64) continue;
    if (indexInRanges(i, sensitiveRanges)) continue;
    const h = readHostToken(text, i + 1, end);
    if (h === null) continue;
    if (h.end < end && text[h.end] === "@") continue;
    if (!hasPriorColon && h.end < end && text.charCodeAt(h.end) === 58) {
      const colonBefore = text.indexOf(":", start);
      if (colonBefore < 0 || colonBefore >= i) {
        const auth = parseAuthority(text, i + 1, end);
        if (auth === null) continue;
      }
    }
    return i;
  }
  return -1;
}

/** Returns true if `[uStart, end)` already contains `:` followed by a valid non-query `@host`. */
function hasClosedCredAt(text: string, uStart: number, end: number): boolean {
  const firstColon = text.indexOf(":", uStart);
  if (firstColon < 0 || firstColon >= end) return false;
  const at = lastValidAt(text, uStart, end);
  return at > firstColon;
}

/** Rules 2a/2b/2c: strict proof that an @-bearing fragment is credential-free or already masked. */
function whitelisted(text: string, uStart: number, end: number): boolean {
  const firstAt = text.indexOf("@", uStart);
  if (firstAt < 0 || firstAt >= end) return false;
  let lastAt = firstAt;
  for (let i = end - 1; i > firstAt; i -= 1) {
    if (text.charCodeAt(i) === 64) {
      lastAt = i;
      break;
    }
  }
  // (a) scheme://host[:port][/suffix] with every @ after the authority and no suspicious colon.
  const auth = parseAuthority(text, uStart, end);
  if (auth !== null && auth.end < end) {
    const sep = text[auth.end]!;
    if (sep === "/" || sep === "?" || sep === "#") {
      const firstColon = text.indexOf(":", auth.end);
      if (firstColon < 0 || firstColon > lastAt) return true;
      // S1: when the authority itself has NO colon and is an unambiguous domain/IP/localhost
      // (e.g. `https://example.com/org:team/alice@example.com` or `?time=12:30&email=alice@...`),
      // colons strictly inside the path/query (without an embedded `://`) are not userinfo.
      if (!auth.hasPort) {
        const hostStr = text.slice(uStart, auth.end);
        if (
          (hostStr.includes(".") || hostStr.startsWith("[") || hostStr.toLowerCase() === "localhost") &&
          !text.slice(auth.end, lastAt).includes("://")
        ) {
          return true;
        }
      }
    }
  }
  // (b) scheme://user@host[:port]... with a colon-free user and no suspicious later colon before @.
  const authB = parseAuthority(text, firstAt + 1, end);
  if (authB !== null) {
    const user = text.slice(uStart, firstAt);
    if (user.length > 0 && !/[:/?#@\[\]\\\s]/.test(user)) {
      const after = authB.end;
      if (
        after === end ||
        text[after] === "/" ||
        text[after] === "?" ||
        text[after] === "#" ||
        isOnlyTrailingPunct(text, after, end)
      ) {
        const firstColon = text.indexOf(":", after);
        if (firstColon < 0 || firstColon > lastAt) return true;
      }
    }
  }
  // (c) already-masked userinfo form: marker@host or user:marker@host (email-style user allowed),
  // including plugin network placeholder hosts `<IP>` and `<INTERNAL_HOST>` (R142-06).
  const checkAlreadyAt = (at: number): boolean => {
    if (at < uStart || at >= end || text.charCodeAt(at) !== 64) return false;
    if (!ALREADY_USERINFO_RE.test(text.slice(uStart, at))) return false;
    const ph = placeholderHostAt(text, at + 1, end);
    if (ph !== null) {
      let after = at + 1 + ph.length;
      if (after < end && text.charCodeAt(after) === 58) {
        let p = after + 1;
        while (p < end && isDigit(text.charCodeAt(p))) p += 1;
        if (p > after + 1 && isValidDecimalPort(text.slice(after + 1, p))) after = p;
      }
      if (at === lastAt) {
        return (
          after === end ||
          text[after] === "/" ||
          text[after] === "?" ||
          text[after] === "#" ||
          isOnlyTrailingPunct(text, after, end)
        );
      }
      if (
        after < end &&
        (text[after] === "/" || text[after] === "?" || text[after] === "#")
      ) {
        const firstColon = text.indexOf(":", after);
        if (firstColon < 0 || firstColon > lastAt) return true;
      }
      return false;
    }
    const hostOnly = readHostToken(text, at + 1, end);
    if (hostOnly === null) return false;
    if (at === lastAt) return true;
    const authC = parseAuthority(text, at + 1, end);
    if (authC === null) return false;
    const after = authC.end;
    if (
      after === end ||
      text[after] === "/" ||
      text[after] === "?" ||
      text[after] === "#" ||
      isOnlyTrailingPunct(text, after, end)
    ) {
      const firstColon = text.indexOf(":", after);
      if (firstColon < 0 || firstColon > lastAt) return true;
    }
    return false;
  };
  const m0 = markerAt(text, uStart, end);
  if (m0 !== null && checkAlreadyAt(uStart + m0.length)) return true;
  const colon = text.indexOf(":", uStart);
  if (colon >= uStart && colon < end) {
    const m1 = markerAt(text, colon + 1, end);
    if (m1 !== null && checkAlreadyAt(colon + 1 + m1.length)) return true;
  }
  return false;
}

/**
 * Finds the end of a URL fragment starting at `uStart`, stepping over inline redaction markers
 * (`<REDACTED:...>`, `[REDACTED]`, etc.) and serialized JSON escaped quotes (odd backslash runs
 * before `"`), and splitting at multi-URL separators only when the prefix already closes a URL.
 */
function findFragmentEnd(text: string, uStart: number, n: number, urlQuoted: boolean): number {
  const authAtStart = parseAuthority(text, uStart, n);
  const cleanHostEnd = authAtStart !== null ? authAtStart.end : -1;
  const cleanHasPathSep =
    cleanHostEnd > uStart &&
    cleanHostEnd < n &&
    (text[cleanHostEnd] === "/" || text[cleanHostEnd] === "?" || text[cleanHostEnd] === "#");

  let seenColon = false;
  let closedCredHostEnd = -1;
  let alreadyMaskedAtStart = false;
  let e = uStart;

  while (e < n) {
    const c = text.charCodeAt(e);
    if (c === 60 || c === 91) {
      const m = markerAt(text, e, n);
      if (m !== null) {
        if (m.includes(":")) seenColon = true;
        e += m.length;
        continue;
      }
      if (c === 60) {
        // R142-06: preserve `<IP>` / `<INTERNAL_HOST>` right after already-masked `[REDACTED]@` or scheme://.
        if (
          e === uStart ||
          (e > uStart && text.charCodeAt(e - 1) === 64 && ALREADY_USERINFO_RE.test(text.slice(uStart, e - 1)))
        ) {
          const ph = placeholderHostAt(text, e, n);
          if (ph !== null) {
            if (e > uStart) alreadyMaskedAtStart = true;
            e += ph.length;
            continue;
          }
        }
        break;
      }
    }
    if (c === 34) {
      // Serialized JSON escaped quote (`\"` with odd preceding backslashes) is interior content.
      if (countPrecedingBackslashes(text, e, uStart) % 2 === 1) {
        e += 1;
        continue;
      }
      // R142-05: double-quoted query value (`?token="SECRET"&page=2`) in unquoted text belongs to this URL.
      if (!urlQuoted && e > uStart && text.charCodeAt(e - 1) === 61) {
        let qEnd = e + 1;
        while (qEnd < n && !isSpaceCode(text.charCodeAt(qEnd))) {
          if (text.charCodeAt(qEnd) === 34 && countPrecedingBackslashes(text, qEnd, e) % 2 === 0) {
            qEnd += 1;
            break;
          }
          qEnd += 1;
        }
        if (qEnd > e + 1 && text.charCodeAt(qEnd - 1) === 34) {
          e = qEnd;
          continue;
        }
      }
      break;
    }
    if (isFragmentTerminator(c)) break;
    const ch = text[e]!;
    if (ch === ":") {
      seenColon = true;
    } else if (ch === "@") {
      const h = readHostToken(text, e + 1, n);
      if (h !== null && !(h.end < n && text[h.end] === "@")) {
        const isAlready = ALREADY_USERINFO_RE.test(text.slice(uStart, e));
        if (isAlready) alreadyMaskedAtStart = true;
        if (seenColon || isAlready) {
          closedCredHostEnd = h.end;
        } else if (e > uStart && !/[:/?#@\[\]\\\s]/.test(text.slice(uStart, e))) {
          const authAfter = parseAuthority(text, e + 1, n);
          if (authAfter !== null) {
            const ae = authAfter.end;
            if (
              ae === n ||
              isFragmentTerminator(text.charCodeAt(ae)) ||
              text[ae] === "/" ||
              text[ae] === "?" ||
              text[ae] === "#" ||
              MULTI_URL_SEP.has(text[ae]!) ||
              TRAILING_PUNCT.has(text[ae]!)
            ) {
              closedCredHostEnd = authAfter.end;
            }
          }
        }
      }
    } else if (ch === "=" && e > uStart) {
      const prefixSafeToSplitEq =
        (cleanHostEnd > uStart && cleanHasPathSep) ||
        (closedCredHostEnd > 0 && closedCredHostEnd <= e && (!seenColon || alreadyMaskedAtStart));
      if (prefixSafeToSplitEq && schemeAt(text, e + 1, n) >= 0) {
        return e + 1;
      }
    } else if (MULTI_URL_SEP.has(ch) && e > uStart) {
      const prefixClosed =
        (cleanHostEnd > uStart && (cleanHasPathSep || cleanHostEnd === e)) ||
        (closedCredHostEnd > 0 && closedCredHostEnd <= e);
      if (prefixClosed && hasSchemeAfterSeparator(text, e, n)) {
        return e;
      }
    }
    e += 1;
  }
  return e;
}

/**
 * Checks whether a closing `"` at `e` closes a JSON string field boundary (e.g.
 * `{"url":"...","email":"..."}` or `{"url":"..."}`), never blocking raw password quotes
 * such as `"wss://u:p",TAIL@host` or `https://u:p"TAIL@host`.
 */
function isJsonOrQuotedFieldBoundary(text: string, _s: number, uStart: number, e: number, _hasClosed: boolean, urlQuoted: boolean): boolean {
  if (!urlQuoted || e >= text.length || text.charCodeAt(e) !== 34) return false;
  // Unescaped quote immediately preceded by even >0 backslashes in a JSON string (e.g. `\\"`).
  const bs = countPrecedingBackslashes(text, e, uStart);
  if (bs > 0 && bs % 2 === 0) return true;
  const next = text[e + 1];
  if (next === undefined || next === "}" || next === "]" || isSpaceCode(next.charCodeAt(0))) return true;
  if (next === ",") {
    let p = e + 2;
    while (p < text.length && isSpaceCode(text.charCodeAt(p))) p += 1;
    // JSON next property/element starts with `"`, `{`, `[`, or EOL; raw quote-comma-password does not.
    if (p >= text.length || text[p] === '"' || text[p] === "{" || text[p] === "[") return true;
  }
  return false;
}

interface ContinuationMatch {
  atPos: number;
  tokEnd: number;
  tailText: string;
  queryChanged: boolean;
}

/**
 * Checks whether an unescaped `"` at `pos` closes a JSON string field boundary
 * (`{"url":"...","email":"..."}` or `{"url":"..."}`), returning true ONLY when the URL
 * actually resides inside a double-quoted string (`urlQuoted === true`, R142-02).
 */
function isJsonClosingQuoteAt(text: string, pos: number, urlQuoted: boolean): boolean {
  if (!urlQuoted || pos >= text.length || text.charCodeAt(pos) !== 34) return false;
  const next = text[pos + 1];
  if (next === undefined || next === "}" || next === "]" || isSpaceCode(next.charCodeAt(0))) return true;
  if (next === ",") {
    let p = pos + 2;
    while (p < text.length && isSpaceCode(text.charCodeAt(p))) p += 1;
    if (p >= text.length || text[p] === '"' || text[p] === "{" || text[p] === "[") return true;
  }
  return false;
}

/**
 * Checks whether `frag` closes an unquoted enclosing `{` or `[` container that opened on the same
 * physical line before `s` (e.g. `{url: https://user:pass/a} email alice@example.com` or
 * `[https://user:pass/a], alice@example.com`).
 */
function closesUnquotedEnclosingContainer(text: string, s: number, frag: string): boolean {
  let closeCh = "";
  let trimmed = frag;
  while (trimmed.length > 0 && (trimmed.endsWith(",") || trimmed.endsWith(";"))) {
    trimmed = trimmed.slice(0, -1);
  }
  if (trimmed.endsWith("}")) closeCh = "{";
  else if (trimmed.endsWith("]")) closeCh = "[";
  else return false;
  // Bounded O(1) scan back on the same physical line (max 256 chars) for an unquoted opener.
  const floor = Math.max(0, s - 256);
  let lineStart = s;
  while (lineStart > floor && !isLineBreak(text.charCodeAt(lineStart - 1))) lineStart -= 1;
  let inDoubleQuote = false;
  let depth = 0;
  for (let i = lineStart; i < s; i += 1) {
    const ch = text[i]!;
    if (ch === '"' && countPrecedingBackslashes(text, i, lineStart) % 2 === 0) {
      inDoubleQuote = !inDoubleQuote;
    } else if (!inDoubleQuote) {
      if (ch === closeCh) depth += 1;
      else if ((closeCh === "{" && ch === "}") || (closeCh === "[" && ch === "]")) depth = Math.max(0, depth - 1);
    }
  }
  return !inDoubleQuote && depth > 0;
}

/**
 * Bounded forward search across rule-1 terminators (whitespace, `"`, `<`, `>`, or up to 2 line
 * breaks, max 512 chars) for a closing `@<validHost>`. Aborts immediately on another independent
 * `scheme://` URL, a JSON closing quote, or a new JSON object/array literal (`{"` / `["`).
 */
function findContinuationClosingAt(
  text: string,
  from: number,
  label: (secret: string) => string,
  requireUrlAfterHost: boolean,
  maxBreaks = 2,
  urlQuoted = false,
): ContinuationMatch | null {
  const n = text.length;
  const limit = Math.min(n, from + 512);
  let i = from;
  let breaks = 0;

  while (i < limit) {
    const c = text.charCodeAt(i);
    if (c === 13 || c === 10) {
      if (c === 13 && i + 1 < limit && text.charCodeAt(i + 1) === 10) i += 2;
      else i += 1;
      breaks += 1;
      if (breaks > maxBreaks) return null;
      continue;
    }
    if (c === 34) {
      if (isJsonClosingQuoteAt(text, i, urlQuoted)) return null;
      i += 1;
      continue;
    }
    if (c === 60) {
      const m = markerAt(text, i, limit);
      if (m === null) {
        i += 1;
        continue;
      }
    }
    if (isContinuationDelimiter(c)) {
      i += 1;
      continue;
    }
    const tokStart = i;
    // Abort on a standalone JSON object/array literal after whitespace (e.g. `https://user:pass/a {"email":...}`)
    // or a standalone closing container line (`}\n...`, `]\n...`).
    if ((text[tokStart] === "{" || text[tokStart] === "[") && tokStart + 1 < limit && text[tokStart + 1] === '"') {
      return null;
    }
    if (breaks > 0 && (text[tokStart] === "}" || text[tokStart] === "]")) {
      let cEnd = tokStart + 1;
      while (cEnd < limit && (text[cEnd] === "}" || text[cEnd] === "]" || text[cEnd] === "," || text[cEnd] === ";")) {
        cEnd += 1;
      }
      if (cEnd === limit || isContinuationDelimiter(text.charCodeAt(cEnd))) return null;
    }
    let tokEnd = tokStart;
    let closedHostEnd = -1;
    while (tokEnd < limit) {
      const tc = text.charCodeAt(tokEnd);
      if (tc === 60 || tc === 91) {
        const m = markerAt(text, tokEnd, limit);
        if (m !== null) {
          tokEnd += m.length;
          continue;
        }
        if (tc === 60) break;
      }
      if (tc === 34) {
        if (countPrecedingBackslashes(text, tokEnd, tokStart) % 2 === 1) {
          tokEnd += 1;
          continue;
        }
        break;
      }
      if (isContinuationDelimiter(tc)) break;
      const tch = text[tokEnd]!;
      // Abort (before closing `@host`) or stop token (after closing `@host`) at another `scheme://`.
      if (
        isAlpha(tc) &&
        (tokEnd === tokStart ||
          (!isSchemeTail(text.charCodeAt(tokEnd - 1)) &&
            text.charCodeAt(tokEnd - 1) !== 95 &&
            text.charCodeAt(tokEnd - 1) !== 58)) &&
        schemeAt(text, tokEnd, limit) >= 0
      ) {
        if (closedHostEnd > 0) break;
        return null;
      }
      if (tch === "@") {
        const h = readHostToken(text, tokEnd + 1, limit);
        if (h !== null && !(h.end < limit && text[h.end] === "@")) {
          closedHostEnd = h.end;
        }
      } else if (
        closedHostEnd > 0 &&
        closedHostEnd <= tokEnd &&
        MULTI_URL_SEP.has(tch) &&
        hasSchemeAfterSeparator(text, tokEnd, n)
      ) {
        break;
      }
      tokEnd += 1;
    }
    const atPos = lastValidAt(text, tokStart, tokEnd, true);
    if (atPos >= 0) {
      if (requireUrlAfterHost) {
        const hostTok = readHostToken(text, atPos + 1, tokEnd);
        if (hostTok === null) return null;
        const afterHost = hostTok.end;
        const afterCh = afterHost < tokEnd ? text[afterHost] : undefined;
        const hasUrlContinuation =
          afterCh === "/" ||
          afterCh === "?" ||
          afterCh === "#" ||
          (afterCh === ":" && parseAuthority(text, atPos + 1, tokEnd) !== null);
        if (!hasUrlContinuation) return null;
      }
      const tail = text.slice(atPos, tokEnd);
      const q = maskQuery(tail, label, true);
      return { atPos, tokEnd, tailText: q.text, queryChanged: q.changed };
    }
    // If this token ended at a JSON closing quote (e.g. `space","email":...`), abort immediately.
    if (tokEnd < limit && text.charCodeAt(tokEnd) === 34 && isJsonClosingQuoteAt(text, tokEnd, urlQuoted)) {
      return null;
    }
    i = tokEnd;
  }
  return null;
}

/**
 * Checks whether a bare authority without `:` or `@` ending at an ASCII control gap (`\t`/`\r`/`\n`)
 * continues into a control-split userinfo password (e.g. `https://USER\t:PASS@localhost`,
 * `https://user.name\n:PASS@localhost`, or `https://US\nER:PASS@localhost`).
 * Rejects `:80@example.com` (pure numeric port + mention) and dotted host + newline + `user:pass@host`.
 */
function hasCtrlSplitColonPassword(text: string, uStart: number, e: number): boolean {
  let p = e;
  let sawNewline = false;
  while (p < text.length && isCtrlCode(text.charCodeAt(p))) {
    if (text.charCodeAt(p) === 10 || text.charCodeAt(p) === 13) sawNewline = true;
    p += 1;
  }
  if (p >= text.length) return false;
  const maxQ = Math.min(text.length, p + 512);
  let colonPos = -1;
  if (text.charCodeAt(p) === 58) {
    colonPos = p;
  } else {
    // Allow control-split username (`US\tER:PASS@host` / `US\nER:PASS@host`) only when the prefix
    // has no dot (so `https://github.com\nuser:pass@example.com` and `https://user.name\nuser:pass@...`
    // stay preserved as separate lines).
    const prefix = text.slice(uStart, e);
    if (sawNewline && prefix.includes(".")) return false;
    let u = p;
    while (u < maxQ) {
      const ch = text[u]!;
      if (ch === ":") { colonPos = u; break; }
      if (isFragmentTerminator(text.charCodeAt(u)) || ch === "/" || ch === "?" || ch === "#" || ch === "@") return false;
      u += 1;
    }
  }
  if (colonPos < 0) return false;
  let q = colonPos + 1;
  while (q < maxQ && !isFragmentTerminator(text.charCodeAt(q)) && text[q] !== "@") q += 1;
  if (q >= maxQ || text[q] !== "@") return false;
  const pwPart = text.slice(colonPos + 1, q);
  if (pwPart.length === 0) return false;
  const hostTok = readHostToken(text, q + 1, maxQ);
  if (hostTok === null) return false;
  if (isValidDecimalPort(pwPart)) {
    const afterCh = hostTok.end < maxQ ? text[hostTok.end] : undefined;
    return (
      afterCh === "/" ||
      afterCh === "?" ||
      afterCh === "#" ||
      (afterCh === ":" && parseAuthority(text, q + 1, maxQ) !== null)
    );
  }
  return true;
}

interface UrlStartCandidate {
  start: number;
  uStart: number;
  scheme: string;
  canonicalPrefix: string;
  special: boolean;
  canonical: boolean;
  /** If this candidate was formed across control chars and its earlier segment overlaps a prior URL, fallback to the final segment. */
  lastSegStart: number;
  lastSegScheme: string;
}

/**
 * Single-pass O(n) scheme scanner with 8-slot ring buffer (no fixed length budget).
 * Recognizes:
 *   1. Canonical `scheme://` for any RFC 3986 scheme;
 *   2. Non-special schemes with WHATWG tab/CR/LF control gaps inside scheme or `://`;
 *   3. WHATWG 6 special schemes (`http/https/ws/wss/ftp/file`) with 0/1/many `/` or `\`
 *      or control gaps, skipping ordinary prose like `https: note`.
 */
function findUrlStarts(text: string): UrlStartCandidate[] {
  const n = text.length;
  const out: UrlStartCandidate[] = [];
  const RING = 8;
  const segStarts = new Int32Array(RING);
  const segEnds = new Int32Array(RING);
  const segAlpha = new Uint8Array(RING);
  let segCount = 0;
  let segWrite = 0;
  let lineRunStart = -1;
  let sawLineBreakInRun = false;
  let afterCtrl = false;

  const reset = () => {
    segCount = 0;
    segWrite = 0;
    lineRunStart = -1;
    sawLineBreakInRun = false;
    afterCtrl = false;
  };

  for (let i = 0; i < n; i += 1) {
    const c = text.charCodeAt(i);
    if (c === 58) {
      if (segCount > 0) {
        let start = -1;
        let compact = "";
        if (segCount > 1) {
          let suffix = "";
          let matchedStart = -1;
          let matchedScheme = "";
          for (let back = 0; back < segCount; back += 1) {
            const slot = (segWrite - 1 - back + RING) & (RING - 1);
            const seg = text.slice(segStarts[slot]!, segEnds[slot]!);
            suffix = seg + suffix;
            if (suffix.length > MAX_KNOWN_URL_SCHEME_LEN) break;
            if (segAlpha[slot] === 1 && KNOWN_URL_SCHEME_RE.test(suffix.toLowerCase())) {
              matchedStart = segStarts[slot]!;
              matchedScheme = suffix;
            }
          }
          if (matchedStart >= 0) {
            start = matchedStart;
            compact = matchedScheme;
          } else if (sawLineBreakInRun && lineRunStart >= 0) {
            start = lineRunStart;
            compact = text.slice(start, i).replace(URL_CONTROL_CHARS, "");
          } else {
            const oldestSlot = (segWrite - segCount + RING) & (RING - 1);
            start = segStarts[oldestSlot]!;
            compact = text.slice(start, i).replace(URL_CONTROL_CHARS, "");
          }
        } else {
          const oldestSlot = (segWrite - segCount + RING) & (RING - 1);
          start = segStarts[oldestSlot]!;
          compact = text.slice(start, i).replace(URL_CONTROL_CHARS, "");
        }

        if (start >= 0 && compact.length > 0 && isAlpha(compact.charCodeAt(0))) {
          const lastSlot = (segWrite - 1 + RING) & (RING - 1);
          const lastSegStart = segCount > 1 && segAlpha[lastSlot] === 1 ? segStarts[lastSlot]! : -1;
          const lastSegScheme = lastSegStart >= 0 ? text.slice(lastSegStart, segEnds[lastSlot]!) : "";
          const lower = compact.toLowerCase();
          const special = SPECIAL_URL_SCHEME_RE.test(lower);
          const hasCtrlInScheme = compact.length !== i - start;

          if (!hasCtrlInScheme && i + 2 < n && text.charCodeAt(i + 1) === 47 && text.charCodeAt(i + 2) === 47) {
            // Canonical `scheme://` with R142-01 handling for extra `/`, `\`, or whitespace right after `://`.
            let uStart = i + 3;
            if (special && lower !== "file") {
              let p = uStart;
              while (p < n && (text.charCodeAt(p) === 47 || text.charCodeAt(p) === 92 || isCtrlCode(text.charCodeAt(p)))) {
                p += 1;
              }
              if (p === uStart && p < n && text.charCodeAt(p) === 32) {
                // `https:// /alice:PASS`: space + extra slash(es) immediately before a colon-bearing credential.
                let q = p;
                while (q < n && (text.charCodeAt(q) === 32 || isCtrlCode(text.charCodeAt(q)))) q += 1;
                if (q < n && (text.charCodeAt(q) === 47 || text.charCodeAt(q) === 92)) {
                  while (q < n && (text.charCodeAt(q) === 47 || text.charCodeAt(q) === 92 || isCtrlCode(text.charCodeAt(q)))) q += 1;
                  const probe = text.slice(q, Math.min(n, q + 128));
                  if (/^[^/?#@:\s]+:[^\s]/.test(probe)) p = q;
                }
              }
              uStart = p;
            } else if (!special && uStart < n && (text.charCodeAt(uStart) === 47 || text.charCodeAt(uStart) === 92)) {
              // Non-special extra slash(es) like `ssh:///alice:PASS` or `redis:///alice:A B@host`:
              // advance past leading `/` only when a real credential (`user:pass` or `@`) follows.
              let p = uStart;
              while (p < n && (text.charCodeAt(p) === 47 || text.charCodeAt(p) === 92)) p += 1;
              const probe = text.slice(p, Math.min(n, p + 128));
              if (/^[^/?#@:\s]{2,}:[^\s]/.test(probe) || /^[^/?#@:\s]+:[^/?#\s]/.test(probe) || /^[^\s]*@/.test(probe)) {
                uStart = p;
              }
            }
            out.push({
              start,
              uStart,
              scheme: lower,
              canonicalPrefix: text.slice(start, i + 3),
              special,
              canonical: true,
              lastSegStart,
              lastSegScheme,
            });
          } else if (special) {
            let p = i + 1;
            let sawSlashOrBackslash = false;
            while (p < n) {
              const pc = text.charCodeAt(p);
              if (pc === 47 || pc === 92) {
                sawSlashOrBackslash = true;
                p += 1;
              } else if (isCtrlCode(pc)) {
                p += 1;
              } else {
                break;
              }
            }
            // Reject ordinary prose such as `https: note` or trailing `http:`.
            if (p < n && !isSpaceCode(text.charCodeAt(p))) {
              if (sawSlashOrBackslash || text.charCodeAt(i + 1) !== 32) {
                out.push({
                  start,
                  uStart: p,
                  scheme: lower,
                  canonicalPrefix: `${compact}://`,
                  special: true,
                  canonical: false,
                  lastSegStart,
                  lastSegScheme,
                });
              }
            }
          } else {
            // Non-special scheme requires two slashes (with optional WHATWG tab/CR/LF control gaps).
            let p = i + 1;
            while (p < n && isCtrlCode(text.charCodeAt(p))) p += 1;
            if (p < n && text.charCodeAt(p) === 47) {
              p += 1;
              while (p < n && isCtrlCode(text.charCodeAt(p))) p += 1;
              if (p < n && text.charCodeAt(p) === 47) {
                p += 1;
                while (p < n && isCtrlCode(text.charCodeAt(p))) p += 1;
                out.push({
                  start,
                  uStart: p,
                  scheme: lower,
                  canonicalPrefix: `${compact}://`,
                  special: false,
                  canonical: false,
                  lastSegStart,
                  lastSegScheme,
                });
              }
            }
          }
        }
      }
      reset();
      continue;
    }
    if (isCtrlCode(c)) {
      if (segCount > 0) {
        afterCtrl = true;
        if (c === 10 || c === 13) {
          sawLineBreakInRun = true;
          lineRunStart = -1;
        }
      }
      continue;
    }
    if (isSchemeTail(c)) {
      if (segCount === 0) {
        if (isAlpha(c) && (i === 0 || !isPrevDisallowed(text.charCodeAt(i - 1)))) {
          segStarts[0] = i;
          segEnds[0] = i + 1;
          segAlpha[0] = 1;
          segCount = 1;
          segWrite = 1;
          lineRunStart = i;
          sawLineBreakInRun = false;
          afterCtrl = false;
        }
      } else if (afterCtrl) {
        const slot = segWrite & (RING - 1);
        const alpha = isAlpha(c) ? 1 : 0;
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

interface FragmentResult {
  output: string;
  changed: boolean;
  credential: boolean;
  query: boolean;
  end: number;
  span: UrlCredentialSpan | null;
}

function makeCredSpan(text: string, s: number, uStart: number, endAtOrFrag: number, hasAt: boolean): UrlCredentialSpan {
  const colon = text.indexOf(":", uStart);
  const prefixEnd = colon >= uStart && colon < endAtOrFrag ? colon + 1 : uStart;
  return {
    start: s,
    end: hasAt ? endAtOrFrag + 1 : endAtOrFrag,
    prefixEnd,
    passwordEnd: endAtOrFrag,
  };
}

function processFragment(
  text: string,
  cand: UrlStartCandidate,
  e: number,
  label: (secret: string) => string,
  urlQuoted: boolean,
  allowAmpStart: boolean,
): FragmentResult {
  const { start: s, uStart, canonicalPrefix, canonical } = cand;
  const original = text.slice(s, e);
  const frag = text.slice(uStart, e);
  const hasAt = frag.includes("@");
  const endsAtBreak = e === text.length || isFragmentTerminator(text.charCodeAt(e));

  // Non-canonical special-scheme without slashes (e.g. `file:readme.txt`, `http:foo`) with neither
  // `@` nor `:` nor sensitive query is ordinary non-credential text; preserve untouched.
  if (!canonical && !hasAt && !frag.includes(":") && !frag.includes("?") && !frag.includes("#")) {
    return { output: original, changed: false, credential: false, query: false, end: e, span: null };
  }

  if (!hasAt) {
    if (ALREADY_USERINFO_RE.test(frag)) {
      return { output: original, changed: false, credential: false, query: false, end: e, span: null };
    }
    // Sentence prose `https://example.com: note` (valid host + trailing `:` followed by whitespace/EOL,
    // with no password characters and no closing `@host`): preserve untouched.
    if (frag.endsWith(":") && frag.length > 1 && validHost(frag.slice(0, -1)) && endsAtBreak) {
      const nextIsSpaceOrEnd = e === text.length || isSpaceCode(text.charCodeAt(e));
      if (nextIsSpaceOrEnd) {
        const cont = e < text.length ? findContinuationClosingAt(text, e, label, true, 1, urlQuoted) : null;
        if (cont === null) {
          return { output: original, changed: false, credential: false, query: false, end: e, span: null };
        }
      }
    }
    const auth = parseAuthority(text, uStart, e);
    const clean =
      auth !== null &&
      (auth.end === e ||
        text[auth.end] === "/" ||
        text[auth.end] === "?" ||
        text[auth.end] === "#" ||
        isOnlyCleanTrailingPunct(text, auth.end, e));

    // Bare authority (`https://USER\t:PASS@localhost`, `https://user.name\n:PASS@localhost`,
    // `https://US\nER:PASS@localhost`) split by an ASCII control gap (`\t`/`\r`/`\n`).
    if (clean && auth !== null && auth.end === e && !auth.hasPort && e < text.length && isCtrlCode(text.charCodeAt(e))) {
      if (hasCtrlSplitColonPassword(text, uStart, e)) {
        const cont = findContinuationClosingAt(text, e, label, false, 2, urlQuoted);
        if (cont !== null) {
          const rawSecret = text.slice(uStart, cont.atPos);
          return {
            output: canonicalPrefix + label(rawSecret) + cont.tailText,
            changed: true,
            credential: true,
            query: cont.queryChanged,
            end: cont.tokEnd,
            span: makeCredSpan(text, s, uStart, cont.atPos, true),
          };
        }
      }
    }

    // Numeric-leading password (`https://user:12345 @localhost/repo.git`, `https://user:12345"dq@localhost`,
    // `https://user:12345\n@localhost/repo.git`): only treat as credential when continuation reaches a
    // closing `@host` with URL path/query/fragment/port (or via raw interior `"`), preserving prose like
    // `https://example.com:443 @alice` and `https://example.com:8080, contact alice@example.com`.
    if (clean && auth !== null && auth.hasPort && auth.end === e && endsAtBreak && e < text.length) {
      const nextCode = text.charCodeAt(e);
      if (!isJsonOrQuotedFieldBoundary(text, s, uStart, e, false, urlQuoted)) {
        const isRawQuote = nextCode === 34;
        const cont = findContinuationClosingAt(text, e, label, !isRawQuote, 1, urlQuoted);
        if (cont !== null) {
          const rawSecret = text.slice(uStart, cont.atPos);
          return {
            output: canonicalPrefix + label(rawSecret) + cont.tailText,
            changed: true,
            credential: true,
            query: cont.queryChanged,
            end: cont.tokEnd,
            span: makeCredSpan(text, s, uStart, cont.atPos, true),
          };
        }
      }
    }

    const dangling = !clean && DANGLING_USER_RE.test(frag);
    if (dangling) {
      const closesContainer = closesUnquotedEnclosingContainer(text, s, frag);
      if (
        endsAtBreak &&
        e < text.length &&
        !isJsonOrQuotedFieldBoundary(text, s, uStart, e, false, urlQuoted) &&
        !closesContainer
      ) {
        const cont = findContinuationClosingAt(text, e, label, false, 2, urlQuoted);
        if (cont !== null) {
          const rawSecret = text.slice(uStart, cont.atPos);
          return {
            output: canonicalPrefix + label(rawSecret) + cont.tailText,
            changed: true,
            credential: true,
            query: cont.queryChanged,
            end: cont.tokEnd,
            span: makeCredSpan(text, s, uStart, cont.atPos, true),
          };
        }
      }
      // R142-02: in bare unquoted text, a raw `"` glued inside a dangling password token
      // (e.g. `https://user.name:ZQ7A"}}ZQ7C failed`) belongs to that same non-whitespace token.
      let finalEnd = e;
      if (!urlQuoted && finalEnd < text.length && text.charCodeAt(finalEnd) === 34) {
        while (finalEnd < text.length && !isSpaceCode(text.charCodeAt(finalEnd))) finalEnd += 1;
      }
      // Preserve closing container punctuation (e.g. `}` / `]` / `}]` / `],`) outside the masked dangling token.
      let maskEnd = finalEnd;
      if (closesContainer && finalEnd === e) {
        while (maskEnd > uStart && (text[maskEnd - 1] === "," || text[maskEnd - 1] === ";")) maskEnd -= 1;
        while (maskEnd > uStart && (text[maskEnd - 1] === "}" || text[maskEnd - 1] === "]")) maskEnd -= 1;
      }
      return {
        output: canonicalPrefix + label(text.slice(uStart, maskEnd)) + text.slice(maskEnd, finalEnd),
        changed: true,
        credential: true,
        query: false,
        end: finalEnd,
        span: makeCredSpan(text, s, uStart, maskEnd, false),
      };
    }

    const q = maskQuery(frag, label, allowAmpStart);
    return {
      output: q.changed ? original.slice(0, uStart - s) + q.text : original,
      changed: q.changed,
      credential: false,
      query: q.changed,
      end: e,
      span: null,
    };
  }

  if (whitelisted(text, uStart, e)) {
    // Even a whitelisted `scheme://user@host` or `scheme://user@host:port` (with no path yet)
    // may continue across a control gap (`user@name\n:PASS@host`) or numeric-leading password
    // (`user@name:12345\r\n@localhost/repo.git`, `user@name:12345 CANARY@example.com/repo.git`).
    const firstAt = text.indexOf("@", uStart);
    const authB = firstAt >= uStart && firstAt < e ? parseAuthority(text, firstAt + 1, e) : null;
    if (authB !== null && authB.end === e && !ALREADY_USERINFO_RE.test(text.slice(uStart, firstAt))) {
      if (!authB.hasPort && e < text.length && isCtrlCode(text.charCodeAt(e))) {
        if (hasCtrlSplitColonPassword(text, uStart, e)) {
          const cont = findContinuationClosingAt(text, e, label, false, 2, urlQuoted);
          if (cont !== null) {
            const rawSecret = text.slice(uStart, cont.atPos);
            return {
              output: canonicalPrefix + label(rawSecret) + cont.tailText,
              changed: true,
              credential: true,
              query: cont.queryChanged,
              end: cont.tokEnd,
              span: makeCredSpan(text, s, uStart, cont.atPos, true),
            };
          }
        }
      } else if (authB.hasPort && endsAtBreak && e < text.length && !isJsonOrQuotedFieldBoundary(text, s, uStart, e, false, urlQuoted)) {
        const isRawQuote = text.charCodeAt(e) === 34;
        const cont = findContinuationClosingAt(text, e, label, !isRawQuote, 1, urlQuoted);
        if (cont !== null) {
          const rawSecret = text.slice(uStart, cont.atPos);
          return {
            output: canonicalPrefix + label(rawSecret) + cont.tailText,
            changed: true,
            credential: true,
            query: cont.queryChanged,
            end: cont.tokEnd,
            span: makeCredSpan(text, s, uStart, cont.atPos, true),
          };
        }
      }
    }
    const q = maskQuery(frag, label, allowAmpStart);
    return {
      output: q.changed ? original.slice(0, uStart - s) + q.text : original,
      changed: q.changed,
      credential: false,
      query: q.changed,
      end: e,
      span: null,
    };
  }

  // Not proven clean: default hide.
  const closedInFrag = hasClosedCredAt(text, uStart, e);
  const closingQuote = isJsonOrQuotedFieldBoundary(text, s, uStart, e, closedInFrag, urlQuoted);
  if (endsAtBreak && e < text.length && !closingQuote && !closesUnquotedEnclosingContainer(text, s, frag)) {
    const allowCont = !closedInFrag || !isLineBreak(text.charCodeAt(e)) || hasCtrlSplitColonPassword(text, uStart, e);
    if (allowCont) {
      const cont = findContinuationClosingAt(text, e, label, false, 2, urlQuoted);
      if (cont !== null) {
        const rawSecret = text.slice(uStart, cont.atPos);
        return {
          output: canonicalPrefix + label(rawSecret) + cont.tailText,
          changed: true,
          credential: true,
          query: cont.queryChanged,
          end: cont.tokEnd,
          span: makeCredSpan(text, s, uStart, cont.atPos, true),
        };
      }
    }
  }

  const lastAt = lastValidAt(text, uStart, e);
  if (lastAt >= 0) {
    const tail = text.slice(lastAt, e);
    const q = maskQuery(tail, label, true);
    return {
      output: canonicalPrefix + label(text.slice(uStart, lastAt)) + q.text,
      changed: true,
      credential: true,
      query: q.changed,
      end: e,
      span: makeCredSpan(text, s, uStart, lastAt, true),
    };
  }

  return {
    output: canonicalPrefix + label(frag),
    changed: true,
    credential: true,
    query: false,
    end: e,
    span: makeCredSpan(text, s, uStart, e, false),
  };
}

/** One linear left-to-right pass; each URL candidate is judged once. */
export function scanUrlCredentials(text: string, label: (secret: string) => string): UrlPolicyScanResult {
  const n = text.length;
  const starts = findUrlStarts(text);
  if (starts.length === 0) {
    return { text, changed: false, credentialMasked: false, queryMasked: false, credentialSpans: [] };
  }

  let out = "";
  let last = 0;
  let changed = false;
  let credentialMasked = false;
  let queryMasked = false;
  let seenUrlOnLine = false;
  let seenCredUrlOnLine = false;
  let outerQueryOpen: boolean = false;
  const credentialSpans: UrlCredentialSpan[] = [];

  const emitGap = (to: number) => {
    if (to <= last) return;
    outerQueryOpen = false;
    const gap = text.slice(last, to);
    let lb = -1;
    for (let g = 0; g < gap.length; g += 1) {
      if (isLineBreak(gap.charCodeAt(g))) {
        lb = g;
        break;
      }
    }
    if (seenUrlOnLine && (gap.includes("?") || gap.includes("#") || (seenCredUrlOnLine && gap.includes("&")))) {
      const sameLine = lb >= 0 ? gap.slice(0, lb) : gap;
      const rest = lb >= 0 ? gap.slice(lb) : "";
      const q = maskQuery(sameLine, label, seenCredUrlOnLine);
      if (q.changed) {
        out += q.text + rest;
        changed = true;
        queryMasked = true;
        last = to;
        if (lb >= 0) {
          seenUrlOnLine = false;
          seenCredUrlOnLine = false;
        }
        return;
      }
    }
    out += gap;
    last = to;
    if (lb >= 0) {
      seenUrlOnLine = false;
      seenCredUrlOnLine = false;
    }
  };

  for (const rawCand of starts) {
    let cand = rawCand;
    if (cand.start < last) {
      // If a multi-segment control-gapped candidate's prefix overlapped the end of a preceding URL
      // (e.g. `...?token=VAL\tdocker://user:PASS@host`), recover the clean post-gap scheme segment.
      if (cand.lastSegStart >= last && cand.lastSegScheme.length > 0) {
        const lower = cand.lastSegScheme.toLowerCase();
        const canonical =
          cand.uStart - cand.lastSegStart === cand.lastSegScheme.length + 3 &&
          text.slice(cand.lastSegStart + cand.lastSegScheme.length, cand.uStart) === "://";
        cand = {
          start: cand.lastSegStart,
          uStart: cand.uStart,
          scheme: lower,
          canonicalPrefix: `${cand.lastSegScheme}://`,
          special: SPECIAL_URL_SCHEME_RE.test(lower),
          canonical,
          lastSegStart: -1,
          lastSegScheme: "",
        };
      } else {
        continue;
      }
    }
    emitGap(cand.start);
    const urlQuoted = isInsideDoubleQuotedString(text, cand.start);
    const e = findFragmentEnd(text, cand.uStart, n, urlQuoted);
    const allowAmpStart: boolean = outerQueryOpen && cand.start === last && last > 0 && text.charCodeAt(last - 1) === 61;
    const res = processFragment(text, cand, e, label, urlQuoted, allowAmpStart);
    out += res.output;
    last = res.end;
    if (res.changed) changed = true;
    if (res.credential) credentialMasked = true;
    if (res.query) queryMasked = true;
    if (res.span !== null) credentialSpans.push(res.span);
    seenUrlOnLine = true;
    if (res.credential) seenCredUrlOnLine = true;
    // R142-05: propagate outer query context when a URL splits at `=nestedScheme://` so trailing
    // `&token=...` after the nested URL is still scanned as a query parameter.
    const fragSlice = text.slice(cand.uStart, res.end);
    outerQueryOpen =
      res.end > cand.uStart &&
      text.charCodeAt(res.end - 1) === 61 &&
      (allowAmpStart || fragSlice.includes("?") || fragSlice.includes("#"));
  }

  emitGap(n);
  return {
    text: changed ? out : text,
    changed,
    credentialMasked,
    queryMasked,
    credentialSpans,
  };
}

/** Returns credential spans (used by UrlUserinfoRegExp delegation in secret-patterns.ts). */
export function findUrlCredentialSpans(text: string): UrlCredentialSpan[] {
  return scanUrlCredentials(text, () => "[REDACTED]").credentialSpans;
}

/** Detection and redaction come from the exact same scan; query-only secrets count as masked. */
export function containsUrlSecret(text: string): boolean {
  return scanUrlCredentials(text, () => "[REDACTED]").changed;
}
