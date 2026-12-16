/**
 * fix4-20261216 PK-F2/F3/F4/F5 — git transport & pack path safety regressions.
 * All repositories are synthesized under os.tmpdir(); identities use
 * @example.com; no real remote is ever contacted (local bare repos only).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { createDefaultConfig } from "../dist/config.js";
import { checkPackPushReadiness } from "../dist/pack/push-check.js";
import { managedHttpsTransport, validateRuleAddress } from "../dist/pack/rule-credentials.js";
import { resolvePaths } from "../dist/paths.js";
import { validatePackPaths } from "../dist/sync/pack-paths.js";
import {
  gitCommitAll, gitExportRefToDir, gitInit, gitPush, gitTag, nonInteractivePushEnv,
  resolveGitRemote, runGit, syncGitWorkTreeFromDir, stripUnsafeGitEnv,
} from "../dist/utils/git.js";

function fixture(t: TestContext) {
  const temp = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(temp, "evolver-fix4-git-"));
  const original = Object.entries(process.env).filter(([key]) => /^GIT_/i.test(key));
  for (const [key] of original) delete process.env[key];
  const gitconfig = path.join(root, "gitconfig");
  fs.writeFileSync(gitconfig, "");
  Object.assign(process.env, {
    GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: "1", GIT_TEMPLATE_DIR: "",
    GIT_AUTHOR_NAME: "Fixture", GIT_COMMITTER_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.com", GIT_COMMITTER_EMAIL: "fixture@example.com",
  });
  const prevCwd = process.cwd();
  t.after(() => {
    process.chdir(prevCwd);
    for (const key of Object.keys(process.env)) if (/^GIT_/i.test(key)) delete process.env[key];
    for (const [key, value] of original) process.env[key] = value;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const git = (cwd: string, ...args: string[]) => runGit(args, { cwd });
  const commit = (repo: string, file: string, content: string, message: string): string => {
    fs.writeFileSync(path.join(repo, file), content);
    gitCommitAll(repo, message);
    return git(repo, "rev-parse", "HEAD");
  };
  const bare = (name: string): string => {
    const dir = path.join(root, name);
    git(root, "init", "--bare", "-b", "main", dir);
    return dir;
  };
  /**
   * Build a tag from a RAW tree object so the tree can carry paths that both
   * Windows fs and git's own index validation (core.protectNTFS) refuse —
   * exactly what a historical tag created on another platform can contain.
   * Nested paths become proper subtrees; --literally skips the extra fsck
   * strictness (NTFS reserved names) while keeping the tree byte-valid.
   */
  const rawTreeTag = (repo: string, tag: string, files: Array<[string, string, string?]>): void => {
    type Entry = { name: string; mode: string; oid: string };
    const buildTree = (entries: Entry[]): string => {
      const parts: Array<{ sort: string; buf: Buffer }> = [];
      const subdirs = new Map<string, Entry[]>();
      for (const e of entries) {
        const slash = e.name.indexOf("/");
        if (slash === -1) {
          parts.push({ sort: e.name, buf: Buffer.concat([Buffer.from(`${e.mode} ${e.name}\0`), Buffer.from(e.oid, "hex")]) });
        } else {
          const head = e.name.slice(0, slash);
          const list = subdirs.get(head) ?? [];
          list.push({ ...e, name: e.name.slice(slash + 1) });
          subdirs.set(head, list);
        }
      }
      for (const [head, list] of subdirs) {
        const oid = buildTree(list);
        parts.push({ sort: head + "/", buf: Buffer.concat([Buffer.from(`40000 ${head}\0`), Buffer.from(oid, "hex")]) });
      }
      parts.sort((a, b) => Buffer.compare(Buffer.from(a.sort), Buffer.from(b.sort)));
      return runGit(["hash-object", "-t", "tree", "-w", "--literally", "--stdin"],
        { cwd: repo, input: Buffer.concat(parts.map(({ buf }) => buf)) });
    };
    const entries: Entry[] = files.map(([name, content, mode = "100644"]) => ({
      name, mode, oid: runGit(["hash-object", "-w", "--stdin"], { cwd: repo, input: content }),
    }));
    const treeOid = buildTree(entries);
    const head = runGit(["commit-tree", treeOid, "-m", tag], { cwd: repo });
    runGit(["update-ref", "refs/tags/" + tag, head], { cwd: repo });
  };
  return { root, git, commit, bare, rawTreeTag };
}

test("PK-F2: a rejected tag never leaves the branch published alone (atomic partial failure)", (t) => {
  const { root, git, commit, bare } = fixture(t);
  const repo = path.join(root, "repo");
  gitInit(repo, "main");
  const one = commit(repo, "a.txt", "one", "one");
  const remote = bare("remote.git");
  gitTag(repo, "v1.0.0", "one");
  assert.equal(gitPush(repo, "main", "v1.0.0", remote), true);
  assert.equal(git(remote, "rev-parse", "refs/heads/main"), one);
  assert.equal(git(remote, "rev-parse", "refs/tags/v1.0.0^{commit}"), one);

  const two = commit(repo, "a.txt", "two", "two");
  gitTag(repo, "v1.0.1", "two");
  // A concurrent publisher already owns v1.0.1 on the remote at another commit.
  const remoteTree = git(remote, "rev-parse", "refs/tags/v1.0.0^{tree}");
  const other = git(remote, "commit-tree", remoteTree, "-m", "other");
  git(remote, "update-ref", "refs/tags/v1.0.1", other);
  assert.throws(() => gitPush(repo, "main", "v1.0.1", remote));
  // --atomic: the branch ref must NOT have advanced without its tag.
  assert.equal(git(remote, "rev-parse", "refs/heads/main"), one, "atomic push must roll back the branch ref");
  assert.equal(git(remote, "rev-parse", "refs/tags/v1.0.1"), other);

  // A fresh tag publishes branch+tag together; a branch-only push still works.
  gitTag(repo, "v1.0.2", "two");
  assert.equal(gitPush(repo, "main", "v1.0.2", remote), true);
  assert.equal(git(remote, "rev-parse", "refs/heads/main"), two);
  assert.equal(git(remote, "rev-parse", "refs/tags/v1.0.2^{commit}"), two);
  const three = commit(repo, "a.txt", "three", "three");
  assert.equal(gitPush(repo, "main", undefined, remote), true);
  assert.equal(git(remote, "rev-parse", "refs/heads/main"), three);
});

test("PK-F3: a configured origin wins over a same-named repo in the process CWD", (t) => {
  const { root, git, commit, bare } = fixture(t);
  const cwd = path.join(root, "cwd");
  fs.mkdirSync(cwd);
  const decoy = path.join(cwd, "origin");
  gitInit(decoy, "main");
  commit(decoy, "decoy.txt", "decoy", "decoy");
  const repo = path.join(root, "repo");
  gitInit(repo, "main");
  commit(repo, "real.txt", "real", "real");
  const remote = bare("remote.git");
  git(repo, "remote", "add", "origin", remote);
  process.chdir(cwd);

  assert.equal(resolveGitRemote("origin", repo), "origin");
  // Legacy callers without a repo context keep the old path resolution.
  assert.equal(resolveGitRemote("origin"), path.resolve(decoy));
  gitTag(repo, "v2.0.0", "real");
  assert.equal(gitPush(repo, "main", "v2.0.0", null), true);
  assert.equal(git(remote, "rev-parse", "refs/tags/v2.0.0^{commit}"), git(repo, "rev-parse", "HEAD"));
  assert.equal(git(decoy, "for-each-ref", "--format=%(refname)", "refs/tags"), "", "decoy must not receive the push");

  // push-check probes the configured remote name, not the CWD lookalike.
  const paths = resolvePaths({ homeDir: path.join(root, "home"), evolverHome: path.join(root, "data") });
  const config = createDefaultConfig(paths, { detectRunner: false });
  config.pack.localRepo = repo;
  config.pack.remoteUrl = null;
  config.pack.branch = "main";
  let probed = "";
  const result = checkPackPushReadiness(config, paths, {
    runPushDryRun: ({ destination }) => { probed = destination; },
  });
  assert.equal(probed, "origin");
  assert.equal(result.ok, true, result.detail);
});

test("PK-F4: gitExportRefToDir refuses reserved names, trailing dots, case collisions and critical symlinks", (t) => {
  const { root, git, rawTreeTag } = fixture(t);
  const repo = path.join(root, "repo");
  gitInit(repo, "main");
  const dest = path.join(root, "export");

  rawTreeTag(repo, "v9.0.0", [["safe.md", "ok"], ["sub/dir/file.txt", "nested"]]);
  gitExportRefToDir(repo, "v9.0.0", dest);
  assert.equal(fs.readFileSync(path.join(dest, "safe.md"), "utf8"), "ok");
  assert.equal(fs.readFileSync(path.join(dest, "sub/dir/file.txt"), "utf8"), "nested");

  if (process.platform === "win32") {
    rawTreeTag(repo, "v9.0.1", [["CON.md", "device"]]);
    assert.throws(() => gitExportRefToDir(repo, "v9.0.1", path.join(root, "e1")), /Unsafe Git pack path/);
    rawTreeTag(repo, "v9.0.2", [["trail.", "dot"]]);
    assert.throws(() => gitExportRefToDir(repo, "v9.0.2", path.join(root, "e2")), /Unsafe Git pack path/);
    // NUL cannot travel through argv; the authoritative validator itself rejects it.
    assert.throws(() => validatePackPaths(new Map([["bad\u0000name", { mode: "100644" }]])), /Unsafe Git pack path/);
  }
  if (process.platform === "win32" || process.platform === "darwin") {
    rawTreeTag(repo, "v9.0.3", [["a.md", "lower"], ["A.md", "upper"]]);
    assert.throws(() => gitExportRefToDir(repo, "v9.0.3", path.join(root, "e3")), /Colliding Git pack paths/);
  }
  rawTreeTag(repo, "v9.0.4", [["CORE.md", "../outside/secret.md", "120000"]]);
  assert.throws(() => gitExportRefToDir(repo, "v9.0.4", path.join(root, "e4")), /symbolic link at CORE\.md/);
  // Nothing unsafe was ever written.
  for (const dir of ["e1", "e2", "e3", "e4"]) {
    assert.equal(fs.existsSync(path.join(root, dir, "CON.md")), false);
  }
});

test("PK-F4: syncGitWorkTreeFromDir refuses a critical symlink and still mirrors a clean staging", (t) => {
  const { root } = fixture(t);
  const repo = path.join(root, "repo");
  gitInit(repo, "main");
  const staging = path.join(root, "staging");
  fs.mkdirSync(staging, { recursive: true });
  const outside = path.join(root, "outside.md");
  fs.writeFileSync(outside, "outside secret");
  fs.writeFileSync(path.join(staging, "manifest.json"), "{}");
  try {
    fs.symlinkSync(outside, path.join(staging, "CORE.md"), "file");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EPERM") {
      t.skip("creating symlinks requires privilege on this host");
      return;
    }
    throw error;
  }
  assert.throws(() => syncGitWorkTreeFromDir(staging, repo), /symbolic link at CORE\.md/);
  assert.equal(fs.existsSync(path.join(repo, "CORE.md")), false);
  fs.rmSync(path.join(staging, "CORE.md"), { force: true });
  fs.writeFileSync(path.join(staging, "CORE.md"), "# clean charter\n");
  const owned = syncGitWorkTreeFromDir(staging, repo);
  assert.ok(owned.includes("CORE.md"));
  assert.equal(fs.readFileSync(path.join(repo, "CORE.md"), "utf8"), "# clean charter\n");
});

test("PK-F5: non-managed transport env strips TLS-downgrade, trace and ASKPASS vars", () => {
  const dangerous = {
    GIT_SSL_NO_VERIFY: "1", GIT_TRACE: "1", GIT_TRACE_PACKET: "1", GCM_TRACE: "1",
    GIT_CURL_VERBOSE: "1", GIT_ASKPASS: "askpass", SSH_ASKPASS: "ssh-askpass",
    GIT_CONFIG_PARAMETERS: "'credential.helper=!evil'", GIT_TERMINAL_PROMPT: "1",
  };
  const push = nonInteractivePushEnv(dangerous);
  for (const key of ["GIT_SSL_NO_VERIFY", "GIT_TRACE", "GIT_TRACE_PACKET", "GCM_TRACE", "GIT_CURL_VERBOSE",
    "GIT_ASKPASS", "SSH_ASKPASS", "GIT_CONFIG_PARAMETERS"]) {
    assert.equal(push[key], undefined, key);
  }
  assert.equal(push.GIT_TERMINAL_PROMPT, "0");
  assert.equal(push.GCM_INTERACTIVE, "never");
  assert.equal(push.GIT_TRACE2, "0");
  assert.equal(push.GIT_CONFIG_COUNT, "1");
  const stripped = stripUnsafeGitEnv(dangerous);
  assert.equal(stripped.GIT_SSL_NO_VERIFY, undefined);
  assert.equal(stripped.GIT_ASKPASS, undefined);
});

test("PK-F5: validateRuleAddress keeps http: legal but managed HTTPS credentials refuse it", (t) => {
  const temp = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(temp, "evolver-fix4-http-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const paths = resolvePaths({ homeDir: root, evolverHome: root });
  // General address validation accepts http: (existing contract, test/rule-credentials.test.ts:74
  // rejects it at the MANAGED HTTPS layer, not here).
  assert.doesNotThrow(() => validateRuleAddress("http://vcs.example.com/repo"));
  assert.throws(() => managedHttpsTransport("http://vcs.example.com/repo", paths), /HTTPS repository URL/);
  assert.throws(() => validateRuleAddress("https://user:secret@vcs.example.com/repo"), /credentials/);
});
