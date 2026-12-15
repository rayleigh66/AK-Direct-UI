# 审核门禁（PR Readiness）

更新：2026-12-15 · 维护：Lead + QA + Security
对应提交：开发分支 `feat/aoking-direct-v1-complete`（集成 HEAD 见 `git log` / Draft PR）；base `main`；**唯一 Draft PR，未合并、未生产部署、未发版**。

## 1. 结论

**状态：Draft / 部分完成，未达到上线或 Owner 验收就绪。**
- 已具备：可执行的 V1 迁移 010–014、核心后端（认证/2FA/step-up、RBAC/客户治理、产品/图片/导入/库存、定价配置/引擎、通知/outbox、财务）、管理端/客户前端主要页面、隔离测试与安全/发布闸门、RC 与状态文档。
- 未具备（上线阻断）：P24–P29 履约/售后/更正后端、P15 订单引擎接线、P13 自动升降级、P11 admin 代操作、P30 完整经营聚合/UI、P32 快速订货、P35 审计导出/维护模式、P38 压测、Test Kit v2、完整 AT01–AT50 新栈证据、真实设备/外部通道/异地恢复/生产容量验收。
- 因此 PR 必须保持 Draft；不得宣称“40 个补丁全部完成”或“正式上线”。

## 2. 已完成/待复核清单

| 门禁 | 状态 | 证据 |
|---|---|---|
| 基线核验 & 历史补丁继承（P01–P02.1） | ✅ 本地自动回归；真实设备待验 | TEST_REPORT 4B-06 章节；当前代码经 P09/P08 改造后旧 4B 测试仍通过 |
| P02.2 四语言 | ✅ 代码/单测/旧栈 Real；新栈全量待回填 | Test Report P02.2 章节；QA 新栈结果追加 |
| P03–P08 | ✅ 后端+UI+`catalogV1`；真实浏览器新栈待回填 | 515dc78；TEST_REPORT |
| P09–P11 | 🟡 P09/P10 通过；P11 逻辑删除通过、admin 代操作端点未实现 | `p09Security` 11/11、`p10Rbac` 3/3、`p11Orders` 2/2；IMPLEMENTATION_STATUS |
| P12–P17 | 🟡 配置/引擎/quote 通过；P15 订单接线、P13 自动升降级、P17 并发矩阵未完成；P12–P14 管理端 UI 未完成 | `pricingV1` 3/3；PRICING_ENGINE §9.4 |
| P18–P23 | ✅ 后端 13/13 + UI/导出/客户 DTO；真实浏览器/真实银行待验 | `finance.test.ts`、finance UI tests |
| P24–P29 | ⬜/🟡 后端未落盘；013 表/函数与前端已建 | IMPLEMENTATION_STATUS；不可宣称完成 |
| P30–P38 | 🟡 部分交付；清单见 IMPLEMENTATION_STATUS | analytics/ops 集成测试部分；P36 演练；P37 preflight |
| 安全 & 权限 | 🟡 独立复核进行中；须关闭阻断项 | SECURITY_THREAT_MODEL、SECURITY_REVIEW（待生成/复核） |
| 迁移与升级兼容 | ✅ 001–014 顺序/幂等；006→014 升级；runtime 最小权限 | 924bc8d；db.test/orderNumberCompatibility；provision 实测 |
| 前端/后端构建与单测 | ✅ 前端 lint/build/assets/740 tests；API lint/build/426 tests；PG 192 tests | 2026-12-15 Lead 实测；CI 待远端运行 |
| Docker/Real E2E | 🟡 旧 P02.2 栈 49 项；新栈全量由 QA 执行并回填 | TEST_REPORT |
| 生产 Real-only/HTTPS/preflight | ✅ 配置/脚本/CI 闸门；🟡 runtime DB 角色启动断言未加；未真实部署 | prod-preflight、overlay、Caddyfile.production、Dockerfile.web、CI |
| 备份/恢复 | 🟡 加密备份/隔离恢复演练通过；真实异地/WAL-PITR/恢复审批未做 | TEST_REPORT；P36 scripts |
| 外部通道 | ⬜ 真实 WeCom/邮件/WS 未实现/未验收；生产强制禁用 | P33/P34 配置/告警/探活；Owner gate |
| 真实设备/容量/试运行 | ⬜ Owner/环境门禁 | RC_RUNBOOK；未执行 |
| Test Kit v2 | ⬜ 未交付；原 009 kit 仅历史 | RC_RUNBOOK §5 |
| Owner UAT / 生产批准 / 合并 main / 正式发布 | ⬜ 未授权、未执行 | 不得执行 |

## 3. 发布前必须关闭（Owner/团队）

1. P24–P29 后端与端到端联调（出库/装箱/单据/物流/售后/更正）；AT26–AT32。
2. P15 订单/购物车/方案/确认价格引擎快照与 BELOW_FLOOR；P13 自动升降级/客户进度；P12–P15 管理端 UI。
3. P11 admin 代操作；P30 完整经营聚合与 UI；P32；P35 审计导出/维护模式；P38 隔离压测。
4. 安全复核阻断项清零；runtime DB 角色启动断言；CSRF 双提交服务端绑定评估（F-10）；旧 `deploy/*.example` 收敛；CSP/头测试。
5. Test Kit v2（014/新权限/真实 2FA）、AT01–AT50 新栈执行证据、真实设备 Safari/Chrome、真实模板/数据/凭据/异地备份与恢复演练。
6. Owner UAT、真实客户试运行批准、生产部署批准；合并 main 与正式 tag 需 Owner 明确指令。

## 4. 约束声明

- 本分支只推送到 `feat/aoking-direct-v1-complete` 并创建/更新唯一 Draft PR；不 push main、不 force push、不自动合并、不部署生产、不创建正式 release/tag。
- 不提交 `.env`、真实业务数据、密钥、明文密码、业务数据库备份或大体积历史 ZIP。
- 所有外部验收与生产门禁保持 pending；任何“通过”仅指实际执行过的隔离环境自动测试，详见 TEST_REPORT。
