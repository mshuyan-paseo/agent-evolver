/**
 * Dispatch 220-A / AE-CLI-01: the root CLI `init` handler must funnel scheduler install
 * warnings through the same context.warn -> shared redaction path as every other CLI warning.
 * The real dist/cli.js subprocess runs against a sandboxed synthetic home whose name embeds
 * private path + email sentinels; the scheduler adapter refuses to touch the host and returns
 * those raw paths inside its warning, which must never reach stderr verbatim.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { selectPrioritizedIncidents } from "../dist/evolve/prompts.js";
import type { RedactedIncident } from "../dist/types.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(repoRoot, "dist", "cli.js");

test("220-A (AE-CLI-01): real dist/cli.js init masks synthetic private paths and emails in scheduler warnings while keeping the diagnostic reason", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-220a-init-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "alice@example.com-please-home");
  const evolverHome = path.join(root, "bob.smith@example.org-private-home");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(evolverHome, { recursive: true });
  const result = spawnSync(process.execPath, [cli, "init", "--evolver-home", evolverHome], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 30_000,
    env: { ...process.env, AGENT_EVOLVER_TEST_HOME: home, AGENT_EVOLVER_HOME: evolverHome },
  });
  assert.equal(result.status, 0, `init fixture must succeed; stderr=${result.stderr} stdout=${result.stdout}`);
  const stderr = result.stderr ?? "";
  // The real installScheduler warning path executed (sandboxed home -> host scheduler refused).
  assert.match(stderr, /Warning: .*scheduler install failed/, `init scheduler warning must still be emitted with its reason: ${stderr}`);
  assert.match(stderr, /schtasks|scheduler/, `diagnostic reason is preserved: ${stderr}`);
  assert.match(stderr, /<HOME>|<PATH>/, `private path sentinel is replaced by a placeholder: ${stderr}`);
  assert.match(stderr, /No OS scheduler backend available/, `subsequent diagnostic warning is still emitted: ${stderr}`);
  for (const line of stderr.split(/\r?\n/).filter(Boolean)) {
    assert.ok(line.startsWith("Warning: "), `every stderr line is a funneled Warning: ${line}`);
    assert.ok(line.length <= 820, `warning line is capped (<= 820 incl. prefix): ${line.length}`);
  }
  for (const marker of [
    "alice", "example.com", "bob.smith", "example.org", home, evolverHome, root, os.homedir(), "AppData", "Administrator",
  ]) {
    assert.ok(!stderr.includes(marker), `stderr leaked ${marker}: ${stderr}`);
  }
});

test("220-A (AE-CLI-01) sweep: the root CLI unknown-signalType stderr warning funnels external evidence keys through redaction", (t) => {
  const errors: string[] = [];
  t.mock.method(console, "error", (message: string) => { errors.push(message); });
  const rawType = "220A_UNKNOWN_contact alice@example.com at C:\\Users\\alice.private\\secret\\notes.txt END";
  const incident = {
    id: "220a-unknown", date: "2026-12-24", arcId: "220a", sources: ["claude"], sessionIds: ["220a"],
    effectiveVersion: null, signalType: rawType as RedactedIncident["signalType"], severity: "normal",
    summary: "fixture", contextExcerpt: "fixture",
    createdAt: "2026-12-24T00:00:00.000Z", occurredAt: "2026-12-24T00:00:00.000Z",
  } as RedactedIncident;
  const selected = selectPrioritizedIncidents([incident]);
  assert.equal(selected.length, 1, "unknown signalType still participates with default priority");
  const warning = errors.find((message) => message.includes("未知 signalType"));
  assert.ok(warning, "unknown signalType warning is still emitted");
  for (const marker of ["alice@example.com", "alice.private", "Users\\alice", "example.com"]) {
    assert.ok(!warning.includes(marker), `warning leaked external signalType fragment ${marker}: ${warning}`);
  }
  assert.match(warning, /<EMAIL>/, "email in the external signalType is masked by the shared funnel");
  assert.match(warning, /<PATH>|<HOME>/, "private path in the external signalType is masked by the shared funnel");
});
