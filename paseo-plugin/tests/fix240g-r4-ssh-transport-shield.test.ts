/**
 * 240-G-r4 (R100 终审追加): D4 SSH/Git 传输用户名保护层白名单、authority 边界、
 * 恢复前核查、私有主机首轮/二轮幂等与尾部普通文本保留。全部主机/密钥均为合成或公开示例。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanBridgeDetail, cleanDetail } from "../server/core-lifecycle.ts";

const CLEANERS = [
  ["cleanDetail", (value: string) => cleanDetail(value, [])],
  ["cleanBridgeDetail", (value: string) => cleanBridgeDetail(value, {})],
] as const;

test("240-G-r4 [修复引入1a]: transport userinfo uniformly masked to [REDACTED]@; token/suspected usernames never leak", () => {
  const token = "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  for (const raw of [
    `clone ssh://${token}@github.com/org/repo.git failed`,
    `clone ssh://${token}@gitlab.internal/org/repo.git failed`,
    "clone ssh://deploy@github.com/org/repo.git failed",
    "clone ssh://CANARYUSER@github.com/org/repo.git failed",
  ]) {
    for (const [name, clean] of CLEANERS) {
      const out = clean(raw);
      assert.ok(!out.includes(token), `${name} leaked ghp token username: ${JSON.stringify(out)}`);
      assert.ok(!out.includes("CANARYUSER"), `${name} leaked arbitrary CANARY username: ${JSON.stringify(out)}`);
      assert.ok(!out.includes("deploy@"), `${name} preserved non-whitelisted username: ${JSON.stringify(out)}`);
      assert.ok(out.startsWith("clone ssh://"), `${name} lost scheme prefix: ${JSON.stringify(out)}`);
      assert.ok(out.endsWith(" failed"), `${name} lost trailing ordinary text: ${JSON.stringify(out)}`);
      // 240-G-qwen 必修-2: 无条件幂等断言（删除原 `if (!out.includes("<INTERNAL_HOST>"))` 跳过分支）。
      assert.equal(clean(out), out, `${name} non-whitelisted username cleanup must be idempotent: ${JSON.stringify(out)}`);
    }
  }
  // R141 统一共享母版既有策略: even whitelisted git/hg transport usernames on public hosts render [REDACTED]@.
  for (const raw of [
    "fatal: ssh://git@github.com/team/rules.git failed",
    "clone git://git@github.com/team/rules.git failed",
    "clone ssh://hg@github.com/team/rules.git failed",
    "clone SSH://GIT@github.com/team/rules.git failed",
  ]) {
    const expected = raw.replace(/\/\/[^@/]+@/, "//[REDACTED]@");
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      assert.equal(first, expected, `${name} must mask whitelisted transport username per R141 统一共享母版既有策略: ${raw}`);
      assert.ok(!/\/\/(?:git|hg|GIT)@/.test(first), `${name} restored plaintext transport username: ${JSON.stringify(first)}`);
      assert.equal(clean(first), first, `${name} whitelisted public idempotent: ${raw}`);
    }
  }
});

test("240-G-r4 [修复引入1b]: shield is limited to the raw authority username@ slice; path @/email/token and internal hosts still pass through the shared funnel", () => {
  const token = "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const cases: Array<{ raw: string; forbidden: string[]; expected?: string }> = [
    {
      raw: "ssh://git@github.com/org/alice@example.com/repo.git",
      forbidden: ["alice@example.com", "/org/alice", token],
    },
    {
      raw: "ssh://git@gitlab.internal/org/alice@example.com/repo.git",
      forbidden: ["gitlab.internal", "alice@example.com", "/org/alice"],
    },
    {
      raw: "ssh://git@10.0.0.1/team/alice@example.com/repo.git",
      forbidden: ["10.0.0.1", "alice@example.com", "/team/alice"],
    },
    {
      raw: "ssh://git@github.com/org/ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789@x/repo.git",
      forbidden: [token, "ghp_", "x/repo.git"],
    },
    {
      raw: "ssh://git@gitlab.internal/org/ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/repo.git",
      forbidden: ["gitlab.internal", token, "ghp_", "/org/ghp_"],
      expected: "ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏]",
    },
    {
      raw: "ssh://git@10.0.0.1/private/team/ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/repo.git",
      forbidden: ["10.0.0.1", token, "ghp_", "/private/team"],
    },
  ];
  for (const { raw, forbidden, expected } of cases) {
    for (const [name, clean] of CLEANERS) {
      const out = clean(raw);
      for (const fragment of forbidden) {
        assert.ok(!out.includes(fragment), `${name} leaked ${JSON.stringify(fragment)} from ${JSON.stringify(raw)}: ${JSON.stringify(out)}`);
      }
      if (expected !== undefined) assert.equal(out, expected, `${name} internal token-path output for ${JSON.stringify(raw)}`);
      assert.equal(clean(out), out, `${name} path redaction must be idempotent for ${JSON.stringify(raw)} -> ${JSON.stringify(out)}`);
    }
  }
});

test("240-G-r4 [修复引入1c]: private-host SSH redaction is idempotent and preserves trailing ordinary text failed across hosts/IPs/private paths", () => {
  const cases: Array<{ raw: string; expected: string; forbidden: string[] }> = [
    {
      raw: "fatal: ssh://git@gitlab.internal/team/rules.git failed",
      expected: "fatal: ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["gitlab.internal", "git@", "/team/rules.git"],
    },
    {
      raw: "fatal: ssh://git@10.0.0.1/team/rules.git failed",
      expected: "fatal: ssh://[REDACTED]@<IP>[路径已隐藏] failed",
      forbidden: ["10.0.0.1", "git@", "/team/rules.git"],
    },
    {
      raw: "fatal: ssh://git@192.168.1.10/team/rules.git failed",
      expected: "fatal: ssh://[REDACTED]@<IP>[路径已隐藏] failed",
      forbidden: ["192.168.1.10", "git@", "/team/rules.git"],
    },
    {
      raw: "fatal: ssh://git@internal.corp/private/team/rules.git failed",
      expected: "fatal: ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed",
      forbidden: ["internal.corp", "git@", "/private/team"],
    },
    {
      raw: "fatal: ssh://git@127.0.0.1/home/alice/private/rules.git failed",
      // Shared master normalizes the home-class path under /home to "~" after masking the IP.
      // 240-G-qwen r2: 私网终态整体隐藏 host+path（含 home 私径），不再经母版归一为 ~。
      expected: "fatal: ssh://[REDACTED]@<IP>[路径已隐藏] failed",
      forbidden: ["127.0.0.1", "git@", "/home/alice"],
    },
    {
      raw: "git clone ssh://git@10.20.30.40/private/path/repo.git failed",
      expected: "git clone ssh://[REDACTED]@<IP>[路径已隐藏] failed",
      forbidden: ["10.20.30.40", "git@", "/private/path"],
    },
  ];
  for (const { raw, expected, forbidden } of cases) {
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      for (const fragment of forbidden) {
        assert.ok(!first.includes(fragment), `${name} first pass leaked ${JSON.stringify(fragment)} for ${JSON.stringify(raw)}: ${JSON.stringify(first)}`);
      }
      assert.equal(first, expected, `${name} first pass output for ${JSON.stringify(raw)}`);
      assert.ok(first.endsWith(" failed"), `${name} lost trailing ' failed' for ${JSON.stringify(raw)}: ${JSON.stringify(first)}`);
      const second = clean(first);
      assert.equal(second, first, `${name} second pass must equal first pass for ${JSON.stringify(raw)}: first=${JSON.stringify(first)} second=${JSON.stringify(second)}`);
    }
  }
});
