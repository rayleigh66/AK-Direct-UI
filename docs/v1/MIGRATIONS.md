# 增量迁移

原库只读确认 001–007，未执行任何升级。各版本由 src/db/migrate.ts 在 advisory lock 下校验、逐个事务执行，已执行文件不得改写。重新运行 provision-runtime-role 后再启用新 API。降级优先恢复兼容应用或前向修复，保留已应用迁移、业务证据及新增记录，禁止删列或覆盖原库。

## 4B 阶段（历史）

| 任务 | SQL | 数据影响 | 演练 |
|---|---|---|---|
| P01/P01.1/P02 | 无 | 无 schema 变化 | 不适用 |
| P02.1 | 008_password_reminder.sql | 内外用户各加可空 password_reminder_dismissed_at，不改密码，保留 4b05 版本。SHA256 319cdf01ac50140605606d3d1d5231f05ee0f788ea6272b2b2da2f7afee34139 | 独立 Real 007→008 运行成功。重复迁移及漂移检查在 db.test.ts 通过，原实例仍为 007 |
| P02.2 | 009_customer_locale.sql | customer_users 加可空 preferred_locale + 四语言 CHECK（NOT VALID → VALIDATE），不回填企业语言 | 四语言账户偏好测试；未改 001–008 |

## V1 增量（010–014，2026-12-15）

V1 采用 expand-only（只追加）策略：001–009 一字未改；新增表/列/索引/约束/函数与权限插入全部幂等（`IF NOT EXISTS` / `ON CONFLICT DO NOTHING` / 命名约束 DO 块 / `CREATE OR REPLACE FUNCTION`）。010–014 在**单个事务内**各自执行（与 `migrate.ts` 行为一致），全部通过 PostgreSQL 16.4 隔离库演练。

| 任务 | SQL | 领域与数据影响 | 可重复/回滚 | 演练与校验 |
|---|---|---|---|---|
| P03–P08 | 010_v1_catalog.sql | 商品/SKU/系列/标签/分类多语言（product_translations、sku_translations、series_translations、feature_tag_translations、catalog_category_translations）；包装报关默认值 product_packaging_defaults + SKU 覆盖 sku_packaging_overrides（NULL=继承、''=显式清空，carton_cbm 生成列）；product_images 增类别/尺寸/批次/移除人；media_upload_batches/items（文件名匹配仅建议，人工确认后 BOUND）；product_image_history；product_import_batches/rows/commit_results（预览过期、原子提交、幂等结果）；catalog_change_events；inventory_discrepancies、inventory_sku_freezes（每 SKU 唯一 ACTIVE）；权限拆分 catalog.write/media.write/catalog.publish/pricing.base.write/inventory.adjust/inventory.discrepancy.manage 与 business_admin 默认（catalog.read/inventory.read/pricing.base.write/inventory.discrepancy.manage） | additive；重复执行幂等；不删除、不改旧列；旧 catalog.manage/inventory.manage 保留给 admin | 010 在全新库 + 重复执行均 exit 0；013 的 correction 外键回指 inventory_discrepancies.resolution_correction_id（在 013 加 FK） |
| P09–P17 | 011_v1_commercial.sql | 2FA（mfa_enrollments/TOTP 密文+last_used_step 防重放、mfa_recovery_codes、step_up_challenges、access_change_history、internal_users.mfa_required、auth_sessions.mfa_pending/mfa_verified_at）；客户账户申请 customer_account_requests、归属历史 sales_assignment_history、customer_users/company 状态字段；订单逻辑删除 order_delete_requests + orders.soft_deleted_at/archived_at 等；底价 product_skus.floor_price_cents、sku_price_history、sku_floor_price_history、floor_price_exceptions（SKU+公司/等级/促销范围+窗口+step-up）、pricing_policy_versions；客户等级 customer_tiers/tier_migration_batches/customer_tier_history + companies.tier_id；促销 promotions/promotion_skus（tier_stackable 默认 false）；价格引擎 order_pricing_snapshots(+lines)、order_plans/order_plan_lines/order_price_approvals（PRICE_CHANGE｜BELOW_FLOOR）/order_items/order_final_lines/order_confirmations 扩展；notification_categories（6 类）、domain_outbox、notifications、notification_reads、v1_action_idempotency；audit_logs 审计扩展列；权限 17 项与新角色默认（admin 不授 sales.write；代操作 orders.operate_on_behalf） | additive；重复执行幂等；保留 4B-05 计划/审批/预留/幂等语义与原列；`order_status_history` 仅扩展事件词表 | 011 在全新库 + 重复执行均 exit 0；`floor_price_exceptions.promotion_id` 前向引用在 promotions 建表后补 FK（同文件 DO 块） |
| P18–P23 | 012_v1_finance.sql | orders.financial_state/risk_state 维度；finance_bank_accounts、receipts（银行流水唯一）、receipt_allocations（一凭证一订单，goods+overpay=实收）、order_settlements（唯一 ACTIVE/订单）、settlement_allocations、fee_approvals、settlement_fee_applications、finance_reversals（SETTLEMENT｜RECEIPT，admin+step-up，执行一次性）、refund_requests/refund_executions（GOODS｜OVERPAYMENT）、finance_reviews、finance_anomalies、order_risk_freezes、offline_purchase_requests、purchase_ledger、sales_performance_ledger、order_finance_events；order_reservations.fulfillment_locked_at/fulfillment_lock_settlement_id；财务/线下采购权限 13 项与角色默认（经理仅 fee.approve + offline approve/request + refund request；无默认核销/收款/退款执行/导出） | additive；重复执行幂等；不改 005/007 原表语义；财务流水 append-only（冲销追加反向行） | 012 在全新库 + 重复执行均 exit 0；与 013 联测：结算/冻结/释放约束与台账函数 |
| P24–P29 | 013_v1_fulfillment.sql | orders.inventory_state/fulfillment_state、promised_ship_date、shipped_at/delivered_at/completed_at；order_status_history 扩展 SHIPPED/DELIVERED/COMPLETED；shipment_dispatches/dispatch_lines/dispatch_ledger；after_sales_cases/lines/events；inventory_correction_requests/lines/ledger；packing_cartons/items；document_templates/versions、document_required_rules、order_documents、business_defaults；order_logistics/history、delivery_evidence、order_fulfillment_events；inventory_movements 扩展 movement_type（dispatch/return/correction）与引用列；order_release_requests.payment_verification 允许 'refunded'；SECURITY DEFINER 函数 aoking_dispatch_inventory、aoking_apply_inventory_correction、同签名替换 aoking_release_inventory（V1 守卫）；权限 11 项与默认（sales 默认 pack/document/logistics/after_sales.register/correction.request；dispatch/correction.execute/approve 独立授权） | additive；007 文件未改；`aoking_release_inventory` 用同签名 `CREATE OR REPLACE`，旧 API 镜像调用仍兼容；所有函数 `REVOKE ALL FROM PUBLIC` | 013 在全新库 + 重复执行均 exit 0；隔离库实测：dispatch 扣减 100/20→96/16、重复 dispatch 拒绝、REVERSE_DISPATCH 回补→100/20、RELEASE_RESERVED 6→reserved 10、售后退货+2/补发-1、release 守卫（fulfillment_locked / funds_not_returned / order_has_dispatch）与干净订单释放成功；函数响应与台账/流水见交付记录 |
| P30–P38 | 014_v1_intelligence_ops.sql | sales_targets；customer_followups、customer_notes(+versions)；threshold_settings（可配置初值，含 LEGACY-VERIFY 定价窗口/上限）；system_settings（非密）；notification_channels（通道+allowlist+密文凭据）、wecom_user_mappings、notification_templates、notification_preferences、notification_deliveries、channel_health、alert_incidents；audit_retention_policies、audit_archive_runs/items、audit_logs.archived_at/archive_run_id；backup_runs、restore_drills、maintenance_windows；report_exports；权限 13 项（analytics/targets/thresholds/followups/config/alerts/audit export-archive/backup/maintenance/settings）与角色默认 | additive；重复执行幂等；**最后一个 V1 迁移**；`system_metadata.schema_version='v1.0'`（010–014 均写 v1.0） | 014 在全新库 + 重复执行均 exit 0；全新库 `schema_version=v1.0`、`system_metadata`、权限/角色默认统计见交付证据 |

### 版本与顺序约定

- **schema_version 统一为 `v1.0`**：010–014 每个文件末尾都 upsert `system_metadata(schema_version='v1.0')`；最后一个迁移是 `014_v1_intelligence_ops.sql`。
- **readiness / db.test.ts 的配套修改（由 Lead 统一完成，架构交付未改业务源码）**：
  - `apps/api/src/db/readiness.ts`：`EXPECTED_SCHEMA_VERSION = 'v1.0'`，`REQUIRED_MIGRATION = '014_v1_intelligence_ops.sql'`。
  - `apps/api/tests/integration/db.test.ts`：期望迁移清单追加 010–014（共 14 项）、`migrations.rowCount === 14`、`schema_version === 'v1.0'`；drift 测试中临时目录的基线迁移拷贝仍按原逻辑保留 001–009，如需覆盖 010–014 需一并复制并保持只读校验。
  - 其他既有集成测试（`authRbac`、`catalogInventory`、`orderConfirmation`、`orderNumberCompatibility`）在全新库上会执行 001–014；本次仅新增表/列/权限/函数，未修改既有角色权限的撤销项，理论上保持通过，但其中 `docs/v1/MIGRATIONS.md` 与 DB 断言需按上述更新。**实际 `api:test`/`api:test:db` 证据由 Lead/QA 在集成后给出；本架构交付只做了隔离 PostgreSQL 演练。**
- **provision-runtime-role.ts 授权**：本任务不改 provision 脚本；每张新表/列/函数必须在部署前由 Lead 按 [`docs/v1/V1_ARCHITECTURE.md`](V1_ARCHITECTURE.md) §12「运行时授权清单」授权（无 DELETE、无 DDL、无 reserved 直接写；函数 EXECUTE 单独 GRANT，且 `REVOKE ALL FROM PUBLIC` 已在迁移内执行）。
- **演练环境**：临时隔离容器 `akdv1-arch-sqlcheck`（postgres:16.4-alpine，无端口映射、无宿主机卷、会话结束即删除），不接触 8087/8088、队友隔离库或真实业务数据；所有演练脚本在事务中 `ROLLBACK`。
- **校验和（SHA-256，交付时点；任何后续改动须重新计算并更新本表）**：
  - `010_v1_catalog.sql`：`2b164e9a1612c573fc1377c55ff15965291ca62c8fae0db11ecc3095a9e4a8a1`
  - `011_v1_commercial.sql`：`2e3acb6d48671546a211afcd0193f8b985e6728de0b4014e4b411f28ce881e37`
  - `012_v1_finance.sql`：`c82f34fcf0dfcd95c04ee69c1a40b79b6eab99d935fcf4640550231843f47393`
  - `013_v1_fulfillment.sql`：`4caf9b1c2e79bd83564ce8ad25add0b4a4f466f81ffa7d639188280e47b04ec8`
  - `014_v1_intelligence_ops.sql`：`b440616aab0e0af764e8a2f45f408497562df68d33d2839379fe5c87f5e35209`
- **降级/回滚**：优先恢复兼容应用或前向修复；已应用迁移保留。013 的 `aoking_release_inventory` 同签名替换对旧应用镜像向后兼容（V1 表为空时守卫恒通过）；009 及以前的历史文件不具幂等重放性（007–009 重复执行会因既有列/约束报错），只能用 `schema_migrations` 跳过，不得手工重放。新增表默认无 DROP/TRUNCATE 路径。
- **权限/审计最小化**：运行时角色默认无 DELETE；唯一 DELETE 例外为 5 张纯翻译表、`promotion_skus`、`packing_carton_items`（草稿装箱行）与 RBAC 的 `internal_user_roles`/`internal_user_permissions`（现有表，仅加 INSERT/DELETE）；`audit_logs` 仍仅 INSERT/SELECT（归档标记由维护角色写入）；`inventory_balances.reserved`、`inventory_correction_requests.executed_*` 等不可由 runtime 直接 UPDATE；归档/清理与恢复使用独立维护角色/CLI，不在 runtime 授权内。完整授权 SQL 与实测核对见 V1_ARCHITECTURE.md §13。
