# Agent 自我进化 — 原始需求档案

- 插件 ID：`agent-evolver`
- 最后更新：`2026-12-25`（派单 258-A（R76+R85）终审权威母版同步与 `v0.14.3` 发版；基线 dev `5cbd474` / 根与插件 `0.14.2`：R76 验证期中间母版 `f4a21091…` 未在 AE 发版，其兄弟仓回归（JSON 转义 Windows 路径漏脱敏、`PGPASSWORD=` 截断回退）由正式晋升的终审权威母版 `8d87cd82…` 修复。本阶段仅操作 `agent-evolver`：`sync-gates --apply/--check --repos agent-evolver` 同步母版 `8d87cd82…`（140,098 B / 2,980 行；560 向量仍 `dcb110af…`），0 violations；根 `npm run build` 重建生成件/`dist/`，两套 `--check` PASS；裸多 hextet 私网 IPv6 `alice@fd12:3456:789a::1`/`alice@fe80:abcd::1` 在根 CLI/公开回滚/插件整段遮罩零尾段二遍幂等，`alice@example.com:8080` 根出口保留端口；新增 JSON 转义路径/PGPASSWORD 单双引号及截断窗口回归锁定并绑定 REQ-26。随后经统一调度器零绕过 `release.mjs 0.14.3` 全量发版并仅一次升级公司-pc；详见 REQ-26；不改顶层源/其他仓，不读凭据/不用7897，证据落盘 release-ae-v0.14.3 不入 Git。）
- 前次更新：`2026-12-24`（派单 228-A 阶段二，两仓基线 dev `8a4dff1` / 根与插件 v0.14.2：阶段一 AE-R1/R2/R3/R4 已随本阶段提交推送 `origin dev`，不改版本号/不发版/不装插件。阶段二：`isEmailAdjacent` 边界正则改为 `/@(?:\[(?:IPv6:)?|(?:[A-Za-z0-9_-]+\.)*)$/i` 覆盖 `alice@[IPv6:fe80::1]` 等带标签 IPv6 域字面量（旧谓词红→新谓词绿，公开回滚输出整封 `<email>`）；执行 `node scripts/sync-gates.mjs --apply --repos agent-evolver,antigravity-accounts` 仅精准同步两仓 228-M 母版（SHA-256 `13a1fb26…`，487 条向量 `a494b1f3…`），根 `npm run build` 重建 `src/generated/private-text-redaction.ts`（`a50b0400…`）与 `dist/` 且 `sync-shared-redaction --check` PASS；真实 `dist/cli.js` 顶层 catch、`context.warn` 与插件 `cleanDetail` 对合成闭合 PEM（含 12 字 `<32` 末行）与未闭合截断 PEM 整块遮蔽、零头尾/末行泄漏；向量计数测试 475→487 并更新标题（逐条说明见 REQ-21）；阶段一关于 PEM 复验的暂留说明已全部清除。前次 224-A 阶段二，基线 dev `ff78e95` / 根与插件 v0.14.2：经 `sync-gates --apply --repos agent-evolver,antigravity-accounts` 精准同步 224-M 共享脱敏母版到 `paseo-plugin/shared/private-text-redaction.ts` 与 `paseo-plugin/tests/fixtures/path-redaction-vectors.json`（475 条向量，444→475）；根 `npm run build` 经 `scripts/sync-shared-redaction.mjs` 重建 `src/generated/private-text-redaction.ts` 并重编 `dist/`，插件/根现有脱敏与向量测试更新计数与标题后全部保持绿；仅提交并推送 `origin dev`，不改版本号（根与插件保持 `0.14.2`）。前次 224-A 阶段一：AE-01 `paseo-plugin/server/core-lifecycle.ts` `stopTree` 不再以“根进程组已退出”跳过 SIGKILL 升级，改为等待首次快照全部 PID/PGID 退出，宽限期后对“首次快照 ∪ 根存活时重扫”升级并再次确认全部退出，否则抛 `LifecycleStopError`；新增行为级 `tests/fix224a-ae-stop-tree-snapshot-exit.test.ts` 6 条先红后绿，并横扫根与插件其他终止入口确认无同类门控；仅改工作树不提交/不推送，真实 Linux 复测待主控；前次 220-A 阶段二：经 `sync-gates --apply` 同步 220-M 共享脱敏母版（SHA-256 `f165b1e5…`，444 条向量）到 `paseo-plugin/shared/private-text-redaction.ts` 与 `paseo-plugin/tests/fixtures/path-redaction-vectors.json`，根生成副本与 `dist/` 由 `npm run build` 重建；插件 `cleanBridgeDetail` 与根 CLI `redactCliErrorText` 经真实生产出口补齐 220-M 回归（引号内含 @ 整封、域字面量、`alice@example.网站优化` 保留“优化”、`alice@example.mov` 整封、`clip@2x.mov` 原样可读），旧 217-M 副本先红、同步后绿；向量计数断言/标题更新 444，全套门禁通过并推 `origin dev`；版本保持根/插件 `0.14.2`。前次 220-A 阶段一：AE-Z2-01-R1 并集树杀与 AE-CLI-01 init 告警漏斗；218-A：217-M 同步）
- 维护规范：遵循 `paseo-island/requirements-spec.md`；凡需求新增、修改、纠偏或退役，须在同一次改动提交中同步更新本文件及对应自动化测试绑定。

## 需求条目

### REQ-01：在交互式根会话注入进化工具并尊重宿主能力
- 状态：`active`
- 来源：历史提交与文档还原（待用户核对）—— `paseo-plugin/OVERVIEW.md`「内置工具/对话 AI 工具」、`server/agent-tools.ts` 注入判定；能力裁剪见 v0.12.1 CHANGELOG。
- 原始需求：用户希望在普通对话会话里直接让 AI 登记失误、检索方法论、同步规则、按需检索工具经验与登记实测工具经验/主机画像（R33 起共 5 个交互式根会话工具）；后台会话、非交互用途与子会话不打扰，宿主关闭工具投递或禁用某工具时不注入也不引导。
- 验收场景与真实宿主契约：
  1. 真实 `agent.open.before` 请求带 `capabilities.tools=false` 时不附加任何工具；`disabledTools` 命中的工具不注入且提示词不出现该工具名。
  2. 背景/历史/含 `paseo.parent-agent-id` 标签的子会话不注入；交互根会话注入五工具（evolver_record_mistake / evolver_methodology_lookup / evolver_sync_methodology / evolver_tool_lookup / evolver_tool_record）与按能力动态构建的精简提示词，保留既有工具与提示词。
- 验证级别：`auto`
- 自动化验证：
  - `tests/evolver-bridge.test.ts` :: `shouldInjectEvolverTools filters background`
  - `tests/evolver-bridge.test.ts` :: `agent.open.before injects only capability-allowed tools`
  - `tests/r33-tool-library.test.ts` :: `R33 createEvolverTools injects evolver_tool_lookup and evolver_tool_record alongside the three existing tools`
  - `tests/r33-tool-library.test.ts` :: `R33 capability trimming removes the new tools and their guidance`
  - `tests/r33-tool-library.test.ts` :: `R33 agent.open.before injects five tools with matching guidance for interactive roots`

### REQ-02：运行进化并可在中止/超时时终止整棵进程树
- 状态：`active`
- 来源：用户原始指令（2026-12-20 派单 51-D G4-01，依据 `artifacts/goal-zero/r1-audit-G4.md`）；进化运行与单飞见 OVERVIEW「常用操作」与 `server/evolution-session.ts`。
- 原始需求：用户点击「运行进化」后能在后台跑日常/周度进化；取消、超时、溢出或插件卸载时必须终止核心 CLI 及其派生的执行器孙进程，不留孤儿继续消耗额度或写文件。
- 验收场景与真实宿主契约：
  1. 同一会话已有进化运行时再次触发被单飞拒绝；外部 abort 信号能真正到达运行并在完成后释放会话。
  2. 超时/中止终止直接子进程与孙进程；POSIX 上执行器若另立 detached 进程组，须经 ps BFS 后代收集一并终止，且绝不误杀插件自身 PID/PGID 或 pid<=1。
  3. 插件进程异常退出（ppid 重挂载）时 CLI 监督循环中止并终止执行器树。
  4. 父进程在子进程 spawn 前死亡（或执行器心跳超时/硬截止被主线程放弃）时，Worker 在 spawn 前后检查中止标志并无条件轮询，主线程先置标志再有界等待 Worker 终态并兜底树杀，不留孤儿进程。
  5. Worker 在 spawn 后阻塞超过主线程 3s 兜底窗口（pid 尚未公布、spawning 标志置位）时，主线程不得直接 terminate Worker，须 grace 等待其公布 pid 后树杀或等其自杀至终态；已 spawn 的 detached 执行器绝不留孤儿（极端永久阻塞时 POSIX 兜底扫本进程后代，绝不误杀自身）。
- 验证级别：`hybrid`
- 自动化验证：
  - `tests/fix224a-ae-stop-tree-snapshot-exit.test.ts` :: `AE-01 (原 #1): root exits on SIGTERM while a detached grandchild ignores it — SIGKILL still reaches first snapshot and only resolves once it is gone`
  - `tests/fix224a-ae-stop-tree-snapshot-exit.test.ts` :: `AE-01 (原 #2): waits for a slow-but-tracked grandchild instead of returning when the root group empties`
  - `tests/fix224a-ae-stop-tree-snapshot-exit.test.ts` :: `AE-01 (原 #3): a target that survives SIGKILL makes outcome explicitly unconfirmed after confirmation`
  - `tests/fix4-plugin-evolution-cancel.test.ts` :: `an external abort cancels the running evolution`
  - `tests/fix4-plugin-cli-tree-kill.test.ts` :: `timeout kills the direct child AND the grandchild tree`
  - `tests/fix4-plugin-cli-tree-kill.test.ts` :: `timeout kills a DETACHED grandchild`
  - `tests/fix51d-posix-tree.test.ts` :: `G4-01 captureClosure collects a multi-level detached tree; signalPlan targets descendant groups and all fallback PIDs`
  - `tests/fix51d-posix-tree.test.ts` :: `G4-01 captureClosure/signalPlan never target self PID, self PGID, or pid/pgid <= 1`
  - `../test/fix51d-proc-ppid.test.ts` :: `G4-01B parentDeathDetected: POSIX re-parenting aborts, same ppid / init / Windows do not`
  - `../test/fix4-evolve-proc-tree.test.ts` :: `EN-E1 timeout kills the WHOLE tree: direct spawn`
  - `../test/fix4-evolve-proc-tree.test.ts` :: `parent death mid-run (ppid change) aborts and kills the runner`
  - `../test/fix4-evolve-proc-tree.test.ts` :: `parent death BEFORE spawn never leaves an orphan runner`
  - `../test/fix65d-proc-spawn-grace.test.ts` :: `a worker stalled >3s after spawn must not orphan the runner on abandon`
  - `../test/fix65d-proc-spawn-grace.test.ts` :: `normal abandon (no spawn stall) still kills the runner promptly`
- 手动/真机验证范围与最近实测：Windows 本机已实测 taskkill /T 树杀（含 detached 孙进程夹具）与纯逻辑 BFS/安全过滤/ppid 判定（2026-12-20）；cage Linux（2026-12-20 派单 55）已实测真实 POSIX detached 进程组树杀、`ppid` 运行中途死亡（无 AbortSignal）及 spawn 前死亡监督（含 20 次连续回归）；派单 65-D（2026-12-20）已在 Windows 本机实测 spawn 阻塞 >3s 的放弃路径 grace 树杀合成回归（先红后绿、连跑 20 次全绿）；POSIX 真实宿主进化树杀与 Windows 侧派单 55 全量门禁仍待主控 cage / 公司-pc 复核。

### REQ-03：自由文本入参在契约边界即被限长拒绝
- 状态：`active`
- 来源：用户原始指令（2026-12-20 派单 51-D G4-06，依据 r1-audit-G4.md）。
- 原始需求：用户/代理传入超长失误摘要、上下文、回滚原因、项目路径等自由文本时，应在 RPC/工具入参边界即被明确拒绝，而不是到子进程层才以含糊的退出码失败；合法长度请求照常通过。
- 验收场景与真实宿主契约：
  1. record-mistake summary>2000、context>8000、source/principle>128、sessionId>256、projectDir>4096 被 zod 拒绝，不 spawn 子进程。
  2. rollback/project/review-apply/core-install/evolve 同类自由文本字段按单源 `FREE_TEXT_LIMITS` 限长；RPC 与 Agent 工具复用同一常量，绝不漂移。
- 验证级别：`auto`
- 自动化验证：
  - `tests/fix51d-input-limits.test.ts` :: `record-mistake: summary 1..2000`
  - `tests/fix51d-input-limits.test.ts` :: `limits are a single authoritative source shared with the agent tools`

### REQ-04：规则全文视图随宿主字号缩放
- 状态：`active`
- 来源：用户原始指令（2026-12-20 派单 51-D G4-07，依据 r1-audit-G4.md）。
- 原始需求：用户在「查看规则」展开全文时，全文字号应跟随宿主「设置→外观」字号缩放（无障碍），旧宿主无字号注入时保留 14/22 回退。
- 验收场景与真实宿主契约：
  1. 注入 `theme.fontSize.base=18` 展开全文，`<Text>` fontSize=18 且 lineHeight 按 1.55 比例缩放。
  2. 宿主未注入 fontSize 时回退 14/22。
  3. 真实浏览器忠实 PageLayout + Modal.Content 壳体内，`getComputedStyle` 断言实际渲染 fontSize=18px / lineHeight=28px（注入）与 14px / 22px（旧宿主回退），而非仅组件 props 数值。
  4. 「查看规则」长全文在宿主模态滚动容器内可滚动触底（scrollHeight > clientHeight，桌面 desktopCard maxHeight 85% 契约），全文末尾标记滚动后像素可达。
  5. 设置屏 4 个顶 Tab 与规则模态内 Tab 真实点击切换无塌陷、无白屏，关闭模态回到设置屏。
  6. **228-A AE-R4 移动紧凑宿主**：`layout.compact=true` 时按 Paseo 0.22.4 自适应 Modal 语义渲染底部抽屉（初始 65% 限高点、圆角顶与拖拽把手、宿主头部与宿主拥有的 ScrollView），安全区底部内边距作用于滚动内容（`max(0, safeAreaBottom - keyboardHeight)`），模拟软键盘内边距下抽屉底部贴齐键盘上沿且只在剩余可用高度内延伸。390×844 与 320×667 真浏览器实测顶 Tab 4 项文字无截断、无横向溢出、真实点击均可切换。
  7. 同一两个窄屏下，规则全文展开（【全文末尾标记】）、进化报告展开技术细节、注入长手册文本的工具经验库（【工具手册末尾标记】）在限高底抽屉的宿主 ScrollView 内均先溢出再真实滚动：规则/报告可滚到模态底部且尾行完全位于滚动视口内；工具手册最后一行可滚入视口并可继续滚到模态底部；删除脚本确认弹窗的关闭/取消/确认按钮与标签全部在抽屉与视口内不被裁切。
  8. 同一两个窄屏下模拟软键盘内边距（390×844 为 300px，320×667 为 260px），“规则生成→添加项目”真实确认弹窗中的“名称”输入框聚焦并输入后仍完全位于抽屉与宿主滚动视口内，聚焦保持、值可写入；“项目路径”输入后“添加”按钮由禁用变可用（390×844 真实点击到达 `evolver.project` enable fixture RPC）。真实 iOS/Android 物理软键盘、机身安全区像素与动态大字号仍属 hybrid/device-only，不混入自动通过。
- 验证级别：`auto`
- 自动化验证：
  - `tests/ui-structure/fix51d-font-scale.test.ts` :: `fontSize follows theme.fontSize.base`
  - `tests/ui-structure/fix51d-font-scale.test.ts` :: `falls back to 14/22`
  - `tests/ui-browser/verify-ui.mjs` :: `rule full text scales with injected host font size 18 (computed 18px / 28px)`
  - `tests/ui-browser/verify-ui.mjs` :: `old host without font injection falls back to computed 14px / 22px`
  - `tests/ui-browser/verify-ui.mjs` :: `long rule text scrolls to the bottom inside the host modal scroll container`
  - `tests/ui-browser/verify-ui.mjs` :: `four top tabs switch with real clicks without collapse or blank panels`
  - `tests/ui-browser/verify-ui.mjs` :: `methodology modal inner tabs switch with real clicks and close returns to the screen`
  - `tests/ui-browser/verify-ui.mjs` :: `228-A AE-R4 mobile: top tabs fit without truncation or horizontal overflow at 390x844 and 320x667, and switch with real clicks`
  - `tests/ui-browser/verify-ui.mjs` :: `228-A AE-R4 mobile: bottom sheet caps at 65% and long rule text, report and tool manual scroll to bottom; dialog buttons stay unclipped`
  - `tests/ui-browser/verify-ui.mjs` :: `228-A AE-R4 mobile: simulated soft-keyboard inset shrinks the bottom sheet and keeps the focused Confirm input visible and operable`

### REQ-05：从规则仓库同步方法论并如实报告跳过/冲突
- 状态：`active`
- 来源：历史提交与文档还原（待用户核对）—— OVERVIEW「规则什么时候更新」、`server/remote-sync.ts`。
- 原始需求：用户手动或定时从规则仓库检查更新并部署到本机启用目标；拉取关闭/TTL 新鲜/远端未初始化时如实跳过，冲突待自动重试时明确告知，不谎报成功。
- 验收场景与真实宿主契约：
  1. `sync` 返回 skipped/reason/publication 真实语义；warnings 经脱敏。
  2. 启动检查尊重 syncModel pull.enabled/checkOnOpen 与 TTL，dispose 可取消。
  3. 手动同步 background:true 立即返回 pending 并轮询至完整结构化结果；运行中再次触发被单飞拒绝；卸载/重载即中止进行中的同步（AE-1，派单 100-D）。
  4. 同步 CLI 内部预算 `UPDATE_CHECK_TIMEOUT_MS` 为 16 分钟，与 control-plane 长操作预算（REVIEW_APPLY/PROJECT_WRITE/DOCTOR_TIMEOUT_MS）对齐，覆盖 15 分钟 pack 锁等待加推送余量，不再零余量；启动检查与手动同步共用同一预算（AE-F4，派单 137-C）。
  5. 会等待 pack 锁的长操作预算收敛为单一导出常量 `PACK_LOCK_OPERATION_TIMEOUT_MS`（16 分钟）：control-plane 的 REVIEW_APPLY/PROJECT_WRITE/DOCTOR、remote-sync 的 UPDATE_CHECK、rule-settings 的 rebaseTimeout（subscribe --confirm / config --patch / rollback 执行三个调用点）全部引用它，现有导出名保留兼容；实际注册给 CLI 运行的超时预算为 16 分钟且大于核心 PACK_LOCK_WAIT_MS（15 分钟）（R1-1，派单 137-C 验收返工）。
- 验证级别：`auto`
- 自动化验证：
  - `tests/evolver-bridge.test.ts` :: `syncMethodology runs local sync and reports skipped/force semantics`
  - `tests/evolver-bridge.test.ts` :: `startup update check runs once with the TTL throttle`
  - `tests/fix100d-background-operations.test.ts` :: `AE-1: manual sync background:true returns pending immediately and polling reaches the structured result`
  - `tests/fix100d-background-operations.test.ts` :: `AE-1: a second manual sync while one is running is refused single-flight (not a second CLI)`
  - `tests/fix137c-r1-unified-redaction.test.ts` :: `R1-1: subscribe --confirm runs the CLI under the 16-minute pack-lock budget`
  - `tests/fix137c-r1-unified-redaction.test.ts` :: `R1-1: config --patch runs the CLI under the 16-minute pack-lock budget`
  - `tests/fix137c-r1-unified-redaction.test.ts` :: `R1-1: rollback restore runs the CLI under the 16-minute pack-lock budget`
  - `tests/fix137c-r1-unified-redaction.test.ts` :: `R1-1: one exported 16-minute constant backs every pack-lock-waiting budget`

### REQ-06：进化报告通知退避恢复且游标不回退
- 状态：`active`
- 来源：历史提交与文档还原（待用户核对）—— OVERVIEW「进化报告」、`server/report-notifications.ts`（PL-F5/F6）。
- 原始需求：用户在新进化报告产出时收到通知；限流/监听失败不永久放弃，退避后周期恢复；首次加载不补发历史，rate_limited 不推进游标。
- 验收场景与真实宿主契约：
  1. 监听重建退避预算耗尽后退化为周期恢复，成功恢复重置预算。
  2. rate_limited 保持游标并周期重试；suppressed/deduplicated 推进游标且日志脱敏。
  3. **Z2-211-09 恢复后日志去重重置（派单 215-A；派单 228-A AE-R3 细化）**：`logged` 错误日志去重按来源恢复：成功重建 `io.watch` 清 watch 键；`pollReportNotifications` 非 `rate_limited` 完成清 poll 键；无新报告/游标已被追平的干净扫描清 poll 键，但只清 `logged.poll`、不动 `logged.watch`，`rate_limited` 不作为恢复也不清 poll 键。恢复后再次发生的同一故障文案重新输出到 `io.error`；持续未恢复的相同故障仍只输出一次不刷屏。
  4. **228-A AE-R3 干净扫描恢复回归**：首轮 poll 抛 `report list unavailable EACCES` 记 1 条并排重试；另一实例追平游标后重试落入无新报告干净分支，清 `logged.poll` 与重试定时器；新报告到达且同一瞬态故障复现时再次记日志（旧代码保持 1 条 → 红，修复后 2 条 → 绿），持续同错的下一次重试仍去重。`rate_limited` 期间同一 poll 故障仍保持去重且游标不前进，随后的干净扫描才重新武装 poll 日志。
- 验证级别：`auto`
- 自动化验证：
  - `tests/fix4-plugin-report-recovery.test.ts` :: `watch rebuild degrades to periodic recovery`
  - `tests/fix4-plugin-report-recovery.test.ts` :: `rate_limited degrades to periodic polling`
  - `tests/fix215a-ae-watch-log-recovery.test.ts` :: `Z2-211-09: watch failure log dedupe resets after a successful watch rebuild, so the same failure logs again`
  - `tests/fix215a-ae-watch-log-recovery.test.ts` :: `Z2-211-09: report poll failure log dedupe resets after a successful poll, so the same failure logs again`
  - `tests/fix228a-ae-watch-poll-reset.test.ts` :: `228-A AE-R3: poll failure -> clean scan (cursor caught up elsewhere) -> new report with the same error logs again`
  - `tests/fix228a-ae-watch-poll-reset.test.ts` :: `228-A AE-R3: a clean no-report scan also clears poll-source dedupe without touching rate_limited retention`

### REQ-07：无系统定时后端时 Paseo 兜底调度串行运行
- 状态：`active`
- 来源：历史提交与文档还原（待用户核对）—— OVERVIEW「Paseo 兜底调度」、`server/fallback-scheduler.ts`（PL-F2）。
- 原始需求：用户在没有可用系统定时后端时启用 Paseo 兜底，按核心 cron/时区运行；不同任务串行不并发操作同一数据目录，离线错过的任务不补跑，系统后端恢复后不并行。
- 验收场景与真实宿主契约：
  1. 长同步运行期间后续到期的 daily 排队等待而非并发。
  2. dispose 丢弃排队任务并中止运行中任务。
- 验证级别：`auto`
- 自动化验证：
  - `tests/fix4-plugin-fallback-mutex.test.ts` :: `a daily due in a later wake waits`
  - `tests/fix4-plugin-fallback-mutex.test.ts` :: `dispose drops queued tasks and aborts the running one`

### REQ-08：核心安装/升级/卸载归属核验与降级保护
- 状态：`active`
- 来源：历史提交与文档还原（待用户核对）—— OVERVIEW「首次使用/自动升级」、`server/core-lifecycle.ts`。
- 原始需求：用户安装/升级/卸载核心时保留设置与数据；自动升级只升级较旧的托管核心、只用官方发布标签；卸载前核验归属，拒绝清理链接/非目录位置与归属不明核心。
- 验收场景与真实宿主契约：
  1. 自动升级仅对更旧的受管核心生效，标签不存在才回退默认分支（手动安装）。
  2. 卸载拒绝符号链接 home、归属不明核心与重叠 pack 路径，保留现场。
  3. 核心安装/调度器解析独立 Node 时（AE-F1，派单 137-C）：非 Electron 的 `process.execPath` 候选直接以进程内 `process.versions.node` 权威短路（免高负载 spawnSync 探针假阴性）；外部候选探针超时（status:null / ETIMEDOUT）与非兼容 Node 区分，超时放宽至 8s 重试一次；最终报错明确区分「探针超时」与「未找到 Node」；Node>=24 底线与 Electron 排除语义不变。
- 验证级别：`auto`
- 自动化验证：
  - `tests/evolver-bridge.test.ts` :: `automatic core upgrade uses a matching sibling or the plugin tag only for an older owned core`
  - `tests/evolver-bridge.test.ts` :: `plugin-only uninstall never executes a core without valid install ownership metadata`
  - `../test/standalone-node.test.ts` :: `AE-F1: the running non-Electron process.execPath resolves without any spawnSync probe`
  - `../test/standalone-node.test.ts` :: `AE-F1: a timed-out external probe is retried once with a relaxed 8000ms cap`
  - `../test/standalone-node.test.ts` :: `AE-F1: a persistent probe timeout reports 'timed out', not the Install-Node diagnosis`
  - `../test/standalone-node.test.ts` :: `AE-F1: an incompatible candidate is not retried and keeps the not-found error`
  - `../test/standalone-node.test.ts` :: `AE-F1: the in-process short-circuit still honors the Node >= 24 floor`

### REQ-09：工作区分页有界且游标环止损
- 状态：`active`
- 来源：历史提交与文档还原（待用户核对）—— v0.11.11 CHANGELOG、`server/control-plane.ts` listWorkspaces。
- 原始需求：用户「添加项目」下拉读取工作区列表时不漏项；遇到重复游标（含周期>1 的环）或超页数上限立即停止并告警，不无限翻页。
- 验收场景与真实宿主契约：
  1. 宿主返回重复游标即停止翻页并记录非致命告警。
  2. 空项目按归一化 cwd 去重合并，内部/归档中工作区排除。
  3. 宿主分页挂起或极慢时，翻页在 configGet 共享总预算（25s）内有界停止：每页翻页前检查剩余时间、单页调用受剩余时间有界等待，超时优雅降级保留已收集条目并记录非致命「列表可能不完整」告警，不拖垮整个 configGet（AE-F1，派单 102-B）。
- 验证级别：`auto`
- 自动化验证：
  - `tests/workspace-pagination.test.ts` :: `caps the page walk when the host never reports the last page`
  - `tests/workspace-pagination.test.ts` :: `a registered empty project sharing a projectless workspace's directory is not duplicated`
  - `tests/fix102b-configget-workspace-deadline.test.ts` :: `AE-F1: a hung workspace page cannot drag configGet past the shared 25s budget`
  - `tests/fix102b-configget-workspace-deadline.test.ts` :: `AE-F1: slow workspace pages stop at the shared budget and keep the collected entries`

### REQ-10：agy 账号标记薄封装与零三方隔离
- 状态：`active`
- 来源：历史提交与文档还原（待用户核对）—— OVERVIEW「agy 账号标记」、`server/account-marks.ts`（P11/EN-E6，v0.13.0 隔离修复）。
- 原始需求：用户在设置页查看/清除资格失败标记账号；标记读写与提供接口探测由核心 CLI 完成，插件不在主线程阻塞等锁；标记文件损坏 fail-closed，固定中文报错不泄露私有路径。
- 验收场景与真实宿主契约：
  1. account-marks.ts 运行时仅依赖 node:* 与同目录相对模块，复制到无 node_modules/无契约目录仍可被全新 Node 24 加载。
  2. 非法 CLI 载荷被结构校验拒绝并映射为固定读写错误。
- 验证级别：`auto`
- 自动化验证：
  - `tests/evolver-bridge.test.ts` :: `P11 marks wrapper: list marshals to the CLI`
  - `tests/evolver-bridge.test.ts` :: `account-marks.ts has zero third-party runtime imports`
  - `tests/ui-browser/verify-ui.mjs` :: `four top tabs switch with real clicks without collapse or blank panels`

### REQ-11：凭据与私有信息脱敏
- 状态：`active`
- 来源：历史提交与文档还原（待用户核对）—— OVERVIEW「数据和权限」、`src/utils/secret-patterns.ts`（CO-F8 单一权威）、`server/core-lifecycle.ts` cleanDetail。
- 原始需求：用户的仓库凭据、令牌、私有路径、模型原始输出绝不进入报告/运行日志/错误提示；HTTPS 凭据经私有 stdin 传递，失败不回显原始子进程错误。
- 验收场景与真实宿主契约：
  1. 安装/卸载错误详情脱敏来源地址变体、SCP 远端、凭据与原始命令行。
  2. sensitiveStdin 失败隐藏 stderr 与原始细节。
  3. 非敏感桥接错误出口（evolver-bridge / control-plane / tool-library / reports / status / lookup / agent-tools）与 autoUpgradeManagedCore catch 日志、CLI 顶层 catch 统一经私有路径脱敏（G3-133-AE-02，派单 134-B）：自定义 cliPath 失效、非敏感 CLI stderr 含家目录私有路径（Windows/POSIX 形态）、fs 异常时，错误详情、智能体工具结果与日志零私有路径/OS 用户名泄露；cleanDetail 与 cli-process 共用统一脱敏函数，兼顾大小写与反斜杠/正斜杠变体；既有 sensitiveStdin 与 account-marks 固定中文契约不变。
  4. 自定义非 OS-home 盘/路径的 evolverHome（如 `D:\evolver-data` 或家目录盘根下的非家目录路径）：install/uninstall 的 details sources 纳入 evolverHome，cleanDetail 将 sources 转发 redactPrivatePaths；fs/realpath 错误与安装/卸载回执的 error/warnings/doctor check.detail/preservedPaths 零该私有路径泄露（AE-F3，派单 137-C）；默认 `~/.agent-evolver` 的既有脱敏与 sensitiveStdin/account-marks 契约不变。
  5. 全部桥接错误/告警出口统一经 `cleanBridgeDetail(value, opts)`：以 resolveDataHome(opts.evolverHome)（含 AGENT_EVOLVER_HOME 回退与 ~ 展开）+ cliPath 为 sources 走 cleanDetail；覆盖 CLI 成功 JSON 的 warnings/error 字段（sync/rollback/project）、插件直接读写数据目录的 fs 错误（reports realpath）、background-session 拒绝路径、agent-tools 与 report-notifications 沿调用链取得 opts；仅 env 指定目录（opts.evolverHome 为空）同样脱敏（含 cli-process CLI stderr 出口）；凭据/URL 脱敏、800 字上限、先脱敏后截断顺序与错误文案可读性不变；源码 wiring 锁禁止新出口绕过统一 helper（R1-2，派单 137-C 验收返工）。
  6. 全部 RPC 与智能体工具返回值在 server 边界经 `sanitizeForRpc` 按字段用途统一结构化脱敏（R2，派单 137-C 验收返工）：核心 redactText 不覆盖结构化成功 JSON（push-check detail 直拼 packDir、doctor checks、scheduler details/warnings、evolve raw、logs details 等，源码反证见 R2 报告），插件端按字段分类表把关——功能数据（项目路径/id/版本/分支/确认令牌/指纹/设置回传数据）绝不改动；长展示内容（coreMarkdown/changelogMarkdown/skills content/playbook/charter/report markdown）经 cleanBridgeContent 按单字段脱敏且不截断（800 字上限仅适用于错误/告警类文本字段）；其余展示字符串（含数组与纯展示嵌套对象如 evolve raw）经 cleanBridgeDetail 脱敏；对象键/数字/布尔不变；未知 RPC 名默认全文本脱敏，新增字段默认被契约泄漏测试捕获；分类表与测试白名单、报告 R2 表三方一致。
  7. R2 补充（派单 137-C）：全部 22 个 RPC 注册经 `guardRpcThrows` 包裹——RPC **抛错**（客户端 common.tsx message() 直接显示 reject message）与成功返回一样在 server 边界统一脱敏，固定中文指引原样通过；evolution-session 拒绝路径源头补 cleanBridgeDetail；错误文本中**数据目录之外的绝对路径**（如 E:\私有目录\文件）与**无引号含空格路径**（C:\Users\bob smith\My Docs\a.txt 不得残留 smith\My Docs\a.txt）完整遮罩，中文可操作指引（全角标点边界）保留，未加引号 ASCII 空格尾串按派单 144 共享强语义宁多遮不漏；长展示内容策略不变（示例路径保留）；功能数据（含空格的项目目录）保持原样；bridge-fs errorMessage / control-plane msg 为取文本内部函数，全部下游出口已脱敏（报告§8.9 逐条）；fallback-scheduler reason 经 status/scheduler RPC 边界 text 字段脱敏；宿主 SDK 输入校验错误发生在 handler 之前，携带字段名/上限而非私有值，属守卫边界外（报告披露）。
  8. R3（派单 137-C，仅限路径遮罩扫描器，结构锁定不改）：引号内以绝对路径开头的整段遮到同一引号结束（spaces/CJK 不再依赖无引号启发式）；新增 UNC（\\\\server\\share）与 \\\\?\\ / \\\\?\\UNC\\ 起始规则；全角标点（，。；：！？、）为硬边界（"…a.txt，请检查权限后重试" 指引保留）；贪心段内盘符冒号识别为第二路径而非边界；边界不明时宁可多遮；无凭据 URL 原样保留（不做 href 规范化）且 "…" 截断标记终止 URL 词，保证截断后二次脱敏幂等；引号整段规则先于具体前缀替换（避免引号内后缀残留）。cleanBridgeContent 覆盖私有目录（sources）与主目录中的引号含空格路径，非家目录示例路径保留策略不变。主控 20 条统一样例按字节复制为本仓夹具 tests/fixtures/path-redaction-vectors.json（运行时不引用仓外文件），逐条断言 mustNotContain/mustContain/幂等，并加长前缀使路径跨越 800 字截断边界（截断后无残留+幂等；mustContain 在脱敏未截断文本断言，整项落在前 800 字内者同时在截断结果断言）。
  9. 共享脱敏接入（派单 144，144-E）：插件路径/凭据识别统一委托冻结母版 `shared/private-text-redaction.ts`（该次历史接入为 237 条向量；现行权威母版 SHA-256 `8d87cd8229261e8ac6f418ca1302c677956d0cc1e108b0af4896ad2806face6a`、560 条向量，权威同步与 v0.14.3 发版事实见 REQ-26，本条其余段落保留当时契约背景）。`server/cli-process.ts` 的 `redactPrivatePaths` 仅保留旧调用形态（mode all/home、`<PATH>`/`<HOME>`）；`server/core-lifecycle.ts` 的 `cleanDetail` 先按原始文本做 URL 归一化与 command failed/spawn 行过滤，再走共享 `redactPrivateText`（mode all、homeDirs=resolveDataHome(evolverHome)+cliPath、占位 `<PATH>`/`<HOME>`、凭据 `[REDACTED]`、先脱敏后严格 800 字 `…` 截断），最后才对剩余 SCP/URL 字面来源做 `[来源地址]` 与邮箱形态掩码；`cleanBridgeContent` 走 mode home、不截断、不过滤行，保留非家目录示例路径。关闭 AE-Z2-01（撇号/双引号/括号/纯词尾/无引号含空格路径整段遮罩）、AE-Z2-02（引号内私有来源整段 `<HOME>`，不得残留下级目录/文件名）、AE-Z2-03（Authorization Bearer/Basic、token/key=value、PGPASSWORD/OPENAI_API_KEY 等通用凭据）。共享强语义取舍：未加引号的 ASCII 空格尾串（含尾随句词）宁多遮不漏，动作指引在全角标点后保留。根 CLI 由 `scripts/sync-shared-redaction.mjs` 从 `paseo-plugin/shared/private-text-redaction.ts` 生成 `src/generated/private-text-redaction.ts`（一行生成头 + 与母版逐字节一致正文，build/typecheck 自动重建并校验摘要）；launchd 错误与 review/project-sync 告警 stderr 走 `src/utils/safe-error-text.ts`（测试断言路径/邮箱/凭据哨兵不残留），顶层 CLI 报错继续经 `redactText`（路径走共享扫描器、保留短连字符参数校验提示）；push-check 展示层与公开回滚原因委托共享模块并保留 PEM 整块掩码与内网 IP/主机名标签；collector 路径遮罩改走共享扫描器，凭据编号/结构化 JSON 保留原标签器（共享模块暂无动态编号与 JSON 结构语义）。根 release 拒绝 `--skip-checks` 并改用本地日期；日志门禁 6 项按冻结白名单以真实行为测试声明/直接执行验证通过。
  10. 采集器键名判定统一到共享母版（派单 146，146-E）：共享 `private-text-redaction.ts`（该次接入的历史摘要已由 REQ-26 的现行权威母版取代，此处不重复旧摘要）导出既有 `isSensitiveKeyName`（并把既有 `credential/credentials` 采集契约并入敏感词尾），键值规则新增中文凭据标签 `密码 / 口令 / 密钥 / 令牌` + `：:=＝` + 值，值须为至少 4 个连续可打印 ASCII 非空白字符（`密码：未修改`、`密钥：见文档`、`口令：短` 不遮）；`redactText` 的 JSON 键、纯文本赋值、`--flag 值`、中文标签的键名敏感判定全部只调用共享 `isSensitiveKeyName`，删除 `src/utils/secret-patterns.ts` 的本地词表 `SECRET_KEY_VOCAB`、`SECRET_KEY_RE`、`SECRET_KEY_VALUE_RE`；保留本地 `SECRET_n` 编号、JSON 结构/数组映射、PEM/Bearer 令牌处理与既有短值/数字兼容。契约变更（已授权）：`sub_secret=…`、`non-token=…` 按敏感键遮（与共享一致，宁多遮）；`tokenizer / tokenCount / secretName / maxTokens / passwordless` 仍不遮。`verify-143m/probe-ae.mjs` 112 条合成样例由 67 漏降为 2 条约定例外（`mysql -p值`、`offer#offer=`）；新增 `../test/d146-collector-credential-redaction.test.ts` 2 条回归。
  11. 终审三处收口（fix-154，先红后绿，证据 `artifacts/self-check-133/fix-154/evidence-ae/`）：AE-01 工具库脚本字段由 `result-sanitize.ts` 单一 `SCRIPT_FIELD_POLICY` 生成 `tool.scripts[]` 与顶层 `scripts[]` 两套路径，功能字段（id/file/runtime/platforms[]/sideEffect/requiresAuth/verified/status/parameters[].name）在嵌套与界面实际消费的顶层均不改写，≥32 字符合法 kebab-case id（基线 40 字 `playwright-cli-launch-persistent-context`）经真实 `sanitizeForRpc("evolver.tool-library", …)` 保持原值；真实无头浏览器以替身宿主、经真实 server sanitizer 返回详情，长 id 脚本的停用/启用/删除请求均携带原 `scriptId`（不碰真实工具库）。逐 RPC 横扫另将 `evolver.project` 的 `data.snapshots[]`（界面直接回传为回滚/恢复标签）与旧核心 `data.pendingReviews[]` 字符串路径归为功能字段；其余 RPC 的回传字段逐项核对见报告表。AE-02 待审批规则正文归入 `content`：`evolver.inspect.pendingReviews[]` 的 `summary`、`principleChanges[]` 的 `title/playbook/trigger/actionText/antiPattern/selfCheck/demotedGuidance`、`changelogBullets[]`、`reportHighlights[]`，以及 `evolver.project` 的 `data.pendingReviews[]`/`data.reviewSummaries[]` 下的 `summary`、`principles[].title`；仍经 `cleanBridgeContent` 遮蔽令牌、密码、私有路径，但不套用 800 字错误截断与 `spawn`/`command failed` 行替换，1068 字正文与含 `spawn(` 的审批动作/触发条件原样保留。AE-03 根 CLI `src/pack/push-check.ts` 调用处识别 SCP `user@host:path`，显示值只保留主机（用户名一律 `***`，不暴露可能为令牌的传输用户名），路径仍独立经共享脱敏；`extractHost` 与认证/超时/主机指纹指导文案从真实传输端点取得主机（`git@github.com:org/repo.git` → `***@github.com:org/repo.git`，指导显示 `github.com`），URL 令牌/密码、查询串、令牌用户名、路径内嵌凭据/邮箱、普通邮箱仍遮蔽；只改本仓调用处，未改共享母版。
  12. 生产漏斗普通邮箱遮蔽与全出口横扫（fix-207d，派单 207-D，AE-01，先红后绿，红基线 `artifacts/self-check-204/fix-207d/agent-evolver/10-red-baseline-ae01-email.log` 8/8 红，绿日志 `11-green-ae01-email-focused.log` 8/8 绿）：`cleanDetail` 最终共享 `redactPrivateText` 启用 `redactEmails: true, emailPlaceholder: "[邮箱已隐藏]"`，普通邮箱 `alice@example.com`、`bob.smith+tag@corp.example.org`、`user@example.com: note`、URL 路径内嵌邮箱及句末句点邮箱（先以私有标记保护句末句点再交共享线性扫描器，还原句点）统一遮蔽；保持先脱敏后严格 800 字 `…` 截断（占位符自身跨帽也不残留邮箱片段）与幂等。RPC 成功返回 `warnings[]`/`error`/`reason`/嵌套展示文本与 `guardRpcThrows` 拒绝消息同源生效；真实 `createEvolverTools` 成功 `toResult` 与错误 `errorResult` 转录、真实 `syncMethodology` CLI stderr 失败、`autoUpgradeManagedCore` 结果与 failed 状态（`index.server.ts` 的 `console.error` 日志面）、`report-notifications` 真实监视错误日志与对外通知正文（`headline`/`autoHandling`/`needsAction` 经 `cleanBridgeDetail` 后再组装）均无普通邮箱泄露；凭据同时保持 `[REDACTED]`，失败原因与可读文案保留。功能白名单原样保留：`evolver.account-marks` 的 `marks[].email`（及 accountId/reason/markedAt/runId）不改写，仅非功能 `marks[].detail`/`error` 经漏斗脱敏。`cleanBridgeContent` 长展示内容按审计 AE-01 边界保持既有策略（home 路径、不截断、非家目录示例路径保留）；根 CLI 既有邮箱脱敏调用点已核验未改。AE-02 版本对齐：插件子包 `@getpaseo/plugin` 与传递 `@getpaseo/client`/`protocol`/`relay` 精确 `0.22.4`，`package-lock.json` 由 `npm install` 重新生成完整性并由安装树核验，`requirements.paseo` 抬升 `>=0.22.4`，`sync-gates --apply --repos agent-evolver` 同步本仓门禁脚本；根 `package.json`/`package-lock.json` 无 `@getpaseo/*` 依赖保持不动，该次接入当时未改版本号，现行根/插件/清单/锁文件已统一为 `0.14.3`，发布事实见 REQ-26。
  13. **EMAIL-01 全邮箱形态收敛（派单 215-A，先红后绿，证据 `artifacts/self-check-204/fix-215a/`）**：`paseo-plugin/shared/private-text-redaction.ts` 与 `tests/fixtures/path-redaction-vectors.json` 经 `sync-gates --apply --repos agent-evolver` 同步 213-M 母版（292 条向量），`scripts/sync-shared-redaction.mjs` 重新生成根 `src/generated/private-text-redaction.ts`（一行生成头 + 逐字节同源正文）。`server/core-lifecycle.ts#cleanDetail` 删除本地 `EMAIL_SENTENCE_END`/`EMAIL_DOT_MARK` 窄句点补偿与 `redactCredentialText` 先行预脱敏，改由唯一 `redactPrivateText` 一次完成“结构化凭据 → 整封邮箱（含长本地部/长域名标签）→ 长秘密串 → 800 字严格截断”：`alice@example.com.`/`...`/`-`/`**...**`/反引号/中文紧邻/弯引号/`o'brien@`/`alice!@`/36 与 64 字本地部/40 字域名标签/数字域邮箱首部整封遮为 `[邮箱已隐藏]` 并保留外部标点，绝不再出现 `[REDACTED]@example.com` 半遮；`icon@2x.webp`、`sprite@3x.png`、`assets/icon@2x.png`、`left-pad@1.3.0-rc`、`mypkg@1.2.3-rc.1` 保持可读。根 CLI `src/utils/safe-error-text.ts` 经再生成的 `src/generated` 同源获得同一覆盖与 `<EMAIL>` 占位，800 字边界全段无本地部/域名残片；`marks[].email`（连同 accountId/reason/markedAt/runId/provider.available/provider.reason 白名单）保持原样，仅 `detail`/`error` 等非功能文本脱敏。插件新增 `tests/fix215a-ae-email-redaction.test.ts` 4 条，根新增 `../test/fix215a-root-cli-email-redaction.test.ts` 3 条；旧共享件/旧生成副本上插件 5/6 红（`20-ae-red-old-shared-and-watch.log`）、根 3/3 红（`22-ae-root-red-old-generated.log`），同步重建后插件定向 16/16 绿（`25-ae-green-targeted-plugin.log`）、根定向 9/9 绿（`27-ae-root-green-targeted.log`）。向量计数测试 `tests/d144-redaction.test.ts`/`tests/fix137c-r3-path-vectors.test.ts` 同步为 292。`README.md` 最低 Paseo 版本由历史 `0.20.3+` 对齐为 `0.22.4+`（Z2-211-08）。
- 验证级别：`auto`
- 自动化验证：
  - `tests/evolver-bridge.test.ts` :: `install redacts source variants, arbitrary SCP remotes, credentials and raw commands`
  - `tests/fix4-plugin-cli-tree-kill.test.ts` :: `sensitiveStdin failures still hide stderr and raw details`
  - `tests/fix134b-error-redaction.test.ts` :: `G3-133-AE-02: redactPrivatePaths masks Windows/POSIX home variants and configured paths`
  - `tests/fix134b-error-redaction.test.ts` :: `G3-133-AE-02: a stale configured cliPath never echoes the private path in RPC errors`
  - `tests/fix134b-error-redaction.test.ts` :: `G3-133-AE-02: non-sensitive CLI stderr private paths are redacted from bridge errors`
  - `tests/fix134b-error-redaction.test.ts` :: `G3-133-AE-02: cleanDetail redacts generic home paths for install/uninstall/sync exits`
  - `tests/fix134b-error-redaction.test.ts` :: `G3-133-AE-02: autoUpgradeManagedCore failure redacts private paths in state and result`
  - `tests/fix134b-error-redaction.test.ts` :: `G3-133-AE-02: status corrupt-config error does not echo the private data home`
  - `tests/fix134b-error-redaction.test.ts` :: `G3-133-AE-02: lookup missing-pack error does not echo the private pack path`
  - `tests/fix134b-error-redaction.test.ts` :: `G3-133-AE-02: agent tool errorResult redacts private paths from tool results`
  - `../test/fix134b-cli-error-redaction.test.ts` :: `G3-133-AE-02: CLI top-level catch redacts private paths from non-scheduled stderr`
  - `tests/fix137c-custom-home-redaction.test.ts` :: `AE-F3: install error/warnings/doctor details redact a custom non-OS-home evolverHome`
  - `tests/fix137c-custom-home-redaction.test.ts` :: `AE-F3: uninstall error/warnings/preservedPaths redact a custom non-OS-home evolverHome`
  - `tests/fix137c-custom-home-redaction.test.ts` :: `AE-F3: cleanDetail masks a custom non-OS-home evolverHome passed as a configured source`
  - `tests/fix137c-r1-unified-redaction.test.ts` :: `R1-2: sync success warnings redact a custom non-OS-home data home`
  - `tests/fix137c-r1-unified-redaction.test.ts` :: `R1-2: rule-settings rollback success warnings redact a custom data home`
  - `tests/fix137c-r1-unified-redaction.test.ts` :: `R1-2: control-plane project object.error redacts a custom data home`
  - `tests/fix137c-r1-unified-redaction.test.ts` :: `R1-2: reports direct fs error redacts a custom data home`
  - `tests/fix137c-r1-unified-redaction.test.ts` :: `R1-2: AGENT_EVOLVER_HOME-only sync warnings redact the env data home`
  - `tests/fix137c-r1-unified-redaction.test.ts` :: `R1-2: AGENT_EVOLVER_HOME-only CLI stderr failure redacts the env data home`
  - `tests/fix137c-r1-unified-redaction.test.ts` :: `R1-2: background-session rejection redacts the env-only data home`
  - `tests/fix137c-r1-unified-redaction.test.ts` :: `R1-2: wiring lock — bridge exits must use the unified helper, never bare cleanDetail`
  - `tests/fix137c-r2-result-sanitize.test.ts` :: `R2: evolver.sync display fields are sanitized, functional fields survive`
  - `tests/fix137c-r2-result-sanitize.test.ts` :: `R2: evolver.status forwards sanitized scheduler details and keeps functional data`
  - `tests/fix137c-r2-result-sanitize.test.ts` :: `R2: evolver.config-get keeps the functional config subtree`
  - `tests/fix137c-r2-result-sanitize.test.ts` :: `R2: evolver.config-save patch keeps config, sanitizes error surface`
  - `tests/fix137c-r2-result-sanitize.test.ts` :: `R2: evolver.push-check no_repo detail is masked but guidance still actionable`
  - `tests/fix137c-r2-result-sanitize.test.ts` :: `R2: evolver.inspect masks display text, keeps review tokens and long content`
  - `tests/fix137c-r2-result-sanitize.test.ts` :: `R2: evolver.review-apply keeps functional tokens`
  - `tests/fix137c-r2-result-sanitize.test.ts` :: `R2: evolver.evolve masks error/raw display strings, keeps action/version`
  - `tests/fix137c-r2-result-sanitize.test.ts` :: `R2: evolver.rollback preview tokens survive, restore warnings masked`
  - `tests/fix137c-r2-result-sanitize.test.ts` :: `R2: evolver.credentials keeps fingerprints/publicKey, masks push-check detail`
  - `tests/fix137c-r2-result-sanitize.test.ts` :: `R2: evolver.core-install keeps install paths, masks doctor/warnings`
  - `tests/fix137c-r2-result-sanitize.test.ts` :: `R2: evolver.core-uninstall masks receipt error/warnings/preservedPaths`
  - `tests/fix137c-r2-result-sanitize.test.ts` :: `R2: evolver.doctor masks check details`
  - `tests/fix137c-r2-result-sanitize.test.ts` :: `R2: evolver.scheduler status/install details and warnings masked, schedule kept`
  - `tests/fix137c-r2-result-sanitize.test.ts` :: `R2: evolver.logs masks summary/error/details/stderrTail, keeps entry identifiers`
  - `tests/fix137c-r2-result-sanitize.test.ts` :: `R2: evolver.project list/status/enable keep real paths and ids`
  - `tests/fix137c-r2-result-sanitize.test.ts` :: `R2: evolver.account-marks keeps accountId/email, masks detail`
  - `tests/fix137c-r2-result-sanitize.test.ts` :: `R2: evolver.reports read masks headline/markdown, keeps id tokens`
  - `tests/fix137c-r2-result-sanitize.test.ts` :: `R2: evolver.record-mistake masks message echo, keeps incidentId/date`
  - `tests/fix137c-r2-result-sanitize.test.ts` :: `R2: evolver.evolve-dry-run sanitizes error surface`
  - `tests/fix137c-r2-result-sanitize.test.ts` :: `R2: evolver.tool-library list/read keep ids and fingerprints, mask display text`
  - `tests/fix137c-r2-result-sanitize.test.ts` :: `R2: AGENT_EVOLVER_HOME-only sync warnings are sanitized`
  - `tests/fix137c-r2-result-sanitize.test.ts` :: `R2: agent tool results are sanitized with the live bridge opts`
  - `tests/fix137c-r2-result-sanitize.test.ts` :: `R2: long display content is redacted per field without the 800-char error cap`
  - `tests/fix137c-r2-supplement.test.ts` :: `R2-supp: unquoted generic home path with spaces is masked whole`
  - `tests/fix137c-r2-supplement.test.ts` :: `R2-supp: absolute path outside the data home is masked in error text, guidance survives`
  - `tests/fix137c-r2-supplement.test.ts` :: `R2-supp: non-home absolute path with spaces masks fully including trailing sentence tail`
  - `tests/fix137c-r2-supplement.test.ts` :: `R2-supp: long display content keeps example paths (content policy unchanged)`
  - `tests/fix137c-r2-supplement.test.ts` :: `R2-supp: functional project paths with spaces stay untouched`
  - `tests/fix137c-r2-supplement.test.ts` :: `R2-supp: guardRpcThrows sanitizes a thrown Error carrying external + space paths`
  - `tests/fix137c-r2-supplement.test.ts` :: `R2-supp: guardRpcThrows sanitizes non-Error throws and passes fixed Chinese through`
  - `tests/fix137c-r2-supplement.test.ts` :: `R2-supp: a real RPC rejection surfaces sanitized (settings-read failure path)`
  - `tests/fix137c-r2-supplement.test.ts` :: `R2-supp: wiring lock — every RPC registration is wrapped by guardRpcThrows`
  - `tests/fix137c-r2-supplement.test.ts` :: `R2-supp: successful sync return masks external + space paths in warnings (contract leak scan)`
  - `tests/fix137c-r2-supplement.test.ts` :: `R2-supp: AGENT_EVOLVER_HOME-only successful return still masks external paths`
  - `tests/fix137c-r3-path-vectors.test.ts` :: `R3: 20 unified vectors — plain redaction satisfies mustNotContain/mustContain/idempotence`
  - `tests/fix137c-r3-path-vectors.test.ts` :: `R3: 20 unified vectors — long prefix pushes paths across the 800-char cap, no residue`
  - `tests/fix137c-r3-path-vectors.test.ts` :: `R3: cleanBridgeContent masks quoted space paths in the home and configured private dirs`
  - `tests/fix137c-r3-path-vectors.test.ts` :: `R3: cleanBridgeContent keeps non-home example paths (existing policy unchanged)`
  - `tests/fix137c-r3-path-vectors.test.ts` :: `R3: text redaction keeps URLs, MIME words and commands (no over-mask regressions)`
- `tests/d144-redaction.test.ts` :: `D144: all 560 synced shared vectors satisfy mustNotContain/mustContain/idempotence`
  - `tests/d144-redaction.test.ts` :: `D144 AE-Z2-01: quoted apostrophe, bracket and multi-word paths are masked whole in errors`
  - `tests/d144-redaction.test.ts` :: `D144 AE-Z2-01 content: long display content masks quoted apostrophe home/source paths`
  - `tests/d144-redaction.test.ts` :: `D144 AE-Z2-02: known-source replacement happens after whole quoted path masking`
  - `tests/d144-redaction.test.ts` :: `D144 AE-Z2-03: generic credentials are masked at the bridge error/RPC boundary`
  - `tests/d144-redaction.test.ts` :: `D144 end-to-end: RPC error/warning exits keep failure reason and leak no path or prefixed credential`
  - `tests/d144-redaction.test.ts` :: `D144 sanitizer capText: truncation-only helper composited after shared redaction leaves no sentinels`
  - `../test/d144-shared-redaction.test.ts` :: `D144 sanitizer redactText: path, email and credential sentinels stay out of collector output`
  - `../test/d144-shared-redaction.test.ts` :: `D144 sanitizer redactProjectText: path, email and credential sentinels stay out of project output`
  - `../test/d144-shared-redaction.test.ts` :: `D144 sanitizer sanitizePublicRollbackReason: path, email and credential sentinels stay out of public metadata`
  - `../test/d144-shared-redaction.test.ts` :: `D144 sanitizer redactRemoteText and redactCliErrorText clean the combined sentinel`
  - `../test/d144-shared-redaction.test.ts` :: `D144 sanitizer redactSecretTokens: credential pass plus full redactor leaves no path, email or credential sentinels`
  - `../test/d144-shared-redaction.test.ts` :: `D144 end-to-end: root CLI stderr masks an apostrophe/space data path and keeps the failure reason`
  - `../test/d146-collector-credential-redaction.test.ts` :: `D146 collector masks prefixed/camel/snake/kebab keys across JSON, assignments and CLI flags`
  - `../test/d146-collector-credential-redaction.test.ts` :: `D146 collector keeps prose, non-sensitive key exclusions and structured arrays intact`
  - `tests/fix154-ae-result-sanitize.test.ts` :: `AE-01 real sanitizeForRpc keeps every functional script field under tool.scripts[] and scripts[]`
  - `tests/fix154-ae-result-sanitize.test.ts` :: `AE-02 evolver.inspect approval prose is redacted content without 800-char truncation or spawn replacement`
  - `tests/fix154-ae-result-sanitize.test.ts` :: `AE-02 evolver.project review summaries and titles are complete redacted content`
  - `tests/fix154-ae-result-sanitize.test.ts` :: `sweep: evolver.project keeps rollback snapshot tags and legacy review artifact paths for round trips`
  - `tests/fix154-ae-result-sanitize.test.ts` :: `229-1 U7 SCP-shaped push-check host-only output keeps its host through plugin re-redaction`
  - `../test/push-check.test.ts` :: `229-1 U7 redactRemoteText formats SCP remotes as structured host-only and never surfaces username or path`
  - `../test/push-check.test.ts` :: `AE-03 redactRemoteText still masks URL tokens/passwords, token usernames, query secrets, private paths and embedded e-mails`
  - `../test/push-check.test.ts` :: `AE-03 push-check guidance names the real SCP host and display keeps it for common Git hosts`
  - `tests/fix207d-ae-email-redaction.test.ts` :: `AE-01 cleanBridgeDetail masks ordinary, plus-tag, URL-embedded, colon-note and sentence-final e-mails`
  - `tests/fix207d-ae-email-redaction.test.ts` :: `AE-01 cleanBridgeDetail redacts before the 800-char cap and stays idempotent across the boundary`
  - `tests/fix207d-ae-email-redaction.test.ts` :: `AE-01 sanitizeForRpc masks e-mails in warnings/error/reason/raw text but keeps functional account e-mails`
  - `tests/fix207d-ae-email-redaction.test.ts` :: `AE-01 guardRpcThrows masks e-mails and credentials in rejected RPC messages`
  - `tests/fix207d-ae-email-redaction.test.ts` :: `AE-01 real agent tool success and error funnels mask e-mails in transcripts`
  - `tests/fix207d-ae-email-redaction.test.ts` :: `AE-01 real CLI stderr failure through syncMethodology masks e-mails`
  - `tests/fix207d-ae-email-redaction.test.ts` :: `AE-01 autoUpgradeManagedCore failure result and failed state log mask e-mails`
  - `tests/fix207d-ae-email-redaction.test.ts` :: `AE-01 report watcher error logs and outgoing report notifications mask e-mails`
  - `tests/fix215a-ae-email-redaction.test.ts` :: `EMAIL-01 (215-A) under 229-1 U1: AE cleanBridgeDetail masks sentence-final/dash/ellipsis/Markdown/CJK-adjacent and long-label emails completely`
  - `tests/fix215a-ae-email-redaction.test.ts` :: `EMAIL-01 (215-A): AE cleanBridgeDetail masks before the strict 800-char cap at every straddling boundary`
  - `tests/fix215a-ae-email-redaction.test.ts` :: `EMAIL-01 (215-A) under 229-1 U2/P2: non-package @ tokens mask whole while only allowed P2 coordinates stay readable`
  - `tests/fix215a-ae-email-redaction.test.ts` :: `EMAIL-01 (215-A): AE marks[].email stays functional business data while diagnostics around it are fully masked`
  - `../test/fix215a-root-cli-email-redaction.test.ts` :: `EMAIL-01 (215-A) under 229-1 U1: root CLI masks sentence-final/dash/ellipsis/Markdown/CJK-adjacent and long-label emails completely`
  - `../test/fix215a-root-cli-email-redaction.test.ts` :: `EMAIL-01 (215-A): root CLI masks before the 800-char cap at every straddling boundary`
  - `../test/fix215a-root-cli-email-redaction.test.ts` :: `EMAIL-01 (215-A) under 229-1 U2/P2: non-package @ tokens mask whole while only allowed P2 package coordinates stay readable`

### REQ-12：长耗时操作后台化、状态轮询与卸载即取消
- 状态：`active`
- 来源：用户原始指令（2026-12-20 派单 100-D AE-1，依据 `artifacts/optimize-check-97/audit-98-g3.md` §6.3）。
- 原始需求：手动同步、核心安装/升级与重试升级、规则来源切换、整体恢复等长耗时操作，触发后应立即返回进行中状态并可轮询到完整结构化结果，不被宿主 30 秒 RPC 超时误报为失败；卸载/重载插件立即中止这些操作并终止其子进程树，不留孤儿继续消耗额度或写文件；配置读取总预算严格低于宿主 30 秒帽。
- 验收场景与真实宿主契约：
  1. 长耗时操作 background:true 立即返回 pending:true 与 runId；operation:"status" 轮询取到完整结构化结果；省略 background 保持旧同步语义，不破坏旧调用方与旧测试。
  2. 同一操作运行中再次触发被单飞拒绝；外部 lifecycleAbort 信号真正到达运行；dispose() 立即 abort 进行中操作、不触发完成钩子、拒绝后续调用。
  3. configGet 能力探测 + 配置读取总预算 ≤25s 且严格 <30s；并行的工作区分页与空项目合并共享同一 25s 绝对总截止时间（`CONFIG_GET_TOTAL_TIMEOUT_MS`），宿主慢/挂起时优雅降级而不拖垮整个 configGet 超过宿主 30s 帽（AE-F1，派单 102-B）；意外收到的裸 Plugin RPC timed out 映射为中文「请求超时，请稍后刷新状态确认结果。」，不再误报操作仍在后台进行（G3-133-AE-01，派单 134-B）。
  4. review-apply、项目变更类 action（enable/disable/apply/uninstall）、doctor、core-uninstall 四类长耗时操作统一接入 background:true + operation:"status" 轮询（G3-133-AE-01，派单 134-B）：触发立即返回 pending:true 与 runId，轮询取到完整结构化结果；项目读操作 list/status 保持直返；省略 background 保持旧同步语义；CLI 内部超时预算覆盖 15 分钟 pack 锁等待加推送/探针余量（REVIEW_APPLY/PROJECT_WRITE/DOCTOR_TIMEOUT_MS），dispose 即中止并整树杀子进程，不留孤儿。
  5. 上述预算与 remote-sync/rule-settings 的 pack 锁等待预算同源于单一导出常量 `PACK_LOCK_OPERATION_TIMEOUT_MS`（16 分钟），不得各自保留私有数字副本（R1-1，派单 137-C 验收返工）。
- 验证级别：`auto`
- 自动化验证：
  - `tests/fix100d-background-operations.test.ts` :: `AE-1 session: background:true returns pending and operation status polls the finished result`
  - `tests/fix100d-background-operations.test.ts` :: `AE-1 session: omitting background keeps the legacy await-the-result semantics`
  - `tests/fix100d-background-operations.test.ts` :: `AE-1 session: an external (lifecycleAbort) abort reaches the run and frees the session`
  - `tests/fix100d-background-operations.test.ts` :: `AE-1 session: dispose aborts the in-flight run, fires no completion hook, and refuses further work`
  - `tests/fix100d-background-operations.test.ts` :: `AE-1 session: a second invoke while active is refused single-flight`
  - `tests/fix100d-background-operations.test.ts` :: `AE-1: configGet worst-case budget stays strictly under the host 30s invoke RPC cap`
  - `tests/fix102b-configget-workspace-deadline.test.ts` :: `AE-F1: configGet shares one 25s total budget strictly under the host 30s cap`
  - `tests/fix102b-configget-workspace-deadline.test.ts` :: `AE-F1: a hung workspace page cannot drag configGet past the shared 25s budget`
  - `tests/fix102b-configget-workspace-deadline.test.ts` :: `AE-F1: slow workspace pages stop at the shared budget and keep the collected entries`
  - `tests/fix134b-background-long-ops.test.ts` :: `G3-133-AE-01: review-apply background:true returns pending immediately under a slow pack-lock CLI`
  - `tests/fix134b-background-long-ops.test.ts` :: `G3-133-AE-01: a second review-apply while one is running is refused single-flight`
  - `tests/fix134b-background-long-ops.test.ts` :: `G3-133-AE-01: project enable background:true returns pending immediately and polls to completion`
  - `tests/fix134b-background-long-ops.test.ts` :: `G3-133-AE-01: project operation:status is a polling entry, not a second CLI`
  - `tests/fix134b-background-long-ops.test.ts` :: `G3-133-AE-01: project read actions (list/status) stay direct, not background`
  - `tests/fix134b-background-long-ops.test.ts` :: `G3-133-AE-01: doctor background:true returns pending immediately under slow serial probes`
  - `tests/fix134b-background-long-ops.test.ts` :: `G3-133-AE-01: core-uninstall background:true returns pending immediately and polls to completion`
  - `tests/fix134b-background-long-ops.test.ts` :: `G3-133-AE-01: long-write CLI timeout budgets exceed the 15-minute pack-lock wait plus push margin`
  - `tests/fix134b-background-long-ops.test.ts` :: `G3-133-AE-01: dispose aborts an in-flight background doctor CLI (no orphan finishes)`
  - `tests/ui-structure/fix134b-timeout-message.test.ts` :: `G3-133-AE-01: bare host RPC timeout maps to refresh-and-verify, not 'still running in background'`
  - `tests/fix137c-r1-unified-redaction.test.ts` :: `R1-1: one exported 16-minute constant backs every pack-lock-waiting budget`

### REQ-13：进化报告与规则展示通俗精简、重点置顶卡片化、次要细节默认折叠
- 状态：`active`
- 来源：用户原始指令（2026-12-21 派单 107-A R32；用户反馈：插件给用户展示的内容过于晦涩、冗长且夹杂大量英文内部枚举/术语，特别是进化报告与规则历史）。
- 原始需求：用更通俗、言简意赅、突出重点的方式表达——重点结论置顶，一眼看懂「这次改了什么、需要我做什么、系统已怎么处理」；次要依据、账号轨迹、推送状态与诊断明细默认折叠、按需展开；面向用户的界面消除裸英文内部枚举（如 `diagnosis · active`、`unverified-completion`、`hook`/`lint`、`provider`/`live`/`cached` 等）；兼容已落盘的历史报告与旧版 `CHANGELOG.md`（包括旧报告里的 `<details>` 块，绝不暴露裸 HTML 标签）。本条目不含 R33（工具经验库与跨主机工具画像），后者另行派单。
- 验收场景与真实宿主契约：
  1. 新版进化报告重点置顶：标题与一行时间/来源之后紧跟「需要你做什么 / 系统会怎么处理 / 这次改了什么」；常见失误类别、账号来源与额度数据使用通俗中文（`quota exhausted`→「额度用尽」、实时额度/缓存额度）；上一版覆盖明细、账号来源与换号轨迹、远端推送细节、执行器/规则检查/独立复核/自检/告警诊断明细全部折叠进单一 `<details><summary>展开详细记录</summary>`；`ReportMetadata` 字段结构、`failureTechnicalDetail` 零私密泄露白名单与 `manualIntervention` 过滤保持不变；全局与项目进化提示词含统一通俗文风约束（重点置顶、每条不超过一句话、不堆砌内部标识）。
  2. 报告弹窗卡片化：结论卡片（结果徽标 + 标题 + 时间 + 需要你做什么 + 系统怎么处理）→「本次变化」卡片→「详细依据与技术细节」默认折叠、真实点击展开后经 Markdown 渲染；旧版含 `<details>` 报告与无法识别格式的自定义 Markdown 零裸 HTML 标签（回退全文渲染，100% 兼容）；列表行为结果徽标 + 一句话重点摘要。
  3. 规则弹窗：原则展示通俗中文标题 + 中文状态徽标（生效中/观察中/已停用）+ 中文分类，单条可展开查看从 CORE.md 解析的「触发/动作/反模式/自检」四要素；候选以通俗中文摘要作主标题 + 状态徽标（观察中/待采用/已采纳/已忽略）+ 出现次数 + 中文分类，英文 `mistakeClass` 与 L3 细节折叠收纳；加固建议 `hook`/`lint`/`script`/`ci` 转中文标签；技能突出中文用途描述，路径弱化、正文按需展开。
  4. 历史 Tab 为按版本分组的卡片化时间线：默认展示最近 5 个版本（版本号、日期、中文类型徽标「新增/优化/回滚」与要点），超出 5 个的历史版本与「查看原始更新记录（CHANGELOG.md）」默认折叠、真实点击展开；可回滚标签保留；兼容新旧所有 CHANGELOG 版本段（`## [x.y.z] - YYYY-MM-DD` / `### Added|Changed|Rollback` 与旧式 `## vX.Y.Z（date）` 裸列表）。
  5. REQ-04 零回归：`18px/28px` 与旧宿主 `14px/22px` 计算样式、长全文滚到底、4 顶 Tab 与模态内 Tab 真实点击；进化详情弹窗先展示通俗结论摘要、原始 JSON 折叠按需查看；运行记录技术明细与项目评分卡 JSON 折叠、审批动作词中文化，用户可见页无裸英文枚举。
- 验证级别：`auto`
- 自动化验证：
  - `../test/r32-plain-report.test.ts` :: `R32 report puts conclusions first and folds secondary sections into one details block`
  - `../test/r32-plain-report.test.ts` :: `R32 report uses plain Chinese account and quota wording without English enums`
  - `../test/r32-plain-report.test.ts` :: `R32 report keeps redaction and manual-intervention filters intact`
  - `../test/r32-plain-report.test.ts` :: `R32 evolution prompts require plain concise user-facing output`
  - `tests/r32-plain-labels.test.ts` :: `R32 report parser handles legacy reports with details blocks and old labels`
  - `tests/r32-plain-labels.test.ts` :: `R32 changelog parser extracts versions badges and bullets across formats`
  - `tests/ui-structure/r32-plain-ui.test.ts` :: `R32 report modal renders conclusion cards with details collapsed and expands on real press`
  - `tests/ui-structure/r32-plain-ui.test.ts` :: `R32 history tab shows five version cards with older versions and raw changelog folded`
  - `tests/ui-browser/verify-ui.mjs` :: `R32 report modal renders conclusion cards and expands folded details with a real click`
  - `tests/ui-browser/verify-ui.mjs` :: `R32 legacy report with details blocks renders zero raw HTML tags`
  - `tests/ui-browser/verify-ui.mjs` :: `R32 methodology principles and candidates show plain Chinese labels without raw enums`
  - `tests/ui-browser/verify-ui.mjs` :: `R32 history tab groups versions into cards with older versions folded`
  - `../test/r32-label-drift.test.ts` :: `AE-108A-04 CLI and plugin mistake-class maps are identical key-by-key value-by-value`
  - `../test/r32-label-drift.test.ts` :: `AE-108A-04 both normalization paths agree on case / space / underscore / hyphen inputs`

### REQ-14：独立按需工具经验库与跨主机工具画像（双区 lint、防串用、原子落盘、通俗管理视图）
- 状态：`active`
- 来源：用户原始指令（2026-12-21 派单 107-B R33）。
- 原始需求：把软件/工具实操经验与主机工具画像沉淀到规则仓库根下独立的 `tool-library/`（与 CORE.md、skills/ 同级），按需查询而非注入常驻规则；工具经验允许记录 chrome/docker/paseo 等软件名（双区 lint），但密钥/邮箱/私钥/禁用代理端口/个人路径/私网 IP/符号链接零泄露；每个工具必须有防串用边界（notFor）与强指纹，脚本必须实测跑通（verified: true）且非只读脚本必须 requiresAuth；查询多候选返回对照表防串用、不倾倒多份手册全文；登记/合并/启停/删除先隔离暂存过完整 lint 再原子落盘，失败零落盘并给通俗中文错误；支持未装插件远程主机（hasEvolver: false）画像回流；自动进化只把工具经验写入 tool-library/ 绝不污染 CORE.md；插件提供 2 个 MCP 工具、1 个管理 RPC 与通俗中文管理视图（工具与脚本/主机画像两 Tab），不改动设置屏 4 顶 Tab 与方法论弹窗 4 内 Tab。
- 验收场景与真实宿主契约：
  1. 双区 lint：chrome/docker/paseo 在 tool-library/ 放行，在 CORE.md 仍被 LEAK_FORBIDDEN_TERM 拦截；tool-library/ 内密钥/明文邮箱/PEM 私钥/端口 7897/个人路径/私网 IP/UNC/内网域名/系统路径/符号链接（含 Git 索引条目）全部 error 级拒绝；占位符（%LOCALAPPDATA%、$HOME）与 127.0.0.1 放行。
  2. schema 与磁盘一致性：缺 notFor/缺指纹/verified:false/非只读缺 requiresAuth/孤立脚本/缺失脚本文件/不安全文件名/PLAYBOOK 缺失、空或超 16000 字节/目录名与 id 不符/主机文件名与 hostId 不符均被拒；hosts 支持 hasEvolver:false。
  3. store：record 同工具合并 fingerprints/notFor/platforms/scripts（按 script.id 覆写保留其余）与 PLAYBOOK（未传保留原正文），同主机按 toolId 合并；lookup 精确 id 返回 detail（含脚本授权说明与各主机画像），多候选返回 comparison（不含手册全文），仅 host 返回 host-profile；默认隐藏已停用工具/脚本；toggle/delete 原子生效，不存在目标返回通俗中文错误且零落盘零提交；Git 包自动 chore(tool-library) 提交。
  4. 同步安全：syncTargets 绝不把 tool-library/ 部署进任何目标目录；reconcile 三方合并保留本地 tool-library/；forward-revert 正确反转工具文件；pack-paths 与 gitExportRefToDir 拒绝 tool-library 符号链接。
  5. 进化通道：parseEvolutionProposal 兼容旧提案并校验 toolExperienceProposals/hostToolProfileUpdates；stageGlobalProposal 支持纯工具提案（bumpLevel patch）只写 staging/tool-library/ 且 CORE.md 字节不变；端到端 runEvolve 发布纯工具提案。
  6. 插件：evolver_tool_lookup/evolver_tool_record 受 capabilities.tools/disabledTools/shouldInjectEvolverTools 约束，提示词按能力动态构建；薄桥接参数正确、record 载荷走私有 stdin、失败脱敏（stderr/原始载荷不回显）且结构化中文错误经 parseNonZeroStdout 取回；evolver.tool-library RPC list/read 走 readValues、toggle/delete 走 requireCoreWrites；管理视图真实点击展开手册、按主机筛选（含未装插件远程主机）、停用/启用脚本、Confirm 删除、主机画像徽标，零裸英文枚举、零 pageerror/console error；手册字号跟随 theme.fontSize。fix-154：脚本功能字段由同一 `SCRIPT_FIELD_POLICY` 生成 `tool.scripts[]` 与顶层 `scripts[]` 两套分类，长度 ≥32 的合法 kebab-case 脚本 id 经真实 RPC 边界在嵌套与顶层均保持原值，界面停用/启用/删除发出的 `scriptId` 为原始 id（真实无头浏览器 + 替身宿主 + 真实 server sanitizer 验证）。
- 验证级别：`auto`
- 自动化验证：
  - `../test/r33-tool-library.test.ts` :: `R33 dual-zone lint allows software names in tool-library but keeps forbidding them in CORE.md`
  - `../test/r33-tool-library.test.ts` :: `R33 tool-library zero-leak gate rejects secrets, emails, PEM, forbidden proxy port, personal paths and network leaks`
  - `../test/r33-tool-library.test.ts` :: `R33 tool-library refuses symbolic links (filesystem and Git index)`
  - `../test/r33-tool-library.test.ts` :: `R33 tool-library schema gate rejects missing notFor, fingerprints, verified:false and missing requiresAuth`
  - `../test/r33-tool-library.test.ts` :: `R33 record writes a verified tool atomically and merges fingerprints, notFor, platforms and scripts`
  - `../test/r33-tool-library.test.ts` :: `R33 record merges host profiles by toolId and supports hasEvolver:false remote hosts`
  - `../test/r33-tool-library.test.ts` :: `R33 record fails closed with zero disk writes on lint or schema violations`
  - `../test/r33-tool-library.test.ts` :: `R33 lookup returns detail with auth notes, comparison without playbook dumps, and host-profile mode`
  - `../test/r33-tool-library.test.ts` :: `R33 toggle and delete apply atomically; missing targets fail with Chinese errors and zero writes`
  - `../test/r33-tool-library.test.ts` :: `R33 syncTargets never deploys tool-library into any target directory`
  - `../test/r33-tool-library.test.ts` :: `R33 reconcile preserves local tool-library while merging remote rule changes`
  - `../test/r33-tool-library.test.ts` :: `R33 end-to-end evolve publishes tool-only proposals and keeps CORE.md byte-identical`
  - `../test/r33-tool-library.test.ts` :: `R33 CLI tool-library list/lookup/record/toggle/delete emit structured JSON and non-zero failures`
  - `tests/r33-tool-library.test.ts` :: `R33 tool guidance covers the two new tools and stays capability-dynamic`
  - `tests/r33-tool-library.test.ts` :: `R33 lookup bridge marshals id/query/fingerprint/host/platform and parses detail/comparison/host-profile`
  - `tests/r33-tool-library.test.ts` :: `R33 record bridge passes the payload via stdin and surfaces sanitized structured errors`
  - `tests/r33-tool-library.test.ts` :: `R33 cli-process parseNonZeroStdout reads structured stdout while sensitiveStdin still hides stderr`
  - `tests/r33-tool-library.test.ts` :: `R33 evolver.tool-library RPC contract validates list/read/toggle/delete inputs and outputs`
  - `tests/r33-tool-library.test.ts` :: `R33 contribute registers evolver.tool-library and gates reads vs writes`
  - `tests/ui-structure/r33-tool-library-ui.test.ts` :: `R33 tool library modal renders plain-Chinese tool cards with anti-misuse boundaries`
  - `tests/ui-structure/r33-tool-library-ui.test.ts` :: `R33 expanding a tool reveals playbook, script auth badges and real toggle/delete presses`
  - `tests/ui-structure/r33-tool-library-ui.test.ts` :: `R33 playbook full text scales with theme.fontSize.base`
  - `tests/ui-browser/verify-ui.mjs` :: `R33 tool library modal shows plain-Chinese tool cards, anti-misuse boundaries and script auth badges`
  - `tests/ui-browser/verify-ui.mjs` :: `R33 host filter narrows the tool list and includes the remote host without the plugin`
  - `tests/ui-browser/verify-ui.mjs` :: `R33 real clicks disable and enable a script, and delete one behind a Confirm dialog`
  - `tests/ui-browser/verify-ui.mjs` :: `fix-154 AE-01 real browser clicks on a 40-char script send its original scriptId for disable, enable and delete`
  - `tests/fix154-ae-result-sanitize.test.ts` :: `AE-01 real sanitizeForRpc keeps every functional script field under tool.scripts[] and scripts[]`
  - `tests/ui-browser/verify-ui.mjs` :: `R33 host profile tab shows installed and remote-backflow badges with Chinese tool statuses`
  - `../test/r33-cross-layer-contract.test.ts` :: `AE-108A-01 real store read outputs all satisfy the real plugin RPC output schema`
  - `../test/r33-cross-layer-contract.test.ts` :: `AE-108A-01 real store write returns satisfy the real plugin RPC output schema`
  - `../test/r33-tool-library.test.ts` :: `AE-108A-02 staging fs failure keeps a safe Chinese summary + errno, never absolute paths`
  - `../test/r33-tool-library.test.ts` :: `AE-108A-02 apply (rename) failure keeps a safe Chinese summary + errno, never absolute paths`
  - `../test/r33-tool-library.test.ts` :: `AE-108A-02 errno extraction traverses cause and AggregateError; unknown errors get a fixed fallback`
  - `../test/r33-tool-library.test.ts` :: `AE-108A-02 ToolLibraryInputError Chinese validation messages are preserved`
  - `../test/fix120d-tool-evolve-loop.test.ts` :: `G3-AE-01: unrepairable malformed tool/host proposals become lint_rejected without crashing or wasting repair calls`
  - `../test/fix120d-tool-evolve-loop.test.ts` :: `G3-AE-01: staging ToolLibraryInputError (missing notFor / bad verifiedAt) is converted into structured LintIssue and repaired to published`
  - `../test/fix120d-tool-evolve-loop.test.ts` :: `G3-AE-01: tool-library LEAK_EMAIL lint error targets only the failing tool/host and publishes after repair`
  - `../test/fix120d-tool-evolve-loop.test.ts` :: `G3-AE-01: selectLintRepairTargets / parseLintRepairPatch / acceptLintRepair enforce tool and host scope boundaries`
  - `../test/fix120d-tool-evolve-loop.test.ts` :: `G3-AE-01: reviewer and reviewer-repair prompts specify dual-zone tool-library rules and full retreat clearing`
  - `tests/ui-structure/r33-tool-library-ui.test.ts` :: `G3-AE-03 HostCard renders uncatalogued toolId, version/notes and status pill for independent remote backflow`
  - `tests/ui-structure/r33-tool-library-ui.test.ts` :: `G3-AE-03 HostCard still displays referenced tool record after the tool manual is deleted`
  - `tests/ui-browser/verify-ui.mjs` :: `G3-AE-03 deleting a referenced tool keeps its host profile record visible without empty placeholder`

### REQ-15：派单 218-A 217-M 母版同步、根 POSIX 进程树 SIGKILL 升级、报告监视按来源去重与根 CLI 全出口脱敏
- 状态：`retired`
- 退役原因：历史派单 218-A 的交付已完成并随 v0.14.3（REQ-26）发布；文中 `0.14.2`/217-M/353 向量等为当时记录，不再是现行约束。现行权威母版、向量数与发布基线见 REQ-26，现行脱敏契约见 REQ-11/REQ-26。
- 来源：用户原始指令（2026-12-24 派单 218-A，依据 `artifacts/self-check-204/final-zero-216-z2.md` Z2-SHARED-01/02/03、AE-Z2-01/02/03）。**未发版**：仅推 `origin dev`，不改 `main`、不打 tag、不改版本号（根与插件保持 `0.14.2`）。
- 原始需求：插件与根 CLI 同源携带 217-M 共享脱敏母版（353 条向量）并重建根生成件；根 POSIX 同步执行器在根先退出时仍须对首次捕获的 detached 子孙执行 SIGKILL 升级且 finish 不得取消升级；报告监视 `logged` 去重只能在 watch 真正恢复（成功建立 watcher）或 poll 真正恢复时按来源重置，连续 watch 重建失败期间干净扫描仍只记一条日志；根 CLI 顶层 catch、`context.warn`、`emitWarnings` 不得绕过共享脱敏。
- 验收场景与真实宿主契约：
  1. `paseo-plugin/shared/private-text-redaction.ts` 与 `tests/fixtures/path-redaction-vectors.json` 经 `sync-gates --apply --repos agent-evolver` 同步到 217-M（353 条），向量计数测试 `tests/d144-redaction.test.ts`/`tests/fix137c-r3-path-vectors.test.ts` 更新为 353；根 `scripts/sync-shared-redaction.mjs` 重新生成 `src/generated/private-text-redaction.ts`（同源正文）并 `npm run build` 重建 `dist/`。`cleanBridgeDetail` 与根 `redactCliErrorText` 对连字符后缀、ASCII+IDN 域、atext 与引号本地部整封遮蔽且不误伤资产/版本号；217-M atext `/` 使 URL 路径内嵌地址安全过遮为 `https://[邮箱已隐藏]/…` 时，`paseo-plugin/server/core-lifecycle.ts` 对已含占位符的 URL token 在二次 URL 解析失败时原样保留（不再改写 `[来源地址]`），保证 `cleanBridgeDetail` 幂等；`fix207d-ae-email-redaction.test.ts`、`test/push-check.test.ts` 与 `test/v011-phase4-runtime.test.ts` 的旧期望按新母版过遮口径同步。
  2. **AE-Z2-01**：`src/utils/proc.ts` worker 捕获首次 `posixTreeTargets` 作为 `capturedTargets`，SIGTERM 后 1s 升级无条件使用首次快照（仅根仍存活时才 rescan；rescan 空/失败回落快照），`finish()` 在有挂起 escalation 时只暂存结果、待 SIGKILL 发送后 finalize；首次快照通过共享 `Int32Array` 控制块（`posix-tree.ts` `WORKER_TARGETS_*` 布局）同步发布，主线程硬截止兜底 `killTreeFromMain` 复用已捕获 targets，仅未捕获时才重新 BFS。Windows 上以真实生成的 worker 源码在 VM 注入假 timers/child/posix-tree 模拟“根快速退出 + 抗 SIGTERM 孙进程”，所有断言在所有平台执行、不 skip。
  3. **AE-Z2-02**：`paseo-plugin/server/report-notifications.ts` 的 `logged` 分为 `watch`/`scan`/`poll` 三个来源集合；`bind()` 返回布尔值仅在健康 watcher 建立/确认时为 true 并清空 watch 键；干净读扫描只清 scan 键，不再清空 watch 键；poll 成功只清 poll 键且 `rate_limited` 不视为恢复。连续两次 watch 重建失败期间读扫描成功仅 1 条日志，第 3 次真正恢复后再失败才重记。
  4. **AE-Z2-03**：`src/cli.ts` 顶层 catch 改用 `redactCliErrorText`（不再使用旧 `redactText`）；`src/cli/context.ts` `warn` 与 `src/sync/syncer.ts` `emitWarnings` 及 raw warning 注入点统一经 `redactCliErrorText` 脱敏限长。真实 `spawnSync(dist/cli.js, …)` 顶层未知命令覆盖 `alice!@example.com.`、`alice@example.com-please`、`alice@example.中国`、`alice&bob@example.com`、`"alice ops"@example.com` 并保持 `icon@2x.webp` 可读；真实 warn 注入（run-log 持久化失败，错误含带邮箱的私有数据目录路径）确认 Warning 与 Error 均无路径/邮箱明文。长 token 形非法参数值经共享凭据启发式安全过遮为 `[REDACTED]`（`test/v011-phase4-runtime.test.ts` 不再要求 CLI 原样回显该值，仍断言不写入 run log）。
- 验证级别：`auto`
- 自动化验证：
  - `tests/fix218a-ae-email-redaction.test.ts` :: `218-A (217-M master → 229-1 U1): AE cleanBridgeDetail masks hyphen-suffix, ASCII+IDN, atext and quoted-string emails whole`
  - `tests/fix218a-ae-email-redaction.test.ts` :: `218-A (217-M master) under 229-1 U2/P2: asset multipliers mask whole while only allowed P2 coordinates stay readable`
  - `tests/fix218a-ae-watch-log-dedupe.test.ts` :: `AE-Z2-02 (no-notifications): two failed watch rebuilds with clean read scans log once; the third healthy rebuild re-arms logging`
  - `tests/fix218a-ae-watch-log-dedupe.test.ts` :: `AE-Z2-02 (no-reports): two failed watch rebuilds with clean read scans log once; the third healthy rebuild re-arms logging`
  - `tests/fix218a-ae-watch-log-dedupe.test.ts` :: `AE-Z2-02: a successful poll recovery clears only poll-source keys, never a persisting watch error`
  - `../test/fix218a-ae-proc-tree-escalation.test.ts` :: `229-2 worker source no longer embeds any kill/BFS/escalation implementation`
  - `../test/fix218a-ae-proc-tree-escalation.test.ts` :: `AE-Z2-01 worker → 229-2: timeout calls terminateAsync(pid,{reason:'timeout',onAppend}); root close alone never finalizes`
  - `../test/fix218a-ae-proc-tree-escalation.test.ts` :: `229-2 worker source no longer embeds any kill/BFS/escalation implementation`
  - `../test/fix218a-ae-proc-tree-escalation.test.ts` :: `AE-Z2-01 worker → 229-2: Unconfirmed outcome is surfaced explicitly on the original timeout error`
  - `../test/fix218a-root-cli-redaction.test.ts` :: `218-A (217-M master → 229-1 U1/U2): root redactCliErrorText masks hyphen-suffix, ASCII+IDN, atext and quoted-string emails`
  - `../test/fix218a-root-cli-redaction.test.ts` :: `218-A (AE-Z2-03) under 229-1 U1/U2: real dist/cli.js top-level unknown command masks every email shape and asset multipliers whole`
  - `../test/fix218a-root-cli-redaction.test.ts` :: `218-A (AE-Z2-03): real dist/cli.js warn-injection path masks private path and email inside run-log failure warnings`

### REQ-16：派单 220-A 阶段一 进程树 SIGKILL 升级并集、根 CLI init 告警漏斗与同类出口审计
- 状态：`retired`
- 退役原因：历史派单 220-A 阶段一的交付已完成并随 v0.14.3（REQ-26）发布；原“仅改工作树/0.14.2”为历史陈述。现行发布与脱敏基线见 REQ-26，相关回归测试继续保留运行。
- 来源：用户原始指令（2026-12-24 派单 220-A 阶段一，依据 `artifacts/self-check-204/final-zero-219-z2.md` AE-Z2-01-R1、AE-CLI-01）。**未发版**：仅改 dev 工作树（不提交/不推送/不跑全套门禁），不改版本号（根与插件保持 `0.14.2`）。
- 原始需求：根 POSIX 同步执行器、插件侧树杀与主线程兜底的 SIGKILL 目标必须是“首次捕获快照 ∪ 根存活时的重扫结果”，PID 与 PGID 分别去重合并，任何情况下不得少于首次捕获；根已退出时使用首次捕获。根 CLI `init` 的调度器告警及所有可能携带外部错误原文的直写 stderr 告警统一经 `context.warn`/共享脱敏漏斗，保留可诊断原因且零私有路径/邮箱原文。
- 验收场景与真实宿主契约：
  1. `src/utils/posix-tree.ts` 新增 `mergePosixTreeTargets`；`resolvePosixEscalationTargets(rootAlive,rescan,captured)`：rootAlive 且 rescan 时返回 captured ∪ rescan（捕获顺序在前，新重扫仅追加新目标，PID/PGID 分别去重）；根已退出/重扫为空时 captured 优先；无 captured 时使用 rescan；两入参皆空返回 null。`resolvePosixFallbackTargets(captured,live)` 同源合并；`src/utils/proc.ts` worker 升级、无 resolver 的内联兼容分支、主线程 `killTreeFromMain`（仅根存活才重扫并与捕获并集）全部对齐；旧单测“根存活只用重扫 T2”修正为断言并集并保留新后代。
  2. 对抗用例：根存活、中间父进程被 SIGTERM 杀死、detached 孙进程 G 重挂 init 使重扫丢失 G（重扫含根组/新后代，或仅根）：真实生成 worker 源码 VM 断言 SIGKILL targets 同时含 G 的 PGID/PID 与重扫新增目标；根快速退出仍用首次捕获；无 resolver 内联兼容分支同样并集。插件 `cli-process.ts` `killTree` 与 `core-lifecycle.ts` `stopTree` 同走 `resolvePosixEscalationTargets(rootAlive,rescan,targets)`，`tests/fix220a-posix-escalation-union.test.ts` 2 条锁定。
  3. 横扫：`antigravity-accounts` 经 SDK `terminateProcess`、`archived-session-cleanup/server/run-command.ts` 仅进程组 `kill(-pid)`/`terminateProcess` 无“重扫替换首快照”选择点、`ctrl-click-explorer` 无进程清理代码，确认无同类残留。
  4. `src/cli/handlers/setup.ts` `init` 调度器 warnings 改走 `context.warn(res.warnings)`（经 `redactCliErrorText`，逐条 `Warning: ` 前缀与长度上限），不再 `process.stderr.write` 直写；真实 `dist/cli.js init` 沙箱 home 合成 `alice@example.com-please`/`bob.smith@example.org` 私有路径告警回归断言 stderr 零原文且保留 `Warning:`、`scheduler install failed`、`schtasks` 与后续诊断原因。
  5. 根 CLI 直写出口审计：`cli.ts` 顶层 catch、`context.warn`、`syncer.ts` `emitWarnings`、`review.ts`、`pack/project/sync.ts` 部署告警、`launchd-sync-entry.ts` 已走漏斗；`src/evolve/prompts.ts` 未知 signalType 告警（外部证据键）本轮纳入 `redactCliErrorText` 限长；`account-marks.ts` 仅计数摘要、`pack/project/sync.ts` 未托管文件路径与 `rule-credentials.ts` 明文凭据存储位置提示属显式功能/安全提示，不携外部错误原文，保持原样。
- 验证级别：`auto`
- 自动化验证：
  - `../test/fix218a-ae-proc-tree-escalation.test.ts` :: `229-2 worker source no longer embeds any kill/BFS/escalation implementation`
  - `../test/fix218a-ae-proc-tree-escalation.test.ts` :: `229-2 worker source no longer embeds any kill/BFS/escalation implementation`
  - `../test/fix218a-ae-proc-tree-escalation.test.ts` :: `AE-Z2-01 worker → 229-2: timeout calls terminateAsync(pid,{reason:'timeout',onAppend}); root close alone never finalizes`
  - `../test/fix218a-ae-proc-tree-escalation.test.ts` :: `229-2 worker source no longer embeds any kill/BFS/escalation implementation`
  - `tests/fix220a-posix-escalation-union.test.ts` :: `AE-Z2-01-R1 union behaviour: escalation keeps first-captured G, appends grace-born B, never replaces with rescan`
  - `tests/fix220a-posix-escalation-union.test.ts` :: `AE-Z2-01-R1 plugin wiring: both adapters use only terminateAsync from the single shared implementation`
  - `../test/fix220a-ae-cli-init-warning.test.ts` :: `220-A (AE-CLI-01): real dist/cli.js init masks synthetic private paths and emails in scheduler warnings while keeping the diagnostic reason`
  - `../test/fix220a-ae-cli-init-warning.test.ts` :: `220-A (AE-CLI-01) sweep: the root CLI unknown-signalType stderr warning funnels external evidence keys through redaction`

### REQ-17：派单 220-A 阶段二 220-M 共享脱敏母版同步、444 向量与真实出口回归
- 状态：`retired`
- 退役原因：220-M/444 向量的历史同步记录已被后续母版取代；现行权威母版 `8d87cd82…`、560 条向量与 v0.14.3 发布事实见 REQ-26。
- 来源：用户原始指令（2026-12-24 派单 220-A 阶段二；母版 `scripts/templates/private-text-redaction.ts` SHA-256 `f165b1e58d48d12d615c1c962edf95b7eced7a9c81a1ac86a1777e596f0538c1`、`path-redaction-vectors.json` SHA-256 `a711ddcb77c17fcc26e9d98e3f03a8eb8e0c25cb9e3adfa9ba451062ae4a0761` 共 444 条）。**未发版**：仅推 `origin dev`，不改 main/tag/版本号（根与插件保持 `0.14.2`）。
- 原始需求：五仓同步 220-M 共享脱敏母版与 444 条向量并重建生成副本；插件 `cleanBridgeDetail` 与根 CLI `redactCliErrorText` 等真实生产出口对引号内含 @、域字面量、中文后缀保留“优化”、`.mov` 真 TLD 遮蔽、`clip@2x.mov` 资源名保留给出精确且幂等输出；旧 217-M 副本先红后同步转绿。
- 验收场景与真实宿主契约：
  1. `paseo-plugin/shared/private-text-redaction.ts` 与 `paseo-plugin/tests/fixtures/path-redaction-vectors.json` 经 `sync-gates --apply` 同步为 220-M（444 条，哈希与母版一致）；根 `npm run build` 经 `scripts/sync-shared-redaction.mjs` 重建 `src/generated/private-text-redaction.ts` 与 `dist/`，dist 同时保留阶段一 `setup.ts` `context.warn` 与 `posix-tree.ts` 并集树杀。`d144`/`fix137c` 当前向量计数断言与标题更新为 444；历史 218-A 的 353 记录不改。
  2. 插件真实出口 `cleanBridgeDetail`：`"alice@example.com"@example.org` → `[邮箱已隐藏]`、`user@[192.168.1.1]` → `[邮箱已隐藏]`、`alice@example.网站优化` → `[邮箱已隐藏]优化`（保留“优化”）、`alice@example.mov` → `[邮箱已隐藏]`、`clip@2x.mov` 原样保留；二次调用幂等、无地址片段残留。
  3. 根 CLI 真实出口 `redactCliErrorText`：上述五例分别精确输出 `<EMAIL>`、`<EMAIL>`、`<EMAIL>优化`、`<EMAIL>`、`clip@2x.mov`，二次调用幂等、无地址片段残留；dist 重建后仍通过 218-A 顶层未知命令与 run-log 告警真实子进程回归。
  4. 先在旧 217-M `shared/private-text-redaction.ts` 副本上运行新增 220-M 用例：插件与根 CLI 各红（引号本地部只遮内层 `"[邮箱已隐藏]"@example.org` / `"<EMAIL>"@example.org` 等）；恢复 220-M 副本并重建 dist 后转绿。证据 `artifacts/self-check-204/fix-220a/stage2/`（不入 Git）。
- 验证级别：`auto`
- 自动化验证：
  - `tests/fix218a-ae-email-redaction.test.ts` :: `220-M regressions under the 560-vector 229-1 master: AE cleanBridgeDetail masks quoted-@, domain-literal, glued Chinese-suffix and .mov exactly while allowed P2 coordinates stay readable`
  - `../test/fix218a-root-cli-redaction.test.ts` :: `220-M regressions under the 560-vector 229-1 master: root CLI redactCliErrorText masks quoted-@, domain-literal, glued Chinese-suffix and .mov exactly while allowed P2 coordinates stay readable`
  - `tests/d144-redaction.test.ts` :: `D144: all 560 synced shared vectors satisfy mustNotContain/mustContain/idempotence`

### REQ-18：派单 224-A 阶段一 POSIX 核心操作树按首次快照全量确认退出（AE-01）
- 状态：`retired`
- 退役原因：历史派单 224-A 阶段一的交付已完成并随 v0.14.3（REQ-26）发布；原“未发版/0.14.2”不再适用。进程树相关回归继续保留，现行发布基线见 REQ-26。
- 来源：用户原始指令（2026-12-24 派单 224-A 阶段一，依据 `artifacts/self-check-204/final-zero-224-z2.md` AE-01）。**未发版**：仅改 dev 工作树（不提交/不推送/不跑全套门禁），不改版本号（根与插件保持 `0.14.2`）。
- 原始需求：`paseo-plugin/server/core-lifecycle.ts` `stopTree` 在 POSIX 上不得以“根进程组已退出”作为跳过 SIGKILL 升级的条件。SIGTERM 后在宽限期内等待首次快照中的全部 PID/PGID 退出；仍有存活则对“首次快照 ∪ 根存活时的重扫”发 SIGKILL，再确认全部退出，否则抛 `LifecycleStopError`；全部及时退出时不额外等待。横扫本仓其他终止进程入口确认无同类门控。
- 验收场景与真实宿主契约：
  1. 根因：旧实现 `waitForGroupExit` 只探测 `signalGroup(pid, 0)`；根收到 SIGTERM 立即退出使其进程组清空后 `if (!await waitForGroupExit(1500))` 为假，整个 SIGKILL 升级块被跳过，而首次快照中另立进程组的 detached 孙进程仍忽略 SIGTERM 存活，`stopTree` 正常 resolve。
  2. 修法：新增 `posixTreeAlive(pid, targets)` 逐一探测根 PID/PGID 与首次快照全部 PGID/PID（ps 不可用时回落根 PID/PGID）；`waitForTargetsExit` 在 1500ms 宽限内等待首次快照全部退出，全部及时退出立即返回且不发 SIGKILL、不额外等待；超时仍有存活时 `rootAlive = pidAlive(pid)`，仅根存活才重扫，`resolvePosixEscalationTargets(rootAlive, rescan, targets)` 计算并集并发 SIGKILL；随后以该升级集合（包含首次快照与重扫新增目标）在 1000ms 内确认全部退出，否则抛 `LifecycleStopError("无法确认核心操作进程树 <pid> 已终止")`。
  3. 行为级先红后绿：`tests/fix224a-ae-stop-tree-snapshot-exit.test.ts` 用 esbuild 内存打包真实 `server/core-lifecycle.ts`（仅追加导出 `stopTree`），在注入的虚拟 POSIX 进程表/虚拟时钟边界上真正执行生产函数：根快退 + detached 孙忽略 SIGTERM（旧代码约 1ms 内 resolve、零 SIGKILL、孙仍存活 → 红；新代码 1500ms 宽限后向 -4102/4102 发 SIGKILL 并待其退出才 resolve → 绿）；根空组即返回但孙 200ms 后退出（旧代码提前 resolve → 红；新代码轮询至 t=+200ms 立即返回、零 SIGKILL）；存活目标抗 SIGKILL 时必须在宽限 + 确认窗共约 2500ms 后 reject（旧代码 resolve → 红）；全部即时退出零等待零升级；根存活期间新生子进程 B 与重扫丢失的首次快照 G 都进入 SIGKILL 并集。旧代码在最初 5 条上 3 红 2 绿；修复后补的第 6 条 ps 不可用回落边界回归（旧代码亦可过，用于守护新 liveness 回落）一并转绿，最终 6/6 绿。
  4. 横扫：插件 `server/cli-process.ts` `killTree` 根存活轮询仅作重扫条件，之后无条件向并集发 SIGKILL；根 `src/utils/proc.ts` worker `killTree` 挂起升级定时器并在 `finish()` 持有结果，主线程 `killTreeFromMain` 仅作无响应兜底且直接对捕获 ∪ 重扫发 SIGKILL，`src/utils/posix-tree.ts` 纯目标选择；`server/status.ts` `execFile("git", …)` 与根同步 `execFileSync` 系统查询不保留可升级子进程树；其余 `spawn`（根 `src/sync/hooks.ts` 一次性后台同步、根 `launchd-sync-entry.ts` 子进程同步）无 `stopTree` 式“根组退出即跳过升级”门控，不属本缺陷入口，保持原样。
- 验证级别：`auto`
- 自动化验证：
  - `tests/fix224a-ae-stop-tree-snapshot-exit.test.ts` :: `AE-01 (原 #1): root exits on SIGTERM while a detached grandchild ignores it — SIGKILL still reaches first snapshot and only resolves once it is gone`
  - `tests/fix224a-ae-stop-tree-snapshot-exit.test.ts` :: `AE-01 (原 #2): waits for a slow-but-tracked grandchild instead of returning when the root group empties`
  - `tests/fix224a-ae-stop-tree-snapshot-exit.test.ts` :: `AE-01 (原 #4): every tracked target already gone returns promptly without extra waiting or SIGKILL`
  - `tests/fix224a-ae-stop-tree-snapshot-exit.test.ts` :: `AE-01 (原 #3): a target that survives SIGKILL makes outcome explicitly unconfirmed after confirmation`
  - `tests/fix224a-ae-stop-tree-snapshot-exit.test.ts` :: `AE-01 (原 #6): ps unavailable degrades to root group only and is ALWAYS Unconfirmed (r3: old normal resolve changed)`
  - `tests/fix224a-ae-stop-tree-snapshot-exit.test.ts` :: `AE-01 (原 #5): live root + grace-born B + rescan losing first-captured G — final SIGKILL covers first snapshot ∪ rescan`
  - `tests/fix220a-posix-escalation-union.test.ts` :: `AE-Z2-01-R1 plugin wiring: both adapters use only terminateAsync from the single shared implementation`

### REQ-19：派单 224-A 阶段二 224-M 共享脱敏母版精准同步（475 向量）与根生成副本重建
- 状态：`retired`
- 退役原因：224-M/475 向量为历史同步记录，已被后续权威母版取代；现行母版/向量/发版基线见 REQ-26。
- 来源：用户原始指令（2026-12-24 派单 224-A 阶段二，承接阶段一验收与主控对 224-M 母版安全契约的最终裁决）。**未发版**：仅提交并推送 `origin dev`，不改 main/tag/版本号（根与插件保持 `0.14.2`），不安装/重载插件。
- 原始需求：只操作 agent-evolver 与 antigravity-accounts，经 `node scripts/sync-gates.mjs --apply --repos agent-evolver,antigravity-accounts` 精准同步 2026-12-24 回写的 224-M 共享母版（475 条向量）到两仓，不得全局 apply、不得改顶层 `scripts/` 或母版本体；本仓同步插件副本与向量夹具，并通过 `npm run build` 的 `scripts/sync-shared-redaction.mjs` 重建根生成副本与构建产物。同步后两仓既有真实诊断/通知/CLI 脱敏出口与新增向量继续精确且幂等，测试计数/标题随 475 条向量更新；两仓各自跑全套门禁全绿后普通提交并推送 `origin dev`。
- 验收场景与真实宿主契约：
  1. `sync-gates.mjs --apply --repos agent-evolver,antigravity-accounts` exit 0，只写入两仓；`paseo-plugin/shared/private-text-redaction.ts` 与顶层 224-M 模板一致（模板 SHA-256 `615c3dcf769f8fb7aaf9472b0c93d21c8b6cdd598b8735f9b8ea9eeb2627d774`），`paseo-plugin/tests/fixtures/path-redaction-vectors.json` 更新为 475 条（217-M/220-M/224-M 组共存）。母版自身未改；224-M 强化邮箱默认遮蔽方向并对回调输出继续执行长密钥/截断安全管道。
  2. 根 `npm run build` 执行 `scripts/sync-shared-redaction.mjs`（OK，template_sha256 `615c3dcf…` → `src/generated/private-text-redaction.ts` + generated header）并 `tsc -p tsconfig.json` exit 0；根 `src/generated/private-text-redaction.ts` 与插件母版同源更新，根构建产物/dist 重建后真实 `dist/cli.js` 子进程回归继续通过。
  3. 既有测试按新向量集维护（仅计数/标题，不削弱断言）：`paseo-plugin/tests/d144-redaction.test.ts` 标题与计数 444→475（全量 mustNotContain/mustContain/幂等逐条断言保留）；`fix137c-r3-path-vectors.test.ts` 夹具计数断言 444→475（仍校验前 20 条截断边界）；`fix218a-ae-email-redaction.test.ts` 与根 `test/fix218a-root-cli-redaction.test.ts` 的 220-M 回归在 475 向量 224-M 母版下标题更新为 `220-M regressions under the 475-vector 224-M master`，原精确输出/幂等/零泄漏断言全部保持并通过。插件定向 `d144`/`fix137c-r3`/`fix218a-ae-email`/`fix215a-ae-email`/`fix207d-ae-email`/阶段一 AE-01 两文件共 35/35 pass；根定向 `fix218a-root-cli`/`d144-shared`/`fix215a-root-cli`/`fix220a-ae-cli-init-warning`/`fix218a-ae-proc-tree-escalation` 共 21/21 pass。
  4. `node scripts/sync-gates.mjs --check --repos agent-evolver,antigravity-accounts` 0 violations；两仓全套门禁（typecheck/build:check/check-host-compile managed-install 若有/全量 npm test/check-requirements/check-docs/check-log-sanitize）经 `artifacts/self-check-133/suite-lock.mjs` 排队全绿后提交推送，证据在 `artifacts/self-check-204/fix-224a/stage2/`（不入 Git）。
- 验证级别：`auto`
- 自动化验证：
  - `tests/d144-redaction.test.ts` :: `D144: all 560 synced shared vectors satisfy mustNotContain/mustContain/idempotence`
  - `tests/fix137c-r3-path-vectors.test.ts` :: `R3: 20 unified vectors — plain redaction satisfies mustNotContain/mustContain/idempotence`
  - `tests/fix218a-ae-email-redaction.test.ts` :: `220-M regressions under the 560-vector 229-1 master: AE cleanBridgeDetail masks quoted-@, domain-literal, glued Chinese-suffix and .mov exactly while allowed P2 coordinates stay readable`
  - `../test/fix218a-root-cli-redaction.test.ts` :: `220-M regressions under the 560-vector 229-1 master: root CLI redactCliErrorText masks quoted-@, domain-literal, glued Chinese-suffix and .mov exactly while allowed P2 coordinates stay readable`

### REQ-20：派单 228-A 阶段一 私有网络标识后置脱敏、报告轮询去重恢复与移动紧凑宿主验收
- 状态：`retired`
- 退役原因：历史派单 228-A 阶段一的交付已完成并随 v0.14.3（REQ-26）发布；文中当时未发版、0.14.2 与临时替代实现均为历史背景。现行脱敏与发布基线见 REQ-11/REQ-26，本轮插件后台会话/通知恢复由 REQ-27 续接。
- 来源：用户原始指令（2026-12-24 派单 228-A 阶段一，依据 `artifacts/self-check-204/final-zero-227-z2.md` AE-R1/R2/R3/R4）。**阶段一当时未发版、未提交、未推送**：仅改 `agent-evolver` 工作树（已随阶段二合并普通提交并推送 `origin dev`、仍保持 0.14.2，见 REQ-21），阶段一不改 `scripts/`/共享脱敏母版副本/向量夹具/local-daemon 连接器副本、不改版本号/main/tag、不安装或重载插件；PEM 整块脱敏核心由并行 228-M 在顶层母版根治，已由阶段二精准同步 228-M 后生效并在真实出口补齐端到端回归（见 REQ-21）。
- 原始需求：根 CLI 顶层 catch、`context.warn`、同步/进化告警与插件统一错误详情 `cleanDetail` 在共享漏斗（路径/凭据/整封邮箱）之后必须继续遮蔽私有内网域名与私网/链路本地/ULA 地址，绝不能先改内网域名导致邮箱本地部泄露；公开回滚原因进入 pack manifest/项目公开文件前同样必须先整封遮邮箱再遮内网标识；报告监听 `poll` 失败后在无新报告/游标已追平的干净扫描恢复时重新武装同错日志，watch 与 `rate_limited` 口径不变；真实浏览器门禁忠实覆盖 Paseo 0.22.4 紧凑底抽屉/安全区/软键盘内边距与窄屏可用性。
- 验收场景与真实宿主契约：
  1. **AE-R1 根 CLI 与插件错误漏斗（历史记录：其中两份 `private-network.ts` 后置 pass 已被 229-1/REQ-23 删除，现行声明式实现见 REQ-23，不得恢复旧实现）**：新增 `src/utils/private-network.ts` 与同内容的插件 `shared/private-network.ts` 纯后置 pass（`*.internal/.local/.corp/.lan` 多标签整域、RFC1918 + 169.254/16 + 127/8 IPv4、fe80::/10 + fc00::/7 + ::1 IPv6，保留 `v1.2.3.4` 版本样数字）。`redactCliErrorText` 先调用共享 `redactPrivateText`（整封邮箱→`<EMAIL>`，含 `alice@corp.internal`、`alice@sub.corp.internal`、`alice@[192.168.1.20]`、`alice@[10.0.0.7]`），再追加网络遮蔽（域名/IPv6→`<INTERNAL_HOST>`，IPv4→`<IP>`），长度上限最后应用，跨越 800/200 帽的标识不会泄露前缀。`src/cli.ts`、`src/cli/context.ts`、`src/sync/syncer.ts`、`src/evolve/prompts.ts` 均经该漏斗；插件 `cleanDetail`/`cleanBridgeDetail` 同一顺序（邮箱占位 `[邮箱已隐藏]`），800 字严格上限与 `…` 标记保持。PEM 整块在本阶段不修改母版副本，已由阶段二精准同步 228-M 母版并在真实 `dist/cli.js` 顶层 catch、`context.warn` 与插件 `cleanDetail` 补齐回归（见 REQ-21）。
  2. **AE-R2 公开回滚原因**：`sanitizePublicRollbackReason` 保持 PEM 整块 `<redacted>` 预遮蔽；共享路径扫描跨空格贪婪，故对非邮箱网络标识先做边界守卫（同占位符终止扫描），对邮箱相邻域/域字面量显式跳过交给共享漏斗整封遮为 `<email>`，最后再对剩余标识做网络遮蔽（`<host>`/`<ip>`）。`alice@corp.internal`、`alice@sub.corp.internal`、`bob.smith@mail.corp`、`alice@[192.168.1.20]`、`alice@[10.0.0.7]`、`alice@example.com` 全部整封遮且幂等；无邮箱场景仍输出 `<host>`/`<ip>`，旧混合向量中的 `<email>/<path>/<ip>/<host>` 断言保持。横扫根/插件生产源码仅 publish 存在“先遮内网域名/IP 再遮邮箱”顺序，`push-check.ts` 仅 PEM 预遮+共享凭据/邮箱无内网预替换、`lint-shared.ts` 为检测而非输出、`collect/redactor.ts` 为旧采集器且邮箱先于 IPv6/域名/IPv4，均无同类泄露。
  3. **AE-R3 报告监听 poll 去重**：`server/report-notifications.ts` 在无新报告或 `lastNotifiedReportId` 已不落后的干净扫描分支 `clearRetry()` 后仅追加 `logged.poll.clear()`；`logged.watch` 保持仅由健康 `bind()` 清空，`rate_limited` 分支不达该清除。真实 `startReportWatching` + 注入计时器/IO 复现“poll 失败记 1 → 另一实例追平游标后干净扫描恢复 → 新报告且同错复现应记第 2 条 → 持续同错重试仍去重”；旧代码稳定 1 条（红），修复后 2 条（绿）；`rate_limited` 期间同错保持去重、游标不前进，随后干净扫描再武装。
  4. **AE-R4 真浏览器移动验收**：`tests/ui-browser/browser-host.jsx` 按本机 Paseo 0.22.4 `app-dist` 模块 1508/1501 实测语义补齐 `compact` 自适应 Modal：`surface:"sheet"` 底抽屉（`snapPoints ["65%","90%"]` index 0、`enableDynamicSizing:false`、web `keyboardBehavior:"extend"`、圆角顶+把手、宿主头部、宿主拥有的 ScrollView 与内容安全区/键盘内边距容器），桌面 `dialog` 1200×900 的 85% 契约与全部原断言原样保留；`window.fixture.setSafeArea/setKeyboardInset` 驱动 CSS 变量模拟 0 默认的宿主 insets。`verify-ui.mjs` 在 390×844 与 320×667 真 Chromium 实测：4 个顶 Tab 文本不截断/不溢出且真实点击切换；规则长全文、展开技术细节的进化报告、注入长手册的工具经验库均在 65% 限高底抽屉内先溢出再滚动（规则/报告至模态底部尾行可见，手册末行可见且可继续滚至模态底部）；删除脚本确认弹窗按钮与标签无裁切；模拟键盘 300/260px 下“添加项目”名称输入聚焦可见可写、路径输入后添加按钮可用（390 宽真实点击到达 fixture RPC），安全区底部内边距在键盘可见时让位为 0。
  5. **先红后绿与边界**：旧代码/旧替身上新增用例均先失败留痕（根 4 败、插件 3 败、AG-1 另仓、`verify:ui` 旧替身缺移动宿主 API 2 败），修复后对应测试与既有相关回归全绿；证据目录 `artifacts/self-check-204/fix-228a/`（不入 Git）。阶段二已补齐 228-M PEM 整块端到端回归并清除 PEM 暂留项（见 REQ-21）；真机专属未验证项：真实 iOS/Android 物理软键盘、真机安全区像素、动态大字号属 hybrid/device-only。
- 验证级别：`auto`
- 自动化验证：
  - `../test/fix228a-ae-redaction.test.ts` :: `229-1 (原228-A AE-R1): root redactCliErrorText masks internal domains and private/link-local/ULA addresses via the declared shared policy`
  - `../test/fix228a-ae-redaction.test.ts` :: `229-1 (原228-A AE-R1): e-mail addresses on internal domains and IP literals are masked whole, never half-masked as local@<host>`
  - `../test/fix228a-ae-redaction.test.ts` :: `229-1 (原228-A AE-R1): declared network masking precedes the shared length cap so a straddling identifier never leaks a prefix`
  - `../test/fix228a-ae-redaction.test.ts` :: `229-1 (原228-A AE-R2): sanitizePublicRollbackReason masks e-mails on internal domains/IP literals whole in one shared call`
  - `../test/fix228a-ae-redaction.test.ts` :: `229-1 (原228-A AE-R2): private hosts and IPv4/IPv6 identifiers away from e-mails are still masked whole`
  - `tests/fix228a-ae-redaction.test.ts` :: `229-1 (原228-A AE-R1 plugin): cleanBridgeDetail masks internal domains and private addresses via declared shared policy after whole e-mails`
  - `tests/fix228a-ae-redaction.test.ts` :: `229-1 (原228-A AE-R1 plugin): internal-domain and IP-literal e-mails stay whole e-mail placeholders`
  - `tests/fix228a-ae-redaction.test.ts` :: `229-1 (原228-A AE-R1 plugin): declared network masking stays ahead of the shared 800-char detail cap`
  - `tests/fix228a-ae-watch-poll-reset.test.ts` :: `228-A AE-R3: poll failure -> clean scan (cursor caught up elsewhere) -> new report with the same error logs again`
  - `tests/fix228a-ae-watch-poll-reset.test.ts` :: `228-A AE-R3: a clean no-report scan also clears poll-source dedupe without touching rate_limited retention`
  - `tests/ui-browser/verify-ui.mjs` :: `228-A AE-R4 mobile: top tabs fit without truncation or horizontal overflow at 390x844 and 320x667, and switch with real clicks`
  - `tests/ui-browser/verify-ui.mjs` :: `228-A AE-R4 mobile: bottom sheet caps at 65% and long rule text, report and tool manual scroll to bottom; dialog buttons stay unclipped`
  - `tests/ui-browser/verify-ui.mjs` :: `228-A AE-R4 mobile: simulated soft-keyboard inset shrinks the bottom sheet and keeps the focused Confirm input visible and operable`

### REQ-21：派单 228-A 阶段二 228-M 母版精准同步（487 向量）、IPv6 域字面量邮箱边界与 PEM 整块端到端回归（历史记录；母版/向量与边界代码已由 229-1/REQ-23 取代）
- 状态：`retired`
- 退役原因：标题已注明历史记录；228-M/487 向量已由后续 229-1 与现行权威母版 `8d87cd82…`/560 向量（REQ-26）取代，不再作为现行验收约束。
- 来源：用户原始指令（2026-12-24 派单 228-A 阶段二，承接主控阶段一审 diff 验收与边界补丁；228-M 已落盘并通过 8/8 套母版自测）。**未发版**：仅提交并推送 `origin dev`，不改版本号（根与插件保持 `0.14.2`）、不改 main/tag、不安装或重载插件、不改顶层 `scripts/` 或其他 8 仓。
- 原始需求：补齐 `isEmailAdjacent` 对 RFC 风格带标签 IPv6 域字面量（`alice@[IPv6:fe80::1]`、`alice@[IPv6:fc00::1]` 等）的识别，杜绝 `publish.ts` 共享漏斗前的网络边界守卫改写邮箱域字面量导致整封遮蔽失效；仅精准同步 `agent-evolver`、`antigravity-accounts` 两仓的 228-M 共享母版（PEM 私钥整块脱敏 + 487 向量 + `local-daemon-connection` SDK 诊断日志默认 `pathMode:"all"`），重建各自生成件，并按 487 条更新硬编码计数与标题；补齐真实出口的合成 PEM 闭合（含 `<32` 字末行）/未闭合截断块端到端回归；两仓全量门禁与测试全绿后提交推送 `origin dev`。
- 验收场景与真实宿主契约：
  1. **IPv6 域字面量邮箱边界（主控审 diff 顺手检出）**：根 `src/utils/private-network.ts` 与插件 `shared/private-network.ts` 的 `isEmailAdjacent` 正则由 `/@\[?(?:[A-Za-z0-9_-]+\.)*$/` 改为 `/@(?:\[(?:IPv6:)?|(?:[A-Za-z0-9_-]+\.)*)$/i`（导出谓词供行为测试）。先红后绿：旧正则对 `alice@[IPv6:fe80::1]` 中 `fe80::1` 起点返回 false（`test/fix228a-ae-redaction.test.ts` 新用例 2026-12-24 在旧 dist 上 1 fail，日志 `red2-ae-boundary-ipv6-literal.log`）；新正则对 `fe80::1`、`fc00::1`（大小写 `IPv6:`/`ipv6:`）均返回 true，裸 `fe80::1` 仍 false，内网域/IPv4 相邻形态保持 true，修复后 6/6 绿（`green2-ae-boundary-ipv6-literal-{root,plugin}.log`）。`sanitizePublicRollbackReason` 回归新增 `owner alice@[IPv6:fe80::1]`、`owner alice@[IPv6:fc00::1]` 均整封输出 `<email>` 且不含 `fe80::1`/`fc00::1`；插件 `cleanBridgeDetail` 同步新增 `dave@[IPv6:fe80::1]`、`erin@[IPv6:fc00::1]` 整封 `[邮箱已隐藏]`。精确说明：旧版共享 IPv6 候选 lookbehind 未在 `IPv6:` 标签后命中，故两例在旧版 `publish`/`cleanBridgeDetail` 输出层原本已为 `<email>`；本次红基线落在旧边界谓词 false，修复后谓词与输出层均绿，未虚称输出层曾泄漏。
  2. **精准同步与重建**：仅在两仓执行 `node scripts/sync-gates.mjs --apply --repos agent-evolver,antigravity-accounts`（exit 0，`2 repo(s)`，无全局 `--apply`）。同步后两仓 `private-text-redaction.ts` 均与顶层模板同 SHA-256 `13a1fb2628dffe8560e439c0331f41fac309b2d61801c3f612d5d7a80b76587e`（103810B），两仓 `tests/fixtures/path-redaction-vectors.json` 均与模板同 SHA-256 `a494b1f3b19b2a2e1f578bc606237b9482c13d98a497c1cb6b6255358661255a`（133830B，487 条，新增 `d228m-*` 12 条）；AG `server/local-daemon-connection.ts` 与模板同 SHA-256 `c779a7e20c00c7bd9b59f1c09259a84ff4f0a5e669f47e98c0c6619fff747cf8`（48854B）。AE 插件 `paseo-plugin/shared/private-text-redaction.ts` 与夹具更新；根 `npm run build` 经 `scripts/sync-shared-redaction.mjs` 重建 `src/generated/private-text-redaction.ts`（`a50b0400a744bb9b88f9ec24bcbc6eaec83eda49d6f09366783c9946186ec93d`）与 `dist/`，`node scripts/sync-shared-redaction.mjs --check` PASS `template_sha256=13a1fb26…`。AG `npm run generate:runtime` 重建 `runtime/private-text-redaction.mjs` 与 `server/runtime-assets.generated.ts`，`node scripts/embed-runtime.mjs --check` exit 0。顶层 `scripts/` 未写；`antigravity-accounts` 外其他仓未触碰。
  3. **228-M 端到端回归（AE）**：新增 `test/fix228a-ae-pem-e2e.test.ts` 2 条：真实 `spawnSync(dist/cli.js, …)` 顶层 catch 对合成 RSA PEM 闭合块（含 12 字 `<32` 末行 `LU07IE5PVCA=`，前有正文后接 `trailing diagnostic kept`）输出 `Error: Unknown command: failed to load key: [REDACTED]\ntrailing diagnostic kept`，整块仅 1 个 `[REDACTED]`、零 BEGIN/END/PRIVATE KEY/体行/末行片段；对未闭合截断 PEM（后接 `[exit status 1] trailing diagnostic kept`）输出 `upload interrupted: [REDACTED]` 并保留非 PEM 诊断行，同样零片段泄漏。真实 `createCliContext(...).warn([...])` 生产闭包两条告警（闭合+未闭合）均整块 `[REDACTED]`、各 1 占位、零片段泄漏且保留诊断。新增插件 `tests/fix228a-ae-pem-e2e.test.ts` 2 条：真实 `cleanBridgeDetail` 对闭合块精确输出 `failed to load key: [REDACTED]\ntrailing diagnostic kept`（幂等），对未闭合块精确输出 `upload interrupted: [REDACTED]\n[exit status 1] trailing diagnostic kept`（幂等），均零头尾/末行泄漏。全部夹具为合成 base64 文本，不含真实密钥。
  4. **固定计数 475→487 的逐条维护（只改计数/标题/注释，不削弱任何向量或行为断言）**：AE ① `tests/d144-redaction.test.ts` 标题 `475→487`、`vectors.length` 断言 `475→487` 且消息改为 228-M 冻结向量集、顶部注释补 `487 at 228-M`（全量 mustNotContain/mustContain/幂等逐条断言保留）；② `tests/fix137c-r3-path-vectors.test.ts` 仅夹具长度断言 `475→487` 与消息（用例标题不含计数，前 20 条截断边界断言保留）；③ `tests/fix218a-ae-email-redaction.test.ts` 顶部注释补 `487 at 228-M`，220-M 回归标题 `475-vector 224-M master→487-vector 228-M master`（精确输出/幂等断言保留）；④ 根 `test/fix218a-root-cli-redaction.test.ts` 同名标题同步为 `487-vector 228-M master`（真实子进程与精确输出断言保留）；⑤ `REQUIREMENTS.md` 中上述测试的全部 active 绑定字符串同步为 487/228-M，REQ-19 历史 475 记录保留为历史。新增的 12 条 `d228m-*` 向量由 `d144` 全量逐条经 `redactPrivateText` 校验通过。
  5. **文档与边界**：同步本文件（新增 REQ-21、REQ-20 暂留说明清除、绑定更新）、`paseo-plugin/OVERVIEW.md`（现时态 228-M/487 与 PEM 整块已生效）、根 `CHANGELOG.md` Unreleased（新增阶段二条目，并清除阶段一 PEM 暂留说明）。真机专属未验证项见 REQ-20 验收 8（hybrid/device-only）；AG SDK 日志端到端见其本仓 REQUIREMENTS REQ-25；证据 `artifacts/self-check-204/fix-228a/`（不入 Git）。
  6. **受影响测试夹具同步**：阶段一新增插件运行时模块 `shared/private-network.ts` 被 `server/core-lifecycle.ts` 静态导入；全量实跑时 `tests/evolver-bridge.test.ts` 的 `standaloneLifecycle` 临时插件副本使用显式文件复制清单（不含 node_modules、用于模拟仅安装插件目录）漏列该新文件，导致 10 条真实桥接/卸载/升级用例报 `ERR_MODULE_NOT_FOUND … shared/private-network.ts`（非产品运行时缺失：`package.json.files` 已包含整个 `shared/`，`build:check`/`managed-install` 真实编译均通过）。修复：该夹具复制清单补入 `shared/private-network.ts`，不改任何产品逻辑或断言；`evolver-bridge.test.ts` 定向 **104/104 pass**（`stage2-directed-ae-plugin-evolver-bridge-r2.log`）。主控为解除阻塞调整节奏后，阶段二最终内容未重跑 AE 插件全量（含前端结构套件与完整真实浏览器套件），留待 229 重写/发版前必跑；定向真实浏览器移动/桌面套件仍 **18/18 pass**。
- 验证级别：`auto`
- 自动化验证：
  - `../test/fix228a-ae-redaction.test.ts` :: `229-1 (原228-A stage2): shared master masks RFC-style tagged IPv6 domain literals, U1-glued suffixes and non-P2 @ coordinates without a repo-local guard`
  - `../test/fix228a-ae-pem-e2e.test.ts` :: `228-A stage2: real dist/cli.js top-level catch masks a whole closed PEM (short <32-char tail) and an unclosed truncated PEM`
  - `../test/fix228a-ae-pem-e2e.test.ts` :: `228-A stage2: real production context.warn closure masks closed (short tail) and unclosed PEM in every warning line`
  - `tests/fix228a-ae-pem-e2e.test.ts` :: `228-A stage2 plugin: cleanBridgeDetail masks a whole synthetic PEM block including the <32-char final line`
  - `tests/fix228a-ae-pem-e2e.test.ts` :: `228-A stage2 plugin: cleanBridgeDetail masks an unclosed/truncated synthetic PEM block fail-closed`
  - `tests/d144-redaction.test.ts` :: `D144: all 560 synced shared vectors satisfy mustNotContain/mustContain/idempotence`
  - `tests/fix218a-ae-email-redaction.test.ts` :: `220-M regressions under the 560-vector 229-1 master: AE cleanBridgeDetail masks quoted-@, domain-literal, glued Chinese-suffix and .mov exactly while allowed P2 coordinates stay readable`
  - `../test/fix218a-root-cli-redaction.test.ts` :: `220-M regressions under the 560-vector 229-1 master: root CLI redactCliErrorText masks quoted-@, domain-literal, glued Chinese-suffix and .mov exactly while allowed P2 coordinates stay readable`
  - `tests/evolver-bridge.test.ts` :: `production CLI lookup ignores plugin-adjacent dist but allows an explicit development source`

### REQ-22：派单 229-2 子进程树终止整体重设计（唯一规范实现、只追加集合、未确认显式上报）
- 状态：`retired`
- 退役原因：历史派单 229-2 的交付经 246-R85 加固并随 v0.14.3（REQ-26）发布；原“未发版/0.14.2”为历史陈述，相关回归继续保留，现行发布基线见 REQ-26。
- 来源：用户原始指令（2026-12-24 派单 229-2；审核 `redesign-229/review-229-2-and-5.md`、`review-229-2-r2.md`、`review-229-2-r3.md`）。**未发版**：仅改 dev 工作树，不提交、不推送、不重载插件，根/插件保持 `0.14.2`；新脱敏母版同步待主控另行通知。
- 原始需求：取消、超时、溢出、父进程死亡或插件卸载必须终止本插件/核心 CLI 启动的整棵进程树；只有一份实现，目标集合只追加不替换，是否升级与是否成功只看集合内已核验目标是否全部消失（zombie 按已消失），根状态不参与裁决；未确认必须显式上报，不得吞成普通超时/取消或假成功。
- 验收场景与真实宿主契约：
  1. 唯一手写源 `paseo-plugin/shared/tree-termination.ts`；根 `src/generated/tree-termination.ts` 由 `scripts/sync-tree-termination.mjs` 生成并由 `--check`/build/typecheck 校验，根与插件不得手写第二份。
  2. 纯引擎 `TreeTermination` 只吃进程表与时间；根 worker 线程、`runCli`、`childOutput` 必须调用异步非阻塞 `terminateAsync`（`ps`/`taskkill` 异步 `spawn`，上次 `ps` 未返回不启动下一次）；`terminateSync` 仅主线程失联兜底。轮询 150ms，宽限 1500ms、确认 1000ms，截止时刻当轮重读新表。
  3. `ps` 列含 `stat`；`Z*` 行不算存活、不领信号、不阻确认。任一非空行无法解析则整表 `null` 按不可观测处理。身份比较 `|start差|<=2000ms`。强杀前用同一快照：身份不符不发个体信号，组仅在快照中存在已核验成员时发 `-pgid`。
  4. 起始种子=根行（若有）+ 所有 `pgid===rootPid` 成员，向下 BFS；根已退但组仍有成员照常捕获，仅根与组均无才 `capture_missing`。`ps` 不可用仅根组 TERM/KILL 并永远 `Unconfirmed(ps_unavailable)`。
  5. Windows 保留现有判定且参数构造/判定各一份，同步/异步驱动共用：任务工具启动失败/超时→未确认（即使根已消失）；工具完成且根消失时退出码非零也算完成；根仍活→未确认。不做 Job Object/原生宿主/PowerShell/SIGSTOP/落盘日志/正常退出新增清理。
  6. 未确认出口：根 worker 结果 `error.terminationUnconfirmed=true` 且消息附原因；根主线程失联兜底抛显式未确认（SAB 中继溢出/残缺为 `relay_incomplete`，绝不按残缺子集报成功）；`runCli` 等终态后拒绝并附“未能确认进程树已终止：原因”；`childOutput` 映射 `LifecycleStopError`。
- 验证级别：`hybrid`
- 自动化验证：
  - `tests/fix229b-tree-termination.test.ts` :: `229-2 规范源唯一：插件 shared/tree-termination.ts 与根 src/generated/tree-termination.ts（去生成头）逐字节一致`
  - `tests/fix229b-tree-termination.test.ts` :: `229-2 runCli：异步驱动 Unconfirmed 显式上报且等终态后才拒绝，不吞成普通超时`
  - `tests/fix229b-tree-termination.test.ts` :: `229-2 core-lifecycle childOutput：Unconfirmed 映射 LifecycleStopError 显式拒绝，不进入成功回执分支`
  - `tests/fix224a-ae-stop-tree-snapshot-exit.test.ts` :: `AE-01 (原 #1): root exits on SIGTERM while a detached grandchild ignores it — SIGKILL still reaches first snapshot and only resolves once it is gone`
  - `tests/fix224a-ae-stop-tree-snapshot-exit.test.ts` :: `AE-01 (原 #3): a target that survives SIGKILL makes outcome explicitly unconfirmed after confirmation`
  - `tests/fix224a-ae-stop-tree-snapshot-exit.test.ts` :: `AE-01 (原 #6): ps unavailable degrades to root group only and is ALWAYS Unconfirmed (r3: old normal resolve changed)`
  - `tests/fix220a-posix-escalation-union.test.ts` :: `AE-Z2-01-R1 union behaviour: escalation keeps first-captured G, appends grace-born B, never replaces with rescan`
  - `tests/fix220a-posix-escalation-union.test.ts` :: `AE-Z2-01-R1 plugin wiring: both adapters use only terminateAsync from the single shared implementation`
  - `tests/fix51d-posix-tree.test.ts` :: `G4-01 empty table captures nothing (r3/capture_missing replaces old root-PID fallback); zombies are not live`
  - `tests/fix4-plugin-cli-tree-kill.test.ts` :: `fix-51d G4-01: timeout kills a DETACHED grandchild (own process group) too`
  - `../test/fix218a-ae-proc-tree-escalation.test.ts` :: `AE-Z2-01 worker → 229-2: timeout calls terminateAsync(pid,{reason:'timeout',onAppend}); root close alone never finalizes`
  - `../test/fix218a-ae-proc-tree-escalation.test.ts` :: `AE-Z2-01 worker → 229-2: Unconfirmed outcome is surfaced explicitly on the original timeout error`
  - `../test/fix51d-proc-ppid.test.ts` :: `G4-01B proc.ts wiring: worker uses shared generated module through terminateAsync (never terminateSync); only main fallback uses terminateSync`
  - `../test/fix229b-tree-termination.test.ts` :: `229-2 SAB relay: append-only targets decode exact start ms; overflow flag makes relay explicitly incomplete`
  - `../test/fix4-evolve-proc-tree.test.ts` :: `EN-E1 timeout kills the WHOLE tree through a Windows cmd.exe batch wrapper (3 levels)`
  - `../test/fix4-evolve-proc-tree.test.ts` :: `EN-E1 timeout kills the WHOLE tree: direct spawn`
  - `../test/fix65d-proc-spawn-grace.test.ts` :: `a worker stalled >3s after spawn must not orphan the runner on abandon`
- 手动/真机验证范围与最近实测：2026-12-25 Windows 本机真实三层 `.bat`/cmd.exe 超时、直接子进程超时/取消、`runCli` detached 孙超时与 abort、`childOutput` 安装/卸载/取消/overflow 与 `dispose` 中止均已定向实测（证据 `redesign-229/impl-229-2/evidence/`，不入 Git）；真实 Linux A–D 四场景由主控在 cage 连跑 12/12，r3 后 8/8 且夹具启动失败零残留；最新仓库接入后的 Linux cage 命令待主控复跑。已知边界：POSIX 两次观察间 fork+setsid+父退+被收养不可恢复血缘；PID 快照到发信号微窗口及 ±2s 容差内复用；非 zombie 不可杀者报 `targets_alive`；Windows `/T` 仅枚举调用时活父子链，脱离者可能残留；正常退出不新增清理；进程硬杀/重启不恢复旧事务。

### REQ-23：派单 229-1 最终脱敏母版（560 向量）与 AE 声明式网络脱敏接入
- 状态：`retired`
- 退役原因：229-1 当时记录的 `70c3f6ab…` 母版与 0.14.2 基线已被后续权威母版 `8d87cd82…`（同为 560 向量）与 v0.14.3（REQ-26）取代；声明式网络契约仍由保留回归与 REQ-26 验证。
- 来源：用户原始指令（2026-12-25 派单 229-2 阶段二放行；实施依据 `artifacts/self-check-204/redesign-229/impl-229-1/IMPLEMENTATION-229-1.md` §5、§7.2 及审核通过的 R85 229-2 接入）。**未发版**：仅普通提交并推送 `origin/dev`，根/插件保持 `0.14.2`，不改 `main`/tag、不安装或重载插件；新母版只经 `sync-gates --apply --repos agent-evolver` 精准写入本仓，顶层 `scripts/` 与其他仓库未触碰。
- 原始需求：把最终 229-1 母版（`70c3f6ab…`、1,689 行/76,101 B）与 560 条共享向量（`dcb110af…`）同步进 AE，并删除 228-A 自建的内网 pre/post 实现，根 CLI 错误出口、根公开回滚原因与插件核心错误出口统一改用共享母版的声明式 `network` 策略；SCP 诊断改用结构化“只显示主机”格式化，旧的独立 collector 本轮保留为明确待办；重建根生成件与 `dist/`，更新受影响测试/计数/文档但不得删减或弱化隐私 `mustNotContain` 断言。
- 验收场景与真实宿主契约：
  1. **精准同步与重建**：仅运行 `node scripts/sync-gates.mjs --apply --repos agent-evolver`（exit 0，`1 repo(s)`）。插件 `shared/private-text-redaction.ts` SHA-256 `70c3f6abe7fc12ebbf4ea32269afcc7ed1c73404fdad4809de2a7cce48f0ba8f`；`tests/fixtures/path-redaction-vectors.json` SHA-256 `dcb110af748cc42c63794c2e4fc6e9cf71c2c0580aa26a21a2a2e4971685524d`、560 条；`npm run build` 重建 `src/generated/private-text-redaction.ts`（含生成头）与 `dist/`，`sync-shared-redaction --check` PASS `70c3f6ab…`；229-2 的 `tree-termination` 生成副本同时重建且 `sync-tree-termination --check` PASS `b1f5ec09…`（246-R85 加固后；加固前为 `7765c057…`）。
  2. **AE 声明式网络策略**：根 `src/utils/safe-error-text.ts`、`paseo-plugin/server/core-lifecycle.ts` 与 `src/pack/publish.ts` 各以**单次**共享母版调用完成终止脱敏；传入 `network:{internalHosts:true,ipv4:"private",ipv6:"private",internalHostPlaceholder:"<INTERNAL_HOST>",ipv4Placeholder:"<IP>",ipv6Placeholder:"<INTERNAL_HOST>"}`（公开回滚沿用 `<host>`/`<ip>`/`<ip>` 与 `<redacted>/<email>/<path>`）；根/插件删除手工网络后处理、本地 PEM 正则与 `slice+…` 手工截断，长度帽由母版 `maxLength`+`truncationMarker:"…"` 内部最后执行（800 字，marker 计入，占位符/P2 边界安全回退）。228-A 新增的 `src/utils/private-network.ts`、`paseo-plugin/shared/private-network.ts` 及全部生产/夹具引用已删除。`cleanBridgeContent` 继续显式 `mode:"home"`（新母版默认仍遮邮箱）。
  3. **SCP 结构化显示（U7）**：`src/pack/push-check.ts` `redactRemoteText` 对含路径的 `user@host:path` 直接返回结构化主机 token（如 `github.com`），不输出用户名、路径、query 或旧 `***@github.com:<path>`，也不把该返回值回流通用脱敏；无用户 `host:path`、URL、普通邮箱与 prose 仍走共享母版。插件 `evolver.push-check` 桥接再脱敏后 `remoteDisplay` 保持纯主机不变，同一详情内的密码/私密路径仍遮罩。
  4. **语义更新不削弱隐私**：共享母版 U1 固定闭集使句点/连字符/破折号/星号/单引号/左反引号及紧贴中文随整段吞并；U2/P2 仅放行唯一合法 npm 包坐标形态，旧资源/倍率/文件名和非 P2 版本期望按批准决定反转为遮蔽。所有旧隐私 `mustNotContain` 保留（32 条与 U2 冲突的仅归档至 `supersededMustNotContain`，详见主控实现报告 §3）；AE 测试仅更新精确输出/标题并将原来“资源可读”的正向期望改为遮蔽且无残片，同时保留或加强原隐私/幂等断言。`d144-redaction` 与 `fix137c-r3-path-vectors` 计数/标题更新为 **560**。
  5. **U6 旧 collector 保留独立实现（明确待办）**：`src/collect/redactor.ts`、`src/utils/secret-patterns.ts` 与 `redactText` 本轮不迁入母版，仍是独立实现；其既有测试（`d146-collector-credential-redaction`、`fix4-collect-redact`、`redactor-detectors`、`secret-patterns` 等）保持通过，不得把本次母版接入表述为 collector 已统一。
  6. **四条已知边界（未扩改，不得作为已覆盖证明）**：`alice%40example.com`（百分号编码本地部）、全角 `＠`、`alice(comment)@example.com`（RFC 5322 CFWS 注释）、`alice@10.0.0`（非点分四段/非标准版本域尾）；新母版与既往版本均不保证遮这四类，后续如需扩展另开派单同步测试/文档。另有中文/标点随闭集吞并、反引号仅右停止、SCP 主机 token 单独显示等已批准取舍。
- 验证级别：`auto`
- 自动化验证：
  - `tests/d144-redaction.test.ts` :: `D144: all 560 synced shared vectors satisfy mustNotContain/mustContain/idempotence`
  - `tests/fix137c-r3-path-vectors.test.ts` :: `R3: 20 unified vectors — plain redaction satisfies mustNotContain/mustContain/idempotence`
  - `tests/fix154-ae-result-sanitize.test.ts` :: `229-1 U7 SCP-shaped push-check host-only output keeps its host through plugin re-redaction`
  - `tests/fix207d-ae-email-redaction.test.ts` :: `AE-01 cleanBridgeDetail masks ordinary, plus-tag, URL-embedded, colon-note and sentence-final e-mails`
  - `tests/fix215a-ae-email-redaction.test.ts` :: `EMAIL-01 (215-A) under 229-1 U1: AE cleanBridgeDetail masks sentence-final/dash/ellipsis/Markdown/CJK-adjacent and long-label emails completely`
  - `tests/fix215a-ae-email-redaction.test.ts` :: `EMAIL-01 (215-A) under 229-1 U2/P2: non-package @ tokens mask whole while only allowed P2 coordinates stay readable`
  - `tests/fix215a-ae-email-redaction.test.ts` :: `EMAIL-01 (215-A): AE marks[].email stays functional business data while diagnostics around it are fully masked`
  - `tests/fix218a-ae-email-redaction.test.ts` :: `218-A (217-M master → 229-1 U1): AE cleanBridgeDetail masks hyphen-suffix, ASCII+IDN, atext and quoted-string emails whole`
  - `tests/fix218a-ae-email-redaction.test.ts` :: `220-M regressions under the 560-vector 229-1 master: AE cleanBridgeDetail masks quoted-@, domain-literal, glued Chinese-suffix and .mov exactly while allowed P2 coordinates stay readable`
  - `tests/fix228a-ae-redaction.test.ts` :: `229-1 (原228-A AE-R1 plugin): cleanBridgeDetail masks internal domains and private addresses via declared shared policy after whole e-mails`
  - `tests/fix228a-ae-redaction.test.ts` :: `229-1 (原228-A AE-R1 plugin): internal-domain and IP-literal e-mails stay whole e-mail placeholders`
  - `tests/fix228a-ae-redaction.test.ts` :: `229-1 (原228-A AE-R1 plugin): declared network masking stays ahead of the shared 800-char detail cap`
  - `../test/fix215a-root-cli-email-redaction.test.ts` :: `EMAIL-01 (215-A) under 229-1 U1: root CLI masks sentence-final/dash/ellipsis/Markdown/CJK-adjacent and long-label emails completely`
  - `../test/fix215a-root-cli-email-redaction.test.ts` :: `EMAIL-01 (215-A) under 229-1 U2/P2: non-package @ tokens mask whole while only allowed P2 package coordinates stay readable`
  - `../test/fix218a-root-cli-redaction.test.ts` :: `220-M regressions under the 560-vector 229-1 master: root CLI redactCliErrorText masks quoted-@, domain-literal, glued Chinese-suffix and .mov exactly while allowed P2 coordinates stay readable`
  - `../test/fix228a-ae-redaction.test.ts` :: `229-1 (原228-A stage2): shared master masks RFC-style tagged IPv6 domain literals, U1-glued suffixes and non-P2 @ coordinates without a repo-local guard`
  - `../test/fix228a-ae-redaction.test.ts` :: `229-1 (原228-A AE-R2): private hosts and IPv4/IPv6 identifiers away from e-mails are still masked whole`
  - `../test/fix4-pack-secret-contract.test.ts` :: `sanitizePublicRollbackReason masks shared credentials and email/path/private-network data in one shared call`
  - `../test/push-check.test.ts` :: `229-1 U7 redactRemoteText formats SCP remotes as structured host-only and never surfaces username or path`

### REQ-24：派单 246-R85 独立审查 AE 自身必修修复与低风险加固
- 状态：`retired`
- 退役原因：246-R85 的历史交付已随 v0.14.3（REQ-26）发布并并入现行回归；原“未发版/0.14.2”仅为历史记录，现行基线见 REQ-26。
- 来源：用户原始指令（2026-12-25 派单 246-R85，依据 `artifacts/self-check-204/redesign-229/review-r85-diff.md`）。**未发版**：仅改 `agent-evolver` 工作树并普通提交推送 `origin/dev`，根/插件保持 `0.14.2`，不改 `main`/tag、不安装或重载插件。**不改共享脱敏母版/向量、不运行 `sync-gates --apply`**（顶层母版已被 239-R76 更新，待复审归零后由主控统一同步）。
- 原始需求：修净 AE 可自行修复的两项必修并落实低风险测试/安全加固；`[修复引入-1] alice@fd12:3456:789a::1` 由主控在共享母版统一根治，AE 严禁加本地 regex 补丁或私改母版，本轮不处理且不宣称已修。
- 验收场景与真实宿主契约：
  1. **必修-1 SCP 主机 token 严格校验**：`src/pack/push-check.ts` 仅允许返回严格安全主机：ASCII LDH 主机名/标签（总长≤253、标签1–63、不以 `-` 首尾）、标准无前导零点分 IPv4（4 段 0–255）或合法 `[IPv6]` 字面量（`node:net isIP===6`，禁止 `%` zone 及非 IPv6）；一切 `? # % = / \ _ @ :` 等或畸形标签/坏 IP/伪 IPv6 捕获返回固定 `***`，不进入通用脱敏原样回流。`extractHost` 对 URL 与 SCP 使用同一安全判定，不安全返回 `null`，guidance 用通用远端回退而不回显恶意宿主；普通 URL/邮箱/prose 仍走共享母版。
  2. **必修-2 根 Worker Unconfirmed 立即终态**：`terminateAsync` 兑现 `{ok:false, reason}` 且无 `pendingResult`（根仍存活、永不 `close`）时，worker 立即按首次停止原因合成原触发错误（`timeout→ETIMEDOUT/killed`、`abort→AbortError/ABORT_ERR`、`overflow→ENOBUFS/killed`，保留已收集 stdout/stderr），经 `markUnconfirmed` 写 `terminationUnconfirmed:true`、`terminationReason:reason` 并 `finish`；有限 timeout 不再多等 60 秒，无 timeout 的 abort/overflow 不再永久阻塞；迟到 `close/error` 因 `finished/pendingResult` 单写闸不产生第二次落盘。确认成功但无 pending 仍等待真实 close。
  3. **建议-1 严格进程表**：规范源 `parsePsTable` 校验 C-locale `stat` 状态/标志词法与真实日历（往返字段+星期匹配），`garbage/-/Zgarbage/Sgarbage/S?`、`Feb 30`、错星期、非法时分秒、1970 前及 `0` 均令整表 `null`；非法 `Z*` 不再享 zombie 豁免。
  4. **建议-2 共享入口安全闸**：`TreeTermination` 对非整数/≤1/自身 PID/已提供自身 PGID 的根直接 `capture_missing` 且不采用 initial targets、不发退化组信号；`terminateSync`/`terminateAsync` 在 POSIX 与 Windows 分支前统一拒绝，Windows 返回 `taskkill_unverified` 且不启动 taskkill；`sendSignal` 拒绝 value≤1/非整数。
  5. **建议-3 测试诚实度**：插件 `fix229b` 使用真正 deferred 的 `terminateAsync` 替身，证明 `runCli`/`childOutput` 在 driver 未 settle 前保持 pending（真实异步延迟后仍 pending）、显式 settle 后才拒绝；根 VM 驱动真实 worker `onAppend` 写满 64 后第65个置 sticky overflow；`relayTerminationFailure` 锁定中继不完整时绝不报成功；新增真实自建 Node 子进程直测实际 `terminateAsync` 与 `terminateSync`；不改共享母版、不伪造旧红。
- 验证级别：`auto`
- 自动化验证：
  - `../test/push-check.test.ts` :: `246-R85 [必修-1]: redactRemoteText returns only validated ASCII host, standard IPv4 or bracketed IPv6 SCP host tokens`
  - `../test/push-check.test.ts` :: `246-R85 [必修-1]: unsafe or malformed SCP host tokens are hidden with the fixed placeholder and never leak query/fragment/credential-shaped bytes`
  - `../test/push-check.test.ts` :: `246-R85 [必修-1]: unsafe SCP hosts are also rejected from guidance/detail/remoteDisplay across CLI readiness results`
  - `tests/fix246r85-scp-host.test.ts` :: `246-R85 [必修-1]: malicious SCP host tokens are hidden by root redactRemoteText and stay hidden through plugin cleanBridgeDetail`
  - `../test/fix218a-ae-proc-tree-escalation.test.ts` :: `246-R85 [必修-2] finite timeout: Unconfirmed with a still-alive root (no close) writes immediately, preserves original error category, and stays single-write`
  - `../test/fix218a-ae-proc-tree-escalation.test.ts` :: `246-R85 [必修-2] abort without timeout: Unconfirmed with a still-alive root (no close) writes immediately, preserves original error category, and stays single-write`
  - `../test/fix218a-ae-proc-tree-escalation.test.ts` :: `246-R85 [必修-2] overflow without timeout: Unconfirmed with a still-alive root (no close) writes immediately, preserves original error category, and stays single-write`
  - `../test/fix218a-ae-proc-tree-escalation.test.ts` :: `246-R85 [建议-3]: real worker publishTargets caps at 64 relay entries and sets sticky overflow on the 65th append`
  - `../test/fix229b-tree-termination.test.ts` :: `246-R85 [建议-3]: incomplete/overflowed relay never reports success even when best-effort partial termination returned ok`
  - `../test/fix51d-proc-ppid.test.ts` :: `G4-01B parsePsTable parses valid rows, ignores blank lines, and rejects any malformed non-empty row as whole null`
  - `tests/fix51d-posix-tree.test.ts` :: `246-R85 [建议-1]: parsePsTable validates stat vocabulary and real calendar dates, so Zgarbage/normalized dates invalidate the whole table`
  - `tests/fix51d-posix-tree.test.ts` :: `246-R85 [建议-2]: unsafe roots (0/1/-1/selfPid/selfPgid) never emit degenerate group signals or enter sync/async/Windows drivers`
  - `tests/fix246r85-tree-drivers.test.ts` :: `246-R85 [建议-3]: real terminateAsync stops an own Node child and confirms its terminal Outcome`
  - `tests/fix246r85-tree-drivers.test.ts` :: `246-R85 [建议-3]: real terminateSync stops an own Node child and confirms its terminal Outcome`
  - `tests/fix229b-tree-termination.test.ts` :: `229-2 runCli：异步驱动 Unconfirmed 显式上报且等终态后才拒绝，不吞成普通超时`
  - `tests/fix229b-tree-termination.test.ts` :: `229-2 core-lifecycle childOutput：Unconfirmed 映射 LifecycleStopError 显式拒绝，不进入成功回执分支`

### REQ-25：派单 246-R85 归零复审 r2 唯一残留必修（SCP/URL 主机 token 的共享母版凭据语义闸）
- 状态：`retired`
- 退役原因：246-R85 r2 的历史交付已随 v0.14.3（REQ-26）发布并并入现行回归；原“版本保持 0.14.2/未发版”仅为历史记录，现行基线见 REQ-26。
- 来源：用户原始指令（2026-12-25 派单 246-R85 r2，依据 `artifacts/self-check-204/redesign-229/review-r85-diff-r2.md`：`[必修-2]` 与三条建议已关闭，AE 自身仅剩首轮 `[必修-1]` 的纯 LDH 凭据形主机 token 残留）。仅改 `agent-evolver`，版本保持 `0.14.2`；**未修改共享脱敏母版/560 向量、未运行 `sync-gates --apply`、未发版/安装重载**。
- 原始需求：在不自写平行凭据正则、不开启 network 误杀合法内网域名/IP 的前提下，彻底封堵由合法 LDH 字符拼成的已知凭据形状主机在 SCP 主机位置与 URL host 场景穿透根/插件输出。
- 验收场景与真实宿主契约：
  1. `src/pack/push-check.ts` 的 `isSafeScpHostToken` 先完成既有 ASCII LDH 主机名/标准 IPv4/合法方括号 IPv6 结构校验；通过后追加唯一权威语义闸：以 `redactPrivateText(candidate,{mode:"all",placeholder:"***",homePlaceholder:"***",credentialPlaceholder:"***",redactEmails:true,emailPlaceholder:"***"})` 调用共享母版（**不开启 `network`**），仅当返回值严格等于 `candidate` 才判安全；否则不安全。`redactRemoteText` 返回固定 `***`，`extractHost` 对 SCP 与 `http(s)/ssh` URL host 统一返回 `null`（guidance 用通用回退）。
  2. 凭据闸复用共享母版已知凭据语义，不写 repo 本地凭据正则：合成凭据形主机 `AKIAIOSFODNN7EXAMPLE`、`ASIAIOSFODNN7EXAMPLE`、`glpat-…`、`sk-proj-abcdef1234567890`、`xoxb-123456789012-abcdefghij`、`AIzaSyA1234567890abcdefghijklmnopqrstu`，及共享母版覆盖的 `ghp_…`、JWT 均被拦截，根 `redactRemoteText`、`checkPackPushReadiness` 的 `remoteDisplay`/`detail`/`guidance` 和插件 `cleanBridgeDetail` 端到端零泄漏。
  3. URL host 走 `new URL().hostname` 会小写化 ASCII hostname，而部分共享凭据规则大小写敏感（如 AWS `AKIA…`/`ASIA…`）；`extractHost` 对 URL 同时校验保留原始大小写的 authority host 与规范化 host，两者都通过语义/结构校验才可进入 guidance。`https://AKIAIOSFODNN7EXAMPLE/org/repo.git` 不再把 lowercase 主机写入 guidance，`remoteDisplay` 由共享通用脱敏为 `https://***/org/repo.git`。
  4. 合法正例原样通过：`github.com`、`gitlab.internal`、`build-01.example-corp.test`、`192.168.1.10`、`[2001:db8::1]`、`localhost` 在根 `redactRemoteText` SCP 路径均原样可读；对应 https URL 的合法 host 在 readiness guidance 正常显示（插件桥接仅按既有 AE 声明式网络策略把内网域名遮为 `<INTERNAL_HOST>`，非凭据闸误杀）。
- 验证级别：`auto`
- 自动化验证：
  - `../test/push-check.test.ts` :: `246-R85-r2 [必修-1残留]: six pure-LDH credential-shaped SCP hosts plus JWT/ghp are hidden while common legitimate hosts stay readable`
  - `../test/push-check.test.ts` :: `246-R85-r2 [必修-1残留]: credential-shaped URL hosts never survive root redactRemoteText while legitimate URL hosts stay visible`
  - `../test/push-check.test.ts` :: `246-R85-r2 [必修-1残留]: credential-shaped SCP hosts never enter readiness remoteDisplay/detail/guidance`
  - `../test/push-check.test.ts` :: `246-R85-r2 [必修-1残留]: credential-shaped https URL hosts never enter readiness guidance while legitimate URL hosts are named`
  - `tests/fix246r85-scp-host.test.ts` :: `246-R85-r2 [必修-1残留]: six pure-LDH credential-shaped SCP hosts plus JWT/ghp are hidden root->bridge end-to-end while legitimate hosts survive`
  - `../test/push-check.test.ts` :: `246-R85 [必修-1]: redactRemoteText returns only validated ASCII host, standard IPv4 or bracketed IPv6 SCP host tokens`
  - `../test/push-check.test.ts` :: `246-R85 [必修-1]: unsafe or malformed SCP host tokens are hidden with the fixed placeholder and never leak query/fragment/credential-shaped bytes`
  - `../test/push-check.test.ts` :: `246-R85 [必修-1]: unsafe SCP hosts are also rejected from guidance/detail/remoteDisplay across CLI readiness results`
  - `tests/fix246r85-scp-host.test.ts` :: `246-R85 [必修-1]: malicious SCP host tokens are hidden by root redactRemoteText and stay hidden through plugin cleanBridgeDetail`

### REQ-26：派单 258-A（R76+R85）终审权威共享脱敏母版 `8d87cd82…` 同步、裸私网 IPv6 与两处母版回归关闭、`v0.14.3` 发版
- 状态：`active`
- 来源：用户原始指令（派单 258-A；AE 业务代码 `46069a3` 已 R3 独立终审 0/0；验证期中间母版 `f4a21091…` 在兄弟仓暴露 JSON 转义 `D:\\…` 路径漏脱敏与 `PGPASSWORD=` 截断回退，未在 AE 发版，由正式晋升的终审权威母版 `8d87cd82…` 取代）。仅允许操作 `agent-evolver`，不改顶层 `scripts/` 源模板或其他 9 仓；重型全量/发版只经统一调度器，严禁 `--skip-checks`/`--no-verify`、读凭据、使用 7897；证据落盘 `artifacts/self-check-204/redesign-229/release-ae-v0.14.3/`，不入 Git。
- 原始需求：精准同步终审权威母版并重建生成件/dist；保持裸多 hextet 私网 IPv6 紧邻 `@` 整段零尾段、普通 `alice@example.com:8080` 根出口保留端口；确认权威母版同时关闭 JSON 转义 Windows 路径与 `PGPASSWORD=` 截断回退；全量零绕过后原子发版 `v0.14.3` 并仅一次升级公司-pc 的 `agent-evolver`。AE 无本地 regex 补丁、无私改母版。
- 验收场景与真实宿主契约：
  1. 在 `paseo-plugins-repos` 仅运行 `node scripts/sync-gates.mjs --apply --repos agent-evolver`（exit 0，`1 repo(s)`）及 `--check --repos agent-evolver`（PASS，`1 repo(s) aligned`，0 violations）。插件 `shared/private-text-redaction.ts` SHA-256 `8d87cd8229261e8ac6f418ca1302c677956d0cc1e108b0af4896ad2806face6a`、140,098 B / 2,980 行；560 共享向量仍 `dcb110af748cc42c63794c2e4fc6e9cf71c2c0580aa26a21a2a2e4971685524d`。
  2. 根 `npm run build` 从插件冻结母版重建 `src/generated/private-text-redaction.ts`（SHA-256 `39d86eb5…`）与 `dist/`；`sync-shared-redaction --check` PASS `8d87cd82…`，`sync-tree-termination --check` PASS `b1f5ec09…`。
  3. **裸私网 IPv6 紧邻 @（首轮 `[修复引入-1]`）**：根 `redactCliErrorText("contact alice@fd12:3456:789a::1 now")` → `contact <EMAIL> now`；`sanitizePublicRollbackReason("owner alice@fe80:abcd::1")` → `owner <email>`；混合例 `mail alice@fd12:3456:789a::1 and bob@fe80:abcd::1 now` 根分别 `mail <EMAIL> and <EMAIL> now` / `mail <email> and <email> now`。插件 `cleanBridgeDetail` 经既有冒号源地址守卫分别 `contact [来源地址] now`、`owner [来源地址]`、`mail [来源地址] and [来源地址] now`；合法方括号 `alice@[fd12:3456:789a::1]` 与普通 `alice@example.com` 仍 `[邮箱已隐藏]`。所有裸 IPv6 输出零 `3456`/`789a`/`abcd`/`::1`/`alice`/`fd12`/`fe80` 残留、根无半遮冒号尾段、插件无冒号尾段，二遍严格幂等。
  4. **正常端口形态**：根 `alice@example.com:8080` → `<EMAIL>:8080`/`<email>:8080`，`server alice@example.com:8080 refused` → `server <EMAIL>:8080 refused`/`server <email>:8080 refused`，幂等；插件既有 `user@host:port` 源地址守卫仍整段 `[来源地址]`，未改生产逻辑。
  5. **权威 `8d87` 新增两处回归关闭**：JSON 转义 Windows 路径 `open {"path":"D:\\Users\\bob\\secret.txt"} failed` → 根 CLI `open {"path":"<HOME>"} failed`、公开回滚 `open {"path":"<path>"} failed`、插件 `open {"path":"<HOME>"} failed`，无 `D:`/`Users`/`bob`/`secret.txt`/反斜杠残留且幂等；敏感键 `{"token":"D:\\Users\\bob\\secret.txt"}` → `{"token":"[REDACTED]"}`/`{"token":"<redacted>"}`/`{"token":"[REDACTED]"}`。`PGPASSWORD=fixturePgSecret123` 与双引号形态根 CLI/插件 `[REDACTED]`、公开回滚 `<redacted>`；750 字符长前缀/900 字符长后缀截断窗口内仍保留 `PGPASSWORD=` 整值遮罩与原尾部标记，不回退泄漏或丢失赋值，二遍幂等。
  6. **零绕过原子发版**：经 `test-scheduler.mjs run --label ae-release-v0.14.3 -- node scripts/release.mjs 0.14.3` 完整跑根/插件全部单测、插件结构与真实浏览器校验、宿主编译及需求/文档/日志门禁，由发布脚本推进根/插件版本、清单、锁文件与 `version.ts` 至 `0.14.3`，并将 `CHANGELOG.md` `## Unreleased` 收口为 `## v0.14.3（日期）`；原子推进 `dev == main == v0.14.3^{}` 同一 release commit，普通推送后回读一致、工作树干净。
  7. **公司-pc 单插件升级**：升级前记录 `paseo plugin ls --json`、`paseo status --json`、`agent-evolver` 日志基线；仅执行一次 `paseo plugin update agent-evolver --yes`（禁止 `--all`、禁止重启 daemon）；回读 `agent-evolver` 为 `v0.14.3`、`running`、`error:null`、精确 commit 与远端 `v0.14.3^{}` 一致；其余插件集合与 daemon PID 未变，启动日志 0 stderr / 0 error 且含 `Plugin ready`。遇任何测试失败或异常立即停手汇报，不绕过。
- 验证级别：`auto`
- 自动化验证：
  - `../test/fix228a-ae-redaction.test.ts` :: `246-R76 [修复引入-1关闭]: bare multi-hextet private IPv6 adjacent to @ is masked whole without tail residue in root redactCliErrorText and sanitizePublicRollbackReason`
  - `tests/fix228a-ae-redaction.test.ts` :: `246-R76 [修复引入-1关闭]: bare multi-hextet private IPv6 adjacent to @ is masked whole in plugin cleanBridgeDetail without tail residue`
  - `../test/fix228a-ae-redaction.test.ts` :: `249-R76-sync [终审母版8d87回归关闭]: JSON-escaped Windows paths and PGPASSWORD assignments stay masked without truncation fallback in root exits`
  - `tests/fix228a-ae-redaction.test.ts` :: `249-R76-sync [终审母版8d87回归关闭]: plugin cleanBridgeDetail masks JSON-escaped Windows paths and PGPASSWORD assignments without truncation fallback`
  - `../test/fix228a-ae-redaction.test.ts` :: `229-1 (原228-A AE-R2): private hosts and IPv4/IPv6 identifiers away from e-mails are still masked whole`
  - `tests/fix228a-ae-redaction.test.ts` :: `229-1 (原228-A AE-R1 plugin): cleanBridgeDetail masks internal domains and private addresses via declared shared policy after whole e-mails`

### REQ-27：R118（240-F5 独立终审）工具库路径边界、零泄露硬门禁、Windows 8.3 Git 路径与并发/恢复状态机一轮根治
- 状态：`active`
- 来源：用户原始指令（2026-12-25 派单 R118，依据 `artifacts/final-audit-240-f5/report-240-F5.md` 的 3 项必修、8 项建议与可选 W1/W2/W4）。在隔离分支 `fix/r118-ae-audit` 基于 `6ed352a45d9df0eba2214788ab8d91a9a6c914d5` 先红后绿；不改版本号/根与插件 `package.json`/锁文件/插件清单、不触碰共享脱敏母版生成件或模板、不改 R100 的畸形 URL 校验/清洗区域，仅推该独立分支。
- 原始需求：消除工具经验库标识符路径穿越、Windows 个人路径紧邻 `=` 或中文时绕过零泄露门禁、Windows 8.3 短工作树导致 `gitIndexTreeOid` 失败三项高危缺陷，并根治锁超时私有路径泄露、JSONL 残行拼接、项目/全局待回滚残留、活跃恢复快照误删、插件后台会话跨 home 串扰、自动升级写门禁 check-then-act 竞态、报告 watcher 启动瞬态失败永久停摆以及需求档案过期状态。
- 验收场景与真实宿主契约：
  1. **M1 工具库标识符与目录约束**：`src/tool-library/types.ts` 的 `isValidToolLibraryId`（小写 kebab 正则）是 store 唯一权威校验；toggle/delete/record 与 list/lookup 对 tool/script/host id 统一拒绝 `..`、`/`、`\`、盘符、点号、下划线、首尾/连续连字符、控制字符与空串。所有落盘/删除路径先经 `resolveContainedPath` 断言仍在 `tool-library/{tools,hosts}` 或工具 `scripts/` 内；删除脚本前复验 `isSafeScriptFileName(removed.file)`。CLI handler、插件 RPC zod schema、MCP/agent 工具桥接与 store 同样拒绝非法 id，且不创建提交、不改写/删除 staging 外文件。
  2. **M2 零泄露路径门禁**：共享 `PERSONAL_PATH_PATTERNS` 的 Windows 盘符规则不依赖空白/引号前缀（仅排除紧邻 ASCII 字母，避免误伤 `https://` 等协议）；`set ROOT=C:\Users\alice\...`、`放在D:\...`、`路径：E:/...`、`file:///C:/...`、JSON/命令赋值与中文/标点紧邻形态均由 `LEAK_PERSONAL_PATH` 拦截。全局 lint、项目 lint 与工具库 lint 共用同一规则；工具手册、`tool.json` 与脚本正文全部受检，非法记录零落盘、零 `chore(tool-library)` 自动提交，正常协议 URL 与干净合成记录仍通过。
  3. **M3 Windows 8.3 长短路径统一**：`gitIndexTreeOid` 在计算相对 `--git-dir` 前用 `fs.realpathSync.native` 规范化工作树与 Git 返回的 `gitDir`（失败回退绝对 resolve），并对深层 `TEMP` 的短名 `ADMINI~1` 与规范长路径别名均得到与 `gitTreeOid(HEAD)` 相同的树 OID；默认 8.3 `TEMP` 下 `test/safe-rule-connection.test.ts` 实测通过。
  4. **S1 锁超时安全出口**：`lockTimeoutError` 不再包含绝对锁路径（仅固定英文摘要、持有 PID/时间与白名单错误码）；`stagedWrite` 将 `withPackWriteLock` 外层等待/获取异常映射为安全中文摘要+白名单 errno；真实 `tool-library record` 在锁被持有 30 秒超时后返回非零 JSON，stdout/stderr 均无 home、锁路径或盘符绝对路径。
  5. **S2 JSONL 尾部修复**：`appendJsonl` 写入前检测现有文件最后字节，缺换行时先补 `\n` 再写新记录；残尾+下一条合法记录可被 `readJsonl` 完整读回，后续追加不产生额外空行。
  6. **S3 回滚状态机**：项目路径任意成功落地的回滚无条件清除 `pending-rule-rollback.json`；全局路径在 `result.result` 成功时清除 `pending.rollback`（不要求 target 相同）。回归覆盖 pending A 存在时显式成功回滚 B，B 生效而 A 不被重滚，下一次自动同步不以 A 触发 AI 恢复或改变 HEAD。
  7. **S4 恢复快照保留**：`prunePackRecoveries(cwd, now, pendingPathsOrKeepIds)` 支持直接读取 pending 存储，保留 pull/connection/rollback 三处 recoveryId 引用的 Git 恢复 ref 与 DATA ref；缺失 DATA ref 的单条跳过且不中断其余过期清理，真正无引用过期快照仍被清理。reconcile 调用传入实际 `paths`。
  8. **S5/S6/S7 插件并发与恢复**：`createBackgroundSession` 以规范化数据 home+已解析 CLI 为作用域保存 active/latest，status(opts) 对不匹配 home 返回 idle，跨 home 可并行且完成互不覆盖，异常用发起时捕获 opts 脱敏；`createCoreWriteGate` 提供原子共享租约 `acquire` 与排他屏障 `withUpgrade`，写 RPC/agent 工具在整个兼容探测和 CLI 生命周期持租约，后台长操作由运行回调持续持租约，自动升级/手动安装/卸载等待既有租约排空并阻断新写；报告 watcher 对无 errno 的普通读取失败同样按 5s/15s/45s/60s 有界退避，两次瞬态失败后第三次成功可绑定并发送新报告通知，SyntaxError/ZodError 保持确定性停止。
  9. **S8/W2 文档与门禁一致性**：被后续派单/发版取代的 REQ-15..25 标记 `retired` 并写明退役原因/取代关系；REQ-11 第 9/10/12 条旧母版摘要、向量数或历史版本陈述更新为引用 REQ-26 当前事实；新增本 REQ-27 及测试绑定。`check-requirements` 对 active 条目仍写旧版本、旧共享母版 SHA-256 或“历史未发布/只在工作树保留”陈述给出显著 WARN（不阻断 PASS），真实档案无漂移告警；`check-docs` 在双包仓校验根/插件版本、`shared/version.ts`、清单 description 前缀、两份 lock 顶层与 package 根 version，以及 README/OVERVIEW 的 Paseo 下限与 `requirements.paseo` 一致。
  10. **W1/W4 可选安全加固**：POSIX 上 `writeFileAtomic` 未显式传 mode 时继承并精确恢复已存在普通文件的权限位（0600 覆盖后仍为 0600）；插件 CLI 子进程被停止时优先输出权威原因（overflow→“输出超出限制”、timeout→“执行超时”、abort→“执行已取消”），非敏感 stderr 仅作有界可选后缀，不再把输出超限误报为超时。
  11. **根测试夹具可复现性配套（240-F5 §1 非产品必修建议）**：`test/safe-rule-connection.test.ts`、`test/wave12a.test.ts`、`test/v060-transactions-contracts.test.ts` 的进程内 git 与机器全局配置隔离（空 `GIT_CONFIG_GLOBAL`/`GIT_CONFIG_NOSYSTEM=1`），raw fixture git 显式启用 Windows `core.longpaths=true`；`test/wave12a.test.ts`、`test/v060-core-integrity.test.ts`、`test/v070-unattended-safety.test.ts` 与事务夹具的临时根先经 `fs.realpathSync.native` 展开 8.3 别名，使注入 fs 失败的目标路径与产品规范化路径一致。此为测试环境封闭，不弱化断言、不绕过产品 `gitIndexTreeOid` 修复。
  12. **RM1（r2 复审残余｜防符号链接/目录联接逃逸）**：在 `fbf17da6` 上追加修复，`src/tool-library/store.ts` 的 `resolveContainedPath` 对从权威 base 到目标的每一级已存在段执行 `lstatSync`，任何 `isSymbolicLink()`（Windows junction 同属链接）立即以 `TOOL_UNSAFE_LINK` 拒绝；用 `realpathSync.native` 解析最深既有祖先并核对最终真实父目录仍在真实 base 内。`stagePackWrite` 在复制前递归 `lstat` 检查 live `tool-library/`，复制后、`mutate` 前再检查 staged 子树，发现任何符号链接/联接或不支持条目即 fail-closed，不复制链接、不跟随链接、不触碰目标外部文件；`mergeToolRecord`/`mergeHostRecord` 直接调用同样先做整树链接拒绝。真实 store 与 `dist/cli.js` 回归：预置 `tools/<合法id>` 目录 junction 时 `toggle` 拒绝且外部 `tool.json` 字节/状态不变；预置 `tools/<id>/scripts` junction 时 `record` 覆盖与 `delete --script` 均拒绝且外部 `probe.mjs` 存在且字节不变、零提交。
  13. **RM2（r2 复审残余｜路径/网络零泄露门禁补全 + W1/W2 可选）**：`src/pack/lint-shared.ts` 的 Windows 盘符规则同时拦截绝对 `X:\`/`X:/` 与盘符相对 `C:Users\...`/`d:Private...`，曾以排除 `X://` 并对 URL 路径/查询正斜杠 `a:/` 做粗放遮罩的方式处理（该实现已被 r3 第 14 条按零泄露优先收紧并替换）；`UNC_PATH_RE` 覆盖 `\\?\UNC\server\share`（大小写不敏感）、`\\.\UNC\server\share`、普通 `\\server\share` 与正斜杠 `//server/share`（排除 `://` 的 scheme 段），命中 `LEAK_UNC_PATH`；`PRIVATE_IPV4_RE` 纳入 `169.254.0.0/16` 链路本地/云元数据地址命中 `LEAK_PRIVATE_IP`。回归覆盖 PLAYBOOK、脚本正文、`tool.json` 三面及真实 git pack `record`：扩展 UNC、正斜杠 UNC、盘符相对路径全部拒绝、零落盘、零提交；`a://example.com`、`A://example.com`、`https://example.com/a:/b`、`?q=a:/b`、普通 HTTPS、`169.255.1.1` 等正例不误伤。
  14. **r3 终核阻断根治（JSON 规范化扫描 + 盘符路径逐候选分类）**：在 `e15d572c` 上追加且 `src/tool-library/store.ts` 零改动（RM1 已 100% 关闭）。`src/pack/lint-shared.ts` 新增 `jsonStringValues`：对所有 `.json` 载体（`tool.json`、`hosts/*.json`、任意 `.json`）保留原始文本扫描，同时 `JSON.parse` 成功后迭代递归提取全部字符串 key/value，并以同一 `scanPackLeakage` 规则扫描且按 code+message 去重，从根源覆盖 `\\`、`\u005c`、`\u003a` 等 JSON 转义；`tool.json` 扩展/混合/设备/普通 UNC 与 Unicode 转义值、`hosts/*.json` 字符串字段、PLAYBOOK/脚本/tool.json 非 ASCII 盘符相对 `C:项目\secret.txt`、`C:中文\secret`、`D:数据\...`、`C:%TEMP%\...` 全部拒绝，真实 git pack 零落盘、零提交。移除 `maskUrlPathDriveLookalikes` 粗放整段 URL 遮罩，改为 `containsWindowsDrivePath` 逐候选判定：`WINDOWS_DRIVE_PATH_RE` 支持任意合法非 ASCII 盘符相对首字符；`isBenignSingleLetterUrlScheme` 仅放行权威段为主机形状（合法公网域名/localhost/IP）的单字母 scheme（`a://example.com/path`），`C://PrivateProjects/...`、`c://...` 与 `file:///D:/...`、`file://D:/...`、`https://example.com/D:/...`、`?to=D:/...` 及其小写变体全部拦截并命中 `LEAK_PERSONAL_PATH`；`isBenignHttpPathLookalike` 仅对 http(s) 路径/查询中完整的占位形态链（`a:/b`、`c:/d`、`?q=a:/b`）豁免，真实路径即使首段仅一个字符如 `d:/x/secret`、`/a:/b/secret` 也因后续多字符段被拦截；不再豁免 `file://`、`X://`、大写盘符或真实多字符路径。协议相对 URL `//cdn.example.com/path` 与真实正斜杠 UNC 语法不可安全区分，按可选评估结论保守维持 `LEAK_UNC_PATH` 拦截，不引入漏报风险。
- 验证级别：`auto`
- 自动化验证：
  - `../test/r118-audit-hardening.test.ts` :: `R118 M1: strict kebab identifiers are enforced by store read, toggle and delete paths`
  - `../test/r118-audit-hardening.test.ts` :: `R118 M1: traversal host/tool/script payloads never read, rewrite or delete outside the pack`
  - `../test/r118-audit-hardening.test.ts` :: `R118 M2: personal Windows drive paths are caught after =, CJK, punctuation and file URLs`
  - `../test/r118-audit-hardening.test.ts` :: `R118 M2: tool-library record blocks both bypasses with zero live writes and zero auto-commit`
  - `../test/r118-audit-hardening.test.ts` :: `R118 M3: gitIndexTreeOid canonicalizes an 8.3 short working tree and deep path`
  - `../test/r118-audit-hardening.test.ts` :: `R118 S1: file-lock timeout error carries no absolute lock path`
  - `../test/r118-audit-hardening.test.ts` :: `R118 S1: tool-library CLI record timeout emits safe JSON and never leaks the lock path`
  - `../test/r118-audit-hardening.test.ts` :: `R118 S2: appendJsonl isolates a new record from a non-newline-terminated partial tail`
  - `../test/rollback-sync-model.test.ts` :: `R118 S3: a successful global rollback clears stale pending for another target and the next sync does not replay it`
  - `../test/rollback-sync-model.test.ts` :: `R118 S3: a successful project rollback clears a pending record aimed at a different target`
  - `../test/r118-audit-hardening.test.ts` :: `R118 S4: prunePackRecoveries keeps all pending-referenced refs and skips an entry with missing DATA`
  - `../test/r118-audit-hardening.test.ts` :: `R118 W1: writeFileAtomic preserves existing POSIX 0600 mode on overwrite`
  - `tests/r118-audit-hardening.test.ts` :: `R118 M1: tool-library RPC and tool record schemas reject traversal and non-kebab IDs`
  - `tests/r118-audit-hardening.test.ts` :: `R118 M1: thin bridge rejects bad IDs before spawning any CLI`
  - `tests/r118-audit-hardening.test.ts` :: `R118 S5: background sessions isolate home/cli state, allow cross-home concurrency, and sanitize with captured opts`
  - `tests/r118-audit-hardening.test.ts` :: `R118 S6: an upgrade drains in-flight shared leases and blocks new writers until it finishes`
  - `tests/fix4-plugin-write-gate.test.ts` :: `PL-F4: index.server wires the upgrade state machine into the write gate`
  - `tests/r118-audit-hardening.test.ts` :: `R118 S7: two transient startup read failures back off and recover to deliver the report notification`
  - `tests/r118-audit-hardening.test.ts` :: `R118 S7: deterministic schema errors remain fatal instead of spinning forever`
  - `tests/r118-audit-hardening.test.ts` :: `R118 W4: CLI output overflow reports 输出超出限制 rather than 执行超时`
  - `tests/r118-audit-gates.test.ts` :: `R118 W2: check-docs rejects single-source drift in plugin version, version.ts, manifest description, lockfiles and README floor`
  - `tests/r118-audit-gates.test.ts` :: `R118 S8: check-requirements warns when active entries drift from current version or shared-master hash`
  - `tests/r118-audit-gates.test.ts` :: `R118 S8: the real REQUIREMENTS ledger retires superseded dispatch entries and has no active drift warnings`
  - `../test/r118-audit-hardening.test.ts` :: `R118 RM1: tools/<id> directory junction rejects toggle from store and real CLI without touching external tool.json`
  - `../test/r118-audit-hardening.test.ts` :: `R118 RM1: tools/<id>/scripts junction rejects record overwrite and delete --script from store and real CLI`
  - `../test/r118-audit-hardening.test.ts` :: `R118 RM2: extended/device/forward UNC and drive-relative paths are blocked across playbook, script and tool.json`
  - `../test/r118-audit-hardening.test.ts` :: `R118 RM2: legal single-letter URL schemes, URL path/query text and non-private addresses remain allowed`
  - `../test/r118-audit-hardening.test.ts` :: `R118 RM2: real git tool-library record rejects extended/forward UNC and drive-relative leaks with zero persistence or commit`
  - `../test/r118-audit-hardening.test.ts` :: `R118 r3 RM2: JSON-decoded strings and non-ASCII drive-relative paths are blocked across json, playbook and scripts`
  - `../test/r118-audit-hardening.test.ts` :: `R118 r3 W1: file URLs, double-slash drive paths and URL-embedded real drive paths are blocked in all carriers`
  - `../test/r118-audit-hardening.test.ts` :: `R118 r3 RM2: real git tool-library record rejects JSON-escaped UNC, non-ASCII drive paths and URL-embedded drives with zero persistence or commit`

## 非目标与显式取舍

- 本插件只操作本机守护进程；其他设备通过规则仓库获取更新，不向其他主机派发同步（OVERVIEW 明示）。
- 真实 POSIX 运行时 detached 进程组树杀、ppid 重挂载中止与 spawn 前死亡监督已于 cage Linux（2026-12-20 派单 55）实测；spawn 阻塞 >3s 的放弃路径 grace 树杀合成回归已于 Windows 本机实测（2026-12-20 派单 65-D，先红后绿、20 次全绿）。POSIX 真实宿主进化树杀与 Windows 侧派单 55 全量门禁仍待主控 cage / 公司-pc 复核（REQ-02 hybrid）。
- 旧式二进制 Office 文档宏风险等取舍属 ctrl-click-explorer 范畴，不在本插件。
- 本次 51-D 仅推 dev，不发版、不改版本号/清单版本前缀、不动 main、不打 tag、不安装/重载插件或重启 Paseo。

## 需求变更记录

- `2026-12-25`（R118 r3 终核阻断追加提交，基于 `e15d572c043a2fe7ea162ef1e99fa77fbd877b64`，分支 `fix/r118-ae-audit`，版本仍 `0.14.3`）：清零 240-F5 r3 的两项阻断——JSON 转义反斜杠 UNC/非 ASCII 盘符相对路径绕过，以及 `maskUrlPathDriveLookalikes` 造成的 `file:///D:/...`、`C://...`、URL 内真实盘符路径回归；`lint-shared.ts` 新增 JSON 解析后全字符串 key/value 规范化扫描与逐候选盘符分类器，保留 `a://example.com/path`、`https://example.com/a:/b`、`?q=a:/b` 等正例；协议相对 URL 可选保持保守拦截。新增 3 条根回归并绑定 REQ-27（active=16 retired=11 bindings=274）；`store.ts` 与 RM1 实现零改动；同步根 `CHANGELOG.md` 未发布 r3 条目，详见 `artifacts/work-240-ae-r118/report-240-AE-r118-r3.md`（不入 Git）。

- `2026-12-25`（R118 r2 复审残余追加提交，基于 `fbf17da66fa470f12e0637128ceeb06792a5c121`，分支 `fix/r118-ae-audit`，版本仍 `0.14.3`）：清零 240-F5 r2 独立复审的 RM1（工具库 staging 前递归拒绝 symlink/junction + 逐段 lstat/realpath containment）、RM2（扩展/设备/正斜杠 UNC、盘符相对路径、IPv4 169.254/16 链路本地）及可选 W1（单字母 URL scheme 与 URL 路径/查询正斜杠假阳性）/W2（链路本地 IP）；新增 5 条根回归并绑定 REQ-27（active=16 retired=11 bindings=271）；同步根 `CHANGELOG.md` 未发布条目；禁区与共享母版/生成件零改动，详见 `artifacts/work-240-ae-r118/report-240-AE-r118-r2.md`（不入 Git）。

- `2026-12-25`（派单 R118，基线 `6ed352a4` / 根与插件 v0.14.3，仅独立分支 `fix/r118-ae-audit`）：新增 REQ-27，根治 240-F5 终审 3 必修（M1 工具库 ID 路径穿越、M2 Windows 盘符路径邻接绕过、M3 Windows 8.3 短路径 Git 索引树）与 8 建议（S1 锁超时脱敏、S2 JSONL 残尾修复、S3 项目/全局回滚 pending 清理、S4 pending 恢复快照保留、S5 插件后台会话按 home/CLI 隔离、S6 自动升级读写租约屏障、S7 报告 watcher 启动退避恢复、S8 需求档案清理）及 W1/W2/W4 可选加固；REQ-15..25 历史派单统一标记 `retired` 并注明取代关系，REQ-11 旧母版摘要/历史版本陈述改为引用 REQ-26 现行事实；新增根/插件先红后绿回归与门禁自测，详见 `artifacts/work-240-ae-r118/report-240-AE-r118.md`（不入 Git）。

- `2026-12-24`（派单 228-A 阶段二，基线 dev `8a4dff1` / 根与插件 v0.14.2，两仓普通提交并推送 `origin dev`，不改版本号/不发版/不安装重载插件/不改顶层 `scripts/` 或其他 8 仓）：新增 REQ-21，清除 REQ-20 与阶段一记录中的 PEM 暂留说明。`isEmailAdjacent` 正则改为 `/@(?:\[(?:IPv6:)?|(?:[A-Za-z0-9_-]+\.)*)$/i`，旧谓词对 `alice@[IPv6:fe80::1]` 红（1 fail）→新谓词绿，`publish` 与插件回归均整封邮箱。`sync-gates --apply --repos agent-evolver,antigravity-accounts` 精准同步 228-M（模板 `13a1fb26…`、487 向量 `a494b1f3…`）；根 `npm run build` 重建生成件 `a50b0400…` 与 `dist/` 且 `sync-shared-redaction --check` PASS。新增根/插件 PEM 端到端测试各 2 条，真实 `dist/cli.js` 顶层 catch、`context.warn` 与 `cleanDetail` 闭合（12 字 `<32` 末行）/未闭合截断块全部整块遮蔽、零泄漏且幂等。向量计数测试 475→487 同步更新（`d144`、`fix137c-r3`、`fix218a-ae-email`、根 `fix218a-root-cli-redaction`），`REQUIREMENTS.md` active 绑定同步；全套门禁与全量测试结果见 `artifacts/self-check-204/fix-228a/report-228a-stage2.md`。

- `2026-12-24`（派单 228-A 阶段一，基线 dev `8a4dff1` / 根与插件 v0.14.2，阶段一当时仅改工作树；已随阶段二合并普通提交并推送 `origin dev`，仍不改版本号/不安装重载插件/阶段一未改共享母版与向量夹具）：新增 REQ-20，细化 REQ-04 验收 6–8、REQ-06 验收 3–4 与绑定。AE-R1 新增根 `src/utils/private-network.ts` 与插件 `shared/private-network.ts` 后置网络遮蔽 pass，`redactCliErrorText`/`cleanDetail` 改为共享漏斗先整封遮邮箱、后遮 `*.internal/.local/.corp/.lan` 多标签域与 RFC1918/169.254/127 IPv4、fe80::/10、fc00::/7、::1 IPv6，最后严格限长；旧 dist/旧插件内核新增 `fix228a-ae-redaction` 根/插件各先红后绿（根 5/5、插件 3/3）。AE-R2 `sanitizePublicRollbackReason` 先 PEM→非邮箱网络边界守卫→共享漏斗→后置网络遮蔽，阻断 `alice@<host>`、`alice@[<ip>]` 本地部泄露并保持旧混合占位断言；旧代码 `alice@<host>` 红→修复绿，根脱敏/回滚相关 30/30 绿。AE-R3 `report-notifications.ts` 干净扫描分支仅清 `logged.poll`；旧代码同错第 2 条被吞（红）→修复后重记（绿），插件相关 34/34 绿。AE-R4 `browser-host.jsx` 按本机 0.22.4 `app-dist` 补 `compact` 底抽屉 65% 限高、安全区、模拟键盘内边距与 `setSafeArea/setKeyboardInset`，`verify-ui.mjs` 新增 3 条移动用例；旧替身 2 红→新替身 18/18 真浏览器绿（保留全部原桌面断言），证据 `artifacts/self-check-204/fix-228a/`。PEM 整块根/插件端到端已由阶段二同步 228-M 后补齐回归（见 REQ-21 与阶段二变更记录）。

- `2026-12-24`（派单 224-A 阶段二，基线 dev `ff78e95` / 根与插件 v0.14.2，仅提交并推送 `origin dev`、不发版、不改版本号）：新增 REQ-19。执行 `node scripts/sync-gates.mjs --apply --repos agent-evolver,antigravity-accounts` 精准同步 224-M 共享母版到 `paseo-plugin/shared/private-text-redaction.ts` 与 `paseo-plugin/tests/fixtures/path-redaction-vectors.json`（475 条），顶层 `scripts/`/母版本体未改。根 `npm run build`：`sync-shared-redaction` OK（template_sha256 `615c3dcf…` → `src/generated/private-text-redaction.ts`）且 tsc exit 0，`dist/` 重编。本仓插件定向 35/35、根定向 21/21 全绿；更新 `d144-redaction`/`fix137c-r3`/`fix218a-ae-email`/根 `fix218a-root-cli-redaction` 计数与标题（444→475），未改任何行为断言。全套门禁最终结果见 `artifacts/self-check-204/fix-224a/stage2-report.md`。

- `2026-12-24`（派单 224-A 阶段一，基线 dev `ff78e95` / 根与插件 v0.14.2，仅改工作树不提交/不推送、不发版、不改版本号）：新增 REQ-18。根因 `paseo-plugin/server/core-lifecycle.ts` `stopTree` 以根进程组存活作为 SIGKILL 升级门控，根收到 SIGTERM 快退后跳过升级，首次快照中的 detached 孙进程成为孤儿。修改 `stopTree`：新增 `posixTreeAlive`/`waitForTargetsExit` 以首次快照全部 PID/PGID 的存活性为准；1500ms 宽限内全部退出立即返回，仍有存活则对 `resolvePosixEscalationTargets(rootAlive, rescan, targets)`（首次快照 ∪ 仅根存活时的重扫）发 SIGKILL，并用 1000ms 确认升级集合全部退出，否则抛 `LifecycleStopError`。新增真实生产函数行为测试 `tests/fix224a-ae-stop-tree-snapshot-exit.test.ts`（esbuild 内存打包 + 虚拟 POSIX 进程表/虚拟时钟）：旧代码 3 红 2 绿，修复后含 ps 不可用回落边界共 6/6 绿；`tests/fix220a-posix-escalation-union.test.ts` 2/2 保持绿；证据 `artifacts/self-check-204/fix-224a/agent-evolver/`。横扫根/插件终止入口见 REQ-18 第 4 条，无其他同类门控。真实 Linux 进程树复测未在阶段一执行，留主控。

- `2026-12-24`（派单 220-A 阶段二，基线 dev `514b520` / 根与插件 v0.14.2，仅推 `origin dev`、不发版、不改版本号）：经 `sync-gates --apply --repos agent-evolver` 同步 220-M 共享母版 `paseo-plugin/shared/private-text-redaction.ts`（SHA-256 `f165b1e5…`）与 `paseo-plugin/tests/fixtures/path-redaction-vectors.json`（SHA-256 `a711ddcb…`，444 条）；`npm run build` 重建根 `src/generated/private-text-redaction.ts` 与 `dist/`（阶段一 `context.warn` 与 POSIX 并集树杀保留）。既有脱敏测试补 220-M 组：插件 `tests/fix218a-ae-email-redaction.test.ts` 经 `cleanBridgeDetail`，根 `test/fix218a-root-cli-redaction.test.ts` 经 `redactCliErrorText`，对 `"alice@example.com"@example.org`、`user@[192.168.1.1]`、`alice@example.网站优化`（保留“优化”）、`alice@example.mov`、`clip@2x.mov`（原样）断言精确输出与幂等；旧 217-M 副本先红，同步后插件 15/15、根 4/4 绿；`d144-redaction.test.ts`/`fix137c-r3-path-vectors.test.ts` 计数断言与 D144 标题更新 444。新增 REQ-17 与绑定、根 `CHANGELOG.md` Unreleased 同步；证据 `artifacts/self-check-204/fix-220a/stage2/`（不入 Git）。


- `2026-12-24`（派单 220-A 阶段一，基线 dev `514b520` / 根与插件 v0.14.2，仅改工作树不提交/不推送、不发版、不改版本号）：**AE-Z2-01-R1（必修）** `src/utils/posix-tree.ts` 新增 `mergePosixTreeTargets`，`resolvePosixEscalationTargets` 在根存活且有重扫时返回首次捕获 ∪ 重扫、根已退出/重扫失败仍用首次捕获，`resolvePosixFallbackTargets` 同源并集；`src/utils/proc.ts` worker 升级、无 resolver 内联兼容分支与主线程 `killTreeFromMain` 对齐；插件 `paseo-plugin/server/cli-process.ts` `killTree` 与 `core-lifecycle.ts` `stopTree` 同走 `resolvePosixEscalationTargets`。旧单测“根存活只用重扫”改为并集断言，根 `test/fix218a-ae-proc-tree-escalation.test.ts` 6 条（旧 dist 4 红→重建后全绿），插件 `tests/fix220a-posix-escalation-union.test.ts` 2 条（旧代码导出缺失红→绿）。**AE-CLI-01** `src/cli/handlers/setup.ts` `init` 调度器 warnings 改走 `context.warn(res.warnings)`；根 CLI 直写出口审计将 `src/evolve/prompts.ts` 未知 signalType 告警的外部证据键纳入 `redactCliErrorText`；真实 `dist/cli.js init` 沙箱 home 合成私有路径/邮箱回归旧 dist 红→重建后绿（`test/fix220a-ae-cli-init-warning.test.ts` 2 条）。横扫确认 antigravity-accounts / archived-session-cleanup / ctrl-click-explorer 无同类“重扫替换首快照”进程清理点。REQ-16 与绑定、根 `CHANGELOG.md` Unreleased 同步；证据 `artifacts/self-check-204/fix-220a/agent-evolver/`（不入 Git）。


- `2026-12-24`（派单 218-A / 阶段二终轮收敛根治，基线 dev `71e409c` / 根与插件 v0.14.2，仅推 dev 不发版、不改版本号、不打 tag、不安装/重载线上插件）：**217-M 母版同步** `sync-gates --apply --repos agent-evolver` 同步 `paseo-plugin/shared/private-text-redaction.ts` 与 353 条向量；`scripts/sync-shared-redaction.mjs`/`npm run build` 重建根 `src/generated/private-text-redaction.ts` 与 `dist/`（`template_sha256=dbf9a776…`）；向量计数测试更新 353；新增插件 `tests/fix218a-ae-email-redaction.test.ts` 与根 `test/fix218a-ae-proc-tree-escalation.test.ts`/`test/fix218a-root-cli-redaction.test.ts` 的红/绿证据见 `artifacts/self-check-204/fix-218a/`。**217-M overmask 适配**：`paseo-plugin/server/core-lifecycle.ts` 对 `https://[邮箱已隐藏]/…` 等已遮 URL token 在二次 URL 解析失败时原样保留，保持 `cleanBridgeDetail` 幂等；`fix207d-ae-email-redaction.test.ts`、`test/push-check.test.ts`、`test/v011-phase4-runtime.test.ts` 的 URL 路径内嵌邮箱/SCP 内嵌邮箱/长 token 形非法参数值期望按 217-M 安全过遮与共享凭据启发式更新。**AE-Z2-01**：`src/utils/posix-tree.ts` 新增 `WORKER_TARGETS_*` 共享内存布局、`decodeWorkerCapturedTargets`、`resolvePosixEscalationTargets`、`resolvePosixFallbackTargets`；`src/utils/proc.ts` worker 在 SIGTERM 时捕获并发布首次 targets，1s 后无条件以首次快照 SIGKILL 升级（仅根存活才 rescan），`finish` 在 escalation 挂起时延迟 finalize；主线程 `killTreeFromMain` 复用共享控制块解码的已捕获 targets。旧 dist 上新增回归红（`red-218a-ae-root-cli-and-generated.log`），重建后 VM 模拟回归 + 现有 proc-tree 测试绿。**AE-Z2-02**：`paseo-plugin/server/report-notifications.ts` `logged` 按 watch/scan/poll 分源，`bind(): boolean` 仅真实健康 watcher 恢复才清 watch 键；旧 HEAD 文件上新增 `tests/fix218a-ae-watch-log-dedupe.test.ts` 2/3 红（`red-218a-ae-z2-02-watch-dedupe.log`），修复后绿。**AE-Z2-03**：`src/cli.ts` 顶层 catch 改用 `redactCliErrorText`，`src/cli/context.ts` `warn` 与 `src/sync/syncer.ts` `emitWarnings`/raw warning 注入点统一收口；真实子进程顶层未知命令与 run-log 失败 warn 注入回归旧 dist 红 → 重建后绿（`green-218a-ae-targeted.log` 根 23 pass/插件 23 pass）。REQ-15 与绑定、根 `CHANGELOG.md` 同步。

- `2026-12-24`（派单 215-A / 阶段二收敛根治，基线 dev `e0091a4` / 根与插件 v0.14.2，仅推 dev 不发版、不改版本号、不打 tag、不提交日志）：**EMAIL-01** `sync-gates --apply --repos agent-evolver` 同步 `paseo-plugin/shared/private-text-redaction.ts` 与 `paseo-plugin/tests/fixtures/path-redaction-vectors.json` 到 213-M 母版（292 条）；`paseo-plugin/server/core-lifecycle.ts` 删除 `EMAIL_SENTENCE_END`/`EMAIL_DOT_MARK` 本地句点窄补偿与 `redactCredentialText` 凭据先行预脱敏，`cleanDetail` 唯一一次 `redactPrivateText` 完成结构化凭据→整封邮箱→长秘密串→800 字截断，长本地部/长域名标签邮箱不再被截成 `[REDACTED]@example.com`，句末 `.`/`-`/省略点/Markdown/反引号/中文紧邻/弯引号/`o'brien@`/`alice!@` 全部整封遮为 `[邮箱已隐藏]` 且保留外部标点，`icon@2x.webp`/`left-pad@1.3.0-rc` 等不误伤；根 `scripts/sync-shared-redaction.mjs` 重新生成 `src/generated/private-text-redaction.ts`（一行头+同源正文）并重建 `dist/`，根 `redactCliErrorText` 以 `<EMAIL>` 同步覆盖 800 字边界；`marks[].email`/accountId/reason/markedAt/runId/provider 白名单保持原样，仅 `detail`/`error` 脱敏。新增插件 `tests/fix215a-ae-email-redaction.test.ts` 4 条、根 `test/fix215a-root-cli-email-redaction.test.ts` 3 条；红基线旧共享件插件 5/6 红、旧生成副本根 3/3 红，修复后插件定向 16/16 绿、根定向 9/9 绿。**Z2-211-09** `paseo-plugin/server/report-notifications.ts`：`logged` 去重集合在 `bind` 成功建立 `io.watch`、干净扫描（无通知依赖/无最新报告或无需通知）及 `pollReportNotifications` 成功完成时清空，持续同一故障仍只记一次、`rate_limited` 不视为恢复；新增 `tests/fix215a-ae-watch-log-recovery.test.ts` 2 条（旧代码 2/2 红，修复后 2/2 绿）。**Z2-211-08** 根 `README.md` 最低 Paseo `0.20.3+` 改为 `0.22.4+`（与清单 `>=0.22.4` 一致）；向量计数测试与 REQUIREMENTS 绑定同步 292。根 `CHANGELOG.md` Unreleased 追加本轮记录。证据日志在 `artifacts/self-check-204/fix-215a/`（不入 Git）。
- `2026-12-23`（fix-154 终审三处修复
；修复提交与发版提交分开，证据 `artifacts/self-check-133/fix-154/evidence-ae/`，报告 `fix-154/report-154-ae.md`）：AE-01 `result-sanitize.ts` 以单一 `SCRIPT_FIELD_POLICY` 生成 `tool.scripts[]` 与顶层 `scripts[]` 的功能/内容分类，长 kebab 脚本 id 两个出口均不改写；逐 RPC 横扫补 `evolver.project.data.snapshots[]` 与旧核心 `data.pendingReviews[]` 字符串路径为功能字段。AE-02 全局 `evolver.inspect` 待审批摘要/规则正文/提案条目与项目 `evolver.project` 审批摘要/规则标题改走 `content`（仍遮蔽敏感值，不截断、不替换 `spawn(` 行）。AE-03 `src/pack/push-check.ts` 调用处保留 SCP 主机、一律隐藏传输用户名并独立脱敏路径，指导文案从真实端点取主机；共享母版与生成文件未改。同步 REQ-11 验收 11、REQ-14 验收 6 与新增 9 条测试绑定；`CHANGELOG.md` 记入本轮修复，版本号及发布说明由另一次 release 提交生成。

- `2026-12-23`（派单 152-A 前置分批对齐，基线 dev `e9c9c10` / 插件 v0.14.1，仅推 dev 不发版）：本仓为双包结构，根 `package.json`/`package-lock.json` 仅 CLI 自身依赖（@types/node、typescript）无 `@getpaseo/*`，不动；`paseo-plugin/package.json` 的 devDependency `@getpaseo/plugin` 由精确 `0.22.2` 升精确 `0.22.3`，`paseo-plugin/package-lock.json` 同步；`paseo-plugin/paseo-plugin.json` 的 `requirements.paseo` 保持 `>=0.22.2`；插件 OVERVIEW 现时态 SDK 叙述同步、历史记录保留，根 CHANGELOG Unreleased 追加。未改业务代码/版本号/母版；本阶段只跑根与插件 typecheck、插件 build:check(本机 0.22.3)/check-docs/check-requirements，完整套件待主控安排。

- `2026-12-23`（派单 146，146-E）：仅推 dev 不发版。共享母版导出 `isSensitiveKeyName`（补入 `credential/credentials` 以保留采集器既有掩码契约）并新增中文凭据标签规则（≥4 连续 ASCII 非空白值）；采集器 `redactText` 删除本地 `SECRET_KEY_VOCAB/SECRET_KEY_RE/SECRET_KEY_VALUE_RE`，JSON/纯文本/`--flag 值`/中文标签统一走共享键名判定，保留 `SECRET_n` 编号、JSON/数组、PEM/Bearer；`sub_secret`/`non-token` 改为敏感键遮罩，`tokenizer/tokenCount/secretName/maxTokens/passwordless` 保持不遮；probe-ae 112→2（仅约定例外）；新增 D146 根回归并同步 REQUIREMENTS。
- `2026-12-23`（派单 144，144-E）：仅推 dev 不发版。共享脱敏接入 agent-evolver：插件 `cli-process.ts`/`core-lifecycle.ts` 委托冻结母版，新增 237 向量/撇号引号路径/known-source 顺序/通用凭据/RPC 端到端 7 条测试；根 CLI 生成同源副本并接入顶层报错、launchd、两处裸 stderr 告警、push-check 展示层、公开回滚原因与 collector 路径遮罩，新增根行为/端到端 6 条测试；根 release 拒绝 --skip-checks、本地日期、自测改拒绝断言；日志门禁 6 项全部 PASS（直接执行或真实行为测试声明），sync-gates --check 0 违规。
- `2026-12-22`（派单 137-C 验收返工 R3）：仅推 dev 不发版，仅限 cli-process 路径遮罩扫描器与 cleanDetail URL 出口幂等（先红后绿，红基线 `artifacts/self-check-133/fix-137c/red-r3-137c.log` 与 20 条探针 `red-r3-vectors-137c.log`，6 败与主控一致）。统一修（无按样例特判）：引号绝对路径整段遮罩（QUOTED_PATH，先于前缀替换）；UNC/\\\\?\\/\\\\?\\UNC\\ 起始；全角标点硬边界；贪心段内盘符冒号续接；保守空格前瞻改"末个路径样 token"判定（CJK 文件名段可续接、纯中文指引词停止）；无凭据 URL 原样保留 + … 终止 URL 词（截断后幂等）。cleanBridgeContent 引号家目录/私有目录含空格路径遮罩，示例路径策略不变。20 条主控样例按字节复制为仓内夹具（SHA256 一致），5 条测试逐条契约+长前缀跨 800 帽+幂等+content 策略+URL/MIME/命令防过遮。修复轨迹：盘符冒号误判硬边界致第二路径残留、引号规则晚于前缀替换致引号内后缀残留、长前缀 mustContain 条件误用起点而非整项落帽内，三处迭代；lifecycle pipe-drain 项全量负载下偶发超时单独复跑通过（负载抖动非回归）。287/287 单测全绿。REQ-11 新增验收 8 与 5 条绑定；根 CHANGELOG 增补；报告新增 R3 节。
- `2026-12-22`（派单 137-C 验收返工 R2 补充）：仅推 dev 不发版（先红后绿，红基线 `artifacts/self-check-133/fix-137c/red-r2-supp-137c.log`，stash 暂存补充改动于补充前代码实证）。① RPC 抛错边界：新增 guardRpcThrows 包裹 index.server 全部 22 个注册（wiring 锁计数校验），reject message 经 cleanBridgeDetail 脱敏后再抛，固定中文原样；evolution-session:51 拒绝路径源头补脱敏。② 路径遮罩增强（cli-process）：通用家目录正则升级为空间容忍扫描器（bob smith\My Docs\a.txt 完整遮掉，greedy 至 CJK 指引词停止）；错误文本新增数据目录外绝对路径遮罩（Windows 盘符/POSIX，保守 token 启发式保留尾随句词与中文指引）；cleanDetail 启用、cleanBridgeContent 不启用（长内容示例路径保留）；功能数据零改动。③ 点名内部函数核实收口：bridge-fs errorMessage / control-plane msg 全部下游已脱敏；core-lifecycle:443 unavailable 原始构造经下游 details/cleanBridgeDetail 捕获；fallback-scheduler:97 reason 经 status/scheduler RPC text 字段边界脱敏（逐条见报告§8.9）。新增 11 条回归（含 RPC 抛错与成功返回两类契约扫描，各含数据目录外路径标记）；282/282 单测全绿。REQ-11 新增验收 7 与 11 条绑定；根 CHANGELOG 增补。
- `2026-12-22`（派单 137-C 验收返工 R2）：仅推 dev 不发版，根治 R1 遗留的结构化成功 JSON 透传泄漏（先红后绿，24 用例红基线 16 红/8 守卫绿 `artifacts/self-check-133/fix-137c/red-r2-137c.log`）。**更正 R1 排除依据**：audit-136-z2 §4.2「核心 CLI 自身 redactText 已脱敏，插件信任核心输出」与源码不符——redactText 仅覆盖 cli.ts:43 顶层报错与 collector/record-mistake/prompts/reconcile/rollback-decision/run-log；push-check.ts:279 detail 直拼 packDir、scheduler launchd/systemd/windows 输出目录与原始错误、doctor checks、evolve raw、logs details 均不经脱敏（主控反证本轮源码复核成立）。新增 `server/result-sanitize.ts` 统一结构化脱敏 `sanitizeForRpc(name, value, opts)`：按字段用途分类（功能数据白名单绝不改动 / 长展示内容 cleanBridgeContent 按字段脱敏不截断 / 其余展示字符串 cleanBridgeDetail），递归处理数组与嵌套对象，对象键/数字/布尔不变，未知 RPC 默认全文本脱敏；core-lifecycle 新增 cleanBridgeContent（同源解析、无 800 帽与 spawn 行过滤，保 REQ-04/REQ-14 长内容）。index.server 全部 22 个 RPC 出口（含 background 轮询分支）与 agent-tools 五工具 toResult 接入；字段分类表见报告 R2 章节与测试白名单。功能不回归：项目列表/状态/操作真实路径与 id、评审令牌、回滚确认、指纹、设置回传数据全部保留（271/271 单测全绿）。修复轨迹：credentials 子命令双词 key、report --list/--json 并存 key、scheduler status 顶层 details 形状、project 对象形 data 路径四处夹具/规则迭代。REQ-11 新增验收 6 与 24 条绑定；根 CHANGELOG Unreleased 增补；R1 报告排除依据加注更正。
- `2026-12-22`（派单 137-C 验收返工 R1）：仅推 dev 不发版，AE-F3/AE-F4 同类横扫补齐（先红后绿，12 用例红基线 `artifacts/self-check-133/fix-137c/red-r1-137c.log`）。`R1-1`：control-plane 新增单一导出常量 `PACK_LOCK_OPERATION_TIMEOUT_MS`（16min），REVIEW_APPLY/PROJECT_WRITE/DOCTOR 保留导出名改为引用；remote-sync UPDATE_CHECK 与 rule-settings rebaseTimeout（subscribe --confirm / config --patch / rollback 执行）同源引用，无循环 import；测试以录制全局 setTimeout 延迟 + 真实 fake CLI 沙箱观测三个调用点实际注册的 CLI 超时预算（旧 900000 红→新 960000 绿），并断言大于核心 PACK_LOCK_WAIT_MS（15min 镜像常量，不跨仓 import）。`R1-2`：core-lifecycle 新增统一出口 `cleanBridgeDetail(value, opts)`（resolveDataHome 含 env 回退/~ 展开 + cliPath 为 sources，委托 cleanDetail 保持凭据/URL 脱敏、800 字上限、先脱敏后截断）；control-plane 12 处、remote-sync 2 处、rule-settings 3 处、status/reports/lookup/tool-library/evolver-bridge/agent-tools/report-notifications/index.server 全部出口改走它；agent-tools 五工具 catch 使用已解析的 live bridgeOpts，report-notifications 经 WatchContext.bridge 沿调用链传 opts；cli-process CLI stderr 出口无条件 resolveDataHome 修复仅 env 指定目录漏脱敏；background-session 拒绝路径改走统一出口（原传原始 evolverHome 漏 env 回退）；core-lifecycle autoUpgrade 结果错误补 opts。新增源码 wiring 锁（cleanDetail 仅限 core-lifecycle 内部带 sources 调用，禁止无 sources 的 redactPrivatePaths 旁路）。~~审计既有排除项维持：evolve 结构化 error/push-check detail/scheduler warnings 等核心 CLI 自身 redactText 已脱敏的原始字段不另加出口（audit-136-z2 §4.2 排除清单）。~~ **【R2 更正】该排除依据与源码不符：核心 redactText 不覆盖结构化成功 JSON，上述透传点已由 R2 的 sanitizeForRpc 字段分类统一把关，见 R2 条目。**REQ-05 新增验收 5 与 4 条绑定、REQ-12 新增验收 5 与 1 条绑定、REQ-11 新增验收 5 与 8 条绑定；根 CHANGELOG Unreleased 增补。
- `2026-12-22`（派单 137-C）：仅推 dev 不发版，R46 集中根治（先红后绿，证据 `artifacts/self-check-133/fix-137c/`）。`AE-F1`：`src/utils/standalone-node.mjs` 非 Electron `process.execPath` 候选以进程内版本权威短路（免 spawnSync 探针），外部候选探针超时（status:null/ETIMEDOUT）与非兼容区分并放宽 8s 重试一次，终错区分「探针超时」与「未找到 Node」；新增 `../test/standalone-node.test.ts` 5 条回归（3 红→绿，2 条守卫）。`AE-F2`：根 `package.json` 并行测试段落 `--test-concurrency=2`（受控并发落进提交脚本，不以加大 90s 帽掩盖）。`AE-F3`：`server/core-lifecycle.ts` install/uninstall details sources 纳入 evolverHome，cleanDetail 转发 sources 给 redactPrivatePaths；新增 `tests/fix137c-custom-home-redaction.test.ts` 3 条（2 红→绿，1 条守卫）；因 evolverHome 成为配置来源，同步更新 evolver-bridge 三处既有期望（数据家目录掩码令牌 `<HOME>/…`→`[来源地址]`、preservedPaths 同令牌去重），隐私不变量保持，未削弱任何安全断言。`AE-F4`：`server/remote-sync.ts` `UPDATE_CHECK_TIMEOUT_MS` 15→16 分钟对齐 control-plane；startup 断言升级为 16min 且与 REVIEW_APPLY_TIMEOUT_MS 绑定（先红后绿）。`S4/O3`：根 `scripts/release-selftest.mjs` 补齐 check-host-compile --managed-install 与 check-requirements 失败阻断负向用例（断言根脚本真实失败文案且 dev/main/tag 未推进）+ 正向旗标用例 + O3 警告逐门禁断言（28/28）；根 `scripts/release.mjs` --skip-checks 警告补全被旁路门禁清单（对齐母版 O3 全文）。`C1`：`paseo-plugin/paseo-plugin.json` requirements.paseo `>=0.22.0`→`>=0.22.2`；`sync-gates --apply` 同步母版门禁（check-docs O4）。REQ-05 新增验收 4、REQ-08 新增验收 3 与 5 条绑定、REQ-11 新增验收 4 与 3 条绑定；OVERVIEW 底线现时态同步 0.22.2；根 CHANGELOG Unreleased 增补。
- `2026-12-22`（派单 134-B）：仅推 dev 不发版，根治 `audit-133-g3.md` §4 两项建议修复（先红后绿，红基线 `artifacts/self-check-133/fix-134b-evolver/red-baseline.log`）。`G3-133-AE-01`（AE-1 后台化范式全量收口）：`index.server.ts` 将 `evolverReviewApplyRpc`、`evolverProjectRpc` 变更类 action（enable/disable/apply/uninstall；读操作 list/status 保持直返）、`evolverDoctorRpc`、`evolverCoreUninstallRpc` 统一接入既有 `createBackgroundSession`（background:true 立即返 `{pending,runId}` + operation:"status" 轮询；省略 background 保持旧直返），停用回调完整 dispose 四个新增 session；`shared/contracts.ts` 同步扩展可选输入/输出字段（project 改为 status/action 联合契约）；客户端 overview 审批、projects 变更、core-lifecycle 体检改走 `useBackgroundAction`（useBackgroundOperation + toast），卸载改走 `runBackgroundToCompletion` 保持 lifecycle busy 守卫；control-plane 新增 `REVIEW_APPLY_TIMEOUT_MS`/`PROJECT_WRITE_TIMEOUT_MS`/`DOCTOR_TIMEOUT_MS`（16 分钟，覆盖 15 分钟 pack 锁等待 + 推送/探针余量）避免默认 30s 误杀；`common.tsx` 裸 Plugin RPC timed out 兜底文案改为「请求超时，请稍后刷新状态确认结果。」，不再误报仍在后台进行。`G3-133-AE-02`（非敏感桥接错误出口统一私有路径脱敏）：`cli-process.ts` 新增统一 `redactPrivatePaths`（os.homedir()/配置 cliPath/evolverHome 与通用 `C:\Users\<name>`、`/home/<name>`、`/Users/<name>` 大小写/分隔符变体 → `<HOME>/…`，cliPath 失效错误保留 basename 以 `<CLI_PATH>/` 呈现），runCli 非敏感 stderr 详情与 resolveCliEntry 错误经其脱敏；`cleanDetail` 末尾接入统一脱敏，`autoUpgradeManagedCore` catch 补传 sources；control-plane 8 处、evolver-bridge 2 处、tool-library/reports/status/lookup/agent-tools 出口与 background-session 错误完成处统一经 cleanDetail/redactPrivatePaths；lookup 缺包错误改固定中文；`src/cli.ts` 顶层 catch 复用根仓 `redactText` 脱敏非 scheduled stderr。sensitiveStdin 与 account-marks 契约不变。REQ-11 新增验收 3 与 9 条绑定、REQ-12 新增验收 4 与 10 条绑定并更新兜底文案口径；OVERVIEW 现时态同步；根 CHANGELOG 新增 `## Unreleased`。因新脱敏契约同步更新既有 lookup 缺包断言为固定中文（未削弱任何安全/脱敏/功能断言）；ui-structure 与真实浏览器夹具镜像新后台 pending/runId 契约。

- `2026-12-21`（派单 120-D）：仅推 dev 不发版，根治 `audit-117-g3.md` §2.1 四项并定向同步共享门禁母版（`check-docs.mjs`、`check-log-sanitize.mjs`）。`G3-AE-01`：收口 `stageGlobalProposal` 中的 `ToolLibraryInputError` 为结构化 `LintIssue`（`mergeToolRecord` 校验全部前移），扩展 `LintRepairPatch` 与 `selectLintRepairTargets`/`buildLintRepairPrompt`/`parseLintRepairPatch`/`acceptLintRepair` 支持工具/主机提案精准修复与 id 作用域守卫，不可修复错误直接跳过无效修复轮进入 `lint_rejected`，`buildReviewerPrompt` 补齐 `tool-library/` 双区脱敏口径，`buildReviewerRepairPrompt` 全球撤回清单补齐清空 `toolExperienceProposals`/`hostToolProfileUpdates`。`G3-AE-02`：SDK 精确对齐 `@getpaseo/plugin` `0.22.2` 并同步 lockfile，`requirements.paseo` 保持 `>=0.22.0`，同步注释，根 `CHANGELOG.md` 新增 `## Unreleased`。`G3-AE-03`：`HostCard` 以 `data.host.tools` 为主序关联 `data.tools`，独立回流或删工具后仍渲染 `toolId`、「未建工具手册」、版本/备注与真实状态徽标。`G3-AE-04`：`common.tsx` 三处自定义行注释移除过时 `0.21.3` 锚点。先红后绿（红基线 `artifacts/self-check-0222/fix-120-d/red-baseline.log`）。

- `2026-12-21`（派单 109-A）：终审四项清零（AE-108A-01..04，仅推 dev 不发版）。AE-108A-01（必修）：以根仓 `src/tool-library/store.ts` 为唯一权威契约对齐插件读取路径——`shared/contracts.ts` 的 `evolverToolLibraryRpc.output.error` 改为 `nullable().optional()`（真实读成功不含 error）、删除虚构 `hostTools` 字段统一复用 `tools`（`toolSummarySchema.hostStatus` 可选承接 list 与 host-profile）；`tool-library-modal.tsx` HostCard 改读 `data.tools` 并对缺失 hostStatus 防御性回退；彻底消除失真替身（单测 mock、UI 结构 setup、真实浏览器夹具均严格镜像真实 CLI 输出，读成功去 error/hostTools/list mode）；新增根仓真实跨层契约回归 `test/r33-cross-layer-contract.test.ts`（真实 store 输出直喂真实 RPC schema，覆盖 detail/comparison/host-profile/empty/失败与写返回）。AE-108A-02（建议）：`src/tool-library/store.ts` 提取统一安全错误摘要 `safeWriteFailure`/`extractErrno`，保留 ToolLibraryInputError 中文校验消息，其余错误绝不拼接原始 error.message，仅白名单 errno（支持 cause/AggregateError 有界遍历）+固定中文兜底，覆盖 stagePackWrite/stagedWrite 全部错误出口；新增 4 条先红后绿负向回归（Windows 盘符/POSIX home 路径、cause/AggregateError、无 errno 兜底、InputError 保留）。AE-108A-03（建议）：OVERVIEW 现时态同步概览工具经验库入口、对话 AI 工具五工具与新增「工具经验库」小节。AE-108A-04（可选）：导出插件端 MISTAKE_CLASS_LABELS，新增根仓 `test/r32-label-drift.test.ts` 跨文件 deepStrictEqual 漂移守卫（59 条逐键逐值 + normalizeKey 行为一致）。先红后绿（红基线 artifacts/wave6/fix-109a/red-baseline.txt）；REQ-13/REQ-14 补绑新测试，既有安全/脱敏/功能断言零削弱。对应提交：dispatch 109-A dev（仅推 dev 不发版）。
- `2026-12-21`（派单 107-B）：R33 独立按需工具经验库与跨主机工具画像。根仓新增 `src/tool-library/`（types/lint/store）：双区 lint（tool-library/ 放行软件名但零泄露更严：明文邮箱/端口 7897/PEM/符号链接含 Git 索引条目；schema 与磁盘一致性硬门禁），store 写操作隔离暂存→完整 lintPack→原子换入 tool-library/→Git chore(tool-library) 提交（v2 记 recordAppliedRuleChange），失败零落盘通俗中文错误；lookup 防串用三态（detail/comparison/host-profile）与脚本授权说明；CLI 新增 tool-library list/lookup/record/toggle/delete（record 无 --file 走 stdin）。同步安全：pack-paths 与 gitExportRefToDir（rejectSymlinksUnder 扩展为多根）拒绝 tool-library 符号链接，targets 增加绝不部署断言，reconcile/forward-revert 核实兼容。进化通道：EvolutionProposal 新增可选 toolExperienceProposals/hostToolProfileUpdates（旧提案 100% 兼容），提示词与解析校验，stageGlobalProposal 支持纯工具提案且 CORE.md 不变，evolver/candidates 无改动判断纳入工具更新。插件新增 server/tool-library.ts 薄桥接（record 走 sensitiveStdin + 新增向后兼容 parseNonZeroStdout 选项取回结构化中文错误、stderr 仍隐藏）、2 个 MCP 工具（evolver_tool_lookup/evolver_tool_record，复用 FREE_TEXT_LIMITS 与能力裁剪）、evolver.tool-library RPC（list/read 读门、toggle/delete 写门）、通俗标签（分类/平台/副作用/主机状态/启停）、tool-library-modal.tsx 管理视图（工具与脚本/主机画像两 Tab，防串用边界、脚本授权徽标、真实启停与 Confirm 删除、远程回流徽标、手册字号缩放）与总览「工具经验库」卡片；设置屏 4 顶 Tab 与方法论弹窗 4 内 Tab 零改动。新增 REQ-14 与 26 条绑定（含 4 条真实浏览器 E2E）、REQ-01 升级为五工具并补绑 3 条；先红后绿（红基线 artifacts/wave5/r33-ae/red-baseline.txt）。因新契约同步更新既有测试断言（evolver-bridge 的 RPC 注册清单、提示行数与工具列表），未削弱任何安全/脱敏/功能断言；REQ-04/REQ-13 全部回归零变化。对应提交：dispatch 107-B dev（仅推 dev 不发版）。
- `2026-12-21`（派单 107-A）：R32 用户展示内容通俗化、精简、卡片化与折叠细节。生成端新增 `src/evolve/plain-labels.ts` 单一权威通俗标签（失误类别/账号来源/额度措辞，未知类别保留原样）；进化报告重点置顶、依据类别中文化、上一版覆盖/账号轨迹/推送/诊断明细折叠进单一 `<details><summary>展开详细记录</summary>`，去除 `(provider)`/`(live)`/`(cached)`/`quota exhausted` 裸英文；retro/journal 账号渲染同步；全局与项目提示词新增统一 `PLAIN_OUTPUT_STYLE` 通俗文风约束。`ReportMetadata` 结构、脱敏白名单与 `manualIntervention` 过滤不变。展示端新增 `paseo-plugin/shared/plain-labels.ts`（标签 + 新旧报告/新旧 CHANGELOG/CORE 原则四要素解析，`<details>` 剥离零裸标签）；报告弹窗结论卡片化 + 次要细节默认折叠真实点击展开；规则弹窗原则/候选中文徽标与分类、单条原则展开四要素、加固建议中文标签、历史 Tab 版本卡片时间线（最近 5 版，更早版本与原始 CHANGELOG 默认折叠）；进化详情先通俗结论后折叠 JSON；运行记录技术明细/项目评分卡 JSON 折叠、审批动作词中文化。新增 REQ-13 与 12 条测试绑定（含 4 条真实浏览器 E2E）；先红后绿（红基线 `artifacts/wave5/r32-ae/red-baseline.txt`）。因新文案契约同步更新既有旧测试：`test/r3-f1-report-detail.test.ts`（折叠块标题、quota 摘要）、`test/r4-f6-report-detail.test.ts`（quota 摘要）、`test/r6-f1-p11-flow.test.ts`（账号措辞）、`tests/ui-browser/verify-ui.mjs` 与夹具（内 Tab 定位、模态版本号），未削弱任何安全/脱敏/功能断言；REQ-04 全部回归零变化。对应提交：dispatch 107-A dev（仅推 dev 不发版）。
- `2026-12-21`（派单 102-B）：AE-F1 根治 configGet 并行工作区分页无时间帽的残留缺口（101-F3 终审立项，非上轮引入）——`getEvolverConfig` 入口建立统一 25s 绝对总截止时间（`CONFIG_GET_TOTAL_TIMEOUT_MS`，与两段 CLI 5s+20s 一致），传入 `listWorkspaces` 与空项目合并：每页翻页前检查剩余时间、单页调用经 `beforeDeadline` 受剩余时间有界等待，超时优雅降级保留已收集/空列表并记录非致命告警，宿主慢/挂起时 configGet 仍严格 <30s。新增 3 项最坏时序对抗回归（挂起页、慢页累计超预算、25s 常量契约；先红后绿：旧代码挂起不返回/36s 超帽红 → 修后 25s 内有界降级绿）。AE-F2 将 3 处旧 `>=0.21.5 / 0.21.5 SDK` 现时态源码注释对齐 `>=0.22.0 / 0.22.1`（index.server.ts / agent-tools.ts / types.ts），横扫另对齐 tests/evolver-bridge.test.ts 1 处现时态旧底线注释；带日期的历史核验记录与母版同步门禁脚本示例原文不动。REQ-09 新增验收 3、REQ-12 验收 3 增补并补绑 3 条新测试。对应提交：dispatch 102-B dev 修复（仅推 dev 不发版）。
- `2026-12-20`（派单 100-D）：AE-1 将全部长耗时 RPC（手动同步/核心安装升级与重试/规则来源切换/整体恢复）统一推广 evolution-session 的 background:true + operation:"status" 轮询范式（新增通用 server/background-session.ts），绑定 lifecycleAbort.signal 使 dispose 即中止并整树杀子进程；configGet 最坏总预算收紧 ≤25s（能力探测 ≤5s + 配置读取 ≤20s）；common.tsx 裸 Plugin RPC timed out 兜底中文提示；横扫 index.server.ts 全部 server.handle 确认无其他长耗时 CLI 裸 awaited。AE-2 纠偏 control-plane projectless 注释为 0.22.0 opt-in 与插件 SDK 连接上游边界。G1-11 根发版脚本强接 check-host-compile.mjs --managed-install。底线 >=0.21.5→>=0.22.0；同步母版 G1-12。新增 REQ-12 与 REQ-05 验收 3 及 fix100d 最坏时序对抗绑定（先红后绿：红基线 8 项→全绿）。对应提交：dispatch 100-D dev 修复。
- `2026-12-20`：派单 82-C（R26 共享门禁 U0–U5 升级）：REQ-10 原始需求含「设置页」UI 落点（账号标记分区位于「核心与维护」Tab，client/sections/agy-accounts.tsx 经 plugin-settings.tsx:163 挂载），按 U1 如实补绑既有真实浏览器 E2E `tests/ui-browser/verify-ui.mjs` 四 Tab 真实点击渲染用例（真实渲染含账号标记分区的维护 Tab 并断言像素高度>0）；标记读写/零三方隔离逻辑仍由 evolver-bridge 绑定覆盖。仅补绑既有真实用例，未改生产代码、未新增测试、未弱化规则。依据见 artifacts/goal-zero/r26-fix-82C/report.md。
- `2026-12-20`：R26 派单 82-B1 补齐真实浏览器 E2E（REQ-04 新增验收场景 3/4/5 与 5 条 verify:ui 绑定）：忠实 0.22.1 PageLayout + Modal.Content 壳体（desktopCard maxHeight 85% + 宿主滚动容器），getComputedStyle 实测字号 18→18px/28px 与旧宿主回退 14px/22px，长全文滚动触底像素可达，4 顶 Tab 与模态内 Tab 真实点击无塌陷。仅改 paseo-plugin/ 与根 CHANGELOG，未触根仓 CLI。依据 artifacts/goal-zero/r26-test-audit/report.md §二 G3 与 dispatch-82b1-r26-ui-e2e-batch1.md。
- `2026-12-20`：派单 65-D 根治 r2-audit-G4 两项 —— R2-G4-01（`src/utils/proc.ts` 放弃路径 pid=0 残留孤儿窗口：新增 spawning 标志 state[4]，Worker fork 前置位、pid 握手后清零；abandonRunner 在 pid=0 且 spawning=1 时 grace 等待 Worker 公布 pid 再树杀或等其终态，极端永久阻塞 POSIX 兜底扫本进程后代；新增 `../test/fix65d-proc-spawn-grace.test.ts` 跨平台合成回归，先红后绿、20 次全绿）；R2-G4-02（本文件非目标节 POSIX 验证状态与 REQ-02/变更记录同步）。REQ-02 新增验收场景第 5 条与两条测试绑定。
- `2026-12-20`：派单 55 根治 `src/utils/proc.ts` 执行器放弃路径竞态（REQ-02）—— Worker 在 `spawn` 前后检查中止标志 `state[3]` 并无条件启用 `abortPoll`（去掉 `hasSignal` 门槛）；主线程心跳超时/硬截止与父进程死亡两条路径收敛为 `abandonRunner()`（先置标志 → 有界等待 Worker 终态 → 未终态再 `killTreeFromMain` 兜底）；修正 `parent death mid-run` 测试桩（无 AbortSignal 亦覆盖 Worker 自杀）并新增 `parent death BEFORE spawn never leaves an orphan runner` 回归用例。
- `2026-12-20`：派单 51-D 根治 r1-audit-G4 三项发现 —— REQ-02（G4-01 双层 POSIX 树杀：插件 `cli-process.ts`/`core-lifecycle.ts` ps BFS 后代收集+安全过滤+SIGTERM/SIGKILL 升级；CLI `src/utils/proc.ts` execPlanSync ppid 监督 + killTreeFromMain/worker 共享 `posix-tree.ts` ps 树杀；新增 `tests/fix51d-posix-tree.test.ts`、`../test/fix51d-proc-ppid.test.ts`，并为 fix4 树杀测试补 detached 孙进程夹具）；REQ-03（G4-06 `FREE_TEXT_LIMITS` 单源入参上限，RPC 与工具复用，新增 `tests/fix51d-input-limits.test.ts`）；REQ-04（G4-07 全文视图 `theme.fontSize` 缩放，新增 `tests/ui-structure/fix51d-font-scale.test.ts`）。同步建立本需求档案（Dimension 0）。
- `2026-12-20`：首次建立 REQUIREMENTS.md，依据 OVERVIEW.md、CHANGELOG.md 与 r1-audit-G4.md 忠实还原 REQ-01/05–11 原始需求并绑定既有通过测试（历史还原条目显式标注待用户核对）。
