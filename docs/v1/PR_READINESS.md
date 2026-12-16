# 审核门禁（PR Readiness）

更新：2026-12-16 · 维护：Lead + QA + Security + Architect
候选：`feat/aoking-direct-v1-complete` · **HEAD `f7c8b5f`** · Draft PR #22 · 迁移 001–016 · `schema_version=v1.0`
权威：[GO_NO_GO.md](GO_NO_GO.md) · [ACCEPTANCE_MATRIX.md](ACCEPTANCE_MATRIX.md) · [RC_TEST_REPORT.md](RC_TEST_REPORT.md) · [ARCHITECT_RC_REVIEW.md](ARCHITECT_RC_REVIEW.md) · [SECURITY_REVIEW.md](SECURITY_REVIEW.md)

## 1. 结论

**状态：Draft / RC1 候选；内部工程收尾为 CONDITIONAL GO（待最终 runtime/QA/CI 复验）；合并 main、生产部署、正式发布 = NO-GO（Owner 门禁未完成）。**

- 代码/迁移/前端/后端/Test Kit/RC 手册/安全与独立复核材料已落盘并推送；不得宣称“全部完成/可上线”。
- `f7c8b5f` 已修 RC 阻断项：G-07 runtime 授权、`release_note` 列错误、RBAC 角色权限、tier PATCH、F1 风险冻结释放守卫（016）、F2 过期扫描跳过履约锁、G-24 地板价通知事件名、`mapPgError` 权限错误、P30/P31/P32/P35 UI 挂载与 frontend-finance 长尾 UI、Test Kit v2、CI security 步骤。
- Lead 本地 `f7c8b5f`：lint/build 通过；frontend **73 files/958 tests**；API unit **432**；PG **24 files/226**（含 016）；security **12 files/65**。
- **最终条件**：QA 已完成（UI 3/3、ops-finance 6/6、AT 44/2/4、G-07 runtime API 部分 + PG runtime、G-24 delivered）；Architect 已完成（`bf53b7a` Go 附残留/条件，含 F6 两仓 runtime PASS、103/103、授权扫描归零、016 恢复 RTO 3.24s）；PM 矩阵已对齐 `bf53b7a`；**剩余**：Test Kit 015/016 回填、`bf53b7a` CI 8/8 全绿（`f7c8b5f` 已 8/8；`c63dcc7` 3/4）。

## 2. 门禁清单

| 门禁 | 状态 | 证据 |
|---|---|---|
| 基线/历史补丁（P01–P02.1） | ✅ 本地+历史 Real | TEST_REPORT；P02.2 五缺陷/滚动回归已关闭 |
| P02.2 四语言 | ✅ 桌面/移动 E2E 通过（`2dff901`） | `real-p022-gaps` 6/6 桌面；移动 5 过+1 设计 skip；`real-catalog` mobile 通过 |
| P03–P08 | ✅ 后端+UI+`catalogV1`+Real E2E（catalog-ops 4/4 等） | TEST_REPORT/RC_TEST_REPORT |
| P09–P11 | ✅ 2FA/step-up/RBAC/客户治理/多买方/逻辑删除/**P11 admin 代操作**+UI | p09 11/11、p10 3/3、p11Orders 2/2、p11AdminProxy 3/3、p11ProxySecurity 4/4；真实浏览器 proxy/审批通过 |
| P12–P15 | ✅ 配置/引擎/UI/P15 订单链路/BELOW_FLOOR/P13 生命周期 | p15 7/7、p13 3/3、pricingV1 3/3；P13 无采购降级定时 sweep 为残留 |
| P16 / P33–P34 | ✅ 核心/配置/告警/探活/stub 生产禁用；⬜ 真实外发/WS 为 Owner 门禁 | notifications 13/13、p30P35 8/8、webhookSecurity 4/4；无真实外发 |
| P18–P23 | ✅ 财务域 + runtime 导出验证 + UI；P23 500 已修 | finance 13/13、p23RuntimeExport 5/5；QA CSV/XLSX 下载通过 |
| P24–P29 | 🟡 后端/PDF/通知/异常/并发/超期/UI 已交付；**真实 runtime 复验进行中（G-07 修复后）** | p24P29 2/2、p24P26 2/2、p28 2/2、p29 2/2（owner）；runtime 复验见 QA/Architect 待回填 |
| P30–P35 | 🟡 后端全量+UI 已交付并挂载；新 UI 真实浏览器 E2E 待 QA 最终回填 | p30P35 8/8；analytics/audit/performance/quickOrder 测试；QA spec 待跑 |
| P36–P38 | 🟡 备份/恢复演练、P37 闸门/CI、负载实测；真实异地/PITR/目标机容量=Owner 门禁 | RC_TEST_REPORT/ARCHITECT；RTO 2.00s/15 迁移；16 迁移复跑待回填 |
| 迁移/升级 | ✅ 001–016 全新/幂等/006→016；runtime 最小权限 | db 6/6、orderNumber 3/3、security runtime 6/6、architect 扫描 |
| 安全 | 🟡 Conditional Go；阻断 0/开放高危 0；中残留 2 已接受；低 7 | SECURITY_REVIEW.md |
| Test Kit v2 | 🟡 014 实测完成；015/016 栈与 QA/RC 安装待复测 | TEST_KIT_V2_TEST_REPORT.md |
| 验收矩阵/AT | 🟡 `2dff901` 时点 4 COMPLETE/44 PARTIAL/1 BLOCKED_OWNER、AT 42 PASS/9 FAIL/4 NOT_RUN；`f7c8b5f` 复验后更新 | ACCEPTANCE_MATRIX.md / ACCEPTANCE_RC_SUMMARY.md |
| 真实浏览器全量/RC | 🟡 `2dff901` 81 项 56/25/0；RC 21/21；`f7c8b5f` 复验中 | RC_TEST_REPORT/TEST_REPORT |
| CI | 🟡 `0fc04f4` 8/8 通过；`f7c8b5f` 运行中；CI 增 security regression；`real-v1-*` 由 QA 栈执行 | GitHub Actions/PR checks |
| 部署/升级/备份恢复/UAT 手册 | ✅ 文档/脚本落盘；真实部署/异地/PITR/真机/试运行=Owner 门禁 | RC_DEPLOYMENT_GUIDE、RC_BACKUP_ROLLBACK、OWNER_UAT_GUIDE、GO_NO_GO |
| Owner UAT / 合并 main / 生产 / 正式发布 | ⬜ 未授权、未执行 | GO_NO_GO §4/§6 |

## 3. 发布前必须关闭（Owner/团队）

1. QA 在 `f7c8b5f`（16 迁移）的 runtime G-07 复验、F1/F2、G-24、P30–P35 UI E2E、全量回归全部回填；无未修复阻断。
2. Architect runtime 复核通过并更新 `ARCHITECT_RC_REVIEW.md`；Test Kit 015/016 复测回填；最终 CI 8/8。
3. PM 矩阵/汇总/缺口册最终统计与最终 SHA 一致；GO/NO_GO/PR/README 同步。
4. 安全 Conditional Go 条件满足；真实外部通道/模板/异地/PITR/真机/容量/试运行/业务口径/Owner UAT 由 Owner 批准。

## 4. 约束声明

- 只推送 `feat/aoking-direct-v1-complete` 并维护唯一 Draft PR #22；不 push main、不 force push、不自动合并、不部署生产、不创建正式 release/tag。
- 不提交 `.env`/密钥/真实业务数据/备份；Test Kit 凭据仅 0600 本地/隔离环境。
- 所有“通过”仅指实际执行过的隔离环境测试；未运行/skip/未回填/仅 WIP 不计通过。详见 `GO_NO_GO.md`。
