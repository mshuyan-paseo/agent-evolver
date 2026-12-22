import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, SettingsCard, SettingsRow, SettingsSection, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Children, Fragment, isValidElement, useEffect, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

export type Theme = PluginSurfaceProps["theme"];
export type TopTab = "overview" | "generation" | "subscription" | "maintenance";

export const checkStatusLabels = { ok: "通过", warn: "警告", fail: "失败", info: "信息" } as const;
export const queryRoot = (host: string) => ["agent-evolver", host] as const;
export const configQueryKey = (host: string) => [...queryRoot(host), "config"] as const;
export const choice = <Value extends string>(values: readonly Value[]) => values.map((value) => ({ label: value, value }));

export function formatTime(date?: string | null) {
  return !date ? "从未" : Number.isFinite(Date.parse(date)) ? new Date(date).toLocaleString() : date;
}

export function message(error: unknown) {
  const text = error instanceof Error ? error.message : String(error);
  // G3-133-AE-01 (dispatch 134-B): a bare "Plugin RPC timed out" no longer proves the
  // operation is still running — a long CLI awaited inside the RPC may already have been
  // killed by the internal timeout. Long operations now run background:true (polled), so
  // this fallback only fires for an unexpected timeout; surface calm refresh-and-verify
  // guidance without claiming the operation is still in the background.
  if (/plugin\s+rpc\s+timed\s+out/i.test(text)) return "请求超时，请稍后刷新状态确认结果。";
  return text;
}

/**
 * AE-1 (dispatch 100-D): trigger a long CLI RPC with background:true (returns
 * { pending, runId } immediately) and poll operation:"status" every 2s until the full
 * structured result lands — the same paradigm as evolve. On completion the host's
 * queries are invalidated so status/config/inspect refresh. Omitting nothing here:
 * callers always go background; the server keeps the legacy await path for old callers.
 */
export function useBackgroundOperation<Input, Output extends { ok: boolean; error: string | null; pending?: boolean; runId?: string }>(
  rpc: (input: never) => Promise<Output>,
  keySuffix: string,
  opts: { host: string; enabled?: boolean; fresh?: boolean; mutationKey?: readonly unknown[]; onCompleted?: (result: Output) => void },
) {
  const invoke = rpc as unknown as (input: Record<string, unknown>) => Promise<Output>;
  const cache = useQueryClient();
  const key = [...queryRoot(opts.host), "background", keySuffix];
  // `fresh` (dialogs): only surface a result this instance triggered, never the server's
  // retained previous run on mount. Shared operations (sync) keep the latest across views.
  const [started, setStarted] = useState(false);
  const status = useQuery({
    queryKey: key,
    queryFn: () => invoke({ operation: "status" }),
    enabled: opts.enabled !== false,
    refetchInterval: (query) => (query.state.data as Output | undefined)?.pending ? 2_000 : false,
  });
  const trigger = useMutation({
    ...(opts.mutationKey ? { mutationKey: opts.mutationKey } : {}),
    mutationFn: (input: Input) => invoke({ ...(input as Record<string, unknown>), background: true }),
    onSuccess: (data) => {
      setStarted(true);
      if (data.runId) cache.setQueryData(key, data);
      void status.refetch();
    },
  });
  const rawData = (status.data ?? trigger.data) as Output | undefined;
  const data = opts.fresh && !started ? undefined : rawData;
  const isPending = trigger.isPending || data?.pending === true;
  const completedRunId = data?.pending === false ? data.runId : undefined;
  useEffect(() => {
    if (!completedRunId) return;
    void cache.invalidateQueries({ queryKey: queryRoot(opts.host) });
    opts.onCompleted?.(data as Output);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [completedRunId]);
  return {
    mutate: trigger.mutate,
    isPending,
    data,
    error: trigger.error,
    reset: () => { trigger.reset(); if (opts.fresh) setStarted(false); },
  };
}

const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const pad = (value: string) => value.padStart(2, "0");

/** Plain-language reading of the common cron shapes; anything else is shown verbatim. */
export function describeCron(expr: string) {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return "格式需为 5 段 cron";
  const [min, hour, dom, mon, dow] = parts as [string, string, string, string, string];
  const fixedTime = /^\d+$/.test(min) && /^\d+$/.test(hour) && Number(min) < 60 && Number(hour) < 24;
  if (fixedTime && dom === "*" && mon === "*") {
    const time = pad(hour) + ":" + pad(min);
    if (dow === "*") return "每天 " + time;
    if (/^[0-7]$/.test(dow)) return "每" + weekdays[Number(dow)]! + " " + time;
  }
  const step = /^\*\/(\d+)$/.exec(hour);
  if (step && /^\d+$/.test(min) && dom === "*" && mon === "*" && dow === "*") return "每 " + step[1] + " 小时";
  return "自定义：" + expr.trim();
}

type Outcome = { ok: boolean; error?: string | null };

export function useAction<Input, Output extends Outcome>(
  action: (input: Input) => Promise<Output>,
  options: { host?: string; success?: string | ((result: Output) => string); after?: (result: Output) => void } = {},
) {
  const toast = useToast();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: action,
    onSuccess: (data) => {
      if (options.host) void cache.invalidateQueries({ queryKey: queryRoot(options.host) });
      options.after?.(data);
      if (!data.ok) toast.error(data.error ?? "操作未完成");
      else if (options.success) {
        toast.show(typeof options.success === "function" ? options.success(data) : options.success, { variant: "success" });
      }
    },
    onError: (error) => toast.error(message(error)),
  });
}

/**
 * G3-133-AE-01 (dispatch 134-B): useAction semantics for a background-capable RPC —
 * trigger background:true, poll operation:"status" to the full structured result, toast
 * the outcome and invalidate host queries. `fresh` keeps a dialog's result isolated to
 * the run this instance triggered (never the server's retained previous run on mount).
 */
export function useBackgroundAction<Input, Output extends { ok: boolean; error: string | null; pending?: boolean; runId?: string }>(
  rpc: (input: never) => Promise<Output>,
  keySuffix: string,
  opts: { host: string; fresh?: boolean; success?: string | ((result: Output) => string); after?: (result: Output) => void },
) {
  const toast = useToast();
  const operation = useBackgroundOperation<Input, Output>(rpc, keySuffix, {
    host: opts.host,
    fresh: opts.fresh,
    onCompleted: (result) => {
      opts.after?.(result);
      if (!result.ok) toast.error(result.error ?? "操作未完成");
      else if (opts.success) toast.show(typeof opts.success === "function" ? opts.success(result) : opts.success, { variant: "success" });
    },
  });
  useEffect(() => {
    if (operation.error) toast.error(message(operation.error));
  }, [operation.error, toast]);
  return operation;
}

/**
 * AE-1: trigger a long RPC with background:true, then poll operation:"status" inside the
 * mutation until the structured result lands. Keeping the mutation pending for the whole
 * operation preserves useIsMutating-based busy tracking (core install/upgrade).
 */
export async function runBackgroundToCompletion<Input, Output extends { pending?: boolean }>(
  rpc: (input: never) => Promise<Output>,
  input: Input,
  intervalMs = 2_000,
): Promise<Output> {
  const invoke = rpc as unknown as (input: Record<string, unknown>) => Promise<Output>;
  let result = await invoke({ ...(input as Record<string, unknown>), background: true });
  while (result.pending) {
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    result = await invoke({ operation: "status" });
  }
  return result;
}

/** Pill button matching Paseo's native page actions. */
export function ActionButton({
  label, onPress, theme, variant = "secondary", size = "md", disabled, flex,
}: {
  label: string; onPress(): void; theme: Theme;
  variant?: "primary" | "secondary" | "danger"; size?: "md" | "sm"; disabled?: boolean; flex?: boolean;
}) {
  const colors = theme.colors;
  const primary = variant === "primary";
  const small = size === "sm";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        borderRadius: 999,
        minHeight: small ? 28 : 34,
        paddingHorizontal: small ? 12 : 16,
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        backgroundColor: primary ? colors.accent : colors.surface2,
        opacity: disabled ? 0.45 : pressed ? 0.75 : 1,
        ...(flex ? { flexGrow: 1, flexBasis: 0, minWidth: 0 } : {}),
      })}>
      <Text numberOfLines={1} style={{
        color: primary ? colors.accentForeground : variant === "danger" ? colors.statusDanger : colors.foreground,
        fontSize: small ? (theme.fontSize?.sm ?? 13) : (theme.fontSize?.base ?? 14),
        fontWeight: "600",
      }}>
        {label}
      </Text>
    </Pressable>
  );
}

/** A single row of buttons inside a card; `fill` makes every button share the width equally. */
export function ButtonRow({ children, fill = true }: { children: ReactNode; fill?: boolean }) {
  return (
    <View style={{
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 8,
      paddingHorizontal: 14,
      paddingVertical: 12,
      justifyContent: fill ? "flex-start" : "flex-end",
    }}>
      {children}
    </View>
  );
}

/** Card-body save row: appears only when the section has unsaved edits (U1: never in the heading trailing slot). */
export function SaveButton({ dirty, busy, disabled, theme, onSave }: {
  dirty: boolean; busy: boolean; disabled?: boolean; theme: Theme; onSave(): void;
}) {
  if (!dirty && !busy) return null;
  return <ButtonRow fill={false}>
    <ActionButton size="sm" variant="primary" label={busy ? "保存中…" : "保存"}
      disabled={busy || disabled} onPress={onSave} theme={theme} />
  </ButtonRow>;
}

// Visible rows of a settings group: fragments are flattened, empty slots are dropped.
function settingRows(children: ReactNode): { key: string; node: ReactNode }[] {
  const rows: { key: string; node: ReactNode }[] = [];
  function flatten(nodes: ReactNode, prefix: string): void {
    Children.toArray(nodes).forEach((node, index) => {
      if (node === "") return;
      const key = prefix + "/" + (isValidElement(node) && node.key !== null ? node.key : index);
      if (isValidElement<{ children?: ReactNode }>(node) && node.type === Fragment) {
        flatten(node.props.children, key);
      } else {
        rows.push({ key, node });
      }
    });
  }
  flatten(children, "");
  return rows;
}

/** Separates visible rows even when callers group them in fragments or arrays. */
export function Divided({ children, theme }: { children: ReactNode; theme: Theme }) {
  const rows = settingRows(children);
  return <View>{rows.map(({ key, node }, index) =>
    <View key={key} style={index > 0 ? { borderTopWidth: 1, borderTopColor: theme.colors.border } : undefined}>
      {node}
    </View>)}</View>;
}

type FieldRowProps = {
  label: string; hint?: string; error?: string | null; stacked?: boolean; theme: Theme; children?: ReactNode;
};

export function FieldRow({ label, hint, error, stacked, theme, children }: FieldRowProps) {
  const colors = theme.colors;
  return <View style={stacked ? { paddingHorizontal: 16, paddingVertical: 14, gap: 10 } : {
    flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12,
    paddingHorizontal: 16, paddingVertical: 14, minHeight: 54,
  }}>
    <View style={stacked ? undefined : { flex: 1, minWidth: 0 }}>
      <Text style={{ color: colors.foreground, fontSize: theme.fontSize?.lg ?? 15 }}>{label}</Text>
      {hint ? <Text style={{ color: colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 13, lineHeight: 18, marginTop: 2 }}>{hint}</Text> : null}
      {error ? <Text accessibilityRole="alert" style={{
        color: colors.statusDanger, fontSize: theme.fontSize?.sm ?? 13, lineHeight: 18, marginTop: 2,
      }}>{error}</Text> : null}
    </View>
    {children}
  </View>;
}

type RowLabel = Pick<FieldRowProps, "label" | "hint" | "error" | "theme">;

// 自定义实现说明：SelectRow 与原生 SettingsSelect 属性相近，但此处保留自定义实现——
// 它在行内联展开选项（不另开 Modal/Sheet），因此能嵌在已有 Confirm 模态内使用，且 >6 项
// 时可滚动；原生选择器的弹层行为在这些嵌套场景下不等价，强替会损坏交互。
export function SelectRow<Value extends string = string>({
  label, hint, error, value, options, onValueChange, disabled, theme,
}: RowLabel & {
  value: Value; options: readonly { label: string; value: Value }[]; onValueChange(value: Value): void; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const colors = theme.colors;
  const expanded = open && !disabled;
  const selectedLabel = options.find((option) => option.value === value)?.label ?? value;
  const choices = expanded ? options.map((option) => {
    const selected = option.value === value;
    return <Pressable key={option.value} accessibilityRole="radio" accessibilityState={{ checked: selected }}
      onPress={() => { setOpen(false); onValueChange(option.value); }}
      style={({ pressed }) => ({
        minHeight: 40, paddingHorizontal: 16, paddingVertical: 8, flexDirection: "row",
        alignItems: "center", justifyContent: "space-between", gap: 8,
        backgroundColor: selected ? colors.surface2 : pressed ? colors.surface1 : "transparent",
      })}>
      <Text style={{ flex: 1, fontSize: theme.fontSize?.base ?? 14, color: colors.foreground, fontWeight: selected ? "600" : "400" }}>
        {option.label}
      </Text>
      {selected && <Icon name="Check" size={16} color={colors.accent} />}
    </Pressable>;
  }) : null;
  return <View>
    <FieldRow label={label} hint={hint} error={error} theme={theme}>
      <Pressable accessibilityRole="button" accessibilityLabel={label + ": " + selectedLabel}
        accessibilityState={{ disabled: Boolean(disabled), expanded }} disabled={disabled} onPress={() => setOpen((old) => !old)}
        style={({ pressed }) => ({
          flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, maxWidth: "56%",
          minHeight: 34, paddingHorizontal: 12, borderRadius: 999, borderWidth: 1,
          borderColor: expanded ? colors.accent : colors.border,
          backgroundColor: pressed ? colors.surface2 : "transparent", opacity: disabled ? 0.45 : 1,
        })}>
        <Text numberOfLines={1} ellipsizeMode="tail" style={{ color: colors.foreground, fontSize: theme.fontSize?.base ?? 14, flexShrink: 1 }}>
          {selectedLabel}
        </Text>
        <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={14} color={colors.foregroundMuted} />
      </Pressable>
    </FieldRow>
    {open && !disabled && <View style={{
      backgroundColor: colors.surface0, borderTopWidth: 1, borderTopColor: colors.border, paddingVertical: 4,
    }}>
      {options.length > 6 ? <ScrollView nestedScrollEnabled style={{ maxHeight: 260 }}>{choices}</ScrollView> : choices}
    </View>}
  </View>;
}

// 自定义实现说明：InputRow 保留自定义实现而非原生 SettingsInput——它支持 `stacked`
// 整行宽布局与 `inputWidth` 自定义宽度（多处对话框在用），原生 SettingsInput 不提供这两者，
// 无法直接等价替换；纯标准宽度的输入行才可考虑收敛。
export function InputRow({
  label, hint, error, initialValue, onChangeText, placeholder, disabled, stacked, inputWidth, secure, theme,
}: RowLabel & {
  initialValue?: string; onChangeText(text: string): void; placeholder?: string; disabled?: boolean;
  stacked?: boolean; inputWidth?: number; secure?: boolean;
}) {
  const colors = theme.colors;
  return <FieldRow label={label} hint={hint} error={error} stacked={stacked} theme={theme}>
    <TextInput defaultValue={initialValue ?? ""} onChangeText={onChangeText} placeholder={placeholder}
      placeholderTextColor={colors.foregroundMuted} editable={!disabled} autoCapitalize="none" autoCorrect={false}
      secureTextEntry={secure} autoComplete={secure ? "off" : undefined}
      accessibilityLabel={label} style={[{
        borderWidth: 1, borderColor: error ? colors.statusDanger : colors.border,
        backgroundColor: colors.surface2, color: colors.foreground, fontSize: theme.fontSize?.base ?? 14, opacity: disabled ? 0.5 : 1,
      }, stacked ? {
        width: "100%", minHeight: 38, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10,
      } : {
        width: inputWidth ?? 136, minHeight: 34, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, flexShrink: 0,
      }]} />
  </FieldRow>;
}

// 自定义实现说明：ActionRow 与原生 SettingsAction 属性一一对应（label/hint/error/
// actionLabel/onPress/disabled），是纯标准行；但它同时被渲染进 `Divided`（要求零宿主行的
// 自分容器）与模态体内，原生宿主行在这些位置会触发 U2/U7 卡片槽规则。原生 SettingsAction
// 仅在作为 SettingsCard 直接子行时安全，故此处保留 FieldRow 自定义实现以兼容全部使用位置。
export function ActionRow({ label, hint, error, actionLabel, onPress, disabled, theme }: RowLabel & {
  actionLabel: string; onPress(): void; disabled?: boolean;
}) {
  const colors = theme.colors;
  return <FieldRow label={label} hint={hint} error={error} theme={theme}>
    <Pressable accessibilityRole="button" accessibilityLabel={label + ": " + actionLabel}
      accessibilityState={{ disabled: Boolean(disabled) }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 34, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1, borderColor: colors.border,
        backgroundColor: pressed ? colors.surface2 : "transparent", alignItems: "center", justifyContent: "center",
        flexShrink: 0, opacity: disabled ? 0.45 : 1,
      })}>
      <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: theme.fontSize?.base ?? 14, fontWeight: "500" }}>{actionLabel}</Text>
    </Pressable>
  </FieldRow>;
}

/** Controlled collapse toggle rendered as ONE settings row. The caller renders the
 * grouped rows as direct SettingsCard children gated by the same open state, so the
 * host card draws a divider between every row (U5: no Fragment/component hiding). */
export function MoreOptions({ title = "高级选项", summary, open, onToggle, theme }: {
  title?: string; summary?: string; open: boolean; onToggle(): void; theme: Theme;
}) {
  return <ActionRow label={title} hint={open ? undefined : summary} actionLabel={open ? "收起" : "展开"}
    theme={theme} onPress={onToggle} />;
}

export function Pill({ label, tone, theme }: { label: string; tone: "success" | "warning" | "danger" | "muted"; theme: Theme }) {
  const colors = theme.colors;
  const color = tone === "success" ? colors.statusSuccess : tone === "warning" ? colors.statusWarning
    : tone === "danger" ? colors.statusDanger : colors.foregroundMuted;
  return <View style={{ borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2, backgroundColor: colors.surface2 }}>
    <Text style={{ color, fontSize: theme.fontSize?.sm ?? 12, fontWeight: "600" }}>{label}</Text>
  </View>;
}

export function Confirm({
  title, note, theme, onClose, onConfirm, busy, disabled, confirmLabel = "确认", danger, children,
}: {
  title: string; note?: string; theme: Theme; onClose(): void; onConfirm(): void;
  busy?: boolean; disabled?: boolean; confirmLabel?: string; danger?: boolean; children?: ReactNode;
}) {
  return (
    <Modal title={title} open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <Modal.Content>
        {note ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.base ?? 14, lineHeight: 21 }}>{note}</Text> : null}
        {/* U5: callers pass an explicit card whose direct children are the dialog rows,
            so the host card draws a divider between each row. Confirm never wraps children. */}
        {children}
        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
          <ActionButton label="取消" onPress={onClose} disabled={busy} theme={theme} />
          <ActionButton variant={danger ? "danger" : "primary"} label={busy ? "处理中…" : confirmLabel}
            onPress={onConfirm} disabled={busy || disabled} theme={theme} />
        </View>
      </Modal.Content>
    </Modal>
  );
}

/** Segmented control for the top-level stages. */
export function TabBar<Id extends string>({ items, value, onChange, theme, compact }: {
  items: readonly { id: Id; title: string }[];
  value: NoInfer<Id>;
  onChange(value: NoInfer<Id>): void;
  theme: Theme;
  compact?: boolean;
}) {
  const colors = theme.colors;
  return (
    <View accessibilityRole="tablist" style={{
      flexDirection: "row",
      padding: 3,
      gap: 2,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface1,
      alignSelf: compact ? "stretch" : "flex-start",
    }}>
      {items.map(({ id, title }) => {
        const active = value === id;
        return (
          <Pressable
            key={id}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            onPress={() => onChange(id)}
            style={({ pressed }) => ({
              paddingHorizontal: compact ? 4 : 16,
              minHeight: 32,
              borderRadius: 8,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: active ? colors.surface2 : pressed ? colors.surface0 : "transparent",
              ...(compact ? { flexGrow: 1, flexBasis: 0, minWidth: 0 } : {}),
            })}>
            <Text numberOfLines={1} style={{
              color: active ? colors.foreground : colors.foregroundMuted,
              fontSize: compact ? (theme.fontSize?.sm ?? 13) : (theme.fontSize?.base ?? 14),
              minWidth: 0,
              fontWeight: active ? "600" : "500",
            }}>
              {title}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Shared placeholder for pages that need the core before they can show anything. */
export function NeedsCore({ title, theme, onOpenMaintenance }: { title: string; theme: Theme; onOpenMaintenance?: () => void }) {
  return <SettingsSection title={title}>
    <SettingsCard>
      <SettingsRow label="尚未安装核心" hint="安装后即可使用此页功能。" />
      {onOpenMaintenance && <ActionRow label="安装核心或指定路径" actionLabel="前往" theme={theme} onPress={onOpenMaintenance} />}
    </SettingsCard>
  </SettingsSection>;
}

export function JsonText({ value, theme }: { value: unknown; theme: Theme }) {
  return <Text selectable style={{ color: theme.colors.foreground, fontSize: theme.fontSize?.sm ?? 13, lineHeight: 20, padding: 14 }}>
    {JSON.stringify(value, null, 2)}
  </Text>;
}

export function Result({ label, hint, error }: { label: string; hint?: string; error?: string | null }) {
  // U2: the host row is the component's root return, never embedded in a View.
  return <SettingsRow label={label} hint={hint} error={error} />;
}
