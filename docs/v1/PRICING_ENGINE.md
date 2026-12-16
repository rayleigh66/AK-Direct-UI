# V1 统一定价引擎（P12–P15）

2026-12-15 · backend-core（task-6 预热交付；P12–P15 接线前的纯函数契约）
实现：`apps/api/src/pricing/engine.ts` · 测试：`apps/api/tests/unit/pricingEngine.test.ts`（81 项，`npx vitest run apps/api/tests/unit/pricingEngine.test.ts`，亦纳入 `npm run api:test`）
规则依据：`01_Frozen_Business_Rules.md` R04-Q06–Q09、R09-Q04/Q05；`02_Master_Development_Spec.md` §4；011 `customer_tiers` / `promotions` / `product_skus.floor_price_cents` / `floor_price_exceptions` / `order_pricing_snapshots`；架构师 2026-12-15 对齐消息。

本文件记录已落地的**纯函数决策**（无 DB/网络/时钟/随机读取）。所有函数由调用方显式传入有效时点 `effectiveAt`（生产路径使用 DB 时钟的 UTC instant），确保预览、提交、快照与确认复核可复现。P12–P15 的 DB 接线（路由、事务、权限、审计、通知、快照写入）在后续主任务完成；本文第 7 节列出接线契约与未决项。

## 1. 金额、百分比与舍入

- 金额一律为整数 USD cents（`Cents`）；百分比一律为整数 basis points（`BasisPoints`，1 bps = 0.01%，10,000 bps = 100%）。任何金额计算不使用浮点。
- 上界 `MAX_UNIT_PRICE_CENTS = 100_000_000`，与 004/005/007/011 的 `unit_price_cents` CHECK 及 `orders/validation.ts` 的 `MAX_PRICE_CENTS` 一致（单测锁定同步）。正价格下界为 1 分。
- **舍入 = HALF_UP（四舍五入，恰好 0.5 分进位）**，只对最终单价做一次精确有理数舍入：
  - 用 `BigInt` 计算分子/分母，避免 `base × 两因子`（可达 1e16）越过 `Number.MAX_SAFE_INTEGER`；`roundHalfUpRatio(num, den) = (2·num + den) / (2·den)`。
  - 中间步骤（等级折算价、促销换算单价）不先行舍入后再相乘；**只在最终单价处舍入一次**，避免双重舍入。
  - 例：base 101，等级 10% + 促销 50% 叠加：精确 `101 × 0.90 × 0.50 = 45.45 → 45`（若双重舍入会得 46）；`tierUnitPriceCents = 91`、`promotionUnitPriceCents = 51` 仅作明细/快照展示。
  - 例：base 101，等级 5%：`95.95 → 96`；base 105，等级 10%：`94.5 → 95`；base 101，促销 50%：`50.5 → 51`（先折算为单价再四舍五入）。
  - 结果必须 ≥ 1 分；任何策略（等级/促销/叠加）折算为 0 分即抛 `price_not_positive`（不会被静默接受，也不能靠例外放行 0 元）。
- `discountBps` 输出由整数分反推并 HALF_UP 到整 bps（`discountCents × 10000 / base`），仅用于展示/对账；权威值是 `discountCents` 与 `unitPriceCents`。
- 已实现舍入模式仅 `HALF_UP`；`policy.roundingMode` 只接受 `'HALF_UP'`，其他值抛 `invalid_pricing_policy`（011 快照 CHECK 同样只允许 `HALF_UP`）。
- 引擎常量：`PRICING_ENGINE_VERSION = 'pricing-engine-v1'`（≤32 字符，写入 `order_pricing_snapshots.engine_version`）、`PRICING_ROUNDING_MODE = 'HALF_UP'`。

## 2. 价格来源与计算顺序

`base 批发价 → 等级折扣 → 限时促销（默认不叠加；显式获准才叠加）→ SKU 底价闸门 → 人工成交价（同一底价闸门）`

设 `base` 为整数分，`tierBps` 为等级折扣，`promoBps` 为促销比例折扣：

| 场景 | 最终单价（精确式，最后一次 HALF_UP） | `priceSource` |
|---|---|---|
| 无等级、无促销 | `base` | `base` |
| 仅等级（`tierBps > 0`） | `base × (10000 − tierBps) / 10000` | `tier` |
| 固定价促销，不叠加 | `fixed` | `promotion` |
| 比例促销，不叠加 | `base × (10000 − promoBps) / 10000` | `promotion` |
| 固定价促销 + 等级，`stackWithTier=true` | `fixed × (10000 − tierBps) / 10000` | `promotion_stacked` |
| 比例促销 + 等级，`stackWithTier=true` | `base × (10000 − tierBps) × (10000 − promoBps) / 10000²` | `promotion_stacked` |

- **叠加默认关闭**：`stackWithTier=false` 时促销取代等级价（等级不生效；结果仍回显 `tier` / `tierUnitPriceCents` 供展示，`tierApplied=false`）。只有 011 `promotions.tier_stackable = true`（显式获准的叠加促销）才叠加；`tierBps = 0` 时 `stacked=false`。
- **叠加语义（与架构师 §7 初稿的差异，以本引擎导出函数为准）**：叠加是「两个折扣都生效、顺序作用」而不是「取两者较低价」——
  - 固定价促销叠加：`round(fixed × (10000 − tierBps) / 10000)`（等级折扣作用在固定促销价上），**不是** `min(tierPrice, fixed)`。例如 base 10000、等级 10%（tier 价 9000）、固定促销 8000：叠加价 = 7200，而 `min(9000, 8000) = 8000`。这与 3C 摘要「叠加可超过 50%」、既有 Mock 规则 `promo_price × (1 − tier_rate)` 及主规范「基础→等级→促销（获准时叠加）」一致；`min` 语义下固定价叠加永远无法超过单级折扣，不符合「叠加可超过 50%」。
  - 比例促销叠加：精确式 `base × (10000 − tierBps) × (10000 − promoBps) / 10000²` 仅在最终单价处 HALF_UP 一次；不是「先 `tier_price` 舍入、再在 `tier_price` 上折一次」（双重舍入会得到不同分币结果，见 §1 的 101/10%/50% → 45 vs 46 反例）。`tierUnitPriceCents` 与 `promotionUnitPriceCents` 仅为明细/快照展示字段。
  - 若 Owner/架构最终决定改用「逐级舍入」或「固定价取 min(tierPrice, fixed)」，只需调整 `computeAutoUnitPrice` 与对应单测，引擎输入/输出与 011 映射不变。
- **50% 上限是策略参数，而非硬编码业务常量**（011 注释与架构师对齐）：`PricingPolicy.tierMaxDiscountBps`、`promotionMaxDiscountBps` 默认均为 5000（014 `threshold_settings` `PRICING/tier_max_discount_bp`、`PRICING/promotion_max_discount_bp` 种子值），由调用方从配置读取后传入；超限分别抛 `tier_discount_exceeds_policy` / `promotion_discount_exceeds_policy`。固定价促销不适用 bps 上限，改由「≤ 基础价 + 底价闸门」约束。
- **叠加后总折扣可超过 50%**（LEGACY 摘要「等级折扣上限 50%、叠加可超过 50%」）：等级 50% + 叠加促销 50% → 最终 25%，`discountBps=7500`，默认策略允许；仍受底价/正价约束。非叠加时等级 50% + 促销 50% → 只按促销 50% 成交。
- 等级/促销的失效值 fail closed：等级 `tierBps > 10000` 或非法 → `invalid_tier`；促销比例 `1..10000` 外 → `promotion_price_invalid`；`10000` 在策略上限允许时仍会因折算 0 分抛 `price_not_positive`；固定价 ≤0/非整/超上限 → `promotion_price_invalid`。
- 固定价促销必须 **正数且不高于基础价**（`promotion_above_base_price`）；等于基础价允许（等于无折扣）。不设「SKU 常驻特殊价」：固定价促销必须带有限起止时间（见 §3）。
- 人工成交价不叠加等级/促销：`assessUnitPrice(priceSource: 'manual')` 直接以人工单价过底价闸门；人工低价由 P15 审批流程授权（见 §5/§7）。

## 3. 促销选择、范围、时间与重叠

- `status`：引擎域内 `'active' | 'inactive'`；011 `promotions.status` 映射：`ACTIVE → active`，`DRAFT`/`DISABLED` → `inactive`（`ACTIVE` 仍需在时间窗内才生效，过期自然不生效）。
- `kind`：`'fixed_unit_price' | 'discount_bps'`；011 映射：`FIXED_UNIT_PRICE → fixed_unit_price`，`PERCENTAGE → discount_bps`；`tier_stackable → stackWithTier`。
- **SKU 范围显式**：`skuIds` 非空、逐项非空，拒绝 `*` / `all` / `any` 通配（`promotion_scope_invalid`）；011 由 `promotion_skus` 多行映射为 `skuIds[]`。仅命中当前 `skuId` 的促销才参与；其他 SKU 的促销忽略。
- **时间窗半开 `[startsAt, endsAt)`**（UTC instant）：`startsAt` 当刻生效，`endsAt` 当刻已过期；`startsAt < endsAt` 强制。过期/未开始/停用/草稿的促销不生效（回落到等级/基础价），不报错；只有生效中的促销才做策略上限与基础价校验（避免旧停用促销在策略上限下调后阻断当前报价）。
- 时间入参只接受带显式 `Z` 或 `±HH:MM` 的 ISO-8601 instant，或 `Date`；无时区的本地时间、`2026-02-30` 之类不存在的日期、非法 `Date` 一律 `invalid_effective_at / promotion_window_invalid`，不依赖服务器时区。亚毫秒位截断到毫秒（PostgreSQL `timestamptz` 精度）。`+08:00` 等偏移按 instant 比较。
- **重叠拒绝**：同一 SKU 在同一 instant 命中 >1 个 active 促销 → `promotion_overlap`（422，`details.promotionIds`）。相邻 `[t0,t1)` 与 `[t1,t2)` 不算重叠。
- `findPromotionOverlaps(promotions, { policy })` 供 P14 配置事务在锁住受影响 SKU 后调用：仅 active 促销参与；输出按 `skuId, firstPromotionId, secondPromotionId` 排序；active 促销同时校验策略上限；结构非法或超限直接抛 `PricingError`，不会静默放行。inactive 历史促销不因策略上限下调而报错。
- 促销过期不改写已提交参考价/已绑定审批（R04-Q09）：由 §5 `assessUnitPrice` 用快照策略上下文复核，不重新按当前自动价改价。

## 4. 底价与最高管理员例外

- **底价** `floorPriceCents`：`null`/`undefined` = 该 SKU 未配置底价（不设闸门）；配置值必须为 1..100,000,000 的整数分。`floor > base` 为无效配置：`computeQuote` 抛 `floor_exceeds_base_price`；`validateFloorPriceConfig({ floorPriceCents, baseUnitPriceCents })` 在改基础价/底价时预检。**底价不得高于基础价**（否则列表价本身永远无法成交）。
- **闸门**：自动价/人工价 `final < floor` 时：
  - 若存在有效例外覆盖 → `status: 'ok'`，`unitPriceCents=final`，`belowFloor/floorRequiredException=true`，`matchedExceptionId`/`matchedFloorException` 记录（供快照 `floor_exception_id`/`below_floor`）；`exceptionEvaluations` 列出全部候选及原因。
  - 否则 → `status: 'blocked'`，`unitPriceCents=null`，`computedUnitPriceCents` 保留被阻断候选；`blockers=[{ code:'below_floor_price', floorPriceCents, candidateUnitPriceCents }]`。`final >= floor` 时不需要例外（即使过期/无效例外被传入也不影响，`exceptionEvaluations=[]`）。
  - 自动等级/促销触底即 blocked（不静默改价/不裁剪到 floor）；配置预检与确认复核同样调用引擎。
- **例外 `FloorException` 必须是限定范围、限定期限、最高管理员批准**（R09-Q05；不得全局/无限期模糊批准）：
  - `skuIds`：非空、显式、禁通配（`exception_scope_required` / `exception_scope_invalid`）；011 `floor_price_exceptions` 每行单 SKU → 适配为 `[sku_id]`。
  - `companyId`：可选；`null/undefined` = 任意企业；设置后只匹配同一 `companyId`（不匹配/报价未带公司时 fail closed：`company_not_in_scope`）。
  - `tierId` / `promotionId`：可选策略绑定；仅当例外绑定的策略**实际作用于该价格**时匹配（非叠加促销不应用等级，故 tier 绑定不匹配；人工价不带策略，策略绑定例外不匹配）。未绑定则任意策略/人工价可用。
  - 价格约束恰好一种：`allowedUnitPriceCents`（精确价，`===`）**或** `minUnitPriceCents`（最低价，`>=`）；两者都缺/都填/非正非整均拒绝（`exception_price_bound_required` / `_ambiguous` / `_invalid`）。011 `allowed_min_unit_price_cents` 映射为 `minUnitPriceCents`；`allowedUnitPriceCents` 留给精确价场景（如 P15 审批记录合成的单次授权或未来精确价例外）。
  - 期限：`startsAt < endsAt` 有限窗口；`approvedAt < endsAt`；**有效区间 = `[max(startsAt, approvedAt), endsAt)`**——不得追溯覆盖批准之前的成交（`not_yet_effective`）；`endsAt` 当刻已过期（`expired`）。011 适配：`valid_from → startsAt`、`valid_until → endsAt`、`created_at → approvedAt`（如 `created_at > valid_from` 引擎按 `max` 自然收紧）。
  - 审批人：`approvedByRole` 必须为 `'admin'`（`exception_approver_not_admin`），`approvedByUserId` 非空，`approvedAt` 合法；`status` 非 active（`revoked` / `inactive` / `expired`）或 `revokedAt` 非空 → 不匹配（`revoked` 等）。011 未存角色快照：适配层只在核实批准人当时持有 `pricing.exception.approve`（仅 admin）后传 `approvedByRole: 'admin'`，并在审计中留证。
  - 配置预检：`validateFloorExceptionConfig(exception, { floorPriceCents })` 额外要求价格约束**严格低于当前 floor**（`exception_not_below_floor`；`allowed_min >= floor` 的例外不放行任何价格，创建时拒绝）。floor 之后下调到 `<= allowed_min` 时例外自然失效/不再需要。
- **多候选确定性选择**（全部有效候选都会写入 `exceptionEvaluations`，按 `exceptionId` 排序，输入顺序无关）：① 精确价（allowed）优先于最低价（min）；② `endsAt` 最早（窗口最紧）；③ `approvedAt` 最晚（最近批准）；④ `id` 字典序最小。无效/畸形候选 fail closed（`invalid_config`，不匹配），但不影响同批有效候选。
- 所有结构性例外问题均可用 `validateFloorExceptionConfig` 预检；引擎运行时不因某条畸形例外抛错（记 `invalid_config` 并阻断），避免坏数据造成 DoS。

## 5. 人工成交价、确认复核与 R04-Q09 / R09-Q05

`assessUnitPrice(input)` 评估**已约定单价**（人工改价、或确认时的成交价）对当前底价的合规性：

- 输入：`skuId, companyId?, unitPriceCents, floorPriceCents?, effectiveAt, priceSource, tierId?, promotionId?, exceptions?`。
- `priceSource` 必须与策略引用自洽（`invalid_policy_context`）：`manual`/`base` 不得带 tierId/promotionId；`tier` 必须带 tierId、不得带 promotionId；`promotion` 必须带 promotionId、不得带 tierId（非叠加促销不应用等级）；`promotion_stacked` 必须同时带 tierId+promotionId。这防止人工价或非叠加价错配到仅限某促销的例外。
- 未低于底价 → `ok`；低于底价且有有效例外 → `ok` + `matchedExceptionId`；否则 `blocked`（`blockers[0].code='below_floor_price'`）。
- **人工低价（R04-Q08）**：人工单价低于底价时，`assessUnitPrice(priceSource:'manual')` 返回 `blocked`；P15 审批流用 011 `order_price_approvals.approval_kind='BELOW_FLOOR'`（仅 `pricing.exception.approve`，admin）绑定该价格指纹/epoch 授权。引擎不把审批记录自动当例外：`BELOW_FLOOR` 审批是显式一次性授权；若服务层希望用同一评估通道复核，可在确认时用「仅当该审批仍为 APPROVED 且指纹/epoch 匹配」合成精确价例外（`allowedUnitPriceCents`）传入。
- **确认复核（R09-Q05 + R04-Q09）**：
  - 自动价/参考价：把快照中的策略上下文（`priceSource`、`tierId`、`promotionId`）与当前 `floorPriceCents`、DB `now`、当前有效例外传入 `assessUnitPrice`。促销过期**不改写**已提交参考价；只要成交价仍 ≥ 当前底价，或仍有有效例外覆盖，即通过；若底价上调导致低于底价且例外过期/撤销/范围不符 → `blocked`，确认事务应返回冲突并阻断。
  - 若促销已过期但例外仍在其窗口内且绑定原促销 → 例外匹配快照的 `promotionId`，可继续覆盖（已提交参考价保留）；若例外窗口已过 → `expired` 阻断。
  - 人工价：`priceSource:'manual'` + 当前有效无策略绑定例外或 `BELOW_FLOOR` 审批；否则阻断。
  - 确认事务内所有 `blocked` 均需阻断并留审计；`belowFloor` 与 `matchedExceptionId` 写入快照/最终行，供 `order_pricing_snapshot_lines` CHECK（`below_floor = effective < floor`）直接使用。

## 6. 错误 vs 业务阻断

- **抛 `PricingError`（继承 `HttpError`，HTTP 422，稳定 `code`）**：输入/配置非法（价格、策略上限、促销范围/时间/重叠/固定价高于基础价、配置底价高于基础价、折算 0 分/溢出、策略上下文不一致、非法 instant）。现有 app 错误处理器直接映射为受控 422。`code` 清单见 `PricingErrorCode`（含 `tier_discount_exceeds_policy`、`promotion_discount_exceeds_policy`、`promotion_above_base_price`、`promotion_overlap`、`floor_exceeds_base_price`、`price_not_positive`、`exception_*` 等）。
- **返回 `status:'blocked'`**：仅底价业务闸门（`below_floor_price`）。调用方据此引导管理员例外/审批，或禁止按该自动策略成交；绝不返回 0/负价或静默改价。
- 配置预检函数返回 `PricingValidationIssue[]`（不抛）：`validateTierDiscountConfig`、`validatePromotionConfig`、`validateFloorPriceConfig`、`validateFloorExceptionConfig`、`findPromotionOverlaps`（后者对结构非法/超限抛错）。

## 7. 导出 API 与 011 映射（P12–P15 接线契约）

### 7.1 导出（`apps/api/src/pricing/engine.ts`）

- 常量/类型：`PRICING_ENGINE_VERSION`、`PRICING_ROUNDING_MODE`、`BPS_DENOMINATOR`、`MIN_UNIT_PRICE_CENTS`、`MAX_UNIT_PRICE_CENTS`、`DEFAULT_PRICING_POLICY`、`SNAPSHOT_PRICE_SOURCE`、`PricingError`、`PricingErrorCode`、`PricingValidationIssue`、`PricingPolicy`/`PricingPolicyInput`、`TierDiscount`、`Promotion`（`FixedUnitPricePromotion`/`DiscountBpsPromotion`）、`FloorException`、`AutoQuoteInput`/`AutoQuoteResult`/`AutoQuoteOk`/`AutoQuoteBlocked`、`AssessUnitPriceInput`/`UnitPriceAssessment`、`PromotionOverlap`、`FloorExceptionEvaluation`、`PricingBlocker`、`PriceSource`/`AutoPriceSource`、`SnapshotPriceSource`、`AppliedPromotion` 等。
- 计算：`computeQuote(input)`（自动价：基础→等级→促销→底价闸门/例外；返回 `status:'ok'|'blocked'` + 完整明细）、`assessUnitPrice(input)`（人工/已约定价对底价与例外的复核）、`resolveActivePromotion(query)`。
- 预检：`validateTierDiscountConfig`、`validatePromotionConfig(promo, { baseUnitPriceCents?, policy? })`、`findPromotionOverlaps(promos, { policy? })`、`validateFloorPriceConfig`、`validateFloorExceptionConfig(exception, { floorPriceCents? })`。
- 输出字段（快照/审计可直接落库）：`engineVersion`、`roundingMode`、`policy`、`evaluatedAt`、`baseUnitPriceCents`、`floorPriceCents`、`tier`、`tierUnitPriceCents`、`tierApplied`、`promotion{ id, kind, fixedUnitPriceCents, discountBps, startsAt, endsAt, stackWithTier, promotionUnitPriceCents }`、`stackingAuthorized`、`stacked`、`priceSource`、`computedUnitPriceCents`、`unitPriceCents`、`discountCents`、`discountBps`、`floorRequiredException`（= belowFloor）、`matchedExceptionId`、`matchedFloorException`、`exceptionEvaluations`、`blockers`。`assessUnitPrice` 输出同构的评估字段（含 `belowFloor`、`priceSource`、`tierId`、`promotionId`）。

### 7.2 与 011 的字段映射

| 引擎 | 011/014 来源 | 说明 |
|---|---|---|
| `TierDiscount { tierId, discountBps }` | `customer_tiers.id`, `discount_bp` | 当前等级；策略上限取 `PRICING/tier_max_discount_bp` |
| `Promotion.id/skuIds/kind/...` | `promotions` + `promotion_skus` | `FIXED_UNIT_PRICE`↔`fixed_unit_price`、`PERCENTAGE`↔`discount_bps`、`tier_stackable`↔`stackWithTier`、`ACTIVE`↔`active`、其余↔`inactive` |
| `floorPriceCents` | `product_skus.floor_price_cents` | NULL → `null`（不设闸门）；配置事务保证 floor ≤ base |
| `FloorException` | `floor_price_exceptions` | 单 SKU 行 → `skuIds:[sku_id]`；`allowed_min_unit_price_cents → minUnitPriceCents`；`valid_from/valid_until → startsAt/endsAt`；`created_at → approvedAt`；`company_id/tier_id/promotion_id → companyId/tierId/promotionId`；`revoked_at → revokedAt`；`status ACTIVE/REVOKED → active/revoked`；`approvedByRole` 由适配层在核实 admin 权限后传 `'admin'` |
| `priceSource` | `order_pricing_snapshot_lines.price_source` 等 | 用 `SNAPSHOT_PRICE_SOURCE`：`base→base_price`、`tier→tier_discount`、`promotion→promotion`、`promotion_stacked→tier_promotion`、`manual→manual_override` |
| `engineVersion`/`roundingMode`/`policy` | `order_pricing_snapshots.engine_version/rounding_mode/input_snapshot` | 快照保存引擎版本、HALF_UP 与策略阈值/输入明细 |
| `tierUnitPriceCents` / `promotion.promotionUnitPriceCents` / `unitPriceCents` | 快照行 `tier_unit_price_cents` / `promotion_unit_price_cents` / `effective_unit_price_cents` | 叠加时最终价按精确式只舍入一次，两个中间字段仅展示/审计 |
| `floorRequiredException`/`belowFloor`、`matchedExceptionId` | 快照行 `below_floor`、`floor_exception_id` | `below_floor` 定义为 `effective < floor`，与 011 CHECK 一致 |

### 7.3 P15 集成要点（待主任务实施）

1. 提交/购物车参考价：每行调用 `computeQuote`；`blocked` 行不得按自动价成单，应提示需 admin 例外或人工重价。
2. 方案保存：销售手工价用 `assessUnitPrice({ priceSource:'manual', ... })` 判断是否低于底价；低于底价生成 `BELOW_FLOOR` 审批（仅 admin 决定），同时保留现有 4B-05 改价审批/指纹/epoch/客户接受语义。
3. 快照：每个新方案版本写入 `order_pricing_snapshots` + lines（`inputs` 含 base/tier/promotion/floor/exception/policy；`engine_version='pricing-engine-v1'`、`rounding_mode='HALF_UP'`）；`input_snapshot` 应保存原始策略、例外、`policy` 与 `evaluatedAt`。
4. 确认事务（`order_confirmations` 二次校验）：对每条成交价调用 `assessUnitPrice`（自动价用快照策略上下文；人工价用 `manual` + `BELOW_FLOOR` 审批校验）；任一 `blocked` 即回滚并返回明确错误码；`matchedExceptionId`/`below_floor` 落最终行/快照。
5. 策略变更预检（R09-Q05）：底价/基础价/等级/促销改动时重跑 `validatePromotionConfig` + `findPromotionOverlaps` + `validateFloorPriceConfig` + `validateFloorExceptionConfig` + 对受影响 SKU 的当前报价 `computeQuote`，不得产生隐蔽无效价；不自动改写历史成交/已触发审批。
6. 权限/审计（P12–P14）：`pricing.floor.write`（经理/admin，step-up + 强制 admin 通知）、`promotions.manage`、`pricing.tier.manage`、`pricing.exception.approve`（仅 admin，step-up）；均按 011 权限 key，不新增绕过旧路由。

### 7.4 待对齐/LEGACY-VERIFY（不阻塞纯函数与接线）

- 50% 上限、叠加后 >50%、促销比例上限：按 LEGACY 摘要与架构师决定做成可配置策略（默认 5000）；正式启用前 Owner 核验原始 3C 条款，若上限/叠加规则不同只需改 `threshold_settings` 与传入的 `PricingPolicy`，引擎无需改码。`promotion_max_discount_bp` 只约束比例促销；固定价由 ≤基础价 + 底价 + 正价约束（若 Owner 要求固定价也受折扣上限约束，需在 `computeQuote` 前增加等价折扣校验）。
- 舍入原文未核验：当前按主规范「最终单位价统一按分四舍五入」实现 HALF_UP 单次舍入；若历史原文要求逐级舍入或银行家舍入，需 Owner 明确后调整（测试已锁定单次 HALF_UP 反例，修改将显式失败）。
- `approvedByRole`：011 不存角色快照；若架构/审计更希望以 `pricing.exception.approve` 授权记录 + 审计为唯一依据，可把该字段改为可选/由服务保证，但当前引擎保留强校验（fail closed）。
- 精确价例外：011 只有 `allowed_min_unit_price_cents`（最低价语义）；引擎保留 `allowedUnitPriceCents` 精确语义供 `BELOW_FLOOR` 一次性审批等场景；若架构要求唯一来源，适配层只传 `minUnitPriceCents` 即可。
- 叠加的「policy allows」：011 目前以 `promotions.tier_stackable` 为显式授权；若 014 新增全局叠加开关，适配层置 `stackWithTier = tier_stackable && globalStackingAllowed` 即可。
- P15 的 `BELOW_FLOOR` 确认复核语义（底价上调是否影响已批准一次性低价）需与架构师/Lead 在接线时确认；当前引擎提供确定性的两种通道（例外/审批），服务层选择后需测试锁定。

## 8. 测试与验证证据（task-6）

- 命令：`npx vitest run apps/api/tests/unit/pricingEngine.test.ts` → **81 passed / 0 failed**；`npm run api:test` → 14 files / **268 passed**；`npm run api:lint`（`tsc -p apps/api/tsconfig.json --noEmit && tsc -p apps/api/tsconfig.test.json --noEmit`）→ 通过。
- 覆盖：整数分与单次 HALF_UP 舍入（含 0.5 分、大数、双重舍入反例）；等级 0/50%/超 50%/策略可配置/100% 零价；固定价与比例促销、默认不叠加、显式叠加、叠加超 50%、固定价高于基础价、比例超策略、0/负/小数/10000 bps/0 分；促销半开窗口、时区偏移、过期/未开始/停用/跨 SKU/通配范围、重叠拒绝、相邻窗口、`findPromotionOverlaps`、`resolveActivePromotion`；底价等于/低于/高于基础价、无底价、无效底价、`validateFloorPriceConfig`；例外 min/allowed、跨 SKU、公司范围、策略绑定（等级/促销/叠加/过期促销）、审批人仅 admin、期限与批准前不可追溯、撤销/过期/停用、窗口届满、多候选确定性、畸形 fail closed、`validateFloorExceptionConfig`（含 `exception_not_below_floor`）；人工价、策略上下文一致性、`R04-Q09` 促销过期保留参考价、`R09-Q05` 例外过期/底价上调确认阻断；输入安全（非法 instant/日期/类型）、确定性与顺序无关、快照字段与 `SNAPSHOT_PRICE_SOURCE` 映射、`MAX_UNIT_PRICE_CENTS` 与 `MAX_PRICE_CENTS` 同步。
- 未执行/未覆盖（明确记录）：未接 DB（P12–P15 主任务）；未接路由/权限/step-up/审计/通知/快照落库；未做真实浏览器/并发测试。`npm run api:test` 通过不替代后续集成与 E2E 证据。

## 9. P12–P15 接线落地（2026-12-15，本轮实现）

实现文件：`apps/api/src/pricing/engine.ts`（纯函数，§1–§8）、`apps/api/src/pricing/service.ts`、`apps/api/src/pricing/routes.ts`；Lead 已在 `apps/api/src/app.ts` 挂载 `app.use('/api/admin/pricing', createAdminPricingRouter(auth.pool, auth.config))`。测试：`apps/api/tests/integration/pricingV1.test.ts`（3 项，含经真实 `createApp` 的挂载与 step-up 校验）。

### 9.1 路由（`/api/admin/pricing`）

| 方法/路径 | 权限 / step-up | 说明 |
|---|---|---|
| `PUT /skus/:skuId/base-price` | `pricing.base.write` | body `{ basePriceCents, reason?, idempotencyKey? }`；写 `product_skus.base_price_cents`、`sku_price_history`、`catalog_change_events`、`pricing_policy_versions(BASE_PRICE)`、审计；同值为幂等 no-op（`priceHistoryId:''`）；低于当前 floor → 409 `floor_exceeds_base_price` |
| `PUT /skus/:skuId/floor-price` | `pricing.floor.write` + step-up `FLOOR_PRICE_CHANGE` | body `{ floorPriceCents: number|null, reason }`；`X-Step-Up-Token`；target `sku:<skuId>`，params `{ floorPriceCents }`；写 `sku_floor_price_history`（含 `step_up_challenge_id`）、`catalog_change_events`、`pricing_policy_versions(FLOOR_PRICE)`、审计；同事务写 mandatory `domain_outbox(PRICING_FLOOR_CHANGED, category='approval')`。高于 base → 409 `floor_exceeds_base_price`；同值幂等返回。底价变更不自动取消/重写任何审批或历史成交 |
| `GET /skus/:skuId/floor-price/history`、`GET /history` | `catalog.read` | 底价/基础价历史（含 step-up challenge、原因、操作者）；`/history?skuId=&limit=` |
| `GET /floor-exceptions`、`POST /floor-exceptions`、`POST /floor-exceptions/:id/revoke` | `pricing.exception.approve`（仅 admin）；创建/撤销需 step-up `FLOOR_EXCEPTION_CHANGE`（别名→`FLOOR_EXCEPTION_APPROVE`） | 创建 target `sku:<skuId>`，params `{ skuId, companyId, tierId, promotionId, allowedMinUnitPriceCents, validFrom, validUntil, reason }`（null 字段需显式传 null）；撤销 target `floor_exception:<id>`，params `{ operation:'REVOKE', reason }`。创建校验 `allowedMin < 当前 floor`（`exception_not_below_floor`）、有限窗口、批准早于窗口结束、SKU/公司/等级/促销范围；写 `floor_price_exceptions`（`created_by` 必须 admin 角色，读取时以管理员角色核验 `approvedByRole`）、`pricing_policy_versions(FLOOR_EXCEPTION)`、审计。`allowedUnitPriceCents` 不落库（仅引擎合成输入） |
| `GET/POST /tiers`、`PATCH /tiers/:id`、`POST /tiers/:id/deactivate` | `pricing.tier.manage` | 创建/编辑校验策略上限（`tier_discount_exceeds_policy`）、阈值唯一；停用必须指定 active 替代等级：同事务写 `tier_migration_batches`、迁移 `customer_companies.tier_id`、逐个写 `customer_tier_history(TIER_DISABLED_MIGRATION)`、`pricing_policy_versions(TIER)`、审计 |
| `GET/POST /promotions`、`PATCH /promotions/:id`、`POST /promotions/:id/status` | `promotions.manage` | 固定单价/比例、范围 SKU 显式、半开窗口、`tierStackable`；DRAFT/ACTIVE/DISABLED；激活或编辑 ACTIVE 时锁受影响 SKU、按各 SKU 基础价校验 `validatePromotionConfig`、用 `findPromotionOverlaps` 拒绝重叠（409 `promotion_overlap`，`overlaps` 顶层）；写 `promotion_skus`、`pricing_policy_versions(PROMOTION)`、审计 |
| `GET /policy-versions` | `catalog.read` | 策略版本账本（BASE_PRICE/FLOOR_PRICE/TIER/PROMOTION/FLOOR_EXCEPTION） |
| `GET /quote?companyId=&skuIds=a,b` | `catalog.read` | 引擎预览：读取 `threshold_settings`（`PRICING/tier_max_discount_bp`、`promotion_max_discount_bp`、`rounding_mode`）、公司等级、SKU 基础价/底价、生效促销、ACTIVE 例外，逐 SKU 调用 `computeQuote`；返回 `{ companyId, evaluatedAt, policy, quotes:[{skuId, skuCode, quote}] }` |

### 9.2 落地语义要点

- **策略阈值**：`loadPricingPolicy` 读 014 `threshold_settings`（seed 5000/5000/HALF_UP）；引擎 `PricingPolicy` 接收之；缺省回退 `DEFAULT_PRICING_POLICY`。`PRICING/rounding_mode` 非 `HALF_UP` 时引擎拒绝（`invalid_pricing_policy`）。
- **促销映射**：`promotions.status` `ACTIVE→active`、`DRAFT/DISABLED→inactive`；`tier_stackable→stackWithTier`；`FIXED_UNIT_PRICE→fixed_unit_price`、`PERCENTAGE→discount_bps`；`promotion_skus` → 每 SKU 作用域。引擎仅对生效促销执行策略上限/基础价校验；停用/草稿/过期促销不阻断当前报价。配置写路径对候选促销（不管状态）执行策略上限与基础价校验，并在 ACTIVE 时执行重叠检测；`findPromotionOverlaps` 仅 active 参与、相邻窗口不重叠。
- **例外映射**：`allowed_min_unit_price_cents → minUnitPriceCents`；`valid_from/valid_until → startsAt/endsAt`；`created_at → approvedAt`；`company_id/tier_id/promotion_id` 直接绑定；`status ACTIVE/REVOKED → active/revoked`；`approvedByRole` 由批准人是否持 admin 角色决定（非 admin 行映射为 `not_admin`，引擎 fail closed）。已过期窗口在创建时被 `exception_approved_after_window` 拒绝（不允许追溯批准）；创建后到期的例外在报价时 `expired`，绝不匹配。
- **底价变更风控**（P12）：`pricing.floor.write`（admin + manager 默认）+ step-up `FLOOR_PRICE_CHANGE` + 强制 `domain_outbox` 管理员通知 + 旧新值历史/审计；不改历史成交与已触发审批；base 低于 floor 时拒绝 base 改动（`floor_exceeds_base_price`），不自动改底价。
- **P13 已实现**：等级 CRUD、策略上限、阈值唯一、停用必须指定替代等级并迁移客户及历史、策略版本、审计。**未实现（需 P19 结算台账）**：核销后自动晋升/保级、18 个月无采购降级/每 12 个月再降一级（阈值已在 `threshold_settings` 预置，LEGACY-VERIFY）、客户等级进度展示依赖的采购额聚合。P13 的自动升降级应在 P19「采购台账/核销」事务内调用本模块的等级评估（后续任务）。
- **P15 已实现**：引擎上下文装载（`computeCompanyQuotes` / `loadPricingPolicy` / `loadCompanyTier` / `loadPromotionRows` 等）、`/quote` 预览、配置预检（等级/促销/例外/底价）、配置写路径的锁与审计/策略版本。**未完成（本轮明确遗留，需与 Lead/backend-ops 协同）**：order/cart/customer-catalog/plan/confirmation 的引擎报价接入与 `order_pricing_snapshots`/`order_pricing_snapshot_lines` 落库、4B-05 指纹/epoch/审批兼容的 `BELOW_FLOOR` 审批流（`order_price_approvals.approval_kind`、admin-only `pricing.exception.approve` 决定、确认事务二次校验与 409 `floor_price_reapproval_required`）。原因：需同时改动 `orders/service.ts`（提交参考价与 `pricing_mode` 条件兼容 4B-05 旧断言 `base_reference`/`isReferenceQuote`/`priceNote`）、`cart/service.ts`、`planService.ts`、`confirmationService.ts`、`approvalService.ts`（审批决定权限与 `BELOW_FLOOR` 扩展，跨 scope 需与 backend-ops 协调），且 011 快照列/约束需逐项对齐；本轮优先保证旧 4B-05 测试 100% 不回归与配置/引擎可独立验证。
- **P16/P17**：P16 outbox 投递由 backend-intel 实现；本轮仅写入 `domain_outbox` 行（floor 变更）。P17 商业/权限/库存并发专项测试未执行（已有旧并发测试与 catalogV1/pricingV1 覆盖部分，但未做专门并发矩阵）。

### 9.3 本轮测试证据

- `npx vitest run --config vitest.integration.config.ts apps/api/tests/integration/pricingV1.test.ts` → **3/3 passed**：P12（base/floor 权限、step-up 绑定 params/target/一次性/重放、历史、审计、mandatory outbox、base<floor、floor>base、null 清除与恢复）；P14+P13（促销固定价/比例上限/高于基础价/窗口校验、重叠拒绝与相邻窗口、tierStackable 叠加 7200、非叠加 8000、策略上限 tier、阈值唯一、底价阻断、admin-only 例外 + step-up 绑定、company/SKU/过期/跨范围、撤销、促销停用后按等级价、等级停用迁移、quote 输出与策略版本、权限矩阵）；真实 `createApp` 挂载 `/api/admin/pricing` 与 step-up 强制。
- `apps/api/tests/integration/catalogV1.test.ts` → 5/5 passed（P03–P07）。
- 旧集成测试：`catalogInventory` 28/28、`cartOrders` 20/20、`orderConfirmation` 32/32、`inventoryImportP1` 4/4。
- `npm run api:test` → 19 files / 426 passed；`npm run api:lint` 通过。
- 未执行：P15 订单链路真实端到端（未接线）、P17 并发矩阵、P38 压测、真实浏览器 E2E；均不得视为已通过。
- 合并回归（DB 55434，2026-12-15 11:03 PT）：`catalogInventory` 28 + `cartOrders` 20 + `orderConfirmation` 32 + `inventoryImportP1` 4 + `catalogV1` 5 + `pricingV1` 3 = **6 files / 92 passed**；`npm run api:test` 19 files / 426 passed；`npm run api:lint` 通过。

### 9.4 task-11 收口交付说明（未完成项，明确不虚报）

已提交：P03–P08（`515dc78`）、P12–P15 配置/引擎与测试（`39d6785`，含 `pricing/engine.ts`、`pricing/service.ts`、`pricing/routes.ts`、`pricingEngine.test.ts`、`pricingV1.test.ts`、本文件 §9）。
以下明确**未完成**（按 Lead 决策不在 RC 回归期间改动订单链路，留待后续任务；不得视为已通过）：

1. **P15 订单/购物车/客户目录/方案/确认的引擎快照与二次校验**：未接入 `computeQuote` 到 `cart/service.ts`、`orders/service.ts`（提交参考价与 `pricing_mode` 条件兼容 4B-05 旧断言）、`planService.ts`、`confirmationService.ts`；未写 `order_pricing_snapshots`/`order_pricing_snapshot_lines`；未实现 `order_price_approvals.approval_kind='BELOW_FLOOR'`（admin-only `pricing.exception.approve` + step-up 决定）与确认事务 409 `floor_price_reapproval_required`；未实现促销过期保留提交参考价的确认链路（引擎已提供 `assessUnitPrice` 及 R04-Q09/R09-Q05 单测，服务层未接线）。当前订单仍为 4B-05 行为（`base_reference`）；`/api/admin/pricing/quote` 仅作引擎预览。
2. **P13 自动晋升/保级/无采购降级与客户等级进度**：仅完成等级 CRUD、策略上限、阈值唯一、停用替代迁移与历史；自动晋降级/采购额滚动窗口/客户等级进度依赖 P19 采购台账（`012`）并在结算事务内触发，尚未实现；`threshold_settings` 的 `PRICING/tier_*` 已预置为 LEGACY-VERIFY 默认值（12/18/12 个月）。
3. **P17 商业/权限/库存并发专项矩阵**：未新增专门并发测试（现有旧并发测试与 `catalogV1`/`pricingV1` 覆盖部分；建议后续补：并发底价/促销重叠/例外撤销与确认、盘亏与加购/确认竞态、同键并发导入/提交）。
4. **P07 冻结/盘亏 outbox 通知**：盘亏记录、冻结创建/释放、审计、阻断均已实现并通过 `catalogV1.test.ts`，但**未写 `domain_outbox` 通知事件**（R09-Q09「通知」部分待与 backend-intel 的 outbox/通知 helper 对齐后接线；当前仅 `PRICING_FLOOR_CHANGED` 写入了 outbox）。
5. 其余：`PATCH /skus/:id` 的 `idempotencyKey` 仅被接受未做幂等去重（base-price/floor-price 路由按值幂等，未建幂等表）；`P07` 盘亏 `RESOLVED` 需 013 已 APPROVED 的 correction 行（P29 执行链路未上线，当前以 `DISMISSED` 或等待 P29 为主）；XLSX 模板静态文件由 Lead 放置；未做真实浏览器 E2E（由 QA task-19 覆盖）。

### 9.5 后续完成状态（2026-12-16，commit `3ec8c35` + P11 批）

§9.4 中 P15/P13 的“未完成”项已在后续批次完成（`P15/P13` 核心已随 `3ec8c35` 提交；P11 代操作与 P13 生命周期测试见 `docs/v1/P11_P13_P15_DELIVERY.md`）。以下为当前真实状态：

- **P15 订单全链路（已完成）**：客户目录/购物车有效价（`pricing` 对象；客户 DTO 无底价/例外/`evaluatedAt`；自动折扣被底价阻断时回退基础价 + `blockedPolicy`）；提交参考价快照（`orders.pricing_mode` 仅在有 tier>0/促销/底价 时为 `v1_engine`，否则 `base_reference` 兼容 4B；提交上下文写入 `SUBMITTED` 事件）；`order_pricing_snapshots(+lines)` 每个 plan version 不可变写入（`plan_id` 列因运行时角色无 UPDATE 权限保持 NULL，以 `(order_id, plan_version)` 唯一识别；DTO 用当前 plan id 回填）；`order_plan_lines` 扩展列；促销过期保留提交参考价（R04-Q09）；**BELOW_FLOOR** 审批（admin + `pricing.exception.approve` + step-up `FLOOR_EXCEPTION_APPROVE`，target `order:<id>`，params `{operation:'BELOW_FLOOR_DECISION',approvalId,decision,note,expectedPlanVersion}`；`below_floor_sku_ids` 全量；更严格审批取代旧 PENDING PRICE_CHANGE）；接受/确认二次校验当前底价与例外，`covered = 有效例外覆盖 或 APPROVED BELOW_FLOOR 审批覆盖当前全部低于底价 SKU`，否则 409 `floor_price_reapproval_required`；确认写 final lines 新列与 `order_confirmations.pricing_snapshot_id/below_floor`；确认顺序：接受/授权 → 底价/例外+BELOW_FLOOR → 旧 `requires_price_approval` → 目录/库存/预留。
- **P13 客户等级（已完成进度 API + 生命周期测试）**：新增 `pricing/customerTier.ts`（`GET /api/customer/tier`、`/api/catalog/tier` 别名、`GET /api/admin/catalog/preview/companies/:id/tier` 与预览响应顶层 `tier`）：当前等级/折扣 bp/滚动有效采购额（USD 分、12 月窗口）/下一级与差额/最高级标记/降级条件与时间/`noHistory`；不修改 `finance/core`。`finance/core.recalculateCompanyTier` 的自动晋升/保级/无采购降级/退款/冲销/线下采购联动已由 `p13TierLifecycle.test.ts` 专门覆盖（含 18/12 默认与 `threshold_settings` 可配置 6/3、退款/冲销后保级、19 个月降一级、13 个月后再降一级、最高级与降级展示）。
- **P11 管理员代操作（已完成）**：见 `docs/v1/P11_P13_P15_DELIVERY.md`（4 个代理端点 + 禁止代买方接受 + 审计/`lastPrivilegedOperation` + 测试）。
- **仍未完成（明确保留）**：P17 商业/权限/库存并发专项矩阵；P07 冻结/盘亏 outbox 通知（等 backend-intel helper）；P13 等级评估未在财务表单外单独提供“手动重算”API（由结算/退款/冲销/线下采购事务触发，按期重算可用既有管理任务）；财务/履约/售后端点的 admin 代操作由各自模块另行接入 `orders.operate_on_behalf`/审计；未做真实浏览器 E2E（QA 覆盖）。
