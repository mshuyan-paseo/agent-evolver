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

// ---------------------------------------------------------------------------
// Empty-project merge: registered projects with no active workspace still show
// up in the "add project" dropdown (projects.list merged into listWorkspaces).
// ---------------------------------------------------------------------------

function wsEntry(id: string, projectId: string) {
  return { id, name: id, projectId, workspaceDirectory: path.join(os.tmpdir(), id), projectRootPath: os.tmpdir() };
}

test("empty registered projects are appended; projects with active workspaces are not duplicated", async (t) => {
  const opts = await fixture(t);
  const sdk = {
    workspaces: { list: async () => ({ entries: [wsEntry("w1", "p-active")], pageInfo: { hasMore: false, nextCursor: null, prevCursor: null } }) },
    projects: {
      list: async () => ({
        projects: [
          { projectId: "p-active", projectDisplayName: "Active", projectRootPath: path.join(os.tmpdir(), "active") },
          { projectId: "p-empty", projectDisplayName: "Empty", projectRootPath: path.join(os.tmpdir(), "empty") },
          { projectId: "p-renamed", projectDisplayName: "Renamed", projectCustomName: "Custom", projectRootPath: path.join(os.tmpdir(), "renamed") },
        ],
      }),
    },
  } as unknown as PaseoApi;
  const config = await getEvolverConfig(opts, sdk);
  assert.deepEqual(config.workspaces.map((w) => w.workspaceId), ["w1", "p-empty", "p-renamed"]);
  const empty = config.workspaces.find((w) => w.workspaceId === "p-empty")!;
  assert.equal(empty.title, "Empty");
  assert.equal(empty.cwd, path.join(os.tmpdir(), "empty"));
  const renamed = config.workspaces.find((w) => w.workspaceId === "p-renamed")!;
  assert.equal(renamed.title, "Custom", "projectCustomName wins over projectDisplayName");
});

test("a throwing projects.list keeps the collected workspaces", async (t) => {
  const opts = await fixture(t);
  const sdk = {
    workspaces: { list: async () => ({ entries: [wsEntry("w1", "p1")], pageInfo: { hasMore: false, nextCursor: null, prevCursor: null } }) },
    projects: { list: async () => { throw new Error("projects offline"); } },
  } as unknown as PaseoApi;
  const config = await getEvolverConfig(opts, sdk);
  assert.deepEqual(config.workspaces.map((w) => w.workspaceId), ["w1"]);
});

test("an older host without projects.list still lists workspaces only", async (t) => {
  const opts = await fixture(t);
  const sdk = { workspaces: { list: async () => ({ entries: [wsEntry("w1", "p1")], pageInfo: { hasMore: false, nextCursor: null, prevCursor: null } }) } } as unknown as PaseoApi;
  const config = await getEvolverConfig(opts, sdk);
  assert.deepEqual(config.workspaces.map((w) => w.workspaceId), ["w1"]);
});

test("empty projects are merged across every workspace page", async (t) => {
  const opts = await fixture(t);
  const pages: Record<string, Page> = {
    null: { entries: [wsEntry("w1", "p1")], pageInfo: { hasMore: true, nextCursor: "c1", prevCursor: null } },
    c1: { entries: [wsEntry("w2", "p2")], pageInfo: { hasMore: false, nextCursor: null, prevCursor: "c1" } },
  };
  const sdk = {
    workspaces: { list: async (options?: { page?: { cursor?: string } }) => pages[options?.page?.cursor ?? "null"] },
    projects: {
      list: async () => ({
        projects: [
          { projectId: "p1", projectDisplayName: "P1", projectRootPath: path.join(os.tmpdir(), "p1") },
          { projectId: "p2", projectDisplayName: "P2", projectRootPath: path.join(os.tmpdir(), "p2") },
          { projectId: "p3", projectDisplayName: "P3", projectRootPath: path.join(os.tmpdir(), "p3") },
        ],
      }),
    },
  } as unknown as PaseoApi;
  const config = await getEvolverConfig(opts, sdk);
  assert.deepEqual(config.workspaces.map((w) => w.workspaceId), ["w1", "w2", "p3"]);
});
