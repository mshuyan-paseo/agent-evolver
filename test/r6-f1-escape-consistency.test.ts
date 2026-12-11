/**
 * fix-r6-20261211 F1 — drift guard between the two copies of the verified
 * Windows batch transport (P4-2 extends it to the cmd argv constructor + flags):
 *   - core:   src/utils/windows-batch.mjs (windowsBatchLine / windowsCmdInvocation, via dist)
 *   - plugin: paseo-plugin/server/cli-process.ts (batchLine / cmdInvocation, named exports)
 * The plugin must stay self-contained (platform-architecture invariant), so this
 * guard lives in the ROOT suite. The plugin module is loaded at runtime through
 * a file URL (its only runtime imports are node builtins and ./bridge-fs.ts).
 * Any drift on either side — escaping, flags, or '!' rejection — fails this test.
 */
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { windowsBatchLine, windowsCmdInvocation } from "../dist/utils/windows-batch.mjs";

const pluginModule = await import(pathToFileURL(
  path.resolve(import.meta.dirname, "../paseo-plugin/server/cli-process.ts")).href);
const batchLine = pluginModule.batchLine as (script: string, args: string[]) => string;
const cmdInvocation = pluginModule.cmdInvocation as (script: string, args: string[]) => string[];
assert.equal(typeof batchLine, "function", "plugin batchLine must stay exported for this guard");
assert.equal(typeof cmdInvocation, "function", "plugin cmdInvocation must stay exported for this guard");

const SCRIPT = "C:\\tools\\wrapper dir\\agent-evolver.cmd";

// Arguments without '!' must produce byte-identical lines on both sides.
const NO_BANG: string[] = [
  "", "plain", "two words", 'literal "quote"', 'x"y & echo INJECTED', 'x"y | echo INJECTED',
  'quote"inside', "a|b", "trailing \\", "trailing \\\\", 'mix "\\ path',
  "&", "|", "^", "%", "<", ">", "(", ")", ",", ";", " ", "\t",
  "%PATH% ^ & | < > ( ) , ; \t", "a&b|c^d%e<f>g(h)i,j;k l m\tn",
  "示例 \"text\" & data", "emoji 🚀 and 中文", "back\\slash \"and\" tab\tend",
  " leading and trailing ", "a\"b\\\"c", "%% doubled percent %%", "^^ doubled caret ^^",
];
// Arguments containing '!' must be REJECTED by both sides (P4-2), not escaped.
const BANG: string[] = ["!", "!!", "!PROBE_SECRET!", "^!", "^^!", "Hello!", "if a != b, then", "x!y!z", "!important", "%PATH% ! ^ &"];

test("core and plugin batch escapes produce byte-identical lines for non-'!' arguments", () => {
  for (const arg of NO_BANG) {
    assert.equal(windowsBatchLine(SCRIPT, [arg]), batchLine(SCRIPT, [arg]), JSON.stringify(arg));
  }
  const combos: string[][] = [
    ['quote"inside', "a|b"],
    ['x"y & echo INJECTED', 'x"y | echo INJECTED', "%PATH%"],
    ["", "two words", ""],
    ["trailing \\", 'literal "quote"', "示例"],
    NO_BANG,
  ];
  for (const args of combos) {
    assert.equal(windowsBatchLine(SCRIPT, args), batchLine(SCRIPT, args), JSON.stringify(args));
  }
});

test("core and plugin cmd argv constructors produce byte-identical flags + line", () => {
  for (const args of [[], ["a|b"], NO_BANG, ['quote"inside', "a|b"]]) {
    assert.deepEqual(windowsCmdInvocation(SCRIPT, args), cmdInvocation(SCRIPT, args), JSON.stringify(args));
  }
  assert.deepEqual(windowsCmdInvocation(SCRIPT, []).slice(0, 4), ["/d", "/s", "/v:off", "/c"]);
});

test("core and plugin both reject '!' arguments and '!' script paths", () => {
  for (const bang of BANG) {
    assert.throws(() => windowsBatchLine(SCRIPT, [bang]), /cannot contain '!'/, JSON.stringify(bang));
    assert.throws(() => batchLine(SCRIPT, [bang]), /不能包含 '!'/, JSON.stringify(bang));
    assert.throws(() => windowsCmdInvocation(SCRIPT, [bang]), /cannot contain '!'/);
    assert.throws(() => cmdInvocation(SCRIPT, [bang]), /不能包含 '!'/);
  }
  assert.throws(() => windowsCmdInvocation("C:\\tools\\!.cmd", ["ok"]), /cannot contain '!'/);
  assert.throws(() => cmdInvocation("C:\\tools\\!.cmd", ["ok"]), /不能包含 '!'/);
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
  const near = "y".repeat(7900);
  assert.equal(windowsBatchLine(SCRIPT, [near]), batchLine(SCRIPT, [near]));
});
