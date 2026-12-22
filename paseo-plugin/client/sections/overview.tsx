import { useRpc } from "@getpaseo/plugin/client";
import { Modal, SettingsCard, SettingsRow, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import {
  evolverCoreInstallRpc, evolverEvolveRpc, evolverInspectRpc, evolverReviewApplyRpc, evolverSyncRpc, evolverToolLibraryRpc,
  type EvolverStatusResult, type PendingGlobalReview,
} from "../../shared/contracts.ts";
import { CoreInstallPrompt, useCoreInstallMutation, useCoreLifecycleBusy } from "./core-lifecycle.tsx";
import {
  ActionRow, SelectRow, ActionButton, ButtonRow, Confirm, formatTime, JsonText, message, MoreOptions, queryRoot, Result, useAction,
  useBackgroundAction, useBackgroundOperation, type Theme, type TopTab,
} from "./common.tsx";
import { evolveActionLabel, principleActionLabel } from "../../shared/plain-labels.ts";
import { toolLabels } from "./core-settings.tsx";
import { MethodologyModal } from "./methodology-modal.tsx";
import { ToolLibraryModal } from "./tool-library-modal.tsx";
import { LatestReport } from "./reports.tsx";
import type { SyncModel } from "../../shared/sync-model.ts";
import { syncFeedback } from "../sync-navigation.ts";

const scopes = [
  { value: "global", label: "全局规则" }, { value: "project", label: "仅项目规则" }, { value: "all", label: "全局与项目" },
] as const;
type RunMode = "daily" | "weekly";
type RunScope = typeof scopes[number]["value"];

const targetName = (target: string) => toolLabels[target as keyof typeof toolLabels] ?? target;

export function Overview({ host, active, status, theme, loading, error, refresh, openTab, openReport, syncModel }: {
  host: string; active: boolean; status?: EvolverStatusResult; theme: Theme; loading: boolean; error?: string;
  syncModel?: SyncModel;
  refresh(): void; openTab(tab: TopTab): void; openReport(id: string): void;
}) {
  const [mode, setMode] = useState<RunMode>("daily");
  const [scopeOverride, setScope] = useState<RunScope>();
  const scope = scopeOverride ?? (status?.defaultScope === "project" || status?.defaultScope === "all" ? status.defaultScope : "global");
  const [projectDir, setProject] = useState("");
  const [dryRun, setDryRun] = useState(false);
  const [force, setForce] = useState(false);
  const [evolveOpen, setEvolveOpen] = useState(false);
  const [showRaw, setShowRaw] = useState(false);
  const [rawJsonOpen, setRawJsonOpen] = useState(false);
  const [showMethodology, setShowMethodology] = useState(false);
  const [showToolLibrary, setShowToolLibrary] = useState(false);
  const [selectedReview, selectReview] = useState<PendingGlobalReview | null>(null);

  // AE-1: manual sync is a long CLI — trigger background:true and poll to completion.
  const sync = useBackgroundOperation(useRpc(evolverSyncRpc), "sync", { host, enabled: Boolean(status?.cliPath) });
  const evolveRpc = useRpc(evolverEvolveRpc);
  const cache = useQueryClient();
  const cliReady = Boolean(status?.cliPath);
  const lifecycleBusy = useCoreLifecycleBusy(host);
  const retryUpgrade = useCoreInstallMutation(host);
  const upgrade = status?.coreAutoUpgrade;
  const inspectRpc = useRpc(evolverInspectRpc);
  const inspect = useQuery({
    queryKey: [...queryRoot(host), "inspect"],
    queryFn: () => inspectRpc({}),
    enabled: cliReady && active,
  });
  const toolLibraryRpc = useRpc(evolverToolLibraryRpc);
  const toolLibrary = useQuery({
    queryKey: [...queryRoot(host), "tool-library", "overview"],
    queryFn: () => toolLibraryRpc({ action: "list" }),
    enabled: cliReady && active,
  });
  // G3-133-AE-01: review apply holds the pack write lock and may git-push — background:true
  // + poll keeps it off the host 30s cap; fresh isolates this dialog's result.
  const approve = useBackgroundAction(useRpc(evolverReviewApplyRpc), "review-apply", {
    host,
    fresh: true,
    success: (result) => result.summary || "已在本机生效",
    after: (result) => { if (result.ok) selectReview(null); },
  });
  const evolveKey = [...queryRoot(host), "evolution"];
  const evolution = useQuery({
    queryKey: evolveKey,
    queryFn: () => evolveRpc({ operation: "status" }),
    enabled: cliReady,
    refetchInterval: (query) => query.state.data?.pending ? 2_000 : false,
  });
  const evolve = useAction(evolveRpc, {
    after: (result) => {
      if (result.runId) cache.setQueryData(evolveKey, result);
      void evolution.refetch();
    },
  });
  const run = evolution.data;
  const completedRunId = run?.pending === false ? run.runId : undefined;
  useEffect(() => {
    if (!completedRunId) return;
    for (const section of ["status", "inspect", "projects", "logs", "reports"]) {
      void cache.invalidateQueries({ queryKey: [...queryRoot(host), section] });
    }
  }, [cache, completedRunId, host]);

  const evolving = evolve.isPending || run?.pending === true;
  const disabled = sync.isPending || evolving || approve.isPending || lifecycleBusy || !cliReady;
  const projects = (status?.projects ?? []).filter((item) => item.enabled);
  const selectedProject = projects.some((item) => item.rootPath === projectDir) ? projectDir : "";
  const score = status?.latestScorecard;
  const scopeLabel = scopes.find((item) => item.value === status?.defaultScope)?.label ?? "全局规则";
  const pendingReviews = inspect.data?.ok ? inspect.data.pendingReviews : [];
  const reviewCurrent = Boolean(selectedReview?.contentSha256 && pendingReviews.some((review) =>
    review.reviewArtifactPath === selectedReview.reviewArtifactPath && review.contentSha256 === selectedReview.contentSha256));
  useEffect(() => {
    if (selectedReview && !reviewCurrent) selectReview(null);
  }, [selectedReview, reviewCurrent]);
  const openMethodology = () => { setShowMethodology(true); if (!inspect.isFetching) void inspect.refetch(); };
  // R32: the raw evolve JSON is diagnostic evidence — show the plain conclusion
  // first and keep the JSON folded on demand.
  const raw = run?.raw ?? null;
  const rawAction = raw && typeof raw.action === "string" ? raw.action : null;
  const rawVersion = raw && typeof raw.newVersion === "string" ? raw.newVersion : null;
  const rawProposal = raw && typeof raw.proposal === "object" && raw.proposal !== null ? raw.proposal as Record<string, unknown> : null;
  const rawSummary = rawProposal && typeof rawProposal.analysisSummary === "string" ? rawProposal.analysisSummary
    : raw && typeof raw.summary === "string" ? raw.summary : null;

  if (!cliReady) {
    return <SettingsSection title="开始使用">
      <SettingsCard>
        <SettingsRow label={loading ? "正在查找核心…" : "安装核心后即可使用"}
          hint="自带一套默认规则，装好就能用。" error={error ?? status?.error} />
        <ActionRow label="已经装过？" hint="在「核心与维护」里指定安装路径" actionLabel="前往" onPress={() => openTab("maintenance")} theme={theme} />
      </SettingsCard>
      <CoreInstallPrompt host={host} status={status} disabled={!status?.ok} theme={theme} />
    </SettingsSection>;
  }

  return <>
    <LatestReport title="最新进化报告" host={host} active={active} coreVersion={status?.coreVersion} theme={theme} open={openReport} />
    {pendingReviews.length > 0 && <SettingsSection title="待审批">
        {pendingReviews.map((review) => <SettingsCard key={review.reviewArtifactPath}>
        <SettingsRow label={"新版本 " + review.version} hint={review.date + " · " + review.summary} />
        {review.proposal.principleChanges.map((change, index) => <SettingsRow key={change.id + ":" + index}
          label={principleActionLabel(change.action) + " " + change.id + (change.title ? " · " + change.title : "")}
          hint={change.actionText || undefined} />)}
        {!review.contentSha256 && <SettingsRow label="缺少校验信息" hint="请用新版核心重新生成后再审批。" />}
        <ButtonRow fill={false}>
          <ActionButton variant="primary" label="批准在本机生效" theme={theme}
            disabled={disabled || inspect.isFetching || Boolean(inspect.error) || !review.contentSha256}
            onPress={() => { approve.reset(); selectReview(review); }} />
        </ButtonRow>
      </SettingsCard>)}
    </SettingsSection>}

    {(upgrade?.state === "running" || upgrade?.state === "failed") && <SettingsSection title="核心升级">
      <SettingsCard>
        {upgrade.state === "running" ? <SettingsRow label={"正在把核心升级到 " + upgrade.to} />
          : <ActionRow label="核心自动升级失败" error={upgrade.error} actionLabel="重试升级" theme={theme}
            disabled={lifecycleBusy} onPress={() => retryUpgrade.mutate({ retryAutoUpgrade: true })} />}
      </SettingsCard>
    </SettingsSection>}

    {!status?.installed && <SettingsSection title="还差一步">
      <SettingsCard>
        <ActionRow label="还没有获取规则" hint="可以到「核心与维护」配置规则仓库" actionLabel="去设置" onPress={() => openTab("maintenance")} theme={theme} />
      </SettingsCard>
    </SettingsSection>}

    <SettingsSection title="状态">
      <SettingsCard>
        <ButtonRow fill={false}>
          <ActionButton size="sm" label={loading || inspect.isFetching ? "刷新中…" : "刷新"}
            disabled={loading || inspect.isFetching} onPress={() => { refresh(); void inspect.refetch(); }} theme={theme} />
        </ButtonRow>
        <SettingsRow label="规则版本" error={error ?? status?.error}
          hint={(status?.packVersion ?? "尚未获取") +
            (status?.principleCount || status?.skillCount ? " · " + status.principleCount + " 条原则 · " + status.skillCount + " 个技能" : "")} />
        <SettingsRow label="上次远端检查" hint={formatTime(status?.lastCheckedAt)} />
        {/* Core records this only when a pull brought new content; a publishing host may never receive any. */}
        <SettingsRow label="上次收到新规则" hint={status?.lastPulledAt ? formatTime(status.lastPulledAt) : "暂无"} />
        <SettingsRow label="上次完整部署" hint={formatTime(status?.lastSyncedAt) +
          (status?.deployedTargets.length ? " · " + status.deployedTargets.map(targetName).join("、") : "")} />
        <SettingsRow label="进化范围" hint={scopeLabel + (status?.projectsCount ? " · " + projects.length + "/" + status.projectsCount + " 个项目启用" : "")} />
        <SettingsRow label="最近评分" hint={score ? score.date + " · " + score.totalIncidents + " 个失误 · " +
          (score.rollbackDecision.shouldRollback ? "建议回滚" : "正常") : "暂无"} />
      </SettingsCard>
    </SettingsSection>

    <SettingsSection title="常用操作">
      <SettingsCard>
        <ButtonRow>
          <ActionButton flex variant="primary" label={evolving ? "进化中…" : "运行进化"} disabled={disabled || syncModel?.evolve.enabled === false}
            onPress={() => { setMode("daily"); setScope(undefined); setProject(""); setDryRun(false); setForce(false); setEvolveOpen(true); }} theme={theme} />
          <ActionButton flex label={sync.isPending ? "同步中…" : "同步"} disabled={disabled || syncModel?.pull.enabled !== true}
            onPress={() => sync.mutate({})} theme={theme} />
          <ActionButton flex label="查看规则" onPress={openMethodology} theme={theme} />
        </ButtonRow>
        {run?.runId && <Result label={run.pending ? "正在进化…" : run.ok ? "进化完成" : "进化未全部完成"} hint={run.summary} error={run.error} />}
        {run?.raw && !run.pending && <ActionRow label="进化详情" actionLabel="查看" onPress={() => { setRawJsonOpen(false); setShowRaw(true); }} theme={theme} />}
        {evolution.error && <Result label="无法读取进化状态" error={message(evolution.error)} />}
        {sync.data?.runId && sync.data.pending === false && <Result label={sync.data.ok ? "同步完成" : "同步未完成"} hint={syncFeedback(sync.data).message} error={sync.data.error} />}
        {sync.data?.warnings.map((warning, i) => <SettingsRow key={i} label="提示" hint={warning} />)}
      </SettingsCard>
    </SettingsSection>

    <SettingsSection title="工具经验库">
      <SettingsCard>
        <SettingsRow label="按需工具经验与主机画像"
          hint={toolLibrary.data?.ok
            ? (toolLibrary.data.tools?.length ?? 0) + " 个工具 · " + (toolLibrary.data.hosts?.length ?? 0) + " 台主机"
            : toolLibrary.isFetching ? "读取中…" : "暂不可用"}
          error={toolLibrary.data?.ok === false ? toolLibrary.data.error : undefined} />
        <ButtonRow fill={false}>
          <ActionButton label="查看工具库" onPress={() => setShowToolLibrary(true)} theme={theme} />
        </ButtonRow>
      </SettingsCard>
    </SettingsSection>


    {evolveOpen && <Confirm
      title="运行进化"
      note="分析近期会话并提炼规则，通常需要几分钟，可以关闭此页。"
      confirmLabel="开始"
      theme={theme}
      busy={evolve.isPending}
      disabled={disabled || (scope === "project" && !selectedProject)}
      onClose={() => setEvolveOpen(false)}
      onConfirm={() => {
        evolve.mutate({ mode, scope, ...(scope !== "global" && selectedProject ? { projectDir: selectedProject } : {}), dryRun, force, background: true });
        setEvolveOpen(false);
      }}>
      <SettingsCard>
        <SelectRow<RunMode> label="类型" value={mode} options={[{ label: "日常（近一天）", value: "daily" }, { label: "每周（近一周）", value: "weekly" }]}
          onValueChange={setMode} theme={theme} />
        <SelectRow<RunScope> label="范围" value={scope} options={scopes} onValueChange={setScope} theme={theme} />
        {scope !== "global" && <SelectRow label="项目" value={selectedProject} options={[
          { value: "", label: scope === "all" ? "全部启用的项目" : "请选择" },
          ...projects.map((item) => ({ value: item.rootPath, label: item.name })),
        ]} onValueChange={setProject} disabled={!projects.length} theme={theme} />}
        <SettingsSwitch label="只试运行" hint="只分析，不发布" value={dryRun} onValueChange={setDryRun} />
        <SettingsSwitch label="跳过前置检查" hint="证据不足时也强制运行" value={force} onValueChange={setForce} />
      </SettingsCard>
    </Confirm>}

    {selectedReview && <Confirm title="批准在本机生效"
      note={"应用 " + selectedReview.version + " 并部署到本机。只有推送开启时才会同步到规则仓库。"}
      confirmLabel="批准并应用"
      theme={theme}
      busy={approve.isPending}
      onClose={() => selectReview(null)}
      disabled={disabled || inspect.isFetching || Boolean(inspect.error) || !reviewCurrent}
      onConfirm={() => {
        if (!reviewCurrent || !selectedReview.contentSha256) return;
        approve.mutate({ reviewPath: selectedReview.reviewArtifactPath, expectedDigest: selectedReview.contentSha256 });
      }}>
      {(approve.data?.error || approve.error) && <SettingsCard>
        <Result label="发布失败" error={approve.data?.error ?? message(approve.error)} />
      </SettingsCard>}
    </Confirm>}

    {showRaw && <Modal title="进化详情" open onOpenChange={(open) => { setShowRaw(open); if (!open) setRawJsonOpen(false); }}>
      <Modal.Content>
        <SettingsCard>
          {raw && <SettingsRow label="结果" hint={rawAction ? evolveActionLabel(rawAction) : "未知"} />}
          {raw && rawVersion && <SettingsRow label="版本" hint={rawVersion} />}
          {raw && rawSummary && <SettingsRow label="摘要" hint={rawSummary} />}
          {!raw && <SettingsRow label="暂无进化详情数据" />}
          <MoreOptions title="原始数据（JSON）" open={rawJsonOpen} onToggle={() => setRawJsonOpen((old) => !old)} theme={theme} />
          {rawJsonOpen && <JsonText value={raw} theme={theme} />}
        </SettingsCard>
      </Modal.Content>
    </Modal>}
    {showMethodology && <MethodologyModal data={inspect.data} loading={inspect.isFetching}
      error={inspect.error ? message(inspect.error) : undefined} theme={theme}
      onClose={() => setShowMethodology(false)} refresh={() => { void inspect.refetch(); }} />}
    {showToolLibrary && <ToolLibraryModal host={host} theme={theme} onClose={() => setShowToolLibrary(false)} />}
  </>;
}
