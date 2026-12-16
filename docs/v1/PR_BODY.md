# AOKING Direct V1.0 | P01–P40 + i18n（Draft / 部分完成）

> **Draft 状态声明**：本 PR 为开发分支 `feat/aoking-direct-v1-complete` → `main` 的唯一 Draft PR。**不得合并、不得部署生产、不得创建正式 tag/release。** 代码层、自动测试层、Owner UAT 与生产门禁分层记录；本 PR **不宣称 40 个补丁全部完成或上线就绪**。真实状态见 `docs/v1/IMPLEMENTATION_STATUS.md` 与 `docs/v1/PR_READINESS.md`。

## 1. 基线、分支与范围

- 仓库：`rayleigh66/AK-Direct-UI`；base：`main`；head：`feat/aoking-direct-v1-complete`（固定 head SHA 见 PR 页面 / 交付汇报）。
- 基线：`aa71e731e9cc975effeea222837635b93086df1b`（M00 重新核对）；独立开发工作区 `/Users/hermes/Desktop/work/aoking-v1/AK-Direct-UI`；未修改原 main 工作区、8087 原项目、8088 UAT 数据/卷。
- 权威输入：交接包 `spec/01–05`（最新版覆盖同名旧文档），`docs/v1-final-freeze/` 已纳入仓库并注明 supersedes；历史补丁 P01/P01.1/P02/P02.1 已在 `c924aa4` 前继承并核验，P02.2a/b 在 `9174d31` 继承，修复见 `6ee3c81`。
- 技术栈保持 React/TS/Vite/Express/PostgreSQL/Docker Compose/Caddy；沿用现有橙/黑/白视觉；不接 WMS/在线支付/物流 API/工资提成/外部命令执行。
- 团队：Agent Teams 固定编制（PM、架构、后端×4、前端×3、UI/UX、QA、安全 + Engineering Director），章程/名册/评测见 `docs/v1/TEAM_CHARTER.md`、`TEAM_ROSTER.md`。

## 2. 交付总览（以 `IMPLEMENTATION_STATUS.md` 为准）

| 类别 | 内容 |
|---|---|
| 迁移 | `010_v1_catalog.sql`、`011_v1_commercial.sql`、`012_v1_finance.sql`、`013_v1_fulfillment.sql`、`014_v1_intelligence_ops.sql`；只追加，不改 001–009；`schema_version=v1.0`；96 张新表/关键列/原子函数；runtime 列级授权（`V1_ARCHITECTURE.md §13`） |
| 文档 | `V1_ARCHITECTURE.md`、`IMPLEMENTATION_STATUS.md`、`PRODUCT_BACKLOG.md`、`ACCEPTANCE_MATRIX.md`、`UI_UX_V1.md`、`SECURITY_THREAT_MODEL.md`、`SECURITY_REVIEW.md`（若已生成）、`PRICING_ENGINE.md`、`MIGRATIONS.md`、`ADR.md`、`TEST_REPORT.md`、`TEST_ENV.md`、`RC_RUNBOOK.md`、`PR_READINESS.md` |
| P01–P02.2 | 历史补丁 + 四语言收口：346 键、账户偏好、预览语言隔离、日期/国家/控件、错误/枚举/历史/备注；5 个 QA 复现缺陷修复；QA 旧栈真实浏览器 49 项（40 通过+9 视口跳过+0 非预期失败） |
| P03–P08 | 产品翻译/风格/包装报关默认+SKU 覆盖、变更历史；图片工作台匹配/人工确认/历史；CSV/XLSX 导入（预览/差异/权限/幂等/原子提交/模板）；granular 权限与发布条件（主图+每 active SKU 图）；盘亏差异/SKU 冻结；统一 OrderDrawer（客户+内部、6 分节、深链接） |
| P09–P11 | 强制内部 2FA（真实 TOTP/加密 secret/重放防护/恢复码/12-15 密码/0.5h-12h 会话）、step-up（绑定+一次性+参数防调包）、RBAC/员工/客户申请/归属/停用、多买方、订单逻辑删除/归档；**admin 代操作代理端点未实现** |
| P12–P15 | 底价/例外/等级/促销配置、统一价格引擎（81 单测）、quote 预览、定价工作台 UI（基础价/底价/等级/促销/例外/试算/策略）；P13 自动晋升/保级在财务台账重算中实现；**P15 订单/购物车/方案/确认接线、BELOW_FLOOR 审批流、客户等级进度、降级专门测试未完成** |
| P16/P33–P34 | outbox/worker、站内/客户通知、待办工作台、通知偏好、深链接再鉴权；渠道/映射/模板/投递/告警配置、凭据加密、SSRF allowlist、生产禁用、独立探活脚本；**真实 WeCom/SMTP/WS 外发未实现** |
| P18–P23 | 银行账户、到账/多笔/分配、手续费、整单核销、退款申请/审批/实退、冲销、抽查/异常/冻结、线下采购、采购/业绩台账、等级重算、对账/导出（CSV/XLSX/公式注入防护）、客户脱敏付款记录；财务工作台 |
| P24–P29 | 后端 53 端点 + 前端履约/售后/更正面板 + `p24P29Fulfillment` 2/2（出库/装箱/单据/物流/签收/售后/更正）；**正式 PDF/模板插值、售后通知、出库异常自动发现/并发专项、真实 UAT 未完成** |
| P30–P38 | 部分经营 overview/performance、目标、跟进/备注；审计归档脚本（dry-run/显式 apply、不删审计）、备份/演练脚本与元数据 API、P37 Real-only/preflight/overlay/CI、负载探针；**P30 全量/UI、P31 UI、P32、P35 导出/维护模式、P38 实跑未完成** |
| P39–P40 | RC/验收/发布 Runbook、隔离栈规范、UAT 脚本真实 2FA 适配、状态/门禁台账；**AT01–AT50 新栈证据与 Test Kit v2 未完成；真实试运行/生产发布未授权** |

## 3. 关键设计/安全决策

1. 内部强制 2FA 无测试后门；`SECURITY_ENCRYPTION_KEY`（32B base64/64hex）所有环境显式注入，生产缺失/弱 key 启动失败；测试用真实 TOTP 夹具（不改业务断言）。
2. step-up 绑定 `session+actor+action+digest+target`、短时一次性、业务事务内消费；财务集成发现并推动修复“参数调包”缺陷。
3. 最小权限 runtime DB：列级授权、audit/reserved/execution 列不可写、函数 `REVOKE PUBLIC`；既有 001–009 权限保留。
4. 发布条件保留旧错误码并在顶层返回全部 `reasons/missingSkuCodes`；盘亏不伪造库存、不降低锁定；超付/退款 pending 阻断发货、手续费不计业绩/等级（LEGACY 保守默认）。
5. 生产 Real-only 双重 fail-closed：构建期 `VITE_DEPLOYMENT_ENV=production` 必须 `VITE_REAL_AUTH=true`；SPA 运行期阻断页；`preflight` 校验域名/密钥/会话/角色/占位符；生产 overlay 仅 80/443、HTTPS/CSP/HSTS、secure cookie、内部 0.5h/12h。
6. 本机 loopback HTTP 的 UAT/QA 显式 `API_NODE_ENV=development` + `COOKIE_SECURE=false`；生产 overlay 固定 `NODE_ENV=production`+`COOKIE_SECURE=true`（不降低生产门禁）。
7. 外部通道缺真实凭据时安全禁用；生产强制 disabled（`external_delivery_gate_pending`）；不发送真实消息。审计归档不删除关键证据。

## 4. 迁移顺序与数据影响

`001_infrastructure` → `002_auth_rbac` → `003_sales_write_scope` → `004_catalog_inventory` → `005_cart_orders` → `006_sales_reassignment` → `007_order_confirmation` → `008_password_reminder` → `009_customer_locale` → **`010_v1_catalog` → `011_v1_commercial` → `012_v1_finance` → `013_v1_fulfillment` → `014_v1_intelligence_ops`**。

- 只追加、不改 001–009；006→014 历史升级测试通过（旧 `ODYYMMDDNNNN`、财务/预留旧数据保持）。
- 新表 96 张，迁移 001–014 顺序执行与重复执行均通过（隔离 PG 16.4）；哈希记录见 `MIGRATIONS.md`。
- 回滚：优先前向修复；已应用迁移不回滚、不改写；不得删卷/删列破坏证据；恢复演练见 `RC_RUNBOOK.md`。

## 5. 真实测试结果（实际执行，2026-12-15 Lead/QA）

| 检查 | 结果 |
|---|---|
| `npm run lint` / `npm run build` / `npm run verify:assets` | 通过（前端） |
| `npm test` | **55 files / 778 tests passed** |
| `npm run api:lint` / `npm run api:build` | 通过 |
| `npm run api:test` | **19 files / 426 tests passed** |
| `npm run api:test:db`（隔离 PG 55433，001–014） | **16 files / 194 tests passed**（orderConfirmation 32、authRbac 16、passwordConcurrency 33、cartOrders 20、catalogInventory 28、inventoryImportP1 4、catalogV1 5、pricingV1 3、p09Security 11、p10Rbac 3、p11Orders 2、finance 13、notifications 13、p24P29Fulfillment 2、db 6、orderNumberCompatibility 3；QA 在 55491 独立库亦跑出 16 文件/194 通过） |
| P02.2 旧栈真实浏览器（QA） | 49 项：40 通过 + 9 视口跳过 + 0 非预期失败（5 个当时已知缺陷为 `test.fail`）；修复后新栈 `39d6785` 5 项全部真实通过 |
| P09 2FA / P08 Drawer / P02.2 修复后新栈全量（QA，`39d6785`） | 53 项：41 通过 + 11 视口跳过 + 1 失败（`round2-admin` 深链接旧断言；修 spec 后 2/2，有效 42 通过+11 跳过+0 非预期失败）；另 1 个已知 P02.2 `test.fail`；详情见 TEST_REPORT |
| P36 加密备份 + 隔离恢复演练 | `--verify` 通过；恢复 14 迁移/146 表、媒体解包、RTO 1.82s（一次性 tmpfs 容器） |
| P37 preflight + 生产 Compose | 合成强配置通过、缺项/占位符/弱 key 失败；overlay 仅 80/443、Secure、0.5h/12h、Real-only |
| 独立安全复核 | 见 `docs/v1/SECURITY_REVIEW.md`（若尚未生成则标注未完成） |
| **未运行/未完成** | 真实 WeCom/SMTP/WS、异地加密备份/PITR、目标服务器压测、真实设备、真实模板/出口资料、真实客户试运行、生产部署、AT01–AT50 全量新栈、Test Kit v2、新页面真实浏览器 E2E、P24–P29 长尾（正式 PDF/模板插值、售后通知、出库异常自动发现/并发） |

## 6. 已知缺陷与未完成项（不掩盖）

- **P24–P29 长尾**：后端 53 端点与前端已交付并通过 2 项集成用例；正式 PDF/模板变量插值、售后通知/提醒、出库错误自动发现与损失登记、冻结 vs 出库并发专项、真实 UAT 未完成。
- **P15 未接订单**：提交/购物车/方案/确认仍用 4B-05 基础价参考；底价/促销/等级不自动作用于真实订单；BELOW_FLOOR 审批流未接；定价工作台只读试算并明确标注。
- **P13**：等级配置/停用迁移/自动晋升与保级已实现（财务台账重算）；无采购降级逻辑已实现但缺专门集成测试；客户等级进度 API/UI 未做。
- **P11**：admin 代操作代理端点未实现；`orders.operate_on_behalf` 仅权限/审计契约。
- **P30/P31/P32/P35/P38**：见 `IMPLEMENTATION_STATUS.md`；部分接口已实现，但完整 Dashboard/UI/导出/维护模式/压测未完成。
- **外部通道**：真实 WeCom/WS/SMTP 未实现；生产强制禁用；P34 外发/告警生产者未接。
- **Test Kit v2**：原 009 kit 仅历史证据；V1 版本匹配测试包/RC 初始化未完成。
- **QA 新栈结果（`39d6785`）**：真实浏览器 53 项中 41 通过 + 11 视口跳过 + 1 失败（`round2-admin` 深链接旧断言，已修 spec 后复跑 2/2；有效 42 通过 + 11 跳过 + 0 非预期失败；另 1 个已知 P02.2 `test.fail` 保留）；P09 2FA/P08 Drawer/5 个 P02.2 修复真实验证；PG 16 文件/194 通过；**最新提交（含 P12–P29 新 tab/后端）需重建后复测；新页面无真实浏览器 E2E**。
- **旧配置收敛**：`deploy/*.example` 仍并存，文档需指向新生产文件；`scripts/v1/uat.py` 既有 8088 env 未动（不覆盖正在使用的 UAT）。
- **Owner/环境门禁**：真实设备/外部凭据/异地恢复/容量/真实试运行/生产部署/合并 main/正式 tag 全部未授权、未执行。

## 7. 风险与回滚

- 风险：P09 强制 2FA/迁移旧会话失效需真实用户重绑（无 bypass）；step-up/财务原子链复杂（已有 194 项集成含故障注入，但真实出库/交易联验缺 P24）；P37 生产配置需 Owner 提供真实密钥/域名/凭据；外部通道未验收；旧 009 Test Kit 不兼容 014。
- 回滚：不合并 main、不部署生产；如部署后需回滚，优先前向修复/兼容旧镜像；不得恢复旧快照覆盖新交易；数据库迁移只追加，回滚代码前核对 schema 兼容；备份/恢复按 RC Runbook 与 `docs/v1/MIGRATIONS.md`。
- 安全：详见 `SECURITY_THREAT_MODEL.md`、`SECURITY_REVIEW.md`；未关闭的高风险不得进入生产。

## 8. 本地验收与 Owner 门禁

- 按 `docs/v1/RC_RUNBOOK.md` 在隔离目录/项目/端口（建议 8089、`akdv1-v1-rc`、独立卷/env/随机凭据）启动；不覆盖 8087/8088；内部测试账号走真实 TOTP 注册/恢复流程；客户数据为合成数据。
- 服务端/客户端/导出/通知/备份的外部真实验收与真实客户试运行、生产部署、合并 main、正式发布均需 **Owner 明确批准**；本 PR 不执行。
- 验收后仅当 Owner 明确指令才可合并 main；正式上线另行批准。本 PR 结束状态为 **Draft 待审核**。

## 9. 交付资料

- 本分支 checkout：`git fetch origin && git checkout feat/aoking-direct-v1-complete`（固定 head SHA 见 PR）。
- 源码 ZIP/发布清单：由已提交且扫描无敏感数据的 head 生成（不包含 `.git/.env`/业务数据/依赖缓存）；`scripts/v1/release-manifest.mjs` 可生成 commit/迁移校验和/镜像引用清单。ZIP 本身不在源码提交中。
- 文档索引：`docs/v1/IMPLEMENTATION_STATUS.md`（状态与缺口）、`docs/v1/ACCEPTANCE_MATRIX.md`（89+6/AT01–AT50/专项）、`docs/v1/TEST_REPORT.md`（实测）、`docs/v1/RC_RUNBOOK.md`（隔离验收/恢复/发布）、`docs/v1/PR_READINESS.md`（门禁）、`docs/v1/TEAM_CHARTER.md` / `TEAM_ROSTER.md`（团队）、`docs/v1/SECURITY_THREAT_MODEL.md` / `SECURITY_REVIEW.md`。
