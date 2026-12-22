/**
 * G3-133-AE-01 (dispatch 134-B): the bare host "Plugin RPC timed out" fallback must
 * NOT claim the operation is still running in the background (a timed-out long CLI
 * may already have been killed). It maps to the calm refresh-and-verify wording.
 * Runs RED on the pre-fix common.tsx text.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { message } from "../../client/sections/common.tsx";

test("G3-133-AE-01: bare host RPC timeout maps to refresh-and-verify, not 'still running in background'", () => {
  assert.equal(message(new Error("Plugin RPC timed out")), "请求超时，请稍后刷新状态确认结果。");
  assert.equal(message(new Error("plugin rpc timed out")), "请求超时，请稍后刷新状态确认结果。");
  assert.equal(message(new Error("其他失败")), "其他失败", "non-timeout errors pass through unchanged");
});
