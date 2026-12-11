/**
 * fix-r6-20261211 F1 — COMMON-R6 §1.3: AST import boundary gate scenarios.
 * ① real plugin source passes; ② TSX apostrophes / comment-string pseudo
 * imports never false-positive; ③ undeclared `import type` from
 * "@getpaseo/client" is rejected; ④ a runtime node builtin reachable from the
 * client entry is rejected. Plus CLI exit-code behavior (§1.3.2).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { checkImportBoundary } from "../scripts/check-import-boundary.mjs";

const PLUGIN_ROOT = path.resolve(import.meta.dirname, "..");

function fixture(t: TestContext, files: Record<string, string>, declared: Record<string, string> = {}): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-boundary-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({
    name: "fixture-plugin", private: true, type: "module",
    devDependencies: { typescript: "^5.9.3", ...declared },
  }) + "\n");
  for (const [name, contents] of Object.entries(files)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
  }
  return root;
}

test("① the real plugin source passes the import boundary gate", () => {
  const result = checkImportBoundary(PLUGIN_ROOT);
  assert.deepEqual(result.violations, []);
  assert.ok(result.scannedServer.length > 0);
  assert.ok(result.scannedClient.length > 0);
  assert.ok(result.entries.some((entry) => entry.endsWith("index.server.ts")));
  assert.ok(result.entries.some((entry) => entry.endsWith("index.client.tsx")));
});

test("② TSX apostrophes and comment/string pseudo-imports never false-positive", (t) => {
  const root = fixture(t, {
    "index.server.ts": 'import fs from "node:fs";\nexport const read = fs.readFileSync;\n',
    "index.client.tsx": [
      '// import fs from "node:fs";',
      '/* require("node:os") */',
      "const text = 'import evil from \"undeclared-pkg\"';",
      "export function Screen() { return <div>it's don't panic</div>; }",
    ].join("\n") + "\n",
  });
  assert.deepEqual(checkImportBoundary(root).violations, []);
});

test("③ an undeclared @getpaseo/client import type is rejected; declaring it passes", (t) => {
  const files = {
    "index.server.ts": 'import type { AgentRow } from "@getpaseo/client";\nexport type X = AgentRow;\n',
    "index.client.tsx": "export const x = 1;\n",
  };
  const result = checkImportBoundary(fixture(t, files));
  assert.equal(result.violations.length, 1);
  assert.equal(result.violations[0]!.package, "@getpaseo/client");
  assert.equal(result.violations[0]!.specifier, "@getpaseo/client");
  assert.match(result.violations[0]!.reason, /declar/i);
  assert.deepEqual(checkImportBoundary(fixture(t, files, { "@getpaseo/client": "0.20.3" })).violations, []);
});

test("④ a runtime node builtin reachable from the client entry is rejected; type-only passes", (t) => {
  const result = checkImportBoundary(fixture(t, {
    "index.server.ts": "export const x = 1;\n",
    "index.client.tsx": 'import fs from "node:fs";\nexport const read = fs.readFileSync;\n',
  }));
  assert.equal(result.violations.length, 1);
  assert.equal(result.violations[0]!.specifier, "node:fs");
  assert.equal(result.violations[0]!.side, "client");
  assert.match(result.violations[0]!.reason, /client/i);
  // A shared module transitively reachable from the client is covered too,
  // including bare builtin specifiers without the node: prefix.
  const transitive = checkImportBoundary(fixture(t, {
    "index.server.ts": "export const x = 1;\n",
    "index.client.tsx": 'import { helper } from "./shared";\nexport const x = helper;\n',
    "shared.ts": 'import os from "os";\nexport const helper = os.platform();\n',
  }));
  assert.equal(transitive.violations.length, 1);
  assert.equal(transitive.violations[0]!.specifier, "os");
  assert.ok(transitive.violations[0]!.file.endsWith("shared.ts"));
  const typeOnly = checkImportBoundary(fixture(t, {
    "index.server.ts": "export const x = 1;\n",
    "index.client.tsx": 'import type { Stats } from "node:fs";\nexport type S = Stats;\n',
  }));
  assert.deepEqual(typeOnly.violations, []);
});

test("CLI exits 0 on the real plugin and 1 with stderr on a violating fixture", (t) => {
  const script = path.join(PLUGIN_ROOT, "scripts", "check-import-boundary.mjs");
  const ok = spawnSync(process.execPath, [script], { cwd: PLUGIN_ROOT, encoding: "utf8", windowsHide: true });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /source files reachable/i);

  const root = fixture(t, {
    "index.server.ts": "export const x = 1;\n",
    "index.client.tsx": 'import fs from "node:fs";\nexport const read = fs.readFileSync;\n',
  });
  fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
  fs.copyFileSync(script, path.join(root, "scripts", "check-import-boundary.mjs"));
  // Make the real typescript package resolvable from the disposable fixture.
  fs.mkdirSync(path.join(root, "node_modules"), { recursive: true });
  fs.symlinkSync(path.join(PLUGIN_ROOT, "node_modules", "typescript"), path.join(root, "node_modules", "typescript"), "junction");
  const bad = spawnSync(process.execPath, [path.join(root, "scripts", "check-import-boundary.mjs")], { cwd: root, encoding: "utf8", windowsHide: true });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /node:fs/);
  assert.match(bad.stderr, /violation/i);
});
