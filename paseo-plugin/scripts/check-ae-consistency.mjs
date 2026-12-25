#!/usr/bin/env node
/**
 * check-ae-consistency.mjs — agent-evolver dual-package consistency & ledger-drift gate (R118 W2 + S8).
 *
 * Zero third-party dependencies; Node stable builtins only; LF line endings; standalone executable:
 *   node scripts/check-ae-consistency.mjs [<pluginDir>] [--mode all|docs|requirements] [--json]
 *
 * Keeps the 5 fleet-synced gate scripts under paseo-plugin/scripts/ byte-identical to the R90
 * approved fleet templates (sync-gates --check 10/10 PASS) while preserving 100% of agent-evolver's
 * dual-package release metadata checks (W2) and REQUIREMENTS.md active-entry drift checks (S8).
 *
 * Checks:
 *   W2 (--mode all|docs): for dual-package agent-evolver, root package.json, paseo-plugin/package.json,
 *      shared/version.ts pluginVersion, paseo-plugin.json description prefix (`vX.Y.Z ·`), both
 *      package-lock.json files (top-level and packages[""]), and README.md / OVERVIEW.md Paseo floor
 *      must all agree with paseo-plugin.json requirements.paseo.
 *   S8 (--mode all|requirements): scans active REQ-XX entries in REQUIREMENTS.md (excluding the
 *      `自动化验证` binding block) and emits drift warnings if an active entry still states
 *      `未发版` / `仅改工作树`, cites a superseded semver (`(?<!\d\.)\d+\.\d+\.\d+(?!\.\d)` so IPv4
 *      literals like `8.8.8.8` never false-positive), or cites a 64-hex SHA-256 that differs from
 *      the current shared/private-text-redaction.ts master digest.
 *
 * Exit: 0 pass (warnings allowed in requirements mode; zero errors); 1 any error.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function fail(msg) {
  console.error(`[check-ae-consistency] FAIL ${msg}`);
  process.exit(1);
}

function parseArgs(argv) {
  let pluginDir = null;
  let mode = 'all';
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') json = true;
    else if (arg === '--mode') {
      const next = argv[i + 1];
      if (!next || !['all', 'docs', 'requirements'].includes(next)) {
        fail(`invalid --mode: ${String(next)} (expected all|docs|requirements)`);
      }
      mode = next;
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/check-ae-consistency.mjs [<pluginDir>] [--mode all|docs|requirements] [--json]');
      process.exit(0);
    } else if (!arg.startsWith('-') && pluginDir === null) {
      pluginDir = arg;
    } else {
      fail(`unknown argument: ${arg}`);
    }
  }
  const defaultDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  return { pluginDir: resolve(pluginDir ?? defaultDir), mode, json };
}

function readJson(p) {
  return JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
}

function checkDocsConsistency(pluginDir, repoRoot, manifest, pkg, errors) {
  const rootPkgPath = join(repoRoot, 'package.json');
  if (!existsSync(rootPkgPath)) errors.push('version drift: root package.json missing');
  else {
    try {
      const rootPkg = readJson(rootPkgPath);
      if (rootPkg.version !== pkg.version) {
        errors.push(`version drift: paseo-plugin/package.json version ${pkg.version} != root package.json version ${rootPkg.version}`);
      }
    } catch (error) {
      errors.push(`version drift: root package.json unreadable: ${error.message}`);
    }
  }

  const versionTsPath = join(pluginDir, 'shared', 'version.ts');
  if (!existsSync(versionTsPath)) errors.push('version drift: shared/version.ts missing');
  else {
    const match = /export\s+const\s+pluginVersion\s*=\s*["']([^"']+)["']/.exec(readFileSync(versionTsPath, 'utf8'));
    if (!match) errors.push('version drift: shared/version.ts pluginVersion export missing');
    else if (match[1] !== pkg.version) {
      errors.push(`version drift: shared/version.ts pluginVersion ${match[1]} != paseo-plugin/package.json version ${pkg.version}`);
    }
  }

  const description = typeof manifest.description === 'string' ? manifest.description : '';
  const manifestVersion = /^v(\d+\.\d+\.\d+)\s*·/.exec(description);
  if (!manifestVersion) errors.push('version drift: paseo-plugin.json description prefix missing (expected vX.Y.Z ·)');
  else if (manifestVersion[1] !== pkg.version) {
    errors.push(`version drift: paseo-plugin.json description prefix v${manifestVersion[1]} != paseo-plugin/package.json version ${pkg.version}`);
  }

  const checkLock = (label, lockPath) => {
    if (!existsSync(lockPath)) {
      errors.push(`version drift: ${label} missing`);
      return;
    }
    try {
      const lock = readJson(lockPath);
      if (lock.version !== pkg.version) {
        errors.push(`version drift: ${label} version ${String(lock.version)} != paseo-plugin/package.json version ${pkg.version}`);
      }
      const rootLockVersion = lock.packages?.['']?.version;
      if (rootLockVersion !== pkg.version) {
        errors.push(`version drift: ${label} packages[""].version ${String(rootLockVersion)} != paseo-plugin/package.json version ${pkg.version}`);
      }
    } catch (error) {
      errors.push(`version drift: ${label} unreadable: ${error.message}`);
    }
  };
  checkLock('root package-lock.json', join(repoRoot, 'package-lock.json'));
  checkLock('paseo-plugin/package-lock.json', join(pluginDir, 'package-lock.json'));

  const paseoFloor = manifest.requirements?.paseo;
  if (typeof paseoFloor !== 'string' || !/^>=\d+\.\d+\.\d+$/.test(paseoFloor)) {
    errors.push(`Paseo floor drift: paseo-plugin.json requirements.paseo missing or invalid (${String(paseoFloor)})`);
    return;
  }
  const floorVersion = paseoFloor.slice(2);
  const readmePath = join(repoRoot, 'README.md');
  if (!existsSync(readmePath)) errors.push('Paseo floor drift: README.md missing');
  else {
    const match = /要求\s*Paseo\s*`?v?(\d+\.\d+\.\d+)`?/.exec(readFileSync(readmePath, 'utf8'));
    if (!match) errors.push('Paseo floor drift: README.md does not declare the required Paseo version');
    else if (match[1] !== floorVersion) {
      errors.push(`README.md Paseo floor ${match[1]} != paseo-plugin.json requirements.paseo ${paseoFloor}`);
    }
  }
  const overviewPath = join(pluginDir, 'OVERVIEW.md');
  if (existsSync(overviewPath)) {
    const match = /运行底线\s*`?(>=\d+\.\d+\.\d+)`?/.exec(readFileSync(overviewPath, 'utf8'));
    if (match && match[1] !== paseoFloor) {
      errors.push(`OVERVIEW.md Paseo floor ${match[1]} != paseo-plugin.json requirements.paseo ${paseoFloor}`);
    }
  }
}

function checkRequirementsDrift(pluginDir, repoRoot, manifest, pkg, errors, driftWarnings) {
  const reqFile = join(pluginDir, 'REQUIREMENTS.md');
  if (!existsSync(reqFile)) {
    errors.push(`REQUIREMENTS.md 不存在: ${reqFile}`);
    return { active: 0, retired: 0 };
  }
  const text = readFileSync(reqFile, 'utf8');
  let rootPkg = null;
  const rootPkgPath = join(repoRoot, 'package.json');
  if (manifest.id === 'agent-evolver' && existsSync(rootPkgPath)) {
    try { rootPkg = readJson(rootPkgPath); } catch { rootPkg = null; }
  }
  const currentVersion = String((manifest.id === 'agent-evolver' ? rootPkg?.version : pkg?.version) ?? pkg?.version ?? '');
  let currentMasterSha = '';
  const masterPath = join(pluginDir, 'shared', 'private-text-redaction.ts');
  if (existsSync(masterPath)) {
    currentMasterSha = createHash('sha256').update(readFileSync(masterPath)).digest('hex');
  }

  const reqBlocks = [...text.matchAll(/^### (REQ-\d{2,})：(.+)$/gm)];
  if (reqBlocks.length === 0) errors.push('无 REQ-XX 条目');
  const sections = text.split(/^### REQ-\d{2,}：/m).slice(1);
  const heads = reqBlocks.map((m) => `${m[1]}：${m[2]}`);
  let active = 0;
  let retired = 0;

  sections.forEach((body, idx) => {
    const head = heads[idx];
    const status = (body.match(/^- 状态：`([^`]+)`/m) || [])[1];
    if (status === 'retired') {
      retired += 1;
      return;
    }
    if (status !== 'active') return;
    active += 1;

    const driftBody = body.split('\n- 自动化验证：')[0];
    if (/未发版|仅改\s*(?:dev\s*)?工作树/.test(driftBody)) {
      driftWarnings.push(`未发版陈述漂移告警：${head} 仍为 active，却含未发版/仅改工作树的历史陈述；已完成的历史派单请标记 retired`);
    }
    const seenVersions = new Set();
    // Exclude 4-octet IPv4 literals (e.g. `8.8.8.8`) via negative lookbehind/lookahead.
    for (const match of driftBody.matchAll(/(?:保持|当前(?:版本|基线)|版本(?:号)?保持)[^0-9\n]{0,24}(?<!\d\.)(\d+\.\d+\.\d+)(?!\.\d)/g)) {
      const staleVersion = match[1];
      if (!currentVersion || staleVersion === currentVersion || seenVersions.has(staleVersion)) continue;
      seenVersions.add(staleVersion);
      driftWarnings.push(`版本漂移告警：${head} active 条目仍写版本 ${staleVersion}，当前发布元数据版本为 ${currentVersion}`);
    }
    const seenHashes = new Set();
    for (const match of driftBody.matchAll(/SHA-256\s*`?([a-f0-9]{64})`?/g)) {
      const digest = match[1];
      if (!currentMasterSha || digest === currentMasterSha || seenHashes.has(digest)) continue;
      seenHashes.add(digest);
      driftWarnings.push(`母版漂移告警：${head} active 条目引用摘要 ${digest.slice(0, 8)}…，当前 shared/private-text-redaction.ts 为 ${currentMasterSha.slice(0, 8)}…`);
    }
  });

  if (active === 0) errors.push('无 active 条目');
  return { active, retired };
}

const opts = parseArgs(process.argv.slice(2));
const errors = [];
const driftWarnings = [];
const manifestPath = join(opts.pluginDir, 'paseo-plugin.json');
const pkgPath = join(opts.pluginDir, 'package.json');
if (!existsSync(manifestPath)) errors.push(`paseo-plugin.json 不存在: ${manifestPath}`);
if (!existsSync(pkgPath)) errors.push(`package.json 不存在: ${pkgPath}`);

const manifest = existsSync(manifestPath) ? readJson(manifestPath) : {};
const pkg = existsSync(pkgPath) ? readJson(pkgPath) : {};
const dual = manifest.id === 'agent-evolver';
const repoRoot = dual ? dirname(opts.pluginDir) : opts.pluginDir;
const id = manifest.id ?? pkg.name ?? opts.pluginDir;
const version = String(pkg.version ?? '');

if (errors.length === 0 && (opts.mode === 'all' || opts.mode === 'docs')) {
  if (dual) checkDocsConsistency(opts.pluginDir, repoRoot, manifest, pkg, errors);
}

let active = 0;
let retired = 0;
if (errors.length === 0 && (opts.mode === 'all' || opts.mode === 'requirements')) {
  ({ active, retired } = checkRequirementsDrift(opts.pluginDir, repoRoot, manifest, pkg, errors, driftWarnings));
}

const warnings = [...driftWarnings];
if (errors.length > 0) {
  const payload = { status: 'FAIL', mode: opts.mode, pluginDir: opts.pluginDir, id, version, errors, warnings, driftWarnings };
  if (opts.json) console.log(JSON.stringify(payload, null, 2));
  else for (const err of errors) console.error(`[check-ae-consistency] FAIL ${err}`);
  process.exit(1);
}

for (const w of warnings) {
  if (!opts.json) console.warn(`[check-ae-consistency] WARN ${w}`);
}
const summary = `[check-ae-consistency] PASS ${id} (mode=${opts.mode} version=${version} active=${active} retired=${retired} errors=0 warnings=${warnings.length})`;
if (opts.json) {
  console.log(JSON.stringify({
    status: 'PASS',
    mode: opts.mode,
    pluginDir: opts.pluginDir,
    id,
    version,
    active,
    retired,
    errors,
    warnings,
    driftWarnings,
    summary,
  }, null, 2));
} else {
  console.log(summary);
}
process.exit(0);
