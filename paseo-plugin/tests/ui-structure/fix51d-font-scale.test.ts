/**
 * fix-51d G4-07 — the methodology full-text view must scale with the host
 * theme.fontSize (accessibility font scaling), not a hardcoded 14. Inject a
 * non-default theme.fontSize.base=18, expand the CORE.md full text, and assert the
 * rendered <Text> uses fontSize 18 with a proportionally scaled lineHeight.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement as h } from "react";
import { act } from "react-test-renderer";
import { renderStructure, unmountStructure } from "../../scripts/ui-structure/structure-check.ts";
import { MethodologyModal } from "../../client/sections/methodology-modal.tsx";
import { evolverInspectRpc } from "../../shared/contracts.ts";

const theme = {
  colors: {
    accent: "#3b82f6", accentForeground: "#ffffff", border: "#d0d0d0",
    foreground: "#101010", foregroundMuted: "#606060",
    statusDanger: "#dc2626", statusSuccess: "#16a34a", statusWarning: "#d97706",
    surface0: "#f5f5f5", surface1: "#ffffff", surface2: "#ececec",
  },
  fontSize: { base: 18, sm: 13, lg: 20 },
} as any;

const inspectFull = evolverInspectRpc.output.parse({
  ok: true, version: "1.0.0", remoteUrl: null, branch: "main", packDir: "/pack",
  coreMarkdown: "# CORE\n\n全文内容",
  manifest: null, skills: [], changelogMarkdown: null, pendingReviews: [], hardenSuggestions: [],
  candidates: [], recentRetros: [], rollbackTags: [], error: null,
});

test("G4-07 full-text view fontSize follows theme.fontSize.base and lineHeight scales", async () => {
  const r = await renderStructure(h(MethodologyModal, {
    data: inspectFull, loading: false, error: null, theme, onClose: () => {}, refresh: () => {},
  }));
  try {
    // Expand the CORE.md full text (Document action label "CORE.md: 查看全文").
    const expand = r.root.findAllByProps({ accessibilityLabel: "CORE.md: 查看全文" })[0];
    assert.ok(expand, "the full-text expand action must exist");
    await act(async () => { expand.props.onPress(); });
    const fullText = r.root.findAll((n: any) =>
      n.type === "Text" && typeof n.props?.children === "string" && n.props.children.includes("全文内容"))[0];
    assert.ok(fullText, "the expanded full-text <Text> must render");
    const style = fullText.props.style;
    assert.equal(style.fontSize, 18, "full-text fontSize must equal theme.fontSize.base (18), not a hardcoded 14");
    assert.equal(style.lineHeight, Math.round(18 * 1.55), "lineHeight must scale proportionally with fontSize");
  } finally {
    unmountStructure(r);
  }
});

test("G4-07 full-text view falls back to 14/22 when the host injects no fontSize", async () => {
  const noFont = { colors: theme.colors } as any;
  const r = await renderStructure(h(MethodologyModal, {
    data: inspectFull, loading: false, error: null, theme: noFont, onClose: () => {}, refresh: () => {},
  }));
  try {
    const expand = r.root.findAllByProps({ accessibilityLabel: "CORE.md: 查看全文" })[0];
    await act(async () => { expand.props.onPress(); });
    const fullText = r.root.findAll((n: any) =>
      n.type === "Text" && typeof n.props?.children === "string" && n.props.children.includes("全文内容"))[0];
    assert.ok(fullText);
    assert.equal(fullText.props.style.fontSize, 14, "numeric fallback preserved for older hosts");
    assert.equal(fullText.props.style.lineHeight, 22, "default 14 -> 22 lineHeight preserved");
  } finally {
    unmountStructure(r);
  }
});
