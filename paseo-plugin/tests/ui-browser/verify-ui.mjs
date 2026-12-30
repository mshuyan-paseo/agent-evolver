/**
 * verify:ui — real-browser DOM render + real-click E2E gate (dispatch 82-B1, R26 G3).
 *
 * Runs the REAL agent-evolver settings screen inside the faithful Paseo 0.22.4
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
import { sanitizeForRpc } from '../../server/result-sanitize.ts';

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
// fix-154 AE-01: the browser fixture is a stand-in host, but its evolver.tool-library
// responses cross the REAL server sanitizer in this Node process before reaching the modal.
await page.exposeFunction('__evolverSanitizeToolLibrary', (raw) =>
  sanitizeForRpc('evolver.tool-library', raw, { cliPath: 'C:/Users/demo/.agent-evolver/bin/evolver.js', evolverHome: 'C:/Users/demo/.agent-evolver' }));
await page.goto(`http://127.0.0.1:${server.address().port}`);

after(async () => {
  await browser.close();
  await new Promise((resolvePromise) => server.close(resolvePromise));
});

const fx = (fn, arg) => page.evaluate(fn, arg);
const resetAndMount = async (theme, mountOptions = {}) => {
  await fx(async ({ themeArg, options }) => {
    window.fixture.reset();
    await window.fixture.mount({ ...options, ...(themeArg ? { theme: themeArg } : {}) });
  }, { themeArg: theme ?? null, options: mountOptions });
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
  assert.equal(await page.locator('[role="dialog"]').getAttribute('aria-label'), '规则 · 1.6.0');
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
  // R32: the candidate row is a custom card row (FieldRow), located by its text.
  await dialog.getByText('未验证就宣称完成', { exact: true }).first().waitFor({ state: 'visible' });
  await dialog.getByText('工程加固建议', { exact: true }).waitFor({ state: 'visible' });
  await dialog.getByRole('tab', { name: '历史', exact: true }).click();
  await dialog.getByRole('button', { name: '查看原始更新记录（CHANGELOG.md）: 查看全文', exact: true }).waitFor({ state: 'visible' });
  assert.equal(await dialog.getByRole('tab', { name: '历史', exact: true }).getAttribute('aria-selected'), 'true');
  // Close via the host header close button: the dialog unmounts, screen stays.
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await page.locator('[role="dialog"]').waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '查看规则', exact: true }).waitFor({ state: 'visible' });
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(consoleErrors, []);
});

// ---------------------------------------------------------------------------
// R32 (dispatch 107-A): plain-language conclusion-first report cards, folded
// secondary details with real clicks, zero bare English enums in the rules
// modal, and the version-card history timeline with folded older versions.
// ---------------------------------------------------------------------------

const openReport = async () => {
  await page.getByRole('button', { name: '查看', exact: true }).click();
  await page.locator('[role="dialog"][aria-label="进化报告"]').waitFor({ state: 'visible' });
  return page.locator('[role="dialog"][aria-label="进化报告"]');
};
const dialogText = (dialog) => dialog.evaluate((el) => el.innerText);
const assertNoRawHtml = (text) => {
  for (const tag of ['<details', '</details>', '<summary', '</summary>']) {
    assert.ok(!text.includes(tag), 'dialog must never expose raw HTML tags: ' + tag);
  }
};

test('R32 report modal renders conclusion cards and expands folded details with a real click', async () => {
  await resetAndMount();
  const dialog = await openReport();
  await dialog.getByText('需要你做什么', { exact: true }).waitFor({ state: 'visible' });
  let text = await dialogText(dialog);
  assert.ok(text.includes('已发布新版本 1.6.0'), 'conclusion card must show the headline');
  assert.ok(text.includes('系统怎么处理'), 'conclusion card must show the handling row');
  assert.ok(text.includes('本次变化'), 'changes card must render');
  assert.ok(text.includes('明确完成条件，避免误报。'), 'changes bullets must render');
  assert.ok(!text.includes('账号使用'), 'account details must stay folded by default');
  assert.ok(!text.includes('上一版效果'), 'previous-version coverage must stay folded');
  assertNoRawHtml(text);
  await dialog.getByRole('button', { name: '详细依据与技术细节: 展开', exact: true }).click();
  await dialog.getByText('账号使用', { exact: false }).first().waitFor({ state: 'visible' });
  text = await dialogText(dialog);
  assert.ok(text.includes('上一版效果'), 'expanding must reveal previous-version coverage');
  assert.ok(text.includes('mock/fixture'), 'expanding must reveal diagnostics');
  assertNoRawHtml(text);
  await dialog.getByRole('button', { name: '详细依据与技术细节: 收起', exact: true }).click();
  text = await dialogText(dialog);
  assert.ok(!text.includes('账号使用'), 'collapsing must hide the details again');
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await page.locator('[role="dialog"]').waitFor({ state: 'detached' });
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(consoleErrors, []);
});

test('R32 legacy report with details blocks renders zero raw HTML tags', async () => {
  await resetAndMount();
  const legacyMarkdown = [
    '# 进化失败', '',
    '**需要你做什么**：无', '',
    '**系统会怎么处理**：旧版报告未记录系统处理情况。', '',
    '## 依据', '', '- 保留旧证据', '',
    '<details><summary>技术细节</summary>', '',
    '- 错误摘要：rename (EPERM)', '',
    '</details>', '',
  ].join('\n');
  // Swap the read fixture INSIDE the browser context (the RPC double lives there).
  await fx((markdown) => {
    const original = window.fixture.rpcImpls['evolver.reports'];
    window.__originalReports = original;
    window.fixture.rpcImpls['evolver.reports'] = async (input) => {
      const result = await original(input);
      if (input?.action === 'read') {
        return { ...result, report: { ...result.report, outcome: 'failed', headline: '进化失败', important: true }, markdown };
      }
      return result;
    };
  }, legacyMarkdown);
  try {
    const dialog = await openReport();
    await dialog.getByText('进化失败', { exact: false }).first().waitFor({ state: 'visible' });
    let text = await dialogText(dialog);
    assertNoRawHtml(text);
    await dialog.getByRole('button', { name: '详细依据与技术细节: 展开', exact: true }).click();
    await dialog.getByText('保留旧证据', { exact: false }).first().waitFor({ state: 'visible' });
    text = await dialogText(dialog);
    assert.ok(text.includes('错误摘要：rename (EPERM)'), 'legacy technical summary must render');
    assertNoRawHtml(text);
    await dialog.getByRole('button', { name: '关闭', exact: true }).click();
    await page.locator('[role="dialog"]').waitFor({ state: 'detached' });
  } finally {
    await fx(() => { window.fixture.rpcImpls['evolver.reports'] = window.__originalReports; });
  }
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(consoleErrors, []);
});

test('R32 methodology principles and candidates show plain Chinese labels without raw enums', async () => {
  await resetAndMount();
  await openMethodology();
  const dialog = page.locator('[role="dialog"]');
  await dialog.getByText('生效中', { exact: true }).waitFor({ state: 'visible' });
  let text = await dialogText(dialog);
  assert.ok(text.includes('观察中'), 'probation must render as the Chinese badge');
  assert.ok(text.includes('诊断') && text.includes('验证'), 'domains must render in Chinese');
  assert.ok(!text.includes('diagnosis · active'), 'no bare English enum row');
  assert.ok(!text.includes('diagnosis'), 'the raw domain value must not render');
  // Expand one principle: the four CORE.md elements become visible.
  await dialog.getByRole('button', { name: '展开要点', exact: true }).first().click();
  await dialog.getByText('先读当前源码与运行证据', { exact: false }).first().waitFor({ state: 'visible' });
  text = await dialogText(dialog);
  for (const element of ['触发', '动作', '反模式', '自检']) {
    assert.ok(text.includes(element), 'expanded principle must show ' + element);
  }
  // Candidates tab: Chinese summary title + status badge, raw class folded.
  await dialog.getByRole('tab', { name: '候选', exact: true }).click();
  await dialog.getByText('未验证就宣称完成', { exact: true }).first().waitFor({ state: 'visible' });
  text = await dialogText(dialog);
  assert.ok(text.includes('观察中'), 'candidate status badge must render in Chinese');
  assert.ok(text.includes('出现 2 次'), 'occurrence count must render');
  assert.ok(text.includes('自动钩子'), 'hardening mechanism must render in Chinese');
  assert.ok(!text.includes('observing'), 'the raw candidate status must stay folded');
  assert.ok(!text.includes('unverified-completion'), 'the raw mistake class must stay folded');
  await dialog.getByRole('button', { name: '展开详情', exact: true }).first().click();
  await dialog.getByText('把演示成功当成稳定可靠', { exact: false }).first().waitFor({ state: 'visible' });
  text = await dialogText(dialog);
  assert.ok(text.includes('unverified-completion'), 'the raw class is available on demand');
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await page.locator('[role="dialog"]').waitFor({ state: 'detached' });
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(consoleErrors, []);
});

test('R32 history tab groups versions into cards with older versions folded', async () => {
  await resetAndMount();
  await openMethodology();
  const dialog = page.locator('[role="dialog"]');
  await dialog.getByRole('tab', { name: '历史', exact: true }).click();
  await dialog.getByText('1.6.0', { exact: true }).waitFor({ state: 'visible' });
  let text = await dialogText(dialog);
  for (const version of ['1.6.0', '1.5.0', '1.4.0', '1.3.0', '1.2.0']) {
    assert.ok(text.includes(version), 'recent version card must render: ' + version);
  }
  assert.ok(!text.includes('1.1.0') && !text.includes('1.0.0'), 'older versions must stay folded by default');
  assert.ok(text.includes('新增') && text.includes('优化') && text.includes('回滚'), 'Chinese type badges must render');
  assert.ok(text.includes('新增完成校验钩子。'), 'version bullets must render');
  assert.ok(!text.includes('### Added'), 'the raw changelog must stay folded');
  await dialog.getByRole('button', { name: '更早的历史版本（2）: 展开', exact: true }).click();
  await dialog.getByText('1.1.0', { exact: true }).waitFor({ state: 'visible' });
  text = await dialogText(dialog);
  assert.ok(text.includes('1.0.0'), 'expanding must reveal every older version card');
  await dialog.getByRole('button', { name: '查看原始更新记录（CHANGELOG.md）: 查看全文', exact: true }).click();
  await dialog.getByText('### Added', { exact: false }).first().waitFor({ state: 'visible' });
  text = await dialogText(dialog);
  assert.ok(text.includes('初始种子包。'), 'the raw changelog full text must expand on demand');
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await page.locator('[role="dialog"]').waitFor({ state: 'detached' });
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(consoleErrors, []);
});

// ---------------------------------------------------------------------------
// R33 (dispatch 107-B): tool experience library modal — plain-Chinese tool and
// script cards with anti-misuse boundaries, host filtering (including a remote
// host WITHOUT the plugin), real toggle/delete clicks with Confirm, and the
// host profile tab with installed / remote-backflow badges. Zero bare English
// enums, zero pageerror / console error.
// ---------------------------------------------------------------------------

const openToolLibrary = async () => {
  await page.getByRole('button', { name: '查看工具库', exact: true }).click();
  await page.locator('[role="dialog"][aria-label="工具经验库"]').waitFor({ state: 'visible' });
  return page.locator('[role="dialog"][aria-label="工具经验库"]');
};
const assertNoRawToolEnums = (text) => {
  const rawEnums = ['read-only', 'destructive', 'active', 'disabled', 'available', 'unavailable', 'degraded', 'preferred', 'gui', 'cli', 'mcp', 'browser', 'desktop-app', 'system', 'windows', 'linux', 'macos'];
  for (const raw of rawEnums) {
    // Exclude hyphenated kebab-case tool IDs (e.g. container-cli), matching only standalone enums.
    assert.ok(!new RegExp('(?<![A-Za-z0-9-])' + raw.replace(/-/g, '\\-') + '(?![A-Za-z0-9-])').test(text), 'raw English enum leaked: ' + raw);
  }
};

test('R33 tool library modal shows plain-Chinese tool cards, anti-misuse boundaries and script auth badges', async () => {
  await resetAndMount();
  const dialog = await openToolLibrary();
  await dialog.getByText('无头浏览器', { exact: true }).first().waitFor({ state: 'visible' });
  let text = await dialogText(dialog);
  assert.ok(text.includes('容器命令行'), 'second tool card must render');
  assert.ok(text.includes('用真实浏览器内核跑页面验证与截图'), 'tool summary must render');
  assert.ok(text.includes('不适用于'), 'anti-misuse section must be labelled');
  assert.ok(text.includes('不是接口压测工具，严禁用于并发请求轰炸'), 'notFor boundary must be visible');
  assert.ok(text.includes('不是虚拟机管理器，严禁套用虚拟机操作'), 'second notFor boundary must be visible');
  assert.ok(text.includes('已启用'), 'tool status badge must be Chinese');
  assertNoRawToolEnums(text);
  // Expand the first tool: playbook + script side-effect badges + auth notes.
  await dialog.getByRole('button', { name: '展开详情', exact: true }).first().click();
  await dialog.getByText('【工具手册末尾标记】', { exact: false }).first().waitFor({ state: 'visible' });
  text = await dialogText(dialog);
  assert.ok(text.includes('只读') && text.includes('写入'), 'side-effect badges must be Chinese');
  assert.ok(text.includes('只读脚本，可直接复用'), 'read-only auth note must render');
  assert.ok(text.includes('有副作用脚本，使用前必须确认在当前会话授权范围内'), 'write auth note must render');
  assert.ok(text.includes('打开指定地址并输出页面标题'), 'script summary must render');
  assertNoRawToolEnums(text);
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await page.locator('[role="dialog"]').waitFor({ state: 'detached' });
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(consoleErrors, []);
});

test('R33 host filter narrows the tool list and includes the remote host without the plugin', async () => {
  await resetAndMount();
  const dialog = await openToolLibrary();
  await dialog.getByText('无头浏览器', { exact: true }).first().waitFor({ state: 'visible' });
  // Open the host SelectRow and pick the remote host (hasEvolver:false).
  await dialog.getByRole('button', { name: '主机: 全部主机', exact: true }).click();
  await dialog.getByRole('radio', { name: '远程构建机', exact: true }).click();
  await dialog.getByText('容器命令行', { exact: true }).first().waitFor({ state: 'visible' });
  await page.waitForFunction(() => {
    const dialogEl = document.querySelector('[role="dialog"][aria-label="工具经验库"]');
    return dialogEl && !dialogEl.innerText.includes('无头浏览器');
  });
  const text = await dialogText(dialog);
  assert.ok(text.includes('管理本地容器与镜像'), 'the remote host tool must render');
  assertNoRawToolEnums(text);
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await page.locator('[role="dialog"]').waitFor({ state: 'detached' });
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(consoleErrors, []);
});

test('R33 real clicks disable and enable a script, and delete one behind a Confirm dialog', async () => {
  await resetAndMount();
  const dialog = await openToolLibrary();
  await dialog.getByRole('button', { name: '展开详情', exact: true }).first().click();
  await dialog.getByText('打开指定地址并输出页面标题', { exact: false }).first().waitFor({ state: 'visible' });
  // Disable the first script: the disabled badge appears.
  await dialog.getByRole('button', { name: '停用脚本', exact: true }).first().click();
  await dialog.getByText('已停用', { exact: true }).first().waitFor({ state: 'visible' });
  // Enable it again: the disabled badge disappears.
  await dialog.getByRole('button', { name: '启用脚本', exact: true }).first().click();
  await page.waitForFunction(() => {
    const dialogEl = document.querySelector('[role="dialog"][aria-label="工具经验库"]');
    return dialogEl && !dialogEl.innerText.includes('已停用');
  });
  // Delete the first script behind a Confirm dialog.
  await dialog.getByRole('button', { name: '删除脚本', exact: true }).first().click();
  const confirm = page.locator('[role="dialog"][aria-label="删除脚本"]');
  await confirm.waitFor({ state: 'visible' });
  await confirm.getByRole('button', { name: '确认删除', exact: true }).click();
  await confirm.waitFor({ state: 'detached' });
  await page.waitForFunction(() => {
    const dialogEl = document.querySelector('[role="dialog"][aria-label="工具经验库"]');
    return dialogEl && !dialogEl.innerText.includes('打开指定地址并输出页面标题');
  });
  const text = await dialogText(dialog);
  assert.ok(text.includes('截取当前页面'), 'the other script must stay');
  assertNoRawToolEnums(text);
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await page.locator('[role="dialog"]').waitFor({ state: 'detached' });
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(consoleErrors, []);
});

test('fix-154 AE-01 real browser clicks on a 40-char script send its original scriptId for disable, enable and delete', async () => {
  await resetAndMount();
  assert.equal(await fx(() => typeof window.__evolverSanitizeToolLibrary), 'function', 'the real server sanitizer bridge must be active');
  const longId = await fx(() => window.fixture.longToolScriptId);
  assert.equal(longId, 'playwright-cli-launch-persistent-context');
  assert.equal(longId.length, 40);
  const dialog = await openToolLibrary();
  await dialog.getByRole('button', { name: '展开详情', exact: true }).first().click();
  const longSummary = '启动持久化浏览器会话并保留登录状态';
  await dialog.getByText(longSummary, { exact: false }).first().waitFor({ state: 'visible' });
  // open-page, capture-screen, then the appended long-id script: all start active.
  const disableButtons = dialog.getByRole('button', { name: '停用脚本', exact: true });
  await disableButtons.nth(2).waitFor({ state: 'visible' });
  assert.equal(await disableButtons.count(), 3);
  await disableButtons.nth(2).click();
  await dialog.getByText('已停用', { exact: true }).first().waitFor({ state: 'visible' });
  const toggleCalls = () => fx(() => window.fixture.rpcCalls
    .filter((call) => call.name === 'evolver.tool-library' && call.input?.action === 'toggle')
    .map((call) => ({ toolId: call.input.toolId, scriptId: call.input.scriptId, status: call.input.status })));
  let toggles = await toggleCalls();
  assert.equal(toggles.length, 1);
  assert.deepEqual(toggles[0], { toolId: 'headless-browser', scriptId: longId, status: 'disabled' });

  // Enabling the same row must also carry the original id.
  await dialog.getByRole('button', { name: '启用脚本', exact: true }).first().click();
  await page.waitForFunction(() => {
    const dialogEl = document.querySelector('[role="dialog"][aria-label="工具经验库"]');
    return dialogEl && !dialogEl.innerText.includes('已停用');
  });
  toggles = await toggleCalls();
  assert.equal(toggles.length, 2);
  assert.deepEqual(toggles[1], { toolId: 'headless-browser', scriptId: longId, status: 'active' });

  // Delete that same long-id script behind the real Confirm dialog.
  const deleteButtons = dialog.getByRole('button', { name: '删除脚本', exact: true });
  assert.equal(await deleteButtons.count(), 3);
  await deleteButtons.nth(2).click();
  const confirm = page.locator('[role="dialog"][aria-label="删除脚本"]');
  await confirm.waitFor({ state: 'visible' });
  await confirm.getByRole('button', { name: '确认删除', exact: true }).click();
  await confirm.waitFor({ state: 'detached' });
  await page.waitForFunction((summary) => {
    const dialogEl = document.querySelector('[role="dialog"][aria-label="工具经验库"]');
    return dialogEl && !dialogEl.innerText.includes(summary);
  }, longSummary);
  const deleteCalls = await fx(() => window.fixture.rpcCalls
    .filter((call) => call.name === 'evolver.tool-library' && call.input?.action === 'delete' && call.input.scriptId)
    .map((call) => ({ toolId: call.input.toolId, scriptId: call.input.scriptId })));
  assert.deepEqual(deleteCalls, [{ toolId: 'headless-browser', scriptId: longId }]);
  const emittedIds = await fx(() => window.fixture.rpcCalls
    .filter((call) => call.name === 'evolver.tool-library' && call.input && Object.prototype.hasOwnProperty.call(call.input, 'scriptId'))
    .map((call) => call.input.scriptId));
  assert.deepEqual(emittedIds, [longId, longId, longId], 'disable, enable and delete must all emit the original id');
  console.log('fix-154 AE-01 emitted scriptId calls:', JSON.stringify({ toggles, deleteCalls }));
  const text = await dialogText(dialog);
  assert.ok(text.includes('打开指定地址并输出页面标题') && text.includes('截取当前页面'), 'the two short-id scripts must remain');
  assert.ok(!text.includes(longSummary), 'only the long-id script is deleted');
  assertNoRawToolEnums(text);
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await page.locator('[role="dialog"]').waitFor({ state: 'detached' });
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(consoleErrors, []);
});

test('R33 host profile tab shows installed and remote-backflow badges with Chinese tool statuses', async () => {
  await resetAndMount();
  const dialog = await openToolLibrary();
  await dialog.getByRole('tab', { name: '主机画像', exact: true }).click();
  await dialog.getByText('公司台式机', { exact: true }).first().waitFor({ state: 'visible' });
  await dialog.getByText('远程构建机', { exact: true }).first().waitFor({ state: 'visible' });
  const text = await dialogText(dialog);
  assert.ok(text.includes('已装插件'), 'installed host badge must render');
  assert.ok(text.includes('远程回流') && text.includes('未装插件'), 'remote backflow badge must render');
  assert.ok(text.includes('优先'), 'preferred status must be Chinese');
  assert.ok(text.includes('可用'), 'available status must be Chinese');
  assert.ok(text.includes('不可用'), 'unavailable status must be Chinese');
  assert.ok(text.includes('custom-linter'), 'uncatalogued remote backflow toolId must render');
  assert.ok(text.includes('未建工具手册'), 'missing manual hint must render');
  assert.ok(text.includes('2.1.0') && text.includes('仅静态检查'), 'version and notes must render');
  assert.ok(text.includes('受限'), 'degraded status pill must render in Chinese');
  assert.ok(!text.includes('暂无工具记录'), 'host with records must not misreport empty');
  assertNoRawToolEnums(text);
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await page.locator('[role="dialog"]').waitFor({ state: 'detached' });
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(consoleErrors, []);
});

test('G3-AE-03 deleting a referenced tool keeps its host profile record visible without empty placeholder', async () => {
  await resetAndMount();
  const dialog = await openToolLibrary();
  await dialog.getByText('容器命令行', { exact: true }).first().waitFor({ state: 'visible' });
  await dialog.getByRole('button', { name: '展开详情', exact: true }).nth(1).click();
  await dialog.getByRole('button', { name: '删除工具', exact: true }).click();
  const confirm = page.locator('[role="dialog"][aria-label="删除工具"]');
  await confirm.waitFor({ state: 'visible' });
  await confirm.getByRole('button', { name: '确认删除', exact: true }).click();
  await confirm.waitFor({ state: 'detached' });
  await page.waitForFunction(() => {
    const dialogEl = document.querySelector('[role="dialog"][aria-label="工具经验库"]');
    return dialogEl && !dialogEl.innerText.includes('容器命令行');
  });
  await dialog.getByRole('tab', { name: '主机画像', exact: true }).click();
  await dialog.getByText('container-cli', { exact: true }).first().waitFor({ state: 'visible' });
  const text = await dialogText(dialog);
  assert.ok(text.includes('未建工具手册'), 'deleted tool record must explain missing manual');
  assert.ok(text.includes('可用') && text.includes('不可用'), 'host tool status pills must stay visible');
  assert.ok(!text.includes('暂无工具记录'), 'must not render empty placeholder');
  assertNoRawToolEnums(text);
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await page.locator('[role="dialog"]').waitFor({ state: 'detached' });
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(consoleErrors, []);
});

// ---------------------------------------------------------------------------
// 228-A / AE-R4 (dispatch 227-Z2): mobile acceptance for the real settings screen
// inside the faithful Paseo 0.22.4 compact host: narrow 390x844 and 320x667
// viewports, bottom sheet capped at the initial 65% snap point with safe-area
// content padding, internal host-owned scrolling for long rule/report/tool manual
// text, unclipped buttons, and a simulated soft-keyboard inset where a focused
// input in a real Confirm dialog stays visible and operable.
// ---------------------------------------------------------------------------
const MOBILE_VIEWPORTS = [
  { width: 390, height: 844, label: '390x844' },
  { width: 320, height: 667, label: '320x667' },
];

const rectOf = (r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height });

test('228-A AE-R4 mobile: top tabs fit without truncation or horizontal overflow at 390x844 and 320x667, and switch with real clicks', async () => {
  try {
    for (const vp of MOBILE_VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await resetAndMount(null, { compact: true });
      const layout = await fx(() => {
        const tablist = document.querySelector('[role="tablist"]');
        const tabs = [...tablist.querySelectorAll('[role="tab"]')];
        return {
          viewport: { width: window.innerWidth, height: window.innerHeight },
          document: { scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth },
          body: { scrollWidth: document.body.scrollWidth },
          tablist: (() => { const r = tablist.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; })(),
          tabs: tabs.map((tab) => {
            const label = tab.querySelector('span');
            const tr = tab.getBoundingClientRect();
            const lr = label.getBoundingClientRect();
            const style = getComputedStyle(label);
            return {
              name: label.textContent,
              tab: { left: tr.left, right: tr.right, top: tr.top, bottom: tr.bottom, width: tr.width, height: tr.height },
              label: { left: lr.left, right: lr.right, top: lr.top, bottom: lr.bottom, width: lr.width, height: lr.height },
              scrollWidth: label.scrollWidth, clientWidth: label.clientWidth,
              overflow: style.overflow, whiteSpace: style.whiteSpace,
            };
          }),
        };
      });
      assert.equal(layout.viewport.width, vp.width, vp.label);
      assert.equal(layout.tabs.length, 4, `${vp.label} four top tabs`);
      assert.ok(layout.document.scrollWidth <= vp.width && layout.body.scrollWidth <= vp.width, `${vp.label} no horizontal page overflow: ${JSON.stringify(layout.document)} body=${layout.body.scrollWidth}`);
      assert.ok(layout.tablist.left >= 0 && layout.tablist.right <= vp.width + 0.5, `${vp.label} tablist inside viewport: ${JSON.stringify(layout.tablist)}`);
      assert.ok(layout.tablist.width > 0 && layout.tablist.height > 0, `${vp.label} tablist has real pixels`);
      for (const tab of layout.tabs) {
        assert.ok(tab.tab.width > 0 && tab.tab.height >= 32, `${vp.label} ${tab.name} real hit box: ${JSON.stringify(tab.tab)}`);
        assert.ok(tab.tab.left >= layout.tablist.left - 0.5 && tab.tab.right <= layout.tablist.right + 0.5, `${vp.label} ${tab.name} inside tablist: ${JSON.stringify(tab)}`);
        assert.ok(tab.label.width > 0 && tab.label.height > 0, `${vp.label} ${tab.name} label has real pixels`);
        assert.ok(tab.label.left >= tab.tab.left - 0.5 && tab.label.right <= tab.tab.right + 0.5, `${vp.label} ${tab.name} label must not be clipped by its tab: ${JSON.stringify(tab)}`);
        assert.ok(tab.label.top >= tab.tab.top - 0.5 && tab.label.bottom <= tab.tab.bottom + 0.5, `${vp.label} ${tab.name} label must not overflow vertically: ${JSON.stringify(tab)}`);
        assert.ok(tab.scrollWidth <= tab.clientWidth + 1, `${vp.label} ${tab.name} text is truncated: scrollWidth=${tab.scrollWidth} clientWidth=${tab.clientWidth}`);
      }
      const anchors = [
        { tab: '概览', anchor: () => page.locator('[data-row-label="规则版本"]') },
        { tab: '规则生成', anchor: () => page.getByText('采集', { exact: true }) },
        { tab: '订阅与应用', anchor: () => page.getByText('订阅设置', { exact: true }) },
        { tab: '核心与维护', anchor: () => page.getByText('规则仓库', { exact: true }) },
      ];
      for (const { tab, anchor } of anchors) {
        await page.getByRole('tab', { name: tab, exact: true }).click();
        assert.equal(await page.getByRole('tab', { name: tab, exact: true }).getAttribute('aria-selected'), 'true', `${vp.label} ${tab} selected`);
        const target = anchor();
        await target.first().waitFor({ state: 'visible' });
        const rect = await target.first().evaluate((el) => { const r = el.getBoundingClientRect(); return { width: r.width, height: r.height }; });
        assert.ok(rect.height > 0 && rect.width > 0, `${vp.label} tab ${tab} content has real pixels: ${JSON.stringify(rect)}`);
      }
      await page.getByRole('tab', { name: '概览', exact: true }).click();
      await page.locator('[data-row-label="规则版本"]').waitFor({ state: 'visible' });
      assert.deepEqual(pageErrors, [], `${vp.label} page errors`);
      assert.deepEqual(consoleErrors, [], `${vp.label} console errors`);
    }
  } finally {
    await page.setViewportSize({ width: 1200, height: 900 });
  }
});

/** Measures a compact-host dialog: sheet surface, 65% cap, host-owned scroller and tail marker rect. */
async function sheetMetrics(dialog, tailText) {
  return dialog.evaluate((card, tail) => {
    const rect = (r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height });
    const sc = card.querySelector('[data-modal-scroll-container] [data-scrollview]');
    const handle = card.querySelector('[data-sheet-handle]');
    const out = {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      surface: card.getAttribute('data-surface'),
      card: rect(card.getBoundingClientRect()),
      handle: handle ? rect(handle.getBoundingClientRect()) : null,
      scroller: null,
      tail: null,
    };
    if (!sc) return out;
    const sr = sc.getBoundingClientRect();
    out.scroller = {
      ...rect(sr), scrollTop: sc.scrollTop, scrollHeight: sc.scrollHeight, clientHeight: sc.clientHeight,
      overflowY: getComputedStyle(sc).overflowY, scrollPaddingBottom: getComputedStyle(sc).paddingBottom,
    };
    // Content safe-area padding sits on the scroll content wrapper (host BottomSheet safe-area hook).
    const content = sc.querySelector('[data-scrollview-content]');
    out.contentPaddingBottom = content ? getComputedStyle(content.firstElementChild ?? content).paddingBottom : null;
    const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const idx = node.data.indexOf(tail);
      if (idx < 0) continue;
      const range = document.createRange();
      range.setStart(node, idx);
      range.setEnd(node, idx + tail.length);
      const rr = range.getBoundingClientRect();
      if (rr.width > 0 || rr.height > 0) { out.tail = rect(rr); break; }
    }
    return out;
  }, tailText);
}

async function assertSheetScrollsToBottom(dialog, vp, tailText, label, { tailIsFinal = true } = {}) {
  const before = await sheetMetrics(dialog, tailText);
  assert.equal(before.surface, 'sheet', `${label}/${vp.label} compact host must present the sheet surface: ${JSON.stringify(before)}`);
  assert.ok(before.handle && before.handle.height > 0, `${label}/${vp.label} bottom sheet drag handle rendered`);
  assert.ok(before.card.height <= vp.height * 0.65 + 1, `${label}/${vp.label} bottom sheet must be capped at the initial 65% snap point: ${JSON.stringify(before.card)}`);
  assert.ok(before.card.bottom <= vp.height + 0.5 && before.card.bottom >= vp.height - 1.5, `${label}/${vp.label} bottom sheet anchored above the bottom keyboard inset: ${JSON.stringify(before.card)}`);
  assert.ok(before.card.left >= -0.5 && before.card.right <= vp.width + 0.5, `${label}/${vp.label} sheet stays inside the narrow viewport: ${JSON.stringify(before.card)}`);
  assert.ok(before.scroller, `${label}/${vp.label} host-owned modal scroller exists`);
  assert.ok(['auto', 'scroll'].includes(before.scroller.overflowY), `${label}/${vp.label} scroller really scrolls: ${before.scroller.overflowY}`);
  assert.ok(before.scroller.top >= before.card.top - 0.5 && before.scroller.bottom <= before.card.bottom + 0.5, `${label}/${vp.label} scroller is bounded by the sheet: ${JSON.stringify(before.scroller)}`);
  assert.ok(before.scroller.scrollHeight > before.scroller.clientHeight, `${label}/${vp.label} long content overflows the bounded sheet scroller: ${JSON.stringify(before.scroller)}`);
  assert.ok(before.tail && (before.tail.width > 0 || before.tail.height > 0), `${label}/${vp.label} tail marker "${tailText}" renders: ${JSON.stringify(before.tail)}`);
  assert.ok(before.tail.top > before.scroller.bottom - 1, `${label}/${vp.label} tail starts below the fold before scrolling: tail=${JSON.stringify(before.tail)} scroller=${JSON.stringify(before.scroller)}`);
  if (tailIsFinal) {
    // Real scroll inside the host-owned ScrollView to its very bottom.
    await dialog.evaluate((card) => {
      const sc = card.querySelector('[data-modal-scroll-container] [data-scrollview]');
      sc.scrollTop = sc.scrollHeight;
    });
    await page.waitForFunction((tail) => {
      const dialogs = [...document.querySelectorAll('[data-modal-card]')];
      for (const card of dialogs) {
        const sc = card.querySelector('[data-modal-scroll-container] [data-scrollview]');
        if (!sc) continue;
        if (card.innerText.includes(tail) && sc.scrollTop > 0) return sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2;
      }
      return false;
    }, tailText);
  } else {
    // The tool manual is followed by host/script rows, so its last line is not the modal's
    // final node. Scroll just enough to bring the manual's own tail onto the visible sheet,
    // then continue to the modal's very bottom to prove the whole scroller is usable.
    await dialog.evaluate((card, tail) => {
      const sc = card.querySelector('[data-modal-scroll-container] [data-scrollview]');
      const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const idx = node.data.indexOf(tail);
        if (idx < 0) continue;
        const range = document.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + tail.length);
        const tr = range.getBoundingClientRect();
        if (tr.width <= 0 && tr.height <= 0) continue;
        sc.scrollTop += tr.bottom - sc.getBoundingClientRect().bottom;
        break;
      }
    }, tailText);
    await page.waitForFunction((tail) => {
      const dialogs = [...document.querySelectorAll('[data-modal-card]')];
      for (const card of dialogs) {
        const sc = card.querySelector('[data-modal-scroll-container] [data-scrollview]');
        if (!sc || !card.innerText.includes(tail) || sc.scrollTop <= 0) continue;
        const sr = sc.getBoundingClientRect();
        const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
          const idx = node.data.indexOf(tail);
          if (idx < 0) continue;
          const range = document.createRange();
          range.setStart(node, idx);
          range.setEnd(node, idx + tail.length);
          const tr = range.getBoundingClientRect();
          if (tr.width <= 0 && tr.height <= 0) continue;
          return tr.top >= sr.top - 1 && tr.bottom <= sr.bottom + 1;
        }
      }
      return false;
    }, tailText);
  }
  const after = await sheetMetrics(dialog, tailText);
  assert.ok(after.scroller.scrollTop > 0, `${label}/${vp.label} scroller moved: ${JSON.stringify(after.scroller)}`);
  assert.ok(after.tail.top >= after.scroller.top - 1 && after.tail.bottom <= after.scroller.bottom + 1, `${label}/${vp.label} tail must be fully reachable inside the sheet scroller: tail=${JSON.stringify(after.tail)} scroller=${JSON.stringify(after.scroller)}`);
  if (tailIsFinal) {
    assert.ok(after.scroller.scrollTop + after.scroller.clientHeight >= after.scroller.scrollHeight - 2, `${label}/${vp.label} scroller reached its bottom: ${JSON.stringify(after.scroller)}`);
  } else {
    await dialog.evaluate((card) => {
      const sc = card.querySelector('[data-modal-scroll-container] [data-scrollview]');
      sc.scrollTop = sc.scrollHeight;
    });
    await page.waitForFunction((tail) => {
      const dialogs = [...document.querySelectorAll('[data-modal-card]')];
      for (const card of dialogs) {
        const sc = card.querySelector('[data-modal-scroll-container] [data-scrollview]');
        if (!sc) continue;
        if (card.innerText.includes(tail) && sc.scrollTop > 0) return sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2;
      }
      return false;
    }, tailText);
    const bottom = await sheetMetrics(dialog, tailText);
    assert.ok(bottom.scroller.scrollTop > after.scroller.scrollTop, `${label}/${vp.label} modal continues below the manual to its own bottom: ${JSON.stringify(bottom.scroller)}`);
  }
  assert.ok(after.card.height <= vp.height * 0.65 + 1, `${label}/${vp.label} sheet stays capped after scrolling`);
  return after;
}

test('228-A AE-R4 mobile: bottom sheet caps at 65% and long rule text, report and tool manual scroll to bottom; dialog buttons stay unclipped', async () => {
  try {
    for (const vp of MOBILE_VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await resetAndMount(null, { compact: true });
      await fx(() => window.fixture.setSafeArea({ top: 0, bottom: 24 }));

      // 1. Long methodology rule full text inside the bottom sheet.
      await openMethodology();
      await expandCore();
      const methodology = page.locator('[role="dialog"]');
      const ruleMetrics = await assertSheetScrollsToBottom(methodology, vp, '【全文末尾标记】', 'methodology');
      assert.equal(ruleMetrics.contentPaddingBottom, '24px', `${vp.label} safe-area bottom inset is applied to scroll content while keyboard is hidden`);
      await methodology.getByRole('button', { name: '关闭', exact: true }).click();
      await page.locator('[role="dialog"]').waitFor({ state: 'detached' });

      // 2. Long evolution report with its folded technical details expanded.
      const report = await openReport();
      await report.getByRole('button', { name: '详细依据与技术细节: 展开', exact: true }).click();
      await report.getByText('mock/fixture', { exact: false }).first().waitFor({ state: 'visible' });
      await assertSheetScrollsToBottom(report, vp, '未用备用执行器', 'report');
      await report.getByRole('button', { name: '关闭', exact: true }).click();
      await report.waitFor({ state: 'detached' });

      // 3. Long tool manual: wrap the real RPC fixture's read response in-browser with a long
      // playbook (tail marker preserved) so the real Modal renders genuinely overflowing manual text.
      await fx(() => {
        const original = window.fixture.rpcImpls['evolver.tool-library'];
        window.__originalToolLibrary228a = original;
        const filler = '操作步骤说明：先确认主机与地址，再执行只读脚本；每次执行前核对输出并保留证据。\n'.repeat(36);
        window.fixture.rpcImpls['evolver.tool-library'] = async (input) => {
          const result = await original(input);
          if (input?.action === 'read' && input?.id === 'headless-browser' && result?.ok && result?.mode === 'detail') {
            return { ...result, playbook: result.playbook.replace('【工具手册末尾标记】', filler + '【工具手册末尾标记】') };
          }
          return result;
        };
      });
      try {
        const tools = await openToolLibrary();
        await tools.getByRole('button', { name: '展开详情', exact: true }).first().click();
        await tools.getByText('【工具手册末尾标记】', { exact: false }).first().waitFor({ state: 'visible' });
        await assertSheetScrollsToBottom(tools, vp, '【工具手册末尾标记】', 'tool-manual', { tailIsFinal: false });

        // 4. Buttons in a real Confirm dialog (Cancel / Confirm + header close) are fully inside
        // the narrow sheet and their labels are not clipped.
        await tools.getByRole('button', { name: '删除脚本', exact: true }).first().click();
        const confirm = page.locator('[role="dialog"][aria-label="删除脚本"]');
        await confirm.waitFor({ state: 'visible' });
        const buttons = await confirm.evaluate((card) => {
          const cr = card.getBoundingClientRect();
          return [...card.querySelectorAll('[role="button"]')].map((button) => {
            const r = button.getBoundingClientRect();
            const label = button.querySelector('span') ?? button;
            const lr = label.getBoundingClientRect();
            return {
              name: button.getAttribute('aria-label') ?? label.textContent,
              rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height },
              label: { left: lr.left, right: lr.right, width: lr.width, height: lr.height, scrollWidth: label.scrollWidth, clientWidth: label.clientWidth },
              card: { left: cr.left, right: cr.right, top: cr.top, bottom: cr.bottom },
              surface: card.getAttribute('data-surface'),
            };
          });
        });
        assert.ok(buttons.length >= 3, `${vp.label} confirm exposes header close + cancel + confirm buttons: ${JSON.stringify(buttons)}`);
        for (const button of buttons) {
          assert.equal(button.surface, 'sheet', `${vp.label} confirm is a compact bottom sheet`);
          assert.ok(button.rect.width > 0 && button.rect.height > 0, `${vp.label} button ${button.name} has real pixels: ${JSON.stringify(button.rect)}`);
          assert.ok(button.rect.left >= button.card.left - 0.5 && button.rect.right <= button.card.right + 0.5, `${vp.label} button ${button.name} horizontally clipped: ${JSON.stringify(button)}`);
          assert.ok(button.rect.top >= button.card.top - 0.5 && button.rect.bottom <= button.card.bottom + 0.5, `${vp.label} button ${button.name} vertically clipped: ${JSON.stringify(button)}`);
          assert.ok(button.rect.left >= -0.5 && button.rect.right <= vp.width + 0.5, `${vp.label} button ${button.name} stays inside the viewport: ${JSON.stringify(button.rect)}`);
          assert.ok(button.label.left >= button.rect.left - 0.5 && button.label.right <= button.rect.right + 0.5, `${vp.label} button ${button.name} label clipped: ${JSON.stringify(button)}`);
          assert.ok(button.label.scrollWidth <= button.label.clientWidth + 1, `${vp.label} button ${button.name} text overflows: ${JSON.stringify(button.label)}`);
        }
        await confirm.getByRole('button', { name: '取消', exact: true }).click();
        await confirm.waitFor({ state: 'detached' });
        await tools.getByRole('button', { name: '关闭', exact: true }).click();
        await tools.waitFor({ state: 'detached' });
      } finally {
        await fx(() => {
          if (window.__originalToolLibrary228a) window.fixture.rpcImpls['evolver.tool-library'] = window.__originalToolLibrary228a;
          delete window.__originalToolLibrary228a;
        });
      }
      assert.deepEqual(pageErrors, [], `${vp.label} page errors`);
      assert.deepEqual(consoleErrors, [], `${vp.label} console errors`);
    }
  } finally {
    await fx(() => { if (window.fixture?.setKeyboardInset) window.fixture.setKeyboardInset(0); if (window.fixture?.setSafeArea) window.fixture.setSafeArea({ top: 0, bottom: 0 }); });
    await page.setViewportSize({ width: 1200, height: 900 });
  }
});

test('228-A AE-R4 mobile: simulated soft-keyboard inset shrinks the bottom sheet and keeps the focused Confirm input visible and operable', async () => {
  try {
    for (const vp of MOBILE_VIEWPORTS) {
      const keyboardInset = vp.width === 390 ? 300 : 260;
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await resetAndMount(null, { compact: true });
      await fx(() => window.fixture.setSafeArea({ top: 0, bottom: 24 }));
      // Real click into the generation tab's project list -> "添加项目" Confirm with real TextInput rows.
      await page.getByRole('tab', { name: '规则生成', exact: true }).click();
      await page.getByRole('button', { name: '添加项目', exact: true }).click();
      const dialog = page.locator('[role="dialog"][aria-label="添加项目"]');
      await dialog.waitFor({ state: 'visible' });
      assert.equal(await dialog.getAttribute('data-surface'), 'sheet', `${vp.label} add-project Confirm uses compact bottom sheet`);

      // Simulated soft keyboard: host avoids the keyboard by insetting the sheet container and
      // extends the bottom sheet upward (keyboardBehavior "extend" on web) up to the space above it.
      await fx((inset) => window.fixture.setKeyboardInset(inset), keyboardInset);
      const nameInput = dialog.getByLabel('名称', { exact: true });
      await nameInput.click(); // real click focuses and scrolls the host-owned ScrollView if needed
      assert.equal(await fx(() => document.activeElement?.getAttribute('aria-label')), '名称', `${vp.label} focused the dialog input`);
      await nameInput.fill('mobile-demo');
      assert.equal(await nameInput.inputValue(), 'mobile-demo', `${vp.label} input accepts text while keyboard inset is active`);

      const metrics = await dialog.evaluate((card, { inset, label }) => {
        const rect = (r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height });
        const input = card.querySelector(`input[aria-label="${label}"]`);
        const sc = card.querySelector('[data-modal-scroll-container] [data-scrollview]');
        const content = sc.querySelector('[data-scrollview-content]');
        return {
          viewport: { width: window.innerWidth, height: window.innerHeight },
          surface: card.getAttribute('data-surface'),
          card: rect(card.getBoundingClientRect()),
          input: rect(input.getBoundingClientRect()),
          scroller: sc ? rect(sc.getBoundingClientRect()) : null,
          focused: document.activeElement === input,
          contentPaddingBottom: content ? getComputedStyle(content.firstElementChild ?? content).paddingBottom : null,
        };
      }, { inset: keyboardInset, label: '名称' });
      const visibleBottom = vp.height - keyboardInset;
      assert.equal(metrics.surface, 'sheet', vp.label);
      assert.equal(metrics.focused, true, `${vp.label} input keeps focus`);
      assert.ok(metrics.card.height <= Math.min(vp.height * 0.65, visibleBottom) + 1, `${vp.label} sheet respects 65% cap and extends only within available height above keyboard: ${JSON.stringify(metrics.card)}`);
      assert.ok(metrics.card.bottom <= visibleBottom + 1 && metrics.card.bottom >= visibleBottom - 1.5, `${vp.label} sheet bottom sits on the keyboard inset container edge: card=${JSON.stringify(metrics.card)} visibleBottom=${visibleBottom}`);
      assert.ok(metrics.input.top >= 0 && metrics.input.bottom <= visibleBottom + 1, `${vp.label} focused input remains visible above the soft keyboard: input=${JSON.stringify(metrics.input)} visibleBottom=${visibleBottom}`);
      assert.ok(metrics.input.top >= metrics.card.top - 0.5 && metrics.input.bottom <= metrics.card.bottom + 0.5, `${vp.label} focused input stays inside the sheet: ${JSON.stringify(metrics)}`);
      assert.ok(metrics.scroller && metrics.input.top >= metrics.scroller.top - 1 && metrics.input.bottom <= metrics.scroller.bottom + 1, `${vp.label} focused input stays inside the visible host scroller: input=${JSON.stringify(metrics.input)} scroller=${JSON.stringify(metrics.scroller)}`);
      assert.equal(metrics.contentPaddingBottom, '0px', `${vp.label} safe-area bottom padding yields to the visible keyboard height`);

      // Operable: fill the required project path too; the real Confirm button flips from disabled to enabled.
      const pathInput = dialog.getByLabel('项目路径', { exact: true });
      await pathInput.click();
      await pathInput.fill('/workspace/mobile-demo');
      assert.equal(await pathInput.inputValue(), '/workspace/mobile-demo', `${vp.label} project path input accepts text`);
      const addButton = dialog.getByRole('button', { name: '添加', exact: true });
      assert.notEqual(await addButton.getAttribute('aria-disabled'), 'true', `${vp.label} Confirm button becomes operable after typing`);
      if (vp.width === 390) {
        // Real click on the enabled action must reach the fixture RPC (proves the button is not
        // merely visible but actually clickable while the keyboard inset is active).
        await addButton.click();
        await page.waitForFunction(() => window.fixture.rpcCalls.some((call) => call.name === 'evolver.project' && call.input?.action === 'enable' && call.input?.dir === '/workspace/mobile-demo'));
        // A successful submit closes the sheet on its own; wait for that real detach before restoring the inset.
        await dialog.waitFor({ state: 'detached' });
        await fx(() => window.fixture.setKeyboardInset(0));
      } else {
        // This viewport did not submit, so the dialog is still open: restore the keyboard, then close it.
        await fx(() => window.fixture.setKeyboardInset(0));
        const close = dialog.getByRole('button', { name: '关闭', exact: true });
        if (await close.count()) await close.click(); else await dialog.getByRole('button', { name: '取消', exact: true }).click();
        await dialog.waitFor({ state: 'detached' });
      }
      assert.deepEqual(pageErrors, [], `${vp.label} page errors`);
      assert.deepEqual(consoleErrors, [], `${vp.label} console errors`);
    }
  } finally {
    await fx(() => { if (window.fixture?.setKeyboardInset) window.fixture.setKeyboardInset(0); if (window.fixture?.setSafeArea) window.fixture.setSafeArea({ top: 0, bottom: 0 }); });
    await page.setViewportSize({ width: 1200, height: 900 });
  }
});
