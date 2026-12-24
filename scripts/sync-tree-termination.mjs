#!/usr/bin/env node
/**
 * Dispatch 229-2: the root CLI (npm package ships dist/) and the Paseo plugin are
 * published separately. The single hand-written termination engine lives at
 * paseo-plugin/shared/tree-termination.ts; this script generates the root copy
 * src/generated/tree-termination.ts (one @ts-nocheck header + exact frozen bytes)
 * and verifies the body SHA-256. Never edit the generated file by hand.
 *
 *   node scripts/sync-tree-termination.mjs          regenerate (idempotent) and verify
 *   node scripts/sync-tree-termination.mjs --check  verify only; exit 1 on drift/missing
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, 'paseo-plugin', 'shared', 'tree-termination.ts');
const target = join(root, 'src', 'generated', 'tree-termination.ts');
const header = '// @ts-nocheck -- AUTO-GENERATED from paseo-plugin/shared/tree-termination.ts by scripts/sync-tree-termination.mjs; do not edit.\n';
const checkOnly = process.argv.includes('--check');
const unexpected = process.argv.slice(2).filter((arg) => arg !== '--check');
if (unexpected.length > 0) {
  console.error('[sync-tree-termination] FAIL unknown argument: ' + unexpected.join(' '));
  process.exit(1);
}
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

if (!existsSync(source)) {
  console.error('[sync-tree-termination] FAIL missing authoritative plugin copy: ' + source);
  process.exit(1);
}
const expected = readFileSync(source);
const generated = Buffer.concat([Buffer.from(header, 'utf8'), expected]);
if (!checkOnly) {
  mkdirSync(dirname(target), { recursive: true });
  const current = existsSync(target) ? readFileSync(target) : null;
  if (!current || !current.equals(generated)) writeFileSync(target, generated);
}
if (!existsSync(target)) {
  console.error('[sync-tree-termination] FAIL generated root copy is missing: ' + target);
  process.exit(1);
}
const actual = readFileSync(target);
if (!actual.equals(generated) || !actual.subarray(Buffer.byteLength(header, 'utf8')).equals(expected) ||
    sha256(actual.subarray(Buffer.byteLength(header, 'utf8'))) !== sha256(expected)) {
  console.error('[sync-tree-termination] FAIL generated root copy differs from paseo-plugin/shared/tree-termination.ts');
  process.exit(1);
}
console.log('[sync-tree-termination] OK template_sha256=' + sha256(expected) + ' -> src/generated/tree-termination.ts (+generated header)');
