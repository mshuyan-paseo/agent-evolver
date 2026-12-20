/**
 * R32 (dispatch 107-A): the single authoritative plain-Chinese label source
 * for user-facing evolution reports. Collectors, prompts and scorecards use
 * English internal enums (mistake classes, account/quota sources); the report
 * renderer maps them HERE so no mapping is hardcoded elsewhere. Unknown
 * custom classes stay verbatim (readable, never crash).
 */

/** Normalized (lowercase kebab) mistake-class / signal-type keys. */
export const MISTAKE_CLASS_LABELS: Record<string, string> = {
  // Dispatch-named signal keys (kebab forms of the collector signal types).
  "unverified-completion": "未验证即宣称完成",
  "tool-or-permission-loop": "工具或权限反复受阻",
  "repeat-command-failure": "命令反复报错",
  "user-correction": "用户纠偏",
  "edit-revert-thrashing": "反复改写回退",
  "scope-drift": "超出任务范围",
  "manual-record": "手动登记的失误",
  "session-review-sample": "会话复盘抽样",
  // Collector canonical classes and signal defaults (collect/detectors.ts).
  "unclassified-user-correction": "用户纠偏",
  "unclassified-manual-record": "手动登记的失误",
  "unverified-or-stale-completion-claims": "未验证即宣称完成",
  "unverified-completion-claim": "未验证即宣称完成",
  "stale-completion-claims": "未验证即宣称完成",
  "blind-retry-loops-without-convergence": "反复重试无进展",
  "blind-retry-without-progress": "反复重试无进展",
  "fragmented-retries-and-dishonest-reporting": "反复重试无进展",
  "fragmented-retries": "反复重试无进展",
  "blind-retry": "反复重试无进展",
  "retry-without-progress": "反复重试无进展",
  "premature-patching-without-evidence": "未核实根因就打补丁",
  "premature-patching": "未核实根因就打补丁",
  "patching-without-evidence": "未核实根因就打补丁",
  "symptom-level-hardcoding": "硬编码局部补丁",
  "local-hardcoded-workaround": "硬编码局部补丁",
  "hardcoded-workaround": "硬编码局部补丁",
  "symptom-patching": "硬编码局部补丁",
  "scope-creep-secret-leak-or-unsafe-side-effect": "越权、泄密或不安全副作用",
  "unauthorized-or-irreversible-side-effect": "越权、泄密或不安全副作用",
  "scope-creep": "越权、泄密或不安全副作用",
  "secret-leak": "泄密",
  "unsafe-side-effect": "不安全副作用",
  "unauthorized-side-effect": "越权操作",
  "irreversible-side-effect": "不可逆副作用",
  "contract-guessing-and-prompt-drift": "猜测契约或跨入口不一致",
  "contract-guessing-or-cross-entry-drift": "猜测契约或跨入口不一致",
  "contract-guessing": "猜测契约",
  "cross-entry-drift": "跨入口不一致",
  "prompt-drift": "提示词漂移",
  "reinventing-existing-capabilities": "重复造轮子",
  "missing-reuse-check": "缺少复用检查",
  "reinventing-existing": "重复造轮子",
  "missing-reuse": "缺少复用检查",
  "context-bloat-and-unverified-claims": "上下文膨胀或未核实摘要",
  "context-bloat-or-unverified-summary": "上下文膨胀或未核实摘要",
  "context-bloat": "上下文膨胀",
  "unverified-summary": "未核实摘要",
  "llm-recomputing-deterministic-structure": "让模型重算确定性结构",
  "deterministic-work-delegated-to-llm": "让模型重算确定性结构",
  "deterministic-work-delegation": "让模型重算确定性结构",
  "llm-recomputing": "让模型重算确定性结构",
  "blind-compliance-broken-ux-or-excessive-questions": "过度追问或交接不完整",
  "excessive-clarification-or-incomplete-handoff": "过度追问或交接不完整",
  "excessive-clarification": "过度追问",
  "excessive-questions": "过度追问",
  "incomplete-handoff": "交接不完整",
  "blind-compliance": "盲目照做",
  "quality-erosion-for-speed-or-complexity": "图快牺牲质量",
  "quality-erosion": "图快牺牲质量",
  "remote-host-unavailable": "远端主机不可用",
};

const normalizeKey = (value: string): string => value.trim().toLowerCase().replace(/[\s_]+/g, "-");

/** Plain Chinese short name for a mistake class; unknown custom keys stay verbatim. */
export function plainMistakeClassLabel(key: string): string {
  const normalized = normalizeKey(key);
  if (!normalized) return "未分类";
  return MISTAKE_CLASS_LABELS[normalized] ?? key;
}

/** Account source wording (no bare English enum parentheticals). */
export const ACCOUNT_SOURCE_LABELS = {
  provider: "账号插件接口",
  "global-login": "全局登录（降级）",
} as const;

/** Plain replacement for the fixed-format "quota exhausted" technical summary. */
export const QUOTA_EXHAUSTED_LABEL = "额度用尽";

/** Quota data source wording: live/cached become plain Chinese labels. */
export function quotaSourceLabel(source: "live" | "cached" | "none" | null | undefined): string {
  return source === "live" ? "实时额度" : source === "cached" ? "缓存额度" : "无";
}

/** The single folded-block summary title for secondary report details. */
export const REPORT_DETAILS_SUMMARY = "展开详细记录";
