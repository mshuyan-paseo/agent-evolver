import path from "node:path";
import { defineAgentTool, type AgentToolContext, type AgentToolDefinition, type AgentToolResult, type PluginSessionOpenCapabilities } from "@getpaseo/plugin/server";
import { z } from "zod";
import { FREE_TEXT_LIMITS, toolRecordPayloadSchema, type EvolverLookupResult } from "../shared/contracts.ts";
import {
  lookupMethodology,
  recordMistake,
  syncMethodology,
  type EvolverBridgeOptions,
} from "./evolver-bridge.ts";
import { lookupToolLibrary, recordToolLibrary } from "./tool-library.ts";
import { cleanBridgeDetail } from "./core-lifecycle.ts";
import { sanitizeForRpc } from "./result-sanitize.ts";

/**
 * Per-tool guidance lines keyed by tool name, in injection order.
 * CORE.md itself is NEVER injected here: each agent's native global rules
 * file stays the single write source of the charter; the plugin only offers
 * on-demand lookup.
 */
const EVOLVER_TOOL_HINTS: readonly (readonly [toolName: string, guidance: string])[] = [
  ["evolver_record_mistake", "发现自身失误、返工或用户纠偏时，调用 evolver_record_mistake（summary 必填，严重失误传 severity: \"high\"，项目失误可传 scope: \"project\"）。"],
  ["evolver_methodology_lookup", "需要核对方法论时，调用 evolver_methodology_lookup 按 ID、技能名或关键词检索全局 P-*/methodology-* 与项目 PP-*/project-*。"],
  ["evolver_sync_methodology", "用户明确要求同步方法论时，调用 evolver_sync_methodology 从规则仓库检查更新并部署到本机（force: true 强制重新部署）。"],
  ["evolver_tool_lookup", "需要复用软件工具实操经验时，调用 evolver_tool_lookup 按 ID、关键词、指纹或 targetHost 查询工具经验、参数化脚本或主机画像（多候选自动返回对照表防串用）。"],
  ["evolver_tool_record", "工具脚本实测跑通并脱敏后，调用 evolver_tool_record 登记或合并工具经验/参数化脚本，或回流登记 targetHost 主机画像（含未装插件的远程主机）；落盘前必过硬门禁。"],
];

/** Five-line tool guidance appended to top-level interactive sessions when every tool is available. */
export const EVOLVER_TOOLS_HINT = buildEvolverToolsHint(EVOLVER_TOOL_HINTS.map(([toolName]) => toolName));

/**
 * Guidance for exactly the tools an open keeps. Lines a tool the session cannot
 * call are left out so the prompt never steers the model toward a disabled tool.
 */
export function buildEvolverToolsHint(allowedToolNames: readonly string[]): string {
  const allowed = new Set(allowedToolNames);
  return EVOLVER_TOOL_HINTS
    .filter(([toolName]) => allowed.has(toolName))
    .map(([, guidance]) => guidance)
    .join("\n");
}

/** Effective capabilities of an `agent.open.before` request that bound tool injection; the host's own contract. */
export type EvolverToolCapabilities = PluginSessionOpenCapabilities;

/**
 * The evolver tools this open may deliver: none when tools are off, otherwise minus the disabled names.
 * `capabilities` arrived in Paseo 0.21.3 and is guaranteed by the declared `>=0.22.4` floor; the
 * fully capable default is kept as zero-cost defense-in-depth for any open request omitting it.
 */
export function selectEvolverTools(
  tools: AgentToolDefinition[],
  capabilities?: EvolverToolCapabilities | null,
): AgentToolDefinition[] {
  if (!(capabilities?.tools ?? true)) return [];
  const disabled = new Set(capabilities?.disabledTools ?? []);
  return tools.filter((tool) => !disabled.has(tool.name));
}

export interface EvolverToolInjectionRequest {
  background: boolean;
  purpose: string;
  labels?: Readonly<Record<string, unknown>> | null;
}

/** Only top-level interactive sessions receive the tools: no background helpers, no history opens, no subagents. */
export function shouldInjectEvolverTools(request: EvolverToolInjectionRequest): boolean {
  if (request.background || request.purpose !== "interactive") return false;
  const parentLabel = request.labels?.["paseo.parent-agent-id"];
  return !(typeof parentLabel === "string" && parentLabel.trim().length > 0);
}

export type EvolverToolLiveSettings = Pick<EvolverToolsOptions, "cliPath" | "evolverHome"> & { injectTools: boolean };

export interface EvolverToolsOptions extends EvolverBridgeOptions {
  readSettings?: () => Promise<EvolverToolLiveSettings>;
  /**
   * R118 S6: when supplied, the caller owns a gate/lease boundary around the
   * entire tool execution (settings read + CLI invocation + result mapping).
   */
  withSettings?: <T>(run: (settings: EvolverToolLiveSettings) => Promise<T>) => Promise<T>;
}

function toResult(payload: { ok: boolean }, rpcName: string, opts?: EvolverBridgeOptions): AgentToolResult {
  // R2: tool results flow into session transcripts — the same field-purpose redaction
  // as the RPC boundary applies, with the live bridge opts resolved for this invocation.
  const safe = sanitizeForRpc(rpcName, payload, opts);
  const result: AgentToolResult = { text: JSON.stringify(safe), structuredContent: safe };
  if (!safe.ok) result.isError = true;
  return result;
}

function errorResult(error: unknown, opts?: EvolverBridgeOptions): AgentToolResult {
  // G3-133-AE-02 / R1-2: tool results flow into session transcripts (synced across
  // devices); never echo private paths / OS usernames from a thrown fs/resolve error.
  // The resolved live bridge opts are used when available; otherwise the helper still
  // resolves AGENT_EVOLVER_HOME / the default data home.
  const message = cleanBridgeDetail(error instanceof Error ? error.message : String(error), opts);
  const payload = { ok: false, error: message };
  return { text: JSON.stringify(payload), structuredContent: payload, isError: true };
}

export function createEvolverTools(opts: EvolverToolsOptions = {}): AgentToolDefinition[] {
  const invocation = async <T>(
    signal: AbortSignal,
    action: (live: EvolverBridgeOptions & { injectTools?: boolean; signal: AbortSignal }) => Promise<T>,
  ): Promise<T> => {
    if (signal.aborted) throw new Error("执行已取消");
    if (opts.withSettings) {
      return await opts.withSettings(async (settings) => {
        if (settings.injectTools === false) throw new Error("插件设置已关闭智能体工具");
        if (signal.aborted) throw new Error("执行已取消");
        return await action({ ...opts, ...settings, signal });
      });
    }
    const live = await opts.readSettings?.();
    if (live?.injectTools === false) throw new Error("插件设置已关闭智能体工具");
    if (signal.aborted) throw new Error("执行已取消");
    return await action({ ...opts, ...live, signal });
  };
  const projectDir = (context: AgentToolContext & { cwd?: string | null }, input?: string) => {
    // Current Paseo exposes cwd on the agent; prefer invocation cwd if supplied.
    const cwd = context.cwd ?? context.agent.cwd;
    if (input === undefined) return cwd ?? undefined;
    if (path.isAbsolute(input)) return path.normalize(input);
    if (!cwd) throw new Error("相对项目路径需要智能体工作目录");
    return path.resolve(cwd, input);
  };

  const recordTool = defineAgentTool({
    name: "evolver_record_mistake",
    title: "登记自我进化失误",
    description:
      "发现自身失误、返工或用户纠偏时，把失误登记进当日全局或项目进化证据池，供进化分析使用。",
    input: z.object({
      summary: z.string().min(1).max(FREE_TEXT_LIMITS.summary).describe("失误的一句话摘要（必填，避免包含凭据与隐私）"),
      severity: z.enum(["normal", "high"]).default("normal").describe("严重程度，重大失误传 high"),
      principle: z.string().max(FREE_TEXT_LIMITS.label).optional().describe("疑似违反的原则 ID，如 P-VERF-01 或 PP-VERF-01"),
      sessionId: z.string().max(FREE_TEXT_LIMITS.identifier).optional().describe("关联会话 ID，缺省为当前 Paseo 会话"),
      context: z.string().max(FREE_TEXT_LIMITS.context).optional().describe("补充上下文摘录"),
      scope: z.enum(["global", "project"]).optional().describe("指定全局或项目进化域，缺省沿用 CLI 行为"),
      projectDir: z.string().max(FREE_TEXT_LIMITS.path).optional().describe("项目路径，项目域下缺省为当前 Agent 工作目录"),
    }),
    async execute(input, context) {
      let bridgeOpts: EvolverBridgeOptions | undefined;
      try {
        return await invocation(context.signal, async (live) => {
          bridgeOpts = live;
          const result = await recordMistake(
            {
              summary: input.summary,
              severity: input.severity,
              source: "paseo",
              principle: input.principle,
              sessionId: input.sessionId ?? context.agent.id,
              context: input.context,
              scope: input.scope,
              projectDir: input.projectDir !== undefined || input.scope === "project"
                ? projectDir(context, input.projectDir) : undefined,
            },
            live,
          );
          return toResult(result, "evolver.record-mistake", live);
        });
      } catch (error) {
        return errorResult(error, bridgeOpts);
      }
    },
  });

  const lookupTool = defineAgentTool({
    name: "evolver_methodology_lookup",
    title: "检索方法论包",
    description:
      "按原则 ID、技能名或关键词检索全局 P-*/methodology-* 和项目 PP-*/project-*，返回带范围标记的精简摘录。",
    input: z.object({
      query: z.string().min(1).max(FREE_TEXT_LIMITS.query).describe("原则 ID、技能名或关键词"),
      scope: z.enum(["global", "project", "all"]).optional().describe("检索范围，默认同时查全局和当前项目"),
      projectDir: z.string().max(FREE_TEXT_LIMITS.path).optional().describe("项目路径，缺省为当前 Agent 工作目录"),
    }),
    async execute(input, context) {
      let bridgeOpts: EvolverBridgeOptions | undefined;
      try {
        return await invocation(context.signal, async (live) => {
          bridgeOpts = live;
          const result: EvolverLookupResult = await lookupMethodology(input.query, {
            ...live,
            scope: input.scope,
            projectDir: projectDir(context, input.projectDir),
          });
          return toResult(result, "tool:lookup", live);
        });
      } catch (error) {
        return errorResult(error, bridgeOpts);
      }
    },
  });

  const syncTool = defineAgentTool({
    name: "evolver_sync_methodology",
    title: "同步方法论包",
    description:
      "手动触发 agent-evolver sync：从规则仓库检查更新，并把最新 CORE.md 与技能部署到本机各启用目标。仅在用户明确要求同步时调用。",
    input: z.object({
      force: z.boolean().optional().describe("true 时即使没有变化也重新部署"),
    }),
    async execute(input, context) {
      let bridgeOpts: EvolverBridgeOptions | undefined;
      try {
        return await invocation(context.signal, async (live) => {
          bridgeOpts = live;
          const result = await syncMethodology({ ...live, force: input.force });
          return toResult(result, "evolver.sync", live);
        });
      } catch (error) {
        return errorResult(error, bridgeOpts);
      }
    },
  });

  const toolLookupTool = defineAgentTool({
    name: "evolver_tool_lookup",
    title: "检索工具经验库",
    description:
      "按工具 ID、关键词、指纹或 targetHost 检索按需工具经验、参数化脚本与跨主机工具画像；多候选自动返回对照表（含防串用边界），不会倾倒多份手册全文。",
    input: z.object({
      id: z.string().max(FREE_TEXT_LIMITS.identifier).optional().describe("精确工具 ID（kebab-case）"),
      query: z.string().max(FREE_TEXT_LIMITS.query).optional().describe("关键词（工具名/用途/防串用边界）"),
      fingerprint: z.string().max(FREE_TEXT_LIMITS.label).optional().describe("指纹片段，如命令名、MCP 名或包名"),
      targetHost: z.string().max(FREE_TEXT_LIMITS.identifier).optional().describe("主机 ID；仅传它时返回该主机工具画像"),
      platform: z.enum(["windows", "linux", "macos"]).optional().describe("按平台过滤"),
    }),
    async execute(input, context) {
      let bridgeOpts: EvolverBridgeOptions | undefined;
      try {
        return await invocation(context.signal, async (live) => {
          bridgeOpts = live;
          const result = await lookupToolLibrary(input, live);
          return toResult(result, "evolver.tool-library", live);
        });
      } catch (error) {
        return errorResult(error, bridgeOpts);
      }
    },
  });

  const toolRecordTool = defineAgentTool({
    name: "evolver_tool_record",
    title: "登记工具经验",
    description:
      "登记或合并实测跑通并脱敏的工具经验/参数化脚本，或回流登记 targetHost 主机画像（含未装插件的远程主机，hasEvolver: false）。落盘前必过脱敏与 schema 硬门禁；未经实测的脚本严禁入库。",
    input: toolRecordPayloadSchema,
    async execute(input, context) {
      let bridgeOpts: EvolverBridgeOptions | undefined;
      try {
        return await invocation(context.signal, async (live) => {
          bridgeOpts = live;
          const result = await recordToolLibrary(input, live);
          return toResult(result, "evolver.tool-library", live);
        });
      } catch (error) {
        return errorResult(error, bridgeOpts);
      }
    },
  });

  return [recordTool, lookupTool, syncTool, toolLookupTool, toolRecordTool];
}
