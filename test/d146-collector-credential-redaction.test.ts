/**
 * Dispatch 146 (146-E): collector credential redaction. Key-name sensitivity is delegated
 * to the shared master's isSensitiveKeyName; this regression mirrors the synthetic probe
 * shapes (prefixed keys, JSON, plain assignments, --flag value, Chinese labels) and keeps
 * the existing local capabilities (SECRET_n numbering, JSON structure/arrays, PEM, Bearer).
 * All values are synthetic fixtures.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { redactText } from "../dist/collect/redactor.js";

const SECRET = "s3cr3t-val-0001";
const OPTS = { homeDir: "/home/zz" };
const KEYS = [
  "TOKEN", "token", "PASEO_TOKEN", "OPENAI_API_KEY", "DB_PASSWORD", "GH_TOKEN", "client_secret",
  "clientSecret", "accessToken", "my-api-key", "X-Auth-Token", "AWS_SECRET_ACCESS_KEY", "passwd", "pwd", "PGPASSWORD",
];

test("D146 collector masks prefixed/camel/snake/kebab keys across JSON, assignments and CLI flags", () => {
  const forms = [
    (k: string) => `${k}=${SECRET}`,
    (k: string) => `${k}='${SECRET}'`,
    (k: string) => `${k}="${SECRET}"`,
    (k: string) => `"${k}":"${SECRET}"`,
    (k: string) => `{"${k}":"${SECRET}"}`,
    (k: string) => `${k}: ${SECRET}`,
    (k: string) => `--${k} ${SECRET}`,
  ];
  for (const key of KEYS) {
    for (const form of forms) {
      const input = form(key);
      const out = redactText(input, OPTS);
      assert.ok(!/s3cr3t|val-0001/.test(out), `${key} leaked in ${input} -> ${out}`);
      assert.ok(out.includes("<REDACTED:SECRET_"), `${key} produced no numbered label: ${out}`);
      assert.equal(redactText(out, OPTS), out, `${key} not idempotent: ${out}`);
    }
  }
  // Chinese labels from the shared master: four labels × four separators, >=4 ASCII value chars.
  for (const label of ["密码", "口令", "密钥", "令牌"]) {
    for (const sep of ["：", ":", "=", "＝"]) {
      const input = `${label}${sep}${SECRET}`;
      const out = redactText(input, OPTS);
      assert.ok(!/s3cr3t|val-0001/.test(out), `Chinese label leaked ${input} -> ${out}`);
      assert.ok(out.includes(`${label}${sep}<REDACTED:SECRET_`), `${label} lost label/separator/placeholder: ${out}`);
      assert.equal(redactText(out, OPTS), out, `Chinese label not idempotent: ${out}`);
    }
  }
  // Existing local capabilities are retained: bearer scheme handling, PEM block, URL/userinfo.
  const bearer = redactText(`Authorization: Bearer ${SECRET}abcdefgh`, OPTS);
  assert.ok(!/s3cr3t|val-0001/.test(bearer), bearer);
  assert.ok(bearer.includes("<REDACTED:SECRET_"), bearer);
  const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIfixtureBody\n-----END RSA PRIVATE KEY-----";
  const maskedPem = redactText(`key ${pem} end`, OPTS);
  assert.ok(!maskedPem.includes("MIIfixtureBody"), maskedPem);
  assert.ok(maskedPem.includes("<REDACTED:SECRET_"), maskedPem);
  const url = redactText(`https://u:${SECRET}@h.com/x`, OPTS);
  assert.ok(!/s3cr3t|val-0001/.test(url), url);
});

test("D146 collector keeps prose, non-sensitive key exclusions and structured arrays intact", () => {
  // The two documented non-key shapes stay untouched (probe exceptions).
  for (const kept of [`mysql -p${SECRET}`, `offer#offer=${SECRET}`]) {
    assert.equal(redactText(kept, OPTS), kept, kept);
  }
  // Lookalike keys / prose / numeric arrays must not be masked.
  for (const kept of [
    `tokenizer=${SECRET}`, `tokenCount=12345678`, `secretName=${SECRET}`, `maxTokens=4096`,
    `passwordless=1`, "tokens: 123456 used", "token count is 5", "Report a token count (then continue) [optional]",
    `密码：未修改`, `密钥：见文档`, `口令：短`, `令牌：abc`,
    '{"token":[123456,7],"note":"non-secret structure"}',
  ]) {
    assert.equal(redactText(kept, OPTS), kept, `must stay untouched: ${kept}`);
  }
  // Arrays under a sensitive JSON key: long strings masked, short strings/numbers preserved.
  const arrayInput = JSON.stringify({ token: ["sampleToken", "sampleSecond", 123456, "short"], nested: { passwd: "sampleToken" } });
  const maskedArray = redactText(arrayInput, OPTS);
  assert.deepEqual(JSON.parse(maskedArray), {
    token: ["<REDACTED:SECRET_1>", "<REDACTED:SECRET_2>", 123456, "short"],
    nested: { passwd: "<REDACTED:SECRET_1>" },
  });
  // Embedded JSON string inside prose maps plain assignments inside values without breaking structure.
  const embedded = 'response: {"token": ["sampleToken", "sampleSecond", 123456, "short"]}';
  assert.equal(redactText(embedded, OPTS),
    'response: {"token": ["<REDACTED:SECRET_1>", "<REDACTED:SECRET_2>", 123456, "short"]}');
  // Dispatch 146 contract change: prefixed sensitive lookalikes are masked with SECRET_n labels.
  assert.equal(redactText("sub_secret=notasecret non-token=notasecret", OPTS),
    "sub_secret=<REDACTED:SECRET_1> non-token=<REDACTED:SECRET_1>");
});
