# 工程决策

1. 使用一个独立 worktree 和一个功能分支。禁止向 main 推送或合并、部署生产、打发布标签。只在逐项追溯和全部适用回归之后创建唯一草稿。
2. 以 2026-12-15 修订文件为准。审批缺口与安全限制按 LEGACY-VERIFY 隔离。禁止用 Mock 证明 Real 功能。
3. 迁移只追加。保留 4B-05 授权实例、价格指纹、锁顺序、幂等和审计，不改写历史表结构文件。各服务独立项目、凭据、镜像及数据卷。

## V1 增量架构决策（2026-12-15，Architect / task-2）

以下决策是 010–014 迁移与 V1 后端实现的契约；业务规则仍以 `01_Frozen_Business_Rules.md` 为准，技术细节以 [`V1_ARCHITECTURE.md`](V1_ARCHITECTURE.md) 为准。未获 Owner 确认的商业参数保持可配置/保守阻断，不写死为业务授权。

### ADR-V1-01 只追加迁移与统一版本号
- 010–014 均为 expand-only 幂等迁移；001–009 不改写。010–014 每个文件都 upsert `schema_version='v1.0'`，最后一个迁移固定为 `014_v1_intelligence_ops.sql`。实际迁移清单/schema 断言与 readiness 由 Lead 统一更新（本任务不改业务源码与测试）。
- 新表默认不授予 runtime DELETE；财务/库存台账、outbox、审计、事件流均为追加或状态更新；`audit_logs` 保持 append-only。唯一 DELETE 例外（均最小化）：5 张纯语言翻译表、`promotion_skus`（范围 join）、`packing_carton_items`（草稿装箱行）、以及为 RBAC 授予/撤销新增的 `internal_user_roles`/`internal_user_permissions`（现有表，仅加 INSERT/DELETE）；`inventory_balances.reserved`、`audit_logs` UPDATE、`inventory_correction_requests.executed_*` 等仍不可由 runtime 直接写。
- 运行时授权由 `provision-runtime-role.ts` 显式列出（V1_ARCHITECTURE.md §12）；迁移内不写死角色名。SECURITY DEFINER 函数均 `REVOKE ALL FROM PUBLIC`，仅由 provision 授予 EXECUTE。

### ADR-V1-02 订单状态拆分正交维度
- 保留 `orders.status` 及其 4B-05 语义与全部既有列/表；新增独立维度：`financial_state`（012）、`risk_state`（012）、`inventory_state`、`fulfillment_state`（013）、`soft_deleted_at`/`archived_at`（011）。禁止用一个 status 覆盖财务/库存/履约/风险。
- 主状态推进：全仓实际出库完成 → `SHIPPED`；客户确认收货或业务员凭真实签收证据 → `COMPLETED`（同事务写 `delivered_at`/`completed_at`）；不设超时自动完成，`DELIVERED` 仅保留为历史标签。
- 核销后 `order_reservations.fulfillment_locked_at` 标记履约锁定，结算事务设置；超期扫描必须跳过；冲销/异常恢复由专门流程处理，不按付款前 deadline 自动释放。

### ADR-V1-03 权限拆分与 admin 代操作
- 保留全部既有 key 与 4B 默认（含 `catalog.manage`/`inventory.manage` 仅 admin、`sales`/`sales_writer`/`auditor` 兼容）。V1 新增细粒度 key（清单见 V1_ARCHITECTURE.md §3）。
- **admin 不授予 `sales.write`**，以保持 4B-02 “普通 admin 无销售写”及 `authRbac` 测试；R02-Q08 代操作通过独立 key `orders.operate_on_behalf`（默认仅 admin）实现，必须记录实际操作者、`on_behalf_of_user_id`、原因、`privileged=true` 审计；不能代客户接受/确认，不能绕过状态、金额、库存、签收、凭证、租户约束。
- 下列 key 仅默认授予 admin，且 RBAC 授予 API 必须拒绝将其授予非 admin 主体：`rbac.manage`、`security.manage`、`pricing.exception.approve`、`finance.refund.approve`、`finance.reversal.approve`、`finance.review`、`finance.bank_accounts.manage`、`alerts.manage`、`ops.backup.manage`、`ops.maintenance.manage`、`audit.archive.manage`、`settings.manage`、`notifications.config.manage`。
- `business_admin` 默认：读全订单/全客户、销售账户管理、客户档案/申请/审批/归属/停用、逻辑删除审批、底价/等级/促销、基础价、手续费审批、线下采购审批、业务阈值、跟进；**无** `sales.write`、`finance.receipt.write`/`reconcile`/`export`/`refund.*`/`reversal.approve`、`inventory.adjust`、`fulfillment.dispatch`、`catalog.write`/`publish`、`pricing.exception.approve`、`rbac.manage`、`security.manage`。
- 数据范围由权限+对象归属+当前归属实时计算，不信任前端 userId/role；新 V1 订单读取以 `orders.read_all` 为准，旧 4B admin 端以 `sales.read_all` 为准，admin 与 business_admin 同时持有两者；`sales` 保持 `sales.read_assigned` + 当前归属。
- 权限/角色授予与撤销需要 `rbac.manage`+step-up，写 `access_change_history`，撤销被影响用户全部会话并通知。

### ADR-V1-04 认证：2FA、恢复码与 step-up
- 全部内部人员强制 TOTP（`internal_users.mfa_required=true`），客户自愿（`mfa_required=false`）；密码登录后 `auth_sessions.mfa_pending=true` 的会话只能访问 MFA/登出流程，业务路由 fail-closed。MFA 完成写 `mfa_verified_at` 并清 pending。
- TOTP secret 以 `SECURITY_ENCRYPTION_KEY`（32 字节 base64 或 64 hex，显式注入，生产 fail-closed）AES-256-GCM 加密，只存密文+`secret_key_version`；`mfa_enrollments.last_used_step` 以 `last_used_step < new_step` 条件更新防重放；每用户同时仅一个 PENDING/ACTIVE 注册。
- 恢复码仅存哈希、`used_at` 原子条件更新一次性消耗；批量重生成时旧码 `revoked_at`。普通内部账户 MFA/恢复码遗失由 admin（`security.manage`+step-up、核实身份、撤销旧会话、审计、通知）重置；admin 全失按 R09-Q14 受控服务器恢复流程（CLI/运维），不经邮件自助解锁。
- 高风险操作使用 `step_up_challenges`：绑定 session+actor+purpose+`action_digest`，5 分钟 TTL（`system_settings.security.step_up_ttl_seconds`），一次性 token 哈希，业务事务内 `FOR UPDATE` 消费并写 `consumed_at/consumed_action`；重放/跨账户/跨操作/过期失败。高风险清单见 V1_ARCHITECTURE.md §11。
- 会话：内部 idle 30m/absolute 12h、客户 idle 24h/absolute 30d（由现有配置/后端实现落实；前台轮询不续期由服务端区分心跳）；停用/密码或 MFA 重置/敏感权限变更撤销会话；step-up 不延长会话。

### ADR-V1-05 价格引擎、底价与例外（以 `PRICING_ENGINE.md` 为准）
- 整数 USD cents；每步 HALF_UP；`PRICING/rounding_mode='HALF_UP'`；`engineVersion='pricing-engine-v1'`。计算顺序与叠加以 `docs/v1/PRICING_ENGINE.md` §2 与 `apps/api/src/pricing/engine.ts` 导出函数为准：非叠加时促销取替等级；获准叠加（`promotions.tier_stackable=true`）时两折扣顺序生效（固定价按 `HALF_UP(fixed×(10000−tierBps)/10000)`；比例按单次 `HALF_UP(base×(10000−tierBps)×(10000−promoBps)/10000²)`，不做逐级二次舍入）。
- 等级折扣/促销比例上限与降级窗口属 LEGACY-VERIFY：不写死为 DB 约束，经 014 `threshold_settings` 的 `PRICING/tier_max_discount_bp`、`promotion_max_discount_bp`（seed 5000）、`tier_purchase_window_months`(12)、`tier_downgrade_no_purchase_months`(18)、`tier_downgrade_interval_months`(12) 配置；引擎按策略参数拒绝超限。固定促销价约束为 >0、≤基础价、底价/例外；不另算隐含折扣上限。
- 底价 `product_skus.floor_price_cents`（NULL=无底价）；底价修改需 `pricing.floor.write`+step-up+历史+强制 admin 通知，且不得隐式重写历史成交或取消已触发审批。低价例外 `floor_price_exceptions` 由 admin（`pricing.exception.approve`+step-up）限定 SKU、可选公司/等级/促销范围与时间窗，`allowed_min_unit_price_cents` 为最低允许成交价；不落库 `allowedUnitPriceCents` 精确价。
- 人工改价无论升降均需审批（沿用 4B-05 价格指纹/epoch 绑定）；低于底价的人工 plan 生成 `approval_kind='BELOW_FLOOR'` 审批，仅 admin 可批；确认事务按 V1_ARCHITECTURE.md §7.4 重验：底价上调后仅持 PRICE_CHANGE 的 plan 需重审（409 `floor_price_reapproval_required`），已有 BELOW_FLOOR 精确 plan 审批不被隐式取消；底价下调不取消审批；过期例外不复用；不改写提交参考价。确认同时复验 SKU 冻结、停用、品牌授权等。
- 每个 V1 plan 写 `order_pricing_snapshots(+lines)`；`effective_unit_price_cents`/`line_total_cents` 为权威，`tier_unit_price_cents`/`promotion_unit_price_cents` 仅展示/快照；价格变更不反写旧快照。
- `promotion_skus` 显式 SKU 范围；促销重叠由配置事务锁 SKU 后应用层 `findPromotionOverlaps` 阻断（DB 无 exclusion 约束）。

### ADR-V1-06 财务：收付、核销、冲销与台账分离
- 一笔真实收款必须归属单一订单（`receipts.order_id`，`receipt_allocations.receipt_id UNIQUE`），禁止自动跨单拆分；银行流水按 `(bank_account_id, bank_reference)` 唯一。到账凭证私有存储，仅授权财务读取。
- `receipt_allocations` 必须满足 `goods_amount_cents + overpayment_cents = receipt_amount_cents`；超额单列为 overpayment，不形成余额、不计业绩/采购。`order_settlements` 一订单唯一 ACTIVE，且 `total_covered = goods_cash + approved_fee = order_total`（整单核销，不支持部分核销）。
- 核销执行必须 `finance.reconcile`；经理仅默认批手续费（`finance.fee.approve`），不默认核销/收款/退款执行/导出。核销事务一次性写：settlement + settlement_allocations/fee_applications + purchase_ledger + sales_performance_ledger + 等级重算 + 订单维度（financial_state/risk_state/inventory_state/fulfillment_state）+ reservation fulfillment lock + audit + 必达 outbox。任何一步失败全部回滚（AT23）。
- 保守安全默认（LEGACY-VERIFY，Owner 待确认）：超付待退期间阻断发货（`financial_state='OVERPAID_PENDING_REFUND'` 不是 `SETTLED`）；任何 APPROVED 未执行退款也阻断（`REFUND_PENDING`）并阻止普通释放。正常无异常/未抽查订单可发货（抽查不前置）。
- 退款：申请（`finance.refund.request`）→ admin 批准（`finance.refund.approve`+step-up）→ 财务授权执行（`finance.refund.execute`）登记真实退款凭证；`refund_executions.refund_request_id UNIQUE`，一申请一执行、金额必须相等；GOODS 退款项以有效 goods cash 为上限，OVERPAYMENT 以 pending overpayment 为上限。只有 GOODS 退款写负向采购/业绩（归属原业务员、按实际退款时间入账），超付退款不冲减采购/业绩（R04-Q10/R09-Q12）。
- 冲销 `finance_reversals`：admin 批准（`finance.reversal.approve`+step-up），`finance.reconcile` 执行；支持 SETTLEMENT（错误核销）与 RECEIPT（错误收款）；原记录不修改/不删除，追加反向 ledger 与事件；结算冲销解除锁、冻结剩余出库、清空 applied 关联；部分出库时保留真实出库事实并进入异常/售后流程（R09-Q15）。`order_settlements`/`refund_requests`/`finance_reversals` 均以状态+时间戳保留历史。
- 采购台账 `purchase_ledger` 与业绩台账 `sales_performance_ledger` 分账：前者用于客户等级有效采购额（含已批线下采购与退款/冲销负项），后者只计整单核销的实际货品净到账（不含批准手续费、超付），退款/冲销归属原业务员。负项通过 `original_entry_id` 关联原始正项，且 `(entry_kind, source_id)` 唯一防重复扣减。
- 客户等级：`customer_tiers` 折扣 bp+门槛；停用必须指定替代等级并事务迁移（`tier_migration_batches` + `customer_tier_history`）；保级/无采购降级按配置窗口（LEGACY-VERIFY）；等级重算仅由结算、已批线下采购、退款执行/冲销、等级停用迁移、admin 纠正触发；历史成交与等级窗口不被配置变更追溯改写（除明确退款/冲销/纠正事件）。
- 线下采购：业务员/经理申请、经理/管理员核实审批（申请人不批本人，除非 admin）；`(company_id, invoice_no)` 与凭证 SHA-256 唯一；审批同事务写采购+业绩台账并重算等级，不产生平台订单/收款/结算。经理审批本人提交的线下采购由 admin 处理（应用层约束；DB 记录双方）。
- 财务抽查 `finance_reviews` 独立于发货；发现异常写 `finance_anomalies`（每订单最多一个 OPEN/INVESTIGATING）+ `order_risk_freezes`（ACTIVE 冻结阻断 dispatch）+ `orders.risk_state='FROZEN'`；已发生出库不回滚，剩余出库被阻断；解决异常后释放。`orders.risk_state` 与 freeze 表必须同事务保持一致。
- 客户财务视图只暴露本企业应付/已付/退款/付款记录（不含银行流水号、凭证、内部备注、抽查/异常、冻结理由）。

### ADR-V1-07 履约、库存扣减与更正
- 分仓实际出库：`shipment_dispatches`（一仓一事件）+ `shipment_dispatch_lines`（指向 007 预留行）；累计有效出库 = `SUM(DISPATCH) − SUM(CORRECTION_REVERSE)`，不得超过该预留行数量。全部仓有效出库完毕才置 `SHIPPED`。客户不开放部分发货（R06-Q02/AT26）。
- 出库扣减只经 `aoking_dispatch_inventory`（SECURITY DEFINER）：校验 dispatch/line、订单状态 CONFIRMED + `financial_state='SETTLED'` + `risk_state='NORMAL'` + 无 ACTIVE freeze、reservation `fulfillment_locked_at IS NOT NULL`、预留行归属、累计上限、库存版本/预留值、`on_hand >= reserved+unsellable`；同事务写 `shipment_dispatch_ledger`（每 dispatch line 唯一）、`inventory_movements('dispatch')`、扣减 `on_hand` 与 `reserved`。runtime 角色仍不能直接 UPDATE `reserved`。
- 库存更正统一走 `inventory_correction_requests/lines`：经理/admin 审批（`inventory.correction.approve`），独立授权库存人员（`inventory.correction.execute`）执行 `aoking_apply_inventory_correction`；admin 必达通知。行类型与固定 delta 形状由 CHECK 约束：ADJUST_ON_HAND、REVERSE_DISPATCH（回补 on_hand+reserved 并追加 CORRECTION_REVERSE 台账）、RELEASE_RESERVED（只释放该预留行未出库余量；要求无 ACTIVE 结算、无待退超付、非 SETTLED/OVERPAID）、AFTER_SALES_RETURN_IN、AFTER_SALES_REPLACEMENT_OUT（不得占用其他订单预留）。所有更正写 `inventory_correction_ledger`（每行唯一）与 `inventory_movements`；禁止删除/覆盖原出库或流水。
- `aoking_release_inventory` 同签名替换 007 实现，新增 DB 守卫：未履约锁定、无 ACTIVE 结算、无有效出库、无留存货款/待退超付、无 APPROVED 待执行退款；V1 表为空时与 007 行为一致（旧镜像/回滚兼容）。部分出库后的剩余释放只经 RELEASE_RESERVED 更正（R09-Q15 管理处置）。
- 盘亏（R09-Q09）：不降低 `on_hand` 破坏 `on_hand >= reserved+unsellable`；记录 `inventory_discrepancies`（盘点事实+差异，`freeze_required = counted < reserved`），`counted < reserved` 时同事务建 ACTIVE `inventory_sku_freezes`（每 SKU 唯一 ACTIVE），阻断加购/提交/确认；保留预留，待核准更正（可能 RELEASE_RESERVED + ADJUST_ON_HAND）或经理释放。`inventory.adjust` 只做直接录入/调整/导入（on_hand/unsellable），不得动 reserved。
- 装箱 `packing_cartons/items`：整箱/尾箱/混装；CBM 生成列 cm³/1e6；实际称重 `measured_weight_kg` 优先；PACKED 需尺寸与毛净重；合计与订单/出库核对；实际装箱不反写产品默认/覆盖。
- 单据 `order_documents`：PI/CI/PL 版本化不可覆盖；ISSUED 后变更生成新版本（`supersedes_document_id`）；CI 货品金额必须等于已批准 order_final_lines 快照；客户仅可下载本公司 `published_to_customer=true` 且 ISSUED/SUPERSEDED 的文档；草稿/内部附件不可访问。必需单据按 `document_required_rules`（按运输方式，admin 配置）在出库前校验。
- 物流与签收：`order_logistics`+`order_logistics_history` 每次修改留历史；`delivery_evidence` 完成依据=客户确认或内部真实签收证据（内部必须有 file_storage_key+sha256）；无证据不得完成，不设超时自动完成。编辑物流不改出库/库存/流水。
- 售后轻量：`after_sales_cases/lines/events`；按 SKU/类型统计使用 `completed_quantity`（每行一次，非事件累加）；退货入库/补发出库/换货只能经批准的库存更正实际执行，实际入库/出库才改库存；不自动触发财务退款（退款独立审批）；责任由经理/admin 确认；售后监管/统计按角色范围（admin 全部、经理业务范围、业务员当前归属）。

### ADR-V1-08 通知：统一 outbox、站内消息与渠道安全
- V1 事件统一写 `domain_outbox`（与业务状态/审计/台账同事务）；旧 `order_notifications` 保留为 4B-05 兼容队列，由同一 worker 消费（需新增 `UPDATE (sent_at)` 授权）。财务/履约/售后/安全/商业事件均接入 `domain_outbox`。
- 状态词表（outbox 与 deliveries 统一）：`pending | in_flight | retry | delivered | dead_letter | uncertain | cancelled`。通道：`in_app | email | wecom_group_webhook | wecom_ws_alert`。去重键：`outbox:v1:<eventId>:<recipientType>:<recipientId>:<channel>`（outbox 自身 `dedupe_key` 唯一；deliveries `dedupe_key` 唯一）。
- 投递 worker 在发送时解析当前收件人/当前归属/账号状态/权限；转交后旧业务员不再收到或查看通知详情。外部调用绝不在 DB 业务事务内；provider 超时模糊标 `uncertain`，有限重试后 `dead_letter`，管理员可重放（`replay_count`）；不承诺绝对 exactly-once。
- 站内：`notifications` + `notification_reads`；读消息不完成待办（待办由真实状态派生）；分类固定 6 类 `order|finance|approval|inventory|security|system`；售后/跟进通知归 order/system，库存更正归 inventory。必达事件（核销、逻辑删除、权限变更、底价修改、库存更正、安全告警、退款/冲销审批）绕过 `notification_preferences`，不可订阅关闭。
- 深链接（Lead 契约）：统一同源相对路径 `/?tab=<tab>&order=<orderUuid>` 或 `/?tab=notifications&notification=<id>`，仅 ID；`notifications.deep_link` CHECK 禁止 `://` 与 `token`；点击时再鉴权；群通知只发最小任务摘要+登录深链接，不含客户名、金额、SKU/订单明细、联系人、财务，不使用 @all；缺 WeCom UserID 映射时不群发，站内正常并告警管理员。
- 渠道配置 `notification_channels`：非密配置与密文凭据分离（`credentials_ciphertext`+key_version，`SECURITY_ENCRYPTION_KEY`）；启用要求凭证+host allowlist+event_types 非空；外发仅 https、DNS 解析非私网/回环/元数据、禁重定向与 userinfo（backend-intel `notifications/security.ts`）；日志脱敏，仅输出 host；测试消息仅 admin+step-up。`wecom_ws_alert` 长连接心跳/退避/回执/失败告警，邮件/站内独立发送；外部云监控独立探活。无真实凭据时通道保持 disabled（默认）。
- 告警 `alert_incidents`：`incident_key` 去重、状态 open/acknowledged/resolved、不静默重开；三通道独立发送互不阻断。

### ADR-V1-09 逻辑删除、归档与审计存续
- 逻辑删除只出正常列表、不删数据。`DELETE` 仅允许 CANCELLED 且无留存资金、无 ACTIVE 结算、无有效出库、预留已释放/无预留；已出库只允许 `ARCHIVE`；已付款先走退款/取消流程。管理员可直接执行但必须 step-up+原因+审计+通知；经理批准需 step-up；申请人不能批本人（admin 直接执行除外，`privileged_direct=true`）。`order_delete_requests` 保留请求/审批/执行全链，`orders` 写 `soft_deleted_at`/`archived_at` 等；订单号、流水、财务、审批、业绩、单据、日志均保留。
- `audit_logs` 扩展 actor_role/session/request/on_behalf/step-up/privileged/source/before/after；runtime 仅 INSERT/SELECT。普通审计在线 365 天后加密归档（`audit_archive_runs/items` + 加密存储+sha256+manifest），关键证据单独保留；**不启用删除**（`deletion_after_archive_allowed=false`），五年/法定期限待 Owner/法务确认（LEGACY-VERIFY）。
- 备份/恢复/维护：`backup_runs`、`restore_drills`、`maintenance_windows` 只存元数据与引用（不存凭据）；重大维护/恢复由 admin 批准+step-up+维护窗口；禁止网页直接还原 DB；恢复前评估新增真实交易，优先前向修复。

### ADR-V1-10 配置化阈值与 LEGACY-VERIFY 隔离
- 等级折扣上限/促销上限/无采购降级窗口、客户活跃/沉睡、默认承诺出货日、提醒与 OPS 告警阈值均落 `threshold_settings`（业务类由 `thresholds.business.manage`，财务/安全/OPS 由 `thresholds.finance_security.manage` 管理）；seed 值为可配置初值，LEGACY-VERIFY 项明确标注，确认前按保守默认启用且不自动做出不可逆商业变更。
- 无依据项不写死为永久业务规则：超付退款前发货阻断（保守默认）、5 年审计保留（保守在线下限、禁止删除）、无采购降级精确起算、等级手续费口径（业绩不含手续费；等级采购额是否含手续费未明，当前采购台账仅按实际货款/线下采购入账，手续费不进等级）、运税（不自动入结算/单据/核销，按线下确认边界）、历史舍入与叠加（按 PRICING_ENGINE.md 与阈值配置）。差异表继续维护在 `LEGACY.md`，生产启用前由 Owner 逐项确认。

### ADR-V1-11 外部依赖与验证边界
- 本次交付验证 = PostgreSQL 16.4 隔离库迁移/幂等/函数场景演练；**未**运行 `api:test`/`api:test:db`/Real E2E，因 readiness、db.test、provision-runtime-role 由 Lead 统一集成；未连接真实企业微信/邮件/WebSocket、真实备份目的地或生产；这些仍为 `Owner/Environment gate pending`，不以文档/迁移存在宣称上线就绪。
- 每个 V1 迁移文件对应的表/列/权限/函数以供后端组直接实现；接口路径为契约，Routes/服务实现由 backend-core / backend-ops / backend-intel 按 V1_ARCHITECTURE.md §4–§9 完成，并与 PRICING_ENGINE.md、outboxPolicy 等模块对接。


## RC1 增补决策（2026-12-16，`c63dcc7`）

### ADR-V1-12 运行时授权补全与风险释放守卫（016）
- **背景**：独立 runtime 角色验证发现 P24–P29 写链路（出库幂等收尾、更正创建、装箱重存、单据规则/默认资料、SKU 包装覆盖、RBAC 角色权限编辑、tier PATCH、异常/冻结/告警更新）因缺必要授权在真实 runtime 下失败；另发现风险冻结期间预留可被释放、过期扫描未跳过履约锁、盘差冻结释放列名错误。
- **决策**：① 最小化补授权（详见 `V1_ARCHITECTURE.md` RC1 修订注记 §2–§3），不开放审计/财务/库存台账/证据写删；② `roles` 锁改 `FOR SHARE` 并仅授予 `UPDATE (id, name)`；③ 新增 **016** `aoking_guard_release_risk_frozen` 触发器 + `decideOrderRelease` 409 `order_risk_frozen`；④ 过期扫描跳过 `fulfillment_locked_at`；⑤ `mapPgError` 将 `42501` 视为服务端配置错误（日志+500）。
- **后果**：runtime 最小权限仍保持“无 DDL、无审计改删、无财务/库存台账删、无证据删”；配置矩阵/草稿装箱/包装覆盖/BAC 关联表允许必要 DELETE；风险冻结与释放/履约锁互斥成为 DB 级不变量。残留：runtime 集成测试未固化到仓库（`ARCHITECT_RC_REVIEW` R-03）、`mapPgError` 其余未知错误映射、异地/PITR/生产门禁不变。

### ADR-V1-13 底价通知与 G-24
- **决策**：底价修改强制通知事件名为 `PRICE_FLOOR_CHANGED`（与通知注册表一致），payload 提供 `actorName`、`oldPriceUsd`、`newPriceUsd`；worker 投递 + 站内通知纳入 `pricingV1` 集成断言，避免“仅入队未投递”的假通过。
- **后果**：空底价使用 `—`；真实企业微信/邮件外发仍为 Owner 门禁；生产禁用外部发送。
