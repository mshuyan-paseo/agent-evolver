/**
 * verify:ui — real-browser DOM render + real-click E2E gate (dispatch 82-B1, R26 G3).
 *
 * Runs the REAL agent-evolver settings screen inside the faithful Paseo 0.22.1
 * PageLayout + Modal.Content shell (tests/ui-browser/browser-host.jsx) in
 * headless Chromium/Edge via playwright-core. Covers the fix-51d font-scale
 * requirement with REAL computed styles (getComputedStyle), the host modal
 * scroll contract (scrollHeight/clientHeight + scroll-to-bottom reachability),
 * and real clicks across all four top tabs and the methodology modal tabs.
 *
 * Run: npm run verify:ui   (node --test tests/ui-browser/verify-ui.mjs)
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchHeadlessChromium } from './launch-chromium.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const hostFile = join(repoRoot, 'tests', 'ui-browser', 'browser-host.jsx');

const bundle = await build({
  entryPoints: [join(repoRoot, 'tests', 'ui-browser', 'fixture.jsx')],
  bundle: true, write: false, format: 'iife', sourcemap: 'inline',
  plugins: [{
    name: 'browser-host',
    setup(builder) {
      builder.onResolve({ filter: /^(browser-test-host|react-native|@getpaseo\/plugin(?:\/client(?:\/ui)?)?)$/ }, () => ({ path: 'host', namespace: 'browser-test' }));
      builder.onLoad({ filter: /.*/, namespace: 'browser-test' }, () => ({ contents: readFileSync(hostFile, 'utf8'), loader: 'jsx', resolveDir: repoRoot }));
    },
  }],
});
const html = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;padding:0;height:100%}body{font:14px system-ui;color:#1a1a1e;background:#fff}#root{height:100vh}</style><div id="root"></div><script>${bundle.outputFiles[0].text.replaceAll('</script', '<\\/script')}</script>`;
const server = createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(html); });
await new Promise((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise));
const browser = await launchHeadlessChromium();
const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
page.setDefaultTimeout(15000);
const pageErrors = [];
const consoleErrors = [];
page.on('pageerror', (error) => pageErrors.push(error.stack ?? error.message));
page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
await page.goto(`http://127.0.0.1:${server.address().port}`);

after(async () => {
  await browser.close();
  await new Promise((resolvePromise) => server.close(resolvePromise));
});

const fx = (fn, arg) => page.evaluate(fn, arg);
const resetAndMount = async (theme) => {
  await fx(async (themeArg) => {
    window.fixture.reset();
    await window.fixture.mount(themeArg ? { theme: themeArg } : {});
  }, theme ?? null);
  await page.getByRole('button', { name: '查看规则', exact: true }).waitFor({ state: 'visible' });
};
const openMethodology = async () => {
  await page.getByRole('button', { name: '查看规则', exact: true }).click();
  await page.locator('[role="dialog"]').waitFor({ state: 'visible' });
};
const expandCore = async () => {
  await page.getByRole('button', { name: 'CORE.md: 查看全文', exact: true }).click();
  await page.waitForFunction(() => {
    const spans = [...document.querySelectorAll('[role="dialog"] span')];
    return spans.some((s) => s.children.length === 0 && s.textContent.includes('【全文末尾标记】'));
  });
};
/** Computed styles of the expanded CORE.md full-text leaf span. */
const coreTextStyles = () => fx(() => {
  const span = [...document.querySelectorAll('[role="dialog"] span')]
    .find((s) => s.children.length === 0 && s.textContent.includes('【全文末尾标记】'));
  if (!span) return null;
  const style = getComputedStyle(span);
  return { fontSize: style.fontSize, lineHeight: style.lineHeight };
});

test('four top tabs switch with real clicks without collapse or blank panels', async () => {
  await resetAndMount();
  const anchors = [
    { tab: '概览', anchor: () => page.locator('[data-row-label="规则版本"]') },
    { tab: '规则生成', anchor: () => page.getByText('采集', { exact: true }) },
    { tab: '订阅与应用', anchor: () => page.getByText('订阅设置', { exact: true }) },
    { tab: '核心与维护', anchor: () => page.getByText('规则仓库', { exact: true }) },
  ];
  for (const { tab, anchor } of anchors) {
    await page.getByRole('tab', { name: tab, exact: true }).click();
    assert.equal(await page.getByRole('tab', { name: tab, exact: true }).getAttribute('aria-selected'), 'true');
    const target = anchor();
    await target.first().waitFor({ state: 'visible' });
    const rect = await target.first().evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { height: r.height, width: r.width };
    });
    assert.ok(rect.height > 0 && rect.width > 0, `tab ${tab} content must have real pixels: ${JSON.stringify(rect)}`);
    const tablistRect = await page.getByRole('tablist').evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { height: r.height, width: r.width };
    });
    assert.ok(tablistRect.height > 0, `tablist must not collapse on ${tab}`);
  }
  // Back to overview: the always-mounted panel is visible again.
  await page.getByRole('tab', { name: '概览', exact: true }).click();
  await page.locator('[data-row-label="规则版本"]').waitFor({ state: 'visible' });
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(consoleErrors, []);
});

test('rule full text scales with injected host font size 18 (computed 18px / 28px)', async () => {
  // Host appearance font-size injection: theme.fontSize.base = 18.
  await resetAndMount({
    colors: {
      surface0: '#ffffff', surface1: '#fafafa', surface2: '#f4f4f5', surface3: '#e4e4e7',
      foreground: '#1a1a1e', foregroundMuted: '#71717a', border: '#e4e4e7',
      borderAccent: '#a1a1aa', accent: '#20744A', accentForeground: '#ffffff',
      statusDanger: '#b04138', statusSuccess: '#20744A', statusWarning: '#d4a44a',
    },
    fontSize: { sm: 12, base: 18, lg: 16, xl: 18 },
  });
  await openMethodology();
  await expandCore();
  const styles = await coreTextStyles();
  assert.ok(styles, 'expanded CORE.md full text must render');
  assert.equal(styles.fontSize, '18px', 'computed font size must follow the injected host size');
  assert.equal(styles.lineHeight, '28px', 'lineHeight must stay proportional (round(18 * 1.55) = 28)');
});

test('old host without font injection falls back to computed 14px / 22px', async () => {
  // Older hosts pass no theme.fontSize at all.
  await resetAndMount({
    colors: {
      surface0: '#ffffff', surface1: '#fafafa', surface2: '#f4f4f5', surface3: '#e4e4e7',
      foreground: '#1a1a1e', foregroundMuted: '#71717a', border: '#e4e4e7',
      borderAccent: '#a1a1aa', accent: '#20744A', accentForeground: '#ffffff',
      statusDanger: '#b04138', statusSuccess: '#20744A', statusWarning: '#d4a44a',
    },
  });
  await openMethodology();
  await expandCore();
  const styles = await coreTextStyles();
  assert.ok(styles, 'expanded CORE.md full text must render');
  assert.equal(styles.fontSize, '14px');
  assert.equal(styles.lineHeight, '22px', 'round(14 * 1.55) = 22');
});

test('long rule text scrolls to the bottom inside the host modal scroll container', async () => {
  await resetAndMount();
  await openMethodology();
  assert.equal(await page.locator('[role="dialog"]').getAttribute('aria-label'), '规则 · 1.0.0');
  await expandCore();
  const before = await fx(() => {
    const card = document.querySelector('[data-modal-card]');
    const sc = document.querySelector('[data-modal-scroll-container] [data-scrollview]');
    const span = [...document.querySelectorAll('[role="dialog"] span')]
      .find((s) => s.children.length === 0 && s.textContent.includes('【全文末尾标记】'));
    const node = span.firstChild;
    const idx = node.data.indexOf('【全文末尾标记】');
    const range = document.createRange();
    range.setStart(node, idx); range.setEnd(node, node.data.length);
    const tail = range.getBoundingClientRect();
    const scRect = sc.getBoundingClientRect();
    return {
      cardHeight: card.getBoundingClientRect().height,
      viewport: window.innerHeight,
      scrollHeight: sc.scrollHeight,
      clientHeight: sc.clientHeight,
      tailTop: tail.top,
      scBottom: scRect.bottom,
    };
  });
  // The host desktopCard caps at 85% of the viewport; the long text overflows
  // the host-owned scroll container and the tail starts BELOW the fold.
  assert.ok(before.cardHeight <= before.viewport * 0.85 + 1, `desktopCard maxHeight 85%% violated: ${JSON.stringify(before)}`);
  assert.ok(before.scrollHeight > before.clientHeight, `long text must overflow the modal scroll container: ${JSON.stringify(before)}`);
  assert.ok(before.tailTop > before.scBottom, 'the tail must start below the fold before scrolling');
  // Real scroll to the very bottom: the tail marker becomes reachable.
  await fx(() => {
    const sc = document.querySelector('[data-modal-scroll-container] [data-scrollview]');
    sc.scrollTop = sc.scrollHeight;
  });
  await page.waitForFunction(() => {
    const sc = document.querySelector('[data-modal-scroll-container] [data-scrollview]');
    return sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2;
  });
  const after = await fx(() => {
    const sc = document.querySelector('[data-modal-scroll-container] [data-scrollview]');
    const span = [...document.querySelectorAll('[role="dialog"] span')]
      .find((s) => s.children.length === 0 && s.textContent.includes('【全文末尾标记】'));
    const node = span.firstChild;
    const idx = node.data.indexOf('【全文末尾标记】');
    const range = document.createRange();
    range.setStart(node, idx); range.setEnd(node, node.data.length);
    const tail = range.getBoundingClientRect();
    const scRect = sc.getBoundingClientRect();
    return { tailTop: tail.top, tailBottom: tail.bottom, tailHeight: tail.height, scTop: scRect.top, scBottom: scRect.bottom };
  });
  assert.ok(after.tailHeight > 0, 'the tail marker must have real pixels');
  assert.ok(after.tailTop >= after.scTop - 1 && after.tailBottom <= after.scBottom + 1, `tail must be fully reachable inside the scroll container: ${JSON.stringify(after)}`);
});

test('methodology modal inner tabs switch with real clicks and close returns to the screen', async () => {
  await resetAndMount();
  await openMethodology();
  const dialog = page.locator('[role="dialog"]');
  // principles (default)
  await dialog.getByText('核心原则', { exact: true }).waitFor({ state: 'visible' });
  await dialog.getByRole('tab', { name: '技能', exact: true }).click();
  await dialog.getByRole('button', { name: 'methodology-diagnosis: 查看全文', exact: true }).waitFor({ state: 'visible' });
  await dialog.getByRole('tab', { name: '候选', exact: true }).click();
  await dialog.locator('[data-row-label="x"]').waitFor({ state: 'visible' });
  await dialog.getByText('工程加固建议', { exact: true }).waitFor({ state: 'visible' });
  await dialog.getByRole('tab', { name: '历史', exact: true }).click();
  await dialog.getByRole('button', { name: 'CHANGELOG.md: 查看全文', exact: true }).waitFor({ state: 'visible' });
  assert.equal(await dialog.getByRole('tab', { name: '历史', exact: true }).getAttribute('aria-selected'), 'true');
  // Close via the host header close button: the dialog unmounts, screen stays.
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await page.locator('[role="dialog"]').waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '查看规则', exact: true }).waitFor({ state: 'visible' });
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(consoleErrors, []);
});