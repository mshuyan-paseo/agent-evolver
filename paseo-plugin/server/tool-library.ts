/**
 * R33 (dispatch 107-B): thin bridge from the plugin to the core CLI's
 * `tool-library` subcommand. Reuses cli-process.ts for resolution, timeout,
 * abort/tree-kill and sanitization. Record payloads travel over private stdin
 * (sensitiveStdin); the CLI's own structured stdout errors are surfaced via
 * the opt-in parseNonZeroStdout while stderr/raw stdin stay hidden.
 */
import {
  evolverToolLibraryRpc,
  isToolLibraryId,
  toolRecordPayloadSchema,
  type EvolverToolLibraryResult,
} from "../shared/contracts.ts";
import { errorMessage } from "./bridge-fs.ts";
import { cliFlag, runCliJson } from "./cli-process.ts";
import { cleanBridgeDetail } from "./core-lifecycle.ts";
import type { EvolverBridgeOptions } from "./types.ts";

export interface ToolLookupBridgeInput {
  id?: string;
  query?: string;
  fingerprint?: string;
  targetHost?: string;
  platform?: "windows" | "linux" | "macos";
  includeDisabled?: boolean;
}

export interface ToolListBridgeInput {
  host?: string;
  query?: string;
  includeDisabled?: boolean;
}

export interface ToolToggleBridgeInput {
  toolId: string;
  scriptId?: string;
  status: "active" | "disabled";
}

export interface ToolDeleteBridgeInput {
  toolId?: string;
  scriptId?: string;
  hostId?: string;
}

export type ToolRecordBridgeInput = Parameters<typeof toolRecordPayloadSchema.parse>[0];

function parseResult(raw: unknown): EvolverToolLibraryResult {
  const parsed = evolverToolLibraryRpc.output.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "核心返回了无法识别的工具库结果" };
  return parsed.data;
}

function failure(error: unknown, opts: EvolverBridgeOptions): EvolverToolLibraryResult {
  return { ok: false, error: cleanBridgeDetail(errorMessage(error), opts) };
}

function invalidId(label: string): EvolverToolLibraryResult {
  return { ok: false, error: `${label}必须为小写 kebab-case（如 headless-browser）` };
}

export async function lookupToolLibrary(input: ToolLookupBridgeInput, opts: EvolverBridgeOptions = {}): Promise<EvolverToolLibraryResult> {
  if (input.id !== undefined && !isToolLibraryId(input.id)) return invalidId("工具 id ");
  if (input.targetHost !== undefined && !isToolLibraryId(input.targetHost)) return invalidId("主机 id ");
  try {
    const args = ["tool-library", "lookup"];
    if (input.id) args.push(cliFlag("--id", input.id));
    if (input.query) args.push(cliFlag("--query", input.query));
    if (input.fingerprint) args.push(cliFlag("--fingerprint", input.fingerprint));
    if (input.targetHost) args.push(cliFlag("--host", input.targetHost));
    if (input.platform) args.push(cliFlag("--platform", input.platform));
    if (input.includeDisabled) args.push("--include-disabled");
    return parseResult(await runCliJson(args, { ...opts, allowNonZeroJson: true }));
  } catch (error) {
    return failure(error, opts);
  }
}

export async function listToolLibrary(input: ToolListBridgeInput, opts: EvolverBridgeOptions = {}): Promise<EvolverToolLibraryResult> {
  if (input.host !== undefined && !isToolLibraryId(input.host)) return invalidId("主机 id ");
  try {
    const args = ["tool-library", "list"];
    if (input.host) args.push(cliFlag("--host", input.host));
    if (input.query) args.push(cliFlag("--query", input.query));
    if (input.includeDisabled) args.push("--include-disabled");
    return parseResult(await runCliJson(args, { ...opts, allowNonZeroJson: true }));
  } catch (error) {
    return failure(error, opts);
  }
}

export async function recordToolLibrary(input: ToolRecordBridgeInput, opts: EvolverBridgeOptions = {}): Promise<EvolverToolLibraryResult> {
  const payload = toolRecordPayloadSchema.safeParse(input);
  if (!payload.success) {
    return { ok: false, error: "登记内容不合法：请提供 tool（工具经验）或 host（主机画像），并控制在大小上限内" };
  }
  try {
    const result = await runCliJson(["tool-library", "record"], {
      ...opts,
      sensitiveStdin: JSON.stringify(payload.data),
      allowNonZeroJson: true,
      parseNonZeroStdout: true,
    });
    return parseResult(result);
  } catch (error) {
    return failure(error, opts);
  }
}

export async function toggleToolLibrary(input: ToolToggleBridgeInput, opts: EvolverBridgeOptions = {}): Promise<EvolverToolLibraryResult> {
  if (!isToolLibraryId(input.toolId)) return invalidId("工具 id ");
  if (input.scriptId !== undefined && !isToolLibraryId(input.scriptId)) return invalidId("脚本 id ");
  try {
    const args = ["tool-library", "toggle", cliFlag("--tool", input.toolId)];
    if (input.scriptId) args.push(cliFlag("--script", input.scriptId));
    args.push(cliFlag("--status", input.status));
    return parseResult(await runCliJson(args, { ...opts, allowNonZeroJson: true }));
  } catch (error) {
    return failure(error, opts);
  }
}

export async function deleteToolLibrary(input: ToolDeleteBridgeInput, opts: EvolverBridgeOptions = {}): Promise<EvolverToolLibraryResult> {
  if (input.toolId !== undefined && !isToolLibraryId(input.toolId)) return invalidId("工具 id ");
  if (input.scriptId !== undefined && !isToolLibraryId(input.scriptId)) return invalidId("脚本 id ");
  if (input.hostId !== undefined && !isToolLibraryId(input.hostId)) return invalidId("主机 id ");
  try {
    const args = ["tool-library", "delete"];
    if (input.toolId) args.push(cliFlag("--tool", input.toolId));
    if (input.scriptId) args.push(cliFlag("--script", input.scriptId));
    if (input.hostId) args.push(cliFlag("--host", input.hostId));
    return parseResult(await runCliJson(args, { ...opts, allowNonZeroJson: true }));
  } catch (error) {
    return failure(error, opts);
  }
}
