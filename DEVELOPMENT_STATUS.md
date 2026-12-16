# AOKING Direct V1.0 开发记录

更新：2026-12-15 11:20 PT · 唯一开发分支 `feat/aoking-direct-v1-complete` · 开发工作区 `/Users/hermes/Desktop/work/aoking-v1/AK-Direct-UI`
基线 `aa71e731e9cc975effeea222837635b93086df1b`；当前集成提交见 `git log`（最新功能提交 `39d6785`，后续修复 `ec524e1`）。**未合并 main、未部署生产、未打正式 tag、未向真实客户/群发送消息。**

## 恢复入口

进入开发工作区先执行 `git status -sb`、`git log -15 --oneline`、`git diff`；读取：
- [实施状态与缺口](docs/v1/IMPLEMENTATION_STATUS.md)（逐项 P01–P40 的真实状态/证据/缺口）
- [架构契约](docs/v1/V1_ARCHITECTURE.md)、[迁移](docs/v1/MIGRATIONS.md)、[ADR](docs/v1/ADR.md)
- [验收矩阵](docs/v1/ACCEPTANCE_MATRIX.md)、[规则追溯](docs/v1/RULE_TRACEABILITY.md)、[LEGACY 差异](docs/v1/LEGACY.md)
- [实测报告](docs/v1/TEST_REPORT.md)、[QA 测试环境](docs/v1/TEST_ENV.md)、[RC Runbook](docs/v1/RC_RUNBOOK.md)
- [团队章程](docs/v1/TEAM_CHARTER.md)、[名册与评测](docs/v1/TEAM_ROSTER.md)、[安全威胁模型](docs/v1/SECURITY_THREAT_MODEL.md)、[安全复核](docs/v1/SECURITY_REVIEW.md)

只在隔离环境运行测试；**禁止**触碰 8087 原项目、8088 既有 UAT（`akd-v1-uat`）、18889/55489 等既有容器/卷；禁止 `down -v`、删除业务卷、覆盖 `.env`、导出真实业务数据或提交密钥/真实密码。

## 已交付（本地自动测试通过；详见实施状态）

| 范围 | 交付 | 主要证据 |
|---|---|---|
| M00 / P01–P02.1 | 基线审计、历史补丁继承/核验、隔离 UAT 工具；P01/P01.1/P02/P02.1 回归 | BASELINE / TEST_REPORT；catalog/inventory/order 回归 |
| P02.2 | 四语言资源/账户偏好/日期国家/控件/错误与枚举/历史/备注；预览语言隔离；5 个 QA 复现缺陷修复 | 346 键、四语言守卫测试、QA i18n 规格；新栈全量见 TEST_REPORT |
| P03–P08 | 产品翻译/包装报关、图片工作台、CSV/XLSX 导入、granular 权限/发布条件/历史、盘亏冻结、统一 OrderDrawer | `catalogV1` 5/5、前端 778 tests、旧 4B 回归 |
| P09–P11 | 强制内部 2FA/恢复码/step-up/会话/密码策略；RBAC/员工/客户申请/归属；多买方/逻辑删除 | `p09Security` 11/11、`p10Rbac` 3/3、`p11Orders` 2/2、E2E 见 TEST_REPORT |
| P12–P15 | 底价/例外/等级/促销配置、价格引擎 81 单测、quote 预览、定价工作台 UI；P13 自动晋升/保级由财务台账重算 | `pricingV1` 3/3、`v1Pricing` 13；**P15 订单接线未完成**；降级专门测试/等级进度 API 待补 |
| P16 / P33–P34 | outbox/worker、站内/客户通知（含四语言 UI/铃铛）、待办工作台、渠道/映射/模板/投递/告警配置、SSRF/加密/生产禁用、探活脚本 | notifications 13/13、通知单测 245；真实外发为 Owner gate；售后/跟进通知未接 |
| P18–P23 | 到账/手续费/核销/退款/冲销/抽查异常/线下采购/台账/对账/导出；财务工作台与客户付款面板 | finance 13/13、finance UI 测试 |
| P24–P29 | 013 表/函数、后端 53 端点与前端履约/售后/更正面板；`p24P29Fulfillment` 2/2 通过（出库/装箱/单据/物流/签收/售后/更正） | 正式 PDF/模板插值、售后通知、出库异常自动发现/并发专项待补；真实 UAT 待验 |
| P30–P38 | 部分经营聚合/目标/跟进备注、审计归档脚本、备份/演练脚本、P37 Real-only/preflight/overlay/CI、负载探针 | overview/performance 集成测试、P36 演练通过、P37 preflight/compose 验证；**多项未完成** |
| P39–P40 | RC/验收/发布 Runbook、状态台账、Owner 门禁清单 | `RC_RUNBOOK.md`、`PR_READINESS.md`、Draft PR |

## 当前关键缺口（必须如实跟踪）

1. **P15 订单/购物车/方案/确认**未接统一价格引擎与 BELOW_FLOOR 审批（定价配置/引擎/quote/UI 已实现；客户订单仍按 4B-05 基础价参考）。
2. **P11 admin 代操作代理端点**未实现（安全复核 H-2）；P10 部分治理/客户档案 UI 沿旧页。
3. **P24–P29 长尾**：正式 PDF/模板变量、售后通知、出库异常自动发现与并发专项、客户确认账户口径待补；真实 UAT 未验。
4. **P30 经营 Dashboard 全量接口/下钻/UI、P31 UI、P32 快速订货、P35 审计导出/维护模式、P38 隔离压测**未完成。
5. **P13 客户等级进度 API/UI、降级专门测试**、P17 并发专项、P07 冻结 outbox 未完成。
5. **外部门禁**：真实 WeCom/邮件/WS、真实模板/出口/银行资料、异地加密备份/PITR、真实设备、目标服务器容量、真实客户试运行、生产部署、合并 main、正式 tag。
6. **P39**：AT01–AT50 全量新栈证据与 Test Kit v2（兼容 014/新权限/2FA）未完成；旧 009 kit 仅历史。
7. 旧 `deploy/*.example` 与 `scripts/v1/uat.py` 8088 既有 env 未迁移；本机新 UAT 需 `docs/v1/RC_RUNBOOK.md` 的独立项目/env/`API_NODE_ENV=development`；8088 保持未触碰。

## 测试基线（2026-12-15，Lead 实测）

- 前端：`npm run lint`、`npm run build`、`npm run verify:assets` 通过；`npm test` **55 files / 778 tests passed**。
- 后端：`npm run api:lint`、`npm run api:build` 通过；`npm run api:test` **19 files / 426 tests passed**；PG 集成 `api:test:db` **16 files / 194 tests passed**（隔离 DB 55433，001–014；含 006→014 升级、`p09Security`、`p10Rbac`、`p11Orders`、`catalogV1`、`pricingV1`、`finance`、`notifications`）。
- 迁移：001–014 顺序执行与重复执行幂等；provision runtime 角色列级授权实测（audit/reserved/execution 列受保护）。
- P02.2 旧栈真实浏览器：49 项（40 通过 + 9 视口跳过 + 0 非预期失败；当时 5 缺陷为 `test.fail`）；新栈 `39d6785`：53 项 41 通过 + 11 视口跳过 + 1 失败（`round2-admin` 深链接旧断言，修 spec 后 2/2；有效 42 通过 + 11 跳过 + 0 非预期失败，另保留 1 个已知 P02.2 `test.fail`）；P09 真实 TOTP、P08 Drawer、5 个 P02.2 修复真实通过；最新提交需重建复测；新页面未做真实浏览器 E2E。
- P36：加密备份 `--verify` 通过；隔离恢复演练恢复 14 迁移/146 表、媒体解包、RTO 1.82s。
- P37：preflight 合成配置通过/缺项失败；生产 compose 仅 80/443、secure cookie、0.5h/12h、Real-only；CI 增加 production build+preflight+compose 校验。
- 独立安全复核：见 `docs/v1/SECURITY_REVIEW.md`（若尚未生成则安全复核未完成，不得宣称通过）。

## 外部阻塞 / Owner 门禁

真实企业微信/群/机器人/WS 租户与映射、SMTP/邮件、异地加密备份目标与密钥、恢复责任人、真实 PI/CI/PL 模板与出口/银行资料、真实价格/等级/底价/库存/人员、真实设备、目标 2U/4GB 服务器容量、法务保留/隐私删除、3C 未决规则、真实客户试运行、生产部署、合并 main 与正式发布。全部未执行；PR 保持 Draft，等待 Owner 审核与独立审查。

## 下一步（按优先级）

1. 落盘 P24–P29 后端并与现有前端联调（分仓出库、装箱、单据、物流签收、售后、更正）。
2. 完成 P15 订单引擎/BELOW_FLOOR 接线与 P13 自动升降级；补 P12–P15 管理端 UI。
3. 补 P11 代操作、P32 快速订货、P30 全量经营接口/UI、P35 导出/维护模式、P38 隔离压测。
4. 更新 Test Kit v2、完成 AT01–AT50 新栈证据与真实设备/外部通道验收（需 Owner 提供凭据/批准）。
5. 独立安全复核闭环、Owner UAT、Draft PR 审核；只有 Owner 明确批准才可合并/上线。
