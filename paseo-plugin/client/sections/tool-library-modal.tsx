/**
 * R33 (dispatch 107-B): the tool experience library management modal.
 *
 * Two inner tabs (工具与脚本 / 主机画像) in the R32 plain-Chinese card style:
 * tool cards carry category/platform/status badges, the prominent 不适用于
 * anti-misuse boundary, an on-demand PLAYBOOK.md that follows theme.fontSize,
 * and per-script side-effect badges + authorization notes with real toggle /
 * Confirm-delete presses. Host cards show installed vs remote-backflow
 * (未装插件) badges and Chinese tool statuses. Zero bare English enums.
 *
 * This modal is opened from the overview card; the SettingsScreen top tabs
 * and the MethodologyModal inner tabs are intentionally untouched.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { Modal, SettingsCard, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import {
  evolverToolLibraryRpc,
  type EvolverToolLibraryResult,
  type ToolSummaryView,
} from "../../shared/contracts.ts";
import {
  hostToolStatusLabel,
  toolCategoryLabel,
  toolPlatformLabel,
  toolSideEffectLabel,
  toolStatusLabel,
} from "../../shared/plain-labels.ts";
import {
  ActionButton, ButtonRow, Confirm, FieldRow, Pill, SelectRow, TabBar,
  message, queryRoot, useAction, type Theme,
} from "./common.tsx";

const tabs = [
  { id: "tools", title: "工具与脚本" },
  { id: "hosts", title: "主机画像" },
] as const;

type InnerTab = (typeof tabs)[number]["id"];

interface DeleteRequest {
  kind: "tool" | "script" | "host";
  toolId?: string;
  scriptId?: string;
  hostId?: string;
  label: string;
}

function StatusPill({ status, theme }: { status: string; theme: Theme }) {
  return <Pill label={toolStatusLabel(status)} tone={status === "active" ? "success" : "muted"} theme={theme} />;
}

function HostStatusPill({ status, theme }: { status: string; theme: Theme }) {
  const tone = status === "preferred" ? "success" : status === "available" ? "success"
    : status === "degraded" ? "warning" : "muted";
  return <Pill label={hostToolStatusLabel(status)} tone={tone} theme={theme} />;
}

function NotForBlock({ notFor, theme }: { notFor: string[]; theme: Theme }) {
  const fontSize = theme.fontSize?.base ?? 14;
  return <View style={{ paddingHorizontal: 16, paddingBottom: 12, gap: 4 }}>
    <Text style={{ color: theme.colors.statusWarning, fontSize: theme.fontSize?.sm ?? 13, fontWeight: "600" }}>
      不适用于（防串用边界）
    </Text>
    {notFor.map((item, index) =>
      <Text key={index} style={{ color: theme.colors.foreground, fontSize, lineHeight: Math.round(fontSize * 1.55) }}>
        · {item}
      </Text>)}
  </View>;
}

function ScriptRows({ toolId, scripts, theme, onToggle, onDelete }: {
  toolId: string;
  scripts: NonNullable<EvolverToolLibraryResult["scripts"]>;
  theme: Theme;
  onToggle(scriptId: string, status: "active" | "disabled"): void;
  onDelete(scriptId: string, title: string): void;
}) {
  const fontSize = theme.fontSize?.base ?? 14;
  if (!scripts.length) {
    return <FieldRow label="暂无脚本" hint="登记实测跑通的参数化脚本后可在此复用。" theme={theme} />;
  }
  return <>{scripts.map((script) =>
    <View key={script.id}>
      <FieldRow label={script.title} hint={script.summary} theme={theme}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap", flexShrink: 0 }}>
          <Pill label={toolSideEffectLabel(script.sideEffect)}
            tone={script.sideEffect === "read-only" ? "success" : script.sideEffect === "write" ? "warning" : "danger"} theme={theme} />
          <StatusPill status={script.status} theme={theme} />
        </View>
      </FieldRow>
      <View style={{ paddingHorizontal: 16, paddingBottom: 10, gap: 4 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 13, lineHeight: 18 }}>
          {script.authNote}
        </Text>
        {script.parameters.length > 0 &&
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 13, lineHeight: 18 }}>
            参数：{script.parameters.map((param) => param.name + (param.required ? "（必填）" : "")).join("、")}
          </Text>}
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 13, lineHeight: 18 }}>
          用法：{script.usage}
        </Text>
        <View style={{ flexDirection: "row", gap: 8, marginTop: 4, flexWrap: "wrap" }}>
          <ActionButton size="sm" label={script.status === "active" ? "停用脚本" : "启用脚本"}
            onPress={() => onToggle(script.id, script.status === "active" ? "disabled" : "active")} theme={theme} />
          <ActionButton size="sm" variant="danger" label="删除脚本" onPress={() => onDelete(script.id, script.title)} theme={theme} />
        </View>
      </View>
    </View>)}
  </>;
}

function ToolCard({ tool, host, theme, onToggleTool, onDeleteTool, onToggleScript, onDeleteScript }: {
  tool: ToolSummaryView; host: string; theme: Theme;
  onToggleTool(toolId: string, status: "active" | "disabled"): void;
  onDeleteTool(toolId: string, name: string): void;
  onToggleScript(toolId: string, scriptId: string, status: "active" | "disabled"): void;
  onDeleteScript(toolId: string, scriptId: string, title: string): void;
}) {
  const [open, setOpen] = useState(false);
  const rpc = useRpc(evolverToolLibraryRpc);
  const detail = useQuery({
    queryKey: [...queryRoot(host), "tool-library", "detail", tool.id],
    queryFn: () => rpc({ action: "read", id: tool.id }),
    enabled: open,
  });
  const fontSize = theme.fontSize?.base ?? 14;
  const data = detail.data;
  return <SettingsCard>
    <FieldRow label={tool.name} hint={tool.summary} theme={theme}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap", flexShrink: 0 }}>
        <Pill label={toolCategoryLabel(tool.category)} tone="muted" theme={theme} />
        <StatusPill status={tool.status} theme={theme} />
        <ActionButton size="sm" label={open ? "收起详情" : "展开详情"} onPress={() => setOpen(!open)} theme={theme} />
      </View>
    </FieldRow>
    <View style={{ paddingHorizontal: 16, paddingBottom: 8, flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
      {tool.platforms.map((platform) => <Pill key={platform} label={toolPlatformLabel(platform)} tone="muted" theme={theme} />)}
      {tool.hostStatus && <HostStatusPill status={tool.hostStatus} theme={theme} />}
    </View>
    <NotForBlock notFor={tool.notFor} theme={theme} />
    {open && <View>
      {detail.isFetching && <FieldRow label="读取中…" theme={theme} />}
      {detail.error && <FieldRow label="无法读取工具详情" error={message(detail.error)} theme={theme} />}
      {data?.ok === false && <FieldRow label="无法读取工具详情" error={data.error} theme={theme} />}
      {data?.ok && data.mode === "detail" && <View>
        {data.playbook
          ? <Text selectable style={{
              color: theme.colors.foreground, backgroundColor: theme.colors.surface0,
              fontSize, lineHeight: Math.round(fontSize * 1.55),
              marginHorizontal: 16, marginBottom: 10, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 8,
            }}>{data.playbook}</Text>
          : <FieldRow label="暂无操作手册" theme={theme} />}
        {(data.hostStatuses ?? []).length > 0 &&
          <FieldRow label="主机画像" hint={(data.hostStatuses ?? []).map((item) => item.displayName + "：" + hostToolStatusLabel(item.status)).join("、")} theme={theme} />}
        <ScriptRows toolId={tool.id} scripts={data.scripts ?? []} theme={theme}
          onToggle={(scriptId, status) => onToggleScript(tool.id, scriptId, status)}
          onDelete={(scriptId, title) => onDeleteScript(tool.id, scriptId, title)} />
      </View>}
      <ButtonRow fill={false}>
        <ActionButton size="sm" label={tool.status === "active" ? "停用工具" : "启用工具"}
          onPress={() => onToggleTool(tool.id, tool.status === "active" ? "disabled" : "active")} theme={theme} />
        <ActionButton size="sm" variant="danger" label="删除工具" onPress={() => onDeleteTool(tool.id, tool.name)} theme={theme} />
      </ButtonRow>
    </View>}
  </SettingsCard>;
}

function HostCard({ host, hostId, displayName, theme, onDeleteHost }: {
  host: string; hostId: string; displayName: string; theme: Theme;
  onDeleteHost(hostId: string, name: string): void;
}) {
  const rpc = useRpc(evolverToolLibraryRpc);
  const profile = useQuery({
    queryKey: [...queryRoot(host), "tool-library", "host", hostId],
    queryFn: () => rpc({ action: "read", host: hostId }),
  });
  const data = profile.data;
  const hostInfo = data?.ok && data.mode === "host-profile" ? data.host : undefined;
  const toolsById = new Map((data?.ok && data.mode === "host-profile" ? (data.tools ?? []) : []).map((tool) => [tool.id, tool]));
  const records = hostInfo?.tools ?? [];
  return <SettingsCard>
    <FieldRow label={displayName} hint={hostInfo ? toolPlatformLabel(hostInfo.os) : undefined} theme={theme}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
        {hostInfo && <Pill label={hostInfo.hasEvolver ? "已装插件" : "远程回流（未装插件）"} tone={hostInfo.hasEvolver ? "success" : "warning"} theme={theme} />}
        <ActionButton size="sm" variant="danger" label="删除主机" onPress={() => onDeleteHost(hostId, displayName)} theme={theme} />
      </View>
    </FieldRow>
    {profile.isFetching && <SettingsRow label="读取中…" />}
    {data?.ok === false && <SettingsRow label="无法读取主机画像" error={data.error} />}
    {data?.ok && data.mode === "host-profile" && <View>
      {records.map((record) => {
        const matched = toolsById.get(record.toolId);
        const versionHint = record.version?.trim() ? "版本 " + record.version.trim() : "";
        const notesHint = record.notes?.trim() ?? "";
        const hint = matched
          ? [matched.summary, versionHint, notesHint].filter(Boolean).join(" · ")
          : ["未建工具手册", versionHint, notesHint].filter(Boolean).join(" · ");
        return <FieldRow key={record.toolId} label={matched ? matched.name : record.toolId} hint={hint} theme={theme}>
          <HostStatusPill status={record.status} theme={theme} />
        </FieldRow>;
      })}
      {!records.length && <FieldRow label="暂无工具记录" theme={theme} />}
    </View>}
  </SettingsCard>;
}

export function ToolLibraryModal({ host, theme, onClose }: {
  host: string; theme: Theme; onClose(): void;
}) {
  const [tab, setTab] = useState<InnerTab>("tools");
  const [hostFilter, setHostFilter] = useState("");
  const [deleteRequest, setDeleteRequest] = useState<DeleteRequest | null>(null);
  const rpc = useRpc(evolverToolLibraryRpc);
  const list = useQuery({
    queryKey: [...queryRoot(host), "tool-library", "list", hostFilter],
    queryFn: () => rpc({ action: "list", ...(hostFilter ? { host: hostFilter } : {}), includeDisabled: true }),
  });
  const toggle = useAction(rpc, { host, success: "已切换状态" });
  const remove = useAction(rpc, {
    host,
    success: "已删除",
    after: (result) => { if (result.ok) setDeleteRequest(null); },
  });
  const data = list.data;
  const tools = data?.ok ? data.tools ?? [] : [];
  const hosts = data?.ok ? data.hosts ?? [] : [];
  const hostOptions = [{ value: "", label: "全部主机" }, ...hosts.map((item) => ({ value: item.hostId, label: item.displayName }))];

  return <Modal title="工具经验库" open onOpenChange={(open) => { if (!open) onClose(); }}>
    <Modal.Content>
      <TabBar compact items={tabs} value={tab} onChange={setTab} theme={theme} />
      {tab === "tools" && <SettingsSection title="工具与脚本">
        <SettingsCard>
          <SelectRow label="主机" value={hostFilter} options={hostOptions} onValueChange={setHostFilter}
            disabled={!hosts.length} theme={theme} />
        </SettingsCard>
        {list.isFetching && <SettingsCard><SettingsRow label="读取中…" /></SettingsCard>}
        {list.error && <SettingsCard><SettingsRow label="无法读取工具经验库" error={message(list.error)} /></SettingsCard>}
        {data?.ok === false && <SettingsCard><SettingsRow label="无法读取工具经验库" error={data.error} /></SettingsCard>}
        {data?.ok && !tools.length && <SettingsCard>
          <SettingsRow label={hostFilter ? "该主机暂无工具记录" : "暂无工具经验"} hint="实测跑通并脱敏后，可通过登记工具经验沉淀复用。" />
        </SettingsCard>}
        {tools.map((tool) =>
          <ToolCard key={tool.id} tool={tool} host={host} theme={theme}
            onToggleTool={(toolId, status) => toggle.mutate({ action: "toggle", toolId, status })}
            onDeleteTool={(toolId, name) => setDeleteRequest({ kind: "tool", toolId, label: name })}
            onToggleScript={(toolId, scriptId, status) => toggle.mutate({ action: "toggle", toolId, scriptId, status })}
            onDeleteScript={(toolId, scriptId, title) => setDeleteRequest({ kind: "script", toolId, scriptId, label: title })} />)}
      </SettingsSection>}
      {tab === "hosts" && <SettingsSection title="主机画像">
        {list.isFetching && <SettingsCard><SettingsRow label="读取中…" /></SettingsCard>}
        {data?.ok && !hosts.length && <SettingsCard>
          <SettingsRow label="暂无主机画像" hint="可回流登记未装插件的远程主机工具画像。" />
        </SettingsCard>}
        {hosts.map((item) =>
          <HostCard key={item.hostId} host={host} hostId={item.hostId} displayName={item.displayName} theme={theme}
            onDeleteHost={(hostId, name) => setDeleteRequest({ kind: "host", hostId, label: name })} />)}
      </SettingsSection>}
    </Modal.Content>
    {deleteRequest && <Confirm
      title={deleteRequest.kind === "tool" ? "删除工具" : deleteRequest.kind === "script" ? "删除脚本" : "删除主机画像"}
      note={"确认删除「" + deleteRequest.label + "」？删除后不可恢复，相关经验与脚本将一并移除。"}
      confirmLabel="确认删除"
      danger
      theme={theme}
      busy={remove.isPending}
      onClose={() => setDeleteRequest(null)}
      onConfirm={() => {
        if (deleteRequest.kind === "host") remove.mutate({ action: "delete", hostId: deleteRequest.hostId });
        else if (deleteRequest.kind === "script") remove.mutate({ action: "delete", toolId: deleteRequest.toolId, scriptId: deleteRequest.scriptId });
        else remove.mutate({ action: "delete", toolId: deleteRequest.toolId });
      }} />}
  </Modal>;
}
