/**
 * fix4-20261216 PK-F10 / PK-F12 (PK-I4) — managed-block marker injection guard,
 * interrupted directory-swap recovery, and opt-in fsync for atomic writes.
 * All fixtures live under os.tmpdir(); "dead" owners use a synthetic pid.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import {
  copyDirAtomic, formatManagedBlock, recoverInterruptedDirSwap, upsertManagedBlock,
  writeFileAtomic, writeJsonAtomic,
} from "../dist/utils/fs.js";

const DEAD_PID = 999999999; // not a live process on any supported platform

function fixture(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "evolver-fix4-fs-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("PK-F10: managed block bodies must not embed controlled BEGIN/END marker lines", () => {
  for (const marker of ["AGENT-METHODOLOGY", "AGENT-METHODOLOGY-PROJECT", "FIXTURE.1"]) {
    const begin = `<!-- ${marker}:BEGIN version="9.9.9" -->`;
    const end = `<!-- ${marker}:END -->`;
    assert.throws(() => formatManagedBlock("1.0.0", `body\n${end}\nmore`, "\n", marker), /BEGIN\/END marker/);
    assert.throws(() => formatManagedBlock("1.0.0", `body\n${begin}\nmore`, "\n", marker), /BEGIN\/END marker/);
    assert.throws(() => upsertManagedBlock("# user file\n", "1.0.0", `body\n${end}`, marker), /BEGIN\/END marker/);
    // A foreign controlled marker in the body is also refused (cross-block truncation).
    assert.throws(() => formatManagedBlock("1.0.0", "body\n<!-- AGENT-METHODOLOGY:END -->", "\n", marker), /BEGIN\/END marker/);
    // Inline mentions that are not standalone marker lines remain legal.
    const inline = formatManagedBlock("1.0.0", `see ${end} inline`, "\n", marker);
    assert.ok(inline.includes(`see ${end} inline`));
    // Ordinary bodies are untouched.
    assert.ok(formatManagedBlock("1.0.0", "first\nsecond", "\n", marker).includes("first\nsecond"));
  }
  // The guard fires before any region parsing, so an existing file is never corrupted.
  const existing = "# user\n<!-- AGENT-METHODOLOGY:BEGIN -->\nold\n<!-- AGENT-METHODOLOGY:END -->\n";
  assert.throws(() => upsertManagedBlock(existing, "1.0.1", "x\n<!-- AGENT-METHODOLOGY:END -->"), /BEGIN\/END marker/);
});

test("PK-F12: a missing dest with an orphan .bak is restored and residue cleaned", (t) => {
  const root = fixture(t);
  const dest = path.join(root, "dest");
  const bak = path.join(root, `.bak-dest-${DEAD_PID}-abcd1234`);
  const tmp = path.join(root, `.tmp-dest-${DEAD_PID}-abcd1234`);
  fs.mkdirSync(bak);
  fs.writeFileSync(path.join(bak, "old.txt"), "old content");
  fs.mkdirSync(tmp);
  fs.writeFileSync(path.join(tmp, "partial.txt"), "partial");
  // Crash state: dest missing between the two renames.
  recoverInterruptedDirSwap(dest);
  assert.equal(fs.readFileSync(path.join(dest, "old.txt"), "utf8"), "old content");
  assert.equal(fs.existsSync(bak), false);
  assert.equal(fs.existsSync(tmp), false);
  assert.deepEqual(fs.readdirSync(root).sort(), ["dest"]);
});

test("PK-F12: an existing dest keeps its content while dead-owner residue is removed", (t) => {
  const root = fixture(t);
  const dest = path.join(root, "dest");
  fs.mkdirSync(dest);
  fs.writeFileSync(path.join(dest, "live.txt"), "live");
  const bak = path.join(root, `.bak-dest-${DEAD_PID}-ffff0000`);
  const tmp = path.join(root, `.tmp-dest-${DEAD_PID}-ffff0000`);
  fs.mkdirSync(bak);
  fs.mkdirSync(tmp);
  recoverInterruptedDirSwap(dest);
  assert.equal(fs.readFileSync(path.join(dest, "live.txt"), "utf8"), "live");
  assert.equal(fs.existsSync(bak), false);
  assert.equal(fs.existsSync(tmp), false);
});

test("PK-F12: residue owned by a LIVE other process is left alone", (t) => {
  const root = fixture(t);
  const dest = path.join(root, "dest");
  const livePid = process.ppid; // the test runner's parent is alive
  const bak = path.join(root, `.bak-dest-${livePid}-11112222`);
  fs.mkdirSync(bak);
  fs.writeFileSync(path.join(bak, "inflight.txt"), "in-flight");
  recoverInterruptedDirSwap(dest);
  assert.equal(fs.existsSync(bak), true, "a concurrent writer's backup must not be disturbed");
  assert.equal(fs.existsSync(dest), false);
});

test("PK-F12: copyDirAtomic recovers a crashed swap before installing the new tree", (t) => {
  const root = fixture(t);
  const src = path.join(root, "src");
  const dest = path.join(root, "dest");
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, "new.txt"), "new");
  // Simulated crash residue from a previous interrupted copyDirAtomic.
  const bak = path.join(root, `.bak-dest-${DEAD_PID}-99998888`);
  fs.mkdirSync(bak);
  fs.writeFileSync(path.join(bak, "old.txt"), "old");
  const tmp = path.join(root, `.tmp-dest-${DEAD_PID}-99998888`);
  fs.mkdirSync(tmp);
  copyDirAtomic(src, dest);
  assert.equal(fs.readFileSync(path.join(dest, "new.txt"), "utf8"), "new");
  assert.deepEqual(fs.readdirSync(root).sort(), ["dest", "src"]);
});

test("PK-F12: own-pid residue is recovered and the newest backup wins", (t) => {
  const root = fixture(t);
  const dest = path.join(root, "dest");
  const older = path.join(root, `.bak-dest-${process.pid}-00000001`);
  const newer = path.join(root, `.bak-dest-${process.pid}-00000002`);
  fs.mkdirSync(older);
  fs.writeFileSync(path.join(older, "v.txt"), "older");
  fs.mkdirSync(newer);
  fs.writeFileSync(path.join(newer, "v.txt"), "newer");
  const past = new Date(Date.now() - 60_000);
  fs.utimesSync(older, past, past);
  recoverInterruptedDirSwap(dest);
  assert.equal(fs.readFileSync(path.join(dest, "v.txt"), "utf8"), "newer");
  assert.equal(fs.existsSync(older), false);
  assert.equal(fs.existsSync(newer), false);
});

test("PK-I4: opt-in fsync runs before the rename; default behavior is unchanged", (t) => {
  const root = fixture(t);
  const target = path.join(root, "state.json");
  const realFsync = fs.fsyncSync;
  let calls = 0;
  const inject = t.mock.method(fs, "fsyncSync", (fd: number) => { calls++; return realFsync(fd); });
  writeFileAtomic(target, '{"ok":true}\n');
  assert.equal(calls, 0, "default writes must not fsync (fast path unchanged)");
  writeFileAtomic(target, '{"ok":true}\n', undefined, { fsync: true });
  assert.equal(calls, 1);
  writeJsonAtomic(target, { ok: true }, { fsync: true });
  assert.equal(calls, 2);
  inject.mock.restore();
  assert.equal(fs.readFileSync(target, "utf8"), JSON.stringify({ ok: true }, null, 2) + "\n");
  assert.deepEqual(fs.readdirSync(root), ["state.json"]);
});
