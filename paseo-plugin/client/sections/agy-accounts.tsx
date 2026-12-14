import { useRpc } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { evolverAccountMarksRpc } from "../../shared/contracts.ts";
import { ActionRow, formatTime, message, queryRoot, useAction, type Theme } from "./common.tsx";

/**
 * P11: agy 账号标记分区。列出被永久标记（仅资格失败）的账号，支持逐个清除与
 * 全部清除；同时明示账号提供接口状态——降级时展示具体原因，绝不静默。
 * 标记只影响进化选号，不改变聊天会话的全局登录。
 *
 * 克制原则：当本机未配置 antigravity-cli 且账号提供接口未发现、又没有任何标记
 * 可管理时，只显示一条中性折叠提示，不再把降级原因当作告警横幅刷存在感。一旦
 * 配置了 antigravity 或已有标记，则恢复完整的状态/标记展示。
 */
export function AgyAccountsSection({ host, cliReady, theme, antigravityConfigured }: {
  host: string; cliReady: boolean; theme: Theme; antigravityConfigured?: boolean;
}) {
  const readMarks = useRpc(evolverAccountMarksRpc);
  const marks = useQuery({
    queryKey: [...queryRoot(host), "account-marks"],
    queryFn: () => readMarks({ action: "list" }),
    enabled: cliReady,
  });
  const clear = useAction((accountId: string) => readMarks({ action: "clear", accountId }), {
    host, success: "已清除该账号标记，下次进化可重新选用。",
  });
  const clearAll = useAction(() => readMarks({ action: "clear-all" }), {
    host, success: "已清除全部账号标记。",
  });
  if (!cliReady) return null;
  const data = marks.data;
  const busy = clear.isPending || clearAll.isPending;
  const provider = data?.provider;
  const listError = marks.error ? message(marks.error) : data && !data.ok ? data.error : null;
  const hasMarks = Boolean(data && data.ok && data.marks.length > 0);
  // Restrained neutral state: the feature is simply inactive for this host (no
  // antigravity, no provider, nothing to manage) — a single muted note, not an alarm.
  if (!antigravityConfigured && provider && !provider.available && !hasMarks && !listError) {
    return <SettingsSection title="agy 账号标记">
      <SettingsCard>
        <SettingsRow label="未启用 Antigravity 账号" hint="启用 Antigravity 账号提供接口后，资格失败的账号会在此标记并排除；当前使用全局登录，无需管理。" />
      </SettingsCard>
    </SettingsSection>;
  }
  return <SettingsSection title="agy 账号标记">
    <SettingsCard>
      <SettingsRow label="账号提供接口"
        hint={provider ? (provider.available ? "运行中：进化前自动选择额度充足的账号" : provider.label)
          : listError ? "状态未知（读取失败）" : "读取中…"} />
      {listError ? <SettingsRow label="无法读取账号标记" error={listError} />
        : data && data.marks.length === 0 ? <SettingsRow label="暂无被标记账号" hint="打印模式资格失败的账号会被永久标记并排除，清除后可重新参与选号。" />
        : (data?.marks ?? []).map((mark) => <ActionRow key={mark.accountId} label={mark.email}
          hint={"资格失败，已永久标记 · " + formatTime(mark.markedAt) + " · 来源运行 " + (mark.runId || "未知")}
          actionLabel={clear.isPending && clear.variables === mark.accountId ? "清除中…" : "清除"}
          disabled={busy} onPress={() => clear.mutate(mark.accountId)} theme={theme} />)}
      {data && data.ok && data.marks.length > 0 && <ActionRow label="清除全部标记" hint="清除后所有账号重新参与选号"
        actionLabel={clearAll.isPending ? "清除中…" : "全部清除"} disabled={busy} onPress={() => clearAll.mutate()} theme={theme} />}
    </SettingsCard>
  </SettingsSection>;
}
