import assert from "node:assert/strict";
import test from "node:test";
import {
  extractCommandFromArgs,
  extractFilePathsFromArgs,
  extractReferencedSessionIds,
  unwrapShellCommand,
} from "../dist/collect/adapters/shared.js";
import { extractSkillReads, isVerificationCommand } from "../dist/collect/detectors.js";
import { classifyToolCall } from "../dist/collect/normalize.js";
import type { NormalizedTurn } from "../dist/types.js";

// fix4 CO-F2 / CO-F3 / CO-F4 / CO-F17 unit regressions. Synthetic inputs only.

const UUID_A = "2b075ce3-37f8-4f7b-a9c0-8042dcbbb4ad";
const UUID_B = "3c186df4-48a9-508c-b0d1-9153edccc5be";

test("extractCommandFromArgs joins argv arrays and strips shell wrappers", () => {
  assert.equal(extractCommandFromArgs({ command: ["npm", "test"] }), "npm test");
  assert.equal(extractCommandFromArgs({ command: ["bash", "-lc", "npm test"] }), "npm test");
  assert.equal(extractCommandFromArgs({ command: ["sh", "-c", "npm test"] }), "npm test");
  assert.equal(extractCommandFromArgs({ command: ["pwsh", "-Command", "npm test"] }), "npm test");
  assert.equal(extractCommandFromArgs({ command: ["pwsh", "-Command", "npm", "test"] }), "npm test");
  assert.equal(extractCommandFromArgs({ command: ["cmd", "/c", "npm test"] }), "npm test");
  assert.equal(extractCommandFromArgs({ command: ["bash", "-lc", "pwsh -Command 'npm test'"] }), "npm test");
  // Non-string argv members are ignored; empty arrays fall through.
  assert.equal(extractCommandFromArgs({ command: [42, "npm", "test"] }), "npm test");
  assert.equal(extractCommandFromArgs({ command: [] }), undefined);
  // String commands keep working and also unwrap shells.
  assert.equal(extractCommandFromArgs({ command: "bash -lc 'npm test'" }), "npm test");
  assert.equal(extractCommandFromArgs({ CommandLine: "npm test" }), "npm test");
  assert.equal(extractCommandFromArgs({ command: "npm test" }), "npm test");
  // Non-wrapper commands are untouched.
  assert.equal(extractCommandFromArgs({ command: "git status --short" }), "git status --short");
  assert.equal(unwrapShellCommand("bash -x script.sh"), "bash -x script.sh");
});

test("pwsh is an exec tool and pwsh npm test earns verification credit (CO-F2)", () => {
  const verify = { name: "pwsh", command: "npm test", isError: false };
  assert.equal(classifyToolCall(verify, isVerificationCommand), "verify");
  const inspect = { name: "pwsh", command: "ls -la", isError: false };
  assert.equal(classifyToolCall(inspect, isVerificationCommand), "exec");
  const failed = { name: "pwsh", command: "npm test", isError: true };
  assert.equal(classifyToolCall(failed, isVerificationCommand), "exec");
  // The wrapped form verifies too after shell unwrapping.
  assert.equal(isVerificationCommand("pwsh -Command \"npm test\""), true);
  assert.equal(classifyToolCall({ name: "shell", command: "bash -lc 'npm test'", isError: false }, isVerificationCommand), "verify");
});

test("extractFilePathsFromArgs supports camelCase filePath and patchText (CO-F3)", () => {
  assert.deepEqual(extractFilePathsFromArgs({ filePath: "src/app.ts" }), ["src/app.ts"]);
  assert.deepEqual(extractFilePathsFromArgs({ filePath: '"src/app.ts"' }), ["src/app.ts"]);
  const patch = [
    "*** Begin Patch",
    "*** Update File: src/app.ts",
    "@@",
    "-old",
    "+new",
    "*** Add File: src/new.ts",
    "*** End Patch",
  ].join("\n");
  assert.deepEqual(
    extractFilePathsFromArgs({ patchText: patch }, { toolName: "apply_patch" }).sort(),
    ["src/app.ts", "src/new.ts"],
  );
  // Without the Begin marker a non-patch tool's patchText is not trusted.
  assert.deepEqual(extractFilePathsFromArgs({ patchText: "*** Update File: src/x.ts" }, { toolName: "edit" }), []);
  // Legacy keys still work.
  assert.deepEqual(extractFilePathsFromArgs({ file_path: "src/a.ts", path: "src/b.ts" }), ["src/a.ts", "src/b.ts"]);
});

test("extractReferencedSessionIds only captures explicitly labeled session references (CO-F17)", () => {
  // Prose merely mentioning session/handoff no longer sweeps every UUID.
  assert.deepEqual(
    extractReferencedSessionIds(`This session discussed ${UUID_A} and the handoff plan was reviewed.`, "own"),
    [],
  );
  // Explicit reference syntaxes still link.
  assert.deepEqual(extractReferencedSessionIds(`handoff to ${UUID_A}`, "own"), [UUID_A]);
  assert.deepEqual(extractReferencedSessionIds(`session ${UUID_A}`, "own"), [UUID_A]);
  assert.deepEqual(extractReferencedSessionIds(`sessionId=${UUID_A}`, "own"), [UUID_A]);
  assert.deepEqual(extractReferencedSessionIds(`session_id: "${UUID_A}"`, "own"), [UUID_A]);
  assert.deepEqual(extractReferencedSessionIds(`会话：${UUID_A}`, "own"), [UUID_A]);
  assert.deepEqual(extractReferencedSessionIds(`接管 ${UUID_A}`, "own"), [UUID_A]);
  assert.deepEqual(extractReferencedSessionIds(`继续会话 ${UUID_A} 的工作`, "own"), [UUID_A]);
  // Own session id is never a reference; distinct labeled refs dedupe.
  assert.deepEqual(extractReferencedSessionIds(`session own`, "own"), []);
  assert.deepEqual(extractReferencedSessionIds(`session ${UUID_A} then session ${UUID_A}`, "own"), [UUID_A]);
  assert.deepEqual(extractReferencedSessionIds(`session ${UUID_A} and session ${UUID_B}`, "own").sort(), [UUID_A, UUID_B].sort());
  // Structured paseo envelope anchors keep working, including agent-id resolution.
  assert.deepEqual(
    extractReferencedSessionIds(`<paseo-message source-agent-id="agent-1">hi</paseo-message>`, "own", new Map([["agent-1", UUID_A]])),
    [UUID_A],
  );
});

test("structured skill tool invocations count as methodology reach evidence (CO-F10)", () => {
  const turns: NormalizedTurn[] = [{
    index: 0, role: "assistant", timestamp: "2026-12-16T00:00:00Z", text: "",
    toolCalls: [
      { name: "skill", command: "methodology-diagnosis", isError: false },
      { name: "Skill", command: "methodology-verification", isError: false },
      { name: "read_file", filePaths: ["skills/methodology-architecture/SKILL.md"], isError: false },
      // Non-methodology skills and non-skill tools are not methodology reach.
      { name: "skill", command: "paseo", isError: false },
      { name: "bash", command: "methodology-diagnosis", isError: false },
    ],
  }];
  assert.deepEqual(extractSkillReads(turns), [
    "methodology-diagnosis", "methodology-verification", "methodology-architecture",
  ]);
});
