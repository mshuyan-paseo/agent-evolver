import os from "node:os";
import { redactPrivateText } from "../generated/private-text-redaction.js";
import { maskPrivateNetworkIdentifiers } from "./private-network.js";

export interface SafeCliErrorOptions {
  /** Extra private roots (for example an explicit --evolver-home override). */
  homeDirs?: readonly string[];
  maxLength?: number;
  placeholder?: string;
  homePlaceholder?: string;
}

/**
 * Dispatch 144: single exit funnel for CLI stderr warnings/log lines and other user-facing
 * error text in the root CLI. Path, credential and email recognition is delegated to the
 * generated copy of the shared master (src/generated/private-text-redaction.ts, byte-identical
 * to paseo-plugin/shared/private-text-redaction.ts). Plain messages without secrets/paths are
 * returned verbatim apart from the length cap.
 */
export function redactCliErrorText(value: unknown, options: SafeCliErrorOptions = {}): string {
  const raw = value instanceof Error ? value.message : typeof value === "string" ? value : String(value ?? "");
  if (!raw) return "";
  const homeDirs = [os.homedir(), ...(options.homeDirs ?? [])].filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0);
  // AE-R1 (dispatch 228-A): the shared master runs first and masks paths, structured
  // credentials and WHOLE e-mails (including alice@corp.internal / alice@[10.0.0.7]).
  // Private internal domains and private addresses are appended AFTER it, then the strict
  // length cap is applied last so a straddling hostname/IP can never leak a prefix.
  const cleaned = redactPrivateText(raw, {
    mode: "all",
    homeDirs,
    placeholder: options.placeholder ?? "<PATH>",
    homePlaceholder: options.homePlaceholder ?? "<HOME>",
    credentialPlaceholder: "[REDACTED]",
    redactEmails: true,
    emailPlaceholder: "<EMAIL>",
  });
  const masked = maskPrivateNetworkIdentifiers(cleaned, {
    hostPlaceholder: "<INTERNAL_HOST>",
    ipPlaceholder: "<IP>",
    ipv6Placeholder: "<INTERNAL_HOST>",
  });
  const limit = Math.max(0, Math.floor(options.maxLength ?? 800));
  if (masked.length <= limit) return masked;
  if (limit === 0) return "";
  const marker = "…";
  if (marker.length >= limit) return marker.slice(0, limit);
  return masked.slice(0, limit - marker.length) + marker;
}
