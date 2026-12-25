# 更新日志

## Unreleased

- 派单 240-G-r4（R100 终审追加）一轮清零 4 项（先红后绿；在 `c3e79f2` 之上追加 `dev` 本地提交并推送 `origin/dev`，不改 main、不打 tag、不发版、不改版本号、不动线上插件；证据 `artifacts/self-check-240/evidence-240-G/r4/`、报告 `artifacts/self-check-240/report-240-G.md`，均不入 Git）：
  - **修复引入1 D4 SSH/Git 传输用户名保护层收紧**：`paseo-plugin/server/core-lifecycle.ts` 的 `isTransportUsernameOnlyUrl` 只接受固定非凭据传输用户名白名单 `git`/`hg`（ASCII 大小写不敏感、无密码/查询/片段），`ghp_…` 等 token、`deploy`/`CANARYUSER` 等任意用户名不再原样保留；shield 严格解析原始 token authority（`://` 后到首个 `/`、`?`、`#` 前），要求 authority 内仅一个 `@` 且用户名为白名单固定名，只替换 authority 中精确 `username@` 小段，path/query/fragment 完全不进入保护；token 后插入惰性边界标记 `[TAILMARKn]` 防止共享路径遮蔽吞掉尾文。漏斗后仅当标记唯一、前接原 `scheme://` 且后接原 URL 主体 remainder 完全未改写时才恢复白名单原传输前缀，否则改为 `[REDACTED]@`，不原样恢复被改写主体或非纯传输片段。内部域名/私网 IP/路径 `@`/email/token/私有路径全部照常经共享漏斗（如内部 token 路径输出 `ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏][REDACTED]/repo.git`，路径 email 由共享折叠遮蔽）；私有主机首轮输出 `fatal: ssh://[REDACTED]@<INTERNAL_HOST>[路径已隐藏] failed` / `<IP>`、home 路径经共享归一 `~`，首轮后二次 `cleanDetail`/`cleanBridgeDetail` 完全一致并保留尾部 ` failed`/其他普通文本（尾文仍经共享脱敏）。
  - **修复引入2 D5 换行紧邻 `@`、带点/`@` 用户名跨行、引号密码**：`src/utils/secret-patterns.ts` 新增 `authorityPasswordStage`（首个冒号后缀非纯数字/空且其后无 `@` 即未闭合密码阶段，允许 `.`/`@` 出现在用户名）与 `isValidCredentialHostAt`；`lineBreakContinuesUrlUserinfo` 在换行/CR 后紧邻 `@<有效主机>` 时返回 `authorityPasswordStage(prefix) && validHost`，http/https/ws/wss/ftp/ssh/git+ssh/ssh+git 8 种 scheme × LF/CR 共 16/16 命中，带点/`@` 用户名（`user.name:…`、`user@name:…`、`user.name@team:…`）、冒号在续行开头、部分密码跨行均命中；普通 `github.com` 换行 `@alice`/邮箱/`:443`/`:80@…` 端口及 `github.com\nuser:pass@…` 仍不误判。authority 扫描对 `"` 与原始空格等合法 WHATWG userinfo 字符做受控同行探查：仅已处于未闭合密码阶段且同行后续有 `@<有效主机>` 时继续，不跨 CR/LF/空行，不跨 JSON 闭合引号（后随空白/`,`/`}`/`]`/结尾）或 `{}`/`[]` 结构边界；引号密码（单/多引号）完整遮蔽，普通 JSON（含 URL 后 email 字段、带空格密码字段）不跨字段误报。导出 `URL_USERINFO_RE` 同步重写（用户名无控制带点`@`/简单字符+控制/带点`@`+尾随控制三分支，密码支持控制、`@`、非 JSON 闭合引号、仅同行后续有 `@` 的原始空格，追加 host 校验、拒绝纯数字控制端口误报），与运行时在矩阵正例、普通多行、JSON 负例上口径一致；`containsSecretToken`/`containsUrlCredential`/`redactSecretTokens`/`lint-shared`/collector 全链路同步。
  - **必修残余3 D5 原始空格密码全链路**：`https://user:CANARYPASS240G spaced@localhost/repo.git`、多空格、带点用户名、IPv6 host 等由运行时 authority 扫描、导出 `URL_USERINFO_RE`、lint、`redactSecretTokens`、完整 `redactText` 一致检出并遮蔽完整密码；不跨换行/空行、不误伤不含 `@<有效主机>` 的普通句子与 JSON。
  - **D3 禁区**：未改 `src/generated/private-text-redaction.ts`、`paseo-plugin/shared/private-text-redaction.ts` 与 560 共享向量；相对 `c3e79f2`/`1243c54` 两文件 `git diff --exit-code` 均 0（`8d87cd82…` 冻结），通用母版规则仍归 R98。顶层 `scripts/templates/private-text-redaction.ts` 仍为并发 R98 新草稿 `28e5cc78…`，`sync-gates --check` 仍会报本仓冻结母版相对新草稿 drift，按 D3 未 `--apply`，r4 派单必跑清单不含该项。
  - **先红后绿与验收**：旧 `c3e79f2` 上根 `test/fix240g-r4-url-credentials.test.ts` **3 tests / 0 pass / 3 fail**（运行时换行紧邻 `@`/带点`@` 用户名漏检、引号密码漏检、原始空格密码漏检；旧权威 `URL_USERINFO_RE` 对 16 种换行矩阵为 true 而运行时 16/16 false，口径分裂）、插件 `tests/fix240g-r4-ssh-transport-shield.test.ts` **3 / 0 / 3**（`ghp_…@github.com` 原样泄漏；path email/内部域名/token 原样泄漏；私有主机首轮 `ssh://git@<INTERNAL_HOST>[路径已隐藏]` 泄漏并吞 ` failed`，二轮变 `[来源地址]`）。修复后定向：根相关（r4/r3/r2 URL hardening + secret-patterns/fix4 契约/collector/d144/lint/r33）**77/77 pass**、插件相关 14 文件 **74/74 pass**；根/插件 `typecheck`、插件 `build:check`、`check-host-compile --managed-install`、`check:requirements`（active=27 bindings=388）、`check-docs`、`check-log-sanitize`、根 `sync-shared-redaction --check`（`8d87cd82…`）/`sync-tree-termination --check`（`b1f5ec09…`）全通过。经调度器 `run --label 240G-r4-plugin-npmtest` 完整插件 `npm test` exit 0：server **358/358 pass**（302,562.25ms）、`test:ui-structure` **56/56 pass**（10,509.27ms）、真实浏览器 `verify:ui` **18/18 pass**（17,571.26ms）、均 0 fail；完整根 `npm test`：首轮 attempt1（`240G-r4-root-npmtest`）与插件全量并发抢占用时出现无关既有 EN-E1 Windows cmd 超时树终止用例失败（日志保留 `attempt1-fail-root-full-npm-test-concurrent-load.log`），单文件定向复现 `attempt2-repro-fix4-evolve-proc-tree.log` 6 pass / 4 skipped / 0 fail；待并发插件全量释放后经调度器 `run --label 240G-r4-root-npmtest-attempt2` 重跑完整根 **exit 0**：并行 **846 tests / 841 pass / 5 skipped / 0 fail**（1,700,824.83ms）+ serial **52/52 pass**（210,357.41ms），合计 **898 tests / 893 pass / 0 fail / 5 skipped**（`green4-root-full-npm-test-attempt2.log`）。同步更新 `paseo-plugin/REQUIREMENTS.md` REQ-27（28 条绑定）与需求变更记录。

- 派单 240-G-r3（R100）终审 6 项一轮精准根治（先红后绿；在 `1243c54` 之上追加 `dev` 本地提交并推送 `origin/dev`，不改 main、不打 tag、不发版、不改版本号、不动线上插件；证据 `artifacts/self-check-240/evidence-240-G/r3/`、报告 `artifacts/self-check-240/report-240-G.md`，均不入 Git）：
  - **必修-1 D4 占位符豁免绕过**：`paseo-plugin/server/core-lifecycle.ts` 删除未锚定 `EMBEDDED_URL_PLACEHOLDER.test(raw)` 子串豁免，改为锚定整 token 受信任已脱敏形状 `TRUSTED_REDACTED_URL_TOKEN`（`scheme:[\/\\]*MARK(@host)?[/?#…]`，不含 tab/CR/LF，MARK 仅限已知占位符）；路径/查询/片段含 `[REDACTED]`/`[邮箱已隐藏]`/`[REDACTED:…]`/`[redacted]` 但仍有原始 userinfo/控制间隙的 URL（如 `https://CANARYUSER\t:CANARYPASS@host/…/[REDACTED]`、`https:CANARYUSER:CANARYPASS@host/…/[邮箱已隐藏]`）正常进入清洗并清空 username/password/search/hash，零 `CANARY` 残留且幂等；同步修正 `trailingUrlSuffix` 不再把占位符闭合 `]` 误剥为句末标点（查询 `?next=[REDACTED]` 不再多出 `]`）。清洗经 `new URL().href` 规范化时非 ASCII 路径占位符会按既有 URL 规范化百分号编码，属正常清洗输出。
  - **修复引入 R1 D4 跨换行误吞并**：`lineBreakContinuesUserinfo` 收紧——下一行以 `@` 开头一律不续接；前段已有 `@`/`]`/圆点闭合 host 或 `:数字` 端口不续接；续行 `:数字@…` 不视为 userinfo；仅前段仍处于未闭合凭据结构（`user:\npass@host`、`user\n:pass@host`、`user:partial\nrest@host`、`ssh://user\n:pass@host`）且无完整 host/path 时才受限续扫。`https://github.com\n@alice`、`https://github.com:443\n@alice`、`ssh://git@github.com\n@alice`、`http/ws/wss/ftp://github.com\n@alice`、`https://github.com\r\n@alice`、`https://github.com\n:80@example.com`、`ssh://git@github.com\nuser@example.com` 等 15 条普通正例不再被合并改写：URL 行逐字节保留（含 `ssh://git@github.com` 传输用户名；仅用户名无密码/查询/片段的 ssh/git URL 在共享漏斗前以私有区标记保护 `username@`、漏斗后精确恢复，内部/私网主机网络遮蔽与路径脱敏仍生效）；独立下一行邮箱仍按既有契约遮为 `[邮箱已隐藏]`，CRLF 仍按既有行为归一为 LF；真实跨行凭据 `https://CANARYUSER\n:CANARYPASS@…` 等仍清洗。
  - **必修-2 / 必修-3 D5 多 `@` 与非 special 控制间隙**：`src/utils/secret-patterns.ts` 保留导出 `URL_USERINFO_RE`（`gi` 直接匹配视图，scheme/分隔/多 `@` 已扩展）并新增 authority 扫描 `findUrlCredentialSpans`/`containsUrlCredential`/`redactUrlCredentials`：按 WHATWG 以 authority 内最后一个 `@` 划分 userinfo/host、userinfo 内第一个 `:` 划分用户名/密码，用户名与密码均可含单个/连续 `@`，只遮完整密码并规范输出（如 `https://user:CANARYP@SS240G@localhost/…` → `https://user:<label>@localhost/…`，`https://user@name:CANARYPASS240G@…` → `https://user@name:<label>@…`，`@@`/`@@@` 连续形式同理）；任意合法 scheme 字母之间、冒号后及非 special hierarchical scheme 的 `/` 与 `/` 之间允许 tab/LF/CR 间隙，覆盖 `ssh:\t//`、`git+ssh:/\n/`、`ssh+git:\r//`、`SSH+Git:\t/\n/`、`ss\nh://` 与大小写变体。`redactSecretTokens`、`containsSecretToken`、`src/pack/lint-shared.ts`（改用 `containsUrlCredential`，不再从单正则派生）与 `src/collect/redactor.ts` 全链路一致；普通无凭据/多行文本、无密码 `https://user@name@host` 与正文邮箱不误改。
  - **S1 `xox[a-z]-` 与子标签预检**：`src/pack/push-check.ts` `SUSPECTED_CREDENTIAL_HOST_PREFIX` 将 `xox[baprs]-` 扩展为 `xox[a-z]-`（覆盖 XOXC/XOXD/XOXE/XOXZ 等全部字母变体，ASCII 大小写不敏感），`hasSuspectedCredentialHostPrefix` 对主机内每个 `.` 或 `-` 边界后的子串重复同一预检（`evil.AKIAios…`、`evilevil-AKIAios…`、`edge-xoxc-…`、`svc.GlPat-…`、`CI.AIza…` 等均 fail-closed，SCP `remoteDisplay` 固定 `***`、guidance 通用回退）；`github.com`/`gitlab.internal`/`localhost`/`api.github.com`/`my-sketch.example.com`/`desk-prod.example.com` 仍正常命名。
  - **S2 D1 异常回退 fail-closed**：`paseo-plugin/shared/sync-model.ts` 的 `unparseablePrivateRuleUrl` 在 `new URL` 抛错时，对 special scheme 原始剩余串同时含 `:` 与 `@` 的畸形串保守返回 `true`（`https://user:PASS\@example.invalid/org/rules.git`、http/大写/多反斜杠变体均拒绝，规则设置仅可能进行无 URL 的 `config --capabilities` 探测，零凭证进 argv；无 `@` 的纯非法端口串仍交下游校验）。
  - **D3 禁区**：未改 `src/generated/private-text-redaction.ts`、`paseo-plugin/shared/private-text-redaction.ts` 与 560 共享向量；相对 `1243c54` 两文件 `git diff --exit-code` 均 0（`8d87cd82…` 冻结），通用母版规则仍归 R98，不夸大本仓单侧能力。执行期间顶层 `scripts/templates/private-text-redaction.ts` 被并发 R98 会话更新（190,312 B / SHA-256 `28e5cc78…`），因此最终 `sync-gates --check --repos agent-evolver` 报本仓冻结母版相对该新草稿 drift；按 D3 禁区未执行 `--apply`、未改母版/生成件/向量，r3 要求的两项根 `--check`（本仓生成件与仓内冻结母版）仍 PASS。
  - **先红后绿与验收**：旧 `1243c54` 上根 `test/fix240g-r3-url-hardening.test.ts` **3 tests / 0 pass / 3 fail**（多 `@` 只遮 `CANARYP` 漏 `@SS240G`；`ssh:\t//` 漏检；lint 漏报）；插件 `tests/fix240g-r3-clean-detail-url.test.ts` **2 / 0 / 2**（占位符路径绕过泄漏 `CANARYUSER`；`https://github.com\n@alice` 被改写 `https://alice/`）；根 `test/push-check.test.ts --test-name-pattern "240-G-r3"` **1 / 0 / 1**（`XOXC-…` 原样进入 remoteDisplay）；插件 `tests/private-rule-url.test.ts` **4 / 3 pass / 1 fail**（`user:PASS\@host` 返回 false）；插件 `tests/sync-model.test.ts --test-name-pattern "240-G-r3"` **1 / 0 / 1**（畸形凭证 URL 未被拒绝）。修复后根定向相关 74/74、根 `test/push-check.test.ts` 全文件 23/23、插件相关 71/71；根/插件 `typecheck`、插件 `build:check`（host=0.22.4 installedSdk=0.22.4；UI contract 25 files clean）、`check-host-compile --managed-install`、`check-requirements`、`check-docs`、`check-log-sanitize`、根 `sync-shared-redaction --check`（`8d87cd82…`）/`sync-tree-termination --check`（`b1f5ec09…`）全部通过（r3 派单静态门禁清单不含 `sync-gates --check`；该命令因 R98 并发更新顶层草稿的漂移见 D3 禁区说明，非本仓改动所致）。经调度器 `run --label 240G-r3-plugin-npmtest` 完整插件 `npm test` exit 0：server **355/355 pass**、`test:ui-structure` **56/56 pass**、真实浏览器 `verify:ui` **18/18 pass**、0 fail；完整根 `npm test`（调度器 `run --label 240G-r3-root-npmtest`）exit 0：并行 **843 tests / 838 pass / 5 skipped / 0 fail**（1,726,460.51ms）+ serial **52/52 pass**（235,602.55ms），合计 895 tests、890 pass、0 fail、5 skipped。同步更新 `paseo-plugin/REQUIREMENTS.md` REQ-27（22 条绑定）与需求变更记录。

- 派单 240-G（R100）畸形网址主机名校验根治与同族横扫（先红后绿；仅 `dev` 本地提交，不推送、不发版、不打 tag、不改版本号、不安装/重载线上插件；证据 `artifacts/self-check-240/evidence-240-G/`、报告 `artifacts/self-check-240/report-240-G.md`，均不入 Git）：
  - **根因（`AE-240E3-01`）**：`src/pack/push-check.ts` 的 `originalUrlHostToken` 用正则截取 authority 并取原始串最后一个 `@` 之后部分，未按 WHATWG 去除 tab/LF/CR 与首尾控制字符，也未把反斜杠当作斜杠结束 special scheme 的 authority。`https://AKIAIOSFODNN7EXAMPLE\@github.com/org/repo.git` 被旧逻辑提取为 `github.com`，但 `new URL().hostname` 实际是大小写折叠后的 `akiaiosfodnn7example`，绕过大小写敏感的共享凭据语义闸后写入用户可见 guidance。
  - **修复**：`originalUrlHostToken` 先按解析器口径去首尾 C0/空格与全部 ASCII tab/LF/CR，再以首个 `/`、`\`、`?`、`#` 界定 authority，取最后一个 `@` 之后部分；方括号 IPv6 保留 `[addr]`（其后仅允许空或 `:端口`），普通主机仅剥最后一个冒号后的纯数字端口（可为空），其余畸形返回 `null`。`extractHost` 要求保留大小写的原始主机与 `new URL().hostname` 仅差大小写，且两者都通过既有 `isSafeScpHostToken` 结构+共享母版语义闸，否则返回 `null` 走既有通用回退；不写逐样例特判、不改共享母版/560 向量/版本号。
  - **同类横扫**：`paseo-plugin/shared/sync-model.ts` 的 `privateRuleUrl` 原同样直接正则切 authority/lastIndexOf。改为先去除解析器忽略的字节（防止 `ht\ttps://`、`https:\t//`、前导 `\u0001`/空格藏匿 scheme），special scheme 以 `/ \ ? #` 结束 authority、非特殊 `ssh` 不把反斜杠当结束符（`ssh://user:pass\@host` 实为带密码 URL），同时保留既有 https/http userinfo 与 ssh 仅密码视为私有、含 `?`/`#` 视为私有的语义。其余自查位置（`detectRemoteProtocol`、`redactRemoteText`/`scpRemote`、插件 `cleanDetail`、`rule-credentials.ts`、旧 `URL_USERINFO_RE`）均非 URL authority 双口径分歧，未改，清单见 REQUIREMENTS REQ-27。
  - **测试与门禁**：旧代码上根 `test/push-check.test.ts` **20 tests / 17 pass / 3 fail**（报告 one/two backslash 与带端口 ASIA 变体实例稳定复现小写凭据形主机进入 guidance；tab/LF/尾部控制字符与展开式 IPv6 边界同时红），重建后 **20/20 pass**；新增插件 `tests/private-rule-url.test.ts` 旧源码 **1 pass / 1 fail** → 修正后 **2/2 pass**；既有插件 `tests/sync-model.test.ts` **17/17 pass**。根/插件 `typecheck` 通过；插件 `build:check`、`check-host-compile --managed-install`、`check-requirements`（active=27 bindings=366）、`check-docs`（version=0.14.3）、`check-log-sanitize` 全部 PASS；根 `sync-shared-redaction --check`（`8d87cd82…`）、`sync-tree-termination --check`（`b1f5ec09…`）PASS。经调度器 `test-scheduler.mjs run --label 240G-ae-root-npmtest` 执行完整根 `npm test` exit 0：并行 **834 tests / 829 pass / 5 skipped / 0 fail** + serial **52/52 pass**；经调度器 `run --label 240G-ae-plugin-npmtest` 执行完整插件 `npm test` exit 0：server **348/348 pass**、`test:ui-structure` **56/56 pass**、真实浏览器 `verify:ui` **18/18 pass**。同步更新 `paseo-plugin/REQUIREMENTS.md` 新增 REQ-27 与 6 条测试绑定。

- 派单 240-G-r2（R100）独立审查存量同类 WHATWG URL 解析绕过集中根治（先红后绿；在 `4055d8a` 之上追加 `dev` 本地提交并推送 `origin/dev`，不改 main、不打 tag、不发版、不改版本号、不动线上插件；证据 `artifacts/self-check-240/evidence-240-G/r2/`、报告 `artifacts/self-check-240/report-240-G.md`，均不入 Git）：
  - **D1 `privateRuleUrl`（必修）**：`paseo-plugin/shared/sync-model.ts` 删除 `includes("://")` 早退，先做 WHATWG 去首尾 C0/空格与全局 tab/LF/CR；对带 scheme 冒号输入优先 `new URL(input)`，按 `username/password/search/hash` 与原始 `?/#` 判定（ssh 仅传输用户名仍允许，其余任意 userinfo 或查询/片段为私有），解析抛出时由明确 authority 兜底 fail-closed。special scheme `http/https/ws/wss/ftp/file` 冒号后 0/1/2/多 `/` 或 `\` 的 `https:user:pass@host`、`https:/…`、`https:///…`、`https:\\\\…`、`https://\…` 等带凭证/查询/片段全部判私有；`rule-settings` 现有门控在转发 CLI 前拒绝，修复后拒绝请求仅可能出现不带 URL 的 `config --capabilities` 探测，零凭证进入子进程 argv。
  - **D2 `validateRuleAddress`（必修）**：`src/pack/rule-credentials.ts` 删除 `source.includes("://")` 开关，控制字符仍拒绝；对去首尾 C0/空格后匹配 `^[A-Za-z][A-Za-z0-9+.-]*:` 的绝对 URL 形态统一 `new URL` 校验凭证、查询、片段、协议白名单与非法端口；Windows 盘符本地路径 `C:\…`/`D:/…` 及明确非 URL 的 `user@host:path` SCP 语法保持可用。`https:user:pass@…`、`https:/…`、多斜杠/反斜杠带凭证或 `?/#`、非法协议全部拒绝；尝试 1 曾因未豁免 Windows 盘符路径导致根全量 SY-05/SY-08 失败，补 `windowsDrivePath` 豁免后定向复测 3/3 绿、全量重跑全绿（失败日志保留）。
  - **D4 `cleanDetail`（必修）**：`paseo-plugin/server/core-lifecycle.ts` 在共享脱敏漏斗前新增 URL 定位/清洗前置步骤，识别 WHATWG special scheme 零/单/多 `/` 或 `\`、scheme/分隔与 userinfo 内被 tab/CR/LF 切开的用户名/密码、含 `!` 等标点密码及非规范 query/fragment；可解析时清空 `username/password/search/hash` 输出规范化 `scheme://host/path`，解析失败 fail-closed `[来源地址]`，已遮占位符原样保留维持幂等，普通无凭据 URL 与真实换行不被吞并。`CANARYUSER`/`CANARYPASS` 等哨兵在 `cleanDetail`/`cleanBridgeDetail` 全部零残留。
  - **D5 URL 凭据契约与 lint 共用路径（必修）**：`src/utils/secret-patterns.ts` 重写 `URL_USERINFO_RE`（`gi`，按 WHATWG 控制字符间隙与 special scheme 任意 `/`、`\` 分隔构造），`redactSecretTokens` 将 special scheme 前缀规范化为 `scheme://username:<label>@`、去切分控制且只遮密码，`containsSecretToken` 及 `src/pack/lint-shared.ts` 派生非全局校验、`src/collect/redactor.ts` 全路径拦截 `https:user:PASS@…`/`https:/…`/`https:///…`/`https:\\\\…`/userinfo 内 tab/LF/CR/`PASS!` 等标点密码，普通 `https://user@host` 与正文不误报。
  - **S1 疑似凭据前缀预检（建议）**：`src/pack/push-check.ts` `isSafeScpHostToken` 在结构校验后增加 ASCII 大小写不敏感前缀闸（`AKIA`/`ASIA`/`AIza`/`gh[pousr]_`/`github_pat_`/`glpat-`/`sk-`/`xox[baprs]-`/`xapp-`/`eyj`），`https://AKIAiosfodnn7example/…`、`ssh://SK-PROJ-…` 不再进入 guidance，`git@SK-PROJ-…:` 等 SCP `remoteDisplay` 固定 `***`；正常主机仍可命名。
  - **S2 `detectRemoteProtocol`（建议）**：`detectRemoteProtocol`/`extractHost` 先做 WHATWG 预处理并识别已知 special scheme；仅规范 `https?://host` 映射 `https`，`https:host`/`https:/host`/`https:///host`/`https:\\\\host`/`https://\host` 等异常形态及 ws/wss/ftp 明确 `other` 且 `host=null`，不再把 `https` 当 SCP 主机名；`ssh://`、`user@host:path` 仍 ssh，`file:` 归 local，scheme 内控制字符正常预处理。
  - **D3 边界**：按派单绝不手改共享脱敏母版，`src/generated/private-text-redaction.ts` 与 `paseo-plugin/shared/private-text-redaction.ts` 相对 `4055d8a` 零改动（仍 `8d87cd82…` 冻结）；共享母版通用 URL/邮箱/路径规则由 R98 权威草稿统一升级，本仓不夸大单侧保证；`paseo-plugin/REQUIREMENTS.md` REQ-27 已同步修订并注明 D3 归属。
  - **先红后绿与验收**：旧 `4055d8a` 上根 `test/fix240g-r2-url-hardening.test.ts` **3 tests / 0 pass / 3 fail**、根 `test/push-check.test.ts --test-name-pattern "240-G-r2"` **2 / 0 / 2**、插件 `tests/private-rule-url.test.ts` **3 / 2 pass / 1 fail**、插件 `tests/sync-model.test.ts --test-name-pattern "240-G-r2"` **1 / 0 / 1**、插件 `tests/fix240g-r2-clean-detail-url.test.ts` **1 / 0 / 1**；修复后根定向 push-check **22/22**、D2/D5 **3/3**、既有相关 43 tests（42 pass + 1 平台跳过）、lint/tool-library **43/43**；插件 D1 纯函数 **3/3**、sync-model **18/18**、D4 **1/1**、既有相关脱敏 **49/49**。根/插件 `typecheck`、`build:check`、`check-host-compile --managed-install`、`check-requirements`（active=27 bindings=374）、`check-docs`、`check-log-sanitize`、`sync-gates --check`、根 `sync-shared-redaction --check`（`8d87cd82…`）/`sync-tree-termination --check`（`b1f5ec09…`）全部 PASS。经调度器 `run --label 240G-r2-root-npmtest-attempt2` 完整根 `npm test` exit 0：并行 **839 tests / 834 pass / 5 skipped / 0 fail**（1,776,585.66ms）+ serial **52/52 pass**（217,828.86ms）；经调度器 `run --label 240G-r2-plugin-npmtest` 完整插件 `npm test` exit 0：server **351/351 pass**、`test:ui-structure` **56/56 pass**、真实浏览器 `verify:ui` **18/18 pass**、0 fail。同步更新 REQ-27（14 条绑定）与需求变更记录，未改共享母版/向量/版本号/线上插件。

## v0.14.3（2026-12-25）

- 派单 258-A（R76+R85）终审权威共享脱敏母版同步、两处母版回归关闭与 v0.14.3 正式发版（仅 `agent-evolver`，根/插件统一升至 `0.14.3`；证据 `artifacts/self-check-204/redesign-229/release-ae-v0.14.3/`，不入 Git）：
  - **精准同步终审权威母版**：在 `paseo-plugins-repos` 仅执行 `node scripts/sync-gates.mjs --apply --repos agent-evolver` 与 `--check --repos agent-evolver`；`paseo-plugin/shared/private-text-redaction.ts` SHA-256 `8d87cd8229261e8ac6f418ca1302c677956d0cc1e108b0af4896ad2806face6a`（140,098 B / 2,980 行），共享向量仍 `dcb110af…`/560 条，仓级 check PASS / 0 violations。此前验证期中间母版 `f4a21091…` 未在 AE 发版，现由正式晋升的 `8d87cd82…` 取代；顶层 `scripts/` 模板/向量与其他 9 仓未触碰。
  - **重建与独立回归锁定**：根 `npm run build` 从插件冻结母版重建 `src/generated/private-text-redaction.ts` 与 `dist/`，`sync-shared-redaction --check`（`8d87cd82…`）与 `sync-tree-termination --check`（`b1f5ec09…`）均 PASS。首轮 `[修复引入-1]` 裸多 hextet 私网 IPv6 紧邻 `@` 继续整段遮罩且二遍幂等（根 `<EMAIL>`/`<email>`，插件 `[来源地址]`，`alice@example.com:8080` 根出口仍保留端口）；新增终审 `8d87` 两处回归锁定：JSON 转义 Windows 路径 `{"path":"D:\\Users\\bob\\secret.txt"}` 在根 CLI/公开回滚/插件分别遮为 `{"path":"<HOME>"}`/`{"path":"<path>"}`/`{"path":"<HOME>"}`，零 `D:`、`Users`、`bob`、`secret.txt` 及反斜杠残留；`PGPASSWORD=…` 单/双引号、长前缀/长后缀截断窗口与二遍幂等均整值遮罩、不回退泄漏原值。根/插件 `fix228a-ae-redaction.test.ts` 回归新增并绑定 REQ-26。
  - **零绕过发版**：重型全量与发版经统一测试调度器 `test-scheduler.mjs run --label ae-release-v0.14.3` 执行 `node scripts/release.mjs 0.14.3`，禁止 `--skip-checks`/`--no-verify`；由发布脚本完成根/插件版本与清单/lockfile/version.ts 推进、全量单测/UI/真实浏览器/门禁并原子发布 `v0.14.3`，随后仅一次 `paseo plugin update agent-evolver --yes` 升级公司-pc 并回读运行/日志。未改 `main` 历史、未重启 daemon、未安装重载其他插件。

- 派单 246-R85 归零复审 r2 唯一残留必修修复（AE 自身 `必修=0`；仅 `src/pack/push-check.ts` 生产加固、根/插件回归与文档；版本保持根/插件 `0.14.2`，未发版、未改 main/tag、未安装重载；证据 `artifacts/self-check-204/redesign-229/impl-229-2/evidence/r85-fix-r2/`，不入 Git）：
  - **共享母版语义凭据闸**：`isSafeScpHostToken` 在原有 ASCII LDH 主机/标准 IPv4/合法方括号 IPv6 结构校验通过后，追加唯一权威 `redactPrivateText(candidate,{mode:"all",placeholder:"***",homePlaceholder:"***",credentialPlaceholder:"***",redactEmails:true,emailPlaceholder:"***"})`（不开启 `network`），仅返回值严格等于 candidate 才判安全；不写仓库本地凭据正则。`AKIAIOSFODNN7EXAMPLE`、`ASIAIOSFODNN7EXAMPLE`、`glpat-…`、`sk-proj-abcdef1234567890`、`xoxb-123456789012-abcdefghij`、`AIzaSyA1234567890abcdefghijklmnopqrstu` 及共享已知 `ghp_…`/JWT 全部拦截，根 `redactRemoteText` 返回 `***`，readiness 的 `remoteDisplay/detail/guidance` 与插件 `cleanBridgeDetail` 端到端零泄漏。
  - **URL host 原始大小写校验**：WHATWG URL hostname 会小写化 ASCII 主机而 AWS `AKIA…/ASIA…` 规则大小写敏感，`extractHost` 对 URL 同时校验原始 authority host（保留大小写）与规范化 host，均通过才可进入 guidance；`https://AKIAIOSFODNN7EXAMPLE/org/repo.git` 不再将 lowercase 主机写入 guidance，`remoteDisplay` 由共享通用脱敏为 `https://***/org/repo.git`。
  - **正例与先红后绿**：`github.com`、`gitlab.internal`、`build-01.example-corp.test`、`192.168.1.10`、`[2001:db8::1]`、`localhost` 在 SCP/URL 根函数与 URL guidance 保持可读；插件桥接仅按既有声明式网络策略遮内网域名。修复前新增 R2 四根/插件回归 4 fail（AKIA 等原样穿透、URL guidance 泄漏 lowercase host），修复后根 push-check + 插件 SCP 18/18 pass。REQUIREMENTS 新增 REQ-25 并绑定；未改共享母版/560 向量、未运行 `sync-gates --apply`。

- 派单 246-R85 家-pc 完整全量实时同步修正（仅根测试夹具/期望；不改生产代码、共享脱敏母版或版本，根/插件保持 `0.14.2`；证据 `artifacts/self-check-204/redesign-229/impl-229-2/evidence/full-sync-fix/`，不入 Git）：
  - **PK-F7（`test/fix4-project-safety.test.ts`）**：核实 229-1「路径先于 network」下无引号空格 Windows 路径会把后续 `at 10.1.2.3` 一并吞入单个 `<path>`（零泄漏）；保留相邻原输入回滚摘要精确为 `regression <redacted> leaked by <email> from <path>` 的零泄漏回归，同时改用真实硬边界分号 `secret; at 10.1.2.3` 经项目回滚写 manifest 的端到端输入，独立断言 `<path>` 与 `<ip>` 均出现且原值零残留（实测逗号/句号不中止该路径扫描，故不作无效分隔）。
  - **`test/project-evolution.test.ts` / PK-F7/F8 夹具环境无关**：公司-pc 正常环境复跑 `project-evolution` 10/10、`fix4-project-safety` 5/5 全绿（公司未能自然复现家-pc 5 处）；用非规范大小写 TEMP 别名模拟路径别名后复现 `one collection`/`review mode` 的 `project.rootPath` 不一致（进而使 collector 源路径无法剥离并在新母版下成 `Inspect <HOME>`）。根因是测试夹具用 `fs.realpathSync` 保留调用方大小写/8.3 短名，而生产 `enableProject` 注册 `fs.realpathSync.native` 规范长名；将两测试夹具临时目录/项目根统一为 native 规范路径（不改生产代码），正常与别名模拟环境均 **15/15 pass**。

- 派单 246-R85 独立审查修复（AE 自身必修 2 项 + 建议加固；版本保持根/插件 `0.14.2`，未发版、未改 main/tag、未安装重载插件；证据 `artifacts/self-check-204/redesign-229/impl-229-2/evidence/r85-fix/`，不入 Git）：
  - **[必修-1] SCP 主机 token 严格安全校验**：`src/pack/push-check.ts` 仅当捕获值严格为 ASCII LDH 主机名/标签（≤253，标签1–63）、标准无前导零点分 IPv4 或合法 `[IPv6]` 字面量（`node:net isIP===6`）时返回主机；`?`、`#`、`%`、`=`、`/`、反斜杠、下划线、凭据形 host、坏标签/IP/伪 IPv6 统一隐藏为固定 `***`。`extractHost` guidance 路径复用同一校验，恶意宿主不再进入 remoteDisplay/detail/guidance；根函数与插件 `cleanBridgeDetail` 端到端对抗回归已补。
  - **[必修-2] 根 Worker Unconfirmed 立即落盘**：`src/utils/proc.ts` 唯一异步驱动兑现 `ok:false` 且无 `pendingResult`（根仍存活、永不 close）时，按首次停止原因立即合成原触发错误（超时 ETIMEDOUT、取消 ABORT_ERR/AbortError、溢出 ENOBUFS，保留部分 stdout/stderr），附 `terminationUnconfirmed:true`/`terminationReason` 并 finalize；不再多等 60s 或无 timeout 永久阻塞，迟到 close/error 不二次落盘。真实 worker VM 以 deferred `terminateAsync` + 子进程不 close 先红后绿。
  - **建议加固**：规范源 `tree-termination.ts` 严格校验 `ps stat` 词法与真实日历，非法/归一化行整表 null（非法 Z* 不获僵尸豁免）；构造/请求停止/同步异步/Windows 驱动统一拒绝非整数、≤1、自身 PID/PGID 根且不发信号；真实驱动直测自建短命 Node 子进程；根 VM 验证 worker publishTargets 64 项上限/sticky overflow；新增 `relayTerminationFailure` 锁住中继不完整绝不报成功。
  - **范围遵守**：[修复引入-1] `alice@fd12:3456:789a::1` 根因在共享母版邮箱/网络阶段交互，本轮未在 AE 加 regex 或私改母版，不由本提交宣称已修，待主控统一母版根治后同步并补回归。未运行 `sync-gates --apply`；顶层共享母版/560 向量保持冻结（插件母版 SHA-256 仍 `70c3f6ab…`）。REQUIREMENTS 新增 REQ-24 并绑定回归；全量留待推送 dev 后分流执行。

- 派单 229（R85 唯一进程树终止接入 + 最终 229-1 脱敏母版 560 向量/声明式网络脱敏；正常提交并推送 `origin/dev`，根/插件版本保持 `0.14.2`，不发版、不改 main/tag、不安装重载插件；证据 `artifacts/self-check-204/redesign-229/impl-229-2/evidence/` 与 `.../stage2/`，不入 Git）：
  - **唯一进程树终止（229-2）**：新增唯一手写规范源 `paseo-plugin/shared/tree-termination.ts`（纯 `TreeTermination` 引擎＋异步驱动 `terminateAsync`＋仅主线程兜底 `terminateSync`；r3：`Z*` 不算活、±2000ms 身份、150ms 轮询/1500ms 宽限/1000ms 确认且截止当轮重读、根退但 `pgid===rootPid` 成员仍作种子、非空坏行整表 null、只追加集合；共享文件经 Node≥24 `process.getBuiltinModule` 惰性取内建以通过宿主编译）。`scripts/sync-tree-termination.mjs` 生成 `src/generated/tree-termination.ts` 并接 build/typecheck/`--check`；根 worker 与插件 `runCli`/`childOutput` 统一 `terminateAsync`，主线程失联兜底用同一引擎，三入口显式未确认；删除 `src/utils/posix-tree.ts` 与旧 `killTree`/`stopTree`/`posixTreeAlive`/重复 `taskkill`。
  - **精准同步与重建（229-1）**：仅在 `paseo-plugins-repos` 执行 `node scripts/sync-gates.mjs --apply --repos agent-evolver`；插件 `shared/private-text-redaction.ts` SHA-256 `70c3f6abe7fc12ebbf4ea32269afcc7ed1c73404fdad4809de2a7cce48f0ba8f`（1,689 行/76,101 B），向量 `dcb110af748cc42c63794c2e4fc6e9cf71c2c0580aa26a21a2a2e4971685524d`（560 条）；根 `npm run build` 重建两份 generated 与 `dist/`，两套同步 `--check` PASS。共享母版 U1 固定闭集、U2/P2 仅放行合法包坐标、PEM 整块及安全 `maxLength` cap；保留全部隐私断言（旧 32 条与 U2 冲突的仅归档为 `supersededMustNotContain`）。
  - **AE 声明式网络与 SCP（U7）**：删除根 `src/utils/private-network.ts` 与插件 `shared/private-network.ts`；`src/utils/safe-error-text.ts`、`paseo-plugin/server/core-lifecycle.ts`、`src/pack/publish.ts` 改为单次共享母版调用并显式声明 `network`（内网域/私网 IPv4/IPv6），删除本地 PEM 预替换、手工网络前后拼接与 `slice+…` 手切；正常失败原因/占位/幂等保持。`src/pack/push-check.ts` SCP 改专用结构化格式化，仅显示主机 token，不再输出 `***@github.com:<path>`。
  - **测试、文档与边界**：更新根/插件脱敏、回滚、push-check、插件桥接与阶段一夹具（移除冗余 `shared/private-network.ts` 拷贝项），计数/标题 487→560，隐私 `mustNotContain` 未删减或弱化；新增 `fix229b-tree-termination` 根/插件与更新 `REQUIREMENTS.md`（REQ-23、旧绑定迁移）、`OVERVIEW.md`。U6：旧 collector `src/collect/redactor.ts`/`src/utils/secret-patterns.ts` 保留独立实现待办。四条已知边界：`alice%40example.com`、全角 `＠`、`alice(comment)@example.com`、`alice@10.0.0`。定向门禁全绿；完整全量留待推 `dev` 后分流到家-pc/笔记本执行。

- 派单 228-A 阶段二（228-M 母版精准同步至 487 向量、IPv6 域字面量邮箱边界、PEM 整块端到端回归；两仓普通提交并推送 `origin dev`，版本保持根/插件 `0.14.2`、不安装重载插件；证据 `artifacts/self-check-204/fix-228a/report-228a-stage2.md`，不入 Git）：
  - **IPv6 域字面量边界**：根 `src/utils/private-network.ts` 与插件 `shared/private-network.ts` 的 `isEmailAdjacent` 正则改为 `/@(?:\[(?:IPv6:)?|(?:[A-Za-z0-9_-]+\.)*)$/i`，覆盖 `alice@[IPv6:fe80::1]`、`alice@[IPv6:fc00::1]` 等带标签 IPv6 域字面量，避免 `publish.ts` 预跑守卫破坏邮箱整封遮蔽。旧谓词对 `alice@[IPv6:fe80::1]` 返回 false（红，1 fail）→新谓词及既有内网域/IPv4 形态通过（绿）；`sanitizePublicRollbackReason` 新增两例回归均整封 `<email>`，插件 `cleanBridgeDetail` 同步覆盖；精确说明：旧版共享 IPv6 候选 lookbehind 未在 `IPv6:` 标签内命中，旧输出层原本已整封，本次红基线在边界谓词而非输出泄漏。
  - **精准同步与重建**：仅执行 `node scripts/sync-gates.mjs --apply --repos agent-evolver,antigravity-accounts`（exit 0，只写两仓，不改顶层 `scripts/` 或其他 8 仓）：AE `paseo-plugin/shared/private-text-redaction.ts` 与夹具更新至 228-M（模板 SHA-256 `13a1fb2628dffe8560e439c0331f41fac309b2d61801c3f612d5d7a80b76587e`，103810B；向量 `a494b1f3b19b2a2e1f578bc606237b9482c13d98a497c1cb6b6255358661255a`，133830B，475→487 条新增 12 条 `d228m-*`）。根 `npm run build` 经 `scripts/sync-shared-redaction.mjs` 重建 `src/generated/private-text-redaction.ts`（`a50b0400…`）与 `dist/`，`sync-shared-redaction.mjs --check` PASS。
  - **228-M 端到端 PEM 回归**：新增根 `test/fix228a-ae-pem-e2e.test.ts` 2 条与插件 `tests/fix228a-ae-pem-e2e.test.ts` 2 条，全部使用合成 RSA PEM（闭合块含 12 字 `<32` 末行 `LU07IE5PVCA=`；未闭合截断块后接非 PEM 诊断）。真实 `dist/cli.js` 顶层未知命令 catch 输出 `failed to load key: [REDACTED]\ntrailing diagnostic kept` 与 `upload interrupted: [REDACTED]`（保留 `[exit status 1] trailing diagnostic kept`）；真实 `createCliContext(...).warn` 两条告警各整块单个 `[REDACTED]`；插件真实 `cleanBridgeDetail` 对闭合块输出 `failed to load key: [REDACTED]\ntrailing diagnostic kept`、对未闭合块输出 `upload interrupted: [REDACTED]\n[exit status 1] trailing diagnostic kept`，全部幂等且零 BEGIN/END/PRIVATE KEY/体行/末行片段泄漏。
  - **475→487 硬编码维护（只改计数/标题/注释）**：`tests/d144-redaction.test.ts` 标题与 `vectors.length` 断言 475→487（消息改为 228-M 冻结向量集，注释补 `487 at 228-M`，全量 mustNotContain/mustContain/幂等断言保留）；`tests/fix137c-r3-path-vectors.test.ts` 夹具长度断言 475→487（标题不含计数，前 20 条截断边界断言保留）；`tests/fix218a-ae-email-redaction.test.ts` 与根 `test/fix218a-root-cli-redaction.test.ts` 注释/标题更新为 `487-vector 228-M master`（精确输出/幂等/零泄漏断言保留）；`REQUIREMENTS.md` 全部 active 绑定同步更新，历史 475 记录保留历史。
  - **受影响测试夹具**：阶段一新增插件运行时模块 `shared/private-network.ts` 由 `server/core-lifecycle.ts` 静态导入；`tests/evolver-bridge.test.ts` 的 `standaloneLifecycle` 临时插件副本显式复制清单漏列该文件，导致 10 条桥接/卸载/升级用例 `ERR_MODULE_NOT_FOUND`（产品 `package.json.files` 含整个 `shared/`，`build:check`/`managed-install` 已真实编译通过）。在夹具清单补入 `shared/private-network.ts` 后 `evolver-bridge.test.ts` 定向 104/104 pass，未改产品逻辑或断言。
  - **验证口径**：根全量 `npm test` 在最终代码上完成（并行 815 tests / 810 pass / 0 fail / 5 skipped + serial 52/52 pass，`stage2-full-ae-root-npm-test.log`）；按主控调整取消本单排队中的 AE 插件全量（只结束自建进程树），故 AE 插件全量（含 `test:ui-structure` 与完整 `verify:ui` 套件）未在最终内容上跑完，留待 229 重写/发版前必跑。最终定向门禁、受影响测试与 `verify:ui` 18/18 均 0 失败，详见 `artifacts/self-check-204/fix-228a/report-228a-stage2.md`。
  - **文档**：`paseo-plugin/REQUIREMENTS.md` 新增 REQ-21、清除阶段一 PEM 暂留说明并更新绑定；`paseo-plugin/OVERVIEW.md` 现时态更新为 228-M/487 与 PEM 整块已生效；本文件新增阶段二条目并修正阶段一暂留措辞。

- 派单 228-A 阶段一（AE-R1 内网主机/IP 后置脱敏、AE-R2 公开回滚原因邮箱先遮、AE-R3 报告监听 poll 去重恢复、AE-R4 移动紧凑宿主真浏览器验收；阶段一仅改工作树，已随阶段二合并普通提交并推送 `origin dev`、不改版本号/不安装重载插件，证据 `artifacts/self-check-204/fix-228a/`，不入 Git）：
  - **AE-R1**：新增根 `src/utils/private-network.ts` 与插件 `shared/private-network.ts` 后置网络遮蔽 pass（`*.internal/.local/.corp/.lan` 多标签整个域、RFC1918 + 169.254/16 + 127/8 IPv4、fe80::/10 + fc00::/7 + ::1 IPv6，保留版本样数字）。根 `redactCliErrorText`（`cli.ts` 顶层 catch、`context.warn`、`syncer.ts` `emitWarnings`/告警、`prompts.ts` 未知信号告警统一出口）与插件 `cleanDetail`/`cleanBridgeDetail` 改为共享漏斗先整封遮邮箱（`alice@corp.internal`、`alice@sub.corp.internal`、`alice@[192.168.1.20]`、`alice@[10.0.0.7]` → `<EMAIL>`/`[邮箱已隐藏]`），再遮内网域名与私网地址，最后才应用 800/200 长度上限；不再出现 `alice@<host>` 半遮。PEM 整块脱敏核心由 228-M 在共享母版统一根治，阶段一未改母版副本；阶段二已精准同步 228-M 并在真实 `dist/cli.js` 顶层 catch、`context.warn` 与插件 `cleanDetail` 补齐闭合/未闭合块端到端验证（见上方阶段二条目）。
  - **AE-R2**：`src/pack/publish.ts` `sanitizePublicRollbackReason` 调整为先 PEM 整块 `<redacted>` 预遮蔽→共享漏斗前对非邮箱网络标识做边界守卫（邮箱相邻域/域字面量明确跳过）→共享 `redactPrivateText` 整封邮箱/凭据/路径→最后遮蔽剩余内网域名与私网 IP，杜绝 `alice@corp.internal`/`bob.smith@mail.corp`/`alice@[192.168.1.20]`/`alice@[10.0.0.7]` 泄露本地部；旧混合向量 `<email>/<path>/<ip>/<host>` 断言保持。横扫根/插件生产源码无其他“先遮内网域名/IP 再遮邮箱”出口。
  - **AE-R3**：`paseo-plugin/server/report-notifications.ts` 在无新报告/游标已被追平的干净扫描恢复分支清 `logged.poll`（仅 poll 键；`logged.watch` 保持仅健康 `bind()` 清空，`rate_limited` 不清）；poll 失败 → 干净扫描 → 新报告同错重记，修复前稳定吞掉（红）→修复后重记并保持持续同错去重（绿）。
  - **AE-R4**：`paseo-plugin/tests/ui-browser/browser-host.jsx` 按本机 Paseo 0.22.4 `app-dist` 实测语义补齐紧凑 `compact` 自适应 Modal 底抽屉（65% 初始限高、圆角顶/把手、宿主头部与宿主 ScrollView、安全区底部内边距 `max(0, safeAreaBottom - keyboardHeight)`、模拟软键盘内边距下只在键盘上方可用高度内延伸）与 `fixture.setSafeArea/setKeyboardInset`；保留全部桌面 1200×900 断言。`verify-ui.mjs` 新增 390×844 与 320×667 三条真浏览器移动用例：顶 Tab 不截断溢出并真实点击；长规则全文、展开技术细节的进化报告、注入长手册的工具经验库可在限高抽屉内滚动到达尾行；删除确认弹窗按钮与标签不裁切；模拟键盘 300/260px 下“添加项目”名称输入聚焦可见可写、路径输入后添加按钮可用（390 宽真实点击到达 fixture RPC）。同步 `paseo-plugin/REQUIREMENTS.md` 新增 REQ-20 并细化 REQ-04/REQ-06，`paseo-plugin/OVERVIEW.md` 更新移动紧凑布局与网络脱敏口径。

- 派单 224-A 阶段二（224-M 共享脱敏母版精准同步至 475 向量；仅提交并推送 `origin dev`，版本号保持根/插件 `0.14.2`；证据 `artifacts/self-check-204/fix-224a/stage2/`，不入 Git）：
  - 在 `paseo-plugins-repos` 执行 `node scripts/sync-gates.mjs --apply --repos agent-evolver,antigravity-accounts`，仅写两仓、顶层 `scripts/` 与母版本体未改：`paseo-plugin/shared/private-text-redaction.ts` 与 `paseo-plugin/tests/fixtures/path-redaction-vectors.json` 更新为 224-M（475 条，保留 217-M/220-M 组并新增 224-M 向量；模板 SHA-256 `615c3dcf769f8fb7aaf9472b0c93d21c8b6cdd598b8735f9b8ea9eeb2627d774`）。
  - 根 `npm run build`：`scripts/sync-shared-redaction.mjs` OK（同 SHA-256 → `src/generated/private-text-redaction.ts` + generated header）并 `tsc -p tsconfig.json` exit 0，`dist/` 重编；生成副本与插件母版同源。根 `src/generated/private-text-redaction.ts` 入库 diff。
  - 既有测试仅按新向量集更新计数/标题、未改行为断言：`paseo-plugin/tests/d144-redaction.test.ts`（444→475，全量逐条 mustNotContain/mustContain/幂等保留）、`fix137c-r3-path-vectors.test.ts`（夹具计数 475）、`fix218a-ae-email-redaction.test.ts` 与根 `test/fix218a-root-cli-redaction.test.ts`（220-M 回归更名 `220-M regressions under the 475-vector 224-M master`，精确输出/幂等/零泄漏断言保持）。插件定向（d144、fix137c-r3、fix218a-ae-email、fix215a-ae-email、fix207d-ae-email、fix224a-ae-stop-tree-snapshot-exit、fix220a-posix-escalation-union）35/35 pass；根定向（fix218a-root-cli-redaction、d144-shared-redaction、fix215a-root-cli-email-redaction、fix220a-ae-cli-init-warning、fix218a-ae-proc-tree-escalation）21/21 pass；证据 `targeted-AE-plugin-master-tests.log`、`targeted-AE-root-master-tests.log`。
  - 全套门禁（重生成与重型套件经 `artifacts/self-check-133/suite-lock.mjs` 排队）：根 `npm run typecheck` exit 0；插件 `npm run typecheck` exit 0；插件 `npm run build:check` PASS（host 0.22.4、UI 契约 clean）；插件 `node scripts/check-host-compile.mjs --managed-install` exit 0（`installedSdk=no-build managed-install=no-build`，清单未声明 build 步骤）；根全量 `npm test` exit 0——`npm run build`（sync-shared-redaction OK + tsc）+ `npm run typecheck` + 并行套件 **807 tests / 802 pass / 0 fail / 5 skipped**（既有平台条件跳过）+ serial 套件 **52/52 pass**；插件全量 `npm test` exit 0——server `tests/*.test.ts` **327/327 pass**、`test:ui-structure` **56/56 pass**、`verify:ui` 真实浏览器 **15/15 pass**；插件 `check-requirements.mjs` PASS `active=19 bindings=266`、`check-docs.mjs` PASS、`check-log-sanitize.mjs` PASS；`node scripts/sync-gates.mjs --check --repos agent-evolver,antigravity-accounts` exit 0（两仓 PASS、2 repo(s) aligned、0 violations）。全套日志在 `artifacts/self-check-204/fix-224a/stage2/`（不入 Git）。

- 派单 224-A 阶段一（AE-01 `stopTree` 全量快照退出确认；仅 dev 工作树、不提交/不推送，版本号保持根/插件 `0.14.2`；证据 `artifacts/self-check-204/fix-224a/agent-evolver/`，不入 Git）：
  - **根因**：`paseo-plugin/server/core-lifecycle.ts` 的 `stopTree` 仅在 `signalGroup(pid, 0)` 仍存活时才进入 SIGKILL 升级分支；根进程收到 SIGTERM 立即退出令根组清空后，整个升级块被跳过，首次快照中另立进程组的 detached 孙进程忽略 SIGTERM 仍存活，函数却正常 resolve。
  - **修法**：新增 `posixTreeAlive(pid, targets)` 对根 PID/PGID 及首次快照全部 PGID/PID 逐一探测（ps 不可用时回落根 PID/PGID）；SIGTERM 后在 1500ms 宽限内等待全部目标退出，全部及时退出立即返回（不额外等待、不发 SIGKILL）；仍有存活则 `rootAlive = pidAlive(pid)`，仅根存活才重扫，经 `resolvePosixEscalationTargets(rootAlive, rescan, targets)` 取“首次快照 ∪ 重扫”发 SIGKILL，再以该升级集合（含重扫新增目标）在 1000ms 内确认全部退出，否则抛 `LifecycleStopError`（消息改为“无法确认核心操作进程树 <pid> 已终止”）。
  - **行为级先红后绿**：新增 `paseo-plugin/tests/fix224a-ae-stop-tree-snapshot-exit.test.ts`，esbuild 内存打包真实 `server/core-lifecycle.ts`（仅追加导出 `stopTree`）并在虚拟 POSIX 进程表/虚拟时钟边界上真正执行生产函数。旧代码红基线 5 条中 3 红（根快退 + detached 孙忽略 SIGTERM：零 SIGKILL、孙仍存活即 resolve；孙慢退出 200ms：根组一空即提前返回；抗 SIGKILL 目标：应 reject 却 resolve），2 条防回归绿；修复后并补第 6 条 ps 不可用回落边界，共 6/6 绿（含根存活时“首次快照 G ∪ 重扫新子进程 B”并集 SIGKILL、全部即时退出零等待零升级）。日志 `red-AE-01-stop-tree.log`、`green-AE-01-stop-tree.log`；`tests/fix220a-posix-escalation-union.test.ts` 既有并集纯函数/接线断言保持绿。
  - **横扫**：插件 `cli-process.ts` `killTree` 的根存活等待仅决定是否重扫，之后无条件对并集 SIGKILL；根 `src/utils/proc.ts` worker `killTree` 用挂起定时器并在 `finish()` 持有终态结果，主线程 `killTreeFromMain` 仅作无响应兜底且直接对捕获 ∪ 重扫 SIGKILL；`src/utils/posix-tree.ts` 为纯目标选择；其余终止/子进程入口（插件 `status.ts` 的 `execFile` 系统查询、根同步 `execFileSync` 查询、根 `sync/hooks.ts` 一次性后台同步）不存在“根进程组已退出即跳过升级”的同类门控，未改。`paseo-plugin/OVERVIEW.md`、`REQUIREMENTS.md`（新增 REQ-18 并补 REQ-02 绑定）已同步；未验证项：真实 POSIX/Linux 进程树执行由主控复测。

- 派单 220-A 阶段二（220-M 共享脱敏母版同步与 444 向量回归；仅推 `origin dev`、版本号保持根/插件 `0.14.2`；证据 `artifacts/self-check-204/fix-220a/stage2/`，不入 Git）：
  - 经 `sync-gates --apply --repos agent-evolver` 同步 `paseo-plugin/shared/private-text-redaction.ts`（SHA-256 `f165b1e5…`）与 `paseo-plugin/tests/fixtures/path-redaction-vectors.json`（SHA-256 `a711ddcb…`，444 条）；`npm run build` 重建根 `src/generated/private-text-redaction.ts` 与 `dist/`（保留阶段一 `setup.ts` `context.warn` 与 POSIX 并集树杀）。
  - 现有脱敏测试补 220-M 组：插件 `tests/fix218a-ae-email-redaction.test.ts` 经 `cleanBridgeDetail`、根 `test/fix218a-root-cli-redaction.test.ts` 经 `redactCliErrorText` 覆盖引号内含 @ 整封、域字面量 `user@[192.168.1.1]`、中文后缀 `alice@example.网站优化` 保留“优化”、真后缀 `alice@example.mov` 整封、资源名 `clip@2x.mov` 原样；断言精确输出与幂等。旧 217-M 副本先红（插件/根各 1 红），同步并重建后绿（插件 15/15、根 4/4）。`d144-redaction.test.ts`/`fix137c-r3-path-vectors.test.ts` 向量计数断言与标题更新 444（历史 218-A 的 353 记录不改）。


- 派单 220-A（阶段一，仅 dev 工作树、不提交/不推送/不跑全套门禁，版本号保持根/插件 `0.14.2`；证据 `artifacts/self-check-204/fix-220a/agent-evolver/`，不入 Git）：
  - **AE-Z2-01-R1（必修）**：`src/utils/posix-tree.ts` 新增 `mergePosixTreeTargets`，`resolvePosixEscalationTargets` 在根存活且有重扫时返回“首次捕获快照 ∪ 重扫”（PID/PGID 分别去重），根已退出/重扫失败仍用首次捕获；`resolvePosixFallbackTargets` 同源并集；`src/utils/proc.ts` worker 升级、无 resolver 内联兼容分支与主线程 `killTreeFromMain`（仅根存活才重扫）全部对齐。插件侧 `paseo-plugin/server/cli-process.ts` `killTree`、`core-lifecycle.ts` `stopTree` 同走并集 helper。旧单测“根存活只用重扫”改为并集断言；根 `test/fix218a-ae-proc-tree-escalation.test.ts` 6 条（旧 dist 4 红→重建后全绿）含根存活/中间父死/重扫丢失 detached 孙进程 G 的 PGID/PID 对抗用例；插件 `tests/fix220a-posix-escalation-union.test.ts` 2 条（旧代码导出缺失红→绿）。横扫 antigravity-accounts（SDK terminateProcess）、archived-session-cleanup/run-command.ts（进程组 kill/terminateProcess）、ctrl-click-explorer（无清理代码）无同类点。
  - **AE-CLI-01**：`src/cli/handlers/setup.ts` `init` 的调度器 warnings 改用 `context.warn(res.warnings)`，经 `redactCliErrorText` 逐条 `Warning:` 输出；根 CLI 直写出口审计另将 `src/evolve/prompts.ts` 未知 signalType 告警的外部证据键纳入共享漏斗。真实 `dist/cli.js init` 沙箱 home 注入合成私有路径/邮箱：旧 dist 红（stderr 原文泄漏）→重建后绿（2/2），保留 `scheduler install failed`/`schtasks` 原因且零原文。


- 派单 218-A（阶段二终轮收敛根治，仅推 dev 不发版，版本号保持根/插件 `0.14.2`；证据 `artifacts/self-check-204/fix-218a/`，不入 Git）：
  - 母版同步：`sync-gates --apply --repos agent-evolver` 同步 217-M `paseo-plugin/shared/private-text-redaction.ts` 与 353 条向量；向量计数测试 `tests/d144-redaction.test.ts`/`tests/fix137c-r3-path-vectors.test.ts` 更新 353；`npm run build` 经 `scripts/sync-shared-redaction.mjs` 重建根 `src/generated/private-text-redaction.ts` 与 `dist/`。插件 `cleanBridgeDetail` 与根 `redactCliErrorText` 对连字符后缀、ASCII+IDN 域、atext 与引号本地部整封遮蔽、保留资产/版本号；新增插件 `tests/fix218a-ae-email-redaction.test.ts` 2 条与根 `test/fix218a-root-cli-redaction.test.ts` 3 条。217-M atext `/` 对 URL 路径/SCP 内嵌邮箱的安全过遮适配：`paseo-plugin/server/core-lifecycle.ts` 二次 URL 解析遇到已遮 `[邮箱已隐藏]` host 时原样保留以维持 `cleanBridgeDetail` 幂等；`fix207d-ae-email-redaction.test.ts`、`test/push-check.test.ts`、`test/v011-phase4-runtime.test.ts` 的旧期望同步（不泄漏任何地址，长 token 形非法参数值显示 `[REDACTED]` 且不写 run log）。
  - **AE-Z2-01**：根 POSIX 同步执行器以首次捕获的 `posixTreeTargets` 作为 SIGKILL 升级权威（根先退出不再跳过/取消升级）；`finish()` 在 escalation 挂起时延迟写结果直到 SIGKILL 已发送；首次快照经共享 `Int32Array` 控制块发布，主线程兜底 `killTreeFromMain` 复用已捕获 targets。新增 `test/fix218a-ae-proc-tree-escalation.test.ts` 4 条跨平台 VM/纯函数回归（不 skip）：根快速退出后 SIGKILL 仍命中 detached 子孙、根存活 rescan 优先、rescan 缺失回落首快照、共享控制块解码与主线程兜底选择。
  - **AE-Z2-02**：`paseo-plugin/server/report-notifications.ts` 去重键按 `watch`/`scan`/`poll` 来源隔离；`bind()` 返回本轮是否真正建立健康 watcher；持续 watch 重建失败期间干净扫描/无报告/轮询恢复不再清空 watch 键，第 3 次真正恢复后再失败才重新记录；新增 `tests/fix218a-ae-watch-log-dedupe.test.ts` 3 条（旧代码 2 红，修复后 3/3 绿）。
  - **AE-Z2-03**：根 CLI 顶层 catch 从旧 `redactText` 切换为共享 `redactCliErrorText`；`context.warn` 与 `syncer.ts` `emitWarnings`/raw warning 注入统一脱敏限长；真实 `spawnSync(dist/cli.js, …)` 未知命令邮箱形态与 run-log 失败 warn 路径/邮箱注入回归（旧 dist 3/3 红 → 重建后绿）。

- 派单 215-A（阶段二收敛根治，仅推 dev 不发版，版本号保持 `0.14.2` / 插件 `0.14.2`；证据 `artifacts/self-check-204/fix-215a/`，不入 Git）：
  - EMAIL-01：经 `sync-gates --apply --repos agent-evolver` 同步 213-M 共享脱敏母版与 292 条向量；`paseo-plugin/server/core-lifecycle.ts#cleanDetail` 删除本地句点窄补偿与凭据先行预脱敏，改为唯一 `redactPrivateText` 一次完成结构化凭据→整封邮箱→长秘密串→800 字截断：句末 `.`/`-`/省略点、Markdown/反引号/中文紧邻/弯引号、`o'brien@`/`alice!@` 与 36/64 字本地部、长域名标签、数字域邮箱均整封遮为 `[邮箱已隐藏]` 并保留外部标点，长邮箱不再被截成 `[REDACTED]@example.com`；`icon@2x.webp`/`left-pad@1.3.0-rc` 等文件名与版本号不误伤；`marks[].email` 等功能白名单字段保持原样。`scripts/sync-shared-redaction.mjs` 重新生成根 `src/generated/private-text-redaction.ts` 并重建 `dist/`，根 CLI `redactCliErrorText` 以 `<EMAIL>` 同源覆盖 800 字边界。新增插件 `tests/fix215a-ae-email-redaction.test.ts` 4 条与根 `test/fix215a-root-cli-email-redaction.test.ts` 3 条（旧共享件/旧生成副本先红后绿）。
  - Z2-211-09：`paseo-plugin/server/report-notifications.ts` 的 `logged` 错误日志去重集合在成功重建 `io.watch` 或成功完成一轮监视/轮询（含无需通知的干净扫描）后清空，恢复后同一故障再次发生会重新记录，持续同一故障仍去重；新增 `tests/fix215a-ae-watch-log-recovery.test.ts` 2 条先红后绿单测。
  - Z2-211-08：根 `README.md` 最低 Paseo 要求由 `0.20.3+` 更新为 `0.22.4+`；插件 `REQUIREMENTS.md` 顶栏、REQ-06/REQ-11 验收、测试绑定与向量计数同步（292 条）。

- 派单 207-D（fix-207d，仅推 dev 不发版，版本号保持 `0.14.2` / 插件 `0.14.2`）：

  - AE-01（必修，先红后绿，证据 `artifacts/self-check-204/fix-207d/agent-evolver/`，不入 Git）：`paseo-plugin/server/core-lifecycle.ts` 的 `cleanDetail` 最终共享 `redactPrivateText` 启用 `redactEmails: true, emailPlaceholder: "[邮箱已隐藏]"`，普通邮箱（`alice@example.com`、`bob.smith+tag@corp.example.org`、`user@example.com: note`、URL 路径内嵌邮箱）统一遮蔽；句末句点先以私有标记保护、经共享线性扫描器遮蔽后还原，避免 `alice@example.com.` 漏出。保持先脱敏后严格 800 字 `…` 截断（占位符自身跨帽也不残留片段）与幂等；凭据仍为 `[REDACTED]`，失败原因保留。
  - 全出口横扫：RPC 成功返回 `warnings[]`/`error`/`reason`/嵌套展示文本与 `guardRpcThrows` 拒绝消息经同一漏斗自动生效；真实 `createEvolverTools` 成功 `toResult`/错误 `errorResult` 转录、真实 `syncMethodology` CLI stderr 失败、`autoUpgradeManagedCore` 结果与 failed 状态（`index.server.ts` `console.error` 日志面）全部复查。`report-notifications.ts` 的监视错误日志沿用 `cleanBridgeDetail`，对外通知正文的 `headline`/`autoHandling`/`needsAction` 补经 `cleanBridgeDetail` 后再组装，保持 300 字上限与既有文案。`evolver.account-marks` 的 `marks[].email` 等功能字段白名单原样保留（仅 `marks[].detail`/`error` 等非功能文本脱敏）；`cleanBridgeContent` 长展示内容按审计 AE-01 边界保持既有策略；根 CLI 既有邮箱脱敏调用点已核验，未改动。
  - AE-02：`paseo-plugin/package.json` 的 `@getpaseo/plugin` 由精确 `0.22.3` 升 `0.22.4`，`npm install` 重新生成 `paseo-plugin/package-lock.json` 并同步安装树（`@getpaseo/plugin`、`client`、`protocol`、`relay` 均 `0.22.4`，保留 semver 传递依赖，完整性由 npm 生成）；`paseo-plugin/paseo-plugin.json` 的 `requirements.paseo` 升 `>=0.22.4`；根 `package.json`/`package-lock.json` 无 `@getpaseo/*` 依赖保持不动。`sync-gates --apply --repos agent-evolver` 只同步本仓 `scripts/check-docs.mjs` 与 `scripts/check-host-compile.mjs` 的母版更新，未改母版脚本。同步 `paseo-plugin/OVERVIEW.md` 现时态底线/开发 SDK、`server/types.ts`、`server/agent-tools.ts` 与 `index.server.ts` 底线注释、`tests/ui-browser/verify-ui.mjs` 顶部说明；历史条目保留。
  - 测试：新增 `paseo-plugin/tests/fix207d-ae-email-redaction.test.ts` 8 条，全部调用真实生产导出（`cleanBridgeDetail`、`sanitizeForRpc`、`guardRpcThrows`、真实 agent tools、`syncMethodology`、`autoUpgradeManagedCore`、`startReportWatching`/`pollReportNotifications`）且不手传 `redactEmails`；旧代码红基线 8/8 红，修复后 8/8 绿。插件 `REQUIREMENTS.md` 顶栏与 REQ-11 新增验收 12 及 8 条测试绑定。

## v0.14.2（2026-12-23）

- fix-154（终审三处修复：AE-01 长脚本 id 回传、AE-02 待审批规则正文、AE-03 SCP 主机可见性）：
  - AE-01：`paseo-plugin/server/result-sanitize.ts` 新增单一 `SCRIPT_FIELD_POLICY`，由 `tool.scripts[]` 与顶层 `scripts[]` 两个前缀共同生成功能字段（id/file/runtime/platforms[]/sideEffect/requiresAuth/verified/status/parameters[].name）与内容字段（usage）分类，彻底消除同一脚本记录两个出口不同结果。核心真实 `detailResult` 的顶层 `scripts[].id` 是管理视图停用/启用/删除回传的 `scriptId`；长度 ≥32 的合法 kebab-case id 曾被共享长密钥规则变成 `[REDACTED]`，现两个出口均原样保留，标题/摘要/授权说明与用法内容仍按各自策略脱敏。
  - 同类横扫：逐 RPC 对照真实核心返回、客户端读取及回传字段，`evolver.project` 的 `data.snapshots[]`（界面直接回传为回滚/恢复标签）与旧核心 `data.pendingReviews[]` 字符串评审路径补入功能字段；其余回传字段均有既有分类或本轮实测保留，展示专用文本不上调为功能数据。
  - AE-02：`evolver.inspect.pendingReviews[]` 的 `summary`、`principleChanges[]` 的 `title/playbook/trigger/actionText/antiPattern/selfCheck/demotedGuidance`、`proposal.changelogBullets[]`、`proposal.reportHighlights[]`，以及 `evolver.project` 的 `data.pendingReviews[]`/`data.reviewSummaries[]` 下 `summary` 与 `principles[].title` 归入 `content`；仍遮蔽令牌、密码、私有路径，但不再被 800 字错误上限截断，也不再因含 `spawn(`/`command failed` 被替换成“子进程执行失败”。1068 字审批正文与 `spawn(` 动作/触发文案完整可读。
  - AE-03：根 `src/pack/push-check.ts` 调用处对 SCP 形 `user@host:path` 仅保留主机，传输用户名统一显示 `***`，路径单独经共享脱敏（仍遮蔽路径内嵌邮箱、令牌、查询串、私钥与私有路径）；普通邮箱、URL 的令牌/密码处理不变。`extractHost` 与认证/超时/主机指纹指导从真实传输端点取主机，`git@github.com:org/repo.git` 展示为 `***@github.com:org/repo.git`，指导明确显示 `github.com`。未修改冻结共享母版或生成副本。
  - 测试与验证：新增 `paseo-plugin/tests/fix154-ae-result-sanitize.test.ts` 5 条（真实 `sanitizeForRpc` 两套脚本路径与功能字段、1068 字/`spawn(` 审批正文正向与令牌/密码/私有路径反向、项目审批正文、快照/旧评审路径回传、push-check 插件再脱敏）；扩展根 `test/push-check.test.ts` 3 条（SCP 主机、URL/邮箱/路径反向、真实 `checkPackPushReadiness` 指导文案）；扩展现有契约白名单与真实无头浏览器 `verify:ui`（替身宿主经真实 server sanitizer，40 字长 id 脚本停用/启用/删除三次调用 `scriptId` 均为原值）。先红后绿证据在 `artifacts/self-check-133/fix-154/evidence-ae/`（不入 Git）；同步 `paseo-plugin/REQUIREMENTS.md` REQ-11 验收 11、REQ-14 验收 6 与测试绑定。

- 派单 152-A（SDK 精确对齐 Paseo 0.22.3，仅推 dev 不发版）：插件子包 `paseo-plugin/package.json` 的 devDependency `@getpaseo/plugin` 由精确 `0.22.2` 升精确 `0.22.3` 并同步 `paseo-plugin/package-lock.json`；`paseo-plugin/paseo-plugin.json` 的 `requirements.paseo` 保持 `>=0.22.2`（无新接口依赖，0.22.3 与 0.22.2 的 plugin/client/protocol/relay 包除各自 package.json 外逐字节相同）。根 `package.json` / 根 `package-lock.json` 无任何 `@getpaseo/*` 依赖，保持不动；插件 OVERVIEW 现时态 SDK 叙述同步为 0.22.3，历史记录保留；未改运行时业务代码、版本号或母版脚本。

- 派单 146（146-E，采集器凭据键名判定统一到共享母版，仅推 dev 不发版）：
  - 共享母版 `private-text-redaction.ts`（新 SHA-256 `58e29410…`）导出既有 `isSensitiveKeyName`（并入 `credential/credentials` 保持采集器既有契约），键值规则新增中文标签 `密码/口令/密钥/令牌` + `：:=＝` + 至少 4 个连续可打印 ASCII 非空白值；`密码：未修改`、`密钥：见文档`、短值不遮；母版自测新增红例并 10/10 通过。
  - 采集器 `src/collect/redactor.ts` 删除本地词表第二份事实：`utils/secret-patterns.ts` 移除 `SECRET_KEY_VOCAB/SECRET_KEY_RE/SECRET_KEY_VALUE_RE`，JSON 键、纯文本赋值、`--flag 值`、中文标签全部只调用共享 `isSensitiveKeyName`；保留 `SECRET_n` 动态编号、JSON 结构/数组映射、PEM/Bearer/Basic 令牌处理与短值/数字兼容。`sub_secret=…`、`non-token=…` 改为按敏感键遮罩（已授权契约变更）；`tokenizer/tokenCount/secretName/maxTokens/passwordless` 仍不遮。`probe-ae.mjs` 112 条合成样例由 67 漏降为 2 条约定例外（`mysql -p值`、`offer#offer=`）。
  - 新增 `test/d146-collector-credential-redaction.test.ts` 2 条回归；同步改写 `test/fix4-collect-redact.test.ts`、`test/v070-unattended-safety.test.ts`、`test/secret-patterns.test.ts` 中旧词表/旧 lookalike 断言并注明派单 146；仅同步 agent-evolver 的共享副本，其余 9 仓等待主控通知。
- 派单 144（144-E，接入共享脱敏模块并清掉收紧门禁后的真实违规，仅推 dev 不发版）：
  - 插件 `server/cli-process.ts` 与 `server/core-lifecycle.ts` 改走冻结母版 `shared/private-text-redaction.ts`（SHA-256 `fccfe22a…`），清除本地路径正则；`cleanDetail` 先按原文做 URL 归一化/spawn 行过滤，再经共享漏斗（mode all、`<PATH>`/`<HOME>`、`[REDACTED]`、严格 800 字 `…`）脱敏后才做剩余 known-source `[来源地址]` 替换。关闭 AE-Z2-01（撇号/双引号/括号/纯词尾/含空格路径整段遮罩）、AE-Z2-02（引号内私有来源整段 `<HOME>`，无下级目录/文件名残留）、AE-Z2-03（Bearer/Basic、token/key=value、PGPASSWORD/OPENAI_API_KEY 等通用凭据）。`cleanBridgeContent` 保持 mode home、不截断、保留非家目录示例路径；未加引号 ASCII 空格尾串按共享强语义宁多遮，全角标点后的中文指引保留。
  - 根 CLI 新增 `scripts/sync-shared-redaction.mjs`：从插件同步副本生成 `src/generated/private-text-redaction.ts`（一行生成头 + 正文逐字节一致，build/typecheck 自动校验 SHA-256），不手抄第二份规则；launchd 错误与 `src/evolve/global/review.ts`/`src/pack/project/sync.ts` 两处裸 stderr 告警统一走 `src/utils/safe-error-text.ts`，顶层 CLI 报错继续经 `redactText`（路径改走共享扫描器，保留短连字符参数的校验提示可读性）；push-check 展示层与公开回滚原因委托共享模块（保留 PEM 整块掩码、URL 查询/片段剥离、内网 IP/主机名标签）；collector 路径遮罩改走共享扫描器，凭据编号/结构化 JSON 保留原标签器并修复 `Authorization: Bearer` 方案词吞掉凭据令牌的泄漏。
  - 根 `scripts/release.mjs` 拒绝 `--skip-checks`（`--skip-checks is forbidden`，不碰 git/元数据/门禁）并改用本地日历日期；`release-selftest.mjs` 同步改为拒绝断言与本地日期期望。
  - 日志门禁 6 项：按冻结白名单真实行为测试声明 `redactText`/`redactProjectText`/`redactSecretTokens`/`capText`/`sanitizePublicRollbackReason`，`redactRemoteText` 直接执行通过；`capText` 明确要求有限非负上限（截断-only 非独立脱敏器）。新增插件 `tests/d144-redaction.test.ts` 7 条与根 `test/d144-shared-redaction.test.ts` 6 条回归；固定版本模板 SHA-256 与 237 向量保持不变。
- 派单 137-C 验收返工 R3（路径遮罩扫描器统一修，先红后绿，仅推 dev 不发版；RPC 边界/抛错包装/字段分类结构锁定不改）：
  - 主控统一样例 20 条实测 6 败（win-quoted-space-cjk、win-home-quoted-cjk、win-cjk-guidance、unc-unquoted、unc-quoted-space、posix-quoted-space-cjk），根因：引号内路径未整段遮、无 UNC/\\?\ 起始规则、全角标点未作硬边界。`server/cli-process.ts` 扫描器统一修（无按样例特判）：引号内以绝对路径开头的整段遮到同一引号结束（先于具体前缀替换，避免引号内后缀残留）；新增 UNC（\\server\share）与 \\?\、\\?\UNC\ 起始；全角标点（，。；：！？、）硬边界（"…a.txt，请检查权限后重试"指引保留）；贪心段内盘符冒号识别为第二路径续接；保守空格前瞻改"末个路径样 token"判定（CJK 文件名段续接、纯中文指引词停止）；边界不明宁可多遮。
  - `server/core-lifecycle.ts` cleanDetail URL 出口：无凭据 URL 原样保留（不做 href 规范化）、"…"截断标记终止 URL 词——保证跨 800 帽截断后二次脱敏幂等。
  - cleanBridgeContent（长内容）：私有目录（sources）与主目录中的引号含空格路径遮罩；非家目录示例路径保留策略不变。
  - 测试：主控 20 条样例按字节复制为仓内夹具 `tests/fixtures/path-redaction-vectors.json`（SHA256 与源一致，运行时不引用仓外文件）；新增 `tests/fix137c-r3-path-vectors.test.ts` 5 条——逐条 mustNotContain/mustContain/幂等，长前缀使路径跨越 800 字截断边界（截断后无残留+幂等；mustContain 在未截断脱敏文本断言，整项落帽内者同时在截断结果断言），content 引号家目录/私有目录遮罩与示例保留策略，URL/MIME/命令防过遮。红基线 6 败与主控一致 → 20/20 全过；插件单测 287/287 全绿（lifecycle pipe-drain 项负载偶发超时单独复跑通过，非回归）。
  - 文档：REQUIREMENTS REQ-11 新增验收 8 与 5 条绑定；报告新增 R3 节。红/绿日志见 `artifacts/self-check-133/fix-137c/`（不入 Git）。
- 派单 137-C 验收返工 R2 补充（RPC 抛错边界统一脱敏 + 路径遮罩增强，先红后绿，仅推 dev 不发版）：
  - RPC 抛错边界：新增 `guardRpcThrows`（server/result-sanitize.ts）包裹 `index.server.ts` 全部 22 个 RPC 注册——客户端 `sections/common.tsx` message() 直接显示 reject message，只覆盖返回值 error 字段不够；抛错经 cleanBridgeDetail 脱敏后再抛，固定中文指引原样通过；wiring 锁以计数校验防新注册绕过。`evolution-session.ts:51` 拒绝路径源头补脱敏（RPC 边界亦覆盖）。宿主 SDK 输入校验错误在 handler 之前发生、携带字段名/上限而非私有值，属守卫边界外（报告披露）。
  - 路径遮罩增强（server/cli-process.ts）：通用家目录升级为空间容忍扫描器——`C:\Users\bob smith\My Docs\a.txt` 完整遮掉，不得残留 `smith\My Docs\a.txt`（greedy 消费至 CJK 指引词停止）；错误文本新增**数据目录之外绝对路径**遮罩（`E:\私有目录\文件` / `/opt/…`，Windows 盘符与 POSIX；保守 token 启发式保留尾随句词与中文可操作指引）；cleanDetail（text 字段）启用，cleanBridgeContent（长展示内容）不启用——示例路径保留；功能数据（含空格的项目目录）零改动。
  - 点名内部函数核实收口：bridge-fs errorMessage / control-plane msg 为取文本内部函数，全部下游出口已脱敏；core-lifecycle:443 unavailable 原始构造经下游 details/cleanBridgeDetail 捕获；fallback-scheduler:97 reason 经 status/scheduler RPC 边界 text 字段脱敏（逐条见报告§8.9）。
  - 测试：新增 `tests/fix137c-r2-supplement.test.ts` 11 条——契约级泄漏测试同时覆盖"RPC 抛错"与"成功返回"两类，各含数据目录外路径标记（E:\evolver-r2-ext\私有 文件.txt / /opt/…）与含空格家目录路径；红基线以 stash 暂存补充改动于补充前代码实证。插件单测 282/282 全绿。
  - 文档：REQUIREMENTS REQ-11 新增验收 7 与 11 条绑定；报告新增§8.9。红/绿日志见 `artifacts/self-check-133/fix-137c/`（不入 Git）。
- 派单 137-C 验收返工 R2（RPC/工具返回值按字段用途统一结构化脱敏，先红后绿，仅推 dev 不发版）：
  - **更正 R1 排除依据**：「核心 CLI 自身 redactText 已脱敏，插件信任核心输出」与源码不符——redactText 仅覆盖 `src/cli.ts:43` 顶层报错与 collector/record-mistake/prompts/reconcile/rollback-decision/run-log；`src/pack/push-check.ts:279` detail 直拼 packDir、scheduler（launchd/systemd/windows）details 输出目录与原始错误、doctor checks、evolve raw、logs details 等结构化成功 JSON 均不经脱敏，插件此前原样透传至客户端与工具转录。
  - `paseo-plugin/server/result-sanitize.ts`（新增）：统一结构化脱敏 `sanitizeForRpc(name, value, opts)`，按字段用途三分类——**功能数据**（项目路径/id/版本/分支/确认令牌/指纹/设置回传数据等会被回传或用于操作的字段）白名单绝不改动；**长展示内容**（coreMarkdown/changelogMarkdown/skills content/playbook/charter/report markdown）经新增 `cleanBridgeContent` 按单字段脱敏且不截断（无 800 字错误帽与 spawn 行过滤，保 REQ-04 长全文/REQ-14 手册）；**其余展示字符串**（含数组与纯展示嵌套对象如 evolve raw）经 `cleanBridgeDetail` 脱敏。递归处理，对象键/数字/布尔不变；未知 RPC 名默认全文本脱敏，新增字段默认被契约泄漏测试捕获。
  - `paseo-plugin/index.server.ts` 全部 22 个 RPC 出口（含 background 轮询分支）与 `server/agent-tools.ts` 五工具 toResult 接入统一把关；字段分类表同步于 REQUIREMENTS REQ-11 验收 6、测试白名单与报告 R2 章节。
  - 测试：新增 `paseo-plugin/tests/fix137c-r2-result-sanitize.test.ts` 24 条——假 CLI 在每个 RPC 回执的每个字符串字段注入自定义数据目录与 cliPath 标记，经真实 contribute 处理器调用后递归扫描返回值，仅功能白名单允许保留标记；单独覆盖 push-check 仓库未初始化、doctor checks、scheduler status/install、evolve 失败 error 与 raw、status 转发、仅 AGENT_EVOLVER_HOME 指定目录、长内容不截断；功能不回归（项目真实路径/id、评审令牌、回滚确认、指纹、进化详情可读）。红基线 16 红/8 守卫绿 → 24/24 绿；插件单测 271/271 全绿。
  - 文档：REQUIREMENTS REQ-11 新增验收 6 与 24 条绑定，R1 变更记录排除依据加注更正；根 CHANGELOG 本条目。红/绿日志与报告见 `artifacts/self-check-133/fix-137c/`（不入 Git）。
- 派单 137-C 验收返工 R1（AE-F3/AE-F4 同类横扫补齐，先红后绿，仅推 dev 不发版）：
  - `R1-1`（超时同类收敛）：`paseo-plugin/server/control-plane.ts` 新增单一导出常量 `PACK_LOCK_OPERATION_TIMEOUT_MS`（16 分钟，覆盖核心 15 分钟 pack 锁等待 + 推送/探针余量），`REVIEW_APPLY/PROJECT_WRITE/DOCTOR_TIMEOUT_MS` 保留导出名改为引用；`remote-sync.ts` `UPDATE_CHECK_TIMEOUT_MS` 与 `rule-settings.ts` `rebaseTimeout`（subscribe --confirm / config --patch / rollback 执行三个调用点）同源引用，无循环 import。新增测试以录制全局 setTimeout 延迟 + 真实 fake CLI 沙箱观测三个调用点实际注册给 CLI 的超时预算（旧 900000 红 → 新 960000 绿），并断言大于核心 PACK_LOCK_WAIT_MS。
  - `R1-2`（自定义数据目录脱敏同类横扫）：`paseo-plugin/server/core-lifecycle.ts` 新增统一出口 `cleanBridgeDetail(value, opts)`——以 `resolveDataHome(opts.evolverHome)`（含 `AGENT_EVOLVER_HOME` 回退与 ~ 展开）+ cliPath 为 sources 委托 cleanDetail，凭据/URL 脱敏、800 字上限、先脱敏后截断顺序不变。control-plane 12 处、remote-sync 2 处、rule-settings 3 处、status/reports/lookup/tool-library/evolver-bridge/agent-tools/report-notifications/index.server 全部错误/告警出口改走统一 helper；agent-tools 五工具 catch 使用已解析的 live bridgeOpts，report-notifications 经 WatchContext.bridge 沿调用链传 opts；`cli-process.ts` CLI stderr 出口无条件 resolveDataHome（修复仅 env 指定目录漏脱敏）；`background-session.ts` 拒绝路径改走统一出口（原传原始 evolverHome 漏 env 回退）；autoUpgrade 结果错误补 opts。新增源码 wiring 锁防止新出口绕过统一 helper。覆盖 sync 成功 warnings、rollback 成功 warnings、project object.error、reports 直接 fs 错误、仅 env 指定目录（warnings/CLI stderr/background-session）共 8 条先红后绿回归。审计既有排除项维持（核心 CLI 自身 redactText 已脱敏的原始结构化字段不另加出口）。
  - 文档与绑定：`paseo-plugin/REQUIREMENTS.md` REQ-05 新增验收 5 与 4 条绑定、REQ-12 新增验收 5 与 1 条绑定、REQ-11 新增验收 5 与 8 条绑定。插件单测 247/247 全绿（含新增 12 条）。红/绿日志与报告见 `artifacts/self-check-133/fix-137c/`（不入 Git）。
- 派单 137-C（R46 集中根治 AE-F1~F4 + S4/O3 + C1，先红后绿，仅推 dev 不发版）：
  - `AE-F1`（生产健壮性）：`src/utils/standalone-node.mjs` 非 Electron 的 `process.execPath` 候选直接以进程内 `process.versions.node` 权威短路（免高负载 spawnSync 探针假阴性）；外部候选探针区分超时（status:null / ETIMEDOUT）与非兼容 Node，超时放宽至 8s 重试一次；最终报错明确区分「探针超时」与「未找到 Node」。新增 `test/standalone-node.test.ts` 5 条回归（3 红→绿 + 2 条守卫）。
  - `AE-F2`（测试基础设施）：根 `package.json` 并行测试段改为 `node --test --test-concurrency=2`，把 134-B 已验证的受控并发落进提交脚本，消除负载性假败（不以单纯加大 90s 帽掩盖）。
  - `AE-F3`（自定义非 OS-home 盘 evolverHome 脱敏）：`paseo-plugin/server/core-lifecycle.ts` install/uninstall details sources 纳入 evolverHome，cleanDetail 将 sources 转发 `redactPrivatePaths`；新增 `paseo-plugin/tests/fix137c-custom-home-redaction.test.ts` 3 条（2 红→绿 + 1 条守卫）。因 evolverHome 成为配置来源，同步更新 evolver-bridge 三处既有期望（数据家目录掩码令牌 `<HOME>/…`→`[来源地址]`、preservedPaths 同令牌去重），隐私不变量保持，未削弱任何安全断言。
  - `AE-F4`（超时对齐）：`paseo-plugin/server/remote-sync.ts` `UPDATE_CHECK_TIMEOUT_MS` 15→16 分钟，对齐 `control-plane.ts` 长操作预算（覆盖 15 分钟 pack 锁等待 + 推送余量）；startup 断言升级为 16min 并与 `REVIEW_APPLY_TIMEOUT_MS` 绑定（先红后绿）。
  - `S4/O3`（根发版脚本与自测补齐）：根 `scripts/release-selftest.mjs` 补齐 `check-host-compile.mjs --managed-install` 与 `check-requirements` 失败阻断负向用例（断言根脚本真实失败文案且 dev/main/tag 未推进）、正向旗标用例与 O3 警告逐门禁断言（28/28 全绿）；根 `scripts/release.mjs` `--skip-checks` 警告补全被旁路门禁清单（对齐母版 O3 全文）。
  - `C1` 与母版对齐：`paseo-plugin/paseo-plugin.json` `requirements.paseo` `>=0.22.0`→`>=0.22.2`；`sync-gates --apply` 同步母版门禁（check-docs O4 逐提及精确绑定）；`sync-gates --check` 0 违规。
  - 文档与测试绑定：`paseo-plugin/REQUIREMENTS.md` REQ-05 新增验收 4、REQ-08 新增验收 3 与 5 条绑定、REQ-11 新增验收 4 与 3 条绑定；`paseo-plugin/OVERVIEW.md` 底线现时态同步 0.22.2。红/绿日志与报告见 `artifacts/self-check-133/fix-137c/`（不入 Git）。
- 派单 134-B（G3-133-AE-01/02 先红后绿根治，仅推 dev 不发版）：
  - `G3-133-AE-01`（AE-1 后台化范式全量收口）：`paseo-plugin/index.server.ts` 将 `evolverReviewApplyRpc`、`evolverProjectRpc` 变更类 action（enable/disable/apply/uninstall，读操作 list/status 保持直返）、`evolverDoctorRpc`、`evolverCoreUninstallRpc` 统一接入既有 `createBackgroundSession`（`background:true` 立即返 `{pending,runId}` + `operation:"status"` 轮询，省略 background 保持旧直返），停用回调完整 dispose 四个新增 session；`shared/contracts.ts` 同步扩展可选输入/输出字段（project 改为 status/action 联合契约）；客户端 overview 审批、projects 变更、core-lifecycle 体检改走 `useBackgroundAction`，卸载改走 `runBackgroundToCompletion` 保持 lifecycle busy 守卫；`server/control-plane.ts` 新增 `REVIEW_APPLY_TIMEOUT_MS`/`PROJECT_WRITE_TIMEOUT_MS`/`DOCTOR_TIMEOUT_MS`（16 分钟，覆盖 `src/sync/reconcile.ts` 15 分钟 pack 锁等待 + 推送/探针余量），避免默认 30s 误杀锁等待/慢推送/串行探针；`client/sections/common.tsx` 裸 `Plugin RPC timed out` 兜底文案改为「请求超时，请稍后刷新状态确认结果。」，不再对已终止操作误报「仍在后台进行」。
  - `G3-133-AE-02`（非敏感桥接错误出口统一私有路径脱敏）：`paseo-plugin/server/cli-process.ts` 新增统一 `redactPrivatePaths`（`os.homedir()`/配置 cliPath/evolverHome 与通用 `C:\Users\<name>`、`/home/<name>`、`/Users/<name>` 大小写/反斜杠正斜杠变体 → `<HOME>/…`；cliPath 失效错误以 `<CLI_PATH>/basename` 呈现），runCli 非敏感 stderr 详情与 resolveCliEntry 错误经其脱敏；`server/core-lifecycle.ts` `cleanDetail` 末尾接入统一脱敏、`autoUpgradeManagedCore` catch 补传 sources；control-plane 8 处、evolver-bridge 2 处、tool-library/reports/status/lookup/agent-tools 出口与 background-session 错误完成处统一经 cleanDetail/redactPrivatePaths；lookup 缺包错误改固定中文；`src/cli.ts` 顶层 catch 复用根仓 `src/collect/redactor.ts` `redactText` 脱敏非 scheduled stderr。`sensitiveStdin` 与 `account-marks` 契约不变。
  - 文档与测试：`paseo-plugin/REQUIREMENTS.md` REQ-11 新增验收 3 与 9 条绑定、REQ-12 新增验收 4 与 10 条绑定并更新兜底文案口径；`paseo-plugin/OVERVIEW.md` 现时态同步长操作清单与兜底文案；新增 `paseo-plugin/tests/fix134b-background-long-ops.test.ts`、`paseo-plugin/tests/fix134b-error-redaction.test.ts`、`paseo-plugin/tests/ui-structure/fix134b-timeout-message.test.ts`、`test/fix134b-cli-error-redaction.test.ts` 先红后绿回归（红基线 `artifacts/self-check-133/fix-134b-evolver/red-baseline.log`）；ui-structure 与真实浏览器夹具镜像新后台 pending/runId 契约；因新脱敏契约同步更新既有 lookup 缺包断言为固定中文，未削弱任何安全/脱敏/功能断言。

## v0.14.1（2026-12-21）

- 派单 120-D（0.22.2 先红后绿根治，仅推 dev 不发版）：
  - `G3-AE-01`（必修）：`src/tool-library/types.ts` 的 `ToolLibraryInputError` 支持可选错误码 `code`；`src/tool-library/store.ts` 将 `mergeToolRecord` 全部校验前移至落盘前并附精确错误码；`src/evolve/global/artifacts.ts` 的 `stageGlobalProposal` 支持可选 `onToolLibraryError` 将个体工具/主机合并异常收口为结构化 `LintIssue`；`src/evolve/evolver.ts` 的 `stageAndFinishGlobalEvolution` 统一合并 staging 与 `lintPack` 问题，并在检测到不可修复问题时跳过无效修复轮直接 `lint_rejected`；`src/evolve/prompts.ts` 与 `src/evolve/runners.ts` 扩展 `LintRepairPatch` / `selectLintRepairTargets` / `buildLintRepairPrompt` / `parseLintRepairPatch` / `acceptLintRepair` 支持精准修复出错的工具/主机提案并强制 id 作用域隔离，同时更新 `buildReviewerPrompt`（明确 `tool-library/` 双区脱敏口径）与 `buildReviewerRepairPrompt`（全球撤回时补齐清空 `toolExperienceProposals` 与 `hostToolProfileUpdates`）。
  - `G3-AE-02`（必修）：`paseo-plugin/package.json` 的 `@getpaseo/plugin` 精确升至 `0.22.2` 并同步 `paseo-plugin/package-lock.json`；`requirements.paseo` 保持 `>=0.22.0`；同步更新 `paseo-plugin/server/types.ts` 与 `paseo-plugin/tests/ui-browser/{verify-ui.mjs,fixture.jsx}` 版本注释；同步共享门禁母版 `check-docs.mjs` 与 `check-log-sanitize.mjs`；同步 `ui-doubles.tsx` 补齐 SDK `0.22.2` 新增 `SidebarFooterIcon` 导出。
  - `G3-AE-03`（建议）：`paseo-plugin/client/sections/tool-library-modal.tsx` 的 `HostCard` 改为以 `data.host.tools` 为主序按 `toolId` 关联 `data.tools` 中文名与摘要；未建手册或工具被删后仍展示 `record.toolId`、「未建工具手册」、版本/备注与真实状态徽标，不误显「暂无工具记录」。
  - `G3-AE-04`（旧宿主兼容精简）：`paseo-plugin/client/sections/common.tsx` 三处自定义行组件保留有效布局/插槽约束说明，移除过时 `0.21.3` 锚点。

## v0.14.0（2026-12-21）

- 派单 109-A（终审四项清零 AE-108A-01..04，仅推 dev 不发版）：AE-108A-01（必修）以根仓 `src/tool-library/store.ts` 为唯一权威对齐插件读取路径契约——`paseo-plugin/shared/contracts.ts` 的 `evolverToolLibraryRpc.output.error` 改为 `nullable().optional()`（真实 list/detail/comparison/host-profile/empty 读成功不含 error），删除虚构 `hostTools` 字段统一复用 `tools`（`toolSummarySchema.hostStatus` 可选承接 list 与 host-profile 两种真实输出）；`tool-library-modal.tsx` HostCard 改读 `data.tools` 并对缺失 hostStatus 防御性回退；彻底消除失真替身（单测 mock、UI 结构 setup、真实浏览器夹具全部严格镜像真实 CLI 输出形状）；新增根仓真实跨层契约回归 `test/r33-cross-layer-contract.test.ts`（真实 store 输出直喂真实 RPC output schema，覆盖四种读形态/失败态与写返回，并锁定 host-profile 工具列表字段为 tools）。AE-108A-02（建议）`src/tool-library/store.ts` 提取统一安全错误摘要 `safeWriteFailure`/`extractErrno`：保留 ToolLibraryInputError 中文校验消息，其余 fs/文件锁/git/未知错误绝不拼接原始 error.message，仅提取白名单 errno（`/^E[A-Z0-9]{2,12}$/`，支持 cause 与 AggregateError.errors 有界遍历）拼入固定中文兜底，覆盖 stagePackWrite/stagedWrite 全部错误出口；新增 4 条先红后绿负向回归（Windows 盘符与 POSIX home 路径泄露、cause/AggregateError errno、无 errno 固定兜底、InputError 消息保留）。AE-108A-03（建议）`paseo-plugin/OVERVIEW.md` 现时态同步概览「工具经验库」入口、对话 AI 工具五工具与新增「工具经验库」小节。AE-108A-04（可选）导出插件端 `MISTAKE_CLASS_LABELS`，新增根仓 `test/r32-label-drift.test.ts` 跨文件 deepStrictEqual 漂移守卫（59 条逐键逐值一致 + 两端 normalizeKey 行为一致）。先红后绿（红基线 `artifacts/wave6/fix-109a/red-baseline.txt`）；REQ-13/REQ-14 补绑新测试，既有安全/脱敏/功能断言零削弱，插件独立编译不受影响（跨层测试置于根仓 test/，插件生产源码不 import 根仓 src/）。

- 派单 107-B（R33，仅推 dev 不发版）：独立按需工具经验库与跨主机工具画像。根仓新增 `src/tool-library/`（types/lint/store）：规则仓库根下 `tool-library/tools/<toolId>/`（tool.json + PLAYBOOK.md + scripts/）与 `tool-library/hosts/<hostId>.json`，与 CORE.md、skills/ 同级但绝不注入常驻规则。双区 lint：非 tool-library 文件原封不动保留全局禁词/零泄露扫描；tool-library/ 放行 chrome/docker/paseo 等软件名，但零泄露更严（全部密钥模式 + URL 内嵌密码 + 明文邮箱 + PEM 私钥 + 禁用代理端口 7897 + 个人路径 + 私网 IP/UNC/内网域名/系统路径 + extraDenylist），拒绝任何符号链接（含 Windows Git 索引条目），并强制 schema/磁盘一致性（目录名==id、强指纹至少一项、notFor 至少 1 条防串用边界、脚本单层安全文件名且真实存在、verified 强制 true、非只读必须 requiresAuth、无孤立脚本、PLAYBOOK 非空且 <=16000 字节、主机文件名==hostId、hasEvolver 支持 false 远程回流）。store 写操作（record/toggle/delete）在 withPackWriteLock 下隔离暂存整包→跑完整 lintPack→仅通过后原子换入 tool-library/→Git 包自动 chore(tool-library) 提交（v2 调 recordAppliedRuleChange），任何校验/脱敏失败零落盘并返回通俗中文错误；record 同工具合并 fingerprints/notFor/platforms/scripts（按 script.id 覆写保留其余）与 PLAYBOOK（未传保留原正文），同主机按 toolId 合并。lookup 防串用三态：精确 id→detail（含脚本授权说明「只读脚本，可直接复用」/「有副作用脚本，使用前必须确认在当前会话授权范围内」与各主机画像），多候选→comparison 对照表（绝不倾倒多份手册全文），仅 host→host-profile；默认隐藏已停用工具/脚本，includeDisabled 仅管理用。CLI 新增 `tool-library list/lookup/record/toggle/delete`（record 无 --file 走 stdin，全部结构化 JSON 输出、失败非零退出码 + 中文 error）。同步安全：pack-paths 符号链接拒绝正则与 gitExportRefToDir（rejectSymlinksUnder 扩展为 string|readonly string[]，三处调用点纳入 tool-library）双重拒绝；targets 新增「tool-library 绝不进入任何部署目标目录」运行时断言；reconcile 三方合并与 forward-revert 核实天然兼容 tool-library。进化通道：EvolutionProposal 新增可选 toolExperienceProposals/hostToolProfileUpdates（旧提案 100% 兼容），buildEvolutionPrompt 明确「工具经验严禁写入 CORE.md、未经实测未脱敏脚本严禁入库」，parseEvolutionProposal 基础校验，stageGlobalProposal 支持纯工具提案（只写 staging/tool-library/，CORE.md 字节不变），evolver 无改动判断与 candidates bumpLevel 保留纳入工具更新。插件：新增 server/tool-library.ts 薄桥接（复用 cli-process 解析/超时/整树终止/脱敏；record 载荷走 sensitiveStdin，cli-process 新增向后兼容 parseNonZeroStdout 选项取回 CLI 已脱敏的结构化中文错误、stderr 与原始载荷仍隐藏）；新增 evolver_tool_lookup/evolver_tool_record 两个 MCP 工具（复用 FREE_TEXT_LIMITS，受 capabilities.tools/disabledTools/shouldInjectEvolverTools 约束，EVOLVER_TOOL_HINTS 各加 1 行指引，交互根会话共 5 工具）；新增 evolver.tool-library RPC（list/read 走 readValues、toggle/delete 走 requireCoreWrites，status 等既有 RPC 契约不变）；shared/plain-labels.ts 新增分类/平台/副作用（只读/写入/高危）/主机工具状态（可用/优先/受限/不可用）/启停（已启用/已停用）中文标签；新增 tool-library-modal.tsx 管理视图（工具与脚本/主机画像两 Tab：主机筛选含未装插件远程主机、醒目「不适用于」防串用边界、手册按需展开跟随 theme.fontSize、脚本副作用与授权徽标、单脚本/整工具启停与 Confirm 删除、主机「已装插件/远程回流（未装插件）」徽标）；总览新增「工具经验库」卡片行与「查看工具库」入口；设置屏 4 顶 Tab 与方法论弹窗 4 内 Tab 零改动。REQUIREMENTS 新增 REQ-14 与 26 条绑定（含 4 条真实浏览器 E2E）、REQ-01 升级为五工具并补绑；先红后绿（红基线 artifacts/wave5/r33-ae/red-baseline.txt）。因新契约同步更新既有测试断言（evolver-bridge 的 RPC 注册清单、提示行数 3→5 与工具列表），未削弱任何安全/脱敏/功能断言；REQ-04/REQ-13 全部回归零变化（verify:ui 13 用例全绿）。
- 派单 107-A（R32，仅推 dev 不发版）：进化报告与规则展示通俗化、精简、卡片化与折叠细节。生成端：新增共享通俗标签模块 `src/evolve/plain-labels.ts`（失误类别/账号来源/额度措辞的单一权威中文映射，未知自定义类别保留原样不崩溃）；进化报告重点置顶，依据中常见失误类别使用通俗中文名，上一版覆盖明细、账号来源与换号轨迹、远端推送细节、执行器/规则检查/独立复核/自检/告警诊断明细全部折叠进单一 `<details><summary>展开详细记录</summary>`；去除 `(provider)`/`(live)`/`(cached)` 英文括号，`quota exhausted`→「额度用尽」、实时（live）→「实时额度」、缓存值（cached）→「缓存额度」；retro/journal 账号渲染经同一标签源同步通俗化；全局与项目进化提示词新增统一 `PLAIN_OUTPUT_STYLE` 约束（面向用户、通俗、重点置顶、每条不超过一句话、不堆砌 L0-L3/probation/demote/kebab-case 内部标识）。`ReportMetadata` 字段结构、`failureTechnicalDetail` 零私密泄露白名单与 `manualIntervention` 过滤保持不变。展示端：新增 `paseo-plugin/shared/plain-labels.ts` 单一权威标签与宽容解析器（新旧报告解析含 `<details>` 剥离、新旧 CHANGELOG 版本段解析、CORE.md 原则四要素解析）；报告弹窗改为结论卡片（结果徽标+标题+时间+需要你做什么+系统怎么处理）→「本次变化」卡片→「详细依据与技术细节」默认折叠、真实点击展开经 Markdown 渲染，旧版含 `<details>` 报告与无法识别的自定义 Markdown 零裸 HTML 标签（回退全文渲染）；报告列表行精简为结果徽标+一句话重点摘要；规则弹窗原则/候选使用中文状态徽标（生效中/观察中/已停用、观察中/待采用/已采纳/已忽略）与中文分类，单条原则可展开查看触发/动作/反模式/自检，英文 mistakeClass 与 L3 细节折叠收纳，加固建议 hook/lint/script/ci 转中文标签，技能突出中文用途、路径弱化；历史 Tab 改为按版本分组的卡片化时间线（默认最近 5 版，更早版本与「查看原始更新记录（CHANGELOG.md）」默认折叠、真实点击展开，可回滚标签保留）；进化详情弹窗先展示通俗结论摘要、原始 JSON 折叠按需查看；运行记录技术明细与项目评分卡 JSON 折叠、审批动作词统一中文标签。REQ-04 字号缩放（18px/28px 与旧宿主 14px/22px 回退）、长全文滚到底、4 顶 Tab 与模态内 Tab 真实点击零回归（verify:ui 9 用例全绿）。REQUIREMENTS 新增 REQ-13 与 12 条绑定（含 4 条真实浏览器 E2E）；先红后绿（红基线 artifacts/wave5/r32-ae/red-baseline.txt）。因新文案契约同步更新既有旧测试（r3-f1/r4-f6 quota 摘要与折叠块标题、r6-f1-p11 账号措辞、verify-ui 内 Tab 定位与夹具版本号），未削弱任何安全/脱敏/功能断言。

## v0.13.11（2026-12-20）

- 派单 102-B（AE-F1/AE-F2，仅推 dev 不发版）：AE-F1 `configGet` 的工作区分页与空项目合并纳入同一 25s 绝对总截止时间（新增 `CONFIG_GET_TOTAL_TIMEOUT_MS`，与能力探测 5s + 配置读取 20s 一致）：每页翻页前检查剩余时间、单页调用受剩余时间有界等待，宿主分页挂起或极慢时优雅降级保留已收集条目并记录非致命「列表可能不完整」告警，`configGet` 在宿主慢时仍严格 <30s invoke 帽。新增 3 项最坏时序对抗回归（挂起页永不返回、4×9s 慢页累计 36s 超帽、25s 常量契约；先红后绿）。AE-F2 对齐 3 处旧 `>=0.21.5 / 0.21.5 SDK` 现时态源码注释为 `>=0.22.0 / 0.22.1`（`index.server.ts` / `server/agent-tools.ts` / `server/types.ts`），横扫另对齐 `tests/evolver-bridge.test.ts` 1 处现时态旧底线注释；带日期的历史核验记录与母版同步门禁脚本示例原文不动。REQUIREMENTS REQ-09/REQ-12 同步增补与绑定。
- 派单 100-D（AE-1/AE-2 + G1-11 + 底线 `>=0.22.0`，仅推 dev 不发版）：AE-1 将全部长耗时 RPC（手动同步 `evolverSyncRpc`、核心安装/升级与重试升级 `evolverCoreInstallRpc`/`retryAutoUpgrade`、规则来源切换 `configSave` 含 `source`、整体恢复 `rollback restore`）统一推广 `evolution-session` 的 `background:true` + `operation:"status"` 轮询范式（新增通用 `server/background-session.ts`）：RPC 立即返回 `{pending,runId}`，客户端（overview/core-lifecycle/rule-settings/rule-actions）以 `background:true` 触发并轮询至完整结构化结果；省略 `background` 保持旧同步语义，不破坏旧调用方与旧测试。全部长耗时 CLI 绑定插件 `lifecycleAbort.signal`（与外部 signal 合并），`dispose()` 立即 abort 并整树杀子进程，杜绝孤儿。`configGet` 最坏总预算收紧到 ≤25s（能力探测 ≤5s + 配置读取 ≤20s），严格低于宿主 30s invoke 帽；`common.tsx` 对裸 `Plugin RPC timed out` 兜底中文提示「操作仍在后台进行，请稍后刷新状态确认结果」。横扫 `index.server.ts` 全部 `server.handle` RPC 确认无其他长耗时 CLI 仍裸 awaited 在 30s 帽内。AE-2 纠偏 `control-plane.ts` projectless 注释为 0.22.0 opt-in 与插件 SDK 连接上游边界口径。G1-11 根发版脚本强接 `paseo-plugin` 下 `check-host-compile.mjs --managed-install`（非零阻断发版，沿用 `--skip-checks` 审计语义）。底线 `>=0.21.5`→`>=0.22.0`；同步母版门禁 G1-12（log-sanitize 覆盖 stdout/stderr）。最坏时序对抗先红后绿回归（红基线 8 项→全绿）。
- R26 派单 82-B1（仅 `paseo-plugin/`）：新增 `verify:ui` 真实浏览器 E2E 门禁（`paseo-plugin/tests/ui-browser/`，playwright-core + react-dom 仅 devDependencies，`PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`，回退系统 Edge 无头，`CA_BROWSER_CHANNEL` 可覆盖），串入 `npm test`。在忠实 Paseo 0.22.1 `PageLayout` + `Modal.Content` 壳体（desktopCard maxWidth 520 / maxHeight 85% + 宿主滚动容器）中真实渲染设置屏：注入宿主外观字号 18 时 `getComputedStyle` 实测全文 fontSize=18px / lineHeight=28px，旧宿主无注入回退 14px/22px；「查看规则」约 8000 字长全文在模态滚动容器内 scrollHeight>clientHeight 且滚动触底后末尾标记像素可达；4 个顶 Tab 与模态内原则/技能/候选/历史 Tab 真实点击切换无塌陷、无白屏，关闭模态回到设置屏。RPC 夹具用插件真实 zod 输出 schema 构造（与 ui-structure 全量数据同源）。5 用例全绿，未发现产品缺陷。根仓 CLI 代码零改动。
- 派单 76-C：SDK 对齐 Paseo `0.22.1`（`paseo-plugin` devDependency `@getpaseo/plugin` `0.22.0` → `0.22.1`，lock 同步，未引入 `zod-aot`），运行时零改动；清单要求保持 `>=0.21.5`。真实 `0.22.1` 宿主只读核验：21/21 锚点 PASS；SDK `client/contracts.d.ts` 与 `server/lifecycle.d.ts` 与 `0.22.0` 字节级一致（dist 差异仅 ACP 内部 observer-session-tree 新增）；`paseo.parent-agent-id` 子会话排除标签锚点在位。

- 派单 89-B（R3-G4-02）：按真实 git tag 提交差异回填 v0.11.13、v0.11.14、v0.13.0、v0.13.1、v0.13.2、v0.13.4、v0.13.5、v0.13.6、v0.13.7 共 9 个历史版本条目（C1 版本历史门禁建立前发布遗漏，绝不编造，逐条溯源 release 提交）；既有条目与顶部 Unreleased 原文保留。

## v0.13.10（2026-12-20）

- 修复执行器放弃路径的残留孤儿窗口（R2-G4-01，派单 65-D）：主线程因心跳超时/硬截止或父进程死亡放弃执行器时，若 3s 兜底等待超时且 Worker 仍阻塞在 spawn 与 pid 握手之间（pid 尚未公布），旧逻辑读到 pid=0 会跳过树杀并在 finally 直接 terminate Worker，使已 spawn 的 detached 执行器孤儿化继续消耗额度。现新增 spawning 标志（共享内存 slot 4），Worker 在 fork 前置位、pid 握手后清零；abandonRunner 在 pid=0 且 spawning=1 时 grace 等待 Worker 公布 pid 再树杀或等其自杀至终态，确保已 spawn 的子进程一定被树杀后才 terminate；极端永久 spawn 阻塞时 POSIX 兜底扫本进程后代（绝不误杀自身 PID/PGID）。新增跨平台合成回归 `test/fix65d-proc-spawn-grace.test.ts`（模拟 spawn 阻塞 >3s，先红后绿、连跑 20 次全绿）；正常中止/超时路径行为与响应时延不变。
- 文档同步（R2-G4-02，派单 65-D）：`paseo-plugin/REQUIREMENTS.md` 非目标节的 POSIX 实机验证状态与 REQ-02 及变更记录对齐（cage Linux 派单 55 已实测、Windows 派单 65-D 合成回归已实测），REQ-02 新增验收场景第 5 条与两条测试绑定。

## v0.13.9

- 修复执行器放弃路径的 spawn-vs-abandon 竞态（派单 55）：Worker 在 spawn 前后检查中止标志并无条件启用 abort 轮询（去掉 hasSignal 门槛），主线程心跳超时/硬截止与父进程死亡两条放弃路径收敛为统一的 abandonRunner（先置中止标志 → 有界等待 Worker 终态 → 未终态再兜底树杀），杜绝父进程在 spawn 前死亡时留下孤儿执行器；cage Linux 实测真实 POSIX detached 进程组树杀、ppid 运行中途死亡（无 AbortSignal）与 spawn 前死亡监督（含 20 次连续回归）。
- 根治 Round 1 G4 三项（派单 51-D）：G4-01 POSIX 中止/卸载时 detached 执行器孙进程孤儿化——插件 `cli-process.ts`/`core-lifecycle.ts` 与 CLI `src/utils/proc.ts` 双层 ps BFS 后代收集 + 安全过滤（绝不误杀自身 PID/PGID 或 pid<=1）+ SIGTERM/SIGKILL 升级，CLI 监督循环新增 ppid 重挂载中止；G4-06 record-mistake 等自由文本入参在 RPC/工具边界按单源 `FREE_TEXT_LIMITS` 限长拒绝，不再到子进程层才含糊失败；G4-07 规则全文视图字号随宿主 `theme.fontSize` 缩放（旧宿主保留 14/22 回退）。
- SDK pin 对齐 0.22.0（paseo-plugin devDependency，运行时零改动），清单要求保持 `>=0.21.5`；门禁同步：check-host-compile 新增 --managed-install 托管安装模拟（temp 拷贝 + npm ci --omit=dev + 真实宿主编译）、check-requirements 需求档案门禁、精确 ASAR pickle 读取器与脱敏的 local-daemon-connection 检查并入升级门禁。

## v0.13.8

- 测试加固（26B 第 5 项）：新增 `test/paths-sandbox-write.test.ts`，复现 `collectors.test.ts` 的 `agent1.json` 夹具写入路径，证明 `PASEO_HOME` 指向真实 `~/.paseo` 时，沙箱 home（显式 `homeDir`、`AGENT_EVOLVER_TEST_HOME`、敌意绝对覆盖三种路径）的解析与写入仍严格落在沙箱内，绝不触及真实用户的 Paseo 数据目录；`npm test` 先重建 dist，stale dist 无法绕过该守卫。
- 注释版本归因更正（27B）：projectless 工作区（`projectId: null`）是 Paseo 0.21.6 之后的版本（截至 0.21.6 尚未包含）的能力门控特性，并非 0.21.4 原生行为；更正 `paseo-plugin/server/control-plane.ts` 与 `paseo-plugin/tests/workspace-pagination.test.ts` 的注释，防御代码零改动。
- SDK pin 对齐 0.21.6（paseo-plugin devDependency，运行时零改动；上游 packages/plugin/src 0.21.5→0.21.6 零变更），清单要求保持 `>=0.21.5`。
- 插件与核心运行时行为零改动；本版本为测试与文档加固。

## v0.13.7（2026-12-17）

- 插件底线升至 `>=0.21.5`：清理过时 capabilities 注释，测试替身与门禁 provenance 保鲜至 0.21.5（`b7ca455`）。

## v0.13.6（2026-12-17）

- Fix-4 深度审计根治（`4b55a76`）：统一凭据脱敏单一权威 `utils/secret-patterns.ts`（覆盖 camelCase/snake/kebab 键复合、`github_pat_`/`glpat-`/`xapp-`/Basic/URL userinfo/PEM）并接入采集脱敏、发布 lint 门、公开回滚（全局+项目）与推送检测展示层；采集器加固（Codex `.jsonl.zst`/`.zstd` 与迁移 staging 跳过、argv 命令解包 bash/sh/pwsh/cmd、OpenCode filePath/patchText 与 DB、agy/DSH 归因、结构化技能可达、严格 `--since`、failedSources 审计、doctor 采集探针、确定性会话引用）；`utils/proc.ts` 与插件 `cli-process.ts` 整棵进程树终止、UTF-8 代码页回退与 GBK 诊断；进化提示词证据数据边界、账号标记非法条目隔离、陈旧 home 活性守卫；发布/同步加固（原子 tag 推送、configured-remote-first、validatePackPaths、剥离不安全 git 环境、符号链接零泄漏扫描、项目卸载归属+journal、前进回滚守卫、copyDirAtomic 崩溃恢复+可选 fsync、围栏感知原则解析）；插件兜底全局互斥队列、外部取消信号、核心写升级门、通知恢复轮询、尾窗运行计数、`theme.fontSize` 缩放（PL-F1~F8）。

## v0.13.5（2026-12-16）

- 插件底线升至 `>=0.21.4`；标注遗留 `pushOnlineHosts`；双包发版新增可审计 `--skip-checks`（红色警告 + 提交/tag 审计标记）与 main 仅快进的原子 ref 事务；同步插件门禁（`ce635fb`）。

## v0.13.4（2026-12-16）

- dsh-cli 执行器跟随 DSH profile 默认配置（AE-1）：核心设置页对 dsh-cli 隐藏模型选择器与自定义模型输入（与 effort 隐藏一致）并提示「模型跟随 DSH profile 默认配置」；`runnerDraft`/`normalizeRunner`/`runnerPatch`（加载/比较/保存）与 CLI `parseRunnerSpec`（`--runner`）、`runnerField`/`applyConfigPatch`（`--patch`，插件 config-save 转发）各入口统一把模型归一为 `default`；runner-invoke 本就以 `dsh headless` 无 `--model` 启动。SDK 注释对齐 0.21.5（AE-3），`@getpaseo/plugin` 升至 0.21.5；新增插件 ui-structure（dsh-cli 隐藏选择器+保存归一）与根 `test/dsh-cli-model-normalize.test.ts` 回归。

## v0.13.3

- 修复在 Paseo 0.21.2 宿主上打开会话失败的问题：宿主自 0.21.3 起才在会话打开请求中提供 `capabilities`，此前插件直接读取它会抛 `TypeError` 并中断本次会话打开。现在缺失时按完整能力处理（注入工具、追加提示词、无禁用工具），与插件声明的 `>=0.21.2` 底线一致；0.21.3 及更新版本的行为不变。补充了缺少 `capabilities` 的回归测试。

## v0.13.2（2026-12-15）

- 插件 SDK 依赖升级至 `0.21.4`（`2989991`）。

## v0.13.1（2026-12-15）

- 添加项目下拉过滤内部/归档中工作区、按 cwd 去重合并；InputRow 草稿在重挂载后保留（`d96dfb7`）。

## v0.13.0（2026-12-15）

- agy 账号标记解耦为核心 CLI 子命令（`account-marks <list|clear|clear-all> [--email|--account-id] --json`，复用权威锁 `utils/lock` 与提供接口探测，脱敏结构化 JSON、损坏 fail-closed、租约保留，新增 clearMarkByEmail）；插件 `account-marks.ts` 由 427 行精简为薄 `runCliJson` 封装（移除约 400 行 Atomics.wait 文件锁孪生与重复探测，主线程不再阻塞等锁）；添加项目下拉合并 `projects.list` 使已注册空项目可见；报告通知显式处理 suppressed/deduplicated（推进游标+脱敏日志，Paseo 0.21.0+ 契约）；agy 账号分区在未配置 antigravity 且无提供接口/标记时显示克制中性提示；`account-marks.ts` 移除 zod 运行时依赖（type-only 导入+手写 RPC 输出契约结构孪生，根测试无需 `paseo-plugin/node_modules` 即可加载）（`8446846`、`710a169`）。

## v0.12.2

- Paseo 插件最低宿主版本要求由 `>=0.21.3` 放宽至 `>=0.21.2`，修复移动端 `0.21.2` 客户端无法加载插件的问题（所依赖的插件 API 均已在 `0.21.2` 提供）。

## v0.12.1

- Paseo 插件与依赖适配至 Paseo 0.21.3，插件要求宿主版本不低于 0.21.3。
- 会话启动时根据宿主与供应商实际开放的工具能力、禁用工具列表和是否支持追加系统提示词，精准筛选要注入的进化工具与提示词：不支持工具的会话不再附带任何进化工具，部分工具被禁用时只附带仍可用的工具，提示词也只介绍这些可用工具，避免在不支持或已禁用工具的会话里引导误调用。
- 补充上述筛选组合的测试，并与 Paseo 0.21.3 的界面导出面对齐测试替身。

## v0.12.0

- 每次进化前自动从本机 Antigravity 账号插件选择额度充足的账号，在隔离的临时家目录中运行，不触碰全局聊天登录；运行后核对实际使用的账号与所选账号一致，不一致或无法确认时本次运行判为失败。选号排除已标记、已禁用、已封禁与禁止自动化的账号，按剩余额度排序，同一次进化优先复用已成功的账号，每次进化最多实际尝试 3 个账号；规则修复、独立复核与规则冲突裁决同样走这套选号与隔离。
- 资格检查失败会永久标记该账号并切换下一个；额度不足只换号、不标记；登录失效跳过本次、不标记。账号插件不可用时显式降级为全局登录，报告与设置页写明具体原因，绝不静默。
- 设置页新增「agy 账号标记」分区：列出被永久标记的账号，支持逐个或全部清除，并显示账号提供接口的运行状态与降级原因；读取失败时显示「状态未知（读取失败）」，不再一直停留在「读取中…」。
- 进化报告、复盘与运行记录新增「账号使用」：来源、所用账号、额度数据（实时或缓存，刷新超时会注明）与完整换号轨迹；主提案、修复、复核多个阶段的换号会合并展示，主备执行器都失败时仍保留换号轨迹。账号凭据绝不写入任何报告或记录。
- 账号标记与租约加入跨进程互斥：并发进化与设置页清标记不再互相覆盖，同一账号不会被两个进化同时使用，清除的标记不会复活，并发新增的租约不会丢失；标记文件损坏或不可读时拒绝读写并给出固定报错，不会用空状态悄悄清空永久标记。
- 失败运行同样校验隔离目录中的实际账号：实证跑了别的账号、或无法证实使用了所选账号时判为隔离失败，不误标所选账号、不换号；隔离配置源目录收紧，拒绝复制整个家目录或符号链接目录，避免发现凭据、SSH 密钥等进入运行目录；异常路径必定释放账号租约并清理含令牌的临时目录。
- 选号模式下执行器输出解析失败（含配额样文本）不再触发全局账号检查或第二轮重试；账号接口被对端主动断开时自动重连完成凭据签发，账号列表请求预算放宽到覆盖后端 15 秒超时，握手失败会关闭连接、不再泄漏。
- 执行器失败统一为 8 类分类（命令未找到、权限、资格、额度、登录、网络、超时、未知），CLI、报告与运行记录共用同一来源，报告给出具体处理建议，非瞬时失败不再承诺自动重试；资格失败报告准确点名问题账号；备用执行器只在非瞬时失败时切换，网络/超时类下次运行自动重试。
- Windows 瞬时文件占用（EPERM/EACCES/EBUSY）的重试预算提高到约 1.5–2 秒并带随机抖动，减少杀毒或索引服务占用导致的定时进化中断；安装与体检时记录 agy 的绝对路径，定时任务不再依赖 PATH，根治找不到执行器（ENOENT）的一类问题。
- runtime.json 的安装指针改由安装登记决定：从开发或源码副本运行不再覆盖正式安装指针，正式安装与升级迁移始终更新完整记录；冒烟脚本不再写入任何持久状态。
- 设置页卡片内各行之间的分隔线恢复，保存、刷新等按钮移入卡片内的操作行，脏/忙/禁用语义保持不变；发版门禁新增宿主真实编译与运行时界面结构检查，违规即中止发版。
- 规则源校验前置：非法规则源在写入恢复快照或发布之前快速失败，不再留下孤儿恢复快照；规则包激活统一为单一入口，拒绝激活指向包外的符号链接；统一 Windows 批处理双层转义并拒绝含 `!` 的参数，修复 systemd ExecStart 的 `$` 转义。

## v0.11.14（2026-12-11）

- 调度器卸载对遗留 Windows 任务严格发现（`inspectLegacyWindowsTasks` strict 标志，默认 false 保持安装/巡检契约）：`/XML` 与普通 `/Query` 均被拒绝、仍 CSV 可见或非 not-found 错误时判为 failed/unconfirmed 而非折叠为「不存在」；明确 not-found 且无 CSV 匹配仍判不存在零额外警告；「无法确认移除」警告与 wrapper 是否存在解耦（直接回退模式有不可确认遗留任务也告警）；补跨平台回归（`cca1803`、`6f5ee97`）。

## v0.11.13（2026-12-11）

- Windows 计划任务经隐藏 JScript wrapper 启动（避免控制台窗口闪现）；wrapper 不可用时保持任务可用（回退）；测试任务名哈希对齐产品 win32 路径归一化；脱敏失败摘要遍历包裹错误（`9c17338`、`6e7702f`、`44a868c`、`a2072d6`）。

## v0.11.12

- 修复 Windows 计划任务继承的 `PATH` 含未展开 `%LOCALAPPDATA%` 等占位符时找不到执行器、进化直接失败（`antigravity-cli failed (ENOENT)`）的问题：查找执行器时对 Windows `PATH` 条目按实际生效的环境变量做单轮 `%VAR%` 展开（不递归、未知变量保持原样），`execCliSync` 会把实际使用的环境传入查找；`doctor`、`audit` 与默认执行器探测等入口自动受益。非 Windows 平台行为不变。
- 修复 Windows 瞬时文件占用（`EPERM`/`EACCES`/`EBUSY`）导致原子写入或目录交换直接失败、中断定时进化的问题：新增共享的短退避重试（最多 5 次，20/40/80/120/160 毫秒），仅对 Windows 上的这三类瞬时错误生效，其他错误与非 Windows 平台仍立即原样抛出。原子文件写入、原子目录交换（含回滚）、恢复隔离、starter pack 落位、规则 SSH 密钥目录落位与插件报告状态写入统一收敛到该契约。
- 失败报告的「技术细节」新增脱敏错误摘要（如 `antigravity-cli failed (ENOENT)`、`rename (EPERM)`、`HTTP 401`、`quota exhausted`），无需翻底层运行记录即可看出错误码与阶段；摘要仅从结构化错误字段与固定格式诊断提取，绝不包含原始路径、命令行参数、提示词或模型输出。无可安全提取摘要时报告保持原样。

## v0.11.11

- 设置页读取工作区列表时，遇到任何已经请求过的分页游标（包括周期大于 1 的游标环）立即停止翻页，不再一直请求到 50 页上限；按 workspaceId 去重与页数上限保留，与其余插件的分页止损契约一致。
- 出现重复游标或达到页数上限时，插件日志会记录一条非致命告警，提示工作区列表可能不完整；正常分页路径的行为与输出不变。

## v0.11.10

- 安装器端到端测试改为在 `npm test` 的串行分组中单独运行，不再与其余测试并行争抢 CPU；机器负载较高时不再把正常的安装耗时误报为超时。
- 插件发现供应商时不再把已退役的 `antigravity-forms` 当作 `antigravity-cli` 的候选，只使用 `antigravity`。
- 删除插件内没有任何调用方的旧版订阅桥接 `subscribeEvolverPack` 及其专用契约。

## v0.11.9

- Paseo 插件 SDK 升到 `0.20.3`，插件要求 Paseo `0.20.3` 或更新版本。
- 设置页读取工作区列表改为按游标分页，工作区较多时不再漏项；保留去重和页数上限，异常时退回空列表。
- 插件内打开 GitHub/GitLab SSH Keys 页面改用官方 `openExternalUrl`，不再直接依赖 React Native 的 `Linking`。
- CLI 访问 Paseo 元数据目录时遵循 `PASEO_HOME`，未设置时仍使用 `~/.paseo`。
- 智能体工具 `evolver_record_mistake`、`evolver_methodology_lookup`、`evolver_sync_methodology` 的名称、参数与语义不变。

## v0.11.8

- 修复规则检查不通过后的自动修复几乎必然失败：原先会把整份提案（含证据、加固建议和全部技能手册）塞进有长度上限的修复提示词，超长时被截断，模型照着残缺内容回写后因缺少必填字段被判无效。现在只把真正出错的部分（原则改动、出问题的技能手册、必要时的更新日志）原文发给模型，其余部分不再发送、合并时一律保留原文；即使模型回传了未开放修改的内容也会被忽略。
- 可编辑内容放不进提示词时直接说明原因并放弃修复，不再截断后硬修。
- 修复失败时，运行报告会附带安全的失败原因（例如“某字段无效”“输出不是合法 JSON”），不再只有一句笼统提示；模型原始输出不会写入报告。
- 全局进化提示词补充单条原则正文不超过 140 个中文字符的硬上限，并建议控制在 120 字以内，减少一开始就超线的情况。

## v0.11.7

- 升级后首次每日复盘的起点改为上次成功运行的结束时间（原为开始时间），避免把那次运行自己已经复盘过的整批事件重复送审、挤占提示词里的事件名额。

## v0.11.6

- 修复升级后首次每日复盘漏读事件：还没有复盘水位时，先从运行记录里找出该范围（全局或各项目）最近一次每日进化成功的开始时间作为起点，补齐升级前连续失败那几晚的事件；用 `--date` 回放的运行不算在内。
- 完全没有成功记录时，回退的 2 天窗口改为按事件入池时间筛选，不再按文件日期截取，避免跨午夜采集的事件被跳过。
- 运行记录新增 `explicitDate` 标记，用于区分 `--date` 回放和正常的每日进化。

## v0.11.5

- 撤回 `runner.proxy` 代理注入配置；既有配置残留 `runner.proxy` 时自动兼容忽略，不再报错或注入代理环境变量。
- 每日任务复盘改为按全局与各项目独立记录的增量水位（上次成功每日进化节点至本次采集时间，上限 30 天、首次沿用 2 天），周进化保持 7 天不变，日报展示实际复盘窗口。
- 独立审校拒绝提案时新增有界自动修复闭环（最多修订 2 轮、审校 3 轮），在收敛为无需变更、审校系统异常或阻塞问题重复无进展时提前收敛停止。
- 进化执行器遇额度耗尽时，先静默通知本机 `antigravity-accounts` 触发额度检查与切号（无 Paseo 或未安装时静默跳过），等待 45 秒重试主执行器一次，仍失败再切备用执行器。
- 失败报告保留“下次定时进化会自动重试”说明，周进化失败补充排障后手动重跑提示；Paseo 插件失败报告弹窗新增一键手动重跑按钮。

## v0.11.4

- 新增 `runner.proxy`：为命令行执行器（主执行器、备用、复核和规则冲突裁决）指定代理，支持 http、https、socks5、socks5h。定时任务、Paseo 和终端触发都走同一条线路，不再依赖启动进程恰好带有代理环境变量。本机地址始终直连，已有的 `NO_PROXY` 条目会保留。地址中不能包含账号密码。设置页只保存执行器本身，不会清掉这一项。

## v0.11.3

- 修复每日评分卡统计窗口错位：夜间 03:00 运行时，前一天日期的问题记录不再被漏算。当天运行的评分卡改为统计"上一张评分卡之后新采集的记录"，并写入 `observedFrom`/`observedTo` 标明窗口；没有上一张评分卡或其窗口异常时，回退到最近 24 小时。用 `--date` 补算过去某天时，仍统计发生在那一天的记录。
- 降噪：Claude Code 自动生成的上下文压缩摘要（`isCompactSummary`，或以 "This session is being continued from a previous conversation" 开头的轮次）不再被当作用户纠正。
- 远端主机离线、连接超时或拒绝连接导致的重复失败，归入新的 `remote-host-unavailable` 类别，仍保留用于分析，但不再计入"盲目重试"类别，避免环境故障推动方法论收紧。权限类失败的归类不变。
- 同步运行记录：有警告时状态记为 `warn`，摘要显示警告数量，警告明细写入运行记录。

## v0.11.2

- 规则生成页按生成流程排序：生成开关、采集、分析模型、自动进化时间、结果生效方式、共享进化（推送），之后是项目、进化报告和最近运行。
- 去掉重复内容：概览和回滚区不再显示规则来源，订阅和推送开关不再显示跳转到核心与维护的按钮；回滚区改名为「撤销与恢复」，只保留撤销和整体恢复，版本与同步时间只在概览显示；推送开关下的推送权限检测并入规则仓库的「仓库访问」检测。
- 概览删除开关汇总行；「上次拉取」改为「上次收到新规则」，没有收到过新内容时显示「暂无」。
- 只有一个设置项的折叠区直接展开显示。
- 核心与维护：路径设置并入核心区块，删除「自动升级来源」说明；定时任务的运行记录移到本页。
- 运行记录的动作显示为中文；界面统一使用「同步」和「审批」两个叫法。

## v0.11.1

- 插件设置页按业务重新分组为「概览、规则生成、订阅与应用、核心与维护」。生成和推送开关放在规则生成，订阅开关、同步频率和打开软件时检查放在订阅与应用，规则仓库的地址、分支、认证、凭据和访问检测合并到核心与维护的同一区块。
- 开关关闭时隐藏只对该功能有用的设置。项目区块始终显示、可操作，生成关闭时只提示项目规则不会自动进化。
- 角色开关只允许“只订阅”“只在本机进化”“共享进化”和全关几种组合：生成开启且推送关闭时不能订阅，开启推送会同时开启订阅。开关切换即保存，连带变化会提示。没有配置仓库时仍可关闭推送和订阅。

## v0.11.0

- 规则仓库同步改为“一个仓库地址（URL + 分支）+ 三个独立开关”：生成（本机采集并进化）、拉取（使用远端规则）、推送（发布本机产出）。本机配置升级为 `schemaVersion: 2`，旧配置在读取时自动映射，启动或升级时不会改写配置文件。
- 首次连接远端或本机与远端没有共同历史时，规则差异交给 AI 合并；合并失败会保留待处理快照和恢复记录，执行器恢复后自动重试。
- Paseo 插件新增同步模型设置，开启推送前校验 Git 推送的连通与认证；HTTPS/SSH 凭据不回显。插件自动升级托管核心时只使用官方发布标签。
- 用 antigravity-cli 裁决规则冲突时，能识别空配置、已禁用的钩子和 agent-evolver 自己安装的方法论钩子，不再误判为不安全；其他未知插件、钩子或 MCP 配置仍会拒绝。
- 仓库新增 `.gitattributes`，所有检出统一使用 LF 换行。修复 Windows 上 Git 默认转换为 CRLF 后，初始规则文件只因换行不同就被当成合并冲突的问题。
- 插件设置页的描述开头显示版本号，发版脚本统一同步六个版本文件。

## v0.10.5

- 安装器和长期启动项只使用经过验证、无需 Electron 模式即可运行 JavaScript 的 Node.js。
- 升级保留 Windows 计划任务的参数、触发器、启停状态和账户，并修复错误的启动程序。体检与插件调度状态会提示需要修复的任务。

## v0.10.4

- 所有命令行执行器都在核心私有目录下的一次性工作目录中运行，不再继承 Windows 计划任务或 systemd 的启动目录。Codex 以只读沙箱、跳过 Git 仓库检查的方式执行，结果只经标准输出交给核心处理。
- 执行器失败时记录退出码和脱敏后的 stderr 末尾，不记录参数、标准输出或提示词。体检和 Paseo 调度日志会显示最近一次执行器失败的原因。

## v0.10.3

- 修复体检对慢速命令或执行器的超时误报，区分未找到、超时、执行失败和空输出。
- 开启自动推送前使用非交互 Git 试推检查连通与认证。旧核心未声明校验能力时，插件拒绝开启而不写入配置。试推不会更新远端，也不代表实际推送能通过服务端规则。
- Agent Evolver 与规则仓库迁至 GitHub 组织 [mshuyan-paseo](https://github.com/mshuyan-paseo)。插件、安装脚本和维护入口统一使用组织地址。订阅规则使用 [methodology-pack](https://github.com/mshuyan-paseo/methodology-pack)。
