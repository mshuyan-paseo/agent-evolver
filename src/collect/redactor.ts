import { isCaseInsensitivePath } from "../utils/platform.js";
import { isSensitiveKeyName, redactPaths } from "../generated/private-text-redaction.js";
import { redactSecretTokens } from "../utils/secret-patterns.js";

export interface RedactOptions {
  homeDir: string;
  workspaceRoots?: string[];
  denylistPatterns?: string[];
  preserveProjectRoot?: string;
  unknownMountLabel?: "<HOST_PATH>" | "<HOME>";
  maskUnknownHomes?: boolean;
  truncateMode?: "focus" | "head";
  maxLen?: number;
  /**
   * Optional focus for window truncation: a RegExp or a literal keyword.
   * When omitted, a built-in friction/error keyword pattern is used so the
   * retained window centers on the interesting part instead of the head.
   */
  focusPattern?: RegExp | string;
}

// Credential key names, assignment shapes and token patterns come from the
// single authoritative shared contract (utils/secret-patterns.ts, CO-F8):
// the collector redactor, publish lint gate, public rollback sanitizer and
// push-check display layer must never drift apart again.
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const IPV4_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|1?\d\d?)\b/g;

/**
 * IPv6 addresses (full, compressed, and leading/trailing `::` forms).
 * The lookarounds keep C++ scope operators (`std::vector`), ratios and
 * clock times (`12:34:56`) from matching: a candidate must not be embedded
 * in a larger word/number token, and times never contain `::`.
 */
const IPV6_RE =
  /(?<![A-Za-z0-9_.:])(?:(?:[0-9A-Fa-f]{1,4}:){7}[0-9A-Fa-f]{1,4}|(?:[0-9A-Fa-f]{1,4}:){1,7}:|(?:[0-9A-Fa-f]{1,4}:){1,6}:[0-9A-Fa-f]{1,4}|(?:[0-9A-Fa-f]{1,4}:){1,5}(?::[0-9A-Fa-f]{1,4}){1,2}|(?:[0-9A-Fa-f]{1,4}:){1,4}(?::[0-9A-Fa-f]{1,4}){1,3}|(?:[0-9A-Fa-f]{1,4}:){1,3}(?::[0-9A-Fa-f]{1,4}){1,4}|(?:[0-9A-Fa-f]{1,4}:){1,2}(?::[0-9A-Fa-f]{1,4}){1,5}|[0-9A-Fa-f]{1,4}:(?::[0-9A-Fa-f]{1,4}){1,6}|::(?:[0-9A-Fa-f]{1,4}:){0,6}[0-9A-Fa-f]{1,4}|::)(?![A-Za-z0-9_.:])/g;

/** Internal-only DNS zones: *.internal, *.local, *.corp, *.lan. */
const INTERNAL_HOST_RE = /\b(?:[A-Za-z0-9-]+\.)+(?:internal|local|corp|lan)\b/gi;

/** Default truncation focus: friction keywords and error locations. */
const DEFAULT_FOCUS_RE =
  /(错误|失败|异常|报错|不对|冲突|超时|error|fail(?:ed|ure)?|exception|traceback|panic|denied|conflict|timeout)/i;

/** Characters that may legitimately terminate a filesystem path prefix. */
const PATH_BOUNDARY_RE = /[/\\\s"')\],;:]/;

const PATH_START = "(?<![\\w./\\\\-])";
const PATH_TERMINATORS = String.raw`\s"\x60'()\[\]{},;:<>`;
const PATH_END = "(?=$|[" + PATH_TERMINATORS + "])";
const PATH_END_OR_SEPARATOR = "(?=$|[/\\\\ " + PATH_TERMINATORS + "])";
const slashPath = (value: string) => value.replace(/[/\\]+/g, "/").replace(/\/+$/, "");
// Audit detectors only (they never rewrite text): kept so `audit` can distinguish a raw
// host-mount path from a raw home path in already-stored data. Redaction itself is delegated
// to the shared scanner below.
const HOST_MOUNT_DETECT_RE = /[/\\]+mnt[/\\]+host-[a-z](?=[/\\\s"'<>()[\]{},;:]|$)(?:[/\\]+[^\s"'\x60<>()[\]{},;]*)?|[/\\]+mnt[/\\]+[a-z][/\\]+Users[/\\]+[^\s"'\x60<>()[\]{},;:]+/gi;
const UNKNOWN_WINDOWS_HOME_DETECT_RE = /[a-z]:[/\\]+Users[/\\]+[^/\\\s"'\x60<>()[\]{},;:]+/gi;
const UNKNOWN_POSIX_HOME_DETECT_RE = /(?<![\w./\\>-])\/+(?:home|Users)\/+(?!\.+(?=$|[/\\\s"'\x60<>()[\]{},;:、，。]))[^/\\\s"'\x60<>()[\]{},;:、，。*?]+/gi;
const PLACEHOLDER_SLASH_RE = /(<(?:HOME|HOST_PATH|PATH|WORKSPACE_\d+|EMAIL|IP|INTERNAL_HOST|REDACTED:[^>\s]+)>)\//g;
const PLACEHOLDER_SLASH_SHIELD = "\uE000";
/** Keep a retained suffix after a repo placeholder (e.g. "<WORKSPACE_1>/a.ts") out of the scanner. */
const shieldPlaceholderSlashes = (input: string) => input.replace(PLACEHOLDER_SLASH_RE, "$1" + PLACEHOLDER_SLASH_SHIELD);
const unshieldPlaceholderSlashes = (input: string) => input.replaceAll(PLACEHOLDER_SLASH_SHIELD, "/");

function pathPrefixPattern(prefix: string, suffix: string): RegExp {
  const escaped = slashPath(prefix).split("/").map((part) =>
    part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[/\\\\]+");
  const flags = isCaseInsensitivePath(prefix) ? "gi" : "g";
  return new RegExp(PATH_START + escaped + suffix, flags);
}

export function replaceKnownPath(input: string, prefix: string, label: string): string {
  return slashPath(prefix)
    ? input.replace(pathPrefixPattern(prefix, PATH_END_OR_SEPARATOR), label)
    : input;
}

function projectRelativePaths(input: string, projectRoot: string, workspaceRoots: string[]) {
  const root = slashPath(projectRoot);
  if (!root) return { input, workspaceRoots };
  const key = (value: string) =>
    isCaseInsensitivePath(root) ? value.toLowerCase() : value;
  return {
    input: input.replace(pathPrefixPattern(root, "[/\\\\]+"), "").replace(pathPrefixPattern(root, PATH_END), "."),
    workspaceRoots: workspaceRoots.map(slashPath).filter((candidate) => key(candidate) !== key(root))
      .map((candidate) => key(candidate).startsWith(key(root) + "/") ? candidate.slice(root.length + 1) : candidate),
  };
}

export function containsHostMountPath(input: string): boolean {
  return input.search(HOST_MOUNT_DETECT_RE) !== -1;
}

export function containsUnmaskedHomePath(input: string): boolean {
  return input.search(UNKNOWN_POSIX_HOME_DETECT_RE) !== -1 || input.search(UNKNOWN_WINDOWS_HOME_DETECT_RE) !== -1;
}

function parseJsonContainer(input: string): object | null {
  if (!/^\s*[\[{]/.test(input)) return null;
  try { return JSON.parse(input) as object; }
  catch { return null; }
}

const isUnmasked = (value: string): boolean => value.length >= 6 && !/^<REDACTED:[^>]+>$/.test(value);
const unquoteSecret = (value: string): string => /^["']/.test(value) ? value.slice(1, -1) : value;
const isSecretPlaceholder = (value: string): boolean => /^<REDACTED:[^>]+>$/.test(value);

function mapJsonStrings(value: unknown, map: (value: string, secret: boolean) => string, secret = false): unknown {
  if (typeof value === "string") return map(value, secret);
  if (Array.isArray(value)) return value.map((item) => mapJsonStrings(item, map, secret));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) =>
      [key, mapJsonStrings(item, map, isSensitiveKeyName(key))]));
  }
  return value;
}

const EMBEDDED_ARRAY_ITEM_RE = /"(?:\\[^\r\n]|[^"\\\r\n])*"|'[^'\r\n]*'/g;

interface PendingEdit {
  start: number;
  end: number;
  render: () => string;
}

// Dispatch 146: no local credential-key vocabulary. Any identifier token may be a key;
// the shared master's isSensitiveKeyName decides sensitivity. The regex only locates
// assignment syntax (key + separator + value), including quoted keys, `--flag value` and
// values in single/double quotes or embedded arrays.
const ASSIGNMENT_KEY_TOKEN = String.raw`[A-Za-z0-9_.-]+`;
const ASSIGNMENT_VALUE_PATTERN = String.raw`(\[[^\]\r\n]*\]|"(?:\\[^\r\n]|[^"\\\r\n]){6,}"|'[^'\r\n]{6,}'|(?!\[)[^\s'"<>,;{}]{6,})`;
const SECRET_ASSIGNMENT_RE = new RegExp(
  String.raw`(?<![\w"'-])(--)?(["']?)(${ASSIGNMENT_KEY_TOKEN})\2([ \t]*[:=：＝][ \t]*)` + ASSIGNMENT_VALUE_PATTERN,
  "g",
);
// `--flag value`: whitespace is a separator only for long CLI options, and only the option
// token itself consumes it (a rejected prose candidate must not swallow a later real key).
const CLI_ASSIGNMENT_RE = new RegExp(
  String.raw`(?<![\w"'-])(--)([A-Za-z0-9_.-]+)([ \t]+)` + ASSIGNMENT_VALUE_PATTERN,
  "g",
);
const CHINESE_LABEL_RE = /密码|口令|密钥|令牌/g;

function collectAsciiEdits(input: string, map: (value: string) => string): PendingEdit[] {
  const edits: PendingEdit[] = [];
  const collect = (
    re: RegExp,
    pick: (m: RegExpExecArray) => { start: number; full: string; prefix: string; quote: string; key: string; separator: string; rawValue: string },
  ) => {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(input)) !== null) {
      const { start, full, prefix, quote, key, separator, rawValue } = pick(m);
      // Key-name sensitivity is owned by the shared master.
      if (!isSensitiveKeyName(key)) {
        // A non-sensitive key such as `output:` may be followed by a real assignment in its
        // apparent bare value (`output: accessToken=...`); rewind so nested candidates are
        // still visited instead of being swallowed by the rejected match.
        re.lastIndex = start + full.length - rawValue.length;
        continue;
      }
      const end = start + full.length;
      if (rawValue.startsWith("[")) {
        edits.push({
          start, end,
          render: () => {
            let changed = false;
            const nextArray = rawValue.replace(EMBEDDED_ARRAY_ITEM_RE, (item) => {
              const itemQuote = item[0]!;
              const inner = unquoteSecret(item);
              if (!isUnmasked(inner)) return item;
              const masked = map(inner);
              if (masked === inner) return item;
              changed = true;
              return itemQuote === '"' ? JSON.stringify(masked) : `'${masked}'`;
            });
            return changed ? prefix + quote + key + quote + separator + nextArray : full;
          },
        });
        continue;
      }
      edits.push({
        start, end,
        render: () => {
          const value = unquoteSecret(rawValue);
          if (!isUnmasked(value)) return full;
          // Leave the authentication scheme word for redactSecretTokens so
          // "Authorization: Bearer <token>" masks the credential instead of only "Bearer".
          if (/^(?:Bearer|Basic)$/i.test(value)) return full;
          const masked = map(value);
          return masked === value ? full : prefix + quote + key + quote + (quote || prefix ? separator : "=") + masked;
        },
      });
    }
  };
  collect(SECRET_ASSIGNMENT_RE, (m) => ({
    start: m.index, full: m[0], prefix: m[1] ?? "", quote: m[2] ?? "", key: m[3]!, separator: m[4]!, rawValue: m[5]!,
  }));
  collect(CLI_ASSIGNMENT_RE, (m) => ({
    start: m.index, full: m[0], prefix: m[1]!, quote: "", key: m[2]!, separator: m[3]!, rawValue: m[4]!,
  }));
  return edits;
}

function collectChineseEdits(input: string, map: (value: string) => string): PendingEdit[] {
  const edits: PendingEdit[] = [];
  const n = input.length;
  CHINESE_LABEL_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CHINESE_LABEL_RE.exec(input)) !== null) {
    const start = m.index;
    const label = m[0];
    let p = start + label.length;
    while (p < n && (input[p] === " " || input[p] === "\t")) p += 1;
    if (input[p] !== "：" && input[p] !== ":" && input[p] !== "=" && input[p] !== "＝") continue;
    p += 1;
    while (p < n && (input[p] === " " || input[p] === "\t")) p += 1;
    if (p >= n || input[p] === "\n" || input[p] === "\r") continue;
    const prefixText = input.slice(start, p);
    const quote = input[p];
    if (quote === "'" || quote === '"') {
      let j = p + 1;
      let inner = "";
      let closed = false;
      while (j < n) {
        const ch = input[j]!;
        if (ch === "\\") {
          inner += ch + (input[j + 1] ?? "");
          j += 2;
          continue;
        }
        if (ch === quote) { closed = true; break; }
        if (ch === "\n" || ch === "\r") break;
        inner += ch;
        j += 1;
      }
      if (!closed || !/[\x21-\x7E]{4,}/.test(inner) || isSecretPlaceholder(inner)) continue;
      const end = j + 1;
      edits.push({ start, end, render: () => prefixText + quote + map(inner) + quote });
      continue;
    }
    let end = p;
    while (end < n) {
      const code = input.charCodeAt(end);
      if (code < 0x21 || code > 0x7E) break;
      const ch = input[end]!;
      if (ch === "<" || ch === ">" || ch === '"' || ch === "'" || ch === "," || ch === ";" || ch === "{" || ch === "}") break;
      end += 1;
    }
    if (end - p < 4) continue;
    const raw = input.slice(p, end);
    if (isSecretPlaceholder(raw)) continue;
    edits.push({ start, end, render: () => prefixText + map(raw) });
  }
  return edits;
}

function mapPlainAssignments(input: string, map: (value: string) => string): string {
  const edits = [...collectAsciiEdits(input, map), ...collectChineseEdits(input, map)]
    .sort((a, b) => a.start - b.start);
  let out = "";
  let cursor = 0;
  for (const edit of edits) {
    if (edit.start < cursor) continue;
    const rendered = edit.render();
    out += input.slice(cursor, edit.start) + rendered;
    cursor = edit.end;
  }
  return out + input.slice(cursor);
}

function mapSecretAssignments(input: string, map: (value: string) => string): string {
  const json = parseJsonContainer(input);
  if (!json) return mapPlainAssignments(input, map);
  let changed = false;
  const result = mapJsonStrings(json, (value, secret) => {
    const next = secret ? (isUnmasked(value) ? map(value) : value) : mapPlainAssignments(value, map);
    changed ||= next !== value;
    return next;
  });
  return changed ? JSON.stringify(result) : input;
}

export function containsUnmaskedSecretAssignment(input: string): boolean {
  let found = false;
  mapSecretAssignments(input, (value) => { found = true; return value; });
  return found;
}

export function redactProjectText(input: string, projectRoot: string, opts: RedactOptions): string {
  return redactText(input, { ...opts, preserveProjectRoot: projectRoot, unknownMountLabel: "<HOME>", maskUnknownHomes: true });
}

export function redactText(input: string, opts: RedactOptions): string {
  if (!input) return "";
  const relative = opts.preserveProjectRoot
    ? projectRelativePaths(input, opts.preserveProjectRoot, opts.workspaceRoots ?? [])
    : { input, workspaceRoots: opts.workspaceRoots ?? [] };
  let out = relative.input;

  // 1. Secrets & credentials first, with deterministic per-call numbering.
  //    Identical secret values reuse the same number; numbering follows
  //    first-occurrence order, so output is stable for identical input.
  let secretCounter = 0;
  const secretNumbers = new Map<string, number>();
  const secretLabel = (value: string): string => {
    let n = secretNumbers.get(value);
    if (n === undefined) {
      n = ++secretCounter;
      secretNumbers.set(value, n);
    }
    return `<REDACTED:SECRET_${n}>`;
  };
  out = mapSecretAssignments(out, secretLabel);
  // Shared token patterns (PEM/sk-/gh*/github_pat_/glpat-/AKIA/xox*/xapp-/
  // Bearer/Basic), URL-embedded passwords, then the high-entropy catch-all.
  out = redactSecretTokens(out, secretLabel);

  // 2. Custom denylist patterns: `/regex/flags` syntax or plain literals.
  //    An invalid /regex/ gracefully degrades to a literal match.
  for (const pattern of opts.denylistPatterns ?? []) {
    if (!pattern) continue;
    out = out.replace(compileDenylistPattern(pattern), "<REDACTED:CUSTOM>");
  }

  // 3. Known workspace roots (longest first to avoid partial match shadowing).
  //    Boundary-aware: `/home/u` must not clobber `/home/user2`.
  const roots = [...new Set(relative.workspaceRoots.filter(Boolean))].sort(
    (a, b) => b.length - a.length
  );
  roots.forEach((root, idx) => {
    const label = `<WORKSPACE_${idx + 1}>`;
    out = replaceKnownPath(out, root, label);
  });

  // Known home prefixes retain useful suffixes. Unknown mount paths do not.
  out = replaceKnownPath(out, opts.homeDir, "<HOME>");
  const mountLabel = opts.unknownMountLabel ?? "<HOST_PATH>";
  // 5. Network & personal identifiers: mask before the greedy path scanner so a path
  // followed by space-separated emails/IPs/hostnames does not swallow their labels.
  out = out.replace(EMAIL_RE, "<EMAIL>");
  out = out.replace(IPV6_RE, "<INTERNAL_HOST>");
  out = out.replace(INTERNAL_HOST_RE, "<INTERNAL_HOST>");
  out = replaceIpv4ProtectingVersions(out);
  // Dispatch 144: unknown homes, mounts and foreign absolute paths are recognized and
  // masked by the shared character scanner (no local path regexes). Explicit workspace
  // roots and the configured home above keep their useful-suffix labels.
  out = unshieldPlaceholderSlashes(redactPaths(shieldPlaceholderSlashes(out), {
    mode: "all",
    homeDirs: opts.homeDir ? [opts.homeDir] : [],
    placeholder: mountLabel,
    homePlaceholder: opts.maskUnknownHomes ? "<HOME>" : mountLabel,
  }));

  const maxLen = opts.maxLen ?? 1200;
  return opts.truncateMode === "head"
    ? out.slice(0, Math.max(0, maxLen)).trimEnd()
    : truncateWindow(out, maxLen, opts.focusPattern);
}

/**
 * Compile a denylist entry. `/source/flags` is treated as a regular expression
 * (global flag enforced); anything else is a case-insensitive literal.
 * Invalid regex syntax degrades to a literal match of the whole entry.
 */
export function compileDenylistPattern(pattern: string): RegExp {
  const slashForm = /^\/(.+)\/([a-z]*)$/s.exec(pattern);
  if (slashForm) {
    try {
      const flags = slashForm[2]!.includes("g") ? slashForm[2]! : `${slashForm[2]!}g`;
      return new RegExp(slashForm[1]!, flags);
    } catch {
      // Invalid regex: fall through to literal matching of the raw entry.
    }
  }
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(escaped, "gi");
}

/**
 * Replace `prefix` only at path boundaries: the character immediately after
 * the prefix must be a path separator, whitespace, quote, closing bracket,
 * comma, semicolon, colon, or end of text. Prevents `/home/u` from matching
 * inside `/home/user2`.
 */
export function replacePathPrefix(
  haystack: string,
  prefix: string,
  replacement: string
): string {
  if (!prefix) return haystack;
  let out = "";
  let i = 0;
  for (;;) {
    const idx = haystack.indexOf(prefix, i);
    if (idx === -1) {
      out += haystack.slice(i);
      break;
    }
    out += haystack.slice(i, idx);
    const after = haystack[idx + prefix.length];
    const atBoundary = after === undefined || PATH_BOUNDARY_RE.test(after);
    if (atBoundary) {
      out += replacement;
    } else {
      out += prefix;
    }
    i = idx + prefix.length;
  }
  return out;
}

/**
 * IPv4 redaction that protects version-like numbers: `v1.2.3.4`, `@1.2.3.4`,
 * `version 1.2.3.4`, and dotted sequences longer than four octets are kept.
 */
function replaceIpv4ProtectingVersions(text: string): string {
  return text.replace(IPV4_RE, (match: string, offset: number, full: string) => {
    const before = full.slice(Math.max(0, offset - 16), offset);
    const after = full.slice(offset + match.length);
    // Directly attached version markers: v1.2.3.4 / @1.2.3.4
    if (/[vV@]$/.test(before)) return match;
    // Word-qualified versions: "version 1.2.3.4", "ver 1.2.3.4", "release ..."
    if (/(?:version|ver|release|build|v)\s*$/i.test(before)) return match;
    // Part of a longer dotted number (e.g. 0.1.2.3.4 or 1.2.3.4.5)
    if (/\d\.$/.test(before)) return match;
    if (/^\.\d/.test(after)) return match;
    return "<IP>";
  });
}

/**
 * Truncate `text` to a window of at most `maxLen` characters. When a focus
 * pattern (RegExp or literal keyword) matches, the window is centered on the
 * first match so friction keywords / error locations survive truncation;
 * otherwise the head of the text is kept. `[...]` markers show omitted sides.
 */
export function truncateWindow(
  text: string,
  maxLen: number,
  focusPattern?: RegExp | string
): string {
  if (maxLen <= 0) return "";
  if (text.length <= maxLen) return text;

  const focus =
    focusPattern === undefined
      ? DEFAULT_FOCUS_RE
      : typeof focusPattern === "string"
        ? focusPattern
          ? new RegExp(focusPattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")
          : null
        : focusPattern;

  let matchIdx = -1;
  let matchLen = 0;
  if (focus) {
    const re = new RegExp(focus.source, focus.flags.replace("g", ""));
    const m = re.exec(text);
    if (m && m[0]) {
      matchIdx = m.index;
      matchLen = m[0].length;
    }
  }

  if (matchIdx < 0) {
    return `${text.slice(0, maxLen)}... [truncated]`;
  }

  const center = matchIdx + Math.floor(matchLen / 2);
  const start = Math.max(0, Math.min(center - Math.floor(maxLen / 2), text.length - maxLen));
  const end = Math.min(text.length, start + maxLen);
  const prefix = start > 0 ? "[...]" : "";
  const suffix = end < text.length ? "[...]" : "";
  return `${prefix}${text.slice(start, end)}${suffix}`;
}
