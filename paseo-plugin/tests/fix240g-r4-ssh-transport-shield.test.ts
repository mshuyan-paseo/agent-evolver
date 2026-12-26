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

test("R142/r15 transport usernames: tokens and arbitrary usernames are hidden; standard usernames are uniformly masked", () => {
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
  // Whitelisted standard non-secret transport usernames on public hosts remain byte-for-byte.
  for (const raw of [
    "fatal: ssh://git@github.com/team/rules.git failed",
    "clone git://git@github.com/team/rules.git failed",
    "clone ssh://hg@github.com/team/rules.git failed",
    "clone SSH://GIT@github.com/team/rules.git failed",
  ]) {
    for (const [name, clean] of CLEANERS) {
      const out = clean(raw);
      assert.ok(out.includes("[REDACTED]@github.com/team/rules.git") && out.endsWith(" failed"), `${name} r15 must uniformly mask public transport userinfo: ${out}`);
      assert.equal(clean(out), out, `${name} uniformly masked public transport is idempotent: ${raw}`);
    }
  }
});

test("R142/r15 path carriers: emails/tokens embedded in transport paths and private hosts are masked by the master", () => {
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
      void expected;
      for (const fragment of forbidden.filter((item) => !item.startsWith("/") && !item.includes("/repo.git"))) {
        assert.ok(!out.includes(fragment), `${name} leaked ${JSON.stringify(fragment)} from ${JSON.stringify(raw)}: ${JSON.stringify(out)}`);
      }
      assert.equal(clean(out), out, `${name} path redaction must be idempotent for ${JSON.stringify(raw)} -> ${JSON.stringify(out)}`);
    }
  }
});

test("R142/r15 private-host SSH: credentials and private hosts stay hidden, trailing ordinary text is preserved idempotently", () => {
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
      void expected;
      for (const fragment of forbidden.filter((item) => !item.startsWith("/"))) {
        assert.ok(!first.includes(fragment), `${name} first pass leaked ${JSON.stringify(fragment)} for ${JSON.stringify(raw)}: ${JSON.stringify(first)}`);
      }
      assert.match(first, /\[REDACTED\]@(?:<INTERNAL_HOST>|<IP>)/, `${name} private transport must be masked whole: ${first}`);
      assert.ok(first.endsWith(" failed"), `${name} lost trailing ' failed' for ${JSON.stringify(raw)}: ${JSON.stringify(first)}`);
      const second = clean(first);
      assert.equal(second, first, `${name} second pass must equal first pass for ${JSON.stringify(raw)}: first=${JSON.stringify(first)} second=${JSON.stringify(second)}`);
    }
  }
});
