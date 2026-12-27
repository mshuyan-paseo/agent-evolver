import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmdirSync, rmSync,
  symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const DEV = 'refs/heads/dev';
const MAIN = 'refs/heads/main';
const PACKAGE = 'package.json';
const LOCK = 'package-lock.json';
const PLUGIN_PACKAGE = 'paseo-plugin/package.json';
const PLUGIN_LOCK = 'paseo-plugin/package-lock.json';
const PLUGIN_MANIFEST = 'paseo-plugin/paseo-plugin.json';
const PLUGIN_VERSION_TS = 'paseo-plugin/shared/version.ts';

const stableVersion = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const oldPrefix = /^(?:v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?\s*·\s*)+/i;
const pluginVersionDecl = /^([ \t]*export[ \t]+const[ \t]+pluginVersion[ \t]*=[ \t]*)(["'])([^"'\r\n]+)\2([ \t]*;?[ \t]*)(?=\r?$)/gm;
const bumps = ['major', 'minor', 'patch'];
let cwd = process.cwd();
let activeTarget = null;

function git(args, { input, env = process.env, trim = true } = {}) {
  const result = spawnSync('git', args, { cwd, env, input, encoding: 'utf8', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error('git ' + args[0] + ' failed: ' + (result.stderr || result.stdout || result.signal).trim());
  }
  return trim ? result.stdout.trimEnd() : result.stdout;
}

function readBlob(commit, name) {
  return git(['cat-file', '-p', commit + ':' + name], { trim: false });
}

function hasPath(commit, name) {
  return git(['ls-tree', '--name-only', commit, '--', name]) === name;
}

function requireObject(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(label + ' must be a JSON object');
  }
  return value;
}

function readJson(commit, name) {
  let value;
  try {
    value = JSON.parse(readBlob(commit, name).replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error('Cannot read ' + name + ': ' + error.message);
  }
  return requireObject(value, name);
}

function readJsonFile(filePath, label) {
  let value;
  try {
    value = JSON.parse(readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error('Cannot read ' + label + ': ' + error.message);
  }
  return requireObject(value, label);
}

function formatJson(doc) {
  return JSON.stringify(doc, null, 2) + '\n';
}

function readVersionTs(commit) {
  if (!hasPath(commit, PLUGIN_VERSION_TS)) {
    throw new Error('Missing ' + PLUGIN_VERSION_TS);
  }
  const raw = readBlob(commit, PLUGIN_VERSION_TS);
  const matches = [...raw.matchAll(pluginVersionDecl)];
  if (matches.length !== 1) {
    throw new Error(PLUGIN_VERSION_TS + ' must contain exactly one export const pluginVersion declaration');
  }
  const match = matches[0];
  const current = match[3];
  return {
    raw,
    version: current,
    render(nextVersion) {
      return raw.slice(0, match.index) + match[1] + match[2] + nextVersion + match[2] + match[4] +
        raw.slice(match.index + match[0].length);
    },
  };
}

function tagFields(ref) {
  return git(['for-each-ref', '--format=%(objecttype) %(objectname) %(*objectname)', ref]).split(' ');
}

function versionParts(value, label = 'version') {
  if (typeof value !== 'string' || !stableVersion.test(value)) {
    throw new Error('Expected a stable ' + label + ' X.Y.Z, got ' + JSON.stringify(value));
  }
  return value.split('.').map(BigInt);
}

function targetVersion(current, input) {
  const parts = versionParts(current ?? '0.0.0');
  const bump = bumps.indexOf(input);
  if (bump !== -1) {
    parts[bump] += 1n;
    return parts.map((value, index) => index > bump ? '0' : value.toString()).join('.');
  }
  const next = input.replace(/^v/, '');
  const firstDifferent = versionParts(next).map((n, index) => n - parts[index]).find((n) => n !== 0n);
  if (firstDifferent < 0n) throw new Error('Target version is older than current version');
  return next;
}

function prefixDescription(doc, version, label) {
  if (typeof doc.description !== 'string') throw new Error(label + '.description must be a string');
  const original = doc.description.trim().replace(oldPrefix, '').trim();
  if (!original) throw new Error(label + '.description must contain a description after the version');
  doc.description = 'v' + version + ' · ' + original;
}

function updateLockfile(base, lockPath, version, edits) {
  if (!hasPath(base, lockPath)) return;
  const lock = readJson(base, lockPath);
  lock.version = version;
  if (Object.hasOwn(lock, 'packages')) {
    const packages = requireObject(lock.packages, lockPath + '.packages');
    requireObject(packages[''], lockPath + '.packages[""]').version = version;
  }
  edits.push({ file: lockPath, kind: 'json', value: lock });
}

function resolveBaselineVersion(pkg, pluginPkg, versionTs) {
  const rootVer = pkg.version;
  const pluginVer = pluginPkg.version;
  const tsVer = versionTs.version;
  versionParts(tsVer, PLUGIN_VERSION_TS + ' pluginVersion');
  if (rootVer !== undefined) {
    versionParts(rootVer, PACKAGE + '.version');
    if (pluginVer !== rootVer || tsVer !== rootVer) {
      throw new Error('Version mismatch across package.json (' + rootVer + '), ' + PLUGIN_PACKAGE +
        ' (' + JSON.stringify(pluginVer) + '), and ' + PLUGIN_VERSION_TS + ' (' + tsVer + ')');
    }
    return rootVer;
  }
  if (pluginVer !== undefined) {
    versionParts(pluginVer, PLUGIN_PACKAGE + '.version');
    throw new Error('Version mismatch: ' + PLUGIN_PACKAGE + ' has version ' + pluginVer + ' while ' + PACKAGE + ' has none');
  }
  if (tsVer !== '0.0.0') {
    throw new Error('Version mismatch: ' + PLUGIN_VERSION_TS + ' has version ' + tsVer + ' while ' + PACKAGE + ' and ' + PLUGIN_PACKAGE + ' have none');
  }
  return undefined;
}

function prepareMetadata(base, input) {
  const pkg = readJson(base, PACKAGE);
  const pluginPkg = readJson(base, PLUGIN_PACKAGE);
  const versionTs = readVersionTs(base);
  const current = resolveBaselineVersion(pkg, pluginPkg, versionTs);
  const version = targetVersion(current, input);

  const manifest = readJson(base, PLUGIN_MANIFEST);
  prefixDescription(manifest, version, PLUGIN_MANIFEST);
  if (Object.hasOwn(manifest, 'translations')) {
    for (const [locale, doc] of Object.entries(requireObject(manifest.translations, 'translations'))) {
      const label = 'translations.' + locale;
      requireObject(doc, label);
      if (Object.hasOwn(doc, 'description')) prefixDescription(doc, version, label);
    }
  }

  pkg.version = version;
  pluginPkg.version = version;
  const edits = [
    { file: PACKAGE, kind: 'json', value: pkg },
    { file: PLUGIN_PACKAGE, kind: 'json', value: pluginPkg },
    { file: PLUGIN_MANIFEST, kind: 'json', value: manifest },
    { file: PLUGIN_VERSION_TS, kind: 'text', value: versionTs.render(version) },
  ];
  updateLockfile(base, LOCK, version, edits);
  updateLockfile(base, PLUGIN_LOCK, version, edits);
  return { version, current, edits };
}

function createTree(base, edits) {
  // Build and validate the release tree without staging anything in the caller's index.
  const temp = mkdtempSync(join(tmpdir(), 'evolver-release-index-'));
  const index = join(temp, 'index');
  const env = { ...process.env, GIT_INDEX_FILE: index };
  try {
    git(['read-tree', base], { env });
    for (const edit of edits) {
      const mode = git(['ls-tree', base, '--', edit.file]).split(' ')[0];
      if (mode !== '100644' && mode !== '100755') throw new Error('Expected a tracked regular file: ' + edit.file);
      const content = edit.kind === 'json' ? formatJson(edit.value) : edit.value;
      const blob = git(['hash-object', '-w', '--stdin', '--path=' + edit.file], { input: content });
      git(['update-index', '--cacheinfo', mode + ',' + blob + ',' + edit.file], { env });
    }
    return git(['write-tree'], { env });
  } finally {
    if (existsSync(index)) unlinkSync(index);
    rmdirSync(temp);
  }
}

/* ------------------------------------------------------------------ */
/* R141 / AE-242A4-02: check the real target tree, not the old base    */
/* ------------------------------------------------------------------ */

function linkDirIfPresent(sourceDir, linkPath) {
  try {
    const st = lstatSync(sourceDir);
    if (st.isDirectory() && !st.isSymbolicLink() && !existsSync(linkPath)) {
      mkdirSync(dirname(linkPath), { recursive: true });
      symlinkSync(sourceDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
      return linkPath;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return null;
}

function removeLinkOnly(linkPath) {
  try {
    const st = lstatSync(linkPath);
    if (st.isSymbolicLink()) {
      if (process.platform === 'win32') rmdirSync(linkPath);
      else unlinkSync(linkPath);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

/**
 * Materialize the COMPLETE pending dual-package release tree (base tracked files + all prepared
 * release edits: root & plugin package.json/package-lock.json, paseo-plugin.json,
 * shared/version.ts, CHANGELOG.md) in an independent temporary directory under `.git/` BEFORE
 * any mandatory gate runs. `.git`, root `node_modules`, and `paseo-plugin/node_modules` are
 * linked (never copied or modified) and unlinked safely without recursing during cleanup.
 */
function createTargetWorkspace(base, edits) {
  const gitDir = resolve(cwd, git(['rev-parse', '--git-dir']));
  const parent = mkdtempSync(join(gitDir, 'evolver-release-target-'));
  const dir = join(parent, 'tree');
  const links = [];
  try {
    mkdirSync(dir, { recursive: true });
    const indexDir = join(parent, 'index');
    mkdirSync(indexDir, { recursive: true });
    const tempIndex = join(indexDir, 'index');
    const env = { ...process.env, GIT_INDEX_FILE: tempIndex };
    git(['read-tree', base], { env });
    const prefix = dir.replace(/\\/g, '/').replace(/\/?$/, '/');
    git(['checkout-index', '--all', '--force', '--prefix=' + prefix], { env });
    for (const edit of edits) {
      const dest = join(dir, ...edit.file.split('/'));
      mkdirSync(dirname(dest), { recursive: true });
      const content = edit.kind === 'json' ? formatJson(edit.value) : edit.value;
      writeFileSync(dest, content, 'utf8');
    }
    for (const [src, dst] of [
      [resolve(cwd, '.git'), join(dir, '.git')],
      [resolve(cwd, 'node_modules'), join(dir, 'node_modules')],
      [resolve(cwd, 'paseo-plugin', 'node_modules'), join(dir, 'paseo-plugin', 'node_modules')],
    ]) {
      const created = linkDirIfPresent(src, dst);
      if (created) links.push(created);
    }
    return { parent, dir, links };
  } catch (error) {
    try {
      cleanupTargetWorkspace({ parent, dir, links });
    } catch {
      // preserve the original materialization error
    }
    throw error;
  }
}

function cleanupTargetWorkspace(target) {
  if (!target || !existsSync(target.parent)) return;
  for (const linkPath of target.links ?? [
    join(target.dir, '.git'),
    join(target.dir, 'node_modules'),
    join(target.dir, 'paseo-plugin', 'node_modules'),
  ]) {
    removeLinkOnly(linkPath);
  }
  rmSync(target.parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

function cleanupActiveTarget() {
  if (!activeTarget) return;
  const target = activeTarget;
  activeTarget = null;
  try {
    cleanupTargetWorkspace(target);
  } catch {
    // exit-time best effort; normal paths report cleanup failures synchronously in release()
  }
}

let cleanupHooksInstalled = false;
function installCleanupHooks() {
  if (cleanupHooksInstalled) return;
  cleanupHooksInstalled = true;
  process.once('exit', cleanupActiveTarget);
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
    process.once(signal, () => {
      cleanupActiveTarget();
      process.exit(code);
    });
  }
}

function snapshotTargetTree(dir) {
  const out = new Map();
  const skipRel = new Set(['.git', 'node_modules', 'paseo-plugin/node_modules']);
  const walk = (absBase, relBase) => {
    for (const entry of readdirSync(absBase, { withFileTypes: true })) {
      const rel = relBase === '' ? entry.name : relBase + '/' + entry.name;
      if (skipRel.has(rel)) continue;
      const abs = join(absBase, entry.name);
      const st = lstatSync(abs);
      if (st.isSymbolicLink()) {
        out.set(rel, { type: 'symlink', target: readlinkSync(abs) });
      } else if (st.isDirectory()) {
        walk(abs, rel);
      } else if (st.isFile()) {
        out.set(rel, { type: 'file', size: st.size, sha256: createHash('sha256').update(readFileSync(abs)).digest('hex') });
      } else {
        out.set(rel, { type: 'other' });
      }
    }
  };
  walk(dir, '');
  return out;
}

function verifyTargetTreeUnchanged(dir, snapshot) {
  const after = snapshotTargetTree(dir);
  const problems = [];
  for (const [rel, before] of snapshot) {
    const now = after.get(rel);
    if (!now) {
      problems.push(rel + ' (missing)');
    } else if (before.type !== now.type || before.sha256 !== now.sha256 || before.target !== now.target) {
      problems.push(rel + ' (modified)');
    }
  }
  if (problems.length > 0) {
    throw new Error(
      'Pre-release checks modified the materialized target tree: ' + problems.slice(0, 8).join(', ') +
      (problems.length > 8 ? ' (+' + (problems.length - 8) + ' more)' : ''),
    );
  }
}

function requireCleanDev() {
  if (git(['branch', '--show-current']) !== 'dev') throw new Error('Run from branch dev');
  for (const state of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-apply', 'rebase-merge', 'sequencer']) {
    if (existsSync(resolve(cwd, git(['rev-parse', '--git-path', state])))) {
      throw new Error('Finish the in-progress Git operation before releasing: ' + state);
    }
  }
  if (git(['status', '--porcelain=v1', '--untracked-files=normal'])) {
    throw new Error('A clean worktree and index are required');
  }
}

function runNpmScriptIn(dir, scriptName, label) {
  const npmExecPath = process.env.npm_execpath;
  let result;
  if (npmExecPath && /\.(?:c|m)?js$/i.test(npmExecPath)) {
    result = spawnSync(process.execPath, [npmExecPath, 'run', scriptName], {
      cwd: dir, encoding: 'utf8', windowsHide: true,
    });
  } else if (process.platform === 'win32') {
    result = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm.cmd', 'run', scriptName], {
      cwd: dir, encoding: 'utf8', windowsHide: true,
    });
  } else {
    result = spawnSync('npm', ['run', scriptName], {
      cwd: dir, encoding: 'utf8', windowsHide: true,
    });
  }
  if (result.error) throw new Error(label + ' could not run: ' + result.error.message);
  if (result.status !== 0) {
    throw new Error(label + ' failed (release aborted):\n' +
      ((result.stderr || result.stdout || '').trim() || 'exit ' + result.status));
  }
}

function runReleaseChecks(targetRoot) {
  const rootPkg = readJsonFile(join(targetRoot, PACKAGE), PACKAGE);
  const pluginDir = join(targetRoot, 'paseo-plugin');
  const pluginPkg = readJsonFile(join(pluginDir, PACKAGE), PLUGIN_PACKAGE);
  if (rootPkg.scripts && rootPkg.scripts.test) runNpmScriptIn(targetRoot, 'test', 'Root test');
  if (pluginPkg.scripts && pluginPkg.scripts.typecheck) runNpmScriptIn(pluginDir, 'typecheck', 'Plugin typecheck');
  if (pluginPkg.scripts && pluginPkg.scripts['build:check']) runNpmScriptIn(pluginDir, 'build:check', 'Plugin build:check');
  // G1-11 (dispatch 100-D): the real host-compile gate (--managed-install) is mandatory whenever
  // synced into paseo-plugin/scripts; a non-zero exit blocks the release. There is no bypass flag.
  const hostCompileGate = join(pluginDir, 'scripts', 'check-host-compile.mjs');
  if (existsSync(hostCompileGate)) {
    const result = spawnSync(process.execPath, [hostCompileGate, '--managed-install'], { cwd: pluginDir, encoding: 'utf8', windowsHide: true });
    if (result.error) throw new Error('Plugin check-host-compile.mjs --managed-install could not run: ' + result.error.message);
    if (result.status !== 0) {
      throw new Error('Plugin check-host-compile.mjs --managed-install failed (release aborted):\n' +
        ((result.stderr || result.stdout || '').trim() || 'exit ' + result.status));
    }
  }
  if (pluginPkg.scripts && pluginPkg.scripts.test) runNpmScriptIn(pluginDir, 'test', 'Plugin test');
  // Dispatch 53 / R20: the requirements gate synced into paseo-plugin/scripts blocks release when
  // present (non-zero aborts); all pre-release gates are mandatory.
  const reqGate = join(pluginDir, 'scripts', 'check-requirements.mjs');
  if (existsSync(reqGate)) {
    const result = spawnSync(process.execPath, [reqGate, pluginDir], { cwd: pluginDir, encoding: 'utf8', windowsHide: true });
    if (result.error) throw new Error('Plugin check-requirements could not run: ' + result.error.message);
    if (result.status !== 0) {
      throw new Error('Plugin check-requirements failed (release aborted):\n' +
        ((result.stderr || result.stdout || '').trim() || 'exit ' + result.status));
    }
  }
  // Dispatch 65-E (C1/C2): the docs/version-drift and error-log hygiene gates also block release.
  for (const gate of ['check-docs.mjs', 'check-log-sanitize.mjs']) {
    const gatePath = join(pluginDir, 'scripts', gate);
    if (!existsSync(gatePath)) continue;
    const result = spawnSync(process.execPath, [gatePath, pluginDir], { cwd: pluginDir, encoding: 'utf8', windowsHide: true });
    if (result.error) throw new Error('Plugin ' + gate + ' could not run: ' + result.error.message);
    if (result.status !== 0) {
      throw new Error('Plugin ' + gate + ' failed (release aborted):\n' +
        ((result.stderr || result.stdout || '').trim() || 'exit ' + result.status));
    }
  }
}

function publishLocalRefs(base, commit, tagRef, tagObject) {
  // Apply only the checked fast-forward. dev, main and the tag then move in ONE
  // atomic ref transaction, so main can never lag behind a published release.
  requireCleanDev();
  if (git(['rev-parse', 'HEAD']) !== base) throw new Error('dev moved while preparing the release');
  // main must be absent (created at the release commit) or fast-forwardable from
  // base. A diverged main aborts BEFORE any worktree or ref change.
  const oldMain = git(['for-each-ref', '--format=%(objectname)', MAIN]);
  if (oldMain) {
    try {
      git(['merge-base', '--is-ancestor', MAIN, base]);
    } catch {
      throw new Error('refs/heads/main has diverged from dev; release refused (main only fast-forwards, no ref was moved)');
    }
  }
  const mainUpdate = oldMain
    ? 'update ' + MAIN + ' ' + commit + ' ' + oldMain
    : 'create ' + MAIN + ' ' + commit;
  git(['read-tree', '-m', '-u', base, commit]);
  try {
    git(['update-ref', '--stdin'], {
      input: ['start', 'update ' + DEV + ' ' + commit + ' ' + base,
        mainUpdate,
        'create ' + tagRef + ' ' + tagObject, 'prepare', 'commit', ''].join('\n'),
    });
  } catch (error) {
    // Git's two-tree update refuses to overwrite intervening worktree changes.
    if (git(['branch', '--show-current']) !== 'dev' || git(['rev-parse', 'HEAD']) !== base) {
      throw new Error(error.message + '\nRepository changed concurrently; inspect its state before retrying.');
    }
    try {
      git(['read-tree', '-m', '-u', commit, base]);
    } catch (rollbackError) {
      throw new Error(error.message + '\nRollback failed: ' + rollbackError.message);
    }
    throw error;
  }
}

function release(input) {
  if (process.env.GIT_INDEX_FILE) throw new Error('Unset GIT_INDEX_FILE before releasing');
  cwd = git(['rev-parse', '--show-toplevel']);
  requireCleanDev();
  const base = git(['rev-parse', 'HEAD']);
  const { version, current, edits } = prepareMetadata(base, input);
  const tag = 'v' + version;
  const tagRef = 'refs/tags/' + tag;
  const [existingType, , existingCommit] = tagFields(tagRef);
  if (existingType) {
    const metadataMatches = edits.every((edit) => edit.kind === 'json'
      ? JSON.stringify(readJson(base, edit.file)) === JSON.stringify(edit.value)
      : readBlob(base, edit.file) === edit.value);
    if (current === version && metadataMatches && existingType === 'tag' && existingCommit === base) {
      console.log(tag + ' already released at ' + base + ' (no changes)');
      return;
    }
    throw new Error('Tag ' + tag + ' already exists without a matching release at HEAD');
  }
  if (version === current) throw new Error('This version is already in package.json without a matching release tag');

  // Dispatch 65-E (C1): promote root CHANGELOG.md Unreleased -> vX.Y.Z (or validate an existing entry).
  prepareHistoryEdit(base, version, edits);

  // R141 / AE-242A4-02: materialize the pending dual-package release tree and execute every
  // mandatory pre-release gate against the REAL bytes about to be released.
  installCleanupHooks();
  let target = null;
  try {
    target = createTargetWorkspace(base, edits);
    activeTarget = target;
    const targetSnapshot = snapshotTargetTree(target.dir);
    runReleaseChecks(target.dir);
    verifyTargetTreeUnchanged(target.dir, targetSnapshot);
  } finally {
    activeTarget = null;
    if (target) cleanupTargetWorkspace(target);
  }

  const tree = createTree(base, edits);
  const message = 'Release ' + tag;
  const commit = git(['commit-tree', tree, '-p', base, '-m', message]);
  git(['-c', 'core.whitespace=cr-at-eol', 'diff', '--check', base, commit]);
  const tagger = git(['var', 'GIT_COMMITTER_IDENT']);
  const tagObject = git(['mktag'], {
    input: ['object ' + commit, 'type commit', 'tag ' + tag, 'tagger ' + tagger, '', message, ''].join('\n'),
  });
  publishLocalRefs(base, commit, tagRef, tagObject);
  console.log(tag + ' created at ' + commit);
}

/**
 * Dispatch 65-E (C1): deterministically promote the root CHANGELOG.md "Unreleased" heading to the
 * released version (agent-evolver's single version-history source is the root CHANGELOG.md, checked
 * against the ROOT package.json version). The rewritten file joins the release tree edits;
 * publishLocalRefs' `read-tree -m -u` syncs the worktree so it stays clean after release.
 */
function prepareHistoryEdit(base, version, edits) {
  const historyFile = 'CHANGELOG.md';
  const text = readBlob(base, historyFile);
  if (text == null) throw new Error('Release refused: no root CHANGELOG.md version-history file');
  const esc = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp('^#{2,3}\\s+\\[?v' + esc + '\\]?\\b', 'm').test(text)) return; // target entry already present
  const unreleased = /^(#{2,3})[ \t]+Unreleased[ \t]*$/mi;
  if (!unreleased.test(text)) {
    throw new Error('Release refused: CHANGELOG.md has neither an Unreleased section nor a v' + version + ' entry; document the release first');
  }
  // Dispatch 143-M M04: "today" is the LOCAL calendar date (toISOString() is UTC and wrote
  // yesterday's date between 00:00 and 08:00 in UTC+8).
  const now = new Date();
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const rewritten = text.replace(unreleased, (_full, level) => level + ' v' + version + '（' + date + '）');
  edits.push({ file: historyFile, kind: 'text', value: rewritten });
}

const args = process.argv.slice(2);
if (args.includes('--skip-checks')) {
  // Dispatch 143-M M01: reject outright before touching git, metadata or any gate.
  console.error('Release failed: --skip-checks is forbidden; all pre-release gates are mandatory.');
  process.exitCode = 1;
} else {
const positional = args;
const argument = positional[0];
if (!argument || positional.length !== 1 || argument === '--help' || argument === '-h') {
  console.log('Usage: node scripts/release.mjs <X.Y.Z|patch|minor|major>');
  process.exitCode = (argument === '--help' || argument === '-h') && positional.length <= 1 ? 0 : 1;
} else {
  try {
    release(argument);
  } catch (error) {
    console.error('Release failed: ' + error.message);
    process.exitCode = 1;
  }
}
}
