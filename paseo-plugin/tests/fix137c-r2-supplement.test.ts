/**
 * 137-C R2 补充（先红后绿）：
 *  1) RPC 抛错在 server 边界统一脱敏（客户端 common.tsx message() 直接显示抛错 message，
 *     只覆盖返回值 error 字段不够）——guardRpcThrows 包裹全部 22 个注册 + wiring 锁。
 *  2) 错误文本中数据目录之外的绝对路径（E:\私有目录\文件 / /opt/…）不得显示；
 *     无引号且含空格的路径完整遮掉（C:\Users\bob smith\My Docs\a.txt 不得残留
 *     smith\My Docs\a.txt）；中文可操作指引保留；功能数据（项目目录等）保持原样。
 *  3) 契约级泄漏测试同时覆盖"RPC 抛错"与"成功返回"两类，各含数据目录之外的路径标记。
 *  4) 点名内部函数核实：bridge-fs errorMessage / control-plane msg 为取文本内部函数，
 *     全部下游出口已脱敏（见报告§8.9 表）；evolution-session:51 源头补脱敏；
 *     fallback-scheduler:97 的 reason 经 status/scheduler RPC 边界 text 字段脱敏。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import contribute from "../index.server.ts";
import { redactPrivatePaths } from "../server/cli-process.ts";
import { cleanBridgeContent, cleanBridgeDetail } from "../server/core-lifecycle.ts";
import { guardRpcThrows, sanitizeForRpc } from "../server/result-sanitize.ts";

const windows = process.platform === "win32";
const EXTERNAL = windows ? "E:\\evolver-r2-ext\\私有 文件.txt" : "/opt/evolver-r2-ext/私有 文件.txt";
const SPACE_HOME = windows ? "C:\\Users\\bob smith\\My Docs\\a.txt" : "/home/bob smith/My Docs/a.txt";
const SPACE_NON_HOME = windows ? "D:\\Team Share\\My Docs\\a.txt" : "/srv/Team Share/My Docs/a.txt";
const RESIDUE = ["bob smith", "My Docs", "a.txt", "evolver-r2-ext", "私有 文件", "Team Share"];

function assertNoResidue(text: string, label: string) {
  for (const marker of RESIDUE) {
    assert.ok(!text.includes(marker), label + " must not leak path residue: " + marker);
  }
}

// --- 路径遮罩增强 -----------------------------------------------------------------------------

test("R2-supp: unquoted generic home path with spaces is masked whole", () => {
  const out = redactPrivatePaths(`failed reading ${SPACE_HOME} now`, []);
  assertNoResidue(out, "generic home with spaces");
  assert.ok(out.includes("<HOME>"), "home path replaced with <HOME>");
});

test("R2-supp: absolute path outside the data home is masked in error text, guidance survives", () => {
  // Dispatch 144: the shared scanner treats unquoted ASCII-space tails greedily; the
  // documented actionable-guidance boundary is fullwidth punctuation (，。；：等).
  const out = cleanBridgeDetail(`EACCES ${EXTERNAL}，请检查权限`, {});
  assertNoResidue(out, "external absolute path");
  assert.ok(out.includes("请检查权限"), "actionable Chinese guidance after fullwidth punctuation survives");
  assert.ok(out.includes("EACCES"), "error code wording survives");
});

test("R2-supp: non-home absolute path with spaces masks fully including trailing sentence tail", () => {
  const out = cleanBridgeDetail(`failed reading ${SPACE_NON_HOME} now`, {});
  assertNoResidue(out, "non-home path with spaces");
  // Dispatch 144 / AE-Z2-01: the shared scanner over-masks an unquoted ASCII-space tail
  // rather than risk leaking a path whose final segments are ordinary words.
  assert.equal(out, "failed reading <PATH>");
});

test("R2-supp: long display content keeps example paths (content policy unchanged)", () => {
  const out = cleanBridgeContent(`示例路径 ${EXTERNAL} 保留`, {});
  assert.ok(out.includes(EXTERNAL), "content fields are not error text; example paths stay");
});

test("R2-supp: functional project paths with spaces stay untouched", () => {
  const rootPath = windows ? "D:\\Team Share\\项目 目录" : "/srv/Team Share/项目 目录";
  const result = sanitizeForRpc("evolver.project", { ok: true, data: [{ id: "p1", rootPath }], message: "ok", error: null }, {});
  assert.equal((result.data as any[])[0].rootPath, rootPath, "functional data must never be altered");
});

// --- RPC 抛错边界脱敏 -------------------------------------------------------------------------

test("R2-supp: guardRpcThrows sanitizes a thrown Error carrying external + space paths", async () => {
  const guarded = guardRpcThrows(async () => ({}), async () => {
    throw new Error(`EACCES ${EXTERNAL}，请检查权限 ${SPACE_HOME}`);
  });
  await assert.rejects(() => guarded({}), (error: Error) => {
    assertNoResidue(error.message, "thrown RPC error");
    assert.ok(error.message.includes("请检查权限"), "guidance survives in thrown errors");
    return true;
  });
});

test("R2-supp: guardRpcThrows sanitizes non-Error throws and passes fixed Chinese through", async () => {
  const guardedString = guardRpcThrows(async () => ({}), async () => { throw `failed ${EXTERNAL}`; });
  await assert.rejects(() => guardedString({}), (error: Error) => {
    assertNoResidue(error.message, "string throw");
    return true;
  });
  const guardedFixed = guardRpcThrows(async () => ({}), async () => { throw new Error("核心正在自动升级，写操作已暂停，请稍后重试"); });
  await assert.rejects(() => guardedFixed({}), (error: Error) => {
    assert.equal(error.message, "核心正在自动升级，写操作已暂停，请稍后重试");
    return true;
  });
});

test("R2-supp: a real RPC rejection surfaces sanitized (settings-read failure path)", async (t) => {
  const handlers = new Map<string, (input: any, ctx?: any) => Promise<any>>();
  const cleanup = contribute({
    registerSettings: () => ({
      read: async () => { throw new Error(`EACCES ${EXTERNAL} ${SPACE_HOME}`); },
      subscribe: () => () => {},
    }),
    addHook: () => () => {},
    handle: (contract: { name: string }, handler: any) => { handlers.set(contract.name, handler); },
  } as unknown as Parameters<typeof contribute>[0]);
  t.after(cleanup);
  // requireValues catches the raw settings error and throws fixed Chinese; the guard must
  // pass it through unchanged (no leak, readable). A raw unexpected throw is covered by
  // the guard unit tests above + the wiring lock below.
  await assert.rejects(() => handlers.get("evolver.sync")!({}), (error: Error) => {
    assertNoResidue(error.message, "real RPC rejection");
    assert.ok(error.message.includes("插件设置"), "fixed guidance survives: " + error.message);
    return true;
  });
});

test("R2-supp: wiring lock — every RPC registration is wrapped by guardRpcThrows", () => {
  const source = fs.readFileSync(path.resolve(import.meta.dirname, "..", "index.server.ts"), "utf8");
  const wrapped = source.match(/server\.handle\(\s*evolver\w+Rpc,\s*guardRpcThrows\(/g) ?? [];
  const total = source.match(/server\.handle\(\s*evolver\w+Rpc,/g) ?? [];
  assert.equal(wrapped.length, 22, "all 22 RPC registrations must be throw-guarded");
  assert.equal(total.length, wrapped.length, "no RPC registration may bypass the throw guard");
});

// --- 契约级：成功返回 + 数据目录外路径标记 -----------------------------------------------------

async function successReturnSandbox(t: TestContext, warnings: string[]) {
  const root = await mkdtemp(path.join(os.tmpdir(), "evolver-137c-r2-supp-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const core = path.join(root, "core");
  await mkdir(path.join(core, "dist"), { recursive: true });
  await writeFile(path.join(core, "package.json"), JSON.stringify({ name: "agent-evolver", version: "0.14.1" }), "utf8");
  const cli = path.join(core, "dist", "cli.mjs");
  await writeFile(cli, [
    "const args = process.argv.slice(2);",
    "if (args[0] === 'config' && args.includes('--capabilities')) { process.stdout.write(JSON.stringify({ ok: true, capabilities: { syncModel: 1 } }) + '\\n'); }",
    "else if (args[0] === 'sync') { process.stdout.write(JSON.stringify({ skipped: false, version: '1.2.0', syncedTargets: ['dsh'], warnings: " + JSON.stringify(warnings) + " }) + '\\n'); }",
    "else { process.stderr.write('unknown ' + args[0]); process.exit(1); }",
  ].join("\n"), "utf8");
  const handlers = new Map<string, (input: any, ctx?: any) => Promise<any>>();
  const cleanup = contribute({
    registerSettings: () => ({ read: async () => ({ status: "ready", values: { cliPath: cli, evolverHome: path.join(root, "data-home"), injectTools: true, fallbackScheduler: false } }), subscribe: () => () => {} }),
    addHook: () => () => {},
    handle: (contract: { name: string }, handler: any) => { handlers.set(contract.name, handler); },
  } as unknown as Parameters<typeof contribute>[0]);
  t.after(cleanup);
  return handlers;
}

test("R2-supp: successful sync return masks external + space paths in warnings (contract leak scan)", async (t) => {
  const handlers = await successReturnSandbox(t, [`同步告警 ${EXTERNAL} 和 ${SPACE_HOME} 以及 ${SPACE_NON_HOME}`]);
  const result = await handlers.get("evolver.sync")!({});
  assert.equal(result.ok, true);
  assert.equal(result.warnings.length, 1);
  assertNoResidue(result.warnings[0], "successful return warning");
  assert.ok(result.warnings[0].includes("同步告警"), "warning wording survives");
});

test("R2-supp: AGENT_EVOLVER_HOME-only successful return still masks external paths", async (t) => {
  const previous = process.env.AGENT_EVOLVER_HOME;
  process.env.AGENT_EVOLVER_HOME = path.join(os.tmpdir(), "evolver-137c-r2-supp-env");
  t.after(() => { if (previous === undefined) delete process.env.AGENT_EVOLVER_HOME; else process.env.AGENT_EVOLVER_HOME = previous; });
  const handlers = await successReturnSandbox(t, [`同步告警 ${EXTERNAL}`]);
  const result = await handlers.get("evolver.sync")!({});
  assert.equal(result.ok, true);
  assertNoResidue(result.warnings[0], "env-only successful return");
});
