/**
 * R142 r4 (242-AE-r142 升级接手)：用统一线性区域扫描 + O(n) 引号开合状态一次性根治 4 项阻断。
 *  ① 密码内裸 `"}` / `"]` / `",` / `" }` + 空格后缀：只有真正闭合外层开引号才截断，完整脱敏且二遍幂等；
 *  ② 真实 JSON 外壳：到达匹配未转义闭合引号严格截断，绝不跨字段吞并非 @ 邻字段；r5 起删除 JSON "@..."
 *     停车还原机制，以裸 @mention 开头的 JSON 值由共享母版 fail-closed 遮蔽，绝不恢复高危凭据明文；
 *  ③ 完整合法凭据 URL（宿主+路径/端口/查询）后紧跟空白 + 独立 `@scope/pkg`/`@host/path`/邮箱/次行 @mention
 *     绝不被贪心末 @ 吞并；真正的多 @ 密码仍整段隐藏零泄露；
 *  ④ 纯 TAB/空格密码仍属带凭据 URL，隐藏用户名，9 协议 × 公/私网二遍严格幂等。
 * 全部主机、用户名与口令均为合成哨兵或公开示例。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanBridgeDetail, cleanDetail } from "../server/core-lifecycle.ts";

const CLEANERS = [
  ["cleanDetail", (value: string) => cleanDetail(value, [])],
  ["cleanBridgeDetail", (value: string) => cleanBridgeDetail(value, {})],
] as const;
const VCS = ["ssh", "git", "git+ssh", "ssh+git"] as const;
const ALL = ["ssh", "git", "git+ssh", "ssh+git", "http", "https", "ws", "wss", "ftp"] as const;
const PUBLIC_TERMINAL = (scheme: string) => `${scheme}://github.com/org/repo.git`;
const PRIVATE_TERMINAL = (scheme: string) => `${scheme}://[REDACTED]@<INTERNAL_HOST>[路径已隐藏]`;

test("R142 r4 ①: bare quote+structural password with space suffix is fully masked and strictly idempotent (no enclosing JSON open quote)", () => {
  const shapes = [
    ['dquote-brace', 'CANARY"}SECRET TAIL'],
    ['dquote-bracket', 'CANARY"]SECRET TAIL'],
    ['dquote-comma', 'CANARY",SECRET TAIL'],
    ['dquote-space-brace', 'CANARY" }SECRET TAIL'],
    ['dquote-tab', 'CANARY"}\tSECRET TAIL'],
  ] as const;
  let n = 0;
  for (const scheme of ALL) {
    for (const [label, password] of shapes) {
      for (const [host, expectedBase] of [
        ["github.com", PUBLIC_TERMINAL(scheme)],
        ["gitlab.internal", PRIVATE_TERMINAL(scheme)],
      ] as const) {
        const raw = `fatal: ${scheme}://user.name:${password}@${host}/org/repo.git failed`;
        const expected = `fatal: ${expectedBase} failed`;
        for (const [name, clean] of CLEANERS) {
          const tag = `${name} [${scheme}|${label}|${host}]`;
          const first = clean(raw);
          for (const fragment of ["CANARY", "SECRET", "TAIL", "user.name"]) {
            assert.ok(!first.includes(fragment), `${tag} leaked ${JSON.stringify(fragment)}: ${JSON.stringify(first)}`);
          }
          if (host === "gitlab.internal") assert.ok(!first.includes(host), `${tag} leaked private host: ${JSON.stringify(first)}`);
          assert.equal(first, expected, `${tag} first pass`);
          assert.equal(clean(first), first, `${tag} must be strictly idempotent`);
        }
        n += 1;
      }
    }
  }
  assert.ok(n >= 90, `quote+structural matrix coverage ${n}`);
  // closing quote directly before @host must also be idempotent (no second-pass drift)
  for (const scheme of VCS) {
    const raw = `${scheme}://user.name:CANARY"}SECRET"@github.com/org/repo.git`;
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      assert.ok(!first.includes("CANARY") && !first.includes("SECRET") && !first.includes("user.name"), `${name} [${scheme}] quote-before-at leaked: ${JSON.stringify(first)}`);
      assert.equal(clean(first), first, `${name} [${scheme}] quote-before-at must be idempotent: first=${JSON.stringify(first)} second=${JSON.stringify(clean(first))}`);
    }
  }
});

test("R142 r4 ② (r5 contract): real JSON string shell truncates at the matching closing quote; JSON @-mention values are fail-closed masked, never parking-restored", () => {
  for (const scheme of ALL) {
    // Adjacent non-credential field without a bare @ stays intact: the shell stops at the closing
    // quote and never collapses the next key/value.
    const raw = `{"error":"clone ${scheme}://user:pass@github.com/org/repo.git failed","next":"keep"}`;
    for (const [name, clean] of CLEANERS) {
      const tag = `${name} [${scheme}]`;
      const first = clean(raw);
      let parsed: { error?: string; next?: string };
      assert.doesNotThrow(() => { parsed = JSON.parse(first) as { error?: string; next?: string }; }, `${tag} must stay valid JSON: ${JSON.stringify(first)}`);
      assert.equal(parsed!.error, `clone ${PUBLIC_TERMINAL(scheme)} failed`, `${tag} error field terminal`);
      assert.equal(parsed!.next, "keep", `${tag} adjacent field must be preserved: ${JSON.stringify(first)}`);
      assert.ok(!first.includes("user:pass") && !first.includes(":pass@"), `${tag} leaked credential: ${JSON.stringify(first)}`);
      assert.equal(clean(first), first, `${tag} must stay idempotent`);
    }
  }
  // JSON.stringify of a compound-quote password: escaped inner quotes must not truncate early nor cross fields.
  for (const scheme of VCS) {
    const url = `${scheme}://user.name:CANARY"SECRET TAIL@github.com/org/repo.git`;
    const raw = JSON.stringify({ error: `clone ${url} failed`, next: "keep" });
    for (const [name, clean] of CLEANERS) {
      const tag = `${name} [${scheme}|compound-json]`;
      const first = clean(raw);
      let parsed: { error?: string; next?: string };
      assert.doesNotThrow(() => { parsed = JSON.parse(first) as { error?: string; next?: string }; }, `${tag} must stay valid JSON: ${JSON.stringify(first)}`);
      assert.equal(parsed!.error, `clone ${PUBLIC_TERMINAL(scheme)} failed`, `${tag} error terminal`);
      assert.equal(parsed!.next, "keep", `${tag} adjacent field preserved`);
      for (const fragment of ["CANARY", "SECRET", "TAIL", "user.name"]) {
        assert.ok(!first.includes(fragment), `${tag} leaked ${JSON.stringify(fragment)}: ${JSON.stringify(first)}`);
      }
      assert.equal(clean(first), first, `${tag} must stay idempotent`);
    }
  }
  // R142 r5 修复引入#1: the r4 parking/restore mechanism is removed. A JSON value beginning with a
  // bare @mention is fail-closed masked by the shared master (the whole @ span collapses); no
  // credential plaintext may survive and the masked output stays a fixed point.
  for (const scheme of ALL) {
    const raw = `{"error":"clone ${scheme}://user:pass@github.com/org/repo.git failed","note":"@scope/pkg"}`;
    for (const [name, clean] of CLEANERS) {
      const tag = `${name} [${scheme}|at-note-fail-closed]`;
      const first = clean(raw);
      assert.ok(!first.includes("user:pass") && !first.includes(":pass@"), `${tag} leaked credential: ${JSON.stringify(first)}`);
      assert.ok(!first.includes("@scope/pkg"), `${tag} JSON @mention must not be parking-restored: ${JSON.stringify(first)}`);
      assert.ok(first.includes("[邮箱已隐藏]"), `${tag} shared master must fail-closed mask the @ span: ${JSON.stringify(first)}`);
      assert.equal(clean(first), first, `${tag} must stay idempotent`);
    }
  }
});

test("R142 r4 ③: a complete credential URL followed by whitespace + independent prose/@scope/@host/email is never over-merged", () => {
  const proseCases: Array<{ raw: string; keep: string[]; scheme: string }> = [
    { raw: "https://user:pass@api.example.com/v1/path @evil.example/foo", keep: ["api.example.com/v1/path"], scheme: "https" },
    { raw: "ssh://user:pass@github.com/org/repo.git mention @scope/pkg in docs", keep: ["github.com/org/repo.git", "@scope/pkg"], scheme: "ssh" },
    { raw: "ssh://user:pass@github.com/org/repo.git\n@scope/pkg", keep: ["github.com/org/repo.git", "@scope/pkg"], scheme: "ssh" },
    { raw: "https://user:pass@api.example.com/v1/path alice@example.com/path", keep: ["api.example.com/v1/path"], scheme: "https" },
    { raw: "git://user:pass@gitlab.example.com/org/repo.git mention @scope/pkg", keep: ["gitlab.example.com/org/repo.git", "@scope/pkg"], scheme: "git" },
  ];
  for (const { raw, keep } of proseCases) {
    for (const [name, clean] of CLEANERS) {
      const tag = `${name} [${raw.slice(0, 30)}]`;
      const first = clean(raw);
      for (const k of keep) assert.ok(first.includes(k), `${tag} must preserve ${JSON.stringify(k)}: ${JSON.stringify(first)}`);
      assert.ok(!first.includes("user:pass") && !first.includes(":pass@"), `${tag} leaked credential: ${JSON.stringify(first)}`);
      assert.equal(clean(first), first, `${tag} must stay idempotent: first=${JSON.stringify(first)} second=${JSON.stringify(clean(first))}`);
    }
  }
  // True multi-@ passwords must STILL merge to the farthest real host with zero leak.
  for (const scheme of ALL) {
    for (const [host, expectedBase] of [
      ["github.com", PUBLIC_TERMINAL(scheme)],
      ["gitlab.internal", PRIVATE_TERMINAL(scheme)],
    ] as const) {
      const raw = `fatal: ${scheme}://user.name:CANARY@evil.example/SECRET TAIL@${host}/org/repo.git failed`;
      for (const [name, clean] of CLEANERS) {
        const tag = `${name} [${scheme}|${host}|true-multi-at]`;
        const first = clean(raw);
        for (const fragment of ["CANARY", "SECRET", "TAIL", "user.name", "evil.example"]) {
          assert.ok(!first.includes(fragment), `${tag} leaked ${JSON.stringify(fragment)}: ${JSON.stringify(first)}`);
        }
        assert.equal(first, `fatal: ${expectedBase} failed`, `${tag} must merge to farthest host`);
        assert.equal(clean(first), first, `${tag} must stay idempotent`);
      }
    }
  }
});

test("R142 r4 ④: pure TAB/space passwords remain credentials, hide the username, and are strictly idempotent across nine protocols", () => {
  let n = 0;
  for (const scheme of VCS) {
    for (const [pwdLabel, password] of [["tab", "\t"], ["space", " "]] as const) {
      for (const [host, expectedBase] of [
        ["github.com", PUBLIC_TERMINAL(scheme)],
        ["gitlab.internal", PRIVATE_TERMINAL(scheme)],
      ] as const) {
        const raw = `${scheme}://user.name:${password}@${host}/org/repo.git`;
        for (const [name, clean] of CLEANERS) {
          const tag = `${name} [${scheme}|${pwdLabel}|${host}]`;
          const first = clean(raw);
          assert.ok(!first.includes("user.name"), `${tag} leaked username: ${JSON.stringify(first)}`);
          assert.equal(first, expectedBase, `${tag} first pass`);
          assert.equal(clean(first), first, `${tag} must be strictly idempotent`);
        }
        n += 1;
      }
    }
  }
  assert.ok(n >= 16, `TAB/space-only matrix coverage ${n}`);
  // nine protocols public/private credential URLs must all be strictly two-pass idempotent
  for (const scheme of ALL) {
    for (const [host, expectedBase] of [
      ["github.com", PUBLIC_TERMINAL(scheme)],
      ["gitlab.internal", PRIVATE_TERMINAL(scheme)],
    ] as const) {
      const raw = `${scheme}://user.name:\tCANARY@${host}/org/repo.git`;
      for (const [name, clean] of CLEANERS) {
        const tag = `${name} [${scheme}|${host}|tab-pwd-idem]`;
        const first = clean(raw);
        assert.ok(!first.includes("CANARY") && !first.includes("user.name"), `${tag} leaked: ${JSON.stringify(first)}`);
        assert.equal(first, expectedBase, `${tag} terminal`);
        assert.equal(clean(first), first, `${tag} must be strictly idempotent: first=${JSON.stringify(first)} second=${JSON.stringify(clean(first))}`);
      }
    }
  }
});

test("R142 r4 supplement rule 1: outer JSON quote boundary uses only scheme:// left context; paired password-internal quotes never truncate a bare URL", () => {
  // Bare URL with paired password-internal quotes followed by a structural char must NOT truncate at
  // the second quote; the whole credential masks to the real host and stays strictly idempotent.
  const paired = [
    ['paired-comma', 'user:"CANARY",SECRET'],
    ['paired-brace', 'user:"CANARY"}SECRET'],
    ['paired-bracket', 'user:"CANARY"]SECRET'],
    ['paired-space', 'user:"CANARY" SECRET'],
    ['paired-tab', 'user:"CANARY"\tSECRET'],
  ] as const;
  for (const scheme of ALL) {
    for (const [label, userinfo] of paired) {
      for (const [host, expectedBase] of [
        ["github.com", PUBLIC_TERMINAL(scheme)],
        ["gitlab.internal", PRIVATE_TERMINAL(scheme)],
      ] as const) {
        const raw = `fatal: ${scheme}://${userinfo}@${host}/org/repo.git failed`;
        for (const [name, clean] of CLEANERS) {
          const tag = `${name} [${scheme}|${label}|${host}]`;
          const first = clean(raw);
          for (const fragment of ["CANARY", "SECRET", "user.name", "user:"]) {
            assert.ok(!first.includes(fragment), `${tag} leaked ${JSON.stringify(fragment)}: ${JSON.stringify(first)}`);
          }
          assert.equal(first, `fatal: ${expectedBase} failed`, `${tag} first pass`);
          assert.equal(clean(first), first, `${tag} must be strictly idempotent`);
        }
      }
    }
  }
  // Positive: a real outer JSON string shell still truncates at its matching closing quote and keeps
  // adjacent fields (the boundary is decided by the REAL JSON value opening quote to the LEFT of
  // scheme://; r5 tightened it to genuine `"<key>":` / `[\[,]` value positions).
  for (const scheme of ALL) {
    const raw = `{"error":"clone ${scheme}://user:pass@github.com/org/repo.git failed","next":"keep"}`;
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      const parsed = JSON.parse(first) as { error?: string; next?: string };
      assert.equal(parsed.error, `clone ${PUBLIC_TERMINAL(scheme)} failed`, `${name} [${scheme}] JSON shell error terminal`);
      assert.equal(parsed.next, "keep", `${name} [${scheme}] JSON shell adjacent field preserved`);
      assert.equal(clean(first), first, `${name} [${scheme}] JSON shell idempotent`);
    }
  }
});

test("R142 r4 supplement rule 2: password first char [ or { is not a structural boundary", () => {
  const forms = [
    ['bracket-space', '[ CANARY SECRET'],
    ['brace-space', '{ CANARY SECRET'],
    ['double-bracket', '[[CANARY SECRET'],
    ['brace-tab', '{\tCANARY SECRET'],
    ['bracket-newline', '[\nCANARY SECRET'],
  ] as const;
  for (const scheme of ALL) {
    for (const [label, password] of forms) {
      for (const [host, expectedBase] of [
        ["github.com", PUBLIC_TERMINAL(scheme)],
        ["gitlab.internal", PRIVATE_TERMINAL(scheme)],
      ] as const) {
        const raw = `fatal: ${scheme}://user.name:${password}@${host}/org/repo.git failed`;
        for (const [name, clean] of CLEANERS) {
          const tag = `${name} [${scheme}|${label}|${host}]`;
          const first = clean(raw);
          for (const fragment of ["CANARY", "SECRET", "user.name"]) {
            assert.ok(!first.includes(fragment), `${tag} leaked ${JSON.stringify(fragment)}: ${JSON.stringify(first)}`);
          }
          assert.equal(first, `fatal: ${expectedBase} failed`, `${tag} first pass`);
          assert.equal(clean(first), first, `${tag} must be strictly idempotent`);
        }
      }
    }
  }
});

test("R142 r4 supplement rule 3: 64KB consecutive space/TAB/LF/CRLF passwords stay millisecond-linear (no O(n^2))", () => {
  const clean = (value: string) => cleanDetail(value, []);
  const measure = (value: string): { out: string; ms: number } => {
    const started = performance.now();
    const out = clean(value);
    return { out, ms: performance.now() - started };
  };
  const KB64 = 64 * 1024;
  // space/TAB are password delimiters: the credential masks whole and stays linear + idempotent.
  for (const [label, ws] of [["space", " "], ["tab", "\t"]] as const) {
    const raw = `ssh://user.name:CANARY${ws.repeat(KB64)}SECRET@github.com/org/repo.git`;
    const { out, ms } = measure(raw);
    assert.equal(out, "ssh://github.com/org/repo.git", `64KB ${label} password terminal`);
    assert.ok(ms < 1000, `64KB ${label} password must stay linear (<1000ms), took ${ms.toFixed(1)}ms`);
    assert.equal(clean(out), out, `64KB ${label} password idempotent`);
  }
  // LF/CRLF hit the blank-line prose boundary (not crossed), but processing must still be linear and
  // idempotent — never re-scan the consecutive-whitespace run at every character.
  for (const [label, ws] of [["lf", "\n"], ["crlf", "\r\n"]] as const) {
    const raw = `ssh://user.name:CANARY${ws.repeat(Math.ceil(KB64 / ws.length))}SECRET@github.com/org/repo.git`;
    const { out, ms } = measure(raw);
    assert.ok(ms < 1000, `64KB ${label} whitespace must stay linear (<1000ms), took ${ms.toFixed(1)}ms`);
    assert.ok(!out.includes("CANARY") && !out.includes("user.name"), `64KB ${label} leaked credential prefix: ${JSON.stringify(out.slice(0, 60))}`);
    assert.equal(clean(out), out, `64KB ${label} whitespace idempotent`);
  }
});
