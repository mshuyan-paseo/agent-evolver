/**
 * `agent-evolver account-marks` CLI subcommand — the authoritative entry point the
 * Paseo plugin delegates to (replacing the plugin-main-thread Atomics.wait lock twin).
 * All state lives in temp dirs; PASEO_HOME is isolated so the provider probe never
 * touches the real ~/.paseo. A fake provider over a real pipe/socket exercises the
 * hello handshake and every degradation reason (F3-p11 §3.1 conventions).
 *
 * The CLI is spawned ASYNC (never spawnSync) so the in-process fake provider's
 * event loop stays free to serve the subprocess during the probe.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const uuid = () => crypto.randomUUID();

interface Mark { accountId: string; email: string; reason: string; detail: string; markedAt: string; runId: string; }
const mark = (accountId: string, email: string): Mark => ({
  accountId, email, reason: "eligibility", detail: "Eligibility check failed",
  markedAt: "2026-12-12T03:00:00.000Z", runId: "2026-12-12",
});

interface CliResult { status: number | null; stdout: string; stderr: string; }

function fixture(t: TestContext) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "ae-marks-cli-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const home = path.join(base, "data");
  const paseoHome = path.join(base, "paseo");
  fs.mkdirSync(path.join(home, "private"), { recursive: true });
  fs.mkdirSync(paseoHome, { recursive: true });
  const marksFile = path.join(home, "private", "agy-account-marks.json");
  const env = { ...process.env, PASEO_HOME: paseoHome, AGENT_EVOLVER_HOME: home };
  const run = (...args: string[]) => new Promise<CliResult>((resolve) => {
    const child = spawn(process.execPath, [CLI, "account-marks", ...args, "--json", "--evolver-home", home], {
      env, windowsHide: true,
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    const timer = setTimeout(() => child.kill(), 30_000);
    child.on("error", () => { clearTimeout(timer); resolve({ status: null, stdout, stderr }); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ status: code, stdout, stderr }); });
  });
  const json = (result: CliResult) => JSON.parse(result.stdout);
  const writeMarks = (value: unknown) => fs.writeFileSync(marksFile, JSON.stringify(value, null, 2));
  return { base, home, paseoHome, marksFile, env, run, json, writeMarks };
}

/** Real pipe/socket fake provider implementing the F3-p11 §3.1 hello handshake. */
function fakeProvider(t: TestContext, paseoHome: string, opts: { version?: number; badToken?: boolean; pid?: number } = {}) {
  const isWin = process.platform === "win32";
  const rand = crypto.randomBytes(4).toString("hex");
  const address = isWin ? `\\\\.\\pipe\\ae-marks-cli-${process.pid}-${rand}` : path.join(paseoHome, `provider-${rand}.sock`);
  const token = "c".repeat(64);
  const server = net.createServer((socket) => {
    let authed = false; let buf = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim(); buf = buf.slice(idx + 1);
        if (!line) continue;
        let msg: any; try { msg = JSON.parse(line); } catch { continue; }
        if (!authed) {
          if (msg.op === "hello" && msg.token === token && msg.contractVersion === 1) { authed = true; socket.write(JSON.stringify({ ok: true, contractVersion: 1 }) + "\n"); }
          else if (msg.op === "hello" && msg.contractVersion !== 1) { socket.write(JSON.stringify({ error: { code: "VERSION_MISMATCH", message: "v" } }) + "\n"); socket.end(); }
          else { socket.write(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "a" } }) + "\n"); socket.end(); }
        }
      }
    });
    socket.on("error", () => {});
  });
  server.on("error", () => {});
  fs.mkdirSync(path.join(paseoHome, "plugin-data", "antigravity-accounts"), { recursive: true });
  const discoveryPath = path.join(paseoHome, "plugin-data", "antigravity-accounts", "account-provider.json");
  const write = (over: Record<string, unknown> = {}) => fs.writeFileSync(discoveryPath, JSON.stringify({
    contractVersion: opts.version ?? 1, transport: isWin ? "pipe" : "unix", address,
    token: opts.badToken ? "d".repeat(64) : token, pid: opts.pid ?? process.pid, startedAt: new Date().toISOString(), ...over,
  }));
  write();
  const ready = new Promise<void>((resolve) => server.listen(address, resolve));
  t.after(() => { try { server.close(); } catch { /* already closed */ } });
  return { ready, discoveryPath, write, address, token };
}

test("account-marks list: missing file lists empty with an explicit provider degradation", async (t) => {
  const f = fixture(t);
  const result = await f.run("list");
  assert.equal(result.status, 0);
  const parsed = f.json(result);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.marks, []);
  assert.equal(parsed.error, null);
  assert.equal(parsed.provider.available, false);
  assert.equal(parsed.provider.reason, "discovery-missing");
  assert.match(parsed.provider.label, /全局登录模式/);
});

test("account-marks list: reads valid marks, filters invalid entries, preserves leases", async (t) => {
  const f = fixture(t);
  const good = mark(uuid(), "ok@b.com");
  const lease = { accountId: uuid(), pid: process.pid, startedAt: new Date().toISOString() };
  f.writeMarks({ marks: [good, { ...good, reason: "auth" }, { accountId: 1 }, null], leases: [lease, { bad: true }] });
  const parsed = f.json(await f.run("list"));
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.marks, [good]);
  const onDisk = JSON.parse(fs.readFileSync(f.marksFile, "utf8"));
  assert.deepEqual(onDisk.leases, [lease, { bad: true }]);
});

test("account-marks clear --account-id removes one mark and never touches leases", async (t) => {
  const f = fixture(t);
  const a = uuid(), b = uuid();
  const lease = { accountId: a, pid: process.pid, startedAt: new Date().toISOString() };
  f.writeMarks({ marks: [mark(a, "a@b.com"), mark(b, "b@b.com")], leases: [lease] });
  const parsed = f.json(await f.run("clear", "--account-id", a));
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.marks.map((m: Mark) => m.email), ["b@b.com"]);
  const onDisk = JSON.parse(fs.readFileSync(f.marksFile, "utf8"));
  assert.deepEqual(onDisk.leases, [lease], "clear must not touch leases");
  assert.deepEqual(onDisk.marks.map((m: Mark) => m.email), ["b@b.com"]);
});

test("account-marks clear --email matches case-insensitively and preserves leases", async (t) => {
  const f = fixture(t);
  const a = uuid(), b = uuid();
  const lease = { accountId: b, pid: process.pid, startedAt: new Date().toISOString() };
  f.writeMarks({ marks: [mark(a, "User@Example.com"), mark(b, "b@b.com")], leases: [lease] });
  const parsed = f.json(await f.run("clear", "--email", "user@example.com"));
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.marks.map((m: Mark) => m.email), ["b@b.com"]);
  const onDisk = JSON.parse(fs.readFileSync(f.marksFile, "utf8"));
  assert.deepEqual(onDisk.leases, [lease]);
});

test("account-marks clear-all empties marks but preserves leases", async (t) => {
  const f = fixture(t);
  const lease = { accountId: uuid(), pid: process.pid, startedAt: new Date().toISOString() };
  f.writeMarks({ marks: [mark(uuid(), "a@b.com"), mark(uuid(), "b@b.com")], leases: [lease] });
  const parsed = f.json(await f.run("clear-all"));
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.marks, []);
  const onDisk = JSON.parse(fs.readFileSync(f.marksFile, "utf8"));
  assert.deepEqual(onDisk.leases, [lease], "clear-all must not touch leases");
  assert.deepEqual(onDisk.marks, []);
});

test("account-marks fails CLOSED on a corrupt file for every action and preserves the bytes", async (t) => {
  const f = fixture(t);
  const corrupt = "{not valid JSON";
  fs.writeFileSync(f.marksFile, corrupt);
  const id = uuid();
  for (const args of [["list"], ["clear", "--account-id", id], ["clear", "--email", "a@b.com"], ["clear-all"]]) {
    const result = await f.run(...args);
    assert.equal(result.status, 1, args.join(" ") + " must exit non-zero on a corrupt file");
    const parsed = f.json(result);
    assert.equal(parsed.ok, false);
    assert.deepEqual(parsed.marks, []);
    assert.equal(parsed.provider, null);
    const expected = args[0] === "list" ? "无法读取账号标记，请检查数据目录是否可访问。" : "无法更新账号标记，请检查数据目录是否可写。";
    assert.equal(parsed.error, expected);
    assert.ok(!parsed.error.includes(f.home), "error must not embed private paths");
    assert.equal(fs.readFileSync(f.marksFile, "utf8"), corrupt, "corrupt file must be preserved verbatim");
  }
});

test("account-marks output never leaks the provider token or address", async (t) => {
  const f = fixture(t);
  const provider = fakeProvider(t, f.paseoHome);
  await provider.ready;
  f.writeMarks({ marks: [mark(uuid(), "a@b.com")], leases: [] });
  const result = await f.run("list");
  assert.equal(result.status, 0);
  const parsed = f.json(result);
  assert.deepEqual(parsed.provider, { available: true });
  assert.ok(!result.stdout.includes(provider.token), "discovery token must never appear in output");
  assert.ok(!result.stdout.includes(provider.address), "discovery address must never appear in output");
});

test("account-marks provider probe reports every degradation reason with its label", async (t) => {
  const f = fixture(t);
  const provider = fakeProvider(t, f.paseoHome);
  await provider.ready;
  const reasonOf = async () => f.json(await f.run("list")).provider;
  provider.write({ token: "d".repeat(64) });
  assert.deepEqual(await reasonOf(), { available: false, reason: "unauthorized", label: "账号提供接口鉴权失败，已降级为全局登录模式" });
  provider.write({ contractVersion: 2 });
  assert.equal((await reasonOf()).reason, "version-mismatch");
  provider.write({ pid: 999999 });
  assert.equal((await reasonOf()).reason, "pid-dead");
  provider.write({ address: process.platform === "win32" ? `\\\\.\\pipe\\ae-absent-${process.pid}` : path.join(f.paseoHome, "absent.sock") });
  assert.equal((await reasonOf()).reason, "connect-failed");
  fs.writeFileSync(provider.discoveryPath, "{bad json");
  assert.equal((await reasonOf()).reason, "discovery-invalid");
  fs.rmSync(provider.discoveryPath);
  assert.equal((await reasonOf()).reason, "discovery-missing");
});

test("account-marks argument validation: action, selector and flag placement", async (t) => {
  const f = fixture(t);
  assert.equal((await f.run("bogus")).status, 1);
  const noSelector = await f.run("clear");
  assert.equal(noSelector.status, 1);
  assert.match(noSelector.stderr, /--email/);
  assert.equal((await f.run("clear", "--email", "a@b.com", "--account-id", uuid())).status, 1);
  assert.equal((await f.run("list", "--email", "a@b.com")).status, 1);
  assert.equal((await f.run("clear-all", "--account-id", uuid())).status, 1);
  assert.equal((await f.run()).status, 1);
});

test("account-marks clear of an absent mark is a no-op success", async (t) => {
  const f = fixture(t);
  const present = mark(uuid(), "present@b.com");
  f.writeMarks({ marks: [present], leases: [] });
  const parsed = f.json(await f.run("clear", "--account-id", uuid()));
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.marks, [present]);
});
