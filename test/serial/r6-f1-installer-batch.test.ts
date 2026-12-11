/**
 * fix-r6-20261211 F1 — EV-L2: the installer's Windows batch transport shares
 * the EV-D1 root cause and must reuse the same double-escape helper.
 * Integration regression guard: a source directory whose name contains cmd
 * metacharacters (& % ^) must reach `paseo plugin install` byte-for-byte
 * through the non-standard .cmd wrapper (cmd /c parse + batch %* re-parse).
 * The stable RED for the shared root cause lives in
 * test/r6-f1-escape-boundaries.test.ts: real Windows paths cannot carry the
 * quote character that triggers injection, so this guard passes on baseline
 * and must stay green after the helper reuse (see red.txt analysis).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const repo = path.resolve(import.meta.dirname, "..", "..");
const scripts = path.join(repo, "scripts");
const bundled = path.join(repo, "assets", "starter-pack");
const spawnTimeoutMs = 60_000;

test("installer batch transport delivers a hostile source path to paseo intact", { skip: process.platform !== "win32" ? "Windows batch transport only" : false }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-r6-installer-"));
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync(root)), fs.realpathSync(os.tmpdir()));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const home = path.join(root, "isolated home");
  const evolverHome = path.join(home, ".agent-evolver");
  const localAppData = path.join(home, "AppData", "Local");
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  const global = path.join(root, "empty-gitconfig");
  fs.writeFileSync(global, "");
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
    AGENT_EVOLVER_TEST_HOME: home, AGENT_EVOLVER_HOME: evolverHome,
    GIT_CONFIG_GLOBAL: global, GIT_CONFIG_NOSYSTEM: "1", GIT_TEMPLATE_DIR: "", LOCALAPPDATA: localAppData,
    npm_config_offline: "true",
  };

  // Prebuilt source fixture whose directory name carries cmd metacharacters.
  const source = path.join(root, "read only & %PATH% ^ source");
  fs.mkdirSync(path.join(source, "dist"), { recursive: true });
  fs.cpSync(bundled, path.join(source, "assets", "starter-pack"), { recursive: true });
  fs.writeFileSync(path.join(source, "package.json"), JSON.stringify({ name: "agent-evolver", type: "module", version: "0.9.0" }) + "\n");
  fs.writeFileSync(path.join(source, "dist", "cli.js"), [
    'const args = process.argv.slice(2);',
    'if (args[0] === "init") console.log(JSON.stringify({ ok: true, doctor: { ok: true } }));',
    'else console.log(JSON.stringify({ ok: true }));',
  ].join("\n") + "\n");
  const localPlugin = path.join(source, "paseo-plugin");
  fs.mkdirSync(localPlugin);
  fs.writeFileSync(path.join(localPlugin, "paseo-plugin.json"), '{"id":"agent-evolver"}\n');

  const mockBin = path.join(root, "mock bin");
  fs.mkdirSync(mockBin);
  const commandLog = path.join(root, "paseo-commands.jsonl");
  const fake = path.join(mockBin, "fake-paseo.mjs");
  fs.writeFileSync(fake, [
    'import fs from "node:fs";',
    'const args = process.argv.slice(2);',
    'const log = process.env.INSTALL_TEST_PASEO_LOG;',
    'const state = log + ".installed";',
    'fs.appendFileSync(log, JSON.stringify(args) + "\\n");',
    'if (args[1] === "install") fs.writeFileSync(state, "");',
    'if (args[1] === "ls" && fs.existsSync(state)) console.log("agent-evolver");',
  ].join("\n"));
  // Non-standard wrapper: the full node path defeats npm-shim unwrapping.
  fs.writeFileSync(path.join(mockBin, "paseo.cmd"),
    '@echo off\r\n"' + process.execPath + '" "%~dp0fake-paseo.mjs" %*\r\n', { mode: 0o755 });
  const safeBasePath = (process.env.PATH ?? "")
    .split(path.delimiter)
    .map((dir) => dir.replace(/^"(.*)"$/, "$1"))
    .filter((dir) => dir && !["paseo", "paseo.cmd", "paseo.bat", "paseo.exe", "paseo.com"].some((name) => fs.existsSync(path.join(dir, name))))
    .join(path.delimiter);

  const result = spawnSync(process.execPath, [
    path.join(scripts, "install.mjs"), "--json", "--with-paseo", "--evolver-home", evolverHome,
    "--source", source, "--no-scheduler", "--no-shim", "--no-seed-pack", "--no-sync",
  ], {
    cwd: root,
    env: { ...env, PATH: mockBin + (safeBasePath ? path.delimiter + safeBasePath : ""), INSTALL_TEST_PASEO_LOG: commandLog },
    encoding: "utf8", windowsHide: true, timeout: spawnTimeoutMs,
  });
  assert.equal(result.status, 0, [result.error?.message, result.stdout, result.stderr].filter(Boolean).join("\n"));
  const installed = JSON.parse(result.stdout);
  assert.equal(installed.ok, true, result.stdout);
  const commands = fs.readFileSync(commandLog, "utf8").trim().split("\n").map((line) => JSON.parse(line) as string[]);
  assert.deepEqual(commands.map((args) => args[1]), ["ls", "install", "reload", "ls"]);
  assert.deepEqual(commands[1], ["plugin", "install", "--id", "agent-evolver", localPlugin]);
});
