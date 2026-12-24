/**
 * Dispatch 224-A / AE-01 — behavior-level regression for the real production `stopTree`
 * in server/core-lifecycle.ts.
 *
 * Windows cannot fork detached POSIX grandchildren, so the real module is bundled in
 * memory with esbuild (appending only an export of the otherwise module-private function)
 * and executed with a virtual POSIX process table at the OS boundary: `process.kill`
 * records/delivers signals and `node:child_process.spawnSync("ps", ...)` renders that
 * table. Virtual time replaces `node:timers/promises` delay + Date.now so grace windows
 * are deterministic and no real process is ever signalled.
 *
 * Contract under test (224-A AE-01):
 *   - After SIGTERM the whole first snapshot (every PID and PGID) must exit within the
 *     grace window; the root process group disappearing is NOT proof the tree is gone.
 *   - Survivors after the grace window get SIGKILL on first snapshot ∪ live-root rescan.
 *   - Success requires every tracked target to be gone; otherwise LifecycleStopError.
 *   - When every tracked target exits in time, stopTree returns without extra waiting.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";

type Signal = "SIGTERM" | "SIGKILL" | 0;

interface FakeProcSpec {
  pid: number;
  ppid: number;
  pgid: number;
  ignoresTerm?: boolean;
  ignoresKill?: boolean;
  dieAfterTermMs?: number;
}

interface FakeProc extends FakeProcSpec {
  alive: boolean;
  dieAt?: number;
  exitedAt?: number;
  endedBy?: string;
}

interface ScheduledProc {
  at: number;
  proc: FakeProcSpec;
  fired?: boolean;
}

interface SignalRecord { pid: number; signal: Signal; at: number; }

interface HarnessOptions {
  psAvailable?: boolean;
  scheduled?: ScheduledProc[];
}

const HOOK_KEY = "__AE224A_STOP_TREE_FAKE__";
const STUB_NAMESPACE = "ae224a-os-boundary";
const SELF_PGID = 9999;
const START = 1_000_000;

interface Hook {
  spawnSync(command: string, args: string[]): unknown;
  spawn(...args: unknown[]): never;
  execFile(...args: unknown[]): never;
  delay(ms: number, value?: unknown): Promise<unknown>;
}

const stubPlugin = {
  name: "ae224a-os-boundary",
  setup(pluginBuild: {
    onResolve(options: { filter: RegExp }, callback: (args: { path: string }) => unknown): void;
    onLoad(options: { filter: RegExp; namespace: string }, callback: (args: { path: string }) => unknown): void;
  }) {
    const filter = /^(?:node:child_process|node:timers\/promises)$/;
    pluginBuild.onResolve({ filter }, (args) => ({ path: args.path, namespace: STUB_NAMESPACE }));
    pluginBuild.onLoad({ filter: /.*/, namespace: STUB_NAMESPACE }, (args) => {
      const hook = `const hook = () => globalThis[${JSON.stringify(HOOK_KEY)}];\n`;
      if (args.path === "node:child_process") {
        return {
          loader: "js",
          contents: hook + [
            "export const spawnSync = (...args) => hook().spawnSync(...args);",
            "export const spawn = (...args) => hook().spawn(...args);",
            "export const execFile = (...args) => hook().execFile(...args);",
          ].join("\n"),
        };
      }
      return {
        loader: "js",
        contents: hook + "export const setTimeout = (...args) => hook().delay(...args);",
      };
    });
  },
};

let stopTreePromise: Promise<(pid: number) => Promise<void>> | undefined;

function loadStopTree(): Promise<(pid: number) => Promise<void>> {
  stopTreePromise ??= (async () => {
    const serverDir = path.resolve(import.meta.dirname, "..", "server");
    const source = await readFile(path.join(serverDir, "core-lifecycle.ts"), "utf8");
    const result = await build({
      stdin: {
        contents: source + "\nexport { stopTree };\n",
        resolveDir: serverDir,
        sourcefile: "core-lifecycle.ts",
        loader: "ts",
      },
      bundle: true,
      write: false,
      format: "esm",
      platform: "node",
      target: "node24",
      // Force the POSIX branch of the production module on every host (incl. Windows CI).
      define: { "process.platform": '"linux"' },
      plugins: [stubPlugin],
      logLevel: "silent",
    });
    const code = result.outputFiles[0]?.text;
    assert.ok(code, "esbuild produced the in-memory core-lifecycle bundle");
    const url = "data:text/javascript;base64," + Buffer.from(code, "utf8").toString("base64");
    const mod = (await import(url)) as { stopTree: (pid: number) => Promise<void> };
    return mod.stopTree;
  })();
  return stopTreePromise;
}

function createHarness(initial: FakeProcSpec[], options: HarnessOptions = {}) {
  const procTable: FakeProc[] = initial.map((spec) => ({ ...spec, alive: true }));
  const scheduled = (options.scheduled ?? []).map((entry) => ({ ...entry }));
  const signals: SignalRecord[] = [];
  const delays: number[] = [];
  const snapshots: string[] = [];
  let now = START;
  let psCalls = 0;

  const errno = (code: string) => Object.assign(new Error(code), { code });
  const flush = () => {
    for (const proc of procTable) {
      if (proc.alive && proc.dieAt !== undefined && proc.dieAt <= now) {
        proc.alive = false;
        proc.exitedAt = now;
      }
    }
  };
  const fireScheduled = () => {
    for (const entry of scheduled) {
      if (entry.fired || entry.at > now) continue;
      entry.fired = true;
      procTable.push({ ...entry.proc, alive: true });
    }
  };
  const deliver = (proc: FakeProc, signal: "SIGTERM" | "SIGKILL") => {
    if (!proc.alive) return;
    if (signal === "SIGTERM") {
      if (proc.ignoresTerm) return;
      const wait = proc.dieAfterTermMs ?? 0;
      if (wait <= 0) proc.alive = false;
      else proc.dieAt = Math.min(proc.dieAt ?? Infinity, now + wait);
      proc.endedBy ??= "SIGTERM";
    } else {
      if (proc.ignoresKill) return;
      proc.alive = false;
      proc.endedBy = "SIGKILL";
    }
  };
  const fakeKill = (pid: number, raw?: Signal | number): boolean => {
    flush();
    const signal: Signal = raw === undefined ? 0 : (raw as Signal);
    signals.push({ pid, signal, at: now });
    if (pid < 0) {
      const pgid = -pid;
      const members = procTable.filter((proc) => proc.alive && proc.pgid === pgid);
      if (members.length === 0) throw errno("ESRCH");
      if (signal === 0) return true;
      for (const member of members) deliver(member, signal);
      flush();
      return true;
    }
    const proc = procTable.find((entry) => entry.pid === pid);
    if (!proc?.alive) throw errno("ESRCH");
    if (signal === 0) return true;
    deliver(proc, signal);
    flush();
    return true;
  };

  const hook: Hook = {
    spawnSync(command: string, args: string[]) {
      assert.equal(command, "ps", "stopTree only inspects the process table via ps");
      assert.deepEqual(args, ["-eo", "pid=,ppid=,pgid="]);
      psCalls += 1;
      flush();
      if (options.psAvailable === false) return { status: 1, stdout: "", stderr: "ps unavailable" };
      const rows = [
        `${process.pid} 1 ${SELF_PGID}`,
        ...procTable.filter((proc) => proc.alive).map((proc) => `${proc.pid} ${proc.ppid} ${proc.pgid}`),
      ];
      const stdout = rows.join("\n") + "\n";
      snapshots.push(stdout);
      return { status: 0, stdout, stderr: "" };
    },
    spawn() { throw new Error("POSIX stopTree must not spawn helpers other than ps"); },
    execFile() { throw new Error("POSIX stopTree must not call execFile"); },
    delay(ms: number, value?: unknown) {
      delays.push(ms);
      now += ms;
      fireScheduled();
      flush();
      return Promise.resolve(value);
    },
  };

  const run = async (pid: number): Promise<void> => {
    const stopTree = await loadStopTree();
    const originalKill = process.kill;
    const originalNow = Date.now;
    const globals = globalThis as unknown as Record<string, unknown>;
    globals[HOOK_KEY] = hook;
    process.kill = fakeKill as unknown as typeof process.kill;
    Date.now = () => now;
    try {
      await stopTree(pid);
    } finally {
      Date.now = originalNow;
      process.kill = originalKill;
      delete globals[HOOK_KEY];
    }
  };

  return {
    run, signals, delays, procTable,
    elapsed: () => now - START,
    psCalls: () => psCalls,
    proc: (pid: number) => procTable.find((entry) => entry.pid === pid),
    sent: (signal: "SIGTERM" | "SIGKILL") => signals.filter((entry) => entry.signal === signal),
    killsOn: (signal: "SIGTERM" | "SIGKILL", pid: number) => signals.filter((entry) => entry.signal === signal && entry.pid === pid).length,
  };
}

test("AE-01 stopTree: root exits on SIGTERM while a detached grandchild ignores it — SIGKILL still reaches the first snapshot and stopTree only resolves once it is gone", async () => {
  const h = createHarness([
    { pid: 4100, ppid: process.pid, pgid: 4100 },
    { pid: 4102, ppid: 4100, pgid: 4102, ignoresTerm: true },
  ]);
  await h.run(4100);
  assert.ok(h.killsOn("SIGTERM", -4100) >= 1, "root group received SIGTERM first");
  assert.equal(h.proc(4100)?.alive, false, "root exited on SIGTERM before escalation");
  assert.ok(h.killsOn("SIGKILL", -4102) >= 1, "detached grandchild process group must receive SIGKILL");
  assert.ok(h.killsOn("SIGKILL", 4102) >= 1, "detached grandchild PID must receive SIGKILL");
  assert.ok(h.killsOn("SIGKILL", -4100) >= 1, "root group is part of the escalation union");
  assert.equal(h.proc(4102)?.alive, false, "grandchild must be dead when stopTree resolves");
  assert.equal(h.proc(4102)?.endedBy, "SIGKILL");
  assert.equal(h.proc(4100)?.alive, false);
  assert.ok(h.elapsed() >= 1500, "SIGKILL only after the full grace window elapsed with a survivor");
  assert.ok(h.elapsed() < 2000, "stopTree must resolve promptly after the SIGKILL confirmation");
});

test("AE-01 stopTree: waits for a slow-but-tracked grandchild instead of returning when the root group empties", async () => {
  const h = createHarness([
    { pid: 4100, ppid: process.pid, pgid: 4100 },
    { pid: 4102, ppid: 4100, pgid: 4102, dieAfterTermMs: 200 },
  ]);
  await h.run(4100);
  assert.equal(h.proc(4100)?.alive, false);
  assert.equal(h.proc(4102)?.alive, false);
  assert.equal(h.delays.length, 5, "polled until virtual t=+200ms when the tracked grandchild exited");
  assert.equal(h.elapsed(), 200, "returned as soon as every tracked target exited, not at the grace deadline");
  assert.equal(h.sent("SIGKILL").length, 0, "no escalation when all targets exit in time");
});

test("AE-01 stopTree: all tracked targets exiting immediately returns without waiting or escalating", async () => {
  const h = createHarness([
    { pid: 4100, ppid: process.pid, pgid: 4100 },
    { pid: 4102, ppid: 4100, pgid: 4102 },
  ]);
  await h.run(4100);
  assert.equal(h.proc(4100)?.alive, false);
  assert.equal(h.proc(4102)?.alive, false);
  assert.equal(h.delays.length, 0, "no grace polling when the first liveness check already shows an empty tree");
  assert.equal(h.elapsed(), 0);
  assert.equal(h.sent("SIGKILL").length, 0);
});

test("AE-01 stopTree: a target that survives SIGKILL makes stopTree reject after confirmation", async () => {
  const h = createHarness([
    { pid: 4100, ppid: process.pid, pgid: 4100 },
    { pid: 4102, ppid: 4100, pgid: 4102, ignoresTerm: true, ignoresKill: true },
  ]);
  await assert.rejects(h.run(4100), (error: unknown) => {
    assert.ok(error instanceof Error, "LifecycleStopError is an Error");
    assert.match(error.message, /无法确认核心操作进程(?:树|组) 4100 已终止/);
    return true;
  });
  assert.ok(h.killsOn("SIGKILL", -4102) >= 1, "SIGKILL was attempted on the surviving grandchild group");
  assert.ok(h.killsOn("SIGKILL", 4102) >= 1, "SIGKILL was attempted on the surviving grandchild PID");
  assert.equal(h.proc(4102)?.alive, true);
  assert.ok(h.elapsed() >= 2500, "grace window plus SIGKILL confirmation window both elapsed before rejecting");
  assert.ok(h.elapsed() < 3000, "rejects promptly after the SIGKILL confirmation window");
});

test("AE-01 stopTree: ps unavailable falls back to the root PID/PGID and still escalates a root that ignores SIGTERM", async () => {
  const h = createHarness([
    { pid: 4100, ppid: process.pid, pgid: 4100, ignoresTerm: true },
  ], { psAvailable: false });
  await h.run(4100);
  assert.ok(h.killsOn("SIGTERM", -4100) >= 1, "fallback SIGTERM reaches the root group");
  assert.ok(h.killsOn("SIGKILL", -4100) >= 1, "fallback SIGKILL reaches the root group after grace");
  assert.equal(h.proc(4100)?.alive, false);
  assert.ok(h.elapsed() >= 1500 && h.elapsed() < 2000);
});

test("AE-01 stopTree: live root + detached grandchild lost from the rescan — escalation is first snapshot ∪ rescan and waits for the union", async () => {
  // Root and middle parent stay in group 4100; the detached grandchild G leads group 4102
  // under middle parent 4101. Middle parent 4101 exits on SIGTERM, so the post-grace ps
  // projection no longer links G to the live root and the rescan loses it. A new child B
  // (4103/4103) is spawned by the still-live root during the grace window and only the
  // rescan can see it.
  const h = createHarness([
    { pid: 4100, ppid: process.pid, pgid: 4100, ignoresTerm: true },
    { pid: 4101, ppid: 4100, pgid: 4100 },
    { pid: 4102, ppid: 4101, pgid: 4102, ignoresTerm: true },
  ], {
    scheduled: [{ at: START + 120, proc: { pid: 4103, ppid: 4100, pgid: 4103, ignoresTerm: true } }],
  });
  await h.run(4100);
  for (const pid of [-4100, 4100, -4102, 4102, -4103, 4103]) {
    assert.ok(h.killsOn("SIGKILL", pid) >= 1, "SIGKILL must cover " + pid + " from the first snapshot ∪ live-root rescan");
  }
  assert.equal(h.proc(4100)?.alive, false, "live root killed");
  assert.equal(h.proc(4101)?.alive, false, "middle parent exited during grace");
  assert.equal(h.proc(4102)?.alive, false, "detached grandchild lost by the rescan still killed from first snapshot");
  assert.equal(h.proc(4103)?.alive, false, "new child found only by the rescan killed too");
  assert.ok(h.psCalls() >= 2, "a live root is rescanned after the grace window");
  assert.ok(h.elapsed() >= 1500 && h.elapsed() < 2000);
});
