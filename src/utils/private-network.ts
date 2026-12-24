/**
 * Dispatch 228-A (AE-R1 / AE-R2): private-network identifiers are outside the shared
 * private-text master contract. This helper is deliberately a POST pass: callers run
 * the shared master first (paths -> structured credentials -> whole e-mails -> long
 * secrets), then mask the remaining internal domains / private addresses here. That
 * ordering guarantees `alice@corp.internal` becomes the e-mail placeholder as a whole
 * and can never degrade to `alice@<host>`.
 *
 * Rules align with the legacy collector redactor and the public-pack network lint:
 *  - internal DNS zones: *.internal, *.local, *.corp, *.lan (all labels);
 *  - RFC1918 IPv4, link-local 169.254/16 and loopback 127/8 (version-like numbers kept);
 *  - IPv6 link-local fe80::/10, ULA fc00::/7 and loopback ::1.
 */
export interface PrivateNetworkMaskOptions {
  hostPlaceholder?: string;
  ipPlaceholder?: string;
  ipv6Placeholder?: string;
  /**
   * Boundary guard for callers whose shared path scanner is greedy across spaces (the public
   * rollback sanitizer): leave identifiers that sit inside an e-mail's domain/domain-literal
   * untouched so the shared funnel masks the WHOLE address first. Never use this for the final
   * pass — the post pass must see every remaining identifier.
   */
  skipEmailAdjacent?: boolean;
}

const INTERNAL_HOST_RE = /\b(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+(?:internal|local|corp|lan)\b/gi;

// Same candidate grammar as the legacy collector redactor (full/compressed forms).
const IPV6_RE =
  /(?<![A-Za-z0-9_.:])(?:(?:[0-9A-Fa-f]{1,4}:){7}[0-9A-Fa-f]{1,4}|(?:[0-9A-Fa-f]{1,4}:){1,7}:|(?:[0-9A-Fa-f]{1,4}:){1,6}:[0-9A-Fa-f]{1,4}|(?:[0-9A-Fa-f]{1,4}:){1,5}(?::[0-9A-Fa-f]{1,4}){1,2}|(?:[0-9A-Fa-f]{1,4}:){1,4}(?::[0-9A-Fa-f]{1,4}){1,3}|(?:[0-9A-Fa-f]{1,4}:){1,3}(?::[0-9A-Fa-f]{1,4}){1,4}|(?:[0-9A-Fa-f]{1,4}:){1,2}(?::[0-9A-Fa-f]{1,4}){1,5}|[0-9A-Fa-f]{1,4}:(?::[0-9A-Fa-f]{1,4}){1,6}|::(?:[0-9A-Fa-f]{1,4}:){0,6}[0-9A-Fa-f]{1,4}|::)(?![A-Za-z0-9_.:])/g;

const IPV4_CANDIDATE_RE = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;

/**
 * True when the token starting at `offset` continues an e-mail domain
 * (`local@sub.corp.internal`, `local@[ip]`, or an RFC-style tagged IPv6 domain literal
 * such as `local@[IPv6:fe80::1]` / `local@[IPv6:fc00::1]`).
 */
export function isEmailAdjacent(full: string, offset: number): boolean {
  const before = full.slice(Math.max(0, offset - 512), offset);
  return /@(?:\[(?:IPv6:)?|(?:[A-Za-z0-9_-]+\.)*)$/i.test(before);
}

function isPrivateIpv4(match: string, offset: number, full: string): boolean {
  const octets = match.split(".").map((part) => Number(part));
  if (octets.length !== 4 || octets.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) return false;
  const before = full.slice(Math.max(0, offset - 16), offset);
  const after = full.slice(offset + match.length);
  // Same readability guards as the legacy collector: v10.0.0.7 / version 10.0.0.7 stay intact.
  if (/[vV@]$/.test(before)) return false;
  if (/(?:version|ver|release|build|v)\s*$/i.test(before)) return false;
  if (/\d\.$/.test(before) || /^\.\d/.test(after)) return false;
  const [first, second] = octets as [number, number, number, number];
  return first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 169 && second === 254) ||
    first === 127;
}

function isPrivateIpv6(candidate: string): boolean {
  const lower = candidate.toLowerCase();
  if (lower === "::1" || lower === "0:0:0:0:0:0:0:1") return true;
  const first = lower.startsWith("::") ? "" : (lower.split(":")[0] ?? "");
  if (!/^[0-9a-f]{1,4}$/.test(first)) return false;
  const hextet = Number.parseInt(first, 16);
  return (hextet & 0xffc0) === 0xfe80 || // link-local fe80::/10
    (hextet & 0xfe00) === 0xfc00;        // unique local fc00::/7
}

export function maskPrivateNetworkIdentifiers(input: string, options: PrivateNetworkMaskOptions = {}): string {
  if (!input) return input;
  const host = options.hostPlaceholder ?? "<INTERNAL_HOST>";
  const ip = options.ipPlaceholder ?? "<IP>";
  const ipv6 = options.ipv6Placeholder ?? "<INTERNAL_HOST>";
  const skip = Boolean(options.skipEmailAdjacent);
  return input
    .replace(INTERNAL_HOST_RE, (match: string, offset: number, full: string) =>
      skip && isEmailAdjacent(full, offset) ? match : host)
    .replace(IPV6_RE, (match: string, offset: number, full: string) =>
      isPrivateIpv6(match) && !(skip && isEmailAdjacent(full, offset)) ? ipv6 : match)
    .replace(IPV4_CANDIDATE_RE, (match: string, offset: number, full: string) =>
      isPrivateIpv4(match, offset, full) && !(skip && isEmailAdjacent(full, offset)) ? ip : match);
}
