import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { execCliSync, findExecutable } from "../dist/utils/proc.js";

// R3 F1 item 1: a scheduled-task process can inherit a Windows PATH whose
// entries still contain literal %VAR% placeholders (REG_SZ user Path).
// findExecutable must expand them single-pass against the supplied env.

function fixture(t: TestContext): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "agent-evolver-r3f1-path-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

function write(file: string, contents: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents, "utf8");
  return file;
}

test("findExecutable expands %VAR% PATH entries single-pass on Windows, including quoted entries", (t) => {
  const home = fixture(t);
  const exe = write(path.join(home, "agy", "bin", "agy.cmd"), "@echo off\r\n");
  const entry = "%LOCALAPPDATA%" + path.sep + "agy" + path.sep + "bin";
  const env = { LOCALAPPDATA: home };
  const opts = { platform: "win32" as const, env, pathExt: ".CMD" };
  assert.equal(findExecutable("agy", { ...opts, pathEnv: entry })?.toLowerCase(), exe.toLowerCase());
  // A quoted entry is expanded first, then unquoted.
  assert.equal(findExecutable("agy", { ...opts, pathEnv: '"' + entry + '"' })?.toLowerCase(), exe.toLowerCase());
  // Windows env lookup is case-insensitive.
  assert.equal(
    findExecutable("agy", { ...opts, pathEnv: entry, env: { localappdata: home } })?.toLowerCase(),
    exe.toLowerCase(),
  );
  // Missing variables stay literal instead of dropping the entry. An explicit
  // empty env keeps this independent of the host's real LOCALAPPDATA.
  const literal = write(path.join(home, "%LOCALAPPDATA%", "bin", "tool.cmd"), "@echo off\r\n");
  assert.equal(
    findExecutable("tool", { platform: "win32", pathEnv: path.join(home, "%LOCALAPPDATA%", "bin"), pathExt: ".CMD", env: {} })?.toLowerCase(),
    literal.toLowerCase(),
  );
});

test("findExecutable expansion is single-pass: values containing %VAR% are not re-expanded and cycles terminate", (t) => {
  const home = fixture(t);
  const literalExe = write(path.join(home, "%B%", "bin", "agy.cmd"), "@echo off\r\n");
  const recursiveExe = write(path.join(home, "real", "bin", "agy.cmd"), "@echo off\r\n");
  const found = findExecutable("agy", {
    platform: "win32",
    pathEnv: "%A%" + path.sep + "bin",
    env: { A: path.join(home, "%B%"), B: path.join(home, "real") },
    pathExt: ".CMD",
  });
  assert.equal(found?.toLowerCase(), literalExe.toLowerCase());
  assert.notEqual(found?.toLowerCase(), recursiveExe.toLowerCase());
  // A self-referential value must not loop; the literal directory does not exist.
  assert.equal(findExecutable("agy", {
    platform: "win32",
    pathEnv: "%A%" + path.sep + "bin",
    env: { A: "%A%" },
    pathExt: ".CMD",
  }), null);
});

test("non-Windows platforms never expand %VAR% PATH entries", (t) => {
  const home = fixture(t);
  // The literal directory exists; the expanded target also exists with an
  // executable file, so expanding on Linux would wrongly find the other one.
  const literalExe = write(path.join(home, "%LOCALAPPDATA%", "bin", "tool"), "#!/bin/sh\nexit 0\n");
  const expandedExe = write(path.join(home, "expanded", "bin", "tool"), "#!/bin/sh\nexit 0\n");
  const pathEnv = path.join(home, "%LOCALAPPDATA%", "bin");
  const env = { LOCALAPPDATA: path.join(home, "expanded") };
  if (process.platform !== "win32") {
    fs.chmodSync(literalExe, 0o755);
    fs.chmodSync(expandedExe, 0o755);
    assert.equal(findExecutable("tool", { platform: "linux", pathEnv, env }), literalExe);
  } else {
    // A Windows host cannot exercise the POSIX executable-bit branch with real
    // files (stat never reports 0o111); the discriminating assertion above runs
    // on POSIX hosts. Here we only assert the lookup does not crash or expand
    // into the Windows-style candidate set.
    assert.equal(findExecutable("tool", { platform: "linux", pathEnv, env }), null);
  }
});

test("findExecutable reads PATHEXT from the supplied env, not only process.env", (t) => {
  const home = fixture(t);
  const exe = write(path.join(home, "bin", "agy.r3f1"), "fixture");
  // No real host PATHEXT contains .R3F1, so this is discriminating everywhere.
  assert.equal(
    findExecutable("agy", { platform: "win32", pathEnv: path.join(home, "bin"), env: { PATHEXT: ".R3F1" } })?.toLowerCase(),
    exe.toLowerCase(),
  );
});

test("execCliSync resolves and runs a CLI whose PATH entry needs %VAR% expansion from its env", (t) => {
  const home = fixture(t);
  write(path.join(home, "agy", "bin", "agy.cjs"), 'console.log("r3-f1-ok");\n');
  const env: NodeJS.ProcessEnv = {
    LOCALAPPDATA: home,
    PATH: "%LOCALAPPDATA%" + path.sep + "agy" + path.sep + "bin",
  };
  if (process.platform === "win32") env.SystemRoot = process.env.SystemRoot;
  const output = execCliSync("agy", [], { platform: "win32", env, pathExt: ".CJS" });
  assert.equal(output.trim(), "r3-f1-ok");
});
