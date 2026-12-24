/**
 * Dispatch 218-A / AE-Z2-02 — a watch failure that keeps failing across rebuild attempts must
 * stay deduplicated even when the read/scan half of those attempts succeeds cleanly. The old
 * drain() cleared the shared `logged` set on every clean scan / "no report" branch, so each
 * failed rebuild logged the exact same watch error again (1s/2s/4s/…).
 *
 * RED on the 215-A code: after the second failed rebuild the error is logged twice.
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { startReportWatching, type ReportNotificationDeps } from "../server/report-notifications.ts";

async function flush(rounds = 12) {
  for (let i = 0; i < rounds; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

function fakeIo(watchImpl: (dir: string, event: (name: string | null) => void, failure: (error: Error) => void) => () => void) {
  const timers: { callback(): void; ms: number; cancelled: boolean }[] = [];
  const errors: string[] = [];
  return {
    timers,
    errors,
    io: {
      watch: watchImpl,
      after(callback: () => void, ms: number) {
        const entry = { callback, ms, cancelled: false };
        timers.push(entry);
        return () => { entry.cancelled = true; };
      },
      error(message: string) { errors.push(message); },
    },
    async fire(index: number) {
      const entry = timers[index];
      assert.ok(entry, "expected timer " + index);
      entry.callback();
      await flush();
    },
  };
}

const WATCH_ERROR = "watch unavailable EPERM";

// Two clean-scan flavours that used to clear the dedupe set:
//  - "no-notifications": read() succeeds but notifications are not enabled yet.
//  - "no-reports": notifications are enabled but the directory still has no report / state.
async function watchDedupeCase(t: TestContext, flavour: "no-notifications" | "no-reports"): Promise<void> {
    const root = await mkdtemp(path.join(os.tmpdir(), "evolver-218a-watch-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const directory = path.join(root, "reports");
    if (flavour === "no-reports") await mkdir(directory, { recursive: true });
    const watchers: Array<{ failure(error: Error): void; closed: boolean }> = [];
    let watchFails = false;
    let advances = 0;
    const fake = fakeIo((_dir, _event, failure) => {
      if (watchFails) throw new Error(WATCH_ERROR);
      const entry = { failure, closed: false };
      watchers.push(entry);
      return () => { entry.closed = true; };
    });
    const notifications: ReportNotificationDeps = {
      policy: "all",
      hostname: "fixture-host",
      list: async () => [],
      readState: () => null,
      advance: () => { advances += 1; },
      send: async () => ({ status: "sent", notificationId: "fixture" }),
    };
    const handle = startReportWatching(
      async () => (flavour === "no-notifications" ? { directory } : { directory, notifications }),
      fake.io,
    );
    await flush();
    assert.equal(watchers.length, 1, "initial healthy watch established");
    assert.equal(fake.errors.length, 0);

    // 1. The healthy watcher reports a failure: logged once, rebuild #1 scheduled.
    watchers[0]!.failure(new Error(WATCH_ERROR));
    await flush();
    assert.equal(fake.errors.length, 1, "first watch failure is logged once");
    assert.ok(fake.errors[0]!.includes(WATCH_ERROR));

    // 2. Watch stays broken. Rebuild #1 fails, but read/scan succeeds cleanly.
    watchFails = true;
    await fake.fire(0);
    assert.equal(fake.errors.length, 1, "failed rebuild #1 with a clean read scan must stay deduplicated");
    assert.equal(watchers.length, 1, "no healthy watcher was created by failed rebuild #1");

    // 3. Rebuild #2 fails the same way, again with a clean read scan.
    await fake.fire(1);
    assert.equal(fake.errors.length, 1, "failed rebuild #2 with a clean read scan must stay deduplicated");
    assert.equal(watchers.length, 1, "no healthy watcher was created by failed rebuild #2");
    if (flavour === "no-reports") assert.ok(advances >= 1, "the clean no-report scan really ran");

    // 4. Rebuild #3 finally establishes a healthy watcher: watch-source dedupe resets.
    watchFails = false;
    await fake.fire(2);
    assert.equal(watchers.length, 2, "third rebuild established a healthy watcher");
    assert.equal(fake.errors.length, 1, "recovery itself adds no error log");

    // 5. The same failure after genuine recovery is observable again.
    watchers[1]!.failure(new Error(WATCH_ERROR));
    await flush();
    assert.equal(fake.errors.length, 2, "same failure after a healthy rebuild logs again");
    assert.ok(fake.errors[1]!.includes(WATCH_ERROR));
    handle.dispose();
}

test("AE-Z2-02 (no-notifications): two failed watch rebuilds with clean read scans log once; the third healthy rebuild re-arms logging", async (t: TestContext) => {
  await watchDedupeCase(t, "no-notifications");
});

test("AE-Z2-02 (no-reports): two failed watch rebuilds with clean read scans log once; the third healthy rebuild re-arms logging", async (t: TestContext) => {
  await watchDedupeCase(t, "no-reports");
});

test("AE-Z2-02: a successful poll recovery clears only poll-source keys, never a persisting watch error", async (t: TestContext) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evolver-218a-watch-poll-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, "reports");
  await mkdir(directory, { recursive: true });
  const watchers: Array<{ failure(error: Error): void; closed: boolean }> = [];
  let watchFails = false;
  let listFails = true;
  const fake = fakeIo((_dir, _event, failure) => {
    if (watchFails) throw new Error(WATCH_ERROR);
    const entry = { failure, closed: false };
    watchers.push(entry);
    return () => { entry.closed = true; };
  });
  const notifications: ReportNotificationDeps = {
    policy: "all",
    hostname: "fixture-host",
    list: async () => {
      if (listFails) throw new Error("report list unavailable EACCES");
      return [];
    },
    readState: () => ({ lastSeenReportId: null, lastNotifiedReportId: "2026-12-24-101010-001-daily" }),
    advance: () => {},
    send: async () => ({ status: "sent", notificationId: "fixture" }),
  };
  const handle = startReportWatching(async () => ({ directory, notifications }), fake.io);
  await flush();
  assert.equal(watchers.length, 1);

  // Watcher failure is logged; rebuild will keep failing.
  watchers[0]!.failure(new Error(WATCH_ERROR));
  await flush();
  assert.equal(fake.errors.length, 1);
  assert.ok(fake.errors[0]!.includes(WATCH_ERROR));

  // A newer report exists so the poll path is entered; list fails -> poll error logged once + retry scheduled.
  await (await import("node:fs/promises")).writeFile(path.join(directory, "2026-12-24-101010-002-daily.json"), "{}");
  watchFails = true;
  handle.check();
  await flush();
  const pollErrors = () => fake.errors.filter((line) => line.includes("report list unavailable EACCES")).length;
  const watchErrors = () => fake.errors.filter((line) => line.includes(WATCH_ERROR)).length;
  assert.equal(pollErrors(), 1, "poll failure logged separately from the watch failure");
  assert.equal(watchErrors(), 1, "watch error stays deduplicated");

  // Poll recovers on its retry timer while the watch rebuild still fails.
  listFails = false;
  const retryIndex = fake.timers.findIndex((entry) => entry.ms === 5_000 && !entry.cancelled);
  assert.ok(retryIndex >= 0, "poll retry timer scheduled");
  await fake.fire(retryIndex);
  assert.equal(watchErrors(), 1, "poll recovery never clears watch-source dedupe");
  assert.equal(pollErrors(), 1, "poll recovery adds no error");

  // A later poll failure after genuine poll recovery is observable again.
  listFails = true;
  await (await import("node:fs/promises")).writeFile(path.join(directory, "2026-12-24-101010-003-daily.json"), "{}");
  handle.check();
  await flush();
  assert.equal(pollErrors(), 2, "poll-source keys reset only on genuine poll recovery");
  assert.equal(watchErrors(), 1, "watch error still deduplicated through poll churn");
  handle.dispose();
});
