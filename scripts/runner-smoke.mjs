#!/usr/bin/env node
/**
 * fix-r6-20261211 P8 item 6 — runner smoke command.
 * Invokes ONLY the configured primary runner with a tiny prompt; NO evolution,
 * NO publish, NO push, NO account switching. Prints the centralized failure
 * classification and the report wording so the eligibility class can be verified
 * on a real host (e.g. cage with the affected account).
 *
 * Usage (repo root, after `npm run build`):
 *   node scripts/runner-smoke.mjs
 * Exit 0 when the runner returns output; exit 1 on a runner failure (still prints
 * the classification + report JSON).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolvePaths } from "../dist/paths.js";
import { loadConfig } from "../dist/config.js";
import { invokeRunner } from "../dist/evolve/runners.js";
import { describeEvolutionFailure } from "../dist/evolve/report-content.js";
import { getRunnerFailureClassification } from "../dist/evolve/runner-diagnostics.js";
import { recordRuntimeMetadata } from "../dist/utils/run-log.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const cliEntryPath = path.join(repo, "dist", "cli.js");
const packageVersion = JSON.parse(fs.readFileSync(path.join(repo, "package.json"), "utf8")).version;
const paths = resolvePaths();
// Resolve and record the absolute agy path (P8 item 5) before invoking.
const runtime = recordRuntimeMetadata(paths, { cliEntryPath, packageVersion });
const config = loadConfig(paths);
const prompt = "只回复两个字符：OK";
try {
  const output = await invokeRunner(config.runner.primary, prompt, { paths });
  console.log(JSON.stringify({
    status: "ok", runner: config.runner.primary.adapter, agyExecPath: runtime.agyExecPath ?? null,
    output: output.slice(0, 200),
  }, null, 2));
} catch (error) {
  console.log(JSON.stringify({
    status: "error",
    runner: config.runner.primary.adapter,
    agyExecPath: runtime.agyExecPath ?? null,
    message: error instanceof Error ? error.message : String(error),
    classification: getRunnerFailureClassification(error) ?? null,
    report: describeEvolutionFailure(error),
  }, null, 2));
  process.exitCode = 1;
}
