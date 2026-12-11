/**
 * fix-r6-20261211 COMMON-R6 §1 — AST import boundary gate for the Paseo plugin.
 *
 * Uses the TypeScript AST (never regex stripping) to collect every import /
 * re-export / dynamic import / require / import-type node, walks the local
 * dependency graph from both entries, and enforces the Paseo 0.20.3
 * compiler-build rules:
 *   - client-reachable files must not import Node builtins at runtime;
 *   - every external package must be declared in package.json, except the
 *     host-exempt list (@getpaseo/protocol is exempt only for type-only use;
 *     @getpaseo/client is NOT host-exempt).
 */
import fs from "node:fs";
import { isBuiltin } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const DEFAULT_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

const SERVER_ENTRIES = ["index.server.ts", "index.server.tsx"];
const CLIENT_ENTRIES = ["index.client.ts", "index.client.tsx"];

// Host external exemption list (COMMON-R6 §1.2, aligned with Paseo 0.20.3
// plugins/compiler-build.js:168-175,324-333).
const ALWAYS_EXEMPT = new Set([
  "@getpaseo/plugin", "zod", "react", "react-native", "@tanstack/react-query", "@types/node",
]);
const TYPE_ONLY_EXEMPT = new Set(["@getpaseo/protocol"]);

/** @param {string} specifier */
function packageName(specifier) {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/** @param {string} file */
function scriptKindFor(file) {
  if (file.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (file.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (file.endsWith(".js") || file.endsWith(".mjs") || file.endsWith(".cjs")) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

/** Resolve a relative specifier against the importing file.
 * @param {string} fromFile
 * @param {string} specifier
 * @returns {string | null}
 */
function resolveLocal(fromFile, specifier) {
  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [
    base, base + ".ts", base + ".tsx", base + ".js", base + ".mjs",
    path.join(base, "index.ts"), path.join(base, "index.tsx"),
  ];
  // TypeScript ESM often imports "./x.js" meaning "./x.ts".
  const stripped = base.replace(/\.(js|mjs)$/, "");
  if (stripped !== base) candidates.push(stripped + ".ts", stripped + ".tsx");
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch { /* keep trying */ }
  }
  return null;
}

/** Extract every import/re-export/dynamic-import/require/import-type node.
 * @param {import("typescript").SourceFile} sourceFile
 * @returns {Array<{ specifier: string, isTypeOnly: boolean }>}
 */
function collectImports(sourceFile) {
  /** @type {Array<{ specifier: string, isTypeOnly: boolean }>} */
  const imports = [];
  /** @param {import("typescript").Node} node */
  const visit = (node) => {
    if (ts.isImportDeclaration(node)) {
      if (ts.isStringLiteral(node.moduleSpecifier)) {
        const clause = node.importClause;
        let isTypeOnly = Boolean(clause?.isTypeOnly);
        if (!isTypeOnly && clause && !clause.name && clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
          isTypeOnly = clause.namedBindings.elements.length > 0 &&
            clause.namedBindings.elements.every((element) => element.isTypeOnly);
        }
        imports.push({ specifier: node.moduleSpecifier.text, isTypeOnly });
      }
    } else if (ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        imports.push({ specifier: node.moduleSpecifier.text, isTypeOnly: Boolean(node.isTypeOnly) });
      }
    } else if (ts.isCallExpression(node)) {
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === "require";
      const first = node.arguments[0];
      if ((isDynamicImport || isRequire) && node.arguments.length === 1 && first && ts.isStringLiteral(first)) {
        imports.push({ specifier: first.text, isTypeOnly: false });
      }
    } else if (ts.isImportTypeNode(node)) {
      const argument = node.argument;
      if (ts.isLiteralTypeNode(argument) && ts.isStringLiteral(argument.literal)) {
        imports.push({ specifier: argument.literal.text, isTypeOnly: true });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return imports;
}

/**
 * @param {string} root
 * @param {string[]} entryNames
 * @param {"server" | "client"} side
 * @param {Set<string>} declared
 * @param {Array<{ file: string, specifier: string, package: string, reason: string, side: string }>} violations
 */
function scanSide(root, entryNames, side, declared, violations) {
  /** @type {string[]} */
  const scanned = [];
  /** @type {string[]} */
  const queue = entryNames.map((name) => path.join(root, name)).filter((file) => fs.existsSync(file));
  const seen = new Set();
  while (queue.length) {
    const file = path.resolve(queue.shift());
    if (seen.has(file)) continue;
    seen.add(file);
    let source;
    try { source = fs.readFileSync(file, "utf8"); } catch { continue; }
    scanned.push(file);
    const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKindFor(file));
    for (const { specifier, isTypeOnly } of collectImports(sourceFile)) {
      if (specifier.startsWith(".") || specifier.startsWith("/")) {
        const resolved = resolveLocal(file, specifier);
        if (resolved) queue.push(resolved);
        continue;
      }
      if (specifier.startsWith("node:") || isBuiltin(specifier)) {
        if (side === "client" && !isTypeOnly) {
          violations.push({
            file, specifier, package: specifier, side,
            reason: "client-reachable file imports a Node builtin at runtime (only type-only imports are allowed)",
          });
        }
        continue;
      }
      const pkg = packageName(specifier);
      if (ALWAYS_EXEMPT.has(pkg)) continue;
      if (TYPE_ONLY_EXEMPT.has(pkg) && isTypeOnly) continue;
      if (!declared.has(pkg)) {
        violations.push({
          file, specifier, package: pkg, side,
          reason: "package is not declared in package.json (dependencies/devDependencies/peerDependencies/optionalDependencies)" +
            (pkg === "@getpaseo/client" ? "; @getpaseo/client is not host-exempt even for import type" : ""),
        });
      }
    }
  }
  return scanned;
}

/**
 * @param {string} [root]
 * @returns {{ declared: string[], entries: string[], scannedServer: string[], scannedClient: string[], violations: Array<{ file: string, specifier: string, package: string, reason: string, side: string }> }}
 */
export function checkImportBoundary(root = DEFAULT_ROOT) {
  root = path.resolve(root);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const declared = new Set();
  for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
    for (const name of Object.keys(pkg[field] ?? {})) declared.add(name);
  }
  const entries = [...SERVER_ENTRIES, ...CLIENT_ENTRIES]
    .map((name) => path.join(root, name))
    .filter((file) => fs.existsSync(file));
  /** @type {Array<{ file: string, specifier: string, package: string, reason: string, side: string }>} */
  const violations = [];
  const scannedServer = scanSide(root, SERVER_ENTRIES, "server", declared, violations);
  const scannedClient = scanSide(root, CLIENT_ENTRIES, "client", declared, violations);
  return { declared: [...declared].sort(), entries, scannedServer, scannedClient, violations };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const result = checkImportBoundary();
  if (result.violations.length) {
    for (const violation of result.violations) {
      process.stderr.write(`Import boundary violation [${violation.side}] ${violation.file}: ` +
        `"${violation.specifier}" (package "${violation.package}") — ${violation.reason}\n`);
    }
    process.stderr.write(`Import boundary check failed: ${result.violations.length} violation(s).\n`);
    process.exitCode = 1;
  } else {
    const total = new Set([...result.scannedServer, ...result.scannedClient]).size;
    console.log(`Import boundary check passed: ${total} source files reachable from entries ` +
      `(${result.scannedServer.length} server, ${result.scannedClient.length} client); all package imports declared.`);
  }
}
