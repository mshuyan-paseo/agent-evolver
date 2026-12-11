/**
 * fix-r6-20261211 F1 — EV-D1 / EV-L2 / EV-L1 regression boundaries.
 *
 * EV-D1: the core cmd.exe fallback must use the verified double-layer batch
 * escape (escape(escape(quoteNative(arg)))) so both the `cmd /d /s /c` parse
 * and the batch wrapper's `%*` re-parse keep hostile argv literal.
 * EV-L1: systemd ExecStart=/Environment= values must escape % " and \ per
 * systemd.unit syntax (%% specifier escape plus C-style \" and \\).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { createDefaultConfig } from "../dist/config.js";
import { buildRunnerCliInvocation } from "../dist/evolve/runners.js";
import { resolvePaths } from "../dist/paths.js";
import { execCliSync, planCliInvocation, quoteWindowsCmdArg } from "../dist/utils/proc.js";
import { buildSchedulerUnits } from "../dist/sync/scheduler.js";

// Reference algorithm locked by COMMON-R6 and the deep-audit EV-D1 probe:
// the verified plugin transport (paseo-plugin/server/cli-process.ts batchLine).
const CMD_META = /[()[\]%!^"\x60<>&|;, *?\t]/g;
const escapeOnce = (value: string) => value.replace(CMD_META, "^$&");
const quoteNative = (value: string) =>
  '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1") + '"';
const doubleEscaped = (value: string) => escapeOnce(escapeOnce(quoteNative(value)));

const HOSTILE_ARGV = [
  'x"y & echo INJECTED',
  'x"y | echo INJECTED',
  'quote"inside',
  "a|b",
  "%PATH% ! ^ & | < >",
  'literal "quote"',
  "trailing \\",
  "",
  "two words",
  "plain",
  "示例",
];

function tempDir(t: TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function write(file: string, contents: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents, "utf8");
  return file;
}

test("quoteWindowsCmdArg applies the verified double-layer batch escape", () => {
  // Hand-computed literal: "a|b" -> ^"a^|b^" -> ^^^"a^^^|b^^^".
  assert.equal(quoteWindowsCmdArg("a|b"), '^^^"a^^^|b^^^"');
  for (const payload of HOSTILE_ARGV) {
    assert.equal(quoteWindowsCmdArg(payload), doubleEscaped(payload), JSON.stringify(payload));
  }
  assert.throws(() => quoteWindowsCmdArg("a\nb"), /NUL or line breaks/);
  assert.throws(() => quoteWindowsCmdArg("a\0b"), /NUL or line breaks/);
});

test("planCliInvocation builds the double-escaped cmd payload and keeps the 8000 limit", (t) => {
  const dir = tempDir(t, "evolver-r6-plan-");
  const wrapper = write(path.join(dir, "plain.cmd"), "@echo off\r\nrem non-npm wrapper\r\n");
  const args = ['x"y & echo INJECTED', "a|b"];
  const plan = planCliInvocation(wrapper, args, undefined, "win32");
  assert.equal(plan.viaShell, true);
  assert.equal(plan.command, process.env.ComSpec || "cmd.exe");
  const expectedLine = '"' + [escapeOnce(wrapper), ...args.map(doubleEscaped)].join(" ") + '"';
  assert.deepEqual(plan.args, ["/d", "/s", "/c", expectedLine]);
  assert.throws(() => planCliInvocation(wrapper, ["x".repeat(8100)], undefined, "win32"), /batch command-line limit/);
  assert.throws(() => planCliInvocation(wrapper, ["a\nb"], undefined, "win32"), /NUL or line breaks/);
});

test("real cmd.exe delivers hostile argv intact through a non-standard .cmd wrapper", { skip: process.platform !== "win32" ? "real cmd.exe round-trip requires Windows" : false }, (t) => {
  const dir = tempDir(t, "evolver-r6-cmd-");
  write(path.join(dir, "echo-argv.cjs"), "console.log(JSON.stringify(process.argv.slice(2)));\n");
  // Non-standard wrapper: the full node path defeats npm-shim unwrapping, so
  // the transport must go through cmd.exe and the batch %* re-parse.
  const wrapper = write(path.join(dir, "plain wrapper.cmd"),
    '@echo off\r\n"' + process.execPath + '" "%~dp0echo-argv.cjs" %*\r\n');
  const cases = [
    ['x"y & echo INJECTED'],
    ['x"y | echo INJECTED'],
    ['quote"inside', "a|b"],
    HOSTILE_ARGV,
  ];
  for (const argv of cases) {
    const stdout = execCliSync(wrapper, argv);
    assert.deepEqual(JSON.parse(stdout), argv, JSON.stringify(argv));
    assert.ok(!stdout.includes("INJECTED\n"), "a payload executed as a command: " + stdout);
  }
});

test("antigravity-cli keeps the verified argv contract without a guessed stdin flag", () => {
  // agy --help documents -p/--print and --input-format stream-json (which
  // requires stream-json output); no plain-text stdin contract is verified,
  // so the prompt stays in argv behind the double escape and the 8000 cap.
  const prompt = 'x"y & echo INJECTED';
  const invocation = buildRunnerCliInvocation({ adapter: "antigravity-cli", model: "default", timeoutSeconds: 5 }, prompt, path.join(os.tmpdir(), "work"))!;
  assert.equal(invocation.command, "agy");
  assert.equal(invocation.windowsPrompt.stdinArgs, undefined);
  assert.equal(invocation.args[0], "-p");
  assert.equal(invocation.args[1], prompt);
});

// systemd unit escaping oracle (systemd.syntax: %% for a literal percent,
// C-style \" and \\ inside quoted ExecStart/Environment segments).
const systemdEscape = (value: string) =>
  value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%");

test("systemd units escape %, quotes and backslashes in ExecStart and Environment", (t) => {
  const dir = tempDir(t, "evolver-r6-systemd-");
  const base = resolvePaths({ homeDir: dir, evolverHome: path.join(dir, "state") });
  const config = createDefaultConfig(base, { detectRunner: false });
  const homeDir = "/home/demo user";
  const evolverHome = '/home/demo user/%state"dir\\x';
  const paths = { ...base, homeDir, evolverHome };
  const nodeExecPath = "/opt/node %/bin/node";
  const cliEntryPath = '/opt/cli "x"/cli.js';
  const units = buildSchedulerUnits(config, paths, cliEntryPath, [], nodeExecPath);
  assert.equal(units.length, 3);
  const expectedPath = [...new Set([
    "/opt/node %/bin", homeDir + "/.local/bin",
    "/usr/local/sbin", "/usr/local/bin", "/usr/sbin", "/usr/bin", "/sbin", "/bin",
  ])].join(":");
  for (const unit of units) {
    assert.ok(unit.service.includes(`ExecStart="${systemdEscape(nodeExecPath)}" "${systemdEscape(cliEntryPath)}" `), unit.service);
    assert.ok(unit.service.includes(`Environment="AGENT_EVOLVER_HOME=${systemdEscape(evolverHome)}"`), unit.service);
    assert.ok(unit.service.includes(`Environment="AGENT_EVOLVER_TEST_HOME=${systemdEscape(homeDir)}"`), unit.service);
    assert.ok(unit.service.includes(`Environment="PATH=${systemdEscape(expectedPath)}"`), unit.service);
    assert.ok(unit.service.includes('Environment="TZ=Asia/Shanghai"'), unit.service);
    // No raw specifier or unescaped quote may survive in the dynamic lines.
    const execLine = unit.service.split("\n").find((line) => line.startsWith("ExecStart="))!;
    assert.ok(!/(?<!%)%(?!%)/.test(execLine), execLine);
    assert.ok(!execLine.includes('"/opt/cli "x"'), execLine);
  }
});

test("systemd units keep the plain ExecStart shape for ordinary paths", (t) => {
  const dir = tempDir(t, "evolver-r6-systemd-plain-");
  const paths = resolvePaths({ homeDir: dir, evolverHome: path.join(dir, "state") });
  const config = createDefaultConfig(paths, { detectRunner: false });
  const units = buildSchedulerUnits(config, paths, "/opt/agent-evolver/cli.js", [], "/usr/bin/node");
  for (const unit of units) {
    assert.ok(unit.service.includes('ExecStart="/usr/bin/node" "/opt/agent-evolver/cli.js" '), unit.service);
  }
});
