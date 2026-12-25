/**
 * R118 (240-F5 independent audit) plugin-side red->green regressions:
 * M1 identifier schemas/bridge guards, S5 home-scoped background sessions,
 * S6 lease-based core write gate, S7 startup notification retry, W4 overflow
 * diagnostics. Tests import production plugin modules directly.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { evolverToolLibraryRpc, toolRecordPayloadSchema, type CoreAutoUpgrade } from "../shared/contracts.ts";
import { createBackgroundSession } from "../server/background-session.ts";
import { runCliJson } from "../server/cli-process.ts";
import { createCoreWriteGate } from "../server/control-plane.ts";
import { startReportWatching, type ReportNotificationDeps } from "../server/report-notifications.ts";
import {
  deleteToolLibrary,
  listToolLibrary,
  lookupToolLibrary,
  recordToolLibrary,
  toggleToolLibrary,
} from "../server/tool-library.ts";

const BAD_IDS = [
  "..", "../escape", "..\\escape", "a/b", "a\\b", "C:\\temp", "C:/temp", "C:relative",
  "Upper-Case", "under_score", "dot.tool", "-leading", "trailing-", "double--dash", "bad\nline", "",
];
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
async function flush(rounds = 12): Promise<void> {
  for (let i = 0; i < rounds; i++) await tick();
}

// ---------------------------------------------------------------------------
// M1: RPC + MCP/tool schema and thin bridge reject non-kebab IDs
// ---------------------------------------------------------------------------

test("R118 M1: tool-library RPC and tool record schemas reject traversal and non-kebab IDs", () => {
  const input = evolverToolLibraryRpc.input;
  for (const id of BAD_IDS) {
    const cases: Array<[string, unknown]> = [
      ["toggle toolId", { action: "toggle", toolId: id, status: "disabled" }],
      ["toggle scriptId", { action: "toggle", toolId: "ok-tool", scriptId: id, status: "disabled" }],
      ["delete toolId", { action: "delete", toolId: id }],
      ["delete scriptId", { action: "delete", toolId: "ok-tool", scriptId: id }],
      ["delete hostId", { action: "delete", hostId: id }],
      ["read id", { action: "read", id }],
      ["read host", { action: "read", host: id }],
      ["list host", { action: "list", host: id }],
    ];
    for (const [label, value] of cases) {
      assert.equal(input.safeParse(value).success, false, `${label} must reject ${JSON.stringify(id)}`);
    }
    assert.equal(toolRecordPayloadSchema.safeParse({ tool: { id } }).success, false, `record tool.id must reject ${JSON.stringify(id)}`);
    assert.equal(toolRecordPayloadSchema.safeParse({ host: { hostId: id } }).success, false, `record host.hostId must reject ${JSON.stringify(id)}`);
  }
  const valid = [
    { action: "list", host: "office-pc" },
    { action: "read", id: "headless-browser" },
    { action: "toggle", toolId: "headless-browser", scriptId: "open-page", status: "disabled" },
    { action: "delete", hostId: "remote-build" },
  ];
  for (const value of valid) assert.equal(input.safeParse(value).success, true, JSON.stringify(value));
  assert.equal(toolRecordPayloadSchema.safeParse({ tool: { id: "headless-browser" } }).success, true);
  assert.equal(toolRecordPayloadSchema.safeParse({ host: { hostId: "office-pc" } }).success, true);
});

test("R118 M1: thin bridge rejects bad IDs before spawning any CLI", async () => {
  // Non-existent CLI path proves rejection happens before process resolution/spawn.
  const opts = { cliPath: path.join(os.tmpdir(), "r118-must-not-spawn-missing-cli.mjs"), evolverHome: path.join(os.tmpdir(), "r118-home") };
  for (const id of ["../escape", "..\\escape", "a/b", "Upper-Case", "under_score"]) {
    for (const [label, promise] of [
      ["lookup id", lookupToolLibrary({ id }, opts)],
      ["lookup targetHost", lookupToolLibrary({ targetHost: id }, opts)],
      ["list host", listToolLibrary({ host: id }, opts)],
      ["toggle toolId", toggleToolLibrary({ toolId: id, status: "disabled" }, opts)],
      ["toggle scriptId", toggleToolLibrary({ toolId: "ok-tool", scriptId: id, status: "disabled" }, opts)],
      ["delete toolId", deleteToolLibrary({ toolId: id }, opts)],
      ["delete scriptId", deleteToolLibrary({ toolId: "ok-tool", scriptId: id }, opts)],
      ["delete hostId", deleteToolLibrary({ hostId: id }, opts)],
    ] as Array<[string, Promise<{ ok: boolean; error?: string | null }>]>) {
      const result = await promise;
      assert.equal(result.ok, false, `${label} ${JSON.stringify(id)} must fail before spawn`);
      assert.match(result.error ?? "", /kebab/i, `${label} ${JSON.stringify(id)}: ${result.error}`);
    }
  }
  const record = await recordToolLibrary({ tool: { id: "../escape" } as never }, opts);
  assert.equal(record.ok, false);
  assert.match(record.error ?? "", /不合法|kebab/i);
});

// ---------------------------------------------------------------------------
// S5: background session isolation by normalized data home + CLI
// ---------------------------------------------------------------------------

type BgResult = { ok: boolean; summary: string; error: string | null; pending?: boolean; runId?: string };
const bgIdle: BgResult = { ok: true, summary: "", error: null };

test("R118 S5: background sessions isolate home/cli state, allow cross-home concurrency, and sanitize with captured opts", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r118-bg-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const homeA = path.join(root, "tenant-A");
  const homeB = path.join(root, "tenant-B");
  const homeC = path.join(root, "tenant-C");
  const cliA = path.join(root, "cli-a.mjs");
  const cliB = path.join(root, "cli-b.mjs");
  fs.writeFileSync(cliA, "// fixture A\n");
  fs.writeFileSync(cliB, "// fixture B\n");
  const optsA = { evolverHome: homeA, cliPath: cliA };
  const optsB = { evolverHome: homeB, cliPath: cliB };
  const optsC = { evolverHome: homeC, cliPath: cliA };
  type Call = { input: unknown; opts: { evolverHome?: string; cliPath?: string; signal?: AbortSignal }; resolve: (value: BgResult) => void; reject: (error: unknown) => void };
  const calls: Call[] = [];
  const run = (input: unknown, opts: { evolverHome?: string; cliPath?: string }) =>
    new Promise<BgResult>((resolve, reject) => { calls.push({ input, opts, resolve, reject }); });
  const session = createBackgroundSession(run, bgIdle);

  const firstA = await session.invoke({ who: "A-double" } as never, optsA, true);
  assert.equal(firstA.pending, true);
  assert.ok(firstA.runId);
  const statusA = session.status(optsA) as BgResult;
  assert.equal(statusA.pending, true, "A sees its own pending run");
  assert.equal(statusA.runId, firstA.runId);
  assert.deepEqual(session.status(optsB), bgIdle, "B must never observe A's pending/result state");
  assert.deepEqual(session.status(optsC), bgIdle, "a third home is idle too");

  // A second invocation on B must not be blocked by A's in-flight work.
  const firstB = await session.invoke({ who: "B-double" } as never, optsB, true);
  assert.equal(firstB.ok, true, "B can start while A is active");
  assert.equal(firstB.pending, true);
  assert.notEqual(firstB.runId, firstA.runId);
  assert.equal(calls.length, 2, "one process per home, concurrently");
  assert.equal(calls[0]!.opts.evolverHome, homeA);
  assert.equal(calls[1]!.opts.evolverHome, homeB);

  // Same-home single-flight still refuses; other homes remain independent.
  const busyB = await session.invoke({ who: "B-second" } as never, optsB, true);
  assert.equal(busyB.ok, false);
  assert.match(busyB.error ?? "", /已有操作在运行/);
  assert.equal(calls.length, 2);

  // A fails with its private home path. Completion must sanitize with A's captured opts,
  // and must not overwrite B's pending state.
  calls[0]!.reject(new Error("failed reading " + path.join(homeA, "private", "secret.json")));
  await flush();
  const finishedA = session.status(optsA) as BgResult;
  assert.equal(finishedA.ok, false);
  assert.equal(finishedA.pending, false);
  assert.match(finishedA.error ?? "", /\[来源地址\]/, "captured opts must mark A as the configured private source");
  assert.ok(!JSON.stringify(finishedA).includes(homeA), "A result must never expose A's private home");
  assert.equal((session.status(optsB) as BgResult).pending, true, "A completion must not touch B's state");

  calls[1]!.resolve({ ok: true, summary: "B 完成", error: null });
  await flush();
  const finishedB = session.status(optsB) as BgResult;
  assert.equal(finishedB.summary, "B 完成");
  assert.equal(finishedB.pending, false);
  assert.equal((session.status(optsA) as BgResult).summary, "", "B completion must not overwrite A's result");
  assert.match((session.status(optsA) as BgResult).error ?? "", /\[来源地址\]/);
  assert.deepEqual(session.status(optsC), bgIdle);

  // Reuse after completion remains scoped and functional.
  const nextB = await session.invoke({ who: "B-third" } as never, optsB, true);
  assert.equal(nextB.pending, true);
  assert.equal(calls.length, 3);
  session.dispose();
  assert.equal(calls[2]!.opts.signal?.aborted, true, "dispose still aborts every active scope");
});

// ---------------------------------------------------------------------------
// S6: lease-based core write gate closes the check-then-act upgrade race
// ---------------------------------------------------------------------------

const upgradeState = (value: CoreAutoUpgrade["state"]): CoreAutoUpgrade => ({
  state: value, from: "0.14.2", to: "0.14.3", at: new Date().toISOString(),
});

test("R118 S6: an upgrade drains in-flight shared leases and blocks new writers until it finishes", async () => {
  const gate = createCoreWriteGate() as unknown as {
    note(state: CoreAutoUpgrade, home: string): void;
    acquire(home: string, timeoutMs: number): Promise<{ release(): void } | null>;
    withUpgrade<T>(home: string, action: () => Promise<T>): Promise<T>;
    dispose(): void;
  };
  assert.equal(typeof gate.acquire, "function", "gate must expose an atomic shared lease");
  assert.equal(typeof gate.withUpgrade, "function", "gate must expose an exclusive upgrade barrier");
  const HOME_A = path.resolve("r118-home-a");
  const HOME_B = path.resolve("r118-home-b");
  const lease = await gate.acquire(HOME_A, 1_000);
  assert.ok(lease, "shared lease acquired while idle");

  let started = false;
  let finishUpgrade!: () => void;
  const upgrade = gate.withUpgrade(HOME_A, async () => {
    started = true;
    gate.note(upgradeState("running"), HOME_A);
    await new Promise<void>((resolve) => { finishUpgrade = resolve; });
    gate.note(upgradeState("succeeded"), HOME_A);
    return "installed";
  });
  await tick();
  assert.equal(started, false, "exclusive upgrade must wait for the already-leased writer");

  // A new writer arriving after upgrade was requested waits; it must not slip into the swap.
  const waitingWriter = gate.acquire(HOME_A, 2_000);
  let writerSettled = false;
  void waitingWriter.then(() => { writerSettled = true; });
  await tick();
  assert.equal(writerSettled, false, "new writer waits while upgrade is pending");
  assert.equal(await gate.acquire(HOME_A, 25), null, "a bounded writer times out while upgrade is exclusive");
  const otherHome = await gate.acquire(HOME_B, 25);
  assert.ok(otherHome, "a different home is not blocked by A's upgrade");
  otherHome.release();

  // Only after the in-flight lease is released may the core swap start.
  lease.release();
  await flush();
  assert.equal(started, true, "upgrade starts once shared leases drain");
  await tick();
  assert.equal(writerSettled, false, "writer still blocked during running upgrade");
  assert.equal(await gate.acquire(HOME_A, 25), null, "gate remains closed while installing");

  finishUpgrade();
  assert.equal(await upgrade, "installed");
  const acquired = await waitingWriter;
  assert.ok(acquired, "queued writer acquires a lease after upgrade completes");
  assert.equal(writerSettled, true);
  acquired.release();
  const after = await gate.acquire(HOME_A, 1_000);
  assert.ok(after, "gate is reusable after exclusive release");
  after.release();
  gate.dispose();
});

// ---------------------------------------------------------------------------
// S7: report watcher retries transient startup read failures with bounded backoff
// ---------------------------------------------------------------------------

function fakeReportIo() {
  const timers: Array<{ callback(): void; ms: number; cancelled: boolean }> = [];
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
      assert.ok(index >= 0, `expected active ${ms}ms retry, got ${JSON.stringify(timers)}`);
      const entry = timers[index]!;
      entry.cancelled = true;
      entry.callback();
      await flush();
    },
  };
}

test("R118 S7: two transient startup read failures back off and recover to deliver the report notification", async (t: TestContext) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r118-watch-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = path.join(root, "reports");
  fs.mkdirSync(directory, { recursive: true });
  const oldId = "2026-12-24-101010-001-daily";
  const newId = "2026-12-24-101010-002-daily";
  fs.writeFileSync(path.join(directory, newId + ".json"), "{}", "utf8");
  let reads = 0;
  let sent = 0;
  let cursor: string | null = oldId;
  const notifications: ReportNotificationDeps = {
    policy: "all",
    hostname: "fixture-host",
    list: async () => [{
      id: newId, createdAt: "2026-12-24T10:10:10.000Z", mode: "daily", scope: "global", trigger: "paseo",
      outcome: "published", headline: "R118 合成报告", autoHandling: "现有规则照常生效。", needsAction: null,
      version: null, important: true,
    }],
    readState: () => ({ lastSeenReportId: null, lastNotifiedReportId: cursor }),
    advance: (patch) => { if (patch.lastNotifiedReportId !== undefined) cursor = patch.lastNotifiedReportId; },
    send: async () => { sent += 1; return { status: "sent", notificationId: "fixture-r118" }; },
  };
  const fake = fakeReportIo();
  const handle = startReportWatching(async () => {
    reads += 1;
    if (reads <= 2) throw new Error("无法读取当前插件设置，操作已停止");
    return { directory, notifications, bridge: { evolverHome: path.join(root, "home") } };
  }, fake.io);
  try {
    await flush();
    assert.equal(reads, 1);
    assert.equal(fake.errors.length, 1, "first startup read failure is logged once");
    assert.match(fake.errors[0]!, /无法读取当前插件设置/);
    assert.deepEqual(fake.timers.filter((timer) => !timer.cancelled).map((timer) => timer.ms), [5_000],
      "plain Error without an fs errno must still schedule the first bounded retry");

    await fake.fireActive(5_000);
    assert.equal(reads, 2);
    assert.equal(fake.errors.length, 1, "identical persisting failure stays deduplicated");
    assert.deepEqual(fake.timers.filter((timer) => !timer.cancelled).map((timer) => timer.ms), [15_000],
      "second failure backs off to 15s");

    await fake.fireActive(15_000);
    assert.equal(reads, 3);
    assert.equal(sent, 1, "third read succeeds and delivers the new report notification");
    assert.equal(cursor, newId, "notification cursor advances only after successful delivery");
    assert.equal(fake.errors.length, 1, "recovery itself logs no additional error");
    assert.deepEqual(fake.timers.filter((timer) => !timer.cancelled), [], "successful delivery clears the retry timer");
  } finally {
    handle.dispose();
  }
});

test("R118 S7: deterministic schema errors remain fatal instead of spinning forever", async (t: TestContext) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r118-watch-fatal-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fake = fakeReportIo();
  const handle = startReportWatching(async () => { throw new SyntaxError("fixture schema is permanently invalid"); }, fake.io);
  try {
    await flush();
    assert.equal(fake.errors.length, 1);
    assert.equal(fake.timers.filter((timer) => !timer.cancelled).length, 0, "SyntaxError/ZodError are deterministic and not retried");
  } finally {
    handle.dispose();
  }
});

// ---------------------------------------------------------------------------
// W4: CLI child output overflow reports the real limit instead of timeout
// ---------------------------------------------------------------------------

test("R118 W4: CLI output overflow reports 输出超出限制 rather than 执行超时", {
  timeout: 30_000,
}, async (t: TestContext) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r118-overflow-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cli = path.join(dir, "overflow-cli.mjs");
  fs.writeFileSync(cli, [
    "process.stderr.write('diagnostic kept\\n');",
    "process.stdout.on('error', () => {});",
    "process.stdout.write('x'.repeat(17 * 1024 * 1024));",
    "setInterval(() => {}, 1000);",
    "",
  ].join("\n"), "utf8");
  let caught: unknown;
  try {
    await runCliJson(["overflow-fixture"], { cliPath: cli, timeoutMs: 15_000 });
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof Error, "oversized output must reject");
  assert.match(caught.message, /输出超出限制/, "overflow must be named explicitly: " + caught.message);
  assert.doesNotMatch(caught.message, /执行超时/, "overflow must never be mislabeled as a timeout");
  assert.match(caught.message, /diagnostic kept/, "optional stderr diagnostics remain attached as suffix");
});
