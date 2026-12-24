/**
 * Dispatch 228-A (AE-R3): REQ-06 acceptance 3 — a poll-source failure logged once must
 * re-arm after a clean scan (no new report / cursor already caught up). The clean branch
 * only cleared the retry timer, so the same transient poll failure stayed swallowed
 * forever after another instance advanced the cursor. logged.watch and rate_limited
 * behaviour must stay unchanged.
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { startReportWatching, type ReportNotificationDeps } from "../server/report-notifications.ts";
import type { ReportMetadata } from "../shared/reports.ts";

async function flush(rounds = 16) {
  for (let i = 0; i < rounds; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

function fakeIo() {
  const timers: { callback(): void; ms: number; cancelled: boolean }[] = [];
  const errors: string[] = [];
  return {
    timers,
    errors,
    io: {
      watch: () => () => {},
      after(callback: () => void, ms: number) {
        const entry = { callback, ms, cancelled: false };
        timers.push(entry);
        return () => { entry.cancelled = true; };
      },
      error(message: string) { errors.push(message); },
    },
    async fireActive(ms: number) {
      const index = timers.findIndex((entry) => entry.ms === ms && !entry.cancelled);
      assert.ok(index >= 0, `expected active ${ms}ms timer; got ${JSON.stringify(timers)}`);
      const entry = timers[index]!;
      entry.cancelled = true; // one-shot timer has fired
      entry.callback();
      await flush();
    },
  };
}

const OLD_ID = "2026-12-24-101010-001-daily";
const NEW_ID = "2026-12-24-101010-002-daily";
const NEWER_ID = "2026-12-24-101010-003-daily";

test("228-A AE-R3: poll failure -> clean scan (cursor caught up elsewhere) -> new report with the same error logs again", async (t: TestContext) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evolver-228a-poll-clean-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, "reports");
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, NEW_ID + ".json"), "{}");
  let cursor: string | null = OLD_ID;
  const POLL_ERROR = "report list unavailable EACCES";
  const notifications: ReportNotificationDeps = {
    policy: "all",
    hostname: "fixture-host",
    list: async () => { throw new Error(POLL_ERROR); },
    readState: () => ({ lastSeenReportId: null, lastNotifiedReportId: cursor }),
    advance: () => {},
    send: async () => ({ status: "sent", notificationId: "fixture" }),
  };
  const fake = fakeIo();
  const handle = startReportWatching(async () => ({ directory, notifications }), fake.io);
  try {
    await flush();
    const pollErrors = () => fake.errors.filter((line) => line.includes(POLL_ERROR)).length;
    assert.equal(pollErrors(), 1, "initial poll failure is logged once");

    // Another instance advanced the persisted cursor past the newest report on disk.
    // The retry therefore lands in the clean "cursor already caught up" branch.
    cursor = NEW_ID;
    await fake.fireActive(5_000);
    assert.equal(pollErrors(), 1, "clean scan itself adds no error");
    assert.equal(fake.timers.filter((entry) => !entry.cancelled).length, 0, "clean scan clears the retry timer");

    // A new report arrives and the same transient poll fault recurs: it must be observable.
    await writeFile(path.join(directory, NEWER_ID + ".json"), "{}");
    handle.check();
    await flush();
    assert.equal(pollErrors(), 2, "same poll error after clean-scan recovery must log again");

    // Still deduplicated while the same fault persists on the retry timer.
    await fake.fireActive(5_000);
    assert.equal(pollErrors(), 2, "persisting identical poll failure stays deduplicated");
  } finally {
    handle.dispose();
  }
});

test("228-A AE-R3: a clean no-report scan also clears poll-source dedupe without touching rate_limited retention", async (t: TestContext) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evolver-228a-poll-limited-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, "reports");
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, NEW_ID + ".json"), "{}");
  let listFails = true;
  let cursor: string | null = OLD_ID;
  const report: ReportMetadata = {
    id: NEW_ID, createdAt: "2026-12-24T10:10:10.000Z", mode: "daily", scope: "global", trigger: "paseo",
    outcome: "published", headline: "进化结果", autoHandling: "现有规则照常生效。", needsAction: null, version: null, important: true,
  };
  const POLL_ERROR = "report list unavailable EACCES";
  const notifications: ReportNotificationDeps = {
    policy: "all",
    hostname: "fixture-host",
    list: async () => {
      if (listFails) throw new Error(POLL_ERROR);
      return [report];
    },
    readState: () => ({ lastSeenReportId: null, lastNotifiedReportId: cursor }),
    advance: (patch) => { if (patch.lastNotifiedReportId !== undefined) cursor = patch.lastNotifiedReportId; },
    send: async () => ({ status: "rate_limited" }),
  };
  const fake = fakeIo();
  const handle = startReportWatching(async () => ({ directory, notifications }), fake.io);
  try {
    await flush();
    const pollErrors = () => fake.errors.filter((line) => line.includes(POLL_ERROR)).length;
    assert.equal(pollErrors(), 1, "initial poll failure logged once");

    // Retry reaches the send path, which is rate-limited (not a recovery).
    listFails = false;
    await fake.fireActive(5_000);
    assert.equal(cursor, OLD_ID, "rate_limited never advances the cursor");
    assert.equal(fake.timers.some((entry) => entry.ms === 15_000 && !entry.cancelled), true, "rate_limited keeps backing off");
    assert.equal(pollErrors(), 1);

    // The same poll fault recurs while rate_limited retention is still in force: deduped.
    listFails = true;
    handle.check();
    await flush();
    assert.equal(pollErrors(), 1, "rate_limited must not clear poll-source dedupe");

    // Once the cursor catches up, the clean scan re-arms polling: the same fault logs again.
    listFails = false;
    cursor = NEW_ID;
    handle.check();
    await flush();
    assert.equal(pollErrors(), 1);
    await writeFile(path.join(directory, "2026-12-24-101010-004-daily.json"), "{}");
    listFails = true;
    handle.check();
    await flush();
    assert.equal(pollErrors(), 2, "after the clean scan the same poll fault is observable again");
  } finally {
    handle.dispose();
  }
});
