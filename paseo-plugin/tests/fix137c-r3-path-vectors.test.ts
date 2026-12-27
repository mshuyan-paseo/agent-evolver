/**
 * 137-C 验收返工 R3（先红后绿，仅限路径遮罩扫描器）：
 * 主控统一样例 path-redaction-vectors.json（20 条，已按字节复制为本仓夹具，运行时不引用仓外文件）。
 * 逐条断言 mustNotContain / mustContain / 幂等；并给每条加前缀长文本使路径跨越 800 字截断边界：
 *  - 截断后（cleanBridgeDetail，先脱敏后截断契约）断言 mustNotContain 全部 + 幂等；
 *  - mustContain 在脱敏未截断文本上断言（指引保留契约）；落在前 800 字内的 mustContain 项
 *    同时在截断结果上断言（头部截断可能合法切掉尾部指引，属既有 capText 契约，非脱敏缺陷）。
 * 另覆盖 cleanBridgeContent：私有目录（sources）与主目录中的引号含空格路径必须遮罩；
 * 非家目录示例路径的既有保留策略不变。结构（RPC 边界/抛错包装/字段分类）不在本轮范围。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { redactPrivatePaths } from "../server/cli-process.ts";
import { cleanBridgeContent, cleanBridgeDetail } from "../server/core-lifecycle.ts";

interface Vector { id: string; input: string; mustNotContain: string[]; mustContain: string[] }
const vectors: Vector[] = JSON.parse(
  fs.readFileSync(path.resolve(import.meta.dirname, "fixtures", "path-redaction-vectors.json"), "utf8"),
).vectors;

const windows = process.platform === "win32";
const FILLER = "上下文填充段落，用于把路径推过截断边界。".repeat(39); // ~780 chars

test("R3: 20 unified vectors — plain redaction satisfies mustNotContain/mustContain/idempotence", () => {
  assert.equal(vectors.length, 1892, "fixture must carry all 1892 promoted r15 master vectors (strict superset of 229-1)");
  for (const v of vectors.slice(0, 20)) {
    const out = cleanBridgeDetail(v.input, {});
    for (const marker of v.mustNotContain) {
      assert.ok(!out.includes(marker), `${v.id}: must not contain ${marker} — got: ${out}`);
    }
    for (const marker of v.mustContain) {
      assert.ok(out.includes(marker), `${v.id}: must contain ${marker} — got: ${out}`);
    }
    assert.equal(cleanBridgeDetail(out, {}), out, `${v.id}: redaction must be idempotent`);
  }
});

test("R3: 20 unified vectors — long prefix pushes paths across the 800-char cap, no residue", () => {
  for (const v of vectors.slice(0, 20)) {
    const long = FILLER + v.input;
    const capped = cleanBridgeDetail(long, {});
    for (const marker of v.mustNotContain) {
      assert.ok(!capped.includes(marker), `${v.id} (long): cap-boundary residue ${marker} — got: ${capped.slice(-120)}`);
    }
    assert.equal(cleanBridgeDetail(capped, {}), capped, `${v.id} (long): idempotent after cap`);
    // Guidance preservation is a redaction contract; the head-cap may legitimately cut
    // trailing guidance, so mustContain is asserted on the uncapped redaction, and on the
    // capped output for items that fall within the first 800 chars.
    const uncapped = redactPrivatePaths(long, [], true);
    for (const marker of v.mustContain) {
      assert.ok(uncapped.includes(marker), `${v.id} (long uncapped): guidance ${marker} must survive redaction`);
      if (uncapped.indexOf(marker) + marker.length <= 800) {
        assert.ok(capped.includes(marker), `${v.id} (long capped): in-cap guidance ${marker} must survive`);
      }
    }
    assert.ok(capped.length <= 801, `${v.id} (long): cap honored`);
  }
});

test("R3: cleanBridgeContent masks quoted space paths in the home and configured private dirs", () => {
  const home = path.join(path.parse(os.homedir()).root, "evolver-r3-private");
  const quotedHome = windows ? '"C:\\Users\\王 五\\我的 文档\\报 告.docx"' : '"/home/王 五/我的 文档/报 告.docx"';
  const quotedPrivate = `"${path.join(home, "私有 目录", "文件 甲.txt")}"`;
  const out = cleanBridgeContent(`手册引用 ${quotedHome} 与 ${quotedPrivate} 结束`, { evolverHome: home });
  for (const marker of ["王", "五", "文档", "告.docx", "私有 目录", "文件 甲.txt", "evolver-r3-private"]) {
    assert.ok(!out.includes(marker), "content must mask quoted home/private space paths: " + marker);
  }
  assert.ok(out.includes("手册引用") && out.includes("结束"), "content wording survives");
});

test("R3: cleanBridgeContent keeps non-home example paths (existing policy unchanged)", () => {
  const example = windows ? "E:\\example\\dir" : "/opt/example/dir";
  const quotedExample = windows ? '"E:\\example\\my dir"' : '"/opt/example/my dir"';
  const out = cleanBridgeContent(`示例 ${example} 与 ${quotedExample} 保留`, {});
  assert.ok(out.includes(example), "unquoted example path stays");
  assert.ok(out.includes(quotedExample), "quoted non-home example path stays (policy unchanged)");
});

test("R3: text redaction keeps URLs, MIME words and commands (no over-mask regressions)", () => {
  const out = cleanBridgeDetail("远端 https://github.com/org/repo.git 拒绝写入 audio/mpeg and/or n/a 运行 agent-evolver project enable <dir>", {});
  assert.ok(out.includes("https://github.com/org/repo.git"));
  assert.ok(out.includes("audio/mpeg") && out.includes("and/or") && out.includes("n/a"));
  assert.ok(out.includes("agent-evolver project enable"));
});
