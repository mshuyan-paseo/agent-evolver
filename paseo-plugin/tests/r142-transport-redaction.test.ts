/**
 * R142 (242-A4 深审 AE-242A4-01 / AE-242A4-03) 插件传输 URL 脱敏回归。
 *  - AE-242A4-01：ssh/git/git+ssh/ssh+git × 带点用户名 × 密码内 / ? # " 空格 TAB < 全矩阵，
 *    完整凭据必须整段遮蔽（公网剥离全部 userinfo，私网隐藏 host/port/path），正常公网 URL 不误伤；
 *  - AE-242A4-03：最终 terminal 回填后仍严格执行 800 字硬上限并保留 `…`，不得切在半截占位符。
 * 全部主机、用户名与口令均为合成哨兵或公开示例。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanBridgeDetail, cleanDetail } from "../server/core-lifecycle.ts";

const CLEANERS = [
  ["cleanDetail", (value: string) => cleanDetail(value, [])],
  ["cleanBridgeDetail", (value: string) => cleanBridgeDetail(value, {})],
] as const;
const SCHEMES = ["ssh", "git", "git+ssh", "ssh+git"] as const;
const USERNAMES = ["user.name", "first.last", "a.b"] as const;
const DELIMITERS: Array<{ raw: string; label: string }> = [
  { raw: "/", label: "slash" },
  { raw: "?", label: "question" },
  { raw: "#", label: "hash" },
  { raw: '"', label: "double-quote" },
  { raw: " ", label: "space" },
  { raw: "\t", label: "tab" },
  { raw: "<", label: "angle-open" },
];

test("R142 AE-242A4-01: credential prefixes with delimiters in passwords are fully masked across four transport schemes and dotted usernames", () => {
  let n = 0;
  for (const scheme of SCHEMES) {
    for (const username of USERNAMES) {
      for (const { raw: delimiter, label } of DELIMITERS) {
        const password = `CANARYP${delimiter}SS`;
        for (const [host, expectedBase] of [
          ["github.com", `${scheme}://github.com/org/repo.git`],
          ["gitlab.internal", `${scheme}://[REDACTED]@<INTERNAL_HOST>[路径已隐藏]`],
        ] as const) {
          const raw = `fatal: ${scheme}://${username}:${password}@${host}/org/repo.git failed`;
          const expected = `fatal: ${expectedBase} failed`;
          for (const [name, clean] of CLEANERS) {
            const first = clean(raw);
            const tag = `${name} [${scheme}|${username}|${label}|${host}]`;
            assert.ok(!first.includes("CANARYP"), `${tag} leaked credential prefix: ${JSON.stringify(first)}`);
            assert.ok(!first.includes("CANARY"), `${tag} leaked credential canary: ${JSON.stringify(first)}`);
            assert.ok(!first.includes("SS@"), `${tag} leaked credential suffix: ${JSON.stringify(first)}`);
            assert.ok(!first.includes(username), `${tag} leaked username: ${JSON.stringify(first)}`);
            assert.equal(first, expected, `${tag} first pass`);
            const second = clean(first);
            assert.equal(second, first, `${tag} first/second pass must be identical: first=${JSON.stringify(first)} second=${JSON.stringify(second)}`);
          }
          n += 1;
        }
      }
    }
  }
  assert.ok(n >= 160, `matrix coverage ${n}`);

  const ordinaryPublic: Array<[string, string]> = [
    ["fatal: ssh://git@github.com:22/org/repo.git failed", "fatal: ssh://git@github.com:22/org/repo.git failed"],
    ["fatal: git://github.com/org/repo.git failed", "fatal: git://github.com/org/repo.git failed"],
    ["fatal: git+ssh://git@github.com/org/repo.git failed", "fatal: git+ssh://git@github.com/org/repo.git failed"],
    ["fatal: ssh+git://hg@github.com/org/repo.git failed", "fatal: ssh+git://hg@github.com/org/repo.git failed"],
    ["fatal: ssh://deploy@github.com/org/repo.git failed", "fatal: ssh://github.com/org/repo.git failed"],
  ];
  for (const [raw, expected] of ordinaryPublic) {
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      assert.equal(first, expected, `${name} ordinary public URL must not be over-redacted for ${JSON.stringify(raw)}`);
      assert.equal(clean(first), first, `${name} ordinary public URL must stay idempotent for ${JSON.stringify(raw)}`);
    }
  }
});

test("R142 AE-242A4-01: JSON-wrapped and raw quoted/space/tab passwords in transport URLs never leak credential fragments", () => {
  const jsonPasswords: Array<{ raw: string; label: string }> = [
    { raw: "CANARYP/SECRET", label: "slash" },
    { raw: "CANARYP?SECRET", label: "question" },
    { raw: "CANARYP#SECRET", label: "hash" },
    { raw: "CANARYP SECRET", label: "space" },
    { raw: "CANARYP<SECRET", label: "angle-open" },
    { raw: 'CANARYP\\"SECRET', label: "escaped-double-quote" },
  ];
  for (const scheme of SCHEMES) {
    for (const { raw: password, label } of jsonPasswords) {
      const raw = `{"error":"${scheme}://a.b:${password}@github.com/org/repo.git"}`;
      for (const [name, clean] of CLEANERS) {
        const first = clean(raw);
        assert.ok(!first.includes("CANARYP"), `${name} JSON [${scheme}|${label}] leaked credential prefix: ${JSON.stringify(first)}`);
        assert.ok(!first.includes("SECRET"), `${name} JSON [${scheme}|${label}] leaked credential suffix: ${JSON.stringify(first)}`);
        assert.ok(!first.includes("CANARY"), `${name} JSON [${scheme}|${label}] leaked credential canary: ${JSON.stringify(first)}`);
        const parsed = JSON.parse(first) as { error?: string };
        assert.equal(parsed.error, `${scheme}://github.com/org/repo.git`, `${name} JSON [${scheme}|${label}] must stay valid JSON with only the safe terminal`);
        assert.equal(clean(first), first, `${name} JSON [${scheme}|${label}] must stay idempotent: first=${JSON.stringify(first)} second=${JSON.stringify(clean(first))}`);
      }
    }
  }

  const errorWrapped: Array<{ raw: string; label: string }> = [
    { raw: "CANARYP/SECRET", label: "slash" },
    { raw: "CANARYP?SECRET", label: "question" },
    { raw: "CANARYP#SECRET", label: "hash" },
    { raw: 'CANARYP"SECRET', label: "raw-double-quote" },
    { raw: "CANARYP SECRET", label: "space" },
    { raw: "CANARYP\tSECRET", label: "tab" },
    { raw: "CANARYP<SECRET", label: "angle-open" },
  ];
  for (const scheme of SCHEMES) {
    for (const { raw: password, label } of errorWrapped) {
      for (const host of ["github.com", "gitlab.internal"] as const) {
        const raw = `Error: clone ${scheme}://first.last:${password}@${host}/org/repo.git failed`;
        const expected = host === "github.com"
          ? `Error: clone ${scheme}://github.com/org/repo.git failed`
          : `Error: clone ${scheme}://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed`;
        for (const [name, clean] of CLEANERS) {
          const first = clean(raw);
          assert.ok(!first.includes("CANARYP"), `${name} Error [${scheme}|${label}|${host}] leaked credential prefix: ${JSON.stringify(first)}`);
          assert.ok(!first.includes("SECRET"), `${name} Error [${scheme}|${label}|${host}] leaked credential suffix: ${JSON.stringify(first)}`);
          assert.ok(!first.includes("first.last"), `${name} Error [${scheme}|${label}|${host}] leaked username: ${JSON.stringify(first)}`);
          assert.equal(first, expected, `${name} Error [${scheme}|${label}|${host}]`);
          assert.equal(clean(first), first, `${name} Error [${scheme}|${label}|${host}] must stay idempotent`);
        }
      }
    }
  }
});

test("R142 AE-242A4-03: public transport URLs longer than 800 characters are capped after terminal restore with an ellipsis and remain idempotent", () => {
  const longPath = "abc/".repeat(500);
  const cases: Array<{ scheme: string; raw: string }> = [
    { scheme: "ssh", raw: `fatal: ssh://git@github-example.com/org/${longPath} failed` },
    { scheme: "git", raw: `fatal: git://github-example.com/org/${longPath} failed` },
    { scheme: "git+ssh", raw: `fatal: git+ssh://git@github-example.com/org/${longPath} failed` },
    { scheme: "ssh+git", raw: `fatal: ssh+git://git@github-example.com/org/${longPath} failed` },
  ];
  for (const { scheme, raw } of cases) {
    assert.ok(raw.length > 2000, `fixture must exceed 2000 chars: ${raw.length}`);
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      assert.ok(first.length <= 800, `${name} [${scheme}] exceeded 800-char budget with ${first.length}: ${JSON.stringify(first.slice(0, 120))}...`);
      assert.ok(first.endsWith("…"), `${name} [${scheme}] truncated output must end with an ellipsis: ${JSON.stringify(first.slice(-24))}`);
      assert.ok(first.includes(`${scheme}://`), `${name} [${scheme}] must retain the safe scheme/host prefix: ${JSON.stringify(first.slice(0, 80))}`);
      assert.ok(!first.includes(longPath), `${name} [${scheme}] must not restore the full long path`);
      const second = clean(first);
      assert.equal(second, first, `${name} [${scheme}] capped output must be idempotent: first=${JSON.stringify(first)} second=${JSON.stringify(second)}`);
    }
  }

  const twoTokens = `fatal: ssh://git@github-example.com/org/${"abc/".repeat(300)} failed while git://github-example.com/org/${"xyz/".repeat(300)} failed`;
  for (const [name, clean] of CLEANERS) {
    const first = clean(twoTokens);
    assert.ok(first.length <= 800, `${name} multiple long terminals exceeded 800-char budget with ${first.length}`);
    assert.ok(first.endsWith("…"), `${name} multiple long terminals must end with an ellipsis`);
    assert.equal(clean(first), first, `${name} multiple long terminals must stay idempotent`);
  }
});

test("R142 AE-242A4-03: final budget backoff never cuts through a redaction placeholder or a percent-encoded fragment", () => {
  const token = "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  for (const [scheme, auth] of [["ssh", "git@"], ["git", ""], ["git+ssh", "git@"], ["ssh+git", "git@"]] as const) {
    // 800 - 1 marker leaves 799 chars. The public terminal puts [REDACTED] across that boundary:
    // prefix ("fatal: " + scheme://[git@]github.com/org/) + segment-safe filler + "/" ends at 795,
    // so the token segment's [REDACTED] spans 795..804 and a naive slice(0, 799) would render a torn
    // "[RED…" placeholder. Repeated short "abc/" segments stay byte-stable under path redaction.
    const prefixLength = `fatal: ${scheme}://${auth}github.com/org/`.length;
    const fillerLength = 794 - prefixLength;
    const filler = "abc/".repeat(Math.floor(fillerLength / 4)) + "abc".slice(0, fillerLength % 4);
    const raw = `fatal: ${scheme}://${auth}github.com/org/${filler}/${token}/tail`;
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      assert.ok(first.length <= 800, `${name} [${scheme}] placeholder-boundary output exceeded 800: ${first.length}`);
      assert.ok(first.endsWith("…"), `${name} [${scheme}] placeholder-boundary output must end with an ellipsis`);
      assert.ok(!/\[(?:RED(?:A(?:C(?:T(?:E(?:D)?)?)?)?)?)?$/.test(first), `${name} [${scheme}] cut through a redaction placeholder: ${JSON.stringify(first.slice(-32))}`);
      assert.ok(!first.includes("[RED"), `${name} [${scheme}] must back off to before the torn placeholder: ${JSON.stringify(first.slice(-48))}`);
      assert.ok(!/%(?:[0-9A-Fa-f])?…$/.test(first), `${name} [${scheme}] cut through a percent-encoded fragment`);
      const second = clean(first);
      assert.equal(second, first, `${name} [${scheme}] placeholder-boundary output must stay idempotent`);
    }
  }
});

const NETWORK_SCHEMES = ["ssh", "git", "git+ssh", "ssh+git", "http", "https", "ws", "wss", "ftp"] as const;
const R2_DELIMITERS: Array<{ raw: string; label: string }> = [
  { raw: '"', label: "double-quote" },
  { raw: " ", label: "space" },
  { raw: "\t", label: "tab" },
  { raw: "<", label: "angle-open" },
  { raw: ">", label: "angle-close" },
  { raw: "/", label: "slash" },
  { raw: "?", label: "question" },
  { raw: "#", label: "hash" },
];

test("R142 r2 AE-242A4-01: leading and middle delimiter passwords are fully masked and strictly idempotent across all nine network protocols", () => {
  let n = 0;
  for (const scheme of NETWORK_SCHEMES) {
    for (const { raw: delimiter, label } of R2_DELIMITERS) {
      for (const [position, password] of [
        ["leading", `${delimiter}CANARY SECRET`],
        ["middle", `CANARYP${delimiter}SECRET`],
      ] as const) {
        for (const [host, expectedBase] of [
          ["github.com", `${scheme}://github.com/org/repo.git`],
          ["gitlab.internal", `${scheme}://[REDACTED]@<INTERNAL_HOST>[路径已隐藏]`],
        ] as const) {
          const raw = `fatal: ${scheme}://user.name:${password}@${host}/org/repo.git failed`;
          const expected = `fatal: ${expectedBase} failed`;
          for (const [name, clean] of CLEANERS) {
            const first = clean(raw);
            const tag = `${name} [${scheme}|${label}|${position}|${host}]`;
            assert.ok(!first.includes("CANARYP"), `${tag} leaked credential prefix: ${JSON.stringify(first)}`);
            assert.ok(!first.includes("CANARY"), `${tag} leaked credential canary: ${JSON.stringify(first)}`);
            assert.ok(!first.includes("SECRET"), `${tag} leaked credential suffix: ${JSON.stringify(first)}`);
            assert.ok(!first.includes("user.name"), `${tag} leaked username: ${JSON.stringify(first)}`);
            assert.ok(!first.includes("gitlab.internal"), `${tag} leaked private host: ${JSON.stringify(first)}`);
            assert.equal(first, expected, `${tag} first pass`);
            const second = clean(first);
            assert.equal(second, first, `${tag} first/second pass must be identical: first=${JSON.stringify(first)} second=${JSON.stringify(second)}`);
          }
          n += 1;
        }
      }
    }
  }
  assert.ok(n >= 280, `nine-protocol matrix coverage ${n}`);
});

test("R142 r2 AE-242A4-03: percent escapes, emoji surrogate pairs and redaction placeholders are never torn at any 720-alignment cap boundary", () => {
  const escapes = ["%41", "%4a", "%FF", "%2F", "%e4"] as const;
  const terminalPath = "abc/".repeat(60);
  let alignments = 0;
  let redCases = 0;
  for (const scheme of NETWORK_SCHEMES) {
    const terminalPrefix = `fatal: ${scheme}://github-example.com/org/`;
    for (const escape of escapes) {
      for (let align = 0; align < 16; align += 1) {
        const outputBeforeRun = 790 + align;
        const fillerLength = outputBeforeRun - (terminalPrefix.length + terminalPath.length + 1);
        const filler = "ok ".repeat(Math.floor(fillerLength / 3)) + "o".repeat(fillerLength % 3);
        const raw = `${terminalPrefix}${terminalPath} ${filler}${escape.repeat(40)}/tail`
          .replace(`${scheme}://`, `${scheme}://git:CANARYPASS@`);
        for (const [name, clean] of CLEANERS) {
          const first = clean(raw);
          const tag = `${name} [${scheme}|${escape}|align=${align}]`;
          assert.ok(first.length <= 800, `${tag} exceeded 800-char budget with ${first.length}`);
          assert.ok(first.endsWith("…"), `${tag} must end with an ellipsis: ${JSON.stringify(first.slice(-24))}`);
          const tornPercent = first.endsWith("%…") || /%[0-9A-Fa-f]…$/.test(first);
          if (tornPercent) redCases += 1;
          assert.ok(!tornPercent, `${tag} tore a complete %XX escape before the ellipsis: ${JSON.stringify(first.slice(-32))}`);
          assert.ok(!first.includes("CANARY"), `${tag} leaked credential: ${JSON.stringify(first)}`);
          const second = clean(first);
          assert.equal(second, first, `${tag} capped output must stay idempotent: first=${JSON.stringify(first.slice(-32))} second=${JSON.stringify(second.slice(-32))}`);
        }
        alignments += 1;
      }
    }
  }
  assert.ok(alignments >= 720, `percent alignment matrix coverage ${alignments}`);

  const emoji = "😀";
  for (let align = 0; align < 12; align += 1) {
    const terminalPrefix = "fatal: ssh://github-example.com/org/";
    const fillerLength = 790 + align - (terminalPrefix.length + terminalPath.length + 1);
    const filler = "ok ".repeat(Math.floor(fillerLength / 3)) + "o".repeat(fillerLength % 3);
    const raw = `${terminalPrefix}${terminalPath} ${filler}${emoji.repeat(40)}/tail`
      .replace("ssh://", "ssh://git:CANARYPASS@");
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      const tag = `${name} [emoji|align=${align}]`;
      assert.ok(first.length <= 800, `${tag} exceeded 800-char budget with ${first.length}`);
      assert.ok(first.endsWith("…"), `${tag} must end with an ellipsis`);
      const head = first.slice(0, -1);
      const last = head.charCodeAt(head.length - 1);
      const prev = head.length > 1 ? head.charCodeAt(head.length - 2) : NaN;
      const loneSurrogate = (last >= 0xd800 && last <= 0xdbff) ||
        (last >= 0xdc00 && last <= 0xdfff && !(prev >= 0xd800 && prev <= 0xdbff));
      assert.ok(!loneSurrogate, `${tag} split a UTF-16 surrogate pair: ${JSON.stringify(head.slice(-8))}`);
      assert.equal(clean(first), first, `${tag} must stay idempotent`);
    }
  }
  void redCases;
});

test("R142 r3 AE-242A4-01: multi-at and spaced password suffixes are fully masked across nine protocols in plain and JSON carriers", () => {
  for (const scheme of NETWORK_SCHEMES) {
    for (const [host, expectedBase] of [
      ["github.com", `${scheme}://github.com/org/repo.git`],
      ["gitlab.internal", `${scheme}://[REDACTED]@<INTERNAL_HOST>[路径已隐藏]`],
    ] as const) {
      const url = `${scheme}://user.name:CANARY@evil.example/SECRET TAIL@${host}/org/repo.git`;
      const plain = `fatal: ${url} failed`;
      const jsonRaw = JSON.stringify({ error: url });
      for (const [name, clean] of CLEANERS) {
        const plainOut = clean(plain);
        const tag = `${name} [${scheme}|${host}|plain]`;
        for (const fragment of ["CANARY", "SECRET", "TAIL", "user.name", "evil.example"]) {
          assert.ok(!plainOut.includes(fragment), `${tag} leaked ${JSON.stringify(fragment)}: ${JSON.stringify(plainOut)}`);
        }
        if (host === "gitlab.internal") assert.ok(!plainOut.includes(host), `${tag} leaked private host: ${JSON.stringify(plainOut)}`);
        assert.equal(plainOut, `fatal: ${expectedBase} failed`, `${tag} first pass`);
        assert.equal(clean(plainOut), plainOut, `${tag} must stay idempotent`);

        const jsonOut = clean(jsonRaw);
        const jtag = `${name} [${scheme}|${host}|json]`;
        for (const fragment of ["CANARY", "SECRET", "TAIL", "user.name", "evil.example"]) {
          assert.ok(!jsonOut.includes(fragment), `${jtag} leaked ${JSON.stringify(fragment)}: ${JSON.stringify(jsonOut)}`);
        }
        if (host === "gitlab.internal") assert.ok(!jsonOut.includes(host), `${jtag} leaked private host: ${JSON.stringify(jsonOut)}`);
        let parsed: { error?: string };
        assert.doesNotThrow(() => { parsed = JSON.parse(jsonOut) as { error?: string }; }, `${jtag} must stay valid JSON: ${JSON.stringify(jsonOut)}`);
        assert.equal(parsed!.error, expectedBase, `${jtag} JSON error terminal`);
        assert.equal(clean(jsonOut), jsonOut, `${jtag} must stay idempotent`);
      }
    }
  }
});

test("R142 r3 AE-242A4-01: leading-delimiter passwords continued across a line break are fully masked without swallowing ordinary multiline logs", () => {
  for (const scheme of NETWORK_SCHEMES) {
    for (const breakText of ["\n", "\r\n", "\r"]) {
      for (const [host, expectedBase] of [
        ["github.com", `${scheme}://github.com/org/repo.git`],
        ["gitlab.internal", `${scheme}://[REDACTED]@<INTERNAL_HOST>[路径已隐藏]`],
      ] as const) {
        const raw = `fatal: ${scheme}://user.name:"CANARY SECRET${breakText}TAIL@${host}/org/repo.git failed`;
        const expected = `fatal: ${expectedBase} failed`;
        for (const [name, clean] of CLEANERS) {
          const tag = `${name} [${scheme}|${JSON.stringify(breakText)}|${host}]`;
          const first = clean(raw);
          for (const fragment of ["CANARY", "SECRET", "TAIL", "user.name"]) {
            assert.ok(!first.includes(fragment), `${tag} leaked ${JSON.stringify(fragment)}: ${JSON.stringify(first)}`);
          }
          if (host === "gitlab.internal") assert.ok(!first.includes(host), `${tag} leaked private host: ${JSON.stringify(first)}`);
          assert.equal(first, expected, `${tag} first pass`);
          assert.equal(clean(first), first, `${tag} must stay idempotent`);
        }
      }
    }
  }

  const ordinaryMultiline: Array<[string, string]> = [
    ["see http://example.com/health\n@alice", "see http://example.com/health\n@alice"],
    ["see http://example.com/health\nhttp://example.org/other", "see http://example.com/health\nhttp://example.org/other"],
    ["see ssh://git@github.com/org/repo\nhttps://example.org/other", "see ssh://git@github.com/org/repo\nhttps://example.org/other"],
    ["see ssh://git@github.com/org/repo\n@alice", "see ssh://git@github.com/org/repo\n@alice"],
  ];
  for (const [raw, expected] of ordinaryMultiline) {
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      assert.equal(first, expected, `${name} must not merge an ordinary URL line with the next independent line: ${JSON.stringify(raw)}`);
      assert.equal(clean(first), first, `${name} ordinary multiline guard must stay idempotent`);
    }
  }
});

test("R142 r3 AE-242A4-01: compound leading delimiter passwords are fully consumed with strict idempotence across nine protocols", () => {
  const compounds = [
    '/?#" \t<>CANARY SECRET',
    '<>\t "#?/CANARY SECRET',
    '/?#" \t<>/?#" \t<>CANARY SECRET',
  ];
  for (const scheme of NETWORK_SCHEMES) {
    for (const password of compounds) {
      for (const [host, expectedBase] of [
        ["github.com", `${scheme}://github.com/org/repo.git`],
        ["gitlab.internal", `${scheme}://[REDACTED]@<INTERNAL_HOST>[路径已隐藏]`],
      ] as const) {
        const raw = `fatal: ${scheme}://user.name:${password}@${host}/org/repo.git failed`;
        const expected = `fatal: ${expectedBase} failed`;
        for (const [name, clean] of CLEANERS) {
          const tag = `${name} [${scheme}|compound=${JSON.stringify(password)}|${host}]`;
          const first = clean(raw);
          for (const fragment of ["CANARY", "SECRET", "user.name"]) {
            assert.ok(!first.includes(fragment), `${tag} leaked ${JSON.stringify(fragment)}: ${JSON.stringify(first)}`);
          }
          if (host === "gitlab.internal") assert.ok(!first.includes(host), `${tag} leaked private host: ${JSON.stringify(first)}`);
          assert.equal(first, expected, `${tag} first pass`);
          const second = clean(first);
          assert.equal(second, first, `${tag} must be strictly idempotent: first=${JSON.stringify(first)} second=${JSON.stringify(second)}`);
        }
      }
    }
  }
});

test("R142 r3 AE-242A4-01: credential-free loopback and internal URLs keep the established host-only masking and path/port contract", () => {
  const cases: Array<[string, string]> = [
    ["fatal: http://localhost:3000/health failed", "fatal: http://localhost:3000/health failed"],
    ["fatal: http://127.0.0.1:3000/health failed", "fatal: http://<IP>:3000/health failed"],
    ["fatal: http://gitlab.internal:3000/health failed", "fatal: http://<INTERNAL_HOST>:3000/health failed"],
    ["fatal: https://example.com:443/health failed", "fatal: https://example.com:443/health failed"],
  ];
  for (const [raw, expected] of cases) {
    for (const [name, clean] of CLEANERS) {
      const first = clean(raw);
      assert.equal(first, expected, `${name} ordinary URL contract drifted for ${JSON.stringify(raw)}`);
      assert.equal(clean(first), first, `${name} ordinary URL must stay idempotent for ${JSON.stringify(raw)}`);
    }
  }
});

test("R142 r3 AE-242A4-01: 32KB/100KB TAB passwords and 100KB cross-line mixed credentials stay in the linear millisecond range", () => {
  const clean = (value: string) => cleanDetail(value, []);
  const measure = (value: string): { out: string; ms: number } => {
    const started = performance.now();
    const out = clean(value);
    return { out, ms: performance.now() - started };
  };
  const tabCases = [
    { size: "32KB", tabs: 32 * 1024, limitMs: 1000 },
    { size: "100KB", tabs: 100 * 1024, limitMs: 2000 },
  ];
  for (const { size, tabs, limitMs } of tabCases) {
    const raw = `ssh://user.name:${"\t".repeat(tabs)}TAIL@github.com/org/repo.git`;
    const { out, ms } = measure(raw);
    assert.equal(out, "ssh://github.com/org/repo.git", `${size} TAB password terminal`);
    assert.ok(ms < limitMs, `${size} TAB password must stay linear (<${limitMs}ms), took ${ms.toFixed(1)}ms`);
    assert.equal(clean(out), out, `${size} TAB password terminal must stay idempotent`);
  }

  const mixedBody = '/?\t"<>'.repeat(Math.ceil((100 * 1024) / 7));
  const crossLineRaw = `ssh://user.name:"${mixedBody}\nTAIL@github.com/org/repo.git`;
  const crossLine = measure(crossLineRaw);
  assert.equal(crossLine.out, "ssh://github.com/org/repo.git", "100KB cross-line mixed credential terminal");
  assert.ok(crossLine.ms < 2000, `100KB cross-line mixed credential must stay linear (<2000ms), took ${crossLine.ms.toFixed(1)}ms`);
  assert.equal(clean(crossLine.out), crossLine.out, "100KB cross-line mixed credential terminal must stay idempotent");
});
