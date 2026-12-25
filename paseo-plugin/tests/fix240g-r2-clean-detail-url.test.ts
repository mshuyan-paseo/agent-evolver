/**
 * 240-G-r2 (R100) D4: cleanDetail must clean noncanonical special-scheme URLs and userinfo split
 * by tab/CR/LF before the shared redaction funnel. All secrets are synthetic CANARY sentinels.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanBridgeDetail, cleanDetail } from "../server/core-lifecycle.ts";

const CLEANED_HTTPS = "clone https://host.example/repo.git failed";
const CLEANED_HTTP = "clone http://host.example/repo.git failed";
const CLEANED_WS = "clone ws://host.example/repo.git failed";
const CLEANED_WSS = "clone wss://host.example/repo.git failed";
const CLEANED_FTP = "clone ftp://host.example/repo.git failed";

const D4_CASES: Array<{ raw: string; expected: string }> = [
  { raw: "clone https://CANARYUSER:CANARYPASS@host.example/repo.git failed", expected: CLEANED_HTTPS },
  { raw: "clone https://CANARYUSER\t:CANARYPASS@host.example/repo.git failed", expected: CLEANED_HTTPS },
  { raw: "clone https://CANARYUSER\n:CANARYPASS@host.example/repo.git failed", expected: CLEANED_HTTPS },
  { raw: "clone https://CANARYUSER\r:CANARYPASS@host.example/repo.git failed", expected: CLEANED_HTTPS },
  { raw: "clone https://CANARY\tUSER:CANARYPASS@host.example/repo.git failed", expected: CLEANED_HTTPS },
  { raw: "clone https://CANARY\nUSER:CANARYPASS@host.example/repo.git failed", expected: CLEANED_HTTPS },
  { raw: "clone https://CANARY\rUSER:CANARYPASS@host.example/repo.git failed", expected: CLEANED_HTTPS },
  { raw: "clone https://CANARYUSER:CANARY\tPASS@host.example/repo.git failed", expected: CLEANED_HTTPS },
  { raw: "clone https://CANARYUSER:CANARY\nPASS@host.example/repo.git failed", expected: CLEANED_HTTPS },
  { raw: "clone https://CANARYUSER:CANARY\rPASS@host.example/repo.git failed", expected: CLEANED_HTTPS },
  { raw: "clone https://CANARYUSER:CANARY!PASS@host.example/repo.git failed", expected: CLEANED_HTTPS },
  { raw: "clone ht\ttps://CANARYUSER:CANARYPASS@host.example/repo.git failed", expected: CLEANED_HTTPS },
  { raw: "clone https:\t//CANARYUSER:CANARYPASS@host.example/repo.git failed", expected: CLEANED_HTTPS },
  { raw: "clone https:/\n/CANARYUSER:CANARYPASS@host.example/repo.git failed", expected: CLEANED_HTTPS },
  { raw: "clone https:\\\\CANARYUSER:CANARYPASS@host.example/repo.git failed", expected: CLEANED_HTTPS },
  { raw: "clone https:\\\\\\CANARYUSER:CANARYPASS@host.example/repo.git failed", expected: CLEANED_HTTPS },
  { raw: "clone https://\\CANARYUSER:CANARYPASS@host.example/repo.git failed", expected: CLEANED_HTTPS },
  { raw: "clone https:/\\CANARYUSER:CANARYPASS@host.example/repo.git failed", expected: CLEANED_HTTPS },
  { raw: "clone https:CANARYUSER:CANARYPASS@host.example/repo.git failed", expected: CLEANED_HTTPS },
  { raw: "clone https:/CANARYUSER:CANARYPASS@host.example/repo.git failed", expected: CLEANED_HTTPS },
  { raw: "clone https:///CANARYUSER:CANARYPASS@host.example/repo.git failed", expected: CLEANED_HTTPS },
  { raw: "clone https:////CANARYUSER:CANARYPASS@host.example/repo.git failed", expected: CLEANED_HTTPS },
  { raw: "clone HTTPS://CANARYUSER:CANARYPASS@host.example/repo.git failed", expected: CLEANED_HTTPS },
  { raw: "clone https:CANARYUSER:CANARYPASS@host.example/repo.git?token=CANARYQUERY failed", expected: CLEANED_HTTPS },
  { raw: "clone https:/host.example/repo.git#CANARYFRAG failed", expected: CLEANED_HTTPS },
  { raw: "clone https:CANARYUSER:CANARYPASS@host.example/repo.git?token=CANARYQUERY#CANARYFRAG failed", expected: CLEANED_HTTPS },
  { raw: "clone http:CANARYUSER:CANARYPASS@host.example/repo.git failed", expected: CLEANED_HTTP },
  { raw: "clone http:/CANARYUSER:CANARYPASS@host.example/repo.git failed", expected: CLEANED_HTTP },
  { raw: "clone ws://CANARYUSER:CANARYPASS@host.example/repo.git failed", expected: CLEANED_WS },
  { raw: "clone ws:CANARYUSER:CANARYPASS@host.example/repo.git failed", expected: CLEANED_WS },
  { raw: "clone wss:/CANARYUSER:CANARYPASS@host.example/repo.git failed", expected: CLEANED_WSS },
  { raw: "clone ftp:\\\\CANARYUSER:CANARYPASS@host.example/repo.git failed", expected: CLEANED_FTP },
];

test("240-G-r2 [D4]: cleanDetail and cleanBridgeDetail clean noncanonical/control-split special-scheme URLs before the shared funnel", () => {
  for (const { raw, expected } of D4_CASES) {
    for (const [name, clean] of [
      ["cleanDetail", (value: string) => cleanDetail(value, [])],
      ["cleanBridgeDetail", (value: string) => cleanBridgeDetail(value, {})],
    ] as const) {
      const out = clean(raw);
      const label = `${name} ${JSON.stringify(raw)}`;
      assert.ok(!out.includes("CANARY"), `${label} leaked CANARY sentinel: ${JSON.stringify(out)}`);
      assert.ok(!/[Cc][Aa][Nn][Aa][Rr][Yy]/.test(out), `${label} leaked case-folded sentinel: ${JSON.stringify(out)}`);
      assert.equal(out, expected, `${label} must produce the fully cleaned canonical URL`);
      assert.equal(clean(out), out, `${label} must be idempotent`);
    }
  }
  // Ordinary credential-free URLs followed by a real line break must not swallow the next line.
  for (const benign of ["https://host.example/path\nnext line no creds", "contact https://host.example\nnext line no creds"]) {
    assert.equal(cleanDetail(benign, []), benign);
    assert.equal(cleanBridgeDetail(benign, {}), benign);
  }
});
