/**
 * verify:ui fixture entry (dispatch 82-B1): mounts the REAL EvolverSettingsScreen
 * inside the faithful 0.22.2 PageLayout shell with a real TanStack QueryClient.
 * RPC fixtures are built with the plugin's REAL zod output schemas (same shapes
 * as tests/ui-structure/agent-evolver-ui.test.ts) so the double never invents a
 * contract the server does not honor. The inspect fixture carries an ~8000-char
 * CORE.md full text to exercise the host Modal.Content scroll contract.
 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PageLayout, ThemeContext, CompactContext, lightTheme, controls } from 'browser-test-host';
import { EvolverSettingsScreen } from '../../client/settings-screen.tsx';
import { queryRoot, configQueryKey } from '../../client/sections/common.tsx';
import {
  evolverStatusRpc, evolverConfigGetRpc, evolverConfigSchema, evolverInspectRpc,
  evolverLogsRpc, evolverProjectRpc, evolverSchedulerRpc, evolverEvolveRpc,
  evolverCredentialsRpc, evolverDoctorRpc, evolverConfigSaveRpc, evolverSyncRpc,
  evolverAccountMarksRpc, evolverToolLibraryRpc, evolverReviewApplyRpc, evolverCoreUninstallRpc,
} from '../../shared/contracts.ts';
import { evolverReportsRpc } from '../../shared/reports.ts';

const host = { id: 'h1', label: 'Host' };

const statusFull = evolverStatusRpc.output.parse({
  ok: true, installed: true, cliPath: '/core/dist/cli.js', coreVersion: '0.11.14',
  evolverHome: '/home/.agent-evolver', packVersion: '1.0.0',
  lastSyncedAt: '2026-12-01T00:00:00Z', lastCheckedAt: '2026-12-01T00:00:00Z',
  deployedTargets: ['claude'], principleCount: 12, skillCount: 4, latestScorecard: null,
  recentRetros: [], hardenSuggestionsCount: 0, defaultScope: 'global', projectsCount: 0,
  projects: [], error: null, hostname: 'office', rollbackTags: ['v1.0.0'], recentRunCount: 3,
});
const configV2 = evolverConfigSchema.parse({
  schemaVersion: 2,
  syncModel: { evolve: { enabled: true }, pull: { enabled: true, checkOnOpen: false }, push: { enabled: false } },
  targets: { enabled: ['claude', 'shared-agents'], syncHooks: false },
  sources: { enabled: ['claude'] },
});
const configGetFull = evolverConfigGetRpc.output.parse({
  ok: true, config: configV2,
  workspaces: [{ workspaceId: 'w1', title: 'Workspace', cwd: '/ws' }],
  providerCatalog: {}, capabilities: { syncModel: 1, checkPush: true }, error: null,
});
// R32: principle cards with the four elements, then the ~8000-char full text
// with a unique tail marker for the REQ-04 scroll reachability contract.
const coreMarkdown = '# CORE 方法论全文\n\n## 核心认知原则\n\n'
  + '### P-DIAG-01 先核实当前事实与根因\n'
  + '- **触发**：准备修 Bug 前。\n- **动作**：先读当前源码与运行证据。\n'
  + '- **反模式**：凭记忆臆测原因。\n- **自检**：动手前是否看到第一手证据？\n\n'
  + '### P-VERF-01 真实门禁绑定当前内容\n'
  + '- **触发**：声明完成前。\n- **动作**：末次改动后跑真实门禁。\n'
  + '- **反模式**：复用旧成功记录。\n- **自检**：是否亲自看到通过输出？\n\n'
  + '工程智能体核心原则段落：先核实当前事实与根因，再动手或定方案；质量优先、方案最简、提速不降质。'.repeat(180)
  + '\n\n【全文末尾标记】';
// R32: seven version sections so the history tab must fold everything past 5.
const changelogMarkdown = '# Changelog\n\n' + [
  ['1.6.0', '2026-12-20', 'Added', '新增完成校验钩子。'],
  ['1.5.0', '2026-12-13', 'Changed', '精简原则表述。'],
  ['1.4.0', '2026-12-06', 'Rollback', '回滚到 1.3.0。'],
  ['1.3.0', '2026-11-29', 'Added', '新增验证门禁。'],
  ['1.2.0', '2026-11-22', 'Changed', '合并重复原则。'],
  ['1.1.0', '2026-11-15', 'Added', '补充诊断手册。'],
  ['1.0.0', '2026-11-08', 'Added', '初始种子包。'],
].map(([version, date, section, bullet]) => `## [${version}] - ${date}\n\n### ${section}\n- ${bullet}\n`).join('\n');
const inspectFull = evolverInspectRpc.output.parse({
  ok: true, version: '1.6.0', remoteUrl: null, branch: 'main', packDir: '/pack',
  coreMarkdown,
  manifest: {
    schemaVersion: 1, packVersion: '1.6.0', updatedAt: '2026-12-20',
    coreBudget: { maxChineseChars: 6000, maxPrinciples: 20, maxBytes: 24000 },
    principles: [
      { id: 'P-DIAG-01', title: '先核实当前事实与根因', domain: 'diagnosis', status: 'active', introducedIn: '1.0.0', lastTouchedIn: '1.5.0', targetMistakeClass: 'premature-patching-without-evidence', playbook: 'methodology-diagnosis' },
      { id: 'P-VERF-01', title: '真实门禁绑定当前内容', domain: 'verification', status: 'probation', introducedIn: '1.3.0', lastTouchedIn: '1.6.0', targetMistakeClass: 'unverified-completion', playbook: 'methodology-verification' },
    ],
    skills: [{ name: 'methodology-diagnosis', path: 'skills/methodology-diagnosis/SKILL.md', description: '问题定界与根因归类' }],
    changelogSummary: 'init',
  },
  skills: [{ name: 'methodology-diagnosis', path: 'skills/methodology-diagnosis/SKILL.md', description: '问题定界与根因归类', content: '# skill 全文' }],
  changelogMarkdown, pendingReviews: [],
  hardenSuggestions: [{ id: 'h1', title: '把完成校验固化为自动检查', targetMistakeClass: 'unverified-completion', mechanism: 'hook', description: '提交前自动运行验证命令', relatedPrincipleId: 'P-VERF-01' }],
  candidates: [{ mistakeClass: 'unverified-completion', severity: 'normal', occurrences: 2, sessionIds: ['s1', 's2'], firstSeen: '2026-12-15', lastSeen: '2026-12-20', status: 'observing', proposedDomain: 'verification', summary: '未验证就宣称完成', l3RootCause: '把演示成功当成稳定可靠' }],
  recentRetros: [], rollbackTags: ['v1.5.0', 'v1.4.0'], error: null,
});
// R32: a real new-format report (conclusion-first + one folded details block).
const reportMeta = {
  id: '2026-12-21-030000-daily', createdAt: '2026-12-21T03:00:00+08:00', mode: 'daily', scope: 'global',
  trigger: 'scheduler', outcome: 'published', headline: '已发布新版本 1.6.0', needsAction: null,
  autoHandling: '已发布新版本。', version: '1.6.0', important: true,
};
const reportMarkdown = [
  '# ✅ 已发布新版本 1.6.0',
  '',
  '日常进化 · 2026/12/21 11:00:00 · 定时任务',
  '',
  '**需要你做什么**：无',
  '',
  '**系统会怎么处理**：已发布新版本。',
  '',
  '## 这次改了什么',
  '',
  '- 明确完成条件，避免误报。',
  '',
  '## 依据',
  '',
  '- 扫描 6 个会话，新增 2 个失误。观察期内常见类别：未验证即宣称完成（2）',
  '',
  '<details><summary>展开详细记录</summary>',
  '',
  '## 上一版效果',
  '',
  '- 评分版本 1.5.0 覆盖 4 个会话',
  '',
  '## 账号使用',
  '',
  '- 来源：账号插件接口。所用账号：run@b.com。',
  '',
  '## 推送',
  '',
  '- 已合并后推送。',
  '',
  '## 技术细节',
  '',
  '- 执行器：mock/fixture（未用备用执行器）',
  '',
  '</details>',
  '',
].join('\n');
const reportsListFull = evolverReportsRpc.output.parse({ ok: true, action: 'list', reports: [reportMeta], lastSeenReportId: null });
const reportReadFull = evolverReportsRpc.output.parse({ ok: true, action: 'read', report: reportMeta, markdown: reportMarkdown });

controls.rpcImpls['evolver.status'] = async () => statusFull;
controls.rpcImpls['evolver.config-get'] = async () => configGetFull;
controls.rpcImpls['evolver.inspect'] = async () => inspectFull;
controls.rpcImpls['evolver.evolve'] = async () => evolverEvolveRpc.output.parse({ ok: true, summary: '', raw: null, error: null });
controls.rpcImpls['evolver.reports'] = async (input) => input?.action === 'read' ? reportReadFull : reportsListFull;
controls.rpcImpls['evolver.logs'] = async () => evolverLogsRpc.output.parse({ ok: true, logFile: null, total: 0, entries: [], error: null });
controls.rpcImpls['evolver.project'] = async (input) => evolverProjectRpc.output.parse(
  input?.background ? { ok: true, data: [], message: '', error: null, pending: true, runId: 'project-run' }
    : { ok: true, data: [], message: '', error: null, pending: false, runId: 'project-run' });
controls.rpcImpls['evolver.scheduler'] = async () => evolverSchedulerRpc.output.parse({ ok: true, schedulerOk: true, backend: 'cron', details: [], schedule: null, warnings: [], error: null });
controls.rpcImpls['evolver.credentials'] = async () => evolverCredentialsRpc.output.parse({ ok: true, error: null });
controls.rpcImpls['evolver.doctor'] = async (input) => evolverDoctorRpc.output.parse(
  input?.background ? { ok: true, reportOk: true, checks: [], error: null, pending: true, runId: 'doctor-run' }
    : { ok: true, reportOk: true, checks: [], error: null, pending: false, runId: 'doctor-run' });
controls.rpcImpls['evolver.account-marks'] = async () => evolverAccountMarksRpc.output.parse({ ok: true, marks: [], provider: { available: true }, error: null });
controls.rpcImpls['evolver.config-save'] = async () => evolverConfigSaveRpc.output.parse({ ok: true, config: configV2, error: null });
controls.rpcImpls['evolver.sync'] = async () => evolverSyncRpc.output.parse({ ok: true, skipped: false, reason: null, version: '1.0.0', syncedTargets: ['claude'], warnings: [], error: null });
// G3-133-AE-01: review-apply / core-uninstall are background-capable; faithful idle/pending shapes.
controls.rpcImpls['evolver.review-apply'] = async (input) => evolverReviewApplyRpc.output.parse(
  input?.background ? { ok: true, summary: '', error: null, pending: true, runId: 'review-run' }
    : { ok: true, summary: '', error: null, pending: false, runId: 'review-run' });
controls.rpcImpls['evolver.core-uninstall'] = async (input) => {
  const idle = { ok: true, configRemoved: false, dataRemoved: false, coreRemoved: false,
    removedDataPaths: [], removedShims: [], preservedPaths: [], warnings: [], error: null };
  return evolverCoreUninstallRpc.output.parse(input?.background
    ? { ...idle, pending: true, runId: 'uninstall-run' } : { ...idle, pending: false, runId: 'uninstall-run' });
};
controls.coreMarkdownTail = '【全文末尾标记】';

// ---------------------------------------------------------------------------
// R33 (dispatch 107-B): tool library fixture — multiple tools (read-only and
// write scripts), an installed local host and a remote host WITHOUT the plugin
// (hasEvolver:false backflow). Built with the REAL zod contract; toggle/delete
// mutate the in-memory state so real clicks reach a changed UI.
// ---------------------------------------------------------------------------
const LONG_TOOL_SCRIPT_ID = 'playwright-cli-launch-persistent-context';
controls.longToolScriptId = LONG_TOOL_SCRIPT_ID;
const makeToolLibraryState = () => ({
  tools: [
    {
      schemaVersion: 1, id: 'headless-browser', name: '无头浏览器', category: 'browser',
      summary: '用真实浏览器内核跑页面验证与截图', status: 'active', platforms: ['windows', 'linux'],
      fingerprints: { executables: ['chrome', 'msedge'] },
      notFor: ['不是接口压测工具，严禁用于并发请求轰炸'],
      scripts: [
        {
          id: 'open-page', title: '打开页面', file: 'open-page.mjs', runtime: 'node',
          platforms: ['windows', 'linux'], sideEffect: 'read-only', requiresAuth: false, verified: true,
          status: 'active', summary: '打开指定地址并输出页面标题',
          parameters: [{ name: 'url', description: '页面地址', required: true }],
          usage: 'node open-page.mjs <url>',
        },
        {
          id: 'capture-screen', title: '截图', file: 'capture-screen.mjs', runtime: 'node',
          platforms: ['windows'], sideEffect: 'write', requiresAuth: true, verified: true,
          status: 'active', summary: '截取当前页面', parameters: [], usage: 'node capture-screen.mjs <url> <out>',
        },
        {
          // fix-154 AE-01: legal 40-character kebab-case id (pinned to the baseline evidence).
          // It must survive the real RPC sanitizer and round-trip through the UI as scriptId.
          id: LONG_TOOL_SCRIPT_ID, title: '启动持久化浏览器上下文', file: 'launch-persistent-context.mjs', runtime: 'node',
          platforms: ['windows'], sideEffect: 'read-only', requiresAuth: false, verified: true,
          status: 'active', summary: '启动持久化浏览器会话并保留登录状态',
          parameters: [{ name: 'profile', description: '配置目录标识', required: true }],
          usage: 'node launch-persistent-context.mjs <profile>',
        },
      ],
      updatedAt: '2026-12-21T00:00:00Z',
      playbook: '# 无头浏览器操作手册\n\n先确认地址再运行只读脚本。【工具手册末尾标记】\n',
    },
    {
      schemaVersion: 1, id: 'container-cli', name: '容器命令行', category: 'cli',
      summary: '管理本地容器与镜像', status: 'active', platforms: ['linux'],
      fingerprints: { executables: ['docker'] },
      notFor: ['不是虚拟机管理器，严禁套用虚拟机操作'],
      scripts: [], updatedAt: '2026-12-21T00:00:00Z',
      playbook: '# 容器命令行手册\n\n只读列出容器。\n',
    },
  ],
  hosts: [
    {
      schemaVersion: 1, hostId: 'office-pc', displayName: '公司台式机', os: 'windows', hasEvolver: true,
      updatedAt: '2026-12-21T00:00:00Z',
      tools: [
        { toolId: 'headless-browser', status: 'preferred', verifiedAt: '2026-12-21T00:00:00Z' },
        { toolId: 'container-cli', status: 'unavailable', verifiedAt: '2026-12-21T00:00:00Z' },
      ],
    },
    {
      schemaVersion: 1, hostId: 'remote-build', displayName: '远程构建机', os: 'linux', hasEvolver: false,
      updatedAt: '2026-12-21T00:00:00Z',
      tools: [
        { toolId: 'container-cli', status: 'available', verifiedAt: '2026-12-21T00:00:00Z' },
        { toolId: 'custom-linter', status: 'degraded', version: '2.1.0', notes: '仅静态检查', verifiedAt: '2026-12-21T00:00:00Z' },
      ],
    },
  ],
});
let toolLibraryState = makeToolLibraryState();
const toolSummary = (tool, hostStatus) => ({
  id: tool.id, name: tool.name, category: tool.category, summary: tool.summary, status: tool.status,
  platforms: tool.platforms, updatedAt: tool.updatedAt,
  activeScriptCount: tool.scripts.filter((s) => s.status === 'active').length,
  notFor: tool.notFor,
  ...(hostStatus ? { hostStatus } : {}),
});
controls.rpcImpls['evolver.tool-library'] = async (input) => {
  const parsed = evolverToolLibraryRpc.input.parse(input ?? {});
  if (parsed.action === 'list') {
    const host = parsed.host ? toolLibraryState.hosts.find((h) => h.hostId === parsed.host) : undefined;
    const tools = toolLibraryState.tools
      .filter((tool) => !host || host.tools.some((record) => record.toolId === tool.id))
      .map((tool) => toolSummary(tool, host?.tools.find((record) => record.toolId === tool.id)?.status));
    // Mirror the real CLI list output: no mode, no error on success.
    return {
      ok: true, tools,
      hosts: toolLibraryState.hosts.map((h) => ({ hostId: h.hostId, displayName: h.displayName, os: h.os, hasEvolver: h.hasEvolver, toolCount: h.tools.length, updatedAt: h.updatedAt })),
    };
  }
  if (parsed.action === 'read') {
    if (parsed.host) {
      const host = toolLibraryState.hosts.find((h) => h.hostId === parsed.host);
      if (!host) return { ok: false, error: '未找到主机「' + parsed.host + '」' };
      // Mirror the real CLI host-profile output: tool list field is `tools`.
      return {
        ok: true, mode: 'host-profile', host,
        tools: host.tools.flatMap((record) => {
          const tool = toolLibraryState.tools.find((t) => t.id === record.toolId);
          return tool ? [{ ...toolSummary(tool), hostStatus: record.status }] : [];
        }),
      };
    }
    const tool = toolLibraryState.tools.find((t) => t.id === parsed.id);
    if (!tool) return { ok: false, error: '未找到工具「' + parsed.id + '」' };
    return {
      ok: true, mode: 'detail', tool, playbook: tool.playbook,
      scripts: tool.scripts.map((s) => ({
        ...s, authNote: s.sideEffect === 'read-only' ? '只读脚本，可直接复用' : '有副作用脚本，使用前必须确认在当前会话授权范围内',
      })),
      hostStatuses: toolLibraryState.hosts.flatMap((host) => {
        const record = host.tools.find((r) => r.toolId === tool.id);
        return record ? [{ hostId: host.hostId, displayName: host.displayName, hasEvolver: host.hasEvolver, status: record.status }] : [];
      }),
    };
  }
  if (parsed.action === 'toggle') {
    const tool = toolLibraryState.tools.find((t) => t.id === parsed.toolId);
    if (!tool) return { ok: false, error: '未找到工具「' + parsed.toolId + '」' };
    if (parsed.scriptId) {
      const script = tool.scripts.find((s) => s.id === parsed.scriptId);
      if (!script) return { ok: false, error: '未找到脚本「' + parsed.scriptId + '」' };
      script.status = parsed.status;
    } else {
      tool.status = parsed.status;
    }
    return { ok: true, message: '已切换状态', error: null };
  }
  if (parsed.hostId) {
    const index = toolLibraryState.hosts.findIndex((h) => h.hostId === parsed.hostId);
    if (index < 0) return { ok: false, error: '未找到主机「' + parsed.hostId + '」' };
    toolLibraryState.hosts.splice(index, 1);
    return { ok: true, message: '已删除主机画像', error: null };
  }
  const tool = toolLibraryState.tools.find((t) => t.id === parsed.toolId);
  if (!tool) return { ok: false, error: '未找到工具「' + parsed.toolId + '」' };
  if (parsed.scriptId) {
    const index = tool.scripts.findIndex((s) => s.id === parsed.scriptId);
    if (index < 0) return { ok: false, error: '未找到脚本「' + parsed.scriptId + '」' };
    tool.scripts.splice(index, 1);
    return { ok: true, message: '已删除脚本', error: null };
  }
  toolLibraryState.tools.splice(toolLibraryState.tools.indexOf(tool), 1);
  return { ok: true, message: '已删除工具', error: null };
};

let root = null;
controls.mount = async ({ compact = false, theme = lightTheme } = {}) => {
  // Unmount the previous root FIRST: modals portal to document.body and would
  // otherwise survive a root swap and intercept the next test's clicks.
  controls.unmount();
  // R33: every mount starts from a pristine tool library so toggle/delete
  // presses in one test never leak into the next.
  toolLibraryState = makeToolLibraryState();
  // Pre-warm status + config so the screen renders its full content
  // deterministically (same technique as the ui-structure full-data render).
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity } } });
  await client.fetchQuery({ queryKey: [...queryRoot(host.id), 'status'], queryFn: () => controls.rpcImpls['evolver.status']({}) });
  await client.fetchQuery({ queryKey: configQueryKey(host.id), queryFn: () => controls.rpcImpls['evolver.config-get']({}) });
  const container = document.createElement('div');
  container.style.height = '100%';
  document.getElementById('root').replaceChildren(container);
  root = createRoot(container);
  root.render(
    <QueryClientProvider client={client}>
      <ThemeContext.Provider value={theme}>
        <CompactContext.Provider value={compact}>
          <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
            <PageLayout title="Agent Evolver" testID="settings-detail-scroll-body">
              <EvolverSettingsScreen theme={theme} host={host} layout={{ compact, platform: 'web' }} />
            </PageLayout>
          </div>
        </CompactContext.Provider>
      </ThemeContext.Provider>
    </QueryClientProvider>,
  );
};
controls.unmount = () => {
  if (root) { root.unmount(); root = null; }
};
controls.remount = async (options) => { controls.unmount(); await controls.mount(options); };
