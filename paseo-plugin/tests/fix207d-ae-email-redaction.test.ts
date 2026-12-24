/**
 * Dispatch 207-D (AE-01): ordinary e-mail addresses must never survive any production
 * plugin error / warning / log / notification / agent-tool / RPC exit.
 *
 * Every production entry below is imported and called as-is; none of these tests passes
 * `redactEmails` or an e-mail placeholder by hand. They were added before the fix and
 * ran RED on the pre-fix code (cleanDetail only masked credential / SCP-shaped forms).
 *
 * Functional fields (for example evolver.account-marks marks[].email) stay untouched:
 * they are data the UI shows and round-trips, not error/log text.
 */
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { autoUpgradeManagedCore, cleanBridgeDetail } from "../server/core-lifecycle.ts";
import { guardRpcThrows, sanitizeForRpc } from "../server/result-sanitize.ts";
import { createEvolverTools } from "../server/agent-tools.ts";
import { syncMethodology } from "../server/remote-sync.ts";
import { pollReportNotifications, startReportWatching, type ReportNotificationDeps } from "../server/report-notifications.ts";
import type { ReportMetadata, ReportState } from "../shared/reports.ts";

const ALICE = "alice@example.com";
const BOB = "bob.smith+tag@corp.example.org";
const PLACEHOLDER = "[邮箱已隐藏]";
const SECRET = "abcd1234";
const OPTIONS = { evolverHome: "D:\\Evolver Data\\私有 目录", cliPath: "D:\\Evolver Data\\私有 目录\\bin\\evolver.js" };

/** Synthetic input only: every assertion failure prints the sanitized output, never private data. */
function assertEmailMasked(text: string, label: string): void {
  assert.ok(!text.includes(ALICE), `${label}: leaked ordinary e-mail -> ${text}`);
  assert.ok(!text.includes(BOB), `${label}: leaked plus-tag e-mail -> ${text}`);
  assert.ok(text.includes(PLACEHOLDER), `${label}: missing ${PLACEHOLDER} -> ${text}`);
}

/** Chinese filler: visible, not path-like and not a long ASCII token for the credential pass. */
function filler(length: number): string {
  return "进展正常。".repeat(Math.ceil(length / 5)).slice(0, length);
}

test("AE-01 cleanBridgeDetail masks ordinary, plus-tag, URL-embedded, colon-note and sentence-final e-mails", () => {
  const cases: Array<{ input: string; expects: string[] }> = [
    { input: `git config user.email failed for ${ALICE}`, expects: ["git config user.email failed for", PLACEHOLDER] },
    { input: `invalid account ${BOB}`, expects: ["invalid account", PLACEHOLDER] },
    { input: `contact ${ALICE}: note`, expects: [`contact ${PLACEHOLDER}: note`] },
    { input: `contact ${ALICE} token=${SECRET}`, expects: [`contact ${PLACEHOLDER}`, "token=[REDACTED]"] },
    // 229-1 U1 fixed closed boundary + A2: `:` is a left/right stop for the address span, so the
    // URL-path-embedded address/mention masks the remainder of the URL token (`https:[邮箱已隐藏]`,
    // no `/profile` or address fragment survives). The old path-bearing `https://…/profile` output is invalid.
    { input: `GET https://example.com/u/${ALICE}/profile failed`, expects: [`GET https:[邮箱已隐藏] failed`, "failed"] },
    { input: `see https://example.com/u/${BOB}/profile`, expects: [`see https:[邮箱已隐藏]`] },
    { input: `mailto:${ALICE}`, expects: [`mailto:${PLACEHOLDER}`] },
    // 229-1 U1: sentence-final `.` is outside the closed boundary and is swallowed with the address.
    { input: `contact ${ALICE}.`, expects: [`contact ${PLACEHOLDER}`] },
  ];
  for (const { input, expects } of cases) {
    const out = cleanBridgeDetail(input, OPTIONS);
    assertEmailMasked(out, input);
    for (const expected of expects) assert.ok(out.includes(expected), `expected "${expected}" in -> ${out}`);
    assert.ok(!out.includes(SECRET), `credential survived alongside e-mail masking: ${out}`);
    assert.equal(cleanBridgeDetail(out, OPTIONS), out, `idempotent: ${input}`);
  }
});

test("AE-01 cleanBridgeDetail redacts before the 800-char cap and stays idempotent across the boundary", () => {
  // The raw address starts at index 789, so truncating first would expose its local/domain prefix.
  const prefix = filler(788);
  const raw = `${prefix} ${ALICE} tail-marker-0123456789`;
  const out = cleanBridgeDetail(raw, OPTIONS);
  assert.equal(out.length, 800, "cap must still count the ellipsis inside 800 characters");
  assert.ok(out.startsWith(prefix), "ordinary text before the boundary survives");
  assert.ok(out.endsWith("…"));
  assert.ok(out.includes(PLACEHOLDER), `placeholder must survive the cap -> ${out}`);
  assert.ok(!out.includes("alice@") && !out.includes("example.com"), `cross-cap e-mail fragment leaked -> ${out}`);
  assert.equal(cleanBridgeDetail(out, OPTIONS), out, "idempotent after cap");

  // Here the placeholder itself straddles the boundary; the raw address must still be gone.
  const tightPrefix = filler(795);
  const tightOut = cleanBridgeDetail(`${tightPrefix} ${ALICE} trailing`, OPTIONS);
  assert.ok(tightOut.length <= 800, "strict cap honored");
  assert.ok(tightOut.endsWith("…"));
  assert.ok(!tightOut.includes("alice") && !tightOut.includes("example"), `tight-boundary e-mail fragment leaked -> ${tightOut}`);
  assert.equal(cleanBridgeDetail(tightOut, OPTIONS), tightOut, "idempotent at tight boundary");
});

test("AE-01 sanitizeForRpc masks e-mails in warnings/error/reason/raw text but keeps functional account e-mails", () => {
  const raw = {
    ok: false, skipped: false, version: null, syncedTargets: [], reason: `lookup failed for ${BOB}: note`,
    warnings: [`warn ${ALICE}: note token=${SECRET}`, `see https://example.com/u/${ALICE}/profile`],
    error: `fatal for ${ALICE}`, nested: { detail: `nested failure for ${BOB}` },
  };
  const out = sanitizeForRpc("evolver.sync", raw, OPTIONS);
  const serialized = JSON.stringify(out);
  assertEmailMasked(serialized, "evolver.sync result");
  assert.ok(!serialized.includes(SECRET), "credential in warning must be masked too");
  assert.ok(out.reason.includes("lookup failed for") && out.reason.includes(PLACEHOLDER), out.reason);
  assert.ok(out.error.includes("fatal for") && out.error.includes(PLACEHOLDER), out.error);
  assert.ok(out.warnings[0]!.includes("warn") && out.warnings[0]!.includes("token=[REDACTED]"), out.warnings[0]!);
  assert.ok(out.warnings[1]!.includes(`https:${PLACEHOLDER}`), out.warnings[1]!);
  assert.ok(out.nested.detail.includes("nested failure for") && out.nested.detail.includes(PLACEHOLDER), out.nested.detail);

  const marks = {
    ok: true,
    marks: [{
      accountId: "acc-207d", email: ALICE, reason: "eligibility",
      detail: `marked after quota failure for ${BOB}`, markedAt: "2026-12-24T00:00:00.000Z", runId: "run-207d",
    }],
    provider: { available: true },
    error: `provider note for ${ALICE}`,
  };
  const kept = sanitizeForRpc("evolver.account-marks", marks, OPTIONS);
  assert.equal(kept.marks[0]!.email, ALICE, "functional marks[].email must remain untouched");
  assert.equal(kept.marks[0]!.accountId, "acc-207d");
  assert.equal(kept.marks[0]!.reason, "eligibility");
  assert.equal(kept.marks[0]!.markedAt, "2026-12-24T00:00:00.000Z");
  assert.equal(kept.marks[0]!.runId, "run-207d");
  assertEmailMasked(kept.marks[0]!.detail, "account mark detail");
  assertEmailMasked(String(kept.error), "account marks error");
  assert.ok(kept.marks[0]!.detail.includes("marked after quota failure for"), "mark detail wording survives");
});

test("AE-01 guardRpcThrows masks e-mails and credentials in rejected RPC messages", async () => {
  const message = `publish failed for ${ALICE} with token=${SECRET} at https://example.com/u/${BOB}/profile`;
  const guarded = guardRpcThrows(async () => OPTIONS, async () => { throw new Error(message); });
  await assert.rejects(() => guarded({}), (error: Error) => {
    assertEmailMasked(error.message, "rejected RPC message");
    assert.ok(!error.message.includes(SECRET), `rejected RPC message leaked credential -> ${error.message}`);
    assert.ok(error.message.includes("publish failed for"), "failure reason survives: " + error.message);
    assert.ok(error.message.includes("token=[REDACTED]"), error.message);
    assert.ok(error.message.includes(`https:${PLACEHOLDER}`), error.message);
    assert.ok(!error.message.includes("/profile") && !error.message.includes("example.com/u/"), "URL path/address fragment must not survive: " + error.message);
    return true;
  });
});

test("AE-01 real agent tool success and error funnels mask e-mails in transcripts", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "evolver-207d-tools-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const cli = path.join(home, "cli.mjs");
  await writeFile(cli, [
    "const args = process.argv.slice(2);",
    "if (args[0] === 'record-mistake') {",
    `  process.stdout.write(JSON.stringify({ id: "incident-207d", date: "2026-12-24", summary: ${JSON.stringify(`reported by ${ALICE} token=${SECRET}`)} }) + "\\n");`,
    "} else {",
    "  process.stderr.write('unexpected command\\n');",
    "  process.exit(1);",
    "}",
  ].join("\n"), "utf8");
  const context = { agent: { id: "agent-207d", cwd: null }, signal: new AbortController().signal } as any;

  // toResult success path: CLI structured JSON -> recordMistake message -> sanitizeForRpc -> {text, structuredContent}.
  const tools = createEvolverTools({
    cliPath: cli, evolverHome: home,
    readSettings: async () => ({ cliPath: cli, evolverHome: home, injectTools: true }),
  });
  const record = tools.find((tool) => tool.name === "evolver_record_mistake")!;
  const success: any = await record.execute({ summary: "fixture incident" }, context);
  assert.equal(success.structuredContent.ok, true, "fixture CLI must register the incident");
  assert.ok(!success.isError, "successful tool result must not be marked as error");
  assertEmailMasked(String(success.structuredContent.message), "agent tool success message");
  assert.ok(String(success.structuredContent.message).includes("reported by"), "tool message wording survives");
  assert.ok(String(success.structuredContent.message).includes("token=[REDACTED]"));
  assert.ok(!String(success.text).includes(SECRET), "tool transcript text leaked credential");
  assert.deepEqual(JSON.parse(success.text), success.structuredContent, "transcript text mirrors structuredContent");

  // errorResult path: a thrown settings error becomes a sanitized isError transcript.
  const failing = createEvolverTools({
    readSettings: async () => { throw new Error(`settings unreadable for ${ALICE}: token=${SECRET}`); },
  });
  const failed: any = await failing.find((tool) => tool.name === "evolver_record_mistake")!.execute({ summary: "fixture incident" }, context);
  assert.equal(failed.isError, true);
  assert.equal(failed.structuredContent.ok, false);
  assertEmailMasked(String(failed.structuredContent.error), "agent tool error result");
  assert.ok(String(failed.structuredContent.error).includes("token=[REDACTED]"));
  assert.ok(!String(failed.text).includes(SECRET), "error transcript text leaked credential");
  assert.deepEqual(JSON.parse(failed.text), failed.structuredContent, "error transcript text mirrors structuredContent");
});

test("AE-01 real CLI stderr failure through syncMethodology masks e-mails", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "evolver-207d-cli-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const cli = path.join(home, "cli.mjs");
  await writeFile(cli, `process.stderr.write(${JSON.stringify(`Error: authentication failed for ${ALICE}; token=${SECRET}`)} + "\\n"); process.exitCode = 1;\n`, "utf8");
  const result = await syncMethodology({ cliPath: cli, evolverHome: home });
  assert.equal(result.ok, false);
  assertEmailMasked(String(result.error), "sync CLI stderr bridge error");
  assert.ok(String(result.error).includes("authentication failed for"), "failure reason survives: " + result.error);
  assert.ok(String(result.error).includes("token=[REDACTED]"), String(result.error));
  assert.ok(!String(result.error).includes(SECRET), "CLI stderr exit leaked credential");
});

test("AE-01 autoUpgradeManagedCore failure result and failed state log mask e-mails", async (t: TestContext) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "evolver-207d-upgrade-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const core = path.join(home, "core");
  const cli = path.join(core, "dist", "cli.js");
  await mkdir(path.dirname(cli), { recursive: true });
  await writeFile(cli, "// fixture core entry\n", "utf8");
  await writeFile(path.join(core, "package.json"), JSON.stringify({ version: "0.0.1" }), "utf8");
  await writeFile(path.join(core, "install-meta.json"), JSON.stringify({
    schemaVersion: 1, coreDir: core, cliEntryPath: cli, installId: "install-207d", managedShims: [],
  }), "utf8");
  const states: Array<{ state: string; error?: string }> = [];
  const result = await autoUpgradeManagedCore({
    cliPath: cli, evolverHome: home,
    runSourceGit: async () => {
      throw new Error(`fatal: unable to access the release remote for ${ALICE} token=${SECRET}: Could not resolve host`);
    },
  }, (state) => { states.push(state); });
  assert.equal(result.ok, false);
  const failed = states.find((state) => state.state === "failed");
  assert.ok(failed, "the auto-upgrade must report a failed state");
  assertEmailMasked(String(result.error), "autoUpgrade result.error");
  assertEmailMasked(String(failed.error), "autoUpgrade failed state.error (console.error log surface)");
  assert.ok(String(failed.error).includes("token=[REDACTED]"), String(failed.error));
  assert.ok(String(failed.error).includes("Could not resolve host") || String(failed.error).includes("无法获取核心"), "failure reason survives: " + failed.error);
  assert.ok(!String(result.error).includes(os.homedir()), "autoUpgrade result.error must not leak the OS home");
});

test("AE-01 report watcher error logs and outgoing report notifications mask e-mails", async (t: TestContext) => {
  // platformIo.error (console.error) receives the sanitized watcher log message through the real io boundary.
  const errors: string[] = [];
  const handle = startReportWatching(async () => {
    throw new Error(`report scan unavailable for ${ALICE}: note token=${SECRET}`);
  }, {
    watch: () => () => {},
    after: (_callback, _ms) => () => {},
    error: (message) => { errors.push(message); },
  });
  t.after(() => handle.dispose());
  for (let i = 0; i < 10; i++) await new Promise<void>((resolve) => setImmediate(resolve));
  handle.dispose();
  assert.ok(errors.length >= 1, "the watcher must log the scan failure");
  const logged = errors.join("\n");
  assertEmailMasked(logged, "report watcher error log");
  assert.ok(logged.includes("report scan unavailable for"), "watcher wording survives: " + logged);
  assert.ok(logged.includes("token=[REDACTED]"));
  assert.ok(!logged.includes(SECRET), "watcher log leaked credential");

  // Outgoing notification body: report headline / autoHandling / needsAction are display text.
  const report: ReportMetadata = {
    id: "2026-12-24-101010-207-daily", createdAt: "2026-12-24T10:10:10.207Z",
    mode: "daily", scope: "global", trigger: "paseo", outcome: "published",
    headline: `发布完成，请联系 ${ALICE}`, autoHandling: `详见 https://example.com/u/${BOB}/report token=${SECRET}`,
    needsAction: `请联系 ${ALICE}: note。`, version: "0.14.2", important: true,
  };
  const sent: Array<{ title: string; body: string; key: string; data: Record<string, string> }> = [];
  let state: ReportState = { lastSeenReportId: null, lastNotifiedReportId: "2026-12-23-101010-001-daily" };
  const deps: ReportNotificationDeps = {
    policy: "all", hostname: "fixture-host",
    list: async () => [report],
    readState: () => state,
    advance: (patch, initial) => {
      state = {
        lastSeenReportId: patch.lastSeenReportId ?? state.lastSeenReportId,
        lastNotifiedReportId: patch.lastNotifiedReportId ?? initial ?? state.lastNotifiedReportId,
      };
    },
    send: async (input) => { sent.push(input as typeof sent[number]); return { status: "sent", notificationId: "fixture" }; },
  };
  await pollReportNotifications(deps);
  assert.equal(sent.length, 1, "a new report must notify once");
  const body = sent[0]!.body;
  assert.ok(body.length <= 300, "notification body keeps its 300-character budget");
  assertEmailMasked(body, "report notification body");
  assert.ok(body.includes("发布完成") && body.includes("详见"), "notification wording survives: " + body);
  assert.ok(body.includes(`https:${PLACEHOLDER}`), "URL-embedded e-mail in notification masked: " + body);
  assert.ok(!body.includes("/report") && !body.includes("example.com/u/") && !body.includes("bob"), "URL address/path fragment leaked: " + body);
  assert.ok(body.includes("token=[REDACTED]") && !body.includes(SECRET), "credential in notification masked: " + body);
  assert.equal(sent[0]!.title, "【fixture-host】新的进化报告");
  assert.equal(sent[0]!.key, report.id);
  assert.deepEqual(sent[0]!.data, { reportId: report.id, host: "fixture-host" });
  assert.equal(state.lastNotifiedReportId, report.id, "cursor still advances after a sanitized notification");
});
