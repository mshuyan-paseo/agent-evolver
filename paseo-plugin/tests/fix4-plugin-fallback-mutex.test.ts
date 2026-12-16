/**
 * Fix-4 PL-F2 regression: the Paseo fallback scheduler must serialize ALL task
 * executions through a global mutex queue. `running` alone only prevents the
 * SAME task from overlapping; a long sync triggered by one wake must not run
 * concurrently with a daily/weekly triggered by a later wake on the same data
 * home. Uses a synthetic clock; no real timers, files or user data.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createFallbackScheduler } from "../server/fallback-scheduler.ts";

function fakeClock(start: string) {
  let now = Date.parse(start);
  let timer: { fn(): void; delay: number } | undefined;
  return {
    now: () => now,
    get timer() { return timer; },
    after(fn: () => void, delay: number) {
      assert.equal(timer, undefined, "only one armed timer");
      const current = timer = { fn, delay };
      return () => { if (timer === current) timer = undefined; };
    },
    async wake(at: number) {
      const current = timer;
      assert.ok(current, "expected an armed timer");
      timer = undefined;
      now = at;
      current.fn();
      await flush();
    },
  };
}

/** Drain the microtask/setImmediate queue so queued scheduler work settles. */
async function flush(rounds = 12) {
  for (let i = 0; i < rounds; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

const utcSchedule = { timezone: "UTC", syncCron: "* * * * *", dailyEvolveCron: "*/2 * * * *", weeklyEvolveCron: "0 4 * * 0" };

test("PL-F2: a daily due in a later wake waits for the long sync from an earlier wake", async () => {
  const clock = fakeClock("2026-01-01T00:00:10Z");
  const events: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const fallback = createFallbackScheduler(async () => ({
    enabled: true, available: false, schedule: utcSchedule,
    async run(task) {
      events.push(task + ":start");
      if (task === "sync") await gate;
      events.push(task + ":end");
      return { ok: true, message: "done" };
    },
  }), clock);
  await fallback.refresh();
  assert.equal(clock.timer?.delay, 50_000); // next due: sync at 00:01

  await clock.wake(Date.parse("2026-01-01T00:01:00Z"));
  assert.deepEqual(events, ["sync:start"]); // sync runs, blocked on the gate

  // A second wake fires while sync is still running: daily is due now, but it
  // must queue behind sync instead of operating on the data home concurrently.
  await clock.wake(Date.parse("2026-01-01T00:02:00Z"));
  assert.deepEqual(events, ["sync:start"], "daily must not start while sync is running");

  release();
  await flush();
  assert.deepEqual(events, ["sync:start", "sync:end", "daily:start", "daily:end"]);
  const jobs = fallback.status().jobs;
  assert.equal(jobs[0]?.last?.ok, true);
  assert.equal(jobs[1]?.last?.ok, true);
  fallback.dispose();
});

test("PL-F2: tasks sharing a minute still run sequentially in order", async () => {
  const clock = fakeClock("2026-01-01T00:00:10Z");
  const events: string[] = [];
  const fallback = createFallbackScheduler(async () => ({
    enabled: true, available: false,
    schedule: { ...utcSchedule, dailyEvolveCron: "* * * * *" },
    async run(task) {
      events.push(task + ":start");
      await new Promise<void>((resolve) => setImmediate(resolve));
      events.push(task + ":end");
      return { ok: true, message: "done" };
    },
  }), clock);
  await fallback.refresh();
  await clock.wake(Date.parse("2026-01-01T00:01:00Z"));
  assert.deepEqual(events, ["sync:start", "sync:end", "daily:start", "daily:end"]);
  assert.equal(fallback.status().jobs[0]?.last?.at, "2026-01-01T00:01:00.000Z");
  assert.equal(fallback.status().jobs[1]?.last?.at, "2026-01-01T00:01:00.000Z");
  fallback.dispose();
});

test("PL-F2: dispose drops queued tasks and aborts the running one", async () => {
  const clock = fakeClock("2026-01-01T00:00:10Z");
  const events: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let runSignalAborted = false;
  const fallback = createFallbackScheduler(async () => ({
    enabled: true, available: false,
    schedule: { ...utcSchedule, dailyEvolveCron: "* * * * *" },
    async run(task, signal) {
      events.push(task + ":start");
      if (task === "sync") {
        await gate;
        runSignalAborted = signal.aborted;
      }
      events.push(task + ":end");
      return { ok: true, message: "done" };
    },
  }), clock);
  await fallback.refresh();
  await clock.wake(Date.parse("2026-01-01T00:01:00Z"));
  assert.deepEqual(events, ["sync:start"]);
  fallback.dispose();
  release();
  await flush();
  assert.equal(runSignalAborted, true, "the running task must receive the abort signal");
  assert.ok(!events.includes("daily:start"), "the queued daily must not run after dispose");
  assert.equal(fallback.status().jobs[0]?.last, null, "aborted runs are not recorded");
});
