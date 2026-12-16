# AOKING Direct V1.0 · 实施状态（RC1 收尾版）

更新：2026-12-16 · 候选 HEAD **`f7c8b5f`** · 迁移 001–016 · Draft PR #22
**本文件为摘要；逐项验收状态/证据/缺口以 [ACCEPTANCE_MATRIX.md](ACCEPTANCE_MATRIX.md)、[ACCEPTANCE_RC_SUMMARY.md](ACCEPTANCE_RC_SUMMARY.md)、[PRODUCT_GAP_REGISTER.md](PRODUCT_GAP_REGISTER.md)、[GO_NO_GO.md](GO_NO_GO.md)、[RC_TEST_REPORT.md](RC_TEST_REPORT.md)、[ARCHITECT_RC_REVIEW.md](ARCHITECT_RC_REVIEW.md)、[FINANCE_RC_VERIFICATION.md](FINANCE_RC_VERIFICATION.md)、[SECURITY_REVIEW.md](SECURITY_REVIEW.md)、[TEST_KIT_V2_TEST_REPORT.md](TEST_KIT_V2_TEST_REPORT.md) 为准。**
**RC1 内部工程收尾 = CONDITIONAL GO（待 `f7c8b5f` 的 QA/Architect/TestKit 复验与最终 CI）；合并 main/生产/正式发布 = NO-GO（Owner 门禁未完成）。**

## 1. 当前已验证基线（Lead 本地 `f7c8b5f`）

| 检查 | 结果 |
|---|---|
| 前端 `lint` / `build` / `verify:assets` | 通过 |
| 前端 `npm test` | **73 passed / 5 skipped 文件；958 passed / 27 skipped tests** |
| API `api:lint` / `api:test` | 通过；**19 文件 / 432 tests** |
| PG 集成 `api:test:db`（隔离 55433） | **24 文件 / 226 tests 全过**（含 016 迁移、006→016、P15 7、P13 3、P11 3、P23 runtime 5、P24–P29、P30/P35 8、notifications 13、finance 13） |
| 安全回归配置 | **12 文件 / 65 tests 全过**（审计脱敏、CSRF/413、runtime guard/最小权限、015/016、维护模式、preflight、模板/导出/Webhook、P11 proxy、Test Kit 守卫） |
| QA 历史（`2dff901`，15 迁移） | 全量 81 项 56 pass/25 skip/0 fail；RC 栈 21/21；恢复演练 RTO 2.00s/RPO 22s；P23 导出/滚动/维护模式/审计导出/quick-order/P11 proxy 通过 |
| `f7c8b5f` 最终复验 | **进行中/回填至 QA/Architect/TestKit 报告与 PR checks**；G-07 runtime、F1/F2、G-24、P30–P35 UI E2E 未回填前不宣称通过 |
| CI | `0fc04f4` 8/8 通过；`06f4ffd`/`be65b07` 暴露的断言/密码 flake 已修；CI 新增 security regression，CI 中 `real-v1-*.spec.ts` 由 QA/RC 栈执行；`f7c8b5f` 运行中 |

## 2. 逐项状态（摘要；详见验收矩阵 49 行 + AT01–AT50）

- **P01–P02.2**：已完成并真实浏览器回归（P02.2 五缺陷、cart reference-total/单复数、目录滚动回归关闭）；真机/读屏器为 Owner 门禁。
- **P03–P08**：后端+UI+集成/真实浏览器（catalog-ops 4/4）已交付；图片批量/导入真实数据为 Owner 场景。
- **P09–P11**：2FA/step-up/RBAC/客户治理/多买方/逻辑删除已交付；**P11 admin 代操作**已交付并安全/集成/真实浏览器验证；财务/履约模块代操作扩展为残留。
- **P12–P15**：配置/引擎/quote/UI + **P15 订单全链路/BELOW_FLOOR/不可变快照** + **P13 等级进度/自动晋降级/退款/冲销/线下采购测试** 已交付；P13 无采购降级定时 sweep 为残留。
- **P16 / P33–P34**：通知/工作台/配置/告警/告警生产者/外部 worker stub/生产禁用已交付；**真实 WeCom/SMTP/WS 外发未实现、未真实发送（Owner 门禁）**。
- **P18–P23**：财务域+UI+导出+客户脱敏已交付；**P23 runtime 导出 500 已修并真实 runtime 验证**；真实银行/LEGACY 口径为 Owner 门禁。
- **P24–P29**：PDF/模板/报关打印、装箱、出库、物流/签收、售后/通知/超期、异常/损失/冻结/更正/并发、超期扫描、UI 已交付；**G-07 runtime 授权已在 `f7c8b5f` 修复，真实 runtime 闭环复验中**；PDF CJK 字体为限制。
- **P30–P35**：经营全量 API/导出、目标/排名/跟进/备注、快速订货、审计/归档/维护模式/安全汇总/阈值、UI 已交付并挂载；**新 UI 真实浏览器 E2E 复验中**；N/A 指标、`/alerts/test` 等为已知边界。
- **P36–P38**：备份/恢复演练、P37 Real-only/preflight/overlay/CI、P38 负载与容量评估已交付；真实异地/WAL-PITR/目标机容量为 Owner 门禁。
- **P39–P40/追加**：RC 手册/矩阵/GO-NO-GO/Test Kit v2/独立复核已交付；Test Kit 015/016 复测、真机、完整 AT 新 SHA 证据、Owner UAT/试运行/发布待完成。

## 3. 本轮已关闭的关键阻断/缺陷

1. **G-07 runtime 授权缺口**（`v1_action_idempotency` UPDATE、`inventory_correction_requests.status` INSERT、`order_reservation_lines` UPDATE、`packing_cartons`/`document_required_rules`/`business_defaults`/`sku_packaging_overrides` DELETE、`roles` FOR SHARE+`role_permissions`、`customer_tiers.code`、异常/冻结/告警 marker 列）→ `f7c8b5f` 修复；`mapPgError` 42501→500+日志。
2. **`release_note` 列错误**（应为 `release_reason`）导致盘差冻结不释放 → 已修。
3. **F1 冻结单可释放** → 迁移 016 + API 409 `order_risk_frozen` + ledger/reservation 触发器。
4. **F2 过期扫描未跳过履约锁** → 候选/循环跳过 fulfillment-locked 预留。
5. **G-24 地板价通知事件名** `PRICING_FLOOR_CHANGED`→`PRICE_FLOOR_CHANGED`；测试/注册表一致。
6. **P23 财务导出 runtime 500** → 完成不 UPDATE `params`、确定性 `fileName`；`p23RuntimeExport` 5/5。
7. **路由顺序**：followup 具体前缀、workbench route-level 权限；低权限角色可达性修复。
8. **P02.2 cart reference-total/单复数 + 客户目录返回滚动** → 修复并由 QA 桌面/移动实测。
9. **CI 密码策略 flake/断言错误** → 加固生成器/修正 12 PCS 断言；CI 增 security 步骤。

## 4. 仍存缺口/残留（不掩盖）

- P17 并发专项矩阵；P07 冻结/盘亏 outbox；P13 无采购降级定时 sweep；财务/履约/售后 admin 代操作扩展；P26 PDF CJK/WinAnsi；P30 部分指标缺失、`/alerts/test`；P33/P34 真实外发/WS；P36 异地/PITR/恢复审批；P38 目标机容量；P39 Test Kit 015/016、`test_uat.py --docker`、真机/读屏器、完整 AT；真实设备/Owner UAT/试运行/生产/合并/发布。
- 安全中残留 2（R-3 绑定列 UPDATE 保留+015 触发器；R-4 CSRF 未会话绑定轮换）、低残留 7（见 SECURITY_REVIEW）。
- 真实外部凭据/模板/出口/银行资料、业务规则 LEGACY 口径、法务/3C 等为 Owner 门禁。

## 5. 结论

**RC1 可作为 Owner 验收候选（Draft PR #22，未合并/未部署/未正式发布）；不是生产可发布状态。** 最终验收数字/AT 与 Go/No-Go 以 `ACCEPTANCE_MATRIX.md`、`RC_TEST_REPORT.md`、`ARCHITECT_RC_REVIEW.md`、`GO_NO_GO.md` 与最终汇报为准。
