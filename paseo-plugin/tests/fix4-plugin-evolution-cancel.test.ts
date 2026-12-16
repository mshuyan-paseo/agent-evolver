/**
 * Fix-4 PL-F3 regression: createEvolutionSession must honour the caller's
 * external opts.signal (previously replaced by the internal controller), while
 * dispose keeps aborting the internal controller and completed runs release
 * their external listener. Synthetic runs only; no CLI or user data involved.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createEvolutionSession } from "../server/evolution-session.ts";
import type { runEvolverEvolve } from "../server/control-plane.ts";

type Evolve = Awaited<ReturnType<typeof runEvolverEvolve>>;
const done: Evolve = { ok: true, summary: "完成", raw: null, error: null };

/** Fake run that captures the effective signal and settles on abort or demand. */
function fakeRun() {
  const state: { signal?: AbortSignal; settle?: (value: Evolve) => void; calls: number } = { calls: 0 };
  const run = (_input: unknown, opts: { signal?: AbortSignal }): Promise<Evolve> => {
    state.calls++;
    state.signal = opts.signal;
    return new Promise<Evolve>((resolve, reject) => {
      state.settle = resolve;
      const cancel = () => reject(new Error("执行已取消"));
      if (opts.signal?.aborted) cancel();
      else opts.signal?.addEventListener("abort", cancel, { once: true });
    });
  };
  return { state, run: run as typeof runEvolverEvolve };
}

test("PL-F3: an external abort cancels the running evolution and frees the session", async () => {
  const { state, run } = fakeRun();
  const session = createEvolutionSession(run);
  const external = new AbortController();
  const pending = session.invoke({ mode: "daily" }, { signal: external.signal });
  assert.ok(state.signal, "run must receive a signal");
  assert.equal(state.signal!.aborted, false);
  assert.equal((await session.invoke({ operation: "status" }, {})).pending, true);

  external.abort();
  const result = await pending;
  assert.equal(state.signal!.aborted, true, "the external abort must reach the run");
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /执行已取消/);
  assert.equal(result.pending, false);

  // The session is reusable after a cancelled run.
  const next = session.invoke({ mode: "daily" }, {});
  state.settle!(done);
  assert.equal((await next).ok, true);
  session.dispose();
});

test("PL-F3: an already-aborted external signal is honoured immediately", async () => {
  const { state, run } = fakeRun();
  const session = createEvolutionSession(run);
  const external = new AbortController();
  external.abort();
  const result = await session.invoke({ mode: "weekly" }, { signal: external.signal });
  assert.equal(state.calls, 1);
  assert.equal(state.signal!.aborted, true);
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /执行已取消/);
  session.dispose();
});

test("PL-F3: dispose still aborts the internal controller without an external signal", async () => {
  const { state, run } = fakeRun();
  let completed = 0;
  const session = createEvolutionSession(run, () => { completed++; });
  const pending = await session.invoke({ mode: "daily", scope: "global", background: true }, {});
  assert.equal(pending.pending, true);
  assert.ok(state.signal);
  session.dispose();
  assert.equal(state.signal!.aborted, true, "dispose must abort the run");
  assert.equal(completed, 0, "disposed sessions do not fire completion hooks");
  const after = await session.invoke({ mode: "daily" }, {});
  assert.equal(after.ok, false);
  assert.match(after.error ?? "", /插件已停止/);
});

test("PL-F3: aborting a finished run's external signal does not affect the next run", async () => {
  const { state, run } = fakeRun();
  const session = createEvolutionSession(run);
  const first = new AbortController();
  const run1 = session.invoke({ mode: "daily" }, { signal: first.signal });
  state.settle!(done);
  assert.equal((await run1).ok, true);
  first.abort(); // listener must already be detached

  const second = new AbortController();
  const run2 = session.invoke({ mode: "daily" }, { signal: second.signal });
  const secondSignal = state.signal!;
  first.abort();
  assert.equal(secondSignal.aborted, false, "a stale external abort must not leak into the next run");
  state.settle!(done);
  assert.equal((await run2).ok, true);
  second.abort();
  session.dispose();
});
