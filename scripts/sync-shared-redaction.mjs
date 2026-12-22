#!/usr/bin/env node
/**
 * Dispatch 144: the root CLI and the Paseo plugin are published as separate packages.
 * The plugin already receives the frozen master template at
 * paseo-plugin/shared/private-text-redaction.ts (maintained by paseo-plugins-repos/scripts/sync-gates.mjs).
 * The root npm package only ships dist/, so it needs a compiled copy. This script generates
 * src/generated/private-text-redaction.ts from the plugin copy (one generated @ts-nocheck header
 * line + the exact frozen bytes) and verifies the body SHA-256 after writing. Never edit the
 * generated file by hand.
 *
 *   node scripts/sync-shared-redaction.mjs          regenerate (idempotent) and verify
 *   node scripts/sync-shared-redaction.mjs --check  verify only; exit 1 on drift/missing
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, 'paseo-plugin', 'shared', 'private-text-redaction.ts');
const target = join(root, 'src', 'generated', 'private-text-redaction.ts');
// The frozen master is authored against the plugin's tsconfig; the root CLI enables
// noUncheckedIndexedAccess. Keep the frozen bytes untouched and disable only type checking for
// this generated translation unit with a single generated header line.
const header = '// @ts-nocheck -- AUTO-GENERATED from paseo-plugin/shared/private-text-redaction.ts by scripts/sync-shared-redaction.mjs; do not edit.\n';
const checkOnly = process.argv.includes('--check');
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

if (!existsSync(source)) {
  console.error('[sync-shared-redaction] FAIL missing authoritative plugin copy: ' + source);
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
  console.error('[sync-shared-redaction] FAIL generated root copy is missing: ' + target);
  process.exit(1);
}
const actual = readFileSync(target);
if (!actual.equals(generated) || !actual.subarray(Buffer.byteLength(header, 'utf8')).equals(expected) ||
    sha256(actual.subarray(Buffer.byteLength(header, 'utf8'))) !== sha256(expected)) {
  console.error('[sync-shared-redaction] FAIL generated root copy differs from paseo-plugin/shared/private-text-redaction.ts');
  process.exit(1);
}
console.log('[sync-shared-redaction] OK template_sha256=' + sha256(expected) + ' -> src/generated/private-text-redaction.ts (+generated header)');
