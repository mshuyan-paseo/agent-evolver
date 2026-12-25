import type { PluginServerContext } from "@getpaseo/plugin/server";
import fs from "node:fs";
import os from "node:os";
import {
  buildEvolverToolsHint,
  createEvolverTools,
  selectEvolverTools,
  shouldInjectEvolverTools,
} from "./server/agent-tools.ts";
import {
  getEvolverStatus,
  previewCollectDryRun,
  recordMistake,
  scheduleStartupUpdateCheck,
  syncMethodology,
  getEvolverConfig,
  checkEvolverPush,
  createEvolutionSession,
  runEvolverEvolve,
  runEvolverDoctor,
  manageEvolverScheduler,
  getEvolverLogs,
  manageEvolverProject,
  inspectEvolverMethodology,
  applyEvolverGlobalReview,
  installOrUpdateCore,
  uninstallCoreFromPlugin,
} from "./server/evolver-bridge.ts";
import {
  evolverEvolveDryRunRpc,
  evolverRecordMistakeRpc,
  evolverStatusRpc,
  evolverSyncRpc,
  evolverConfigGetRpc,
  evolverConfigSaveRpc,
  evolverCredentialsRpc,
  evolverHttpsCredentialWriteRpc,
  evolverEvolveRpc,
  evolverRollbackRpc,
  evolverDoctorRpc,
  evolverPushCheckRpc,
  evolverSchedulerRpc,
  evolverLogsRpc,
  evolverProjectRpc,
  evolverInspectRpc,
  evolverReviewApplyRpc,
  evolverCoreInstallRpc,
  evolverCoreUninstallRpc,
  evolverAccountMarksRpc,
  evolverToolLibraryRpc,
  type CoreAutoUpgrade,
  type EvolverCoreInstallInput,
} from "./shared/contracts.ts";
import {
  deleteToolLibrary,
  listToolLibrary,
  lookupToolLibrary,
  toggleToolLibrary,
} from "./server/tool-library.ts";
import { createBackgroundSession } from "./server/background-session.ts";
import { manageAccountMarks } from "./server/account-marks.ts";
import { manageEvolverCredentials, runEvolverReleaseRollback, saveEvolverPluginConfig, writeEvolverHttpsCredential } from "./server/rule-settings.ts";
import { createCoreWriteGate, requireCompatibleCore } from "./server/control-plane.ts";
import { syncModelSchema } from "./shared/sync-model.ts";
import { DEFAULT_EVOLVER_SETTINGS, evolverSettings, type EvolverSettingsValues } from "./shared/settings.ts";
import { evolverReportsRpc } from "./shared/reports.ts";
import { pluginVersion, supportsReports } from "./shared/version.ts";
import { advanceReportState, listEvolverReports, manageEvolverReports, readReportState, reportDirectory } from "./server/reports.ts";
import { startReportWatching } from "./server/report-notifications.ts";
import { autoUpgradeManagedCore, cleanBridgeDetail } from "./server/core-lifecycle.ts";
import { detectCoreVersion, resolveDataHome, runCliQuiet } from "./server/cli-process.ts";
import { createFallbackScheduler } from "./server/fallback-scheduler.ts";
import { guardRpcThrows, sanitizeForRpc } from "./server/result-sanitize.ts";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(evolverSettings);
  const lifecycleAbort = new AbortController();
  const writeGate = createCoreWriteGate();
  let disposed = false;
  let autoHome: string | undefined;
  let autoUpgrade: CoreAutoUpgrade = { state: "skipped", from: null, to: pluginVersion, reason: "scheduled", at: new Date().toISOString() };
  let finishStartup: () => void = () => {};
  const startupUpgrade = new Promise<void>((resolve) => { finishStartup = resolve; });

  async function requireValues(): Promise<EvolverSettingsValues> {
    if (disposed) throw new Error("插件已停用");
    let state: Awaited<ReturnType<typeof settings.read>>;
    try {
      state = await settings.read();
    } catch {
      throw new Error("无法读取当前插件设置，操作已停止");
    }
    if (disposed) throw new Error("插件已停用");
    if (state.status !== "ready") throw new Error("当前插件设置无效，操作已停止");
    return state.values;
  }

  async function readValues(): Promise<EvolverSettingsValues> {
    try {
      return await requireValues();
    } catch {
      return DEFAULT_EVOLVER_SETTINGS;
    }
  }

  // R118 S6: atomically acquire a shared writer lease while no upgrade/swap is
  // active. The lease stays held through the compatibility probe (which may
  // spawn the CLI) and the caller's entire write operation; auto-upgrade and
  // manual install/uninstall take the exclusive side and wait for it to drain.
  async function acquireCoreWrites(): Promise<{ values: EvolverSettingsValues; release: () => void }> {
    const values = await requireValues();
    if (disposed) throw new Error("插件已停用");
    const lease = await writeGate.acquire(resolveDataHome(values.evolverHome), 10_000);
    if (!lease) {
      throw new Error("核心正在自动升级，写操作已暂停，请稍后重试");
    }
    try {
      if (disposed) throw new Error("插件已停用");
      await requireCompatibleCore(values);
      return { values, release: lease.release };
    } catch (error) {
      lease.release();
      throw error;
    }
  }

  async function withCoreWrites<T>(action: (values: EvolverSettingsValues) => Promise<T>): Promise<T> {
    const { values, release } = await acquireCoreWrites();
    try {
      return await action(values);
    } finally {
      release();
    }
  }

  /** Hold a shared lease for the entire lifetime of an already-settings-resolved CLI run. */
  async function withCoreLease<T>(opts: { evolverHome?: string } | undefined, action: () => Promise<T>): Promise<T> {
    if (disposed) throw new Error("插件已停用");
    const lease = await writeGate.acquire(resolveDataHome(opts?.evolverHome), 10_000);
    if (!lease) throw new Error("核心正在自动升级，写操作已暂停，请稍后重试");
    try {
      if (disposed) throw new Error("插件已停用");
      return await action();
    } finally {
      lease.release();
    }
  }

  const reports = typeof server.notifications?.send === "function" ? startReportWatching(async (signal) => {
    let { cliPath, evolverHome, reportNotify } = await requireValues();
    if (!supportsReports(detectCoreVersion({ cliPath, evolverHome }))) {
      // After upgrading a pre-report core, establish the initial cursor before its first new report.
      await startupUpgrade;
      ({ cliPath, evolverHome, reportNotify } = await requireValues());
    }
    const opts = { cliPath, evolverHome, signal };
    return {
      directory: reportDirectory(opts),
      bridge: { cliPath, evolverHome },
      notifications: !supportsReports(detectCoreVersion(opts)) ? undefined : {
        policy: reportNotify,
        list: () => listEvolverReports({ ...opts, timeoutMs: 15_000 }),
        readState: () => readReportState(opts),
        advance: (patch, initial) => advanceReportState(opts, patch, initial),
        send: (input) => server.notifications.send(input),
      },
    };
  }) : undefined;
  const evolution = createEvolutionSession(
    (input, opts) => withCoreLease(opts, () => runEvolverEvolve(input, opts)),
    () => reports?.check(),
  );
  // AE-1 (dispatch 100-D): the same background + poll + cancel paradigm as evolve,
  // generalized to every long CLI RPC. Each session merges lifecycleAbort.signal so
  // dispose() aborts the in-flight CLI tree (no orphans); background:true returns
  // { pending, runId } immediately and operation:"status" polls the structured result.
  const syncSession = createBackgroundSession(
    (input: { force?: boolean }, opts) => withCoreLease(opts, () =>
      syncMethodology({ force: input.force, cliPath: opts.cliPath, evolverHome: opts.evolverHome, signal: opts.signal })),
    { ok: true, skipped: false, reason: null, version: null, syncedTargets: [], warnings: [], error: null },
  );
  const coreInstallSession = createBackgroundSession(
    (input: EvolverCoreInstallInput, opts) => input.retryAutoUpgrade
      ? runUpgrade({ cliPath: opts.cliPath, evolverHome: opts.evolverHome })
      : writeGate.withUpgrade(resolveDataHome(opts.evolverHome), () =>
        installOrUpdateCore(input, { cliPath: opts.cliPath, evolverHome: opts.evolverHome, signal: opts.signal })),
    { ok: true, installedVersion: null, cliPath: null, evolverHome: "", coreDir: null, shimPath: null, packVersion: null,
      syncedTargets: [], scheduler: null, doctor: null, warnings: [], error: null },
  );
  const configSaveSession = createBackgroundSession(
    (input: Parameters<typeof saveEvolverPluginConfig>[0], opts) =>
      withCoreLease(opts, () => saveEvolverPluginConfig(input, { cliPath: opts.cliPath, evolverHome: opts.evolverHome, signal: opts.signal })),
    { ok: true, config: null, error: null },
  );
  const rollbackSession = createBackgroundSession(
    (input: Parameters<typeof runEvolverReleaseRollback>[0], opts) =>
      withCoreLease(opts, () => runEvolverReleaseRollback(input, { cliPath: opts.cliPath, evolverHome: opts.evolverHome, signal: opts.signal })),
    { ok: true, summary: "", error: null },
  );
  // G3-133-AE-01 (dispatch 134-B): the four long CLI RPCs 100-D left bare-awaited
  // (review-apply / project mutations / doctor / core-uninstall) now share the same
  // background + poll + cancel paradigm. Reads stay direct; mutations are background-
  // capable so the host 30s invoke cap never kills a lock-waiting / slow-probe CLI.
  const reviewApplySession = createBackgroundSession(
    (input: Parameters<typeof applyEvolverGlobalReview>[0], opts) =>
      withCoreLease(opts, () => applyEvolverGlobalReview(input, { cliPath: opts.cliPath, evolverHome: opts.evolverHome, signal: opts.signal })),
    { ok: true, summary: "", error: null },
  );
  const projectSession = createBackgroundSession(
    (input: Parameters<typeof manageEvolverProject>[0], opts) =>
      withCoreLease(opts, () => manageEvolverProject(input, { cliPath: opts.cliPath, evolverHome: opts.evolverHome, signal: opts.signal })),
    { ok: true, data: null, message: "", error: null },
  );
  const doctorSession = createBackgroundSession(
    (_input: { background?: boolean; operation?: "status" }, opts) =>
      runEvolverDoctor({ cliPath: opts.cliPath, evolverHome: opts.evolverHome, signal: opts.signal }),
    { ok: true, reportOk: true, checks: [], error: null },
  );
  const coreUninstallSession = createBackgroundSession(
    (input: Parameters<typeof uninstallCoreFromPlugin>[0], opts) =>
      writeGate.withUpgrade(resolveDataHome(opts.evolverHome), () =>
        uninstallCoreFromPlugin(input, { cliPath: opts.cliPath, evolverHome: opts.evolverHome, signal: opts.signal })),
    { ok: true, configRemoved: false, dataRemoved: false, coreRemoved: false,
      removedDataPaths: [], removedShims: [], preservedPaths: [], warnings: [], error: null },
  );
  let watchedConfig: { home: string; watch: fs.FSWatcher } | undefined;
  function watchSchedule(home?: string) {
    if (watchedConfig?.home === home) return;
    watchedConfig?.watch.close();
    watchedConfig = undefined;
    if (!home || disposed) return;
    try {
      const watch = fs.watch(home, { persistent: false }, (_event, file) => {
        if (file === "config.json" || file === null) void fallback.refresh();
      });
      watchedConfig = { home, watch };
      watch.on("error", () => { if (watchedConfig?.watch === watch) watchSchedule(); });
    } catch { /* Every scheduled wake still re-reads the current config. */ }
  }
  const fallback = createFallbackScheduler(async (signal) => {
    let values = await readValues();
    if (!values.fallbackScheduler) {
      watchSchedule();
      return { enabled: false };
    }
    await startupUpgrade;
    if (signal.aborted) return { enabled: false };
    values = await readValues();
    if (!values.fallbackScheduler) {
      watchSchedule();
      return { enabled: false };
    }
    const opts = { cliPath: values.cliPath, evolverHome: values.evolverHome, signal, trigger: "scheduler" as const };
    const home = resolveDataHome(values.evolverHome);
    watchSchedule(home);
    let config: Awaited<ReturnType<typeof requireCompatibleCore>>;
    try { config = await requireCompatibleCore(opts); }
    catch (error) { return { enabled: true, reason: cleanBridgeDetail(error instanceof Error ? error.message : String(error), opts) }; }
    const syncModel = config?.schemaVersion === 2 ? syncModelSchema.safeParse(config.syncModel).data : undefined;
    if (config?.schemaVersion === 2 && !syncModel) return { enabled: true, reason: "本机同步角色不可读，兜底未启用" };
    const allowed = syncModel ? [...(syncModel.pull.enabled ? ["sync" as const] : []),
      ...(syncModel.evolve.enabled ? ["daily", "weekly"] as const : [])] : undefined;
    const scheduler = await manageEvolverScheduler({ action: "status" }, opts);
    return {
      enabled: true,
      available: scheduler.ok ? scheduler.available : undefined,
      installed: scheduler.backend !== "none",
      schedule: syncModel && !scheduler.fallbackPlan ? undefined : scheduler.schedule ?? undefined,
      plans: scheduler.fallbackPlan,
      identity: home + "\0" + values.cliPath,
      tasks: allowed,
      reason: scheduler.error ?? (syncModel && !scheduler.fallbackPlan ? "核心没有提供可用的错峰计划，Paseo 兜底未启动。" : undefined),
      async run(task, runSignal) {
        if (runSignal.aborted || disposed) return { ok: false, message: "任务已取消" };
        if (task === "sync") {
          if (syncModel) {
            const { ok, error } = await withCoreLease(opts, () => syncMethodology({ ...opts, signal: runSignal }));
            return { ok, message: error ?? "定时同步已完成" };
          }
          try {
            await withCoreLease(opts, () => runCliQuiet(["sync", "--quiet", "--trigger", "scheduler"], { ...opts, timeoutMs: 900_000, signal: runSignal }));
            return { ok: true, message: "定时同步已完成" };
          } catch (error) {
            return { ok: false, message: cleanBridgeDetail(error instanceof Error ? error.message : String(error), opts) };
          }
        }
        // The timer already runs off-RPC. Wait here for the result and reuse the session's completion hook.
        const result = await evolution.invoke({ mode: task }, { ...opts, signal: runSignal });
        return { ok: result.ok, message: cleanBridgeDetail(result.error ?? result.summary, opts) };
      },
    };
  });
  const unsubscribeSettings = settings.subscribe?.((state) => {
    reports?.rebind();
    if ((state.status === "ready" && state.values.fallbackScheduler) || fallback.status().enabled) void fallback.refresh();
  });

  function setUpgrade(state: CoreAutoUpgrade) {
    if (disposed) return;
    autoUpgrade = state;
    const title = "[agent-evolver] 核心自动升级 " + state.state;
    if (state.state === "failed") console.error(title + "：" + state.error);
    else console.info(title + (state.reason ? "：" + state.reason : "：" + state.from + " → " + state.to));
  }
  function runUpgrade({ cliPath, evolverHome }: { cliPath?: string; evolverHome?: string }) {
    const home = resolveDataHome(evolverHome);
    // R118 S6: acquire the exclusive barrier before the upgrade state machine
    // can rename core/. Existing leases drain first; new writes wait/refuse.
    return writeGate.withUpgrade(home, () => autoUpgradeManagedCore({ cliPath, evolverHome, signal: lifecycleAbort.signal }, (state) => {
        autoHome = home;
        writeGate.note(state, home);
        setUpgrade(state);
      }));
  }
  const upgradeTimer = setTimeout(() => {
    void requireValues().then(runUpgrade).catch((error: unknown) => {
      // Settings read failed: no bridge opts exist; the helper still resolves env/default home.
      setUpgrade({ state: "skipped", reason: cleanBridgeDetail(error instanceof Error ? error.message : String(error)),
        from: null, to: pluginVersion, at: new Date().toISOString() });
    }).finally(finishStartup);
  }, 15_000);
  upgradeTimer.unref();

  // Keep the existing sync --if-stale check, but don't race a core replacement.
  const cancelStartupCheck = scheduleStartupUpdateCheck({
    readOptions: async () => {
      await startupUpgrade;
      const { cliPath, evolverHome, fallbackScheduler } = await requireValues();
      if (fallbackScheduler && !fallback.status().enabled) void fallback.refresh();
      return { cliPath, evolverHome };
    },
  });

  const unhook = server.addHook("agent.open.before", async ({ request }) => {
    if (disposed) return;
    const values = await readValues();
    if (values.injectTools === false || !shouldInjectEvolverTools(request)) return;
    // Honour the open's capabilities: a session that drops tools or blocks some
    // of them gets neither the tool nor a prompt line steering toward it.
    const allowedTools = selectEvolverTools(createEvolverTools({
      // Every agent-tool execution holds a shared lease for its whole CLI call.
      withSettings: (run) => withCoreWrites(run),
    }), request.capabilities);
    if (allowedTools.length === 0) return undefined;
    // The >=0.22.4 floor guarantees request.capabilities (the field arrived in 0.21.3); the
    // optional chain and `?? true` stay as a zero-cost defense-in-depth guard, not a version shim.
    const hint = (request.capabilities?.appendSystemPrompt ?? true) ? buildEvolverToolsHint(allowedTools.map((tool) => tool.name)) : undefined;
    return {
      ...request,
      appendSystemPrompt: hint ? [...(request.appendSystemPrompt ?? []), hint] : request.appendSystemPrompt,
      tools: [...request.tools, ...allowedTools],
    };
  });

  // R2 supplement: every registration is wrapped so a REJECTED invoke (displayed verbatim
  // by the client's message()) is sanitized at the boundary too, not just return values.
  server.handle(evolverStatusRpc, guardRpcThrows(readValues, async (input) => {
    const values = await readValues();
    const status = await getEvolverStatus({ cliPath: values.cliPath, evolverHome: values.evolverHome, includeScheduler: input.includeScheduler });
    return sanitizeForRpc("evolver.status", { ...status, hostname: os.hostname(), fallbackScheduler: fallback.status(),
      coreAutoUpgrade: autoHome === undefined || autoHome === status.evolverHome ? autoUpgrade : undefined }, values);
  }));

  server.handle(evolverSyncRpc, guardRpcThrows(readValues, async (input) => {
    if (input.operation === "status") {
      const values = await readValues();
      return sanitizeForRpc("evolver.sync", syncSession.status(values), values);
    }
    const values = await requireValues();
    return sanitizeForRpc("evolver.sync", await syncSession.invoke(input, { cliPath: values.cliPath, evolverHome: values.evolverHome, signal: lifecycleAbort.signal }, input.background), values);
  }));

  server.handle(evolverRecordMistakeRpc, guardRpcThrows(readValues, async (input) => {
    return withCoreWrites(async (values) =>
      sanitizeForRpc("evolver.record-mistake", await recordMistake(input, { cliPath: values.cliPath, evolverHome: values.evolverHome }), values));
  }));

  server.handle(evolverEvolveDryRunRpc, guardRpcThrows(readValues, async () => {
    return withCoreWrites(async (values) =>
      sanitizeForRpc("evolver.evolve-dry-run", await previewCollectDryRun({ cliPath: values.cliPath, evolverHome: values.evolverHome }), values));
  }));

  server.handle(evolverConfigGetRpc, guardRpcThrows(readValues, async (_input, { paseo }) => {
    const values = await readValues();
    return sanitizeForRpc("evolver.config-get", await getEvolverConfig(values, paseo), values);
  }));
  server.handle(evolverConfigSaveRpc, guardRpcThrows(readValues, async (input) => {
    if ("operation" in input) {
      const values = await readValues();
      return sanitizeForRpc("evolver.config-save", configSaveSession.status(values), values);
    }
    // Rule-source switch can be a long rebase: background-capable. Patch saves stay
    // synchronous (fast config writes / previews) so existing callers are unchanged.
    return withCoreWrites(async (values) => {
      const result = "source" in input
        ? await configSaveSession.invoke(input, { ...values, signal: lifecycleAbort.signal }, input.background)
        : await saveEvolverPluginConfig(input, values);
      if (result.ok && !result.preview && values.fallbackScheduler) await fallback.refresh();
      return sanitizeForRpc("evolver.config-save", result, values);
    });
  }));
  server.handle(evolverCredentialsRpc, guardRpcThrows(readValues, async (input) => {
    const values = await (input.action.endsWith("-status") || input.action === "test" || input.action === "ssh-inspect-host" ? readValues() : requireValues());
    return sanitizeForRpc("evolver.credentials", await manageEvolverCredentials(input, values), values);
  }));
  server.handle(evolverHttpsCredentialWriteRpc, guardRpcThrows(readValues, async (input) => {
    try { return sanitizeForRpc("evolver.https-credential-write", await writeEvolverHttpsCredential(input, await requireValues()), await readValues()); }
    catch { return sanitizeForRpc("evolver.https-credential-write", { ok: false, error: "核心当前不可写，未保存 HTTPS 凭据。" }, await readValues()); }
  }));
  server.handle(evolverEvolveRpc, guardRpcThrows(readValues, async (input) => {
    if ("operation" in input) {
      const values = await requireValues();
      return sanitizeForRpc("evolver.evolve", await evolution.invoke(input, values), values);
    }
    return withCoreWrites(async (values) =>
      sanitizeForRpc("evolver.evolve", await evolution.invoke(input, values), values));
  }));
  server.handle(evolverRollbackRpc, guardRpcThrows(readValues, async (input) => {
    if (input.operation === "status") {
      const values = await readValues();
      return sanitizeForRpc("evolver.rollback", rollbackSession.status(values), values);
    }
    // Preview is a fast read; revert/restore are long rebases and background-capable.
    if (input.operation === "preview") {
      const values = await readValues();
      return sanitizeForRpc("evolver.rollback", await runEvolverReleaseRollback(input, values), values);
    }
    const values = await requireValues();
    return sanitizeForRpc("evolver.rollback", await rollbackSession.invoke(input, { ...values, signal: lifecycleAbort.signal }, input.background), values);
  }));
  server.handle(evolverDoctorRpc, guardRpcThrows(readValues, async (input) => {
    if (input.operation === "status") {
      const values = await readValues();
      return sanitizeForRpc("evolver.doctor", doctorSession.status(values), values);
    }
    const values = await readValues();
    return sanitizeForRpc("evolver.doctor", await doctorSession.invoke(input, { cliPath: values.cliPath, evolverHome: values.evolverHome, signal: lifecycleAbort.signal }, input.background), values);
  }));
  server.handle(evolverPushCheckRpc, guardRpcThrows(readValues, async () => {
    const values = await readValues();
    return sanitizeForRpc("evolver.push-check", await checkEvolverPush(values), values);
  }));
  server.handle(evolverSchedulerRpc, guardRpcThrows(readValues, async (input) => {
    if (input.action === "status") {
      const values = await readValues();
      if (input.schedule) return sanitizeForRpc("evolver.scheduler", { ok: false, schedulerOk: false, backend: "none" as const, details: [], schedule: null, warnings: [],
        error: "请先在设置页保存定时时间，再启用已配置的定时任务。" }, values);
      const result = await manageEvolverScheduler(input, values);
      return sanitizeForRpc("evolver.scheduler", { ...result, fallbackScheduler: fallback.status() }, values);
    }
    return withCoreWrites(async (values) => {
      if (input.schedule) return sanitizeForRpc("evolver.scheduler", { ok: false, schedulerOk: false, backend: "none" as const, details: [], schedule: null, warnings: [],
        error: "请先在设置页保存定时时间，再启用已配置的定时任务。" }, values);
      const result = await manageEvolverScheduler(input, values);
      if (values.fallbackScheduler) await fallback.refresh();
      return sanitizeForRpc("evolver.scheduler", { ...result, fallbackScheduler: fallback.status() }, values);
    });
  }));
  server.handle(evolverLogsRpc, guardRpcThrows(readValues, async (input) => {
    const values = await readValues();
    return sanitizeForRpc("evolver.logs", await getEvolverLogs(input, values), values);
  }));
  // P11: agy account marks (list is read-only; clearing requires valid plugin settings).
  server.handle(evolverAccountMarksRpc, guardRpcThrows(readValues, async (input) => {
    const values = await (input.action === "list" ? readValues() : requireValues());
    return sanitizeForRpc("evolver.account-marks", await manageAccountMarks(input, { evolverHome: values.evolverHome, cliPath: values.cliPath }), values);
  }));
  server.handle(evolverReportsRpc, guardRpcThrows(readValues, async (input) => {
    const values = await (input.action === "list" ? readValues() : requireValues());
    const result = await manageEvolverReports(input, values);
    if (input.action === "list") reports?.check();
    return sanitizeForRpc("evolver.reports", result, values);
  }));
  server.handle(evolverProjectRpc, guardRpcThrows(readValues, async (input) => {
    if ("operation" in input) {
      const values = await readValues();
      return sanitizeForRpc("evolver.project", projectSession.status(values), values);
    }
    if (input.action === "list" || input.action === "status") {
      const values = await readValues();
      return sanitizeForRpc("evolver.project", await manageEvolverProject(input, values), values);
    }
    return withCoreWrites(async (values) => {
      if (input.action === "rollback") return sanitizeForRpc("evolver.project", { ok: false, data: null, message: "未执行项目回滚", error: "请使用新版撤销入口，整体恢复需要先确认预览。" }, values);
      return sanitizeForRpc("evolver.project", await projectSession.invoke(input, { cliPath: values.cliPath, evolverHome: values.evolverHome, signal: lifecycleAbort.signal }, input.background), values);
    });
  }));
  server.handle(evolverInspectRpc, guardRpcThrows(readValues, async () => {
    const values = await readValues();
    return sanitizeForRpc("evolver.inspect", await inspectEvolverMethodology(values), values);
  }));
  server.handle(evolverReviewApplyRpc, guardRpcThrows(readValues, async (input) => {
    if (input.operation === "status") {
      const values = await readValues();
      return sanitizeForRpc("evolver.review-apply", reviewApplySession.status(values), values);
    }
    return withCoreWrites(async (values) =>
      sanitizeForRpc("evolver.review-apply", await reviewApplySession.invoke(input, { cliPath: values.cliPath, evolverHome: values.evolverHome, signal: lifecycleAbort.signal }, input.background), values));
  }));

  // R33: tool library management. list/read are reads (degrade gracefully with
  // invalid settings); toggle/delete are core writes and require the write gate.
  server.handle(evolverToolLibraryRpc, guardRpcThrows(readValues, async (input) => {
    if (input.action === "list" || input.action === "read") {
      const values = await readValues();
      const opts = { cliPath: values.cliPath, evolverHome: values.evolverHome };
      if (input.action === "list") {
        return sanitizeForRpc("evolver.tool-library", await listToolLibrary({ host: input.host, query: input.query, includeDisabled: input.includeDisabled }, opts), values);
      }
      return sanitizeForRpc("evolver.tool-library", await lookupToolLibrary({ id: input.id, targetHost: input.host, includeDisabled: true }, opts), values);
    }
    return withCoreWrites(async (values) => {
      const opts = { cliPath: values.cliPath, evolverHome: values.evolverHome };
      if (input.action === "toggle") {
        return sanitizeForRpc("evolver.tool-library", await toggleToolLibrary({ toolId: input.toolId, scriptId: input.scriptId, status: input.status }, opts), values);
      }
      return sanitizeForRpc("evolver.tool-library", await deleteToolLibrary({ toolId: input.toolId, scriptId: input.scriptId, hostId: input.hostId }, opts), values);
    });
  }));

  server.handle(evolverCoreInstallRpc, guardRpcThrows(readValues, async (input) => {
    if (input.operation === "status") {
      const values = await readValues();
      return sanitizeForRpc("evolver.core-install", coreInstallSession.status(values), values);
    }
    const values = await requireValues();
    return sanitizeForRpc("evolver.core-install", await coreInstallSession.invoke(input, { ...values, signal: lifecycleAbort.signal }, input.background), values);
  }));
  server.handle(evolverCoreUninstallRpc, guardRpcThrows(readValues, async (input) => {
    if (input.operation === "status") {
      const values = await readValues();
      return sanitizeForRpc("evolver.core-uninstall", coreUninstallSession.status(values), values);
    }
    const { cliPath, evolverHome } = await requireValues();
    return sanitizeForRpc("evolver.core-uninstall", await coreUninstallSession.invoke(input, { cliPath, evolverHome, signal: lifecycleAbort.signal }, input.background), { cliPath, evolverHome });
  }));

  return () => {
    disposed = true;
    cancelStartupCheck();
    clearTimeout(upgradeTimer);
    finishStartup();
    unsubscribeSettings?.();
    fallback.dispose();
    watchSchedule();
    reports?.dispose();
    lifecycleAbort.abort();
    evolution.dispose();
    syncSession.dispose();
    coreInstallSession.dispose();
    configSaveSession.dispose();
    rollbackSession.dispose();
    reviewApplySession.dispose();
    projectSession.dispose();
    doctorSession.dispose();
    coreUninstallSession.dispose();
    writeGate.dispose();
    unhook();
  };
}
