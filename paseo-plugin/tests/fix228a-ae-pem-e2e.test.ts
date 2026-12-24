/**
 * Dispatch 228-A stage 2 (228-M end-to-end): the plugin unified error-detail funnel
 * `cleanDetail` / `cleanBridgeDetail` inherits the 228-M whole-block PEM mask and never
 * leaks the BEGIN/END markers or a <32-char final base64 line. Synthetic fixtures only.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanBridgeDetail } from "../server/core-lifecycle.ts";

const OPTIONS = { evolverHome: "D:\\Evolver Data\\合成 测试目录", cliPath: "D:\\Evolver Data\\合成 测试目录\\bin\\evolver.js" };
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

test("228-A stage2 plugin: cleanBridgeDetail masks a whole synthetic PEM block including the <32-char final line", () => {
  const out = cleanBridgeDetail(`failed to load key: ${CLOSED_PEM}\ntrailing diagnostic kept`, OPTIONS);
  assert.equal(out, "failed to load key: [REDACTED]\ntrailing diagnostic kept");
  for (const fragment of FORBIDDEN) assert.ok(!out.includes(fragment), `cleanBridgeDetail leaked ${fragment}: ${out}`);
  assert.equal((out.match(/\[REDACTED\]/g) ?? []).length, 1, `whole block becomes one placeholder: ${out}`);
  assert.equal(cleanBridgeDetail(out, OPTIONS), out, "idempotent");
});

test("228-A stage2 plugin: cleanBridgeDetail masks an unclosed/truncated synthetic PEM block fail-closed", () => {
  const out = cleanBridgeDetail(`upload interrupted: ${UNCLOSED_PEM}`, OPTIONS);
  assert.equal(out, "upload interrupted: [REDACTED]\n[exit status 1] trailing diagnostic kept");
  for (const fragment of FORBIDDEN) assert.ok(!out.includes(fragment), `cleanBridgeDetail leaked ${fragment}: ${out}`);
  assert.equal((out.match(/\[REDACTED\]/g) ?? []).length, 1, `truncated block becomes one placeholder: ${out}`);
  assert.equal(cleanBridgeDetail(out, OPTIONS), out, "idempotent");
});
