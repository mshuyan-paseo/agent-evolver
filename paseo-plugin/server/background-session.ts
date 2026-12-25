import { randomUUID } from "node:crypto";
import path from "node:path";
import { resolveCliEntry, resolveDataHome } from "./cli-process.ts";
import { cleanBridgeDetail } from "./core-lifecycle.ts";

/**
 * AE-1 (dispatch 100-D): the mature `evolution-session.ts` paradigm generalized to
 * every long-running UI RPC (manual sync, core install/upgrade, rule-source switch,
 * whole-repo restore). The host rejects an invoke RPC at 30s with a bare
 * "Plugin RPC timed out" and does NOT cancel the handler, so a long CLI awaited
 * inside the RPC both loses its structured result and keeps running unseen.
 *
 * With `background: true` the RPC returns `{ pending: true, runId }` immediately and
 * the client polls `{ operation: "status" }` until the full structured result lands.
 * Omitting `background` keeps the legacy await-the-result semantics (backward compatible).
 *
 * The internal AbortController owns single-flight / dispose management and MERGES the
 * caller's external signal (the plugin `lifecycleAbort.signal`), so unloading/reloading
 * the plugin aborts the in-flight CLI and its process tree — no orphans.
 */
export interface BackgroundSessionOptions {
  cliPath?: string;
  evolverHome?: string;
  signal?: AbortSignal;
}

type BackgroundResult = { ok: boolean; error?: string | null; pending?: boolean; runId?: string };

function normalizedPathKey(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * R118 S5: a session result/busy slot belongs to one effective data home and
 * one resolved CLI, never to the plugin instance globally. resolveDataHome
 * expands ~ / env fallback and resolves relative paths; explicit CLI paths are
 * resolved to their actual entry when present. Switching settings therefore
 * can never surface tenant A's result under tenant B or block B behind A.
 */
function scopeKey(opts: BackgroundSessionOptions): string {
  const home = resolveDataHome(opts.evolverHome);
  let cliKey = "<default>";
  if (opts.cliPath?.trim()) {
    const resolution = resolveCliEntry(opts.cliPath, { evolverHome: home });
    cliKey = normalizedPathKey(resolution.ok ? resolution.entry : opts.cliPath.trim());
  }
  return normalizedPathKey(home) + "\0" + cliKey;
}

export function createBackgroundSession<TInput, TResult extends BackgroundResult>(
  run: (input: TInput, opts: BackgroundSessionOptions) => Promise<TResult>,
  idle: TResult,
  onComplete: () => void = () => {},
) {
  type ScopeState = { active?: AbortController; latest?: TResult };
  const scopes = new Map<string, ScopeState>();
  let disposed = false;

  return {
    /** Poll the latest result for this home/CLI scope (idle before anything ran there). */
    status(opts: BackgroundSessionOptions = {}): TResult {
      return scopes.get(scopeKey(opts))?.latest ?? idle;
    },
    async invoke(input: TInput, opts: BackgroundSessionOptions, background?: boolean): Promise<TResult> {
      if (disposed) return { ...idle, ok: false, error: "插件已停止" };
      const key = scopeKey(opts);
      let state = scopes.get(key);
      if (!state) {
        state = {};
        scopes.set(key, state);
      }
      if (state.active) return { ...idle, ok: false, error: "已有操作在运行，请等待完成后再试" };

      const controller = new AbortController();
      state.active = controller;
      // Honour the caller's cancellation signal (plugin lifecycleAbort): an external
      // abort must reach the run, not be silently replaced by the internal signal.
      const external = opts.signal;
      const onExternalAbort = () => controller.abort();
      if (external?.aborted) controller.abort();
      else external?.addEventListener("abort", onExternalAbort, { once: true });

      const runId = randomUUID();
      const pending = { ...idle, ok: true, pending: true, runId };
      state.latest = pending;

      const complete = (result: TResult) => {
        external?.removeEventListener("abort", onExternalAbort);
        const finished = { ...result, pending: false, runId };
        if (!disposed) {
          state.latest = finished;
          if (state.active === controller) state.active = undefined;
          onComplete();
        } else if (state.active === controller) {
          state.active = undefined;
        }
        return finished;
      };
      const execution = run(input, { ...opts, signal: controller.signal }).then(
        complete,
        (error: unknown) => complete({ ...idle, ok: false,
          // R1-2: the unified exit resolves the effective data home (env/default included)
          // and applies the full cleanDetail contract (URL/credential masking, cap).
          error: cleanBridgeDetail(error instanceof Error ? error.message : String(error), opts) }),
      );
      return background ? pending : await execution;
    },
    dispose() {
      disposed = true;
      for (const state of scopes.values()) {
        state.active?.abort();
        state.latest = undefined;
      }
      scopes.clear();
    },
  };
}

export type BackgroundSession<TInput, TResult extends BackgroundResult> = ReturnType<typeof createBackgroundSession<TInput, TResult>>;
