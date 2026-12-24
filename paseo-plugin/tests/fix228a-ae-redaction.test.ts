/**
 * Dispatch 228-A (AE-R1 plugin half), updated by dispatch 229-1 for declarative AE adoption:
 * every plugin bridge error/warning/log line exits through cleanDetail/cleanBridgeDetail.
 * The former repo-local shared/private-network.ts is DELETED; one call to the 560-vector master
 * declares AE's internal/private network policy. Inside the master, whole-address e-mail masking
 * precedes network identifiers so an internal e-mail can never degrade to `local@<host>`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanBridgeDetail } from "../server/core-lifecycle.ts";

const PLACEHOLDER = "[邮箱已隐藏]";
const OPTIONS = { evolverHome: "D:\\Evolver Data\\合成 测试目录", cliPath: "D:\\Evolver Data\\合成 测试目录\\bin\\evolver.js" };

test("229-1 (原228-A AE-R1 plugin): cleanBridgeDetail masks internal domains and private addresses via declared shared policy after whole e-mails", () => {
  const raw = "connect db.corp.internal at 172.20.5.9 / fe80::1 failed for api.prod.lan";
  const out = cleanBridgeDetail(raw, OPTIONS);
  assert.equal(out, "connect <INTERNAL_HOST> at <IP> / <INTERNAL_HOST> failed for <INTERNAL_HOST>");
  assert.equal(cleanBridgeDetail(out, OPTIONS), out, "idempotent");
  for (const fragment of ["db.corp.internal", "corp.internal", "172.20.5.9", "fe80::1", "api.prod.lan", "prod.lan"]) {
    assert.ok(!out.includes(fragment), `cleanBridgeDetail leaked ${fragment}: ${out}`);
  }
  for (const ip of ["10.0.0.7", "172.31.255.254", "192.168.1.20", "169.254.10.20"]) {
    const masked = cleanBridgeDetail(`dial tcp ${ip}:443 refused`, OPTIONS);
    assert.ok(!masked.includes(ip) && masked.includes("<IP>"), `private IPv4 leaked ${ip}: ${masked}`);
  }
  for (const ip of ["fe80::1", "fd12:3456:789a::1", "fc00::1", "::1"]) {
    const masked = cleanBridgeDetail(`dial ${ip} refused`, OPTIONS);
    assert.ok(!masked.includes(ip) && masked.includes("<INTERNAL_HOST>"), `private IPv6 leaked ${ip}: ${masked}`);
  }
});

test("229-1 (原228-A AE-R1 plugin): internal-domain and IP-literal e-mails stay whole e-mail placeholders", () => {
  const raw = "mail alice@corp.internal or bob.smith@mail.corp or carol@sub.corp.internal or alice@[192.168.1.20] or alice@[10.0.0.7] or dave@[IPv6:fe80::1] or erin@[IPv6:fc00::1]";
  const out = cleanBridgeDetail(raw, OPTIONS);
  assert.equal(out, `mail ${PLACEHOLDER} or ${PLACEHOLDER} or ${PLACEHOLDER} or ${PLACEHOLDER} or ${PLACEHOLDER} or ${PLACEHOLDER} or ${PLACEHOLDER}`);
  for (const fragment of ["alice", "bob.smith", "carol", "dave", "erin", "corp.internal", "mail.corp", "192.168.1.20", "10.0.0.7", "fe80::1", "fc00::1", "@<host>", "[<ip>]"]) {
    assert.ok(!out.includes(fragment), `leaked ${fragment}: ${out}`);
  }
  assert.equal(cleanBridgeDetail(out, OPTIONS), out);
});

test("229-1 (原228-A AE-R1 plugin): declared network masking stays ahead of the shared 800-char detail cap", () => {
  const raw = `${"a".repeat(792)} db.corp.internal at 172.20.5.9 ${"b".repeat(100)}`;
  const out = cleanBridgeDetail(raw, OPTIONS);
  assert.ok(out.length <= 800, `cap respected: ${out.length}`);
  for (const fragment of ["db.corp", "corp.internal", "172.20.5.9", "172.20"]) {
    assert.ok(!out.includes(fragment), `truncation leaked ${fragment}: ${out}`);
  }
  assert.equal(cleanBridgeDetail("plain message", OPTIONS), "plain message");
});
