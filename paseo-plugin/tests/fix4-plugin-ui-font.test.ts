/**
 * Fix-4 PL-F8 regression: every fontSize in client/sections/common.tsx must
 * scale from theme.fontSize with a numeric fallback for older apps (the host
 * theme exposes sm/base/lg/... optionally). Runtime rendering structure is
 * covered by tests/ui-structure; this guard pins the scaling contract itself.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

test("PL-F8: common.tsx font sizes all scale from theme.fontSize with numeric fallbacks", async () => {
  const source = await readFile(path.resolve(import.meta.dirname, "..", "client", "sections", "common.tsx"), "utf8");
  const declarations = [...source.matchAll(/fontSize:\s*([^,\n}]+)/g)].map((match) => match[1]!.trim());
  assert.ok(declarations.length >= 10, "expected every text style to declare a fontSize");
  for (const expression of declarations) {
    assert.match(expression, /theme\.fontSize\?\.(sm|base|lg)/, "fixed fontSize left: " + expression);
    assert.match(expression, /\?\?\s*\d+/, "missing numeric fallback: " + expression);
  }
  // The semantic mapping keeps the visual hierarchy: labels lg, body base, hints sm.
  assert.match(source, /fontSize: theme\.fontSize\?\.lg \?\? 15/);
  assert.match(source, /fontSize: theme\.fontSize\?\.base \?\? 14/);
  assert.match(source, /fontSize: theme\.fontSize\?\.sm \?\? 13/);
  assert.match(source, /fontSize: theme\.fontSize\?\.sm \?\? 12/);
  assert.match(source, /small \? \(theme\.fontSize\?\.sm \?\? 13\) : \(theme\.fontSize\?\.base \?\? 14\)/);
  assert.match(source, /compact \? \(theme\.fontSize\?\.sm \?\? 13\) : \(theme\.fontSize\?\.base \?\? 14\)/);
});
