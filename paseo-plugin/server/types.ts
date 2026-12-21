import type { PluginHandlerContext } from "@getpaseo/plugin/server";

/** The Paseo SDK surface a plugin handler receives (verified against @getpaseo/plugin 0.22.1). */
export type PaseoApi = PluginHandlerContext["paseo"];

export interface EvolverBridgeOptions {
  /** Optional explicit CLI path (settings.cliPath). */
  cliPath?: string;
  /** Optional override of ~/.agent-evolver (settings.evolverHome). */
  evolverHome?: string;
  /** CLI subprocess timeout; defaults to 30_000ms. */
  timeoutMs?: number;
  allowNonZeroJson?: boolean;
  signal?: AbortSignal;
  trigger?: "scheduler";
  /** Private child stdin. No child output or raw execution errors are reported on failure. */
  sensitiveStdin?: string;
  /**
   * R33: opt-in to parse the CLI's own structured stdout JSON on a non-zero
   * exit even when sensitiveStdin is set. stderr and raw stdin stay hidden;
   * unparseable stdout still fails closed with the generic sanitized error.
   */
  parseNonZeroStdout?: boolean;
}

export interface SyncMethodologyOptions extends EvolverBridgeOptions {
  force?: boolean;
  /** Skip when the last sync is newer than `pack.syncTtlHours` (core-side throttle). */
  ifStale?: boolean;
}
