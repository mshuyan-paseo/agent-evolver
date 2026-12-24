import os from "node:os";
import { redactPrivateText } from "../generated/private-text-redaction.js";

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
  // Dispatch 229-1: one declarative call to the shared master owns PEM -> paths -> structured
  // credentials -> whole e-mails -> declared network identifiers -> residual heuristics -> cap.
  // AE opts into private/internal network masking explicitly; no repo-local pre/post pass exists.
  return redactPrivateText(raw, {
    mode: "all",
    homeDirs,
    placeholder: options.placeholder ?? "<PATH>",
    homePlaceholder: options.homePlaceholder ?? "<HOME>",
    credentialPlaceholder: "[REDACTED]",
    redactEmails: true,
    emailPlaceholder: "<EMAIL>",
    network: {
      internalHosts: true,
      ipv4: "private",
      ipv6: "private",
      internalHostPlaceholder: "<INTERNAL_HOST>",
      ipv4Placeholder: "<IP>",
      ipv6Placeholder: "<INTERNAL_HOST>",
    },
    maxLength: options.maxLength ?? 800,
    truncationMarker: "…",
  });
}
