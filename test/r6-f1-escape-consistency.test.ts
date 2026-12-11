/**
 * fix-r6-20261211 F1 phase 2 — drift guard between the two copies of the
 * verified Windows batch double-escape algorithm:
 *   - core:   src/utils/windows-batch.mjs (windowsBatchLine, via dist)
 *   - plugin: paseo-plugin/server/cli-process.ts (batchLine, named export)
 * The plugin must stay self-contained (platform-architecture invariant), so
 * this guard lives in the ROOT suite, which may know both implementations.
 * The plugin module is loaded at runtime through a file URL (its only runtime
 * imports are node builtins and ./bridge-fs.ts); any drift on either side
 * fails this test.
 */
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { windowsBatchLine } from "../dist/utils/windows-batch.mjs";

const pluginModule = await import(pathToFileURL(
  path.resolve(import.meta.dirname, "../paseo-plugin/server/cli-process.ts")).href);
const batchLine = pluginModule.batchLine as (script: string, args: string[]) => string;
assert.equal(typeof batchLine, "function", "plugin batchLine must stay exported for this guard");

const SCRIPT = "C:\\tools\\wrapper dir\\agent-evolver.cmd";

const CORPUS: string[] = [
  "",
  "plain",
  "two words",
  'literal "quote"',
  'x"y & echo INJECTED',
  'x"y | echo INJECTED',
  'quote"inside',
  "a|b",
  "trailing \\",
  "trailing \\\\",
  'mix "\\ path',
  "&", "|", "^", "%", "!", "<", ">", "(", ")", ",", ";", " ", "\t",
  "%PATH% ! ^ & | < > ( ) , ; \t",
  "a&b|c^d%e!f<g>h(i)j,k;l m\tn",
  "示例 \"text\" & data",
  "emoji 🚀 and 中文",
  "back\\slash \"and\" tab\tend",
  " leading and trailing ",
  "a\"b\\\"c",
  "%% doubled percent %%",
  "^^ doubled caret ^^",
];

test("core and plugin batch escapes produce byte-identical lines for single arguments", () => {
  for (const arg of CORPUS) {
    assert.equal(windowsBatchLine(SCRIPT, [arg]), batchLine(SCRIPT, [arg]), JSON.stringify(arg));
  }
});

test("core and plugin batch escapes produce byte-identical lines for argument combinations", () => {
  const combos: string[][] = [
    ['quote"inside', "a|b"],
    ['x"y & echo INJECTED', 'x"y | echo INJECTED', "%PATH%"],
    ["", "two words", ""],
    ["trailing \\", 'literal "quote"', "示例"],
    CORPUS,
  ];
  for (const args of combos) {
    assert.equal(windowsBatchLine(SCRIPT, args), batchLine(SCRIPT, args), JSON.stringify(args));
  }
});

test("core and plugin batch escapes agree on script escaping and empty argument lists", () => {
  for (const script of [SCRIPT, "C:\\no-meta\\x.cmd", "C:\\meta dir & %^\\x.cmd", "plain.cmd"]) {
    assert.equal(windowsBatchLine(script, []), batchLine(script, []), script);
    assert.equal(windowsBatchLine(script, ["a|b"]), batchLine(script, ["a|b"]), script);
  }
});

test("core and plugin batch escapes reject the same invalid inputs and enforce the same limit", () => {
  for (const bad of ["a\nb", "a\rb", "a\0b"]) {
    assert.throws(() => windowsBatchLine(SCRIPT, [bad]));
    assert.throws(() => batchLine(SCRIPT, [bad]));
  }
  for (const badScript of ["a\nb.cmd", "a\0b.cmd"]) {
    assert.throws(() => windowsBatchLine(badScript, []));
    assert.throws(() => batchLine(badScript, []));
  }
  const long = "x".repeat(8100);
  assert.throws(() => windowsBatchLine(SCRIPT, [long]), /batch command-line limit/);
  assert.throws(() => batchLine(SCRIPT, [long]), /过长/);
  // Just under the limit both sides still agree byte-for-byte.
  const near = "y".repeat(7900);
  assert.equal(windowsBatchLine(SCRIPT, [near]), batchLine(SCRIPT, [near]));
});
