/**
 * AE-108A-04 (dispatch 109-A): cross-file drift guard for the plain-Chinese
 * mistake-class label maps.
 *
 * The CLI authority (src/evolve/plain-labels.ts) and the plugin mirror
 * (paseo-plugin/shared/plain-labels.ts) cannot import each other across the
 * plugin boundary, so the two maps are mirrored by hand. This guard locks them
 * key-by-key / value-by-value with deepStrictEqual and verifies both
 * normalization paths agree on representative inputs (case, spaces,
 * underscore / hyphen), so any future one-sided edit fails deterministically.
 *
 * Both modules are loaded via computed dynamic imports of the real SOURCE
 * files (no dist dependency, no hand-built fixture); the root NodeNext
 * typecheck program does not pull the plugin's `.ts` source into root
 * compilation, keeping plugin independent compilation intact.
 */
import assert from "node:assert/strict";
import test from "node:test";

const cli: any = await import(new URL("../src/evolve/plain-labels.ts", import.meta.url).href);
const plugin: any = await import(new URL("../paseo-plugin/shared/plain-labels.ts", import.meta.url).href);

test("AE-108A-04 CLI and plugin mistake-class maps are identical key-by-key value-by-value", () => {
  assert.equal(typeof cli.MISTAKE_CLASS_LABELS, "object");
  assert.equal(typeof plugin.MISTAKE_CLASS_LABELS, "object");
  assert.equal(Object.keys(cli.MISTAKE_CLASS_LABELS).length, 59, "CLI authority must keep 59 entries");
  assert.equal(Object.keys(plugin.MISTAKE_CLASS_LABELS).length, 59, "plugin mirror must keep 59 entries");
  assert.deepStrictEqual(plugin.MISTAKE_CLASS_LABELS, cli.MISTAKE_CLASS_LABELS,
    "the plugin mirror must stay byte-identical to the CLI authority");
});

test("AE-108A-04 both normalization paths agree on case / space / underscore / hyphen inputs", () => {
  const inputs = [
    "unverified-completion", "UNVERIFIED_COMPLETION", "Unverified Completion",
    "unverified_completion", " scope-drift ", "SCOPE_DRIFT", "blind-retry",
    "BLIND_RETRY_LOOPS_WITHOUT_CONVERGENCE", "premature patching", "manual-record",
    "my-custom-class", "",
  ];
  for (const key of inputs) {
    assert.equal(plugin.mistakeClassLabel(key), cli.plainMistakeClassLabel(key),
      "normalization drift for input: " + JSON.stringify(key));
  }
});
