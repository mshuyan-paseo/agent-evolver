import fs from "node:fs";
import path from "node:path";
import { compileDenylistPattern } from "../collect/redactor.js";
import type { LintIssue } from "../types.js";
import { SECRET_TOKEN_PATTERNS, URL_USERINFO_RE } from "../utils/secret-patterns.js";
import { parseSkillFrontmatter } from "../utils/yaml.js";

export { compileDenylistPattern } from "../collect/redactor.js";

export function matchesDenylistPattern(text: string, pattern: RegExp): boolean {
  return text.search(pattern) !== -1;
}

export const REQUIRED_CARD_FIELDS = ["**触发**", "**动作**", "**反模式**", "**自检**"] as const;

/**
 * PK-F1: the publish lint gate consumes the SINGLE authoritative credential
 * pattern contract (src/utils/secret-patterns.ts). Codes are preserved and
 * extended (LEAK_GITHUB_PAT / LEAK_GITLAB_PAT / LEAK_SLACK_APP / LEAK_BASIC_AUTH);
 * regexes are non-global so repeated `.test` never drifts via lastIndex.
 */
export const SECRET_PATTERNS: ReadonlyArray<{ code: string; regex: RegExp; label: string }> = SECRET_TOKEN_PATTERNS;

/** Non-global view of the shared URL-embedded password matcher for lint. */
const URL_USERINFO_TEST_RE = new RegExp(URL_USERINFO_RE.source, URL_USERINFO_RE.flags.replace("g", ""));

/**
 * R118 r2 W1: a forward-slash drive-shaped token inside an already-parsed URL
 * path/query (for example https://host/a:/b or ?q=a:/b) is URL text, not a
 * Windows drive path. Backslash forms and actual Windows paths outside URLs
 * are deliberately left untouched so this only removes the over-block.
 */
function maskUrlPathDriveLookalikes(text: string): string {
  return text.replace(/\b[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s"'<>`]+/g, (url) => {
    const schemeEnd = url.indexOf("://") + 3;
    const rest = url.slice(schemeEnd).replace(/(?<![A-Za-z])[A-Za-z]:\/(?!\/)/g, (match) => match[0] + "\uFF1A/");
    return url.slice(0, schemeEnd) + rest;
  });
}

export const PERSONAL_PATH_PATTERNS: ReadonlyArray<{
  regex: RegExp;
  label: string;
  /** Optional URL-aware view used by the shared scanner before regex.test. */
  maskBeforeTest?: (text: string) => string;
}> = [
  { regex: /\/mnt\/host-[a-z]\//i, label: "host mount path (/mnt/host-*)" },
  { regex: /\/home\/[A-Za-z0-9._-]+\//, label: "personal Linux home path (/home/*)" },
  { regex: /\/Users\/[A-Za-z0-9._-]+\//, label: "personal macOS home path (/Users/*)" },
  // R118 M2: a drive-letter path is still a private path when it follows '=',
  // CJK text, ':' / '：', JSON punctuation or file:/// . Requiring a narrow
  // whitespace/quote prefix let equals/CJK forms bypass every shared consumer.
  // Only an immediately preceding ASCII letter is excluded so URL schemes such
  // as https:// and ordinary words never become drive paths. R118 r2 RM2:
  // - absolute drive paths allow one / or \ but never X:// (legal single-letter
  //   URL schemes such as a://example.com); URL path/query lookalikes are
  //   masked by maskBeforeTest above;
  // - drive-relative personal paths such as C:Users\alice\x.txt are matched
  //   even though the colon is followed by a letter.
  {
    regex: /(?<![A-Za-z])[A-Za-z]:(?:[\\/](?!\/)|[A-Za-z0-9._~-])/,
    label: "Windows drive path (X:/, X:\\ or X:relative)",
    maskBeforeTest: maskUrlPathDriveLookalikes,
  },
];

export function countChineseChars(text: string): number {
  return (text.match(/[\u4e00-\u9fff]/g) || []).length;
}

/** Effective budget limit: manifest may tighten, never loosen, the hard ceiling. */
export function effectiveLimit(manifestLimit: unknown, hardMax: number): number {
  if (typeof manifestLimit !== "number" || !Number.isFinite(manifestLimit)) return hardMax;
  return Math.min(manifestLimit, hardMax);
}

/**
 * Remove fenced code blocks (``` or ~~~) line-safely so card micro-structure
 * checks cannot be forged by code fences. An unclosed fence swallows the rest
 * of the card, which correctly fails the required-field checks.
 */
export function stripCodeFences(text: string): string {
  const out: string[] = [];
  let inFence = false;
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) out.push(line);
  }
  return out.join("\n");
}

/**
 * PK-F11: split `text` into sections at `### ` heading lines that sit OUTSIDE
 * code fences. Fence semantics match stripCodeFences exactly. Unlike
 * `text.split(/^### /m)`, section strings keep their full heading line and
 * original bytes (fenced content included), so a forged `### P-` heading
 * inside a fence can never inflate the principle count or be patched.
 */
export function splitSectionsOutsideFences(text: string): string[] {
  const sections: string[] = [];
  let current: string[] | undefined;
  let inFence = false;
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    else if (!inFence && /^### /.test(line)) {
      if (current) sections.push(current.join("\n"));
      current = [];
    }
    if (current) current.push(line);
  }
  if (current) sections.push(current.join("\n"));
  return sections;
}

/** Line-anchored matcher for `- **字段**：内容` (full-width or ASCII colon). */
export function cardFieldRegex(field: string): RegExp {
  const label = field.slice(2, -2);
  return new RegExp(`^[ \\t]*(?:-[ \\t]*)?\\*\\*${label}\\*\\*[ \\t]*[:：][ \\t]*(.*)$`, "m");
}

/** True when `resolved` (absolute) lies outside `rootDir` (absolute). */
export function escapesDir(rootDir: string, resolved: string): boolean {
  const rel = path.relative(rootDir, resolved);
  return rel === "" || rel.startsWith("..") || path.isAbsolute(rel);
}

/**
 * Detect symlinks along `skill.path` (or at the final file) that point outside
 * packDir. Lexical containment is checked against resolvedPackDir; existing
 * targets are additionally verified via realpath.
 */
export function skillSymlinkEscapes(packDir: string, resolvedSkillPath: string): boolean {
  const resolvedPackDir = path.resolve(packDir);
  let packReal = resolvedPackDir;
  try {
    packReal = fs.realpathSync(resolvedPackDir);
  } catch {
    // packDir itself unreadable; fall back to lexical containment.
  }

  const rel = path.relative(resolvedPackDir, resolvedSkillPath);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return true;

  let cur = resolvedPackDir;
  for (const part of rel.split(path.sep)) {
    if (!part) continue;
    cur = path.join(cur, part);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(cur);
    } catch {
      break; // Missing component: MISSING_SKILL_FILE covers it.
    }
    if (st.isSymbolicLink()) {
      let target: string;
      try {
        target = path.resolve(path.dirname(cur), fs.readlinkSync(cur));
      } catch {
        return true; // Unreadable link: treat as unsafe.
      }
      if (escapesDir(resolvedPackDir, target)) return true;
      if (fs.existsSync(target)) {
        try {
          if (escapesDir(packReal, fs.realpathSync(target))) return true;
        } catch {
          return true;
        }
      }
    }
  }

  if (fs.existsSync(resolvedSkillPath)) {
    try {
      if (escapesDir(packReal, fs.realpathSync(resolvedSkillPath))) return true;
    } catch {
      return true;
    }
  }
  return false;
}

export const KEBAB_CASE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const VALID_PRINCIPLE_STATUSES = new Set(["active", "probation", "deprecated"]);

/** Valid ISO date string: date-only (YYYY-MM-DD) or full ISO-8601 timestamp. */
export function isValidIsoDateString(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (
    !/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/.test(value)
  ) {
    return false;
  }
  return !Number.isNaN(Date.parse(value));
}

export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

type LintScope = "global" | "project";

/** Global and project lint deliberately differ on malformed (not just empty) fields. */
export function validateMicroCardFields(
  body: string,
  id: string,
  file: string,
  scope: LintScope,
  issues: LintIssue[],
): void {
  const visibleBody = stripCodeFences(body);
  for (const field of REQUIRED_CARD_FIELDS) {
    const match = cardFieldRegex(field).exec(visibleBody);
    const missing = scope === "global" ? !visibleBody.includes(field) : !match;
    if (missing) {
      issues.push({
        severity: "error",
        code: "CORE_MISSING_CARD_FIELD",
        file,
        message: scope === "global"
          ? `Principle ${id} is missing required micro-card field ${field} (outside code fences)`
          : `${id} is missing required field ${field} outside fenced code blocks`,
      });
    } else if (!match?.[1]?.trim()) {
      issues.push({
        severity: "error",
        code: "CORE_EMPTY_CARD_FIELD",
        file,
        message: scope === "global"
          ? `Principle ${id} micro-card field ${field} has empty content after the colon`
          : `${id} field ${field} must have non-empty content`,
      });
    }
  }
}

export function validateSkillFrontmatter(
  markdown: string,
  expectedName: string,
  file: string,
  scope: LintScope,
  issues: LintIssue[],
): void {
  const parsed = parseSkillFrontmatter(markdown);
  if (!parsed) {
    issues.push({
      severity: "error",
      code: "MISSING_SKILL_FRONTMATTER",
      file,
      message: `SKILL.md is missing valid YAML frontmatter: ${file}`,
    });
    return;
  }

  const sortedKeys = [...parsed.keys].sort();
  if (
    sortedKeys.length !== 2 ||
    sortedKeys[0] !== "description" ||
    sortedKeys[1] !== "name"
  ) {
    issues.push({
      severity: "error",
      code: "INVALID_SKILL_FRONTMATTER_KEYS",
      file,
      message: `SKILL.md frontmatter must contain strictly [name, description]; found [${parsed.keys.join(", ")}]`,
    });
  }
  if (parsed.fields.name !== expectedName) {
    issues.push({
      severity: "error",
      code: "SKILL_NAME_MISMATCH",
      file,
      message: scope === "global"
        ? `SKILL.md frontmatter name "${parsed.fields.name ?? ""}" must match directory "${expectedName}"`
        : `SKILL.md name "${parsed.fields.name ?? ""}" does not match manifest "${expectedName}"`,
    });
  }
  if (!parsed.fields.description || parsed.fields.description.trim().length < 10) {
    issues.push({
      severity: "error",
      code: "SKILL_EMPTY_DESCRIPTION",
      file,
      message: `SKILL.md description is empty or too brief in ${file}`,
    });
  }
}

const BUILTIN_FORBIDDEN_WORD_RE =
  /\b(maven|javabean|dao|dto|chrome|pod|docker|paseo)\b/i;

/** RFC1918 private IPv4 ranges plus link-local (169.254/16) metadata addresses. */
const PRIVATE_IPV4_RE =
  /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|169\.254\.\d{1,3}\.\d{1,3})\b/;

/** IPv6 ULA (fc00::/7), link-local (fe80::/10) and loopback (::1). */
const PRIVATE_IPV6_RE =
  /\b(?:[fF][cCdD][0-9a-fA-F]{2}|[fF][eE][89aAbB][0-9a-fA-F]):(?:[0-9a-fA-F]{0,4}:){1,6}[0-9a-fA-F]{1,4}\b|(?:^|[\s"'`(=])::1(?:$|[\s"'`),;])/;

const SYSTEM_PATH_RE = /\/(?:root|opt|tmp)\//;
/**
 * R118 r2 RM2: plain \\server\share, extended/device \\?\UNC\server\share,
 * \\.\UNC\server\share and forward-slash //server/share. The forward form
 * excludes // preceded by ':' so URL schemes (https://, a://) are untouched.
 */
const UNC_PATH_RE = /(?:\\\\[?.]\\UNC\\[A-Za-z0-9._-]+\\|\\\\[A-Za-z0-9._-]+\\|(?<!:)\/\/[A-Za-z0-9._-]+\/)[A-Za-z0-9.$_-]+/i;
const INTERNAL_DOMAIN_RE = /\b[A-Za-z0-9][A-Za-z0-9-]*\.(?:internal|local|corp|lan)\b/i;

const NETWORK_LEAK_PATTERNS: Array<{ code: string; regex: RegExp; label: string }> = [
  { code: "LEAK_PRIVATE_IP", regex: PRIVATE_IPV4_RE, label: "private IPv4 address" },
  { code: "LEAK_PRIVATE_IP", regex: PRIVATE_IPV6_RE, label: "private/loopback IPv6 address" },
  { code: "LEAK_SYSTEM_PATH", regex: SYSTEM_PATH_RE, label: "system path (/root/, /opt/, /tmp/)" },
  { code: "LEAK_UNC_PATH", regex: UNC_PATH_RE, label: "UNC network path (\\\\server\\share)" },
  {
    code: "LEAK_INTERNAL_DOMAIN",
    regex: INTERNAL_DOMAIN_RE,
    label: "internal domain (*.internal / *.local / *.corp / *.lan)",
  },
];

interface PackLeakageOptions {
  scope: LintScope;
  extraDenylist?: string[];
  checkForbiddenTerms?: boolean;
  checkNetworkLeaks?: boolean;
}

/** Compile the custom list once, then scan files in the caller's existing order. */
export function scanPackLeakage(
  sources: Iterable<{ file: string; text: string }>,
  issues: LintIssue[],
  options: PackLeakageOptions,
): void {
  const { scope, checkForbiddenTerms, checkNetworkLeaks } = options;
  const extraMatchers = (options.extraDenylist ?? [])
    .filter(Boolean)
    .map((term) => ({ term, re: compileDenylistPattern(term) }));

  for (const { file, text } of sources) {
    for (const { code, regex, label } of SECRET_PATTERNS) {
      if (regex.test(text)) {
        issues.push({
          severity: "error",
          code,
          file,
          message: scope === "global"
            ? `Detected potential ${label} in ${file}`
            : `Secret leakage detected (${label}) in ${file}`,
        });
      }
    }

    // PK-F1: URL-embedded passwords are part of the same shared contract.
    if (URL_USERINFO_TEST_RE.test(text)) {
      const label = "URL-embedded password";
      issues.push({
        severity: "error",
        code: "LEAK_URL_PASSWORD",
        file,
        message: scope === "global"
          ? `Detected potential ${label} in ${file}`
          : `Secret leakage detected (${label}) in ${file}`,
      });
    }

    const forbiddenWord = checkForbiddenTerms ? BUILTIN_FORBIDDEN_WORD_RE.exec(text) : null;
    if (forbiddenWord) {
      issues.push({
        severity: "error",
        code: "LEAK_FORBIDDEN_TERM",
        file,
        message: `Detected forbidden tool/stack-specific term "${forbiddenWord[0]}" in ${file}`,
      });
    }

    for (const { regex, label, maskBeforeTest } of PERSONAL_PATH_PATTERNS) {
      if (regex.test(maskBeforeTest ? maskBeforeTest(text) : text)) {
        issues.push({
          severity: "error",
          code: "LEAK_PERSONAL_PATH",
          file,
          message: scope === "global"
            ? `Detected ${label} in ${file}`
            : `Personal path leakage detected (${label}) in ${file}`,
        });
      }
    }

    if (checkNetworkLeaks) {
      for (const np of NETWORK_LEAK_PATTERNS) {
        if (np.regex.test(text)) {
          issues.push({
            severity: "error",
            code: np.code,
            file,
            message: `Detected ${np.label} in ${file}`,
          });
        }
      }
    }

    for (const { term, re } of extraMatchers) {
      if (matchesDenylistPattern(text, re)) {
        issues.push({
          severity: "error",
          code: "LEAK_CUSTOM_DENYLIST",
          file,
          message: scope === "global"
            ? `Detected custom denylist term "${term}" in ${file}`
            : `Matched custom denylist pattern "${term}" in ${file}`,
        });
      }
    }
  }
}
