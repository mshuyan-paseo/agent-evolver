import fs from "node:fs";
import { isIP } from "node:net";
import { expandTilde, type EvolverPaths } from "../paths.js";
import type { EvolverConfig } from "../types.js";
import { redactPrivateText } from "../generated/private-text-redaction.js";
import { redactSecretTokens } from "../utils/secret-patterns.js";
import {
  gitHasCommits,
  gitHasRemote,
  isGitRepo,
  nonInteractivePushEnv,
  resolveGitRemote,
  runGit,
} from "../utils/git.js";

export const DEFAULT_PUSH_PROBE_TIMEOUT_MS = 12_000;

export type PushRemoteProtocol = "https" | "ssh" | "local" | "other";

export type PushReadinessCode =
  | "ok"
  | "ok_behind"
  | "no_remote"
  | "no_repo"
  | "no_commits"
  | "auth_required"
  | "permission_denied"
  | "host_key"
  | "network"
  | "timeout"
  | "error";

export interface PushReadinessResult {
  ok: boolean;
  code: PushReadinessCode;
  protocol: PushRemoteProtocol;
  remoteDisplay: string | null;
  branch: string;
  detail: string;
  guidance: string | null;
}

export interface PushReadinessOptions {
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  runPushDryRun?: (args: {
    repoDir: string;
    destination: string;
    refspec: string;
    timeoutMs: number;
    env: NodeJS.ProcessEnv;
  }) => void;
}

const SCP_DNS_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
// 240-G-r2 S1: well-known credential-shaped host prefixes are rejected ASCII-case-insensitively
// before any host token is named (mixed/lowercase variants such as `AKIAios…`, `SK-PROJ-…`,
// `AIza…` are otherwise structurally valid LDH hosts). This is only a narrow fail-closed prefix
// precheck; the shared master remains the semantic credential authority for full token shapes.
// 240-G-r3 S1: xox[a-z]- covers every xox* variant (xoxb/xoxc/xoxd/xoxe/xoxz…), and the same
// precheck applies at every `.` or `-` sublabel boundary inside the host.
const SUSPECTED_CREDENTIAL_HOST_PREFIX = /^(?:akia|asia|aiza|gh[pousr]_|github_pat_|glpat-|sk-|xox[a-z]-|xapp-|eyj)/i;
const hasSuspectedCredentialHostPrefix = (candidate: string): boolean => {
  if (SUSPECTED_CREDENTIAL_HOST_PREFIX.test(candidate)) return true;
  for (let i = 0; i < candidate.length - 1; i += 1) {
    const ch = candidate[i];
    if ((ch === "." || ch === "-") && SUSPECTED_CREDENTIAL_HOST_PREFIX.test(candidate.slice(i + 1))) return true;
  }
  return false;
};
// Single shared redaction invocation for remote display/gates. Network masking is deliberately
// NOT enabled here: valid private/internal hostnames and IP literals must remain host tokens.
const REMOTE_CREDENTIAL_REDACTION = {
  mode: "all" as const,
  placeholder: "***",
  homePlaceholder: "***",
  credentialPlaceholder: "***",
  redactEmails: true,
  emailPlaceholder: "***",
};

/**
 * [246-R85 必修-1 / r2 残留] Only provably safe host tokens may leave the structured SCP formatter.
 * Accepted: ASCII LDH hostname/labels (<=253 chars, labels 1..63), canonical dotted-decimal
 * IPv4 (0..255, no octal-looking leading zeros), or a bracketed RFC-style IPv6 literal.
 * Everything else (query/fragment/percent/equal/slash/backslash/underscore/suspected credential
 * prefixes/tokens, zone IDs, bad labels or malformed brackets) is NOT a safe host and must never
 * be returned raw by redactRemoteText or inserted into guidance. After structural validation,
 * known credential-shaped prefixes are rejected case-insensitively (240-G-r2 S1), and the single
 * shared master remains the semantic credential authority for full token shapes: a token made
 * only of otherwise-valid LDH characters (AKIA/ASIA/glpat/sk-proj/xoxb/AIza/JWT…) is rejected
 * whenever the master changes it. No parallel full credential regex is maintained here.
 */
function isSafeScpHostToken(candidate: string): boolean {
  if (!hasSafeScpHostShape(candidate)) return false;
  if (hasSuspectedCredentialHostPrefix(candidate)) return false;
  return redactPrivateText(candidate, REMOTE_CREDENTIAL_REDACTION) === candidate;
}

function hasSafeScpHostShape(candidate: string): boolean {
  if (!candidate || candidate.length > 262) return false;
  if (candidate.startsWith("[") || candidate.endsWith("]")) {
    if (!candidate.startsWith("[") || !candidate.endsWith("]")) return false;
    const inner = candidate.slice(1, -1);
    if (!inner || inner.length > 45 || !/^[0-9A-Fa-f:.]+$/.test(inner)) return false;
    return isIP(inner) === 6;
  }
  if (candidate.includes("[") || candidate.includes("]")) return false;
  const labels = candidate.split(".");
  if (labels.every((label) => /^\d+$/.test(label))) {
    if (labels.length !== 4) return false;
    return labels.every((label) => /^(?:0|[1-9]\d{0,2})$/.test(label) && Number(label) <= 255);
  }
  if (candidate.length > 253) return false;
  return labels.every((label) => SCP_DNS_LABEL.test(label));
}

/**
 * Strip embedded URL credentials, Bearer headers, and common VCS tokens before
 * surfacing messages. The aggressive display-layer rules are kept (whole URL
 * userinfo masking, query/fragment stripping, Bearer WITHOUT a minimum length),
 * then the shared credential contract (PK-F1) layers sk-/AKIA/xox/xapp/Basic/
 * PEM/github_pat/glpat coverage on top so no gate can drift from the others.
 */
export function redactRemoteText(text: string): string {
  // R142 / AE-242A4-01: the promoted r15 master sees the ORIGINAL bytes first. The former
  // pre-master query/fragment strip treated `?/#` inside a password as URL delimiters and cut
  // the credential before the master could see it. Only the SCP transport special-case below
  // (not a URL credential parser) precedes the master.
  // U7 (dispatch 229-1): SCP remotes use structured `user@host:path` transport syntax, not an
  // e-mail address. Format only the host token and return it directly (never through the general
  // redactor). Neither the transport username nor any path/query bytes are surfaced.
  // URL forms, no-user `host:path` candidates and prose such as "alice@example.com: note"
  // fall through to the shared general redactor.
  const scp = scpRemote.exec(text);
  if (scp) {
    const separator = "@" + scp[1] + ":";
    const userEnd = text.indexOf(separator);
    const pathPart = userEnd > 0 ? text.slice(userEnd + separator.length) : "";
    // SCP paths never start with whitespace; this keeps prose such as
    // "alice@example.com: note" on the shared e-mail-masking path.
    if (userEnd > 0 && pathPart.length > 0 && !/^\s/.test(pathPart)) {
      return isSafeScpHostToken(scp[1] ?? "") ? scp[1]! : "***";
    }
  }
  // r8/r11: route every remote through the unified root credential contract first with the same
  // "***" label. This closes generic RFC 3986 schemes, empty-username special delimiters and the
  // closed masked-authority boundary before the display funnel, with zero raw credential bytes left.
  text = redactSecretTokens(text, () => "***");
  // Query/fragment display redaction is a non-security presentation rule and runs AFTER the
  // master has already masked every credential byte; it can never hide a password from r15.
  return redactPrivateText(text, REMOTE_CREDENTIAL_REDACTION).replace(/([a-z][a-z0-9+.-]*:\/\/[^\s?#]+)[?#]\S*/gi, "$1");
}

const scpRemote = /^(?:[^/\\:\s@]+@)?(\[[^\]\s]+\]|[^/\\:\s@]+):[^:].*$/;

// WHATWG URL preprocessing (Basic URL parser): leading/trailing C0 controls or spaces are removed
// and every ASCII tab/LF/CR is stripped from the whole input before the authority is located.
// Special schemes (http/https/ws/wss/ftp/file) also end the authority at `\`, which they treat as `/`.
const URL_EDGE_C0_OR_SPACE = /^[\u0000-\u0020]+|[\u0000-\u0020]+$/g;
const URL_IGNORED_ASCII_TAB_OR_NEWLINE = /[\t\n\r]/g;
const urlParserInput = (value: string): string =>
  value.replace(URL_EDGE_C0_OR_SPACE, "").replace(URL_IGNORED_ASCII_TAB_OR_NEWLINE, "");

export function detectRemoteProtocol(remote: string): PushRemoteProtocol {
  const input = urlParserInput(remote);
  // Known special-scheme prefixes are never SCP addresses. Only the canonical `http(s)://host`
  // spelling may be named as https; zero/one/extra-slash or backslash forms fail closed as other.
  if (/^https?:/i.test(input)) return /^https?:\/\/(?![\/\\])/i.test(input) ? "https" : "other";
  if (/^ssh:\/\//i.test(input)) return "ssh";
  if (/^(?:ssh|wss?|ftp):/i.test(input)) return "other";
  if (/^file:/i.test(input)) return "local";
  if (/^(?:[a-z]:[\\/]|[\\/]{1,2}|\.\.?[\\/])/i.test(input) || fs.existsSync(input)) {
    return "local";
  }
  return !input.includes("://") && scpRemote.test(input) ? "ssh" : "other";
}

function extractHost(remote: string): string | null {
  const input = urlParserInput(remote);
  if (/^(?:https?|ssh):\/\//i.test(input)) {
    try {
      const host = new URL(input).hostname;
      // WHATWG URL lowercases ASCII hostnames. Shared credential rules can be case-sensitive
      // (for example AWS `AKIA…`/`ASIA…`), so validate BOTH the original authority spelling
      // (semantic credential gate sees the real token) and the normalized host (structural/IP form).
      // The original-case token must also be the same host the parser actually consumed
      // (ASCII case folding aside); any authority-boundary disagreement fails closed to null.
      const originalHost = originalUrlHostToken(input);
      return host && originalHost && originalHost.toLowerCase() === host.toLowerCase() &&
        isSafeScpHostToken(originalHost) && isSafeScpHostToken(host) ? host : null;
    } catch {
      return null;
    }
  }
  const host = scpRemote.exec(input)?.[1];
  return host && isSafeScpHostToken(host) ? host : null;
}

/** Original-case host token from an absolute http(s)/ssh URL (userinfo and port excluded). */
function originalUrlHostToken(trimmed: string): string | null {
  const input = trimmed.replace(URL_EDGE_C0_OR_SPACE, "").replace(URL_IGNORED_ASCII_TAB_OR_NEWLINE, "");
  // Backslash terminates the host segment too: for special schemes it is a slash, and for
  // non-special schemes such as ssh any disagreement with the parsed hostname is rejected below.
  const authority = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^/\\?#]*)/.exec(input)?.[1];
  if (!authority) return null;
  const withoutUser = authority.slice(authority.lastIndexOf("@") + 1);
  if (!withoutUser) return null;
  if (withoutUser.startsWith("[")) {
    const close = withoutUser.indexOf("]");
    if (close <= 1 || !/^(?::\d*)?$/.test(withoutUser.slice(close + 1))) return null;
    return withoutUser.slice(0, close + 1);
  }
  const colon = withoutUser.lastIndexOf(":");
  if (colon < 0) return withoutUser;
  // Ports are stripped only when the suffix is a pure ASCII port number (possibly empty, as in
  // `host:`); anything else is malformed and must not be treated as a host token.
  if (!/^\d*$/.test(withoutUser.slice(colon + 1))) return null;
  return withoutUser.slice(0, colon) || null;
}

function asErrorText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Buffer.isBuffer(value)) return value.toString("utf8");
  return "";
}

function refExists(repoDir: string, ref: string): boolean {
  if (!ref.startsWith("refs/")) return false;
  try {
    runGit(["rev-parse", "--verify", ref], { cwd: repoDir });
    return true;
  } catch {
    return false;
  }
}

function remoteDisplayUrl(repoDir: string, destination: string): string {
  if (/[/:\\]/.test(destination)) return destination;
  try {
    const url = runGit(["remote", "get-url", "--push", "--", destination], { cwd: repoDir });
    return url || destination;
  } catch {
    return destination;
  }
}

function classifyPushError(
  error: unknown,
  ctx: {
    protocol: PushRemoteProtocol;
    remoteDisplay: string;
    branch: string;
    host: string | null;
    timeoutMs: number;
  }
): PushReadinessResult {
  const err = error as {
    code?: unknown;
    killed?: unknown;
    signal?: unknown;
    stderr?: unknown;
    stdout?: unknown;
    message?: unknown;
  };
  const { protocol, remoteDisplay, branch, host, timeoutMs } = ctx;
  const verifyCmd = "agent-evolver config --check-push";

  if (err?.code === "ETIMEDOUT" || (err?.killed === true && (err?.signal === "SIGTERM" || err?.signal === "SIGKILL"))) {
    return {
      ok: false,
      code: "timeout",
      protocol,
      remoteDisplay,
      branch,
      detail: `非交互推送校验超时（${timeoutMs}ms，${remoteDisplay}）`,
      guidance: `请检查本机到 ${host ?? "远端仓库"} 的网络连接、代理或 SSH 连接配置后，运行 ${verifyCmd} 验证。`,
    };
  }

  const rawText = [
    asErrorText(err?.stderr),
    asErrorText(err?.stdout),
    error instanceof Error ? error.message : String(error),
  ]
    .filter(Boolean)
    .join("\n");
  // Decode Git diagnostics internally; never copy raw subprocess output into the result.
  if (/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(rawText)) {
    return {
      ok: false,
      code: "host_key",
      protocol,
      remoteDisplay,
      branch,
      detail: `SSH 主机指纹校验失败（${remoteDisplay}）`,
      guidance: `本机尚未信任 ${host ?? "远端主机"} 的 SSH 主机指纹。请确认指纹并将主机公钥写入 ~/.ssh/known_hosts，随后运行 ${verifyCmd} 验证。`,
    };
  }

  if (
    /could not read Username|could not read Password|terminal prompts disabled|Authentication failed|Invalid username or (?:password|token)|HTTP Basic:\s*Access denied|Permission denied \(publickey|No more authentication methods|anonymous access|returned error:\s*401|Logon failed|Prompting disabled/i.test(
      rawText
    )
  ) {
    const guidance =
      protocol === "ssh"
        ? `当前仓库缺少可用的非交互 SSH 认证。请在 ${host ?? "远端 Git 平台"} 配置本机 SSH 公钥（或为该仓库添加有写入权限的 Deploy Key），并确保非交互 SSH 可直接使用（如 ssh-agent、~/.ssh/config 或免密专用密钥）。完成后请运行 ${verifyCmd} 验证。`
        : `当前仓库缺少无交互 Git 推送凭据。请在 ${host ?? "Git 托管平台"}（支持 GitHub、GitLab、Gitea 及自建 Git）创建仅授权该规则仓库读写权限的访问令牌，并通过 git credential.helper 保存（或改用 SSH 仓库地址与密钥）。完成后请运行 ${verifyCmd} 验证。`;
    return {
      ok: false,
      code: "auth_required",
      protocol,
      remoteDisplay,
      branch,
      detail: `无交互 Git 推送认证未就绪（${remoteDisplay}）`,
      guidance,
    };
  }

  if (
    /Permission to .+ denied|not allowed to push|returned error:\s*403|Repository not found|does not appear to be a git repository|Could not read from remote repository|access denied or repository not exported/i.test(
      rawText
    )
  ) {
    return {
      ok: false,
      code: "permission_denied",
      protocol,
      remoteDisplay,
      branch,
      detail: `远端仓库拒绝写入或不存在（${remoteDisplay}）`,
      guidance: `已连接远端但没有写权限或仓库地址不可达。请检查仓库地址并确认当前 Git 凭据或 SSH 密钥具备写入权限，然后运行 ${verifyCmd} 验证。`,
    };
  }

  if (/\[rejected\].*\((?:non-fast-forward|fetch first)\)/i.test(rawText)) {
    return {
      ok: true,
      code: "ok_behind",
      protocol,
      remoteDisplay,
      branch,
      detail: `dry-run 连通与认证校验通过，远端分支已有新提交（${remoteDisplay} -> ${branch}）。未更新远端，实际推送仍受服务端规则限制。`,
      guidance: null,
    };
  }

  if (
    /Could not resolve host|Connection refused|Connection timed out|Network is unreachable|Failed to connect to|SSL certificate problem|unable to access|Connection reset|Connection closed by/i.test(
      rawText
    )
  ) {
    return {
      ok: false,
      code: "network",
      protocol,
      remoteDisplay,
      branch,
      detail: `无法连接到远端 Git 仓库（${remoteDisplay}）`,
      guidance: `请检查网络连接、DNS、代理或 TLS 证书设置后，运行 ${verifyCmd} 验证。`,
    };
  }

  return {
    ok: false,
    code: "error",
    protocol,
    remoteDisplay,
    branch,
    detail: `Git 返回了无法分类的推送校验错误（${remoteDisplay}）`,
    guidance: "请检查规则仓库及远端配置，也可在本机规则仓库用 git push --dry-run --no-verify 查看 Git 原始诊断。",
  };
}

/** Verify with Git dry-run that non-interactive push works for the configured pack remote. */
export function checkPackPushReadiness(
  config: EvolverConfig,
  paths: EvolverPaths,
  opts?: PushReadinessOptions
): PushReadinessResult {
  const packDir = expandTilde(config.pack.localRepo, paths.homeDir);
  const branch = config.pack.branch?.trim() || "main";
  const configured = config.pack.remoteUrl?.trim() || "";
  const repoExists = isGitRepo(packDir);
  const hasOrigin = repoExists && gitHasRemote(packDir, "origin");

  if (!configured && !hasOrigin) {
    return {
      ok: false,
      code: "no_remote",
      protocol: "other",
      remoteDisplay: null,
      branch,
      detail: "尚未配置远端规则仓库（remoteUrl / origin）",
      guidance: "请先在「规则来源」配置远端 Git 仓库地址（支持 GitHub、GitLab、Gitea 或自建 Git），再开启推送。",
    };
  }

  if (!repoExists) {
    const resolved = configured ? resolveGitRemote(configured, packDir) : "";
    return {
      ok: false,
      code: "no_repo",
      protocol: configured ? detectRemoteProtocol(configured) : "other",
      remoteDisplay: resolved ? redactRemoteText(resolved) : null,
      branch,
      detail: `本地规则仓库尚未初始化：${packDir}`,
      guidance: "请先完成规则同步或初始化本地规则仓库，再开启推送。",
    };
  }

  const destination = resolveGitRemote(configured || "origin", packDir);
  if (!/[/:\\]/.test(destination) && !gitHasRemote(packDir, destination)) {
    const safeDestination = redactRemoteText(destination);
    return {
      ok: false,
      code: "no_remote",
      protocol: "other",
      remoteDisplay: safeDestination,
      branch,
      detail: `Git 远端未配置：${safeDestination}`,
      guidance: "请先在「规则来源」配置有效的远端 Git 仓库地址，再开启推送。",
    };
  }

  const remoteTarget = remoteDisplayUrl(packDir, destination);
  const protocol = detectRemoteProtocol(remoteTarget);
  const remoteDisplay = redactRemoteText(remoteTarget);
  // AE-03 / 246-R85: derive the diagnostic host from the transport endpoint itself, using the
  // same strict safe-host validator as redactRemoteText. Safe hosts may be named in guidance;
  // malformed/credential-shaped host positions yield null and guidance uses a generic fallback.
  // Neither remoteDisplay nor guidance ever surfaces URL userinfo/tokens/query/fragment bytes.
  const host = protocol === "https" || protocol === "ssh" ? extractHost(remoteTarget) : null;

  const srcRef = refExists(packDir, `refs/heads/${branch}`)
    ? `refs/heads/${branch}`
    : gitHasCommits(packDir)
      ? "HEAD"
      : null;

  if (!srcRef) {
    return {
      ok: false,
      code: "no_commits",
      protocol,
      remoteDisplay,
      branch,
      detail: "本地规则仓库尚无任何提交，无法校验推送",
      guidance: "请先完成规则同步或至少一次提交后再测试推送。",
    };
  }

  const timeoutMs = Math.max(1, opts?.timeoutMs ?? DEFAULT_PUSH_PROBE_TIMEOUT_MS);
  // Classifiers below depend on Git's stable English transport diagnostics.
  const env = { ...nonInteractivePushEnv(opts?.env), LC_ALL: "C" };
  const refspec = `${srcRef}:refs/heads/${branch}`;

  try {
    if (opts?.runPushDryRun) {
      opts.runPushDryRun({ repoDir: packDir, destination, refspec, timeoutMs, env });
    } else {
      runGit(["push", "--dry-run", "--no-verify", "--", destination, refspec], {
        cwd: packDir,
        timeoutMs,
        env,
      });
    }
    return {
      ok: true,
      code: "ok",
      protocol,
      remoteDisplay,
      branch,
      detail: `dry-run 连通与认证校验通过（${remoteDisplay} -> ${branch}）。未更新远端，实际推送仍受服务端规则限制。`,
      guidance: null,
    };
  } catch (error) {
    return classifyPushError(error, {
      protocol,
      remoteDisplay,
      branch,
      host,
      timeoutMs,
    });
  }
}
