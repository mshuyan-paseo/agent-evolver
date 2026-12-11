import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { createDefaultConfig } from "../dist/config.js";
import { resolvePaths, type EvolverPaths } from "../dist/paths.js";
import { checkSchedulerHealth, installScheduler, uninstallScheduler } from "../dist/sync/scheduler.js";

// R4 F6 item 2: Windows scheduled tasks must launch the CLI without any
// console window while keeping the exit code, environment, working directory
// and InteractiveToken logon type intact. The task action becomes
// `wscript.exe //B //E:JScript "<generated wrapper>"`; the wrapper runs the
// original node command line with WshShell.Run(cmd, 0, true) and quits with
// the child's exit code. No .vbs (VBScript deprecation), no logon-type change.
// Expected paths are computed here independently of the product helpers.

const KINDS = ["sync", "daily", "weekly"] as const;
const NAMES = ["\\AgentEvolver\\Sync", "\\AgentEvolver\\EvolveDaily", "\\AgentEvolver\\EvolveWeekly"];
const LABELS = ["Sync", "EvolveDaily", "EvolveWeekly"];
const ARGS = ["sync --quiet", "evolve --mode daily", "evolve --mode weekly"];

const wscriptPath = () => path.win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "wscript.exe");
const wrapperPath = (paths: EvolverPaths, kind: typeof KINDS[number]) => path.join(paths.evolverHome, "scheduler", kind + ".js");

function fixture(t: TestContext, evolverHome?: string) {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r4f6-hidden-"));
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));
  const paths = resolvePaths(evolverHome ? { homeDir, evolverHome } : { homeDir });
  const config = createDefaultConfig(paths, { detectRunner: false });
  const cliEntryPath = path.join(homeDir, "current core", "cli.js");
  return { homeDir, paths, config, cliEntryPath };
}

function taskXml(command: string, args: string, enabled = true, start = "00:00") {
  return '<Task><Principals><Principal><UserId>fixture-user</UserId><LogonType>InteractiveToken</LogonType></Principal></Principals>' +
    "<Triggers><CalendarTrigger><StartBoundary>2026-12-04T" + start + ":00</StartBoundary></CalendarTrigger></Triggers>" +
    "<Settings><Enabled>" + enabled + "</Enabled></Settings><Actions><Exec><Command>" + command +
    "</Command><Arguments>" + args + "</Arguments></Exec></Actions></Task>";
}

function schtasksFixture() {
  const tasks = new Map<string, string>();
  const calls: string[][] = [];
  const exec = (args: string[]): string => {
    calls.push([...args]);
    const name = args[args.indexOf("/TN") + 1]!;
    if (args[0] === "/Query") {
      if (!args.includes("/TN")) return "scheduler available";
      if (!tasks.has(name)) throw new Error("missing task");
      return tasks.get(name)!;
    }
    if (args[0] === "/Delete") {
      if (!tasks.delete(name)) throw new Error("missing task");
      return "";
    }
    assert.equal(args[0], "/Create");
    if (args.includes("/XML")) {
      const raw = fs.readFileSync(args[args.indexOf("/XML") + 1]!, "utf16le");
      tasks.set(name, raw.slice(raw.indexOf("<Task")));
    } else {
      const tr = args[args.indexOf("/TR") + 1]!;
      const parsed = /^"([^"]+)"\s+([\s\S]*)$/.exec(tr);
      assert.ok(parsed, "quoted /TR expected: " + tr);
      tasks.set(name, taskXml(parsed[1]!, parsed[2]!));
    }
    return "";
  };
  return { tasks, calls, exec };
}

function wrapperText(file: string): string {
  const raw = fs.readFileSync(file);
  assert.equal(raw[0], 0xff, "wrapper must be UTF-16LE with BOM (WSH Unicode contract)");
  assert.equal(raw[1], 0xfe);
  return raw.toString("utf16le").replace(/^\uFEFF/, "");
}

function wrapperCommand(file: string): string {
  const text = wrapperText(file);
  const match = /^var command = "((?:[^"\\]|\\.)*)";\r?$/m.exec(text);
  assert.ok(match, "wrapper must embed one command line");
  return match[1]!.replace(/\\(u[0-9a-fA-F]{4}|["\\])/g, (_m, g: string) =>
    g[0] === "u" ? String.fromCharCode(Number.parseInt(g.slice(1), 16)) : g);
}

function expectedTr(paths: EvolverPaths, kind: typeof KINDS[number]): string {
  return '"' + wscriptPath() + '" //B //E:JScript "' + wrapperPath(paths, kind) + '"';
}

test("install registers wscript+JScript wrapper actions, never .vbs, and keeps the CLI command line intact", (t) => {
  const { paths, config, cliEntryPath } = fixture(t);
  const { tasks, calls, exec } = schtasksFixture();
  const result = installScheduler(config, paths, { platform: "win32", cliEntryPath, schtasksExec: exec });
  assert.equal(result.backend, "windows-task");
  assert.deepEqual(result.tasks, NAMES);
  assert.deepEqual(result.warnings, []);
  const creates = calls.filter((args) => args[0] === "/Create");
  assert.equal(creates.length, 3);
  for (const [i, kind] of KINDS.entries()) {
    const call = creates.find((args) => args[2] === NAMES[i])!;
    assert.ok(!call.includes("/RU"), "logon type must not be changed");
    assert.ok(!call.some((arg) => /\.vbs/i.test(arg)), "VBScript is deprecated and forbidden");
    const tr = call[call.indexOf("/TR") + 1]!;
    assert.equal(tr, expectedTr(paths, kind));
    assert.ok(tr.length < 261, "/TR must stay under the schtasks command-line limit");
    const file = wrapperPath(paths, kind);
    assert.ok(result.filesWritten.includes(file));
    const text = wrapperText(file);
    assert.ok(text.includes("WScript.Shell"));
    assert.ok(text.includes("shell.Run(command, 0, true)"), "hidden window style + wait for exit code");
    assert.ok(text.includes("WScript.Quit(code)"), "exit code must reach Task Scheduler");
    assert.equal(wrapperCommand(file),
      '"' + process.execPath + '" "' + cliEntryPath + '" ' + ARGS[i] + " --trigger scheduler");
    assert.ok(tasks.get(NAMES[i]!)!.includes(wscriptPath()));
  }
  assert.equal(checkSchedulerHealth(config, { platform: "win32", paths, cliEntryPath, schtasksExec: exec }).ok, true);
});

test("custom homes with spaces, CJK and & round-trip through the wrapper and keep --evolver-home", (t) => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r4f6-cjk-"));
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));
  const evolverHome = path.join(homeDir, "Custom & State 中文");
  const paths = resolvePaths({ homeDir, evolverHome });
  const config = createDefaultConfig(paths, { detectRunner: false });
  const cliEntryPath = path.join(homeDir, "core 目录", "cli.js");
  const { calls, exec } = schtasksFixture();
  const result = installScheduler(config, paths, { platform: "win32", cliEntryPath, schtasksExec: exec });
  assert.equal(result.backend, "windows-task");
  for (const [i, kind] of KINDS.entries()) {
    const call = calls.find((args) => args[0] === "/Create" && args[2]!.endsWith("\\" + LABELS[i]))!;
    assert.equal(call[call.indexOf("/TR") + 1], expectedTr(paths, kind));
    assert.equal(wrapperCommand(wrapperPath(paths, kind)),
      '"' + process.execPath + '" "' + cliEntryPath + '" ' + ARGS[i] + ' --trigger scheduler --evolver-home "' + evolverHome + '"');
  }
  assert.equal(checkSchedulerHealth(config, { platform: "win32", paths, cliEntryPath, schtasksExec: exec }).ok, true);
});

test("refresh migrates a direct-node task to the wrapper, preserving trailing args, Enabled state and trigger", (t) => {
  const { paths, config, cliEntryPath } = fixture(t);
  const { tasks, calls, exec } = schtasksFixture();
  const oldNode = "C:\\old node\\node.exe";
  const originalSync = taskXml('"' + oldNode + '"', '"C:\\old core\\cli.js" sync --quiet  --trigger scheduler', true, "00:00");
  const originalDaily = taskXml('"' + oldNode + '"', '"' + cliEntryPath + '" evolve --mode daily --trigger scheduler', false, "04:17");
  tasks.set(NAMES[0]!, originalSync);
  tasks.set(NAMES[1]!, originalDaily);
  const opts = { platform: "win32" as const, cliEntryPath, refreshExisting: true, schtasksExec: exec };
  const result = installScheduler(config, paths, opts);
  assert.deepEqual(result.tasks, [NAMES[0], NAMES[1]]);
  assert.deepEqual(result.warnings, []);
  for (const [i, kind] of [[0, "sync"], [1, "daily"]] as const) {
    const updated = tasks.get(NAMES[i]!)!;
    assert.ok(updated.includes(wscriptPath()), "Command must become wscript");
    assert.ok(!updated.includes(oldNode), "old node path must be gone from the action");
    assert.ok(updated.includes(wrapperPath(paths, kind)), "Arguments must invoke the wrapper");
    assert.ok(updated.includes("<LogonType>InteractiveToken</LogonType>"), "logon type preserved");
  }
  assert.equal(wrapperCommand(wrapperPath(paths, "sync")),
    '"' + process.execPath + '" "' + cliEntryPath + '" sync --quiet  --trigger scheduler');
  assert.equal(wrapperCommand(wrapperPath(paths, "daily")),
    '"' + process.execPath + '" "' + cliEntryPath + '" evolve --mode daily --trigger scheduler');
  assert.match(tasks.get(NAMES[1]!)!, /T04:17:00<\/StartBoundary>/);
  assert.match(tasks.get(NAMES[1]!)!, /<Enabled>false<\/Enabled>/);
  assert.ok(!tasks.has(NAMES[2]!), "refresh must not create missing tasks");
  // Idempotent: a second refresh with unchanged paths rewrites nothing.
  const before = calls.length;
  const syncBytes = fs.readFileSync(wrapperPath(paths, "sync"));
  const again = installScheduler(config, paths, opts);
  assert.deepEqual(again.warnings, []);
  assert.ok(calls.slice(before).every((args) => args[0] === "/Query"), "no /Create when nothing changed");
  assert.ok(fs.readFileSync(wrapperPath(paths, "sync")).equals(syncBytes));
  // A later core upgrade changes the CLI path: wrapper regenerates, trailing args stay.
  const nextCli = path.join(paths.homeDir, "next core", "cli.js");
  const upgraded = installScheduler(config, paths, { ...opts, cliEntryPath: nextCli });
  assert.deepEqual(upgraded.warnings, []);
  assert.equal(wrapperCommand(wrapperPath(paths, "sync")),
    '"' + process.execPath + '" "' + nextCli + '" sync --quiet  --trigger scheduler');
});

test("refresh rebuilds a lost wrapper with the canonical invocation and stays healthy", (t) => {
  const { paths, config, cliEntryPath } = fixture(t);
  const { tasks, exec } = schtasksFixture();
  installScheduler(config, paths, { platform: "win32", cliEntryPath, schtasksExec: exec });
  fs.rmSync(wrapperPath(paths, "daily"));
  const broken = checkSchedulerHealth(config, { platform: "win32", paths, cliEntryPath, schtasksExec: exec });
  assert.equal(broken.ok, false);
  assert.match(broken.details.join("\n"), /unhealthy[\s\S]*refresh-existing --backend windows-task/);
  const result = installScheduler(config, paths, { platform: "win32", cliEntryPath, refreshExisting: true, schtasksExec: exec });
  assert.deepEqual(result.warnings, []);
  assert.equal(wrapperCommand(wrapperPath(paths, "daily")),
    '"' + process.execPath + '" "' + cliEntryPath + '" evolve --mode daily --trigger scheduler');
  assert.equal(checkSchedulerHealth(config, { platform: "win32", paths, cliEntryPath, schtasksExec: exec }).ok, true);
  assert.ok(tasks.has(NAMES[1]!));
});

test("health inspection recognizes wrapper and legacy direct forms without false unhealthy reports", (t) => {
  const { paths, config, cliEntryPath } = fixture(t);
  const { tasks, exec } = schtasksFixture();
  const opts = { platform: "win32" as const, paths, cliEntryPath, schtasksExec: exec };
  installScheduler(config, paths, { platform: "win32", cliEntryPath, schtasksExec: exec });
  assert.equal(checkSchedulerHealth(config, opts).ok, true);
  // Corrupt the embedded node path: unhealthy with the repair hint.
  // Paths inside the wrapper are JScript-escaped (backslashes doubled).
  const jsPath = (value: string) => value.replaceAll("\\", "\\\\");
  const file = wrapperPath(paths, "sync");
  const originalText = wrapperText(file);
  const corrupted = originalText.replaceAll(jsPath(process.execPath), jsPath("C:\\fixture\\Paseo.exe"));
  assert.notEqual(corrupted, originalText, "corruption fixture must actually change the wrapper");
  fs.writeFileSync(file, Buffer.from("\uFEFF" + corrupted, "utf16le"));
  const unhealthy = checkSchedulerHealth(config, opts);
  assert.equal(unhealthy.ok, false);
  assert.match(unhealthy.details.join("\n"), /Paseo\.exe[\s\S]*expected standalone Node[\s\S]*refresh-existing --backend windows-task/);
  // Repair, then a legacy direct-node action pointing at the verified node is still healthy.
  installScheduler(config, paths, { platform: "win32", cliEntryPath, refreshExisting: true, schtasksExec: exec });
  tasks.set(NAMES[0]!, taskXml('"' + process.execPath + '"', '"' + cliEntryPath + '" sync --quiet --trigger scheduler'));
  const legacy = checkSchedulerHealth(config, opts);
  assert.equal(legacy.ok, true, legacy.details.join("\n"));
  // A direct-node action pointing elsewhere stays unhealthy (pre-existing contract).
  tasks.set(NAMES[0]!, taskXml('"C:\\fixture\\Paseo.exe"', '"' + cliEntryPath + '" sync --quiet --trigger scheduler'));
  assert.equal(checkSchedulerHealth(config, opts).ok, false);
});

test("failed refresh restores both the original XML and the original wrapper bytes", (t) => {
  const { paths, config, cliEntryPath } = fixture(t);
  const { tasks, exec } = schtasksFixture();
  installScheduler(config, paths, { platform: "win32", cliEntryPath, schtasksExec: exec });
  // Put daily back into the legacy direct form so the refresh must rewrite its
  // XML (a pure node/cli path change only regenerates the wrapper file).
  tasks.set(NAMES[1]!, taskXml('"' + process.execPath + '"', '"' + cliEntryPath + '" evolve --mode daily --trigger scheduler'));
  const original = new Map(tasks);
  const wrapperBefore = new Map(KINDS.map((kind) => [kind, fs.readFileSync(wrapperPath(paths, kind))]));
  const nextCli = path.join(paths.homeDir, "next core", "cli.js");
  let failed = false;
  const failing = (args: string[]): string => {
    if (!failed && args[0] === "/Create" && args.includes("/XML") && args[args.indexOf("/TN") + 1] === NAMES[1]) {
      failed = true;
      throw new Error("paused restore failed");
    }
    return exec(args);
  };
  const result = installScheduler(config, paths, { platform: "win32", cliEntryPath: nextCli, refreshExisting: true, schtasksExec: failing });
  assert.equal(result.backend, "none");
  assert.match(result.warnings.join("\n"), /未能刷新[\s\S]*paused restore failed/);
  assert.deepEqual([...tasks], [...original]);
  for (const kind of KINDS) {
    assert.ok(fs.readFileSync(wrapperPath(paths, kind)).equals(wrapperBefore.get(kind)!),
      "wrapper bytes must be restored for " + kind);
  }
});

test("failed fresh install removes the wrappers it created; uninstall keeps user files", (t) => {
  const { paths, config, cliEntryPath } = fixture(t);
  const { tasks, exec } = schtasksFixture();
  let creates = 0;
  const failing = (args: string[]): string => {
    if (args[0] === "/Create" && ++creates === 3) throw new Error("schtasks: access is denied");
    return exec(args);
  };
  const result = installScheduler(config, paths, { platform: "win32", cliEntryPath, schtasksExec: failing });
  assert.equal(result.backend, "none");
  assert.equal(tasks.size, 0);
  for (const kind of KINDS) assert.ok(!fs.existsSync(wrapperPath(paths, kind)), "created wrapper must be rolled back");
  // Successful install, then uninstall: tasks and marked wrappers go, user files stay.
  installScheduler(config, paths, { platform: "win32", cliEntryPath, schtasksExec: exec });
  const userFile = path.join(paths.evolverHome, "scheduler", "notes.js");
  fs.writeFileSync(userFile, "// user file without the generator marker\n");
  const removed = uninstallScheduler(paths, { platform: "win32", schtasksExec: exec });
  assert.deepEqual(removed.removedTasks, NAMES);
  for (const kind of KINDS) assert.ok(!fs.existsSync(wrapperPath(paths, kind)));
  assert.ok(fs.existsSync(userFile), "unmarked user files must survive uninstall");
});

test("legacy-named tasks are recognized through a wrapper located inside this custom home only", (t) => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r4f6-legacy-"));
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));
  const evolverHome = path.join(homeDir, "Custom & State");
  const paths = resolvePaths({ homeDir, evolverHome });
  const config = createDefaultConfig(paths, { detectRunner: false });
  const cliEntryPath = path.join(homeDir, "core", "cli.js");
  const { tasks, exec } = schtasksFixture();
  const installed = installScheduler(config, paths, { platform: "win32", cliEntryPath, schtasksExec: exec });
  // Match the product's normalizeWindowsPath (path.win32.resolve + lowercase)
  // so the hash is identical on POSIX hosts too (cage Linux rerun).
  const suffix = "\\AgentEvolver-" + createHash("sha256").update(path.win32.resolve(evolverHome).toLowerCase()).digest("hex").slice(0, 12);
  assert.ok(installed.tasks!.every((name) => name.startsWith(suffix + "\\")));
  // A legacy-named task whose wrapper lives under this home belongs to this home.
  tasks.set("\\AgentEvolver\\Sync", taskXml(wscriptPath(), '//B //E:JScript "' + wrapperPath(paths, "sync") + '"'));
  // A legacy-named task pointing at another home's wrapper must stay untouched.
  const foreign = path.join(homeDir, "other-home", "scheduler", "sync.js");
  tasks.set("\\AgentEvolver\\EvolveDaily", taskXml(wscriptPath(), '//B //E:JScript "' + foreign + '"'));
  const health = checkSchedulerHealth(config, { platform: "win32", paths, cliEntryPath, schtasksExec: exec });
  assert.match(health.details.join("\n"), /duplicate legacy task/);
  const removed = uninstallScheduler(paths, { platform: "win32", schtasksExec: exec });
  assert.ok(removed.removedTasks.includes("\\AgentEvolver\\Sync"));
  assert.ok(!removed.removedTasks.includes("\\AgentEvolver\\EvolveDaily"));
  assert.ok(tasks.has("\\AgentEvolver\\EvolveDaily"));
});
