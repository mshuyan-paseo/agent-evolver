#!/usr/bin/env node
/**
 * R142: the root CLI (npm package ships dist/) and the Paseo plugin (installed
 * independently via managed-install) both consume the single authoritative URL
 * credential & sensitive query policy authored at src/utils/url-credential-policy.ts.
 * This script mirrors it byte-for-byte to paseo-plugin/shared/url-credential-policy.ts
 * with a single generated header line and verifies the body SHA-256. Never edit the
 * generated plugin mirror by hand.
 *
 *   node scripts/sync-url-credential-policy.mjs          regenerate (idempotent) and verify
 *   node scripts/sync-url-credential-policy.mjs --check  verify only; exit 1 on drift/missing
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, 'src', 'utils', 'url-credential-policy.ts');
const target = join(root, 'paseo-plugin', 'shared', 'url-credential-policy.ts');
const header = '// AUTO-GENERATED from src/utils/url-credential-policy.ts by scripts/sync-url-credential-policy.mjs; do not edit.\n';
const checkOnly = process.argv.includes('--check');
const unexpected = process.argv.slice(2).filter((arg) => arg !== '--check');
if (unexpected.length > 0) {
  console.error('[sync-url-credential-policy] FAIL unknown argument: ' + unexpected.join(' '));
  process.exit(1);
}
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

if (!existsSync(source)) {
  console.error('[sync-url-credential-policy] FAIL missing authoritative root module: ' + source);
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
  console.error('[sync-url-credential-policy] FAIL generated plugin mirror is missing: ' + target);
  process.exit(1);
}
const actual = readFileSync(target);
if (
  !actual.equals(generated) ||
  !actual.subarray(Buffer.byteLength(header, 'utf8')).equals(expected) ||
  sha256(actual.subarray(Buffer.byteLength(header, 'utf8'))) !== sha256(expected)
) {
  console.error('[sync-url-credential-policy] FAIL generated plugin mirror differs from src/utils/url-credential-policy.ts');
  process.exit(1);
}
console.log('[sync-url-credential-policy] OK source_sha256=' + sha256(expected) + ' -> paseo-plugin/shared/url-credential-policy.ts (+generated header)');
