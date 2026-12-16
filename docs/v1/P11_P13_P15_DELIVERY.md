# P15 + P13 + P11 后端交付说明（2026-12-16）

范围：task-24（P15 定价引擎全链路、P13 客户等级进度/降级测试、P11 管理员代操作）。
基线与提交：P15/P13 核心已随 Lead 提交 `3ec8c35`；P11 代操作（`proxyService.ts`、`access.ts`/`routes.ts`/`planService.ts`/`confirmationService.ts`/`reservationService.ts` 的 additive 改动、`p11AdminProxy.test.ts`、`p13TierLifecycle.test.ts`、本文档与 `PRICING_ENGINE.md` §9.5）在工作树，待 Lead 提交。

## 1. P15 统一价格引擎全链路

### 1.1 参考价与 `pricing_mode`
- 客户目录（`GET /api/catalog/products`、`/:id`）：SKU 保留 `basePriceCents`，新增 `pricing`：`pricingMode`（`base_reference|v1_engine`）、`pricingVersion`、`engineVersion`、`baseUnitPriceCents`、`effectiveUnitPriceCents`、`priceSource`（`base_price|tier_discount|promotion|tier_promotion`）、`tierDiscountBps`、`tierUnitPriceCents`、`promotion{id,name,discountType,unitPriceCents,tierStackable}|null`、`discountCents`、`blockedPolicy`。**客户 SKU 不再返回 `floorPriceCents`**，`pricing` 不含 `evaluatedAt`、底价、例外或阻断原因（避免跨请求深比较抖动并防止内部信息泄露）。
- 购物车（`GET /api/cart`）：顶层 `pricingMode`、`pricingVersion`、`isReferenceQuote:true`、`priceNote`（base 保持原句含 Phase 4B-05；v1 新英文句，前端可用 i18n）；可见 item 扁平字段 `baseUnitPriceCents`、`effectiveUnitPriceCents`（=`unitPriceCents`）、`priceSource`、`tierDiscountBps`、`tierUnitPriceCents`、`promotion`、`blockedPolicy`；`lineTotalCents`、`referenceTotalCents` 按有效价计算；`detailsRestricted:true` 行保持原精确字段，不泄露价格。
- 提交（`POST /api/orders`）：按提交时刻引擎计算每行参考价；`orders.pricing_mode` 仅当存在 tier>0 / 适用促销 / 底价（或例外）时为 `v1_engine`，否则 `base_reference`（旧 4B 默认兼容：`pricingMode:'base_reference'`、`pricingVersion:'4b04-base-price-v1'`、旧 `priceNote`、`isReferenceQuote:true`）。自动等级/促销价被底价阻断且无例外时**回退基础价**（`priceSource:'base_price'`、`blockedPolicy:true`），不阻塞下单、不泄露底价。提交上下文（tier/促销/例外/policy 绑定/每条参考价来源）写入 `SUBMITTED` 状态历史 `details.pricing`；后续配置变化/促销过期不重写参考价（R04-Q09）。
- `order_items`：`base_unit_price_cents`=基础价、`reference_unit_price_cents`=引擎有效参考价、`line_reference_cents=qty×ref`、`price_source`、`pricing_version`；行 DTO 增加 `tierDiscountBps`/`tierUnitPriceCents`/`promotionId`/`promotionUnitPriceCents`/`blockedPolicy`。
- `PATCH /api/orders/:id/lines` 仅改数量，参考单价不变。

### 1.2 方案快照与审批
- `POST /api/sales/orders/:id/plans`：先构建定价视图（提交参考上下文 + 当前底价/例外评估），再写：
  - `order_plans`：`pricing_mode`、`pricing_snapshot_id`、`below_floor`；
  - `order_pricing_snapshots`（每 plan version 一份不可变：`pricing_mode`、`engine_version='pricing-engine-v1'`、`rounding_mode='HALF_UP'`、`tier_id`/`tier_discount_bp`、`promotion_ids`、`exception_ids`、`below_floor`、`input_snapshot`（参考上下文/策略/底价/例外/逐行决策）、`computed_total_cents`、`price_fingerprint`）；**`plan_id` 列保持 NULL**（运行时角色对快照无 UPDATE 权限；先插 snapshot 再插 plan 引用，`(order_id, plan_version)` 唯一；DTO `pricingSnapshot.planId` 用当前 plan id 回填）；
  - `order_pricing_snapshot_lines`（`base/tier/promotion/effective/floor/below_floor/floor_exception_id/price_source/manual_override/line_total/breakdown`）；
  - `order_plan_lines` 扩展列（`base_unit_price_cents`、`price_source`、`promotion_id`、`floor_price_cents`、`below_floor`、`floor_exception_id`、`pricing_breakdown`）；
  - 审批：`requires_price_approval` 沿用 4B 语义（任一人工改价/继承拒绝/新 epoch），并叠加“人工低于底价且无有效例外”。普通改价 `approval_kind='PRICE_CHANGE'`；存在需 `BELOW_FLOOR` 的人工低于底价行时 `approval_kind='BELOW_FLOOR'`，`below_floor_sku_ids`=当前全部低于底价 SKU，`pricing_snapshot_id`、`floor_snapshot` 落库；同 fingerprint/epoch 旧 PENDING `PRICE_CHANGE` 置 `SUPERSEDED`（保留历史）；通知发给持 `pricing.exception.approve` 的管理员（`PRICE_APPROVAL_REQUIRED`，标题 Below-floor）。
  - 自动/参考价低于当前底价且无有效例外 → 409 `floor_price_blocked`（顶层 `skuIds`/`skuCodes`/`floorPriceCents`/`effectiveUnitPriceCents`/`lines`），不写快照/计划/审批；有有效例外则允许，快照记录 `floor_exception_id` 与 `below_floor=true`。
- 方案 DTO：`pricingMode`、`pricingSnapshotId`、`belowFloor`；行增加 `baseUnitPriceCents`、`priceSource`、`manualOverride`、`tierDiscountBps`、`tierUnitPriceCents`、`promotionId`、`promotionUnitPriceCents`、`belowFloor`；内部行额外 `floorPriceCents`、`floorExceptionId`、`breakdown`；客户行不含后三者（实测 `p15PricingChain` 断言）。`InternalPlanDto.priceApproval` 增加 `kind`、`belowFloorSkuIds`；`InternalOrderDto` 增加 `pricingSnapshot`、`belowFloor`、`lastPrivilegedOperation`。
- 审批决定（`POST /api/admin/order-approvals/price/:id/decision`，body `{decision,note?,expectedPlanVersion,idempotencyKey,stepUpToken?}`，token 优先 `X-Step-Up-Token`）：
  - `PRICE_CHANGE`：`orders.approve_price`（manager/admin），**无需 step-up**（4B 语义）；允许自批。
  - `BELOW_FLOOR`：仅 `pricing.exception.approve`（admin）；**必须 step-up**：`FLOOR_EXCEPTION_APPROVE`（别名 `FLOOR_EXCEPTION_CHANGE` 也可），target `order:<orderId>`，params 精确 `{operation:'BELOW_FLOOR_DECISION', approvalId, decision, note: note??'', expectedPlanVersion}`；无/错绑/重放 → 403 `step_up_required`；manager → 403 `forbidden`。批准/拒绝均需 step-up；写 `order_status_history(PRICE_APPROVED/REJECTED)`（details 含 `approvalKind`/`belowFloorSkuIds`/`stepUpChallengeId`）与 `audit_logs`（`privileged=true` 对 BELOW_FLOOR、`step_up_challenge_id`、`reason`=note、`actor_role`）。
  - 失效：价格变化产生新 epoch 时旧 PENDING 全部 `SUPERSEDED`；`BELOW_FLOOR` 被拒绝后 plan=`REJECTED`、客户接受返回 `plan_not_acceptable`/`price_approval_rejected`；被 `SUPERSEDED` 的请求再决定返回 409 `approval_already_decided`（`order_price_approvals` 无 expires_at 列，“过期”由新 epoch/新价格取代、拒绝、方案版本与例外窗口失效表达；旧审批记录只读保留）；`approval_stale`/`approval_already_decided`/`plan_version_conflict` 沿用；拒绝后 plan=`REJECTED`；`GET /api/admin/order-approvals?type=price` 增加 `kind`、`belowFloorSkuIds`、summary 前缀 `Below-floor`；`GET /price/:id` 的 `approval.request` 增加 `kind`、`belowFloorSkuIds`、`floorSnapshot`、`pricingSnapshotId`、`stepUpRequiredForDecision`，逐行在 `approval.request.requestedPlan.lines[]`。
- 接受（`POST /api/orders/:id/plan-decision`）：先沿用 PENDING/REJECTED 审批检查（→ `price_approval_pending`/`price_approval_rejected`），再按**当前**底价/ACTIVE 例外重验；低于底价行须 `coveredByException` 或存在 APPROVED `BELOW_FLOOR` 且 `below_floor_sku_ids` 覆盖当前**全部**低于底价 SKU；否则 409 `floor_price_reapproval_required`（顶层 `approvalKind`、`belowFloorSkuIds`、`uncoveredSkuIds`、`skuCodes`、`pendingBelowFloorApprovalIds`、`lines`）；拒绝方案始终允许。
- 确认（`POST /api/sales/orders/:id/confirm`）：顺序 = 订单/方案/接受/授权校验 → 快照完整性（`pricing_snapshot_mismatch`）→ **底价/例外重验 + BELOW_FLOOR 覆盖**（否则 409 `floor_price_reapproval_required`）→ 旧 4B 审批检查（`price_approval_required`）→ 目录/冻结/品牌/库存/预留；全部同事务。写 `order_final_lines` 的 `base_unit_price_cents`/`price_source`/`pricing_breakdown`（`breakdown.floor` 记录确认时底价/例外/覆盖，`breakdown.confirmation` 记录确认时视图）、`order_confirmations.pricing_snapshot_id/below_floor`；历史/审计 details 记录 `pricingMode`、`pricingSnapshotId`、`belowFloor`、`belowFloorSkuIds`、`floorExceptionIds`、`approvalKind`。失败无副作用（无预留/无 final lines/状态不变，已测）。

### 1.3 兼容性
- 旧 4B-05 测试保持通过（`cartOrders` 20、`orderConfirmation` 32、`catalogV1` 5、`catalogInventory` 28、`pricingV1` 3、`p11Orders` 2、`finance` 13）；`catalogInventory` 仅两处适配预览新增 `tier`/`pricing` 字段（一个改 `toMatchObject` + tier 断言，一个无策略时 product DTO 深比较在移除 `evaluatedAt` 后继续 `toEqual`）。无策略时 `base_reference` 默认兼容；`orderConfirmation` 运行时角色用例通过（未改 `provision`）。

## 2. P13 客户等级进度与生命周期
- 新增 `GET /api/customer/tier`（Lead 已挂 `/api/customer`）、别名 `GET /api/catalog/tier`、管理员预览 `GET /api/admin/catalog/preview/companies/:companyId/tier`，并在 `GET /api/admin/catalog/preview/companies/:companyId` 响应顶层加 `tier`。
- 响应：`{ tier:{id,code,name,nameEn,discountBps,minPurchaseCents,sortOrder,active}|null, discountBps, rollingPurchaseCents, windowMonths, windowStart, windowEnd, nextTier:{id,code,name,nameEn,minPurchaseCents,gapCents,discountBps}|null, isHighestTier, downgrade:{noPurchaseMonths,intervalMonths,monthsSinceLastPurchase,lastPurchaseAt,referenceAt,noPurchaseDueAt,lastDowngradeAt,nextReviewAt}|null, noHistory, evaluatedAt }`（金额 USD 分整数；折扣 bp；`noHistory`=无当前等级且滚动采购=0 且无台账；`downgrade` 仅当持有等级且存在更低 active 等级）。
- 自动晋升/保级/无采购降级/退款/冲销/线下采购联动继续由 `finance/core.recalculateCompanyTier` 在结算/退款/冲销/线下采购事务执行（未修改 `finance/core`）；进度投影与其同窗口/阈值规则（12 月滚动、18 月无采购、12 月再降间隔，LEGACY-VERIFY 可经 `threshold_settings` 配置）。
- 专门测试 `p13TierLifecycle.test.ts`（3 项）：无历史客户/别名/预览；线下采购晋升 → 订单采购晋升 → 退款/冲销后**保级**（滚动 0 仍保留 gold）→ 19 个月无采购降一级 → 立即重算被 12 月间隔阻止 → 13 个月后再降一级至 starter；最高级（platinum）`isHighestTier`；阈值改为 6/3 后 7 个月无采购按配置降级且 3 月间隔生效。

## 3. P11 管理员代操作
- 权限：`orders.operate_on_behalf`（admin-only）；manager/sales 即使有 `sales.write` 也 403 `forbidden`。
- 端点（`/api/admin/orders`）：`POST /:id/plans`、`POST /:id/confirm`、`POST /:id/extension-requests`、`POST /:id/release-requests`；body 与 sales 同端点一致 + **`reason` 必填（1..500，缺失/超长 400 `reason_required`）**+ `idempotencyKey`。
- step-up：`action:'ORDER_OPERATE_ON_BEHALF'`（registry canonical；`ORDER_ADMIN_OPERATE` 不存在），target `order:<orderId>`，params = 请求 body 去掉 `stepUpToken` 的完整对象（含 reason；extension/release 的 `reason` 同时作为业务原因）；token 头 `X-Step-Up-Token`（或 body `stepUpToken`）。无/错绑/过期/重放 → 403 `step_up_required`；`reason_required` 在消费 step-up 之前校验。
- 事务顺序：公司→(确认时产品/SKU)→订单锁 → 当前会话+权限复核（`assertCurrentSession(...,'orders.operate_on_behalf')`）→ 幂等重放（重放不消费新 token）→ 消费 step-up → 与业务员路径完全相同的业务校验/写入（价格/底价/例外/BELOW_FLOOR/客户接受/库存/状态/租户）。
- 审计/历史：真实 actor=admin；`on_behalf_of_user_id`=锁定时订单当前归属业务员（未分配 null）；`audit_logs`：`privileged=true, on_behalf_of_user_id, reason, step_up_challenge_id, session_id, actor_role='admin'`；`details` 经隐私脱敏（`onBehalfOfLabel` 邮箱被替换为 `[REDACTED_EMAIL]`，ID 保留）；`order_status_history.details` 含 `{proxy:true, privileged:true, operatorUserId, operatorLabel, onBehalfOfUserId, onBehalfOfLabel, reason, stepUpChallengeId}`；`InternalOrderDto.lastPrivilegedOperation` 取最近一条带 proxy 标记的历史事件（供 Drawer 展示）；`GET /api/admin/orders/:id`、`/api/sales/orders/:id` 可用，客户 DTO 不含该字段/标签。
- 响应：plans → `{order, plan, proxy}`；confirm → `{order, proxy}`；extension/release → `{order, request, proxy}`；`proxy = {operatorUserId, operatorLabel, onBehalfOfUserId, onBehalfOfLabel, reason, privileged:true}`（onBehalfOf 取操作后订单当前归属）。extension/release 请求 DTO 沿用既有字段（`requestedByLabel`=admin；不含 `requestedByUserId`）。
- **禁止代买方接受**：`POST /api/admin/orders/:id/plan-decision` 与别名 `/accept`（`requirePermission('orders.operate_on_behalf')`）→ 403 `customer_only_action`，写 `PROXY_CUSTOMER_ACCEPTANCE_DENIED` 审计；客户仍只能走 `POST /api/orders/:id/plan-decision`。
- 不绕过：测试覆盖未接受方案 proxy confirm 被拒（`plan_not_accepted`/`acceptance_invalid`，无预留）；BELOW_FLOOR 仍需 admin+step-up（manager 403、无 token 403），批准后客户接受再 proxy confirm；库存不足 proxy confirm → 409 `insufficient_stock` 无预留；已确认订单再 proxy save plan → 409 `order_status_conflict`；未确认订单 proxy release → 409 `order_status_conflict`；重放同幂等键不新增 plan version/不重复消费；重新分配归属后 extension/release 的 `on_behalf_of_user_id` 跟随**当前**归属业务员（测试 sales1→sales2）；manager（`orders.approve_extension/release`）可批准 proxy 提交的 extension/release 请求并执行释放（库存已释放）。
- 测试 `p11AdminProxy.test.ts`（3 项）。

## 4. 测试证据（DB 55434，2026-12-16）
- 新测试：`p15PricingChain.test.ts` 7/7（含 BELOW_FLOOR 拒绝/被新价格 SUPERSEDED/过期请求不能再批/替代 PRICE_CHANGE 审批闭环）、`p13TierLifecycle.test.ts` 3/3、`p11AdminProxy.test.ts` 3/3。
- 合并回归（06:40 PT 完成）：`p11AdminProxy` 3 + `p11Orders` 2 + `p15PricingChain` 7 + `p13TierLifecycle` 3 + `orderConfirmation` 32 + `cartOrders` 20 + `catalogInventory` 28 + `pricingV1` 3 + `catalogV1` 5 + `finance` 13 + `inventoryImportP1` 4 = **11 files / 120 passed**。
- `npm run api:lint` 通过；`npm run api:test` 19 files / 432 passed。

## 5. 已知边界/未完成
- P17 商业/权限/库存并发专项矩阵未新增。
- P07 冻结/盘亏 outbox 通知未写（等 backend-intel helper）。
- `order_pricing_snapshots.plan_id` 保持 NULL（运行时角色无 UPDATE；DTO 用当前 plan id 回填）；如需该列落值需 `provision-runtime-role.ts` 增加 UPDATE(plan_id) 授权并由 Lead/backend-ops 决定。
- 财务/履约/售后端点的 admin 代操作由各自模块另行接入 `orders.operate_on_behalf` / 同审计模式（本次仅 orders 四端点 + 禁止代接受）。
- P13 手动重算无独立 API（由结算/退款/冲销/线下采购事务触发）；进度投影只读 `purchase_ledger` 等表，不改 `finance/core`。
- 未做真实浏览器 E2E（QA 覆盖）。
