import { spawn } from "node:child_process";
import { redactSecretTokens } from "../../utils/secret-patterns.js";

// The sync CLI may reload the launchd registration that started it. Keep it
// outside the job's process group so `launchctl unload` cannot interrupt that
// transaction between unload and load. No extra launchd job is registered.
const [, , nodeExecPath, ...args] = process.argv;
if (!nodeExecPath || !args.length) throw new Error("Missing validated Node startup arguments");
const child = spawn(nodeExecPath, args, {
  detached: true,
  windowsHide: true,
  stdio: ["ignore", "inherit", "inherit"],
  env: { ...process.env, AGENT_EVOLVER_LAUNCHD_SYNC_ISOLATED: "1" },
});
child.on("error", (error) => {
  // Dispatch 65-E (C2): never log a raw error message; redact secret tokens first.
  console.error(redactSecretTokens(error.message, () => "[REDACTED]"));
  process.exitCode = 1;
});
child.on("exit", (code) => { process.exitCode = code ?? 1; });
