#!/usr/bin/env node
/**
 * fix-r6-20261211 P8 item 6 — runner smoke command.
 * Invokes ONLY the configured primary runner with a tiny prompt; NO evolution,
 * NO publish, NO push, NO account switching. Prints the centralized failure
 * classification and the report wording so the eligibility class can be verified
 * on a real host (e.g. cage with the affected account).
 *
 * P8b: this script writes NO persistent state. The agy path is resolved in memory
 * (read-only resolveAgyExecutable); the local runtime.json is never written, so a
 * smoke run from a dev/temp build cannot redirect the installed CLI pointer.
 *
 * Usage (repo root, after `npm run build`):
 *   node scripts/runner-smoke.mjs
 * Exit 0 when the runner returns output; exit 1 on a runner failure (still prints
 * the classification + report JSON).
 */
import { resolvePaths } from "../dist/paths.js";
import { loadConfig } from "../dist/config.js";
import { invokeRunner } from "../dist/evolve/runners.js";
import { describeEvolutionFailure } from "../dist/evolve/report-content.js";
import { getRunnerFailureClassification } from "../dist/evolve/runner-diagnostics.js";
import { resolveAgyExecutable } from "../dist/utils/agy-resolve.js";

const paths = resolvePaths();
// Read-only in-memory resolution; never touches runtime.json or any persistent state.
const agyExecPath = resolveAgyExecutable(paths);
const config = loadConfig(paths);
const prompt = "只回复两个字符：OK";
try {
  const output = await invokeRunner(config.runner.primary, prompt, { paths });
  console.log(JSON.stringify({
    status: "ok", runner: config.runner.primary.adapter, agyExecPath,
    output: output.slice(0, 200),
  }, null, 2));
} catch (error) {
  console.log(JSON.stringify({
    status: "error",
    runner: config.runner.primary.adapter,
    agyExecPath,
    message: error instanceof Error ? error.message : String(error),
    classification: getRunnerFailureClassification(error) ?? null,
    report: describeEvolutionFailure(error),
  }, null, 2));
  process.exitCode = 1;
}
