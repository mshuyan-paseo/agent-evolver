import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { resolvePaths } from "../dist/paths.js";

function withPaseoHome(value: string | undefined, run: () => void): void {
  const original = process.env.PASEO_HOME;
  if (value === undefined) delete process.env.PASEO_HOME;
  else process.env.PASEO_HOME = value;
  try {
    run();
  } finally {
    if (original === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = original;
  }
}

const realHome = path.resolve(os.homedir());
const sandboxHome = path.resolve(os.tmpdir(), "ae-paseo-home-fixture");

test("Paseo metadata defaults to ~/.paseo when PASEO_HOME is unset or blank", () => {
  for (const value of [undefined, "", "   "]) {
    withPaseoHome(value, () => {
      const paths = resolvePaths({ homeDir: realHome });
      assert.equal(paths.paseoDir, path.join(realHome, ".paseo"));
      assert.equal(paths.paseoAgentsDir, path.join(realHome, ".paseo", "agents"));
    });
  }
});

test("PASEO_HOME overrides the Paseo metadata root for a real user home", () => {
  const custom = path.join(realHome, "custom-paseo");
  withPaseoHome(custom, () => {
    const paths = resolvePaths({ homeDir: realHome });
    assert.equal(paths.paseoDir, custom);
    assert.equal(paths.paseoAgentsDir, path.join(custom, "agents"));
    // Production calls resolvePaths() without an explicit home.
    assert.equal(resolvePaths().paseoDir, custom);
  });
});

test("PASEO_HOME expands a leading tilde for a real user home", () => {
  withPaseoHome("~/instances/paseo", () => {
    assert.equal(resolvePaths({ homeDir: realHome }).paseoDir, path.join(realHome, "instances", "paseo"));
  });
  withPaseoHome("~", () => {
    assert.equal(resolvePaths({ homeDir: realHome }).paseoDir, realHome);
  });
});

test("a sandboxed home ignores PASEO_HOME and stays inside the sandbox", () => {
  withPaseoHome(path.join(realHome, "real-paseo"), () => {
    const paths = resolvePaths({ homeDir: sandboxHome });
    assert.equal(paths.paseoDir, path.join(sandboxHome, ".paseo"));
    assert.equal(paths.paseoAgentsDir, path.join(sandboxHome, ".paseo", "agents"));
  });
});