import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { EvolverPaths } from "../../paths.js";
import type { EvolverConfig } from "../../types.js";
import { writeFileAtomic } from "../../utils/fs.js";
import { resolveStandaloneNode } from "../../utils/standalone-node.mjs";
import { isWindows } from "../../utils/platform.js";
import { DEFAULT_EXEC_TIMEOUT_MS, DOW_NAMES, SCHEDULER_TRIGGER, errMessage, pad2, requireExecutor, restoreSchedulerFile, schedulerRollback, snapshotSchedulerFiles, xmlEscape } from "./shared.js";
import { calendarSlotKeys, hostDate, hostSchedulePlans, selectedTask } from "./plan.js";
import { SCHEDULER_TASK_KINDS, type SchedulerAdapter, type SchedulerOptions, type SchedulerResult, type SchedulerTaskKind } from "./types.js";

const WINDOWS_TASK_LABELS = ["Sync", "EvolveDaily", "EvolveWeekly"] as const;

const normalizeWindowsPath = (dir: string) => path.win32.resolve(dir).toLowerCase();

function windowsEvolverHome(paths: EvolverPaths): string | null {
  const home = normalizeWindowsPath(paths.evolverHome);
  return home === normalizeWindowsPath(path.join(paths.homeDir, ".agent-evolver")) ? null : home;
}

function windowsTaskNames(paths: EvolverPaths): string[] {
  const custom = windowsEvolverHome(paths);
  const suffix = custom ? "-" + createHash("sha256").update(custom).digest("hex").slice(0, 12) : "";
  return WINDOWS_TASK_LABELS.map((label) => "\\AgentEvolver" + suffix + "\\" + label);
}

// ---------------------------------------------------------------------------
// Hidden launch: Task Scheduler runs wscript.exe (a GUI-subsystem binary, so
// no console appears) with //B //E:JScript on a generated wrapper. The wrapper
// starts the original node command line with WshShell.Run(cmd, 0, true) —
// window style 0 (SW_HIDE) and wait — and quits with the child's exit code so
// LastTaskResult stays truthful. Environment and working directory are pure
// inheritance; the InteractiveToken logon type is never changed. JScript is
// not part of the VBScript deprecation; .vbs is deliberately not used.
// See fix-r4 design/agent-evolver.md for the option comparison and evidence.
// ---------------------------------------------------------------------------

const WRAPPER_MARKER = "// agent-evolver scheduler wrapper (generated; do not edit).";

export function windowsWscriptPath(): string {
  return path.win32.join(process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows", "System32", "wscript.exe");
}

export function windowsWrapperPath(paths: EvolverPaths, kind: SchedulerTaskKind): string {
  return path.join(paths.evolverHome, "scheduler", kind + ".js");
}

function escapeJScriptString(value: string): string {
  return value.replace(/[\\"\u0000-\u001f]/g, (ch) =>
    ch === "\\" ? "\\\\" : ch === '"' ? '\\"' : "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"));
}

export function renderSchedulerWrapper(commandLine: string): string {
  return [
    WRAPPER_MARKER,
    "// Hidden launch for Windows Task Scheduler: no console window, and the",
    "// CLI exit code is returned to the Task Scheduler (LastTaskResult).",
    'var shell = new ActiveXObject("WScript.Shell");',
    'var command = "' + escapeJScriptString(commandLine) + '";',
    "var code = 1;",
    "try { code = shell.Run(command, 0, true); } catch (err) { code = 1; }",
    "WScript.Quit(code);",
    "",
  ].join("\r\n");
}

export function writeSchedulerWrapper(file: string, commandLine: string): boolean {
  // UTF-16LE + BOM: WSH reads ANSI otherwise and mangles CJK/space paths.
  const next = Buffer.from("\uFEFF" + renderSchedulerWrapper(commandLine), "utf16le");
  try { if (fs.readFileSync(file).equals(next)) return false; } catch { /* missing or unreadable: rewrite */ }
  writeFileAtomic(file, next);
  return true;
}

export function readSchedulerWrapper(file: string): string | undefined {
  try {
    const raw = fs.readFileSync(file);
    const text = raw[0] === 0xff && raw[1] === 0xfe ? raw.toString("utf16le").replace(/^\uFEFF/, "") : raw.toString("utf8");
    // The marker is the ownership signal: never treat a user file as ours.
    return text.startsWith(WRAPPER_MARKER) ? text : undefined;
  } catch { return undefined; }
}

export function schedulerWrapperCommand(wrapperText: string): string | undefined {
  const match = /^var command = "((?:[^"\\]|\\.)*)";\r?$/m.exec(wrapperText);
  if (!match) return undefined;
  return match[1]!.replace(/\\(u[0-9a-fA-F]{4}|["\\])/g, (_m, group: string) =>
    group[0] === "u" ? String.fromCharCode(Number.parseInt(group.slice(1), 16)) : group);
}

function commandTokens(commandLine: string): Array<{ value: string; end: number }> {
  return [...commandLine.matchAll(/(?:[^\s"]+|"[^"]*")+/g)]
    .map((match) => ({ value: match[0].replaceAll('"', ""), end: match.index! + match[0].length }));
}

function isWscriptCommand(command: string): boolean {
  return path.win32.basename(command).toLowerCase() === "wscript.exe";
}

/** The wrapper script path from `//B //E:JScript "<path>"` task arguments. */
function wrapperInvocation(argsText: string): string | undefined {
  for (const token of commandTokens(argsText)) {
    if (token.value.startsWith("//")) continue;
    return path.win32.isAbsolute(token.value) && token.value.toLowerCase().endsWith(".js") ? token.value : undefined;
  }
  return undefined;
}

function defaultSchtasks(args: string[]): string {
  return execFileSync("schtasks", args, {
    windowsHide: true,
    encoding: "utf8",
    timeout: DEFAULT_EXEC_TIMEOUT_MS,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

interface WindowsSchedule {
  args: string[];
  warning?: string;
}

function windowsModelSchedule(config: EvolverConfig, kind: SchedulerTaskKind, opts?: SchedulerOptions) {
  const plans = hostSchedulePlans(config, kind, opts);
  const plan = plans[0]!;
  const { hours, minute, weekdays } = plan;
  const interval = hours.length > 1 ? 24 / hours.length : undefined;
  const unsupported = () => new Error(`Windows 无法无损登记 ${kind} 的重复排程`);
  if (plans.length !== 1 || (interval !== undefined && (weekdays || !Number.isInteger(interval) || hours.some((hour, i) => hour !== hours[0]! + i * interval)))) throw unsupported();
  const start = `${pad2(hours[0]!)}:${pad2(minute)}`;
  const args = interval ? ["/SC", "HOURLY", "/MO", String(interval), "/ST", start]
    : weekdays ? ["/SC", "WEEKLY", "/D", weekdays.map((day) => DOW_NAMES[day]!.toUpperCase()).join(","), "/ST", start]
      : ["/SC", "DAILY", "/ST", start];
  const boundary = `<StartBoundary>${hostDate(opts)}T${start}:00</StartBoundary>`;
  const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const calendar = weekdays ? `<ScheduleByWeek><WeeksInterval>1</WeeksInterval><DaysOfWeek>${weekdays.map((day) => `<${days[day]}/>`).join("")}</DaysOfWeek></ScheduleByWeek>`
    : "<ScheduleByDay><DaysInterval>1</DaysInterval></ScheduleByDay>";
  const xml = interval ? `<TimeTrigger><Repetition><Interval>PT${interval}H</Interval></Repetition>${boundary}</TimeTrigger>`
    : `<CalendarTrigger>${boundary}${calendar}</CalendarTrigger>`;
  return { args, xml, signature: calendarSlotKeys(plans).join("\n") };
}

function readWindowsCalendar(xml: string): string | null {
  const triggers = /<Triggers\b[^>]*>([\s\S]*?)<\/Triggers>/i.exec(xml)?.[1];
  if (!triggers || /<Enabled>\s*(false|0)\s*<\/Enabled>|<EndBoundary>/i.test(triggers)) return null;
  const trigger = /^\s*<(TimeTrigger|CalendarTrigger)\b[^>]*>([\s\S]*?)<\/\1>\s*$/i.exec(triggers);
  if (!trigger) return null;
  // An offset or Z would pin the trigger to another zone, not host wall time.
  const start = /<StartBoundary>\s*\d{4}-\d{2}-\d{2}T(\d{2}):(\d{2}):00\s*<\/StartBoundary>/i.exec(trigger[2]!);
  if (!start) return null;
  const hour = Number(start[1]), minute = Number(start[2]);
  if (hour > 23 || minute > 59) return null;
  if (trigger[1]!.toLowerCase() === "timetrigger") {
    const repeat = /<Interval>\s*PT(?:(\d+)H|(\d+)M)\s*<\/Interval>/i.exec(trigger[2]!);
    if (!repeat || /<Duration>/i.test(trigger[2]!)) return null;
    const n = repeat[1] === undefined ? Number(repeat[2]) / 60 : Number(repeat[1]);
    if (!Number.isInteger(n) || n < 1 || 24 % n !== 0) return null;
    return calendarSlotKeys([{ minute, hours: Array.from({ length: 24 / n }, (_, i) => hour % n + i * n), weekdays: null }]).join("\n");
  }
  if (/<Repetition>/i.test(trigger[2]!)) return null;
  if (/<ScheduleByDay>\s*<DaysInterval>\s*1\s*<\/DaysInterval>\s*<\/ScheduleByDay>/i.test(trigger[2]!)) return `*:${hour}:${minute}`;
  if (!/<WeeksInterval>\s*1\s*<\/WeeksInterval>/i.test(trigger[2]!)) return null;
  const dow = /<DaysOfWeek>([\s\S]*?)<\/DaysOfWeek>/i.exec(trigger[2]!)?.[1];
  if (!dow) return null;
  const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const weekdays = days.flatMap((day, i) => new RegExp(`<${day}\\s*/>`, "i").test(dow) ? [i] : []);
  return weekdays.length ? calendarSlotKeys([{ minute, hours: [hour], weekdays }]).join("\n") : null;
}

function refreshTaskSchedule(original: string, trigger: string, desired: boolean): string {
  const settings = /<Settings\b[^>]*>[\s\S]*?<\/Settings>/i;
  const enabled = /<Enabled\b[^>]*>[\s\S]*?<\/Enabled>/i;
  const triggers = /<Triggers\b[^>]*>[\s\S]*?<\/Triggers>|<Triggers\s*\/>/i;
  if (!settings.test(original) || !triggers.test(original)) throw new Error("???????? Windows ?? XML");
  const updated = original.replace(triggers, () => "<Triggers>" + trigger + "</Triggers>");
  if (taskEnabled(original) === desired) return updated;
  const state = "<Enabled>" + desired + "</Enabled>";
  return updated.replace(settings, (body) => enabled.test(body)
    ? body.replace(enabled, state) : body.replace(/<\/Settings>/i, state + "</Settings>"));
}

function windowsScheduleArgs(
  cronExpr: string,
  taskName: string,
  fallbackArgs: string[]
): WindowsSchedule {
  const fallback = (reason: string): WindowsSchedule => ({
    args: fallbackArgs,
    warning: `${taskName}: unrecognized cron expression "${cronExpr}" (${reason}); using fallback schedule ${fallbackArgs.join(" ")}`,
  });
  const parts = cronExpr.trim().split(/\s+/);
  if (parts.length !== 5) return fallback("expected 5 fields");
  const [min, hour, dom, mon, dow] = parts as [string, string, string, string, string];

  const hourStep = /^\*\/(\d+)$/.exec(hour);
  if (hourStep && /^\d+$/.test(min) && dom === "*" && mon === "*" && dow === "*") {
    const n = Number(hourStep[1]);
    const m = Number(min);
    if (n >= 1 && m >= 0 && m <= 59) {
      return { args: ["/SC", "HOURLY", "/MO", String(n), "/ST", `00:${pad2(m)}`] };
    }
    return fallback("invalid interval values");
  }

  if (/^\d+$/.test(min) && /^\d+$/.test(hour) && dom === "*" && mon === "*") {
    const m = Number(min);
    const h = Number(hour);
    if (m > 59 || h > 23) return fallback("minute/hour out of range");
    const st = `${pad2(h)}:${pad2(m)}`;
    if (dow === "*") return { args: ["/SC", "DAILY", "/ST", st] };
    if (/^\d+$/.test(dow)) {
      const d = Number(dow);
      if (d <= 7) {
        return { args: ["/SC", "WEEKLY", "/D", DOW_NAMES[d % 7]!.toUpperCase(), "/ST", st] };
      }
    }
    return fallback("unsupported day-of-week syntax");
  }
  return fallback("unsupported field syntax");
}

type SchtasksExec = NonNullable<SchedulerOptions["schtasksExec"]>;

function snapshotWindowsTask(schtasks: SchtasksExec, name: string, strict = false): string | undefined {
  let raw: string;
  try { raw = schtasks(["/Query", "/TN", name, "/XML"]).trim(); }
  catch (error) {
    // Do not interpret a failed XML export of an existing task as absence.
    try { schtasks(["/Query", "/TN", name]); }
    catch (queryError) {
      if (strict && !/cannot find|not found|does not exist|missing task|找不到|不存在/i.test(errMessage(queryError))) {
        // Localized schtasks diagnostics may not be in the child-process codepage.
        // An exact name in the CSV confirms that a failed detailed query is not absence.
        const listing = schtasks(["/Query", "/FO", "CSV", "/NH"]).trim();
        const rows = listing ? listing.split(/\r?\n/).filter(Boolean) : [];
        const names = rows.map((row) => /^"([^"\r\n]+)",/.exec(row)?.[1]);
        if (/permission|access is denied/i.test(errMessage(queryError)) || names.some((task) => !task || task.toLowerCase() === name.toLowerCase())) throw queryError;
      }
      return undefined;
    }
    throw new Error("Could not snapshot Windows task " + name + ": " + errMessage(error));
  }
  if (!raw && !strict) return undefined;
  if (!/<Task(?:\s|>)/.test(raw)) throw new Error("Invalid XML snapshot for Windows task " + name);
  return raw;
}

function decodeTaskXml(value: string): string {
  const names: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  return value.replace(/&(amp|lt|gt|quot|apos|#x[\da-f]+|#\d+);/gi, (full, entity: string) => {
    if (!entity.startsWith("#")) return names[entity] ?? full;
    const code = /^#x/i.test(entity) ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
  });
}

function legacyWindowsTasks(paths: EvolverPaths, schtasks: SchtasksExec): Map<string, string> {
  const home = windowsEvolverHome(paths);
  const matches = new Map<string, string>();
  if (home === null) return matches;
  for (const label of WINDOWS_TASK_LABELS) {
    const name = "\\AgentEvolver\\" + label;
    const xml = snapshotWindowsTask(schtasks, name);
    if (!xml) continue;
    for (const [, exec] of xml.matchAll(/<Exec(?:\s[^>]*)?>([\s\S]*?)<\/Exec>/gi)) {
      const argumentText = /<Arguments>([\s\S]*?)<\/Arguments>/i.exec(exec!)?.[1];
      const commandText = /<Command>([\s\S]*?)<\/Command>/i.exec(exec!)?.[1];
      // Task XML normally separates the executable and arguments. Also
      // recognize an older action that stores the invocation in Command.
      const words = [...decodeTaskXml(argumentText ?? commandText ?? "")
        .matchAll(/(?:[^\s"]+|"[^"]*")+/g)].map(([word]) => word.replaceAll('"', ""));
      let value: string | undefined;
      for (let i = 0; i < words.length; i++) {
        const word = words[i]!;
        if (word === "--evolver-home") value = words[i + 1];
        else if (word.startsWith("--evolver-home=")) value = word.slice("--evolver-home=".length);
      }
      if (value && path.win32.isAbsolute(value) && normalizeWindowsPath(value) === home) {
        matches.set(name, xml);
        break;
      }
      // A migrated legacy task no longer carries --evolver-home in Arguments;
      // ownership then follows the wrapper location inside this evolver home.
      const commandValue = decodeTaskXml(commandText ?? "").trim().replace(/^"(.*)"$/, "$1");
      if (isWscriptCommand(commandValue)) {
        const wrapper = wrapperInvocation(decodeTaskXml(argumentText ?? ""));
        const rel = wrapper ? path.win32.relative(home, normalizeWindowsPath(wrapper)) : "";
        if (rel && !rel.startsWith("..") && !path.win32.isAbsolute(rel)) {
          matches.set(name, xml);
          break;
        }
      }
    }
  }
  return matches;
}

function restoreWindowsTask(schtasks: SchtasksExec, name: string, xml: string): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-evolver-task-"));
  try {
    const file = path.join(dir, "task.xml");
    // schtasks exports a UTF-16 document. Keep declaration and bytes in agreement.
    const body = xml.replace(/^<\?xml[^?]*\?>\s*/i, "");
    const declaration = '<?xml version="1.0" encoding="UTF-16"?>\r\n';
    fs.writeFileSync(file, Buffer.from("\uFEFF" + declaration + body, "utf16le"));
    schtasks(["/Create", "/TN", name, "/XML", file, "/F"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function taskEnabled(xml: string): boolean {
  const settings = /<Settings\b[^>]*>([\s\S]*?)<\/Settings>/i.exec(xml)?.[1] ?? "";
  const enabled = /<Enabled\b[^>]*>\s*([^<]*?)\s*<\/Enabled>/i.exec(settings)?.[1]?.toLowerCase();
  if (enabled === undefined || enabled === "true" || enabled === "1") return true;
  if (enabled === "false" || enabled === "0") return false;
  throw new Error("无法确认 Windows 任务原有的启停状态");
}

const taskNodeRepair = "Use agent-evolver scheduler refresh-existing --backend windows-task to repair the task.";
const taskExecPattern = /<Exec(?:\s[^>]*)?>([\s\S]*?)<\/Exec>/gi;
const taskCommandPattern = /(<Command>)([\s\S]*?)(<\/Command>)/i;
const taskArgumentsPattern = /(<Arguments>)([\s\S]*?)(<\/Arguments>)/i;

function taskAction(xml: string): { command: string; argsText: string } | undefined {
  const actions = [...xml.matchAll(taskExecPattern)];
  const command = actions.length === 1 ? taskCommandPattern.exec(actions[0]![1]!)?.[2] : undefined;
  if (command === undefined) return undefined;
  const args = taskArgumentsPattern.exec(actions[0]![1]!)?.[2];
  return {
    command: decodeTaskXml(command).trim().replace(/^"(.*)"$/, "$1"),
    argsText: args === undefined ? "" : decodeTaskXml(args),
  };
}

/**
 * The node executable an action actually launches: the Command itself for the
 * legacy direct form, or the first token embedded in the generated wrapper.
 */
function taskActionNode(xml: string): { wrapper: boolean; nodePath: string | undefined } {
  const action = taskAction(xml);
  if (!action) return { wrapper: false, nodePath: undefined };
  if (!isWscriptCommand(action.command)) return { wrapper: false, nodePath: action.command };
  const wrapper = wrapperInvocation(action.argsText);
  const text = wrapper ? readSchedulerWrapper(wrapper) : undefined;
  const command = text ? schedulerWrapperCommand(text) : undefined;
  return { wrapper: true, nodePath: command ? commandTokens(command)[0]?.value : undefined };
}

function encodeTaskXml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function withWrapperAction(xml: string, wrapperPath: string): string {
  const wscript = windowsWscriptPath();
  const invocation = '//B //E:JScript "' + wrapperPath + '"';
  return xml.replace(taskExecPattern, (exec) => {
    const next = exec.replace(taskCommandPattern, (_m, start: string, previous: string, end: string) => {
      const quoted = decodeTaskXml(previous).trim().startsWith('"');
      return start + encodeTaskXml(quoted ? '"' + wscript + '"' : wscript) + end;
    });
    return taskArgumentsPattern.test(next)
      ? next.replace(taskArgumentsPattern, (_m, start: string, _previous: string, end: string) => start + encodeTaskXml(invocation) + end)
      : next.replace(/<\/Exec>/i, "<Arguments>" + encodeTaskXml(invocation) + "</Arguments></Exec>");
  });
}

function wrapperActionMatches(xml: string, wrapperPath: string, nodeExecPath: string, cliEntryPath: string): boolean {
  const action = taskAction(xml);
  if (!action || !isWscriptCommand(action.command)) return false;
  const invoked = wrapperInvocation(action.argsText);
  if (!invoked || normalizeWindowsPath(invoked) !== normalizeWindowsPath(wrapperPath)) return false;
  const text = readSchedulerWrapper(wrapperPath);
  const command = text ? schedulerWrapperCommand(text) : undefined;
  const tokens = command ? commandTokens(command) : [];
  return tokens.length >= 2 &&
    normalizeWindowsPath(tokens[0]!.value) === normalizeWindowsPath(nodeExecPath) &&
    normalizeWindowsPath(tokens[1]!.value) === normalizeWindowsPath(cliEntryPath);
}

/**
 * Upgrade one task action to the hidden wrapper launch. The existing CLI
 * argument tail is preserved verbatim (direct form: from Arguments; wrapper
 * form: from the embedded command line). A lost/corrupt wrapper falls back to
 * the canonical invocation supplied by the caller. Writes the wrapper file;
 * callers snapshot it beforehand so rollback can restore the exact bytes.
 */
function refreshTaskAction(xml: string, nodeExecPath: string, cliEntryPath: string, wrapperPath: string, fallbackArgsText: string): { xml: string; wrapperWritten: boolean } {
  const action = taskAction(xml);
  if (!action) throw new Error("Expected one Windows task Exec action with a Command");
  let commandLine: string | undefined;
  if (isWscriptCommand(action.command)) {
    const currentWrapper = wrapperInvocation(action.argsText);
    const text = currentWrapper ? readSchedulerWrapper(currentWrapper) : undefined;
    const embedded = text ? schedulerWrapperCommand(text) : undefined;
    const tokens = embedded ? commandTokens(embedded) : [];
    if (tokens.length >= 2 && path.win32.basename(tokens[1]!.value).toLowerCase() === "cli.js") {
      commandLine = '"' + nodeExecPath + '" "' + cliEntryPath + '"' + embedded!.slice(tokens[1]!.end);
    }
  } else {
    // Migrate the legacy direct-node action, keeping the existing argument
    // text intact when it already targets the managed core.
    const cliToken = /^(\s*)(?:"([^"]+)"|([^\s]+))/.exec(action.argsText);
    const oldCli = cliToken ? (cliToken[2] ?? cliToken[3] ?? "") : "";
    if (!oldCli || !(path.isAbsolute(oldCli) || path.win32.isAbsolute(oldCli)) ||
      path.win32.basename(oldCli).toLowerCase() !== "cli.js") {
      throw new Error("Cannot identify the existing agent-evolver CLI in Windows task Arguments");
    }
    commandLine = '"' + nodeExecPath + '" "' + cliEntryPath + '"' + action.argsText.slice(cliToken![0].length);
  }
  if (commandLine === undefined) commandLine = '"' + nodeExecPath + '" "' + cliEntryPath + '" ' + fallbackArgsText;
  const wrapperWritten = writeSchedulerWrapper(wrapperPath, commandLine);
  return { xml: withWrapperAction(xml, wrapperPath), wrapperWritten };
}

function installWindowsTask(
  config: EvolverConfig,
  paths: EvolverPaths,
  cliEntryPath: string,
  nodeExecPath: string,
  opts: SchedulerOptions | undefined,
  warnings: string[]
): SchedulerResult {
  const schtasks = requireExecutor(opts?.schtasksExec, defaultSchtasks, paths, opts, "schtasks");
  const names = windowsTaskNames(paths);
  const specs = [
    { name: names[0]!, args: "sync --quiet", cron: config.schedule.syncCron, fallback: ["/SC", "HOURLY", "/MO", "6"] },
    { name: names[1]!, args: "evolve --mode daily", cron: config.schedule.dailyEvolveCron, fallback: ["/SC", "DAILY", "/ST", "03:00"] },
    { name: names[2]!, args: "evolve --mode weekly", cron: config.schedule.weeklyEvolveCron, fallback: ["/SC", "WEEKLY", "/D", "SUN", "/ST", "04:00"] },
  ].map((spec, i) => ({ ...spec, kind: SCHEDULER_TASK_KINDS[i]! }));

  const before = new Map<string, string>();
  for (const { name } of specs) {
    const xml = snapshotWindowsTask(schtasks, name, Boolean(config.syncModel));
    if (xml) before.set(name, xml);
  }
  const legacy = legacyWindowsTasks(paths, schtasks);
  const refresh = opts?.refreshExisting === true;
  // A legacy task scoped to this home is already an entry. Update it in place in refresh mode.
  const selected = refresh ? specs.flatMap((spec, i) => {
    const legacyName = "\\AgentEvolver\\" + WINDOWS_TASK_LABELS[i];
    return [
      ...(selectedTask(config, spec.kind, before.has(spec.name), opts) && (before.has(spec.name) || !legacy.has(legacyName)) ? [spec] : []),
      ...(legacy.has(legacyName) && selectedTask(config, spec.kind, true, opts) ? [{ ...spec, name: legacyName }] : []),
    ];
  }) : specs.filter((spec) => selectedTask(config, spec.kind, before.has(spec.name), opts));
  if (refresh) for (const [name, xml] of legacy) before.set(name, xml);
  const retiredLegacy: string[] = [];
  const customHome = windowsEvolverHome(paths) !== null;
  const homeArg = customHome ? ' --evolver-home "' + paths.evolverHome + '"' : "";
  const registered: string[] = [];
  const attempted: string[] = [];
  const localWarnings: string[] = [];
  const filesWritten: string[] = [];
  const wrapperFiles = [...new Set(selected.map((spec) => windowsWrapperPath(paths, spec.kind)))];
  const wrapperSnapshot = snapshotSchedulerFiles(wrapperFiles);
  try {
    for (const name of refresh ? [] : legacy.keys()) {
      retiredLegacy.push(name);
      schtasks(["/Delete", "/TN", name, "/F"]);
    }
    for (const spec of selected) {
      const original = refresh ? before.get(spec.name) : undefined;
      const model = config.syncModel ? windowsModelSchedule(config, spec.kind, opts) : undefined;
      const wrapperPath = windowsWrapperPath(paths, spec.kind);
      const cliArgsText = spec.args + " " + SCHEDULER_TRIGGER.join(" ") + homeArg;
      if (original) {
        const enabled = opts?.taskChanges?.[spec.kind] ?? taskEnabled(original);
        const refreshed = refreshTaskAction(original, nodeExecPath, cliEntryPath, wrapperPath, cliArgsText);
        if (refreshed.wrapperWritten) filesWritten.push(wrapperPath);
        let updatedXml = refreshed.xml;
        if (model && (readWindowsCalendar(original) !== model.signature || taskEnabled(original) !== enabled)) {
          updatedXml = refreshTaskSchedule(updatedXml, model.xml, enabled);
        }
        if (updatedXml !== original) {
          attempted.push(spec.name);
          restoreWindowsTask(schtasks, spec.name, updatedXml);
          const actual = snapshotWindowsTask(schtasks, spec.name, Boolean(model));
          if (!actual || taskEnabled(actual) !== enabled ||
              !wrapperActionMatches(actual, wrapperPath, nodeExecPath, cliEntryPath) ||
              (model && readWindowsCalendar(actual) !== model.signature)) {
            throw new Error("Windows task action, trigger or enabled state did not match after refresh: " + spec.name);
          }
        }
      } else {
        const schedule: WindowsSchedule = model ?? windowsScheduleArgs(spec.cron, spec.name, spec.fallback);
        if (schedule.warning) localWarnings.push(schedule.warning);
        if (writeSchedulerWrapper(wrapperPath, '"' + nodeExecPath + '" "' + cliEntryPath + '" ' + cliArgsText)) {
          filesWritten.push(wrapperPath);
        }
        const tr = '"' + windowsWscriptPath() + '" //B //E:JScript "' + wrapperPath + '"';
        attempted.push(spec.name);
        schtasks(["/Create", "/TN", spec.name, ...schedule.args, "/TR", tr, "/F"]);
        registered.push(spec.name);
        continue;
      }
      registered.push(spec.name);
    }
  } catch (err) {
    schedulerRollback("schtasks /Create failed", err, (attempt) => {
      // Restore wrapper bytes before task XML so a restored action never points
      // at a half-upgraded wrapper.
      for (const file of wrapperFiles) attempt(() => restoreSchedulerFile(file, wrapperSnapshot.get(file)));
      for (const name of attempted) {
        const xml = before.get(name);
        if (xml !== undefined) {
          attempt(() => restoreWindowsTask(schtasks, name, xml));
        } else if (registered.includes(name)) {
          attempt(() => schtasks(["/Delete", "/TN", name, "/F"]));
        }
      }
      for (const name of retiredLegacy) attempt(() => restoreWindowsTask(schtasks, name, legacy.get(name)!));
    });
  }

  warnings.push(...localWarnings);
  return {
    backend: "windows-task",
    filesWritten,
    cronLines: [],
    warnings,
    tasks: registered,
  };
}

export const windowsAdapter = {
  backend: "windows-task",
  install: installWindowsTask,
  expectedSchedule(config, kind, { opts }) { return windowsModelSchedule(config, kind, opts).signature; },
  inspectTasks({ paths, opts }) {
    const execute = requireExecutor(opts?.schtasksExec, defaultSchtasks, paths, opts, "schtasks");
    const legacy = legacyWindowsTasks(paths, execute);
    let expected: string | undefined;
    let nodeError: string | undefined;
    return windowsTaskNames(paths).flatMap((name, i) => {
      const oldName = "\\AgentEvolver\\" + WINDOWS_TASK_LABELS[i];
      return [[name, snapshotWindowsTask(execute, name, true)], [oldName, legacy.get(oldName)]]
        .flatMap(([task, xml]) => {
          if (!xml) return [];
          if (!expected && !nodeError) {
            try { expected = resolveStandaloneNode(paths.evolverHome); }
            catch (error) { nodeError = errMessage(error); }
          }
          const { wrapper, nodePath } = taskActionNode(xml);
          const actionError = expected && nodePath && path.win32.isAbsolute(nodePath) && normalizeWindowsPath(nodePath) === normalizeWindowsPath(expected)
            ? undefined : task + (wrapper ? ": unhealthy hidden-launch wrapper " : ": unhealthy command ") + (nodePath ?? "(unreadable)") +
              (expected ? "; expected standalone Node " + expected : "; " + nodeError) + ". " + taskNodeRepair;
          return [{ kind: SCHEDULER_TASK_KINDS[i]!, name: task!, enabled: taskEnabled(xml), schedule: readWindowsCalendar(xml), actionError }];
        });
    });
  },
  probe({ paths, opts }) {
    requireExecutor(opts?.schtasksExec, defaultSchtasks, paths, opts, "schtasks")(["/Query", "/FO", "CSV", "/NH"]);
  },
  uninstall({ paths, opts, platform, allowHost }, { removedTasks }) {
    const schtasks = opts?.schtasksExec ?? (allowHost ? defaultSchtasks : undefined);
    if ((isWindows(platform) || Boolean(opts?.schtasksExec)) && schtasks) {
      const names = windowsTaskNames(paths);
      try { names.push(...legacyWindowsTasks(paths, schtasks).keys()); }
      catch { /* Unknown legacy ownership: leave those tasks untouched. */ }
      for (const name of names) {
        try {
          schtasks(["/Delete", "/TN", name, "/F"]);
          removedTasks.push(name);
        } catch {
          // task absent or schtasks unavailable
        }
      }
      for (const kind of SCHEDULER_TASK_KINDS) {
        const file = windowsWrapperPath(paths, kind);
        // Only generated wrappers carry the marker; user files stay untouched.
        if (readSchedulerWrapper(file) !== undefined) {
          try { fs.rmSync(file, { force: true }); } catch { /* best effort */ }
        }
      }
    }
  },
  inspect(_config, { paths, opts, platform, allowHost }, details) {
    if (!isWindows(platform) && !opts?.schtasksExec) return null;
    const schtasks = opts?.schtasksExec ?? (allowHost ? defaultSchtasks : undefined);
    if (!schtasks) return null;
    let found = 0;
    let valid = 0;
    let expected: string | undefined;
    let nodeError: string | undefined;
    const names = windowsTaskNames(paths);
    for (const name of names) {
      let xml: string | undefined;
      try { xml = snapshotWindowsTask(schtasks, name); }
      catch (error) { details.push(name + ": " + errMessage(error) + ". " + taskNodeRepair); }
      if (!xml) {
        details.push(name + ": not registered or XML unavailable");
        continue;
      }
      found++;
      if (!expected && !nodeError) {
        try { expected = resolveStandaloneNode(paths.evolverHome); }
        catch (error) { nodeError = errMessage(error); }
      }
      const { wrapper, nodePath } = taskActionNode(xml);
      if (expected && nodePath && path.win32.isAbsolute(nodePath) &&
          normalizeWindowsPath(nodePath) === normalizeWindowsPath(expected)) {
        valid++;
        details.push(name + ": registered, standalone Node " + nodePath + (wrapper ? " (hidden wrapper)" : ""));
      } else {
        details.push(name + (wrapper ? ": unhealthy hidden-launch wrapper " : ": unhealthy command ") + (nodePath ?? "(unreadable)") +
          (expected ? "; expected standalone Node " + expected : "; " + nodeError) + ". " + taskNodeRepair);
      }
    }
    const legacy = legacyWindowsTasks(paths, schtasks);
    if (found === 0 && legacy.size === 0) return null;
    for (const name of legacy.keys()) {
      details.push(name + (found > 0 ? ": duplicate legacy task for this evolver home" : ": legacy task requires migration"));
    }
    return { ok: valid === names.length && legacy.size === 0, backend: "windows-task", details, invalidAction: valid < found };
  },
} satisfies SchedulerAdapter;
