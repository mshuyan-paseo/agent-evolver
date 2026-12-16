/**
 * Fix-4 PL-F5/F6 regression: report watching must not permanently give up after
 * the rebuild backoff budget (5 attempts) or the rate-limit retry budget
 * (3 attempts) is spent — both degrade to periodic recovery polling, and a
 * success restores the full budget. rate_limited still never advances the
 * cursor. Synthetic io/clock; report fixtures live in os.tmpdir().
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { startReportWatching, type ReportNotificationDeps } from "../server/report-notifications.ts";
import type { ReportMetadata } from "../shared/reports.ts";

async function flush(rounds = 10) {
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

test("PL-F5: watch rebuild degrades to periodic recovery and a success restores the backoff", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evolver-fix4-watch-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, "reports"); // absent: watchableParent falls back to root
  let watchFails = true;
  const watchers: { dir: string; failure(error: Error): void; closed: boolean }[] = [];
  const fake = fakeIo((dir, _event, failure) => {
    if (watchFails) throw new Error("watch unavailable");
    const entry = { dir, failure, closed: false };
    watchers.push(entry);
    return () => { entry.closed = true; };
  });
  const handle = startReportWatching(async () => ({ directory }), fake.io);
  await flush();

  // Five backoff attempts, then periodic recovery instead of permanent silence.
  for (let i = 0; i < 5; i++) await fake.fire(i);
  assert.deepEqual(fake.timers.slice(0, 6).map((timer) => timer.ms), [1_000, 2_000, 4_000, 8_000, 16_000, 60_000]);
  assert.equal(watchers.length, 0);

  // Recovery succeeds: the watch is rebuilt and the backoff budget is restored.
  watchFails = false;
  await fake.fire(5);
  assert.equal(watchers.length, 1);
  assert.equal(watchers[0]!.dir, root);
  watchers[0]!.failure(new Error("watch dropped again"));
  await flush();
  assert.equal(fake.timers[6]?.ms, 1_000, "a successful rebuild must reset the rebuild counter");
  handle.dispose();
  assert.equal(fake.timers[6]?.cancelled, true);
  assert.equal(watchers[0]!.closed, true);
});

const meta = (id: string): ReportMetadata => ({
  id, createdAt: "2026-12-03T12:12:12Z", mode: "daily", scope: "global", trigger: "paseo",
  outcome: "published", headline: "进化结果", autoHandling: "现有规则照常生效。", needsAction: null, version: null, important: true,
});

test("PL-F6: rate_limited degrades to periodic polling, keeps the cursor, and resets on success", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evolver-fix4-rate-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, "reports");
  await mkdir(directory);
  const oldId = "2026-12-03-121212-013-daily";
  const newId = "2026-12-03-121212-014-daily";
  const newerId = "2026-12-03-121212-015-daily";
  await writeFile(path.join(directory, newId + ".json"), "{}");

  let cursor: string | null = oldId;
  let limited = true;
  let reports = [meta(newId)];
  const advances: Array<{ patch: Partial<{ lastNotifiedReportId: string | null }>; initial: string | null }> = [];
  const deps: ReportNotificationDeps = {
    policy: "all", hostname: "fixture-host",
    list: async () => reports,
    readState: () => ({ lastSeenReportId: null, lastNotifiedReportId: cursor }),
    advance: (patch, initial) => {
      advances.push({ patch, initial });
      if (patch.lastNotifiedReportId !== undefined) cursor = patch.lastNotifiedReportId;
    },
    send: async () => limited ? { status: "rate_limited" } : { status: "sent", notificationId: "fixture" },
  };
  const fake = fakeIo((_dir, _event, _failure) => () => {});
  const handle = startReportWatching(async () => ({ directory, notifications: deps }), fake.io);
  await flush();

  // Three backoff retries, then periodic recovery instead of a permanent stall.
  for (let i = 0; i < 3; i++) await fake.fire(i);
  assert.deepEqual(fake.timers.slice(0, 4).map((timer) => timer.ms), [5_000, 15_000, 45_000, 60_000]);
  assert.equal(advances.length, 0, "rate_limited must never advance the cursor");
  assert.equal(cursor, oldId);

  // A successful delivery advances the cursor and restores the retry budget.
  limited = false;
  await fake.fire(3);
  assert.equal(advances.length, 1);
  assert.equal(cursor, newId);

  limited = true;
  reports = [meta(newerId), meta(newId)];
  await writeFile(path.join(directory, newerId + ".json"), "{}");
  handle.check();
  await flush();
  assert.equal(fake.timers[4]?.ms, 5_000, "a successful poll must reset the retry counter");
  assert.equal(cursor, newId, "the new rate limit still must not advance the cursor");
  handle.dispose();
  assert.equal(fake.timers[4]?.cancelled, true);
});
