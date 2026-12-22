/**
 * AE-F3 (dispatch 137-C) red→green regressions: a CUSTOM evolverHome outside the
 * OS home directory (e.g. D:\evolver-data, or any non-home path on the home drive)
 * must never leak through install/uninstall error details.
 *
 * Audit-136-z2 §4.2 proved the residual gap after 134-B: os.homedir() and the
 * generic C:\Users\<name> / /home/<name> patterns do not cover such paths, and the
 * install (:524) / uninstall (:682) details sources did not include evolverHome,
 * so fs errors (realpath/EACCES) or installer receipts carrying the custom data
 * home leaked into error details / doctor checks / tool results (REQ-11).
 *
 * Contract pinned here:
 *  (a) install receipt error / warnings / doctor check details mask the custom home;
 *  (b) uninstall receipt error / warnings / preservedPaths mask the custom home;
 *  (c) cleanDetail with the custom home as a configured source masks it (parity).
 *
 * The custom home is a synthetic path at the home drive's root (never created on
 * disk); assertion messages stay generic so a red log never prints a real private
 * path.
 */
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { cleanDetail, installOrUpdateCore, uninstallCoreFromPlugin } from "../server/core-lifecycle.ts";

const MARKER = "evolver-137c-fixture-home";

function customHome() {
  const home = path.join(path.parse(os.homedir()).root, MARKER);
  assert.ok(home !== os.homedir() && !home.startsWith(os.homedir() + path.sep),
    "precondition: the fixture home must live outside the OS home");
  assert.ok(!/[/\\](?:Users|home)[/\\]/i.test(home),
    "precondition: the fixture home must not match the generic home patterns");
  return home;
}

async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const root = await mkdtemp(path.join(os.tmpdir(), "evolver-137c-home-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  return root;
}

function assertNoCustomHome(surface: unknown, label: string) {
  const text = String(surface ?? "");
  assert.ok(!text.includes(MARKER), label + " must not leak the custom evolverHome");
}

test("AE-F3: install error/warnings/doctor details redact a custom non-OS-home evolverHome", async (t) => {
  const root = await fixture(t);
  const home = customHome();
  const detail = "EACCES: permission denied, scandir '" + path.join(home, "core") + "'";
  const source = path.join(root, "source");
  await mkdir(path.join(source, "scripts"), { recursive: true });
  const receipt = {
    ok: false, error: detail, warnings: [detail],
    doctor: { ok: false, checks: [{ name: "pack", status: "fail", detail }] },
  };
  await writeFile(path.join(source, "scripts", "install.mjs"),
    "console.log(" + JSON.stringify(JSON.stringify(receipt)) + "); process.exitCode = 1;\n");
  const result = await installOrUpdateCore({ source }, { evolverHome: home, binDir: path.join(root, "bin") });
  assert.equal(result.ok, false);
  assertNoCustomHome(result.error, "install result.error");
  for (const warning of result.warnings) assertNoCustomHome(warning, "install warning");
  for (const check of result.doctor?.checks ?? []) assertNoCustomHome(check.detail, "install doctor check.detail");
});

test("AE-F3: uninstall error/warnings/preservedPaths redact a custom non-OS-home evolverHome", async (t) => {
  const root = await fixture(t);
  const home = customHome();
  const detail = "EACCES: permission denied, realpath '" + path.join(home, "core") + "'";
  const cli = path.join(root, "fake-cli.mjs");
  const receipt = { ok: false, error: detail, warnings: [detail], preservedPaths: [path.join(home, "core")] };
  await writeFile(cli, "console.log(" + JSON.stringify(JSON.stringify(receipt)) + ");\n");
  const result = await uninstallCoreFromPlugin({}, {
    evolverHome: home, cliPath: cli, sourceModuleDirs: [root], binDir: path.join(root, "bin"),
  });
  assert.equal(result.ok, false);
  assertNoCustomHome(result.error, "uninstall result.error");
  for (const warning of result.warnings) assertNoCustomHome(warning, "uninstall warning");
  for (const preserved of result.preservedPaths) assertNoCustomHome(preserved, "uninstall preservedPaths");
});

test("AE-F3: cleanDetail masks a custom non-OS-home evolverHome passed as a configured source", () => {
  const home = customHome();
  const out = cleanDetail("EACCES: permission denied, scandir '" + path.join(home, "core") + "'", [home]);
  assertNoCustomHome(out, "cleanDetail with the custom home source");
});
