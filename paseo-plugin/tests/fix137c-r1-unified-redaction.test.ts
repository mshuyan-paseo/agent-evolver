/**
 * 137-C 验收返工 R1（先红后绿）：
 *
 * R1-1 超时同类横扫：会等待 pack 锁的长操作预算收敛为单一导出常量（16min）。
 * rule-settings 三个真实调用点（subscribe --confirm / config --patch / rollback 执行）
 * 实际注册给 CLI 运行的超时预算必须为 16min，且大于核心 PACK_LOCK_WAIT_MS
 * （src/sync/reconcile.ts:63 = 15min，插件测试不跨仓 import，按既有 fix134b 惯例镜像常量）。
 * 观测方式：录制全局 setTimeout 的延迟（runCli 的 kill 定时器直接用 opts.timeoutMs 注册），
 * 配合真实 fake CLI 沙箱跑通三个调用点——不是静态断言字符串。
 *
 * R1-2 自定义数据目录脱敏同类横扫：统一出口 helper cleanBridgeDetail(value, opts)
 * 以 resolveDataHome(opts.evolverHome)（含 AGENT_EVOLVER_HOME 回退与 ~ 展开）+ cliPath
 * 为 sources 走 cleanDetail。覆盖：sync 成功 warnings、rule-settings 成功 warnings、
 * control-plane object.error、reports 直接 fs 错误、仅 env 指定目录（warnings / CLI stderr /
 * background-session 拒绝路径），以及防止新出口绕过 helper 的源码 wiring 锁。
 *
 * 自定义目录取家目录盘根下的合成路径（不创建、不触真实盘），红日志不打印真实私有路径。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { syncMethodology } from "../server/remote-sync.ts";
import { runEvolverReleaseRollback, saveEvolverPluginConfig } from "../server/rule-settings.ts";
import { manageEvolverProject } from "../server/control-plane.ts";
import { manageEvolverReports } from "../server/reports.ts";
import { createBackgroundSession } from "../server/background-session.ts";

const MARKER = "evolver-137c-r1-home";
const ENV_MARKER = "evolver-137c-r1-env";
const PACK_LOCK_WAIT_MS = 15 * 60_000; // mirror of src/sync/reconcile.ts:63 (no cross-package import)
const BUDGET = 16 * 60_000;
const CONFIRMATION = "a".repeat(64);

const customHome = (marker: string) => {
  const home = path.join(path.parse(os.homedir()).root, marker);
  assert.ok(home !== os.homedir() && !home.startsWith(os.homedir() + path.sep),
    "precondition: fixture home lives outside the OS home");
  assert.ok(!/[/\\](?:Users|home)[/\\]/i.test(home), "precondition: no generic home pattern match");
  return home;
};

function assertNoLeak(surface: unknown, label: string, marker = MARKER) {
  const text = String(surface ?? "");
  assert.ok(!text.includes(marker), label + " must not leak the custom data home");
}

const FAKE_CLI = [
  "import { appendFileSync, readFileSync } from 'node:fs';",
  "const args = process.argv.slice(2);",
  "const recipe = JSON.parse(readFileSync(new URL('./recipe.json', import.meta.url), 'utf8'));",
  "appendFileSync(new URL('./calls.jsonl', import.meta.url), JSON.stringify(args) + '\\n');",
  "const cmd = args[0];",
  "const out = (value) => process.stdout.write(JSON.stringify(value) + '\\n');",
  "const syncModel = { evolve: { enabled: true }, pull: { enabled: true, checkOnOpen: false }, push: { enabled: false } };",
  "if (cmd === 'config' && args.includes('--capabilities')) out({ ok: true, capabilities: { syncModel: 1, verifyPush: true } });",
  "else if (cmd === 'config' && args.includes('--sync-model')) out({ schemaVersion: 2, syncModel, pack: { remoteUrl: 'https://example.test/old.git', branch: 'main' } });",
  "else if (cmd === 'config' && args.includes('--patch')) out({ schemaVersion: 2, syncModel, pack: { remoteUrl: null, branch: 'main' } });",
  "else if (cmd === 'subscribe' && args.includes('--preview')) out({ status: 'preview', local: null, incoming: null, confirmRequired: false, confirmation: '" + CONFIRMATION + "' });",
  "else if (cmd === 'subscribe' && args.some(a => a.startsWith('--confirm='))) out({ status: 'connected' });",
  "else if (cmd === 'rollback') out(recipe.rollbackReceipt ?? { rollback: { restoredFromTag: 'v1.0.0' }, synced: {}, pushed: true });",
  "else if (cmd === 'project') out(recipe.projectReceipt ?? { ok: false, error: '核心返回了失败结果' });",
  "else if (cmd === 'sync') {",
  "  if (recipe.failSync) { process.stderr.write((recipe.syncStderr ?? 'mock sync failure') + '\\n'); process.exit(1); }",
  "  out({ skipped: false, version: '1.2.0', syncedTargets: ['dsh'], warnings: recipe.syncWarnings ?? ['mock warning'] });",
  "} else { process.stderr.write('unknown command ' + cmd + '\\n'); process.exit(1); }",
].join("\n");

async function sandbox(t: TestContext, recipe: Record<string, unknown> = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "evolver-137c-r1-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const core = path.join(root, "core");
  await mkdir(path.join(core, "dist"), { recursive: true });
  await writeFile(path.join(core, "package.json"), JSON.stringify({ name: "agent-evolver", version: "0.14.1" }), "utf8");
  const cli = path.join(core, "dist", "cli.mjs");
  await writeFile(cli, FAKE_CLI, "utf8");
  await writeFile(path.join(core, "dist", "recipe.json"), JSON.stringify(recipe), "utf8");
  const calls = async () => (await readFile(path.join(core, "dist", "calls.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line) as string[]);
  return { root, cli, calls };
}

/** Record every global setTimeout delay (runCli registers its kill timer with opts.timeoutMs). */
function recordTimeoutDelays(t: TestContext) {
  const delays: number[] = [];
  const real = globalThis.setTimeout;
  const recorder = (callback: (...args: any[]) => void, ms?: number, ...args: any[]) => {
    if (typeof ms === "number") delays.push(ms);
    return (real as any)(callback, ms, ...args);
  };
  t.mock.method(globalThis, "setTimeout", recorder as any);
  t.after(() => { t.mock.restoreAll(); });
  return delays;
}

function patchEnv(t: TestContext, name: string, value: string | undefined) {
  const original = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  t.after(() => {
    if (original === undefined) delete process.env[name];
    else process.env[name] = original;
  });
}

// --- R1-1: the three rule-settings call sites register the 16-minute pack-lock budget ---------

test("R1-1: subscribe --confirm runs the CLI under the 16-minute pack-lock budget", async (t) => {
  const { cli, calls } = await sandbox(t);
  const delays = recordTimeoutDelays(t);
  const result = await saveEvolverPluginConfig(
    { source: { remoteUrl: "https://example.test/new.git", branch: "main" } }, { cliPath: cli });
  assert.equal(result.ok, true, JSON.stringify(result));
  const ran = await calls();
  assert.ok(ran.some(args => args[0] === "subscribe" && args.some(a => a.startsWith("--confirm="))),
    "the subscribe --confirm call must actually run");
  assert.ok(delays.includes(BUDGET), "subscribe --confirm must register the 16-minute budget, got: " + delays.filter(d => d >= 60_000).join(","));
  assert.ok(BUDGET > PACK_LOCK_WAIT_MS, "the budget must exceed the core 15-minute pack-lock wait");
});

test("R1-1: config --patch runs the CLI under the 16-minute pack-lock budget", async (t) => {
  const { cli, calls } = await sandbox(t);
  const delays = recordTimeoutDelays(t);
  const result = await saveEvolverPluginConfig({ patch: { syncModel: { pull: { enabled: true } } } }, { cliPath: cli });
  assert.equal(result.ok, true, JSON.stringify(result));
  const ran = await calls();
  assert.ok(ran.some(args => args[0] === "config" && args.includes("--patch")), "the config --patch call must actually run");
  assert.ok(delays.includes(BUDGET), "config --patch must register the 16-minute budget, got: " + delays.filter(d => d >= 60_000).join(","));
});

test("R1-1: rollback restore runs the CLI under the 16-minute pack-lock budget", async (t) => {
  const { cli, calls } = await sandbox(t);
  const delays = recordTimeoutDelays(t);
  const result = await runEvolverReleaseRollback(
    { operation: "restore", toTag: "v1.0.0", expectedHead: "fixturehead", confirmation: CONFIRMATION, reason: "fixture" },
    { cliPath: cli });
  assert.equal(result.ok, true, JSON.stringify(result));
  const ran = await calls();
  assert.ok(ran.some(args => args[0] === "rollback" && args.some(a => a.startsWith("--expect-head="))),
    "the rollback execute call must actually run");
  assert.ok(delays.includes(BUDGET), "rollback execute must register the 16-minute budget, got: " + delays.filter(d => d >= 60_000).join(","));
});

test("R1-1: one exported 16-minute constant backs every pack-lock-waiting budget", async () => {
  const cp = await import("../server/control-plane.ts");
  const canonical = (cp as any).PACK_LOCK_OPERATION_TIMEOUT_MS;
  assert.equal(typeof canonical, "number", "control-plane must export the single pack-lock operation budget");
  assert.equal(canonical, BUDGET);
  assert.ok(canonical > PACK_LOCK_WAIT_MS, "must exceed the core PACK_LOCK_WAIT_MS (15min) with margin");
  for (const name of ["REVIEW_APPLY_TIMEOUT_MS", "PROJECT_WRITE_TIMEOUT_MS", "DOCTOR_TIMEOUT_MS"]) {
    assert.equal((cp as any)[name], canonical, name + " must reference the single canonical budget");
  }
});

// --- R1-2: unified redaction exit across bridge surfaces ---------------------------------------

test("R1-2: sync success warnings redact a custom non-OS-home data home", async (t) => {
  const home = customHome(MARKER);
  const { cli } = await sandbox(t, { syncWarnings: ["部署告警：" + path.join(home, "core") + " 写入失败"] });
  const result = await syncMethodology({ cliPath: cli, evolverHome: home });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.warnings.length, 1);
  assertNoLeak(result.warnings[0], "sync success warning");
});

test("R1-2: rule-settings rollback success warnings redact a custom data home", async (t) => {
  const home = customHome(MARKER);
  const { cli } = await sandbox(t, {
    rollbackReceipt: {
      rollback: { restoredFromTag: "v1.0.0" },
      synced: { warnings: ["同步告警 " + path.join(home, "pack")] },
      pushed: true,
      push: { warnings: ["推送告警 " + path.join(home, "private")] },
    },
  });
  const result = await runEvolverReleaseRollback(
    { operation: "restore", toTag: "v1.0.0", expectedHead: "fixturehead", confirmation: CONFIRMATION, reason: "fixture" },
    { cliPath: cli, evolverHome: home });
  assert.equal(result.ok, true, JSON.stringify(result));
  const warnings = result.warnings ?? [];
  assert.ok(warnings.length >= 2, "both synced and push warnings must surface");
  for (const warning of warnings) assertNoLeak(warning, "rollback success warning");
});

test("R1-2: control-plane project object.error redacts a custom data home", async (t) => {
  const home = customHome(MARKER);
  const { cli } = await sandbox(t, {
    projectReceipt: { ok: false, error: "EACCES: permission denied, scandir '" + path.join(home, "private") + "'" },
  });
  const result = await manageEvolverProject(
    { action: "enable", dirOrId: path.join(os.tmpdir(), "evolver-137c-r1-project"), name: "fixture" },
    { cliPath: cli, evolverHome: home });
  assert.equal(result.ok, false);
  assertNoLeak(result.error, "project object.error");
});

test("R1-2: reports direct fs error redacts a custom data home", async (t) => {
  const home = customHome(MARKER);
  const { cli } = await sandbox(t);
  const realRealpath = fs.realpathSync;
  t.mock.method(fs, "realpathSync", ((target: fs.PathLike, ...rest: any[]) => {
    const text = String(target);
    if (text.startsWith(home)) {
      throw Object.assign(new Error("EACCES: permission denied, realpath '" + text + "'"), { code: "EACCES" });
    }
    return (realRealpath as any)(target, ...rest);
  }) as any);
  t.after(() => { t.mock.restoreAll(); });
  const result = await manageEvolverReports({ action: "list" }, { cliPath: cli, evolverHome: home });
  assert.equal(result.ok, false);
  assertNoLeak(result.error, "reports fs error");
});

test("R1-2: AGENT_EVOLVER_HOME-only sync warnings redact the env data home", async (t) => {
  const home = customHome(ENV_MARKER);
  patchEnv(t, "AGENT_EVOLVER_HOME", home);
  const { cli } = await sandbox(t, { syncWarnings: ["部署告警：" + path.join(home, "core")] });
  const result = await syncMethodology({ cliPath: cli });
  assert.equal(result.ok, true, JSON.stringify(result));
  assertNoLeak(result.warnings[0], "env-only sync warning", ENV_MARKER);
});

test("R1-2: AGENT_EVOLVER_HOME-only CLI stderr failure redacts the env data home", async (t) => {
  const home = customHome(ENV_MARKER);
  patchEnv(t, "AGENT_EVOLVER_HOME", home);
  const { cli } = await sandbox(t, { failSync: true, syncStderr: "Error: EACCES " + path.join(home, "pack") });
  const result = await syncMethodology({ cliPath: cli });
  assert.equal(result.ok, false);
  assertNoLeak(result.error, "env-only CLI stderr failure", ENV_MARKER);
});

test("R1-2: background-session rejection redacts the env-only data home", async (t) => {
  const home = customHome(ENV_MARKER);
  patchEnv(t, "AGENT_EVOLVER_HOME", home);
  const session = createBackgroundSession(
    async () => { throw new Error("EACCES: permission denied, scandir '" + path.join(home, "core") + "'"); },
    { ok: true, error: null },
  );
  t.after(() => session.dispose());
  const result = await session.invoke({}, {});
  assert.equal(result.ok, false);
  assertNoLeak(result.error, "background-session rejection", ENV_MARKER);
});

test("R1-2: wiring lock — bridge exits must use the unified helper, never bare cleanDetail", async () => {
  const serverDir = path.resolve(import.meta.dirname, "..", "server");
  const files = fs.readdirSync(serverDir).filter(name => name.endsWith(".ts")).map(name => path.join(serverDir, name));
  files.push(path.resolve(import.meta.dirname, "..", "index.server.ts"));
  const lifecycle = path.join(serverDir, "core-lifecycle.ts");
  const cliProcess = path.join(serverDir, "cli-process.ts");
  for (const file of files) {
    const source = fs.readFileSync(file, "utf8");
    if (file !== lifecycle) {
      assert.ok(!/\bcleanDetail\s*\(/.test(source),
        path.basename(file) + " must route redaction through cleanBridgeDetail, not bare cleanDetail");
      assert.ok(!/import\s*{[^}]*\bcleanDetail\b[^}]*}\s*from/.test(source),
        path.basename(file) + " must not import cleanDetail directly");
    }
    if (file !== lifecycle && file !== cliProcess) {
      // Explicit-sources calls (e.g. status corrupt-config wording) stay allowed; a bare
      // single-argument call would bypass the effective-home resolution and is forbidden.
      assert.ok(!/\bredactPrivatePaths\s*\([^,)]*\)/.test(source),
        path.basename(file) + " must not bypass the unified exit with source-less redactPrivatePaths");
    }
  }
  const lifecycleSource = fs.readFileSync(lifecycle, "utf8");
  assert.ok(/export function cleanBridgeDetail\(/.test(lifecycleSource), "the unified helper must exist");
  // Every internal cleanDetail call in core-lifecycle must pass an explicit sources array
  // (line-based: all internal calls are single-line; avoids nested-paren regex truncation).
  for (const line of lifecycleSource.split("\n")) {
    if (/\bcleanDetail\(/.test(line) && !/function cleanDetail/.test(line)) {
      assert.ok(/cleanDetail\([^;]*\[/.test(line), "core-lifecycle cleanDetail calls must pass sources: " + line.trim());
    }
  }
});
