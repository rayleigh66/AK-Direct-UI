# AOKING Direct V1.0 · RC1 财务独立验证与交叉复核（task-36）

> 角色：backend-finance（财务域固定后端） · 验证日期：2026-12-16（America/Los_Angeles）
> 复核基线：**be65b07**（`feat(v1/RC1): … P23 export fix`）；验证执行时工作树 HEAD 已前进到 **2dff901**（`fix(v1/P02.2-CI): …`，仅改前端/docs/scripts/tests）。`git diff be65b07..2dff901 -- apps/api` 为空 → 后端代码、迁移、provision 与 be65b07 完全一致，以下结论同时适用于两个 SHA。
> 测试库：`postgres://aoking_test:***@127.0.0.1:55433/aoking_direct_test`（PostgreSQL 16.4；测试内 `DROP/CREATE SCHEMA` + `runMigrations`，当前 001–015 共 15 个迁移；未触碰 55489/55490/55491/QA 栈/8087/8088）。
> 写作用域：仅新增 `apps/api/tests/integration/p23RuntimeExport.test.ts` 与本文件；**未改任何业务源码、迁移、provision、app.ts**；未 commit/push。

## 0. 结论摘要（Go / No-Go 财务意见）

| 项 | 结论 |
|---|---|
| **P23 导出 runtime 500 修复（QA 浏览器发现）** | ✅ **修复已验证通过（Go）**。真实 runtime 角色（`provisionRuntimeRole`，非 owner）下 CSV/XLSX 创建→完成→列表→详情→下载→过期→越权全链路通过；完成不再 UPDATE `report_exports.params`；fileName 确定性且旧 `params.fileName` 兼容；列级权限矩阵符合最小权限。无残留 runtime 缺口。 |
| **P18–P23 财务域（runtime 角色）** | ✅ **通过**。收/费/核销/超付退款/抽查异常/冲销/线下采购/客户 DTO 的写路径、读端点、凭证下载、幂等重放均在 runtime 下实测通过；未发现其他 owner-only 掩盖的 runtime 缺陷。 |
| **P11 proxy / P15 定价 / P13 等级对财务影响** | ⚠️ **Conditional**：proxy 不能绕过财务（实测）；P15 不改写已确认 `final_total_cents`（仅确认时写一次）；P13 单一重算源=财务 `recalculateCompanyTier`、迁移/重算/投影 runtime 通过。**但发现 2 个跨域 High 缺陷（F1/F2）与 1 个 Medium 缺口（F3）**，见 §3；均位于 `orders/**` 与 `migrations/013`（不在 task-36 写作用域），已报 Lead，建议 RC 前修 F1/F2。 |
| **财务域 Go/No-Go 意见** | **P23 导出：Go；财务域整体：Conditional Go**——F1（冻结订单可被释放）与 F2（已核销预留被 expiry scan 标 EXPIRED）不造成资金/库存丢失，但违反 §8.4/§6.1/§14 冻结与履约锁定不变量，建议 RC 前以最小补丁修复并补 2 条回归；F3 属 LEGACY-VERIFY/运营节奏，可由 Owner 接受或 RC 后补 sweep。 |

## 1. P23 运行期导出修复独立验证（最高优先）

### 1.1 背景与修复确认
- QA 真实浏览器在 P23 导出遇到 500：runtime 角色对 `report_exports` **无 `params` 列 UPDATE 权限**（`provision-runtime-role.ts` 仅授予 `status, file_storage_key, file_mime_type, file_sha256, file_byte_size, row_count, expires_at, completed_at, error_code, updated_at`），旧 `createExport` 完成时执行 `params = params || '{"fileName":…}'`。
- 修复（be65b07，`apps/api/src/finance/exports.ts`）：
  - `exportFileName()` 由 `report_type/format/id` 确定性推导（旧行 `params.fileName` 优先）；
  - 完成 UPDATE 移除 `params = params || …`，仅更新允许列；详情/列表/下载共用同一 `exportFileName()`。
- 独立复核：本次**不依赖 owner 测试**，用真实 runtime 角色运行完整 `createApp`（`{ pool: runtimePool, config }`），HTTP 全链路 + 直连 SQL 权限矩阵双重验证。

### 1.2 新增测试：`apps/api/tests/integration/p23RuntimeExport.test.ts`（5 tests / 约 1630 行）
夹具：`provisionRuntimeRole({ adminDatabaseUrl, runtimeUser: fin_rt_<pid>_<ts>, runtimePassword })` → runtimeUrl 连接池 → `createApp({ checkReadiness: () => checkReadiness(runtimePool), auth: { pool: runtimePool, config }, mediaRoot })`。owner 池只用于：建用户/公司/订单/预留/库存夹具、`ensureInternalMfaEnrollment`、`prepareInternalSecondFactor` 模拟下一 TOTP 步、以及事后断言读取；**所有登录、step-up 签发/消费、业务写、导出、下载、过期、权限拒绝均经 runtime app 执行**。测试开始断言 `current_user = session_user = runtimeRole`、非 superuser、非 owner；结束 `DROP OWNED BY / DROP ROLE`。

| # | 用例 | 覆盖与断言（runtime 角色） |
|---|---|---|
| 1 | P18–P23 财务写链路 runtime smoke | o1：到账 6000+3975、手续费申请+经理审批 25、核销 → SETTLED，采购 +10000/业绩 +9975、预留履约锁、outbox `PAYMENT_RECORDED/FEE_APPROVAL_REQUESTED/FEE_APPROVED/ORDER_SETTLED`、**幂等重放** 200 同 settlement、**凭证下载** 200 PDF；o2：10200 到账→核销→`OVERPAID_PENDING_REFUND`→超付退款请求→admin step-up 审批（验证 015 触发器：`step_up_challenges.status=CONSUMED, consumed_action=REFUND_APPROVE, purpose=REFUND_APPROVE` 且与 `decided_by` 一致）→step-up 实退→`SETTLED`、无负向台账；o3：抽查 EXCEPTION_FOUND→anomaly+freeze→FROZEN→resolve→NORMAL；o4：核销→结算冲销（step-up 审批+执行）→`REVERSED`/`FROZEN`/`RESERVED`、`ORDER_PURCHASE +1000000` + `ORDER_REVERSAL -1000000`、settlement REVERSED；o5：收款冲正→`UNPAID`、原 receipt 保留且 REVERSED；线下采购申请（admin）→经理审批→双台账；客户 DTO（`SETTLED`、2 笔 payments、无 `RT-AT19` 银行流水）；13 个读端点 `GET /bank-accounts,/receipts,/fee-approvals,/settlements,/orders/:id/ledger,/reconciliation,/refunds,/reversals,/reviews,/anomalies,/risk-freezes,/offline-purchases` 全部 200。 |
| 2 | P23 导出全生命周期 runtime | 见 §1.3。 |
| 3 | `report_exports` 列级 UPDATE 权限矩阵 | 见 §1.4。 |
| 4 | DB release 财务守卫 + P11 proxy 边界 + step-up 动作隔离 | 见 §3.1/§3.2。 |
| 5 | P13 等级停用迁移 + P15 基价编辑 runtime | 见 §3.3。 |

### 1.3 导出生命周期断言（用例 2，runtime）
- **CSV 对账导出**（FINANCE_RECONCILIATION，filters.companyId=公司 A）：201；`status=completed`、`scope=ALL`、`rowCount>=8`、`fileByteSize>100`；`fileName = finance-finance-reconciliation-<id8>.csv`（与 `exportFileName` 推导一致）；DB：`params` **不含 `fileName`**（证明完成未改写 params）、`file_storage_key=private/finance/exports/<uuid>.csv`、`file_mime_type=text/csv`、`file_sha256` 为 64-hex、`file_byte_size/row_count` 与响应一致、`completed_at` 非空；详情/列表/下载三处 fileName 同源；下载 `Content-Type: text/csv`、`Content-Disposition: attachment; filename="<确定性文件名>"`、`nosniff`、`no-store`、UTF-8 BOM、sha256 与 DB 一致、含公司 A 订单、排除公司 B/C；审计顺序 `FINANCE_EXPORT_CREATED → COMPLETED → DOWNLOADED`。
- **幂等**：同 key+同参 → 200 `idempotentReplay:true` 同 id 同 fileName；同 key 不同 filters → 409 `idempotency_conflict`；非法列 `passwordHash` → 400 `invalid_export_column`；`format=PDF` → 400 `invalid_export_format`。
- **XLSX**（FINANCE_DETAIL）：201；`fileName=finance-finance-detail-<id8>.xlsx`；下载 mime `…spreadsheetml.sheet`、`PK\x03\x04`、大小/sha 与响应及 DB 一致；`params` 无 fileName。**FINANCE_DETAIL CSV**（列子集 `recordType,recordId,orderNo,amountCents,status`）：表头完全等于子集；含 `RECEIPT / FEE_APPROVAL / SETTLEMENT / REFUND_EXECUTION / REVERSAL / OFFLINE_PURCHASE`。
- **过期**：owner 将 `expires_at` 置为过去 → 下载 410 `export_expired`，runtime 的 `UPDATE report_exports SET status='expired', updated_at=now()` 成功（均在授权列内）；DB `status=expired`；再次下载仍 410（不再 500）。
- **旧行兼容**：owner 对一条已完成导出补写 `params.fileName='legacy-finance-export-2026.csv'`（模拟旧代码写入的行）→ 详情返回 legacy 名、下载 `Content-Disposition` 用 legacy 名。
- **范围/归属/权限**：sales1（独立授予 `finance.read + finance.export + finance.receipt.write + finance.reconcile + finance.refund.request`，归属公司 A）创建 SELF 导出 → `scope=SELF`、CSV 仅公司 A（不含 C000302/订单 0006）、显式 `companyId=公司B` → 404；admin 与 sales1 互查/互下对方导出 → 404；manager（无 `finance.export`）/sales2（无财务 key）POST/GET → 403；customer → 403；匿名 → 401；`GET /exports` 仅返回本人导出。
- 导出内容中的公司 C「释放守卫夹具」订单（OD-261216-5xxx）与公司 B 订单均未出现在公司 A 导出中。

### 1.4 `report_exports` 列级权限矩阵（用例 3，runtime 直连 SQL）
`has_column_privilege(current_user,'report_exports',col,'UPDATE')` 实测：

| 允许 UPDATE（true） | 拒绝 UPDATE（false） |
|---|---|
| `status`, `file_storage_key`, `file_mime_type`, `file_sha256`, `file_byte_size`, `row_count`, `expires_at`, `completed_at`, `error_code`, `updated_at` | `params`, `params_digest`, `idempotency_key`, `requested_by_user_id`, `requested_by_label`, `report_type`, `format`, `scope`, `id`, `created_at` |

- runtime 插入 pending 行（INSERT 允许）→ 只用允许列完成（`status/file_*/row_count/completed_at/updated_at`）→ 失败路径（`status='failed', error_code, updated_at`）→ 过期路径（`status='expired', updated_at`）全部 `rowCount=1`；与修复后 `exports.ts` 的三条 UPDATE 完全一致。
- 对 `params`（含 `params || '{"fileName":…}'`）、`params_digest`、`idempotency_key`、`requested_by_user_id/label`、`report_type`、`format`、`scope`、`id`、`created_at` 的 UPDATE 全部 `permission denied`；对本人 API 创建的导出行同样不能改 `params`；`DELETE`/`TRUNCATE` 拒绝。夹具行由 owner 清理。
- **结论**：P23 runtime 500 根因已消除；最小权限设计保留（runtime 不能改参数/归属/幂等键），且无需新增任何授权。

### 1.5 同类导出（P30/P35）静态审计
- `apps/api/src/analytics/exports.ts`：`createExportJob` 以**单条 INSERT** 写入 `status='completed'` 及文件元数据（不 UPDATE params）；下载仅 `UPDATE report_exports SET status='expired', updated_at=now()`（均为授权列）；历史重放走 SELECT。→ 不会出现同款 params 500（未单独做 runtime HTTP 测试，属静态+权限矩阵核对）。
- 全仓 `UPDATE report_exports` 仅 `finance/exports.ts`（完成/失败/过期）与 `analytics/exports.ts`（过期）三处 + 本测试直连矩阵；无其他 `params` 写入。

## 2. 测试执行记录（实际命令与结果）

环境：`TEST_DATABASE_URL=postgres://aoking_test:***@127.0.0.1:55433/aoking_direct_test NODE_ENV=test TEST_DATABASE_DESTRUCTIVE=yes`；执行时间 2026-12-16 06:44–07:05 PT；HEAD `2dff901`（`apps/api` 与 `be65b07` 一致）。

| 命令 | 结果 |
|---|---|
| `npm run api:lint` | ✅ exit 0（`tsc -p apps/api/tsconfig.json --noEmit && tsc -p apps/api/tsconfig.test.json --noEmit`） |
| `npm run api:test`（unit） | ✅ **19 files / 432 tests passed** |
| `npx vitest run --config vitest.integration.config.ts <8 files>`（下述） | ✅ **8 files / 37 tests passed**，0 failed / 0 skipped，26.7s |

集成套件明细（单次串行运行，55433）：

| 套件 | 结果 | 说明 |
|---|---|---|
| `finance.test.ts` | ✅ 13/13 | P18–P23 owner 回归（AT18–AT25/AT34/AT35）——与 `be65b07`/015 触发器兼容 |
| `p23RuntimeExport.test.ts`（新） | ✅ 5/5 | **真实 runtime 角色**：导出矩阵 + P18–P23 写/读 + release 守卫 + P11 proxy 边界 + P13/P15 runtime |
| `p13TierLifecycle.test.ts` | ✅ 3/3 | 晋升/退款·冲销保级/18·12 月降级/6·3 可配置阈值/迁移/投影 |
| `p11AdminProxy.test.ts` | ✅ 3/3 | proxy 方案/确认/延期/释放、不绕过 floor/BELOW_FLOOR/接受/库存/状态、on-behalf+step-up+审计 |
| `p15PricingChain.test.ts` | ✅ 7/7 | 定价引擎链路、快照、BELOW_FLOOR、底价例外、确认重验 |
| `p24P29Fulfillment.test.ts` | ✅ 2/2 | 单据/装箱/出库/物流/签收、售后/更正/统计 |
| `p28AfterSalesNotify.test.ts` | ✅ 2/2 | 售后通知/提醒、逾期扫描 |
| `p29AnomaliesConcurrency.test.ts` | ✅ 2/2 | 出库异常/盘亏冻结链/并发串行（含 `order_risk_frozen` 阻断出库） |

命令（可复现）：
```sh
cd /Users/hermes/Desktop/work/aoking-v1/AK-Direct-UI
TEST_DATABASE_URL='postgres://aoking_test:<pw>@127.0.0.1:55433/aoking_direct_test' \
NODE_ENV=test TEST_DATABASE_DESTRUCTIVE=yes \
npx vitest run --config vitest.integration.config.ts \
  apps/api/tests/integration/finance.test.ts \
  apps/api/tests/integration/p23RuntimeExport.test.ts \
  apps/api/tests/integration/p13TierLifecycle.test.ts \
  apps/api/tests/integration/p11AdminProxy.test.ts \
  apps/api/tests/integration/p15PricingChain.test.ts \
  apps/api/tests/integration/p24P29Fulfillment.test.ts \
  apps/api/tests/integration/p28AfterSalesNotify.test.ts \
  apps/api/tests/integration/p29AnomaliesConcurrency.test.ts
```
> 注：`finance.test.ts` 的 AT23 故障注入会产生一条预期的 `Unhandled API error: error` 控制台日志（注入失败返回 500 后事务回滚），不影响通过；`p24P29` 运行出现一条 `pg` 关于并发 query 的 DeprecationWarning（既有代码，非本次改动）。

## 3. P13 / P11 / P15 对财务的交叉复核

### 3.1 已验证（无阻断）
1. **P11 proxy 不能绕过财务**（runtime 实测，用例 4）：
   - 对「已核销 + 履约锁定 + 真实预留行/库存(100/20)」订单：admin 用 `ORDER_OPERATE_ON_BEHALF` step-up（target `order:<id>`、params=请求体）+ `reason` 调 `POST /api/admin/orders/:id/release-requests` → 201 创建 PENDING 请求，`proxy` 元数据 `operatorUserId=admin / onBehalfOfUserId=sales1 / privileged=true`；
   - 经理（`orders.approve_release`）批准 → DB `aoking_release_inventory` 抛 `reservation_fulfillment_locked` → 服务映射 **409 `reservation_release_conflict`**；事务回滚：release request 仍 PENDING、订单仍 `CONFIRMED/SETTLED/FULFILLMENT_LOCKED`、reservation 仍 `ACTIVE`+locked、`inventory_balances.reserved=20` 未变、`order_reservation_ledger` 无 release 行；
   - proxy 审计 `audit_logs(REQUEST_ORDER_RELEASE)`：`actor_id=admin, privileged=true, on_behalf_of_user_id=sales1, reason, step_up_challenge_id` 非空。
   - proxy 走与销售同一 `saveSalesPlan / confirmOrder / requestReservationExtension / requestOrderRelease` 服务；`decideOrderRelease` 才调用 `aoking_release_inventory`；proxy 无独立审批/执行捷径。
2. **step-up 动作/目标/参数隔离**（runtime 实测）：
   - 用 `ORDER_OPERATE_ON_BEHALF` 签发的 token（target `refund:<id>`）审批退款 → 403 `step_up_required`，退款仍 PENDING、`approval_step_up_challenge_id IS NULL`（015 触发器未触发伪造绑定）；
   - 用 `REFUND_APPROVE` 绑定**另一退款 target** 的 token 审批 → 403；正确 action+target+params（`{decision:'reject'}`）→ 200 REJECTED；
   - 仅持财务权限的 sales1 调 admin proxy 路由 → 403；admin 无 step-up 调 proxy 方案 → 403 `step_up_required`。
3. **P15 不改写财务基数**：`final_total_cents` 全仓仅 `orders/confirmationService.ts:873` 在确认事务写入一次；`orders.financial_state/risk_state` 仅 `finance/**` 写；P15 定价/审批/快照/确认重验只影响确认前的最终成交额与快照，核销/退款/冲销均以 `orders.final_total_cents`（快照）与 `purchase/performance` 台账为准，不重算历史成交。
4. **P13 等级生命周期与财务单一重算源**：
   - `pricing/customerTier.ts`（进度投影）明确只读、注释声明自动晋升/保级/降级由财务 `recalculateCompanyTier` 在结算/退款/冲销/线下采购事务内执行；全仓 `recalculateCompanyTier` 调用点= `settlements.ts:396`、`refunds.ts:804`、`reversals.ts:704`、`offline.ts:516`（+`p13` 测试直接调用）；无第二套重算实现。
   - 投影与核心规则一致：12 月滚动窗口（`now()-make_interval(months)`，`effective_at<=now()`）、有效采购额=∑`purchase_ledger.amount_cents`（负项扣减、唯一来源防重复扣）、晋升=最高满足阈值 active 等级、保级=滚动额下降不降级、降级参考时点=`lastPositivePurchase ?? tier_achieved_at ?? tier_assigned_at`、18 月无采购降一级、之后每 12 月再降一级、停用等级迁移（`TIER_DISABLED_MIGRATION`）。
   - runtime 实测：silver→gold 停用迁移（`tier_migration_batches/customer_tier_history/pricing_policy_versions/customer_tiers/customer_companies/audit`）成功、公司 B 迁移为 gold；随后公司 B 线下采购 100.00 走财务重算：保持 gold、**不产生** `NO_PURCHASE_DOWNGRADE`；`/api/customer/tier`（runtime）返回 `tier=gold, rollingPurchaseCents=10000`。
   - `p13TierLifecycle` owner 测试 3/3：晋升、退款/冲销保级、19 月降一级、13 月后再降一级、12 月间隔阻断、6/3 可配置阈值、最高等级、迁移；`recalculateCompanyTier` 返回原始滚动值（可为负）而历史快照 clamp≥0，与 DB CHECK 一致。
5. **DB release 财务守卫**（runtime 直调 `aoking_release_inventory`，真实 API 写入的财务行）：
   - 部分到账（goods 3000）→ `funds_not_returned`；纯超付（goods 0/overpay 20000）→ `overpayment_not_refunded`；已核销→`reservation_fulfillment_locked`；模拟 lock 丢失后仍有 ACTIVE 结算→`order_settled`；GOODS 全额实退 3000 后再次调用→穿过全部财务守卫，停在 `reservation_line_mismatch`（夹具无预留行）；印证 AT22「实退后才可释放」。
   - `refund_pending` 守卫存在但正常状态下不可达（APPROVED 退款必然仍有有效货款/待退超付，前序守卫先触发；仅收款冲正后可构造），属纵深防御。
6. **审计/outbox/台账**：runtime 下全部写事务均落 `audit_logs`（步骤/step-up 挑战关联）与 `domain_outbox`（结算、超付、退款、冲销、冻结/异常）；`015` 触发器在 runtime 审批/冲销流中真实生效（见 §2 用例 1）。

### 3.2 🔴 High 发现 F1：冻结订单可被释放（`aoking_release_inventory` 缺 risk/freeze 守卫）
- **位置**：`apps/api/migrations/013_v1_fulfillment.sql` `aoking_release_inventory` 守卫 L1434–1470（仅 fulfillment lock / ACTIVE settlement / 有效出库 / 有效货款 / 待退超付 / APPROVED refund）；`apps/api/src/orders/reservationService.ts` `decideOrderRelease`（L829–1020）无 `risk_state`/freeze 检查。对照：`aoking_dispatch_inventory` 有 `order_risk_frozen` 守卫（L819–826）。
- **规范**：§8.4「取消/释放与冻结互斥」、§6.1 `risk_state`「结算、出库、释放、取消前置校验」、§8.2.8「冻结…阻断后续 dispatch/普通释放」。
- **探针**（owner 直调 55433；fixture：已冲销结算 + 无资金/无 active allocation + 无待退超付 + 无 APPROVED 退款 + lock 清除 + 无出库 + 真实预留行/库存 reserved=20；另加 `risk_state='FROZEN'` + ACTIVE `FINANCE_ANOMALY` freeze + OPEN anomaly）：
  - CONTROL（同状态、无 freeze、`risk_state=NORMAL`）：`RELEASED OK`，`reserved 20→0`；
  - **FROZEN**：`RELEASED OK`，`reserved 20→0`（订单 `risk_state` 仍 `FROZEN`、`financial_state=REVERSED`）→ 冻结未阻断释放。
- **影响**：结算冲销→退款/收款冲正后，异常仍在调查（freeze ACTIVE / anomaly OPEN）时，经理/管理员批准释放即可释放预留库存（资金已退，无直接资金损失；但违反冻结语义、可提前解冻库存、破坏调查证据；`orders.inventory_state` 会被服务改为 `RELEASED`）。属 P21/P24 跨域不变量缺陷，非 P23 导出阻断。
- **最小修复建议**（需迁移/orders 授权，不在 task-36 scope）：
  1. 新增 **016** 迁移 `CREATE OR REPLACE FUNCTION aoking_release_inventory(...)`（保持签名/ACL；`CREATE OR REPLACE` 保留现有 GRANT），在 `release_not_approved` 之后、其他守卫之前加：
     `IF (SELECT risk_state FROM orders WHERE id = p_order_id) = 'FROZEN' OR EXISTS (SELECT 1 FROM order_risk_freezes WHERE order_id = p_order_id AND status = 'ACTIVE') THEN RAISE EXCEPTION 'order_risk_frozen'; END IF;`
  2. `decideOrderRelease`（`APPROVED` 分支调用函数前）读取订单 `risk_state`/ACTIVE freeze，命中即 409 `order_risk_frozen`（与 dispatch 错误码一致，避免把冻结错误映射成泛化 `reservation_release_conflict`）；可同时保护 `decideReservationExtension`（可选）。
  3. 回归用例（建议加入 `p24P29` 或 `p29`）：冻结 + 资金已退 + lock 清除订单 → 释放 409 `order_risk_frozen`，reserved/reservation/ledger 不变；解冻（异常 RESOLVED、freeze RELEASED、risk NORMAL）后再释放成功。
  4. 说明：冻结应通过「异常解决/冻结释放」路径解除，而非通过释放绕过；`p29` 已覆盖 dispatch 侧 `order_risk_frozen`，release 侧为缺口。

### 3.3 🟠 High/Medium 发现 F2：`runExpiryScan` 未跳过 fulfillment-locked 预留
- **位置**：`apps/api/src/orders/reservationService.ts` L1228–1237 候选查询 `WHERE status = 'ACTIVE' AND expires_at <= clock_timestamp()`（缺 `AND fulfillment_locked_at IS NULL`）；L1246 后循环仅检查 `reservation.status==='ACTIVE' && order.status==='CONFIRMED'` 与 `expires_at<=now`，无 `fulfillment_locked_at` 跳过。规范：012 注释「The 4B-05 expiry scan MUST skip reservations with fulfillment_locked_at IS NOT NULL…」、§14/R06-Q10「整单核销后转履约锁定，不再按付款前预留期限处理」。
- **探针**（55433：已核销锁定订单 + `expires_at` 已过 + `fulfillment_locked_at` 非空）：
  - `runExpiryScan` → `{scanned:1, expired:1, reminded:1, skipped:0}`；`order_reservations.status ACTIVE→EXPIRED`（lock 仍在）；写入 `order_deadline_reminders(kind=EXPIRED)`、`order_status_history(RESERVATION_EXPIRED)`，并触发销售/管理员 `RESERVATION_EXPIRED` 通知。
- **影响**：无资金/库存丢失（`aoking_dispatch_inventory` 接受 `ACTIVE/EXPIRED` 且仍校验 `fulfillment_locked_at`；release 仍被 lock 拦截），但：已核销订单被错误标记「预留超期」并产生误导通知/历史；`order_reservations.status` 被破坏性改写，违反显式不变量，可能干扰按 status 的报表/待办/巡检。典型触发：确认后 72h 内未出库但已核销（如结算后等待单据/装箱），72h 到期后 60s 内的扫描周期。
- **最小修复建议**：
  1. 候选 SQL 加 `AND fulfillment_locked_at IS NULL`；
  2. 循环内加 `if (reservation.fulfillment_locked_at) { skipped += 1; continue; }`（防候选查询与行锁之间被结算加锁的竞态）；
  3. 回归：结算锁定 + `expires_at` 过去 → `runExpiryScan` 后 reservation 仍 `ACTIVE`、无 reminder/history/通知；未锁定过期订单仍正常 `expired`。

### 3.4 🟡 Medium 发现 F3：P13 无采购降级缺定时/管理触发
- **位置**：`recalculateCompanyTier` 仅 finance 事件驱动（见 §3.1-4）；`index.ts` 仅 `runExpiryScan` 定时（L41–45）；`workers/outboxWorker.ts` 无 tier sweep；`p13TierLifecycle` 通过直接调用 `recalculateCompanyTier(..., ADMIN_CORRECTION)` 验证规则。
- **影响**：客户长期无新财务事件时不会自动触发 18/12 月降级（保级可能超期；属 18/12 月 LEGACY-VERIFY 待 Owner 确认项，财务金额/台账/发票不受影响；但 AT34「无采购降级」在真实运行时不会自动发生）。
- **建议**（RC 后或 Owner 决策）：在有界 worker tick 或独立脚本增加 sweep：选出 `tier_id IS NOT NULL` 且 `COALESCE(MAX(positive purchase.effective_at), tier_achieved_at, tier_assigned_at) <= now() - make_interval(months => no_purchase_months)` 的公司，逐公司事务调用 `recalculateCompanyTier`（`NO_PURCHASE_DOWNGRADE`，记录审计/outbox）；或由 Owner 接受「事件驱动+人工触发」为 RC 口径。

### 3.5 观察（非缺陷）
- 等级投影 `downgrade.nextReviewAt` 用 PG `make_interval(months)` 计算，核心重算用 `30.4375` 天/月阈值；在到期边界数天内两者可能差 1–2 天（仅展示日期；实际降级仍发生在下一次财务事件重算时）。如需严格一致可将核心改为 SQL `make_interval` 比较（低优先）。
- P13 停用迁移不重置 `tier_achieved_at`（保留原达成时间）；对「迁移后仍无采购且原达成已超 18 月」的客户，下一次重算可能按无采购规则降级——与 R04-Q03 保守降级语义一致，记录备查。
- 线下采购 `effective_at` 取 `purchase_date`（业务日期），跨月/跨窗口按实际采购日归属；结算/退款/冲销按实际过账/实退时间；与 §8.5/R09-Q12 一致。
- `refund_pending` 守卫在正常状态不可达（见 §3.1-5），仅作纵深防御；若未来允许「已批退款+资金冲正」并存则可生效。

## 4. owner-only 假设清单（finance 测试与运行期差异）

`finance.test.ts`（13 例）以 owner 连接启动整个 app（`createPool(databaseUrl())`），因此**不能**证明 runtime 列级授权；本次新增 `p23RuntimeExport.test.ts` 已用真实 runtime 角色覆盖下表「runtime 验证」列。

| 能力/表/列 | owner 测试（finance.test） | runtime 实测（本次新套件） |
|---|---|---|
| `report_exports` INSERT + 完成/失败/过期 UPDATE（**不含 params**） | 仅 owner（曾掩盖 P23 500） | ✅ 用例 1/2/3（含列矩阵、过期 410、失败/完成路径直连） |
| `report_exports.params/params_digest/idempotency/requester/类型/范围` 不可改 | 不适用 | ✅ 列矩阵 + 直接 UPDATE 拒绝 |
| `finance_bank_accounts` INSERT/列 UPDATE（PATCH） | owner | ✅ 用例 1 |
| `receipts/receipt_allocations/order_settlements/settlement_*/fee_approvals` 写 + 列 UPDATE | owner | ✅ 用例 1 |
| `refund_requests/refund_executions` 写 + 列 UPDATE + **015 step-up 绑定触发器** | owner（be65b07 后 13/13 仍过） | ✅ 用例 1（CONSUMED 校验、审批/实退/拒绝） |
| `finance_reversals` 写 + 列 UPDATE + 015 触发器 + `receipt_allocations`/`fee_approvals` 解除 applied | owner | ✅ 用例 1（结算冲销+收款冲正） |
| `purchase_ledger/sales_performance_ledger/order_finance_events/customer_tier_history` INSERT、`customer_companies` UPDATE、`orders` UPDATE（表级） | owner | ✅ 用例 1（结算/退款/冲销/线下/等级） |
| `order_reservations` 列 UPDATE（`fulfillment_locked_at`/`_settlement_id`/`updated_at`） | owner | ✅ 用例 1（结算加锁、冲销清锁） |
| `order_risk_freezes/finance_anomalies/finance_reviews` 写 + 列 UPDATE | owner | ✅ 用例 1（抽查异常→冻结→解决） |
| `offline_purchase_requests` 写 + 列 UPDATE | owner | ✅ 用例 1/5 |
| `v1_action_idempotency` INSERT/SELECT/冲突重放 | owner | ✅ 用例 1（settle 重放） |
| `step_up_challenges`/`mfa_enrollments`/`auth_sessions`/`audit_logs` 登录+step-up+审计 | owner | ✅ 用例 1/4（真实登录+TOTP+step-up） |
| `domain_outbox` INSERT（含 `payload`/`dedupe_key`） | owner | ✅ 用例 1 |
| 财务读端点（13 个 GET）+ 凭证下载 | owner | ✅ 用例 1 |
| `aoking_release_inventory` 财务守卫（runtime EXECUTE + 财务行） | **未被 finance.test 覆盖** | ✅ 用例 4（4 个守卫 + 实退后放行） |
| `order_release_requests` 窄列 INSERT/UPDATE + proxy 路径 + `order_reservation_ledger`/`inventory_balances`（FOR UPDATE 读） | **未被 finance.test 覆盖** | ✅ 用例 4（proxy release 到 DB 守卫并回滚） |
| `customer_tiers/tier_migration_batches/customer_tier_history/pricing_policy_versions` 写（P13 停用迁移） | p13 owner | ✅ 用例 5 |
| `product_skus` UPDATE + `sku_price_history` INSERT（P15 基价） | p15 owner | ✅ 用例 5 |
| P13 晋升/退款/冲销/降级全链路（经真实结算/退款/冲销 API） | 部分：finance 测试覆盖晋升+退款保级+线下晋升；降级由 p13 直接调用 core | ⚠️ runtime 仅覆盖迁移+重算+投影；降级规则由 p13 owner 测试覆盖（无 runtime 差异风险：仅 SELECT/INSERT/UPDATE 已授权表） |
| P24 dispatch/packing/logistics/delivery、P28 after-sales/扫描、P29 异常链 | owner（`p24P29/p28/p29`） | ❌ 未在本次 runtime 验证（超 task-36 范围；静态核对 `provision` 列授权未见同类缺口；建议后续把 P24/P29 主链路纳入 runtime 冒烟） |
| 通知 worker（`domain_outbox`/`order_notifications`/`notifications` 更新列） | owner（`finance`/`notifications`/`p28`） | ❌ 未在 runtime 执行 worker（静态核对更新列均在授权列内；`domain_outbox` 列含 `status/attempts/next_attempt_at/last_attempt_at/locked_at/locked_by/lease_expires_at/last_error_*/delivered_at/completed_at/cancelled_at/replay_count/updated_at`；`order_notifications` 的 `status/cancelled_at/sent_at` 已授权） |

## 5. 未验证 / 残留风险

1. **F1/F2/F3**（见 §3）——需 Lead 决策与对应 owner 修复/接受；不在 task-36 写作用域，未改代码。
2. **P23 导出的异步性**：`finance/exports.ts` 仍在请求内同步生成（`report_exports` 记录 pending→completed/failed），不是后台队列；大报表受 `export_too_large`（>500 对账行）保护。RC 验收若要求「异步任务」，当前为同步完成语义（记录 job 行），无数据错误；P30 导出为同步单 INSERT。未变。
3. **P23 旧 `params.fileName` 行**：仅验证读取兼容；旧行完成时若曾因 runtime 500 停留 pending（`params` 含/不含 fileName），`download` 对非 completed 返回 409 `export_not_ready`，需重新创建；无自动修复旧行任务（可接受，导出 TTL 24h）。
4. **P24/P28/P29 runtime 与 worker runtime**：见 §4 表，未独立 runtime 执行；仅静态权限核对 + 现有 owner 测试通过。若 RC 要求「所有写路径 runtime 验证」，建议追加 1 个 runtime smoke（dispatch/anomaly/worker tick）。
5. **真实外部通道/银行/邮件**：本任务未涉及、未发送任何真实外部请求；导出文件写本地私有目录（`<mediaRoot>/private/finance/exports/`），未验证对象存储/多实例共享存储（部署门禁）。
6. **并发/压测**：新增 runtime 套件为功能/权限验证；`aoking_release_inventory` 与 `runExpiryScan` 的并发竞态未做压测（F2 修复建议含循环内 lock 二次判断）。`p29` 并发串行 2/2 通过（owner）。
7. **P13 降级边界日期**：见 §3.5（展示日期与核心阈值的 1–2 天边界差）；无功能错误。

## 6. 交付物与变更清单

| 文件 | 说明 |
|---|---|
| `apps/api/tests/integration/p23RuntimeExport.test.ts`（新增，未 commit） | 5 tests：runtime 导出全生命周期 + 列权限矩阵 + P18–P23 runtime 写/读 + release 守卫/proxy 边界/step-up 隔离 + P13 迁移/P15 基价 runtime |
| `docs/v1/FINANCE_RC_VERIFICATION.md`（新增，本文件，未 commit） | 本验证报告 |
| 业务源码/迁移/provision/app.ts | **未修改**（F1–F3 以最小方案报 Lead；如需我修 F1/F2 请明确授权写作用域） |

## 7. 财务 Go/No-Go 意见

- **P23 运行期导出修复**：**Go**。根因确认为 runtime 无 `report_exports.params` UPDATE；修复后完成不再触碰 `params`，确定性 fileName 在创建/详情/列表/下载一致、旧 `params.fileName` 兼容，CSV/XLSX/过期/幂等/范围/越权在真实 runtime 角色下全部通过；列级权限矩阵保持最小权限且无新增授权需求。
- **P18–P23 财务域**：**Conditional Go**。资金/台账/等级/订单维度/预留锁/审计/outbox 在 runtime 下真实可写可读；退款/冲销 step-up 与 015 绑定触发器实测生效；未发现 P18–P23 阻断缺陷。
- **RC 前建议（非 P23 阻断）**：修复 **F1**（release 缺 freeze/risk 守卫，High）与 **F2**（expiry scan 未跳过锁定预留，High/Medium）；两者各约 1 个迁移/函数或 10–20 行应用层改动 + 2 条回归。**F3**（P13 无采购降级无定时触发）建议 RC 后补 sweep 或由 Owner 明确 RC 口径。
- 若 Owner/Lead 决定 RC 接受 F1–F3 为已知残留，财务域可在文档中登记为「已知限制/后续项」，除此之外无财务 Go 阻断项。

---

## Lead 修复回执（2026-12-16，`f7c8b5f`）

- **F1（High，冻结单可释放）→ 已修**：新增 `016_release_risk_guard.sql`：`aoking_guard_release_risk_frozen()` 触发器在 `order_reservation_ledger`（action='release'）与 `order_reservations`（→RELEASED）上检查 `orders.risk_state='FROZEN'` 或 ACTIVE `order_risk_freezes`，抛出 `order_risk_frozen`；`decideOrderRelease` 应用层同步返回 409 `order_risk_frozen`。runtime/API 复验由 QA/Architect 在 `f7c8b5f` 上完成（以 `ARCHITECT_RC_REVIEW.md`/`RC_TEST_REPORT.md` 为准）。
- **F2（High/Medium，过期扫描未跳过履约锁）→ 已修**：`runExpiryScan` 候选查询 `AND fulfillment_locked_at IS NULL`，循环内二次跳过 `fulfillment_locked_at !== null`；不再把已核销锁定订单错误置 EXPIRED/发提醒。
- **F3（Medium，P13 无采购降级无定时触发）→ 保留为已知限制**：仍为财务事件驱动；Owner 可接受 RC 限制或 RC 后补有界 sweep（已登记 `PRODUCT_GAP_REGISTER.md`/`GO_NO_GO.md`）。
- 其余发现（P23 runtime 导出、P11 proxy 不绕过财务、P13/P15 runtime 迁移/基价、release 财务守卫）与结论不变；G-07 授权修复见 `f7c8b5f` 与 QA/Architect 复验记录。
