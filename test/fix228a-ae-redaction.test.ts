/**
 * Dispatch 228-A (AE-R1 / AE-R2): the root CLI error funnel and the public rollback
 * reason must mask e-mails BEFORE private/internal network identifiers. Masking a
 * domain inside `alice@corp.internal` first would leave the local part (`alice@<host>`)
 * in public metadata; the shared funnel already redacts whole addresses, so the
 * private-network pass is appended AFTER it and never rewrites an e-mail.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { sanitizePublicRollbackReason } from "../dist/pack/publish.js";
import { isEmailAdjacent } from "../dist/utils/private-network.js";
import { redactCliErrorText } from "../dist/utils/safe-error-text.js";

test("228-A AE-R1: root redactCliErrorText masks internal domains and private/link-local/ULA addresses after e-mails", () => {
  const raw = "connect db.corp.internal at 172.20.5.9 / fe80::1 failed for api.prod.lan";
  const out = redactCliErrorText(raw);
  assert.equal(out, "connect <INTERNAL_HOST> at <IP> / <INTERNAL_HOST> failed for <INTERNAL_HOST>");
  assert.equal(redactCliErrorText(out), out, "network masking is idempotent");
  for (const fragment of ["db.corp.internal", "corp.internal", "172.20.5.9", "fe80::1", "api.prod.lan", "prod.lan"]) {
    assert.ok(!out.includes(fragment), `leaked ${fragment}: ${out}`);
  }
  for (const host of ["nas.lan", "printer.local", "build.corp", "api.internal", "db.prod.internal"]) {
    const masked = redactCliErrorText(`cannot reach ${host}`);
    assert.ok(!masked.includes(host), `internal host leaked ${host}: ${masked}`);
    assert.ok(masked.includes("<INTERNAL_HOST>"), masked);
  }
  for (const ip of ["10.0.0.7", "172.16.0.1", "172.31.255.254", "192.168.1.20", "169.254.10.20", "127.0.0.1"]) {
    const masked = redactCliErrorText(`dial tcp ${ip}:443 refused`);
    assert.ok(!masked.includes(ip), `private IPv4 leaked ${ip}: ${masked}`);
    assert.ok(masked.includes("<IP>"), masked);
  }
  for (const ip of ["fe80::1", "fd12:3456:789a::1", "fc00::1", "::1"]) {
    const masked = redactCliErrorText(`dial ${ip} refused`);
    assert.ok(!masked.includes(ip), `private IPv6 leaked ${ip}: ${masked}`);
    assert.ok(masked.includes("<INTERNAL_HOST>"), masked);
  }
  assert.equal(redactCliErrorText("build v1.2.3.4 still running"), "build v1.2.3.4 still running", "version-like numbers stay readable");
});

test("228-A AE-R1: e-mail addresses on internal domains and IP literals are masked whole, never half-masked as local@<host>", () => {
  const raw = "mail alice@corp.internal or bob.smith@mail.corp or carol@sub.corp.internal or alice@[192.168.1.20] or alice@[10.0.0.7]";
  const out = redactCliErrorText(raw);
  assert.equal(out, "mail <EMAIL> or <EMAIL> or <EMAIL> or <EMAIL> or <EMAIL>");
  for (const fragment of ["alice", "bob.smith", "carol", "corp.internal", "mail.corp", "192.168.1.20", "10.0.0.7", "<host>", "[<ip>]"]) {
    assert.ok(!out.includes(fragment), `leaked ${fragment}: ${out}`);
  }
  assert.equal(redactCliErrorText(out), out);
});

test("228-A AE-R1: network masking precedes the length cap so a straddling identifier never leaks a prefix", () => {
  const raw = `${"a".repeat(792)} db.corp.internal at 172.20.5.9 ${"b".repeat(100)}`;
  const out = redactCliErrorText(raw);
  assert.ok(out.length <= 800, `cap respected: ${out.length}`);
  for (const fragment of ["db.corp", "corp.internal", "172.20.5.9", "172.20"]) {
    assert.ok(!out.includes(fragment), `truncation leaked ${fragment}: ${out}`);
  }
  assert.equal(redactCliErrorText("plain message"), "plain message");
  assert.equal(redactCliErrorText(""), "");
});

test("228-A AE-R2: sanitizePublicRollbackReason masks e-mails on internal domains/IP literals BEFORE private hosts/IPs", () => {
  const cases: Array<[string, string]> = [
    ["rollback triggered by alice@corp.internal", "rollback triggered by <email>"],
    ["rollback triggered by alice@sub.corp.internal", "rollback triggered by <email>"],
    ["contact bob.smith@mail.corp for details", "contact <email> for details"],
    ["owner alice@[192.168.1.20]", "owner <email>"],
    ["owner alice@[10.0.0.7]", "owner <email>"],
    ["owner alice@[IPv6:fe80::1]", "owner <email>"],
    ["owner alice@[IPv6:fc00::1]", "owner <email>"],
    ["regression reported by alice@example.com", "regression reported by <email>"],
  ];
  for (const [raw, expected] of cases) {
    const out = sanitizePublicRollbackReason(raw);
    assert.equal(out, expected, `exact public metadata for ${raw}`);
    assert.equal(sanitizePublicRollbackReason(out), out, `idempotent: ${raw}`);
    for (const fragment of ["alice", "bob.smith", "corp.internal", "mail.corp", "192.168.1.20", "10.0.0.7", "fe80::1", "fc00::1"]) {
      assert.ok(!out.includes(fragment), `public metadata leaked ${fragment} from ${raw}: ${out}`);
    }
  }
});

test("228-A stage2: isEmailAdjacent recognizes RFC-style tagged IPv6 domain literals so the publish pre-guard leaves whole e-mails to the shared funnel", () => {
  const raw = "mail alice@[IPv6:fe80::1] and bob@[ipv6:fc00::1]";
  for (const literal of ["fe80::1", "fc00::1"]) {
    const offset = raw.indexOf(literal);
    assert.ok(offset > 0, literal);
    assert.equal(isEmailAdjacent(raw, offset), true, `old pre-guard regex would rewrite ${literal} inside the e-mail domain literal`);
  }
  const plain = "connect fe80::1 refused";
  assert.equal(isEmailAdjacent(plain, plain.indexOf("fe80::1")), false, "a bare IPv6 address is not e-mail-adjacent");
  assert.equal(isEmailAdjacent("contact alice@corp.internal now", "contact alice@corp.internal now".indexOf("corp.internal")), true);
  assert.equal(isEmailAdjacent("contact alice@sub.corp.internal now", "contact alice@sub.corp.internal now".indexOf("sub.corp.internal")), true);
  assert.equal(isEmailAdjacent("contact alice@[192.168.1.20]", "contact alice@[192.168.1.20]".indexOf("192.168.1.20")), true);
});

test("228-A AE-R2: private hosts and IPv4/IPv6 identifiers away from e-mails are still masked whole", () => {
  const out = sanitizePublicRollbackReason("host db.prod.internal ip 172.20.5.9 v6 fd12:3456:789a::1 link fe80::1");
  assert.equal(out, "host <host> ip <ip> v6 <ip> link <ip>");
  assert.equal(sanitizePublicRollbackReason(out), out);
  assert.equal(sanitizePublicRollbackReason("plain reason"), "plain reason");
  assert.equal(sanitizePublicRollbackReason("   "), "Automated rollback");
});
