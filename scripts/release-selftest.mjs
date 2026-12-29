import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(new URL('../scripts/release.mjs', import.meta.url));
const json = (value) => JSON.stringify(value, null, 2) + '\n';

function fixture(t, options = {}) {
  const temp = realpathSync(tmpdir());
  const cwd = realpathSync(mkdtempSync(join(temp, 'evolver-release-test-')));
  t.after(() => {
    assert.equal(dirname(realpathSync(cwd)), temp);
    assert.match(basename(cwd), /^evolver-release-test-/);
    rmSync(cwd, { recursive: true, force: true });
  });
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(cwd, '.git', 'empty-global') };
  const git = (...args) => {
    const p = spawnSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true });
    assert.equal(p.status, 0, p.stderr || p.error?.message);
    return p.stdout.trim();
  };
  const write = (file, value) => {
    const target = join(cwd, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, typeof value === 'string' ? value : json(value));
  };
  const read = (file) => JSON.parse(readFileSync(join(cwd, file), 'utf8'));
  const readRaw = (file) => readFileSync(join(cwd, file), 'utf8');

  git('init', '-q', '-b', 'dev');
  git('config', 'user.name', 'Release Test');
  git('config', 'user.email', 'release-test@example.invalid');
  git('config', 'core.autocrlf', 'false');
  git('config', 'core.hooksPath', join(cwd, '.git', 'hooks'));

  const baseVersion = options.noVersion ? '0.0.0' : '0.10.5';
  const pluginPkgVersion = options.pluginPkgVersion ?? (options.noVersion ? undefined : baseVersion);
  const tsVersion = options.tsVersion ?? baseVersion;
  const eol = options.crlf ? '\r\n' : '\n';

  write('package.json', { name: 'agent-evolver', ...(options.noVersion ? {} : { version: baseVersion }) });
  write('paseo-plugin/package.json', {
    name: 'paseo-plugin-agent-evolver',
    ...(pluginPkgVersion === undefined ? {} : { version: pluginPkgVersion }),
  });
  if (!options.noLock) {
    write('package-lock.json', {
      name: 'agent-evolver', version: baseVersion, lockfileVersion: 3,
      packages: { '': { name: 'agent-evolver', version: baseVersion }, 'node_modules/ts': { version: '5.8.0' } },
    });
    write('paseo-plugin/package-lock.json', {
      name: 'paseo-plugin-agent-evolver', version: baseVersion, lockfileVersion: 3,
      packages: { '': { name: 'paseo-plugin-agent-evolver', version: baseVersion }, 'node_modules/zod': { version: '4.4.3' } },
    });
  }
  write('paseo-plugin/paseo-plugin.json', {
    id: 'agent-evolver',
    name: 'Agent 自我进化',
    description: options.description ?? 'v0.10.4 · v0.10.5 · 在 Paseo 管理方法论订阅与进化。',
    translations: {
      en: { name: 'Agent Evolver', description: 'v0.10.5 · Manage self-evolution in Paseo.' },
      ja: { name: 'Agent Evolver' },
    },
  });
  write('paseo-plugin/shared/version.ts', options.versionTsText ?? [
    `export const pluginVersion = "${tsVersion}";`,
    'export const REPORTS_MIN_CORE = "0.10.0";',
    '',
  ].join(eol));

  // Dispatch 65-E (C1/C2): stub plugin docs/log-sanitize gates; root CHANGELOG is the single
  // version-history source (Unreleased promoted at release).
  if (options.docsGate !== undefined) write('paseo-plugin/scripts/check-docs.mjs', `process.exit(${options.docsGate});\n`);
  if (options.logGate !== undefined) write('paseo-plugin/scripts/check-log-sanitize.mjs', `process.exit(${options.logGate});\n`);
  // S4 (dispatch 137-C): stub the requirements / host-compile --managed-install gates synced
  // into paseo-plugin/scripts, with test-controlled exit codes. The host-compile stub records
  // 'H' when invoked WITH --managed-install ('h' otherwise) into the repo .git (the gates run
  // with cwd=paseo-plugin, hence the ../ prefix) and exits with the controlled code ONLY for
  // the managed-install invocation, so the negative case proves release.mjs both passes the
  // flag and blocks on its failure (parity with templates/release-selftest.mjs).
  if (options.reqGate !== undefined) write('paseo-plugin/scripts/check-requirements.mjs', `process.exit(${options.reqGate});\n`);
  if (options.hostCompileGate !== undefined) {
    write('paseo-plugin/scripts/check-host-compile.mjs', [
      "import { appendFileSync } from 'node:fs';",
      "const managed = process.argv.includes('--managed-install');",
      "appendFileSync('../.git/gate-runs', managed ? 'H' : 'h');",
      `process.exit(managed ? ${options.hostCompileGate} : 0);`,
      '',
    ].join('\n'));
  }
  // R232 D-C10: the shared Paseo runtime-contract static gate is part of the mandatory
  // pre-release chain. The stub records 'R' when invoked (plugin scripts run with
  // cwd=paseo-plugin, hence the ../ prefix) and exits with the test-controlled code, so the
  // negative/positive cases prove release.mjs runs it exactly once and blocks on failure.
  if (options.runtimeContractsGate !== undefined) {
    write('paseo-plugin/scripts/check-paseo-runtime-contracts.mjs', [
      "import { appendFileSync } from 'node:fs';",
      "appendFileSync('../.git/gate-runs', 'R');",
      `process.exit(${options.runtimeContractsGate});`,
      '',
    ].join('\n'));
  }
  if (!options.noHistory) {
    write('CHANGELOG.md', options.history ?? '# Changelog\n\n## Unreleased\n\n- dev changes\n\n## v0.10.5\n\n- baseline\n');
  }

  git('add', '.');
  git('commit', '-qm', 'Initial fixture');
  const before = git('rev-parse', 'HEAD');
  if (options.mainBranch) {
    git('branch', 'main');
  }
  // R142 v9: verbose release gates may stream more than Node's 1 MiB default spawnSync buffer.
  const run = (argument, extraArgs = []) => spawnSync(process.execPath, [script, ...extraArgs, argument], {
    cwd, env, encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024,
  });
  const unchanged = (tags = '') => {
    assert.equal(git('rev-parse', 'HEAD'), before);
    assert.equal(git('tag', '--list'), tags);
    assert.equal(git('status', '--porcelain'), '');
    if (options.mainBranch) {
      assert.equal(git('rev-parse', 'refs/heads/main'), before, 'main must not move on a refused release');
    }
  };
  return { cwd, git, read, readRaw, write, run, unchanged, before };
}

test('releases all 6 managed files and annotated tag cleanly, and repeating explicit version is a no-op', (t) => {
  const { git, read, readRaw, run } = fixture(t, { crlf: true });
  const first = run('v0.11.0');
  assert.equal(first.status, 0, first.stderr);
  const commit = git('rev-parse', 'HEAD');
  assert.equal(git('cat-file', '-t', 'v0.11.0'), 'tag');
  assert.equal(git('rev-parse', 'v0.11.0^{}'), commit);
  assert.equal(git('status', '--porcelain'), '');

  assert.equal(read('package.json').version, '0.11.0');
  assert.equal(read('paseo-plugin/package.json').version, '0.11.0');

  const rootLock = read('package-lock.json');
  assert.equal(rootLock.version, '0.11.0');
  assert.equal(rootLock.packages[''].version, '0.11.0');
  assert.equal(rootLock.packages['node_modules/ts'].version, '5.8.0');

  const pluginLock = read('paseo-plugin/package-lock.json');
  assert.equal(pluginLock.version, '0.11.0');
  assert.equal(pluginLock.packages[''].version, '0.11.0');
  assert.equal(pluginLock.packages['node_modules/zod'].version, '4.4.3');

  const manifest = read('paseo-plugin/paseo-plugin.json');
  assert.equal(manifest.description, 'v0.11.0 · 在 Paseo 管理方法论订阅与进化。');
  assert.deepEqual(manifest.translations, {
    en: { name: 'Agent Evolver', description: 'v0.11.0 · Manage self-evolution in Paseo.' },
    ja: { name: 'Agent Evolver' },
  });

  assert.equal(
    readRaw('paseo-plugin/shared/version.ts'),
    'export const pluginVersion = "0.11.0";\r\nexport const REPORTS_MIN_CORE = "0.10.0";\r\n',
  );

  const tag = git('rev-parse', 'v0.11.0');
  const again = run('0.11.0');
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /already released/);
  assert.equal(git('rev-parse', 'HEAD'), commit);
  assert.equal(git('rev-parse', 'v0.11.0'), tag);
});

test('patch, minor, and major bumps synchronize all 6 managed files', (t) => {
  const { read, readRaw, run, write, git } = fixture(t);
  const ensureUnreleased = () => {
    const cl = readRaw('CHANGELOG.md');
    if (/^## Unreleased/m.test(cl)) return;
    write('CHANGELOG.md', cl.replace('# Changelog\n', '# Changelog\n\n## Unreleased\n\n- dev changes\n'));
    git('add', 'CHANGELOG.md');
    git('commit', '-qm', 'dev changes');
  };
  for (const [bump, expected] of [['patch', '0.10.6'], ['minor', '0.11.0'], ['major', '1.0.0']]) {
    ensureUnreleased();
    const result = run(bump);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(read('package.json').version, expected);
    assert.equal(read('paseo-plugin/package.json').version, expected);
    assert.equal(read('package-lock.json').packages[''].version, expected);
    assert.equal(read('paseo-plugin/package-lock.json').packages[''].version, expected);
    assert.equal(read('paseo-plugin/paseo-plugin.json').description, `v${expected} · 在 Paseo 管理方法论订阅与进化。`);
    assert.match(readRaw('paseo-plugin/shared/version.ts'), new RegExp(`^export const pluginVersion = "${expected}";`, 'm'));
  }
});

test('adds a missing version without creating lockfiles', (t) => {
  const { git, read, readRaw, run } = fixture(t, { noVersion: true, noLock: true });
  const result = run('patch');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(read('package.json').version, '0.0.1');
  assert.equal(read('paseo-plugin/package.json').version, '0.0.1');
  assert.match(readRaw('paseo-plugin/shared/version.ts'), /export const pluginVersion = "0\.0\.1";/);
  assert.doesNotMatch(git('ls-tree', '-r', '--name-only', 'HEAD'), /package-lock/);
});

test('rejects version drift across package.json, paseo-plugin/package.json, and version.ts without changing repo', (t) => {
  for (const overrides of [
    { pluginPkgVersion: '0.10.4' },
    { tsVersion: '0.10.4' },
    { versionTsText: 'export const REPORTS_MIN_CORE = "0.10.0";\n' },
  ]) {
    const { read, readRaw, run, unchanged } = fixture(t, overrides);
    const beforeTs = readRaw('paseo-plugin/shared/version.ts');
    const result = run('0.11.0');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /mismatch|pluginVersion/i);
    unchanged();
    assert.equal(read('package.json').version, '0.10.5');
    assert.equal(readRaw('paseo-plugin/shared/version.ts'), beforeTs);
  }
});

test('rejects invalid version, downgrade, and unrelated existing tag before making changes', (t) => {
  const { git, run, unchanged } = fixture(t);
  assert.match(run('00.11.0').stderr, /version/i);
  unchanged();
  assert.match(run('0.10.4').stderr, /older/i);
  unchanged();
  git('tag', 'v0.11.0');
  assert.match(run('0.11.0').stderr, /tag.*exists/i);
  unchanged('v0.11.0');
});

test('refuses non-dev branch, dirty worktree, and empty or prefix-only description', (t) => {
  const { cwd, git, run, unchanged } = fixture(t, { description: 'v0.10.5 ·   ' });
  git('switch', '-qc', 'main');
  assert.match(run('patch').stderr, /\bdev\b/);
  unchanged();
  git('switch', '-q', 'dev');
  const notes = join(cwd, 'notes.txt');
  writeFileSync(notes, 'keep me');
  assert.match(run('patch').stderr, /clean/i);
  assert.equal(readFileSync(notes, 'utf8'), 'keep me');
  git('add', 'notes.txt');
  git('commit', '-qm', 'Keep notes');
  const head = git('rev-parse', 'HEAD');
  assert.match(run('patch').stderr, /description/i);
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.equal(git('tag', '--list'), '');
  assert.equal(git('status', '--porcelain'), '');
});

test('rolls back all 6 managed files and leaves dev and tag unchanged if Git rejects publishing refs', (t) => {
  const { cwd, read, readRaw, run, unchanged } = fixture(t, { mainBranch: true });
  const hookDir = join(cwd, '.git', 'hooks');
  mkdirSync(hookDir, { recursive: true });
  const hook = join(hookDir, 'reference-transaction');
  writeFileSync(hook, '#!/bin/sh\n[ "$1" != prepared ]\n');
  chmodSync(hook, 0o755);
  const result = run('0.11.0');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /reference-transaction hook|ref updates aborted by hook/i);
  unchanged();
  assert.equal(read('package.json').version, '0.10.5');
  assert.equal(read('paseo-plugin/package.json').version, '0.10.5');
  assert.equal(read('package-lock.json').packages[''].version, '0.10.5');
  assert.equal(read('paseo-plugin/package-lock.json').packages[''].version, '0.10.5');
  assert.equal(read('paseo-plugin/paseo-plugin.json').description, 'v0.10.4 · v0.10.5 · 在 Paseo 管理方法论订阅与进化。');
  assert.match(readRaw('paseo-plugin/shared/version.ts'), /export const pluginVersion = "0\.10\.5";/);
});

test('blocks release when plugin build:check fails and leaves worktree, HEAD and tags untouched', (t) => {
  const { cwd, git, read, run } = fixture(t);
  const pluginPkgPath = join(cwd, 'paseo-plugin/package.json');
  const pkg = JSON.parse(readFileSync(pluginPkgPath, 'utf8'));
  pkg.scripts = { 'build:check': 'node -e "process.exit(1)"' };
  writeFileSync(pluginPkgPath, JSON.stringify(pkg, null, 2) + '\n');
  git('add', '.');
  git('commit', '-qm', 'Plugin build:check failure stub');
  const head = git('rev-parse', 'HEAD');
  const result = run('patch');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /build:check failed/);
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.equal(git('tag', '--list'), '');
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(read('paseo-plugin/package.json').version, '0.10.5');
});

test('completes release when plugin build:check passes', (t) => {
  const { cwd, git, read, run } = fixture(t);
  const pluginPkgPath = join(cwd, 'paseo-plugin/package.json');
  const pkg = JSON.parse(readFileSync(pluginPkgPath, 'utf8'));
  pkg.scripts = { 'build:check': 'node -e "process.exit(0)"' };
  writeFileSync(pluginPkgPath, JSON.stringify(pkg, null, 2) + '\n');
  git('add', '.');
  git('commit', '-qm', 'Plugin build:check success stub');
  const result = run('patch');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(read('paseo-plugin/package.json').version, '0.10.6');
  assert.equal(git('tag', '--list'), 'v0.10.6');
});

test('release runs the real plugin build:check gate and aborts on violations without moving refs', (t) => {
  const { cwd, git, run } = fixture(t);
  const realPlugin = fileURLToPath(new URL('../paseo-plugin/', import.meta.url));
  const write = (file, value) => {
    const target = join(cwd, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, value);
  };
  write('.gitignore', 'node_modules/\n');
  // v3: the import boundary is enforced by the host compiler (G1); the static
  // v3 UI gate (check-ui-contract.mjs) is the zero-host-dependency part of
  // build:check used here to prove release aborts on a real gate violation.
  for (const script of ['check-ui-contract.mjs', 'check-ui-contract.d.mts']) {
    write(join('paseo-plugin/scripts', script), readFileSync(join(realPlugin, 'scripts', script), 'utf8'));
  }
  const pluginPkgPath = join(cwd, 'paseo-plugin/package.json');
  const pkg = JSON.parse(readFileSync(pluginPkgPath, 'utf8'));
  pkg.scripts = { 'build:check': 'node scripts/check-ui-contract.mjs' };
  writeFileSync(pluginPkgPath, JSON.stringify(pkg, null, 2) + '\n');
  write('paseo-plugin/index.server.ts', 'import fs from "node:fs";\nexport const x = fs;\n');
  write('paseo-plugin/index.client.tsx', 'export const x = 1;\n');
  // Make the real typescript package resolvable from the disposable fixture
  // without copying it (a junction/symlink is removed as a link on cleanup).
  mkdirSync(join(cwd, 'paseo-plugin/node_modules'), { recursive: true });
  symlinkSync(join(realPlugin, 'node_modules/typescript'), join(cwd, 'paseo-plugin/node_modules/typescript'), 'junction');
  git('add', '.');
  git('commit', '-qm', 'Plugin sources with the canonical build:check gate');

  const ok = run('patch');
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(git('cat-file', '-t', 'v0.10.6'), 'tag');

  // U4: a SettingsCard nested inside another SettingsCard is a real v3 violation.
  write('paseo-plugin/index.client.tsx',
    'import { SettingsCard, SettingsRow } from "@getpaseo/plugin/client/ui";\n' +
    'export default function Bad() {\n' +
    '  return <SettingsCard><SettingsCard><SettingsRow label="x" /></SettingsCard></SettingsCard>;\n' +
    '}\n');
  // The first release consumed Unreleased; re-add it so the second release has a promotable entry.
  const cl = readFileSync(join(cwd, 'CHANGELOG.md'), 'utf8');
  if (!/^## Unreleased/m.test(cl)) write('CHANGELOG.md', cl.replace('# Changelog\n', '# Changelog\n\n## Unreleased\n\n- dev\n'));
  git('add', '.');
  git('commit', '-qm', 'Introduce a nested SettingsCard UI violation');
  const head = git('rev-parse', 'HEAD');
  const bad = run('patch');
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /build:check failed/);
  assert.match(bad.stderr, /SettingsCard/);
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.equal(git('tag', '--list'), 'v0.10.6');
  assert.equal(git('status', '--porcelain'), '');
});

// v0.13.1: the full dual-directory gate set runs after the idempotent tag check.
test('blocks release when the root npm test fails and leaves worktree, HEAD and tags untouched', (t) => {
  const { cwd, git, read, run } = fixture(t);
  const rootPkgPath = join(cwd, 'package.json');
  const pkg = JSON.parse(readFileSync(rootPkgPath, 'utf8'));
  pkg.scripts = { test: 'node -e "process.exit(1)"' };
  writeFileSync(rootPkgPath, JSON.stringify(pkg, null, 2) + '\n');
  git('add', '.');
  git('commit', '-qm', 'Root test failure stub');
  const head = git('rev-parse', 'HEAD');
  const result = run('patch');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Root test failed/);
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.equal(git('tag', '--list'), '');
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(read('package.json').version, '0.10.5');
});

test('blocks release when the plugin typecheck fails', (t) => {
  const { cwd, git, run } = fixture(t);
  const pluginPkgPath = join(cwd, 'paseo-plugin/package.json');
  const pkg = JSON.parse(readFileSync(pluginPkgPath, 'utf8'));
  pkg.scripts = { typecheck: 'node -e "process.exit(1)"', 'build:check': 'node -e "process.exit(0)"' };
  writeFileSync(pluginPkgPath, JSON.stringify(pkg, null, 2) + '\n');
  git('add', '.');
  git('commit', '-qm', 'Plugin typecheck failure stub');
  const head = git('rev-parse', 'HEAD');
  const result = run('patch');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Plugin typecheck failed/);
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.equal(git('tag', '--list'), '');
  assert.equal(git('status', '--porcelain'), '');
});

test('blocks release when the plugin npm test fails', (t) => {
  const { cwd, git, run } = fixture(t);
  const pluginPkgPath = join(cwd, 'paseo-plugin/package.json');
  const pkg = JSON.parse(readFileSync(pluginPkgPath, 'utf8'));
  pkg.scripts = { 'build:check': 'node -e "process.exit(0)"', test: 'node -e "process.exit(1)"' };
  writeFileSync(pluginPkgPath, JSON.stringify(pkg, null, 2) + '\n');
  git('add', '.');
  git('commit', '-qm', 'Plugin test failure stub');
  const head = git('rev-parse', 'HEAD');
  const result = run('patch');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Plugin test failed/);
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.equal(git('tag', '--list'), '');
  assert.equal(git('status', '--porcelain'), '');
});

test('an idempotent re-release returns before the dual-directory gates (no gate re-run)', (t) => {
  // Each gate script appends one byte to .git/gate-runs (inside .git, so the worktree stays
  // clean). Plugin scripts run with cwd=paseo-plugin, hence the ../ prefix.
  const rootMarker = "require('fs').appendFileSync(require('path').join('.git','gate-runs'),'1')";
  const pluginMarker = "require('fs').appendFileSync(require('path').join('..','.git','gate-runs'),'1')";
  const { cwd, git, run } = fixture(t);
  const rootPkgPath = join(cwd, 'package.json');
  const rootPkg = JSON.parse(readFileSync(rootPkgPath, 'utf8'));
  rootPkg.scripts = { test: `node -e "${rootMarker}"` };
  writeFileSync(rootPkgPath, JSON.stringify(rootPkg, null, 2) + '\n');
  const pluginPkgPath = join(cwd, 'paseo-plugin/package.json');
  const pluginPkg = JSON.parse(readFileSync(pluginPkgPath, 'utf8'));
  pluginPkg.scripts = {
    typecheck: `node -e "${pluginMarker}"`,
    'build:check': `node -e "${pluginMarker}"`,
    test: `node -e "${pluginMarker}"`,
  };
  writeFileSync(pluginPkgPath, JSON.stringify(pluginPkg, null, 2) + '\n');
  git('add', '.');
  git('commit', '-qm', 'Gate marker stubs');
  const first = run('patch');
  assert.equal(first.status, 0, first.stderr);
  const markerPath = join(cwd, '.git', 'gate-runs');
  assert.equal(readFileSync(markerPath, 'utf8'), '1111', 'all four gates ran exactly once');
  const again = run('0.10.6');
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /already released/);
  assert.equal(readFileSync(markerPath, 'utf8'), '1111', 'the idempotent path skips the gates');
});

// --- Unified release hygiene: atomic main fast-forward + mandatory gates (M01) ---

test('atomically advances dev, main and the annotated tag when main exists', (t) => {
  const { git, run, before } = fixture(t, { mainBranch: true });
  const result = run('v0.11.0');
  assert.equal(result.status, 0, result.stderr);
  const commit = git('rev-parse', 'HEAD');
  assert.notEqual(commit, before);
  assert.equal(git('rev-parse', 'refs/heads/main'), commit, 'main fast-forwards in the same transaction');
  assert.equal(git('rev-parse', 'refs/heads/dev'), commit);
  assert.equal(git('cat-file', '-t', 'v0.11.0'), 'tag');
  assert.equal(git('rev-parse', 'v0.11.0^{}'), commit);
  assert.equal(git('status', '--porcelain'), '');
});

test('creates main at the release commit when main does not exist yet', (t) => {
  const { git, run } = fixture(t);
  assert.equal(git('for-each-ref', '--format=%(refname)', 'refs/heads/main'), '');
  const result = run('patch');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git('rev-parse', 'refs/heads/main'), git('rev-parse', 'HEAD'), 'main is created inside the same atomic transaction');
});

test('refuses to release when main has diverged from dev and moves no ref at all', (t) => {
  const { cwd, git, read, run, before } = fixture(t, { mainBranch: true });
  git('switch', '-q', 'main');
  writeFileSync(join(cwd, 'main-only.txt'), 'divergence');
  git('add', 'main-only.txt');
  git('commit', '-qm', 'Main-only commit');
  const divergedMain = git('rev-parse', 'refs/heads/main');
  git('switch', '-q', 'dev');
  const result = run('patch');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /main.*diverged/i);
  assert.equal(git('rev-parse', 'HEAD'), before, 'dev did not move');
  assert.equal(git('rev-parse', 'refs/heads/main'), divergedMain, 'main did not move');
  assert.equal(git('tag', '--list'), '', 'no tag was created');
  assert.equal(git('status', '--porcelain'), '', 'no half-applied worktree changes');
  assert.equal(read('package.json').version, '0.10.5');
  assert.equal(read('paseo-plugin/package.json').version, '0.10.5');
});

test('M01: refuses --skip-checks outright even when every gate would pass, moving no ref', (t) => {
  const { git, run, read, unchanged } = fixture(t, { mainBranch: true });
  const result = run('patch', ['--skip-checks']);
  assert.notEqual(result.status, 0, 'release must refuse --skip-checks');
  assert.match(result.stderr, /--skip-checks is forbidden/);
  assert.equal(result.stderr.includes('WARNING: --skip-checks ' + 'BYPASSES'), false, 'the bypass warning must be retired');
  unchanged();
  assert.equal(read('package.json').version, '0.10.5');
  assert.equal(git('tag', '--list'), '', 'no tag was created');
});

test('M01: refuses --skip-checks before creating a release with failing gates', (t) => {
  const { cwd, git, run } = fixture(t);
  const rootPkgPath = join(cwd, 'package.json');
  const rootPkg = JSON.parse(readFileSync(rootPkgPath, 'utf8'));
  rootPkg.scripts = { test: 'node -e "process.exit(1)"' };
  writeFileSync(rootPkgPath, JSON.stringify(rootPkg, null, 2) + '\n');
  const pluginPkgPath = join(cwd, 'paseo-plugin/package.json');
  const pluginPkg = JSON.parse(readFileSync(pluginPkgPath, 'utf8'));
  pluginPkg.scripts = {
    typecheck: 'node -e "process.exit(1)"',
    'build:check': 'node -e "process.exit(1)"',
    test: 'node -e "process.exit(1)"',
  };
  writeFileSync(pluginPkgPath, JSON.stringify(pluginPkg, null, 2) + '\n');
  git('add', '.');
  git('commit', '-qm', 'Failing gate stubs');
  const result = run('patch', ['--skip-checks']);
  assert.notEqual(result.status, 0, 'failing gates plus --skip-checks must still be refused');
  assert.match(result.stderr, /--skip-checks is forbidden/);
  assert.equal(result.stderr.includes('WARNING: --skip-checks ' + 'BYPASSES'), false, 'no bypass warning');
  assert.equal(result.stderr.includes('[skip-checks] ' + 'WILL BE RECORDED'), false, 'no retired audit marker');
  assert.equal(git('tag', '--list'), '', 'no tag was created');
});

test('a normal dual-package release runs the gates and carries no bypass marker', (t) => {
  const { git, run } = fixture(t);
  const result = run('patch');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr.includes('forbidden'), false);
  assert.equal(result.stderr.includes('BYPASSES'), false);
  const commitMsg = git('log', '-1', '--format=%B');
  assert.match(commitMsg, /^Release v0\.10\.6$/m);
  const tagMsg = git('tag', '-l', '--format=%(contents)', 'v0.10.6');
  assert.match(tagMsg, /^Release v0\.10\.6$/m);
});

// --- Dispatch 65-E (C1): root CHANGELOG Unreleased auto-promotion -------------------------------

test('promotes root CHANGELOG Unreleased to the released version with today’s date and keeps worktree clean', (t) => {
  const { git, run, readRaw } = fixture(t, { mainBranch: true });
  const result = run('patch');
  assert.equal(result.status, 0, result.stderr);
  const now = new Date();
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const cl = readRaw('CHANGELOG.md');
  assert.ok(cl.includes(`## v0.10.6（${date}）`), 'Unreleased promoted preserving ## level');
  assert.ok(!/^## Unreleased/m.test(cl), 'no Unreleased remains');
  assert.equal(git('status', '--porcelain'), '');
  assert.ok(git('show', 'HEAD:CHANGELOG.md').includes(`## v0.10.6（${date}）`), 'promotion in the release commit');
});

test('refuses release when root CHANGELOG has neither Unreleased nor the target version entry', (t) => {
  const { run, unchanged } = fixture(t, {
    mainBranch: true,
    history: '# Changelog\n\n## v0.10.5\n\n- baseline\n',
  });
  const result = run('patch');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /neither an Unreleased section nor a v0\.10\.6/);
  unchanged();
});

test('passes without rewriting when the target CHANGELOG version entry already exists', (t) => {
  const { run, git, readRaw } = fixture(t, {
    history: '# Changelog\n\n## v0.10.6 (2026-01-01) — pre-written\n\n## v0.10.5\n\n- baseline\n',
  });
  const result = run('patch');
  assert.equal(result.status, 0, result.stderr);
  assert.ok(readRaw('CHANGELOG.md').includes('## v0.10.6 (2026-01-01) — pre-written'), 'pre-written entry preserved');
  assert.equal(git('status', '--porcelain'), '');
});

test('blocks release when the plugin check-docs gate fails and leaves refs untouched', (t) => {
  const { read, run, unchanged } = fixture(t, { mainBranch: true, docsGate: 1 });
  const result = run('patch');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /check-docs\.mjs failed/);
  unchanged();
  assert.equal(read('package.json').version, '0.10.5');
});

test('blocks release when the plugin check-log-sanitize gate fails and leaves refs untouched', (t) => {
  const { read, run, unchanged } = fixture(t, { mainBranch: true, logGate: 1 });
  const result = run('patch');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /check-log-sanitize\.mjs failed/);
  unchanged();
  assert.equal(read('package.json').version, '0.10.5');
});

// --- R232 D-C10: Paseo runtime-contract static gate wired into the dual-package release --------
// The dual-package root release must run the synced paseo-plugin/scripts/check-paseo-runtime-
// contracts.mjs gate before publishing; a non-zero exit blocks the release and moves no ref/tag.

test('blocks release when the plugin check-paseo-runtime-contracts gate fails and leaves refs untouched', (t) => {
  const { read, run, unchanged } = fixture(t, { mainBranch: true, runtimeContractsGate: 1 });
  const result = run('patch');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /check-paseo-runtime-contracts\.mjs failed/);
  unchanged();
  assert.equal(read('package.json').version, '0.10.5');
  assert.equal(read('paseo-plugin/package.json').version, '0.10.5');
});

test('completes release when the plugin check-paseo-runtime-contracts gate passes, running it exactly once', (t) => {
  const { cwd, git, read, run } = fixture(t, { runtimeContractsGate: 0 });
  const result = run('patch');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(read('paseo-plugin/package.json').version, '0.10.6');
  assert.equal(git('tag', '--list'), 'v0.10.6');
  assert.equal(readFileSync(join(cwd, '.git', 'gate-runs'), 'utf8'), 'R', 'runtime-contract gate ran exactly once');
});

// --- S4 (dispatch 137-C): managed-install / requirements failure-block negatives ---------------
// Parity with templates/release-selftest.mjs (G1-11 / dispatch 53): the dual-package ROOT
// release must block on these synced gates, and the selftest must pin that with the root
// script's REAL failure strings.

test('blocks release when check-host-compile --managed-install fails and leaves dev/main/tag untouched', (t) => {
  const { read, run, unchanged } = fixture(t, { mainBranch: true, hostCompileGate: 1 });
  const result = run('patch');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /check-host-compile\.mjs --managed-install failed/);
  unchanged();
  assert.equal(read('package.json').version, '0.10.5');
});

test('completes release when check-host-compile --managed-install passes, running it exactly once WITH the flag', (t) => {
  const { cwd, read, run, git } = fixture(t, { hostCompileGate: 0 });
  const result = run('patch');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(read('package.json').version, '0.10.6');
  assert.equal(git('tag', '--list'), 'v0.10.6');
  assert.equal(readFileSync(join(cwd, '.git', 'gate-runs'), 'utf8'), 'H', 'host-compile ran exactly once WITH --managed-install');
});

test('blocks release when the check-requirements gate fails and leaves dev/main/tag untouched', (t) => {
  const { read, run, unchanged } = fixture(t, { mainBranch: true, reqGate: 1 });
  const result = run('patch');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /check-requirements failed/);
  unchanged();
  assert.equal(read('package.json').version, '0.10.5');
});

test('M01: --skip-checks never bypasses a failing check-requirements gate', (t) => {
  const { run, unchanged } = fixture(t, { mainBranch: true, reqGate: 1 });
  const result = run('patch', ['--skip-checks']);
  assert.notEqual(result.status, 0, '--skip-checks must never bypass a failing check-requirements gate');
  assert.match(result.stderr, /--skip-checks is forbidden/);
  unchanged();
});

test('R142-v9 [AE-242A4-02]: a >1.5 MiB gate output streams through without spawnSync ENOBUFS', (t) => {
  const { git, read, run, write } = fixture(t);
  write('gate-noisy.mjs', [
    "process.stdout.write('o'.repeat(1_600_000));",
    "process.stderr.write('e'.repeat(1_600_000));",
    '',
  ].join('\n'));
  const pkg = read('package.json');
  pkg.scripts = { ...(pkg.scripts ?? {}), test: 'node gate-noisy.mjs' };
  write('package.json', pkg);
  git('add', '.');
  git('commit', '-qm', 'Noisy release gate >1.5 MiB');

  const result = run('v0.11.0');
  assert.equal(result.error, undefined, `release runner error: ${result.error?.message}`);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /v0\.11\.0 created at /);
  assert.equal(read('package.json').version, '0.11.0');
});

test('R142-v9 [AE-242A4-02]: mandatory gates run against the pending target tree with final version/history applied', (t) => {
  const { git, read, readRaw, run, write } = fixture(t);
  write('verify-target.mjs', [
    "import { readFileSync } from 'node:fs';",
    "const pkg = JSON.parse(readFileSync('package.json', 'utf8'));",
    "const pluginPkg = JSON.parse(readFileSync('paseo-plugin/package.json', 'utf8'));",
    "const history = readFileSync('CHANGELOG.md', 'utf8');",
    "if (pkg.version !== '0.11.0' || pluginPkg.version !== '0.11.0') {",
    "  console.error('STALE_BASE_TREE rootPkg=' + pkg.version + ' pluginPkg=' + pluginPkg.version);",
    '  process.exit(1);',
    '}',
    "if (!/^## v0\\.11\\.0\\b/m.test(history) || /^## Unreleased\\b/m.test(history)) {",
    "  console.error('STALE_BASE_HISTORY');",
    '  process.exit(1);',
    '}',
    '',
  ].join('\n'));
  const pkg = read('package.json');
  pkg.scripts = { ...(pkg.scripts ?? {}), test: 'node verify-target.mjs' };
  write('package.json', pkg);
  git('add', '.');
  git('commit', '-qm', 'Version-sensitive release gate');

  const result = run('v0.11.0');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /v0\.11\.0 created at /);
  assert.equal(readRaw('CHANGELOG.md').includes('## Unreleased'), false, 'published history must promote Unreleased');
  assert.equal(read('package.json').version, '0.11.0');
  assert.equal(git('status', '--porcelain'), '');
});
