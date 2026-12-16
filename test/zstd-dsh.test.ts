import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import {
  decompressMultiFrameZstd,
  decompressMultiFrameZstdBuffer,
  hasNativeZstd,
} from "../dist/utils/zstd.js";

// Privacy contract (fix4 CO-F23): every fixture here is synthesized in
// os.tmpdir() with node:zlib. These tests must NEVER read, decompress or depend
// on real user session directories (~/.dsh, ~/.codex, ...) or real transcripts.

test("decompressMultiFrameZstdBuffer decodes all concatenated zstd frames without truncating at frame 1", () => {
  const frame1 = zlib.zstdCompressSync(
    Buffer.from('{"type":"session","id":"s1"}\n')
  );
  const frame2 = zlib.zstdCompressSync(
    Buffer.from('{"type":"user/message","data":{"content":[{"type":"text","text":"hello"}]}}\n')
  );
  const frame3 = zlib.zstdCompressSync(
    Buffer.from('{"type":"assistant/message","data":{"message":{"content":"world"}}}\n')
  );
  const combined = Buffer.concat([frame1, frame2, frame3]);

  // Node's built-in zlib.zstdDecompressSync may stop after frame 1 on older
  // runtimes or decode every frame on newer ones; our RFC 8878 frame walker
  // must always decode all concatenated frames identically.
  const fullText = decompressMultiFrameZstdBuffer(combined);
  const lines = fullText.trim().split("\n");
  assert.equal(lines.length, 3);
  assert.equal(JSON.parse(lines[0]!).id, "s1");
  assert.equal(JSON.parse(lines[2]!).type, "assistant/message");
});

test("decompressMultiFrameZstd decodes a synthetic multi-frame session file on disk", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-zstd-test-"));
  try {
    const f = path.join(tmpDir, "session.v4.jsonl.zstd");
    const combined = Buffer.concat([
      zlib.zstdCompressSync(Buffer.from('{"type":"session","id":"s2"}\n')),
      zlib.zstdCompressSync(Buffer.from('{"type":"turn/start"}\n')),
    ]);
    fs.writeFileSync(f, combined);
    const decoded = decompressMultiFrameZstd(f);
    assert.equal(decoded.trim().split("\n").length, 2);
    assert.equal(JSON.parse(decoded.trim().split("\n")[0]!).id, "s2");

    // Empty files decode to the empty string without invoking any decoder.
    const empty = path.join(tmpDir, "session.v4.jsonl.zst");
    fs.writeFileSync(empty, Buffer.alloc(0));
    assert.equal(decompressMultiFrameZstd(empty), "");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("hasNativeZstd reflects the runtime zstd builtin", () => {
  assert.equal(hasNativeZstd(), typeof zlib.zstdDecompressSync === "function");
});

test("invalid framing falls back to the external zstd CLI with -dc", (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "evolver-zstd-test-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const file = path.join(tmpDir, "broken.jsonl.zstd");
  const cli = t.mock.method(childProcess, "execFileSync", () => "external fallback");
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  fs.writeFileSync(file, Buffer.from([0x28])); // not a zstd magic
  assert.equal(decompressMultiFrameZstd(file), "external fallback");
  assert.equal(cli.mock.callCount(), 1);
  assert.deepEqual(cli.mock.calls[0]?.arguments.slice(0, 2), ["zstd", ["-dc", file]]);
});
