import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { getEvolverConfig } from "../server/control-plane.ts";
import type { PaseoApi } from "../server/types.ts";

interface Page {
  entries: unknown[];
  pageInfo?: { hasMore: boolean; nextCursor: string | null; prevCursor: string | null };
}

type Call = { page?: { limit: number; cursor?: string } };

function workspace(id: string, title = id) {
  return { id, name: title, workspaceDirectory: path.join(os.tmpdir(), id), projectRootPath: os.tmpdir() };
}

/**
 * Serves scripted pages by the requested cursor, never by call index (mirrors cross-host's
 * `pagedWorkspaces`), so a cursor cycle really replays the same pages instead of silently
 * advancing through a scripted array.
 */
function sdkWith(pageFor: (cursor: string | null) => Page, calls: Call[]): PaseoApi {
  return {
    workspaces: {
      list: async (options?: { page?: { limit: number; cursor?: string } }) => {
        calls.push(options ?? {});
        return pageFor(options?.page?.cursor ?? null);
      },
    },
  } as unknown as PaseoApi;
}

/** Records the plugin's non-fatal pagination warnings instead of letting them hit stderr. */
function captureWarnings(t: TestContext): string[] {
  const warnings: string[] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => { warnings.push(args.map(String).join(" ")); });
  return warnings;
}

async function fixture(t: TestContext) {
  const home = await mkdtemp(path.join(os.tmpdir(), "ae-pages-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const cliPath = path.join(home, "cli.mjs");
  // A missing/invalid core leaves the workspace list intact, so the fixture only
  // needs a real entry point that fails fast without touching the network.
  await writeFile(cliPath, "process.exit(0);\n");
  return { evolverHome: home, cliPath };
}

test("walks every workspace page by cursor and drops duplicates", async (t) => {
  const opts = await fixture(t);
  const calls: Call[] = [];
  const warnings = captureWarnings(t);
  const pages: Record<string, Page> = {
    null: { entries: [workspace("w1"), workspace("w2")], pageInfo: { hasMore: true, nextCursor: "c1", prevCursor: null } },
    c1: { entries: [workspace("w2"), workspace("w3")], pageInfo: { hasMore: true, nextCursor: "c2", prevCursor: "c1" } },
    c2: { entries: [workspace("w4")], pageInfo: { hasMore: false, nextCursor: null, prevCursor: "c2" } },
  };
  const config = await getEvolverConfig(opts, sdkWith((cursor) => pages[cursor ?? "null"], calls));
  assert.equal(config.ok, false, "the empty CLI fixture has no usable config");
  assert.deepEqual(config.workspaces.map((item) => item.workspaceId), ["w1", "w2", "w3", "w4"]);
  assert.deepEqual(calls.map((call) => call.page), [
    { limit: 200 },
    { limit: 200, cursor: "c1" },
    { limit: 200, cursor: "c2" },
  ]);
  assert.deepEqual(warnings, [], "normal pagination must not warn");
});

test("accepts a single unpaged response from an older host", async (t) => {
  const opts = await fixture(t);
  const calls: Call[] = [];
  const config = await getEvolverConfig(opts, sdkWith(() => ({ entries: [workspace("legacy")] }), calls));
  assert.deepEqual(config.workspaces.map((item) => item.workspaceId), ["legacy"]);
  assert.equal(calls.length, 1);
});

test("stops when a host repeats the same cursor instead of looping forever", async (t) => {
  const opts = await fixture(t);
  const calls: Call[] = [];
  const warnings = captureWarnings(t);
  const pages: Record<string, Page> = {
    null: { entries: [workspace("w1")], pageInfo: { hasMore: true, nextCursor: "stuck", prevCursor: null } },
    stuck: { entries: [workspace("w2")], pageInfo: { hasMore: true, nextCursor: "stuck", prevCursor: "stuck" } },
  };
  const config = await getEvolverConfig(opts, sdkWith((cursor) => pages[cursor ?? "null"], calls));
  assert.deepEqual(config.workspaces.map((item) => item.workspaceId), ["w1", "w2"]);
  assert.equal(calls.length, 2);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /重复的分页游标/);
  assert.match(warnings[0], /列表可能不完整/);
});

test("stops a multi-cursor cycle at the first repeated cursor", async (t) => {
  const opts = await fixture(t);
  const calls: Call[] = [];
  const warnings = captureWarnings(t);
  // c1 -> c2 -> c1: every nextCursor differs from the cursor just requested, so an
  // immediate-repeat check alone would keep paging up to the 50-page cap.
  const pages: Record<string, Page> = {
    null: { entries: [workspace("w1")], pageInfo: { hasMore: true, nextCursor: "c1", prevCursor: null } },
    c1: { entries: [workspace("w2")], pageInfo: { hasMore: true, nextCursor: "c2", prevCursor: "c1" } },
    c2: { entries: [workspace("w3")], pageInfo: { hasMore: true, nextCursor: "c1", prevCursor: "c2" } },
  };
  const config = await getEvolverConfig(opts, sdkWith((cursor) => pages[cursor ?? "null"], calls));
  assert.deepEqual(config.workspaces.map((item) => item.workspaceId), ["w1", "w2", "w3"]);
  assert.deepEqual(calls.map((call) => call.page), [
    { limit: 200 },
    { limit: 200, cursor: "c1" },
    { limit: 200, cursor: "c2" },
  ]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /第 3 页后返回了重复的分页游标/);
  assert.match(warnings[0], /列表可能不完整/);
});

test("caps the page walk when the host never reports the last page", async (t) => {
  const opts = await fixture(t);
  const calls: Call[] = [];
  const warnings = captureWarnings(t);
  const config = await getEvolverConfig(opts, sdkWith((cursor) => {
    const index = cursor === null ? 0 : Number(cursor.slice(1)) + 1;
    return {
      entries: [workspace(`w${index}`)],
      pageInfo: { hasMore: true, nextCursor: `c${index}`, prevCursor: null },
    };
  }, calls));
  assert.equal(calls.length, 50);
  assert.equal(config.workspaces.length, 50);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /超过 50 页/);
  assert.match(warnings[0], /列表可能不完整/);
});

test("a throwing workspace API degrades to an empty list", async (t) => {
  const opts = await fixture(t);
  const sdk = { workspaces: { list: async () => { throw new Error("fixture"); } } } as unknown as PaseoApi;
  assert.deepEqual((await getEvolverConfig(opts, sdk)).workspaces, []);
});
