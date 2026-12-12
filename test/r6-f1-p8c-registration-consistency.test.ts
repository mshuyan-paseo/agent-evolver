/**
 * fix-r6-20261211 P8c — drift guard between the two self-contained copies of the
 * install-registration judgment (the windows-batch pattern):
 *   - core:   src/utils/install-registration.mjs (via dist)
 *   - plugin: paseo-plugin/server/install-registration.ts (node builtins only)
 * The plugin must stay self-contained (host compiler boundary), so this guard
 * lives in the ROOT suite and loads the plugin module through a file URL.
 * Any drift in the registration validation or core-membership decision fails.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { managedInstallRegistration, belongsToRegisteredCore } from "../dist/utils/install-registration.mjs";

const pluginModule = await import(pathToFileURL(
  path.resolve(import.meta.dirname, "../paseo-plugin/server/install-registration.ts")).href);
const pluginRegistration = pluginModule.managedInstallRegistration as (home: string) => unknown;
const pluginBelongs = pluginModule.belongsToRegisteredCore as (core: string, file: string) => boolean;
assert.equal(typeof pluginRegistration, "function");
assert.equal(typeof pluginBelongs, "function");

function fixture(t: TestContext) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-p8c-consistency-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  return base;
}

/** home/core/dist/cli.js plus an install-meta.json with the given content. */
function withCore(base: string, name: string, meta: unknown): string {
  const home = path.join(base, name);
  const core = path.join(home, "core");
  fs.mkdirSync(path.join(core, "dist"), { recursive: true });
  fs.writeFileSync(path.join(core, "dist", "cli.js"), "// cli\n");
  fs.writeFileSync(path.join(core, "install-meta.json"), JSON.stringify(meta));
  return home;
}

function validMeta(core: string) {
  return {
    schemaVersion: 1,
    coreDir: core,
    cliEntryPath: path.join(core, "dist", "cli.js"),
    managedShims: ["shim-a"],
    installId: "id-1",
  };
}

test("registration judgment agrees across the fixture matrix", (t) => {
  const base = fixture(t);
  const cases: Array<{ name: string; home: string }> = [];

  cases.push({ name: "missing home", home: path.join(base, "missing-home") });

  const noCore = path.join(base, "no-core");
  fs.mkdirSync(noCore, { recursive: true });
  cases.push({ name: "home without core", home: noCore });

  const noMeta = path.join(base, "no-meta");
  fs.mkdirSync(path.join(noMeta, "core", "dist"), { recursive: true });
  fs.writeFileSync(path.join(noMeta, "core", "dist", "cli.js"), "// cli\n");
  cases.push({ name: "core without meta", home: noMeta });

  const coreOf = (name: string) => path.join(base, name, "core");
  cases.push({ name: "wrong schemaVersion", home: withCore(base, "v-schema", { ...validMeta(coreOf("v-schema")), schemaVersion: 2 }) });
  cases.push({ name: "missing coreDir", home: withCore(base, "v-nocore", { schemaVersion: 1, cliEntryPath: path.join(coreOf("v-nocore"), "dist", "cli.js") }) });
  cases.push({ name: "missing cliEntryPath", home: withCore(base, "v-nocli", { schemaVersion: 1, coreDir: coreOf("v-nocli") }) });
  cases.push({ name: "mismatched coreDir", home: withCore(base, "v-mismatch", { ...validMeta(coreOf("v-mismatch")), coreDir: path.join(base, "elsewhere") }) });
  cases.push({ name: "mismatched cliEntryPath", home: withCore(base, "v-mismatch2", { ...validMeta(coreOf("v-mismatch2")), cliEntryPath: path.join(coreOf("v-mismatch2"), "other.js") }) });
  cases.push({ name: "meta not an object", home: withCore(base, "v-array", [1, 2, 3]) });
  cases.push({ name: "valid registration", home: withCore(base, "v-valid", validMeta(coreOf("v-valid"))) });

  for (const { name, home } of cases) {
    assert.deepEqual(managedInstallRegistration(home), pluginRegistration(home), name);
  }
  // The valid case must actually register (guards against both sides returning null).
  const valid = managedInstallRegistration(path.join(base, "v-valid")) as { core: string; cli: string } | null;
  assert.ok(valid, "valid registration must be recognized");
  assert.equal(valid!.core, coreOf("v-valid"));
  assert.equal(valid!.cli, path.join(coreOf("v-valid"), "dist", "cli.js"));
});

test("core-membership decision agrees for inside/outside/sibling paths", (t) => {
  const base = fixture(t);
  const core = path.join(base, "core");
  fs.mkdirSync(path.join(core, "dist"), { recursive: true });
  const inside = path.join(core, "dist", "cli.js");
  fs.writeFileSync(inside, "// cli\n");
  const outside = path.join(base, "dev", "dist", "cli.js");
  fs.mkdirSync(path.dirname(outside), { recursive: true });
  fs.writeFileSync(outside, "// dev\n");
  const sibling = path.join(base, "core-evil", "dist", "cli.js");
  fs.mkdirSync(path.dirname(sibling), { recursive: true });
  fs.writeFileSync(sibling, "// evil\n");
  for (const file of [inside, core, outside, sibling, path.join(core, "dist", "nested", "deep.js")]) {
    assert.equal(belongsToRegisteredCore(core, file), pluginBelongs(core, file), file);
  }
  assert.equal(belongsToRegisteredCore(core, inside), true);
  assert.equal(belongsToRegisteredCore(core, outside), false);
  assert.equal(belongsToRegisteredCore(core, sibling), false);
});
