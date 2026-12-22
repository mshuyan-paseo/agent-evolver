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
  return redactPrivateText(raw, {
    mode: "all",
    homeDirs,
    placeholder: options.placeholder ?? "<PATH>",
    homePlaceholder: options.homePlaceholder ?? "<HOME>",
    credentialPlaceholder: "[REDACTED]",
    redactEmails: true,
    emailPlaceholder: "<EMAIL>",
    maxLength: options.maxLength ?? 800,
    truncationMarker: "…",
  });
}
