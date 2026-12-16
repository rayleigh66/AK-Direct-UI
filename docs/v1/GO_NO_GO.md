# AOKING Direct V1.0-RC1 · Go / No-Go 与发布门禁

更新：2026-12-16 · 维护：Lead（Engineering Director）· 审核输入：PM/QA/Security/Architect/Finance/Test Kit
候选：`feat/aoking-direct-v1-complete` · **HEAD `bf53b7a`**（`c63dcc7` + F6 多仓分次出库修复 + QA/PM/架构/RC 文档；`c63dcc7` = `f7c8b5f` + roles 列授权 + G-24 payload）· Draft PR #22 · 迁移 001–016 · `schema_version=v1.0`
关联：[ACCEPTANCE_MATRIX.md](ACCEPTANCE_MATRIX.md) · [ACCEPTANCE_RC_SUMMARY.md](ACCEPTANCE_RC_SUMMARY.md) · [PRODUCT_GAP_REGISTER.md](PRODUCT_GAP_REGISTER.md) · [RC_TEST_REPORT.md](RC_TEST_REPORT.md) · [ARCHITECT_RC_REVIEW.md](ARCHITECT_RC_REVIEW.md) · [FINANCE_RC_VERIFICATION.md](FINANCE_RC_VERIFICATION.md) · [SECURITY_REVIEW.md](SECURITY_REVIEW.md) · [RC_DEPLOYMENT_GUIDE.md](RC_DEPLOYMENT_GUIDE.md) · [RC_BACKUP_ROLLBACK.md](RC_BACKUP_ROLLBACK.md) · [OWNER_UAT_GUIDE.md](OWNER_UAT_GUIDE.md) · [TEST_KIT_V2.md](TEST_KIT_V2.md)

## 1. 结论（Decision）

| 决策对象 | 结论 | 说明 |
|---|---|---|
| **RC1 内部工程收尾 → 提交 Owner RC 验收** | **CONDITIONAL GO** | 代码/迁移/自动测试/UI/Test Kit/RC 手册/安全复核已落盘；G-07 runtime 授权、F1 释放风险守卫、F2 过期锁、G-24 通知 payload/投递、RBAC 角色权限、F6 多仓分次出库 `all_done` 等 RC 阻断项已在 `f7c8b5f`/`bf53b7a` 修复。**Architect 独立复核（`bf53b7a`）结论：Go（附残留/条件）**；Lead 本地 PG 24/226 + security 65 + frontend 958 全过。**最终条件**：QA 在 16 迁移最终 SHA 的 UI/报告回填、Test Kit 015/016 栈复测回填、最终 CI 8/8 全绿。验证结果以 `RC_TEST_REPORT.md` / `ARCHITECT_RC_REVIEW.md` / `TEST_KIT_V2_TEST_REPORT.md` / PR checks 为准。 |
| **合并 `main`** | **NO-GO（当前）** | 仅 Owner 明确批准后另行决定；本 PR 保持 **Draft**，不自动合并。 |
| **生产部署 / 正式 V1.0 发布 / 正式 tag** | **NO-GO（当前）** | Owner 门禁未完成（真实域名/DNS/TLS、生产凭据/密钥、真实通道、异地备份/PITR、目标机容量、真实设备、真实客户试运行、Owner UAT 签字）；未执行任何生产部署/发版。 |
| **真实客户/群/邮箱外发、真实外部服务** | **NO-GO** | 真实企业微信/SMTP/WS/外部监控未配置、未授权；当前仅 stub/测试目标与生产禁用；无真实外发。 |
| **真实生产数据/不可逆数据库操作** | **NO-GO** | 未授权、未执行；所有测试均在隔离环境。 |

> 一句话：**RC1 可进入 Owner 验收/评审，但不是生产可发布状态；当前不合并、不部署、不正式发布。**

## 2. 内部工程证据摘要（`f7c8b5f`，2026-12-16）

| 项目 | 结果/证据 |
|---|---|
| 迁移 | 001–016 全新执行、重复执行幂等；006→016 升级；016 风险释放守卫；`readiness` 要求 `016_release_risk_guard.sql`；迁移 SHA 见 `MIGRATIONS.md` |
| 后端单元 | `npm run api:lint` 通过；`npm run api:test` **19 文件 / 432 tests** |
| 后端集成（真实 PG，lead 55433） | **24 文件 / 226 tests 全过**：含 P15 定价链 7、P13 生命周期 3、P11 代操作 3、P23 runtime 导出 5、P30/P35 8、P24–P29、notifications 13、finance 13、p15/p11/安全回归 |
| 安全独立套件 | **12 文件 / 65 tests 全过**（审计脱敏、CSRF/413、runtime guard/最小权限、015 绑定列、维护模式、preflight、导出公式注入、模板注入、Webhook SSRF、P11 proxy、Test Kit 守卫、runtime 导出）|
| 前端 | `npm run lint` 通过；`npm test` **73 passed / 5 skipped 文件；958 passed / 27 skipped tests**；`npm run build` 通过 |
| 真实浏览器（历史/RC 证据） | `2dff901`：全量 81 项 **56 pass / 25 skip / 0 fail**；RC 栈（8090/55492）定向 21/21；`f7c8b5f` 的新增（G-07 runtime、016、P30/P31/P32/P35 UI）由 QA/Architect 复验中，以最终 `RC_TEST_REPORT.md` 为准 |
| 失败关闭/恢复 | 15 迁移恢复演练 RTO 2.00s、RPO 22s（QA）；Architect 15 迁移演练 RTO 1.94s；恢复后 146 表/订单/审计/媒体校验通过；`f7c8b5f`（16 迁移）由 QA 复跑 |
| 负载（本机 loopback，非目标机验收） | RC 8090 `/api/catalog/products` 8c×20s：9,485 请求/0 错误，p50 4.62ms / p95 77.5ms / p99 82.89ms；早前 QA 场景见 RC_DEPLOYMENT_GUIDE §8；目标 2vCPU/4GB 真机容量仍为 Owner 门禁 |
| CI | `0fc04f4` 8/8 全绿；`06f4ffd` 暴露 E2E 断言错误（已修）；`be65b07` 暴露随机密码序列 flake（`2dff901` 修）；CI 新增 security regression 步骤；`f7c8b5f` 运行中，最终以 PR checks 为准 |
| Test Kit v2 | 隔离栈 `akdv1-testkit-v2`（18092/55493）实测（014）：13 账户真实 TOTP、5 企业/8 客户、10 产品/71 图/21 SKU、6 订单、财务/履约/售后/更正/通知/审计场景；`--verify` 48/48、重复安装幂等、无交易卸载、有交易拒绝 exit 4、`--retire`、生产禁用/受保护栈守卫；证据 `test-kit/v2/evidence/`；**015/016 栈复测由 Test Kit 收尾回填**（已确认 G-07 无需 workaround、G-24 无死信、F6 修复后两仓分次出库验证中；`bf53b7a` 上 Architect 已验 016 迁移/恢复） |
| 安全结论 | `SECURITY_REVIEW.md`：**Conditional Go**；阻断 0、开放高危 0；已修闭环 6；中残留 2（R-3 绑定列 UPDATE 保留 + 015 触发器纵深防御；R-4 CSRF 未做会话绑定轮换）；低残留 7；真实环境/Owner 门禁 5 组 |
| 架构结论 | `ARCHITECT_RC_REVIEW.md`（终版，`bf53b7a`）：**Go（附残留/条件）**；初版 No-Go（G-07/`release_note`/RBAC/016）→ `f7c8b5f` 修复 → 新发现 G-24 死信 → `c63dcc7` 修复；TestKit 再发现 F6 多仓误判 → `bf53b7a` 修复；终版独立复验（真实 runtime：G-07 P24–P29 闭环、F1/F2/G-24 delivered、RBAC grant/revoke 200、F6 两仓分次出库、授权扫描归零、103/103、016 迁移/恢复 RTO 3.24s） |
| 财务独立验证 | `FINANCE_RC_VERIFICATION.md`：P23 导出真实 runtime 修复通过；F1/F2/F3 发现（F1/F2 已在 `f7c8b5f` 修）；P11 proxy 不绕过财务；P13/P15 runtime 验证 |
| 验收矩阵 | `ACCEPTANCE_MATRIX.md`：49 需求行（P01–P40+子项+追加 A1–A6）+ AT01–AT50+5 专项；`2dff901` 时点 4 COMPLETE/44 PARTIAL/1 BLOCKED_OWNER、AT 42 PASS/9 FAIL/4 NOT_RUN；`f7c8b5f` 复验后更新（P30–P35 UI、G-07 相关 AT 预期改善；未验证项仍不得计 PASS） |

## 3. 已知风险与残留（`f7c8b5f` 后仍存在/需 Owner 知悉）

### 3.1 内部可实现但未完成/未充分验证（不阻断 RC 评审，但不得宣称全部完成）
1. **F6 多仓分次出库**：`bf53b7a` 已修并由 Architect 真实 runtime 复验通过（两仓：首仓后 CONFIRMED/PARTIALLY_DISPATCHED、次仓后 SHIPPED/EXHAUSTED）；仓库内尚无多仓分次出库自动化用例（架构师 R-08），由 TestKit 015/016 轮复验/补测；**P17 并发专项矩阵**未系统化（已有 P11/P15/幂等/回滚/并发更正/超库存/重复 dispatch 测试）；**P07 冻结/盘亏 outbox 通知**未接；**P13 无采购降级无定时 sweep**（仅财务事件驱动，需 RC 后补或 Owner 接受）。
2. **admin 代操作**仅订单域（P11 orders）；财务/履约/售后模块未接代操作；**P26 PDF** 仅 WinAnsi（CJK 显示 `?`，HTML 全 Unicode）；无 PDF/A/嵌字体。
3. **P30/P31/P32/P35** UI 为 RC 新交付，真实浏览器 E2E 由 QA 在最终 SHA 复验；部分经营指标（逐单未结清/耗时/库存周转、售后 SKU 维度、快速订货 priceBreakdown/floor）后端未提供，UI 显示 N/A/说明。
4. **P33/P34**：真实 WeCom/SMTP/WS 未接线/未真实发送（仅适配器/worker stub/生产禁用/告警生产者/探活脚本）；**P36** 无 WAL/PITR 自动化、异地备份/恢复审批、维护模式自动快照；**P38** 目标 2vCPU/4GB 真机容量未验收；**P39** Test Kit v2 015/016 复测、`test_uat.py --docker`、真机/读屏器、完整 AT 新 SHA 证据与 Owner UAT 未完成。
5. **P02.2/真机**：桌面/移动视口 E2E 通过；真实设备 Safari/Chrome/读屏器、长尾文案（个别领域）仍为 Owner/后续。
6. **运行期权限**：G-07 的修复需以真实 runtime 角色复验（QA/Architect 已完成：Architect 独立闭环通过；QA runtime API 部分 + PG runtime 覆盖）；`release_note` 修复后盘差关联冻结释放需 runtime 复验；若有新发现按新缺陷处理。
7. **文档/CI**：`f7c8b5f` CI 最终结果、QA/TestKit 报告最终版本、PM 矩阵最终统计在收尾提交中更新；旧 `deploy/*.example` 已标 DEPRECATED 但文件仍保留。

### 3.2 已接受残留（Security）
- R-3：runtime 保留 step-up 绑定列 UPDATE（015 触发器限制为合法 CONSUMED challenge；SQLi 前提可伪造 challenge，属纵深防御限制）。
- R-4：CSRF 未做会话绑定轮换（生产已签 name+Origin/Sec-Fetch-Site；非生产 legacy 夹具兼容）。
- 低：bootstrap CLI 审计未过 redactor；admin 更正自批+执行待 Owner 口径；维护守卫 DB 失败 fail-open；等（见 SECURITY_REVIEW §3）。

### 3.3 业务规则/LEGACY 待 Owner 确认
超付/退款 pending 是否阻断发货（当前保守阻断）；手续费是否计业绩/等级（当前不计）；等级 12/18/12 窗口与自动降级触发；客户确认收货仅 `CUSTOMER_CONFIRMATION` 计客户确认；审计在线保留/365 归档/关键证据保留；3C 规则、法务保留/隐私删除、正式单据/出口/银行资料。

## 4. Owner / Environment 门禁（全部未执行，未授权）

| 门禁 | 状态 | 所需 Owner 行动 |
|---|---|---|
| 合并 `main` / 正式 V1.0 发布 / 正式 tag | **NO-GO** | 审核 RC1 证据与 Draft PR，书面批准合并/发布/版本号 |
| 生产部署（域名/DNS/TLS/服务器/生产 `.env.production`） | **NO-GO** | 提供真实域名/服务器、密钥、备份目录、维护窗口与回滚联系人；执行 preflight 与部署验收 |
| 真实企业微信/群/机器人/WS、SMTP、外部监控 | **NO-GO** | 提供租户/机器人/群/用户映射/邮箱/告警目标；授权并完成真实发送测试；当前生产强制禁用 |
| 真实 PI/CI/PL 模板、签章、出口/银行/公司资料 | **NO-GO** | 提供正式模板/资料并验收；当前使用可配置默认模板并标“待 Owner 确认” |
| 异地加密备份、WAL/PITR、恢复演练/恢复责任人 | **NO-GO** | 提供异地目标/密钥、RPO/RTO 要求、恢复授权；当前仅本地加密备份与隔离恢复演练 |
| 目标 2 vCPU / 4 GB 服务器容量/压测 | **NO-GO** | 提供目标机/等价规格，复跑负载并确认容量（AT48） |
| 真实设备（PC/平板/手机/Safari/Chrome/读屏器） | **NO-GO** | 提供设备/人员，执行真机验收（AT49） |
| 真实客户/数据试运行、真实业务数据操作 | **NO-GO** | 提供合成/真实数据范围、试运行批准与回滚方案 |
| 业务规则/LEGACY 口径、法务保留/隐私删除、3C 规则 | **NO-GO** | 书面确认业务口径与合规要求 |
| Owner UAT 签收 | **NO-GO** | 按 `OWNER_UAT_GUIDE.md` 执行并签收（Go/No-Go 记录） |

## 5. 放行条件（Exit Criteria）

**RC1 → Owner 评审（可进入 UAT）必须全部满足**：
1. `bf53b7a`（或其后仅文档/证据提交）CI 8/8 全绿；`c63dcc7` 已 3/4 job 通过（real-catalog-e2e 运行中）→ 以最终 PR checks 为准；本地 lint/frontend/API unit/PG integration/security 全绿（Lead 已在 `f7c8b5f` 全跑；`bf53b7a` 增量 pricing/notifications 通过）。
2. QA 在 16 迁移最终 SHA 用真实 runtime API + 真实浏览器复验：G-07 各链路、F1/F2、G-24、P30/P31/P32/P35 UI、P02.2、P23 导出、维护模式；更新 `RC_TEST_REPORT`/`TEST_REPORT`/`TEST_ENV`，无未修复阻断（QA 已回填：UI 3/3、ops-finance 6/6、AT 44 PASS/2 FAIL/4 NOT_RUN；QA 未逐端浏览器全链已如实标注）。
3. ~~Architect 独立 runtime 复核~~ **已完成（`bf53b7a`，Go 附残留/条件）**：授权扫描归零、P24–P29 闭环、RBAC/tier/告警、F1/F2/G-24、103/103、迁移/恢复；`ARCHITECT_RC_REVIEW.md` 已更新。
4. Test Kit v2 在 015/016 栈复测/验证记录（Test Kit 收尾回填中；已确认 G-07 无 workaround、G-24 无死信、F6 两仓复验中；若未完成则明确列为 RC 限制并由 Owner 接受）；最终报告无未填补占位。
5. PM 最终 `ACCEPTANCE_MATRIX`/`ACCEPTANCE_RC_SUMMARY`/`PRODUCT_GAP_REGISTER` 与最终 SHA/证据一致；所有 FAIL/NOT_RUN 原因明确。
6. `SECURITY_REVIEW` 最终提交复跑，Conditional Go 条件满足；无阻断/未关闭高危。
7. 本 GO/NO_GO、PR_BODY、README、RC 手册与最终汇报一致；Draft PR #22 更新为 RC1 说明（PR 标题/正文/评论已更新至 `bf53b7a`）。

**RC1 → 生产发布（Owner 批准）必须额外满足**：
- 上述全部 + Owner 逐项确认 §4 门禁（真实外部通道/模板/异地/PITR/容量/真机/试运行/业务口径/法务）；生产 preflight 通过真实配置；维护窗口/回滚/备份恢复演练批准；Owner UAT 签收；正式版本号/tag 批准。**任何一项未满足即保持 No-Go。**

## 6. 签收与回滚

- **Owner 签收栏**：`[ ]` 接受 RC1 进入 UAT；`[ ]` 批准合并 main；`[ ]` 批准生产部署；`[ ]` 批准正式 V1.0 发布；签字/日期/版本/commit：`__________`。
- 回滚/恢复方案见 [RC_BACKUP_ROLLBACK.md](RC_BACKUP_ROLLBACK.md)；部署/升级见 [RC_DEPLOYMENT_GUIDE.md](RC_DEPLOYMENT_GUIDE.md)；验收步骤见 [OWNER_UAT_GUIDE.md](OWNER_UAT_GUIDE.md)。
- 当前状态：**Draft PR 保持 Opening，未合并、未部署、未正式发布**。任何合并/发布须 Owner 明确书面指令。
