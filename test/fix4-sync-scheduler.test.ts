/**
 * Fix-4 sync/scheduler regressions: SY-02 (garbled Windows error), SY-03 (v1
 * cron quoting), SY-04 (launchd hour-step calendar slots).
 *
 * Safety rules honored throughout:
 * - every fixture lives in a fresh os.tmpdir() sandbox; the real $HOME is never
 *   touched;
 * - every scheduler call injects mock executors; unused executors get throwing
 *   mocks so a real OS scheduler binary can never run;
 * - assertions inspect generated cron/plist/XML text only — no real task is
 *   installed, loaded or removed.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { createDefaultConfig } from "../dist/config.js";
import { resolvePaths } from "../dist/paths.js";
import { installScheduler } from "../dist/sync/scheduler.js";
import { launchdAdapter } from "../dist/sync/scheduler/launchd.js";

function sandbox(t: TestContext) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-sched-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const paths = resolvePaths({ homeDir: tmp, evolverHome: path.join(tmp, ".agent-evolver") });
  const config = createDefaultConfig(paths, { detectRunner: false });
  config.targets.enabled = ["claude"];
  return { tmp, paths, config };
}

/** Throwing mock: any code path reaching a real executor fails the test loudly. */
const forbidden = (label: string) => (): never => {
  throw new Error("forbidden executor invoked: " + label);
};

// Independent quoting oracle (same cron semantics as the model path):
// single quotes are closed/escaped/reopened, '%' is escaped against cron's
// command/stdin separator behavior.
const cronQuote = (value: string) => "'" + value.split("'").join("'\\''").split("%").join("\\%") + "'";

test("SY-03: v1 cron lines quote embedded single quotes and escape percent signs like the model path", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-fix4-cron-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const evolverHome = path.join(tmp, "evolver's % state");
  const paths = resolvePaths({ homeDir: tmp, evolverHome });
  const config = createDefaultConfig(paths, { detectRunner: false });
  const cliEntryPath = path.join(tmp, "cli's % dir", "cli.js");
  let table = "0 1 * * * echo user-job\n";
  const res = installScheduler(config, paths, {
    platform: "linux", backend: "cron", cliEntryPath,
    crontabRead: () => table,
    crontabWrite: (next: string) => { table = next; },
    systemctlExec: forbidden("systemctl"),
    launchctlExec: forbidden("launchctl"),
    schtasksExec: forbidden("schtasks"),
  });
  assert.equal(res.backend, "cron");
  assert.equal(res.cronLines.length, 3);
  for (const line of res.cronLines) {
    assert.ok(line.includes(`AGENT_EVOLVER_HOME=${cronQuote(evolverHome)}`), line);
    assert.ok(line.includes(`AGENT_EVOLVER_TEST_HOME=${cronQuote(paths.homeDir)}`), line);
    assert.ok(line.includes(`TZ=${cronQuote(config.schedule.timezone)}`), line);
    assert.ok(line.includes(` ${cronQuote(process.execPath)} `), line);
    assert.ok(line.includes(` ${cronQuote(cliEntryPath)} `), line);
    assert.ok(line.endsWith(" --trigger scheduler"), line);
    // The raw (broken) interpolation must be gone.
    assert.ok(!line.includes(`AGENT_EVOLVER_HOME='${evolverHome}'`), line);
    assert.ok(!line.includes(`'${cliEntryPath}'`), line);
  }
  assert.ok(table.includes(cronQuote(evolverHome)));
  assert.ok(table.includes(cronQuote(cliEntryPath)));
  assert.ok(table.includes("0 1 * * * echo user-job"), "user jobs stay untouched");
  assert.ok(table.includes("# AGENT-EVOLVER:BEGIN"));
  assert.ok(table.includes("# AGENT-EVOLVER:END"));
});

// Tolerates both the compact model-path dicts and the multi-line fixed-hour form.
const slotDicts = (plist: string): Array<[number, number]> =>
  [...plist.matchAll(/<dict>\s*<key>Hour<\/key>\s*<integer>(\d+)<\/integer>\s*<key>Minute<\/key>\s*<integer>(\d+)<\/integer>\s*<\/dict>/g)]
    .map((match) => [Number(match[1]), Number(match[2])]);

test("SY-04: v1 launchd hour-step enumerates minute-aligned StartCalendarInterval slots", (t) => {
  const cases: Array<[string, number[], number]> = [
    ["0 */6 * * *", [0, 6, 12, 18], 0],
    ["15 */8 * * *", [0, 8, 16], 15],
    ["30 */1 * * *", Array.from({ length: 24 }, (_, i) => i), 30],
    ["0 */24 * * *", [0], 0],
    ["45 */25 * * *", [0], 45],
  ];
  for (const [cron, hours, minute] of cases) {
    const { tmp, paths, config } = sandbox(t);
    config.schedule.syncCron = cron;
    const agentsDir = path.join(tmp, "LaunchAgents");
    const res = installScheduler(config, paths, {
      platform: "darwin", backend: "launchd", launchAgentsDir: agentsDir,
      launchctlExec: () => "", cliEntryPath: "/fake/agent-evolver/cli.js",
      crontabRead: forbidden("crontab -l"), crontabWrite: forbidden("crontab -"),
      systemctlExec: forbidden("systemctl"), schtasksExec: forbidden("schtasks"),
    });
    assert.equal(res.backend, "launchd");
    assert.deepEqual(res.warnings, []);
    const plist = fs.readFileSync(path.join(agentsDir, "com.agent-evolver.sync.plist"), "utf8");
    assert.doesNotMatch(plist, /<key>StartInterval<\/key>/, cron);
    assert.match(plist, /<key>StartCalendarInterval<\/key>/, cron);
    if (hours.length > 1) assert.match(plist, /<key>StartCalendarInterval<\/key>\s*<array>/, cron);
    assert.deepEqual(slotDicts(plist), hours.map((hour) => [hour, minute]), cron);
    // The inspector must recognize the generated calendar (no minute=0 blind spot).
    const tasks = launchdAdapter.inspectTasks({ paths, platform: "darwin", allowHost: false,
      opts: { platform: "darwin", launchAgentsDir: agentsDir, launchctlExec: () => "" } });
    const sync = tasks.find((task) => task.kind === "sync");
    assert.equal(sync?.schedule, hours.map((hour) => `*:${hour}:${minute}`).sort().join("\n"), cron);
    // Fixed-hour tasks keep the single-dict calendar form.
    const daily = fs.readFileSync(path.join(agentsDir, "com.agent-evolver.evolve-daily.plist"), "utf8");
    assert.deepEqual(slotDicts(daily), [[3, 0]]);
    assert.doesNotMatch(daily, /<key>StartInterval<\/key>/);
  }
});

test("SY-04: invalid hour-step values keep the warned StartInterval fallback", (t) => {
  const { tmp, paths, config } = sandbox(t);
  config.schedule.syncCron = "0 */0 * * *";
  const agentsDir = path.join(tmp, "LaunchAgents");
  const res = installScheduler(config, paths, {
    platform: "darwin", backend: "launchd", launchAgentsDir: agentsDir,
    launchctlExec: () => "", cliEntryPath: "/fake/agent-evolver/cli.js",
    crontabRead: forbidden("crontab -l"), crontabWrite: forbidden("crontab -"),
    systemctlExec: forbidden("systemctl"), schtasksExec: forbidden("schtasks"),
  });
  assert.equal(res.backend, "launchd");
  const plist = fs.readFileSync(path.join(agentsDir, "com.agent-evolver.sync.plist"), "utf8");
  assert.match(plist, /<key>StartInterval<\/key>\s*<integer>21600<\/integer>/);
  assert.ok(res.warnings.some((warning) => warning.includes("unrecognized cron expression") && warning.includes("invalid interval values")));
});

test("SY-02: Windows refresh reports a clear Chinese error when task XML lacks Settings or Triggers", (t) => {
  const { tmp, paths, config } = sandbox(t);
  config.syncModel = { evolve: { enabled: true }, pull: { enabled: true, checkOnOpen: false }, push: { enabled: false } };
  const name = "\\AgentEvolver\\Sync";
  // Settings present (so the enabled state is readable) but Triggers missing:
  // refreshTaskSchedule must refuse with the repaired, readable message.
  const cliPath = path.join(tmp, "cli.js");
  const brokenXml = "<Task><Settings><Enabled>true</Enabled></Settings><Actions><Exec><Command>" + process.execPath +
    '</Command><Arguments>"' + cliPath + '" sync --quiet --trigger scheduler</Arguments></Exec></Actions></Task>';
  const tasks = new Map<string, string>([[name, brokenXml]]);
  const schtasksExec = (args: string[]): string => {
    const op = args[0];
    if (op === "/Query" && !args.includes("/TN")) return `"${name}","N/A","Ready"`;
    const taskName = args[args.indexOf("/TN") + 1]!;
    if (op === "/Query") {
      if (!tasks.has(taskName)) throw new Error("missing task");
      return args.includes("/XML") ? tasks.get(taskName)! : "registered";
    }
    if (op === "/Create") {
      if (args.includes("/XML")) {
        const xml = fs.readFileSync(args[args.indexOf("/XML") + 1]!, "utf16le");
        tasks.set(taskName, xml.slice(xml.indexOf("<Task")));
      }
      return "";
    }
    if (op === "/Delete") { tasks.delete(taskName); return ""; }
    throw new Error("unexpected schtasks call: " + args.join(" "));
  };
  const res = installScheduler(config, paths, {
    platform: "win32", backend: "windows-task", refreshExisting: true, schtasksExec,
    cliEntryPath: cliPath,
    crontabRead: forbidden("crontab -l"), crontabWrite: forbidden("crontab -"),
    systemctlExec: forbidden("systemctl"), launchctlExec: forbidden("launchctl"),
  });
  assert.equal(res.backend, "none");
  const text = res.warnings.join("\n");
  assert.match(text, /无法刷新 Windows 任务排程：任务 XML 缺少 Settings 或 Triggers 节点/);
  assert.doesNotMatch(text, /\?{4}/, "the garbled source string must be gone");
  // The broken task entry is preserved (rollback, never a blind rewrite).
  assert.equal(tasks.get(name), brokenXml);
});
