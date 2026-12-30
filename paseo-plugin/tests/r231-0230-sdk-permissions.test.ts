/**
 * R231 (agent-evolver Wave 2B) red→green regressions for the pure Paseo 0.23.0
 * plugin alignment: SDK pin / host floor / lockfile, the tenth root export
 * `DirectoryFieldValueSchema` mirrored by the sdk-mock, explicit daemon.manage
 * permissions on every custom RPC contract, and the P-1 caller-scoped
 * `context.paseo` audit (no cross-call caching, no server.paseo fallback).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import * as sdk from "@getpaseo/plugin";
import * as contracts from "../shared/contracts.ts";
import * as reports from "../shared/reports.ts";
import contribute from "../index.server.ts";
import { runAlignmentGuard, resolveSdkDir } from "../scripts/ui-structure/alignment-guard.mjs";

const pluginRoot = path.resolve(import.meta.dirname, "..");
const repoRoot = path.resolve(pluginRoot, "..");

function readJson(file: string): any {
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

/**
 * Resolve an installed package's package.json through Node module resolution anchored at the
 * plugin. `@getpaseo/plugin` does not export "./package.json", so resolve its public entry and
 * walk up to the enclosing installed package root; this also works when the release target tree
 * links paseo-plugin/node_modules instead of containing a physical copy.
 */
function resolveInstalledPackageJson(specifier: string): string {
  const entry = createRequire(path.join(pluginRoot, "package.json")).resolve(specifier);
  let dir = path.dirname(entry);
  for (;;) {
    const candidate = path.join(dir, "package.json");
    if (fs.existsSync(candidate)) {
      const doc = readJson(candidate);
      if (doc.name === specifier) return candidate;
    }
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error(`Unable to locate installed package.json for ${specifier} (entry: ${entry})`);
    dir = parent;
  }
}

const EXPECTED_RPC_NAMES = [
  "evolver.account-marks", "evolver.config-get", "evolver.config-save", "evolver.core-install",
  "evolver.core-uninstall", "evolver.credentials", "evolver.doctor", "evolver.evolve",
  "evolver.evolve-dry-run", "evolver.https-credential-write", "evolver.inspect", "evolver.logs",
  "evolver.project", "evolver.push-check", "evolver.record-mistake", "evolver.reports",
  "evolver.review-apply", "evolver.rollback", "evolver.scheduler", "evolver.status", "evolver.sync",
  "evolver.tool-library",
].sort();

function definedEvolverRpcs(): Map<string, any> {
  const found = new Map<string, any>();
  for (const value of [...Object.values(contracts), ...Object.values(reports)]) {
    const candidate = value as Record<string, any> | null;
    if (!candidate || typeof candidate !== "object") continue;
    if (typeof candidate.name !== "string" || !candidate.name.startsWith("evolver.")) continue;
    if (!("input" in candidate) || !("output" in candidate)) continue;
    found.set(candidate.name, candidate);
  }
  return found;
}

test("R231 manifest pins @getpaseo/plugin 0.23.0 and raises the Paseo floor to >=0.23.0 with consistent package versions", () => {
  const rootPkg = readJson(path.join(repoRoot, "package.json"));
  const pkg = readJson(path.join(pluginRoot, "package.json"));
  const manifest = readJson(path.join(pluginRoot, "paseo-plugin.json"));
  const lock = readJson(path.join(pluginRoot, "package-lock.json"));
  const installed = readJson(resolveInstalledPackageJson("@getpaseo/plugin"));
  const sdkPin = pkg.devDependencies["@getpaseo/plugin"];

  assert.match(rootPkg.version, /^\d+\.\d+\.\d+$/, "root package.json version must be a stable semver X.Y.Z");
  assert.equal(pkg.version, rootPkg.version, "paseo-plugin/package.json version must match root package.json");
  assert.equal(lock.version, rootPkg.version, "paseo-plugin/package-lock.json top-level version must match root package.json");
  assert.equal(lock.packages[""].version, rootPkg.version, "lockfile root package version must match root package.json");
  assert.match(sdkPin, /^0\.23\.\d+$/, "the SDK devDependency must be an exact 0.23.x pin");
  assert.equal(manifest.requirements.paseo, ">=0.23.0", "requirements.paseo must be raised to >=0.23.0");
  assert.equal(installed.version, sdkPin, "node_modules must contain the installed SDK matching the package.json pin");
  assert.equal(lock.packages[""].devDependencies["@getpaseo/plugin"], sdkPin, "lockfile root devDependency pin must match package.json");
  assert.equal(lock.packages["node_modules/@getpaseo/plugin"].version, sdkPin, "lockfile must resolve @getpaseo/plugin at the declared pin");
  assert.ok(lock.packages["node_modules/@getpaseo/plugin"].resolved.endsWith(`@getpaseo/plugin/-/plugin-${sdkPin}.tgz`), `lockfile must resolve the @getpaseo/plugin@${sdkPin} tarball`);
  for (const name of ["client", "protocol", "relay"]) {
    assert.equal(lock.packages[`node_modules/@getpaseo/${name}`].version, sdkPin, `the SDK ${sdkPin} peer @getpaseo/${name} must be locked at the declared pin`);
  }
});

test("R231 installed SDK root surface gains DirectoryFieldValueSchema as its tenth value export and sdk-mock aligns 10 of 10", () => {
  const pkg = readJson(path.join(pluginRoot, "package.json"));
  const sdkPin = pkg.devDependencies["@getpaseo/plugin"];
  assert.match(sdkPin, /^0\.23\.\d+$/, "the SDK devDependency must be an exact 0.23.x pin");
  const guard = runAlignmentGuard({ sdkDir: resolveSdkDir(import.meta.url) });
  assert.equal(guard.sdkVersion, sdkPin, "alignment guard must inspect the installed SDK matching the package.json pin");
  assert.deepEqual(guard.problems, [], "standard doubles must match every installed SDK export: " + JSON.stringify(guard.problems));
  assert.equal(guard.ok, true);
  const root = guard.counts.find((entry) => entry.entry === "@getpaseo/plugin");
  assert.deepEqual(root, { entry: "@getpaseo/plugin", sdk: 10, mock: 10 }, "the root entry must expose exactly 10 runtime values on both SDK and sdk-mock");
  const runtime = Object.keys(sdk).sort();
  assert.deepEqual(runtime, [
    "DirectoryFieldValueSchema", "PLUGIN_SVG_ICON_MAX_BYTES", "PluginAttachmentItemSchema",
    "PluginAttachmentSearchPayloadSchema", "defineAttachmentSource", "defineRpc", "defineSettings",
    "defineSubscription", "findSvgIconProblem", "settingsRpc",
  ].sort(), "the installed runtime root entry must carry the tenth export DirectoryFieldValueSchema");
  const schema = (sdk as unknown as Record<string, unknown>).DirectoryFieldValueSchema as { safeParse?: unknown } | undefined;
  assert.equal(typeof schema?.safeParse, "function", "DirectoryFieldValueSchema must be a live zod schema at runtime");
});

test("R231 sdk-mock DirectoryFieldValueSchema reproduces protocol provider-config lines 46-49 verbatim and parses identically", async () => {
  const mockModule = await import("../scripts/ui-structure/sdk-mock.ts") as Record<string, unknown>;
  const protocolModule = await import("@getpaseo/protocol/provider-config") as Record<string, unknown>;
  const mockSchema = mockModule.DirectoryFieldValueSchema as { safeParse(value: unknown): { success: boolean; data?: unknown }; parse(value: unknown): unknown } | undefined;
  const protocolSchema = protocolModule.DirectoryFieldValueSchema as { safeParse(value: unknown): { success: boolean; data?: unknown } } | undefined;
  assert.equal(typeof mockSchema?.safeParse, "function", "sdk-mock must export the DirectoryFieldValueSchema schema");
  assert.equal(typeof protocolSchema?.safeParse, "function", "@getpaseo/protocol 0.23.0 must export DirectoryFieldValueSchema");

  const cases: unknown[] = [
    { mode: "managed" },
    { mode: "custom", path: "/srv/evolver" },
    { mode: "custom", path: "  E:\\work\\evolver  " },
    { mode: "custom", path: "   " },
    { mode: "custom", path: "" },
    { mode: "custom" },
    { mode: "symlink", path: "/srv/evolver" },
    {},
    { mode: "managed", path: "/ignored-by-managed" },
    { mode: "custom", path: " /srv/evolver ", extra: true },
  ];
  for (const input of cases) {
    const actual = mockSchema!.safeParse(input);
    const expected = protocolSchema!.safeParse(input);
    assert.equal(actual.success, expected.success, "success must match provider-config for " + JSON.stringify(input));
    if (actual.success && expected.success) {
      assert.deepEqual(actual.data, expected.data, "parsed/transformed value must match provider-config for " + JSON.stringify(input));
    }
  }
  assert.deepEqual(mockSchema!.parse({ mode: "managed" }), { mode: "managed" });
  assert.deepEqual(mockSchema!.parse({ mode: "custom", path: "  /srv/evolver  " }), { mode: "custom", path: "/srv/evolver" });
  assert.equal(mockSchema!.safeParse({ mode: "custom", path: "   " }).success, false, "custom paths are trimmed and must not be blank");

  const mockSource = fs.readFileSync(path.join(pluginRoot, "scripts", "ui-structure", "sdk-mock.ts"), "utf8");
  const verbatim = [
    'export const DirectoryFieldValueSchema = z.discriminatedUnion("mode", [',
    '    z.object({ mode: z.literal("managed") }),',
    '    z.object({ mode: z.literal("custom"), path: z.string().trim().min(1) }),',
    ']);',
  ].join("\n");
  assert.ok(mockSource.includes(verbatim), "sdk-mock must copy provider-config.js:46-49 verbatim");
});

test("R231 every custom evolver RPC contract explicitly declares permissions daemon.manage", () => {
  const found = definedEvolverRpcs();
  assert.deepEqual([...found.keys()].sort(), EXPECTED_RPC_NAMES, "all 22 custom evolver RPC contracts must be discovered");
  const missing = [...found].filter(([, contract]) => !Object.prototype.hasOwnProperty.call(contract, "permissions")).map(([name]) => name);
  assert.deepEqual(missing, [], "each RPC must explicitly declare permissions instead of relying on an implicit default");
  const wrong = [...found].filter(([, contract]) => JSON.stringify(contract.permissions) !== JSON.stringify(["daemon.manage"]))
    .map(([name, contract]) => name + "=" + JSON.stringify(contract.permissions));
  assert.deepEqual(wrong, [], "each evolver management RPC must require exactly daemon.manage without widening or narrowing");
});

test("R231 contribute registers every explicit-permission contract and declares no unguarded subscription", () => {
  const registered: Array<{ name: string; contract: any }> = [];
  const cleanup = contribute({
    registerSettings: () => ({}),
    addHook: () => () => {},
    handle: (contract: any) => { registered.push({ name: contract.name, contract }); },
  } as unknown as Parameters<typeof contribute>[0]);
  try {
    assert.deepEqual(registered.map((entry) => entry.name).sort(), EXPECTED_RPC_NAMES, "every registered handler must come from the 22 explicit contracts");
    const bad = registered.filter(({ contract }) => JSON.stringify(contract.permissions) !== JSON.stringify(["daemon.manage"]))
      .map(({ name, contract }) => name + "=" + JSON.stringify(contract.permissions));
    assert.deepEqual(bad, [], "every registered evolver RPC must carry explicit daemon.manage permissions");
    assert.deepEqual(registered.filter(({ contract }) => "event" in contract).map(({ name }) => name), [],
      "this plugin registers no subscription contracts; none may silently rely on the implicit default");
  } finally {
    cleanup();
  }
});

test("R231 P-1 evolver.config-get reads paseo from each call's handler context and never caches it or uses server.paseo", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r231-p1-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cli = path.join(root, "cli.mjs");
  fs.writeFileSync(cli, [
    'const args = process.argv.slice(2);',
    'const out = (value) => console.log(JSON.stringify(value));',
    'if (args[0] === "config" && args[1] === "--capabilities") out({ ok: true, capabilities: {} });',
    'else if (args[0] === "config") out({ schedule: { timezone: "UTC", syncCron: "0 * * * *", dailyEvolveCron: "0 3 * * *", weeklyEvolveCron: "0 4 * * 0" } });',
    'else process.exit(2);',
  ].join("\n"), "utf8");
  const registrations: Array<{ contract: any; handler: (...args: any[]) => Promise<any> }> = [];
  const serviceCalls: string[] = [];
  const servicePaseo = {
    workspaces: {
      list: async () => {
        serviceCalls.push("service");
        return { entries: [{ workspaceId: "ws-service", title: "Service", workspaceDirectory: root }] };
      },
    },
  };
  const cleanup = contribute({
    paseo: servicePaseo,
    registerSettings: () => ({
      read: async () => ({
        status: "ready",
        values: { cliPath: cli, evolverHome: root, injectTools: true, fallbackScheduler: false, reportNotify: "important" },
      }),
      subscribe: () => () => {},
    }),
    addHook: () => () => {},
    handle: (contract: any, handler: (...args: any[]) => Promise<any>) => { registrations.push({ contract, handler }); },
  } as unknown as Parameters<typeof contribute>[0]);
  t.after(cleanup);

  const handler = registrations.find((entry) => entry.contract.name === "evolver.config-get")?.handler;
  assert.equal(typeof handler, "function", "evolver.config-get must be registered");
  const calls: string[] = [];
  const caller = (label: string) => ({
    paseo: {
      workspaces: {
        list: async () => {
          calls.push(label);
          return { entries: [{ workspaceId: `ws-${label}`, title: `Title ${label}`, workspaceDirectory: root }] };
        },
      },
    },
    account: { id: `account-${label}`, service: false, label: `Account ${label}`, permissions: ["daemon.manage"], metadata: {} },
    origin: { transport: "local_ipc" },
  });
  const alpha = caller("alpha");
  const beta = caller("beta");

  const first: any = await handler!({}, alpha);
  assert.equal(first.ok, true, JSON.stringify(first.error));
  assert.deepEqual(first.workspaces.map((workspace: any) => workspace.workspaceId), ["ws-alpha"]);
  const second: any = await handler!({}, beta);
  assert.equal(second.ok, true, JSON.stringify(second.error));
  assert.deepEqual(second.workspaces.map((workspace: any) => workspace.workspaceId), ["ws-beta"],
    "the second caller must see its own context.paseo, not a cached first context or server.paseo");
  const third: any = await handler!({}, alpha);
  assert.equal(third.ok, true, JSON.stringify(third.error));
  assert.deepEqual(third.workspaces.map((workspace: any) => workspace.workspaceId), ["ws-alpha"]);
  assert.deepEqual(calls, ["alpha", "beta", "alpha"], "each invocation must query the paseo API from its own handler context");
  assert.deepEqual(serviceCalls, [], "the daemon service-account server.paseo must never be used for caller-scoped reads");
});
