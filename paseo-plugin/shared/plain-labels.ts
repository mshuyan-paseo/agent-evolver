/**
 * R32 (dispatch 107-A): the plugin-side single authoritative plain-Chinese
 * label source plus the tolerant parsers for user-facing evolution content.
 *
 * - Label maps eliminate bare English internal enums (domains, principle /
 *   candidate statuses, hardening mechanisms, mistake classes, run-log
 *   commands/triggers/scopes). Unknown values stay verbatim, never crash.
 * - parseEvolutionReportMarkdown understands BOTH the new conclusion-first
 *   reports and legacy on-disk reports, converting <details><summary> blocks
 *   so React Native Markdown never exposes raw HTML tags.
 * - parseChangelogVersions understands Keep-a-Changelog sections and the
 *   legacy root-style version headings.
 * - parsePrincipleCard extracts the four CORE.md elements for one principle.
 *
 * The mistake-class map mirrors src/evolve/plain-labels.ts (the CLI cannot be
 * imported across the plugin boundary); keep the two in sync.
 */

// ---------------------------------------------------------------------------
// Plain label maps
// ---------------------------------------------------------------------------

const DOMAIN_LABELS: Record<string, string> = {
  goal: "目标", diagnosis: "诊断", architecture: "架构", knowledge: "知识",
  verification: "验证", healing: "自愈", safety: "安全", collaboration: "协作",
};
export function domainLabel(value: string): string {
  return DOMAIN_LABELS[value.trim().toLowerCase()] ?? value;
}

const PRINCIPLE_STATUS_LABELS: Record<string, string> = {
  active: "生效中", probation: "观察中", deprecated: "已停用",
};
export function principleStatusLabel(value: string): string {
  return PRINCIPLE_STATUS_LABELS[value] ?? value;
}

const CANDIDATE_STATUS_LABELS: Record<string, string> = {
  observing: "观察中", ready: "待采用", promoted: "已采纳", rejected: "已忽略",
};
export function candidateStatusLabel(value: string): string {
  return CANDIDATE_STATUS_LABELS[value] ?? value;
}

const HARDEN_MECHANISM_LABELS: Record<string, string> = {
  hook: "自动钩子", lint: "静态检查", script: "自动脚本", ci: "流水线检查",
};
export function hardenMechanismLabel(value: string): string {
  return HARDEN_MECHANISM_LABELS[value] ?? value;
}

const PRINCIPLE_ACTION_LABELS: Record<string, string> = {
  add: "新增", update: "更新", merge: "合并", demote: "下沉", deprecate: "弃用", promote: "转正",
};
export function principleActionLabel(value: string): string {
  return PRINCIPLE_ACTION_LABELS[value] ?? value;
}

const EVOLVE_ACTION_LABELS: Record<string, string> = {
  published: "已发布新版本", review_pending: "有新版本待审批",
  no_change: "本次未修改规则", no_incidents: "本次未修改规则",
  failed: "进化失败", rolled_back: "已回滚规则",
  lint_rejected: "规则检查未通过", reviewer_rejected: "独立复核未通过",
};
export function evolveActionLabel(value: string): string {
  return EVOLVE_ACTION_LABELS[value] ?? value;
}

/** Mirrors MISTAKE_CLASS_LABELS in src/evolve/plain-labels.ts (CLI authority).
 * Exported so the root cross-file drift guard (test/r32-label-drift.test.ts)
 * can lock the two maps key-by-key; the plugin never imports the CLI source. */
export const MISTAKE_CLASS_LABELS: Record<string, string> = {
  "unverified-completion": "未验证即宣称完成",
  "tool-or-permission-loop": "工具或权限反复受阻",
  "repeat-command-failure": "命令反复报错",
  "user-correction": "用户纠偏",
  "edit-revert-thrashing": "反复改写回退",
  "scope-drift": "超出任务范围",
  "manual-record": "手动登记的失误",
  "session-review-sample": "会话复盘抽样",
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
export function mistakeClassLabel(value: string): string {
  const normalized = value.trim().toLowerCase().replace(/[\s_]+/g, "-");
  if (!normalized) return "未分类";
  return MISTAKE_CLASS_LABELS[normalized] ?? value;
}

/** Run-log labels: the single Chinese authority shared with schedule-logs. */
export const runCommandLabels: Record<string, string> = {
  sync: "同步", collect: "采集", eval: "评估", evolve: "进化", rollback: "回滚",
  subscribe: "更换来源", scheduler: "定时任务", project: "项目", review: "审批",
};
export const runTriggerLabels: Record<string, string> = {
  scheduler: "定时", paseo: "Paseo", cli: "命令行", hook: "打开会话",
};
export const runScopeLabels: Record<string, string> = {
  global: "全局", project: "项目", all: "全局与项目",
};
export const runStatusLabels: Record<string, string> = {
  ok: "成功", warn: "警告", error: "失败", skipped: "跳过",
};

// ---------------------------------------------------------------------------
// R33 (dispatch 107-B): tool experience library labels. Unknown values stay
// verbatim, never crash; user-facing views must not show bare English enums.
// ---------------------------------------------------------------------------

const TOOL_CATEGORY_LABELS: Record<string, string> = {
  gui: "图形界面", cli: "命令行", mcp: "MCP 服务", "desktop-app": "桌面应用",
  browser: "浏览器", system: "系统工具", other: "其他",
};
export function toolCategoryLabel(value: string): string {
  return TOOL_CATEGORY_LABELS[value] ?? value;
}

const TOOL_PLATFORM_LABELS: Record<string, string> = {
  windows: "Windows", linux: "Linux", macos: "macOS",
};
export function toolPlatformLabel(value: string): string {
  return TOOL_PLATFORM_LABELS[value] ?? value;
}

const TOOL_SIDE_EFFECT_LABELS: Record<string, string> = {
  "read-only": "只读", write: "写入", destructive: "高危",
};
export function toolSideEffectLabel(value: string): string {
  return TOOL_SIDE_EFFECT_LABELS[value] ?? value;
}

const HOST_TOOL_STATUS_LABELS: Record<string, string> = {
  available: "可用", preferred: "优先", degraded: "受限", unavailable: "不可用",
};
export function hostToolStatusLabel(value: string): string {
  return HOST_TOOL_STATUS_LABELS[value] ?? value;
}

const TOOL_STATUS_LABELS: Record<string, string> = {
  active: "已启用", disabled: "已停用",
};
export function toolStatusLabel(value: string): string {
  return TOOL_STATUS_LABELS[value] ?? value;
}

// ---------------------------------------------------------------------------
// Details-tag stripping (React Native Markdown must never show raw HTML)
// ---------------------------------------------------------------------------

export function stripDetailsTags(markdown: string): string {
  return markdown
    .replace(/<details[^>]*>\s*<summary[^>]*>([\s\S]*?)<\/summary>/gi, "**$1**")
    .replace(/<summary[^>]*>([\s\S]*?)<\/summary>/gi, "**$1**")
    .replace(/<\/?details[^>]*>/gi, "");
}

/** The generator escapes markdown punctuation; plain fields display unescaped. */
const unescapeMarkdown = (value: string): string => value.replace(/\\([\\<>&*_[\]`~|!])/g, "$1");

// ---------------------------------------------------------------------------
// Evolution report parser (new + legacy formats)
// ---------------------------------------------------------------------------

export interface ParsedEvolutionReport {
  recognized: boolean;
  title: string | null;
  subtitle: string | null;
  needsAction: string | null;
  autoHandling: string | null;
  optionalHint: string | null;
  changes: string[];
  detailsMarkdown: string;
  fullMarkdown: string;
}

export function parseEvolutionReportMarkdown(markdown: string): ParsedEvolutionReport {
  const fullMarkdown = stripDetailsTags(markdown).trim();
  let title: string | null = null;
  let subtitle: string | null = null;
  let needsAction: string | null = null;
  let autoHandling: string | null = null;
  let optionalHint: string | null = null;
  const changes: string[] = [];
  const detailLines: string[] = [];
  let inChanges = false;
  let subtitleOpen = true;
  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();
    if (title === null && /^#\s+/.test(trimmed)) {
      title = trimmed.replace(/^#\s+/, "").replace(/^[^0-9A-Za-z\u4e00-\u9fff]+/, "").trim() || null;
      continue;
    }
    const needs = /^\*\*需要你做什么\*\*[：:]\s*(.*)$/.exec(trimmed);
    if (needs) { needsAction = unescapeMarkdown(needs[1]!).trim(); inChanges = false; subtitleOpen = false; continue; }
    const handling = /^\*\*系统(?:会|已)怎么处理\*\*[：:]\s*(.*)$/.exec(trimmed);
    if (handling) { autoHandling = unescapeMarkdown(handling[1]!).trim(); inChanges = false; subtitleOpen = false; continue; }
    const optional = /^\*\*可选\*\*[：:]\s*(.*)$/.exec(trimmed);
    if (optional) { optionalHint = unescapeMarkdown(optional[1]!).trim(); inChanges = false; subtitleOpen = false; continue; }
    if (/^##\s+(?:这次改了什么|本次改了什么)\s*$/.test(trimmed)) { inChanges = true; subtitleOpen = false; continue; }
    if (/^#{1,6}\s/.test(trimmed)) { inChanges = false; subtitleOpen = false; }
    if (inChanges) {
      const bullet = /^[-*]\s+(.*)$/.exec(trimmed);
      if (bullet) { changes.push(unescapeMarkdown(bullet[1]!).trim()); continue; }
      if (trimmed === "") continue;
      inChanges = false;
    }
    if (subtitleOpen && trimmed !== "" && !/^[-*]\s/.test(trimmed) && !/^</.test(trimmed) && !/^\*\*/.test(trimmed)) {
      subtitle = trimmed;
      subtitleOpen = false;
      continue;
    }
    if (trimmed === "") { detailLines.push(line); continue; }
    const combined = /^<details[^>]*>\s*<summary[^>]*>([\s\S]*?)<\/summary>/.exec(trimmed);
    if (combined) { detailLines.push("**" + combined[1]!.trim() + "**"); subtitleOpen = false; continue; }
    if (/^<\/?details[^>]*>\s*$/.test(trimmed)) { subtitleOpen = false; continue; }
    const summaryOnly = /^<summary[^>]*>([\s\S]*?)<\/summary>\s*$/.exec(trimmed);
    if (summaryOnly) { detailLines.push("**" + summaryOnly[1]!.trim() + "**"); subtitleOpen = false; continue; }
    if (/^</.test(trimmed)) subtitleOpen = false;
    detailLines.push(line);
  }
  const detailsMarkdown = detailLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const recognized = Boolean(title && (needsAction !== null || autoHandling !== null));
  return { recognized, title, subtitle, needsAction, autoHandling, optionalHint, changes, detailsMarkdown, fullMarkdown };
}

// ---------------------------------------------------------------------------
// CHANGELOG version parser (Keep-a-Changelog + legacy root-style headings)
// ---------------------------------------------------------------------------

export interface ChangelogSection {
  kind: "added" | "changed" | "rollback" | "other";
  label: string;
  bullets: string[];
}
export interface ChangelogVersion {
  version: string;
  date: string | null;
  sections: ChangelogSection[];
}
export interface ParsedChangelog {
  recognized: boolean;
  versions: ChangelogVersion[];
}

const VERSION_HEADING = /^##\s+\[?v?(\d+\.\d+\.\d+)\]?(?:\s*[-–—]\s*(\d{4}-\d{2}-\d{2}))?(?:（(\d{4}-\d{2}-\d{2})）)?\s*$/;
const SECTION_KINDS: Record<string, { kind: ChangelogSection["kind"]; label: string }> = {
  added: { kind: "added", label: "新增" },
  changed: { kind: "changed", label: "优化" },
  rollback: { kind: "rollback", label: "回滚" },
  fixed: { kind: "changed", label: "修复" },
  removed: { kind: "other", label: "移除" },
};

export function parseChangelogVersions(markdown: string | null): ParsedChangelog {
  const versions: ChangelogVersion[] = [];
  if (!markdown) return { recognized: false, versions };
  let current: ChangelogVersion | null = null;
  let section: ChangelogSection | null = null;
  for (const rawLine of markdown.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    const versionMatch = VERSION_HEADING.exec(trimmed);
    if (versionMatch) {
      current = { version: versionMatch[1]!, date: versionMatch[2] ?? versionMatch[3] ?? null, sections: [] };
      versions.push(current);
      section = null;
      continue;
    }
    if (!current) continue;
    const sectionMatch = /^###\s+(.+?)\s*$/.exec(trimmed);
    if (sectionMatch) {
      const known = SECTION_KINDS[sectionMatch[1]!.toLowerCase()];
      section = known ? { kind: known.kind, label: known.label, bullets: [] } : { kind: "other", label: sectionMatch[1]!, bullets: [] };
      current.sections.push(section);
      continue;
    }
    if (/^#{1,2}\s/.test(trimmed)) { current = null; section = null; continue; }
    const nested = /^\s+[-*]\s+(.*)$/.exec(rawLine);
    if (nested && section && section.bullets.length) {
      section.bullets[section.bullets.length - 1] += nested[1]!.trim();
      continue;
    }
    const bullet = /^[-*]\s+(.*)$/.exec(trimmed);
    if (bullet) {
      if (!section) {
        section = { kind: "other", label: "要点", bullets: [] };
        current.sections.push(section);
      }
      section.bullets.push(bullet[1]!.trim());
    }
  }
  return { recognized: versions.length > 0, versions };
}

// ---------------------------------------------------------------------------
// CORE.md principle card parser (four elements)
// ---------------------------------------------------------------------------

export interface PrincipleCardFields {
  trigger: string | null;
  action: string | null;
  antiPattern: string | null;
  selfCheck: string | null;
}

export function parsePrincipleCard(coreMarkdown: string | null, principleId: string): PrincipleCardFields | null {
  if (!coreMarkdown || !principleId) return null;
  const escaped = principleId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const headingRe = new RegExp("^#{2,4}\\s+.*\\b" + escaped + "\\b");
  const lines = coreMarkdown.split(/\r?\n/);
  let start = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (headingRe.test(lines[i]!.trim())) { start = i; break; }
  }
  if (start < 0) return null;
  const fields: PrincipleCardFields = { trigger: null, action: null, antiPattern: null, selfCheck: null };
  const patterns: Array<[keyof PrincipleCardFields, RegExp]> = [
    ["trigger", /^[-*]\s+\*{0,2}触发\*{0,2}[：:]\s*(.*)$/],
    ["action", /^[-*]\s+\*{0,2}动作\*{0,2}[：:]\s*(.*)$/],
    ["antiPattern", /^[-*]\s+\*{0,2}反模式\*{0,2}[：:]\s*(.*)$/],
    ["selfCheck", /^[-*]\s+\*{0,2}自检\*{0,2}[：:]\s*(.*)$/],
  ];
  for (let i = start + 1; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim();
    if (/^#{1,6}\s/.test(trimmed) || trimmed === "---") break;
    for (const [key, pattern] of patterns) {
      const match = pattern.exec(trimmed);
      if (match && fields[key] === null) fields[key] = match[1]!.trim();
    }
  }
  return fields;
}
