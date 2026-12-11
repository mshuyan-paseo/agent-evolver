/**
 * fix-r6-20261211 F1 — EV-D1 / EV-L1 / P4-2 / P4-3 regression boundaries.
 *
 * P4-2 (R1-B2): the shared cmd argv constructor fixes /d /s /v:off /c, rejects
 * any '!' (delayed expansion cannot be safely escaped through a batch wrapper),
 * and a viaShell prompt without stdinArgs is refused. Real cmd.exe round-trips
 * cover plain and `setlocal EnableDelayedExpansion` wrappers under both /v:off
 * and /v:on for non-'!' hostile arguments; '!' arguments must be REJECTED.
 * P4-3 (R1-S1): ExecStart escapes $→$$; Environment keeps $ literal; both refuse
 * newlines. Oracles are hard-coded, independent of the implementation.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { createDefaultConfig } from "../dist/config.js";
import { buildRunnerCliInvocation } from "../dist/evolve/runners.js";
import { resolvePaths } from "../dist/paths.js";
import { execCliSync, planCliInvocation, quoteWindowsCmdArg } from "../dist/utils/proc.js";
import { CMD_SWITCHES, windowsBatchLine, windowsCmdInvocation } from "../dist/utils/windows-batch.mjs";
import { buildSchedulerUnits } from "../dist/sync/scheduler.js";
import { systemdExecEscape, systemdUnitEscape } from "../dist/sync/scheduler/shared.js";

const CMD_META = /[()[\]%!^"\x60<>&|;, *?\t]/g;
const escapeOnce = (value: string) => value.replace(CMD_META, "^$&");
const quoteNative = (value: string) =>
  '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1") + '"';
const doubleEscaped = (value: string) => escapeOnce(escapeOnce(quoteNative(value)));

// Hostile arguments WITHOUT '!' — these must survive every delayed-expansion
// combination byte-for-byte. '!' arguments are rejected separately (P4-2).
const HOSTILE_NO_BANG = [
  'x"y & echo INJECTED',
  'x"y | echo INJECTED',
  'quote"inside',
  "a|b",
  "%PATH% ^ & | < > ( ) , ;",
  "%PROBE_SECRET% ^ & | < > ( ) , ;",
  'literal "quote"',
  "trailing \\",
  "trailing \\\\",
  "",
  "two words",
  "plain",
  "示例",
  "emoji 🚀",
  "a&b|c^d%e<f>g(h)i,j;k l\tn",
  "%%", "^^", "a=b;c,d", "'@`", "*?",
];
const BANG_ARGS = ["!", "!!", "!PROBE_SECRET!", "^!", "^^!", "Hello!", "if a != b, then", "x!y!z", "!important"];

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
  assert.equal(quoteWindowsCmdArg("a|b"), '^^^"a^^^|b^^^"');
  for (const payload of HOSTILE_NO_BANG) {
    assert.equal(quoteWindowsCmdArg(payload), doubleEscaped(payload), JSON.stringify(payload));
  }
  assert.throws(() => quoteWindowsCmdArg("a\nb"), /NUL or line breaks/);
  assert.throws(() => quoteWindowsCmdArg("a\0b"), /NUL or line breaks/);
});

test("P4-2 cmd argv constructor fixes /d /s /v:off /c and rejects '!'", () => {
  assert.deepEqual(CMD_SWITCHES, ["/d", "/s", "/v:off", "/c"]);
  const argv = windowsCmdInvocation("C:\\tools\\x.cmd", ["a|b"]);
  assert.deepEqual(argv.slice(0, 4), ["/d", "/s", "/v:off", "/c"]);
  assert.equal(argv[4], windowsBatchLine("C:\\tools\\x.cmd", ["a|b"]));
  for (const bang of BANG_ARGS) {
    assert.throws(() => windowsCmdInvocation("C:\\tools\\x.cmd", [bang]), /cannot contain '!'/);
    assert.throws(() => windowsBatchLine("C:\\tools\\x.cmd", [bang]), /cannot contain '!'/);
  }
  assert.throws(() => windowsCmdInvocation("C:\\tools\\!.cmd", ["ok"]), /cannot contain '!'/);
  assert.throws(() => windowsCmdInvocation("C:\\tools\\x.cmd", ["x".repeat(8100)]), /batch command-line limit/);
});

test("P4-2 planCliInvocation uses the shared flags and refuses a viaShell prompt without stdinArgs", (t) => {
  const dir = tempDir(t, "evolver-r6-plan-");
  const wrapper = write(path.join(dir, "plain.cmd"), "@echo off\r\nrem non-npm wrapper\r\n");
  const plan = planCliInvocation(wrapper, ["a|b"], undefined, "win32");
  assert.equal(plan.viaShell, true);
  assert.deepEqual(plan.args.slice(0, 4), ["/d", "/s", "/v:off", "/c"]);
  assert.equal(plan.args[4], windowsBatchLine(wrapper, ["a|b"]));
  // A prompt with no stdinArgs must NOT stay in argv on the batch path.
  assert.throws(() => planCliInvocation(wrapper, ["-p", "prompt"], { text: "prompt" }, "win32"),
    /cannot be passed safely through a Windows batch wrapper/);
  // With stdinArgs the prompt routes to stdin and argv carries only stdinArgs.
  const stdinPlan = planCliInvocation(wrapper, ["-p", "prompt"], { text: "prompt", stdinArgs: ["-p", "-"] }, "win32");
  assert.equal(stdinPlan.input, "prompt");
  assert.deepEqual(stdinPlan.args.slice(4), [windowsBatchLine(wrapper, ["-p", "-"])]);
  assert.throws(() => planCliInvocation(wrapper, ["a!b"], undefined, "win32"), /cannot contain '!'/);
});

test("P4-2 real cmd.exe: non-'!' hostile argv is byte-identical across plain/delayed wrappers and /v:off|on", { skip: process.platform !== "win32" ? "real cmd.exe round-trip requires Windows" : false }, (t) => {
  const dir = tempDir(t, "evolver-r6-cmd-");
  const echo = write(path.join(dir, "echo-argv.cjs"), "console.log(JSON.stringify(process.argv.slice(2)));\n");
  const COMS = process.env.ComSpec || "cmd.exe";
  const env = { ...process.env, PROBE_SECRET: "EXPANDED-LEAK" };
  const variants = [
    { name: "plain-off", delayed: false, wrapperDelayed: false },
    { name: "plain-on", delayed: true, wrapperDelayed: false },
    { name: "delayed-off", delayed: false, wrapperDelayed: true },
    { name: "delayed-on", delayed: true, wrapperDelayed: true },
  ];
  for (const variant of variants) {
    const wrapperDir = path.join(dir, variant.name);
    const wrapper = write(path.join(wrapperDir, "plain wrapper.cmd"), [
      "@echo off",
      ...(variant.wrapperDelayed ? ["setlocal EnableDelayedExpansion"] : []),
      `"${process.execPath}" "%~dp0echo-argv.cjs" %*`,
      "",
    ].join("\r\n"));
    fs.copyFileSync(echo, path.join(wrapperDir, "echo-argv.cjs"));
    const switches = variant.delayed ? ["/d", "/s", "/v:on", "/c"] : ["/d", "/s", "/v:off", "/c"];
    for (const args of [HOSTILE_NO_BANG, ['quote"inside', "a|b"], ["%PROBE_SECRET%", "&", "|", '"', "\\", " "]]) {
      const line = windowsBatchLine(wrapper, args);
      const r = spawnSync(COMS, [...switches, line], { encoding: "utf8", windowsHide: true, windowsVerbatimArguments: true, env, timeout: 30000 });
      assert.equal(r.status, 0, variant.name + " " + JSON.stringify(args) + " stderr=" + r.stderr);
      assert.deepEqual(JSON.parse(r.stdout.trim()), args, variant.name + " " + JSON.stringify(args));
    }
  }
});

test("P4-2 real cmd.exe transport rejects '!' arguments instead of rewriting them", { skip: process.platform !== "win32" ? "requires Windows" : false }, (t) => {
  const dir = tempDir(t, "evolver-r6-cmd-bang-");
  write(path.join(dir, "echo-argv.cjs"), "console.log(JSON.stringify(process.argv.slice(2)));\n");
  const wrapper = write(path.join(dir, "plain wrapper.cmd"),
    '@echo off\r\n"' + process.execPath + '" "%~dp0echo-argv.cjs" %*\r\n');
  for (const bang of BANG_ARGS) {
    assert.throws(() => execCliSync(wrapper, [bang]), /cannot contain '!'/, JSON.stringify(bang));
  }
});

test("antigravity-cli keeps the verified argv contract (no plain-text stdin) and fails closed on the batch path", () => {
  const prompt = 'x"y & echo INJECTED';
  const invocation = buildRunnerCliInvocation({ adapter: "antigravity-cli", model: "default", timeoutSeconds: 5 }, prompt, path.join(os.tmpdir(), "work"))!;
  assert.equal(invocation.command, "agy");
  assert.equal(invocation.windowsPrompt.stdinArgs, undefined);
  assert.equal(invocation.args[0], "-p");
  assert.equal(invocation.args[1], prompt);
  // agy --help documents only stream-json stdin (requires stream-json output);
  // no compatible plain-text stdin, so the batch fallback must refuse the prompt.
  assert.throws(() => planCliInvocation("fixture.cmd", invocation.args, invocation.windowsPrompt, "win32"),
    /cannot be passed safely through a Windows batch wrapper/);
});

// P4-3: hard-coded oracles, independent of the implementation.
test("P4-3 systemd ExecStart escapes $→$$ while Environment keeps $ literal; both refuse newlines", () => {
  assert.equal(systemdExecEscape("/opt/node/$HOME/bin/node"), "/opt/node/$$HOME/bin/node");
  assert.equal(systemdExecEscape('/opt/cli/${USER}/x"y\\z%w'), '/opt/cli/$${USER}/x\\"y\\\\z%%w');
  assert.equal(systemdUnitEscape("/home/u/$USER/data"), "/home/u/$USER/data");
  assert.equal(systemdUnitEscape('/home/u/%state"dir\\x'), '/home/u/%%state\\"dir\\\\x');
  assert.throws(() => systemdExecEscape("/opt/a\nb"), /line breaks/);
  assert.throws(() => systemdUnitEscape("/home/a\r\nb"), /line breaks/);
});

test("P4-3 buildSchedulerUnits applies context-split escaping with hard-coded expectations", (t) => {
  const dir = tempDir(t, "evolver-r6-systemd-");
  const base = resolvePaths({ homeDir: dir, evolverHome: path.join(dir, "state") });
  const config = createDefaultConfig(base, { detectRunner: false });
  const paths = { ...base, homeDir: "/home/demo user", evolverHome: '/home/demo user/%state"dir\\x' };
  const units = buildSchedulerUnits(config, paths, '/opt/cli/$USER/cli.js', [], "/opt/node/$HOME/bin/node");
  assert.equal(units.length, 3);
  for (const unit of units) {
    assert.ok(unit.service.includes('ExecStart="/opt/node/$$HOME/bin/node" "/opt/cli/$$USER/cli.js" '), unit.service);
    assert.ok(unit.service.includes('Environment="AGENT_EVOLVER_HOME=/home/demo user/%%state\\"dir\\\\x"'), unit.service);
    assert.ok(unit.service.includes('Environment="AGENT_EVOLVER_TEST_HOME=/home/demo user"'), unit.service);
    assert.ok(unit.service.includes('Environment="PATH=/opt/node/$HOME/bin:/home/demo user/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"'), unit.service);
    assert.ok(unit.service.includes('Environment="TZ=Asia/Shanghai"'), unit.service);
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
