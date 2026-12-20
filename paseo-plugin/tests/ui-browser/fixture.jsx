/**
 * verify:ui fixture entry (dispatch 82-B1): mounts the REAL EvolverSettingsScreen
 * inside the faithful 0.22.1 PageLayout shell with a real TanStack QueryClient.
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
  evolverAccountMarksRpc,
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
// ~8000-char CORE.md full text with a unique tail marker for scroll reachability.
const coreMarkdown = '# CORE 方法论全文\n\n'
  + '工程智能体核心原则段落：先核实当前事实与根因，再动手或定方案；质量优先、方案最简、提速不降质。'.repeat(180)
  + '\n\n【全文末尾标记】';
const inspectFull = evolverInspectRpc.output.parse({
  ok: true, version: '1.0.0', remoteUrl: null, branch: 'main', packDir: '/pack',
  coreMarkdown,
  manifest: {
    schemaVersion: 1, packVersion: '1.0.0', updatedAt: '2026-12-01',
    coreBudget: { maxChineseChars: 6000, maxPrinciples: 20, maxBytes: 24000 },
    principles: [{ id: 'PP-01', title: '标题', domain: '通用', status: 'active', introducedIn: '1.0.0', lastTouchedIn: '1.0.0', targetMistakeClass: 'x', playbook: 'methodology-diagnosis' }],
    skills: [{ name: 'methodology-diagnosis', path: 'skills/methodology-diagnosis/SKILL.md', description: 'd' }],
    changelogSummary: 'init',
  },
  skills: [{ name: 'methodology-diagnosis', path: 'skills/methodology-diagnosis/SKILL.md', description: 'd', content: '# skill 全文' }],
  changelogMarkdown: '# CHANGELOG\n\n版本历史内容', pendingReviews: [], hardenSuggestions: [],
  candidates: [{ mistakeClass: 'x', severity: 'normal', occurrences: 1, sessionIds: ['s'], firstSeen: '2026-12-01', lastSeen: '2026-12-01', status: 'observing', proposedDomain: '通用', summary: '摘要' }],
  recentRetros: [], rollbackTags: ['v1.0.0'], error: null,
});

controls.rpcImpls['evolver.status'] = async () => statusFull;
controls.rpcImpls['evolver.config-get'] = async () => configGetFull;
controls.rpcImpls['evolver.inspect'] = async () => inspectFull;
controls.rpcImpls['evolver.evolve'] = async () => evolverEvolveRpc.output.parse({ ok: true, summary: '', raw: null, error: null });
controls.rpcImpls['evolver.reports'] = async () => evolverReportsRpc.output.parse({ ok: true, action: 'list', reports: [], lastSeenReportId: null });
controls.rpcImpls['evolver.logs'] = async () => evolverLogsRpc.output.parse({ ok: true, logFile: null, total: 0, entries: [], error: null });
controls.rpcImpls['evolver.project'] = async () => evolverProjectRpc.output.parse({ ok: true, data: [], message: '', error: null });
controls.rpcImpls['evolver.scheduler'] = async () => evolverSchedulerRpc.output.parse({ ok: true, schedulerOk: true, backend: 'cron', details: [], schedule: null, warnings: [], error: null });
controls.rpcImpls['evolver.credentials'] = async () => evolverCredentialsRpc.output.parse({ ok: true, error: null });
controls.rpcImpls['evolver.doctor'] = async () => evolverDoctorRpc.output.parse({ ok: true, reportOk: true, checks: [], error: null });
controls.rpcImpls['evolver.account-marks'] = async () => evolverAccountMarksRpc.output.parse({ ok: true, marks: [], provider: { available: true }, error: null });
controls.rpcImpls['evolver.config-save'] = async () => evolverConfigSaveRpc.output.parse({ ok: true, config: configV2, error: null });
controls.rpcImpls['evolver.sync'] = async () => evolverSyncRpc.output.parse({ ok: true, skipped: false, reason: null, version: '1.0.0', syncedTargets: ['claude'], warnings: [], error: null });
controls.coreMarkdownTail = '【全文末尾标记】';

let root = null;
controls.mount = async ({ compact = false, theme = lightTheme } = {}) => {
  // Unmount the previous root FIRST: modals portal to document.body and would
  // otherwise survive a root swap and intercept the next test's clicks.
  controls.unmount();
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
