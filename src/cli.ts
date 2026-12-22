#!/usr/bin/env node
import os from "node:os";
import { fileURLToPath } from "node:url";
import { inspectInvocation, readPackageVersion } from "./cli/invocation.js";
import { redactText } from "./collect/redactor.js";
import { resolveStatePaths } from "./paths.js";
import type { ScheduledEntryStage } from "./types.js";
import { appendStoredRunLog, RUN_LOG_COMMANDS, RUN_TRIGGERS } from "./utils/run-log-storage.js";

const cliEntryPath = fileURLToPath(import.meta.url);
const startedAt = new Date();
const parsed = inspectInvocation(process.argv.slice(2));
const { positional, flags, argumentError } = parsed;
const explicitTrigger = RUN_TRIGGERS.find((trigger) => trigger === flags.trigger);
const scheduled = (explicitTrigger ?? process.env.AGENT_EVOLVER_TRIGGER) === "scheduler";
let stage: ScheduledEntryStage = "arguments";
let logRunStarted = false;

const EARLY_ERRORS = {
  arguments: "invalid_arguments",
  module_load: "module_load_failed",
  configuration: "invalid_configuration",
} as const;

async function main(): Promise<void> {
  if (argumentError) throw argumentError;
  stage = "module_load";
  const { dispatchCli } = await import("./cli/dispatch.js");
  stage = "arguments";
  await dispatchCli(parsed, cliEntryPath, {
    stage: (next) => { stage = next; }, beginLogRun: () => { logRunStarted = true; },
  });
}

main().catch((error: unknown) => {
  process.exitCode = 1;
  if (!scheduled || logRunStarted) {
    // G3-133-AE-02 + dispatch 144: an uncaught fs/config error embeds absolute private
    // paths (and possibly credentials). redactText now delegates path masking to the shared
    // master scanner; the collector credential labeler keeps invalid-argument guidance
    // readable (short hyphenated option values are not mistaken for long secrets).
    const rawMessage = error instanceof Error ? error.message : String(error);
    const homeFlag = typeof flags["evolver-home"] === "string" && flags["evolver-home"].trim() ? flags["evolver-home"] : undefined;
    const safe = redactText(rawMessage, {
      homeDir: os.homedir(), workspaceRoots: homeFlag ? [homeFlag] : [],
      maskUnknownHomes: true, unknownMountLabel: "<HOME>", maxLen: 800, truncateMode: "head",
    });
    process.stderr.write(`Error: ${safe}\n`);
    return;
  }

  // The dispatch/configuration graph may not load. Only fixed metadata leaves this boundary.
  const errorCategory = EARLY_ERRORS[stage];
  const summary = "Scheduled invocation failed before run logging: " + errorCategory;
  if (!flags["dry-run"]) {
    try {
      const command = RUN_LOG_COMMANDS.find((candidate) => candidate === positional[0]) ?? "unknown";
      const home = typeof flags["evolver-home"] === "string" && flags["evolver-home"].trim() ? flags["evolver-home"] : undefined;
      const version = readPackageVersion(cliEntryPath);
      const finishedAt = new Date();
      appendStoredRunLog(resolveStatePaths({ evolverHome: home }), {
        command, coreVersion: /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/.test(version) && version.length <= 80 ? version : "unknown",
        stage, errorCategory, trigger: "scheduler", status: "error", summary,
        startedAt: startedAt.toISOString(), finishedAt: finishedAt.toISOString(),
        durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
      });
    } catch {
      // With no writable state, the scheduler's nonzero exit is the remaining evidence.
    }
  }
  process.stderr.write(`Error: ${summary}\n`);
});
