/**
 * Dispatch 215-A (Z2-211-09) — report watcher error-log dedupe must reset after
 * recovery. A transient watch/read/poll failure logs once while it persists,
 * but after the watcher or poll succeeds again, the same failure message must
 * be observable again instead of staying silent until plugin reload.
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { startReportWatching, type ReportNotificationDeps } from "../server/report-notifications.ts";
import type { ReportMetadata } from "../shared/reports.ts";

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

test("Z2-211-09: watch failure log dedupe resets after a successful watch rebuild, so the same failure logs again", async (t: TestContext) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evolver-215a-watch-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, "reports");
  const watchers: Array<{ failure(error: Error): void; closed: boolean }> = [];
  let watchFails = false;
  const fake = fakeIo((_dir, _event, failure) => {
    if (watchFails) throw new Error("watch unavailable EPERM");
    const entry = { failure, closed: false };
    watchers.push(entry);
    return () => { entry.closed = true; };
  });
  const handle = startReportWatching(async () => ({ directory }), fake.io);
  await flush();
  assert.equal(watchers.length, 1, "initial watch established");

  // First failure logs once and schedules the rebuild backoff.
  watchers[0]!.failure(new Error("watch unavailable EPERM"));
  await flush();
  assert.equal(fake.errors.length, 1, "first watch failure is logged");
  assert.ok(fake.errors[0]!.includes("watch unavailable EPERM"));

  // The rebuild attempt fails with the exact same message: dedupe keeps it silent.
  watchFails = true;
  await fake.fire(0);
  assert.equal(fake.errors.length, 1, "persisting identical watch failure stays deduplicated");
  assert.equal(watchers.length, 1);

  // Recovery: the next rebuild succeeds and clears the dedupe set.
  watchFails = false;
  await fake.fire(1);
  assert.equal(watchers.length, 2, "a healthy watch was rebuilt");

  // The exact same failure recurs after recovery: it must be observable again.
  watchers[1]!.failure(new Error("watch unavailable EPERM"));
  await flush();
  assert.equal(fake.errors.length, 2, "same failure after successful recovery logs again");
  assert.ok(fake.errors[1]!.includes("watch unavailable EPERM"));
  handle.dispose();
});

test("Z2-211-09: report poll failure log dedupe resets after a successful poll, so the same failure logs again", async (t: TestContext) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evolver-215a-poll-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, "reports");
  await mkdir(directory);
  const oldId = "2026-12-24-101010-001-daily";
  const newId = "2026-12-24-101010-002-daily";
  const newerId = "2026-12-24-101010-003-daily";
  await writeFile(path.join(directory, newId + ".json"), "{}");
  let cursor: string | null = oldId;
  let listFails = true;
  const report: ReportMetadata = {
    id: newId, createdAt: "2026-12-24T10:10:10.000Z", mode: "daily", scope: "global", trigger: "paseo",
    outcome: "published", headline: "进化结果", autoHandling: "现有规则照常生效。", needsAction: null, version: null, important: true,
  };
  const deps: ReportNotificationDeps = {
    policy: "all", hostname: "fixture-host",
    list: async () => {
      if (listFails) throw new Error("report list unavailable EACCES");
      return [report];
    },
    readState: () => ({ lastSeenReportId: null, lastNotifiedReportId: cursor }),
    advance: (patch) => { if (patch.lastNotifiedReportId !== undefined) cursor = patch.lastNotifiedReportId; },
    send: async () => ({ status: "sent", notificationId: "fixture" }),
  };
  const fake = fakeIo(() => () => {});
  const handle = startReportWatching(async () => ({ directory, notifications: deps }), fake.io);
  await flush();
  assert.equal(fake.errors.length, 1, "first poll failure logs once");
  assert.ok(fake.errors[0]!.includes("report list unavailable EACCES"));

  // Retry while the same failure persists: deduplicated.
  await fake.fire(0);
  assert.equal(fake.errors.length, 1, "persisting identical poll failure stays deduplicated");
  assert.equal(cursor, oldId, "failed poll never advances the cursor");

  // Recovery: the next poll succeeds and clears the dedupe set.
  listFails = false;
  await fake.fire(1);
  assert.equal(cursor, newId, "successful poll advances the cursor");
  assert.equal(fake.errors.length, 1);

  // The exact same failure recurs after recovery: log it again.
  // A newer report arrives so the next poll actually consults the report list again.
  await writeFile(path.join(directory, newerId + ".json"), "{}");
  listFails = true;
  handle.check();
  await flush();
  assert.equal(fake.errors.length, 2, "same poll failure after successful recovery logs again");
  assert.ok(fake.errors[1]!.includes("report list unavailable EACCES"));
  handle.dispose();
});
