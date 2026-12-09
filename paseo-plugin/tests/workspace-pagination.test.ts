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

function workspace(id: string, title = id) {
  return { id, name: title, workspaceDirectory: path.join(os.tmpdir(), id), projectRootPath: os.tmpdir() };
}

function sdkWith(pages: Page[], calls: Array<{ page?: { limit: number; cursor?: string } }>): PaseoApi {
  return {
    workspaces: {
      list: async (options?: { page?: { limit: number; cursor?: string } }) => {
        calls.push(options ?? {});
        return pages[Math.min(calls.length - 1, pages.length - 1)];
      },
    },
  } as unknown as PaseoApi;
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
  const calls: Array<{ page?: { limit: number; cursor?: string } }> = [];
  const pages: Page[] = [
    { entries: [workspace("w1"), workspace("w2")], pageInfo: { hasMore: true, nextCursor: "c1", prevCursor: null } },
    { entries: [workspace("w2"), workspace("w3")], pageInfo: { hasMore: true, nextCursor: "c2", prevCursor: "c1" } },
    { entries: [workspace("w4")], pageInfo: { hasMore: false, nextCursor: null, prevCursor: "c2" } },
  ];
  const config = await getEvolverConfig(opts, sdkWith(pages, calls));
  assert.equal(config.ok, false, "the empty CLI fixture has no usable config");
  assert.deepEqual(config.workspaces.map((item) => item.workspaceId), ["w1", "w2", "w3", "w4"]);
  assert.deepEqual(calls.map((call) => call.page), [
    { limit: 200 },
    { limit: 200, cursor: "c1" },
    { limit: 200, cursor: "c2" },
  ]);
});

test("accepts a single unpaged response from an older host", async (t) => {
  const opts = await fixture(t);
  const calls: Array<{ page?: { limit: number; cursor?: string } }> = [];
  const config = await getEvolverConfig(opts, sdkWith([{ entries: [workspace("legacy")] }], calls));
  assert.deepEqual(config.workspaces.map((item) => item.workspaceId), ["legacy"]);
  assert.equal(calls.length, 1);
});

test("stops when a host repeats the same cursor instead of looping forever", async (t) => {
  const opts = await fixture(t);
  const calls: Array<{ page?: { limit: number; cursor?: string } }> = [];
  const pages: Page[] = [
    { entries: [workspace("w1")], pageInfo: { hasMore: true, nextCursor: "stuck", prevCursor: null } },
    { entries: [workspace("w2")], pageInfo: { hasMore: true, nextCursor: "stuck", prevCursor: "stuck" } },
  ];
  const config = await getEvolverConfig(opts, sdkWith(pages, calls));
  assert.deepEqual(config.workspaces.map((item) => item.workspaceId), ["w1", "w2"]);
  assert.equal(calls.length, 2);
});

test("caps the page walk when the host never reports the last page", async (t) => {
  const opts = await fixture(t);
  const calls: Array<{ page?: { limit: number; cursor?: string } }> = [];
  const pages: Page[] = Array.from({ length: 60 }, (_, index) => ({
    entries: [workspace(`w${index}`)],
    pageInfo: { hasMore: true, nextCursor: `c${index}`, prevCursor: null },
  }));
  const config = await getEvolverConfig(opts, sdkWith(pages, calls));
  assert.equal(calls.length, 50);
  assert.equal(config.workspaces.length, 50);
});

test("a throwing workspace API degrades to an empty list", async (t) => {
  const opts = await fixture(t);
  const sdk = { workspaces: { list: async () => { throw new Error("fixture"); } } } as unknown as PaseoApi;
  assert.deepEqual((await getEvolverConfig(opts, sdk)).workspaces, []);
});