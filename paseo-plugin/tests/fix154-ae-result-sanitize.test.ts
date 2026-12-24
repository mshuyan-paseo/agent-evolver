/**
 * fix-154 AE-01/02/03 regression contracts at the real RPC boundary:
 *  - the same script fields are classified under tool.scripts[] and scripts[];
 *  - approval prose is redacted content, never an 800-char / spawn-filtered error;
 *  - rollback tags and legacy review paths returned to the client stay functional;
 *  - SCP-shaped push-check output keeps its host through plugin re-redaction.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { sanitizeForRpc } from "../server/result-sanitize.ts";

const HOME = "C:/Users/demo/.agent-evolver";
const CLI = HOME + "/bin/evolver.js";
const OPTS = { cliPath: CLI, evolverHome: HOME };
const ISO = "2026-12-23T00:00:00.000Z";
const LONG_SCRIPT_ID = "playwright-cli-launch-persistent-context";
const SHA = "a".repeat(64);
const TOKEN = "ghp_" + "A1b2C3d4E5f6G7h8I9j0".repeat(2);

const PROSE_PREFIX = "启动外部程序时使用 spawn( 数组参数，禁止拼接 shell；";
const PROSE_TAIL = "【审批正文尾部标记】";
/** Exactly 1068 UTF-16 code units, starts on a spawn( line, and ends with a tail marker. */
const LONG_APPROVAL_TEXT = PROSE_PREFIX + "规".repeat(1068 - PROSE_PREFIX.length - PROSE_TAIL.length) + PROSE_TAIL;
assert.equal(LONG_APPROVAL_TEXT.length, 1068);

// Long enough that cutting at the 800-char error cap would remove the tail marker. Secrets
// sit before the prose tail; the private path sits at the very end because the shared path
// scanner may consume trailing text after an unquoted absolute path.
const SENSITIVE_PROSE = "启动外部程序时使用 spawn( 数组参数并核对凭据 " + TOKEN + " password=fixturePasswordSecret；随后保留完整正文。 " +
  "说明".repeat(500) + "【完整尾部标记】 私有示例 " + HOME + "/private/reviews/secret-plan.md";

const PROSE_FIELDS = ["title", "playbook", "trigger", "actionText", "antiPattern", "selfCheck", "demotedGuidance"] as const;

function script(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id, title: "打开页面", file: "scripts/open-page.mjs", runtime: "node", platforms: ["windows"],
    sideEffect: "read-only" as const, requiresAuth: false, verified: true as const, status: "active" as const,
    summary: "打开指定地址并输出页面标题", parameters: [{ name: "url", description: "页面地址", required: true }],
    usage: "node open-page.mjs <url>", ...overrides,
  };
}

test("AE-01 real sanitizeForRpc keeps every functional script field under tool.scripts[] and scripts[]", () => {
  const dangerous = {
    title: "打开页面 " + HOME + "/private/browser-profile",
    file: "scripts/playwright-cli-launch-persistent-context.mjs",
    runtime: "playwright-cli-launch-persistent-context",
    parameters: [{ name: "playwright-cli-launch-persistent-profile", description: "参数 " + TOKEN, default: "profile " + HOME + "/private/default" }],
    usage: "启动说明 spawn( 使用数组参数；私有示例 " + HOME + "/private/profile 与 " + TOKEN + "；" + "用法正文".repeat(260),
  };
  const scripts = [script("list-tabs"), script(LONG_SCRIPT_ID, { status: "disabled", requiresAuth: true, sideEffect: "write", ...dangerous })];
  assert.equal(LONG_SCRIPT_ID.length, 40);
  assert.match(LONG_SCRIPT_ID, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  const raw = {
    ok: true, mode: "detail",
    tool: { schemaVersion: 1, id: "playwright-cli", name: "Playwright CLI", category: "browser", summary: "浏览器自动化", status: "active", platforms: ["windows"], fingerprints: { executables: ["playwright"] }, notFor: ["不是接口压测工具"], scripts, updatedAt: ISO },
    playbook: "# 手册\n\n" + "手册正文".repeat(260),
    scripts: scripts.map(item => ({ ...item, authNote: "有副作用脚本，使用前必须确认在当前会话授权范围内" })),
    hostStatuses: [{ hostId: "office-pc", displayName: "公司台式机", hasEvolver: true, status: "preferred" }],
  };
  const out = sanitizeForRpc("evolver.tool-library", raw, OPTS);
  for (const [label, rows] of [["tool.scripts[]", out.tool.scripts], ["scripts[]", out.scripts]] as const) {
    const row = rows[1];
    assert.equal(row.id, LONG_SCRIPT_ID, label + ".id must survive");
    assert.equal(row.file, dangerous.file, label + ".file must survive");
    assert.equal(row.runtime, dangerous.runtime, label + ".runtime must survive");
    assert.deepEqual(row.platforms, ["windows"], label + ".platforms must survive");
    assert.equal(row.sideEffect, "write", label + ".sideEffect must survive");
    assert.equal(row.requiresAuth, true, label + ".requiresAuth must survive");
    assert.equal(row.verified, true, label + ".verified must survive");
    assert.equal(row.status, "disabled", label + ".status must survive");
    assert.equal(row.parameters[0].name, "playwright-cli-launch-persistent-profile", label + ".parameters[].name must survive");
    // Display/auth fields and content still use their redaction policies.
    assert.ok(!String(row.title).includes(HOME), label + ".title must be redacted");
    assert.ok(!String(row.parameters[0].description).includes(TOKEN), label + ".parameter description must be redacted");
    assert.ok(!String(row.usage).includes(HOME) && !String(row.usage).includes(TOKEN), label + ".usage must still be redacted");
    assert.ok(String(row.usage).includes("启动说明 spawn( 使用数组参数"), label + ".usage content must survive without spawn filtering");
    assert.ok(String(row.usage).length > 800, label + ".usage content must not be capped");
  }
  assert.ok(!out.playbook.includes(HOME), "playbook content remains redacted");
  assert.ok(!JSON.stringify(out).includes(TOKEN), "no display copy may leak the token");
  // The exact values the modal sends as scriptId for toggle/delete are the original id.
  assert.equal(out.tool.scripts[1].id, LONG_SCRIPT_ID);
  assert.equal(out.scripts[1].id, LONG_SCRIPT_ID);
});

test("AE-02 evolver.inspect approval prose is redacted content without 800-char truncation or spawn replacement", () => {
  const change = { action: "update", id: "P-001-01", domain: "general", targetMistakeClass: "proc" } as Record<string, unknown>;
  for (const field of PROSE_FIELDS) change[field] = LONG_APPROVAL_TEXT;
  const raw = {
    ok: true, version: "1.2.0", remoteUrl: null, branch: "main",
    pendingReviews: [{
      schemaVersion: 1, date: "2026-12-23", createdAt: ISO, version: "1.3.0", summary: LONG_APPROVAL_TEXT, repoDir: HOME + "/pack",
      reviewArtifactPath: HOME + "/private/reviews/v1.3.0.json", contentSha256: SHA, baseVersion: "1.2.0",
      proposal: {
        principleChanges: [change],
        changelogBullets: [LONG_APPROVAL_TEXT],
        reportHighlights: [LONG_APPROVAL_TEXT],
      },
    }],
  };
  const out = sanitizeForRpc("evolver.inspect", raw, OPTS);
  const review = out.pendingReviews[0]!;
  const changeOut = review.proposal.principleChanges[0] as unknown as Record<string, string>;
  assert.equal(review.summary, LONG_APPROVAL_TEXT, "review summary must stay complete");
  for (const field of PROSE_FIELDS) assert.equal(changeOut[field], LONG_APPROVAL_TEXT, "principleChanges[].' + field + ' must stay complete");
  assert.deepEqual(review.proposal.changelogBullets, [LONG_APPROVAL_TEXT]);
  assert.deepEqual(review.proposal.reportHighlights, [LONG_APPROVAL_TEXT]);
  assert.equal(review.reviewArtifactPath, HOME + "/private/reviews/v1.3.0.json");
  assert.equal(review.contentSha256, SHA);

  const sensitive = { ...change };
  for (const field of PROSE_FIELDS) sensitive[field] = SENSITIVE_PROSE;
  const dirty = sanitizeForRpc("evolver.inspect", {
    ...raw,
    pendingReviews: [{ ...raw.pendingReviews[0], summary: SENSITIVE_PROSE, proposal: { ...raw.pendingReviews[0]!.proposal, principleChanges: [sensitive], changelogBullets: [SENSITIVE_PROSE], reportHighlights: [SENSITIVE_PROSE] } }],
  }, OPTS);
  const dirtyReview = dirty.pendingReviews[0]!;
  assert.ok(!dirtyReview.summary.includes(TOKEN) && !dirtyReview.summary.includes("fixturePasswordSecret") && !dirtyReview.summary.includes(HOME), "summary is still redacted");
  assert.ok(dirtyReview.summary.includes("启动外部程序时使用 spawn( 数组参数"), "redacted summary keeps legitimate prose");
  assert.ok(dirtyReview.summary.includes("【完整尾部标记】") && dirtyReview.summary.length > 800, "redacted summary is not truncated");
  for (const field of PROSE_FIELDS) {
    const value = (dirtyReview.proposal.principleChanges[0] as unknown as Record<string, string>)[field]!;
    assert.ok(!value.includes(TOKEN), field + " must not expose the token");
    assert.ok(!value.includes("fixturePasswordSecret"), field + " must not expose the password");
    assert.ok(!value.includes(HOME), field + " must not expose the private path");
    assert.ok(value.includes("【完整尾部标记】") && value.length > 800, field + " must keep the complete prose");
  }
  for (const value of [...dirtyReview.proposal.changelogBullets, ...dirtyReview.proposal.reportHighlights]) {
    assert.ok(!value.includes(TOKEN) && !value.includes("fixturePasswordSecret") && !value.includes(HOME));
    assert.ok(value.includes("【完整尾部标记】") && value.length > 800);
  }
});

test("AE-02 evolver.project review summaries and titles are complete redacted content", () => {
  const pathReview = HOME + "/private/projects/proj-1/reviews/v1.3.0.json";
  const review = {
    reviewArtifactPath: pathReview, version: "1.3.0", createdAt: ISO, summary: LONG_APPROVAL_TEXT,
    principles: [{ id: "PP-001-01", action: "update", title: LONG_APPROVAL_TEXT }],
    contentSha256: SHA, baseVersion: "1.2.0", failedSources: [{ source: "claude", error: "采集失败" }],
  };
  const raw = {
    ok: true, data: {
      project: { id: "proj-1", name: "示例项目", rootPath: "C:/work/demo-project", enabled: true, publishMode: "review" },
      snapshots: ["v1.2.3"], pendingReviews: [review], pendingReviewsCount: 1,
      reviewSummaries: [{
        path: pathReview, summary: LONG_APPROVAL_TEXT, version: "1.3.0",
        principles: [{ id: "PP-001-01", action: "update", title: LONG_APPROVAL_TEXT }],
        contentSha256: SHA, baseVersion: "1.2.0", failedSources: [{ source: "claude", error: "采集失败" }],
      }],
      latestScorecard: null, charter: "# 项目章程",
    }, message: "项目详情已读取", error: null,
  };
  const out = sanitizeForRpc("evolver.project", raw, OPTS);
  const data = out.data as any;
  assert.equal(data.pendingReviews[0].summary, LONG_APPROVAL_TEXT);
  assert.equal(data.pendingReviews[0].principles[0].title, LONG_APPROVAL_TEXT);
  assert.equal(data.reviewSummaries[0].summary, LONG_APPROVAL_TEXT);
  assert.equal(data.reviewSummaries[0].principles[0].title, LONG_APPROVAL_TEXT);
  assert.equal(data.reviewSummaries[0].path, pathReview);
  assert.equal(data.reviewSummaries[0].contentSha256, SHA);

  const dirtyReview = {
    ...review, summary: SENSITIVE_PROSE,
    principles: [{ id: "PP-001-01", action: "update", title: SENSITIVE_PROSE }],
  };
  const dirty = sanitizeForRpc("evolver.project", {
    ...raw,
    data: { ...raw.data, pendingReviews: [dirtyReview], reviewSummaries: [{ ...raw.data.reviewSummaries[0], summary: SENSITIVE_PROSE, principles: dirtyReview.principles }] },
  }, OPTS);
  const dirtyData = dirty.data as any;
  for (const value of [
    dirtyData.pendingReviews[0].summary, dirtyData.pendingReviews[0].principles[0].title,
    dirtyData.reviewSummaries[0].summary, dirtyData.reviewSummaries[0].principles[0].title,
  ]) {
    assert.ok(!value.includes(TOKEN) && !value.includes("fixturePasswordSecret") && !value.includes(HOME));
    assert.ok(value.includes("启动外部程序时使用 spawn( 数组参数"), "project approval prose must not be spawn-filtered");
    assert.ok(value.includes("【完整尾部标记】") && value.length > 800, "project approval prose must not be truncated");
  }
});

test("sweep: evolver.project keeps rollback snapshot tags and legacy review artifact paths for round trips", () => {
  // listProjectSnapshots accepts /^v\d+\.\d+\.\d+$/; a long numeric release is still a real tag
  // shape that the generic long-secret heuristic would otherwise redact to [REDACTED].
  const longTag = "v" + "1".repeat(32) + ".0.0";
  assert.match(longTag, /^v\d+\.\d+\.\d+$/);
  const legacyPath = HOME + "/private/projects/proj-1/reviews/v1.3.0.json";
  const raw = { ok: true, data: { project: { id: "proj-1", rootPath: "C:/work/demo-project" }, snapshots: ["v1.2.3", longTag], pendingReviews: [legacyPath], reviewSummaries: [] }, message: "项目详情已读取", error: null };
  const out = sanitizeForRpc("evolver.project", raw, OPTS);
  const data = out.data as any;
  assert.deepEqual(data.snapshots, ["v1.2.3", longTag]);
  assert.deepEqual(data.pendingReviews, [legacyPath]);
  // The UI sends snapshots straight back as rollback/restore tags.
  assert.equal([...data.snapshots].reverse()[0], longTag);
});

test("229-1 U7 SCP-shaped push-check host-only output keeps its host through plugin re-redaction", () => {
  // push-check now emits ONLY the structured host token; the old `***@github.com:org/repo.git`
  // shape is gone. Re-redacting the real host-only display value must keep it byte-identical.
  const remoteDisplay = "github.com";
  const guidance = "当前仓库缺少可用的非交互 SSH 认证。请在 github.com 配置本机 SSH 公钥（或为该仓库添加有写入权限的 Deploy Key）。";
  const result = {
    ok: false, code: "auth_required", protocol: "ssh", remoteDisplay, branch: "main",
    detail: "无交互 Git 推送认证未就绪（" + remoteDisplay + "）。password=fixturePasswordSecret " + HOME + "/private/push.log",
    guidance,
  };
  const push = sanitizeForRpc("evolver.push-check", { ok: false, result, error: result.detail }, OPTS);
  assert.equal(push.result!.remoteDisplay, remoteDisplay, "the SCP host must survive the plugin boundary");
  assert.equal(push.result!.guidance, guidance, "host-specific guidance must survive");
  assert.ok(push.result!.detail.includes("github.com"));
  assert.ok(!push.result!.remoteDisplay!.includes("@") && !push.result!.remoteDisplay!.includes("org/repo"), "no username/path in SCP display");
  assert.ok(!push.result!.detail.includes("fixturePasswordSecret") && !push.result!.detail.includes(HOME), "other secrets in the same detail are still masked");

  const cred = sanitizeForRpc("evolver.credentials", { ok: false, pushCheck: result, error: result.detail }, OPTS);
  assert.equal(cred.pushCheck!.remoteDisplay, remoteDisplay);
  assert.equal(cred.pushCheck!.guidance, guidance);
  assert.ok(!String(cred.error).includes("fixturePasswordSecret") && !String(cred.error).includes(HOME));
});
