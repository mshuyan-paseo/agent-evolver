import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolvePaths, type EvolverPaths } from "../paths.js";
import { isManagedAntigravityHooksOnly } from "../sync/hooks.js";
import type { AccountRunTrace, RunnerSpec } from "../types.js";
import { execCliSync } from "../utils/proc.js";
import { resolveAgyAccount, resolveAgyCommand } from "../utils/agy-resolve.js";
import { getRunnerFailureClassification, isQuotaExhaustedText, markQuotaRunnerError, runnerProcessError, setRunnerFailureAccount } from "./runner-diagnostics.js";

/**
 * P11 (§13 layered convergence, rework defect 1) — BOTTOM layer: the bare runner
 * invocation only. This module must never import account-run or the orchestration
 * layer (runners.ts); account-run depends on this module, and the orchestration
 * layer depends on account-run, so EVERY antigravity entry point — evolution runs
 * AND the sync rule-decision paths (rollback-decision/reconcile) — selects an
 * account without a circular import. assertRuleDecisionEligible is the single
 * admission authority shared by invokeRunner and runWithAccountSelection.
 */

/**
 * Run-scoped account reuse (§13): within one evolution run the orchestration threads a
 * single mutable session so a successful account is preferred by later lint/reviewer repairs,
 * reducing account switches. account-run reads/writes lastSuccessful; the bottom layer only
 * carries the field (invokeRunner ignores it).
 */
export interface AccountSession {
  lastSuccessful?: { id: string; email: string };
  /**
   * R1 S7: the accumulated account trace of THIS evolution across all stages
   * (main proposal → lint repair → reviewer gate → reviewer repair). The
   * orchestration layer (runners.ts) merges each stage's trace via
   * mergeAccountTraces; the bottom layer only carries the field.
   */
  accountTrace?: AccountRunTrace;
}

export interface RunnerExecutionOptions {
  mockHandler?: (prompt: string) => string;
  execCli?: typeof execCliSync;
  paths?: EvolverPaths;
  /** Keep merge prompts detached from the user's Codex configuration. */
  ignoreCodexUserConfig?: boolean;
  /** Untrusted rule text is data. Only this enforced runner profile may see it. */
  ruleDecision?: boolean;
  beforeInvoke?: () => void;
  /** Delay before retrying once after a quota exhaustion error (defaults to 45s). */
  quotaRetryDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  pokeQuotaCheck?: (paths: EvolverPaths, model?: string) => Promise<boolean>;
  /** P11: caller-managed isolated home (cwd + env); invokeRunner does not clean it up. */
  isolatedHome?: { home: string; env: NodeJS.ProcessEnv };
  /** P11: the selected account email for failure attribution in isolated mode. */
  isolatedAccount?: string;
  /** P11 (§13): run-scoped account reuse session threaded by the orchestration layer. */
  accountSession?: AccountSession;
  /** P11: environment for account-provider discovery (account-run consumes it; invokeRunner ignores it). */
  env?: NodeJS.ProcessEnv;
}

/**
 * Environment for a CLI runner process, or undefined to inherit unchanged.
 */
export function runnerProcessEnv(
  opts: Pick<RunnerExecutionOptions, "ruleDecision">,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv | undefined {
  if (!opts.ruleDecision) return undefined;
  return { ...base, AGENT_EVOLVER_RULE_DECISION: "1" };
}

function runnerEffort(spec: RunnerSpec): string | undefined {
  const value = spec.effort?.trim();
  return value && !/^(auto|default)$/i.test(value) ? value : undefined;
}

export function runnerWorkRoot(paths: EvolverPaths): string {
  return path.join(paths.privateDir, "runner-work");
}

const agyRuleSettings = JSON.stringify({
  allowNonWorkspaceAccess: false,
  toolPermission: "request-review",
  permissions: { deny: ["read_file(*)", "write_file(*)", "command(*)", "unsandboxed(*)",
    "mcp(*)", "read_url(*)", "execute_url(*)", "download_url(*)"] },
});

/** Do not silently fall back to a writable CLI profile for a rule decision. */
export function supportsRuleDecisions(spec: RunnerSpec): boolean {
  return ["openai-compatible", "mock", "codex-cli", "antigravity-cli", "claude-cli"].includes(spec.adapter);
}

/**
 * Single rule-decision admission check (rework defect 1): shared by invokeRunner
 * and runWithAccountSelection so an ineligible configuration fails fast BEFORE
 * any provider connection, lease write or credential issuance.
 */
export function assertRuleDecisionEligible(spec: RunnerSpec, paths: EvolverPaths): void {
  if (!supportsRuleDecisions(spec) ||
      (spec.adapter === "antigravity-cli" && hasAgyExecutableCustomizations(paths))) {
    throw new Error(spec.adapter + " is not eligible for rule decisions in this configuration");
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

type OptionalJsonResult = { kind: "missing" } | { kind: "empty" } | { kind: "unsafe" } | { kind: "json"; value: unknown };

function readOptionalJsonFile(file: string): OptionalJsonResult {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return { kind: "missing" };
  if (stat.isSymbolicLink() || !stat.isFile()) return { kind: "unsafe" };
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return { kind: "unsafe" };
  }
  if (raw.trim() === "") return { kind: "empty" };
  try {
    return { kind: "json", value: JSON.parse(raw) };
  } catch {
    return { kind: "unsafe" };
  }
}

function hasExecutableHooksFile(file: string, managedPluginDir?: string): boolean {
  const result = readOptionalJsonFile(file);
  if (result.kind === "missing" || result.kind === "empty") return false;
  if (result.kind === "unsafe" || !isPlainObject(result.value)) return true;
  if (managedPluginDir && isManagedAntigravityHooksOnly(managedPluginDir, result.value)) return false;
  for (const value of Object.values(result.value)) {
    if (!isPlainObject(value) || value.enabled !== false) return true;
  }
  return false;
}

function hasConfiguredMcpFile(file: string): boolean {
  const result = readOptionalJsonFile(file);
  if (result.kind === "missing" || result.kind === "empty") return false;
  if (result.kind === "unsafe" || !isPlainObject(result.value)) return true;
  if (Object.keys(result.value).some((key) => key !== "mcpServers")) return true;
  const servers = result.value.mcpServers;
  return !(servers === undefined || (isPlainObject(servers) && Object.keys(servers).length === 0));
}

function hasConfiguredPluginsManifest(file: string): boolean {
  const result = readOptionalJsonFile(file);
  if (result.kind === "missing" || result.kind === "empty") return false;
  if (result.kind === "unsafe") return true;
  if (Array.isArray(result.value)) return result.value.length > 0;
  if (!isPlainObject(result.value)) return true;
  const keys = Object.keys(result.value);
  if (keys.length === 0) return false;
  return !(keys.length === 1 && keys[0] === "plugins" && Array.isArray(result.value.plugins) && result.value.plugins.length === 0);
}

export function hasAgyExecutableCustomizations(paths: EvolverPaths): boolean {
  // Session permission settings do not disable startup hooks or plugin code.
  // Do not modify or copy the user's configuration or authentication material.
  if (process.env.ANTIGRAVITY_CONFIG_REL_DIR) return true;
  return [...new Set([paths.homeDir, os.homedir()])].some((home) => {
    const config = path.join(home, ".gemini", "config");
    const configStat = fs.lstatSync(config, { throwIfNoEntry: false });
    if (!configStat) return false;
    if (configStat.isSymbolicLink() || !configStat.isDirectory()) return true;
    if (hasExecutableHooksFile(path.join(config, "hooks.json"))) return true;
    if (hasConfiguredMcpFile(path.join(config, "mcp_config.json"))) return true;
    if (hasConfiguredPluginsManifest(path.join(config, "plugins.json"))) return true;
    const plugins = path.join(config, "plugins");
    const pluginsStat = fs.lstatSync(plugins, { throwIfNoEntry: false });
    if (!pluginsStat) return false;
    if (pluginsStat.isSymbolicLink() || !pluginsStat.isDirectory()) return true;
    return fs.readdirSync(plugins, { withFileTypes: true }).some((entry) => {
      if (!entry.isDirectory() || entry.isSymbolicLink()) return true;
      const pluginDir = path.join(plugins, entry.name);
      return hasConfiguredMcpFile(path.join(pluginDir, "mcp_config.json")) ||
        hasExecutableHooksFile(path.join(pluginDir, "hooks", "hooks.json")) ||
        hasExecutableHooksFile(path.join(pluginDir, "hooks.json"), entry.name === "agent-methodology" ? pluginDir : undefined);
    });
  });
}

export function buildRunnerCliInvocation(spec: RunnerSpec, prompt: string, cwd: string, ignoreCodexUserConfig = false, ruleDecision = false) {
  const effort = runnerEffort(spec);
  const cli = (command: string, args: string[], stdinArgs?: string[]) =>
    ({ command, args, windowsPrompt: { text: prompt, stdinArgs } });

  if (spec.adapter === "claude-cli") {
    const args = ["--output-format", "text", "--no-session-persistence", "--tools", "", "--disable-slash-commands"];
    if (ruleDecision) args.push("--bare", "--disallowedTools", "*", "--strict-mcp-config",
      "--mcp-config", '{"mcpServers":{}}');
    if (spec.model && spec.model !== "default") {
      args.push("--model", spec.model);
    }
    if (effort) args.push("--effort", effort);
    return cli("claude", ["-p", prompt, ...args], ["-p", ...args]);
  }

  if (spec.adapter === "antigravity-cli") {
    const args = ["-p", prompt, "--output-format", "text", "--disable-slash-commands"];
    if (ruleDecision) args.push("--mode=plan", "--settings", agyRuleSettings);
    if (spec.model && spec.model !== "default") {
      args.push("--model", spec.model);
    }
    if (effort) args.push("--effort", effort);
    return cli("agy", args);
  }

  if (spec.adapter === "opencode-cli") {
    const args = ["run"];
    if (spec.model && spec.model !== "default") {
      args.push("--model", spec.model);
    }
    if (effort) args.push("--variant", effort);
    return cli("opencode", [...args, prompt], args);
  }

  if (spec.adapter === "dsh-cli") {
    return cli("dsh", ["headless", prompt], ["headless", "-"]);
  }

  if (spec.adapter === "codex-cli") {
    // Codex returns the proposal on stdout. The core alone stages and publishes it.
    const args = ["exec", "--cd", cwd, "--sandbox", "read-only", "--ephemeral", "--skip-git-repo-check"];
    if (ignoreCodexUserConfig || ruleDecision) args.push("--ignore-user-config");
    if (ruleDecision) args.unshift("--ask-for-approval", "never");
    if (spec.model && spec.model !== "default") {
      args.push("-m", spec.model);
    }
    if (effort) args.push("-c", "model_reasoning_effort=" + JSON.stringify(effort));
    return cli("codex", [...args, prompt], [...args, "-"]);
  }

  return null;
}

export async function invokeRunner(
  spec: RunnerSpec,
  prompt: string,
  opts?: RunnerExecutionOptions
): Promise<string> {
  opts?.beforeInvoke?.();
  const effort = runnerEffort(spec);
  const timeoutMs = Math.max(5, spec.timeoutSeconds || 600) * 1000;
  if (spec.adapter === "mock") {
    if (opts?.mockHandler) {
      return opts.mockHandler(prompt);
    }
    if (spec.mockResponsePath && fs.existsSync(spec.mockResponsePath)) {
      return fs.readFileSync(spec.mockResponsePath, "utf8");
    }
    throw new Error("Mock runner requires either mockHandler or valid mockResponsePath");
  }

  const root = runnerWorkRoot(opts?.paths ?? resolvePaths());
  if (opts?.ruleDecision) assertRuleDecisionEligible(spec, opts.paths ?? resolvePaths());
  const cli = buildRunnerCliInvocation(spec, prompt, root, opts?.ignoreCodexUserConfig, opts?.ruleDecision);
  if (cli) {
    const isolated = opts?.isolatedHome;
    let cwd: string | undefined;
    const startedAt = new Date();
    try {
      if (isolated) {
        cwd = isolated.home;
      } else {
        fs.mkdirSync(root, { recursive: true, mode: 0o700 });
        cwd = fs.mkdtempSync(path.join(root, "run-"));
      }
      const invocation = buildRunnerCliInvocation(spec, prompt, cwd, opts?.ignoreCodexUserConfig, opts?.ruleDecision)!;
      // P8 item 5: antigravity uses the resolved absolute agy path (PATH-independent).
      const command = spec.adapter === "antigravity-cli"
        ? resolveAgyCommand(opts?.paths ?? resolvePaths())
        : invocation.command;
      const baseEnv = isolated ? isolated.env : runnerProcessEnv(opts ?? {});
      const runnerEnv = isolated && opts?.ruleDecision
        ? { ...baseEnv, AGENT_EVOLVER_RULE_DECISION: "1" }
        : baseEnv;
      return (opts?.execCli ?? execCliSync)(command, invocation.args, {
        cwd,
        ...(runnerEnv ? { env: runnerEnv } : {}),
        stdio: ["pipe", "pipe", "pipe"],
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
        windowsPrompt: invocation.windowsPrompt,
      });
    } catch (error) {
      const wrapped = runnerProcessError(spec.adapter, error, prompt);
      // P8 item 2: attribute the account for an antigravity eligibility failure.
      const classification = getRunnerFailureClassification(wrapped);
      if (classification?.category === "eligibility" && spec.adapter === "antigravity-cli") {
        const account = opts?.isolatedAccount
          ?? resolveAgyAccount(opts?.paths ?? resolvePaths(), startedAt, classification.stderrTail);
        setRunnerFailureAccount(wrapped, account);
      }
      throw wrapped;
    } finally {
      // P11: the caller owns the isolated home (verification reads its log first).
      if (cwd && !isolated) {
        try { fs.rmSync(cwd, { recursive: true, force: true }); }
        catch { /* A process may still own a file. Never reuse this directory. */ }
      }
    }
  }

  if (spec.adapter === "openai-compatible") {
    const baseUrl = (spec.baseUrl ?? process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1").replace(
      /\/+$/,
      ""
    );
    const apiKey = process.env[spec.apiKeyEnv ?? "OPENAI_API_KEY"];
    if (!apiKey) {
      throw new Error(
        `Missing API key env var "${spec.apiKeyEnv ?? "OPENAI_API_KEY"}" for openai-compatible runner`
      );
    }
    const resp = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: spec.model,
        messages: [{ role: "user", content: prompt }],
        temperature: 0.2,
        ...(effort ? { reasoning_effort: effort } : {}),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!resp.ok) {
      const body = await resp.text();
      const err = new Error(`Runner HTTP ${resp.status}: ${body}`);
      if (resp.status === 429 && isQuotaExhaustedText(body)) markQuotaRunnerError(err);
      throw err;
    }
    const data = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = data.choices?.[0]?.message?.content;
    if (!text) throw new Error("openai-compatible runner returned empty choice content");
    return text;
  }

  throw new Error(`Unsupported runner adapter: ${String(spec.adapter)}`);
}