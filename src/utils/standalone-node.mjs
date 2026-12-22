import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

// Discover an executable for the actual filesystem, not for a scheduler target.
const windowsPaths = path.sep === "\\";
const nodeExecutable = windowsPaths ? "node.exe" : "node";
// AE-F1 (dispatch 137-C): the first probe keeps the tight cap; a timed-out probe
// gets exactly one relaxed retry before the candidate is reported as timed out.
const PROBE_TIMEOUT_MS = 3000;
const PROBE_RETRY_TIMEOUT_MS = 8000;
const NODE_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:[-+].+)?$/;

/** @param {string} file */
function recordedNode(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return data?.schemaVersion === 1 && typeof data.nodeExecPath === "string" ? data.nodeExecPath : undefined;
  } catch { return undefined; }
}

export function standaloneNodeEnvironment() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === "ELECTRON_RUN_AS_NODE") delete env[key];
  }
  return env;
}

/**
 * AE-F1: the running process is authoritative evidence of a standalone Node.
 * Under load a spawnSync probe of process.execPath can exceed its cap and
 * false-negative (audit-136-z2 §3.4, reproduced twice); the in-process version
 * needs no probe at all. Electron hosts never qualify.
 * @returns {string | undefined}
 */
function inProcessStandaloneVersion() {
  if (process.versions.electron) return undefined;
  const version = process.versions.node;
  if (process.release.name !== "node" || !NODE_VERSION_PATTERN.test(version)) return undefined;
  return Number(version.split(".")[0]) >= 24 ? version : undefined;
}

/** @param {string} file @param {number} timeoutMs */
function probeNode(file, timeoutMs) {
  const env = standaloneNodeEnvironment();
  for (const key of Object.keys(env)) {
    if (/^NODE_(?:OPTIONS|PATH)$/i.test(key)) delete env[key];
  }
  return spawnSync(file, ["-e",
    "if(process.release.name==='node'&&!process.versions.electron)process.stdout.write(process.versions.node)",
  ], { env, encoding: "utf8", windowsHide: true, timeout: timeoutMs });
}

/** @param {{status: number | null, stdout: string}} probe */
function probeVersionOk(probe) {
  return probe.status === 0 && NODE_VERSION_PATTERN.test(probe.stdout) &&
    Number(probe.stdout.split(".")[0]) >= 24;
}

/**
 * AE-F1: only a genuine timeout is retryable. spawnSync reports a timeout as
 * error.code === "ETIMEDOUT" (status:null); a spawn FAILURE (ENOENT/UNKNOWN/
 * EACCES — e.g. a text file named node.exe) also has status:null but is a verdict
 * about the candidate, not a load symptom, and must keep the not-found diagnosis.
 * @param {{status: number | null, error?: {code?: string}}} probe
 */
function probeTimedOut(probe) {
  if (probe.error) return probe.error.code === "ETIMEDOUT";
  return probe.status === null;
}

/**
 * Do not start a known application executable even as a probe. A plausible
 * filename alone isn't enough: prove it can run JS with no Electron/preload flags.
 * AE-F1: a timed-out probe (status:null / ETIMEDOUT) is a load symptom, not a
 * verdict — retry once with a relaxed cap and keep "timeout" distinct from
 * "incompatible" so the final error never misdiagnoses a busy machine as a
 * missing Node installation.
 * @param {string} file
 * @returns {"ok" | "incompatible" | "timeout"}
 */
function classifyCandidate(file) {
  const basename = path.basename(file);
  if (!path.isAbsolute(file) || (windowsPaths ? basename.toLowerCase() : basename) !== nodeExecutable) return "incompatible";
  try {
    if (!fs.statSync(file).isFile()) return "incompatible";
  } catch { return "incompatible"; }
  if (file === process.execPath && inProcessStandaloneVersion()) return "ok";
  const probe = probeNode(file, PROBE_TIMEOUT_MS);
  if (probeVersionOk(probe)) return "ok";
  if (!probeTimedOut(probe)) return "incompatible";
  const retry = probeNode(file, PROBE_RETRY_TIMEOUT_MS);
  if (probeVersionOk(retry)) return "ok";
  return probeTimedOut(retry) ? "timeout" : "incompatible";
}

/** @param {string} evolverHome */
export function resolveStandaloneNode(evolverHome) {
  const pathEnv = Object.entries(process.env).find(([key]) => key.toUpperCase() === "PATH")?.[1] ?? "";
  const candidates = new Set([
    recordedNode(path.join(evolverHome, "core", "install-meta.json")),
    recordedNode(path.join(evolverHome, "private", "runtime.json")),
    ...(process.versions.electron ? [] : [process.execPath]),
    ...pathEnv.split(path.delimiter).map((dir) => dir.trim().replace(/^"(.*)"$/, "$1"))
      .filter((dir) => path.isAbsolute(dir)).map((dir) => path.join(dir, nodeExecutable)),
  ]);
  let sawTimeout = false;
  for (const file of candidates) {
    if (!file) continue;
    const verdict = classifyCandidate(file);
    if (verdict === "ok") return file;
    if (verdict === "timeout") sawTimeout = true;
  }
  if (sawTimeout) {
    throw new Error("Standalone Node.js probe timed out under load, even after one relaxed retry. Node.js may be installed but too slow to start; retry when the machine is less busy.");
  }
  throw new Error("No standalone Node.js 24 or newer could run JavaScript with Electron mode off. Install Node.js and put node on PATH, then retry.");
}
