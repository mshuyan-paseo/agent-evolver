/**
 * Dispatch 228-A stage 2 (228-M end-to-end): real `dist/cli.js` top-level catch and the real
 * production `context.warn` closure must mask a whole synthetic PEM private-key block
 * (including a <32-char final body line) and an unclosed/truncated block. All fixtures are
 * obvious synthetic base64 text, never real key material.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createCliContext } from "../dist/cli/context.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(repoRoot, "dist", "cli.js");

// Synthetic body lines; the last body line `LU07IE5PVCA=` is only 12 chars (<32).
const PEM_BODY = [
  "U3ludGhldGljIFBFTSBmaXh0dXJlIGZvciBkaXNwYXRjaCAyMjgtQTsgTk9UIGEg",
  "cmVhbCBrZXkuIFN5bnRoZXRpYyBQRU0gZml4dHVyZSBmb3IgZGlzcGF0Y2ggMjI4",
  "LU07IE5PVCA=",
];
const CLOSED_PEM = ["-----BEGIN RSA PRIVATE KEY-----", ...PEM_BODY, "-----END RSA PRIVATE KEY-----"].join("\n");
const UNCLOSED_PEM = ["-----BEGIN RSA PRIVATE KEY-----", ...PEM_BODY, "[exit status 1] trailing diagnostic kept"].join("\n");
const FORBIDDEN = [
  "-----BEGIN", "-----END", "PRIVATE KEY", "BEGIN RSA", "END RSA",
  "U3ludGhldGlj", "cmVhbCBrZXku", "U3ludGhldGljIFBFTSBmaXh0dXJl", "LU07IE5PVCA=",
];

function assertPemFree(out: string, label: string): void {
  for (const fragment of FORBIDDEN) {
    assert.ok(!out.includes(fragment), `${label} leaked synthetic PEM fragment ${fragment}: ${out}`);
  }
  assert.ok(out.includes("[REDACTED]"), `${label} carries the shared credential placeholder: ${out}`);
}

test("228-A stage2: real dist/cli.js top-level catch masks a whole closed PEM (short <32-char tail) and an unclosed truncated PEM", () => {
  const closed = spawnSync(process.execPath, [cli, `failed to load key: ${CLOSED_PEM}\ntrailing diagnostic kept`], {
    encoding: "utf8", windowsHide: true, timeout: 30_000,
  });
  assert.equal(closed.status, 1, `unknown command must fail: ${closed.stderr}`);
  const closedErr = closed.stderr ?? "";
  assert.match(closedErr, /Error: Unknown command: failed to load key: \[REDACTED\]/);
  assert.ok(closedErr.includes("trailing diagnostic kept"), `diagnostic after the closed block stays readable: ${closedErr}`);
  assertPemFree(closedErr, "CLI closed PEM");
  assert.equal((closedErr.match(/\[REDACTED\]/g) ?? []).length, 1, `whole block becomes one placeholder: ${closedErr}`);

  const unclosed = spawnSync(process.execPath, [cli, `upload interrupted: ${UNCLOSED_PEM}`], {
    encoding: "utf8", windowsHide: true, timeout: 30_000,
  });
  assert.equal(unclosed.status, 1, `unknown command must fail: ${unclosed.stderr}`);
  const unclosedErr = unclosed.stderr ?? "";
  assert.match(unclosedErr, /Error: Unknown command: upload interrupted: \[REDACTED\]/);
  assert.ok(unclosedErr.includes("[exit status 1] trailing diagnostic kept"), `non-PEM diagnostic after truncated payload is preserved: ${unclosedErr}`);
  assertPemFree(unclosedErr, "CLI unclosed PEM");
  assert.equal((unclosedErr.match(/\[REDACTED\]/g) ?? []).length, 1, `truncated block becomes one placeholder: ${unclosedErr}`);
});

test("228-A stage2: real production context.warn closure masks closed (short tail) and unclosed PEM in every warning line", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-228a-pem-warn-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const context = createCliContext("evolve", { positional: ["evolve"], flags: { "evolver-home": root } }, cli);
  let captured = "";
  const originalWrite = process.stderr.write;
  process.stderr.write = ((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => {
    captured += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    const done = typeof encodingOrCallback === "function" ? encodingOrCallback : callback;
    if (done) done(null);
    return true;
  }) as typeof process.stderr.write;
  try {
    context.warn([`sync warning: ${CLOSED_PEM}\ntrailing diagnostic kept`, `upload interrupted: ${UNCLOSED_PEM}`]);
  } finally {
    process.stderr.write = originalWrite;
  }
  const lines = captured.split("\n").filter((line) => line.startsWith("Warning: "));
  assert.equal(lines.length, 2, `two warning lines exit context.warn: ${captured}`);
  assert.ok(captured.includes("Warning: sync warning: [REDACTED]"), captured);
  assert.ok(captured.includes("trailing diagnostic kept"), captured);
  assert.ok(captured.includes("Warning: upload interrupted: [REDACTED]"), captured);
  assert.ok(captured.includes("[exit status 1] trailing diagnostic kept"), captured);
  assertPemFree(captured, "context.warn");
  assert.equal((captured.match(/\[REDACTED\]/g) ?? []).length, 2, `each block becomes one placeholder: ${captured}`);
});
