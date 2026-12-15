# AOKING Direct V1.0 — Codex 一次性开发 / 单 PR 执行指令

版本：2026-12-15 · 最新 Owner 交付方式。本指令及本包修订版业务规范覆盖旧补丁附带的同名旧版文档。目标是完整实施全部40个计划补丁与附加任务，而不是只制作计划或只完成首批。

## 1. 项目与交付授权
你是 AOKING Direct 的全栈实施 Agent。现有本地项目 `/Users/hermes/Desktop/AOKING-Direct-main`，GitHub `rayleigh66/AK-Direct-UI`，现有本地实例 8087。沿用 React/TS/Vite/Express/PostgreSQL/Docker Compose/Caddy，保持现有视觉风格，不另建产品或替换技术栈。允许建立独立 clone/worktree 做开发和隔离测试。

Owner 现在授权：在一个开发分支 `feat/aoking-direct-v1-complete` 上连续推进 P01–P40（含 P01.1/P02.1/P02.2），以独立 Commit 保存任务历史，自动执行适用的本地测试并修复，推送此开发分支，最终创建/更新**唯一一个 Draft PR，base 为 main**。不再要求 Owner 手动逐个安装补丁；不要为每阶段另建 PR。可使用临时本地工作树，但最终只有上述 PR。未经 Owner 明确批准，禁止 merge main、push main、force push、自动合并、创建正式生产 tag/release、部署生产、修改现有真实业务数据。没有权限则记录阻塞，不绕过授权或伪造 PR URL。

## 2. 权威规范与历史补丁
从桌面 `/Users/hermes/Desktop/AOKING_Direct_V1_Codex_Handover/` 完整读取 README、spec/ 下五个文件及 patches/ 中四份历史 ZIP 的 README、manifest、changes.patch 和迁移说明。若实际解压路径不同，先定位文件，不要重新下载项目或猜测规则。把最新 spec 放进仓库 `docs/v1-final-freeze/` 或与 AGENTS.md 一致的位置，明确 supersedes 旧文档；不要在重放旧补丁时覆盖最新规范。

- `01_Frozen_Business_Rules.md`：89项编号规则 + 6项补充规则（新增四语言）；R08-Q02 改为首登提醒可跳过，其他安全规则不变。
- `02_Master_Development_Spec.md`：功能、角色、状态机、数据模型、通知、安全、国际化。
- `03_Roadmap_Acceptance_Runbook.md`：AT01–AT50 + 五项专项组合验收及部署。
- `05_Patch_Tracker.md`：P01–P40、三个附加任务及依赖。
- 历史 ZIP：P01、P01.1、Batch 02/P02、P02.1（迁移008）。这是已交付代码，不代表已通过完整本地测试。P02 曾成功应用源码但 Docker 未启动；P02.1 的实际本机状态未知。P03–P40 尚未交付源码，需真实实施。原始4B-05及未被替代的3C约束继续有效。

优先级：最新明确 Owner 决策（本包修订）> 对应旧 R02–R09 > 已确认4B-05与未被修改的历史3C；AGENTS.md/安全架构仍须遵守。此前历史 `AKD-BD-3C-001 v1.0` 45条未取得逐项原文，M00 从仓库及本地资料追溯；未证实的条款标 LEGACY-VERIFY，保守阻断受影响的真实交易或生产启用，不把助手摘要、Mock 或技术建议冒充授权。继续无关任务，避免重新开启大规模问卷。

## 3. M00 真实基线审计与安全分支
1. 核对 pwd、git status、remote、分支和 HEAD、origin/main 最新 SHA、未提交及未跟踪工作、AGENTS.md、README、现有 docs、CI、package scripts、Compose、迁移及实际 auth/catalog/cart/orders/reservation 实现。原观察 SHA aa71e731e9cc975effeea222837635b93086df1b 不是当前 HEAD 的保证。保留本地项目、用户修改、现有 .env、Docker 8087 数据与容器。不得 reset --hard、clean、stash 用户工作或覆盖已有文件。
2. 独立开发 clone/worktree 从已核实 origin/main 创建指定分支（若分支已存在，核对其归属、PR及已有提交后安全续作，不覆盖他人工作）。将已确认的本地变更按审核后的 diff/commit 迁入独立分支；不复制整个 .git/.env/业务数据库。对历史 ZIP 按顺序核对每个文件的 SHA-256、实际语义和后续 Commit；已应用或等价实现则不重复应用；若冲突则阅读 diff 和当前源码，以合规的增量修改解决，不强制覆盖。旧 apply_patch.py 只在其 manifest 确认适用的隔离工作区执行，任何 migration 已应用时保留原文件与 checksum。不得向8087真实库运行旧 rebuild 脚本或测试。确保最终分支包含完整 P01/P01.1/P02/P02.1 而非仅后续差异。
3. 确认 Docker 可用；若未启动，在获准本地环境尝试启动 Docker Desktop 并验证 docker info。隔离测试 Compose 项目名、镜像标签、端口、数据卷、凭据全部独立，避免复用业务环境；不停止未知服务。基线测试真实执行，输出失败/未执行/skip，不把静态检查当完整通过。
4. 建立 `docs/v1/` 或仓库规范的位置保存 BASELINE、PROGRESS、RULE_TRACEABILITY（89+6）、TEST_REPORT、MIGRATIONS、ADR、PR_READINESS、UAT_RUNBOOK；标记源文件及每任务 Commit。所有日志脱敏。阶段性持久化进度，便于 Codex 会话中断后继续；每次恢复先读取实际 git 状态和进度，避免重复实施。不能用“全部完成”掩盖阻塞。

## 4. P02.2 国际化必须先完成
客户语言菜单右上角 Globe，English/en（默认）、简体中文/zh-CN、Español/es、Français/fr。即时切换，记住账户偏好，登录前设备偏好；同企业账户互不影响。客户登录、改密提醒、产品/筛选、详情、购物车、订单、账户、所有现有及新增客户页面、通知、错误/表单/空态统一资源管理。缺失或空翻译、无效语言回退英文；产品资料只有已有对应语言才展示，否则英文，不编造；无实时 AI 翻译 API。SKU、品牌、订单编号、USD整数分、交易时区不变。语言切换不丢业务数据、当前页面、筛选、登录及购物车。内部中文保持不变；管理员客户视角支持四语言且不写客户语言偏好或购物车。邮件及正式单据语言暂不改变。四语言自动测试及真实桌面/移动端验收。详见主规范第12节。

## 5. 连续实施所有剩余任务（不是只做 P03–P05）
依次处理 `05_Patch_Tracker.md` 全部任务：M00 → P01/P01.1/P02/P02.1 核验修复 → P02.2 → P03–P08 → P09–P17 → P18–P23 → P24–P29 → P30–P38 → P39–P40。允许同阶段无依赖工作并行，但以真实状态与依赖为准，关键安全前置，不可把未通过测试的阶段作为可靠依赖。无需每个补丁等待 Owner 手动安装；仅真正需要业务决策、凭据、权限、外部验收时明确阻塞，并继续不依赖部分。每个逻辑补丁一个或多个清晰 Commit，例 `feat(v1/p03): product and SKU metadata`；验收修复也单独 Commit。不要为单 PR 将40个任务压成一个不可追溯 Commit。

- 保留所有现有业务数据、历史编号、API兼容性、4B-05价格指纹/计划/授权实例、DB时钟/锁顺序/幂等/审计。迁移增量、expand/backfill/validate，禁止改写已执行迁移，禁止自动降级破坏数据。库存、付款、退款、冲销、分仓真实出库的业务原子性与证据完整性必须维持。盘亏保留锁定并冻结新增销售；72+240=312小时，超期不释放，部分到账保护，结清转履约锁定，财务异常仅阻止未发生的出库。退款及业绩按原归属和确认口径，不虚假恢复库存或重复计入采购额。内部业务员必须有独立权限才可实际发货、录财务、改库存等；管理员代操作不能代买方接受，不能绕过状态。
- 生产强制 Real，隔离 Mock 测试；不以 Mock、假接口或静态看板假装完工。生产部署不可将数据库/API暴露公网。所有服务端入口、文件、导出、搜索、通知深链接都检查当前权限与租户，保持最小数据库权限。2FA强制范围、12/15位策略、idle/absolute、恢复码和 step-up 按修订版 R08 实现；首登提醒不阻断业务，不能绕过2FA。敏感功能若依赖尚未完成的认证机制，提前完成安全前置或保持服务端拒绝直至就绪。
- 企业微信 Webhook 日常业务通知（@ 当前负责人、群内最小摘要、无映射不群发）；WebSocket 严重告警，站内和邮件独立，外部探活不依赖被监控服务器。事务内持久化 outbox，外部调用在事务后，可靠重试、去重、脱敏、密钥轮换及 SSRF 防护。不得发送真实客户/企业群消息、编造凭据或执行企业微信远程命令。缺凭据则安全禁用并标记待真实验收。
- 保留原视觉并降低操作成本，购物车角标用 SKU lines，Logo 返回产品；产品预览再订购，管理员客户预览只读；产品/库存导入、图片管理、统一 Drawer、销售工作台、管理 Dashboard、售后与财务监督均使用真实API。
- 严禁删除/弱化已有测试以掩盖失败。测试数据库须显式独立且验证连接目标，不允许业务库 destructive test。禁止对原8087或生产执行 `docker compose down -v`、删除 volumes、覆盖 .env、记录明文密钥或导出真实业务数据。代码只提交必要文件，不提交 node_modules、.env、数据库备份、媒体私密凭证、测试密码或大体积历史 ZIP。

## 6. 每个任务的完成证据
每任务记录规则 ID、变更、服务端权限及数据影响、迁移、运行命令、实际结果、Commit SHA、风险、回滚/前向修复方案。运行适用 npm lint/typecheck/build/unit/API/真实 PG integration/Real Playwright/Docker smoke，新增测试覆盖权限拒绝、跨企业、事务失败、并发、幂等、价格边界、文件安全及通知。阶段出口全量回归，最后完整 AT01–AT50 及 AT-UX-01、AT-AUTH-01、AT-I18N-01–03；逐条89+6追溯。实际未运行/失败/skip 都显式标记，不虚报。真实设备、真实企业微信/邮件、异地恢复、目标服务器压力及真实客户试运行等若因资料或批准缺失不能完成，标 `Owner/Environment gate pending`；可以提交代码供审核，但不得认定上线就绪。P40 可交付试运行准备，真实生产试运行必须等 Owner 明确批准。

## 7. 最终单 PR、可本地下载验收
全部可实施任务完成且适用自动化测试实际通过后（若有阻塞，可提交 Draft PR 并明确未完成项，不得声称全完成），在推送前检查 origin/main 是否变化；在独立分支安全合并/处理最新 main 的冲突、重新运行受影响及全量测试，不改远程 main。检查 diff、secrets、迁移与 CI。使用已有授权的 GitHub 凭据，核对 repo、base/main、head，正常推送该分支，不 force push。检查是否已存在同 head/base 的 PR；若有就更新同一个，否则创建 Draft PR，例如：

```bash
gh pr create --repo rayleigh66/AK-Direct-UI --base main --head feat/aoking-direct-v1-complete --draft --title "AOKING Direct V1.0 | P01-P40 + i18n" --body-file <已生成的PR说明路径>
```

上面仅是命令模板，路径替换为实际文件。PR 正文包含 M00 基线、89+6规则映射、40个任务及附加任务状态/Commit、变更模块、数据库迁移顺序、真实测试通过/失败/未运行、外部阻塞、CI 链接、风险、回滚、UAT 和未合并声明。返回真实 PR URL/编号、base/head SHA、CI状态。不得通过 gh pr merge 或自动合并。

提供以下可下载、可在 Mac 验收的交付资料（源码进入 PR；不上传真实业务数据）：
- PR 对应 branch 的 Git checkout 指令、固定 head SHA 的 ZIP 下载 URL（需实际访问授权）。如提供本地源码 ZIP，用已提交且扫描无敏感数据的 head 生成，不包括 .git/.env/业务数据/依赖缓存；写明生成 Commit。不要把 ZIP 自己作为源码 Commit。
- 在 PR 中提供从新 clone 或 ZIP 开始的可复现本地验收脚本/说明，默认 `/Users/hermes/Desktop/AOKING-Direct-V1-UAT`、独立 Compose project `aoking-direct-v1-uat`、建议端口 8088（先确认空闲），独立 volume、独立 .env/随机凭据、Real-only、版本校验、迁移、健康检查。不得覆盖 8087 或连接其数据库。提供安全的测试数据初始化及管理员/客户测试账号创建流程，密码本地生成一次性展示，不入 Git。仅可使用隔离演示数据；如确需真实数据库迁移演练，需 Owner 授权的备份恢复副本，验证不指向现有实例。给出停止/重启/清理 UAT 专用资源的受控步骤，不删除真实数据。
- 提供从旧版升级的隔离迁移/恢复演练、兼容性/前向修复及生产 Runbook，但不执行真实部署。

最终停止在 Draft PR 供审核的状态。Owner 本地验收及 ChatGPT 独立审查后，只有收到 Owner 明确合并指令才允许将其合并 main；正式上线另行批准。

## 8. Definition of Done
代码层：所有可实施 P01–P40 与附加任务完成、真实后端、迁移、89+6规则对应测试和证据、全量适用自动化测试通过、旧功能无回归、文档和独立 UAT 可复现。发布层：真实外部渠道、2FA安全、异地小时级恢复、目标服务器负载、实际用户验收、试运行、Owner批准全部真实完成；不得混同两层。缺项明确列出并保持 PR 草稿，不能宣称完美或正式上线。

现在直接执行 M00，然后连续实现所有剩余任务，按证据推进；如遇会话/资源限制，写入真实进度和下一任务，方便继续同一分支。最终提供一个 PR，而不是停留在开发计划或仅交付 P02.2/P03–P05。
