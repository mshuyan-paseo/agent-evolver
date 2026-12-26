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

// Dispatch 246-R76 final master (f4a21091…): closes first-round [修复引入-1] on the plugin
// boundary too. Bare compressed private IPv6 (`fd12:3456:789a::1`, `fe80:abcd::1`) immediately
// after `@` must vanish whole with no hextet/`::1`/`alice` tail. AE plugin keeps its pre-existing
// source-address guard for colon-suffixed `user@host:port` forms; that convention is asserted as-is.
test("246-R76 [修复引入-1关闭]: bare multi-hextet private IPv6 adjacent to @ is masked whole in plugin cleanBridgeDetail without tail residue", () => {
  const cases: Array<[string, string]> = [
    ["alice@fd12:3456:789a::1", "[来源地址]"],
    ["contact alice@fd12:3456:789a::1 now", "contact [来源地址] now"],
    ["owner alice@fe80:abcd::1", "owner [来源地址]"],
    ["mail alice@fd12:3456:789a::1 and bob@fe80:abcd::1 now", "mail [来源地址] and [来源地址] now"],
  ];
  for (const [raw, expected] of cases) {
    const out = cleanBridgeDetail(raw, OPTIONS);
    assert.equal(out, expected, `plugin exact whole-span mask for ${raw}`);
    for (const fragment of ["3456", "789a", "abcd", "::1", "alice", "fd12", "fe80"]) {
      assert.ok(!out.includes(fragment), `cleanBridgeDetail leaked ${fragment} from ${raw}: ${out}`);
    }
    assert.ok(!out.includes(":"), `no colon/IPv6 tail after placeholder: ${out}`);
    assert.equal(cleanBridgeDetail(out, OPTIONS), out, `plugin idempotent for ${raw}`);
  }
  // Bracketed IPv6 literal e-mail is still a whole ordinary e-mail placeholder (not a bare leak).
  assert.equal(cleanBridgeDetail("owner alice@[fd12:3456:789a::1]", OPTIONS), "owner [邮箱已隐藏]");
  // Existing plugin boundary behavior is unchanged: plain e-mail is [邮箱已隐藏]; colon-suffixed
  // user@host:port is consumed whole by the pre-existing source-address guard ([来源地址]).
  assert.equal(cleanBridgeDetail("alice@example.com", OPTIONS), PLACEHOLDER);
  assert.equal(cleanBridgeDetail("alice@example.com:8080", OPTIONS), "[来源地址]");
  assert.equal(cleanBridgeDetail("server alice@example.com:8080 refused", OPTIONS), "server [来源地址] refused");
  assert.equal(cleanBridgeDetail("[来源地址]", OPTIONS), "[来源地址]");
  for (const out of [cleanBridgeDetail("alice@example.com:8080", OPTIONS), cleanBridgeDetail("mail alice@example.com:8080 now", OPTIONS)]) {
    assert.ok(!out.includes("alice") && !out.includes("example.com") && !out.includes("@"), `normal e-mail:port masked without address residue: ${out}`);
  }
});

// Dispatch 258-A authoritative master 8d87cd82…: lock the two regressions closed at the plugin
// boundary as well: JSON-escaped Windows paths and PGPASSWORD near/past the truncation window.
test("249-R76-sync [终审母版8d87回归关闭]: plugin cleanBridgeDetail masks JSON-escaped Windows paths and PGPASSWORD assignments without truncation fallback", () => {
  const jsonPath = String.raw`{"path":"D:\\Users\\bob\\secret.txt"}`;
  const jsonOut = cleanBridgeDetail(`open ${jsonPath} failed`, OPTIONS);
  // R142/r15: cleanDetail's configured source/OS-home policy uses AE's [来源地址] label.
  assert.equal(jsonOut, `open {"path":"[来源地址]"} failed`);
  for (const fragment of ["D:", "Users", "bob", "secret.txt", "\\\\"]) {
    assert.ok(!jsonOut.includes(fragment), `plugin leaked ${fragment} from JSON-escaped Windows path: ${jsonOut}`);
  }
  assert.equal(cleanBridgeDetail(jsonOut, OPTIONS), jsonOut);
  const jsonToken = String.raw`{"token":"D:\\Users\\bob\\secret.txt"}`;
  assert.equal(cleanBridgeDetail(jsonToken, OPTIONS), '{"token":"[REDACTED]"}');

  const secret = "fixturePgSecret123";
  assert.equal(cleanBridgeDetail(`PGPASSWORD=${secret} command failed`, OPTIONS), "PGPASSWORD=[REDACTED] command failed");
  assert.equal(cleanBridgeDetail(`PGPASSWORD="${secret}" command failed`, OPTIONS), 'PGPASSWORD="[REDACTED]" command failed');
  const longPrefix = cleanBridgeDetail(`${"x".repeat(750)} PGPASSWORD=${secret} tail-marker`, OPTIONS);
  const longSuffix = cleanBridgeDetail(`PGPASSWORD=${secret} ${"y".repeat(900)}`, OPTIONS);
  assert.ok(longPrefix.includes("PGPASSWORD=[REDACTED]") && longPrefix.includes("tail-marker"), longPrefix);
  for (const out of [longPrefix, longSuffix]) {
    assert.ok(!out.includes(secret) && !out.includes("fixturePg") && !/PGPASSWORD=(?!\[REDACTED\])/.test(out), `plugin PGPASSWORD leaked or fallback truncated: ${out}`);
  }
  for (const raw of [`PGPASSWORD=${secret} command failed`, `PGPASSWORD="${secret}" command failed`, `${"x".repeat(750)} PGPASSWORD=${secret} tail-marker`, `open ${jsonPath} failed`]) {
    const once = cleanBridgeDetail(raw, OPTIONS);
    assert.equal(cleanBridgeDetail(once, OPTIONS), once, "plugin authoritative-regression mask idempotent");
  }
});
