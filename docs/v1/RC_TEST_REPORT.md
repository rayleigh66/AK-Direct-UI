# AOKING Direct V1.0 · RC1 QA 验收报告（AT01–AT50 + 新页面 E2E + RC 隔离栈）

版本：2026-12-16 · QA（`qa` / task-30）· 结论状态：**C 自动测试部分通过；Owner/环境门禁未完成，不得宣称上线就绪**
基线：`2dff901`（最新集成；历史回归覆盖 `39d6785`→`02d118a`→`3ec8c35`→`be65b07`）· 分支 `feat/aoking-direct-v1-complete`（未合并 main、未部署生产）

> 阅读约定：本报告只记录**实际执行**过的命令与结果。`PASS` 表示自动化证据通过并给出处，不等于 Owner UAT/生产验收；`FAIL` 为已复现缺陷或门禁未满足；`NOT_RUN` 为未执行/等待 Owner 环境；`NOT_IMPLEMENTED` 为该能力（尤其 P30/P31/P32/P35 前端 UI）尚未挂载，**不得**把后端 200 或组件测试冒充真实浏览器通过。未运行/跳过项不计入通过。

## 1. 环境与资源（隔离原则）

| 资源 | 实际值 | 说明 |
|---|---|---|
| QA 栈 | project `akdv1-p022-qa`；Web `http://127.0.0.1:18090`；PG `127.0.0.1:55490`；DB `akdv1_p022_qa`；镜像 tag `2dff901` | clean worktree `.qa-32bea53-run`（`2dff901`）；保留 P02.2 以来的卷并原地升级；`migrate` 5→…→15 均 0 fail；当前 **15 迁移**校验一致 |
| RC 栈 | project `akdv1-v1-rc`；Web `http://127.0.0.1:8090`；PG `127.0.0.1:55492`；DB `akdv1_v1_rc`；owner `akdv1_rc_owner` / runtime `akdv1_rc_runtime`；镜像 tag `2dff901` | clean worktree `.qa-rc-0fc04f4`（`2dff901`）；独立卷 `akdv1-v1-rc_{postgres,media}_data`、独立 `.env.v1-rc`（0600）。**8089 已被 `akd-integrated-a-uat-web-1` 占用，RC 改用 8090**（未触碰该栈）；8087、8088、18889、55489/55490/55491 业务数据未动 |
| 测试库 | project `akdv1-p022-qa-testpg`；PG `127.0.0.1:55491`；DB `aoking_direct_test` | 独立卷；不触碰 Real 库/55433/55489 |
| 本机 HTTP 模式 | QA/RC 的 api 由 `qa.compose.yml`/`rc.compose.yml` 覆盖 `NODE_ENV=development`；`COOKIE_SECURE=false` | P37 生产守卫拒绝 production+非 Secure Cookie；基础/生产 overlay 保持 production+Secure（`verify-compose.sh`/smoke/CI 验证）。UAT 旧栈与 `uat.compose.yml` 不在本轮改动范围 |
| 认证 | 内部账户全部真实 TOTP（`scripts/v1/mfa-e2e-lib.sh`、`internalAuth.ts`、`mfaState.ts`）；step-up 使用真实密码+TOTP | 无固定码/后门/绕过；种子密码策略已加固（`2dff901` 拒绝 4 连序列/重复/身份词） |
| 清理 | 临时 `__probe-*.spec.ts` 已删除（不提交）；`docs/v1/TEST_REPORT.md`/`TEST_ENV.md` 追加记录 | QA 不改业务源码；缺陷由 owner/Lead 修复 |

## 2. 实际执行的命令与结果

| 阶段 / 命令 | SHA / 栈 | 实际结果 |
|---|---|---|
| 全量 Real E2E（既有 53 项）`scripts/v1/qa-e2e.sh` | `02d118a`（clean worktree）；QA 栈 18090/55490；14 迁移 | **41 passed / 12 skipped / 0 failed（14.2m）**；其中 `round2-admin` 深链旧断言已修（刷新恢复 `?tab=tiers`）并通过；`real-p022-gaps` 旧 `reference total` 为 `test.fail` 预期失败计入 passed；mobile gaps 西语筛选 1 项因目录加载竞态 skip（已修 waits）；其余桌面/移动核心全过 |
| CI 本地复现 `bash scripts/test-smoke-isolation.sh` + `verify-compose.sh` | `02d118a`（干净树） | **PASS**：污染父环境控制、生产 project/备份目录负向守卫、隔离 smoke 全流程（backup/restore/media、0.5h idle、显式 `SECURITY_ENCRYPTION_KEY`、`API_NODE_ENV=development`）；真实 `./backups`、模拟 sentinel、生产卷未触碰 |
| 定向回归（`real-p022-gaps`、`real-catalog`、3 个新页面 spec） | `3ec8c35`；QA 栈 | 22 passed / 13 skipped / 3 failed；2 个为 QA 新 spec 选择器（已修）；1 个为 **P15/P13 滚动回归**（真实缺陷，见 §5.2）；`real-p022-gaps` 桌面 7/7、`real-v1-catalog-ops` 4/4、`real-v1-pricing` 3/3 |
| P30/P31/P32/P35 后端探针 + P23 导出（API）+ 维护模式探测 | `02d118a`→`be65b07` | `02d118a`：`/api/admin/ops/maintenance-windows` 404（WIP）、`/api/sales/quick-order` 404；P23 导出 **500 `export_generation_failed`**（缺陷已定位并报 Lead/修复，见 §5.1）；`analytics/overview`、`sales-targets`、`ops/thresholds` 200。`be65b07`：P23 CSV/XLSX 均 `completed`、文件可下载；维护窗口 create→step-up approve→step-up start→业务写 **503 maintenance_mode**、health/ops/read 200→end→写恢复 201；audit export 201/下载 200；quick-order 需 `companyId`（无公司 400、有公司 200） |
| 全量核心 Real E2E（含新页面 spec，**81 项** = 既有 53 + 新增 28） | `2dff901`；QA 栈 18090/55490；15 迁移 | **56 passed / 25 skipped / 0 failed（23.3m）**；25 skip = 既有视口/设计 skip 11 + 4 个桌面专用新 spec 在 mobile 的 14 个视口 skip；桌面 40 项全过（含新页面 14 项），移动 390 既有回归全过（含 `real-catalog` 滚动修复、`real-orders`、`real-order-confirmation`、`real-p022-gaps`），mobile-430 仓库注册通过 |
| 定向 `real-catalog`（desktop+mobile）、`real-p022-gaps`（全量）、`real-v1-ops-finance`、`real-v1-proxy-approvals` | `2dff901` | 首轮 18 passed/8 skipped/2 failed（2 项为 QA 新 spec 断言：通知空态 testid、销售导出 403 vs 404，均修正后重跑 ops-finance **6/6 通过**）→ 有效 **20 passed / 8 skipped / 0 failed**；`real-catalog` desktop 15.2s + mobile 35.4s 均通过（滚动回归关闭）；`real-p022-gaps` 桌面 6/6、移动 5 过+1 设计 skip；`real-v1-proxy-approvals` 通过 |
| clean-SHA 静态/单元：`npm run lint`、`npm test`、`npm run api:test` | `.qa-32bea53-run` @ `2dff901` | **lint 通过**；`npm test`：**66 passed / 5 skipped（71 文件）；877 passed / 27 skipped（904 tests）**；`api:test`：**19 文件 / 432 tests 通过** |
| clean-SHA PG 集成：`scripts/v1/qa-testdb.sh run`（55491） | `2dff901`（main worktree；容器归属 main） | 首轮 23/24 文件、224/225 tests；唯一失败 `p23RuntimeExport.test.ts` 的 `seedLockedFulfilmentOrder` 仓库编码 CHECK（启动器 `RT-WH-<uuid8>`）；该文件**单独运行 4/4 通过**，全量重跑 **24 文件 / 226 tests 全部通过**（157s）→ 判为测试夹具/隔离 flake，已报 owner；不掩盖为“零失败” |
| 15 迁移恢复演练：`restore-drill.sh`（QA `2dff901` dump 1.8M + 媒体 tar 127 文件 sha256 manifest） | `2dff901`（QA 栈 18090/55490） | **PASS**：15 迁移（latest `015_security_hardening.sql`）、146 表、45 订单、5096 审计、媒体 127 文件 sha256 校验 OK、**RTO 2.00s**、best-effort RPO 22s（一次性 tmpfs 容器，自动清理）；真实异地/PITR 仍为 Owner 门禁 |
| RC 栈验收：`rc-stack.sh up` + `rc-e2e.sh`（P09 MFA/核心/新页面）+ `load-test.mjs` | RC `2dff901`（8090/55492） | 栈 healthy、15 迁移；RC 定向 E2E：**21 passed / 0 failed / 0 skipped（8.1m）**：`real-p09-mfa`（真实 TOTP 首次绑定/恢复码）、`real-catalog`、`real-p022-gaps`、`real-v1-catalog-ops`、`real-v1-pricing`、`real-v1-ops-finance`（desktop 项目；RC 独立栈 8090/55492/akdv1_v1_rc，15 迁移）；负载探针 `/api/catalog/products` 8 并发×20s：`2dff901` **9,485 请求 / 0 错误**，p50 **4.62ms**、p95 **77.5ms**、p99 **82.89ms**（`0fc04f4` 对照：10,450 请求/0 错误，p50 3.98ms/p95 78.84ms/p99 83.66ms）；均为本机 loopback，**非目标服务器**；与 test-kit（18092/55493）无冲突 |
| CI（远端 GitHub Actions） | `0fc04f4`、`06f4ffd`、`be65b07`、`2dff901` | `0fc04f4` PR run `49809797527` + push run `49809780177`：backend-foundation/docker-smoke/local-prototype/real-catalog-e2e **4/4 success → PR checks 8/8**；`06f4ffd` 前 3 job success，real-catalog-e2e **41 pass/11 skip/1 fail**（新增 gaps 用例断言 10 PCS vs helper 实际 12 PCS；Lead 修断言，`3ec8c35` 后实测通过）；`be65b07` backend-foundation pass、real-e2e 因随机密码命中政策词 flake 失败（`2dff901` 加固密码生成器，CI 重跑中）；`2dff901` CI 结果以 Lead 同步为准 |
| 备份/恢复 | 既有证据（`docs/v1/TEST_REPORT.md`） | `backup-encrypted.sh --verify`（AES-256-CBC/PBKDF2、解密回读 sha256 一致）；`restore-drill.sh`（一次性 tmpfs：恢复 14 迁移/146 表、媒体 tar、RTO 1.82s）；`2dff901` 15 迁移后**未重跑**（见 §6 门禁） |

## 3. 新页面真实浏览器覆盖（`tests/e2e-real/real-v1-*.spec.ts`）

全部使用真实 TOTP 登录；涉及高风险动作使用真实 step-up（密码+TOTP）。桌面 1440 正向 + 权限/异常路径；移动端沿用既有客户/仓库/2FA 挑战覆盖，新页面 spec 以桌面为主并在 mobile 视口 skip（不计通过）。

| 域 | 规格 / 用例 | 正向证据 | 权限/异常证据 | 结论 |
|---|---|---|---|---|
| 图片工作台（P04） | `real-v1-catalog-ops.spec.ts` | 文件名匹配 SKU 建议 → 仅确认后上传绑定（队列确认前后 API 验证 images 1→2、SKU imageId 更新）；真实上传 PNG | 销售无 media tab；直调上传 403 | **PASS** |
| 产品导入（P05/P06） | 同上 | CSV 上传→服务端差异预览→原子提交→结果条→API 确认产品创建；`IMP-*` 可查 | 公式注入行 `=CMD()` 预览为 ERROR、提交按钮禁用；销售 preview API 403 | **PASS**（XLSX 真实浏览器未跑；PG/单测覆盖） |
| 库存盘差/冻结（P07） | 同上 | 新建 SKU+库存 30 → 盘点 20 → 差异记录→必填关闭说明→关闭；UI 通知与记录 | 销售只读库存（无登记/调整/盘差记录控件）；直调 discrepancies 403 | **PASS**（冻结/释放 UI 未单独跑；PG `catalogV1`/`p24P29` 覆盖） |
| 定价工作台（P12–P15） | `real-v1-pricing.spec.ts` | 基础价编辑（含理由）；底价修改真实 step-up；客户等级创建；促销创建/激活；低价例外创建（真实 step-up，绑定 SKU/窗口/原因）；引擎试算含编辑后 SKU 与来源 | 销售仅只读价表/试算（无 tiers/promotions/exceptions/编辑）；基础价/促销/例外直调均 403 | **PASS**（促销重叠、例外过期、审批链由 PG `pricingV1`/`p15PricingChain` 覆盖） |
| 财务（P18–P23） | `real-v1-ops-finance.spec.ts` | 银行账户创建；财务 CSV 导出 UI 创建+下载（`.csv`）；XLSX 导出 API 创建→`completed`→真实 `PK` 字节下载（P23 runtime 修复后）；对账/凭证/退款/冲销/复核/线下/台账/导出子页与权限裁剪 | 销售仅 refunds/offline 子页；无录入/对账/导出；reconciliation 403、bank-account 写 403；其他内部用户读/下管理员导出 404 | **PASS**（退款 step-up 决策、超付/冲销/线下采购由 PG `finance` 12 项 + 组件测试覆盖；浏览器仅覆盖入口/权限/导出） |
| 履约 / 单据（P24–P29） | `real-v1-ops-finance.spec.ts`、`real-v1-proxy-approvals.spec.ts` | 履约 5 个子页加载；单据设置/模板区渲染；更正申请弹窗；售后登记空提交校验；订单删除归档 admin 直接处理/申请表单 | 销售可见队列/打包/单据/物流只读视图，但 dispatch API 403；售后登记可见而责任认定 API 403；无 admin direct 删除、直删 API 403 | **PASS（页面/权限/校验）**；出库/装箱/PDF/物流/签收完整浏览器链路 **NOT_RUN**（由 PG `p24P29Fulfillment`、`p24P26DocumentsPdf`、`p28AfterSalesNotify`、`p29AnomaliesConcurrency` 与组件测试覆盖） |
| 售后 / 更正 | 同上 | 售后视图/登记弹窗校验；履约-更正面板与申请弹窗 | 销售仅可登记/申请；责任确认/执行类 API 403 | **PASS（入口/权限/校验）**；审批+执行 step-up 浏览器链路 **NOT_RUN**（PG+组件覆盖） |
| 通知 / 工作台（P16/P30/P31/P37） | `real-v1-ops-finance.spec.ts` | 工作台真实待办计数/卡片/刷新/时间戳；消息中心列表或空态+偏好弹窗；安全中心我的安全/组织/审计（真实登录审计）；团队列表+创建销售账户（真实 step-up+一次性密码+确认保存关闭）；用户可登录；P30/P31 后端读接口 200 | 销售无 security/team tab；审计/用户 API 403；团队创建需 step-up；销售快速订货/目标范围由后端验证 | **PASS**（P30/P31 前端 UI **NOT_IMPLEMENTED**，未挂载） |
| 安全中心 / 审计 / 团队 / 权限治理 | 同上 + 既有 `real-admin-shell`、`real-customers`、`real-p022-i18n` | 我的安全/组织 MFA 概览/审计筛选渲染；团队创建+step-up+凭据一次性展示；客户申请/归属与删除归档入口；审计/用户/角色 API 权限 | 销售无 security/team；审计/用户 403；P09 2FA/step-up/恢复码/重放由 `real-p09-mfa` + `p09Security` 覆盖 | **PASS**（组织级 MFA/审计导出/维护模式 UI 未挂载；维护模式与审计导出以 API 实测） |
| 维护模式 / 审计导出 / 快速订货（P35/P32） | `real-v1-ops-finance.spec.ts` | 维护窗口 create→approve→start（均 step-up）→业务写 **503 maintenance_mode**→health/ops/read 200→end→写恢复 201；审计导出（`/api/admin/ops/audit-exports`）201→下载非空；`/api/admin/exports` 200；quick-order reorder 按 `companyId` 200/缺参 400 | 无 step-up 不能 start；销售仅可读其范围；销售可读 `analytics.read` 目标/快速订货；P32/P35 **前端 UI NOT_IMPLEMENTED** | **PASS（后端/API）**；P30/P31/P32/P35 前端 UI **NOT_IMPLEMENTED/NOT_RUN** |
| 经营 Dashboard / 目标 / 快速订货 UI | 同上（UI 探测） | `analytics/overview`、`sales-targets`、`ops/maintenance-windows`、`ops/thresholds`、`audit-exports`、`exports`、`audit-logs` 等后端接口真实会话 200；无 Dashboard/目标/快速订货/维护模式导航或 tab | — | **NOT_IMPLEMENTED**（frontend-ops UI 未提交；不计 PASS） |
| P11 管理员代操作 / BELOW_FLOOR | `real-v1-proxy-approvals.spec.ts` + 既有 `real-order-confirmation` | 管理员打开待确认订单：`proxy-mode-banner`（含 on-behalf 说明）、`admin-proxy-enabled-badge`、销售方案编辑控件可见；**无买方接受/拒绝控件**；审批工作台（`approval-status-filter`/`expiry-scan`）渲染；销售无 approvals tab | 销售无 approvals；代操作不绕过规则由 PG `p11AdminProxy`/`p15PricingChain` 覆盖（含不可代买方接受、不能绕过底价/BELOW_FLOOR） | **PASS（UI 冒烟 + PG 全链）**；BELOW_FLOOR 浏览器审批（原因+step-up）**NOT_RUN**（PG `p15PricingChain`/`v1BelowFloorApprovals` 单测覆盖） |

## 4. AT01–AT50 + 专项逐项结论

说明：`PASS` 行均给出可复核自动化证据（E2E 截图/日志见 `TEST_REPORT.md`；E2E 日志 `/tmp/akdv1-qa-*.log`；PG 测试名见 `apps/api/tests/integration/*.test.ts`）。组合验收不等于 Owner UAT；外部通道/真实设备/生产部署/试运行均为 Owner/Env 门禁。

**汇总（`2dff901` 时点，50 项）**：**PASS 37**（自动/本地层；其中 AT45/AT46 明确为“本机门禁/本地恢复演练 PASS + Owner/生产门禁 NOT_RUN”，多项目仅自动层通过）、**FAIL 9**（AT26/AT28/AT29/AT30/AT31：PG owner/组件层 PASS，但**真实 runtime 角色路径 FAIL（G-07 权限缺口，见 §5.5）**；AT36、AT37：后端/API 已过，但 P30/P31/P32/P35 前端 UI 未提交/未挂载；AT48：目标服务器 2vCPU/4GB 容量未验；AT49：真实设备与最终 SHA CI 未全绿）、**NOT_RUN 4**（AT39、AT40 真实外部通道；AT47 365 日归档/隐私删除实跑；AT50 Owner 真实样本/试运行/生产批准）。专项 AT-UX-01/AT-AUTH-01/AT-I18N-01–03 自动层 PASS，真机/读屏器/正式单据语言仍为 Owner 门禁。**该汇总不是上线就绪声明。**

| ID | 覆盖 | 结论 | 证据（实际执行） | 缺口 / 门禁 |
|---|---|---|---|---|
| AT01 | 4B-05 共享购物车/待确认/跨企业/单号 | **PASS**（自动） | PG `cartOrders`（共享/跨公司/并发提交/单号）；E2E `real-orders`（A/B 共享购物车→提交→销售待确认） | Owner UAT |
| AT02 | R02/R09 经理读全单/销售归属/管理员代操作 | **PASS**（自动） | PG `authRbac`、`p10Rbac`、`p11AdminProxy`；E2E `real-admin-shell`、`real-v1-catalog-ops`/`pricing`/`ops-finance` 权限、`real-v1-proxy-approvals`（banner/无买方接受）；`v1AdminProxy` 单测 | 真实客户 UAT |
| AT03 | 客户档案→申请→审批→临时密码→首登提醒；经理不越权 | **PASS**（自动） | PG `p10Rbac`、`authRbac`；E2E `real-customers`（建公司/一次性凭据/申请）、`real-p022-i18n`、`real-p09-mfa`（首登提醒）；`v1AdminFlows` 单测 | Owner UAT |
| AT04 | 转交后旧人员拒绝/新人员消息/历史业绩不变 | **PASS**（自动） | PG `authRbac`（scope）、`cartOrders`（转交取消旧 owner outbox）、`notifications`（reassignment hides old/resolves new）、`p10Rbac`（transfer） | E2E 转交后旧人员深链未单独浏览器化；Owner UAT |
| AT05 | 多买方独立授权/撤销/重授权/并发 | **PASS**（自动） | PG `orderConfirmation`（revoke/confirm 并发、重授权不复活）；`p11Orders`；E2E `real-order-confirmation`（ordinary buyer 不能接受、撤销后重接受） | — |
| AT06 | Excel 差异预览/错误行/无价权/版本冲突/幂等/回滚 | **PASS**（自动） | PG `catalogV1`（P05 全部）；`catalogInventory`（导入原子/stale/错误行）；E2E `real-v1-catalog-ops`（CSV 差异+原子提交+公式错误拦截） | XLSX 真实浏览器未跑（PG/单测覆盖）；真实业务模板 Owner |
| AT07 | 导入草稿/发布条件/无发布权/历史不变 | **PASS**（自动） | PG `catalogV1`（P06 权限+发布条件+图绑定）；E2E `real-catalog`（主图+每 active SKU 图发布；历史订单价不变断言）、`real-v1-catalog-ops` | Owner 真实资料 |
| AT08 | 响应式/共享元素/抽屉/返回保留/触屏键盘/减动画/只读预览 | **PASS**（自动，桌面+mobile 390/430 模拟） | E2E `real-catalog`（4/5 列断点、共享元素、返回搜索/滚动——`2dff901` 修复后 desktop 15.2s + mobile 35.4s 均通过，严格 scrollY 断言 ±1 通过）、`real-admin-shell`、`real-orders`、`real-p022-i18n`（预览不写偏好/购物车）；`round2Ui`/`customerI18nViews` 单测 | **真实设备/触屏/读屏器/真实减动画** NOT_RUN（Owner/Env） |
| AT09 | 多图/文件名匹配确认/历史/错误 MIME/超大/路径穿越/私密越权 | **PASS**（自动） | E2E `real-v1-catalog-ops`（匹配→确认→真实上传绑定）；PG `catalogV1`（P04 匹配/人工确认）、`catalogInventory`（图校验/私有媒体）；`finance`/`p24P29` 私密附件越权 | 图片历史 UI 仅汇总/弹窗；真实大图/粘贴/拖拽浏览器未跑（单测/组件覆盖） |
| AT10 | 人工/批量调整/保留预留/盘差冻结/通知审计 | **PASS**（自动，组合） | PG `catalogV1`（P07 盘差/冻结/释放）、`catalogInventory`（调整/导入/并发/版本）、`p24P29`（更正）；E2E `real-v1-catalog-ops`（盘差记录+必填关闭）；`v1AdminFlows` 单测 | 冻结/释放浏览器链路未单独跑；Owner UAT |
| AT11 | 统一引擎/整数分/重叠拒绝/历史不变/边界舍入 | **PASS**（自动） | PG `pricingV1`（P12/P14 权限/step-up/历史/报价）、`p15PricingChain`（目录/购物车/提交/快照/促销到期）；E2E `real-v1-pricing`（底价/等级/促销/例外/试算） | 长尾边界由 `p15PricingChain` 覆盖；Owner UAT |
| AT12 | 底价/例外/经理改底价再次认证/确认重校验 | **PASS**（自动） | PG `pricingV1`、`p15PricingChain`（BELOW_FLOOR 审批、例外范围/过期/重校验）；E2E `real-v1-pricing` 真实 step-up 底价与例外；`v1BelowFloorApprovals` 单测 | BELOW_FLOOR 浏览器审批未跑（PG+单测覆盖） |
| AT13 | 涨降价审批/数量编辑不清审批/改价不复用/计划重接受 | **PASS**（自动） | PG `orderConfirmation`（价格审批 epoch/stale/数量编辑/拒绝）；E2E `real-order-confirmation`（PRICE_CHANGE 审批→买方接受→确认） | — |
| AT14 | 促销到期保留参考报价/不重写/底价保护 | **PASS**（自动） | PG `p15PricingChain`（促销到期后参考报价保留、底价回退/BELOW_FLOOR、快照）；`pricingV1` | 浏览器未单独跑；PG 覆盖 |
| AT15 | 多仓按行分配/库存不足/过期授权/伪造价/重复确认/并发不超卖 | **PASS**（自动） | PG `orderConfirmation`（多仓/并发锁/缺重复未知分配/过期授权/伪造价/事务）；E2E `real-order-confirmation`（两仓确认） | — |
| AT16 | 72h/240h/312h/超期保留/延期/并发/提醒去重 | **PASS**（自动） | PG `orderConfirmation`（deadline/extension/幂等/并发/提醒）；E2E `real-order-confirmation`（延期、批准释放） | 到期扫描 worker 浏览器/定时未跑（PG+`p28AfterSalesNotify`/`p30P35` 覆盖） |
| AT17 | 停用产品/品牌/客户/撤会话/受控履约/仓库锁定 | **PASS**（自动） | PG `catalogInventory`（停用/锁定）、`cartOrders`（品牌撤销/停用取消）、`authRbac`（停用+撤会话）、`catalogV1`；E2E `real-customers`（状态/会话） | UI 全组合未逐一浏览器化；Owner UAT |
| AT18 | 财务授权录入/客户与未授权拒绝/本企业公开视图 | **PASS**（自动） | PG `finance` AT18；E2E `real-v1-ops-finance`（销售只读+403、管理员录入银行账户）；`financeWorkbench` 单测 | — |
| AT19 | 6000+3975+25 手续费结清/净业绩/两笔去重 | **PASS**（自动） | PG `finance` AT19 | 浏览器财务核销链路未跑（PG+组件覆盖）；Owner UAT |
| AT20 | 超付 200 单列/退款审批+凭证/不计业绩 | **PASS**（自动） | PG `finance` AT20；`financeWorkbench` 单测（退款 step-up） | 浏览器退款审批未跑；Owner 政策（超付前发货默认阻断） |
| AT21 | 重复流水/超额分配/币种/负数/凭证/幂等冲突 | **PASS**（自动） | PG `finance` AT21 | — |
| AT22 | 部分到账超期锁定/补款结清/取消需退款+未出库释放 | **PASS**（自动） | PG `finance` AT22/AT24 | — |
| AT23 | 核销/台账/等级/业绩/锁定/outbox 同事务；必达通知 | **PASS**（自动） | PG `finance` AT23（故障注入回滚）、`notifications`（outbox/必达/死信） | 真实外部通道 Owner gate（AT39） |
| AT24 | 冲销只追加/退款重复执行拒绝/出库不回滚 | **PASS**（自动） | PG `finance` AT24（receipt/settlement reversal、execution） | — |
| AT25 | 未抽查可发/异常冻结/冻结并发/已出库事实 | **PASS**（自动） | PG `finance` AT25；`p29AnomaliesConcurrency`（并发/冻结/异常解决） | 浏览器抽查/冻结 UI 未跑 |
| AT26 | 多仓 A200/B100 出库/整单未发/重试不重复/B 冻结 | **FAIL**（G-07 runtime；PG owner/组件层 PASS） | PG `p24P29Fulfillment`（原子出库/多仓/幂等）、`p29AnomaliesConcurrency`（owner/高权限连接）；QA 2dff901 列权限复核：runtime 缺 `order_reservation_lines` UPDATE、`v1_action_idempotency` UPDATE → 真实 runtime 出库/幂等收尾将失败（§5.5） | **G-07 未修**；浏览器出库链路未跑；下一 SHA 需以真实 runtime API 复验 |
| AT27 | 超原预留继续锁定/超期提醒不释放/未结清不能出库 | **PASS**（自动） | PG `p24P29Fulfillment`、`p28AfterSalesNotify`（promised overdue scan）；`fulfillmentWorkbench` 单测（未结清禁发） | 定时 worker 实跑未做 |
| AT28 | 包装默认→SKU 覆盖→实际装箱/尾箱混装/重量 CBM/不反写 | **FAIL**（G-07 runtime；PG owner/组件层 PASS） | PG `p24P29Fulfillment`（packing）、`catalogV1`（packaging）；`fulfillmentWorkbench` 单测；QA 2dff901 复核 runtime 对 `packing_cartons` 无 DELETE → 重新保存装箱失败；`v1_action_idempotency` 无 UPDATE（§5.5） | **G-07 未修**；浏览器装箱未跑；下一 SHA 真实 runtime 复验 |
| AT29 | 运输方式必需单据/版本冻结/新版本/客户仅本企业已公开/禁改金额 | **FAIL**（G-07 runtime；PG owner/组件层 PASS） | PG `p24P26DocumentsPdf`（PDF/版本/权限/customs）、`p24P29Fulfillment`（必需单据/发布/客户下载）；E2E 仅入口渲染；QA 2dff901 复核 runtime 缺 `v1_action_idempotency` UPDATE（生成/发布收尾 409）与 `document_required_rules` DELETE（PUT 规则失败）（§5.5） | **G-07 未修**；浏览器生成/下载 PDF 未跑；真实模板 Owner；下一 SHA 真实 runtime 复验 |
| AT30 | 人工物流历史/签收证据/无证据不得完成 | **FAIL**（G-07 runtime；PG owner/组件层 PASS） | PG `p24P29Fulfillment`（logistics/delivery-confirmation）；`fulfillmentWorkbench` 单测；QA 2dff901 复核 runtime 缺 `v1_action_idempotency` UPDATE → 物流/签收收尾 409（§5.5） | **G-07 未修**；浏览器物流/签收链路未跑；下一 SHA 真实 runtime 复验 |
| AT31 | 售后退货/换货补发真实扣减/责任确认/更正审批执行通知 | **FAIL**（G-07 runtime；PG owner/组件层 PASS） | PG `p24P29Fulfillment`、`p29AnomaliesConcurrency`、`p28AfterSalesNotify`（owner 连接）；QA 2dff901 复核 runtime 对 `inventory_correction_requests` 的 INSERT 列缺 `status` → 创建更正申请失败；异常/损失收尾另受 `v1_action_idempotency` UPDATE 缺失影响（§5.5） | **G-07 未修**；浏览器售后/更正全链未跑；真实入库/补发 Owner；下一 SHA 真实 runtime 复验 |
| AT32 | 售后按 SKU/类型/数量统计/范围/不重复计数 | **PASS**（自动） | PG `p24P29Fulfillment`（统计）；`fulfillmentWorkbench` 单测（统计）；E2E 售后视图/统计 tab 入口 | 浏览器统计数值未断言 |
| AT33 | 逻辑删除保留事实/销售无删除权/管理员 step-up+原因+通知/已出库仅归档 | **PASS**（自动） | PG `p11Orders`（申请/审批/执行/保留事实/范围）；E2E `real-v1-ops-finance`（admin 直接/申请表单；销售无 direct、直删 403）；`v1AdminFlows` 单测 | 浏览器完整 step-up 删除执行未跑 |
| AT34 | 等级晋升/保级/降级/停用迁移/线下采购/阈值历史/退款不重复扣 | **PASS**（自动） | PG `p13TierLifecycle`（无历史/晋升/保级/降级/窗口）、`finance` AT34（线下采购/退款扣原业务员）、`pricingV1`（等级/迁移）；E2E `real-v1-pricing`（等级创建）；`v1Pricing` 单测（停用迁移） | LEGACY 降级阈值需 Owner 确认；浏览器生命周期未跑 |
| AT35 | 净业绩/手续费不计/线下审批/跨月退款不追改 | **PASS**（自动） | PG `finance` AT34/AT35 | — |
| AT36 | 月/季/年目标/余额/确认/实收/净收/SKU 出库/周转/N/A/导出范围 | **FAIL**（部分） | 后端：`p30P35` PG（P30 报表/钻取/N/A/定义、P30/P35 导出归属/过期/审计脱敏）+ E2E API 探测（`analytics/overview`、`sales-targets`、`ops/maintenance-windows`、`audit-exports` 200）；财务导出 CSV/XLSX 在 `be65b07` 修复后实测通过（见 §5.1） | **P30 Dashboard/目标/排名前端 UI 未挂载（NOT_IMPLEMENTED）**；AT36 经营端到端浏览器验收未完成 → 不能记 PASS；Owner 目标口径确认 |
| AT37 | 待办→Drawer/已读不完成/内部客户备注/提醒/快速复购重验 | **FAIL**（部分） | 工作台/消息中心 E2E 通过；PG `notifications`（workbench/notes/followup）、`p30P35`（P31 提醒 worker、P32 quick-order 重验） | **P32 快速订货前端 UI 未挂载**；待办点开 Drawer 浏览器全链未逐一断言；Owner 真实提醒通道 |
| AT38 | 分类铃铛/未读持久/倒序/深链权限/客户邮件/归属通知/转交后无详情 | **PASS**（自动，站内） | PG `notifications`（分类/未读/偏好/必达/转交隐藏/多语言）；E2E `real-v1-ops-finance`（消息中心/偏好弹窗）、`real-p022-i18n`（客户通知四语言） | 真实邮件/企业微信通道 NOT_RUN（Owner gate）；铃铛未读深链浏览器全链未逐一跑 |
| AT39 | Webhook/UserID/@当前负责人/无映射告警/最小摘要/URL 校验/密钥轮换 | **NOT_RUN**（Owner/Env） | 后端 stub/配置/映射/死信由 PG `notifications`、`p30P35`（P33 通道/告警）覆盖；真实企业微信未连接、未发真实消息 | **Owner 提供真实企业微信租户/群/密钥与 UAT 批准**；不得以 stub 计 PASS |
| AT40 | 企业微信 WebSocket 真租户/邮件/站内独立/外部探活 | **NOT_RUN**（Owner/Env） | `monitor-health.mjs`/外部探活脚本可独立运行；真实 WS/SMTP/租户未接入（生产强制 disabled）；站内通道由 AT38 覆盖 | **Owner 环境**；真实通道与外部探活需在生产等价环境验证 |
| AT41 | 全内部 2FA/首登提醒/12-15 密码/TOTP 重放/恢复码双花/暴力 | **PASS**（自动） | PG `p09Security`（2FA/step-up/policy/重放/恢复码并发/限速）；E2E `real-p09-mfa`（真实 TOTP 首次绑定/恢复码/错误码/恢复登录/复用拒绝）、`real-p022-i18n`/`real-p09*` 登录提示、全部内部登录真实 TOTP；`passwordConcurrency` | 客户自愿 2FA 由 PG 覆盖；真实设备待 Owner |
| AT42 | 会话 idle/absolute/停用与重置撤旧会话/受控恢复/审计 | **PASS**（自动） | PG `p09Security`（30m idle/12h absolute/DB 时钟/轮询不续）、`authRbac`（停用/改密撤会话）、`p10Rbac`（重置/会话）；E2E 安全中心我的安全/会话/审计渲染 | 浏览器会话过期长等待未跑（PG 覆盖）；Owner 运维流程 |
| AT43 | 高风险 step-up 失败/过期/replay/跨账户/审计无密钥 | **PASS**（自动） | PG `p09Security`、`finance`、`pricingV1`、`p11AdminProxy`、`p30P35`（维护/阈值 step-up）；E2E 真实 step-up（底价、例外、团队建号、维护窗口 approve/start）与无 step-up 拒绝；`financeWorkbench`/`v1Pricing` 错误码单测 | 浏览器“错误码/过期 token”路径由单测/PG 覆盖 |
| AT44 | CSRF/IDOR/跨角色/跨租户/伪造权限/上传/XSS/SSRF/SQLi/runtime DB 权限 | **PASS**（自动 + SEC 复核） | PG `authRbac`/`p10Rbac`/`catalogV1`/`catalogInventory`/`p09Security`/`p30P35` 负向、`provision-runtime-role`/`db.test`（最小权限/无 DDL/审计改删）；CI smoke/isolation；`docs/v1/SECURITY_REVIEW.md` 独立复核；P23 缺陷即 runtime 列权限过窄导致功能失败（非越权）并已修复；**G-07 为另一组 runtime 欠授权（功能失败，非越权，见 §5.5）** | 渗透/真实环境安全测试、真实文件上传在线扫描为 Owner/Env 门禁；SEC 复核结论以 `SECURITY_REVIEW.md` 为准 |
| AT45 | 生产 Real/HTTPS/Secure/缺密钥失败/PG/API 不公网 | **PASS（本机门禁）/ NOT_RUN（生产部署）** | `verify-compose.sh`、`test-smoke-isolation.sh`（污染父 env/负向守卫/隔离 smoke）、`prod-preflight.mjs`、`Dockerfile.web` Real-only 断言、CI docker-smoke；QA/RC 本机 HTTP 用 `NODE_ENV=development` 覆盖（生产 overlay 仍 production+Secure） | **生产部署/HTTPS/证书/防火墙/Owner 环境 NOT_RUN**；UAT 旧 stack 本机 HTTP 模式未调 |
| AT46 | 异地加密备份可校验/小时级恢复/隔离恢复一致/升级回滚 | **PASS（本地合成 15 迁移）/ NOT_RUN（异地+小时级）** | `backup-encrypted.sh --verify`（AES-256-CBC/PBKDF2、解密回读 sha256）；**QA 在 2dff901 15 迁移上重跑 `restore-drill.sh`**（QA dump 1.8M + 127 媒体文件 sha256 manifest）：**PASS**，`schema migrations: 15 (015)`、146 表、45 订单、5096 审计、媒体 verified、**RTO 2.00s**、best-effort RPO 22s；QA/RC 卷保留原地升级 15 迁移成功 | 异地目标/PITR/小时级 RPO 需 Owner 提供；真实生产备份恢复演练 Owner gate |
| AT47 | 365 日普通日志归档/关键证据保留/可检索/隐私删除审计 | **NOT_RUN**（部分实现） | 后端 `ops/audit-archives`、`audit/archive` 路由与 P35 审计导出存在；PG `p30P35`（审计过滤/脱敏/导出）；无 365 日归档任务实跑/恢复检索 | 归档任务实跑、证据保留/隐私删除流程需 Owner 环境与批准；**不得记 PASS** |
| AT48 | 真实规模压测/低内存/批量图片 Excel/并发交易/资源记录 | **FAIL（目标容量未验）** | RC 栈 `load-test.mjs` `/api/catalog/products` 8 并发×20s：10,450 请求/0 错误，p50 3.98ms、p95 78.84ms、p99 83.66ms（本机 loopback）；备份/恢复 RTO 1.82s；npm/PG/E2E 并发运行稳定 | **目标服务器 2vCPU/4GB 压测、低内存、批量图片/Excel、并发交易、长稳/磁盘** NOT_RUN → 目标容量未获证据，不能记 PASS；见 §7 评估建议 |
| AT49 | CI 全量（TS/单测/API/PG/Docker smoke/Real E2E）+ 真实设备 Safari/Chrome | **FAIL（部分）** | `0fc04f4` 远端 CI 8/8；`06f4ffd` 1 个 E2E 断言 bug（已修）；`be65b07` real-e2e 密码 flake（`2dff901` 修）；`2dff901` CI 重跑中；本地 `test-smoke-isolation.sh` 在 `02d118a` PASS；`2dff901` 重试因本机 Docker 地址池耗尽（32 个网络/多栈并行，`all predefined address pools have been fully subnetted`）失败，属环境资源问题（未删他人网络）；clean `2dff901` lint/单测/API/PG 全过（PG 首轮 1 个夹具 flake，重跑 226/226） | **真实设备 Safari/Chrome** NOT_RUN；`2dff901`/最终 SHA 远端 CI 与全部必需测试最终绿灯待确认 → 暂不能记 PASS |
| AT50 | Owner 真实样本/阶段验收/RC 试运行/对账/生产批准/预案 | **NOT_RUN**（Owner gate） | 本报告提供自动化/隔离 RC 证据；生产预检/备份脚本/RC Runbook 已备 | **Owner 真实样本 UAT、试运行、对账、生产批准、合并 main/正式 tag** 均未执行，禁止宣称上线 |

### 专项验收

| 专项 | 结论 | 证据 / 缺口 |
|---|---|---|
| AT-UX-01 | **PASS**（自动） | E2E `real-catalog`（购物车角标按 SKU 行数、移除/新增）、`real-orders`（共享购物车数量/角标）、`round2-admin`（Logo/导航/列表）；`round2Ui`/`orderEligibility` 单测 | 真机触屏/读屏器 Owner gate |
| AT-AUTH-01 | **PASS**（自动） | E2E `real-p09-mfa`（真实 TOTP 强制）、`real-p022-i18n`（首登提醒可跳过/账户级持久化）、`real-orders`/`real-customers`（改密）；PG `p09Security`/`authRbac`（首登提醒/策略/未登录与越权拒绝） | 真实设备/跨设备浏览器未跑（账户级由 PG/E2E 覆盖） |
| AT-I18N-01/02/03 | **PASS**（自动，桌面+mobile 模拟） | E2E `real-p022-i18n`（四语言/错误/空态/账户隔离/预览只读/购物车与 USD 保留）、`real-p022-gaps`（标题/西语筛选/可用量/日历/登录前语言/确认弹窗单复数）、`real-catalog`（无溢出）、`real-orders`；前端客户 i18n 守卫 77+ tests | 正式单据/邮件语言为 Owner 决策；读屏器/真实设备未验收；AT-I18N-03 正式单据语言不在浏览器覆盖 |
| 89+6 规则 traceability | **部分** | `docs/v1/ACCEPTANCE_MATRIX.md`、`docs/v1/RULE_TRACEABILITY.md` 为历史基线；本轮新增 P11/P13/P15/P23/P30–P35 证据在本报告与 `TEST_REPORT.md`；规则级 CSV 未逐条重生成 | 需 PM/Lead 在最终冻结时汇总；本报告不伪造逐规则状态 |

## 5. 缺陷、根因与修复验证

### 5.1 P23 财务导出 500（已修复并验证）
- **发现**（QA，`02d118a` 栈）：Finance → Exports → Create export 或 `POST /api/admin/finance/exports` → **500 `internal_error`**；`report_exports` 行为 `failed/export_generation_failed`，CSV 文件实际已写出，UI 提示 “The operation failed…”；API 日志 `Unhandled API error: error`。
- **根因**：`apps/api/src/finance/exports.ts` 完成时执行 `params = params || $7::jsonb` 写入 `fileName`，runtime 角色 `akdv1_qa_runtime` 对 `report_exports` 仅有列级 UPDATE（`completed_at,error_code,expires_at,file_byte_size,file_mime_type,file_sha256,file_storage_key,row_count,status,updated_at`），**无 `params`**（`apps/api/src/db/provision-runtime-role.ts`）；owner 执行可成功、runtime 失败。集成测试若以高权限连接执行会掩盖。
- **修复**（owner/Lead，`be65b07`）：完成时不再 UPDATE `params`，fileName 由 `report_type/format/id` 确定性推导（旧行 `params.fileName` 兼容）。
- **QA 复测**（`be65b07`/`2dff901` 栈）：财务导出 UI 创建 CSV 并下载（`.csv`）；API 创建 XLSX → `completed` → 下载真实 `PK` ZIP 字节；其他内部用户读取/下载该导出 → 404；`report_exports` 行 `completed`、`file_storage_key` 非空。缺陷关闭；**过期（expiry）浏览器时点未测**（PG `p30P35` 覆盖所有权/过期）。QA 复测明细：`be65b07` 上 CSV/XLSX 均 `completed`；`2dff901` 上 UI 创建 CSV 并触发下载（`.csv`）、API 创建 XLSX 得 201→`completed`→下载真实 `PK` 字节、销售读取/下载均 403（无 `finance.export`）；`real-v1-ops-finance` **6/6 通过**。

### 5.2 P15/P13 客户等级面板导致目录返回滚动丢失（已报，`2dff901` 修复待复验）
- **发现**（QA，`3ec8c35` 栈，后 `be65b07` 确认未含改动）：`real-catalog` mobile 390 从画廊返回目录：`scrollBefore=64` → `scrollY=0`；商品卡 viewport top `554.1` → `625.5`；桌面通过。
- **根因**：`CustomerCatalogView` 将新 `<CustomerTierProgressPanel/>` 放在 `selected ? <ProductGallery/> : <>…` 的列表分支内；进入画廊即卸载，返回时重新挂载处于 loading（高度塌陷），`useLayoutEffect` 中 `window.scrollTo(0, 64)` 被浏览器夹到 0；随后异步高度恢复但 scroll 留在顶部。
- **修复**（ui-ux，`2dff901`）：目录缓存 `tierSnapshot` + 面板 `initialTier` 同步 ready/空态 + 加载态最小高度；返回首帧即完整高度。QA 稳定化（等待 tier settle 后取 `scrollBefore`、保留严格滚动断言）已随 `2dff901` 提交。
- **QA 复验**（`2dff901`）：`real-catalog` desktop（15.2s）与 mobile 390（35.4s）均通过；返回后严格 `|scrollY - scrollBefore| ≤ 1` 断言恢复通过（`scrollBefore=64`）；缺陷关闭。

### 5.3 CI 随机密码命中密码政策（已修，`2dff901`）
- `be65b07` 远端 `real-catalog-e2e` 失败：随机生成的 E2E 密码偶发含 “keyboard/alphabet/digit sequences”（如 `abc`/`123`），被 `validatePasswordPolicy` 拒绝；`mfa-e2e-lib.sh` 在 `2dff901` 加固（拒绝 4 连序列/重复/身份词，并按真实 `validatePasswordPolicy` 自检 8/8 通过）。本地 `3ec8c35`/`2dff901` 多次真实种子均成功。

### 5.5 G-07 runtime 角色权限缺口（**Open at `2dff901`**；QA 已独立复核）

来源：TestKit 07:12 报告 §6.0；QA 在 QA 栈 DB 直接查询 `information_schema.column_privileges`（grantee `akdv1_qa_runtime`）**逐项确认仍存在**（`2dff901`，`provision-runtime-role.ts` 未改）：

| # | 表 | 缺失权限 | 影响的真实运行路径 | QA `2dff901` 复核结果 |
|---|---|---|---|---|
| 1 | `v1_action_idempotency` | **UPDATE** | `finishIdempotency()`：出库/单据生成·发布/物流/签收/异常损失收尾（409/500） | 仅 INSERT/SELECT，无 UPDATE |
| 2 | `document_required_rules` | **DELETE** | `PUT` 单据必需规则（重建/删除）失败 | 有 INSERT/SELECT/UPDATE，**无 DELETE** |
| 3 | `packing_cartons` | **DELETE** | 重新保存装箱（删旧纸箱/行）失败 | 有 INSERT/SELECT/UPDATE，**无 DELETE** |
| 4 | `order_reservation_lines` | **UPDATE** | `postDispatch()` 对预占行 `SELECT … FOR UPDATE` 失败（出库） | 仅 INSERT/SELECT，无 UPDATE |
| 5 | `inventory_correction_requests` | INSERT 列缺 **`status`** | 创建库存更正申请失败（P29/异常损失自动更正） | INSERT 列无 `status`（亦无 `decided_at` 等） |

- **为何此前未暴露**：PG 集成测试多数使用 owner/高权限连接（`p24P29`/`p30P35` 等 owner），E2E 只覆盖页面与入口（未在真实 runtime 下执行出库/重新装箱/规则 PUT/单据发布/更正创建）；TestKit 在自有栈手动 GRANT 绕过，因此其“安装/verify 通过”不代表产品 runtime 路径通过。P23 导出缺陷（§5.1）是同类 runtime 欠授权的已修复先例。
- **结论**：`2dff901` 上 AT26/AT28/AT29/AT30/AT31 由 PASS 下调为 **FAIL（G-07 runtime）**，PG owner/组件层证据保留但不足以证明产品路径；AT49 未全绿；**阻断 RC 放行**。修复应落在 `apps/api/src/db/provision-runtime-role.ts`（补 `v1_action_idempotency`/`order_reservation_lines` UPDATE、`document_required_rules`/`packing_cartons` DELETE、`inventory_correction_requests` INSERT 含 `status` 及必要列；以最小必要列为原则并加 runtime 角色集成测试，而非测试端 GRANT）。
- **QA 下一 SHA 复验计划**：重建 QA/RC 栈后，用真实 runtime API（非 owner）执行：`PUT` 单据规则、重新保存装箱、生成/发布单据、出库（含幂等键收尾）、创建更正申请并审批/执行、异常损失收尾、物流/签收；确认不再 409/500 后恢复 AT26/28/29/30/31 结论并回填。当前**未验证修复**。

### 5.4 其它本轮修复/记录
- `round2-admin.spec.ts`：URL 深链在刷新后恢复 `?tab=tiers`，旧断言期待 Products；已改为先断言 tiers 恢复再点击 Products（`39d6785` 后）。
- `real-p022-gaps.spec.ts`：旧 `reference total`/`1 lignes` 缺口已由 ui-ux 修复（`06f4ffd` 及后续）；断言由 `10 PCS` 修正为 helper 实际 `12 PCS`（Lead，`3ec8c35` 后通过）；移动端西语筛选竞态补等待。
- `real-catalog.spec.ts`：`PRIMARY` 精确匹配（避免匹配 PublishChecklist 文案）、SKU 绑图后的相册切换断言、`1 line · 10 PCS`。
- `real-v1-ops-finance.spec.ts`：P32 `/api/sales/quick-order/reorder` 需 `companyId`（缺参 400 为校验行为，非缺陷）；XLSX 导出创建 201 为正常 Created。
- QA 临时 `__probe-*.spec.ts` 已删除；不修改业务源码；不删除卷；8087/8088/18889/55489 等受保护栈未触碰；RC 因 8089 被 `akd-integrated-a-uat-web-1` 占用改用 8090。

## 6. 未运行 / Owner 门禁清单（不得计入 PASS）

1. **外部通道**（AT39/AT40）：真实企业微信租户/群/WebSocket、真实 SMTP、外部探活真实断连；当前仅 stub/禁用与脚本级证据。
2. **生产/发布**（AT45/AT50）：生产部署、HTTPS/证书/Secure Cookie 实网、合并 main、正式 tag/Release、Owner 书面批准、真实客户试运行与对账。
3. **恢复与留存**（AT46/AT47）：异地加密备份目标、WAL/PITR 小时级恢复、15 迁移后 restore-drill 重跑、365 日归档与隐私删除实跑。
4. **容量**（AT48）：目标服务器 2vCPU/4GB 压测、低内存/长稳、批量图片/Excel、并发交易；当前仅本机 RC 探针。
5. **真实设备/无障碍**（AT08/AT49/AT-I18N-03）：Safari/Chrome 真机、触屏/读屏器/减动画、正式单据/邮件语言。
6. **前端未挂载**（P30 Dashboard/目标/排名、P31 目标 UI、P32 快速订货 UI、P35 维护模式/审计导出 UI）：`frontend-ops` 已于 QA 本轮结束前完成 WIP（未 commit；视图/挂载与 testid 清单已发 QA），QA 尚未在栈上验证；待提交后补真实浏览器用例与复验（`analytics-dashboard`、`performance-view`、`followups-view`、`quick-order-view`、`audit-ops-view`、安全总览等）。
7. **浏览器未深跑的已实现链路**：财务核销/退款 step-up 审批、履约出库/装箱/PDF/物流/签收、售后/更正审批执行、BELOW_FLOOR 审批、逻辑删除 step-up 执行——本轮以 PG 集成 + 组件/单测 + API 实测覆盖，真实浏览器未全链执行，报告中已逐项标注。
8. **Test Kit v2**：`scripts/v1/testkit-stack.sh`/docs 为他人 WIP；QA 未验收 Test Kit 安装/卸载/冲突/回滚；`akdv1-testkit-v2` 18092/55493 未触碰。
9. **UAT 旧栈 8088/新 UAT**：本机 HTTP Cookie 模式、`test_uat.py --docker` 未执行；旧 8088 env/数据未动。

## 7. 2vCPU/4GB 评估建议（非容量签核）

- 本机 RC 探针（8 并发、loopback、20s、`/api/catalog/products`）10,450 请求/0 错误，p50 4ms、p95 79ms、p99 84ms；说明**单机应用路径本身开销低**，但未覆盖目标 2vCPU/4GB、真实网络、PostgreSQL 磁盘、图片/PDF/导出/备份并发与长时间运行。
- 建议（Owner 环境验证）：2vCPU/4GB 作为**小规模试运行起点**可行，但必须先在目标机/等价环境做：① 50–100 并发混合读写 + 登录/TOTP + 2FA（step-up）短压测；② 大图 20 张/批与 2000 行导入、导出、PDF 生成并行；③ `pg_dump`/媒体备份与恢复演练对 IO/内存的影响；④ 观测 RSS/CPU/磁盘/DB 连接与慢查询，确定是否升 4vCPU/8GB；⑤ 备份保留与磁盘容量（100GB 为建议非确认）。容量以目标机实测为准，本报告不宣称 2vCPU/4GB 通过。

## 8. 结论与后续

- **可确认**：`2dff901` 的隔离 QA/RC 栈在 15 迁移下健康；真实 TOTP/2FA、P11 代操作 UI 冒烟、P15/P13 定价链、P23 导出（CSV/XLSX）、维护模式 503/豁免/恢复、审计导出、P32 quick-order API，以及既有 P02.2/P08/P09/P03–P08 回归均取得真实执行证据；发现的 P23 导出与目录滚动回归均已定位并修复（后者待 `2dff901` 复验）。
- **未关闭/不能宣称**：**G-07 runtime 角色 5 项权限缺口未修（AT26/28/29/30/31 FAIL，真实运行路径 409/500；阻断级，见 §5.5）**；P30/P31/P32/P35 前端 UI 未挂载（AT36/AT37 部分 FAIL）、目标容量/真实设备/外部通道/生产部署/Owner 试运行未执行；CI `2dff901` 与最终集成 SHA 的远端绿灯待确认；财务/履约/售后浏览器深链与 BELOW_FLOOR 审批未全链执行。另：frontend-ops（P30/P31/P32/P35 UI）与 frontend-finance（P26 PDF/单据下载、P24/P29 出库异常/损失、逾期扫描、P23 导出列表/过期/403 UI）均已在 QA 本轮末交付 WIP 测试契约；QA 已预写 `real-v1-analytics-ops-ui.spec.ts`，待 Lead 提交下一 SHA 后重建验证并更新 AT36/AT37/AT29/AT30/AT46 证据。
- **建议下一步**：① frontend-ops 提交 P30/P31/P32/P35 UI + Test Kit v2 后，QA 补 Dashboard/目标/快速订货/维护模式 UI/审计导出浏览器用例；② 最终 SHA 上重跑全量 E2E、PG、CI，并在 RC 栈执行升级/恢复演练与目标机容量测试；③ 完成 Owner UAT/真实通道/试运行批准后再谈 v1.0.0 发布。

---
附：本轮日志/证据路径（本机，非提交物）：`/tmp/akdv1-qa-*.log`、`/tmp/akdv1-rc-*.log`、`/tmp/akdv1-qa-probes/`、`.qa-32bea53-run`（QA clean worktree）、`.qa-rc-0fc04f4`（RC clean worktree）；测试报告主文件 `docs/v1/TEST_REPORT.md`、环境 `docs/v1/TEST_ENV.md`。
