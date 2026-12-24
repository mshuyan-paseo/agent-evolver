/**
 * Dispatch 228-A (AE-R1 / AE-R2), updated by dispatch 229-1 for AE's declarative adoption:
 * the former repo-local `private-network.ts` pre/post pass is DELETED. The root CLI error
 * funnel and public rollback sanitizer each make ONE call to the shared 560-vector master
 * with AE's `network` declaration. Stage order inside the master keeps whole-address e-mail
 * masking ahead of private/internal network identifiers, so `alice@corp.internal` can never
 * degrade to `local@<host>`. Tests retain every privacy assertion and now also pin 229-1 U1/U2.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { sanitizePublicRollbackReason } from "../dist/pack/publish.js";
import { redactCliErrorText } from "../dist/utils/safe-error-text.js";

test("229-1 (原228-A AE-R1): root redactCliErrorText masks internal domains and private/link-local/ULA addresses via the declared shared policy", () => {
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

test("229-1 (原228-A AE-R1): e-mail addresses on internal domains and IP literals are masked whole, never half-masked as local@<host>", () => {
  const raw = "mail alice@corp.internal or bob.smith@mail.corp or carol@sub.corp.internal or alice@[192.168.1.20] or alice@[10.0.0.7]";
  const out = redactCliErrorText(raw);
  assert.equal(out, "mail <EMAIL> or <EMAIL> or <EMAIL> or <EMAIL> or <EMAIL>");
  for (const fragment of ["alice", "bob.smith", "carol", "corp.internal", "mail.corp", "192.168.1.20", "10.0.0.7", "<host>", "[<ip>]"]) {
    assert.ok(!out.includes(fragment), `leaked ${fragment}: ${out}`);
  }
  assert.equal(redactCliErrorText(out), out);
});

test("229-1 (原228-A AE-R1): declared network masking precedes the shared length cap so a straddling identifier never leaks a prefix", () => {
  const raw = `${"a".repeat(792)} db.corp.internal at 172.20.5.9 ${"b".repeat(100)}`;
  const out = redactCliErrorText(raw);
  assert.ok(out.length <= 800, `cap respected: ${out.length}`);
  for (const fragment of ["db.corp", "corp.internal", "172.20.5.9", "172.20"]) {
    assert.ok(!out.includes(fragment), `truncation leaked ${fragment}: ${out}`);
  }
  assert.equal(redactCliErrorText("plain message"), "plain message");
  assert.equal(redactCliErrorText(""), "");
});

test("229-1 (原228-A AE-R2): sanitizePublicRollbackReason masks e-mails on internal domains/IP literals whole in one shared call", () => {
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

test("229-1 (原228-A stage2): shared master masks RFC-style tagged IPv6 domain literals, U1-glued suffixes and non-P2 @ coordinates without a repo-local guard", () => {
  const raw = "mail alice@[IPv6:fe80::1] and bob@[ipv6:fc00::1]";
  assert.equal(sanitizePublicRollbackReason(raw), "mail <email> and <email>");
  for (const fragment of ["alice", "bob", "fe80::1", "fc00::1", "IPv6", "@<host>", "[<ip>]"]) {
    assert.ok(!sanitizePublicRollbackReason(raw).includes(fragment), `tagged IPv6 e-mail leaked ${fragment}`);
  }
  // A bare private IPv6 address is a NETWORK identifier, never half an e-mail.
  assert.equal(sanitizePublicRollbackReason("connect fe80::1 refused"), "connect <ip> refused");
  // U1: punctuation outside the fixed closed boundary and glued Chinese are swallowed whole.
  assert.equal(sanitizePublicRollbackReason("SMTP rejected alice@example.com-please"), "SMTP rejected <email>");
  assert.equal(sanitizePublicRollbackReason("联系 alice@example.中国失败"), "联系 <email>");
  assert.equal(sanitizePublicRollbackReason("owner alice@example.mov"), "owner <email>");
  // U2: only the allowed P2 package-coordinate form remains readable.
  assert.equal(sanitizePublicRollbackReason("package left-pad@1.3.0-rc ready"), "package left-pad@1.3.0-rc ready");
  assert.equal(sanitizePublicRollbackReason("asset icon@2x.webp ready"), "asset <email> ready");
});

test("229-1 (原228-A AE-R2): private hosts and IPv4/IPv6 identifiers away from e-mails are still masked whole", () => {
  const out = sanitizePublicRollbackReason("host db.prod.internal ip 172.20.5.9 v6 fd12:3456:789a::1 link fe80::1");
  assert.equal(out, "host <host> ip <ip> v6 <ip> link <ip>");
  assert.equal(sanitizePublicRollbackReason(out), out);
  assert.equal(sanitizePublicRollbackReason("plain reason"), "plain reason");
  assert.equal(sanitizePublicRollbackReason("   "), "Automated rollback");
});

// Dispatch 246-R76 final master (f4a21091…): closes first-round [修复引入-1]. A bare compressed
// private IPv6 with multiple hextets immediately after `@` must be swallowed whole by the e-mail
// span in BOTH root exits, never leaving `:3456:789a::1` / `:abcd::1` tails. This is a regression
// lock only: AE contains no local regex patch for this behavior.
test("246-R76 [修复引入-1关闭]: bare multi-hextet private IPv6 adjacent to @ is masked whole without tail residue in root redactCliErrorText and sanitizePublicRollbackReason", () => {
  const cases: Array<[string, string, string]> = [
    ["alice@fd12:3456:789a::1", "<EMAIL>", "<email>"],
    ["contact alice@fd12:3456:789a::1 now", "contact <EMAIL> now", "contact <email> now"],
    ["owner alice@fe80:abcd::1", "owner <EMAIL>", "owner <email>"],
    ["mail alice@fd12:3456:789a::1 and bob@fe80:abcd::1 now", "mail <EMAIL> and <EMAIL> now", "mail <email> and <email> now"],
  ];
  for (const [raw, cliExpected, rollbackExpected] of cases) {
    const cli = redactCliErrorText(raw);
    const rollback = sanitizePublicRollbackReason(raw);
    assert.equal(cli, cliExpected, `root CLI exact whole-address mask for ${raw}`);
    assert.equal(rollback, rollbackExpected, `public rollback exact whole-address mask for ${raw}`);
    for (const [exitName, out] of [["redactCliErrorText", cli], ["sanitizePublicRollbackReason", rollback]] as const) {
      for (const fragment of ["3456", "789a", "abcd", "::1", "alice", "fd12", "fe80"]) {
        assert.ok(!out.includes(fragment), `${exitName} leaked ${fragment} from ${raw}: ${out}`);
      }
      // The placeholder is not half-masked followed by an IPv6 tail (`<EMAIL>:...` / `<email>:...`).
      assert.ok(!/<(?:EMAIL|email)>:/.test(out), `${exitName} left a colon tail after placeholder: ${out}`);
    }
    assert.equal(redactCliErrorText(cli), cli, `redactCliErrorText idempotent for ${raw}`);
    assert.equal(sanitizePublicRollbackReason(rollback), rollback, `sanitizePublicRollbackReason idempotent for ${raw}`);
  }
  // Normal e-mail plus HTTP-style port remains fully readable as a port while the address is masked whole.
  assert.equal(redactCliErrorText("alice@example.com:8080"), "<EMAIL>:8080");
  assert.equal(sanitizePublicRollbackReason("alice@example.com:8080"), "<email>:8080");
  assert.equal(redactCliErrorText("server alice@example.com:8080 refused"), "server <EMAIL>:8080 refused");
  assert.equal(sanitizePublicRollbackReason("server alice@example.com:8080 refused"), "server <email>:8080 refused");
  assert.equal(redactCliErrorText("<EMAIL>:8080"), "<EMAIL>:8080");
  assert.equal(sanitizePublicRollbackReason("<email>:8080"), "<email>:8080");
  for (const out of [redactCliErrorText("alice@example.com:8080"), sanitizePublicRollbackReason("alice@example.com:8080")]) {
    assert.ok(!out.includes("alice") && !out.includes("example.com"));
  }
});
