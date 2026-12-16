# AOKING Direct V1.0 · 开发记录与 RC1 状态

更新：2026-12-16 · 分支 `feat/aoking-direct-v1-complete` · 候选 HEAD **`f7c8b5f`** · Draft PR #22 · 迁移 001–016
**状态：RC1 候选（Draft）；未合并 main、未生产部署、未正式发布、未发正式 tag、未向真实客户/群/邮箱发送消息。**
入口：[GO/NO-GO](docs/v1/GO_NO_GO.md) · [验收矩阵](docs/v1/ACCEPTANCE_MATRIX.md) · [验收摘要](docs/v1/ACCEPTANCE_RC_SUMMARY.md) · [缺口册](docs/v1/PRODUCT_GAP_REGISTER.md) · [RC 测试报告](docs/v1/RC_TEST_REPORT.md) · [架构复核](docs/v1/ARCHITECT_RC_REVIEW.md) · [财务验证](docs/v1/FINANCE_RC_VERIFICATION.md) · [安全复核](docs/v1/SECURITY_REVIEW.md) · [Test Kit v2](docs/v1/TEST_KIT_V2.md) · [部署/升级](docs/v1/RC_DEPLOYMENT_GUIDE.md) · [备份恢复/回滚](docs/v1/RC_BACKUP_ROLLBACK.md) · [Owner UAT](docs/v1/OWNER_UAT_GUIDE.md) · [RC Runbook](docs/v1/RC_RUNBOOK.md) · [PR 正文](docs/v1/PR_BODY.md) · [测试报告](docs/v1/TEST_REPORT.md) · [测试环境](docs/v1/TEST_ENV.md)

## 当前结论（详见 GO_NO_GO）

- **RC1 内部工程收尾 → CONDITIONAL GO 提交 Owner 验收**：`f7c8b5f` 已修复 RC 阻断项（真实 runtime G-07 授权缺口、`release_note` 列错误、RBAC 角色权限/`tier PATCH`、F1 冻结释放守卫（016）、F2 过期扫描跳过履约锁、G-24 地板价通知事件名、`mapPgError` 权限错误、P30/P31/P32/P35 UI 挂载、P24–P29 长尾 UI、Test Kit v2、CI security 步骤）。
- **最终条件**：QA 在 16 迁移的 `f7c8b5f` 上用真实 runtime API + 真实浏览器复验；Architect 独立 runtime 复核（授权扫描/P24–P29 闭环/RBAC/tier/告警/F1/F2/G-24）；Test Kit 015/016 栈复测；最终 CI 8/8；PM 矩阵更新。未回填前不宣称这些项通过。
- **合并 main / 生产部署 / 正式发布 = NO-GO（当前）**：Owner 门禁（真实域名/DNS/TLS、生产凭据、真实外部通道/模板/出口/银行资料、异地备份/PITR、真实设备、目标机容量、业务口径/法务、真实试运行、Owner UAT 签收）未完成/未授权。

## 已交付（代码/测试/文档；以验收矩阵为准）

| 范围 | 结果 |
|---|---|
| 迁移/数据库 | 001–016（010–014 V1；015 step-up 绑定列触发器；016 风险冻结释放守卫）；全新/重复/006→016 升级；runtime 列级最小权限补齐（P24–P29、RBAC、tier、告警、异常 marker 等） |
| P01–P02.2 | 历史补丁 + 四语言 453+ 键、账户偏好/预览隔离/日期国家/控件/错误枚举历史备注；5 个 P02.2 缺陷 + 购物车 `reference total`/单复数 + 客户目录返回滚动全部修复；桌面/移动 E2E 通过（`2dff901`） |
| P03–P08 | 翻译/包装报关、图片工作台、导入（CSV/XLSX/差异/幂等/模板）、granular 权限/发布条件、盘亏/冻结、统一 OrderDrawer；`catalogV1` 5/5、Real E2E |
| P09–P11 | 强制真实 2FA/恢复码/step-up/会话/密码策略；RBAC/员工/客户申请/归属；多买方/逻辑删除/**P11 admin 代操作**（4 端点、step-up、on-behalf、审计、禁止代接受）；p09 11/11、p10 3/3、p11Orders 2/2、p11AdminProxy 3/3、p11ProxySecurity 4/4 |
| P12–P15 | 底价/例外/等级/促销/价格引擎/定价工作台；**P15 全链路**（目录/购物车/提交/方案/确认/改价/代操作有效价+不可变快照+BELOW_FLOOR 闭环+旧 4B 兼容）；**P13 等级进度+自动晋降级/退款/冲销/线下采购测试**；p15 7/7、p13 3/3、pricingV1 3/3 |
| P16/P33–P34 | outbox/worker、站内/客户通知、工作台、渠道/模板/告警、加密/SSRF/生产禁用、webhook 适配器/SMTP stub/WS disabled、告警生产者、external worker；notifications 13/13、p30P35 8/8、webhookSecurity 4/4；**无真实外发** |
| P18–P23 | 到账/手续费/核销/退款/冲销/抽查异常/冻结/线下采购/台账/等级/对账/导出/客户脱敏；财务 UI；**P23 runtime 导出修复**；finance 13/13、p23RuntimeExport 5/5 |
| P24–P29 | 真实 PDF 1.4/模板变量/报关打印、装箱、分仓出库、物流/签收、售后/通知/超期、异常/损失/冻结/更正联动/并发、超期扫描；p24P29 2/2、p24P26 2/2、p28 2/2、p29 2/2；**runtime 复验进行中** |
| P30–P35 | 经营 Dashboard 全量/导出、目标/排名/跟进/备注、快速订货、审计查询/导出/归档/维护模式/安全汇总/阈值、对应 UI 挂载；p30P35 8/8、analytics/audit/performance/quickOrder 测试；**UI Real E2E 复验中** |
| P36–P38 | 加密备份+隔离恢复演练（RTO 2.00s/15 迁移/146 表；16 迁移复跑待回填）；P37 Real-only/preflight/overlay/Caddy/CI；P38 隔离负载与 2vCPU/4GB 评估（目标机 Owner 门禁） |
| P39–P40/追加 | RC 部署/升级/备份恢复/UAT/GO-NO-GO 手册；Test Kit v2（014 实测 48/48、安装/卸载/retire/守卫；015/016 复测待回填）；验收矩阵（49 需求行+AT01–AT50+5 专项）；安全/架构/财务独立复核；Draft PR #22 |

## 关键修复（本轮 RC 收尾）

- **G-07 runtime 授权**：`v1_action_idempotency` UPDATE、`inventory_correction_requests.status` INSERT、`order_reservation_lines` UPDATE、`packing_cartons`/`document_required_rules`/`business_defaults`/`sku_packaging_overrides` DELETE、`roles` FOR SHARE+`role_permissions` 写、`customer_tiers.code`、anomaly/freeze/alert 列 UPDATE；PG 权限错误（42501）改为记录日志+通用 500，不再伪装 409。
- **F1/F2**：迁移 016 + API `order_risk_frozen`（冻结单不可释放）；过期扫描跳过 fulfillment-locked 预留，不再错误 EXPIRED/提醒。
- **G-24**：底价通知发 `PRICE_FLOOR_CHANGED`（与通知注册表一致），worker 无死信。
- **P23 导出**：完成不 UPDATE `params`；fileName 确定性；真实 runtime 5 项测试通过。
- **路由顺序**：followup 挂 `/api/{admin,sales}/followups`、workbench 权限 route-level；低权限角色不再误 403/404。
- **安全**：015 绑定列触发器；审计集中脱敏；CSRF 签名+同源+Sec-Fetch-Site；413；runtime guard；preflight 增强；维护模式守卫挂载。
- **E2E/CI 稳定性**：cart 断言/随机密码策略 flake/目录滚动回归修复；CI 新增 security 步骤；CI 运行 legacy Real 53 项，V1 新页面 specs 由 QA/RC 栈执行。

## 验证基线（Lead 本地 `f7c8b5f`）

- `npm run lint` / `npm run build` / `npm run verify:assets` 通过；`npm test` **73 passed/5 skipped 文件；958 passed/27 skipped tests**。
- `npm run api:lint` 通过；`npm run api:test` **19 文件/432 tests**；`npm run api:test:db` **24 文件/226 tests**（隔离 55433；含 016、006→016）。
- security 配置 **12 文件/65 tests**。
- QA 历史（`2dff901`，15 迁移）：全量 81 项 **56 pass/25 skip/0 fail**；RC 栈定向 21/21；恢复演练 RTO 2.00s/RPO 22s；P23/滚动/维护模式/审计导出/quick-order/P11 proxy 通过。
- `f7c8b5f` 的 QA/Architect 最终复验、Test Kit 015/016、CI 8/8 在收尾提交/汇报中回填；以 `RC_TEST_REPORT.md`、`ARCHITECT_RC_REVIEW.md`、`TEST_KIT_V2_TEST_REPORT.md` 与 PR checks 为准。

## 仍存缺口/Owner 门禁（不掩盖；详见 `GO_NO_GO.md` §3–§4）

- P17 并发专项矩阵、P07 冻结/盘亏 outbox、P13 无采购降级定时 sweep、财务/履约模块 admin 代操作、P26 PDF 仅 WinAnsi（CJK `?`）、P30/P31/P32/P35 UI 最终 E2E、Test Kit 015/016、`test_uat.py --docker`、真机/读屏器、完整 AT 新 SHA 证据。
- 真实企业微信/SMTP/WS/外部监控、正式 PI/CI/PL 模板/签章/出口/银行资料、异地加密备份/WAL-PITR/恢复审批、2vCPU/4GB 目标机容量、真实设备、业务规则 LEGACY 口径、法务保留/隐私删除、3C、真实客户试运行、生产部署、合并 main、正式发布：**未执行/未授权**，全部为 Owner/Environment 门禁。
- 使用独立环境（`akdv1-p022-qa` 18090/55490、`akdv1-v1-rc` 8090/55492、`akdv1-testkit-v2` 18092/55493）；8087/8088/18889/55489/55490/55491 未被触碰。

## 下一步

1. QA/Architect/TestKit 完成 `f7c8b5f` 复验并回填；CI 8/8；PM 更新最终矩阵/统计。
2. 修复复验中发现的任何新缺陷（若出现），否则按 `GO_NO_GO.md` 提交 Owner RC 验收。
3. Owner 逐项批准真实环境/凭据/业务口径/UAT；批准后才可合并 main / 生产部署 / 正式发布。
