import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { createDefaultConfig } from "../dist/config.js";
import { resolvePaths, type EvolverPaths } from "../dist/paths.js";
import { checkSchedulerHealth, installScheduler, uninstallScheduler } from "../dist/sync/scheduler.js";
import { writeSchedulerWrapper } from "../dist/sync/scheduler/windows.js";

// Pre-release review follow-ups (fix-r4 F6 review items 1-3), per the agreed
// plan: ONE shared wrapper-availability decision for every install/refresh
// path. When the embedded command line contains '%' (WshShell.Run expands
// %VAR%, direct Task Scheduler Exec does not) or WSH is disabled by policy
// (Enabled=0, HKCU overrides HKLM, read failure = available), the task keeps
// the legacy direct-node action: fully functional, only a console window.
// doctor/inspect explain the fallback with an actionable warning; a migrated
// wrapper task under disabled WSH must NOT report healthy. Refresh reverts a
// wrapper task that became unavailable and removes the unused wrapper
// (snapshot-rollbackable). Uninstall removes a wrapper only after the task is
// confirmed gone; a failed delete keeps the wrapper and reports it.
// Everything is platform-injected (win32 + schtasksExec + wshEnabledRead) so
// the suite runs on any OS. No real scheduled task or registry is touched.

const KINDS = ["sync", "daily", "weekly"] as const;
const NAMES = ["\\AgentEvolver\\Sync", "\\AgentEvolver\\EvolveDaily", "\\AgentEvolver\\EvolveWeekly"];
const ARGS = ["sync --quiet", "evolve --mode daily", "evolve --mode weekly"];

const wscriptPath = () => path.win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "wscript.exe");
const wrapperPath = (paths: EvolverPaths, kind: typeof KINDS[number]) => path.join(paths.evolverHome, "scheduler", kind + ".js");

type WshHive = "HKCU" | "HKLM";
const wshReader = (hkcu: number | undefined, hklm: number | undefined) =>
  (hive: WshHive): number | undefined => (hive === "HKCU" ? hkcu : hklm);
const WSH_AVAILABLE = wshReader(undefined, undefined);
const WSH_DISABLED = wshReader(undefined, 0);

function fixture(t: TestContext, evolverHome?: string) {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r4f6-review-"));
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

function wrapperCommand(file: string): string {
  const text = fs.readFileSync(file).toString("utf16le").replace(/^\uFEFF/, "");
  const match = /^var command = "((?:[^"\\]|\\.)*)";\r?$/m.exec(text);
  assert.ok(match, "wrapper must embed one command line");
  return match[1]!.replace(/\\(u[0-9a-fA-F]{4}|["\\])/g, (_m, g: string) =>
    g[0] === "u" ? String.fromCharCode(Number.parseInt(g.slice(1), 16)) : g);
}

function directTr(nodeExecPath: string, cliEntryPath: string, args: string, home?: string): string {
  return '"' + nodeExecPath + '" "' + cliEntryPath + '" ' + args + " --trigger scheduler" +
    (home ? ' --evolver-home "' + home + '"' : "");
}

function assertDirectInstall(
  result: { backend: string; filesWritten: string[]; warnings: string[]; tasks?: string[] },
  calls: string[][],
  names: string[],
  nodeExecPath: string,
  cliEntryPath: string,
  paths: EvolverPaths,
  home?: string,
) {
  assert.equal(result.backend, "windows-task");
  assert.deepEqual(result.tasks, names);
  assert.deepEqual(result.filesWritten, [], "fallback must not write wrapper files");
  assert.equal(result.warnings.length, names.length, "one actionable warning per fallback task");
  for (const [i, name] of names.entries()) {
    const call = calls.find((args) => args[0] === "/Create" && args[2] === name)!;
    assert.ok(call, "missing /Create for " + name);
    assert.ok(!call.includes("/RU"), "logon type must not change");
    assert.equal(call[call.indexOf("/TR") + 1], directTr(nodeExecPath, cliEntryPath, ARGS[i]!, home));
    assert.ok(!fs.existsSync(wrapperPath(paths, KINDS[i]!)), "no wrapper for a direct-form task");
    assert.match(result.warnings[i]!, /console window/i);
    assert.match(result.warnings[i]!, /refresh-existing --backend windows-task/);
  }
}

function customHomeNames(evolverHome: string): string[] {
  // Match the product's normalizeWindowsPath (path.win32.resolve + lowercase)
  // so the hash is identical on POSIX hosts too (cage Linux rerun).
  const suffix = "\\AgentEvolver-" + createHash("sha256").update(path.win32.resolve(evolverHome).toLowerCase()).digest("hex").slice(0, 12);
  return ["Sync", "EvolveDaily", "EvolveWeekly"].map((label) => suffix + "\\" + label);
}

test("review-1: a custom home containing % falls back to direct node launch with an actionable doctor warning", (t) => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r4f6-pct-home-"));
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));
  const evolverHome = path.join(homeDir, "home %TEMP% x");
  const paths = resolvePaths({ homeDir, evolverHome });
  const config = createDefaultConfig(paths, { detectRunner: false });
  const cliEntryPath = path.join(homeDir, "core", "cli.js");
  const { tasks, calls, exec } = schtasksFixture();
  const names = customHomeNames(evolverHome);
  const opts = { platform: "win32" as const, cliEntryPath, schtasksExec: exec, wshEnabledRead: WSH_AVAILABLE };
  const result = installScheduler(config, paths, opts);
  assertDirectInstall(result, calls, names, process.execPath, cliEntryPath, paths, evolverHome);
  for (const [i, name] of names.entries()) {
    assert.match(result.warnings[i]!, /%/);
    assert.equal(tasks.get(name)!.includes(wscriptPath()), false);
  }
  const health = checkSchedulerHealth(config, { ...opts, paths });
  assert.equal(health.ok, true, "a direct fallback task is functional: " + health.details.join("\n"));
  assert.equal(health.invalidAction, false);
  const joined = health.details.join("\n");
  assert.match(joined, /%/);
  assert.match(joined, /console window/i);
  assert.match(joined, /refresh-existing --backend windows-task/);
});

test("review-1: a CLI path containing % falls back to direct node launch (doctor warns, task healthy)", (t) => {
  const { paths, config, homeDir } = fixture(t);
  const cliEntryPath = path.join(homeDir, "core %TEMP%", "cli.js");
  const { calls, exec } = schtasksFixture();
  const opts = { platform: "win32" as const, cliEntryPath, schtasksExec: exec, wshEnabledRead: WSH_AVAILABLE };
  const result = installScheduler(config, paths, opts);
  assertDirectInstall(result, calls, NAMES, process.execPath, cliEntryPath, paths);
  const health = checkSchedulerHealth(config, { ...opts, paths });
  assert.equal(health.ok, true, health.details.join("\n"));
  assert.match(health.details.join("\n"), /console window/i);
});

test("review-1: a recorded node path containing % falls back to direct node launch (doctor warns, task healthy)", (t) => {
  const { paths, config, cliEntryPath, homeDir } = fixture(t);
  // resolveStandaloneNode probes the recorded executable, so stage a real node
  // binary (hardlink, else copy) under a directory whose name contains %.
  const nodeDir = path.join(homeDir, "node %TEMP% dir");
  fs.mkdirSync(nodeDir, { recursive: true });
  const nodeExecPath = path.join(nodeDir, path.basename(process.execPath));
  try { fs.linkSync(process.execPath, nodeExecPath); }
  catch { fs.copyFileSync(process.execPath, nodeExecPath); }
  fs.mkdirSync(path.join(paths.evolverHome, "core"), { recursive: true });
  fs.writeFileSync(path.join(paths.evolverHome, "core", "install-meta.json"),
    JSON.stringify({ schemaVersion: 1, nodeExecPath }));
  const { calls, exec } = schtasksFixture();
  const opts = { platform: "win32" as const, cliEntryPath, schtasksExec: exec, wshEnabledRead: WSH_AVAILABLE };
  const result = installScheduler(config, paths, opts);
  assertDirectInstall(result, calls, NAMES, nodeExecPath, cliEntryPath, paths);
  const health = checkSchedulerHealth(config, { ...opts, paths });
  assert.equal(health.ok, true, health.details.join("\n"));
  assert.match(health.details.join("\n"), /console window/i);
});

test("review-2: WSH disabled by policy falls back to direct launch; doctor explains and the direct task stays healthy", (t) => {
  const { paths, config, cliEntryPath } = fixture(t);
  const { calls, exec } = schtasksFixture();
  const opts = { platform: "win32" as const, cliEntryPath, schtasksExec: exec, wshEnabledRead: WSH_DISABLED };
  const result = installScheduler(config, paths, opts);
  assertDirectInstall(result, calls, NAMES, process.execPath, cliEntryPath, paths);
  for (const warning of result.warnings) assert.match(warning, /Windows Script Host/i);
  const health = checkSchedulerHealth(config, { ...opts, paths });
  assert.equal(health.ok, true, "direct launch does not need WSH: " + health.details.join("\n"));
  assert.equal(health.invalidAction, false);
  const joined = health.details.join("\n");
  assert.match(joined, /Windows Script Host/i);
  assert.match(joined, /console window/i);
  assert.match(joined, /refresh-existing --backend windows-task/);
});

test("review-2: WSH policy precedence — HKCU overrides HKLM, absent means enabled, read failure means available", (t) => {
  const cases: Array<{ label: string; read: (hive: WshHive) => number | undefined; wrapper: boolean }> = [
    { label: "HKCU=1 overrides HKLM=0", read: wshReader(1, 0), wrapper: true },
    { label: "HKCU=0 overrides HKLM=1", read: wshReader(0, 1), wrapper: false },
    { label: "HKCU absent, HKLM=0", read: wshReader(undefined, 0), wrapper: false },
    { label: "HKCU absent, HKLM=1", read: wshReader(undefined, 1), wrapper: true },
    { label: "both absent (default enabled)", read: wshReader(undefined, undefined), wrapper: true },
    { label: "HKCU=0, HKLM absent", read: wshReader(0, undefined), wrapper: false },
    { label: "read failure treated as available", read: () => { throw new Error("registry unreachable"); }, wrapper: true },
  ];
  for (const c of cases) {
    const { paths, config, cliEntryPath } = fixture(t);
    const { calls, exec } = schtasksFixture();
    const result = installScheduler(config, paths, { platform: "win32", cliEntryPath, schtasksExec: exec, wshEnabledRead: c.read });
    assert.equal(result.backend, "windows-task", c.label);
    const create = calls.find((args) => args[0] === "/Create")!;
    const tr = create[create.indexOf("/TR") + 1]!;
    if (c.wrapper) {
      assert.ok(tr.startsWith('"' + wscriptPath() + '" //B //E:JScript "'), c.label + ": expected wrapper, got " + tr);
      assert.ok(fs.existsSync(wrapperPath(paths, "sync")), c.label);
      assert.deepEqual(result.warnings, [], c.label);
    } else {
      assert.ok(tr.startsWith('"' + process.execPath + '" '), c.label + ": expected direct node, got " + tr);
      assert.ok(!fs.existsSync(wrapperPath(paths, "sync")), c.label);
      assert.equal(result.warnings.length, 3, c.label);
    }
  }
});

test("review-2: a migrated wrapper task is unhealthy under disabled WSH; refresh reverts it to direct and removes the wrapper", (t) => {
  const { paths, config, cliEntryPath } = fixture(t);
  const { tasks, calls, exec } = schtasksFixture();
  const base = { platform: "win32" as const, cliEntryPath, schtasksExec: exec };
  installScheduler(config, paths, { ...base, wshEnabledRead: WSH_AVAILABLE });
  // Pause daily and move its trigger: the revert must preserve both verbatim.
  tasks.set(NAMES[1]!, tasks.get(NAMES[1]!)!.replace("<Enabled>true</Enabled>", "<Enabled>false</Enabled>").replace("T00:00:00", "T04:17:00"));
  // In wrapper form the CLI tail lives inside the wrapper file, not the XML.
  const dailyTailBefore = /^"[^"]*"\s+"[^"]*"([\s\S]*)$/.exec(wrapperCommand(wrapperPath(paths, "daily")))![1]!;

  // doctor (plain inspect) must not report a wrapper task healthy under disabled WSH.
  const sick = checkSchedulerHealth(config, { ...base, paths, wshEnabledRead: WSH_DISABLED });
  assert.equal(sick.ok, false);
  assert.equal(sick.invalidAction, true);
  assert.match(sick.details.join("\n"), /Windows Script Host[\s\S]*refresh-existing --backend windows-task/);

  // Refresh under the disabled policy reverts every task to the direct form.
  const before = calls.length;
  const reverted = installScheduler(config, paths, { ...base, refreshExisting: true, wshEnabledRead: WSH_DISABLED });
  assert.deepEqual(reverted.tasks, NAMES);
  assert.equal(reverted.warnings.length, 3);
  for (const [i, name] of NAMES.entries()) {
    const xml = tasks.get(name)!;
    assert.ok(xml.includes('"' + process.execPath + '"') || xml.includes(process.execPath), "Command must be node again: " + name);
    assert.equal(xml.includes(wscriptPath()), false, "wscript must be gone: " + name);
    assert.ok(!fs.existsSync(wrapperPath(paths, KINDS[i]!)), "unused wrapper must be removed: " + name);
    const creates = calls.slice(before).filter((args) => args[0] === "/Create" && args[2] === name);
    assert.equal(creates.length, 1);
    assert.ok(creates[0]!.includes("/XML"));
  }
  // Trailing args, Enabled state and trigger survive the revert verbatim.
  const daily = tasks.get(NAMES[1]!)!;
  assert.match(daily, /<Enabled>false<\/Enabled>/);
  assert.match(daily, /T04:17:00<\/StartBoundary>/);
  const dailyArgs = /<Arguments>([\s\S]*?)<\/Arguments>/.exec(daily)![1]!;
  assert.ok(dailyArgs.endsWith(dailyTailBefore), "the CLI tail must survive the revert verbatim: " + dailyArgs);
  assert.match(tasks.get(NAMES[0]!)!, /sync --quiet --trigger scheduler/);
  assert.ok(daily.includes("<LogonType>InteractiveToken</LogonType>"));

  // After the revert doctor is healthy again, with the explanatory warning.
  const healed = checkSchedulerHealth(config, { ...base, paths, wshEnabledRead: WSH_DISABLED });
  assert.equal(healed.ok, true, healed.details.join("\n"));
  assert.match(healed.details.join("\n"), /console window/i);
});

// The sync-model doctor path (inspectTasks) needs task XML with real triggers,
// so this fixture mirrors test/scheduler-sync-model.test.ts's windowsFixture.
function modelWindowsFixture() {
  const tasks = new Map<string, string>();
  const calls: string[][] = [];
  const field = (args: string[], name: string) => args[args.indexOf(name) + 1]!;
  const exec = (args: string[]): string => {
    calls.push([...args]);
    if (args[0] === "/Query" && !args.includes("/TN")) return [...tasks.keys()].map((name) => `"${name}","N/A","Ready"`).join("\n");
    const name = field(args, "/TN");
    if (args[0] === "/Query") {
      if (!tasks.has(name)) throw new Error("missing task");
      return tasks.get(name)!;
    }
    if (args[0] === "/Delete") { tasks.delete(name); return ""; }
    assert.equal(args[0], "/Create");
    if (args.includes("/XML")) {
      const xml = fs.readFileSync(field(args, "/XML"), "utf16le");
      tasks.set(name, xml.slice(xml.indexOf("<Task>")));
      return "";
    }
    const boundary = `<StartBoundary>2026-01-03T${field(args, "/ST")}:00</StartBoundary>`;
    const trigger = field(args, "/SC") === "HOURLY" ? `<TimeTrigger><Repetition><Interval>PT${field(args, "/MO")}H</Interval></Repetition>${boundary}</TimeTrigger>`
      : `<CalendarTrigger>${boundary}${field(args, "/SC") === "DAILY" ? "<ScheduleByDay><DaysInterval>1</DaysInterval></ScheduleByDay>"
        : `<ScheduleByWeek><WeeksInterval>1</WeeksInterval><DaysOfWeek><${{ SAT: "Saturday", SUN: "Sunday" }[field(args, "/D")]}/></DaysOfWeek></ScheduleByWeek>`}</CalendarTrigger>`;
    const tr = field(args, "/TR");
    const [, command, commandArgs] = /^"([^"]+)"\s+(.+)$/.exec(tr)!;
    tasks.set(name, `<Task><Triggers>${trigger}</Triggers><Settings><Enabled>true</Enabled></Settings><Actions><Exec><Command>${command}</Command><Arguments>${commandArgs}</Arguments></Exec></Actions></Task>`);
    return "";
  };
  return { tasks, calls, exec };
}

test("review-2: sync-model doctor flags wrapper tasks under disabled WSH and accepts the reverted direct form", (t) => {
  const { paths, config, cliEntryPath } = fixture(t);
  config.syncModel = { evolve: { enabled: true }, pull: { enabled: true, checkOnOpen: true }, push: { enabled: true } };
  config.schedule = { timezone: "Asia/Shanghai", syncCron: "0 */6 * * *", dailyEvolveCron: "0 3 * * *", weeklyEvolveCron: "0 4 * * 0" };
  const { tasks, exec } = modelWindowsFixture();
  const base = { platform: "win32" as const, cliEntryPath, schtasksExec: exec, now: new Date("2026-01-03T17:00:00Z"), hostTimezone: "Asia/Shanghai" };
  const installed = installScheduler(config, paths, { ...base, wshEnabledRead: WSH_AVAILABLE });
  assert.deepEqual(installed.warnings, []);
  assert.equal(checkSchedulerHealth(config, { ...base, paths, wshEnabledRead: WSH_AVAILABLE }).ok, true);
  // WSH gets disabled after migration: the model doctor must not stay green.
  const sick = checkSchedulerHealth(config, { ...base, paths, wshEnabledRead: WSH_DISABLED });
  assert.equal(sick.ok, false);
  assert.equal(sick.invalidAction, true);
  assert.match(sick.details.join("\n"), /Windows Script Host[\s\S]*refresh-existing --backend windows-task/);
  // Refresh reverts to direct; the model doctor is green with an explanatory warning.
  const reverted = installScheduler(config, paths, { ...base, refreshExisting: true, wshEnabledRead: WSH_DISABLED });
  assert.equal(reverted.warnings.length, 3);
  for (const kind of KINDS) assert.ok(!fs.existsSync(wrapperPath(paths, kind)));
  assert.equal(tasks.size, 3);
  const healed = checkSchedulerHealth(config, { ...base, paths, wshEnabledRead: WSH_DISABLED });
  assert.equal(healed.ok, true, healed.details.join("\n"));
  assert.equal(healed.invalidAction, false);
  assert.match(healed.details.join("\n"), /Windows Script Host/i);
  assert.match(healed.details.join("\n"), /console window/i);
});

test("review-1: refresh reverts a wrapper task whose embedded command line contains % and preserves the tail verbatim", (t) => {
  const { paths, config, cliEntryPath } = fixture(t);
  const { tasks, exec } = schtasksFixture();
  const base = { platform: "win32" as const, cliEntryPath, schtasksExec: exec, wshEnabledRead: WSH_AVAILABLE };
  installScheduler(config, paths, base);
  // Stage the state the previous release could create: a wrapper whose embedded
  // command line carries a literal %TEMP% in the trailing arguments.
  const tail = " sync --quiet --trigger scheduler literal %TEMP% tail";
  const embedded = '"' + process.execPath + '" "' + cliEntryPath + '"' + tail;
  writeSchedulerWrapper(wrapperPath(paths, "sync"), embedded);
  const sick = checkSchedulerHealth(config, { ...base, paths });
  assert.equal(sick.ok, false);
  assert.match(sick.details.join("\n"), /%[\s\S]*refresh-existing --backend windows-task/);
  const result = installScheduler(config, paths, { ...base, refreshExisting: true });
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0]!, /%/);
  const xml = tasks.get(NAMES[0]!)!;
  assert.equal(xml.includes(wscriptPath()), false);
  assert.ok(xml.includes("literal %TEMP% tail"), "the % tail must survive verbatim in direct Arguments");
  assert.ok(xml.includes('"' + cliEntryPath + '"') || xml.includes(cliEntryPath));
  assert.ok(!fs.existsSync(wrapperPath(paths, "sync")), "reverted wrapper must be removed");
  // The other two tasks keep their healthy wrapper form.
  assert.ok(fs.existsSync(wrapperPath(paths, "daily")));
  assert.ok(fs.existsSync(wrapperPath(paths, "weekly")));
  const healed = checkSchedulerHealth(config, { ...base, paths });
  assert.equal(healed.ok, true, healed.details.join("\n"));
});

test("review-1/2: a failed revert refresh restores the original XML and wrapper bytes (snapshot rollback)", (t) => {
  const { paths, config, cliEntryPath } = fixture(t);
  const { tasks, exec } = schtasksFixture();
  installScheduler(config, paths, { platform: "win32", cliEntryPath, schtasksExec: exec, wshEnabledRead: WSH_AVAILABLE });
  const original = new Map(tasks);
  const wrapperBefore = new Map(KINDS.map((kind) => [kind, fs.readFileSync(wrapperPath(paths, kind))]));
  let failed = false;
  const failing = (args: string[]): string => {
    if (!failed && args[0] === "/Create" && args.includes("/XML") && args[args.indexOf("/TN") + 1] === NAMES[1]) {
      failed = true;
      throw new Error("paused revert restore failed");
    }
    return exec(args);
  };
  const result = installScheduler(config, paths, {
    platform: "win32", cliEntryPath, refreshExisting: true, schtasksExec: failing, wshEnabledRead: WSH_DISABLED,
  });
  assert.equal(result.backend, "none");
  assert.match(result.warnings.join("\n"), /未能刷新[\s\S]*paused revert restore failed/);
  assert.deepEqual([...tasks], [...original], "every task XML must be restored");
  for (const kind of KINDS) {
    assert.ok(fs.existsSync(wrapperPath(paths, kind)), "wrapper must survive a failed revert: " + kind);
    assert.ok(fs.readFileSync(wrapperPath(paths, kind)).equals(wrapperBefore.get(kind)!), "wrapper bytes must be restored: " + kind);
  }
});

test("review-1/2: fallback refresh is idempotent, and re-enabling WSH restores the hidden wrapper", (t) => {
  const { paths, config, cliEntryPath } = fixture(t);
  const { tasks, calls, exec } = schtasksFixture();
  const base = { platform: "win32" as const, cliEntryPath, schtasksExec: exec };
  installScheduler(config, paths, { ...base, wshEnabledRead: WSH_AVAILABLE });
  installScheduler(config, paths, { ...base, refreshExisting: true, wshEnabledRead: WSH_DISABLED });
  for (const kind of KINDS) assert.ok(!fs.existsSync(wrapperPath(paths, kind)));
  const before = calls.length;
  const again = installScheduler(config, paths, { ...base, refreshExisting: true, wshEnabledRead: WSH_DISABLED });
  assert.equal(again.warnings.length, 3);
  assert.ok(calls.slice(before).every((args) => args[0] === "/Query"), "no /Create when the direct form already matches");
  for (const kind of KINDS) assert.ok(!fs.existsSync(wrapperPath(paths, kind)), "no wrapper may reappear under the fallback");
  // WSH becomes available again: refresh migrates back to the hidden wrapper.
  const restored = installScheduler(config, paths, { ...base, refreshExisting: true, wshEnabledRead: WSH_AVAILABLE });
  assert.deepEqual(restored.warnings, []);
  for (const [i, kind] of KINDS.entries()) {
    assert.ok(fs.existsSync(wrapperPath(paths, kind)));
    assert.ok(tasks.get(NAMES[i]!)!.includes(wscriptPath()));
  }
  assert.equal(checkSchedulerHealth(config, { ...base, paths, wshEnabledRead: WSH_AVAILABLE }).ok, true);
});

test("review-3: uninstall keeps the wrapper of a task whose deletion failed, reports it, and the task stays healthy", (t) => {
  const { paths, config, cliEntryPath } = fixture(t);
  const { tasks, exec } = schtasksFixture();
  installScheduler(config, paths, { platform: "win32", cliEntryPath, schtasksExec: exec, wshEnabledRead: WSH_AVAILABLE });
  const userFile = path.join(paths.evolverHome, "scheduler", "notes.js");
  fs.writeFileSync(userFile, "// user file without the generator marker\n");
  const failing = (args: string[]): string => {
    if (args[0] === "/Delete" && args[args.indexOf("/TN") + 1] === NAMES[1]) throw new Error("schtasks: access is denied");
    return exec(args);
  };
  const removed = uninstallScheduler(paths, { platform: "win32", schtasksExec: failing });
  assert.deepEqual(removed.removedTasks, [NAMES[0], NAMES[2]]);
  assert.ok(tasks.has(NAMES[1]!), "the failing task must still be registered");
  assert.ok(fs.existsSync(wrapperPath(paths, "daily")), "wrapper of the surviving task must be kept");
  assert.ok(!fs.existsSync(wrapperPath(paths, "sync")));
  assert.ok(!fs.existsSync(wrapperPath(paths, "weekly")));
  assert.ok(fs.existsSync(userFile), "unmarked user files must survive uninstall");
  assert.ok(removed.warnings && removed.warnings.length >= 1, "the retained wrapper must be reported");
  assert.match(removed.warnings!.join("\n"), /EvolveDaily[\s\S]*access is denied/);
  assert.match(removed.warnings!.join("\n"), /wrapper/i);
  // The surviving task still works: doctor must not call it unhealthy.
  const health = checkSchedulerHealth(config, { platform: "win32", paths, cliEntryPath, schtasksExec: failing, wshEnabledRead: WSH_AVAILABLE });
  const dailyDetail = health.details.find((line) => line.includes(NAMES[1]!))!;
  assert.match(dailyDetail, /registered[\s\S]*hidden wrapper/);
  assert.equal(/unhealthy/.test(dailyDetail), false);
});

test("review-3: a failed delete confirmed absent still cleans the wrapper; an unconfirmable delete keeps it", (t) => {
  // Case A: the task is already gone (delete reports absence) -> wrapper removed, no warning.
  const a = fixture(t);
  const fa = schtasksFixture();
  installScheduler(a.config, a.paths, { platform: "win32", cliEntryPath: a.cliEntryPath, schtasksExec: fa.exec, wshEnabledRead: WSH_AVAILABLE });
  fa.tasks.clear();
  const removedA = uninstallScheduler(a.paths, { platform: "win32", schtasksExec: fa.exec });
  assert.deepEqual(removedA.removedTasks, []);
  for (const kind of KINDS) assert.ok(!fs.existsSync(wrapperPath(a.paths, kind)), "absent task wrapper must be cleaned: " + kind);
  assert.ok(!removedA.warnings || removedA.warnings.length === 0);
  // Case B: delete fails and every confirmation query fails -> keep wrappers, report.
  const b = fixture(t);
  const fb = schtasksFixture();
  installScheduler(b.config, b.paths, { platform: "win32", cliEntryPath: b.cliEntryPath, schtasksExec: fb.exec, wshEnabledRead: WSH_AVAILABLE });
  const blocked = (args: string[]): string => {
    if (args[0] === "/Delete" || args[0] === "/Query") throw new Error("schtasks: access is denied");
    return fb.exec(args);
  };
  const removedB = uninstallScheduler(b.paths, { platform: "win32", schtasksExec: blocked });
  assert.deepEqual(removedB.removedTasks, []);
  for (const kind of KINDS) assert.ok(fs.existsSync(wrapperPath(b.paths, kind)), "unconfirmed deletion must keep the wrapper: " + kind);
  assert.equal(removedB.warnings?.length, 3);
  assert.match(removedB.warnings!.join("\n"), /access is denied/);
});

// ---------------------------------------------------------------------------
// fix-r5 F3: the uninstall wrapper safety net must fail closed when a legacy
// ownership probe itself throws. Previously `try { legacyWindowsTasks(...) }
// catch {}` swallowed the probe error, so the unprobeable legacy task was never
// delete-attempted, its kind never entered `unconfirmed`, and the wrapper it
// still references was deleted with no warning. Now a failed probe is recorded
// per label/kind and merged into the same `unconfirmed` guard, keeping exactly
// the affected kind's wrapper while unaffected kinds uninstall normally.
// Platform-injected (win32 + schtasksExec); hashes use path.win32 so the suite
// is identical on POSIX hosts (cage Linux rerun). No real task is touched.
// ---------------------------------------------------------------------------

const LEGACY_NAMES = ["\\AgentEvolver\\Sync", "\\AgentEvolver\\EvolveDaily", "\\AgentEvolver\\EvolveWeekly"];

function legacyHomeFixture(t: TestContext) {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-f3-legacy-"));
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));
  const evolverHome = path.join(homeDir, "Custom Home");
  const paths = resolvePaths({ homeDir, evolverHome });
  const config = createDefaultConfig(paths, { detectRunner: false });
  const cliEntryPath = path.join(homeDir, "core", "cli.js");
  return { homeDir, evolverHome, paths, config, cliEntryPath };
}

function seedOwnedLegacyTasks(tasks: Map<string, string>, paths: EvolverPaths) {
  for (const [i, kind] of KINDS.entries()) {
    tasks.set(LEGACY_NAMES[i]!, taskXml(wscriptPath(), '//B //E:JScript "' + wrapperPath(paths, kind) + '"'));
  }
}

test("F3: a failed legacy ownership probe keeps that kind's wrapper fail-closed while other kinds uninstall normally", (t) => {
  const { paths, config, cliEntryPath } = legacyHomeFixture(t);
  const { tasks, exec } = schtasksFixture();
  installScheduler(config, paths, { platform: "win32", cliEntryPath, schtasksExec: exec, wshEnabledRead: WSH_AVAILABLE });
  seedOwnedLegacyTasks(tasks, paths);
  const scopedNames = customHomeNames(paths.evolverHome);
  // The legacy Sync XML export returns non-task content, so snapshotWindowsTask
  // throws "Invalid XML snapshot" and its ownership is unconfirmable. Daily and
  // Weekly legacy probes succeed; every scoped task deletes normally.
  const failingDiscovery = (args: string[]): string => {
    if (args[0] === "/Query" && args.includes("/XML") && args[args.indexOf("/TN") + 1] === LEGACY_NAMES[0]) {
      return "Invalid XML snapshot";
    }
    return exec(args);
  };
  const removed = uninstallScheduler(paths, { platform: "win32", schtasksExec: failingDiscovery });
  // The unconfirmable legacy Sync task is left untouched (never delete-attempted).
  assert.ok(tasks.has(LEGACY_NAMES[0]!), "the unprobeable legacy task must stay registered");
  assert.ok(!removed.removedTasks.includes(LEGACY_NAMES[0]!));
  // Its kind's wrapper is kept so the surviving legacy task keeps working.
  assert.ok(fs.existsSync(wrapperPath(paths, "sync")), "sync wrapper must be kept when legacy discovery failed");
  // Unaffected kinds uninstall normally: scoped + legacy daily/weekly removed.
  assert.ok(!fs.existsSync(wrapperPath(paths, "daily")), "daily wrapper must still be removed");
  assert.ok(!fs.existsSync(wrapperPath(paths, "weekly")), "weekly wrapper must still be removed");
  for (const name of [...scopedNames, LEGACY_NAMES[1]!, LEGACY_NAMES[2]!]) {
    assert.ok(removed.removedTasks.includes(name), "expected removal of " + name);
    assert.ok(!tasks.has(name), "task must be gone: " + name);
  }
  // The warning names the affected legacy task and the discovery failure reason.
  assert.ok(removed.warnings && removed.warnings.length >= 1, "the retained wrapper must be reported");
  const joined = removed.warnings!.join("\n");
  assert.match(joined, /\\AgentEvolver\\Sync/);
  assert.match(joined, /legacy discovery failed/);
  assert.match(joined, /Invalid XML snapshot/);
  assert.match(joined, /wrapper/i);
});

test("F3: legacy discovery succeeds but /Delete fails with the task confirmed present keeps the wrapper (existing GREEN guard)", (t) => {
  const { paths, config, cliEntryPath } = legacyHomeFixture(t);
  const { tasks, exec } = schtasksFixture();
  installScheduler(config, paths, { platform: "win32", cliEntryPath, schtasksExec: exec, wshEnabledRead: WSH_AVAILABLE });
  // Only the legacy Sync task is owned; daily/weekly legacy are absent.
  tasks.set(LEGACY_NAMES[0]!, taskXml(wscriptPath(), '//B //E:JScript "' + wrapperPath(paths, "sync") + '"'));
  const failingDelete = (args: string[]): string => {
    if (args[0] === "/Delete" && args[args.indexOf("/TN") + 1] === LEGACY_NAMES[0]) throw new Error("schtasks: access is denied");
    return exec(args);
  };
  const removed = uninstallScheduler(paths, { platform: "win32", schtasksExec: failingDelete });
  assert.ok(tasks.has(LEGACY_NAMES[0]!), "the surviving legacy task must stay registered");
  assert.ok(!removed.removedTasks.includes(LEGACY_NAMES[0]!));
  assert.ok(fs.existsSync(wrapperPath(paths, "sync")), "wrapper of the surviving legacy task must be kept");
  assert.ok(!fs.existsSync(wrapperPath(paths, "daily")));
  assert.ok(!fs.existsSync(wrapperPath(paths, "weekly")));
  assert.ok(removed.warnings && removed.warnings.length >= 1);
  assert.match(removed.warnings!.join("\n"), /\\AgentEvolver\\Sync[\s\S]*access is denied/);
  assert.match(removed.warnings!.join("\n"), /wrapper/i);
});

test("F3: when every scoped and legacy task is confirmed removed, all wrappers are cleaned and warnings stay empty", (t) => {
  const { paths, config, cliEntryPath } = legacyHomeFixture(t);
  const { tasks, exec } = schtasksFixture();
  installScheduler(config, paths, { platform: "win32", cliEntryPath, schtasksExec: exec, wshEnabledRead: WSH_AVAILABLE });
  seedOwnedLegacyTasks(tasks, paths);
  const scopedNames = customHomeNames(paths.evolverHome);
  const removed = uninstallScheduler(paths, { platform: "win32", schtasksExec: exec });
  for (const name of [...scopedNames, ...LEGACY_NAMES]) {
    assert.ok(removed.removedTasks.includes(name), "expected removal of " + name);
    assert.ok(!tasks.has(name), "task must be gone: " + name);
  }
  for (const kind of KINDS) assert.ok(!fs.existsSync(wrapperPath(paths, kind)), "wrapper must be cleaned: " + kind);
  assert.ok(!removed.warnings || removed.warnings.length === 0, "no warning when everything is confirmed gone");
});

// ---------------------------------------------------------------------------
// fix-r5 R3-S1 / R3-O1 (pre-release follow-up to F3, per R3-review.md §4.2/§4.3):
// R3-S1: the legacy ownership probe must use the SAME strict confirmation as the
//   post-delete check. Non-strict snapshotWindowsTask folds "both /XML and plain
//   /Query failed" into undefined (== absent), so a still-present legacy task
//   whose queries are denied bypassed `failed` and its wrapper was deleted
//   silently. uninstall now probes with strict=true: denied/CSV-visible/
//   non-not-found failures enter `failed` -> `unconfirmed`; an explicit
//   not-found (with no CSV match) is still absence with zero extra warnings.
// R3-O1: the "could not confirm removal" warning must not be bound to wrapper
//   existence. A kind with an unconfirmable legacy task but no generated wrapper
//   (direct fallback) still reports it instead of staying silent.
// Platform-injected (win32 + schtasksExec + wshEnabledRead); path.win32 hashes;
// no real task/registry touched. Runs identically on POSIX (cage Linux rerun).
// ---------------------------------------------------------------------------

test("R3-S1: legacy probes denied on both /XML and plain /Query fail closed (strict), keeping wrappers and reporting each task", (t) => {
  const { paths, config, cliEntryPath } = legacyHomeFixture(t);
  const { tasks, exec } = schtasksFixture();
  installScheduler(config, paths, { platform: "win32", cliEntryPath, schtasksExec: exec, wshEnabledRead: WSH_AVAILABLE });
  seedOwnedLegacyTasks(tasks, paths);
  const scopedNames = customHomeNames(paths.evolverHome);
  // Both per-task queries are denied for every legacy name; the CSV listing
  // still shows them, so strict confirmation must NOT fold this into absence.
  const denied = (args: string[]): string => {
    const tn = args.includes("/TN") ? args[args.indexOf("/TN") + 1] : undefined;
    if (args[0] === "/Query" && tn !== undefined && LEGACY_NAMES.includes(tn)) throw new Error("schtasks: access is denied");
    if (args[0] === "/Query" && !args.includes("/TN")) return LEGACY_NAMES.map((n) => `"${n}","N/A","Ready"`).join("\n");
    return exec(args);
  };
  const removed = uninstallScheduler(paths, { platform: "win32", schtasksExec: denied });
  for (const [i, kind] of KINDS.entries()) {
    assert.ok(fs.existsSync(wrapperPath(paths, kind)), "wrapper must be kept when both legacy queries are denied: " + kind);
    assert.ok(tasks.has(LEGACY_NAMES[i]!), "the unconfirmable legacy task must stay registered: " + LEGACY_NAMES[i]);
    assert.ok(!removed.removedTasks.includes(LEGACY_NAMES[i]!));
  }
  for (const name of scopedNames) assert.ok(removed.removedTasks.includes(name), "scoped task must still be removed: " + name);
  assert.equal(removed.warnings?.length, 3, "one warning per unconfirmable legacy kind");
  const joined = removed.warnings!.join("\n");
  for (const name of LEGACY_NAMES) assert.ok(joined.includes(name), "warning must name " + name);
  assert.match(joined, /legacy discovery failed/);
  assert.match(joined, /access is denied/);
});

test("R3-S1 contrast: a genuinely absent legacy task (not-found, no CSV match) still cleans every wrapper with no warning", (t) => {
  const { paths, config, cliEntryPath } = legacyHomeFixture(t);
  const { tasks, exec } = schtasksFixture();
  installScheduler(config, paths, { platform: "win32", cliEntryPath, schtasksExec: exec, wshEnabledRead: WSH_AVAILABLE });
  // No legacy task is seeded: every legacy probe reports not-found ("missing task").
  const scopedNames = customHomeNames(paths.evolverHome);
  const removed = uninstallScheduler(paths, { platform: "win32", schtasksExec: exec });
  assert.deepEqual(removed.removedTasks, scopedNames);
  for (const kind of KINDS) assert.ok(!fs.existsSync(wrapperPath(paths, kind)), "absent legacy must not block wrapper cleanup: " + kind);
  assert.ok(!removed.warnings || removed.warnings.length === 0, "no warning for a confirmed-absent legacy task");
  assert.equal(tasks.size, 0);
});

test("R3-O1: an unconfirmable legacy task is reported even when its kind has no generated wrapper (direct fallback)", (t) => {
  const { paths, config, cliEntryPath } = legacyHomeFixture(t);
  const { tasks, exec } = schtasksFixture();
  // Direct fallback install: WSH disabled -> no wrapper files are generated.
  installScheduler(config, paths, { platform: "win32", cliEntryPath, schtasksExec: exec, wshEnabledRead: WSH_DISABLED });
  for (const kind of KINDS) assert.ok(!fs.existsSync(wrapperPath(paths, kind)), "direct fallback must not generate wrappers: " + kind);
  // The legacy Sync XML export returns non-task content -> discovery throws.
  tasks.set(LEGACY_NAMES[0]!, "Invalid XML snapshot");
  const removed = uninstallScheduler(paths, { platform: "win32", schtasksExec: exec });
  for (const kind of KINDS) assert.ok(!fs.existsSync(wrapperPath(paths, kind)));
  assert.ok(removed.warnings && removed.warnings.length >= 1, "an unconfirmable legacy task must be reported even without a wrapper");
  assert.ok(removed.warnings!.join("\n").includes(LEGACY_NAMES[0]!), "warning must name the unconfirmable legacy task");
  assert.match(removed.warnings!.join("\n"), /Could not confirm removal/);
});
