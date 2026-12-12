/**
 * fix-r6-20261211 COMMON-R6 §6 / canonical-v3 ADOPTION — unit coverage for the
 * canonical STATIC v3 UI gate (check-ui-contract.mjs, fast hint: U1/U3/U4/U5a).
 * U2 and U5b are enforced by the RUNTIME ui-structure tests (tests/ui-structure),
 * not here. Scenarios: ① real plugin source clean; ② one violating fixture per
 * static rule with exact line; ③ compliant compositions no false positives;
 * local-module reachability scanned, server-only files excluded.
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { checkUiContract } from "../scripts/check-ui-contract.mjs";

async function makeFixture(t: TestContext, files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "evolver-ui-contract-"));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  for (const [name, content] of Object.entries(files)) {
    const target = join(dir, name);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
  return dir;
}

/** 1-based line of the first fixture line containing the marker. */
function lineOf(source: string, marker: string): number {
  const index = source.split("\n").findIndex((line) => line.includes(marker));
  assert.ok(index >= 0, `marker not found in fixture: ${marker}`);
  return index + 1;
}

test("ui-contract: ① real agent-evolver client source is U1/U3/U4/U5a clean", () => {
  const result = checkUiContract();
  assert.deepEqual(result.violations, []);
  assert.ok(result.scanned.length >= 3, "client entry graph must include the settings screens");
  assert.ok(result.scanned.some((file) => file.endsWith("index.client.tsx")));
  assert.ok(result.scanned.some((file) => file.endsWith("settings-screen.tsx")));
  assert.ok(result.scanned.some((file) => file.endsWith("plugin-settings.tsx")));
});

test("ui-contract: ② U1 — SettingsSection.trailing is caught with its exact line", async (t) => {
  const source = [
    'import { SettingsCard, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";',
    "export default function Fixture() {",
    "  return (",
    '    <SettingsSection title="t" trailing={<SettingsRow label="action" />}>',
    '      <SettingsCard><SettingsRow label="body" /></SettingsCard>',
    "    </SettingsSection>",
    "  );",
    "}",
    "",
  ].join("\n");
  const dir = await makeFixture(t, { "index.client.tsx": source });
  const result = checkUiContract(dir);
  // v3-r3 broadened U1: the trailing attribute itself AND the literal Settings*
  // row inside trailing are both flagged (heading/info slots are text/inline-only).
  assert.equal(result.violations.length, 2);
  const trailingLine = lineOf(source, "trailing=");
  for (const violation of result.violations) {
    assert.equal(violation.rule, "U1");
    assert.equal(violation.line, trailingLine);
    assert.ok(violation.file.endsWith("index.client.tsx"));
  }
});

test("ui-contract: ② U3 — empty and whitespace-only labels are caught with exact lines", async (t) => {
  const source = [
    'import { SettingsCard, SettingsRow } from "@getpaseo/plugin/client/ui";',
    "export default function Fixture() {",
    "  return (",
    "    <SettingsCard>",
    '      <SettingsRow label="" />',
    '      <SettingsRow label="   " />',
    '      <SettingsRow label={" "} />',
    '      <SettingsRow label="ok" />',
    "    </SettingsCard>",
    "  );",
    "}",
    "",
  ].join("\n");
  const dir = await makeFixture(t, { "index.client.tsx": source });
  const result = checkUiContract(dir);
  assert.equal(result.violations.length, 3);
  assert.ok(result.violations.every((v) => v.rule === "U3"));
  assert.deepEqual(
    result.violations.map((v) => v.line),
    [lineOf(source, 'label=""'), lineOf(source, 'label="   "'), lineOf(source, 'label={" "}')],
  );
});

test("ui-contract: ② U4 — nested SettingsCard is caught at any JSX depth", async (t) => {
  const source = [
    'import { View } from "react-native";',
    'import { SettingsCard, SettingsRow } from "@getpaseo/plugin/client/ui";',
    "export default function Fixture() {",
    "  return (",
    "    <SettingsCard>",
    "      <View>",
    "        <SettingsCard>",
    '          <SettingsRow label="inner" />',
    "        </SettingsCard>",
    "      </View>",
    "    </SettingsCard>",
    "  );",
    "}",
    "",
  ].join("\n");
  const dir = await makeFixture(t, { "index.client.tsx": source });
  const result = checkUiContract(dir);
  assert.equal(result.violations.length, 1);
  assert.equal(result.violations[0]!.rule, "U4");
  const innerCardLine = source
    .split("\n")
    .map((line, index) => (line.includes("<SettingsCard>") ? index + 1 : 0))
    .filter((line) => line > 0)
    .at(-1)!;
  assert.equal(result.violations[0]!.line, innerCardLine);
});

test("ui-contract: ③ compliant compositions produce no false positives", async (t) => {
  const source = [
    'import { Fragment } from "react";',
    'import { Text } from "react-native";',
    'import { Icon, SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSwitch, SidebarRow } from "@getpaseo/plugin/client/ui";',
    "function CustomAction() {",
    '  return <SettingsAction label="root action" actionLabel="go" onPress={() => {}} />;',
    "}",
    "function WholeCard() {",
    "  return (",
    "    <SettingsCard>",
    '      <SettingsRow label="card row a" />',
    '      <SettingsRow label="card row b" />',
    "    </SettingsCard>",
    "  );",
    "}",
    "export default function Fixture({ cond, items }: { cond: boolean; items: string[] }) {",
    "  return (",
    '    <SettingsSection title="t">',
    "      <SettingsCard>",
    "        <Fragment>",
    '          {cond && <SettingsSwitch label="x" value={cond} onValueChange={() => {}} />}',
    "        </Fragment>",
    '        {cond ? <SettingsRow label="yes" /> : <SettingsRow label="no" />}',
    '        {cond && <SettingsRow label="per-row conditional a" />}',
    '        {cond && <SettingsRow label="per-row conditional b" />}',
    '        {cond && [<SettingsRow key="a" label="keyed a" />, <SettingsRow key="b" label="keyed b" />]}',
    '        {items.map((item) => <SettingsRow key={item} label={item} />)}',
    "        <CustomAction />",
    "      </SettingsCard>",
    "      <WholeCard />",
    '      <SidebarRow icon="Plus" trailing={<Icon name="ChevronRight" />} onPress={() => {}} />',
    "    </SettingsSection>",
    "  );",
    "}",
    "",
  ].join("\n");
  const dir = await makeFixture(t, { "index.client.tsx": source });
  const result = checkUiContract(dir);
  assert.deepEqual(result.violations, []);
});

test("ui-contract: U5a — a Fragment carrying two rows in a SettingsCard child slot is caught", async (t) => {
  const source = [
    'import { SettingsCard, SettingsRow } from "@getpaseo/plugin/client/ui";',
    "export default function Fixture({ cond }: { cond: boolean }) {",
    "  return (",
    "    <SettingsCard>",
    "      {cond && <>",
    '        <SettingsRow label="a" />',
    '        <SettingsRow label="b" />',
    "      </>}",
    "    </SettingsCard>",
    "  );",
    "}",
    "",
  ].join("\n");
  const dir = await makeFixture(t, { "index.client.tsx": source });
  const result = checkUiContract(dir);
  assert.equal(result.violations.length, 1);
  assert.equal(result.violations[0]!.rule, "U5");
  assert.equal(result.violations[0]!.line, lineOf(source, "{cond && <>"));
});

test("ui-contract: U5a — a .map callback returning a Fragment with two rows is caught", async (t) => {
  const source = [
    'import { Fragment } from "react";',
    'import { SettingsCard, SettingsRow } from "@getpaseo/plugin/client/ui";',
    "export default function Fixture({ items }: { items: string[] }) {",
    "  return (",
    "    <SettingsCard>",
    "      {items.map((item) => (",
    '        <Fragment key={item}>',
    '          <SettingsRow label={item} />',
    '          <SettingsRow label={item + " detail"} />',
    "        </Fragment>",
    "      ))}",
    "    </SettingsCard>",
    "  );",
    "}",
    "",
  ].join("\n");
  const dir = await makeFixture(t, { "index.client.tsx": source });
  const result = checkUiContract(dir);
  assert.equal(result.violations.length, 1);
  assert.equal(result.violations[0]!.rule, "U5");
  assert.equal(result.violations[0]!.line, lineOf(source, "<Fragment key={item}>"));
});

test("ui-contract: rows reachable through local modules are scanned; server-only files are not", async (t) => {
  // U4 nested card in a transitively reachable client module (static v3 reports U4).
  const screen = [
    'import { SettingsCard, SettingsRow } from "@getpaseo/plugin/client/ui";',
    "export function Screen() {",
    "  return (",
    "    <SettingsCard>",
    "      <SettingsCard>",
    '        <SettingsRow label="nested" />',
    "      </SettingsCard>",
    "    </SettingsCard>",
    "  );",
    "}",
    "",
  ].join("\n");
  const dir = await makeFixture(t, {
    "index.client.tsx": 'import { Screen } from "./screen";\nexport default Screen;\n',
    "screen.tsx": screen,
    // A server-only file with the same violation must NOT be scanned by the UI gate.
    "index.server.ts": 'import { SettingsCard } from "@getpaseo/plugin/client/ui";\nexport const x = SettingsCard;\n',
  });
  const result = checkUiContract(dir);
  assert.equal(result.violations.length, 1);
  assert.equal(result.violations[0]!.rule, "U4");
  assert.ok(result.violations[0]!.file.endsWith("screen.tsx"));
  assert.ok(!result.scanned.some((file) => file.endsWith("index.server.ts")));
});
