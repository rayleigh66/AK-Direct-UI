# AOKING Direct V1.0 · V1 架构契约

版本：1.0（Engineering Contract） · 2026-12-15 · 架构师（task-2）交付
分支：`feat/aoking-direct-v1-complete`（基线 `9174d31`，V1 增量契约首次落盘）
权威顺序：`01_Frozen_Business_Rules.md`（业务规则）→ `02_Master_Development_Spec.md` → 本文件（V1 数据/权限/接口/事务/安全契约）→ `ADR.md`（工程决策）。本文件的技术选择不扩大业务授权；与冻结规则冲突时以冻结规则为准。未决历史细节标 **LEGACY-VERIFY**，按保守默认阻断并留待 Owner 确认。

配套交付：
- 迁移：`apps/api/migrations/010_v1_catalog.sql`、`011_v1_commercial.sql`、`012_v1_finance.sql`、`013_v1_fulfillment.sql`、`014_v1_intelligence_ops.sql`（只追加；001–009 未改）。
- `docs/v1/MIGRATIONS.md`（迁移清单/校验和/幂等/回滚与演练）、`docs/v1/ADR.md`（ADR-V1-01…11）。
- 上游模块契约：`apps/api/src/pricing/engine.ts` + `docs/v1/PRICING_ENGINE.md`（backend-core）；`apps/api/src/notifications/{outboxPolicy,security,messages}.ts`（backend-intel）。

本文件面向 4 个后端小组（backend-core、backend-ops、backend-intel）与 Lead/QA/Security，给出可直接实现的具体表名、列名、枚举、约束、函数签名、权限 key、路由、事务边界与不变量。

---

## 0. 约定与阅读顺序

- **金额**：一律 USD 整数分（`*_cents bigint/integer`），禁止浮点；舍入仅按 §7 引擎规则。**数量**：整数（≥1；SKU 下单 ≥10 沿用 004/005）。**时间**：`timestamptz` UTC 存储、DB 时钟（`now()`/`clock_timestamp()`）判定；业务日界沿用订单号时区配置，不用客户语言/浏览器时区。**主键**：业务资源 `uuid`（应用生成 `randomUUID()`；账本/事件可用 `gen_random_uuid()`）；分类/权限/角色为 `text`。
- **状态词表**：新 outbox/delivery 用小写；订单/财务/库存/履约维度用大写枚举（与既有 `orders.status` 一致）。所有枚举在 DB CHECK 中固化，应用不得写入表外值。
- **只追加**：新表默认 `SELECT/INSERT`（或列级 UPDATE）；无 runtime DELETE 的表见 §13。所有历史/流水/事件表只 INSERT，不 UPDATE/DELETE。唯一允许 DELETE 的新表：5 张纯翻译表与 `promotion_skus`、`packing_carton_items`（理由与授权见 §13）。
- **真实后端**：V1 全部能力由 PostgreSQL + Express 真实实现；外部通道（企微/邮件/WS/备份）缺真实凭据时保持 `disabled`、fail-closed，不以 Mock 冒充；`Owner/Environment gate pending` 项见 §15。
- **入口**：`app.ts`、`provision-runtime-role.ts`、`readiness.ts`、既有测试由 Lead 统一集成/更新；本文件 §13 给出授权清单，§14 给出 P03–P40 映射。迁移已通过隔离 PostgreSQL 16.4 演练（见 MIGRATIONS.md）。

---

## 1. 范围、迁移归属与任务分工

### 1.1 五个迁移的领域归属

| 迁移 | 覆盖任务 | 领域 | 关键跨域键（供其他模块读取） |
|---|---|---|---|
| `010_v1_catalog.sql` | P03–P08 | 商品/SKU 多语言、包装报关默认+SKU 覆盖、图片工作台/历史、产品导入、发布与字段历史、人工库存/盘亏/SKU 冻结、目录与库存权限拆分 | `products(id, product_code)`、`product_skus(id, sku_code, floor_price_cents/status)`、`product_images(id)`、`inventory_sku_freezes(sku_id,status)`、`inventory_discrepancies(id)`、`product_import_batches(id)` |
| `011_v1_commercial.sql` | P09–P17 | 2FA/恢复码/step-up、员工与权限、客户账户申请/审批/归属历史、订单逻辑删除、底价/历史/例外、客户等级与迁移、促销、价格引擎快照/审批扩展、站内消息/outbox、审计扩展、通用幂等 | `customer_tiers(id)`、`promotions(id)`、`floor_price_exceptions(id)`、`order_pricing_snapshots(id)`、`order_plan_*`、`step_up_challenges(id)`、`domain_outbox(id)`、`notifications(id)`、`v1_action_idempotency` |
| `012_v1_finance.sql` | P18–P23 | 收款凭证/分配、手续费审批、整单核销、退款申请/执行、冲销、财务抽查/异常/风险冻结、采购台账、业绩台账、线下采购审批、财务事件 | `orders.financial_state/risk_state`、`order_settlements(id)`、`receipts(id)`、`receipt_allocations(id)`、`refund_requests(id)`、`refund_executions(id)`、`finance_reversals(id)`、`purchase_ledger`、`sales_performance_ledger`、`order_risk_freezes` |
| `013_v1_fulfillment.sql` | P24–P29 | 分仓出库/装箱/单据模板与版本/订单单据/物流/签收证据/售后事件与责任/库存更正请求-执行；3 个 SECURITY DEFINER 函数 | `orders.inventory_state/fulfillment_state`、`shipment_dispatches(id)`、`shipment_dispatch_ledger`、`order_documents(id)`、`after_sales_cases(id)`、`inventory_correction_requests(id)`、`inventory_correction_ledger`、`aoking_dispatch_inventory`、`aoking_apply_inventory_correction`、`aoking_release_inventory` |
| `014_v1_intelligence_ops.sql` | P30–P38 | 销售目标、跟进/备注、阈值、系统设置、Webhook/WS/邮件渠道与投递、告警事件、审计归档、备份/恢复/维护元数据、报告导出幂等 | `threshold_settings`、`notification_channels(id)`、`notification_deliveries(id)`、`alert_incidents(id)`、`report_exports(id)`、`audit_archive_runs(id)`、`backup_runs(id)`、`maintenance_windows(id)` |

### 1.2 P03–P40 模块与归属（详见 §14）

- **backend-core**：P03–P07、P12–P15（catalog/media/productImports/inventory/pricing/tiers/promotions 服务与路由；价格引擎已交付）。
- **backend-ops**：P09–P11、P18–P29（security/RBAC/accounts、finance、fulfillment、afterSales、库存更正接口；函数调用封装）。
- **backend-intel**：P16、P30–P38（notifications/outbox/worker、analytics/targets/followups、webhook/WS/email、alerts、audit/ops/exports）。
- **前端**：frontend-admin（P03–P07、P12–P15 与 Drawer 外壳）、frontend-ops（P18–P38）。
- **共享文件仅 Lead 修改**：`app.ts` 路由挂载、`provision-runtime-role.ts`、`readiness.ts`、`package.json`、迁移编号、`db.test.ts` 期望清单。
- P08 以 UI 外壳/回归为主，无独立 DDL；P17/P23/P29 含跨域并发与回归专项；P32 快速订货复用 004/005/011/015 契约（无新表）；P37–P40 为运维/发布/外部验收门禁（仅元数据与配置，不伪造执行）。

---

## 2. 架构总览与模块边界

```
浏览器（Real-only React）
   │ HTTPS + Secure HttpOnly cookie + CSRF
   ▼
Caddy → Express /api/{auth,admin,sales,customer,orders,cart,catalog,companies,media,notifications}
   ├─ auth/security：password+TOTP、session(mfa_pending)、step-up、RBAC
   ├─ backend-core：catalog / media / productImports / inventory / pricing / tiers / promotions
   ├─ backend-ops：accounts / finance / fulfillment / afterSales / corrections（调用原子 SQL 函数）
   ├─ backend-intel：notifications/outbox worker + analytics/targets/followups + alerts + ops
   └─ 全部写入：同事务 → 业务表 + 追加账本/事件 + audit_logs + domain_outbox
                                                    │
                    ┌───────────────────────────────┴─────────────────────────────┐
                    ▼                                                             ▼
       PostgreSQL（owner 迁移；runtime 最小权限）                持久化 Worker（独立进程，runtime 或专用 worker 角色）
       - 001–014 schema；无 runtime DDL/DELETE；              - 消费 domain_outbox / order_notifications
       - 库存 reserved 只由函数改；                           - 解析当前收件人→notifications/notification_deliveries
       - 价格/财务/履约/售后账本 append-only                  - WeCom Webhook / WS / SMTP（allowlist+加密凭据）
                                                              - 告警、备份/归档/文件生成；失败重试/死信/uncertain
```

**边界规则**：
1. **所有权**：每个领域表只由其模块服务写入；跨域只读对方表或调用对方服务/函数（如 finance 读 reservation，fulfillment 读 order/finance 状态，intel 读全部聚合）。跨域写必须经本模块公开 service 函数，不直接改对方表。
2. **订单中心**：`orders` 的 `status` 与四个维度由各域在各自事务内更新相应列；任何跨域事务以订单为聚合根加锁，写 `order_status_history`/`order_finance_events`/`order_fulfillment_events` 与 `domain_outbox`。
3. **原子性**：所有"状态变化+账本+审计+outbox"在一个 DB 事务内；外部调用（企微/邮件/WS/文件存储）一律在事务外由 worker 执行。
4. **读模型**：客户 DTO 与内部 DTO 分离（`dto` 层）；客户只读公开字段；内部导出/搜索/附件/深链接与详情共用同一 scope 校验函数。
5. **错误语义**：403 仅表示已认证但无权限/越权动作；跨租户/非当前归属对象一律 404（不泄露存在性）；版本/状态/幂等冲突 409；校验失败 400；限流 429；错误体沿用 `{error:{code,message},...}` 且不泄露内部 SQL/堆栈/连接串。

---

## 3. 权限 key 与角色授权策略

### 3.1 解析规则

- 权限 = `internal_user_roles → role_permissions` ∪ `internal_user_permissions`（现有 `loadInternalAccess`，实时读 DB，不缓存到前端）。
- 角色：`admin`（最高管理员）、`business_admin`（业务经理/业务管理员，同一角色，R02-Q01）、`sales`（业务员）、`customer`（客户会话固定 `customer.self`）；保留 `sales_writer`（仅 `sales.write`）与 `auditor`（`audit.read`、`catalog.read`）技术角色，不扩大不撤销。
- 路由中间件只做粗粒度 `requirePermission`；**服务层在事务内**再次校验：当前会话/账号/公司状态 + 权限 + 对象归属/数据范围（参考现有 `assertCurrentSession`、`lockOrderForCurrentSalesWrite`），防止请求开始后权限/归属被撤销。
- **数据范围**：不信任前端传入的 userId/role/companyId。内部：admin 全部；business_admin 业务全部（`orders.read_all`/`customers.read_all`）；sales 仅 `customer_companies.assigned_sales_user_id = auth.user.id` 的当前归属（新建客户时归属自己）；`customers.profile.write` 对 sales 允许"当前负责或新建"；无归属关系返回 404。客户：`company_id` 只取自 session。
- **admin 代操作（R02-Q08）**：`orders.operate_on_behalf`（默认仅 admin）允许对任意订单执行销售写/确认/发货/物流/单据等操作；必须提供 `reason`，写 `audit_logs.privileged=true, on_behalf_of_user_id=<当前业务员或订单归属>, reason`；**不能**代客户接受方案/确认收货、不能绕过金额/库存/状态/签收/凭证/租户约束。admin 不默认持 `sales.write`（保持 4B-02 规则与测试）；旧 `/api/sales/companies/:id/acknowledge` 仍只认 `sales.write`。
- **admin-only 可授予集合**（`rbac.manage` 授予 API 必须拒绝授予非 admin 主体；否则 409 `admin_only_permission`/403）：`rbac.manage`、`security.manage`、`orders.operate_on_behalf`、`pricing.exception.approve`、`finance.bank_accounts.manage`、`finance.refund.approve`、`finance.reversal.approve`、`finance.review`、`fulfillment.template.manage`、`thresholds.finance_security.manage`、`notifications.config.manage`、`alerts.manage`、`audit.export`、`audit.archive.manage`、`ops.backup.manage`、`ops.maintenance.manage`、`settings.manage`。
- **权限变更**（`rbac.manage` + step-up）：写 `access_change_history`、审计、撤销目标用户全部会话、通知目标用户与 admin；角色基线与 `role_permissions` 仅由迁移/Owner 变更（runtime 不授予 `role_permissions` 写权限），避免无提示扩大旧权限。

### 3.2 权限目录（默认角色）

图例：**✓** 迁移默认授予；**I** 可按需独立授予（非默认；由 admin 通过 `rbac.manage`）；**A** 仅 admin 可持（不可授予非 admin）；**—** 无默认。所有 key 仍需服务层数据范围校验。

| key | 域 | admin | business_admin | sales | 说明 / 约束 |
|---|---|---|---|---|---|
| `companies.manage`（旧） | 客户 | ✓ | — | — | 保留 4B admin 客户公司管理接口 |
| `accounts.manage`（旧） | 客户 | ✓ | — | — | 保留 4B 直接开客户账户接口 |
| `brands.manage`（旧） | 客户 | ✓ | — | — | 品牌授权 |
| `catalog.manage`（旧） | 商品 | ✓ | — | — | 旧复合目录写接口（admin 兼容） |
| `inventory.manage`（旧） | 库存 | ✓ | — | — | 仓库配置/旧库存管理（admin 兼容） |
| `promotions.manage`（旧；V1 增经理默认） | 商业 | ✓ | ✓ | — | 促销配置（R04-Q07） |
| `audit.read`（旧） | 审计 | ✓ | — | — | auditor 也持 |
| `sales.read_assigned`（旧） | 订单 | — | — | ✓ | 当前归属客户读 |
| `sales.read_all`（旧；V1 增经理默认） | 订单/客户 | ✓ | ✓ | — | 旧 4B admin 端读全量；与新 `orders.read_all`/`customers.read_all` 并存 |
| `sales.write`（旧） | 订单 | — | — | ✓ | sales 默认；sales_writer 也持；**admin 不持** |
| `catalog.read`（旧；V1 增经理） | 商品 | ✓ | ✓ | ✓ | auditor 也持 |
| `inventory.read`（旧；V1 增经理） | 库存 | ✓ | ✓ | ✓ | 读库存/仓库/冻结/差异 |
| `orders.approve_price`（旧；V1 增 admin） | 订单审批 | ✓ | ✓ | — | 普通改价审批；BELOW_FLOOR 不认此 key |
| `orders.approve_extension`（旧；V1 增 admin） | 订单审批 | ✓ | ✓ | — | 预留延期/超期扫描 |
| `orders.approve_release`（旧；V1 增 admin） | 订单审批 | ✓ | ✓ | — | 未付款取消/整单释放 |
| `orders.manage_confirmers`（旧） | 订单 | ✓ | ✓ | — | 采购确认授权实例 |
| `catalog.write` | 商品 | ✓ | I | I | 产品/SKU 内容、包装报关、翻译、导入（不发布、不改价除非另有 `pricing.base.write`） |
| `media.write` | 商品 | ✓ | I | I | 图片工作台上传/匹配/确认/排序/移除 |
| `catalog.publish` | 商品 | ✓ | I | I | 发布/取消发布（R02-Q03） |
| `pricing.base.write` | 商业 | ✓ | ✓ | I | 基础批发价编辑（含导入价格列）（R04-Q06） |
| `inventory.adjust` | 库存 | ✓ | I | I | 人工库存登记/调整/导入，直写 on_hand/unsellable（R02-Q04） |
| `inventory.discrepancy.manage` | 库存 | ✓ | ✓ | — | 盘亏差异处置/释放 SKU 冻结（R09-Q09） |
| `accounts.manage_sales` | 账户 | ✓ | ✓ | — | 创建/编辑/停用/恢复业务员账户；经理仅限销售账户、不可提权 |
| `rbac.manage` | 安全 | ✓ (A) | — | — | 角色/权限授予撤销（step-up） |
| `security.manage` | 安全 | ✓ (A) | — | — | 2FA/恢复码重置、会话撤销（step-up） |
| `customers.read_all` | 客户 | ✓ | ✓ | — | 全部客户档案/申请/归属历史 |
| `customers.profile.write` | 客户 | ✓ | ✓ | ✓ | 客户档案创建/编辑；sales 仅当前负责或新建 |
| `customers.request` | 客户 | ✓ | ✓ | ✓ | 提交开户申请 |
| `customers.approve` | 客户 | ✓ | ✓ | — | 审批/拒绝开户申请（生成一次性临时密码） |
| `customers.assign` | 客户 | ✓ | ✓ | — | 归属转交（事务内更新+历史+旧通知失效） |
| `customers.suspend` | 客户 | ✓ | ✓ | — | 停用/恢复客户公司/账户（R02-Q05） |
| `orders.read_all` | 订单 | ✓ | ✓ | — | V1 新订单读全量（经理/管理员） |
| `orders.operate_on_behalf` | 订单 | ✓ (A) | — | — | admin 特权代操作（R02-Q08） |
| `orders.delete.request` | 订单 | ✓ | ✓ | ✓ | 申请逻辑删除/归档；manager 申请需 admin 批；sales 仅当前归属 |
| `orders.delete.approve` | 订单 | ✓ | ✓ | — | 批准/执行删除归档；step-up；申请人不得自批（admin 直接执行除外） |
| `pricing.floor.write` | 商业 | ✓ | ✓ | — | 设置/修改 SKU 底价（step-up+admin 通知+历史）（R09-Q04） |
| `pricing.exception.approve` | 商业 | ✓ (A) | — | — | 低价例外与 BELOW_FLOOR 审批（step-up，仅 admin） |
| `pricing.tier.manage` | 商业 | ✓ | ✓ | — | 客户等级创建/编辑/停用/迁移 |
| `notifications.read` | 通知 | ✓ | ✓ | — | 站内铃铛/已读/偏好（本人） |
| `finance.read` | 财务 | ✓ | I | I | 内部财务明细/凭证/核销/退款/异常查看；不含导出 |
| `finance.bank_accounts.manage` | 财务 | ✓ (A) | — | — | 收款银行账户配置 |
| `finance.receipt.write` | 财务 | ✓ | I | I | 录入到账凭证+分配（R05-Q01；sales 仅当前客户） |
| `finance.reconcile` | 财务 | ✓ | I | I | 整单核销/应用已批手续费/执行已批冲销（R02-Q07 经理无默认） |
| `finance.fee.approve` | 财务 | ✓ | ✓ | — | 手续费差额审批（R05-Q03） |
| `finance.refund.request` | 财务 | ✓ | ✓ | ✓ | 退款申请（goods/overpayment） |
| `finance.refund.approve` | 财务 | ✓ (A) | — | — | 退款审批（step-up，仅 admin） |
| `finance.refund.execute` | 财务 | ✓ | I | I | 登记实际退款凭证（step-up；仅已批申请） |
| `finance.reversal.approve` | 财务 | ✓ (A) | — | — | 冲销审批（step-up，仅 admin） |
| `finance.export` | 财务 | ✓ | I | I | 财务明细/对账导出（R05-Q10；独立于核销） |
| `finance.review` | 财务 | ✓ (A) | — | — | 核销后抽查、异常/冻结处置（R05-Q07/Q08） |
| `offline_purchase.request` | 商业 | ✓ | ✓ | ✓ | 线下采购申请（sales 归属当前客户/本人） |
| `offline_purchase.approve` | 商业 | ✓ | ✓ | — | 线下采购核实审批（R04-Q05） |
| `fulfillment.dispatch` | 履约 | ✓ | I | I | 实际出库扣减（R06-Q01 独立授权；sales 当前归属） |
| `fulfillment.pack` | 履约 | ✓ | I | ✓ | 装箱/箱内明细维护；sales 当前归属 |
| `fulfillment.document.write` | 履约 | ✓ | I | ✓ | PI/CI/PL 生成/出具/公开；sales 当前归属 |
| `fulfillment.logistics.write` | 履约 | ✓ | I | ✓ | 物流维护/签收证据/完成；sales 当前归属 |
| `fulfillment.template.manage` | 履约 | ✓ (A) | — | — | 单据模板/版本/必需单据规则（R06-Q11） |
| `fulfillment.defaults.manage` | 履约 | ✓ | ✓ | — | 单据业务默认资料（R06-Q11） |
| `inventory.correction.request` | 履约/库存 | ✓ | ✓ | ✓ | 出库/库存/售后更正申请（R09-Q10） |
| `inventory.correction.approve` | 履约/库存 | ✓ | ✓ | — | 更正审批（经理） |
| `inventory.correction.execute` | 履约/库存 | ✓ | I | I | 更正执行（独立授权库存人员；R09-Q10） |
| `after_sales.register` | 售后 | ✓ | ✓ | ✓ | 售后登记（sales 当前归属；客户经客户端口登记） |
| `after_sales.liability.confirm` | 售后 | ✓ | ✓ | — | 责任认定（R07-Q07） |
| `analytics.read` | 经营 | ✓ | ✓ | ✓ | 看板/排名/下钻；sales 仅本人+团队排名，不可看他人客户/订单明细（R07-Q03） |
| `analytics.export` | 经营 | ✓ | ✓ | ✓ | 经营/售后导出；sales 仅本人业务数据（R07-Q10） |
| `targets.manage` | 经营 | ✓ | ✓ | — | 月/季/年销售目标（R07-Q04） |
| `thresholds.business.manage` | 经营 | ✓ | ✓ | — | SALES/INVENTORY/CUSTOMER/FULFILLMENT/PRICING 阈值与默认时限 |
| `thresholds.finance_security.manage` | 经营/安全 | ✓ (A) | — | — | FINANCE/SECURITY/OPS 阈值（R07-Q11） |
| `followups.write` | 经营 | ✓ | ✓ | ✓ | 跟进/内部与客户可见备注及历史（sales 当前归属） |
| `notifications.config.manage` | 通知 | ✓ (A) | — | — | 渠道/模板/企微映射配置；测试发送 step-up |
| `alerts.manage` | 告警 | ✓ (A) | — | — | 告警事件处置、测试、告警通道（R08-Q11/S01） |
| `audit.export` | 审计 | ✓ (A) | — | — | 审计导出（admin 默认；auditor 仅 `audit.read`） |
| `audit.archive.manage` | 审计 | ✓ (A) | — | — | 审计加密归档任务（R08-Q07） |
| `ops.backup.manage` | 运维 | ✓ (A) | — | — | 备份/恢复演练元数据（R08-Q06） |
| `ops.maintenance.manage` | 运维 | ✓ (A) | — | — | 重大维护/恢复窗口审批与控制（R08-Q08；step-up） |
| `settings.manage` | 运维 | ✓ (A) | — | — | 非密系统设置 |

> 默认统计（隔离库实测）：admin 74 项、business_admin 37 项、sales 18 项、auditor 2 项、sales_writer 1 项。`auditor`/`sales_writer` 维持既有兼容。经理/业务员需要额外财务、库存、发货、目录写、发布、图片等授权时，由 admin 经 `rbac.manage`+step-up 逐项授予（记录 `access_change_history`，撤销旧会话）。

### 3.3 关键"默认无"清单（AT02/AT18/AT44 依据）

- `business_admin` **不默认**：`sales.write`、`finance.read/receipt.write/reconcile/export/refund.approve/refund.execute/reversal.approve`、`inventory.adjust`、`fulfillment.dispatch`、`catalog.write`/`catalog.publish`/`media.write`、`pricing.exception.approve`、`rbac.manage`、`security.manage`、`orders.operate_on_behalf`、`alerts.manage`、`notifications.config.manage`、`ops.*`、`settings.manage`。
- `sales` **不默认**：`orders.read_all`、任何 `finance.*`、`inventory.adjust`、`fulfillment.dispatch`、`inventory.correction.approve/execute`、`pricing.*` 配置、`catalog.write/publish/media.write`、`after_sales.liability.confirm`、`orders.delete.approve`。
- 客户会话仅 `customer.self`；不因在请求中传 `companyId`/`orderId` 获得跨企业访问。

---

## 4. API 路由面（契约）

约定：所有路由沿用现有响应信封与错误格式；写操作要求 CSRF 双提交（`requireCsrfForUnsafeMethods`）；设置 `Cache-Control: no-store`；写接口接受 `idempotencyKey`（8–128）+ 需要的 `expectedVersion`/`expectedRevision`；高风险接口接受 `stepUpToken`（或 `stepUpChallengeId` + token）。**既有路由保留并服务 4B 回归**；V1 新增路由/或给既有路由加细粒度权限时必须保持"旧 admin key 不绕过新限制"（例如旧 `/api/admin/catalog/products/:id/publish` 改由 `catalog.publish` 守卫；admin 同时持 `catalog.manage` 与 `catalog.publish`，旧测试不受影响）。下表为逻辑端点（同 handler 可按前缀挂载 `/api/admin` 与 `/api/sales`，数据范围由权限+归属决定）。

### 4.1 认证与安全（`/api/auth`，`/api/admin/security`，`/api/admin/access`，`/api/admin/sales-users`）

| 方法/路径 | 权限 | 说明 / 事务与安全 |
|---|---|---|
| 既有 `POST /login`、`GET /session`、`POST /logout`、`GET /csrf`、`POST /dismiss-password-reminder`、`PUT /locale`、`POST /change-password` | 会话/CSRF | 保留；登录按 §12 流程改为：密码成功→若需/已启 MFA 则 `mfa_pending=true` 会话仅可访问 MFA 接口；密码策略按是否启用 2FA 采用 12/15 位；改密成功撤销旧会话并清首登提醒 |
| `POST /api/auth/mfa/enroll/start` | 会话（pending 允许） | 生成 TOTP secret（`SECURITY_ENCRYPTION_KEY` 加密存 `mfa_enrollments`，PENDING），返回 otpauth URI/二维码；同一用户仅一 PENDING/ACTIVE |
| `POST /api/auth/mfa/enroll/verify` | 会话（pending 允许） | 校验 TOTP（`last_used_step < step` 原子更新）→ ACTIVE + `auth_sessions.mfa_verified_at`、`mfa_pending=false`；返回恢复码（仅此一次，明文只在响应；哈希入库） |
| `POST /api/auth/mfa/verify` | 会话（pending） | 登录第二因素；TOTP 或未用恢复码；失败计入 `login_attempts` 限流键 `mfa:<userId>`；成功清 pending |
| `POST /api/auth/mfa/recover` | 会话（pending） | 消耗一次性恢复码（`used_at` 原子）；标记需重绑 TOTP；撤销其他会话；审计+通知 |
| `POST /api/auth/mfa/recovery-codes/regenerate` | 已验 MFA + step-up | 新批次；旧未用码 `revoked_at`；明文仅返回一次 |
| `POST /api/auth/mfa/disable` | 客户本人 + 已验 MFA + 密码/TOTP | 仅客户可自愿关闭；关闭后密码策略转为 ≥15 位；内部禁止自助关闭（返回 403 `internal_mfa_required`） |
| `POST /api/auth/step-up` | 已登录内部用户 | 校验密码+TOTP（+会话状态），绑定 purpose + canonical `actionDigest`；插入 `step_up_challenges(ACTIVE, expires_at=now()+ttl)` 返回 `stepUpChallengeId`+`stepUpToken`；`actionDigest = sha256(canonicalJSON({purpose, target..., params}))`。敏感操作接口在业务事务内 `FOR UPDATE` 校验并置 CONSUMED（重放/过期/跨账号/跨操作失败 401 `step_up_required`/`step_up_invalid`） |
| `GET /api/admin/access/roles`、`GET /api/admin/access/permissions` | `rbac.manage` | 角色/权限目录与默认映射（只读） |
| `PUT /api/admin/access/users/:userId/roles` | `rbac.manage` + step-up | 替换角色集（不允许授予 admin 以外主体 admin-only key；拒绝越权/自提权）；`access_change_history`、撤销目标会话、审计、通知；禁止修改自己的 admin 角色？允许但需 banner/审计；不得移除最后一个 admin（409 `last_admin_protected`） |
| `PUT /api/admin/access/users/:userId/permissions` | `rbac.manage` + step-up | 直接权限授予/撤销；同事务历史、撤销会话、审计、outbox |
| `GET /api/admin/access/history` | `rbac.manage` | 访问变更历史 |
| `GET /api/admin/sales-users` | `accounts.manage_sales` 或 `orders.read_all` | 业务员列表（旧 admin 路由保留） |
| `POST /api/admin/sales-users` | `accounts.manage_sales` | 创建业务员（默认角色 `sales`；不得创建 admin/business_admin/auditor/sales_writer；一次性初始密码仅返回一次；`must_change_password=true`；通知 admin） |
| `PATCH /api/admin/sales-users/:id` | `accounts.manage_sales` | 编辑姓名/邮箱；不得修改 admin/经理/技术角色账户（manager 越权→403/404） |
| `POST /api/admin/sales-users/:id/status` | `accounts.manage_sales` | 停用/恢复（仅 sales 角色账户）；停用撤销会话、取消待发通知；恢复不复活旧会话；审计 |
| `GET /api/admin/security/users/:id` | `security.manage` | 安全视图：MFA 状态、活动会话、可用恢复方式（不返回密文） |
| `POST /api/admin/security/users/:id/mfa-reset` | `security.manage` + step-up | 核实身份后重置：REVOKE 旧 enrollment、撤销全部会话、强制重绑、审计+通知；admin 自身全失按 R09-Q14 CLI 流程（不在 web） |
| `POST /api/admin/security/users/:id/sessions/revoke` | `security.manage` + step-up | 强制下线（可全部或指定会话）；写 `revoked_reason`、审计 |

### 4.2 客户档案、账户申请、归属与停用（`/api/sales/customers`，`/api/admin/customers`）

| 方法/路径 | 权限 | 说明 |
|---|---|---|
| `GET /api/sales/customers`、`GET /api/sales/customers/:companyId` | `customers.profile.write` 或 `customers.read_all` | sales 仅当前归属；经理/admin 全部；客户 404 不泄露 |
| `POST /api/sales/customers` | `customers.profile.write` | 创建客户档案（公司代码 `C######` 由现有规则生成；建后归属当前 sales；manager/admin 可指定归属；写 `customer_companies`、`sales_assignment_history`（prev NULL）、审计） |
| `PATCH /api/sales/customers/:companyId` | `customers.profile.write` + scope | 编辑档案（不直接改归属/状态；归属走 assign、状态走 suspend） |
| `POST /api/sales/customer-account-requests` | `customers.request` | 开户申请：`company_id/account_letter/contact/note`；同公司+字母仅一 PENDING；manager/admin 可代提；写 `customer_account_requests(PENDING)`、outbox 通知审批人 |
| `GET /api/sales/customer-account-requests` | `customers.request` / `customers.read_all` | sales 仅本公司；经理/admin 全部 |
| `GET /api/admin/account-requests` | `customers.approve` | 待审批队列（含拒绝记录）；分页/状态筛选 |
| `POST /api/admin/account-requests/:id/decision` | `customers.approve` | `APPROVED`：同事务校验公司/字母、创建 `customer_users`（一次性随机临时密码，仅响应返回，不落库）、回填 request、`credential_issued_at`、审计+outbox；`REJECTED`：必须 `decision_note`，可修改后以 `resubmitted_from_request_id` 新申请重提；申请人/审批人记录；manager 不能越权创建 admin 类账户（不适用） |
| `GET /api/admin/customer-companies/:companyId/assignment-history` | `customers.read_all` | `sales_assignment_history` |
| `PATCH /api/admin/customer-companies/:companyId/assignment` | `customers.assign` | 事务：锁 company→更新 `assigned_sales_user_id`→写 history→取消旧业务员待发通知（`order_notifications` + 待投递 outbox/delivery 复核）→审计+outbox 通知新旧业务员；历史业绩归属不变；`customers.assign` 也可由经理执行（R02 表） |
| `POST /api/admin/customer-companies/:companyId/status` | `customers.suspend` | 停用/恢复公司：停用撤销该公司全部 `auth_sessions`、阻断新增交易/登录；已确认订单由后台继续受控履约；恢复不默认恢复客户访问（需重新登录）；审计 |
| `POST /api/admin/customer-accounts/:customerUserId/status` | `customers.suspend` | 停用/恢复单个客户账户（撤销该账户会话）；`status_changed_*`、`status_reason` 记录；审计 |
| 既有 `/api/admin/companies*`、`/api/admin/customers/:id/status`、`/api/sales/companies*` | 旧 key | 保留 admin/旧路径兼容；新流程走上述粒度权限，旧路由不得绕过（例如停用必须同时满足新校验） |

### 4.3 商品、图片、导入与发布（`/api/admin/catalog`，`/api/sales/catalog` 只读，`/api/catalog` 客户只读）

| 方法/路径 | 权限 | 说明 |
|---|---|---|
| 既有 `GET /api/admin/catalog/{brands,products,products/:id,series,tags}` | `catalog.read` | 增补多语言/包装/图片历史投影；manager 已获 `catalog.read` |
| `POST/PATCH /api/admin/catalog/products*` | `catalog.write` | 内容字段（含 `style`、翻译、包装默认）；**任何含 `basePriceCents`/价格列的写请求必须另持 `pricing.base.write`**，否则 403 `pricing_permission_required`；不再用 `catalog.manage` 放行非 admin |
| `PUT /api/admin/catalog/products/:id/translations`、`PUT /api/admin/catalog/skus/:id/translations`、`PUT /api/admin/catalog/{series,tags,categories}/:id/translations` | `catalog.write` | Upsert 四语言；`DELETE /translations/:locale` 取消该语言（唯一允许 DELETE 的翻译行）；变更写 `catalog_change_events` + 审计 |
| `PUT /api/admin/catalog/products/:id/packaging`、`PUT /api/admin/catalog/skus/:id/packaging`；`GET .../packaging/effective` | `catalog.write` | 产品默认 + SKU 覆盖（NULL=继承、''=显式清空、`{}`=显式空对象）；生效值 = 覆盖非 NULL 字段→默认→空；写 `catalog_change_events`/`pricing_policy_versions`（如涉及） |
| `POST /api/admin/catalog/products/:id/publish`、`/unpublish` | `catalog.publish`（旧 `catalog.manage` 仅作 admin 兼容） | 发布事务锁 product+SKU+images：校验字段、至少主图、**每个 `sellable_status='active'` 的 SKU 均绑定未移除颜色图**、包装/报关必填按配置；写 `catalog_change_events`/审计/outbox；不满足→409 `publish_requirements_unmet`（列出原因）；取消发布沿用现有待确认订单影响摘要（R09-Q03），有锁定的仓库/产品停用规则沿用 4B-05；不能借导入发布 |
| `POST /api/admin/catalog/skus`、`PATCH /api/admin/catalog/skus/:id` | 内容：`catalog.write`；改 `basePriceCents`：`pricing.base.write` | 拆分为两个服务校验；基础价变更写 `sku_price_history` + `catalog_change_events` + 审计；被停用/有锁定/历史成交不变；禁止删除 |
| `POST /api/admin/catalog/products/:id/images`、`PATCH .../images/order`、`PUT .../images/:imageId/primary`、`DELETE .../images/:imageId` | `media.write`（旧的 `catalog.manage` 仅 admin 兼容） | 4MB/jpeg,png,webp、随机存储名、sha256；删除=软删 `removed_at` 保留历史引用；写 `product_image_history` + `catalog_change_events`；发布后删除最后主图/颜色图需按发布条件处理（允许删除但产品发布状态校验失败；实现按 4B 既有 unpublish/校验语义） |
| `POST /api/admin/catalog/media/batches`、`POST /api/admin/catalog/media/batches/:id/items`（raw 上传/粘贴）、`POST /:id/match`、`GET /:id`、`POST /api/admin/catalog/media/items/:itemId/confirm`、`POST /api/admin/catalog/media/items/:itemId/reject` | `media.write` | 批次+条目；文件名匹配款号/SKU 仅填 `match_kind/suggested_*`，**必须人工 confirm 才 BOUND**（写 `product_images`、可选绑定 SKU 颜色图、`product_image_history`、`media_upload_items` 状态）；拒绝/跳过状态；路径穿越/重复存储名/恶意 MIME 拒绝 |
| `POST /api/admin/catalog/product-imports/preview`（CSV/XLSX 解析/或已解析行）、`GET /api/admin/catalog/product-imports/:batchId`、`POST /:batchId/commit`、`POST /:batchId/cancel` | `catalog.write`；若含价格列/价格变更另需 `pricing.base.write` | 服务端保存预览+版本+行级 diff（`product_import_batches/rows`）；限制 2000 行/体积；拒绝公式执行与 CSV 注入；`preview_expires_at`；commit 单事务：锁批次→校验权限/过期/行版本→应用（新=草稿；已发布保持发布且全量校验否则整批拒绝；不可发布/删除/改底价/改预留）→`catalog_change_events`/`sku_price_history`→`product_import_commit_results`；重复 commit 返回原结果；不同 digest 同 key→409 `idempotency_conflict` |
| `GET /api/admin/catalog/products/:id/history`、`/skus/:id/history` | `catalog.read` | `catalog_change_events`、`product_image_history`、`sku_price_history`、`sku_floor_price_history` 合并投影 |

### 4.4 库存、盘亏、冻结与更正（`/api/admin/inventory`，`/api/sales/inventory`）

| 方法/路径 | 权限 | 说明 |
|---|---|---|
| 既有 `GET /api/admin/inventory`、`/warehouses`、`GET /api/sales/inventory`、`/warehouses` | `inventory.read`（仓库写仍 `inventory.manage`） | 读库存/冻结状态/可用量；manager 已获 `inventory.read` |
| `POST /api/admin/inventory/register`、`PATCH /api/admin/inventory/:skuId/:warehouseId`、`POST /inventory/import/{preview,commit}` | `inventory.adjust`（旧 `inventory.manage` 仅 admin 兼容） | 直写 `on_hand`/`unsellable`，永不动 `reserved`；版本校验+幂等；写 `inventory_movements(initial/adjustment/import)`；`reason` 必填；DB 约束保护 `on_hand>=reserved+unsellable`；若盘点数 < reserved 必须走差异/冻结流程而不是调低 on_hand |
| `POST /api/admin/inventory/discrepancies` | `inventory.adjust` | 记录盘点事实：`on_hand_recorded/reserved_recorded/unsellable_recorded/counted_on_hand/shortage_quantity`；`freeze_required = counted < reserved`；同一事务若 `freeze_required` 则插入 ACTIVE `inventory_sku_freezes`（`discrepancy_id` 关联）；写审计+outbox（库存/经理/管理员）；不改 `inventory_balances`、不动预留 |
| `GET /api/admin/inventory/discrepancies`、`GET /api/admin/inventory/sku-freezes` | `inventory.read` | 列表/详情/来源关联 |
| `PATCH /api/admin/inventory/discrepancies/:id/resolve` | `inventory.discrepancy.manage` | 经理/admin 处置：`RESOLVED`（可关联已批准/已执行的 `resolution_correction_id`，或协调补货/授权订单处理说明）或 `DISMISSED`（需理由）；释放 freeze 时写 `inventory_sku_freezes(RELEASED)`+审计+outbox；若仍需下调实物，须经更正执行（`ADJUST_ON_HAND` 与/或 `RELEASE_RESERVED`） |
| `POST /api/admin/inventory/sku-freezes/:id/release` | `inventory.discrepancy.manage` | 单独释放（异常恢复/协调补货完成）；要求对应差异已 RESOLVED 或有明确 admin/经理处置依据；写审计+outbox；不删除冻结记录 |
| `POST /api/admin/inventory/corrections`（及 `/api/sales/inventory/corrections`） | `inventory.correction.request`（sales 当前归属） | 创建 PENDING 请求+行（`request_type`/`order_id`/`discrepancy_id`/`after_sales_case_id`/reason/evidence）；行形状受 DB CHECK 约束；禁止直接改库存；outbox 通知审批人 |
| `GET /api/admin/inventory/corrections`、`GET /:id` | `inventory.read` 或 `inventory.correction.*` | 队列/详情/执行台账 |
| `POST /api/admin/inventory/corrections/:id/decision` | `inventory.correction.approve` | 批准/拒绝；申请人不得自批（admin 亦走审批权限；自批需 `privileged` 记录，默认拒绝 409 `self_approval_forbidden`，admin 例外）；批准后 outbox 通知执行人+admin；不执行库存变更 |
| `POST /api/admin/inventory/corrections/:id/execute` | `inventory.correction.execute` | 调 `aoking_apply_inventory_correction(id, actor)`；仅 APPROVED 且未执行；返回逐行前后值；同事务写审计/outbox/订单维度与事件/差异状态/售后事件（由服务在函数后更新）；幂等键重放返回原结果；错误码映射 §9.6 |

### 4.5 商业定价：底价、例外、等级、促销（`/api/admin/pricing`）

| 方法/路径 | 权限 | 说明 |
|---|---|---|
| `PUT /api/admin/pricing/skus/:skuId/base-price` | `pricing.base.write` | `{basePriceCents, reason?, idempotencyKey}`；锁 SKU；写 `product_skus.base_price_cents` + `sku_price_history` + `pricing_policy_versions` + `catalog_change_events` + 审计；校验 `floor_price_cents <= new base`（若底价高于新基础价→409 `floor_exceeds_base_price`，不自动改底价）；不改历史成交/审批，触发受影响待确认方案重审标记（由 015 计划服务在读取时校验） |
| `PUT /api/admin/pricing/skus/:skuId/floor-price` | `pricing.floor.write` + step-up `FLOOR_PRICE_CHANGE` | `{floorPriceCents|null, reason, stepUpToken, idempotencyKey}`；锁 SKU；校验 `floor<=base`；写 `product_skus.floor_price_cents` + `sku_floor_price_history`（step_up 必填）+ `pricing_policy_versions` + 审计（旧/新值）+ **强制** outbox 通知 admin（`PRICE_FLOOR_CHANGED`，mandatory；payload 含 `actorName/oldPriceUsd/newPriceUsd`）；不重写历史成交/审批，不自动取消已触发审批（禁止降底价取消审批义务） |
| `GET /api/admin/pricing/skus/:skuId/floor-price/history`、`GET /api/admin/pricing/history` | `catalog.read` | 底价/基础价/策略版本历史 |
| `GET/POST /api/admin/pricing/floor-exceptions`；`POST /:id/revoke` | `pricing.exception.approve` + step-up（创建/撤销） | 创建：`{skuId, companyId?, tierId?, promotionId?, allowedMinUnitPriceCents, validFrom, validUntil, reason, stepUpToken}`；校验 allowed_min < 当前 floor、窗口合法、公司/等级/促销存在且归属正确；写 `floor_price_exceptions` + `pricing_policy_versions` + 审计 + outbox；撤销写 `REVOKED` 字段，不删；例外只由 admin 审批 |
| `GET/POST /api/admin/pricing/tiers`；`PATCH /:id`；`POST /:id/deactivate` | `pricing.tier.manage` | 创建/编辑（门槛递增校验、折扣 bp 在策略上限内、`sort_order` 唯一序）；停用：必须 `{replacementTierId, reason}`→单事务锁 tiers→标记旧 tier inactive+replaced_by+disabled_*→`tier_migration_batches`→批量更新 `customer_companies.tier_id` 并为每公司写 `customer_tier_history(TIER_DISABLED_MIGRATION)`→outbox/审计；历史成交/等级金额不改；`customer_tier_history` 记录晋升/降级/退款重算/admin 纠正 |
| `GET/POST /api/admin/pricing/promotions`；`PATCH /:id`；`POST /:id/status` | `promotions.manage` | 创建/编辑：显式 SKU 列表、固定价或比例（恰一）、`starts_at<ends_at`、时区、`tier_stackable`（默认 false）；配置事务锁受影响 SKU→`findPromotionOverlaps` 拒绝重叠（409 `promotion_overlap`）+ 策略上限校验；写 `promotions`/`promotion_skus`/`pricing_policy_versions`/审计；`status`（DRAFT→ACTIVE→DISABLED）；不重写历史提交参考价/审批；过期自动失效由时间窗决定，无需状态迁移 |
| `GET /api/admin/pricing/policy-versions` | `catalog.read` | `pricing_policy_versions` 查询（按 policy_type/id/version） |

### 4.6 订单、逻辑删除与价格审批（沿用 `/api/orders`、`/api/cart`、`/api/sales/orders`、`/api/admin/orders`、`/api/admin/order-approvals` + 新增）

| 方法/路径 | 权限 | 说明 |
|---|---|---|
| 既有 cart/orders/提交/修改/方案/接受/确认/延期/释放/审批路由 | 沿用 4B-05 + 新维度校验 | 保留全部既有语义；V1 接线：提交使用价格引擎并写 `v1_engine` 参考；方案保存写 `order_pricing_snapshots(+lines)`，`pricing_snapshot_id`、`below_floor`、`approval_kind`；确认复核底价/例外/冻结/停用/品牌授权（§7.4）；确认后 `order_reservations.fulfillment_locked_at` 由 012 结算设置（不是确认） |
| `POST /api/sales/orders/:id/delete-requests`（或 `/api/admin/orders/:id/delete-requests`） | `orders.delete.request` + scope（sales 当前归属；manager/admin 全部） | `{requestKind: DELETE|ARCHIVE, reason, idempotencyKey}`；`DELETE` 预校验：当前 CANCELLED、无留存资金（effective goods cash/overpayment=0）、无 ACTIVE 结算、无有效出库、预留 RELEASED/无；`ARCHIVE` 任意状态可申请；写 `order_delete_requests(PENDING, order_status_snapshot)` + outbox（审批人/admin）；请求者可取消 PENDING（`CANCELLED`） |
| `GET /api/admin/order-delete-requests` | `orders.read_all` 或 `orders.delete.approve` | 队列（PENDING/历史） |
| `POST /api/admin/order-delete-requests/:id/decision` | `orders.delete.approve` + step-up `ORDER_DELETE` | 批准/拒绝；申请人不得自批（admin 直接路径除外）；批准仅记录状态，**执行**可在批准事务内完成或单独执行；执行再次锁 order 复验前置条件；`DELETE` 写 `soft_deleted_at/by/reason/request_id`+`order_status_history(SOFT_DELETED, to_status=当前)`+审计+必达 outbox（admin+申请人+当前业务员）；`ARCHIVE` 写 `archived_at/by/reason`+历史事件；不改金额/库存/流水/订单号/单据/业绩；已出库仅 ARCHIVE（DELETE→409 `dispatch_exists`） |
| `POST /api/admin/orders/:id/delete`（admin 直接） | `orders.delete.approve` + step-up `ORDER_DELETE` | admin 免普通审批但必须 step-up+reason+审计+通知；单事务插入 `order_delete_requests(EXECUTED, privileged_direct=true)` 并执行；若需经理审批则走普通流程；`ARCHIVE` 同样支持 |
| `GET /api/admin/orders`、`/api/admin/orders/:id`、`/api/sales/orders`、`/api/sales/orders/:id`、`/api/orders`、`/api/orders/:id` | 相应 read 权限/scope | 默认排除 `soft_deleted_at`/`archived_at`；`includeDeleted=true`/`includeArchived=true` 仅对 `orders.read_all` 或 `orders.delete.approve` 开放（历史只读）；客户永不可见已删/归档；`/api/admin/order-approvals/*` 保持，`price/:id/decision` 对 `BELOW_FLOOR` 审批要求 `pricing.exception.approve`（仅 admin），其余 `orders.approve_price`；审批人可为申请人（沿用 4B 自批语义），但 BELOW_FLOOR 仍只 admin |
| 既有 `/api/admin/orders/:id` 详情 | `orders.read_all`/归属 | 详情聚合各域摘要（只读；不含未授权财务凭证/内部备注） |

### 4.7 财务（`/api/admin/finance`，`/api/sales/finance`，`/api/customer/orders/:id/finance`）

权限说明：`finance.read` 才可看内部财务明细（银行流水号、凭证、内部备注、抽查/异常）；仅订单读权限可见"订单收付摘要"（应付/已付/退款/状态，不含敏感字段）。独立授予的 finance key 对 manager/admin 作用于全部订单；对 sales 仅当前归属（404 越权）。所有写接口接受 `idempotencyKey`；涉及资金/冲销的接口在审批与执行均要求相应 step-up（§12.2）。

| 方法/路径 | 权限 | 说明 |
|---|---|---|
| `GET/POST/PATCH /api/admin/finance/bank-accounts` | 读 `finance.read`；写 `finance.bank_accounts.manage` | 只存掩码（last4）；不存完整账号/凭据 |
| `GET /api/admin/finance/receipts`、`GET /:id`；`POST /api/admin/finance/receipts`（及 `/api/sales/finance/receipts`） | 读 `finance.read`；写 `finance.receipt.write` | 录凭证：`{orderId, bankAccountId, bankReference, payerName, amountCents, receivedAt, voucher:{...}, allocation:{goodsAmountCents, overpaymentCents}}`；锁 company→order；校验订单/公司、币种 USD、金额、`goods+overpay=amount`、goods 不超当前应付（order_total − 有效goods − 已批未应用fees）、流水唯一、凭证 sha；写 `receipts` + `receipt_allocations` + `order_finance_events` + 审计 + outbox（可选：若覆盖足额且操作者同时持 `finance.reconcile` 可同事务触发结算，否则保持 `PAID_PENDING_RECONCILE`/`PARTIALLY_PAID`）；不允许跨订单拆分 |
| `GET /api/admin/finance/fee-approvals`；`POST /api/admin/finance/fee-approvals`（或 `/api/sales/finance/fee-approvals`） | 读 `finance.read` 或 `finance.fee.approve`；申请 `finance.fee.approve`/`finance.receipt.write`/`finance.reconcile` | 申请 `{orderId, amountCents, reason, bankReference?, evidence?}`；校验 `covered + amount <= order_total`（否则 409 `fee_exceeds_outstanding`）；写 PENDING + outbox（审批人） |
| `POST /api/admin/finance/fee-approvals/:id/decision` | `finance.fee.approve` | 批准/拒绝/（未应用已批的）取消；批准不自动核销；状态变更+审计+outbox；`CANCELLED` 仅未 applied |
| `POST /api/admin/finance/orders/:orderId/settle`（及 `/api/sales/finance/orders/:orderId/settle`） | `finance.reconcile` | 幂等；锁 company→order；校验：无 ACTIVE 结算、无有效出库、有效出库=0、coverage=order_total（goods cash+approved unapplied fees）、fees 不超应付、无 overpay 矛盾；执行：插入 `order_settlements`（settlement_seq=max+1）、`settlement_allocations`、`settlement_fee_applications`、更新 allocations/fees `applied_settlement_id`、写 `purchase_ledger(ORDER_PURCHASE)`、`sales_performance_ledger(ORDER_NET_RECEIPT=goods_cash)`、等级重算/晋升、`orders.financial_state`（overpay>0→`OVERPAID_PENDING_REFUND` 否则 `SETTLED`）、`orders.inventory_state='FULFILLMENT_LOCKED'`、`orders.fulfillment_state='READY'`、`order_reservations.fulfillment_locked_at/settlement_id`、`order_finance_events`、审计、outbox（admin 必达核销通知、客户/业务员、可选抽查提示）；全部同事务 |
| `GET /api/admin/finance/settlements`、`/reconciliation` | `finance.read` | 结算列表/逐单应收-已收-未结清-退款对账 |
| `GET/POST /api/admin/finance/refunds`（`POST /api/sales/finance/refunds`） | 读 `finance.read`；申请 `finance.refund.request` | 申请 `{orderId, refundKind: GOODS|OVERPAYMENT, amountCents, reason}`；校验 GOODS≤有效 goods cash、OVERPAYMENT≤pending overpayment；写 PENDING+`order_finance_events`+outbox（admin）；若批准前有在途，订单 `REFUND_PENDING`（由审批写） |
| `POST /api/admin/finance/refunds/:id/decision` | `finance.refund.approve` + step-up `REFUND_APPROVE` | admin 批准/拒绝；批准：写 `approval_step_up_challenge_id`、`decided_*`；重算 `orders.financial_state`→`REFUND_PENDING`（阻断发货/普通释放）；审计+outbox；拒绝需 note |
| `POST /api/admin/finance/refunds/:id/executions` | `finance.refund.execute` + step-up `REFUND_EXECUTE` | 登记实退：`{bankAccountId, bankReference, paidAt, voucher, amountCents}`；要求 request=APPROVED、金额相等、凭证/流水有效；同事务写 `refund_executions`、request=EXECUTED/executed_at、`order_finance_events`；GOODS：负向 `purchase_ledger(ORDER_REFUND)`（关联原 ORDER_PURCHASE）+ 负向 `sales_performance_ledger(ORDER_REFUND)`（归属原业务员，effective_at=实退时间）+ 等级重算 + `orders.financial_state` 重算（按 §8.4）；OVERPAYMENT：不写台账，重算 pending overpayment，若结算 ACTIVE 且 pending=0→`SETTLED`（解除发货阻断）；若有已发生出库，进入异常队列；审计+outbox；重复执行/金额不符/超退→409/400 |
| `GET/POST /api/admin/finance/reversals` | 读 `finance.read`；申请 `finance.reconcile` 或 `finance.reversal.approve` | 申请 `{targetType: SETTLEMENT|RECEIPT, targetId, reason}`；写 PENDING+outbox（admin）；同一 target 仅一 open/approved |
| `POST /api/admin/finance/reversals/:id/decision` | `finance.reversal.approve` + step-up `REVERSAL_APPROVE` | admin 批准/拒绝；写 `approval_step_up_challenge_id`、`decided_*`；审计+outbox |
| `POST /api/admin/finance/reversals/:id/execute` | `finance.reconcile` + step-up `REVERSAL_EXECUTE` | 仅 APPROVED；按 target 执行（§8.6）：SETTLEMENT→标记 settlement REVERSED+reversal_id、解除 applied、追加负向采购/业绩、清 `fulfillment_locked_at`、`orders.financial_state='REVERSED'`、`inventory_state` 回退（无出库→`RESERVED`，部分出库→保持`PARTIALLY_DISPATCHED`）、创建 ACTIVE `order_risk_freezes(FINANCE_ANOMALY/REFUND_AFTER_SETTLEMENT)` + `risk_state='FROZEN'` + `finance_anomalies`、`order_finance_events`+审计+必达 outbox；RECEIPT→仅当 allocation 未 applied；标记 receipt/allocation REVERSED+reversal_id、重算 financial_state；原行不改；幂等 |
| `GET/POST /api/admin/finance/reviews`；`POST /:id/close` | `finance.review` | 抽查独立于发货；记录 findings；`EXCEPTION_FOUND` 创建 anomaly+freeze；无异常可发货；`PASSED/CLOSED` 记录；不阻断正常订单 |
| `GET/POST /api/admin/finance/anomalies`；`POST /:id/resolve` | `finance.review` | 异常队列；创建→若未全部出库则 ACTIVE freeze 阻断剩余出库（已出库事实保留并进入队列）；解决→释放 freeze/`risk_state` 按是否还有其他 ACTIVE freeze 重算、写事件/审计/outbox；每订单最多一 OPEN/INVESTIGATING |
| `GET /api/admin/finance/risk-freezes`；`POST /:id/release` | 读 `finance.read`；写 `finance.review` | 手动释放需异常已解决/明确理由；不删除记录 |
| `GET /api/admin/finance/orders/:orderId/ledger` | `finance.read` | 采购/业绩台账按订单追溯（原归属/退款/冲销链路） |
| `GET/POST /api/admin/finance/offline-purchases`（`POST /api/sales/finance/offline-purchases`） | 读 `finance.read` 或 `offline_purchase.approve`；申请 `offline_purchase.request` | 申请 `{companyId, purchaseDate, amountCents, invoiceNo, description, voucher}`；`sales_user_id` 默认当前归属业务员（manager 申请需指定归属）；`(company_id, invoice_no)`、凭证 SHA 唯一；写 PENDING+outbox；**审批人不得与申请人相同（admin 例外可批经理申请；同一 admin 自提默认拒绝 409 `self_approval_forbidden`）** |
| `POST /api/admin/finance/offline-purchases/:id/decision` | `offline_purchase.approve` | 批准：同事务写 `purchase_ledger(OFFLINE_PURCHASE)` + `sales_performance_ledger(OFFLINE_PURCHASE, sales_user_id)` + 等级重算 + 审计 + outbox；拒绝需 note；重复审批 409 |
| `POST /api/admin/finance/exports` | `finance.export` | 创建 `report_exports(FINANCE_DETAIL|FINANCE_RECONCILIATION)`，参数含时间/范围/列；异步生成；同 key 重放返回原任务；越权/敏感列过滤由 scope 决定 |
| `GET /api/customer/orders/:orderId/finance`（客户） | `customer.self` + 本企业 | 只读公开：应付/已付/退款/付款记录（不含银行流水、凭证、内部备注/审批/抽查/异常/冻结理由） |

### 4.8 履约、单据、物流与售后（`/api/admin/fulfillment`、`/api/sales/orders/:id/*`、`/api/admin/after-sales`、`/api/customer`）

| 方法/路径 | 权限 | 说明 |
|---|---|---|
| `POST /api/admin/fulfillment/orders/:orderId/dispatches`（或 `/api/sales/orders/:orderId/dispatches`） | `fulfillment.dispatch` + scope（sales 当前归属；admin 代操作需 `orders.operate_on_behalf`） | 登记某仓实际出库：`{warehouseId, lines:[{reservationLineId, quantity}], note, idempotencyKey}`；事务：锁 company→order→reservation→按(sku,wh)排序库存；校验订单 CONFIRMED、`financial_state='SETTLED'`、`risk_state='NORMAL'`、无 ACTIVE freeze、`inventory_state∈{FULFILLMENT_LOCKED,PARTIALLY_DISPATCHED}`、`fulfillment_state∈{READY,PACKING,PARTIALLY_DISPATCHED}`、reservation fulfillment lock、行≤预留余量、必需单据已 ISSUED/PUBLISHED（按 `document_required_rules`，若配置）；建 dispatch+lines；逐行调 `aoking_dispatch_inventory`；写 `order_fulfillment_events`、订单维度（`PARTIALLY_DISPATCHED` 或全部→`inventory_state='EXHAUSTED'`、`fulfillment_state='DISPATCHED'`、`status='SHIPPED'`、`shipped_at`、`order_status_history(SHIPPED)`、必达 outbox（客户/业务员/admin 可选）；错误码 §9.6；部分仓出库后订单仍 CONFIRMED（未 SHIPPED），不得重复扣减 |
| `GET/PUT /api/admin/fulfillment/orders/:orderId/packing`（或 `/api/sales/orders/:orderId/packing`） | `fulfillment.pack` + scope | 维护 `packing_cartons/items`；校验箱内合计≤订单数量、混装/尾箱、PACKED 需尺寸/毛净重；写审计/事件；已出库后冻结（409 `packing_locked`）；不反写产品/包装默认 |
| `POST /api/admin/fulfillment/orders/:orderId/documents`、`PATCH /documents/:docId`、`POST /:docId/issue`、`POST /:docId/publish`、`POST /:docId/supersede`、`GET /documents` | `fulfillment.document.write` + scope | 生成 PI/CI/PL 版本：快照 = 已批准 order/final lines/价格、装箱/报关事实（SKU 覆盖→产品默认→本次实际，`business_defaults`）、收货人/出口商/银行引用/条款；CI 金额必须等于已批准成交快照（409 `ci_amount_mismatch`）；草稿可改；ISSUED 后不可改（新版本 `supersedes_document_id`）；发布 `published_to_customer=true` 供客户下载；写 `order_documents`、`order_fulfillment_events`、审计、outbox（客户关键节点） |
| `GET/POST/PATCH /api/admin/fulfillment/document-templates`、`POST .../versions`、`POST .../versions/:vid/publish`、`GET/PUT /api/admin/fulfillment/document-rules` | `fulfillment.template.manage` | 模板/版本/发布（已发布版本不改，新变更=新版本）；按运输方式必需单据规则；写审计 |
| `GET/PUT /api/admin/fulfillment/business-defaults` | `fulfillment.defaults.manage` | 出口商/通知人/银行引用/默认条款等非密资料；写 `business_defaults`+审计；不存凭据 |
| `GET/PATCH /api/admin/fulfillment/orders/:orderId/logistics`（或 `/api/sales/...`） | `fulfillment.logistics.write` + scope | 运输方式/承运商/货代/单号/URL/ETA/状态；每次修改写 `order_logistics_history`（before/after/变更字段）+ 审计；不触发自动完成、不改出库/库存/流水；订单 `promised_ship_date` 维护（R07-Q09）也在此接口（默认值取 `FULFILLMENT/default_promised_ship_days`） |
| `POST /api/admin/fulfillment/orders/:orderId/delivery-confirmations` | `fulfillment.logistics.write` + scope | 内部凭真实签收证据完成：必须 `file_storage_key+sha256`；写 `delivery_evidence(SIGNED_POD/COURIER_PROOF/OTHER)`；要求全部出库（`status='SHIPPED'`）；事务完成：`delivery_evidence` + `orders.status='COMPLETED'`、`delivered_at=completed_at=now()`、`fulfillment_state='COMPLETED'`、`order_status_history(COMPLETED)`、`order_fulfillment_events`、审计、outbox（客户）；无证据→400 `evidence_required`；不设超时自动完成 |
| `POST /api/customer/orders/:orderId/confirm-receipt` | 客户本人+本企业 | 客户确认收货：写 `delivery_evidence(CUSTOMER_CONFIRMATION, customer)`；要求 SHIPPED；完成同上；幂等；不可代确认（admin 也不能） |
| `POST /api/customer/orders/:orderId/after-sales`、`GET /api/customer/after-sales`、`GET /:id` | 客户本人+本企业 | 客户登记售后（reported_by_type=customer）；仅返回公开状态/处理数量，不显示内部责任/备注；可查看公开附件（若配置） |
| `POST /api/admin/after-sales`（或 `/api/sales/after-sales`）；`GET /api/admin/after-sales`、`GET /:id` | 登记 `after_sales.register` + scope；读按订单读范围（admin 全部、经理业务范围、sales 当前归属） | 登记事件+行（issue_type/qty/unit price snapshot）；写 case/lines/events + 事件 outbox（经理/admin）；不直接改库存/财务；`sales_user_id` 快照用于统计，可见性按当前归属（AT04） |
| `POST /api/admin/after-sales/:id/liability` | `after_sales.liability.confirm` | 经理/admin 确认责任方（COMPANY/CARRIER/WAREHOUSE/INTERNAL/CUSTOMER/OTHER）+ 说明；写 `liability_*`、`after_sales_case_events`、审计、outbox；责任未定不计人员违规 |
| `POST /api/admin/after-sales/:id/status` | `after_sales.register`（登记人/当前归属）或 `after_sales.liability.confirm` | 状态推进：`IN_REVIEW`/`LIABILITY_CONFIRMED`/`IN_PROGRESS`/`COMPLETED`（需所有行已完成或明确关闭）/`REJECTED`/`CANCELLED`；写 events/审计/outbox；实际退货入库/补发出库只能通过关联 `inventory_correction_requests`（`AFTER_SALES_RETURN_IN`/`AFTER_SALES_REPLACEMENT_OUT`）完成并更新 `returned_quantity`/`replacement_quantity`；`completed_quantity` 由服务在更正执行后设为最终处理数（统计只读该列） |
| `GET /api/admin/after-sales/stats` | `analytics.read`（范围：admin 全部、经理业务、sales 当前归属） | 按日期/SKU/类型/业务员/责任统计换货、退货、缺货补发（`completed_quantity` 每行一次，不累加事件）；`R06-S01` 监管视图 |
| `GET /api/admin/fulfillment/documents/:id/download`、`GET /api/customer/documents/:id/download` | 内部：订单读范围；客户：本企业+published | 私有文件流式下载（`Content-Disposition: attachment`、`X-Content-Type-Options: nosniff`）；客户草稿/内部附件 404；下载审计（敏感）；不暴露存储路径 |
| 私有附件（财务凭证/售后证据/签收证据/导出） | 对应权限+scope | 经专门下载端点鉴权，不接受存储 key 直链；`storage_key` 不返回给客户；MIME/大小/路径校验；日志不记录内容 |

### 4.9 经营、通知、告警与运维（`/api/admin/analytics`、`/api/sales/analytics`、`/api/notifications`、`/api/admin/notifications`、`/api/admin/alerts`、`/api/admin/ops`、`/api/customer`）

| 方法/路径 | 权限 | 说明 |
|---|---|---|
| `GET /api/admin/analytics/overview`、`/orders`、`/customers`、`/skus`、`/inventory`、`/performance`、`/after-sales`；`/api/sales/analytics/*` | `analytics.read` | 全部由真实后端聚合；范围：admin 全部；manager 业务范围；sales 仅本人数据 + 团队排名聚合（排名不可下钻他人客户/订单）；口径说明随响应返回；确认额≠收入，收/退按实际日期，业绩按核销/退款入账期，待收按有效订单余额（§8.7）；缺历史/分母 0→N/A；库存周转无成本不伪造；权限先于聚合；分页与索引 |
| `POST /api/admin/analytics/exports`、`/api/sales/analytics/exports`；`GET /api/admin/exports`、`GET /:id`、`GET /:id/download` | 创建 `analytics.export`（sales 仅本人数据）；下载需同权限+归属+未过期 | 写 `report_exports`（`ANALYTICS_*`/`AFTER_SALES_STATS`）；同 key+params 幂等返回原任务，同 key 不同参数 409；异步 worker 生成私有文件；下载校验归属/权限/范围/过期；不带 bearer token 查询参数；导出列按范围过滤（sales 不含他人客户明细，经理/admin 按授权） |
| `GET/PUT /api/admin/sales-targets`；`GET /api/sales/sales-targets` | 写 `targets.manage`；读 `analytics.read`（sales 仅本人） | 月/季/年目标；个人达成率 = 当期净业绩/对应目标（无目标显示未设置）；不计算工资提成；修改审计 |
| `GET/POST/PATCH /api/admin/customers/:companyId/followups`（或 `/api/sales/customers/:companyId/followups`）、`POST /api/admin/followups/:id/complete` | `followups.write` + scope | 跟进/下次联系/完成；写 `customer_followups`+审计；到期提醒由 worker 生成 outbox（dedupe=`followup:<id>:<next_contact_at>`）；转交后旧业务员不可见/不投递 |
| `GET/POST/PATCH /api/admin/customers/:companyId/notes`（或 `/api/sales/...`）；`GET /api/customer/notes` | 写 `followups.write` + scope；客户读 `customer.self`（仅 `visibility='CUSTOMER'`） | 内部/客户可见备注；每次创建/更新写 `customer_note_versions` 全量版本；客户永远看不到 INTERNAL 备注/历史内部版本；修改留痕 |
| `GET /api/notifications`、`GET /unread-count`、`POST /:id/read`、`POST /read-all`、`GET/PUT /api/notifications/preferences` | `notifications.read`（本人） | 倒序/分类/未读计数持久化；已读写入 `notification_reads`；必达事件不可关；深链接点击再鉴权；读消息不改变待办（`GET /api/sales/todos` 由真实状态派生） |
| `GET /api/customer/notifications`、`POST /:id/read`、`POST /read-all` | `customer.self` + 本企业 | 客户公开事件；转交/停用后按当前企业状态校验；深链接 `/?tab=notifications&notification=<id>` |
| `GET /api/sales/todos`、`GET /api/admin/todos` | `notifications.read` + 订单/角色范围 | 待确认、待改价审批、待收款、预留将到期/超期、待发货、客户跟进到期；由真实状态查询派生；读通知不完成待办；点击跳转 `/?tab=<tab>&order=<id>` 或清单筛选 |
| `GET/POST/PATCH /api/admin/notifications/channels`、`POST /:id/test` | `notifications.config.manage`（test 需 step-up `CHANNEL_TEST`） | 通道配置：非密 `config` + 加密凭据；启用校验 allowlist/event_types/凭证；测试消息仅发专用测试群/管理员；不返回凭据；写审计+`channel_health` |
| `GET/POST/PATCH /api/admin/notifications/templates`、`POST /:id/activate` | `notifications.config.manage` | 模板按 channel+locale+version；新版本激活旧版保留；客户邮件四语言以 en 回退；真实文案需 Owner 审核后启用邮件通道（默认关闭） |
| `GET/PUT /api/admin/notifications/wecom-mappings` | `notifications.config.manage` | 内部用户↔WeCom UserID 映射（active 唯一）；缺失映射时群通知不 @ 不群发→站内正常+admin 告警（R09-S01） |
| `GET /api/admin/notifications/deliveries`、`POST /:id/retry` | `notifications.config.manage` 或 `alerts.manage` | 投递审计/失败/死信/uncertain 重放（有限次数，`replay_count`）；不显示密钥/完整群信息 |
| `GET /api/admin/alerts/incidents`、`POST /:id/ack`、`POST /:id/resolve`、`POST /api/admin/alerts/test` | `alerts.manage`（test 需 step-up `CHANNEL_TEST`） | 告警事件（open/acknowledged/resolved，`incident_key` 去重）；通知 admin 站内+邮件+WS 通道；Ack/Resolve 审计；测试发送仅测试目的地；外部云监控独立探活（配置/凭据在环境，不在 DB） |
| `GET/POST/PATCH /api/admin/ops/thresholds` | 业务类 `thresholds.business.manage`；FINANCE/SECURITY/OPS 类 `thresholds.finance_security.manage` | `threshold_settings`；修改审计；FINANCE/SECURITY/OPS 阈值修改需 step-up `SECURITY_POLICY_CHANGE`（建议，admin 操作）；LEGACY-VERIFY 项 UI 明示"待 Owner 确认" |
| `GET/PUT /api/admin/ops/settings` | `settings.manage`（安全类修改建议 step-up） | 非密 `system_settings`；禁止存密钥；审计 |
| `GET/POST/PATCH /api/admin/ops/backups`、`GET/POST /api/admin/ops/restore-drills` | `ops.backup.manage` | 备份/演练元数据登记；真实备份/恢复由运维脚本/维护角色执行并回写；凭据不落库 |
| `GET/POST /api/admin/ops/maintenance-windows`、`POST /:id/approve`、`POST /:id/start`、`POST /:id/end` | `ops.maintenance.manage`；approve/start 需 step-up `MAINTENANCE_APPROVE` | REQUESTED→APPROVED→ACTIVE→COMPLETED/CANCELLED；同一时刻仅一 ACTIVE；ACTIVE 期间业务写接口按 fail-closed 返回 503 `maintenance_mode`（读/健康检查/运维与最高管理员必要认证除外）；恢复需关联 `backup_run`/`restore_drill` 与验证结果；审计+告警 |
| `GET/POST /api/admin/ops/audit-archives`、`GET /api/admin/ops/audit-exports` | `audit.archive.manage` / `audit.export` | 创建 `audit_archive_runs`（加密归档由维护角色/worker 执行并写 items/sha/manifest）；审计导出写 `report_exports(AUDIT_LOGS)`；runtime 不 UPDATE/DELETE `audit_logs`（归档标记由维护角色回写） |
| `GET /api/customer/profile`、`GET /api/customer/tier` | `customer.self` | 本企业等级、折扣、距下一级采购额/进度（R04-Q04）；仅本企业；四语言展示；不显示内部字段 |
| `GET /api/customer/orders/:orderId/timeline`、`/documents`、`/logistics` | `customer.self` + 本企业 | 客户时间轴（提交/接受/确认/付款/准备/发货/签收/完成）脱敏；公开单据/物流；内部审批/银行/库位不暴露 |

---

## 5. 数据模型（010–014 新表与关键列）

> 所有表均已在迁移 DDL 中定义；此处列出关键列、枚举、唯一/检查约束与跨域不变量。完整列定义以 SQL 为准；实现时不得偏离表名/列名/枚举。`▲` 表示仅由 SECURITY DEFINER 函数写入。

### 5.1 商品、图片、导入与库存冻结（010）

| 表 | 关键列 / 约束 |
|---|---|
| `product_translations`、`sku_translations`、`series_translations`、`feature_tag_translations`、`catalog_category_translations` | 复合 PK（实体 id, `locale∈{en,zh-CN,es,fr}`）；产品翻译含 title/description/style/material/capacity_or_size/category；SKU 含 color_name；分类以 `products.category` 文本为 key；缺失语言→英文回退；仅这些纯翻译表与 `promotion_skus`、`packing_carton_items` 允许 runtime DELETE |
| `products.style`、`product_skus.sort_order` | 新增展示/排序列；旧列不变 |
| `product_packaging_defaults` | PK product_id；`packaging_type/units_per_carton/carton_{length,width,height}_cm/carton_{gross,net}_weight_kg/carton_cbm(生成列=f(dims)/1e6)/hs_code/customs_*/declaration_elements`；毛重≥净重 |
| `sku_packaging_overrides` | PK sku_id；同列可空（NULL=继承；文本 `''`=显式清空；`declaration_elements` NULL=继承、`{}`=显式空）；`carton_cbm` 生成列；毛重≥净重 |
| `product_images`（扩展） | `image_category∈{GALLERY,ANGLE,DETAIL,SCENE,COLOR}`、width_px/height_px、original_filename、upload_batch_id、removed_by_user_id、removed_reason；保留原 `is_primary` 唯一部分索引与 4MB 限制；软删 `removed_at` |
| `media_upload_batches` / `media_upload_items` | 批次 `source∈{UPLOAD,PASTE,FILE_NAME_MATCH}`、`status∈{STAGED,PARTIALLY_CONFIRMED,CONFIRMED,CANCELLED}`；条目 `match_kind∈{PRODUCT_CODE,SKU_CODE,NONE}`，`suggested_*` 仅建议，`BOUND` 约束要求 `bound_image_id+matched_product_id+confirmed_by+confirmed_at`；`storage_key UNIQUE`；单文件 ≤4MiB、jpeg/png/webp |
| `product_image_history` | append-only：action∈{UPLOADED,BOUND,UNBOUND,REPLACED,PRIMARY_CHANGED,REORDERED,REMOVED,RESTORED,METADATA_CHANGED}，before/after、actor |
| `product_import_batches` / `product_import_rows` / `product_import_commit_results` | 批次 `idempotency_key UNIQUE`+`payload_digest`、`source_format∈{CSV,XLSX}`、`row_count≤2000`、`status∈{PREVIEWED,COMMITTED,FAILED,CANCELLED}`、`preview_expires_at`；行 PK(batch,row)、`entity_type∈{PRODUCT,SKU,PACKAGING,SKU_PACKAGING,INSTRUCTION}`、`operation∈{CREATE,UPDATE,SKIP}`、`action∈{CREATE,UPDATE,NO_CHANGE,ERROR,SKIP}`、`price_change`、before/diff；commit 结果表供幂等重放 |
| `catalog_change_events` | append-only：entity_type∈{PRODUCT,SKU,TRANSLATION,PACKAGING_DEFAULT,SKU_PACKAGING_OVERRIDE,IMAGE}、field_name、before/after、`change_source∈{MANUAL,IMPORT,IMAGE_WORKBENCH,PUBLISH,SYSTEM}`、import_batch_id、actor/reason |
| `inventory_discrepancies` | `on_hand_recorded/reserved_recorded/unsellable_recorded/counted_on_hand/shortage_quantity`，CHECK `shortage=on_hand_recorded-counted` 且 `on_hand_recorded>=reserved+unsellable`、`freeze_required=(counted<reserved)`；`status∈{OPEN,RESOLVED,DISMISSED}`；RESOLVED 需 `resolution_correction_id+resolution_note`；FK `resolution_correction_id→inventory_correction_requests`（013） |
| `inventory_sku_freezes` | `status∈{ACTIVE,RELEASED}`；部分唯一 `(sku_id) WHERE status='ACTIVE'`；`discrepancy_id` 可空；释放留痕；阻断加购/提交/确认/方案保存 |

### 5.2 认证、客户、订单删除与商业定价（011）

| 表 / 列 | 关键列 / 约束 |
|---|---|
| `mfa_enrollments` / `mfa_recovery_codes` / `step_up_challenges` / `access_change_history` | 见 §12；`mfa_enrollments` 每用户唯一 PENDING/ACTIVE；`step_up_challenges.token_hash UNIQUE`、`status∈{ACTIVE,CONSUMED,EXPIRED}`；`access_change_history` append-only |
| `internal_users`（扩展） | 新增 `mfa_required`（默认 true）、`created_by/updated_by/status_changed_*`、`status_reason` |
| `customer_users`（扩展） | 新增 `mfa_required`（默认 false）、`account_request_id`、`is_primary_contact`、`created_by`、`status_changed_*` |
| `customer_companies`（扩展） | 新增 `created_by/updated_by/status_changed_*`、`tier_id/tier_assigned_at/tier_achieved_at` |
| `auth_sessions`（扩展） | `mfa_verified_at`、`mfa_pending`（默认 false）、`revoked_reason` |
| `internal_user_roles`（扩展） | `granted_by_user_id`、`granted_at` |
| `customer_account_requests` | `status∈{PENDING,APPROVED,REJECTED,CANCELLED}`；PENDING 唯一 `(company_id,account_letter)`；APPROVED 需 `resulting_customer_user_id+credential_issued_at`；REJECTED 需 `decision_note`；`resubmitted_from_request_id` 支持拒绝后重提；临时密码不落库 |
| `sales_assignment_history` | append-only；`previous≠new`；同级记录 `changed_by/reason` |
| `order_delete_requests` + `orders` 扩展列 | `request_kind∈{DELETE,ARCHIVE}`、`status∈{PENDING,APPROVED,REJECTED,CANCELLED,EXECUTED}`；APPROVED/EXECUTED 需 `step_up_challenge_id`；`EXECUTED` 需执行人/时间；非 `privileged_direct` 时 `decided_by≠requested_by`；每订单仅一 open/approved；`orders.soft_deleted_at/by/reason/request_id`、`archived_at/by/reason` |
| `customer_tiers` | `code UNIQUE`、`discount_bp 0..10000`、`min_purchase_cents`、`active`、`sort_order`、`replaced_by_tier_id`；停用必须有替代（`CHECK(active OR replaced_by_tier_id IS NOT NULL)`）；active 门槛唯一 |
| `tier_migration_batches` / `customer_tier_history` | 批次记录 from/to/affected_count/actor；历史 `change_reason∈{INITIAL,PURCHASE_PROMOTION,NO_PURCHASE_DOWNGRADE,TIER_DISABLED_MIGRATION,REFUND_RECALC,ADMIN_CORRECTION}`、purchase snapshot/window/refund_deduction |
| `sku_price_history` / `sku_floor_price_history` | append-only；old/new 必不同；底价历史要求 `step_up_challenge_id NOT NULL`；来源 `MANUAL/IMPORT`（基础价）与 `MANUAL/ADMIN_CORRECTION`（底价） |
| `floor_price_exceptions` | `sku_id`、`company_id?`、`tier_id?`、`promotion_id?`、`allowed_min_unit_price_cents>0`、`valid_from<valid_until`、`status∈{ACTIVE,REVOKED}`、`step_up_challenge_id NOT NULL`；仅 admin 审批；窗口 `[valid_from,valid_until)`、status ACTIVE |
| `pricing_policy_versions` | `policy_type∈{BASE_PRICE,FLOOR_PRICE,TIER,PROMOTION,FLOOR_EXCEPTION,ENGINE_CONFIG}`、`policy_id`、`version`、`snapshot`；UNIQUE(type,id,version) |
| `promotions` / `promotion_skus` | `discount_type∈{FIXED_UNIT_PRICE,PERCENTAGE}`、恰一价格字段、`starts_at<ends_at`（UTC，半开）、`timezone`、`tier_stackable`（默认 false）、`status∈{DRAFT,ACTIVE,DISABLED}`；SKU 范围 join 表显式；重叠由应用层检查（无 DB exclusion） |
| `order_pricing_snapshots` / `order_pricing_snapshot_lines` | 每计划快照：tier/promotion/exception ids、`input_snapshot`、`computed_total_cents`、`price_fingerprint`、`engine_version`、`rounding_mode='HALF_UP'`；行：base/tier/promotion/effective/floor、below_floor、exception、price_source、manual_override、line_total 校验、`below_floor=(effective<floor)`、`manual_override=(price_source='manual_override')` |
| `order_plans` / `order_plan_lines` / `order_price_approvals` / `order_items` / `order_final_lines` / `order_confirmations` 扩展 | `order_plans.pricing_mode∈{base_reference,v1_engine}`、`pricing_snapshot_id`、`below_floor`；`order_plan_lines` 新增 base/price_source/promotion/floor/below_floor/exception/breakdown；`order_price_approvals.approval_kind∈{PRICE_CHANGE,BELOW_FLOOR}`、`below_floor_sku_ids`、`pricing_snapshot_id`、`floor_snapshot`；`order_items/order_final_lines.price_source∈{base_price,tier_discount,promotion,tier_promotion,manual_override}`；`order_confirmations.pricing_snapshot_id/below_floor`；保留 4B-05 指纹/epoch/审批绑定 |
| `notification_categories`（seed 6 类） | `id∈{order,finance,approval,inventory,security,system}`、zh/en label、sort_order |
| `domain_outbox` | 见 §11；`dedupe_key UNIQUE`、`mandatory`、`status` 小写 7 态、attempts/max_attempts/next_attempt_at/last_error_*/lease/replay_count；`event_type` 自由 text |
| `notifications` / `notification_reads` | 每收件人一行；`recipient_type∈{internal,customer}` 与 `internal_user_id/customer_user_id` 一致；`deep_link` CHECK（相对路径、无 `://`、无 `token`）；去重部分唯一；已读独立表 |
| `v1_action_idempotency` | UNIQUE(scope, actor_type, actor_id, idempotency_key)；payload_digest；result；resource 引用 |
| `audit_logs` 扩展 | `actor_role/session_id/request_id/ip_hash/user_agent_hash/on_behalf_of_user_id/step_up_challenge_id/reason/privileged/source∈{api,worker,cli,system}/before_data/after_data`；索引 target/request/privileged |

### 5.3 财务、台账与风险（012）

| 表 / 列 | 关键列 / 约束 |
|---|---|
| `orders` 维度扩展 | `financial_state∈{UNPAID,PARTIALLY_PAID,PAID_PENDING_RECONCILE,SETTLED,OVERPAID_PENDING_REFUND,REFUND_PENDING,PARTIALLY_REFUNDED,FULLY_REFUNDED,REVERSED}`、`risk_state∈{NORMAL,FROZEN}`、`financial_state_updated_at` |
| `finance_bank_accounts` | code UNIQUE、display_name/bank_name、`account_last4`、`currency='USD'`、active |
| `receipts` | `order_id/company_id/bank_account_id`、`bank_reference`、`amount_cents`、`received_at`、voucher 元数据（key/mime/byte_size/sha256）、`recorded_by`、`status∈{ACTIVE,REVERSED}`；UNIQUE `(bank_account_id, bank_reference)` |
| `receipt_allocations` | `receipt_id UNIQUE`、（单一订单）、`receipt_amount_cents=goods+overpayment`、`applied_settlement_id`（ACTIVE 结算期间非空；冲销后清空；`reversed_at` 时必空）、`reversed_at/reversal_id` |
| `order_settlements` | `settlement_seq`、`order_total_cents=goods_cash+approved_fee=total_covered`、`overpayment_pending_cents`、`status∈{ACTIVE,REVERSED}`、`reversed_at/reversal_id`；唯一 ACTIVE/订单 |
| `settlement_allocations` / `settlement_fee_applications` | 结算对外应用快照；PK(settlement, allocation/fee) |
| `fee_approvals` | `amount_cents`、reason、bank_reference?、evidence、`status∈{PENDING,APPROVED,REJECTED,CANCELLED}`、`applied_settlement_id/applied_at`；`(order_id,bank_reference)` 在 PENDING/APPROVED 唯一；CANCELLED 时未 applied |
| `finance_reversals` | `target_type∈{SETTLEMENT,RECEIPT}`、`target_id`、`status∈{PENDING,APPROVED,REJECTED,CANCELLED,EXECUTED}`、`approval_step_up_challenge_id`；APPROVED/EXECUTED 需 step-up；同一 target 仅一 open/approved；原 targets 不改 |
| `refund_requests` / `refund_executions` | `refund_kind∈{GOODS,OVERPAYMENT}`；请求 `status∈{PENDING,APPROVED,REJECTED,CANCELLED,EXECUTED}`、APPROVED/EXECUTED 需 `approval_step_up_challenge_id`；执行 `refund_request_id UNIQUE`、金额须等、银行流水唯一、voucher 元数据 |
| `finance_reviews` | `review_type∈{POST_SETTLEMENT_SPOT_CHECK,ANOMALY_FOLLOWUP}`、`status∈{OPEN,PASSED,EXCEPTION_FOUND,CLOSED}`、findings、checked/closed 信息 |
| `finance_anomalies` | `source_type∈{REVIEW,REVERSAL,MANUAL,FROZEN_DISPATCH,REFUND}`、`severity∈{LOW,MEDIUM,HIGH,CRITICAL}`、`status∈{OPEN,INVESTIGATING,RESOLVED,DISMISSED}`；每订单最多一 OPEN/INVESTIGATING |
| `order_risk_freezes` | `freeze_type∈{FINANCE_ANOMALY,REFUND_AFTER_SETTLEMENT,SECURITY,OTHER}`、`status∈{ACTIVE,RELEASED}`、`anomaly_id`；每订单每类型最多一 ACTIVE；dispatch/release 函数检查 ACTIVE freeze |
| `offline_purchase_requests` | `company_id/sales_user_id`、`purchase_date`、`amount_cents`、`invoice_no`、voucher、`status∈{PENDING,APPROVED,REJECTED,CANCELLED}`；UNIQUE `(company_id, invoice_no)`、`voucher_sha256` |
| `purchase_ledger` | `entry_kind∈{ORDER_PURCHASE,ORDER_REFUND,ORDER_REVERSAL,OFFLINE_PURCHASE}`、signed `amount_cents`（正：购买；负：退款/冲销）、`effective_at`、`source_type/source_id`、`original_entry_id`、`sales_user_id`；UNIQUE(entry_kind, source_id) |
| `sales_performance_ledger` | `entry_kind∈{ORDER_NET_RECEIPT,ORDER_REFUND,ORDER_REVERSAL,OFFLINE_PURCHASE}`、`sales_user_id`（归属）、signed amount、`effective_at`、`original_entry_id`；UNIQUE(entry_kind, source_id) |
| `order_finance_events` | append-only：finance 状态变化/收付/退款/冲销/风险/异常事件（枚举见 DDL） |
| `order_reservations` 扩展 | `fulfillment_locked_at`、`fulfillment_lock_settlement_id`（同空/同非空 CHECK）；索引；超期扫描跳过 locked |

### 5.4 履约、售后与库存更正（013）

| 表 / 列 | 关键列 / 约束 |
|---|---|
| `orders` 维度扩展 | `inventory_state∈{NONE,RESERVED,FULFILLMENT_LOCKED,PARTIALLY_DISPATCHED,EXHAUSTED,RELEASED}`、`fulfillment_state∈{NOT_STARTED,READY,PACKING,PARTIALLY_DISPATCHED,DISPATCHED,DELIVERED,COMPLETED}`、`promised_ship_date`、`shipped_at/delivered_at/completed_at` |
| `order_release_requests` 扩展 | `payment_verification∈{unpaid,refunded}`（真实资金/出库由 013 函数校验） |
| `shipment_dispatches` | 一仓一事件：order/reservation/warehouse/warehouse_code、`status∈{POSTED,VOIDED_BY_CORRECTION}`、posted_by/at、note |
| `shipment_dispatch_lines` | `dispatch_id`、`reservation_line_id`、order_item/order_final_line?、sku/product/sku_code、warehouse、quantity、unit_price、line_total=unit*qty；UNIQUE `(dispatch_id, reservation_line_id)` |
| `shipment_dispatch_ledger` ▲ | append-only：`dispatch_id/dispatch_line_id/correction_line_id`、reservation/line、action∈{DISPATCH,CORRECTION_REVERSE}、quantity、on_hand/reserved before/after、version_after；唯一 `(dispatch_line_id) WHERE DISPATCH`、`(correction_line_id) WHERE CORRECTION_REVERSE` |
| `after_sales_cases` / `after_sales_case_lines` / `after_sales_case_events` | case：`sales_user_id`（登记时归属快照）、`order_sales_user_id`、`reported_by_type∈{customer,internal}`、`status∈{OPEN,IN_REVIEW,LIABILITY_CONFIRMED,IN_PROGRESS,COMPLETED,REJECTED,CANCELLED}`、`liability_status∈{PENDING,CONFIRMED,NOT_APPLICABLE}`、`liability_owner_type`、closed_at；line：`issue_type∈{EXCHANGE,RETURN,SHORT_SHIPMENT_RESHIP,WRONG_ITEM,DAMAGED,OTHER}`、`issue_quantity`、`returned_quantity/replacement_quantity/completed_quantity ≤ issue_quantity`（前两者仅函数自增，completed 由服务定稿）；events append-only |
| `inventory_correction_requests` | `request_type∈{DISPATCH_ERROR,STOCK_COUNT_RESOLUTION,RELEASE_REMAINING_RESERVATION,AFTER_SALES_RETURN,AFTER_SALES_REPLACEMENT,OTHER}`、order/company/discrepancy/after_sales_case、`status∈{PENDING,APPROVED,REJECTED,CANCELLED}`、`executed_at/by`（仅函数写，APPROVED 且未执行才可执行） |
| `inventory_correction_lines` | `line_kind∈{ADJUST_ON_HAND,REVERSE_DISPATCH,RELEASE_RESERVED,AFTER_SALES_RETURN_IN,AFTER_SALES_REPLACEMENT_OUT}`；delta 形状 CHECK（见 §9.6）；引用 dispatch_line/reservation_line/after_sales_case_line/discrepancy；PK(request,line_number) |
| `inventory_correction_ledger` ▲ | 每 correction line 唯一；前后值、delta、version、dispatch_ledger_id；append-only |
| `packing_cartons` / `packing_carton_items` | `carton_type∈{FULL,TAIL,MIXED}`、`status∈{DRAFT,PACKED,CANCELLED}`、尺寸/毛净重/实测重、`cbm` 生成列；PACKED 需尺寸+毛净重；毛≥净；items PK(carton,sku)，qty>0；允许 DELETE（草稿维护，应用禁止已装箱/已出库后修改） |
| `document_templates` / `document_template_versions` / `document_required_rules` / `order_documents` / `business_defaults` | 模板/版本（DRAFT/PUBLISHED/RETIRED、checksum、发布人）；规则 `(shipping_method,doc_type)` 唯一；订单单据 `doc_type∈{PI,CI,PL}`、`status∈{DRAFT,ISSUED,SUPERSEDED,CANCELLED}`、`version`、`snapshot+digest`、发布标志与 CHECK（仅 ISSUED/SUPERSEDED 可公开且需 published_*）、`supersedes_document_id`；`business_defaults` 非密 key/jsonb |
| `order_logistics` / `order_logistics_history` | 当前物流一订单一行（transport_mode∈既有 5 值、carrier/forwarder/tracking_no/tracking_url https?、eta、status∈{PENDING,IN_TRANSIT,DELIVERED,EXCEPTION}、version）；历史每次变更 append（PK(order,version)） |
| `delivery_evidence` | `evidence_type∈{CUSTOMER_CONFIRMATION,SIGNED_POD,COURIER_PROOF,OTHER}`、`confirmed_by_type∈{customer,internal}`；内部确认必须有 file key+sha；CUSTOMER_CONFIRMATION 必须 customer；证据文件私有 |
| `order_fulfillment_events` | append-only：event_type（自由 text，建议值 DISPATCH_POSTED/ALL_WAREHOUSES_DISPATCHED/SHIPPED/DELIVERED/COMPLETED/LOGISTICS_UPDATED/DOCUMENT_ISSUED/PACKING_UPDATED/CORRECTION_EXECUTED/REMAINING_RELEASED）、from/to 维度、dispatch/warehouse、details |
| `inventory_movements` 扩展 | `movement_type` 增 `dispatch/return/correction`；新增 `dispatch_id/dispatch_line_id/correction_request_id/correction_line_id/after_sales_case_line_id` 引用列；保留原约束（on_hand_after≥reserved_after+unsellable） |

### 5.5 经营与运维（014）

| 表 / 列 | 关键列 / 约束 |
|---|---|
| `sales_targets` | `sales_user_id`、`period_type∈{MONTH,QUARTER,YEAR}`、period_start/end、`target_amount_cents`、UNIQUE(sales,type,start) |
| `customer_followups` | company、`sales_user_id`、`followup_type∈{CALL,EMAIL,VISIT,MESSAGE,OTHER}`、content、`next_contact_at`、`status∈{OPEN,DONE,CANCELLED}`、completed_at（DONE 需非空） |
| `customer_notes` / `customer_note_versions` | `visibility∈{INTERNAL,CUSTOMER}`、content、version；每版本追加完整 content+change_note+变更人；UNIQUE(note,version) |
| `threshold_settings` | UNIQUE(category,key)；category∈{SALES,INVENTORY,CUSTOMER,FULFILLMENT,PRICING,FINANCE,SECURITY,OPS}；seed：客户 active/dormant、履约默认出货日/提醒、定价窗口/上限/舍入、OPS 告警、安全失败登录告警 |
| `system_settings` | key PK；非密；seed：通知/告警总开关（默认 false）、内部 2FA 强制、密码 12/15、step-up TTL 300s、客户禁止自助注册、逻辑删除需先取消 |
| `notification_channels` | `channel_type∈{email,wecom_group_webhook,wecom_ws_alert}`、`status∈{disabled,enabled,testing}`、`config` 非密、`credentials_ciphertext`+key_version（成对）、`allowed_hosts[]`/`event_types[]`（≤20/≤100）；enabled 必须凭证+两个非空数组 |
| `wecom_user_mappings` | PK internal_user_id、wecom_userid、active；active 时 userid 唯一 |
| `notification_templates` | template_key、channel∈{in_app,email,wecom_group_webhook,wecom_ws_alert}、locale 四语言、subject/body、version、active；每 key/channel/locale 唯一 active；版本不可变 |
| `notification_preferences` | PK(internal_user_id, category_id)、in_app/email/webhook 开关；mandatory 绕过 |
| `notification_deliveries` | 见 §11；channel 4 值、status 小写 7 态、dedupe_key UNIQUE、recipient 一致性、in_app 需 notification_id |
| `channel_health` | PK channel_id；last_success/failure、last_error、consecutive_failures、last_checked |
| `alert_incidents` | `incident_key UNIQUE`、category∈{system,finance,security,backup,outbox,external}、severity∈{info,warning,critical}、status∈{open,acknowledged,resolved}、ack/resolve 字段一致性 |
| `audit_retention_policies` / `audit_archive_runs` / `audit_archive_items` | 策略 6 类（STANDARD 365；其余保守 1825；删除均禁用）；archive run 状态 pending/running/completed/failed，completed 需 storage_key+sha+completed_at；items PK(run,log) 索引 audit_log_id；`audit_logs.archived_at/archive_run_id`（FK 后补） |
| `backup_runs` / `restore_drills` / `maintenance_windows` | 备份类型/状态/checksum/storage_ref/encryption_key_ref/manifest/RPO；演练 passed/failed 需 completed_at；维护窗口 mode∈{MAINTENANCE,RESTORE}、status∈{REQUESTED,APPROVED,ACTIVE,COMPLETED,CANCELLED}、APPROVED+ 需审批人与 step-up；唯一 ACTIVE；COMPLETED 需 ended_at（RESTORE 需 backup_run 或 drill） |
| `report_exports` | report_type 枚举（FINANCE_*/ANALYTICS_*/AFTER_SALES_STATS/AUDIT_LOGS）、format CSV/XLSX、scope∈{SELF,TEAM,ALL}、UNIQUE(requester,idempotency_key)、params/digest、status pending/running/completed/failed/expired、file 元数据、expires_at；completed 需 file+sha+completed_at |

---

## 6. 状态机与跨域不变量

### 6.1 订单主状态与正交维度

- `orders.status`（既有）：`PENDING_CONFIRMATION → CONFIRMED → SHIPPED → COMPLETED`；`CANCELLED`。V1 中：`CONFIRMED` 在结算/部分出库期间保持不变；全部仓有效出库完成 → `SHIPPED`（写 `shipped_at`）；客户确认收货或内部证据完成 → `COMPLETED`（写 `delivered_at`/`completed_at`）。`CANCELLED` 仍走既有取消/释放/审批流程。`DRAFT`/`PAYMENT_RECORDED`/`PREPARING_SHIPMENT`/`DELIVERED`/`RESERVATION_EXPIRED` 保留为历史标签，不由 V1 新流程写入（`DELIVERED` 可选兼容，不要求）。
- `financial_state`（012）：见 §8.4。
- `risk_state`（012）：`NORMAL|FROZEN`。任一 ACTIVE `order_risk_freezes` 存在 ⇔ `FROZEN`（同事务维护）。结算、出库、释放、取消前置校验。
- `inventory_state`（013）：`NONE → RESERVED`（确认预留）→ `FULFILLMENT_LOCKED`（结算）→ `PARTIALLY_DISPATCHED`（部分出库）→ `EXHAUSTED`（全部预留已出库）或 `RELEASED`（全部/剩余预留已释放）；结算冲销/异常：无出库时回退 `RESERVED` 或保持 `FULFILLMENT_LOCKED` 清除后为 `RESERVED`；部分出库保持 `PARTIALLY_DISPATCHED`（剩余冻结）；剩余释放后 `EXHAUSTED`（已出库事实保留）或 `RELEASED`（无出库）。
- `fulfillment_state`（013）：`NOT_STARTED → READY`（结算）→ `PACKING`（开始装箱/单据草稿）→ `PARTIALLY_DISPATCHED` → `DISPATCHED`（全仓完成）→ `DELIVERED`（可选）→ `COMPLETED`（签收完成）。部分出库后订单主状态仍 `CONFIRMED`。
- 逻辑删除/归档：`soft_deleted_at`、`archived_at` 独立于主状态；默认列表过滤；`DELETE` 仅 CANCELLED 且满足 §4.6；已出库仅 ARCHIVE。
- 状态转换必须与 `order_status_history`/`order_finance_events`/`order_fulfillment_events` 中至少一条事件、审计、outbox（如适用）同事务写入。禁止仅改 `orders.status` 而不改维度/事件。

### 6.2 跨域不变量清单（按域）

**价格（R03/R04/R09）**
1. 所有页面/导入/确认/单据使用同一引擎（`pricing/engine.ts`）；整数分；`effective_unit_price_cents` 权威；任何写入 `order_plan_lines`/`order_final_lines` 的价格必须来自引擎或人工覆盖且通过审批绑定。
2. 报价/成交快照不可变：`order_items`、`order_plan_lines`、`order_pricing_snapshots`、`order_final_lines` 记录当时价格/策略；后续基础价、底价、等级、促销、例外变动不反写历史。
3. 人工改价（升/降/改回）均 `price_changed=true` → 需 `order_price_approvals`（PRICE_CHANGE，`orders.approve_price`）；审批绑定 `price_fingerprint`+`price_epoch`；数量变更/方案变更使客户接受失效但不得洗掉待改价审批（沿用 4B-05 规则）。
4. 低于底价：自动等级/促销仅在有效 `floor_price_exceptions` 覆盖时放行；人工低价计划必须 `approval_kind='BELOW_FLOOR'` 且仅 admin 批；确认事务按 §7.4 重验；审批绑定具体 plan，不跨 plan/版本复用。
5. 促销不重叠（同 SKU 有效时点最多一个 active）；默认不叠等级；`tier_stackable=true` 才叠加；固定价/比例约束；过期不改提交参考价、不复用过期例外。
6. 基础价/底价/促销/等级/例外变更不得自动取消已触发审批或重写历史成交；受影响待确认方案由 plan/confirm 阶段显式重审（409 明确错误码），不静默改价。
7. 发布/停用/冻结：`inventory_sku_freezes` ACTIVE、产品/品牌/SKU 停用/不可售、品牌授权撤销 → 阻断加购/提交/方案保存/确认；已确认订单按 R09-Q03 保留锁定并可受控履约，不因停用释放。

**财务（R05/R09）**
8. 无到账不核销、无核销不履约锁定、无锁定不出库；`financial_state='SETTLED'` 且 `risk_state='NORMAL'` 且无 ACTIVE freeze 是 dispatch 的硬前置（DB 函数 + 服务双重校验）。
9. 应收 = `order_settlements.order_total_cents`（= `orders.final_total_cents`，确认货品金额；运税线下不自动并入）；已收/已分配/手续费/超付/退款分别可追溯，不复用余额账户。
10. 一笔收款只归属一订单；同一 `(bank_account_id, bank_reference)` 唯一；`receipt_allocations.receipt_id UNIQUE`；同一申请只执行一次退款；同一 settlement 只 ACTIVE 一次（反转后可新 seq）。
11. 结算 = 有效 goods cash + 已批且未应用 fees = order_total；手续费不计业绩/等级（等级手续费口径 LEGACY-VERIFY；当前不进采购台账）；超付不计业绩/采购；`purchase_ledger` 与 `sales_performance_ledger` 只由结算/退款执行/冲销执行/线下采购审批写入（+ 等级/业绩重算）。
12. 退款执行才实际冲减（申请/批准不动台账）；GOODS 退款按实际退款日入当期负项、归属原业务员/原采购；超付退款不影响采购/业绩/等级；退款不自动改库存，退货入库/补发出库走更正。
13. 冲销只追加反向行，不改原 settlement/receipt 金额；冲销导致不再结清：未出库冻结剩余、已出库保留事实进异常；不允许通过冲销/停用/取消绕过取消审批或释放锁定。
14. 线下采购不产生订单/收款/结算；`(company_id, invoice_no)` 与凭证 sha 唯一；审批同事务写采购+业绩并重算等级；不重复计平台单。
15. 财务异常/冻结与出库并发：异常创建、dispatch、释放均锁订单并对冻结/状态二次校验（同一顺序），已发生出库不可回滚；部分出库后冻结仅阻剩余。

**库存（R02/R06/R09）**
16. `inventory_balances` 始终 `on_hand ≥ reserved + unsellable`、各值 ≥0；`reserved` 只能由 007 reserve/release、013 dispatch、更正函数修改；runtime 无 `reserved` 直接写权限。
17. 每次实际出库/回补/更正/退货/补发写唯一台账（dispatch ledger / correction ledger / movement），重试/并发不重复扣减；库存版本随每次变更递增，冲突→409。
18. 预留累计：有效出库（DISPATCH−CORRECTION_REVERSE）+ 已释放（release）≤ 预留行数量；部分出库不得超预留余量；全部出库=EXHAUSTED。
19. 盘亏不伪造库存/不删除预留：差异+冻结+待核准更正；冻结 SKU 阻断新增销售/确认；保留锁定。
20. 停用产品/品牌/仓库/客户：有有效锁定/已确认订单时不得破坏锁定与履约；仓库停用规则沿用 4B-05；新增交易被阻断。

**履约/售后（R06/R07）**
21. 结清前禁止任何出库；各仓分别登记、全部仓完成才 SHIPPED；客户不开放部分发货。
22. 出库前复核财务、风险、单据（按配置必需）、库存与预留；已离仓但登记失败进入差异流程（不得重复出库；通过更正/异常处理）。
23. 单据：必需单据按运输方式在出库前 ISSUED/PUBLISHED；CI 金额=已批成交；已发布版本不可覆盖；客户仅下载本企业已公开版本；草稿/内部附件不可访问。
24. 物流可编辑留历史；签收完成必须有客户确认或真实签收证据；不超时自动完成；物流修改不影响出库/库存/流水。
25. 售后：实际退货入库/补发出库才改库存；不重复计销售收入；错发/漏发/出库错误先走批准更正再补发；责任由经理确认；售后统计按每行 `completed_quantity` 一次；售后不自动触发退款/库存，资金与库存独立授权。
26. 装箱/报关事实快照不反写产品默认/覆盖；实际重量优先；CBM 由尺寸生成；箱内合计与订单/出库核对。

**客户/权限/安全**
27. 客户/账户/归属：销售只能操作当前归属或新建；转交事务内更新归属+历史+旧通知失效+审计；历史业绩/归属快照不变；新订单/新通知归新负责人（R02-Q02/R07-Q02）。
28. 停用客户：阻断新增交易/登录/会话，已确认订单受控后台履约；恢复不自动恢复访问；所有客户下载/附件/深链接按当前企业状态+权限重验。
29. 权限：所有 API 服务端实时校验；admin 代操作留 `on_behalf_of`+`privileged`+reason；客户不可代确认；跨租户/越权 404；导出/附件/深链接/搜索同 scope。
30. 2FA/step-up：内部未完成 MFA 的会话不得访问业务；高风险操作必须 step-up（目的+参数摘要+一次性）；重放/过期/跨账号失败；恢复码一次性；权限/停用/改密/MFA 重置撤销旧会话。
31. 逻辑删除：不删任何关联数据；DELETE 仅 CANCELLED 且资金/结算/出库/预留均清；已出库仅归档；历史读取受权限；admin 直接执行仍 step-up+原因+审计+通知。
32. 审计/outbox：所有写操作同事务写 `audit_logs`；跨域事件同事务写 `domain_outbox`（必达事件不可关）；外部发送异步、可重试、去重、不确定标记；站内消息深链接仅 ID、点击再鉴权；转交后旧人无详情。
33. 幂等/并发：所有写接口幂等键+digest；重复键不同参数 409；版本/状态冲突 409；关键并发使用行锁/唯一索引/函数原子校验；失败事务全部回滚（无部分锁定/部分台账/部分 outbox）。

---

## 7. 价格引擎、底价、例外与审批语义

实现参考：`apps/api/src/pricing/engine.ts`、`docs/v1/PRICING_ENGINE.md`、`apps/api/tests/unit/pricingEngine.test.ts`（81 tests，task-6 交付）。本节为架构约束，若细节与 PRICING_ENGINE.md 不一致，以 PRICING_ENGINE.md §2/§7 的导出函数为准并同步更新本节。

### 7.1 输入与计算顺序

- 输入（每 SKU 每行）：`baseUnitPriceCents`、`quantity`、客户 `tier {id, discountBps}`、有效时点命中的 `promotions`（显式 SKU 范围、`[startsAt, endsAt)`、status active）、`floorPriceCents`、有效 `floor_price_exceptions`、`manualUnitPriceCents?`、`PricingPolicy{tierMaxDiscountBps, promotionMaxDiscountBps, roundingMode}`（默认 5000/5000/HALF_UP，来自 `threshold_settings` `PRICING/*`）。
- 自动价（以引擎导出为准）：
  - 无促销：`tier_price = round_half_up(base × (10000 − tierBps) / 10000)`。
  - 有促销且**不叠加**（`tier_stackable=false`，默认）：促销取替等级；fixed→`fixed`；percent→`round_half_up(base × (10000 − promoBps) / 10000)`。
  - 有促销且**叠加**（`tier_stackable=true` 即获准叠加）：两折扣都生效、顺序作用：
    - fixed：`effective = round_half_up(fixed × (10000 − tierBps) / 10000)`；
    - percent：**单次** `effective = round_half_up(base × (10000 − tierBps) × (10000 − promoBps) / 10000²)`（不做逐级二次舍入；反例 base=101、tier=10%、promo=50% → 45）。
  - `tier_unit_price_cents` / `promotion_unit_price_cents` 是展示/快照明细；`effective_unit_price_cents`、`line_total_cents=effective×qty` 为权威；`breakdown` 记录步骤/舍入/叠加标记。
- 人工覆盖（`manual_override`）：任何与提交参考价不同的最终单价（升/降/改回）都需审批；`price_changed` 沿用 4B-05 比较 `unit_price_cents <> reference_unit_price_cents`。
- 上限校验：`tierBps > policy.tierMaxDiscountBps` → `tier_discount_exceeds_policy`；百分比促销 `promoBps > policy.promotionMaxDiscountBps` → `promotion_discount_exceeds_policy`；固定价须 >0、≤基础价、受底价/例外约束（不另算隐含折扣上限）；`floor > base` → `floor_exceeds_base_price`；例外 `allowed_min >= floor` → `exception_not_below_floor`；促销重叠 → `promotion_overlap`。
- `price_source` 映射：`base_price` / `tier_discount` / `promotion` / `tier_promotion`（叠加）/ `manual_override`；`engineVersion='pricing-engine-v1'`；`roundingMode='HALF_UP'`。

### 7.2 提交参考价与快照

- 客户提交订单（`POST /api/orders`）：引擎按提交时刻客户等级+有效促销+基础价计算 `reference_unit_price_cents`；`orders.pricing_mode='v1_engine'`，`order_items.reference_unit_price_cents` 快照（不因后续促销过期而重写；R04-Q09），`base_unit_price_cents` 保留基础价。4B 旧单保持 `base_reference`。
- 业务员保存方案：调用同一引擎生成计划行与 `order_pricing_snapshots(+lines)`；若全部等于参考价且无人工覆盖 → 无需价格审批（仍可能需要客户接受）；任一差异或低于底价 → `requires_price_approval=true` 并创建对应审批：普通差异 `PRICE_CHANGE`；任一 SKU 低于当前 floor → `approval_kind='BELOW_FLOOR'`（`below_floor_sku_ids` 全量列出），仅 admin 可批。若既有待批 `PRICE_CHANGE` 与新的低价同时存在，以更严格（BELOW_FLOOR）为准并保留历史审批记录。
- 快照不可变；后续计划版本变更产生新快照/新指纹/新审批绑定（沿用 4B-05：价格或数量改变使旧客户接受失效；审批绑定指纹+epoch 不可复用）。

### 7.3 底价与例外

- `product_skus.floor_price_cents`：NULL=无底价；配置校验 `floor ≤ base`；修改经 `pricing.floor.write`+step-up，写 `sku_floor_price_history`、`pricing_policy_versions`、审计、强制 admin outbox；不得隐式改写历史成交/审批，不得以降底价自动取消审批义务。
- `floor_price_exceptions`：admin 用 `pricing.exception.approve`+step-up 创建；范围=SKU+可选公司/等级/促销；`allowed_min_unit_price_cents < 当前 floor`；窗口 `[valid_from, valid_until)`；`status='ACTIVE'`；撤销留痕。引擎/确认仅接受有效且覆盖的例外；`allowedUnitPriceCents` 精确价不落库（仅引擎合成输入，用于 BELOW_FLOOR 一次性授权表达）。
- 自动价低于 floor：若无有效例外 → 阻断 `floor_price_blocked`（业务员不可保存低于底价的自动方案）；若有有效例外且 `effective ≥ allowed_min` → 允许，快照记录 `floor_exception_id`。
- 手动价低于 floor：必须 `BELOW_FLOOR` 审批（仅 admin，`pricing.exception.approve`）；批准后该精确 plan 获得一次性授权，不存在可复用的"低价例外"。

### 7.4 确认事务重验（`confirmOrder`，AT12/AT13/AT15）

在既有 4B-05 确认校验（公司/归属/权限/方案/接受/审批绑定/库存/版本）基础上，V1 增加同事务校验：
1. **SKU 可售性**：每个 SKU 无 ACTIVE `inventory_sku_freezes`；产品 `published=true`；SKU `sellable_status='active'`；品牌授权仍有效；客户公司 active；产品/品牌未停用/未删除（R09-Q03：已确认订单不因停用撤销，但确认时新增交易必须放行条件）；否则 409 `catalog_unavailable`/`sku_frozen`。
2. **底价/例外**：对每个 plan 行，按当前 `floor_price_cents` 计算：
   - 当前有效价 ≥ 当前 floor：通过（PRICE_CHANGE 审批仍按 4B 规则；若 `requires_price_approval` 则必须有匹配 APPROVED 审批）。
   - 当前有效价 < 当前 floor：必须满足以下之一，否则 409 `floor_price_reapproval_required`（显式重审；不自动取消审批/不改价/不释放预留）：
     a. 存在匹配 `price_fingerprint`+`price_epoch` 且 `status='APPROVED'` 的 `BELOW_FLOOR` 审批，且 `below_floor_sku_ids` 覆盖当前所有低于 floor 的 SKU；或
     b. 存在 ACTIVE 且窗口覆盖确认时刻、范围（SKU + company + tier/promotion 绑定）匹配的 `floor_price_exceptions`，且 `effective ≥ allowed_min`。
   - 底价上调：原仅持 `PRICE_CHANGE` 审批、批准时不低于旧底价但确认时低于新底价 → 走 (a)/(b) 重审；原已有 `BELOW_FLOOR` 审批的精确 plan → 视为 admin 已授权该精确价格，确认有效（审批不因底价变动隐式取消；仍需 APPROVED 且未被 SUPERSEDED）。
   - 底价下调：不取消任何已触发审批；审批继续按指纹/epoch 绑定有效。
   - 促销过期：按确认时刻当前有效促销/参考计算；提交参考价不改；过期促销不沿用；原 `PRICE_CHANGE` 审批若仍匹配 plan 指纹有效；若因过期导致方案价格改变→需新方案/审批/接受。
3. **支付/风险**（若已结算/异常）：确认本身发生在结算前；若订单处于异常冻结/逻辑删除等不应确认状态 → 409。确认不要求已付款。
4. **预留**：沿用 4B-05 多仓原子预留（`aoking_reserve_inventory`，`orders.inventory_state='RESERVED'`、`order_reservations` ACTIVE、`inventory_state='RESERVED'`）；确认后不设 `fulfillment_locked_at`（结算时才设）。
5. 快照/确认：`order_confirmations.pricing_snapshot_id`、`below_floor` 记录；写 `order_status_history(CONFIRMED)`、审计、outbox。

### 7.5 价格变更与待确认方案

- 基础价/底价/等级/促销/例外变更不重写历史，不自动改价/取消审批；V1 不引入后台批量重算历史订单。受影响的待确认方案在下一次读取/保存/接受/确认时显式检测：需新方案版本或 `floor_price_reapproval_required`；前端提示重审。
- 已确认/已成交订单的 `order_final_lines`、`order_pricing_snapshots` 保持不变；若需变更，走既有方案/审批/接受/重新确认规则或取消流程（受财务/库存约束）。

---

## 8. 财务核算规则（012 + 服务层）

所有金额 USD 整数分；所有资金动作由 `finance` 模块服务在单一事务内完成；`receipts`/`receipt_allocations`/`order_settlements`/`refund_executions`/`finance_reversals`/台账/事件只追加或状态更新，不物理删除。`order_settlements`/`refund_requests`/`finance_reversals` 的审批与执行均需 step-up（§12.2）。

### 8.1 核心量（每次操作在订单锁下重算）

```
order_total          = orders.final_total_cents（已确认成交货品金额；运税线下，不自动并入）
effective_goods_cash = Σ(active receipt_allocations.goods_amount_cents)
                       − Σ(executed refund_executions.amount_cents WHERE refund_kind='GOODS')
pending_overpayment  = Σ(active receipt_allocations.overpayment_cents)
                       − Σ(executed refund_executions.amount_cents WHERE refund_kind='OVERPAYMENT')
approved_unapplied_fees = Σ(fee_approvals.amount_cents WHERE status='APPROVED' AND applied_settlement_id IS NULL)
coverage             = effective_goods_cash + approved_unapplied_fees
effective_dispatched_qty = Σ(dispatch ledger: DISPATCH − CORRECTION_REVERSE)
```

不变量：`0 ≤ effective_goods_cash`；`0 ≤ pending_overpayment`；`coverage ≤ order_total`（收款分配与手续费审批都必须校验不超应付）；`receipt_amount = goods_amount + overpayment`；同一 `receipt` 只归属一订单；同一 `refund_request` 只执行一次；同一订单最多一个 ACTIVE `order_settlements`。

### 8.2 典型流程

1. **录入到账**（`finance.receipt.write`）：锁 company→order；校验订单/公司/币种/流水唯一/凭证；`goods_amount = min(amount, order_total − effective_goods_cash − approved_unapplied_fees − 已批未应用? 见下)`；`overpayment = amount − goods_amount`；写 `receipts`+`receipt_allocations`+`order_finance_events`+审计+outbox。若 `goods+overpay ≠ amount`、超分配、负数、无凭证、重复流水、币种非 USD → 拒绝。**跨订单付款**不自动拆分：请求只能指定一个 `orderId`；检测到金额超出本单应付时，超出部分单列 overpayment（不跨单），若业务实际跨单需人工分笔录入（拒绝自动跨单分配）。
2. **手续费审批**（`finance.fee.approve`）：申请→审批（批准不核销）；批准前校验 `coverage + amount ≤ order_total`；批准后可被结算应用；未应用可取消/拒绝。手续费不计业绩，当前不进入采购台账（等级手续费口径 LEGACY-VERIFY，待 Owner 确认）。
3. **整单核销**（`finance.reconcile`）：无 ACTIVE 结算、无有效出库、`coverage = order_total`、`pending_overpayment ≥ 0`、无待处理 reversing；插入 settlement（`order_total=goods_cash+approved_fee`、`overpayment_pending` 快照）、`settlement_allocations`、`settlement_fee_applications`，置 applied 字段；写 `purchase_ledger(ORDER_PURCHASE = order_total)`、`sales_performance_ledger(ORDER_NET_RECEIPT = goods_cash)`（归属订单/结算业务员归属快照）、重算等级、`financial_state`（`OVERPAID_PENDING_REFUND` if pending_overpayment>0 else `SETTLED`）、`inventory_state='FULFILLMENT_LOCKED'`、`fulfillment_state='READY'`、`order_reservations.fulfillment_locked_at/settlement_id`、`order_finance_events`、审计、必达 outbox（admin 核销通知、客户、业务员）。
   - **AT19 示例**：订单 10000；到账 6000 + 3975；批准手续费 25；`goods_cash=9975`、`approved_fee=25`、`coverage=10000` → SETTLED；业绩 +9975；采购 +10000；手续费 25 不计业绩。两笔流水按 bank ref 去重。
   - **AT20 示例**：订单 10000；到账 10200 → allocation goods=10000、overpay=200；核销后 `financial_state='OVERPAID_PENDING_REFUND'`（**不阻断核销**，但阻断发货/普通释放——保守默认，LEGACY-VERIFY 待 Owner 确认）；业绩/采购只计 10000；超付退款需 admin 批准+step-up+财务执行真退凭证；退款执行后 pending=0 → `SETTLED`，发货放行；超付退款不写负向采购/业绩。
4. **部分到账超期/取消**（R09-Q08）：有 `effective_goods_cash>0` 或 `pending_overpayment>0` 时，`aoking_release_inventory` 拒绝普通释放（`funds_not_returned`/`overpayment_not_refunded`）；保留锁定。先由 admin 批准 GOODS 退款（金额=已收 goods cash，或经取消流程确定的应退额）+ 财务执行实退；`effective_goods_cash` 归零且无待退超付、无 ACTIVE 结算、无出库后，经理/admin 批准释放（`order_release_requests.payment_verification` 可标 `refunded`，实际以函数核验为准）→ 释放成功。退回的到账记录/退款记录保留。
5. **商品退款**（`finance.refund.request` → `finance.refund.approve`+step-up → `finance.refund.execute`+step-up）：GOODS 金额 ≤ effective_goods_cash；执行后写 `refund_executions`、`order_finance_events`、负向 `purchase_ledger(ORDER_REFUND, -amount, original_entry_id=原 ORDER_PURCHASE)`、负向 `sales_performance_ledger(ORDER_REFUND, -amount, sales_user_id=原正项归属, effective_at=实退时间)`、重算等级、重算 `financial_state`、审计+outbox。跨月退款在实退当期扣减原归属业务员业绩（R09-Q12），不追改旧业绩；采购负项唯一关联原采购，窗口重算时不重复扣。执行前若订单处于已结算未出库 → 进入 `REFUND_PENDING`→执行后 `PARTIALLY_REFUNDED`/`FULLY_REFUNDED`（按剩余覆盖判定）并建 ACTIVE `order_risk_freezes(REFUND_AFTER_SETTLEMENT)` 阻断出库，待 admin 处置（结算冲销/释放/继续履约）；已出库则进入异常队列，实物不回滚。
6. **核销冲销**（`finance.reversals` target SETTLEMENT）：admin 批准（step-up）→ `finance.reconcile` 执行（另需 step-up `REVERSAL_EXECUTE`）：settlement→REVERSED；解除 allocations/fees 的 applied 字段（不清除原始分配）；追加 `purchase_ledger(ORDER_REVERSAL, -原 ORDER_PURCHASE)` 与 `sales_performance_ledger(ORDER_REVERSAL, -原 ORDER_NET_RECEIPT, 原归属)`；`orders.financial_state='REVERSED'`；若 `inventory_state='FULFILLMENT_LOCKED'` 清 `fulfillment_locked_at/settlement_id` 并回退为 `RESERVED`；建 `finance_anomalies(REVERSAL)` + `order_risk_freezes(FINANCE_ANOMALY)` + `risk_state='FROZEN'`；已出库事实保留（`PARTIALLY_DISPATCHED`/`EXHAUSTED`），剩余出库被冻结；`order_finance_events`+审计+必达 outbox。原始金额/流水不改；复盘后由 finance 重新核销（新 `settlement_seq`）或走退款/取消/售后。**禁止**通过冲销自动删库存/删出库/回滚实物。
7. **收款冲正**（target RECEIPT）：仅当该 receipt 的 allocation 未被任何 ACTIVE 结算应用（`applied_settlement_id IS NULL`）时可执行；标记 receipt/allocation `REVERSED`、写 reversal_id、重算财务状态；原行保留。用于纠正错录流水（如金额/订单/重复凭证）。若需先解绑，先做结算冲销。
8. **抽查/异常/冻结**：`finance_reviews` 可随时记录（不前置、不阻断正常发货）；发现异常或冲销/退款后置 → 创建 `finance_anomalies`（每订单最多一个 OPEN/INVESTIGATING）+ 如仍有未出库部分则 ACTIVE `order_risk_freezes`（`FINANCE_ANOMALY`）+ `orders.risk_state='FROZEN'`；`aoking_dispatch_inventory` 与释放校验 `risk_state`/freeze。解决异常（`finance.review`）→ 释放 freeze（写 `released_*`、`RISK_RELEASED` 事件、按是否还有其他 ACTIVE freeze 重算 `risk_state`）+ 审计/outbox。已发生出库不回滚。AT25：未抽查/正常订单可发货；异常与出库并发由订单行锁串行化（先异常先冻结→出库失败；先出库→异常进入已出库队列）。
9. **线下采购**（`offline_purchase.request` → `offline_purchase.approve`）：见 §4.7；批准同事务写 `purchase_ledger(OFFLINE_PURCHASE, +amount)`、`sales_performance_ledger(OFFLINE_PURCHASE, +amount, sales_user_id)`、重算等级、审计+outbox；不产生订单/收款/结算；`(company_id,invoice_no)` 与凭证 sha 唯一，防与平台单/重复凭证重复计入。

### 8.3 财务状态机（`orders.financial_state`）

| 状态 | 含义 | 进入条件（事务内重算） | 允许出库? |
|---|---|---|---|
| `UNPAID` | 无有效收款覆盖 | 无 ACTIVE 结算；且无 pending refund；`coverage=0`（或冲销后重算为 0） | 否 |
| `PARTIALLY_PAID` | 部分覆盖 | 无 ACTIVE 结算；`0 < coverage < order_total` | 否 |
| `PAID_PENDING_RECONCILE` | 覆盖足额待核销 | 无 ACTIVE 结算；`coverage = order_total`；无 approved 未执行退款 | 否（须先核销） |
| `SETTLED` | 已核销且无待退超付/退款/冲销 | ACTIVE 结算；`pending_overpayment=0`；无 approved 未执行退款；无结算后 GOODS 退款 | **是**（且 risk NORMAL、无 freeze、单据/库存满足） |
| `OVERPAID_PENDING_REFUND` | 已核销但超付待退 | ACTIVE 结算；`pending_overpayment>0`；无 approved 未执行退款 | 否（保守默认；待 Owner 确认） |
| `REFUND_PENDING` | 有已批未执行退款 | 存在 `refund_requests.status='APPROVED'`（优先级高于 SETTLED/OVERPAID；执行/拒绝/取消后重算） | 否 |
| `PARTIALLY_REFUNDED` | 结算后部分商品实退 | ACTIVE 结算；已执行 GOODS 退款 >0 且 < 原 goods_cash；无 pending refund；另有 `REFUND_AFTER_SETTLEMENT` freeze 阻断出库 | 否（除非 admin 处置解除） |
| `FULLY_REFUNDED` | 结算后商品全部实退 | ACTIVE 结算；已执行 GOODS 退款 ≥ 原 goods_cash | 否 |
| `REVERSED` | 最近一次结算被冲销且尚未重新核销 | 执行 settlement 冲销；`risk_state='FROZEN'`；无 ACTIVE 结算 | 否（剩余冻结，待处置） |

重算优先级（每次 receipt/审批/核销/退款/冲销/收款冲正后于订单锁内执行）：`REFUND_PENDING` > 若有 ACTIVE settlement → `OVERPAID_PENDING_REFUND` / `PARTIALLY_REFUNDED` / `FULLY_REFUNDED` / `SETTLED` > 否则 `coverage` 分类（`UNPAID`/`PARTIALLY_PAID`/`PAID_PENDING_RECONCILE`）；刚执行冲销时置 `REVERSED`，后续收款/退款/收款冲正等改变覆盖或解除 applied 时再按上述规则重算（重新核销后回 `SETTLED`/`OVERPAID_PENDING_REFUND`）。`orders.financial_state_updated_at` 随更新。

### 8.4 `risk_state` 与 freeze

- ACTIVE `order_risk_freezes` 存在 ⇔ `orders.risk_state='FROZEN'`（同事务）；类型：`FINANCE_ANOMALY`（异常/冲销）、`REFUND_AFTER_SETTLEMENT`、`SECURITY`、`OTHER`。解除需 `finance.review`（或对应有权模块）+ 理由；解除后若无其他 ACTIVE freeze 则 `NORMAL`。
- 冻结不改变已有出库事实、不删除预留；仅阻断后续 dispatch/普通释放/必要时的确认；已出库进入异常队列（`finance_anomalies` + 通知/审计）。
- 取消/释放与冻结互斥：释放函数要求无 ACTIVE 结算、无有效出库、无留存货款/待退超付、无 APPROVED 待执行退款、无 fulfillment lock。

### 8.5 财务/经营口径（供 P23/P30/P31）

- 确认订单额/数：按 `first_confirmed_at`（已确认订单金额 `final_total_cents`）；**不是会计收入**。
- 实收：按 `receipts.received_at` 实际到账汇总（含未核销/超付，单列）；净收：实际货品到账（扣 GOODS 退款）；退款：按 `refund_executions.paid_at` 实际退款日；待收：有效订单余额（`order_total − effective_goods_cash − approved/applied fee？` 按未结清余额口径= `order_total − 有效已分配货款 − 已批准手续费`，不低于 0；超付单独列示）；业绩：仅核销净到账货款（不含手续费、超付），按结算/退款/冲销入账期归属（退款/冲销归属原业务员当期）；采购/等级：`purchase_ledger`（订单购买=结算/线下采购；GOODS 退款/冲销负项；超付退款不冲减）。
- 库存预留/履约锁定金额：以订单成交单价估计货品金额（非成本资产价值，UI 注明）；库存周转=期间真实销售出库/期间平均实物库存（无历史显示 N/A；金额周转需成本，不伪造）；SKU 销量/金额按 `shipment_dispatch_ledger` 销售出库（不含非销售补发/更正回补，补发以售后事件统计单独列示）；售后按原销售 cohort 或处理期间分别标注；责任未定不计人员违规。
- 时间/周期：业务时区沿用订单号时区配置（UTC 存储）；月/季/年目标按该时区自然周期；同比/环比取同等周期；分母 0 显示 N/A；不计算工资提成。
- 权限先于聚合：manager 业务范围、sales 仅本人数据 + 团队排名聚合（排名不得下钻他人客户/订单明细）；导出列按范围过滤；所有聚合读真实后端表，不读前端缓存或 Mock。
- 客户视图：`/api/customer/orders/:id/finance` 只返回本企业应付/已付/退款/付款记录；隐藏银行流水、凭证、内部备注、审批、抽查、异常/冻结原因。

---

## 9. 履约、单据、物流、售后与库存更正

### 9.1 出库（P24，AT26/27）

- 入口 `POST /api/admin/fulfillment/orders/:orderId/dispatches`（或 `/api/sales/orders/:orderId/dispatches`）；权限 `fulfillment.dispatch` + 当前归属（admin 代操作 `orders.operate_on_behalf`）；manager 需独立授予。
- 前置校验（事务内，锁顺序 `company → order → reservation → inventory balances(sorted sku,wh)`）：订单 `status='CONFIRMED'`；`financial_state='SETTLED'`；`risk_state='NORMAL'` 且无 ACTIVE freeze；`inventory_state∈{FULFILLMENT_LOCKED,PARTIALLY_DISPATCHED}`；`fulfillment_state∈{READY,PACKING,PARTIALLY_DISPATCHED}`；reservation `ACTIVE|EXPIRED` 且 `fulfillment_locked_at IS NOT NULL`；行属于该 reservation/order/warehouse；`数量>0` 且 `累计有效出库+本次 ≤ 预留行数量`；库存版本/预留值匹配；必需单据规则（若配置了 shipping_method 的 PI/CI/PL 必需）均已 ISSUED 且 published_to_customer=true（按 R06-Q04 配置；未配置则无强制）；未超允许的冻结/风险。
- 每行调用 `aoking_dispatch_inventory(dispatchId, dispatchLineId, expectedInventoryVersion, expectedReserved, actorId)`（§9.6）。全部行成功后，同一事务更新：
  - 该仓已出库 = 全部预留行有效出库之和；若所有 reservation line 的效出库 = 预留数量 → `orders.inventory_state='EXHAUSTED'`、`fulfillment_state='DISPATCHED'`、`status='SHIPPED'`、`shipped_at=now()`、`order_status_history(SHIPPED, to_status='SHIPPED')`、`order_fulfillment_events(ALL_WAREHOUSES_DISPATCHED/SHIPPED)`、outbox（客户已发货、业务员/admin）；否则 `inventory_state='PARTIALLY_DISPATCHED'`、`fulfillment_state='PARTIALLY_DISPATCHED'`、`status` 保持 `CONFIRMED`（客户侧不暴露部分发货）、`order_fulfillment_events(DISPATCH_POSTED/WAREHOUSE_DISPATCHED)`。
  - 写 `shipment_dispatches`、`shipment_dispatch_lines`、审计、`order_fulfillment_events`；`v1_action_idempotency`（scope `fulfillment.dispatch`）防重试重复建单/重复扣减（函数层还有 dispatch ledger 唯一）。
  - 多仓：A 仓出库只扣 A 仓 on_hand/reserved 并记 A 仓 ledger；订单未 SHIPPED；B 仓完成后才 SHIPPED；重复 A/重试不重复扣（ledger 唯一 + 幂等键）；B 仓冻结后不可出库（函数校验 risk/freeze）。
- 超期：结算后 `fulfillment_locked_at` 存在，超期扫描不释放；`promised_ship_date` 到期提醒（`FULFILLMENT/promised_ship_overdue_notice_hours`）不释放；`shipment_dispatch_ledger` 记录真实出库；已离仓但登记失败 → 通过 `inventory_correction_requests` 差异/异常流程处理（见 §9.6），不得重复出库。
- 出库后修改/撤销：不得删除/更新 dispatch ledger；错录/错发通过 `REVERSE_DISPATCH` 更正（回补 on_hand+reserved 并追加 CORRECTION_REVERSE，effective dispatched 减少）或售后/异常；原 dispatch 行仅可标 `VOIDED_BY_CORRECTION`（保留）。已实际离仓的不得回滚实物（R09-Q15）。

### 9.2 装箱（P25，AT28）

- `packing_cartons` + `packing_carton_items`：整箱 FULL/尾箱 TAIL/混装 MIXED；`carton_no` 订单内唯一；PACKED 需三边尺寸+毛净重；CBM 生成列（cm³/1e6）；`measured_weight_kg` 实际称重优先于毛重；`shipping_marks`；DRAFT 可改/删行（允许 DELETE 仅草稿）；PACKED 后服务禁止改（409 `packing_locked`），已出库/已生成正式单据后冻结。
- 校验（事务内锁订单/读取订单行/出库）：每 SKU 箱内合计 ≤ 订单数量；尾箱/混装允许；出库前可核对箱内合计与本次出库数量（应用层）；不得伪造重量/数量；实际装箱/报关事实不反写 `product_packaging_defaults`/`sku_packaging_overrides`。
- 单据/出库快照：`order_documents.snapshot` 与 `shipment` 出库事实引用装箱数据（生成时快照；后续装箱修改不影响已 ISSUED 单据）。

### 9.3 单据（P26，AT29）

- 模板：`document_templates` + `document_template_versions`（DRAFT→PUBLISHED→RETIRED；仅 admin `fulfillment.template.manage`）；已发布版本不可覆盖，任何修改生成新 version；`document_required_rules` 按 shipping_method 配置 PI/CI/PL 必需（空=未配置不强制）；`business_defaults` 由经理 `fulfillment.defaults.manage` 维护出口商/通知人/银行引用/默认条款（非密，凭据不入库）。
- 订单单据 `order_documents`：doc_type PI/CI/PL；version 递增；DRAFT→ISSUED→SUPERSEDED（新版本）或 CANCELLED；`document_no`（建议 `{order_no}-{doc_type}-v{version}`，实际格式由实现固定并测试）；`snapshot` 不可变（含订单/最终行/成交价/币种/数量/包装报关/收货人/出口商/银行引用/条款/模板版本/生成时间）；`snapshot_digest`/`checksum`；模板渲染产物存私有存储（PDF/HTML）。生成/出具权限：负责业务员（当前归属）默认 `fulfillment.document.write`；admin；manager 独立授权；代操作 `orders.operate_on_behalf`。
- CI 货品金额必须等于已批准 `order_final_lines` 成交快照（按行与总额校验；禁止脱离订单审批改金额；差异→409 `ci_amount_mismatch`）；HS Code/申报要素取 SKU 覆盖→产品默认→本次核实输入（授权人员核实；不自动归类/申报）；PI/CI/PL 正式文件不自动申报；实际出口信息/模板由 Owner 提供（缺模板则不生成正式文件）。
- 出具（ISSUED）后不可修改；需变更→生成新版本（`supersedes_document_id`）并重新发布；旧版本保留（SUPERSEDED）。
- 公开/下载：`publish` 置 `published_to_customer=true`；客户 `GET /api/customer/documents/:id/download` 仅本企业且 `published_to_customer AND status∈{ISSUED,SUPERSEDED}`；草稿/CANCELLED/内部附件→404；内部下载需订单读范围+`fulfillment.document.write` 或 `orders.read_all`；下载不暴露存储 key；不提供公开静态 URL。
- 必需单据校验点：出库登记前按运输方式检查（已配置规则）；若 Owner/管理员未配置规则，不强制；`issue` 后可发布；出库不允许缺必需单据（AT29）。单据版本/公开状态变更写 `order_fulfillment_events`/审计/outbox。

### 9.4 物流与签收（P27，AT30）

- `order_logistics` 当前状态（transport_mode∈既有 5 值、carrier/forwarder/tracking_no/tracking_url（仅 http/https）、eta_date、status∈{PENDING,IN_TRANSIT,DELIVERED,EXCEPTION}、version）；每次 PATCH 写 `order_logistics_history`（version 递增、changed_fields、before/after、actor）+ 审计 + `order_fulfillment_events(LOGISTICS_UPDATED)`；权限 `fulfillment.logistics.write` + 当前归属（manager 独立授权；admin 代操作）；编辑物流不修改出库/库存/流水/订单金额；保留每次修改历史（R06-Q07/Q09）。
- 完成条件（R06-Q08）：`orders.status='SHIPPED'` 且（a）客户 `POST /api/customer/orders/:id/confirm-receipt` → `delivery_evidence(CUSTOMER_CONFIRMATION, customer)`；或（b）内部 `fulfillment.logistics.write` 提交真实签收证据（`SIGNED_POD`/`COURIER_PROOF`/`OTHER`，必须有 `file_storage_key+sha256`，可选 `captured_at/note`）。事务：插入 `delivery_evidence`、`order_logistics.status='DELIVERED'`（如适用）、`orders.status='COMPLETED'`、`delivered_at=completed_at=now()`、`fulfillment_state='COMPLETED'`、`order_status_history(COMPLETED)`、`order_fulfillment_events(DELIVERY_CONFIRMED/COMPLETED)`、审计、outbox（客户完成/管理员）；幂等；无证据/非 SHIPPED→409；不设超时自动完成；客户不可代签，admin 不可代客户确认。
- 出货逾期提醒：按 `promised_ship_date` + 阈值生成去重 outbox；不释放库存；`promised_ship_date` 默认由 `FULFILLMENT/default_promised_ship_days` 在确认/结算时计算，销售/经理（`fulfillment.logistics.write`）可维护并留历史/审计（R07-Q09）。

### 9.5 售后（P28，AT31/AT32）

- 登记：内部 `/api/admin/after-sales`（`after_sales.register`；manager/admin 全部，sales 当前归属；admin 代操作）或客户 `/api/customer/orders/:id/after-sales`（`customer.self` + 本企业；`reported_by_type='customer'`）→ `after_sales_cases` + `after_sales_case_lines`（issue_type/qty/unit_price snapshot；`completed/returned/replacement` 初始 0）+ `after_sales_case_events(REGISTERED)` + outbox（经理/admin；客户仅公开回执）；`sales_user_id`=登记时当前归属快照（统计用），`order_sales_user_id`=订单归属快照；可见性按当前归属（AT04）。
- 责任认定：`after_sales.liability.confirm`（manager/admin）→ `liability_status(CONFIRMED|NOT_APPLICABLE)`、owner_type/note、confirmed_by/at + event + 审计/outbox；责任未定不计人员违规。
- 实际退货/补发/换货：不直接改库存/收入；通过 `inventory_correction_requests`（`AFTER_SALES_RETURN`→行 `AFTER_SALES_RETURN_IN`；`AFTER_SALES_REPLACEMENT`→行 `AFTER_SALES_REPLACEMENT_OUT`；关联 `after_sales_case_id`/`after_sales_case_line_id`）审批（`inventory.correction.approve`）+ 独立授权执行（`inventory.correction.execute` → `aoking_apply_inventory_correction`）。函数校验 case 未 REJECTED/CANCELLED、数量不超 `issue_quantity`、SKU/订单匹配，并自增 `returned_quantity`/`replacement_quantity`；补发出库不得占用其他订单预留；实际入库/出库才改库存；不重复计销售收入（不写销售出库统计的销售数量——统计按 `shipment_dispatch_ledger` 销售出库；补发用售后事件统计）。
- 状态：`OPEN→IN_REVIEW→LIABILITY_CONFIRMED→IN_PROGRESS→COMPLETED`（需服务确认所有行已处理/关闭；`completed_quantity` 由服务按实际处理结果定稿，每行一次）；`REJECTED`/`CANCELLED` 需理由。事件 `RETURN_RECEIVED`/`REPLACEMENT_DISPATCHED`/`COMPLETED` 等由服务写（可与更正执行同事务）。
- 资金：售后不自动退款；退款须独立 `finance.refund_requests` 审批/执行（GOODS 退款可关联原订单；退货入库不自动冲减应收，由退款决定）；退款/取消/退货入库互不自动触发（R06-Q12）。
- 监管统计（`R06-S01`）：`GET /api/admin/after-sales/stats` 按日期/SKU/类型/业务员/责任聚合 `completed_quantity`（每行一次，不累加事件）；范围：admin 全部、manager 业务、sales 当前归属；`/api/admin/analytics/after-sales` 同源。
- 出库/库存错误（错发/漏发/多扣）：先经 `inventory_correction_requests`（`DISPATCH_ERROR`：REVERSE_DISPATCH/ADJUST_ON_HAND；`AFTER_SALES_REPLACEMENT` 补发；必要时调整订单/售后）批准+执行，再补发/退货；不允许直接减少原出库记录或伪造库存（R06-Q09、R09-Q10）。

### 9.6 库存更正引擎与原子函数（P29，AT31/AT26/AT25）

**函数清单（013，均 `SECURITY DEFINER`、`SET search_path=pg_catalog,public`、`REVOKE ALL FROM PUBLIC`；仅 provision 授予 runtime EXECUTE）**

| 函数 | 签名 | 作用 / 关键校验 / 错误码 |
|---|---|---|
| `aoking_dispatch_inventory` | `(p_dispatch_id uuid, p_dispatch_line_id uuid, p_expected_inventory_version bigint, p_expected_reserved integer, p_actor_id uuid) RETURNS TABLE(out_on_hand_before,out_on_hand_after,out_reserved_before,out_reserved_after,out_version_after)` | 见 §9.1。锁 dispatch→line→order→reservation→reservation_line→inventory；校验 actor active internal、dispatch POSTED、line/header 一致、order CONFIRMED+SETTLED+NORMAL+无 freeze+维度、reservation 未释放且 fulfillment_locked、行归属、累计不超预留、expected version/reserved、on_hand/reserved 足够；写 dispatch ledger（唯一，重放→`dispatch_already_applied`）、`inventory_movements('dispatch')`、更新 `on_hand`/`reserved`/version/updated_by。错误码：`dispatch_not_found|dispatch_not_posted|dispatch_line_not_found|dispatch_line_mismatch|order_not_found|order_not_dispatchable|order_not_settled|order_risk_frozen|order_not_ready_for_dispatch|reservation_not_found|reservation_not_active|reservation_not_fulfillment_locked|reservation_line_not_found|reservation_line_mismatch|dispatch_exceeds_reservation|inventory_not_found|inventory_conflict|reserved_insufficient|on_hand_insufficient|inventory_invariant_violation|dispatch_already_applied|invalid_actor` |
| `aoking_apply_inventory_correction` | `(p_correction_request_id uuid, p_actor_id uuid) RETURNS TABLE(out_correction_line_id, out_on_hand_before, out_on_hand_after, out_reserved_before, out_reserved_after, out_unsellable_before, out_unsellable_after, out_version_after)` | 只执行 APPROVED 且 `executed_at IS NULL` 的请求；锁 request→所有涉及 balances（按 sku,wh 排序）→按 line_number 逐行；校验行形状/引用归属/数量上限/库存不变量；写 `inventory_correction_ledger`（每行唯一）、`inventory_movements`、必要时 `shipment_dispatch_ledger(CORRECTION_REVERSE)` / `order_reservation_ledger(release)`；自增售后退货/补发数量；最后写 request `executed_at/by`。错误码：`correction_not_found|correction_not_approved|correction_already_executed|correction_empty|inventory_not_found|correction_reference_mismatch|discrepancy_not_found|discrepancy_not_open|dispatch_line_not_found|dispatch_not_reversible|reservation_not_reversible|reservation_line_not_found|reservation_not_found|reservation_not_releasable|order_settled|overpayment_not_refunded|release_exceeds_remaining_reservation|reservation_already_released|reserved_insufficient|after_sales_line_not_found|after_sales_case_closed|after_sales_quantity_exceeded|inventory_invariant_violation|correction_already_applied|invalid_actor` |
| `aoking_release_inventory`（同 007 签名替换） | `(p_reservation_id uuid, p_order_id uuid, p_release_request_id uuid, p_sku_id uuid, p_warehouse_id uuid, p_quantity integer, p_expected_inventory_version bigint, p_expected_reserved integer, p_actor_id uuid) RETURNS TABLE(reserved_before, reserved_after, version_after)` | 保留 007 全部校验；新增：reservation 不得 fulfillment locked；无 ACTIVE 结算；无有效出库；`effective_goods_cash≤0`、`pending_overpayment≤0`；无 APPROVED 待执行退款。错误码：`invalid_quantity|reservation_not_found|reservation_not_releasable|release_not_approved|reservation_fulfillment_locked|order_settled|order_has_dispatch|funds_not_returned|overpayment_not_refunded|refund_pending|reservation_line_mismatch|inventory_not_found|inventory_conflict|reservation_inconsistent|reservation_already_released` |

**更正行类型与语义（DB CHECK 已固化 delta 形状）**

| line_kind | 行字段（quantity/引用） | 库存效果 | 额外台账/事件 | 适用场景 |
|---|---|---|---|---|
| `ADJUST_ON_HAND` | `delta_on_hand=±quantity`、`delta_reserved=0`；`reference_discrepancy_id?` | on_hand ± q（不得违反 on_hand≥reserved+unsellable） | `inventory_movements('correction')`；若关联差异，要求 OPEN 且 SKU/仓匹配；`STOCK_COUNT_RESOLUTION` 必须关联 | 盘亏/盘点差异核准更正、错账调整 |
| `REVERSE_DISPATCH` | `delta_on_hand=+q`、`delta_reserved=+q`；`reference_dispatch_line_id` 必填 | on_hand +q、reserved +q（回补误登记出库）；要求该预留行有效出库 ≥ q，reservation 未 RELEASED | `shipment_dispatch_ledger(CORRECTION_REVERSE, correction_line_id)`、movement('correction')；effective dispatched 减少 | 出库登记错误/未实际离仓 |
| `RELEASE_RESERVED` | `delta_on_hand=0`、`delta_reserved=-q`；`reference_reservation_line_id` 必填 | reserved −q（只释放该预留行未出库余量 q≤remaining；该行未使用过 release）；要求订单无 ACTIVE 结算、`financial_state ∉ {SETTLED,OVERPAID_PENDING_REFUND}`、pending overpayment=0 | `order_reservation_ledger('release')`、movement('release')；服务在无剩余未出库且无其他预留时置 reservation RELEASED / order `inventory_state='EXHAUSTED'`（部分出库）或 `RELEASED` | 取消/冲销后处置剩余预留（R09-Q08/Q15）、部分出库冻结剩余释放 |
| `AFTER_SALES_RETURN_IN` | `delta_on_hand=+q`、`delta_reserved=0`；`reference_after_sales_case_line_id` 必填 | on_hand +q；售后退货验收实际入库 | 自增 `returned_quantity`（≤issue_quantity）；movement('return')；服务写 case event | 售后退货/换货退回入库（R06-Q12） |
| `AFTER_SALES_REPLACEMENT_OUT` | `delta_on_hand=-q`、`delta_reserved=0`；`reference_after_sales_case_line_id` 必填 | on_hand −q（只能动自由库存：on_hand−q ≥ reserved+unsellable；不得占用其他订单预留）；补发实际出库 | 自增 `replacement_quantity`（≤issue_quantity）；movement('correction')；服务写 case event；不计销售收入 | 缺货补发/换货补发（R06-Q12、R09-Q10） |

**更正流程**：申请（`inventory.correction.request`，sales 当前归属/经理/admin）→ 审批（`inventory.correction.approve`，经理/admin；申请人不得自批，admin 直接处置也需走审批或记录特权；批准不执行）→ 执行（`inventory.correction.execute`，独立授权库存人员/admin；调用函数）→ 服务同事务更新：`inventory_discrepancies.status=RESOLVED/resolution_correction_id`（如适用）、释放对应 freeze、`after_sales_case_lines.completed_quantity`/event、`orders.inventory_state/fulfillment_state`（如剩余释放完成/全出库补齐）、`shipment_dispatches.status='VOIDED_BY_CORRECTION'`（如适用）、`order_fulfillment_events(CORRECTION_EXECUTED)`、审计、必达 outbox（admin 通知：库存/出库/售后更正；业务员/客户按需）。执行失败整单回滚；函数 `executed_at` + ledger 唯一防重复执行；幂等键重放返回原结果。

**部分出库 + 财务异常（R09-Q15）处置顺序**：①异常/冲销 → 冻结剩余出库、保留出库事实；②admin 决策（继续履约/取消未出部分/售后）；③若取消未出部分：退款（GOODS 实际退未出部分；超付单独退）→ 更正 `RELEASE_RESERVED` 释放剩余预留；已出库实物按拒收/退货走售后（`AFTER_SALES_RETURN_IN` 回库）或客户接受；④不得用 `aoking_release_inventory` 整单释放（会因 `order_has_dispatch` 或 funds 守卫失败）；⑤所有步骤审计+事件+通知。`RELEASE_RESERVED` 允许部分出库订单释放剩余，但要求无 ACTIVE 结算/超付待退，且需经理/admin 审批 + 独立执行。

**盘亏/SKU 冻结（010 P07）**：录入库存时若实际 `counted_on_hand < on_hand`：写 `inventory_discrepancies`（`freeze_required = counted < reserved`）；若 `counted < reserved` 必须同事务建 `inventory_sku_freezes(ACTIVE)`；不调低 `inventory_balances.on_hand`、不动 reserved；冻结阻断加购、方案保存/接受、订单提交、确认（`sku_frozen`）；经理/admin 处置：协调补货或批准更正（可 `RELEASE_RESERVED` + `ADJUST_ON_HAND`，经函数执行后写差异 RESOLVED/释放 freeze）或 `inventory.discrepancy.manage` 释放（须理由/审计）；保留原预留锁定；不删除/伪造库存。

### 9.7 订单逻辑删除与归档（P11，AT33）

- 规则见 §4.6、ADR-V1-09。执行 `DELETE` 前在锁下复核：`orders.status='CANCELLED'`；`effective_goods_cash ≤ 0` 且 `pending_overpayment ≤ 0`；无 ACTIVE settlement；`effective_dispatched_qty = 0`（无任何 DISPATCH 或已全部 CORRECTION_REVERSE）；`order_reservations.status='RELEASED'` 或不存在；无 ACTIVE freeze/未结清退款/在途冲销；否则 409（`order_not_cancelled`/`funds_not_returned`/`order_settled`/`dispatch_exists`/`reservation_active`）。`ARCHIVE` 无此限制（任何状态；含已出库/已完成），仅隐藏于默认列表。执行写 `orders` 列 + `order_delete_requests.executed_*` + `order_status_history`（SOFT_DELETED/ARCHIVED，`to_status=当前主状态`）+ 审计 + 必达 outbox（admin、申请人、当前业务员）；不删除/不改写订单号、行、方案、审批、接受、预留、结算、收退款、台账、出库、单据、售后、日志；`orders.revision` 递增。已归档/删除订单读取需 `orders.read_all` 或 `orders.delete.approve`；客户不可见；导出/搜索/深链接同样过滤。

---

## 10. 事务、锁顺序与幂等

### 10.1 事务边界（必须单事务）

| 事务 | 主要内容（原子） | 关键锁/校验 |
|---|---|---|
| 产品/导入/图片/发布 | 业务行 + 历史/变更事件 + 审计 + outbox（如发布/通知） | 锁 batch（导入）；锁 product→SKU（排序）；发布锁 product/SKU/images；行版本/预览过期/权限重验 |
| 库存调整/差异/冻结 | 余额/movement + discrepancy/freeze + 审计 + outbox | 锁 balance/差异；版本；不写 reserved |
| 价格/底价/例外/等级停用/促销 | 配置行 + 历史/policy 版本 + 迁移/等级历史 + 审计 + 必达 outbox（底价/通知） | 锁 SKU（底价/促销重叠）；锁 tiers；锁 companies（迁移）；step-up 消费 |
| 2FA/step-up/权限/账户 | enrollment/挑战/授予 + 历史 + 会话撤销 + 审计 + outbox | 锁 user/session/challenge；一次性消费；最后 admin 保护 |
| 客户申请/审批/归属/停用 | request/user/company + history + 通知失效 + 审计 + outbox | 锁 company→请求；字母唯一；撤销会话 |
| 方案/审批/接受/确认 | 沿用 4B-05 + 快照/审批扩展 + 确认重验 + 事件 + 审计 + outbox | 4B 锁顺序（company→product→SKU→order→reservation→inventory 排序）；plan/审批/接受/预留原子 |
| 收款/手续费/核销/退款/冲销/线下采购 | 财务行 + 分配/应用 + 台账 + 等级重算 + 维度/预留锁 + 事件 + 审计 + 必达 outbox | company→order→receipts/allocations/refunds/settlements→ledger→reservation→inventory(释放/扣减时)；step-up 消费；幂等键 |
| 出库 | dispatch/dispatch_lines + ledger/movements（函数）+ 订单维度/状态/历史 + 事件 + 审计 + outbox | company→order→reservation→inventory(sorted)；每行函数；幂等 |
| 更正执行 | 函数（balances/ledger/movement/reservation ledger）+ 请求 executed + 差异/freeze/售后/订单维度 + 事件 + 审计 + outbox | 锁 request→reservation/line→balances(sorted)；仅 APPROVED 未执行 |
| 装箱/单据/物流/完成 | 文档/箱/物流 + 历史/事件 + 审计 + outbox | 锁 order；PACKED/ISSUED 后不可变；完成要求 SHIPPED+证据 |
| 售后 | case/lines/events + 审计 + outbox（库存/退款不在此事务，另行更正/退款） | 锁 case/line；责任仅经理/admin |
| 通知/告警/导出/运维 | outbox/notifications/deliveries/alerts/report/archive/backup/maintenance 元数据 + 审计 | 唯一 dedupe；租约；maintenance 唯一 ACTIVE；step-up 审批 |

**锁顺序约定（避免死锁）**：
1. 订单/客户域：`customer_companies`（FOR UPDATE/SHARE）→ `orders`（FOR UPDATE）→ 订单子表（reservation/plan/acceptance/receipt/refund/settlement/shipment/case…按依赖）→ 产品/SKU（确认/发布需 `FOR SHARE`，顺序 product 排序→SKU 排序）→ `inventory_balances` 按 `(sku_id, warehouse_id)` 排序（多行先全部按序加锁再处理）。
2. 确认（4B-05 既有）：company → products(sorted) → skus(sorted) → order → …；V1 保持并在其后增加 freeze/floor/exception 只读校验（freeze 表可 FOR SHARE；必要时先锁 SKU/冻结）。
3. 出库/更正函数内部：order → reservation → reservation_line → inventory(single/sorted)；应用须先锁 company→order，再调用函数；多行出库/更正建议应用先按序预锁 balance 或按序逐行调用，保证跨订单并发顺序一致。
4. 配置：促销锁受影响 SKU（排序）；底价/基础价锁 SKU；等级停用锁 tiers→companies（按 id 排序）；导入锁 batch→products/skus（排序）。
5. 权限：锁目标 internal_user → 更新 grants → 撤销 sessions → history/outbox。
6. 只读聚合不锁业务行；报表导出读取一致性快照（REPEATABLE READ 或单语句/时间点过滤），不阻塞写入。

### 10.2 幂等

- **订单域**：继续使用 `order_action_idempotency`（007，绑定 operation/actor/order/company/authorization/payload_digest/result）。V1 新增 order-scoped 动作（删除申请/审批、出库、确认收货、售后登记等）可复用该表（`company_id` 必填；`authorization_id` 可空；`order_id` 传入）以保持统一；实现时在权限/归属/订单锁之后先 `replayIdempotentResult`，成功后 `storeIdempotentResult`。
- **非订单域**：`v1_action_idempotency`（scope, actor_type, actor_id, idempotency_key UNIQUE；payload_digest；result；resource_type/id）。scope 约定（实现固定使用，避免冲突）：`catalog.product.save`、`catalog.publish`、`catalog.media.confirm`、`catalog.import.commit`（另加批次自然键）、`inventory.adjust`、`inventory.discrepancy.create|resolve`、`inventory.freeze.release`、`inventory.correction.create|decision|execute`、`pricing.base.save`、`pricing.floor.save`、`pricing.exception.create|revoke`、`pricing.tier.save|deactivate`、`pricing.promotion.save|status`、`finance.receipt.create`、`finance.fee.create|decision`、`finance.settle`、`finance.refund.create|decision|execute`、`finance.reversal.create|decision|execute`、`finance.review.create|close`、`finance.anomaly.resolve`、`finance.freeze.release`、`finance.offline.create|decision`、`fulfillment.packing.save`、`fulfillment.document.create|issue|publish|supersede`、`fulfillment.logistics.update`、`fulfillment.delivery.confirm`、`after_sales.register|liability|status`、`accounts.sales.create|update|status`、`customers.profile.create|update`、`customers.request.create|decision`、`customers.assign`、`customers.status`、`security.mfa.reset|sessions.revoke`、`rbac.roles.set|permissions.set`、`intelligence.target.save`、`intelligence.threshold.save`、`intelligence.followup.save|complete`、`intelligence.note.save`、`notifications.channel.save|test`、`notifications.template.save|activate`、`alerts.ack|resolve|test`、`ops.maintenance.request|approve|start|end`、`ops.settings.save`、`ops.backup.record`、`ops.audit_archive.create`。
- 规则：key 8–128；canonical JSON（键排序）sha256→`payload_digest`；同 scope+actor+key：digest 相同→返回存储 `result`（不重复执行）；digest 不同→409 `idempotency_conflict`；插入与业务状态同事务；并发同键通过 UNIQUE + 重读比对（参考 007 `storeIdempotentResult`）。自然唯一键（银行流水、dispatch/correction ledger、`(company,invoice_no)`、报告 `(requester,key)`、批次 `idempotency_key`）作为第二道防线。
- 版本/并发：库存调整/更正/出库要求 `expectedVersion`/`expectedReserved`；订单修改/取消/方案要求 `expectedRevision`/`expectedPlanVersion`；预留延期/释放要求 `expectedReservationVersion`（现有）；其余可编辑记录用 `expectedUpdatedAt` 或行锁+幂等键并返回 409 `version_conflict`/`state_conflict`，提示刷新。冲突不产生部分写入。
- **失败注入（AT23/AT24/AT26）**：核销/冲销/出库/更正/退款/线下采购事务中任一写入（台账、等级、预留锁、outbox、audit）失败必须整单回滚；外部发送在事务外，通道失败不回滚已完成业务，仅标记 delivery 失败/重试；worker 崩溃后 `in_flight` 租约过期可重领（`lease_expires_at`）；模糊超时→`uncertain` 不自动重发至成功，需人工核实/重放（记录 `replay_count`）。

---

## 11. 通知、outbox、渠道与告警

### 11.1 `domain_outbox`（011）语义

- 业务事务只 INSERT 一行（或按接收者事件一行），字段：`id`（eventId）、`event_type`（应用注册表，自由 text）、`category_id`（6 类 FK）、`aggregate_type/aggregate_id`、`order_id/company_id`（可空）、`payload`（**仅内部引用与最小参数**；不含密钥/完整凭证/群机器人 secret；深链接参数只放 ID/tab）、`dedupe_key` UNIQUE（`outbox:v1:<semantic>`，如 `outbox:v1:settlement:<settlementId>:admin` 或统一由 worker 按 eventId+recipient+channel 生成投递键；outbox 自身事件键建议 `event:<eventType>:<aggregateId>:<occurrence>`）、`mandatory`、状态、`attempts/max_attempts`、`next_attempt_at`、租约字段、`last_error_code/summary`、`delivered_at/completed_at/cancelled_at`、`replay_count`。
- 状态（outbox 与 deliveries 统一小写）：`pending → in_flight → delivered | retry → in_flight … | dead_letter`；模糊超时→`uncertain`（可人工/重放核实）；取消→`cancelled`；不再重试→`dead_letter`。`retry` 用指数退避+抖动；`max_attempts`（outbox 默认 8、delivery 默认 6）；`uncertain` 不自动重复发送到可能已成功的接收方。
- worker 流程：领取 `pending/retry` 且 `next_attempt_at<=now()` 或租约过期 `in_flight`（`FOR UPDATE SKIP LOCKED`，写入 `locked_by/lease_expires_at`）→ 复核**当前**业务状态：收件人资格（当前归属/权限/账号/公司状态/公开状态）、事件是否仍适用（如转交后旧业务员不再通知；已取消/已删除订单不发送详情）→ 解析通道（in_app 必建；email/webhook/ws 按 event_types + 偏好 + mandatory）→ 渲染模板（缺模板/缺映射：in_app 仍发，外部跳过/失败并告警）→ 创建 `notifications`（in_app）与 `notification_deliveries`（每收件人每通道一行，`dedupe_key=outbox:v1:<eventId>:<recipientType>:<recipientId>:<channel>` UNIQUE）→ 外部发送 → 回写 status/attempts/error/health；聚合 outbox 状态（全部 delivered→delivered；有 dead_letter→dead_letter；有 uncertain→uncertain；否则 retry/pending，若部分成功部分重试仍 retry；不设 partial 枚举）。`in_app` delivery 行可在创建 notification 时直接 `delivered`。
- 旧 `order_notifications`：保留 4B-05 写入；worker 可同样消费 `pending` 行（sales→内部收件人；customer→本企业客户账户；重定向/去重键 `legacy:<id>`；置 `sent`/`failed`+`sent_at`；转交时旧行 `cancelled` 现有逻辑保留）。V1 新业务事件不再写 `order_notifications`；旧 4B 事件（方案/审批/预留等）继续由 4B 代码写入，worker 统一投递到站内/邮件（客户关键节点/内部站内）。
- 必达事件（`mandatory=true`，绕过偏好、不可关闭）：核销完成（admin 通知，R02-S01）、逻辑删除/归档、权限/角色变更、底价修改（admin 通知，R09-Q04）、库存/出库/售后更正（admin 通知，R09-Q10）、退款/冲销审批与执行（admin/相关）、安全事件/MFA 重置/会话强制下线、告警事件、维护/恢复。普通内部事件默认站内；客户关键节点邮件（提交、确认、核销、发货、签收/完成、取消/退款按模板配置）。

### 11.2 站内消息与深链接

- `notifications`：每收件人一行（`recipient_type∈{internal,customer}`）；`category_id` 6 类 `order|finance|approval|inventory|security|system`（售后→order、跟进→system、库存更正→inventory、核销/退款→finance、审批→approval、安全/权限→security、系统/告警→system）；`deep_link` 规则：`/?tab=<tab>&order=<orderUuid>` 或 `/?tab=notifications&notification=<id>`；DB CHECK 仅允许 `/` 开头、≤500、无 `://`、无 `token`；服务层再校验参数白名单（只允许 `tab/order/notification` 等 ID/短枚举；不带客户名/金额/SKU/凭证/email）；点击时重新鉴权与当前归属/公开状态校验；失效/越权→404 不泄露内容。
- `notification_reads`：`POST /:id/read` upsert；`POST /read-all` 批量（仅本人未读）；未读数=notifications left join reads；分类未读；倒序游标分页。
- 待办（`/api/sales/todos`、`/api/admin/todos`）不是通知：从真实状态派生（待确认订单、待改价审批、待收款/部分到账、预留将到期/超期、待发货、售后待处理、跟进到期、待审批更正/退款/冲销等）；**读通知不完成待办**；待办随真实状态消失；点击跳转 Drawer/筛选清单（`/?tab=<tab>&order=<id>`）。
- 客户通知：`/api/customer/notifications` 仅本企业公开事件；转交不影响客户通知；停用客户后不再投递新通知（既有可读性按公开/历史策略），深链接再鉴权。
- 模板（014 `notification_templates`）：按 `template_key + channel + locale` 版本；`in_app` 最小文案；`email` 四语言（en 回退）；`wecom_group_webhook` 仅最小任务摘要 + 登录深链接 + `mentioned_list`（当前负责业务员 WeCom UserID）；`wecom_ws_alert` 仅严重系统告警给 admin；缺模板→站内仍发（可用通用安全摘要）/外部失败并告警；真实客户邮件文案 Owner 审核前保持邮件总开关 false。

### 11.3 渠道配置与安全（R09-S01、R08-Q11/S01）

- `notification_channels`：`email`（SMTP host/port/from/tls；凭据加密）、`wecom_group_webhook`（群机器人 URL/群 ID；host allowlist）、`wecom_ws_alert`（WS 网关/租户；凭据加密）。`config` 仅非密；`credentials_ciphertext` AES-256-GCM（`SECURITY_ENCRYPTION_KEY`）只写不读回；API 任何响应均脱敏（仅显示 configured/未配置、host 摘要）；启用条件由 DB CHECK 强制（凭证+allowed_hosts+event_types）；默认全部 disabled；`notifications.email.enabled`/`notifications.webhook.enabled`/`alerts.websocket.enabled` 总开关默认 false。
- 测试发送：仅 admin+step-up `CHANNEL_TEST`；只能发管理员/专用测试群；记录审计；响应不暴露 secret/完整 URL。
- Webhook/SMTP/WS 发送（backend-intel `notifications/security.ts`）：仅 https（SMTP TLS）；URL host 必须在 `allowed_hosts` 精确匹配；DNS 解析后拒绝私网/回环/链路本地/元数据/保留地址；禁重定向/userinfo/非标准端口（按配置）；禁止 @all；缺 WeCom 映射不群发、站内正常并告警 admin；群消息只含固定文案+任务深链接+@当前负责人，不含客户名/金额/SKU/订单隐私参数（R09-S01）；日志仅 `https://host/…`，密钥/凭据/完整群 URL 脱敏，不落日志/DB 明文/响应；轮换密钥使用 `credentials_key_version`+`SECURITY_ENCRYPTION_KEY` 版本化。
- WS 告警：长连接心跳、指数退避重连、发送回执、失败告警；`channel_health` 记录；与邮件/站内独立发送互不阻断；服务器全宕机由外部云监控独立探活（外部配置，不在 DB）；WS 永不接收/执行外部指令（R09-S01）。
- 告警 `alert_incidents`：`incident_key` 去重（如 `ops:outbox_lag:<bucket>`/`backup:age:<date>`/`finance:...`）；严重级别；`open→acknowledged→resolved`；通知 admin 站内+邮件+WS；`first_notified_at`；解决需说明；不静默重开（新 occurrence 新 key）；所有告警事件写审计。
- 数据最小化：outbox payload 与 notification body 不存不必要的客户敏感信息；群/公开通道仅摘要；客户邮件按模板；必达事件不受偏好；用户偏好 `notification_preferences` 仅作用于非必达。

---

## 12. 安全边界

### 12.1 认证、2FA、密码与会话（R08-Q01–Q05/Q14）

- **密码**：沿用 scrypt 参数（016384/8/1）与现有哈希格式；**长度/强度按是否启用 2FA**：启用 2FA 最低 12 位；未启用最低 15 位；拒绝弱密码（字母+数字、不含用户名、≤128、常见弱口令/重复/序列由密码策略实现；阈值在 `system_settings` 记录）。`changePassword` 校验后撤销旧会话、创建新会话、清 `password_reminder_dismissed_at`/`must_change_password`；首登提醒可跳过（P02.1 现有），跳过不绕过 2FA。
- **2FA**：内部强制 TOTP；客户自愿（未启：15 位密码；启用：12 位+可关闭需密码/TOTP）。登录：密码通过→若内部或已启用 MFA 的客户→`auth_sessions.mfa_pending=true`（不返回业务数据；仅 `/api/auth/mfa/*`、`/session` 受限、logout 可用）→TOTP/恢复码验证→`mfa_verified_at`、pending=false、重算会话；未绑定内部用户只能走 enroll（PENDING→ACTIVE）。TOTP：RFC 6238 30s 步长、允许 ±1 步窗口、`last_used_step` 条件更新防重放、失败限流（`login_attempts` key `mfa:<userId>`）、secret 加密、恢复码仅哈希+一次性原子消费、重置/停用/敏感权限变更撤销会话。
- **恢复**：普通内部 MFA/恢复码全失：admin `security.manage`+step-up，核实身份（线下/受控渠道），重置 enrollment（REVOKED）、撤销会话、强制重绑、审计+通知；客户恢复码/2FA 重置经相同受控流程或客户自身已登录 MFA 流程；admin 全失按 R09-Q14 预配置受控服务器恢复（CLI/运维、验证身份、撤销旧会话、审计、通知、强制重绑）；**禁止邮件直解锁**、固定管理员密码、测试 2FA bypass、默认密钥。
- **会话**：内部 idle 30m、absolute 12h；客户 idle 24h、absolute 30d（配置项设置，服务端判定；后台心跳/自动轮询不续人工闲置：区分人工请求与轮询端点，轮询不改 `last_seen_at/idle_expires_at` 或单独策略；前端隐藏仅体验）；Secure HttpOnly SameSite cookies、CSRF 双提交（既有）、登录暴力保护（锁定/退避）、会话撤销列表；session 变更/权限变更/停用后旧会话失效；`auth_sessions.revoked_reason` 记录原因。
- **step-up**：`POST /api/auth/step-up` 需当前会话（已 MFA 验证）+ 密码 + TOTP；绑定 `purpose + action_digest`；TTL 300s（可配）；一次性；业务事务内消费（`FOR UPDATE`）；`action_digest` 必须覆盖关键参数（金额、对象 id、目标值、原因摘要）防参数调包；失败/过期/重放、其他账户/会话/操作→401/403；不延长会话；挑战表仅存 token 哈希。**强制 step-up 目的**：`FLOOR_PRICE_CHANGE`（底价）、`FLOOR_EXCEPTION_APPROVE`（例外创建/撤销）、`REFUND_APPROVE`、`REFUND_EXECUTE`、`REVERSAL_APPROVE`、`REVERSAL_EXECUTE`、`ACCESS_CHANGE`（角色/权限）、`ORDER_DELETE`（删除审批/执行/直接执行/归档审批）、`SECURITY_RESET`（MFA 重置/会话强制撤销）、`SECURITY_POLICY_CHANGE`（FINANCE/SECURITY/OPS 阈值、安全设置）、`CHANNEL_TEST`（渠道/告警测试）、`MAINTENANCE_APPROVE`（维护/恢复审批/启动）。方案：R08-Q04 明列项已覆盖；执行侧也要求 step-up 以覆盖 AT43 对"退款/冲销未经 step-up"的测试；非高风险业务不强制 step-up。
- **RBAC 管理**：仅 admin（`rbac.manage`）；拒绝授予 admin-only key 给非 admin；拒绝自提权/创建 admin；保护最后一个 admin；授予/撤销撤销目标会话；admin 账号操作审计；`sales_writer`/`auditor` 不扩大；secrets 不写日志。

### 12.2 上传、附件、导出与 SSRF

- **产品图片**：仅 jpeg/png/webp、≤4MiB、校验文件头/MIME/尺寸、随机存储名、sha256、路径穿越拒绝、恶意 SVG 拒绝（不接受 SVG）、原图与衍生图分离权限；图片工作台暂存区与产品图片命名空间隔离；删除软删保留历史引用；孤儿清理保留引用记录；批量上传并发限制/限流。
- **私有附件**：财务凭证/退款凭证/线下采购凭证/交付证据/售后证据/导出文件/单据产物存私有命名空间；仅专门鉴权下载端点；DB 只存 storage key/sha/mime/size；响应设 `Content-Disposition: attachment`、`X-Content-Type-Options: nosniff`、`Cache-Control: no-store`；客户只见公开单据/公开售后信息；客服/业务员按 scope；禁止直接静态映射；下载/预览审计（高敏）。
- **导出**：`report_exports` 记录请求者/范围/参数摘要/幂等键/状态/过期/文件；下载重验当前权限+范围+归属+未过期；不提供 bearer token 查询参数；导出列按角色过滤（sales 不含他人客户明细；财务敏感字段仅 `finance.export`；审计仅 `audit.export`）；CSV 输出防公式注入（单元格以 `=+-@` 开头加前缀/转义）；文件私有、过期清理；导出操作审计。
- **SSRF/外发**：渠道 URL 必须 https、host allowlist、DNS 解析校验非私网/回环/链路本地/元数据/保留、禁重定向与 userinfo、端口限制；Webhook key/Bot secret/SMTP 密码加密存储、`SECURITY_ENCRYPTION_KEY`、日志脱敏、不返回客户端；测试发送仅 admin+step-up；不接收/执行外部指令；邮件头注入防护（模板参数转义）；附链接只用同源深链接。
- **XSS/SQLi/CSRF/IDOR**：参数化 SQL（`pg` 占位符）；输出转义/模板自动转义（单据/邮件模板变量转义）、CSP（如由 Caddy/Express 配置）；CSRF 双提交保持；所有对象查询带 company/ownership 过滤，越权 404；管理端与客户端 DTO 分离；不返回内部 SQL/堆栈/连接串；错误码稳定受控。
- **生产 Real-only**：`NODE_ENV=production`、`VITE_REAL_AUTH` 构建断言、禁 Mock/演示管理员/默认密钥；启动检查 `SECURITY_ENCRYPTION_KEY`、DB runtime 密码、cookie Secure、反代信任跳数、外部通道配置完整性；缺密钥/配置 fail-closed；Caddy 仅 80/443，API/PG/worker 内网，不映射 5432/4000；镜像不可变 digest；迁移 owner 与 runtime 分离；禁止 `docker compose down -v` 与删生产卷；staging/prod 隔离。
- **维护/恢复**：`ops.maintenance.manage`+step-up；ACTIVE 维护窗口期间业务写 fail-closed（503 `maintenance_mode`）；恢复需 admin 批准、备份校验、隔离演练；禁止网页直接还原 DB；恢复前评估新增真实交易，优先前向修复；备份/恢复元数据不存凭据；日常备份/恢复由独立脚本/维护角色执行（不扩大 runtime 权限）。
- **审计**：`audit_logs` append-only（runtime INSERT/SELECT）；敏感字段脱敏（密码/密钥/完整凭证/银行账号/TOTP secret 不写）；记录 actor/role/target/before-after/reason/request/session/on_behalf/step-up/privileged/source；审计写失败回滚业务（同事务）；归档加密（`audit_archive_runs`）；普通在线 365 天后归档、关键证据单独保留、删除禁用；维护角色可回写 `archived_at/archive_run_id` 与创建 archive 行（不在 runtime 授权）。
- **运维基线**：Ubuntu 24.04 LTS、2vCPU/4GB 起步；健康检查 `/api/health`、`/api/ready`（要求 `schema_version='v1.0'` 且 `014` 已应用）、worker 心跳/outbox lag/备份年龄/磁盘/API p95/错误率/外部探活；阈值来自 `threshold_settings`；告警到站内/邮件/WS；每月安全与备份检查、每季度隔离恢复演练；容量/压测为环境门禁（P38），不得以迁移存在宣称容量达标。

---

## 13. 运行时授权清单（`provision-runtime-role.ts`）

> 本任务不改 provision 脚本。Lead 在 `provision-runtime-role.ts` 中**保留现有 001–009 全部授权**，并追加以下 V1 授权（幂等；在 `api:migrate` 后、`api:start` 前执行）。示例角色名 `aoking_runtime` 代表 `RUNTIME_DB_USER` 的引用标识。**不要**授予 runtime DDL、DELETE（除下表明列例外）、`inventory_balances.reserved` 或 `audit_logs` UPDATE/SELECT 之外写权；维护/备份/归档/清理使用独立维护角色或 CLI（仅其可 UPDATE `audit_logs.archived_at/archive_run_id`、DELETE 归档/过期文件记录等）。

### 13.1 既有表的 V1 追加

```sql
-- RBAC 授予/撤销（现有仅 SELECT）
GRANT INSERT, DELETE ON internal_user_roles, internal_user_permissions TO aoking_runtime;
-- legacy outbox worker 回写发送时间（现有 UPDATE(status, cancelled_at)）
GRANT UPDATE (sent_at) ON order_notifications TO aoking_runtime;
-- 012 履约锁（现有列级 UPDATE 不含新列）
GRANT UPDATE (fulfillment_locked_at, fulfillment_lock_settlement_id) ON order_reservations TO aoking_runtime;
-- 其余既有表新列已由 4B 的表级/列级授权覆盖：
--   orders / customer_companies / customer_users / internal_users / auth_sessions /
--   product_skus / product_images / products / inventory_movements / audit_logs(INSERT)
--   / order_items / order_plans / order_plan_lines / order_price_approvals /
--   order_final_lines / order_confirmations / order_status_history / order_notifications(INSERT)
--   / inventory_import_* / order_release_requests(INSERT 列含 payment_verification) 等。
```

### 13.2 新表授权（按迁移）

```sql
-- 010_v1_catalog.sql
GRANT SELECT ON product_translations, sku_translations, series_translations,
  feature_tag_translations, catalog_category_translations,
  product_packaging_defaults, sku_packaging_overrides,
  media_upload_batches, media_upload_items, product_image_history,
  product_import_batches, product_import_rows, product_import_commit_results,
  catalog_change_events, inventory_discrepancies, inventory_sku_freezes TO aoking_runtime;
GRANT INSERT, UPDATE, DELETE ON product_translations, sku_translations,
  series_translations, feature_tag_translations, catalog_category_translations TO aoking_runtime;
GRANT INSERT ON product_packaging_defaults, sku_packaging_overrides,
  media_upload_batches, media_upload_items, product_image_history,
  product_import_batches, product_import_rows, product_import_commit_results,
  catalog_change_events, inventory_discrepancies, inventory_sku_freezes TO aoking_runtime;
GRANT UPDATE (packaging_type, units_per_carton, carton_length_cm, carton_width_cm,
  carton_height_cm, carton_gross_weight_kg, carton_net_weight_kg, hs_code,
  customs_name_en, customs_name_zh, customs_material, customs_origin_country,
  customs_unit, customs_usage, declaration_elements, updated_by_user_id, updated_at)
  ON product_packaging_defaults, sku_packaging_overrides TO aoking_runtime;
GRANT UPDATE (status, item_count, note, updated_at) ON media_upload_batches TO aoking_runtime;
GRANT UPDATE (width_px, height_px, match_kind, suggested_product_id, suggested_sku_id,
  matched_product_id, matched_sku_id, image_category, status, bound_image_id,
  bound_sku_id, error_code, confirmed_by_user_id, confirmed_at, updated_at)
  ON media_upload_items TO aoking_runtime;
GRANT UPDATE (status, committed_at, committed_by_user_id, committed_by_label,
  failure_code, failure_message) ON product_import_batches TO aoking_runtime;
GRANT UPDATE (status, resolution_correction_id, resolved_by_user_id, resolved_by_label,
  resolved_at, resolution_note, updated_at) ON inventory_discrepancies TO aoking_runtime;
GRANT UPDATE (status, released_by_user_id, released_by_label, released_at, release_reason)
  ON inventory_sku_freezes TO aoking_runtime;

-- 011_v1_commercial.sql
GRANT SELECT ON mfa_enrollments, mfa_recovery_codes, step_up_challenges,
  access_change_history, customer_account_requests, sales_assignment_history,
  order_delete_requests, customer_tiers, tier_migration_batches, customer_tier_history,
  sku_price_history, sku_floor_price_history, floor_price_exceptions,
  pricing_policy_versions, promotions, promotion_skus,
  order_pricing_snapshots, order_pricing_snapshot_lines,
  notification_categories, domain_outbox, notifications, notification_reads,
  v1_action_idempotency TO aoking_runtime;
GRANT INSERT ON mfa_enrollments, mfa_recovery_codes, step_up_challenges,
  access_change_history, customer_account_requests, sales_assignment_history,
  order_delete_requests, customer_tiers, tier_migration_batches, customer_tier_history,
  sku_price_history, sku_floor_price_history, floor_price_exceptions,
  pricing_policy_versions, promotions, promotion_skus,
  order_pricing_snapshots, order_pricing_snapshot_lines,
  domain_outbox, notifications, notification_reads, v1_action_idempotency TO aoking_runtime;
GRANT INSERT, DELETE ON promotion_skus TO aoking_runtime;
GRANT UPDATE (status, secret_ciphertext, secret_key_version, last_used_step, verified_at,
  revoked_at, revoked_by_user_id, revoke_reason, updated_at) ON mfa_enrollments TO aoking_runtime;
GRANT UPDATE (used_at, used_ip_hash, revoked_at) ON mfa_recovery_codes TO aoking_runtime;
GRANT UPDATE (status, consumed_at, consumed_action) ON step_up_challenges TO aoking_runtime;
GRANT UPDATE (status, decided_by_user_id, decided_by_label, decided_at, decision_note,
  resulting_customer_user_id, credential_issued_at, credential_delivery_note, updated_at)
  ON customer_account_requests TO aoking_runtime;
GRANT UPDATE (status, decided_by_user_id, decided_by_label, decided_at, decision_note,
  executed_by_user_id, executed_by_label, executed_at, step_up_challenge_id,
  privileged_direct, updated_at) ON order_delete_requests TO aoking_runtime;
GRANT UPDATE (name, name_en, discount_bp, min_purchase_cents, active, sort_order,
  replaced_by_tier_id, disabled_at, disabled_by_user_id, updated_at) ON customer_tiers TO aoking_runtime;
GRANT UPDATE (status, revoked_by_user_id, revoked_by_label, revoked_at, revoke_reason)
  ON floor_price_exceptions TO aoking_runtime;
GRANT UPDATE (name, note, discount_type, fixed_unit_price_cents, discount_bp,
  starts_at, ends_at, timezone, tier_stackable, status, disabled_at,
  disabled_by_user_id, updated_at) ON promotions TO aoking_runtime;
GRANT UPDATE (status, attempts, next_attempt_at, last_attempt_at, locked_at, locked_by,
  lease_expires_at, last_error_code, last_error_summary, delivered_at, completed_at,
  cancelled_at, replay_count, updated_at) ON domain_outbox TO aoking_runtime;
GRANT UPDATE (read_at) ON notification_reads TO aoking_runtime;

-- 012_v1_finance.sql
GRANT SELECT ON finance_bank_accounts, receipts, order_settlements, receipt_allocations,
  settlement_allocations, fee_approvals, settlement_fee_applications, finance_reversals,
  refund_requests, refund_executions, finance_reviews, finance_anomalies,
  order_risk_freezes, offline_purchase_requests, purchase_ledger,
  sales_performance_ledger, order_finance_events TO aoking_runtime;
GRANT INSERT ON finance_bank_accounts, receipts, order_settlements, receipt_allocations,
  settlement_allocations, fee_approvals, settlement_fee_applications, finance_reversals,
  refund_requests, refund_executions, finance_reviews, finance_anomalies,
  order_risk_freezes, offline_purchase_requests, purchase_ledger,
  sales_performance_ledger, order_finance_events TO aoking_runtime;
GRANT UPDATE (display_name, bank_name, account_last4, currency, active,
  updated_by_user_id, updated_at) ON finance_bank_accounts TO aoking_runtime;
GRANT UPDATE (status, reversed_at) ON receipts TO aoking_runtime;
GRANT UPDATE (status, reversed_at, reversal_id) ON order_settlements TO aoking_runtime;
GRANT UPDATE (applied_settlement_id, reversed_at, reversal_id) ON receipt_allocations TO aoking_runtime;
GRANT UPDATE (status, decided_by_user_id, decided_by_label, decided_at, decision_note,
  applied_settlement_id, applied_at, updated_at) ON fee_approvals TO aoking_runtime;
GRANT UPDATE (status, decided_by_user_id, decided_by_label, decided_at, decision_note,
  approval_step_up_challenge_id, executed_by_user_id, executed_by_label, executed_at,
  execution_note, updated_at) ON finance_reversals TO aoking_runtime;
GRANT UPDATE (status, decided_by_user_id, decided_by_label, decided_at, decision_note,
  approval_step_up_challenge_id, executed_at, updated_at) ON refund_requests TO aoking_runtime;
GRANT UPDATE (status, findings, closed_at, closed_by_user_id, close_note, updated_at)
  ON finance_reviews TO aoking_runtime;
GRANT UPDATE (status, resolved_by_user_id, resolved_by_label, resolved_at,
  resolution_note, updated_at) ON finance_anomalies TO aoking_runtime;
GRANT UPDATE (status, released_by_user_id, released_by_label, released_at, release_note)
  ON order_risk_freezes TO aoking_runtime;
GRANT UPDATE (status, decided_by_user_id, decided_by_label, decided_at, decision_note,
  updated_at) ON offline_purchase_requests TO aoking_runtime;

-- 013_v1_fulfillment.sql
GRANT SELECT ON shipment_dispatches, shipment_dispatch_lines, shipment_dispatch_ledger,
  after_sales_cases, after_sales_case_lines, after_sales_case_events,
  inventory_correction_requests, inventory_correction_lines, inventory_correction_ledger,
  packing_cartons, packing_carton_items, document_templates, document_template_versions,
  document_required_rules, order_documents, business_defaults,
  order_logistics, order_logistics_history, delivery_evidence,
  order_fulfillment_events TO aoking_runtime;
GRANT INSERT ON shipment_dispatches, shipment_dispatch_lines,
  after_sales_cases, after_sales_case_events,
  packing_cartons, packing_carton_items, document_templates, document_template_versions,
  document_required_rules, order_documents, business_defaults,
  order_logistics, order_logistics_history, delivery_evidence,
  order_fulfillment_events TO aoking_runtime;
GRANT INSERT (id, case_id, order_id, order_item_id, sku_id, product_code, sku_code,
  issue_type, issue_quantity, unit_price_cents, description, created_at, updated_at)
  ON after_sales_case_lines TO aoking_runtime;
GRANT INSERT (id, request_type, order_id, company_id, discrepancy_id, after_sales_case_id,
  reason, evidence_storage_key, evidence_sha256, requested_by_user_id,
  requested_by_label, requested_at, created_at, updated_at)
  ON inventory_correction_requests TO aoking_runtime;
GRANT INSERT (id, request_id, line_number, sku_id, warehouse_id, line_kind, quantity,
  delta_on_hand, delta_reserved, reference_dispatch_line_id,
  reference_reservation_line_id, reference_after_sales_case_line_id,
  reference_discrepancy_id, note, created_at) ON inventory_correction_lines TO aoking_runtime;
GRANT UPDATE (status, note) ON shipment_dispatches TO aoking_runtime;
GRANT UPDATE (status, liability_status, liability_owner_type, liability_owner_note,
  liability_confirmed_by_user_id, liability_confirmed_by_label, liability_confirmed_at,
  liability_note, closed_at, updated_at) ON after_sales_cases TO aoking_runtime;
GRANT UPDATE (completed_quantity, description, updated_at) ON after_sales_case_lines TO aoking_runtime;
GRANT UPDATE (status, decided_by_user_id, decided_by_label, decided_at, decision_note,
  updated_at) ON inventory_correction_requests TO aoking_runtime;
GRANT UPDATE (carton_no, carton_type, sort_order, length_cm, width_cm, height_cm,
  gross_weight_kg, net_weight_kg, measured_weight_kg, shipping_marks, status,
  updated_by_user_id, updated_at) ON packing_cartons TO aoking_runtime;
GRANT UPDATE (quantity) ON packing_carton_items TO aoking_runtime;
GRANT DELETE ON packing_carton_items TO aoking_runtime;
GRANT UPDATE (name, description, active, updated_by_user_id, updated_at)
  ON document_templates TO aoking_runtime;
GRANT UPDATE (body_template, checksum, change_note, status, published_by_user_id,
  published_by_label, published_at, updated_at) ON document_template_versions TO aoking_runtime;
GRANT UPDATE (required, active, updated_by_user_id, updated_at)
  ON document_required_rules TO aoking_runtime;
GRANT UPDATE (status, document_no, snapshot, snapshot_digest, storage_key,
  storage_mime_type, storage_byte_size, checksum, issued_by_user_id, issued_by_label,
  issued_at, published_to_customer, published_at, published_by_user_id,
  supersedes_document_id, updated_at) ON order_documents TO aoking_runtime;
GRANT UPDATE (value, description, updated_by_user_id, updated_at) ON business_defaults TO aoking_runtime;
GRANT UPDATE (transport_mode, carrier, forwarder, tracking_no, tracking_url, eta_date,
  status, version, updated_by_user_id, updated_by_label, updated_at)
  ON order_logistics TO aoking_runtime;

-- 014_v1_intelligence_ops.sql
GRANT SELECT ON sales_targets, customer_followups, customer_notes, customer_note_versions,
  threshold_settings, system_settings, notification_channels, wecom_user_mappings,
  notification_templates, notification_preferences, notification_deliveries,
  channel_health, alert_incidents, audit_retention_policies, audit_archive_runs,
  audit_archive_items, backup_runs, restore_drills, maintenance_windows,
  report_exports TO aoking_runtime;
GRANT INSERT ON sales_targets, customer_followups, customer_notes, customer_note_versions,
  threshold_settings, system_settings, notification_channels, wecom_user_mappings,
  notification_templates, notification_preferences, notification_deliveries,
  channel_health, alert_incidents, audit_archive_runs, audit_archive_items,
  backup_runs, restore_drills, maintenance_windows, report_exports TO aoking_runtime;
GRANT UPDATE (period_end, target_amount_cents, note, set_by_user_id, set_by_label, updated_at)
  ON sales_targets TO aoking_runtime;
GRANT UPDATE (followup_type, content, next_contact_at, status, completed_at,
  updated_by_user_id, updated_at) ON customer_followups TO aoking_runtime;
GRANT UPDATE (content, version, updated_by_user_id, updated_by_label, updated_at)
  ON customer_notes TO aoking_runtime;
GRANT UPDATE (value, description, updated_by_user_id, updated_at)
  ON threshold_settings, system_settings TO aoking_runtime;
GRANT UPDATE (name, status, config, credentials_ciphertext, credentials_key_version,
  allowed_hosts, event_types, last_tested_at, updated_by_user_id, updated_at)
  ON notification_channels TO aoking_runtime;
GRANT UPDATE (wecom_userid, active, mapped_by_user_id, updated_at)
  ON wecom_user_mappings TO aoking_runtime;
GRANT UPDATE (subject_template, body_template, active, updated_by_user_id, updated_at)
  ON notification_templates TO aoking_runtime;
GRANT UPDATE (in_app_enabled, email_enabled, webhook_enabled, updated_at)
  ON notification_preferences TO aoking_runtime;
GRANT UPDATE (status, attempts, next_attempt_at, last_attempt_at, locked_at, locked_by,
  lease_expires_at, delivered_at, provider_message_id, response_code,
  last_error_code, last_error_summary, replay_count, updated_at)
  ON notification_deliveries TO aoking_runtime;
GRANT UPDATE (last_success_at, last_failure_at, last_error_code, consecutive_failures,
  last_checked_at, updated_at) ON channel_health TO aoking_runtime;
GRANT UPDATE (status, first_notified_at, acknowledged_by_user_id, acknowledged_at,
  resolved_by_user_id, resolved_at, resolution_note, updated_at)
  ON alert_incidents TO aoking_runtime;
GRANT UPDATE (status, row_count, archive_storage_key, archive_sha256, encryption_key_ref,
  manifest, started_at, completed_at, error_code) ON audit_archive_runs TO aoking_runtime;
GRANT UPDATE (status, started_at, completed_at, source_snapshot_at, size_bytes,
  checksum_sha256, storage_location_ref, encryption_key_ref, manifest, rpo_minutes,
  error_code, notes, updated_at) ON backup_runs TO aoking_runtime;
GRANT UPDATE (status, started_at, completed_at, duration_seconds, verified_checks,
  rpo_minutes, rto_minutes, performed_by_user_id, notes, updated_at)
  ON restore_drills TO aoking_runtime;
GRANT UPDATE (status, approved_by_user_id, approved_by_label, approved_at,
  step_up_challenge_id, started_at, ended_at, backup_run_id, restore_drill_id,
  notes, updated_at) ON maintenance_windows TO aoking_runtime;
GRANT UPDATE (status, file_storage_key, file_mime_type, file_sha256, file_byte_size,
  row_count, expires_at, completed_at, error_code, updated_at)
  ON report_exports TO aoking_runtime;

-- 013 原子函数（与 007 一样在 provision 中 REVOKE PUBLIC 后仅授予 runtime）
REVOKE EXECUTE ON FUNCTION aoking_dispatch_inventory(uuid, uuid, bigint, integer, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION aoking_apply_inventory_correction(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION aoking_release_inventory(uuid, uuid, uuid, uuid, uuid, integer, bigint, integer, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION aoking_reserve_inventory(uuid, uuid, uuid, uuid, integer, bigint, bigint, integer, uuid) TO aoking_runtime;
GRANT EXECUTE ON FUNCTION aoking_release_inventory(uuid, uuid, uuid, uuid, uuid, integer, bigint, integer, uuid) TO aoking_runtime;
GRANT EXECUTE ON FUNCTION aoking_dispatch_inventory(uuid, uuid, bigint, integer, uuid) TO aoking_runtime;
GRANT EXECUTE ON FUNCTION aoking_apply_inventory_correction(uuid, uuid) TO aoking_runtime;
```

### 13.3 授权清单核对结果（隔离库实测）

- 授权 SQL 在全新 001–014 库上以独立测试角色执行 **exit 0**（无表/列名错误）。
- 有效权限核对：V1 授权后 DELETE 仅出现在 9 张表：2 张既有权限关联表（`internal_user_roles`、`internal_user_permissions`）、5 张纯翻译表（`catalog_category_translations`、`feature_tag_translations`、`product_translations`、`series_translations`、`sku_translations`）、`promotion_skus`、`packing_carton_items`；其余新表与既有业务表无 DELETE（`packing_cartons` 草稿作废用 `CANCELLED`，不授予 DELETE）。
- `has_column_privilege('inventory_balances','reserved','UPDATE')=false`；`has_table_privilege('audit_logs','UPDATE')=false`；`has_column_privilege('inventory_correction_requests','executed_at','UPDATE')=false`（仅 SECURITY DEFINER 函数写）；`order_reservations.fulfillment_locked_at`/`order_notifications.sent_at` 可更新（V1 必需）。
- 函数：`aoking_dispatch_inventory`/`aoking_apply_inventory_correction`/`aoking_release_inventory` 对 runtime `EXECUTE=true`，对 `PUBLIC=false`；`aoking_reserve_inventory` 保持既有授权。
- 未纳入 runtime 的维护动作（由独立维护角色/CLI 执行）：更新 `audit_logs.archived_at/archive_run_id`、清理过期文件/归档、备份/恢复实际执行、密钥轮换。若 worker 复用 runtime 角色，则上述 outbox/delivery 列 UPDATE 与函数 EXECUTE 已覆盖其需要；`in_app` 通知、台账、事件均由 runtime 写入。
- **重要**：在 provision 更新前，新路由/worker 将因缺表权限失败；007 `aoking_release_inventory` 因签名不变、EXECUTE 授权仍有效，可先于 provision 工作（向后兼容）。

---

## 14. P03–P40 映射（表 / 权限 / 接口 / 验收）

| 任务 | 迁移 | 关键表 / 函数 | 关键权限 key | 主要接口前缀 | 验收 / 备注 |
|---|---|---|---|---|---|
| P03 产品/SKU 字段、包装报关默认/覆盖 | 010 | product_translations、sku_translations、series/tag/category_translations、product_packaging_defaults、sku_packaging_overrides、products.style、sku.sort_order | catalog.write（读 catalog.read） | `/api/admin/catalog/*`、`/api/catalog` 客户投影 | AT06/07/09；实际装箱快照在 013，不反写产品 |
| P04 图片工作台、批量匹配、人工确认 | 010 | product_images 扩展、media_upload_batches/items、product_image_history | media.write；发布 `catalog.publish` | `/api/admin/catalog/media/*`、图片接口 | AT09；匹配仅建议，confirm 才绑定；发布至少主图+每可售色图 |
| P05 CSV/XLSX 新增/更新、差异预览、原子导入 | 010 | product_import_batches/rows/commit_results、catalog_change_events、sku_price_history | catalog.write；价格列另需 pricing.base.write | `/api/admin/catalog/product-imports/*` | AT06/07；预览过期/行版本/权限重验/整批原子/幂等；不可发布/删除/改底价 |
| P06 独立录入/发布/价格/图片权限、发布条件、变更历史 | 010/011 | 权限 010 六项+011、catalog_change_events、product_image_history、sku_price_history、sku_floor_price_history、pricing_policy_versions | catalog.write/media.write/catalog.publish/pricing.base.write/pricing.floor.write | 各写接口按粒度鉴权 | AT06/07/09；旧 catalog.manage 仅 admin 兼容，不得绕过 |
| P07 人工库存、盘亏差异、SKU 冻结 | 010/013 | inventory_discrepancies、inventory_sku_freezes、inventory_movements 扩展、更正请求/函数 | inventory.adjust、inventory.discrepancy.manage、inventory.correction.* | `/api/admin/inventory/*`、`/api/sales/inventory/corrections` | AT10；保预留/不伪造库存；冻结阻断销售与确认 |
| P08 统一订单 Drawer 外壳与 4B-06 回归 | 无新表 | 复用既有 orders/方案/审批 + 各域聚合读接口 | 读权限 + 操作权限同服务端 | `/api/admin/orders/:id`、`/api/sales/orders/:id`、深链接 `/?tab=order&order=<id>` | 前端任务；服务端按状态/权限返回可用操作；旧 4B-06 回归 |
| P09 强制内部 2FA、客户自愿、密码/会话/恢复/step-up | 011 | mfa_enrollments、mfa_recovery_codes、step_up_challenges、auth_sessions/internal_users/customer_users 扩展 | security.manage、rbac.manage；登录/MFA 会话 | `/api/auth/mfa/*`、`/api/auth/step-up`、`/api/admin/security/*` | AT41/42/43、AT-AUTH-01；内部强制、12/15 位、恢复码一次性、step-up 绑定/防重放 |
| P10 RBAC、员工账户、客户申请审批、归属转交 | 011 | access_change_history、customer_account_requests、sales_assignment_history、客户/员工扩展列 | accounts.manage_sales、customers.*、rbac.manage、security.manage | `/api/admin/account-requests`、`/api/sales/customer-account-requests`、`/api/admin/customer-companies/:id/assignment`、`/api/admin/sales-users`、`/api/admin/access/*` | AT02/03/04/38/43；经理无提权；转交撤销旧通知/会话、历史业绩不变 |
| P11 多采购确认账户、管理员代操作、订单逻辑删除 | 011（+既有 007） | 复用 buyer_confirmation_authorizations；order_delete_requests、orders 删除/归档列 | orders.operate_on_behalf、orders.delete.request/approve、orders.manage_confirmers | `/api/admin/order-delete-requests`、`/api/admin/orders/:id/delete`、`/api/sales/orders/:id/delete-requests` | AT05/33/43；多买方沿用 007 独立实例；admin 代操作 audit；删除仅 CANCELLED 且资金/出库清；已出库仅归档 |
| P12 基础价、SKU 底价、变更历史及通知 | 010/011 | product_skus.floor_price_cents、sku_price_history、sku_floor_price_history、floor_price_exceptions、pricing_policy_versions | pricing.base.write、pricing.floor.write、pricing.exception.approve | `/api/admin/pricing/*` | AT11/12/43；底价 step-up+admin 必达通知+历史；不改历史成交/审批 |
| P13 客户等级配置、保护、晋降级、停用迁移 | 011 | customer_tiers、customer_tier_history、tier_migration_batches、companies.tier_id、threshold_settings(PRICING) | pricing.tier.manage | `/api/admin/pricing/tiers`、`/api/customer/tier` | AT34；停用指定替代+迁移记录；保级/无采购窗口 LEGACY-VERIFY 配置；手续费不计等级（待确认） |
| P14 限时促销、叠加及范围期限低价例外 | 011 | promotions、promotion_skus、floor_price_exceptions、pricing_policy_versions | promotions.manage、pricing.exception.approve | `/api/admin/pricing/promotions`、`/floor-exceptions` | AT11/12/14；非重叠、默认不叠加、例外 SKU/范围/期限/admin/step-up |
| P15 统一价格引擎、报价快照、审批、预留 | 011（+既有 007/010） | order_pricing_snapshots(+lines)、order_plans/plan_lines/price_approvals/items/final_lines/confirmations 扩展、floor_price_exceptions | pricing.base/floor/exception、orders.approve_price、orders.operate_on_behalf、sales.write | `/api/sales/orders/:id/plans`、`/api/admin/order-approvals/*`、`/api/orders/:id/plan-decision` | AT11–AT16；引擎以 PRICING_ENGINE.md 为准；BELOW_FLOOR 仅 admin；确认重验 §7.4；4B-05 指纹/epoch/预留保留 |
| P16 站内分类消息、待办、业务员工作台基础 | 011 | notification_categories、notifications、notification_reads、domain_outbox、v1_action_idempotency；待办派生 | notifications.read | `/api/notifications`、`/api/customer/notifications`、`/api/sales/todos` | AT37/38；分类/未读/倒序/已读/深链接；读通知不完成待办；必达事件 |
| P17 商业、权限及库存并发专项回归 | 010/011/013 | 全部上述 + 原子函数/唯一索引/版本 | 全部 | 全部 | AT02/05/11–17/34/38/43/44；并发/幂等/越权/回滚专项 |
| P18 财务授权、多笔到账、凭证、重复流水保护 | 012 | finance_bank_accounts、receipts、receipt_allocations、order_finance_events、v1_action_idempotency | finance.read/receipt.write、finance.bank_accounts.manage | `/api/admin/finance/receipts`、`/api/sales/finance/receipts` | AT18/21；银行流水唯一；单收单一订单；凭证私有 |
| P19 手续费审批、整单核销、履约锁定、采购/业绩台账 | 012 | fee_approvals、settlement_fee_applications、order_settlements、settlement_allocations、purchase_ledger、sales_performance_ledger、order_reservations 锁列 | finance.fee.approve、finance.reconcile、finance.read | `/api/admin/finance/fee-approvals`、`/finance/orders/:id/settle` | AT19/23/34/35；整单核销同事务写台账/等级/锁定/outbox；经理无默认核销；手续费不计业绩 |
| P20 超付退款、退款审批、实际退款登记 | 012 | refund_requests、refund_executions、finance_reversals(RECEIPT) | finance.refund.request/approve/execute | `/api/admin/finance/refunds`、`/refunds/:id/executions` | AT20/22/24/43；超付单列不形成余额；退款审批 admin+step-up；实退凭证；超付退款不冲采购/业绩；阻断发货保守默认 |
| P21 冲销、抽查、异常冻结及恢复 | 012 | finance_reversals(SETTLEMENT)、finance_reviews、finance_anomalies、order_risk_freezes | finance.reversal.approve、finance.reconcile、finance.review | `/api/admin/finance/reversals`、`/reviews`、`/anomalies` | AT24/25；冲销追加反向；抽查独立；异常冻结剩余出库、已出库进队列；并发串行 |
| P22 线下采购审批、等级金额、跨月退款业绩归属 | 012 | offline_purchase_requests、purchase_ledger、sales_performance_ledger、customer_tier_history | offline_purchase.request/approve、finance.refund.execute、pricing.tier.manage | `/api/admin/finance/offline-purchases`、`/api/sales/finance/offline-purchases` | AT34/35；审批去重；原归属业绩；跨月退款当期扣原业务员；等级窗口不重复扣 |
| P23 财务 UI、客户付款记录、财务导出及对账 | 012/014 | order_finance_events、report_exports、finance 视图 | finance.read、finance.export、customer.self | `/api/admin/finance/reconciliation`、`/exports`、`/api/customer/orders/:id/finance` | AT18/36/44；客户 DTO 脱敏；导出仅授权+列过滤+幂等；对账口径可追溯 |
| P24 多仓实际出库、发货权限、并发幂等扣减 | 013 | shipment_dispatches/lines/ledger、orders 维度、aoking_dispatch_inventory、order_fulfillment_events | fulfillment.dispatch（独立）；orders.operate_on_behalf | `/api/admin/fulfillment/orders/:id/dispatches`、`/api/sales/orders/:id/dispatches` | AT25/26/27；先结清后出库；各仓分别；全部仓才 SHIPPED；函数原子扣减/防重 |
| P25 实际装箱、尾箱混装、毛净重、CBM | 013 | packing_cartons/items | fulfillment.pack | `/api/admin/fulfillment/orders/:id/packing` | AT28；PACKED 尺寸/毛净重；CBM 生成；实际值不反写产品 |
| P26 PI/CI/PL、报关、模板、版本与授权下载 | 013 | document_templates/versions、document_required_rules、order_documents、business_defaults | fulfillment.document.write、fulfillment.template.manage、fulfillment.defaults.manage | `/api/admin/fulfillment/*documents*`、`/api/customer/documents/:id/download` | AT29；CI=成交快照；版本冻结；客户仅公开本企业；必需单据按运输方式 |
| P27 物流、客户进度、签收、完成、出货逾期 | 013 | order_logistics/history、delivery_evidence、order_fulfillment_events、orders 时间列 | fulfillment.logistics.write；客户 confirm | `/api/admin/fulfillment/orders/:id/logistics`、`/delivery-confirmations`、`/api/customer/orders/:id/confirm-receipt` | AT27/30；修改留历史；客户确认/真实证据；不超时自动完成；逾期提醒不释放 |
| P28 售后登记、责任认定、换退补发 SKU 统计 | 013 | after_sales_cases/lines/events、更正请求（关联） | after_sales.register、after_sales.liability.confirm、analytics.read | `/api/admin/after-sales`、`/api/sales/after-sales`、`/api/customer/orders/:id/after-sales`、`/after-sales/stats` | AT31/32；责任经理；统计按 completed_quantity 一次；实际退/补经更正；不自动退款 |
| P29 出库异常更正、售后库存联动及财务履约回归 | 013（+012/010） | inventory_correction_requests/lines/ledger、aoking_apply_inventory_correction、aoking_release_inventory 替换、orders 维度 | inventory.correction.request/approve/execute、inventory.discrepancy.manage、finance.review | `/api/admin/inventory/corrections`、`/inventory/discrepancies`、`/sku-freezes` | AT31/25/26/44；审批/执行分离；函数原子/幂等；部分出库+异常处置；释放守卫 |
| P30 经理经营 Dashboard、客户/SKU/库存分析 | 014 | 聚合查询（purchase/performance/dispatch/receipts/refund/tier/after_sales） | analytics.read | `/api/admin/analytics/*` | AT36；真实聚合、口径说明、范围隔离、N/A、不进成本/工资 |
| P31 个人业绩、团队排名、目标、跟进与备注 | 014 | sales_targets、customer_followups、customer_notes(+versions)、thresholds(CUSTOMER) | analytics.read、targets.manage、followups.write | `/api/admin/sales-targets`、`/customers/:id/followups|notes`、`/api/sales/*` | AT35/36/37；排名无他人明细；目标月/季/年；跟进提醒；版本历史；内部/客户可见分离 |
| P32 快速订货、历史复购、SKU 批量数量 | 无新表 | 复用 004/005/011/015（当前价格/MOQ/库存/freeze 重验） | sales.write（当前归属）、cart 客户 | `/api/cart`、`/api/orders`、`/api/catalog`、（前端复购投影） | AT37；不得沿用过期成交价/绕共享购物车；每次重验 |
| P33 企业微信 Webhook 及当前业务员@、客户关键邮件 | 011/014 | domain_outbox、notification_deliveries、notification_channels、wecom_user_mappings、notification_templates | notifications.config.manage | `/api/admin/notifications/*`；worker | AT38/39；@当前负责人（映射缺失不群发→告警）；仅最小摘要+深链接；真实凭据 gate |
| P34 WebSocket 严重告警及独立外部监控 | 014 | notification_channels(wecom_ws_alert)、channel_health、alert_incidents、domain_outbox/deliveries | alerts.manage | `/api/admin/alerts/*`；worker | AT40；心跳/重连/回执/失败告警；三通道独立；外部监控配置在环境（gate） |
| P35 审计、365 天归档、安全中心、权限加固 | 011/014 | audit_logs 扩展、audit_retention_policies、audit_archive_runs/items、access_change_history、report_exports(AUDIT_LOGS) | audit.read、audit.export、audit.archive.manage、rbac.manage、security.manage | `/api/admin/audit-logs`、`/api/admin/ops/audit-*`、`/api/admin/security/*`、`/api/admin/access/*` | AT41–44/47；append-only；归档加密+校验；删除禁用；权限/step-up/会话撤销 |
| P36 小时级 DB 恢复、异地加密备份、媒体一致性恢复 | 014 | backup_runs、restore_drills、maintenance_windows；实际备份/恢复脚本（环境） | ops.backup.manage、ops.maintenance.manage | `/api/admin/ops/*` | AT46；元数据/演练记录/维护门禁；真实备份目的地与恢复演练 gate pending；禁止网页还原 DB |
| P37 生产强制 Real、Docker、HTTPS、CI 及发布管理 | 无新表 | 部署配置/镜像/CI/健康检查（Lead/运维） | settings.manage、ops.* | `/api/health`、`/api/ready` | AT45/49；Real-only 断言、缺密钥 fail-closed、只读确认；需 Lead/环境 |
| P38 容量、并发、图片和导入压测及性能优化 | 无新表 | 索引/分页/限流/队列；压测脚本（环境） | — | — | AT48；真实服务器压测 gate pending；不得声称已达容量 |
| P39 RC 全功能集成、隔离真实环境、内部验收准备 | 全部 | 全量 | 全部 | 全部 | AT49/50；QA/Lead/Owner；外部环境 gate |
| P40 试运行准备、生产配置核验、缺陷修复及发布材料 | 全部 | 全量 + 配置/运维文档（Owner 提供） | 全部 | 全部 | AT50；真实试运行/正式发布仅 Owner 批准；本任务不执行 |

---

## 15. LEGACY-VERIFY、验证证据、风险与待办

### 15.1 已落实的隔离验证（可复现证据）

环境：临时隔离容器 `akdv1-arch-sqlcheck`（`postgres:16.4-alpine`，无端口映射/无卷，会话结束删除），不接触任何既有实例或业务数据。
1. **全新库顺序迁移**：创建 `archfresh`，按 `migrate.ts` 语义对 001–014 **每个文件单事务**（`psql -1 -v ON_ERROR_STOP=1`）执行 → 全部 exit 0；`schema_version='v1.0'`；14 个迁移全部应用。
2. **幂等重跑**：在已应用库上对 010–014 逐个再次单事务执行 → 全部 exit 0（重复 `CREATE ... IF NOT EXISTS`/命名约束 DO 块/权限 `ON CONFLICT DO NOTHING`/`CREATE OR REPLACE FUNCTION` 生效）；011 首次演练曾发现 `floor_price_exceptions.promotion_id` 前向引用（已改为建 `promotions` 后补 FK），修复后通过。
3. **函数场景演练（事务内 ROLLBACK）**：构造结算后订单（余额 100/20，预留 10，履约占位），实测：
   - `aoking_dispatch_inventory` 出库 4 → on_hand 96 / reserved 16 / v2；重复同 line 重放（新版本值）→ `dispatch_already_applied` 拒绝；无重复扣减。
   - 更正 `REVERSE_DISPATCH` 4 → 回补 100/20 / v3，追加 `CORRECTION_REVERSE` 台账；随后出库 4 → 96/16 / v4。
   - 释放守卫：履约占位 → `reservation_fulfillment_locked`；已结算/锁定解除但存在有效收款 → `funds_not_returned`（后模拟收款冲正→通过）；有效出库存在 → `order_has_dispatch`；干净未结算订单（无出库/无资金）→ 释放成功（reserved 10→0, v8）。
   - 更正 `RELEASE_RESERVED` 6 → reserved 16→10 / v5；售后退货入库 2 → 98/10 / v6、`returned_quantity=2`；售后补发出库 1 → 97/10 / v7、`replacement_quantity=1`；dispatch ledger 3 行（DISPATCH×2 + CORRECTION_REVERSE×1）、correction ledger 4 行、movements 6 行含 `dispatch`/`correction`/`return`/`release`，金额/前后值自洽。
4. **授权清单实测**：独立测试角色应用 §13 全部 GRANT → exit 0；核对：DELETE 仅出现于 9 张预期表（6 关联/翻译 + `promotion_skus` + `packing_carton_items` + 既有 `internal_user_roles`/`internal_user_permissions` 计入 9 项）；`inventory_balances.reserved` UPDATE=false、`audit_logs` UPDATE=false、`inventory_correction_requests.executed_at` UPDATE=false；三个函数对 runtime EXECUTE=true、对 PUBLIC=false。
5. **未执行项（如实声明）**：未运行 `npm run api:test`、`npm run api:test:db`、前端/Real E2E、Docker smoke、真实企微/WS/邮件/备份/恢复、真实设备、容量压测、Owner UAT（依赖 Lead 集成 readiness/db.test/provision 及外部环境）。本交付为架构+SFE 迁移演练，不宣称功能/验收/上线完成。

### 15.2 LEGACY-VERIFY 与保守默认（Owner 确认前）

| 项 | 当前实现/默认 | 影响与下一步 |
|---|---|---|
| 等级折扣上限 50%、促销上限、叠加规则 | `threshold_settings` PRICING 的 `tier_max_discount_bp`/`promotion_max_discount_bp` seed 5000；叠加按 `tier_stackable` 逐促销获准；顺序/舍入按 PRICING_ENGINE.md（叠加固定价在 fixed 上再折、叠加比例单次舍入） | 不写死为永久规则；Owner 确认后改配置/引擎；AT11/12/14 需按确认值验收 |
| 无采购降级（18 个月/每 12 个月）与 12 个月采购窗口 | `threshold_settings` PRICING 配置；等级重算服务读取；当前不改历史等级 | 需 Owner 确认起算点与退款/冲销对窗口的精确影响；历史等级不计追溯改 |
| 手续费是否计入客户等级采购额 | 当前**不计入**（采购台账只记订单购买/线下采购/退款/冲销；手续费仅参与核销覆盖） | 待 Owner 确认；若计入，调整采购台账写入（保留业绩不计手续费） |
| 超付退款前是否允许发货 | **阻断**（`OVERPAID_PENDING_REFUND` 非 `SETTLED`）；`REFUND_PENDING` 也阻断 | 主规范列为验收时确认的技术安全默认；确认后仅改确认/出库校验与状态 |
| 超过 312h 硬上限后的补款/恢复 | 不自动突破/重开/释放；超期仍锁定；走 admin 处置（退款+释放/异常/售后） | 需 Owner 明确受控恢复流程；AT22 按保守流程验收 |
| 价格舍入与运税 | 整数分 HALF_UP（引擎单次/顺序按 PRICING_ENGINE.md）；运税线下，不自动并入成交/核销/单据 | 历史舍入细节与运税范围待核验；单据/结算按线下确认边界 |
| 审计保留（5 年/法定） | 普通在线 365 后加密归档；关键证据保守 1825 在线下限；**删除全部禁用**；待法务/Owner | 归档检索/历史范围/隐私删除独立受控流程；R08-Q07 |
| 售后统计口径 | 按每行 `completed_quantity`（事件处理量，非去重问题件）；按类型/责任/期间标注 | 与"问题件"去重差异需 Owner 验收确认 |
| 真实运营参数/模板/凭据 | 模板/业务默认/渠道/目标/价格/库存/人员均为空或 seed 技术默认；通道默认 disabled | 上线前 Owner 提供；真实试运行/P40 为外部门禁 |

### 15.3 风险与交接事项

1. **Lead 必做集成（阻塞 V1 运行）**：
   - `readiness.ts`：`EXPECTED_SCHEMA_VERSION='v1.0'`、`REQUIRED_MIGRATION='014_v1_intelligence_ops.sql'`（否则当前 readiness 会因 010 写入 `v1.0` 而报 `version_mismatch`）。
   - `db.test.ts`：迁移清单/`rowCount=14`/`schema_version='v1.0'`/drift 基线拷贝；其它集成测试在全新库上跑 001–014（本迁移未撤销任何旧权限；旧插入依赖默认值/可空列；`aoking_release_inventory` 同签名替换且 V1 表空时守卫恒通过，旧 4B-05 释放测试不受影响）。
   - `provision-runtime-role.ts`：按 §13 追加授权（尤其新表、RBAC INSERT/DELETE、`order_reservations` 新列、`order_notifications.sent_at`、三个函数 EXECUTE 与 REVOKE PUBLIC）。未更新前，V1 新路由/worker 将报权限错误；旧 4B 路由与 007 释放函数仍可运行。
   - `app.ts`：挂载新路由（`/api/admin/finance`、`/api/admin/fulfillment`、`/api/admin/after-sales`、`/api/admin/analytics`、`/api/admin/notifications`、`/api/admin/alerts`、`/api/admin/ops`、`/api/admin/access`、`/api/admin/security`、`/api/admin/pricing`、`/api/customer/*`、`/api/notifications` 等），注意更具体路由先于 `/api/admin` 旧路由挂载；CSRF/缓存头/限流统一。
2. **实现注意点**：
   - `orders` 维度更新必须与状态/事件/outbox 同事务；不要在旧代码路径只改 `status` 而遗漏维度（旧 4B 路径在 V1 中不改主状态，除确认/取消；确认应写 `inventory_state='RESERVED'`；取消/释放应更新 `inventory_state`/`fulfillment_state` 或保持 NONE/RELEASED 一致）。
   - `aoking_dispatch_inventory` 与更正函数要求应用先锁 `company→order` 再调用；多行按 `(sku,warehouse)` 排序；错误码映射：`*_conflict`→409、`*_not_approved`/`*_not_settled`/`*_risk_frozen`/`*_not_dispatchable`/`*_fulfillment_locked`/`*_has_dispatch`/`funds_not_returned`/`overpayment_not_refunded`/`refund_pending`/`*_exceeds_*`/`*_already_*`→409，`*_not_found`→404（或按函数上下文 409），`invalid_*`/`*_mismatch`→400，`inventory_invariant_violation`→409/422；不得把 SQL 原文返回前端。
   - 收款分配与手续费审批并发：同一订单锁下校验 `coverage ≤ order_total`，防止两请求同时把覆盖推过总额；结算与退款/冲销/出库同订单锁串行。
   - `aoking_release_inventory` 同签名替换：若旧 4B 测试先于 013 迁移运行会使用 007 版本；应用 013 后自动用新守卫；`order_release_requests` 旧 CHECK 已放宽可接受 `refunded`，旧请求 `unpaid` 仍合法。
   - 逻辑删除的 `DELETE` 预校验与执行校验都要做（状态可能在审批期间变化）；`ARCHIVE` 不清 `soft_deleted_at`；两者默认列表过滤；`orders.soft_delete_request_id` 回填。
   - 转交：`order_notifications` 旧待发取消 + `domain_outbox` 待处理事件在 worker 发送前复核当前归属/权限；`notifications` 已生成的历史行点击时按当前权限再鉴权（旧业务员 404/403 无详情）；`delivery` 未发送者可取消/跳过（`cancelled`）。
   - 附件存储：产品图片/私有附件/导出/单据产物使用不同命名空间与随机 key；路径穿越/类型/大小校验；客户下载只走鉴权端点；清理孤儿保留历史引用。
   - `SECURITY_ENCRYPTION_KEY` 32 字节 base64 或 64 hex；生产缺失/非法 fail-closed；轮换用 key version；TOTP secret 与 channel 凭据不得出现在日志/响应/审计 details。
   - `promotion` 重叠检查需锁 SKU 防并发双写（DB 无 exclusion）；`manager` 线下采购自提/自批由应用规则拦截（DB 仅记录双方）；admin 直接执行删除/归档需 `privileged_direct` 记录。
   - `after_sales_case_lines.returned_quantity/replacement_quantity` 仅函数自增，runtime 无 UPDATE 授权；`completed_quantity` 由服务在更正后定稿；若需部分退货多次，拆多条 line 或多次更正行（数量累计不超 issue）。
3. **未决/后续**：`P08/P32/P37–P40` 的前端/部署/环境工作不在本迁移交付；`order_notifications` 是否最终并入 `domain_outbox` 可后续收敛（当前保持兼容双写/双消费）；`purchase_ledger` 是否按行拆分（当前订单级+原始条目引用）如 Owner 要求行级退款可扩展子表；`finance_reversals` 的 RECEIPT 冲正与 SETTLEMENT 冲销组合流程需 backend-ops 在服务层严格按 §8.6 实现并测试。
4. **回滚**：优先前向修复；旧应用镜像可在新库上运行（新列可空/有默认、旧函数签名保留、旧权限未撤销），但新功能表数据不会被旧镜像写入；回滚镜像前需确认未依赖新路由/新状态；不得删列/删表/删数据；011 的 `orders` 新列有默认值，旧代码 INSERT 不受影响；`order_status_history`/`order_release_requests` CHECK 放宽向后兼容。

---

**交付清单（架构师 task-2）**：本文件、`010–014` 五个迁移、`MIGRATIONS.md`、`ADR.md`；隔离库迁移/幂等/函数/授权演练证据见 §15.1。后续由 Lead 集成 readiness/db.test/provision/app.ts 并由 4 个后端小组按 §3–§9 实现；QA/Security 按 §14–§15 与 AT 矩阵独立验证。



---

## RC1 修订注记（2026-12-16，`c63dcc7`；以本节覆盖上文较早的授权/DELETE/迁移描述）

> 本节记录 RC1 独立复核（`ARCHITECT_RC_REVIEW.md`）后对 §12/§13/§14 的最终修订；实现与 `provision-runtime-role.ts` 为准。

1. **迁移编号**：新增 `016_release_risk_guard.sql`（additive，不改 001–015）。`aoking_guard_release_risk_frozen()`（SECURITY DEFINER，固定 search_path，REVOKE PUBLIC）在 `order_reservation_ledger` BEFORE INSERT（action='release'）与 `order_reservations` BEFORE UPDATE（→RELEASED）时，若 `orders.risk_state='FROZEN'` 或存在 ACTIVE `order_risk_freezes` 则抛 `order_risk_frozen`；`decideOrderRelease` 应用层同步 409。`REQUIRED_MIGRATION='016_release_risk_guard.sql'`。
2. **Runtime 最小授权最终清单（相对上文新增；均为真实 runtime 角色验证所需）**：
   - `v1_action_idempotency`：`UPDATE (resource_type, resource_id, result)`（`finishIdempotency` 收尾；P24–P29 所有幂等写）。
   - `inventory_correction_requests`：INSERT 列清单补 `status`。
   - `order_reservation_lines`：`UPDATE (quantity)`（`postDispatch` 的 `SELECT ... FOR UPDATE` 行锁）。
   - `roles`：`UPDATE (id, name)`（角色权限编辑 `SELECT ... FOR SHARE` 行锁所需；角色/权限语义仍仅由 RBAC API + admin-only 守卫控制）；`role_permissions`：`INSERT, DELETE`（`POST /api/admin/roles/:roleId/permissions`）。
   - `customer_tiers`：`UPDATE (code)`（P13 tier PATCH）。
   - `finance_anomalies.description`、`inventory_sku_freezes.reason`、`order_risk_freezes.reason`、`alert_incidents (summary, severity, details)`：异常/冻结 marker 与告警摘要更新。
3. **Runtime DELETE 最终例外清单（覆盖上文“唯一允许 DELETE 的新表”）**：
   - 纯翻译表、`promotion_skus`、`packing_carton_items`（原）；
   - `packing_cartons`（仅草稿替换；PACKED 后 `packing_locked`，已出库冻结）；
   - `document_required_rules`、`business_defaults`（原子替换配置矩阵/默认资料）；
   - `sku_packaging_overrides`（仅覆盖表，清空覆盖；不触及 `product_packaging_defaults`）；
   - `internal_user_roles`、`internal_user_permissions`、`role_permissions`（RBAC 授予/撤销）。
   - 其余财务/库存/审计/证据/单据/日志表仍无 runtime DELETE。
4. **`mapPgError`**：PostgreSQL `42501`（权限错误）改为记录服务端日志（不含 payload）+ 通用 500，不再伪装为 409 业务校验；其余未知错误映射见 `ARCHITECT_RC_REVIEW.md` R-04 残留。
5. **G-24**：底价变更通知事件固定为 `PRICE_FLOOR_CHANGED`（与 `notifications/outbox.ts`/`messages.ts` 注册表一致），payload 增 `actorName`、`oldPriceUsd`（空底价 `—`）、`newPriceUsd`（`formatUsdCents`）；缺字段会导致 worker `config_error` 死信（已加 `pricingV1` worker 投递断言）。
6. **F1/F2**：`decideOrderRelease` 冻结前置校验 + 016 触发器；`runExpiryScan` 候选与循环均跳过 `fulfillment_locked_at IS NOT NULL`。
7. **admin-only 权限集合**：`orders.operate_on_behalf`、`fulfillment.template.manage`、`audit.export` 已纳入 `ADMIN_ONLY_PERMISSIONS`（不可授予非 admin 角色）。
8. **路由挂载**：followup 路由挂载于 `/api/admin/followups`、`/api/sales/followups`；workbench 权限按 route-level 守卫（避免宽前缀拦截后续 `/api/admin/*`/`/api/sales/*`）。
