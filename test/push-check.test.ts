import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { runDoctor } from "../dist/commands/doctor.js";
import { createDefaultConfig, saveConfig } from "../dist/config.js";
import { checkPackPushReadiness, detectRemoteProtocol, redactRemoteText } from "../dist/pack/push-check.js";
import { resolvePaths } from "../dist/paths.js";
import { runGit } from "../dist/utils/git.js";

const cliPath = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const starter = fileURLToPath(new URL("../assets/starter-pack", import.meta.url));
const enable = { publish: { autoGitPush: true } };
const disable = { publish: { autoGitPush: false } };
const forbiddenCli = /\b(?:gh|glab)\b/i;

function fixture(t: TestContext) {
  const temp = fs.realpathSync(os.tmpdir());
  const home = fs.mkdtempSync(path.join(temp, "evolver-push-check-"));
  const original = Object.entries(process.env).filter(([key]) => /^GIT_/i.test(key));
  for (const [key] of original) delete process.env[key];
  const gitConfig = path.join(home, "gitconfig");
  fs.writeFileSync(gitConfig, "");
  Object.assign(process.env, {
    GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: "1", GIT_TEMPLATE_DIR: "",
    GIT_AUTHOR_NAME: "Push Fixture", GIT_COMMITTER_NAME: "Push Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.invalid", GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  });
  t.after(() => {
    for (const key of Object.keys(process.env)) if (/^GIT_/i.test(key)) delete process.env[key];
    for (const [key, value] of original) process.env[key] = value;
    assert.equal(path.dirname(fs.realpathSync(home)), temp);
    fs.rmSync(home, { recursive: true, force: true });
  });
  const paths = resolvePaths({ homeDir: home, evolverHome: path.join(home, "evolver") });
  const config = createDefaultConfig(paths, { detectRunner: false });
  const repo = paths.defaultPackRepo;
  config.pack.localRepo = repo;
  config.pack.remoteUrl = null;
  config.pack.branch = "main";
  config.publish.autoGitPush = false;
  config.paseo.enabled = "off";
  const git = (cwd: string, ...args: string[]) => runGit(args, { cwd });
  const cli = (...args: string[]) => spawnSync(process.execPath, [cliPath, ...args], {
    cwd: home, encoding: "utf8", timeout: 20_000,
    env: { ...process.env, AGENT_EVOLVER_HOME: paths.evolverHome, AGENT_EVOLVER_TEST_HOME: home },
  });
  const patch = (value: unknown, ...flags: string[]) => cli("config", "--patch", JSON.stringify(value), ...flags);
  function initRepo() {
    fs.cpSync(starter, repo, { recursive: true });
    git(repo, "init", "-b", "main");
    git(repo, "-c", "core.autocrlf=false", "add", "--all");
    const tree = git(repo, "write-tree");
    const head = git(repo, "commit-tree", tree, "-m", "Pack fixture");
    git(repo, "update-ref", "refs/heads/main", head);
    return { tree, head };
  }
  function initRemote() {
    const remote = path.join(home, "remote.git");
    git(home, "init", "--bare", "-b", "main", remote);
    config.pack.remoteUrl = remote;
    return remote;
  }
  return { config, paths, home, repo, git, cli, patch, initRepo, initRemote };
}

test("push config gate preserves config on no remote, can be bypassed, and never blocks disabling", (t) => {
  const { config, paths, cli, patch, initRepo } = fixture(t);
  initRepo();
  saveConfig(paths, config);
  const before = fs.readFileSync(paths.configFile, "utf8");
  const check = cli("config", "--check-push");
  assert.equal(check.status, 1, check.stderr);
  assert.equal(JSON.parse(check.stdout).code, "no_remote");
  const rejected = patch(enable);
  assert.equal(rejected.status, 1, rejected.stderr);
  assert.match(rejected.stderr, /尚未配置远端规则仓库/);
  assert.equal(fs.readFileSync(paths.configFile, "utf8"), before);
  const bypassed = patch(enable, "--no-verify-push");
  assert.equal(bypassed.status, 0, bypassed.stderr);
  assert.equal(JSON.parse(fs.readFileSync(paths.configFile, "utf8")).publish.autoGitPush, true);
  assert.equal(patch(enable, "--verify-push").status, 1);
  const disabled = patch(disable, "--verify-push");
  assert.equal(disabled.status, 0, disabled.stderr);
  assert.equal(JSON.parse(fs.readFileSync(paths.configFile, "utf8")).publish.autoGitPush, false);
});

test("capabilities returns just the read-only contract and rejects mutations or a push check", (t) => {
  const { paths, cli } = fixture(t);
  const result = cli("config", "--capabilities");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { ok: true, capabilities: { checkPush: true, verifyPush: true, syncModel: 1 } });
  assert.equal(fs.existsSync(paths.evolverHome), false);
  for (const flags of [
    ["save"], ["--patch", JSON.stringify(enable)], ["--set", "publish.autoGitPush=true"],
    ["--reload-scheduler"], ["--check-push"],
  ]) {
    const rejected = cli("config", "--capabilities", ...flags);
    assert.equal(rejected.status, 1, rejected.stderr);
    assert.match(rejected.stderr, /--capabilities.*read-only/);
    assert.equal(fs.existsSync(paths.evolverHome), false);
  }
});

test("bare Git dry-run uses the named branch, skips pre-push hooks, and never updates the remote", (t) => {
  const { config, paths, repo, git, patch, initRepo, initRemote } = fixture(t);
  const { head, tree } = initRepo();
  const remote = initRemote();
  const hooks = path.join(repo, ".git", "hooks");
  const marker = path.join(repo, ".git", "pre-push-ran");
  fs.mkdirSync(hooks, { recursive: true });
  fs.writeFileSync(path.join(hooks, "pre-push"),
    "#!/bin/sh\n: > .git/pre-push-ran\nexit 1\n", { mode: 0o755 });
  assert.throws(() => git(repo, "push", "--dry-run", remote, "HEAD:refs/heads/main"));
  assert.equal(fs.existsSync(marker), true);
  fs.unlinkSync(marker);

  saveConfig(paths, config);
  const result = checkPackPushReadiness(config, paths);
  assert.equal(result.code, "ok", result.detail);
  assert.match(result.detail, /dry-run/i);
  assert.equal(fs.existsSync(marker), false);
  assert.equal(git(remote, "for-each-ref", "--format=%(refname)"), "");
  const saved = patch(enable);
  assert.equal(saved.status, 0, saved.stderr);
  assert.equal(JSON.parse(fs.readFileSync(paths.configFile, "utf8")).publish.autoGitPush, true);

  git(remote, "fetch", "--no-tags", "--", repo, "refs/heads/main:refs/heads/main");
  const other = git(repo, "commit-tree", tree, "-m", "Unrelated current branch");
  git(repo, "update-ref", "refs/heads/other", other);
  git(repo, "symbolic-ref", "HEAD", "refs/heads/other");
  assert.equal(checkPackPushReadiness(config, paths).code, "ok");
  assert.equal(git(remote, "rev-parse", "refs/heads/main"), head);

  const ahead = git(remote, "commit-tree", tree, "-p", head, "-m", "Remote advanced");
  git(remote, "update-ref", "refs/heads/main", ahead);
  const behind = checkPackPushReadiness(config, paths);
  assert.equal(behind.ok, true, behind.detail);
  assert.equal(behind.code, "ok_behind", behind.detail);
  assert.equal(git(remote, "rev-parse", "refs/heads/main"), ahead);
  assert.equal(fs.existsSync(marker), false);
});

test("doctor only probes enabled auto-push and downgrades push failure to a warning", async (t) => {
  const { config, paths, initRepo, initRemote } = fixture(t);
  initRepo();
  const opts = { runnerTimeoutMs: 1000 };
  const off = await runDoctor(config, paths, opts);
  assert.equal(off.checks.some(({ name }) => name === "pack-push"), false);
  config.publish.autoGitPush = true;
  const failed = await runDoctor(config, paths, opts);
  const warn = failed.checks.find(({ name }) => name === "pack-push");
  assert.equal(warn?.status, "warn");
  assert.doesNotMatch(warn?.detail ?? "", forbiddenCli);
  assert.equal(failed.ok, true, JSON.stringify(failed.checks.filter(({ status }) => status === "fail")));
  initRemote();
  const passed = await runDoctor(config, paths, opts);
  assert.equal(passed.checks.find(({ name }) => name === "pack-push")?.status, "ok");
  assert.equal(passed.ok, true);
});

test("push errors are classified across transports without returning credentials or platform CLI suggestions", (t) => {
  const { config, paths, initRepo } = fixture(t);
  initRepo();
  const http = "https://fixture-user:fixture-pass@git.example.invalid/ghp_fixturePathSecret/rules.git?access_token=secret-query";
  const ssh = "git@git.example.invalid:team/rules.git";
  const auth = "Authorization: Bearer secret-bearer";
  const cases = [
    { code: "auth_required", remote: http, stderr: "could not read Username: terminal prompts disabled" },
    { code: "auth_required", remote: ssh, stderr: "Permission denied (publickey)" },
    { code: "host_key", remote: ssh, stderr: "Host key verification failed" },
    { code: "permission_denied", remote: http, stderr: "The requested URL returned error: 403" },
    { code: "timeout", remote: ssh, stderr: "", processCode: "ETIMEDOUT" },
    { code: "network", remote: http, stderr: "Could not resolve host: git.example.invalid" },
    { code: "error", remote: http, stderr: "Unknown helper error with raw-secret-from-helper" },
  ];
  for (const c of cases) {
    config.pack.remoteUrl = c.remote;
    const result = checkPackPushReadiness(config, paths, {
      runPushDryRun: ({ env, refspec }) => {
        assert.equal(env.GIT_TERMINAL_PROMPT, "0");
        assert.equal(env.GCM_INTERACTIVE, "never");
        assert.equal(refspec, "refs/heads/main:refs/heads/main");
        throw Object.assign(new Error(auth), { code: c.processCode, stderr: c.stderr + "\n" + http });
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, c.code, result.detail);
    assert.equal(result.protocol, c.remote === ssh ? "ssh" : "https");
    assert.doesNotMatch(JSON.stringify(result), /fixture-user|fixture-pass|fixturePathSecret|secret-query|secret-bearer|raw-secret-from-helper/);
    assert.doesNotMatch(result.detail + (result.guidance ?? ""), forbiddenCli);
  }
});

test("229-1 U7 redactRemoteText formats SCP remotes as structured host-only and never surfaces username or path", () => {
  assert.equal(redactRemoteText("git@github.com:org/repo.git"), "github.com");
  assert.equal(redactRemoteText("deploy@gitlab.internal:team/rules.git"), "gitlab.internal");
  for (const raw of ["git@github.com:org/repo.git", "deploy@gitlab.internal:team/rules.git"]) {
    const out = redactRemoteText(raw);
    assert.ok(!out.includes("@") && !out.includes(":") && !out.includes("/"), `host-only token: ${out}`);
    for (const secret of ["git@", "deploy@", "org/repo", "team/rules", "***"]) {
      assert.ok(!out.includes(secret), `structured SCP formatter leaked ${secret}: ${out}`);
    }
  }
  // A user-less SCP remote was already host-visible and stays byte-identical.
  assert.equal(redactRemoteText("git.example.invalid:team/rules.git"), "git.example.invalid:team/rules.git");
  // URL forms and ordinary e-mail addresses are not SCP remotes.
  assert.equal(redactRemoteText("ssh://git@github.com/org/repo.git"), "ssh://***@github.com/org/repo.git");
  assert.equal(redactRemoteText("alice@example.com"), "***");
  assert.equal(redactRemoteText("联系 alice@example.com 处理"), "联系 *** 处理");
  assert.equal(redactRemoteText("alice@example.com: note"), "***: note");
  // Idempotent when the already-redacted display value is processed again.
  const once = redactRemoteText("git@github.com:org/repo.git");
  assert.equal(redactRemoteText(once), once);
});

test("246-R85 [必修-1]: redactRemoteText returns only validated ASCII host, standard IPv4 or bracketed IPv6 SCP host tokens", () => {
  const safe: Array<[string, string]> = [
    ["git@github.com:org/repo.git", "github.com"],
    ["deploy@gitlab.internal:team/rules.git", "gitlab.internal"],
    ["git@build-01.example-corp.test:org/r.git", "build-01.example-corp.test"],
    ["git@192.168.1.10:team/rules.git", "192.168.1.10"],
    ["git@0.0.0.0:team/rules.git", "0.0.0.0"],
    ["git@[2001:db8::1]:org/repo.git", "[2001:db8::1]"],
    ["git@[FE80:0:0:0:0:0:0:1]:org/repo.git", "[FE80:0:0:0:0:0:0:1]"],
    ["git@[::ffff:192.0.2.1]:org/repo.git", "[::ffff:192.0.2.1]"],
  ];
  for (const [raw, expected] of safe) {
    assert.equal(redactRemoteText(raw), expected, `safe structured host token for ${raw}`);
  }
});

test("246-R85 [必修-1]: unsafe or malformed SCP host tokens are hidden with the fixed placeholder and never leak query/fragment/credential-shaped bytes", () => {
  // These forms match the SCP-shaped `user@candidate:path` syntax; a token that is not a provably
  // safe ASCII hostname / standard IPv4 / bracketed IPv6 literal is replaced by the fixed `***`.
  const structuredUnsafe = [
    "alice@host?foo=TOPSECRET:path",
    "alice@host#TOPSECRET:path",
    "alice@[host?foo=TOPSECRET]:path",
    "alice@[host/SECRET]:path",
    "alice@ghp_ABCDEF123456789012345678901234567890:path",
    "alice@host%2FSECRET:path",
    "alice@host=TOPSECRET:path",
    "alice@-bad.example:path",
    "alice@bad-.example:path",
    "alice@bad_label.example:path",
    "alice@host..example:path",
    "alice@.example:path",
    "alice@999.1.1.1:path",
    "alice@01.2.3.4:path",
    "alice@[not-ipv6]:path",
    "alice@[192.168.1.1]:path",
    "alice@[fe80::1%eth0]:path",
    `alice@${"a".repeat(64)}.example:path`,
  ];
  for (const raw of structuredUnsafe) {
    const out = redactRemoteText(raw);
    assert.equal(out, "***", `unsafe SCP target must be hidden whole: ${raw} -> ${out}`);
    for (const fragment of ["TOPSECRET", "SECRET", "ghp_ABCDEF", "host?", "host#", "host/", "host=", "%2F", "not-ipv6", "fe80::1", "192.168.1.1", "bad.example", "bad_label", "999.1.1.1", "01.2.3.4", "alice@"]) {
      assert.ok(!out.includes(fragment), `unsafe SCP target leaked ${fragment}: ${raw} -> ${out}`);
    }
    assert.equal(redactRemoteText(out), out, `fixed placeholder is idempotent for ${raw}`);
  }
  // Forms that do not even match the structured SCP shape (slash/backslash/second `@`/missing `]`)
  // stay on the shared general-redactor path; they are still fully masked (never returned raw).
  const generalRedactorMasked: Array<[string, string]> = [
    ["alice@host/SECRET:path", "***:***"],
    ["alice@host\\SECRET:path", "***:***"],
    ["alice@user@host:path", "***:path"],
    ["alice@[::1:path", "***"],
  ];
  for (const [raw, expected] of generalRedactorMasked) {
    const out = redactRemoteText(raw);
    assert.equal(out, expected, `non-SCP malformed target is masked by shared general rules: ${raw}`);
    for (const fragment of ["TOPSECRET", "SECRET", "host/SECRET", "host\\SECRET", "user@host", "alice@", "::1"]) {
      assert.ok(!out.includes(fragment), `malformed target leaked ${fragment}: ${raw} -> ${out}`);
    }
    assert.equal(redactRemoteText(out), out, `masked output is idempotent for ${raw}`);
  }
});

// Dispatch 246-R85 归零复审 r2 唯一残留 [必修-1]: pure LDH credential-shaped host tokens.
// All are synthetic/shared-test-fixture shapes only; they must be rejected by the shared
// master's semantic credential rules, never by a parallel regex maintained in push-check.
const R2_CREDENTIAL_HOSTS = [
  "AKIAIOSFODNN7EXAMPLE",
  "ASIAIOSFODNN7EXAMPLE",
  "glpat-" + "aB3dEfGhIjKlMnOpQrSt",
  "sk-proj-abcdef1234567890",
  "xoxb-123456789012-abcdefghij",
  "AIzaSyA1234567890abcdefghijklmnopqrstu",
  "ghp_ABCDEF123456789012345678901234567890",
  "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnopqrstuvwxyzABCDEFGH",
] as const;
const R2_SAFE_HOSTS = ["github.com", "gitlab.internal", "build-01.example-corp.test", "192.168.1.10", "[2001:db8::1]", "localhost"] as const;

test("246-R85-r2 [必修-1残留]: six pure-LDH credential-shaped SCP hosts plus JWT/ghp are hidden while common legitimate hosts stay readable", () => {
  for (const token of R2_CREDENTIAL_HOSTS) {
    const raw = `alice@${token}:path`;
    const out = redactRemoteText(raw);
    assert.equal(out, "***", `credential-shaped SCP host must be hidden by shared semantic gate: ${raw}`);
    assert.ok(!out.toLowerCase().includes(token.toLowerCase()), `credential token leaked: ${token}`);
    assert.equal(redactRemoteText(out), out, `fixed placeholder idempotent: ${raw}`);
  }
  for (const host of R2_SAFE_HOSTS) {
    assert.equal(redactRemoteText(`git@${host}:org/repo.git`), host, `legitimate host stays readable: ${host}`);
  }
});

test("246-R85-r2 [必修-1残留]: credential-shaped URL hosts never survive root redactRemoteText while legitimate URL hosts stay visible", () => {
  for (const token of R2_CREDENTIAL_HOSTS) {
    const raw = `https://${token}/org/repo.git`;
    const out = redactRemoteText(raw);
    assert.equal(out, "https://***/org/repo.git", `credential-shaped URL host masked by shared master: ${raw}`);
    assert.ok(!out.toLowerCase().includes(token.toLowerCase()), `URL credential token leaked: ${token}`);
    assert.equal(redactRemoteText(out), out, `masked URL idempotent: ${raw}`);
  }
  for (const host of R2_SAFE_HOSTS) {
    assert.equal(redactRemoteText(`https://${host}/org/repo.git`), `https://${host}/org/repo.git`, `legitimate URL host stays readable: ${host}`);
  }
});

test("246-R85-r2 [必修-1残留]: credential-shaped SCP hosts never enter readiness remoteDisplay/detail/guidance", (t) => {
  const { config, paths, initRepo } = fixture(t);
  initRepo();
  for (const token of R2_CREDENTIAL_HOSTS) {
    const malformed = `alice@${token}:path`;
    config.pack.remoteUrl = malformed;
    const result = checkPackPushReadiness(config, paths, {
      runPushDryRun: () => {
        throw Object.assign(new Error("Permission denied (publickey)"), { stderr: "Permission denied (publickey)." });
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, "auth_required", result.detail);
    assert.equal(result.remoteDisplay, "***", `credential-shaped SCP host must not enter remoteDisplay: ${token}`);
    const output = [result.remoteDisplay, result.detail, result.guidance].filter(Boolean).join("\n");
    assert.ok(!output.toLowerCase().includes(token.toLowerCase()), `readiness leaked credential-shaped SCP host ${token}: ${output}`);
    assert.ok(!/请在\s+(?:AKIA|ASIA|glpat-|sk-proj-|xoxb-|AIza|ghp_|eyJ)/i.test(result.guidance ?? ""), `guidance must not name credential-shaped host: ${result.guidance}`);
  }
});

test("246-R85-r2 [必修-1残留]: credential-shaped https URL hosts never enter readiness guidance while legitimate URL hosts are named", (t) => {
  const { config, paths, initRepo } = fixture(t);
  initRepo();
  for (const token of R2_CREDENTIAL_HOSTS) {
    config.pack.remoteUrl = `https://${token}/org/repo.git`;
    const result = checkPackPushReadiness(config, paths, {
      runPushDryRun: () => {
        throw Object.assign(new Error("Permission denied (publickey)"), { stderr: "Permission denied (publickey)." });
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, "auth_required", result.detail);
    assert.equal(result.remoteDisplay, "https://***/org/repo.git", `URL display is shared-redacted: ${token}`);
    const output = [result.remoteDisplay, result.detail, result.guidance].filter(Boolean).join("\n");
    assert.ok(!output.toLowerCase().includes(token.toLowerCase()), `readiness guidance leaked credential-shaped URL host ${token}: ${output}`);
    assert.ok(!/请在\s+(?:akia|asia|glpat-|sk-proj-|xoxb-|aiza|ghp_|eyJ)/i.test(result.guidance ?? ""), `guidance must not name credential-shaped URL host: ${result.guidance}`);
  }
  for (const host of ["github.com", "gitlab.internal", "build-01.example-corp.test", "192.168.1.10", "[2001:db8::1]", "localhost"]) {
    config.pack.remoteUrl = `https://${host}/org/repo.git`;
    const result = checkPackPushReadiness(config, paths, {
      runPushDryRun: () => {
        throw Object.assign(new Error("Permission denied (publickey)"), { stderr: "Permission denied (publickey)." });
      },
    });
    assert.equal(result.code, "auth_required", result.detail);
    assert.equal(result.remoteDisplay, `https://${host}/org/repo.git`);
    assert.ok(result.guidance?.includes(host), `legitimate URL host must still be named in guidance: ${host} -> ${result.guidance}`);
  }
});

test("AE-03 redactRemoteText still masks URL tokens/passwords, token usernames, query secrets, private paths and embedded e-mails", () => {
  assert.equal(redactRemoteText("https://token@github.com/org/repo.git"), "https://***@github.com/org/repo.git");
  assert.equal(
    redactRemoteText("https://fixture-user:fixture-pass@github.com/org/repo.git?access_token=fixtureQuerySecret"),
    "https://***@github.com/org/repo.git",
  );
  const tokenUser = redactRemoteText("ghp_fixtureTokenSecret1234567890@github.com:org/repo.git");
  assert.equal(tokenUser, "github.com", "structured SCP path returns only the host token");
  assert.doesNotMatch(tokenUser, /fixtureTokenSecret|ghp_|@|org\/repo/);
  const query = redactRemoteText("git@github.com:org/repo.git?token=fixtureQuerySecret");
  assert.equal(query, "github.com");
  assert.doesNotMatch(query, /fixtureQuerySecret|org\/repo|token=|\?/);
  const pathToken = redactRemoteText("git@github.com:org/private/ghp_fixturePathSecret1234567890/repo.git");
  assert.equal(pathToken, "github.com");
  assert.doesNotMatch(pathToken, /fixturePathSecret|ghp_|org\/private|repo\.git/);
  const embeddedEmail = redactRemoteText("git@github.com:org/ops@example.com/repo.git");
  // 229-1 U7: SCP formatting is structural (host only) and never passes through the general
  // redactor. Token usernames, query secrets, path tokens and embedded e-mails in the path
  // cannot survive because no path/query byte is emitted at all.
  assert.equal(embeddedEmail, "github.com");
  assert.doesNotMatch(embeddedEmail, /ops@example\.com|example\.com|org\/|repo\.git|@/);
});

test("AE-03 push-check guidance names the real SCP host and display keeps it for common Git hosts", (t) => {
  const { config, paths, initRepo } = fixture(t);
  initRepo();
  config.pack.remoteUrl = "git@github.com:org/rules.git";
  const result = checkPackPushReadiness(config, paths, {
    runPushDryRun: () => {
      throw Object.assign(new Error("Permission denied (publickey)"), { stderr: "git@github.com: Permission denied (publickey)." });
    },
  });
  assert.equal(result.code, "auth_required");
  assert.equal(result.protocol, "ssh");
  assert.equal(result.remoteDisplay, "github.com", "229-1 U7: structured SCP display exposes only the host");
  assert.ok(result.detail.includes("github.com"), "detail must show the real host");
  assert.ok(result.guidance?.includes("请在 github.com 配置本机 SSH 公钥"), "guidance must name github.com instead of a masked placeholder: " + result.guidance);
  assert.ok(!result.detail.includes("git@github.com"), "the transport username must not be printed verbatim");
  assert.doesNotMatch(result.detail, /org\/rules\.git|\*\*\*@github\.com/, "SCP path and old ***@host:path shape must not be emitted");
});

test("246-R85 [必修-1]: unsafe SCP hosts are also rejected from guidance/detail/remoteDisplay across CLI readiness results", (t) => {
  const { config, paths, initRepo } = fixture(t);
  initRepo();
  for (const malicious of [
    "alice@host?foo=TOPSECRET:path",
    "alice@host#TOPSECRET:path",
    "alice@[host/SECRET]:path",
    "alice@ghp_ABCDEF123456789012345678901234567890:path",
  ]) {
    config.pack.remoteUrl = malicious;
    const result = checkPackPushReadiness(config, paths, {
      runPushDryRun: () => {
        throw Object.assign(new Error("Permission denied (publickey)"), { stderr: "Permission denied (publickey)." });
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, "auth_required", result.detail);
    assert.equal(result.remoteDisplay, "***", `unsafe display hidden for ${malicious}`);
    const output = [result.remoteDisplay, result.detail, result.guidance].filter(Boolean).join("\n");
    for (const fragment of ["TOPSECRET", "SECRET", "ghp_ABCDEF", "host?", "host#", "host/SECRET", "alice@"]) {
      assert.ok(!output.includes(fragment), `CLI readiness leaked ${fragment} for ${malicious}: ${output}`);
    }
    assert.ok(!/请在\s+(?:host\?|host#|host\/|ghp_|alice@)/.test(result.guidance ?? ""), `guidance must not name unsafe host: ${result.guidance}`);
    assert.ok(!result.guidance?.includes("host?foo") && !result.guidance?.includes("host#TOPSECRET") && !result.guidance?.includes("host/SECRET"), `guidance contains unsafe host: ${result.guidance}`);
  }
});

test("origin push endpoint and early repository failures have accurate sanitized results", (t) => {
  const { config, paths, repo, git, initRepo } = fixture(t);
  config.pack.remoteUrl = "https://fixture-user:fixture-pass@git.example.invalid/private.git";
  const missingRepo = checkPackPushReadiness(config, paths);
  assert.equal(missingRepo.code, "no_repo");
  assert.doesNotMatch(JSON.stringify(missingRepo), /fixture-user|fixture-pass/);
  fs.mkdirSync(repo, { recursive: true });
  git(repo, "init", "-b", "main");
  assert.equal(checkPackPushReadiness(config, paths).code, "no_commits");
  initRepo();
  config.pack.remoteUrl = null;
  git(repo, "remote", "add", "origin", "https://read.example.invalid/rules.git");
  git(repo, "remote", "set-url", "--push", "origin", "git.example.invalid:team/rules.git");
  const probed = checkPackPushReadiness(config, paths, {
    runPushDryRun: ({ destination }) => assert.equal(destination, "origin"),
  });
  assert.equal(probed.ok, true, probed.detail);
  assert.equal(probed.protocol, "ssh");
  assert.equal(probed.remoteDisplay, "git.example.invalid:team/rules.git");
});

// 240-G (R100): the original-case URL host must come from the same authority the WHATWG URL
// parser actually consumes. Credential-shaped samples below are public example identifiers
// (AWS documentation keys) or synthetic fixture hosts only.
function readinessAuthFailure(t: TestContext) {
  const { config, paths, initRepo } = fixture(t);
  initRepo();
  const probe = (remoteUrl: string) => {
    config.pack.remoteUrl = remoteUrl;
    return checkPackPushReadiness(config, paths, {
      runPushDryRun: () => {
        throw Object.assign(new Error("Permission denied (publickey)."), { stderr: "Permission denied (publickey)." });
      },
    });
  };
  return probe;
}

test("240-G [必修]: backslash-terminated URL authorities never name the lowercased credential-shaped host in readiness guidance", (t) => {
  const probe = readinessAuthFailure(t);
  const cases: Array<{ raw: string; token: string }> = [
    // One and two literal backslashes after a public AWS example key: WHATWG ends the special-scheme
    // authority at the backslash, so the real host is the lowercased key-shaped token.
    { raw: "https://AKIAIOSFODNN7EXAMPLE\\@github.com/org/repo.git", token: "akiaiosfodnn7example" },
    { raw: "https://AKIAIOSFODNN7EXAMPLE\\\\@github.com/org/repo.git", token: "akiaiosfodnn7example" },
    { raw: "https://ASIAIOSFODNN7EXAMPLE\\@gitlab.example-corp.test:8443/team/rules.git", token: "asiaiosfodnn7example" },
  ];
  for (const { raw, token } of cases) {
    const result = probe(raw);
    assert.equal(result.ok, false);
    assert.equal(result.code, "auth_required", result.detail);
    assert.equal(result.protocol, "https");
    assert.ok(result.guidance?.includes("请在 Git 托管平台（支持 GitHub"), `credential-shaped host must use the generic fallback: ${raw} -> ${result.guidance}`);
    const output = [result.remoteDisplay, result.detail, result.guidance].filter(Boolean).join("\n");
    assert.ok(!output.toLowerCase().includes(token), `malformed authority leaked lowercased host token ${token}: ${raw} -> ${output}`);
  }
});

test("240-G [边界]: URL host guidance mirrors WHATWG preprocessing for tabs/newlines/controls, ports, IPv6, punycode and mixed case", (t) => {
  const probe = readinessAuthFailure(t);
  const cases: Array<[string, string]> = [
    ["https://user@gitlab.com/org/repo.git", "gitlab.com"],
    ["https://first@second@gitlab.internal:8443/team/rules.git", "gitlab.internal"],
    ["https://GitHub.COM:443/org/repo.git", "github.com"],
    ["https://xn--bcher-kva.example/org/repo.git", "xn--bcher-kva.example"],
    ["https://XN--BCHER-KVA.EXAMPLE:8443/org/repo.git", "xn--bcher-kva.example"],
    ["https://[2001:DB8::1]:8443/org/repo.git", "[2001:db8::1]"],
    ["https://git\thub.com/org/repo.git", "github.com"],
    ["https://git\nhub.com/org/repo.git", "github.com"],
    ["https://git\rhub.com/org/repo.git", "github.com"],
    ["https://github.com/org/repo.git\u0001", "github.com"],
    ["https://AKIAIOSFODNN7EXAMPLE\t@github.com/org/repo.git", "github.com"],
  ];
  for (const [raw, expected] of cases) {
    const result = probe(raw);
    assert.equal(result.ok, false);
    assert.equal(result.code, "auth_required", result.detail);
    assert.equal(result.protocol, "https", JSON.stringify(raw));
    assert.ok(result.guidance?.includes(`请在 ${expected}（支持 GitHub`), `guidance must name the parsed host ${expected}: ${JSON.stringify(raw)} -> ${result.guidance}`);
    const output = [result.remoteDisplay, result.detail, result.guidance].filter(Boolean).join("\n");
    assert.ok(!output.toLowerCase().includes("akiaiosfodnn7example"), `userinfo token leaked for ${JSON.stringify(raw)}: ${output}`);
  }
});

test("240-G [边界]: mismatched original/parsed hosts and control-split credential hosts fail closed to generic guidance", (t) => {
  const probe = readinessAuthFailure(t);
  const cases: Array<{ raw: string; protocol: "https" | "ssh"; named: string[]; token?: string }> = [
    // Unicode IDN input normalizes to punycode, which differs from the original token beyond case.
    { raw: "https://bücher.example/org/repo.git", protocol: "https", named: ["xn--bcher-kva.example", "bücher.example"] },
    // Expanded IPv6 is compressed by the parser; original and parsed spellings differ beyond case.
    { raw: "https://[0:0:0:0:0:0:0:1]/org/repo.git", protocol: "https", named: ["[::1]", "0:0:0:0:0:0:0:1"] },
    // Percent-encoded host decodes in the parser only.
    { raw: "https://%67ithub.com/org/repo.git", protocol: "https", named: ["github.com"] },
    // Credential-shaped host remains caught when an explicit port follows or controls split the spelling.
    { raw: "https://AKIAIOSFODNN7EXAMPLE:8443/org/repo.git", protocol: "https", named: ["akiaiosfodnn7example"], token: "akiaiosfodnn7example" },
    { raw: "https://AKIAIOSFODNN7EXA\tMPLE/org/repo.git", protocol: "https", named: ["akiaiosfodnn7example"], token: "akiaiosfodnn7example" },
    { raw: "https://AKIAIOSFODNN7EXA\nMPLE/org/repo.git", protocol: "https", named: ["akiaiosfodnn7example"], token: "akiaiosfodnn7example" },
    // Non-special ssh URLs do not end the authority at a backslash: the two views disagree, so hide.
    { raw: "ssh://git@github.com\\@gitlab.example-corp.test/org/rules.git", protocol: "ssh", named: ["gitlab.example-corp.test", "github.com"] },
  ];
  for (const { raw, protocol, named, token } of cases) {
    const result = probe(raw);
    assert.equal(result.ok, false);
    assert.equal(result.code, "auth_required", result.detail);
    assert.equal(result.protocol, protocol, JSON.stringify(raw));
    const fallback = protocol === "ssh" ? "请在 远端 Git 平台 配置本机 SSH 公钥" : "请在 Git 托管平台（支持 GitHub";
    assert.ok(result.guidance?.includes(fallback), `mismatched/unsafe host must use the generic fallback: ${JSON.stringify(raw)} -> ${result.guidance}`);
    for (const fragment of named) {
      assert.ok(!result.guidance?.toLowerCase().includes(fragment.toLowerCase()), `guidance unexpectedly named ${fragment} for ${JSON.stringify(raw)}: ${result.guidance}`);
    }
    if (token) {
      const output = [result.remoteDisplay, result.detail, result.guidance].filter(Boolean).join("\n");
      assert.ok(!output.toLowerCase().includes(token), `credential-shaped host leaked ${token}: ${JSON.stringify(raw)} -> ${output}`);
    }
  }
});

test("240-G [回归]: ordinary GitHub, enterprise Git and SSH addresses keep naming their real host", (t) => {
  const probe = readinessAuthFailure(t);
  const cases: Array<{ raw: string; expected: string; protocol: "https" | "ssh" }> = [
    { raw: "https://github.com/org/rules.git", expected: "github.com", protocol: "https" },
    { raw: "https://gitlab.internal:8443/team/rules.git", expected: "gitlab.internal", protocol: "https" },
    { raw: "git@github.com:org/rules.git", expected: "github.com", protocol: "ssh" },
    { raw: "deploy@gitlab.internal:team/rules.git", expected: "gitlab.internal", protocol: "ssh" },
    { raw: "ssh://git@git.example-corp.test:2222/team/rules.git", expected: "git.example-corp.test", protocol: "ssh" },
  ];
  for (const { raw, expected, protocol } of cases) {
    const result = probe(raw);
    assert.equal(result.ok, false);
    assert.equal(result.code, "auth_required", result.detail);
    assert.equal(result.protocol, protocol, raw);
    const prefix = protocol === "ssh" ? `请在 ${expected} 配置本机 SSH 公钥` : `请在 ${expected}（支持 GitHub`;
    assert.ok(result.guidance?.includes(prefix), `ordinary address must keep naming ${expected}: ${raw} -> ${result.guidance}`);
  }
});

// 240-G-r2 (R100): suspected credential prefixes are rejected ASCII-case-insensitively before a
// host token may be named; samples are synthetic fixture-shaped identifiers only.
const R2_SUSPECTED_PREFIX_HOSTS = [
  "AKIAiosfodnn7example",
  "AsiaIosfodnn7example",
  "AIzasyA1234567890abcdefghijklmnopqrstu",
  "SK-PROJ-AbCdEf1234567890",
  "GlPat-AbCdEf1234567890",
  "XoXb-123456789012-AbCdEfGhIj",
  "XaPp-AbCdEf1234567890",
  "ghp_AbCdEf1234567890",
  "gho_AbCdEf1234567890",
  "ghu_AbCdEf1234567890",
  "ghs_AbCdEf1234567890",
  "ghr_AbCdEf1234567890",
  "GHP_AbCdEf1234567890",
  "github_pat_AbCdEf1234567890",
  "eyjhbGciOiJIUzI1NiJ9.eyjzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnopqrstuvwxyz",
] as const;

test("240-G-r2 [S1]: suspected credential-prefix host spellings fail closed ASCII-case-insensitively in guidance and SCP remoteDisplay", (t) => {
  const probe = readinessAuthFailure(t);
  for (const host of R2_SUSPECTED_PREFIX_HOSTS) {
    // SCP-style structured display returns only a validated host token, or the fixed placeholder.
    assert.equal(redactRemoteText(`git@${host}:org/repo.git`), "***", `SCP credential-prefix host must be hidden: ${host}`);
    const httpsResult = probe(`https://${host}/org/repo.git`);
    assert.equal(httpsResult.ok, false);
    assert.equal(httpsResult.code, "auth_required", httpsResult.detail);
    assert.equal(httpsResult.protocol, "https", host);
    assert.ok(httpsResult.guidance?.includes("请在 Git 托管平台（支持 GitHub"), `credential-prefix host must use generic fallback: ${host} -> ${httpsResult.guidance}`);
    assert.ok(!httpsResult.guidance?.toLowerCase().includes(host.toLowerCase()), `https guidance named credential-prefix host ${host}: ${httpsResult.guidance}`);
  }
  for (const host of ["AKIAiosfodnn7example", "SK-PROJ-AbCdEf1234567890", "AIzasyA1234567890abcdefghijklmnopqrstu"]) {
    const sshResult = probe(`ssh://${host}/org/repo.git`);
    assert.equal(sshResult.ok, false);
    assert.equal(sshResult.protocol, "ssh", host);
    assert.ok(sshResult.guidance?.includes("请在 远端 Git 平台 配置本机 SSH 公钥"), `ssh credential-prefix host must use generic fallback: ${host} -> ${sshResult.guidance}`);
    assert.ok(!sshResult.guidance?.toLowerCase().includes(host.toLowerCase()), `ssh guidance named credential-prefix host ${host}: ${sshResult.guidance}`);
  }
  // Ordinary hosts with similar but non-credential prefixes remain nameable.
  for (const host of ["github.com", "gitlab.internal", "build-01.example-corp.test", "localhost"]) {
    assert.equal(redactRemoteText(`git@${host}:org/repo.git`), host, host);
    assert.ok(probe(`https://${host}/org/repo.git`).guidance?.includes(`请在 ${host}（支持 GitHub`), host);
  }
});

test("240-G-r2 [S2]: detectRemoteProtocol preprocesses WHATWG input and never misclassifies noncanonical special-scheme URLs as ssh/SCP", (t) => {
  const probe = readinessAuthFailure(t);
  const abnormal = [
    "https:github.com/org/rules.git",
    "https:/github.com/org/rules.git",
    "https:///github.com/org/rules.git",
    "https:////github.com/org/rules.git",
    "https:\\\\github.com\\org\\rules.git",
    "https:/\\github.com/org/rules.git",
    "https://\\github.com/org/rules.git",
    "HTTP:github.com/org/rules.git",
    "http:/github.com/org/rules.git",
    "ws:github.com/org/rules.git",
    "wss:/github.com/org/rules.git",
    "ftp:github.com/org/rules.git",
    "https:github.com/org/rules.git?token=CANARYQUERY",
    "https:/github.com/org/rules.git#CANARYFRAG",
  ];
  for (const raw of abnormal) {
    assert.equal(detectRemoteProtocol(raw), "other", `noncanonical special scheme must be other: ${raw}`);
    const result = probe(raw);
    assert.equal(result.ok, false);
    assert.equal(result.protocol, "other", raw);
    assert.equal(result.code, "auth_required", result.detail);
    assert.ok(result.guidance?.includes("请在 Git 托管平台（支持 GitHub"), `other protocol must not name an SCP host: ${raw} -> ${result.guidance}`);
    assert.ok(!/请在\s+(?:https?|ssh|ftp|wss?)\s/.test(result.guidance ?? ""), `scheme keywords must not be named as host: ${raw} -> ${result.guidance}`);
  }
  // WHATWG pre-processing (controls) and canonical known transports keep their existing mapping.
  assert.equal(detectRemoteProtocol("ht\ttps://github.com/org/rules.git"), "https");
  assert.equal(detectRemoteProtocol("\u0001https://github.com/org/rules.git"), "https");
  assert.equal(detectRemoteProtocol("https://github.com/org/rules.git"), "https");
  assert.equal(detectRemoteProtocol("http://github.com/org/rules.git"), "https");
  assert.equal(detectRemoteProtocol("ssh://git@github.com/org/rules.git"), "ssh");
  assert.equal(detectRemoteProtocol("git@github.com:org/rules.git"), "ssh");
  assert.equal(detectRemoteProtocol("deploy@gitlab.internal:team/rules.git"), "ssh");
  assert.equal(detectRemoteProtocol("file:///tmp/rules.git"), "local");
  assert.equal(detectRemoteProtocol("file:/tmp/rules.git"), "local");
});

// 240-G-r3 (R100) S1: xox[a-z]- credential prefixes and . or - separated sublabels.
const R3_SUSPECTED_PREFIX_HOSTS = [
  "XOXC-123456789012-AbCdEfGhIj",
  "xoxd-123456789012-abcdef",
  "XOXE-123456789012-AbCd",
  "XOXZ-123456789012-AbCd",
  "evil.AKIAiosfodnn7example",
  "evilevil-AKIAiosfodnn7example",
  "api.SK-PROJ-AbCdEf1234567890",
  "edge-xoxc-123456789012-AbCdEfGhIj",
  "CI.AIzaSyA1234567890abcdefghijklmnopqrstu",
  "svc.GlPat-AbCdEf1234567890",
  "sub.Evil-XOXZ-123456789012-AbCd",
] as const;

test("240-G-r3 [S1]: xox[a-z]- and dot/hyphen sublabel credential prefixes fail closed without blocking normal hosts", (t) => {
  const probe = readinessAuthFailure(t);
  for (const host of R3_SUSPECTED_PREFIX_HOSTS) {
    assert.equal(redactRemoteText(`git@${host}:org/repo.git`), "***", `SCP sublabel/prefix host must be hidden: ${host}`);
    const httpsResult = probe(`https://${host}/org/repo.git`);
    assert.equal(httpsResult.ok, false);
    assert.equal(httpsResult.protocol, "https", host);
    assert.equal(httpsResult.code, "auth_required", httpsResult.detail);
    assert.ok(httpsResult.guidance?.includes("请在 Git 托管平台（支持 GitHub"), `https sublabel prefix must use generic fallback: ${host} -> ${httpsResult.guidance}`);
    assert.ok(!httpsResult.guidance?.toLowerCase().includes(host.toLowerCase()), `https guidance named ${host}: ${httpsResult.guidance}`);
    const sshResult = probe(`ssh://${host}/org/repo.git`);
    assert.equal(sshResult.ok, false);
    assert.equal(sshResult.protocol, "ssh", host);
    assert.ok(sshResult.guidance?.includes("请在 远端 Git 平台 配置本机 SSH 公钥"), `ssh sublabel prefix must use generic fallback: ${host} -> ${sshResult.guidance}`);
    assert.ok(!sshResult.guidance?.toLowerCase().includes(host.toLowerCase()), `ssh guidance named ${host}: ${sshResult.guidance}`);
  }
  for (const host of ["github.com", "gitlab.internal", "localhost", "api.github.com", "my-sketch.example.com", "desk-prod.example.com"]) {
    assert.equal(redactRemoteText(`git@${host}:org/repo.git`), host, host);
    assert.ok(probe(`https://${host}/org/repo.git`).guidance?.includes(`请在 ${host}（支持 GitHub`), host);
  }
});
