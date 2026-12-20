/**
 * AE-F1 (dispatch 102-B) red→green regressions: the workspace walk inside
 * configGet must share the SAME single 25s total deadline as the two CLI reads
 * (5s capability probe + 20s config read). Before the fix, listWorkspaces was
 * bounded only by page count / cursor cycles, so a hung or pathologically slow
 * host page could drag configGet past the host's 30s invoke RPC cap (the host
 * rejects the client but does NOT cancel the handler). These tests build the
 * real worst timing — a page that never answers and pages that each consume
 * most of the budget — and run RED on the pre-fix code.
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import * as controlPlane from "../server/control-plane.ts";
import type { PaseoApi } from "../server/types.ts";

interface Page {
  entries: unknown[];
  pageInfo?: { hasMore: boolean; nextCursor: string | null; prevCursor: null };
}

function workspace(id: string, title = id) {
  return { id, name: title, workspaceDirectory: path.join(os.tmpdir(), id), projectRootPath: os.tmpdir() };
}

/** Records the plugin's non-fatal pagination warnings instead of letting them hit stderr. */
function captureWarnings(t: TestContext): string[] {
  const warnings: string[] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => { warnings.push(args.map(String).join(" ")); });
  return warnings;
}

async function fixture(t: TestContext) {
  const home = await mkdtemp(path.join(os.tmpdir(), "ae-102b-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  // A configured-but-absent CLI makes both CLI legs reject in microtasks (no real
  // child process to race the mock clock), leaving the workspace walk as the only
  // operation that can outlive the budget. configGet still reports ok:false.
  return { evolverHome: home, cliPath: path.join(home, "absent-cli.mjs") };
}

/** Drives the mock clock while real child-process I/O progresses on setImmediate turns. */
async function driveClock(t: TestContext, settled: () => boolean, step = 500, maxMs = 60_000): Promise<boolean> {
  for (let elapsed = 0; elapsed <= maxMs; elapsed += step) {
    // Drain microtasks FIRST so a deadline fired by the previous tick is observed
    // at the exact mock time it fired (no extra step overshoot).
    await new Promise((resolve) => setImmediate(resolve));
    if (settled()) return true;
    t.mock.timers.tick(step);
  }
  await new Promise((resolve) => setImmediate(resolve));
  return settled();
}

test("AE-F1: configGet shares one 25s total budget strictly under the host 30s cap", () => {
  const total = (controlPlane as Record<string, unknown>).CONFIG_GET_TOTAL_TIMEOUT_MS;
  assert.equal(typeof total, "number", "the configGet total budget must be an explicit bounded constant");
  assert.equal(total, 25_000);
  assert.ok((total as number) < 30_000, "the total budget must stay strictly under the host 30s invoke cap");
  assert.ok(
    controlPlane.CONFIG_GET_CAPABILITY_TIMEOUT_MS + controlPlane.CONFIG_GET_READ_TIMEOUT_MS <= (total as number),
    "the two CLI legs must fit inside the same total budget",
  );
});

test("AE-F1: a hung workspace page cannot drag configGet past the shared 25s budget", async (t) => {
  const opts = await fixture(t);
  const warnings = captureWarnings(t);
  const calls: Array<{ page?: { cursor?: string } }> = [];
  const sdk = {
    workspaces: {
      list: async (options?: { page?: { limit: number; cursor?: string } }) => {
        calls.push(options ?? {});
        if (!options?.page?.cursor) {
          return { entries: [workspace("w1")], pageInfo: { hasMore: true, nextCursor: "c1", prevCursor: null } };
        }
        return new Promise<never>(() => {}); // the host never answers the second page
      },
    },
  } as unknown as PaseoApi;
  // Mock Date + setTimeout so the production absolute deadline advances with the
  // mock clock; the real CLI child still settles through genuine process events.
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const start = Date.now();
  let outcome: Awaited<ReturnType<typeof controlPlane.getEvolverConfig>> | null = null;
  const promise = controlPlane.getEvolverConfig(opts, sdk).then(
    (value) => { outcome = value; },
    () => { outcome = null; },
  );
  assert.ok(await driveClock(t, () => outcome !== null), "configGet must settle within the shared budget even when a page hangs");
  const elapsed = Date.now() - start;
  assert.ok(elapsed <= 25_000, `configGet must fit the 25s total budget (took ${elapsed}ms)`);
  assert.ok(elapsed < 30_000, "configGet must stay strictly under the host 30s invoke cap");
  assert.deepEqual(outcome!.workspaces.map((item) => item.workspaceId), ["w1"], "the already-collected page is kept on graceful degradation");
  assert.equal(calls.length, 2, "no further page is requested after the budget is exhausted");
  assert.ok(warnings.some((line) => /预算/.test(line) && /不完整/.test(line)), "the budget stop is reported as a non-fatal incomplete-list warning");
  await promise;
});

test("AE-F1: slow workspace pages stop at the shared budget and keep the collected entries", async (t) => {
  const opts = await fixture(t);
  const warnings = captureWarnings(t);
  const calls: Array<{ page?: { cursor?: string } }> = [];
  // Every page takes 9s (mock): four pages would sum to 36s > 30s host cap on the
  // pre-fix code, while each single page looks harmless in isolation.
  const pages: Record<string, Page> = {
    null: { entries: [workspace("w1")], pageInfo: { hasMore: true, nextCursor: "c1", prevCursor: null } },
    c1: { entries: [workspace("w2")], pageInfo: { hasMore: true, nextCursor: "c2", prevCursor: null } },
    c2: { entries: [workspace("w3")], pageInfo: { hasMore: true, nextCursor: "c3", prevCursor: null } },
    c3: { entries: [workspace("w4")], pageInfo: { hasMore: false, nextCursor: null, prevCursor: null } },
  };
  const sdk = {
    workspaces: {
      list: (options?: { page?: { limit: number; cursor?: string } }) => {
        calls.push(options ?? {});
        const page = pages[options?.page?.cursor ?? "null"];
        return new Promise<Page>((resolve) => { setTimeout(() => resolve(page), 9_000); });
      },
    },
  } as unknown as PaseoApi;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const start = Date.now();
  let outcome: Awaited<ReturnType<typeof controlPlane.getEvolverConfig>> | null = null;
  const promise = controlPlane.getEvolverConfig(opts, sdk).then(
    (value) => { outcome = value; },
    () => { outcome = null; },
  );
  assert.ok(await driveClock(t, () => outcome !== null), "configGet must settle");
  const elapsed = Date.now() - start;
  assert.ok(elapsed <= 25_000, `the workspace walk must stop at the 25s total budget (took ${elapsed}ms)`);
  assert.ok(elapsed < 30_000, "configGet must stay strictly under the host 30s invoke cap");
  assert.deepEqual(outcome!.workspaces.map((item) => item.workspaceId), ["w1", "w2"], "pages collected before the budget stop are kept");
  assert.equal(calls.length, 3, "the walk stops mid-page instead of requesting every slow page");
  assert.ok(warnings.some((line) => /预算/.test(line) && /不完整/.test(line)), "the budget stop is reported as a non-fatal incomplete-list warning");
  await promise;
});
