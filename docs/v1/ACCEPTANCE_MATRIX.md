# AOKING Direct V1.0 — 验收追溯矩阵（89+6 规则 / AT01–AT50 / 5 项专项）

版本：2026-12-15 · 编写：PM（`pm-product`，task-1）· 状态：**当前基线登记 + 验收依据；不是通过报告**

- 开发分支：`feat/aoking-direct-v1-complete`；编写时 HEAD：`6ee3c81`（P02.2 继承 `9174d31` + QA `authRbac` 测试清理；任务下发时 HEAD 为 `9174d31`）。**本文件所有“当前状态”均以该时点代码/仓库记录为准；HEAD 前进后由对应任务更新，不自动生效。**
- 权威来源：[冻结规则](../v1-final-freeze/01_Frozen_Business_Rules.md)（89 条 Q + 6 条 S）、[主规范](../v1-final-freeze/02_Master_Development_Spec.md)、[验收 Runbook](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md)（AT01–AT50 + 5 项专项）、[执行指令](../v1-final-freeze/04_CODEX_EXECUTION_PROMPT.md)、[任务表](../v1-final-freeze/05_Patch_Tracker.md)、[历史差异](LEGACY.md)、[M00 规则追溯](RULE_TRACEABILITY.md)。
- 配套文件：[产品 Backlog（P03–P40）](PRODUCT_BACKLOG.md)、[开发记录](../../DEVELOPMENT_STATUS.md)、[测试报告](TEST_REPORT.md)、[迁移](MIGRATIONS.md)、[团队章程](TEAM_CHARTER.md)、[UAT Runbook](UAT_RUNBOOK.md)。
- 维护：PM 维护映射与口径；各任务实现者/QA 在完成时更新对应行状态并附证据；LEAD 审核；SEC 对安全项独立复核；**未运行 / skip / Mock / 仅类型检查不算通过**。

---

## 0. 图例、状态与使用方式

### 0.1 测试层级与证据

| 代号 | 层级 | 说明 / 现有入口（基线） |
|---|---|---|
| **L0** | 静态/构建 | `npm run lint`、`build`、`verify:assets`、`api:lint`、`api:build`、`verify-compose.sh`；M00/74ad58c 通过 |
| **L1** | 单元 | `npm test`（188，`9174d31` 自述）、`api:test`（30）；适用规则/金额/日期/状态/词典 |
| **L2** | 组件/前端集成 | `tests/*.test.tsx`（`ordersDrawer`、`adminCatalog`、`inventoryImport`、`customerLanguage` 等） |
| **L3** | API + 真实 PG | `api:test:db`（8 文件；最近记录 141/141 在 `74ad58c`，009 之前）；权限/事务/幂等/并发/迁移；009 后新增语言测试未见实跑记录 |
| **L4** | Real 浏览器 E2E | `bash scripts/real-auth-e2e.sh`（最近记录 22 通过/9 skip 在 `74ad58c`，P02.2 之前）；P02.2 新增断言未跑；真机在 P39 |
| **L5** | 安全/负向/并发 | 现有 `authRbac`/`catalogInventory`/`cartOrders`/`orderConfirmation` 部分负向；拟 `api-tests/security/**`、SEC 独立复核 |
| **L6** | 运维/恢复/容量 | 现有备份/恢复/媒体/Compose 脚本；拟小时级/异地恢复、目标机压测、Real-only 验证 |
| **L7** | Owner UAT / 真实环境 | 真实设备、真实外部通道、真实样本、试运行、生产部署与发布（**Owner/Environment gate**） |

### 0.2 状态与门禁用词

- **代码/测试状态**：`待实施`（无实现/无真实测试）｜`待补验`（已有部分实现或基础，未满足当前规则/未验证）｜`待回归`（既有发布行为需按修订规则/新链路重新验证）｜`自动测试部分通过`（部分自动测试已有真实记录，但完整验收未完成）｜`自动测试通过`（适用测试实际通过并留证）｜`进行中`（当前有任务在执行）｜`阻塞`（明确外部/依赖阻塞）｜`Owner UAT 待验`｜`生产门禁待验`。
- **四层 DoD 分开**：① 代码完成；② 自动测试通过（附命令/SHA/环境/通过-失败-skip）；③ Owner UAT；④ 生产/外部环境门禁。矩阵状态栏如写 `待实施` 表示 ①–④ 均未成立；`自动测试部分通过` 不等于可上线。
- **门禁列**：`—`（无额外外部门禁，本地可完成）｜`LEGACY`（依赖 3C 原文/历史确认，未确认前保守阻断受影响生产启用）｜`Owner`（Owner 决策/验收）｜`Owner/Env`（Owner 提供真实环境/凭据/服务器/设备等外部条件）。
- **规则/AT 锚点**：链接到 `../v1-final-freeze/` 对应行；场景摘要仅用于查找，完整通过标准以冻结原文为准。
- **状态判定原则**：本表不沿用“所有未跑=待验”的笼统写法；对有代码基础的规则按实际区分 `待补验/待回归/自动测试部分通过`，对无实现的一律 `待实施`；与 M00 [RULE_TRACEABILITY](RULE_TRACEABILITY.md) 的状态差异以本表为准，并注明实际证据。

### 0.3 路径与角色简写

- `api/` = `apps/api/src/`；`mig/` = `apps/api/migrations/`；`view/` = `src/real/views/`；`i18n/` = `src/i18n/`；`fe-tests/` = 仓库根 `tests/`；`api-tests/` = `apps/api/tests/`。
- P 任务编号见 [Backlog](PRODUCT_BACKLOG.md)；「拟新增」= ARCH 010–014 草案/后续实现，**不是已存在**；现有模块给出真实路径。
- 角色：admin（最高管理员）、经理（business_admin）、业务员（sales/`sales_writer` 等技术角色兼容保留）、客户（customer）、财务/库存/发货/单据等以独立 permission 授权。

### 0.4 基线快照（编写时点，非完成声明）

- **P01/P01.1/P02/P02.1**：历史补丁已继承；`74ad58c` 记录前端/API 静态检查、前端单测 182/182、API 单测 30/30、PG 141/141、Real 22 通过/9 视口 skip；无真实设备结论。
- **P02.2**：009 迁移 + 账户语言 API + P02.2a/b 已继承（`c924aa4`、`9174d31`）；`9174d31` 自述本地类型检查/构建、188 前端单测、30 API 单测通过；**Real 浏览器/持久化/完整四语言/移动端/真机未验收**（QA task-3 进行中）。具体缺口见 §5。
- **P03–P40**：全部 `待实施`。**95 条规则、50 条 AT、5 项专项均未完成 Owner UAT/生产门禁**；本文件给出的是“映射 + 当前缺口 + 验收路径”。
- **计数**（按本表状态列机器统计，见 §6.1）：规则 95 条 = R02 10 + R03 7 + R04 10 + R05 11 + R06 13 + R07 12 + R08 15 + R09 17；AT 50 + 专项 5。
- **当前外部门禁总数**：见 §6；其中 3C 原文/修订、真实模板、企业微信/邮件、异地恢复、目标服务器/真实设备、真实试运行/发布为关键路径。

---

## 1. 规则逐项追溯（89 条 Q + 6 条 S = 95）

### R02 权限及业务边界（8 Q + 2 S = 10）

| 规则 | 冻结要求（摘要） | P | 实现模块（现有 → 拟新增） | 测试层级（现有入口 → 拟新增） | AT | 当前状态 · 缺口 | 门禁 |
|---|---|---|---|---|---|---|---|
| [R02-Q01](../v1-final-freeze/01_Frozen_Business_Rules.md#L10) | 业务经理与业务管理员为同一角色。 | P10、P17 | 现有 `mig/007` business_admin、`api/auth/session.ts` → 拟 `011` 权限种子/默认授权；`orders.read_all`、`customers.read_all` | L3 `authRbac` → L3/L5 `rbacV1`；AT02 组合 | AT02 | **待补验** · `business_admin` 无 `orders.read_all`/`customers.read_all`，尚不能读全单/全客户；默认无写/核销未验证；路由旧 `companies.manage` 依赖待映射 | — |
| [R02-Q02](../v1-final-freeze/01_Frozen_Business_Rules.md#L11) | 订单消息归当前负责客户的业务员，转交后旧负责人员不再接收。 | P10、P16、P33 | 现有 `api/companies/service.ts`（setSalesAssignment）、`api/orders/notifications.ts`（在途取消） → 拟 `011` `domain_outbox`/`notifications`、`014` 渠道与投递 | L3 `cartOrders`（assignment/in-flight outbox） → L3/L4/L5 转交后深链/导出/附件/异步发送复核 | AT04、AT38、AT39 | **待补验** · 现有归属与在途通知记录；无通知中心/outbox/真实渠道；转交后旧人员访问面与发送前复核未全覆盖 | — |
| [R02-Q03](../v1-final-freeze/01_Frozen_Business_Rules.md#L12) | 产品录入与发布权限独立授予。 | P05、P06、P10 | 现有 `api/catalog/routes.ts` 仅 `catalog.manage` → 拟 `010` `catalog.write`/`catalog.publish`/`media.write`；旧路由兼容 | L3 `catalogInventory`（publish/权限） → L3/L5 拆分权限/旧路由/导入绕过 | AT06、AT07、AT44 | **待补验** · 单一 `catalog.manage` 混合录入/发布/图片/价格；经理无默认录入/发布；旧路由与导入授权未拆 | — |
| [R02-Q04](../v1-final-freeze/01_Frozen_Business_Rules.md#L13) | 授权库存人员直接调整库存，无须逐次审批，必须记录日志。 | P07、P10 | 现有 `api/inventory/service.ts`、`inventory.manage` → 拟 `010` `inventory.adjust`（调整/导入）、`inventory.discrepancy.manage`（盘亏/冻结） | L3 `catalogInventory`/`inventoryImportP1` → L3/L5 权限拆分/审计/并发 | AT10、AT44 | **待补验** · 调整/导入/审计基础已有；无独立权限键、无盘亏差异/冻结；经理监督读库存需 `inventory.read` 默认确认 | — |
| [R02-Q05](../v1-final-freeze/01_Frozen_Business_Rules.md#L14) | 业务经理、最高管理员可直接停用和恢复客户账户。 | P10 | 现有 `api/companies/service.ts`（setCompanyStatus/setCustomerStatus）、`api/admin/routes.ts`（需 accounts.manage） → 拟 `011` `customers.suspend` 等 + 路由映射 | L3 `authRbac`（停用/恢复/会话） → L3/L4/L5 经理权限、会话撤销、恢复不复活 | AT03、AT17、AT42 | **待补验** · 停用/恢复/撤会话基础已有但仅 admin 默认；经理默认不可用；恢复后旧会话/授权不复活未验证 | — |
| [R02-Q06](../v1-final-freeze/01_Frozen_Business_Rules.md#L15) | 订单逻辑删除，原始数据及日志保留。 | P11、P35 | 无 → 拟 `011` `order_delete_requests`、`orders` 归档/删除标志、审计/通知；`014` 归档/隐私流程 | 无 → L3/L4/L5 删除申请/审批/step-up/证据保留；L7 | AT33、AT47 | **待实施** · 无逻辑删除、申请审批、归档与隐私删除分离 | LEGACY |
| [R02-Q07](../v1-final-freeze/01_Frozen_Business_Rules.md#L16) | 业务经理默认无财务核销权，由最高管理员独立授予。 | P10、P18、P19、P23 | 无 → 拟 `012` `finance.receipt.write`/`finance.reconcile`/`finance.export` 等；`011` 默认授权 | 无 → L3/L5 财务权限/默认无核销/独立授予/导出差分 | AT02、AT18、AT43 | **待实施** · 无财务权限与核销实现；默认矩阵需在 011 落地 | — |
| [R02-Q08](../v1-final-freeze/01_Frozen_Business_Rules.md#L17) | 最高管理员可代替任何业务员操作，仍遵循状态约束，记录特权操作。 | P11、P15、P17 | 现有 `api/orders/access.ts`（`sales.write`+当前归属；admin 需额外授权） → 拟 `011` `orders.operate_on_behalf`、`order_action_idempotency` 扩展 actor/被代理人/原因 | L3 `orderConfirmation`（admin 需 sales.write 的既有断言保留） → L3/L5 代操作/禁止代接受/审计 | AT02、AT05、AT13、AT15 | **待实施** · 无特权代操作字段/接口/审计；admin 不默认 `sales.write`（保 4B 测试），需 `orders.operate_on_behalf` | — |
| [R02-S01](../v1-final-freeze/01_Frozen_Business_Rules.md#L18) | 财务核销完成后通知最高管理员，允许线下抽查。 | P16、P19、P21 | 无 → 拟 `011` `domain_outbox`/`notifications` + `012` `order_settlements`/`finance_reviews` | 无 → L3/L4 核销必达通知/抽查不阻发/渠道失败隔离 | AT23、AT25 | **待实施** · 无核销、outbox、必达通知与抽查 | — |
| [R02-S02](../v1-final-freeze/01_Frozen_Business_Rules.md#L19) | 最高管理员消息中心分类展示。 | P16 | 现有 `api/orders/notifications.ts` 仅记录 → 拟 `011` `notifications`/`notification_categories`、UI 铃铛 | 无 → L2/L4 分类/未读/倒序/已读/深链 | AT38 | **待实施** · 无消息中心/分类/未读计数；旧 `order_notifications` 过渡方案待定 | — |

### R03 产品资料（7）

| 规则 | 冻结要求（摘要） | P | 实现模块（现有 → 拟新增） | 测试层级（现有入口 → 拟新增） | AT | 当前状态 · 缺口 | 门禁 |
|---|---|---|---|---|---|---|---|
| [R03-Q01](../v1-final-freeze/01_Frozen_Business_Rules.md#L24) | Excel 支持新增及更新，提交前预览差异。 | P05、P06 | 现有仅库存导入 `api/inventory/service.ts` → 拟 `010` `product_import_batches/rows`、`catalog_change_events`、产品导入端点 | L3 `inventoryImportP1`（模式参照） → L3/L4 `productImport`（预览/差异/行错误/幂等/回滚） | AT06、AT07 | **待实施** · 产品 CSV/XLSX 导入、差异预览、错误定位、原子提交未实现；库存导入不能替代 | — |
| [R03-Q02](../v1-final-freeze/01_Frozen_Business_Rules.md#L25) | 新导入产品为草稿，资料齐全后由有发布权限人员发布；既有已发布产品见 R09-Q07。 | P05、P06 | 现有 `api/catalog/service.ts` `createProduct`（草稿）+ `setProductPublished` → 拟 `010` 导入落草稿 + `catalog.publish` | L3 `catalogInventory`（未发布创建/发布条件） → L3/L4 导入草稿/发布权/发布条件联动 | AT06、AT07 | **待补验** · 手动创建草稿/发布已有；导入落草稿、发布权拆分与升级后的发布条件未实现 | — |
| [R03-Q03](../v1-final-freeze/01_Frozen_Business_Rules.md#L26) | 产品包装及报关默认值，SKU 可独立覆盖。 | P03、P05、P25、P26 | 无 → 拟 `010` `product_packaging_defaults`、`sku_packaging_overrides`；`013` 装箱/单据消费 | 无 → L1/L3/L4 默认→覆盖→实际快照优先级/清空协议/不反写 | AT06、AT28、AT29 | **待实施** · 无包装/报关字段、覆盖与快照；导入/装箱/单据无数据来源 | Owner（真实模板/资料） |
| [R03-Q04](../v1-final-freeze/01_Frozen_Business_Rules.md#L27) | 批量上传图片按文件名匹配款号/SKU，人工确认后绑定。 | P04、P06 | 现有 `api/media/storage.ts`、`api/catalog/service.ts` 单图上传/主图/排序/软删除 → 拟 `010` `media_upload_batches/items` + 匹配/确认接口 | L3 `catalogInventory`、L1 `mediaStorage` → L2/L3/L4 批量拖拽/粘贴/歧义/确认/历史 | AT09 | **待补验** · 单图流程已有；批量匹配、歧义确认、角度/颜色绑定、替换历史未实现 | — |
| [R03-Q05](../v1-final-freeze/01_Frozen_Business_Rules.md#L28) | 价格编辑独立授权。无权人员不得借导入修改。 | P05、P06、P12 | 现有 `catalog.manage` 覆盖价格 → 拟 `010` `pricing.base.write`、`011` `pricing.floor.write`；P05 导入价格字段拒绝 | L3 `catalogInventory` → L3/L5 字段级/导入/旧路由价格权拒绝 | AT06、AT07、AT44 | **待补验** · 无独立价格权；导入未实现；`catalog.manage` 仍可能改价 | — |
| [R03-Q06](../v1-final-freeze/01_Frozen_Business_Rules.md#L29) | 发布至少有产品主图及每个可售颜色对应图。 | P04、P06 | 现有 `setProductPublished` 仅校验 active SKU≥1 + 图片≥1 → 拟 `010` 发布条件校验（主图+每可售色图） | L3 `catalogInventory`（发布前置） → L3/L4 主图/每色图/删图/停 SKU/并发/已发布导入 | AT07、AT09 | **待补验** · 当前只要求 ≥1 张图；主图与每可售色图、删图/停用/导入后仍满足未实现 | — |
| [R03-Q07](../v1-final-freeze/01_Frozen_Business_Rules.md#L30) | 字段前后值及图片变更历史保留。 | P03、P04、P05、P06 | 现有仅零散 `audit_logs` → 拟 `010` `catalog_change_events`、图片版本/历史 | L3 `catalogInventory` 审计 → L3/L4 字段/图片/发布历史查询与不可变 | AT06、AT07、AT09 | **待实施** · 无产品字段/图片变更历史；审计仅覆盖部分动作 | — |

### R04 商业规则（10）

| 规则 | 冻结要求（摘要） | P | 实现模块（现有 → 拟新增） | 测试层级（现有入口 → 拟新增） | AT | 当前状态 · 缺口 | 门禁 |
|---|---|---|---|---|---|---|---|
| [R04-Q01](../v1-final-freeze/01_Frozen_Business_Rules.md#L35) | 业务经理自由创建、编辑、停用客户等级。 | P13 | 现有仅 `src/data/tierModel.ts` + `view/TierPreviewView.tsx`（预览） → 拟 `011` `customer_tiers`/`customer_tier_history`、`/api/admin/tiers` | L1 `round2Ui`（预览） → L3/L4 真实 CRUD/校验/停用/历史 | AT34 | **待实施** · 真实等级未实现；预览最大折扣 20% 不可作批准；`pricing.tier.manage` 未落地 | LEGACY |
| [R04-Q02](../v1-final-freeze/01_Frozen_Business_Rules.md#L36) | 财务核销完成后自动重新计算并升级。 | P13、P19 | 无 → 拟 `012` `purchase_ledger`/`order_settlements` + `011` `customer_tier_history`；结算事务钩子 | 无 → L3 核销/晋升一致性/故障回滚 | AT23、AT34 | **待实施** · 无采购台账/核销/晋升；需与 P19 同事务 | — |
| [R04-Q03](../v1-final-freeze/01_Frozen_Business_Rules.md#L37) | 保留获得的等级，仅按既有无采购降级规则降级。 | P13、P22 | 无 → 拟 `011` `customer_tier_history`、`012` `purchase_ledger`；定时/事件重算 | 无 → L3 保级/无采购降级/边界/退款不重复扣 | AT34 | **待实施** · 无保级/降级；18 个月降一级、之后每 12 个月降一级、窗口起算未核验 | LEGACY |
| [R04-Q04](../v1-final-freeze/01_Frozen_Business_Rules.md#L38) | 客户显示等级、折扣及距离下一级采购额。 | P13、P23 | 无 → 拟 `/api/customer/*`（等级/进度） + `view/AccountSettingsView` 等客户页 | 无 → L2/L4/L5 本企业/四语言/口径一致/不泄露 | AT34、AT-I18N-01 | **待实施** · 无客户等级/折扣/进度展示 | — |
| [R04-Q05](../v1-final-freeze/01_Frozen_Business_Rules.md#L39) | 线下采购业务员申请、业务经理核实审批后计入。 | P22 | 无 → 拟 `012` `offline_purchase_requests`（唯一来源/日期/凭证）、`offline_purchase.request/approve` | 无 → L3/L4 申请/审批/去重/原归属/审计 | AT34、AT35 | **待实施** · 无线下采购申请/审批/唯一性/发票凭证防重 | Owner（政策） |
| [R04-Q06](../v1-final-freeze/01_Frozen_Business_Rules.md#L40) | 最高管理员及业务经理默认有基础批发价编辑权；其他人员独立授权。 | P06、P12 | 现有 `catalog.manage`（仅 admin 默认）控制价格 → 拟 `010` `pricing.base.write`；经理默认授权 | L3 `catalogInventory`（admin 改价） → L3/L5 admin/经理默认、其他/导入拒绝 | AT06、AT11、AT44 | **待补验** · 经理当前无基础价编辑权；无独立 `pricing.base.write`；导入/旧路由未拆分 | — |
| [R04-Q07](../v1-final-freeze/01_Frozen_Business_Rules.md#L41) | 限时促销支持单价和折扣比例，统一换算为单价。 | P14、P15 | 无 → 拟 `011` `promotions`/`promotion_skus`、`order_pricing_snapshots`、统一价格引擎 | 无 → L1/L3 固定时点/换算/重叠/边界/舍入 | AT11、AT14 | **待实施** · 无促销与引擎；50% 上限/叠加/舍入未核验；Mock 不能作批准 | LEGACY |
| [R04-Q08](../v1-final-freeze/01_Frozen_Business_Rules.md#L42) | SKU 可配置最低成交价，低于底价仅最高管理员批准。 | P12、P14、P15 | 无 → 拟 `011` `sku_floor_price_history`、`floor_price_exceptions`、`pricing.floor.write`、`pricing.exception.approve` | 无 → L1/L3/L5 底价/自动触底/例外范围期限/确认复验/step-up | AT12、AT13、AT43 | **待实施** · 无底价/例外/审批；`pricing.exception.approve` 仅 admin | LEGACY |
| [R04-Q09](../v1-final-freeze/01_Frozen_Business_Rules.md#L43) | 促销过期保留原提交参考价，人工修改仍须审批。 | P14、P15 | 现有 `api/orders/planService.ts` 计划/审批（无促销） → 拟 `011` `order_pricing_snapshots` + 引擎/确认复验 | L3 `orderConfirmation`（价格审批） → L3/L5 过期保留参考价/重审/客户接受 | AT13、AT14 | **待实施** · 无促销过期/参考价/复验链路；旧审批不可复用需扩展 | LEGACY |
| [R04-Q10](../v1-final-freeze/01_Frozen_Business_Rules.md#L44) | 实际退款从有效采购额扣除，保留记录（仅扣实际对应采购金额，超付退回不冲减原采购）。 | P19、P20、P22 | 无 → 拟 `012` `purchase_ledger`/`refund_requests`/`refund_executions`、`011` 等级台账 | 无 → L3 实退扣减/超付不冲减/原采购关联/防重复 | AT20、AT24、AT34 | **待实施** · 无退款/采购台账；超付退回与原采购扣减边界未实现 | LEGACY |

### R05 财务（11）

| 规则 | 冻结要求（摘要） | P | 实现模块（现有 → 拟新增） | 测试层级（现有入口 → 拟新增） | AT | 当前状态 · 缺口 | 门禁 |
|---|---|---|---|---|---|---|---|
| [R05-Q01](../v1-final-freeze/01_Frozen_Business_Rules.md#L49) | 仅财务授权人员录入付款凭证；客户及未授权业务员不得录入。 | P10、P18 | 无 → 拟 `012` `receipts`/`receipt_allocations`、`finance.receipt.write`；私有凭证存储 | 无 → L3/L5 权限/直调拒绝/凭证权限/跨企业 | AT18、AT21、AT44 | **待实施** · 无财务表/授权/凭证；无越权测试 | — |
| [R05-Q02](../v1-final-freeze/01_Frozen_Business_Rules.md#L50) | 一单多笔到账，累计满足整单结清条件才完成整单核销；全额结清前禁止发货。 | P18、P19、P24 | 无 → 拟 `012` `order_settlements`/`receipt_allocations`/`fee_approvals`；`013` 出库前校验 | 无 → L3 多笔累计/未结清禁发/并发/幂等 | AT19、AT21、AT22、AT27 | **待实施** · 无实收/核销/结算/出库门禁 | — |
| [R05-Q03](../v1-final-freeze/01_Frozen_Business_Rules.md#L51) | 银行手续费差额由业务经理审批、财务授权人员核销。 | P18、P19 | 无 → 拟 `012` `fee_approvals`、`finance.fee.approve`（经理默认）/`finance.reconcile` | 无 → L3 审批/核销分离/未批准不结清/不伪造到账 | AT19、AT23 | **待实施** · 无手续费审批/核销；经理默认 `finance.fee.approve` 待落地 | — |
| [R05-Q04](../v1-final-freeze/01_Frozen_Business_Rules.md#L52) | 超额付款退回客户，保留退款记录，不形成余额账户。 | P19、P20 | 无 → 拟 `012` `order_settlements`（超付）/`refund_requests`；发货门禁 | 无 → L3/L4 超付单列/无余额/不冲减/发货阻断 | AT20 | **待实施** · 无超付/退款/余额边界；超付退款前能否发货待确认 | LEGACY |
| [R05-Q05](../v1-final-freeze/01_Frozen_Business_Rules.md#L53) | 退款由最高管理员审批，授权人员登记实际退款。 | P09、P20 | 无 → 拟 `012` `refund_requests`/`refund_executions`、`finance.refund.approve`（admin+step-up）/`finance.refund.execute` | 无 → L3/L5 审批/执行分离/step-up/实际退款才冲减/重复拒绝 | AT20、AT22、AT24、AT43 | **待实施** · 无退款审批/执行/反向流水；step-up 未实现 | — |
| [R05-Q06](../v1-final-freeze/01_Frozen_Business_Rules.md#L54) | 错误核销仅最高管理员批准冲销，原始记录保留。 | P09、P21 | 无 → 拟 `012` `finance_reversals`、`finance.reversal.approve`（admin+step-up） | 无 → L3/L5 追加反向/不编辑原流水/重复/超额拒绝/已出库处理 | AT24、AT43 | **待实施** · 无冲销/反向分录/step-up | — |
| [R05-Q07](../v1-final-freeze/01_Frozen_Business_Rules.md#L55) | 抽查独立于正常发货。 | P21、P24 | 无 → 拟 `012` `finance_reviews`；`013` 出库前复查 | 无 → L3 未抽查不阻发/异常冻结/并发串行 | AT25 | **待实施** · 无抽查/冻结/出库联动 | — |
| [R05-Q08](../v1-final-freeze/01_Frozen_Business_Rules.md#L56) | 发现财务异常，未发货订单冻结，已发货进入异常队列；部分出库见 R09-Q15。 | P21、P24 | 无 → 拟 `012` `finance_anomalies`/`order_risk_freezes`；`013` dispatch 校验 | 无 → L3 冻结/已出库异常队列/部分出库/并发 | AT24、AT25、AT26 | **待实施** · 无财务异常/冻结/异常队列；与出库并发串行未实现 | LEGACY |
| [R05-Q09](../v1-final-freeze/01_Frozen_Business_Rules.md#L57) | 客户查看本企业应付、已付、退款、付款记录，不显示内部核查信息。 | P23 | 无 → 拟 `/api/customer/*` 客户财务 DTO（`/api/customer/finance`、`/api/customer/payments` 等，以 ARCH 为准） | 无 → L2/L4/L5 客户脱敏/本企业/四语言/无内部信息 | AT18、AT44、AT-I18N-01 | **待实施** · 无客户付款记录/财务 DTO；需最小字段与租户隔离 | — |
| [R05-Q10](../v1-final-freeze/01_Frozen_Business_Rules.md#L58) | 财务明细导出限最高管理员及独立授权财务人员。 | P10、P23 | 无 → 拟 `012` `finance.export`（独立于核销）+ `014` `report_exports`；CSV 安全转义 | 无 → L3/L5 导出权/范围/列过滤/公式注入/审计 | AT36、AT44 | **待实施** · 无财务导出/权限/审计；`finance.export` 与核销分离 | — |
| [R05-Q11](../v1-final-freeze/01_Frozen_Business_Rules.md#L59) | 财务授权业务员可核销自己客户，日志及最高管理员通知必需。 | P18、P19 | 无 → 拟 `012` 实收/核销 + `011` outbox/notifications；权限范围校验 | 无 → L3/L5 本人范围/越权拒绝/日志/admin 必达通知 | AT18、AT23、AT38 | **待实施** · 无财务授权业务员核销/通知；与 R02-Q07 默认矩阵联动 | — |

### R06 履约（12 Q + 1 S = 13）

| 规则 | 冻结要求（摘要） | P | 实现模块（现有 → 拟新增） | 测试层级（现有入口 → 拟新增） | AT | 当前状态 · 缺口 | 门禁 |
|---|---|---|---|---|---|---|---|
| [R06-Q01](../v1-final-freeze/01_Frozen_Business_Rules.md#L64) | 业务员须独立发货权限才能实际出库及扣减库存。 | P10、P24 | 无 → 拟 `013` `shipment_dispatches`/`dispatch_lines`/`dispatch_ledger`、`fulfillment.dispatch`；原子函数 | 无 → L3/L5 独立权限/当前归属/直调拒绝/并发 | AT25、AT26、AT44 | **待实施** · 无实际出库/发货权限；经理/sales 不默认发货（独立授权）待落地 | — |
| [R06-Q02](../v1-final-freeze/01_Frozen_Business_Rules.md#L65) | 各仓分别登记实际出库，全仓完成后整单标记已发货。 | P24、P27 | 现有 `mig/007` 仅预留/释放（`aoking_reserve_inventory`/`aoking_release_inventory`） → 拟 `013` 分仓出库/原子函数；`011`/资源状态扩展 | L3 `orderConfirmation`（多仓预留） → L3/L4/L5 分仓扣减/整单已发货/重试幂等/冻结 | AT26、AT27 | **待补验** · 已有确认预留与多仓分配；无实际出库、发货状态与库存扣减 | — |
| [R06-Q03](../v1-final-freeze/01_Frozen_Business_Rules.md#L66) | 支持整箱、尾箱、不同 SKU 混装。 | P25 | 无 → 拟 `013` `packing_cartons`/items（箱号/尺寸/毛净重/CBM/唛头/箱型） | 无 → L1/L3/L4 尾箱/混装/合计/重量/CBM/快照 | AT28 | **待实施** · 无装箱/称重/CBM/尾箱混装 | — |
| [R06-Q04](../v1-final-freeze/01_Frozen_Business_Rules.md#L67) | 按运输方式设置出货必需单据。 | P26、P24 | 无 → 拟 `013` `document_templates`/`document_versions`/`order_documents` + 运输方式必需单据配置；P24 校验 | 无 → L3/L4 运输方式/缺必要单据阻断/配置权限 | AT29 | **待实施** · 无单据模板/必需单据/出库前校验 | Owner（模板/规则） |
| [R06-Q05](../v1-final-freeze/01_Frozen_Business_Rules.md#L68) | 负责订单业务员可直接生成及出具 CI、PL。 | P26 | 无 → 拟 `013` `order_documents`、`fulfillment.document.write`；PDF 生成；当前归属校验 | 无 → L3/L4/L5 出具/版本/金额/权限/审计 | AT29、AT44 | **待实施** · 无单据生成/出具；需确保负责业务员按归属可出具（权限默认/归属契约校验） | Owner（模板） |
| [R06-Q06](../v1-final-freeze/01_Frozen_Business_Rules.md#L69) | 客户可下载 PI、CI、PL 及已公开物流单据。 | P26、P27 | 无 → 拟 `013` 单据 + `/api/customer/*` 下载；公开状态/归属校验 | 无 → L3/L4/L5 本企业已公开/草稿拒绝/跨企业/旧归属拒绝 | AT29、AT44 | **待实施** · 无客户单据下载/公开/授权 | Owner（模板） |
| [R06-Q07](../v1-final-freeze/01_Frozen_Business_Rules.md#L70) | 负责业务员人工更新物流，保留修改历史。 | P27 | 无 → 拟 `013` `order_logistics`(+history)、`fulfillment.logistics.write`；当前归属 | 无 → L3/L4 更新/历史/当前归属/不敢出库 | AT30 | **待实施** · 无物流维护/历史；负责业务员可按归属操作（契约校验） | — |
| [R06-Q08](../v1-final-freeze/01_Frozen_Business_Rules.md#L71) | 客户确认收货或业务员凭实际签收证据确认完成。 | P27 | 无 → 拟 `013` `delivery_evidence`、订单签收/完成状态/审计 | 无 → L3/L4 客户确认/签收证据/无证据拒绝/不自动完成 | AT30 | **待实施** · 无签收/完成/证据；**确认收货账户范围待 Owner/PM 确认** | Owner（口径） |
| [R06-Q09](../v1-final-freeze/01_Frozen_Business_Rules.md#L72) | 物流可编辑并留历史；出库、库存错误须异常更正。 | P27、P29 | 无 → 拟 `013` `order_logistics`(+history)、`inventory_correction_requests/lines/ledger`；`fulfillment.logistics.write` | 无 → L3/L4 物流历史/不直接改出库/更正审批链 | AT30、AT31 | **待实施** · 无物流/更正；物流编辑与出库更正边界需实现并测试 | — |
| [R06-Q10](../v1-final-freeze/01_Frozen_Business_Rules.md#L73) | 整单核销后转履约锁定，不再按付款前预留期限处理；出货逾期提醒。 | P19、P24、P27 | 现有 `007` 预留/延期/到期扫描（付款前） → 拟 P19 履约锁定 + `013` 出库 + P27 承诺日提醒；013 替换 release 兼容 | L3 `orderConfirmation`（72h/延期/到期） → L3/L4 结清转锁定/不再释放/逾期只提醒/未结清禁发 | AT23、AT26、AT27 | **待补验** · 付款前预留/延期已有；无结清转履约锁定、无出货逾期提醒；013 release 兼容待验证 | — |
| [R06-Q11](../v1-final-freeze/01_Frozen_Business_Rules.md#L74) | 最高管理员配置单据模板；业务经理维护业务默认资料。 | P26 | 无 → 拟 `013` `document_templates`/`document_versions`、业务默认资料；`fulfillment.template.manage`（admin）/`fulfillment.defaults.manage`（经理） | 无 → L3/L4 权限分离/版本/已出具不受影响 | AT29、AT44 | **待实施** · 无模板/业务默认资料/权限分离 | Owner（真实模板/资料） |
| [R06-Q12](../v1-final-freeze/01_Frozen_Business_Rules.md#L75) | V1 仅售后事件、退款、实际退货入库，不建设完整售后系统。 | P20、P28、P29 | 无 → 拟 `013` `after_sales_cases`/`after_sales_case_lines`/`after_sales_events`、`inventory_correction_*`；`012` 退款 | 无 → L3/L4 事件/退款/实际入库分离、不自动联动、不重复计数 | AT24、AT31、AT32 | **待实施** · 无售后事件/退货入库/补发/更正；不建设完整售后系统 | — |
| [R06-S01](../v1-final-freeze/01_Frozen_Business_Rules.md#L76) | 最高管理员售后监管界面，按 SKU 统计换货、退货及缺货补发数量。 | P28、P30 | 无 → 拟 `013` 售后事件/行 + `014` 统计/`analytics.read` | 无 → L2/L3/L4 按 SKU/类型/数量/时间/责任统计/下钻/去重 | AT32 | **待实施** · 无售后统计/监管界面/去重口径 | — |

### R07 经营管理（12）

| 规则 | 冻结要求（摘要） | P | 实现模块（现有 → 拟新增） | 测试层级（现有入口 → 拟新增） | AT | 当前状态 · 缺口 | 门禁 |
|---|---|---|---|---|---|---|---|
| [R07-Q01](../v1-final-freeze/01_Frozen_Business_Rules.md#L81) | 个人业绩实际核销后净采购金额，扣除相关退款。精确口径见 R09-Q11/Q12。 | P19、P22、P31 | 无 → 拟 `012` `sales_performance_ledger`、`order_settlements`、退款/冲销反向；`014` 查询/导出 | 无 → L3/L4 净业绩/退款/跨月/线下/对账 | AT19、AT23、AT35 | **待实施** · 无业绩台账/核销/退款口径 | — |
| [R07-Q02](../v1-final-freeze/01_Frozen_Business_Rules.md#L82) | 历史业绩保留原业务员，新订单归当前负责业务员。 | P10、P19、P22、P31 | 现有 `api/companies/service.ts`（setSalesAssignment/ownership 快照）、`api/orders/notifications.ts` → 拟 `011` `sales_assignment_history` + `012` 业绩台账 | L3 `cartOrders`（assignment）、`orderConfirmation`（归属快照） → L3/L4/L5 转交后历史/新单/导出/通知 | AT04、AT35 | **待补验** · 归属与历史订单快照基础已有；历史业绩/新单归属/转交后访问面未完整实现与测试 | — |
| [R07-Q03](../v1-final-freeze/01_Frozen_Business_Rules.md#L83) | 业务员可查看团队排名，不可查看他人的客户与订单明细。 | P30、P31 | 无 → 拟 `014` 排名/聚合查询、`analytics.read` 范围控制 | 无 → L3/L4/L5 排名可见/明细不可见/导出不带他人 | AT35、AT44 | **待实施** · 无排名/范围聚合 | — |
| [R07-Q04](../v1-final-freeze/01_Frozen_Business_Rules.md#L84) | 业务经理设个人月度、季度及年度销售目标。 | P31 | 无 → 拟 `014` `sales_targets`、`targets.manage`、`/api/admin/targets`（拟） | 无 → L3/L4 月/季/年/历史/未设置/零分母 | AT36 | **待实施** · 无目标/达成率 | — |
| [R07-Q05](../v1-final-freeze/01_Frozen_Business_Rules.md#L85) | 仅经营指标及导出，暂不计算工资提成。 | P30、P31 | 无 → 拟 `014` 聚合/导出；不建工资模块 | 无 → L2/L4 指标/导出/无提成字段 | AT35、AT36 | **待实施** · 无经营指标/导出；需防误加提成 | — |
| [R07-Q06](../v1-final-freeze/01_Frozen_Business_Rules.md#L86) | 最高管理员看全部售后；经理看经营相关售后；业务员仅负责客户。 | P28、P30 | 无 → 拟 `013` 售后数据范围 + `014` 统计；`after_sales.*`/`analytics.read` | 无 → L3/L4/L5 三角色范围/越权 | AT32、AT44 | **待实施** · 无售后数据范围/统计 | — |
| [R07-Q07](../v1-final-freeze/01_Frozen_Business_Rules.md#L87) | 业务员登记售后、经理确认责任，财务及库存仍独立授权。 | P28、P29 | 无 → 拟 `013` `after_sales_cases/lines/events`、`after_sales.register`/`after_sales.liability.confirm`、`inventory_correction_*` | 无 → L3/L4/L5 登记/责任/独立权限/越权 | AT31、AT32 | **待实施** · 无售后/责任/库存执行分离 | — |
| [R07-Q08](../v1-final-freeze/01_Frozen_Business_Rules.md#L88) | 经理配置客户活跃/沉睡阈值，自动分类。 | P30、P31 | 无 → 拟 `014` `threshold_settings`、客户分类查询/`analytics.read` | 无 → L3/L4 阈值/自动分类/新客单列/不改等级 | AT36 | **待实施** · 无活跃阈值/分类；需与等级分离 | — |
| [R07-Q09](../v1-final-freeze/01_Frozen_Business_Rules.md#L89) | 经理配置业务默认时限，订单可维护承诺出货日期。 | P24、P27、P30 | 无 → 拟 `014` `threshold_settings`/业务默认；`013` 订单物流/承诺日字段与提醒 | 无 → L3/L4 时限配置/承诺日/逾期提醒（不释放） | AT27、AT36 | **待实施** · 无业务时限/承诺日/出货逾期提醒 | — |
| [R07-Q10](../v1-final-freeze/01_Frozen_Business_Rules.md#L90) | 最高管理员/经理导出授权范围经营数据，业务员仅本人业务数据。 | P30、P31 | 无 → 拟 `014` `analytics.export`/`report_exports`；范围校验；`012` 财务导出独立 | 无 → L3/L4/L5 范围/列/公式注入/审计 | AT36、AT44 | **待实施** · 无经营导出/范围控制 | — |
| [R07-Q11](../v1-final-freeze/01_Frozen_Business_Rules.md#L91) | 经理配置销售、库存、客户、履约阈值；最高管理员配置财务、安全阈值。 | P30、P34、P35 | 无 → 拟 `014` `threshold_settings`、`thresholds.business.manage`（经理）/`thresholds.finance_security.manage`（admin）；P34 告警消费 | 无 → L3/L4/L5 分权/审计/告警联动 | AT36、AT40、AT44 | **待实施** · 无阈值配置/分权/告警 | — |
| [R07-Q12](../v1-final-freeze/01_Frozen_Business_Rules.md#L92) | 客户跟进、下次联系提醒、内部/客户可见备注及修改历史。 | P16、P31 | 无 → 拟 `014` `customer_followups`、`customer_notes`(+versions)、`followups.write`；P16 提醒 | 无 → L2/L3/L4/L5 备注可见性/历史/转交隔离/提醒 | AT37、AT38、AT44 | **待实施** · 无跟进/提醒/备注/历史；可见性隔离需重点测 | — |

### R08 安全与上线（14 Q + 1 S = 15）

| 规则 | 冻结要求（摘要） | P | 实现模块（现有 → 拟新增） | 测试层级（现有入口 → 拟新增） | AT | 当前状态 · 缺口 | 门禁 |
|---|---|---|---|---|---|---|---|
| [R08-Q01](../v1-final-freeze/01_Frozen_Business_Rules.md#L97) | 全部内部人员强制 2FA，客户自愿。 | P09 | 现有 `api/auth/*` 无 2FA → 拟 `011` `mfa_enrollments`、TOTP 校验/加密/恢复流程；登录/会话拦截 | 无 → L3/L5/L4 内部未绑 2FA 拒绝/客户可选/重放/暴力 | AT41、AT42、AT-AUTH-01 | **待实施** · 无 2FA；内部会话仅认证流程的拦截未实现 | — |
| [R08-Q02](../v1-final-freeze/01_Frozen_Business_Rules.md#L98) | 首登提醒改密但允许跳过；跳过后账户级持久化，后续仅账户设置提醒，实际改密成功后取消；启用 2FA 最低 12 位，未开启最低 15 位；拒绝弱密码。内部强制 2FA 不因跳过改密而放宽。 | P02.1、P09 | 现有 `mig/008`、`dismissPasswordReminder`、`RealAuthGate`/`AccountSettingsView`；`api/auth/password.ts` → 拟 `011` 2FA/密码策略动态化 | L3 `authRbac`/`passwordConcurrency`、L4 real-catalog（P02.1 已通过） → L3/L4/L5 2FA+12/15+弱密码+跨设备+跳过 | AT03、AT41、AT42、AT-AUTH-01 | **待补验** · 可跳过提醒/持久化/改密取消已实现；内部强制 2FA、12/15 位策略、弱密码拒绝、动态提示未实现；`AccountSettingsView` 仍写死 12 位提示 | — |
| [R08-Q03](../v1-final-freeze/01_Frozen_Business_Rules.md#L99) | 内部 idle 30 分钟、absolute 12 小时；客户 idle 24 小时、absolute 30 天。 | P09 | 现有 `api/auth/session.ts`、`config/env.ts`、`.env.example`（客户 24h/30d；内部 2h） → 拟 `011` 会话策略/轮询不续期/撤销钩子 | L3 `authRbac`（客户 24h/内部 2h 基础） → L3/L4/L5 新时长/轮询/absolute/撤销 | AT42 | **待补验** · 客户 24h/30d 已有；内部需 30m/12h；自动续期/轮询不续 idle、撤会话未按新规验证 | — |
| [R08-Q04](../v1-final-freeze/01_Frozen_Business_Rules.md#L100) | 财务冲销、退款、底价修改、权限变更、管理员删除等高风险操作再次认证。 | P09、P10、P11、P12、P20、P21 | 无 → 拟 `011` `step_up_challenges`、绑定操作/账户/短时/防重放；消费方 P10/P11/P12/P20/P21 | 无 → L3/L5 未 step-up/过期/重放/错账户/换目标拒绝；AT43 | AT12、AT33、AT43 | **待实施** · 无 step-up；高风险接口需在 P09 后启用 | — |
| [R08-Q05](../v1-final-freeze/01_Frozen_Business_Rules.md#L101) | 一次性恢复码。普通内部账户由最高管理员核实身份后重置。 | P09、P10 | 无 → 拟 `011` `mfa_recovery_codes`（哈希/一次性原子消耗）；管理员重置/撤会话/审计 | 无 → L3/L5 双花/并发/暴力/重置/越权 | AT41、AT42 | **待实施** · 无恢复码/内部重置流程 | — |
| [R08-Q06](../v1-final-freeze/01_Frozen_Business_Rules.md#L102) | 每日完整备份、数据库小时级恢复、异地加密及升级前备份。 | P36、P37 | 现有 `scripts/db-backup.sh`/`db-restore.sh`/`media-restore.sh`（本地，无异地） → 拟 WAL/PITR 或等效小时级、异地加密、`014` `backup_runs`/manifest | L6 脚本/媒体恢复基础 → L6/L7 小时级/异地/升级前/恢复验证 | AT46 | **待补验** · 本地备份/恢复脚本已有；小时级、异地加密、升级前备份演练未实现/未验证 | Owner/Env |
| [R08-Q07](../v1-final-freeze/01_Frozen_Business_Rules.md#L103) | 普通审计日志在线 365 天后加密归档；关键业务证据单独保留。 | P35、P36 | 现有 `api/audit/audit.ts` 追加、`audit_logs` → 拟 `014` `audit_archive_runs`、关键证据分类/保留、加密归档/检索 | L3 `authRbac` 审计基础 → L3/L6/L7 归档/关键证据/恢复检索/不误删 | AT47 | **待补验** · 审计追加/最小权限基础已有；无 365 天归档、关键证据策略、加密归档/检索 | LEGACY+Owner |
| [R08-Q08](../v1-final-freeze/01_Frozen_Business_Rules.md#L104) | 最高管理员批准重大维护、恢复；受控运维及维护模式执行。 | P35、P36、P37、P40 | 无 → 拟 `014` `maintenance_windows`、`ops.maintenance.manage`；P36 恢复；P37 发布；审计/通知 | 无 → L6/L7 维护模式/恢复审批/写入限制/验证解除/网页不可还原 | AT46、AT50 | **待补验** · 无维护模式/恢复审批流程（仅旧脚本文档）；需与 P36/P37 联动 | Owner/Env |
| [R08-Q09](../v1-final-freeze/01_Frozen_Business_Rules.md#L105) | CI 构建测试。Owner 验收批准后手动部署。 | P37、P39、P40 | 现有 `.github/workflows/ci.yml` 四 job、`release manifest`（拟）、PR/Runbook → 拟生产断言/发布管理 | L0–L4 CI 历史通过 → L6/L7 新覆盖率/真实设备/手动发布批准 | AT45、AT49、AT50 | **待补验** · CI 已有四 job 但名称为 “Prototype checks”、未覆盖新测试；无发布 manifest/生产断言；真机/部署未做；CI 清理含 `down -v`（仅测试项目） | Owner/Env |
| [R08-Q10](../v1-final-freeze/01_Frozen_Business_Rules.md#L106) | Ubuntu 24.04 LTS / 2 vCPU / 4 GB RAM 起步，按压力测试扩容。 | P37、P38 | 现有 Compose/部署文档 → 拟目标机验证、压测/容量报告、扩容建议 | L6 脚本/Compose → L6/L7 目标硬件真实规模/低内存/资源指标 | AT45、AT48 | **待补验** · Compose/2vCPU/4GB 设计存在；目标环境/容量实测未做；不得声称并发能力 | Owner/Env |
| [R08-Q11](../v1-final-freeze/01_Frozen_Business_Rules.md#L107) | 严重系统异常：站内、邮件、企业微信。 | P16、P33、P34 | 无 → 拟 `011` outbox/`notifications` + `014` `notification_channels`/`alert_incidents`/WS/邮件 | 无 → L3/L4/L7 渠道独立/失败隔离/外部探活/真实投递 | AT38、AT40 | **待实施** · 无告警事件/渠道/外部监控；真实通道门禁 | Owner/Env |
| [R08-Q12](../v1-final-freeze/01_Frozen_Business_Rules.md#L108) | 内部验收→少量真实客户试运行→全面开放。 | P39、P40 | 无 → 拟 P39 内部验收/UAT 包、P40 试运行/评审/批准记录 | 无 → L7 Owner 内部验收/试运行/对账/批准 | AT49、AT50 | **待实施** · 未开始；真实试运行/全面开放仅 Owner 批准 | Owner/Env |
| [R08-Q13](../v1-final-freeze/01_Frozen_Business_Rules.md#L109) | 关键业务数据逻辑删除/归档；法定及隐私删除独立受控流程。 | P11、P35 | 无 → 拟 `011` 逻辑删除/归档 + `014` 隐私删除流程/审计；`013` 归档 | 无 → L3/L7 逻辑删除/归档/隐私删除分离/审计 | AT33、AT47 | **待补验** · 无逻辑删除/归档/隐私删除；审计追加基础已有 | LEGACY+Owner |
| [R08-Q14](../v1-final-freeze/01_Frozen_Business_Rules.md#L110) | 每月安全及备份检查。每季度独立恢复演练。 | P36、P40 | 无 → 拟 `014` `restore_drills`、巡检/演练 Runbook；监控（P34） | 无 → L6/L7 月度检查/季度演练/实测 RPO/RTO | AT46、AT50 | **待实施** · 无巡检/演练记录；恢复演练依赖真实环境 | Owner/Env |
| [R08-S01](../v1-final-freeze/01_Frozen_Business_Rules.md#L111) | 最高管理员可通过企业微信 WebSocket 接收系统异常告警。 | P34 | 无 → 拟 `014` `alert_incidents`/WS 客户端（参考官方 SDK/协议，实施前核验）；`alerts.manage` | 无 → L3/L7 真租户连接/心跳/重连/回执/失败；`AT40` | AT40 | **待实施** · 无 WS 告警；真实租户/SDK 能力未验证 | Owner/Env |

### R09 最终冻结（15 Q + 2 S = 17）

| 规则 | 冻结要求（摘要） | P | 实现模块（现有 → 拟新增） | 测试层级（现有入口 → 拟新增） | AT | 当前状态 · 缺口 | 门禁 |
|---|---|---|---|---|---|---|---|
| [R09-Q01](../v1-final-freeze/01_Frozen_Business_Rules.md#L116) | 超期但未到 312 小时硬上限可由经理批准延期；在原截止时间累加，新期限严格晚于当前时间。 | P15、P16、P17 | 现有 `mig/007` 延期/`api/orders/reservationService.ts`（72h/240/312、到期扫描） → 拟 P15 扩展 + `011` outbox/提醒 | L3 `orderConfirmation`（72h/240/312、延期、到期/提醒） → L3/L5 旧 deadline 累加、严格 >DB now、去重、结清停扫 | AT16 | **待回归** · 72/240/312 与延期/提醒基础已有；旧期限累加、新期限严格晚于 DB now、提前提醒/结清后停扫、并发重复审批需按修订规则复验 | — |
| [R09-Q02](../v1-final-freeze/01_Frozen_Business_Rules.md#L117) | 同一企业可授权多个独立采购确认账户，分别授予撤销。 | P11、P15、P17 | 现有 `mig/007` `buyer_confirmation_authorizations`、`api/orders/authorizationService.ts`、`planService.ts` | L3 `orderConfirmation`（撤销/重授不复活/并发） → L3/L5 多账户独立、双向竞态、撤销后重放 | AT05 | **待回归** · 007 多买方独立授权/撤销/重授不复活已有自动回归；需补多账户并发/双向竞态与 P11/P15/P17 组合验收 | — |
| [R09-Q03](../v1-final-freeze/01_Frozen_Business_Rules.md#L118) | 产品、品牌或客户有已确认订单仍可停用。阻止新增交易，保留锁定及历史，通过受控后台完成既有履约。 | P07、P10、P11、P24 | 现有 `api/orders/impact.ts`（recordConfirmedReservationImpact/enforcePendingOrderImpact）、`api/catalog/service.ts` 发布/停用影响 → 拟 P10 客户停用/会话、P24 受控履约 | L3 `cartOrders`/`orderConfirmation`（停用影响/保留锁定） → L3/L4/L5 受控后台履约/客户停用会话/新交易阻断 | AT17 | **待补验** · 停用对 pending 的影响与保留已确认预留已有；客户停用会话/新交易阻断、后台受控履约（P24）未实现与验证 | — |
| [R09-Q04](../v1-final-freeze/01_Frozen_Business_Rules.md#L119) | 业务经理可设置及修改 SKU 底价，最高管理员必须收到通知；仍需 R08 再次认证。 | P09、P12 | 无 → 拟 `011` `sku_floor_price_history`、`pricing.floor.write`（经理）、`pricing.exception.approve`（admin）；outbox 通知 | 无 → L3/L5 经理改底价/step-up/必达 admin 通知/历史/非审批 | AT12、AT38、AT43 | **待实施** · 无底价/step-up/通知；不得实现为“经理改底价需 admin 审批” | — |
| [R09-Q05](../v1-final-freeze/01_Frozen_Business_Rules.md#L120) | 自动等级/促销低于底价阻止策略生效。最高管理员可批准限定范围、期限的例外；确认订单再次校验。 | P12、P13、P14、P15 | 无 → 拟 `011` `floor_price_exceptions`、`order_pricing_snapshots`；策略预检/确认复验 | 无 → L1/L3/L5 自动触底阻止/例外范围/期限/确认复验 | AT11、AT12、AT14 | **待实施** · 无底价/策略/例外/确认复验；叠加/舍入 LEGACY 未关闭 | LEGACY |
| [R09-Q06](../v1-final-freeze/01_Frozen_Business_Rules.md#L121) | 停用等级前指定替代等级，保留迁移记录。 | P13 | 无 → 拟 `011` `customer_tiers`/`customer_tier_history`；停用校验/迁移审计 | 无 → L3/L4 未指定替代拒绝/迁移记录/历史成交不变 | AT34 | **待实施** · 无等级停用/替代/迁移 | — |
| [R09-Q07](../v1-final-freeze/01_Frozen_Business_Rules.md#L122) | 已发布产品 Excel 更新保留发布状态，不满足发布条件拒绝更新，禁止绕过发布权限。 | P05、P06 | 现有手动 `updateProduct`/发布状态保持 → 拟 `010` 产品导入 + 发布条件全量校验；`catalog.publish` | L3 `catalogInventory`（手动更新/发布） → L3/L4 已发布导入保持发布/条件失败拒绝/无发布绕权 | AT06、AT07 | **待补验** · 手动更新/发布状态基础已有；产品导入与升级后的发布条件未实现 | — |
| [R09-Q08](../v1-final-freeze/01_Frozen_Business_Rules.md#L123) | 部分到账超期或取消请求时保持库存锁定；补款及异常恢复，或最高管理员批准退款、确认实际退款且未出库后取消释放。 | P18、P19、P20、P21、P24 | 现有 `mig/007` `order_release_requests`/`aoking_release_inventory`（仅人工核实未付未出库） → 拟 `012` 实收/退款 + `013` 原子出库/释放兼容 | L3 `orderConfirmation`（release 需未付未出库） → L3/L4/L5 部分到账保护/实退/未出库/经理批准/并发 | AT22、AT24 | **待补验** · 现有释放仅凭人工核实；无部分到账保护、实际退款、未出库交叉核验 | LEGACY |
| [R09-Q09](../v1-final-freeze/01_Frozen_Business_Rules.md#L124) | 实际盘点少于锁定时记录差异，冻结相关 SKU 新增销售，保留锁定。经理协调补货或授权订单处理。 | P07、P15、P17 | 现有 `api/inventory/service.ts`（DB check `on_hand-unsellable>=reserved`） → 拟 `010` `inventory_discrepancies`/`inventory_sku_freezes`、冻结消费 | L3 `catalogInventory`/`inventoryImportP1`（调整/导入/并发） → L3/L4/L5 差异留证/冻结新增销售/保留锁定/解冻 | AT10、AT15 | **待补验** · 普通调整/导入/预留约束已有；无盘亏差异事件与冻结；DB check 使“实盘<锁定”需隔离方案 | — |
| [R09-Q10](../v1-final-freeze/01_Frozen_Business_Rules.md#L125) | 出库及售后库存更正由业务经理审批、独立授权库存人员执行，通知最高管理员。 | P29 | 无 → 拟 `013` `inventory_correction_requests/lines/ledger`、`inventory.correction.request/approve/execute`；outbox | 无 → L3/L4/L5 审批/执行分离/证据/原记录保留/admin 通知/幂等 | AT31、AT38、AT44 | **待实施** · 无库存更正/审批/执行/通知；不得任意减少原出库 | — |
| [R09-Q11](../v1-final-freeze/01_Frozen_Business_Rules.md#L126) | 个人业绩仅计实际净到账货款，不含批准手续费；已审批线下采购计入原归属业务员。 | P19、P22、P31 | 无 → 拟 `012` `sales_performance_ledger`、`order_settlements`、`offline_purchase_requests` | 无 → L3/L4 净货款/手续费排除/线下原归属/不重复 | AT19、AT35 | **待实施** · 无业绩台账/线下采购/核销 | — |
| [R09-Q12](../v1-final-freeze/01_Frozen_Business_Rules.md#L127) | 跨月退款当期扣减原归属业务员业绩。客户有效采购额关联原采购记录及滚动周期，防止重复扣减。 | P20、P22、P31 | 无 → 拟 `012` `purchase_ledger`/`sales_performance_ledger`、退款执行反向；`011` 等级 | 无 → L3/L4 跨月当期/原归属/滚动窗口/原采购关联/不重复 | AT24、AT34、AT35 | **待实施** · 无退款/业绩/采购/等级联动；窗口起算与手续费等级口径 LEGACY | LEGACY |
| [R09-Q13](../v1-final-freeze/01_Frozen_Business_Rules.md#L128) | 普通内部通知站内，客户关键节点邮件。内部群通知范围由 R09-S01 补充修订。 | P16、P33 | 无 → 拟 `011` outbox/notifications + `014` `notification_channels`/邮件投递 | 无 → L3/L4/L7 站内/邮件独立/重试/失败隔离/收件人范围 | AT38、AT39 | **待实施** · 无通知中心/邮件；客户邮件语言规则待确认 | Owner/Env |
| [R09-Q14](../v1-final-freeze/01_Frozen_Business_Rules.md#L129) | 最高管理员 2FA 及恢复码全丢失时通过预配置受控服务器恢复、验证身份、撤销旧会话、审计。 | P09、P35 | 无 → 拟受控恢复脚本/流程（`ops`/CLI）、审计/通知、撤会话 | 无 → L3/L7 受控恢复/身份核实/强制重绑/撤会话/审计；不可邮件直解锁 | AT41、AT42 | **待实施** · 无 2FA/受控恢复；真实恢复责任人与服务器待 Owner | Owner/Env |
| [R09-Q15](../v1-final-freeze/01_Frozen_Business_Rules.md#L130) | 部分仓库已出库时发生严重财务异常，冻结剩余出库，保留真实出库事实，由最高管理员解决或走专门售后。 | P21、P24、P29 | 无 → 拟 `012` `order_risk_freezes`/`finance_anomalies` + `013` 分仓出库/更正 | 无 → L3/L5 部分出库冻结余仓/保留事实/并发/异常队列表 | AT24、AT25、AT26 | **待实施** · 无冻结/分仓出库/异常处理；已发生出库不可回滚 | LEGACY |
| [R09-S01](../v1-final-freeze/01_Frozen_Business_Rules.md#L131) | 允许 Webhook 日常业务通知同步站内事件，例如新订单推送企业微信群并 @ 当前负责业务员。WebSocket 仍用于系统异常。群内非私密，普通群仅发送最小摘要和鉴权链接，禁止泄露受限客户信息。 | P16、P33 | 无 → 拟 `011` outbox + `014` `notification_channels`/`wecom_user_mappings`/`notification_deliveries`；P34 WS 告警独立 | 无 → L3/L4/L7 映射/@ 当前人/无映射不发/最小摘要/非法 URL/轮换 | AT04、AT38、AT39 | **待实施** · 无 Webhook/映射/群摘要；真实租户/群/UserID 映射待 Owner | Owner/Env |
| [R09-S02](../v1-final-freeze/01_Frozen_Business_Rules.md#L133) | 客户界面支持 English、简体中文、西班牙语、法语，无法翻译时以英文为主。详见主规范国际化章节。 | P02.2、P08、P13、P16、P23、P27、P28、P32、P39 | 现有 `i18n/customerMessages.ts`（237 键）、`i18n/customerLanguage.tsx`、`mig/009`、`src/auth/api.ts`、客户视图 → 拟补齐缺口与新页面；`customerContent` 扩展（P03） | L1 `customerLanguage`、L2 现有页面、L4 real-catalog/real-orders（新增断言未跑） → L1/L2/L4/L7 逐页四语言/缺键守卫/移动/真机 | AT-I18N-01、AT-I18N-02、AT-I18N-03 | **自动测试部分通过** · 本地类型检查/188 前端单测/30 API 单测（`9174d31` 自述）；**Real 浏览器/完整四语言/新页面/真机未完成**；缺口见 §5 | —（真机 P39） |

---

## 2. AT01–AT50 组合验收追溯

> 当前状态仅记录基线（HEAD `6ee3c81`）与仓库已有测试记录；“部分通过”指已有相关自动回归记录，不等于该 AT 组合验收通过；真实设备/外部通道/生产项标注门禁。完整通过标准见 [验收 Runbook](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L23)。

| AT | 场景/通过标准（摘要） | P | 测试层级 / 载体 | 当前状态 · 缺口/前置 | 门禁 |
|---|---|---|---|---|---|
| [AT01](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L29) | 共享购物车：提交只形成待确认请求、无库存锁；同企业子账户共享；跨企业拒绝；新旧单号不重复。 | P01.1、P15、P17 | L3 `cartOrders`、`orderNumberCompatibility`（现有）→ P15/P17 扩；L4 `real-orders` | **部分通过**（`74ad58c` 历史自动回归覆盖共享/隔离/无锁/新旧单号）；P15 新引擎与 P17 并发后需重跑组合验收；Real 订单用例在 P02.2 后未复跑 | — |
| [AT02](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L30) | 经理读全部订单但无默认销售写/核销；业务员仅当前归属；最高管理员代操作留 actor/原因，不能代买方接受。 | P10、P11、P17、P18 | L3 `authRbac`、`orderConfirmation` → 新 `rbacV1`/代操作/财务权限；L4 | **未执行** · 部分 `authRbac` 覆盖经理默认无写/归属；`orders.read_all`/`customers.read_all`、admin 代操作 `orders.operate_on_behalf`、财务默认无核销未实现 | — |
| [AT03](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L31) | 客户档案→开通申请→审批→临时密码→首登提醒可跳过；拒绝重提；经理不能创建最高管理员或自行提权。 | P02.1、P09、P10 | L3 `authRbac`/`passwordConcurrency`、L4 `real-customers`/`real-catalog` → 新申请审批；L5 | **部分通过** · P02.1 提醒跳过/改密/旧会话已有自动回归；客户申请/审批/一次性临时密码/经理防提权/2FA 未建 | — |
| [AT04](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L32) | 转交后旧人员订单、导出、附件、通知详情和深链接均拒绝；新人员收到消息；历史业绩不变。 | P10、P16、P23、P26、P31、P33 | L3 `cartOrders`（归属/在途 outbox）→ 新转交/导出/通知；L4/L7 | **未执行** · 现有归属与在途通知基础；导出/附件/通知深链/历史业绩/真实渠道未覆盖 | — |
| [AT05](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L33) | 多买方独立授权；撤销前确认有效、撤销后失效；重新授权不复活旧接受；并发撤销/确认只保留合法结果。 | P11、P15、P17 | L3 `orderConfirmation`（007 已有）→ 补双向竞态/多账户；L5 | **部分通过** · 007 多买方/撤销/重授不复活/并发已有自动回归；多账户独立与双向竞态强化、P11/P15/P17 组合待补 | — |
| [AT06](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L34) | 新增/更新 Excel 差异预览、错误行列定位；无价格权限导入拒绝；预览后版本冲突拒绝；重复提交幂等；批量失败回滚。 | P03、P05、P06 | L3 新 `productImport`/`catalogInventory`；L4 导入 UI；L5 | **未执行** · 产品导入/差异/版本/幂等/价格权限/回滚未实现（仅库存导入可参照） | — |
| [AT07](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L35) | 新导入草稿；已发布合法更新保持发布；删除最后主图或颜色图后发布条件失败；无发布权不能借导入发布；历史订单不变。 | P04、P05、P06 | L3 `catalogInventory` 扩展 + 新产品导入/发布条件；L4 | **未执行** · 当前仅手动草稿/发布与 ≥1 图条件；导入、主图+每色图条件、历史快照不可变未实现 | — |
| [AT08](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L36) | 桌面 4/5 列、平板/手机布局；先共享元素浏览再订购 Drawer；返回保留搜索/滚动；触屏、键盘、减动画；真实只读预览不写购物车。 | P01、P02、P08 | L4 `real-catalog`/`real-orders`（P01/P02 已有）、L1/L2 `round2Ui`；→ P08 新 Drawer/时间轴；L7 真机 | **部分通过** · P01/P02 历史 Real 22 通过/9 视口 skip（`74ad58c`）；P08 统一 Drawer/客户时间轴未建；真机与减动效真实验收在 P39 | Owner/Env（真机） |
| [AT09](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L37) | 多图拖拽/粘贴/文件名匹配确认；图片变更留历史；错误 MIME/超大文件/路径穿越/私密附件越权拒绝。 | P04、P06 | L1 `mediaStorage`、L3 `catalogInventory`（现有基础）→ 新批量/历史；L5；L4 | **未执行** · 单图/媒体基础已有；批量匹配/确认/历史/上传安全负向未实现 | — |
| [AT10](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L38) | 人工/批量库存调整只写实际及不可售；保留预留；盘亏记录差异、冻结相关 SKU 新销售，不删除锁定；通知及审计。 | P07、P15 | L3 `catalogInventory`/`inventoryImportP1`（调整/导入基础）→ 新盘亏/冻结；L4 | **未执行** · 调整/导入/预留保护已有；盘亏差异、SKU 冻结、通知未实现；DB check 隔离方案待落地 | — |
| [AT11](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L39) | 基础价格/等级/促销统一引擎；整数分，正价格，精确金额；促销重叠拒绝；历史策略变更不改成交；边界起止与舍入按核验规则。 | P12、P13、P14、P15 | L1/L3 新价格引擎/策略；L4；固定时点测试 | **未执行** · 无真实等级/促销/底价/统一引擎；3C 上限/叠加/舍入/时区 LEGACY 未关闭 | LEGACY |
| [AT12](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L40) | 等级/促销触底被阻止；最高管理员限范围限期例外通过；过期/跨 SKU 例外失败；经理修改底价再次认证、通知、历史保留；确认再次校验。 | P09、P12、P14、P15 | L1/L3/L5 新底价/例外/step-up/通知/确认复验；L4 | **未执行** · 无底价/例外/step-up/通知/引擎；LEGACY 叠加/舍入未关闭 | LEGACY |
| [AT13](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L41) | 手动涨价/降价都审批；数量编辑不清除待改价审批；已批准价格被修改不能复用；计划变更需客户重新接受。 | P15、P17 | L3 `orderConfirmation`/`orderPlanValidation`（4B-05 已有）→ P15/P17 扩展；L4 | **部分通过** · 4B-05 价格指纹/审批/接受/数量变更历史自动回归；底价/策略/并发与 P15 新引擎需扩展复验 | — |
| [AT14](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L42) | 促销到期保留提交参考报价；不自动重写；仍须底价保护及变更审批。 | P14、P15 | L3 新促销/快照/确认复验；L1 固定时点 | **未执行** · 无促销/参考价/复验；LEGACY 规则未关闭 | LEGACY |
| [AT15](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L43) | 多仓确认按行分配；库存不足/过期授权/伪造价格/重复确认全部失败；并发抢同一库存不超卖；事务失败无部分锁定。 | P07、P15、P17 | L3 `orderConfirmation`（007 已有）→ P07 冻结/盘亏、P15 新引擎、P17 扩展；L5 | **部分通过** · 007 多仓分配/并发最后库存/回滚/过期授权/伪造价格/重复确认已自动回归；P07/P15/P17 新增边界待补 | — |
| [AT16](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L44) | 72h 初始、累计追加 ≤240h、总 ≤312h；超期保留库存；有效延期从旧 deadline 追加，新 deadline>DB now；超上限及并发重复审批拒绝；提醒去重。 | P15、P16、P17 | L3 `orderConfirmation`（72h/240h/312h、延期、到期/提醒已有）→ 按 R09-Q01 复验；L4 | **部分通过** · 既有延期/上限/到期/提醒基础；旧 deadline 累加、严格 >DB now、结清停扫、提醒去重、并发重复审批需补验 | — |
| [AT17](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L45) | 停用产品/品牌/客户阻新增，不释放已确认库存；客户账户撤销会话；受控后台履约正常；仓库有锁定禁止停用。 | P07、P10、P11、P24 | L3 `cartOrders`/`orderConfirmation`（停用影响/保留锁定/仓库停用已有）→ P10 会话/P24 受控履约；L4 | **部分通过** · 停用影响/保留锁定/仓库有锁不可停已有自动回归；客户会话撤销、受控后台履约、客服停用与恢复旧会话不复活待补 | — |
| [AT18](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L46) | 只有财务授权人员录入凭证；客户/未授权业务员/经理直调 API 均拒绝；本企业客户只见公开付款记录。 | P10、P18、P19、P23 | L3/L5 新财务权限/凭证；L4 客户记录；L7 真实 UAT | **未执行** · 无财务权限/实收/客户付款记录；真实 UAT 在 P39/P40 | — |
| [AT19](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L47) | 订单 10000 美元，到账 6000+3975，批准手续费 25：实际 9975，已结清 10000，净业绩 9975；无手续费批准不能结清；两笔去重。 | P18、P19、P22 | L3 新财务/结算/台账；L4；L7 | **未执行** · 无实收/费用审批/结算/台账；需真实 PG 事务测试 | — |
| [AT20](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L48) | 订单 10000，到账 10200：超付 200 单列，退款需最高管理员批准及真实退款凭证；不计入业绩/采购，不产生余额，不重复冲减。超付前发货策略待核验，默认阻断。 | P19、P20、P24 | L3/L5 新超付/退款/业绩/采购/发货门禁；L4 | **未执行** · 无超付/退款/台账/发货门禁；超付前发货策略待 Owner 确认（保守默认阻断） | LEGACY |
| [AT21](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L49) | 重复流水/超额分配/币种不符/负数/无凭证拒绝；同一幂等键重试不重复记账；不同输入同键冲突。 | P18 | L3/L5 新实收/幂等/唯一键/并发；L4 | **未执行** · 无实收/凭证/幂等唯一键 | — |
| [AT22](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L50) | 部分到账超期仍锁定，不能普通取消；在合法恢复后补款结清；取消需最高管理员批准退款并实退、确认未出库后经理批准释放。 | P18、P19、P20、P21、P24 | L3 现有 release（未付未出库）+ 新实收/退款/未出库交叉核验；L4 | **未执行** · 现有释放仅人工核实；部分到账保护、实退、未出库、经理批准链未实现；>312h 恢复口径 LEGACY | LEGACY |
| [AT23](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L51) | 核销、采购台账/等级、业绩、履约锁定及 outbox 同事务；故障注入回滚全部；最高管理员站内必达记录，渠道失败不回滚核销。 | P16、P19、P22 | L3 新结算/台账/outbox/故障注入；L4 通知；L7 | **未执行** · 无核销/台账/outbox/必达通知；需真实 PG 事务测试 | — |
| [AT24](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L52) | 核销发现错误只追加冲销，最高管理员批准；退款重复执行拒绝，实际退款才冲减；已出库不回滚实物，未出库冻结。 | P20、P21、P22、P24 | L3/L5 新冲销/退款/冻结/出库联动；L4 | **未执行** · 无冲销/退款/冻结/实退；需与 P24 出库联验 | — |
| [AT25](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L53) | 正常未抽查可发货；抽查异常禁止尚未发生的出库；冻结与出库并发串行验证；已发生出库保持事实。 | P21、P24 | L3/L5 新抽查/异常/冻结/出库并发；L4 | **未执行** · 无抽查/冻结/出库；并发串行与已出库保留待实现 | — |
| [AT26](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L54) | 多仓 A200/B100：A 出库仅扣 A 实物及锁定 200，整单未发货；B 完成才已发货；重复 A/重试不重复扣；B 冻结后不可出库。 | P21、P24 | L3 现有预留基础 + 新分仓出库/原子函数/冻结；L4 | **未执行** · 无实际出库/发货状态/原子扣减；013 原子函数与 release 兼容待落地 | — |
| [AT27](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L55) | 付款后超过原预留期限继续履约锁定；承诺出货超期提醒，不释放；未结清不能出库。 | P19、P24、P27 | L3 现有付款前到期/释放 + 新履约锁定/承诺日/出库门禁；L4 | **未执行** · 无履约锁定/承诺日/出货逾期；结清后不被到期扫描释放需 P19/P24/P16 协同 | — |
| [AT28](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L56) | 包装默认→SKU 覆盖→实际装箱，尾箱/混装，合计匹配订单/出库，毛净重/CBM 正确；实际值不反写产品。 | P03、P25 | L1/L3 新包装/装箱/快照；L4 装箱 UI | **未执行** · 无包装/装箱/称重/CBM/快照 | — |
| [AT29](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L57) | 按运输方式必需单据校验；PI/CI/PL 版本冻结；修改生成新版本；客户只下载本企业已公开单据；禁止伪改成交额。 | P24、P26 | L3/L4/L5 新单据/模板/版本/下载权限；L7 真实模板 | **未执行** · 无单据/模板/必需单据/版本/客户下载；真实模板/出口资料待 Owner | Owner/Env（模板） |
| [AT30](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L58) | 人工物流修改留历史；凭真实签收证明或客户确认完成；无证据不得强制完成。 | P27 | L3/L4 新物流/签收/完成；L5 | **未执行** · 无物流历史/签收证据/完成状态；确认收货账户口径待确认 | Owner（口径） |
| [AT31](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L59) | 售后退货实际验收入库，换货/补发出库真实扣减且不增销售额；责任经理确认；异常更正经理审批授权人员执行通知最高管理员。 | P20、P28、P29 | L3/L4 新售后/库存/更正/通知；L5 | **未执行** · 无售后事件/退货入库/补发/更正/责任确认 | — |
| [AT32](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L60) | 最高管理员按 SKU/类型/数量统计换货退货补发；经理经营范围；业务员仅当前归属；同一事件数量不可重复计数。 | P28、P30 | L2/L3/L4 新统计/范围/下钻；L5 | **未执行** · 无售后统计/范围/去重 | — |
| [AT33](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L61) | 逻辑删除保留订单号、流水、财务、审批、业绩、日志；业务员无独自删除权；最高管理员 step-up、原因、通知。已出库只能归档。 | P09、P11、P35 | L3/L4/L5 新逻辑删除/审批/step-up/归档/审计；L7 | **未执行** · 无逻辑删除/归档/step-up；审计保留/五年提及 LEGACY | LEGACY |
| [AT34](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L62) | 客户等级晋升/保级/无采购降级及停用迁移；线下采购审批去重；阈值变更历史成交不变；滚动窗口退款关联不重复扣减。 | P13、P19、P20、P22 | L3/L4 新等级/台账/退款/线下/迁移；L5 | **未执行** · 无等级台账/保级/降级/迁移/线下；18/12 月、手续费等级、窗口起算 LEGACY | LEGACY |
| [AT35](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L63) | 业务员个人净业绩按实际货品到账，手续费不计；线下经审批计入；跨月退款当期扣原业务员，不追改旧业绩；团队排名无他人客户明细。 | P19、P20、P22、P31 | L3/L4 新业绩/退款/线下/排名/范围；L5 | **未执行** · 无业绩台账/线下/排名/跨月归属 | — |
| [AT36](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L64) | 月/季/年目标、待收余额、确认额、实收/净收、SKU 出库、库存周转定义正确；缺历史显示 N/A；导出范围及财务敏感字段验证。 | P23、P30、P31 | L3/L4/L5 新指标/目标/导出/范围；L7 Owner 口径 | **未执行** · 无经营指标/目标/导出；业务时区/口径待 Owner 确认 | Owner（时区/口径） |
| [AT37](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L65) | 待办点击打开 Drawer，已读不完成待办；备注区分内部/客户；联系提醒；快速复购按当前价格/MOQ/库存重验。 | P08、P16、P31、P32 | L2/L3/L4 新待办/备注/提醒/快速订货；L5 | **未执行** · 无待办/备注/快速订货；P08 外壳未建 | — |
| [AT38](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L66) | 最高管理员分类铃铛未读计数持久化；消息倒序、深链接权限；客户关键邮件；当前归属业务员通知，转交后旧人员无详情。 | P10、P16、P19、P31、P33 | L3/L4 新通知/分类/深链/渠道；L7 真实邮件 | **未执行** · 无消息中心/outbox/邮件；真实邮件待 Owner/Env | Owner/Env（邮件） |
| [AT39](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L67) | 配置 Webhook/UserID；新单 @ 当前负责人；无映射不群发、管理员告警；外部群仅最小摘要无客户/金额/SKU；伪造/非法 URL 拒绝；轮换密钥不泄露。 | P16、P33 | L3/L4/L5 新 Webhook/映射/安全；L7 真实租户/群 | **未执行** · 无 Webhook/映射/群摘要/SSRF 防护；真实租户/群/UserID 待 Owner | Owner/Env（企业微信） |
| [AT40](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L68) | 企业微信 WebSocket 真租户连接、心跳/断开/重连/失败回执；邮件/站内独立；外部探活能在生产服务停止时通知管理员；不得执行外部命令。 | P33、P34 | L3/L4/L5 新 WS/告警/渠道独立；L7 真租户/外部监控 | **未执行** · 无 WS/告警/外部监控；真实租户/外部监控待 Owner | Owner/Env（WS/监控） |
| [AT41](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L69) | 全内部 2FA 必需，客户选开；首登改密提醒可跳过且不绕过 2FA，跨设备不再弹窗，设置内提醒直至改密；12/15 字符策略、弱密码拒绝；TOTP 重放/恢复码双花/暴力尝试拒绝。 | P02.1、P09 | L3/L4/L5：现有 `authRbac`/`passwordConcurrency`/`real-catalog`（P02.1 部分）→ 新 2FA/策略；L4 真实登录 | **未执行** · P02.1 提醒跳过/跨设备/改密已有回归；内部强制 2FA、12/15 策略、弱密码、TOTP/恢复码/暴力测试未实现 | — |
| [AT42](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L70) | 会话 idle/absolute 准确（后台轮询不续闲置）；停用/密码或 2FA 重置撤旧会话；受控管理员恢复无绕过、审计记录。 | P09、P10、P35 | L3/L4/L5：现有客户 24h/30d、内部 2h 基础 → 新 30m/12h、轮询、撤销、受控恢复；L7 恢复流程 | **未执行** · 客户 24h/30d 已有基础；内部需 30m/12h；轮询不续期、停用/重置撤会话、受控恢复未实现；真实 2FA 恢复责任人 Owner | Owner/Env（2FA 恢复） |
| [AT43](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L71) | 高风险退款/冲销/底价/权限/删除未经 step-up 失败；过期/replay/其他账户凭证失败；审计无密钥。 | P09、P10、P11、P12、P20、P21 | L3/L5 新 step-up/高风险接口/审计；L4 | **未执行** · 无 step-up；高风险接口尚未实现；需与 P12/P20/P21/P10/P11 联验 | — |
| [AT44](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L72) | CSRF、IDOR、跨角色、跨租户、伪造权限、导出/下载、上传、XSS/SSRF/SQLi 测试；runtime DB 无 DDL 及审计修改权。 | P04、P06、P09、P10、P17、P23、P26、P33、P35 | L5 现有 `authRbac`/`catalogInventory`/`orderConfirmation` 部分负向 → 新安全测试矩阵；SEC 独立复核；L3 | **未执行** · 现有部分负向已通过；新攻击面（导入/图片/财务/导出/单据/Webhook/SSRF/step-up/新权限）需系统负向测试 | — |
| [AT45](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L73) | 生产强制 Real、HTTPS、Secure cookies；Mock 模式/演示管理员/旧镜像标签/缺密钥启动失败；PG/API 公网不可达。 | P37、P39 | L6/L7 生产等价环境/Compose/Caddy/构建断言；L0 | **未执行** · `.env.example` 默认 `VITE_REAL_AUTH=false`，旧配置可选 Mock；无生产断言/HTTPS/端口隔离验证；真实域名/服务器待 Owner | Owner/Env |
| [AT46](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L74) | 数据库及媒体异地加密备份可校验、小时级恢复；隔离恢复验证真实订单/库存/附件一致；升级前备份、回滚或前向修复演练。 | P36、P37、P40 | L6/L7 备份/恢复/媒体一致性/升级演练；L3 | **未执行** · 本地备份/媒体恢复脚本基础；无小时级/异地/升级前演练；真实备份目标/密钥待 Owner | Owner/Env |
| [AT47](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L75) | 365 日普通日志归档，关键财务/库存/订单证据不误删；恢复可检索；隐私删除受控审计。 | P11、P35、P36 | L3/L6/L7 归档/关键证据/检索/隐私删除；L5 | **未执行** · 审计追加基础；无归档/关键证据分类/隐私删除；五年提及 LEGACY；法务口径待 Owner | LEGACY+Owner |
| [AT48](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L76) | 真实规模压测及低内存压力、批量图片/Excel 上传与并发交易；记录 CPU/RAM/磁盘/延迟/失败率，资源不足先扩容。 | P38 | L6/L7 目标硬件/真实规模/批量/并发；L7 | **未执行** · 无压测/目标环境/数据规模；不得声称并发能力 | Owner/Env |
| [AT49](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L77) | CI TypeScript/单元/API/PG 集成/Docker smoke/Real E2E、真实设备 Safari/Chrome；所有必需测试通过，无关键跳过。 | P08、P17、P29、P37、P39 | L0–L4 CI + L7 真机；现有 CI 四 job；历史本地回归 | **部分通过** · M00/74ad58c 历史 CI/本地回归通过；P02.2 后 Real/真机未跑；新测试未入 CI；无真机结论 | Owner/Env（真机） |
| [AT50](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L78) | Owner 真实样本端到端、阶段验收证据、RC 试运行/对账、生产批准及故障处理预案。 | P39、P40 | L7 Owner UAT/试运行/生产；RC 证据 | **未执行** · 未开始；全部 Owner/Environment gate 未启动 | Owner/Env |

---

## 3. 5 项专项验收（不重编号 AT01–AT50）

| 专项 | 通过标准（摘要） | P | 实现模块 / 测试层级 | 当前状态 · 缺口 | 门禁 |
|---|---|---|---|---|---|
| [AT-UX-01](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L86) | 购物车同 SKU 数量变化不增加角标，新增/移除 SKU 正确更新；Logo 从详情/订单/购物车回产品列表，原业务状态不丢失。 | P01.1（+ P08/P32 回归） | 现有 `src/utils/cartCount.ts`、`BrandLockup`、`RealWorkspace`；L1/L2 `round2Ui`、L4 `real-catalog`/`real-orders` | **部分通过** · `74ad58c` 已有 SKU 行数/PCS/Logo 导航自动回归；P08/P32 新客户页面与真机回归待补 | Owner/Env（真机 P39） |
| [AT-AUTH-01](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L87) | 新账户首次提醒可跳过，跨设备及重登仅账户设置提醒；正确改密后提示消失、旧会话撤销；内部 2FA 始终必须完成，未登录及越权 API 仍拒绝。 | P02.1、P09 | 现有 `mig/008`、`api/auth/service.ts`（dismissPasswordReminder/changePassword）、`RealAuthGate`、`AccountSettingsView`；L3 `authRbac`/`passwordConcurrency`、L4 `real-catalog`；→ P09 2FA | **部分通过** · P02.1 提醒可跳过/跨设备/改密/旧会话撤销已有自动回归；内部 2FA 强制与跳过不绕过 2FA 待 P09 | — |
| [AT-I18N-01](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L88) | 四语言所有客户页面、错误/空态及登录可切换，缺失 key/业务翻译自动英文回退；无裸键或 undefined。 | P02.2、P08、P13、P16、P23、P27、P28、P32、P39 | 现有 `i18n/customerMessages.ts`/`customerLanguage.tsx`、客户视图；L1 `customerLanguage`、L2/L4；→ 新页面四语言测试/守卫 | **进行中** · P02.2 继承 + 本地类型/单测；存在客户可见缺键/未包 `t()`/原始事件码/服务端错误未映射；新客户页面尚未建成；QA Real 回归进行中；见 §4 | — |
| [AT-I18N-02](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L89) | 切换/刷新/重登保留购物车及界面状态，账户语言不影响同企业其他账户；预览不写客户语言偏好或购物车。 | P02.2、P39 | 现有 009/`PUT /api/auth/locale`/`PreviewLanguageProvider`；L1 `customerLanguage`、L3 `authRbac`（语言持久化/隔离/预览）；L4 `real-catalog`/`real-orders` 新增断言（未跑） | **进行中** · 账户级持久化/预览独立已有实现与单测/API 测试；真实浏览器切换/刷新/重登/多账户/预览零写入未执行；QA task-3 | — |
| [AT-I18N-03](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L90) | 语言不改变 USD cents、SKU、订单号、订单时区和正式单据；长文本及桌面/移动布局不溢出，无障碍测试。 | P02.2、P26、P39 | 现有 `customerUsd`/`customerDate`/`customerContent`、`EnglishDateField`；L1 `customerLanguage`、L2/L4；→ L7 真机/正式单据 | **进行中** · 单测验证 USD/日期/ISO 标识；长文/移动/键盘/触屏/真机未验收；正式单据语言不随 UI locale 的规则待 P26/ Owner 确认 | Owner/Env（真机/模板） |

---

## 4. P02.2 剩余真实浏览器与四语言缺口（单列）

> 对应任务：`P02.2 收口`（Backlog §7）；规则 [R09-S02](../v1-final-freeze/01_Frozen_Business_Rules.md#L133)；专项 AT-I18N-01/02/03、AT-AUTH-01/AT08 相关；QA task-3 正在独立环境执行真实浏览器回归。**本节是编写时点（HEAD `6ee3c81`）的缺口快照，不是最终验收结论；QA 完成后须以 TEST_REPORT 证据更新。**

### 4.1 已继承的实现与证据边界

- **提交**：`c924aa4`（009 账户语言迁移 + 账户级语言 API）、`9174d31`（P02.2a/b 客户四语言核心界面；提交信息自述本地前端类型检查/构建、188 前端单测、API 类型检查、30 API 单测通过）、`6ee3c81`（QA `authRbac` 合成账号清理，仅测试）。任务下发时 HEAD 为 `9174d31`。
- **已有实现**：`mig/009_customer_locale.sql`（`customer_users.preferred_locale`，CHECK 仅 `en/zh-CN/es/fr`，不回填公司语言）；`PUT /api/auth/locale`（`authRequired`+`csrfRequired`+`expectedAccountId`）；`GET /api/auth/session` 返回 `preferredLocale`；`src/auth/api.ts` `saveCustomerLocale`；`i18n/customerMessages.ts`（237 键 + `customerText/customerContent/customerUsd/customerDate/customerMessage/customerSystemNote/customerCountryName/customerCalendarMonth/customerCalendarWeekdays`）；`i18n/customerLanguage.tsx`（Provider/Select/PreviewLanguageProvider）；已接入登录/密码提醒、目录/图库、购物车、订单、账户设置、客户预览、工作台壳/顶栏。
- **本地验证边界**：`9174d31` 提交信息称前端类型检查/构建、188 单测、API 类型检查、30 API 单测通过；**仓库 TEST_REPORT 尚无 P02.2 章节**；P02.2a/b 补丁原 ACCEPTANCE 清单未勾选；`npm run lint`/完整 Docker/Real Playwright/Vitest 全量/真实 PG 在本文件编写时未见独立记录。交接包明确“P02.2a/b 已交付但完整 Docker、项目类型检查及浏览器验收尚未证实”；QA task-3 正在执行。
- **Real 浏览器基线**：74ad58c 记录 Real Playwright 22 通过/9 视口 skip（P02.2 之前）。9174d31 在 `tests/e2e-real/real-catalog.spec.ts` 增加四语言切换/搜索保留/刷新保持断言，在 `tests/e2e-real/real-orders.spec.ts` 增加语言切换后国家/日期/运输/数量/草稿保留断言；**这些断言尚未实际运行**。
- **词典静态扫描**（非浏览器验收）：`customerMessages.ts` 237 个键；对客户/预览相关文件以 `t()/text()/customerMessage()/customerSystemNote()` 提取 233 个不同键，其中 72 个未收录（多数位于 `OrdersView` 内部 sales/admin 分支；内部中文走 `text(en,zh)`，不依赖词典）。**已确认或高度可疑的客户可见缺口见下表**，最终以 QA 逐页核对为准。

### 4.2 缺口清单（按优先级）

| ID | 缺口 / 证据 | 影响（规则/AT） | 责任 | 收口要求 | 门禁 |
|---|---|---|---|---|---|
| **P022-G1** | **Real 浏览器/真实 PG 回归未执行**：账户语言持久化、切换/刷新/重登、同企业多账户隔离、预览只读、购物车/订单草稿保留、日期/国家/校验；`9174d31` 新增的 `real-catalog`/`real-orders` 断言未跑。 | R09-S02；AT-I18N-01/02、AT-AUTH-01、AT08 | QA（主）、FO、BE-OPS | 在隔离 Real 栈实际运行并记录命令/SHA/环境/通过-失败-skip；截图/日志；失败修复后复跑；写入 TEST_REPORT 与矩阵 §3/§4 | — |
| **P022-G2** | **客户可见文案缺键/未包 `t()`**：`OrdersView.tsx` L689/L696 的 “My company orders”“All accounts of your company can see these orders.” 词典有键但未包 `t()`（四语言下恒英文）；L991/L1006 方案驳回/退回文案、L1426 `ADMIN_CANCELLED` 等缺键；`ProductGallery.tsx` L115 “No colour-specific image is available…” 与 L122 “PCS available”；`CartView.tsx` L87/L175/L189/L308 等回退文案；`RealAuthGate.tsx` L103 客户改密 “New passwords do not match.”。 | R09-S02；AT-I18N-01 | FO、UX、BE-OPS | 补齐客户可见键并包 `t()`；用户输入/自由文本/SKU/USD 保留；增加缺键/裸 key 守卫测试；逐页核对 | — |
| **P022-G3** | **客户订单历史显示原始事件码**：`OrdersView.tsx` L1418 客户分支直接输出 `event.eventType`（如 `SUBMITTED`/`LINES_MODIFIED`/`CANCELLED`/`ADMIN_CANCELLED`），而内部走本地化标签；`event.reason` 多为服务端英文自由文本，仅 `customerVisibleNote` 经 `customerSystemNote`（目前仅识别预占与取消 2 种模式）。 | R09-S02；AT-I18N-01、AT37 | FO、BE-OPS（事件/原因） | 客户历史事件类型本地化（含 ADMIN_CANCELLED 等）；已知原因扩展 `customerSystemNote` 或改为结构化事件；未知原因保留原文并英文回退；测试覆盖 | — |
| **P022-G4** | **服务端错误未按错误码映射**：`AuthApiError` 有 `code`，但 UI 主要用 `message` 并以 `t(error)` 精确匹配词典；200+ 服务端错误/校验文本未映射，未知错误原样英文；`ErrorBlock` 对客户仅 `customer.t(message)`。 | R09-S02；AT-I18N-01（所有新页面错误） | BE-OPS/各 BE、FO、UX、PM | 建立稳定错误码 + 受控参数 → 四语言消息表；未知错误安全英文回退；不展示内部细节；新 P09/P18/P24 等错误码同步登记；测试 | — |
| **P022-G5** | **业务资料多语言仅 `zh-CN`**：`customerContent(locale, english, chinese)` 仅 zh-CN 使用中文资料，es/fr 一律英文；产品名称/描述/颜色/品类/标签无 es/fr 资料。 | R09-S02；AT-I18N-01/03；R03-Q03（P03） | BC（P03 字段）、FO、UX | P03 支持已维护的目标语言业务资料（至少 en/zh-CN，并可扩展 es/fr）；缺失回退英文；不引入实时 AI 翻译；测试四语言回退 | — |
| **P022-G6** | **账户安全设置与 P09 交付不一致**：`AccountSettingsView` 静态提示 “At least 12 characters…”；无 2FA 开启/关闭、无会话信息、无“未启用 2FA 需 15 位”动态提示；客户改密错误走 `customer.t(error)` 原文回退。 | R08-Q02；R09-S02；AT41/42、AT-I18N-01 | FO、BE-OPS（P09） | P09 落地 2FA/12-15 位策略/会话/恢复；账户页按状态动态提示并四语言；错误码映射；测试 | — |
| **P022-G7** | **客户页面尚未建全**：通知、付款/退款记录、等级/进度、物流、售后公开、快速订货、2FA 等客户页面尚不存在（当前客户 tab 仅 catalog/cart/orders/account）。 | R09-S02；AT-I18N-01；P08/P13/P16/P23/P27/P28/P32/P09 | FO、FA、UX、各 BE | 新页面按 Backlog §13.4 i18n 合约交付；AT-I18N-01 在所有客户页面交付后才可关闭（P02.2 收口不等于 AT-I18N 全通过） | — |
| **P022-G8** | **管理员预览四语言未真实验证**：`CataloguePreviewView` 用 `PreviewLanguageProvider` 本地 state + `CustomerLanguageSelect`；预览内容复用客户视图（缺键同 G2）；预览 banner/loading 走内部语言；未见 Real 证据证明预览切换四语言、不写客户偏好/购物车、不退出管理员会话。 | R09-S02；AT-I18N-02、U08 | FO、QA、BE-OPS | Real 证据：预览四语言切换、不写偏好/购物车、刷新/重选企业；预览内容缺键修复；保留现有授权预览测试 | — |
| **P022-G9** | **P02.2b 控件与移动端未验收**：日期控件、国家本地名/英文/ISO 搜索、运输方式稳定标识、购物车校验错误、订单状态、密码提示与已知错误码已移植；补丁 ACCEPTANCE 清单未勾选；移动 Safari/Chrome、触屏、键盘、长文溢出、`prefers-reduced-motion` 未验。 | R09-S02；AT-I18N-03、AT08 | QA、UX、FO | 在 Chromium 桌面/移动模拟 + 真机（P39）验证；四语言长文不溢出；触屏/键盘/减动效；日期原值 YYYY-MM-DD、国家 ISO 搜索与显示分离；USD/SKU/订单号/时区不变 | Owner/Env（真机） |
| **P022-G10** | **i18n 自动守卫不足**：仅 `fe-tests/customerLanguage.test.ts` 6 个用例（locales/回退/数据/USD/日期/日历/国家/已知 note/CSRF 保存）；无“所有使用键存在”“无裸 key/undefined”“页面四语言渲染”“新页面模板”自动测试。 | R09-S02；AT-I18N-01/02/03 | QA、FO、UX | 增加词典完整性/使用键存在/回退/四语言页面/状态保留测试；接入 CI；新客户页面必须带测试；不得只靠人工逐页 | — |
| **P022-G11** | **邮件/正式单据语言规则待确认**：规范要求“邮件与 PI/CI/PL、报关正式单据的语言规则暂保持原规范，不把 UI locale 自动套用正式文件”；具体模板语言/收件人策略需 Owner 确认。 | R09-S02；AT-I18N-03；R09-Q13、R06-Q05/Q06 | PM → Owner；P26/P33 | Owner 确认邮件/单据语言与收件人规则；实现不自动套用 UI locale；正式单据按模板/原规范；测试不改变 | Owner |
| **P022-G12** | **P01/P02/P02.1 回归需与 P02.2 同批复跑**：P02.2 改动了登录、目录、图库、购物车、订单、账户、预览、工作台壳；旧 Real 记录在 `74ad58c`（P02.2 前）。 | AT08、AT-UX-01、AT-AUTH-01、AT49 | QA | 同一隔离 Real 栈复跑旧用例 + P02.2 新断言；旧测试不弱化；结果记录；失败修复 | — |

### 4.3 P02.2 收口定义（Exit Criteria）

1. **Real 证据**：在 QA 隔离 Real 栈实际运行 P02.2a/b 相关 E2E（账户语言持久化、四语言切换、刷新/重登、多账户隔离、预览只读、购物车/订单草稿保留、P02.2b 日期/国家/运输/校验）并记录命令/SHA/通过-失败-skip；失败修复复跑；写入 `TEST_REPORT` 与矩阵。
2. **文案与错误**：G2/G3/G4 关闭或逐项说明剩余项（已知自由文本/业务资料英文回退除外）；现有客户页面无裸 key/undefined；客户历史事件/已知原因本地化；错误码映射框架建立。
3. **业务资料**：G5 由 P03 承接（P02.2 收口前至少确认回退策略与字段契约，不编造翻译）。
4. **预览**：G8 真实证据；不写客户偏好/购物车；预览四语言内容同客户词典。
5. **移动/无障碍**：G9 至少在 Chromium 移动/桌面 + 触屏/键盘/长文溢出验证；真机在 P39 记录；P02.2b 补丁 ACCEPTANCE 清单逐项勾选或说明。
6. **回归**：G12 旧 P01/P02/P02.1 用例同批复跑通过。
7. **守卫**：G10 缺键/回退/四语言页面测试加入 CI；新页面 i18n 合约（Backlog §13.4）生效。
8. **状态**：P02.2 可从 `自动测试部分通过` 更新为 `自动测试通过（本机/隔离 Real；真机与 Owner UAT 另列）`；但 **AT-I18N-01 只有在全部客户页面（P08/P13/P16/P23/P27/P28/P32 等）交付并验证后才关闭**；AT-I18N-03 真机/正式单据部分在 P39/P26/P40 关闭。

---

## 5. 当前缺口、Owner/Environment 门禁与阶段出口

### 5.1 当前主要缺口（按领域；完整逐条见 §1–§4 与 [Backlog](PRODUCT_BACKLOG.md)）

| 领域 | 基线事实（HEAD `6ee3c81`） | 关键缺口 | 主要 P | 门禁 |
|---|---|---|---|---|
| 四语言/客户 UI | P02.2a/b 继承；188 单测/30 API 单测；Real 未跑；237 键/72 使用键未收录 | §4 G1–G12；新客户页未建 | P02.2、P08、P13、P16、P23、P27、P28、P32 | 真机 P39 |
| 权限/账户/安全 | 007 business_admin/买方授权/审批；2FA/step-up/财务/发货/独立价格权缺失；旧客户路由/`catalog.manage` 混合 | 权限拆分、默认矩阵、2FA/会话/恢复/step-up、客户申请审批、代操作、逻辑删除 | P06、P09、P10、P11 | 2FA 恢复责任人（Owner） |
| 产品/图片/导入 | 单图/主图/排序/软删除/手动发布（仅 ≥1 图）；无产品导入/批量匹配/包装报关/历史 | 发布条件升级、多语言业务资料、批量图片、Excel 差异导入、字段/图片历史 | P03、P04、P05、P06 | 真实模板/资料（Owner，P26） |
| 库存 | on_hand/unsellable/reserved、调整/导入/仓库；DB check 不允许 on_hand<reserved | 盘亏差异/冻结/解冻；独立权限；与预留/出库联动 | P07、P29 | — |
| 商业定价 | 4B-05 计划/价格指纹/审批/接受；无等级/促销/底价/例外/统一引擎 | 引擎、底价/例外、等级、促销、退款/采购口径 | P12–P15、P22 | 3C LEGACY + 真实价格 |
| 财务 | 无实收/核销/退款/冲销/抽查/异常/台账 | 全部 4B-08A；超付/超期/退款/手续费策略 | P18–P23 | LEGACY 财务口径；真实银行 UAT |
| 履约/售后 | 仅预留/延期/释放；无分仓出库/装箱/单据/物流/签收/售后/更正 | 全部 4B-08B；013 原子函数/release 兼容 | P24–P29 | 真实模板/仓库 UAT |
| 经营/通知/运维 | 无真实经营指标/目标/跟进；仅 `order_notifications`；无 Webhook/WS/邮件；无小时级/异地备份/归档/维护模式；`VITE_REAL_AUTH=false` 默认 | 全部 4B-09；生产 Real-only/CI/压测 | P16、P30–P38 | WeCom/SMTP/备份/服务器/容量/设备（Owner/Env） |
| 验收/交付 | P03–P40 未实施；RC/UAT Test Kit v2/PR 未开始 | 全量 AT、真机、UAT 包、历史 3C、Draft PR | P39、P40 | 全部 Owner/Env |

### 5.2 Owner / Environment 门禁清单

| Gate | 需要 Owner/Environment 提供或批准 | 影响规则 / AT | 当前状态 | 未满足时的保守处理 | 需求时点 / 责任 |
|---|---|---|---|---|---|
| **GATE-01** | `AKD-BD-3C-001 v1.0` 45+4 原文，或 Owner 对未决项的明确修订/确认（折扣上限 50%、叠加后可否 >50%、默认不叠加、舍入、18/12 月无采购、手续费计入等级、运税/报价范围、跨单分配、超付前发货、>312h 恢复、审计五年保留、真实业务时区） | R04-Q07/Q08/Q09/Q10、R09-Q04/Q05/Q12、R08-Q07、R07…；AT11/12/14/20/22/34/47 | 未提供（`LEGACY.md` 记录原文缺失） | 可配置保守默认；受影响策略/真实交易/生产启用阻断；不编造批准；不阻塞无关功能 | P12–P15/P22/P30 生产启用前；P39 收口；PM/LEAD → Owner |
| **GATE-02** | 真实 PI/CI/PL 模板、公司/银行/受益人/出口/报关资料、单据语言/份数、运输方式必需单据、HS/申报核实人员 | R06-Q03–Q06/Q11、R03-Q03；AT28/29、AT-I18N-03 | 未提供 | 用明确标注的合成测试模板；不冒充正式文件；正式单据/生产禁用 | P25/P26 联调前；P39 前；BO/FO → Owner |
| **GATE-03** | 企业微信租户/智能机器人/群/UserID 映射/@ 字段能力、WebSocket 租户/SDK 能力、管理员接收者；批准测试群 | R08-Q11/S01、R09-S01；AT39/40 | 未提供 | 安全禁用真实发送；测试桩明确标注；站内正常；管理告警；不向真实群/客户发送 | P33/P34 真实验收前；P39 前；BI/SEC → Owner |
| **GATE-04** | SMTP 服务器/发件人/收件人策略/邮件模板、客户关键节点邮件语言规则 | R09-Q13、R09-S02；AT38、AT-I18N-03 | 未提供/规则待确认 | 邮件安全禁用/测试桩；站内正常；不自动套用 UI locale；不向真实客户发送 | P33/P39 前；BI/PM → Owner |
| **GATE-05** | 异地备份目标/凭据、加密密钥托管（独立）、恢复责任人、生产等价隔离环境、季度恢复演练批准 | R08-Q06/Q14；AT46/47/50 | 未提供 | 本地/合成恢复演练可用；生产恢复门禁挂起；不删卷/不覆盖真实数据 | P36 真实演练前；P39 前；OPS/SEC → Owner |
| **GATE-06** | 正式域名/DNS/合规、目标服务器（Ubuntu 24.04/2vCPU/4GB 起）、TLS 证书、SSH/网络、初始人员与授权名单、真实价格/底价/等级/库存、业务默认资料、容量/数据规模 | R08-Q09/Q10/Q12、R04/R06 真实数据；AT45/48/50 | 未提供 | 生产部署/真实数据/容量结论门禁挂起；用合成数据开发与隔离验证 | P37/P38/P39 前；LEAD/OPS → Owner |
| **GATE-07** | 真实设备 Safari/Chrome（桌面+移动）、真实样本与内部验收参与人 | AT49、AT-I18N-03、AT50 | 未提供 | 以 Chromium/模拟 + 现有记录为限；不宣称真机通过；挂 `Owner/Environment gate pending` | P39；QA/UX → Owner |
| **GATE-08** | 2FA 恢复责任人、预配置受控服务器、身份核实流程（R09-Q14） | R09-Q14；AT41/42 | 未提供 | 本地用真实 TOTP 流程开发测试；受控恢复生产启用挂起；不留后门 | P09 生产启用/P39 前；BO/SEC → Owner |
| **GATE-09** | 少量真实客户试运行、生产部署/维护窗口、正式 tag `v1.0.0` 与发布批准、真实客户对账/隐私检查 | R08-Q12/Q09；AT50 | 未启动（禁止提前） | 不得自行试运行/部署/打正式 tag；保持 Draft PR/RC 候选；仅 Owner 书面批准后 | P40；LEAD/PM → Owner |
| **GATE-10** | 法务/隐私：关键证据范围、审计保留期限（含五年提及）、隐私删除流程、客户同意/隐私文本 | R08-Q07/Q13；AT33/47 | 未提供 | 保留证据、不销毁；365 天归档不等于删除；隐私删除独立受控；保守不删业务证据 | P35/P36/P39 前；PM/SEC → Owner |
| **GATE-11** | 真实业务时区与经营指标口径确认（订单号时区、确认/收退款/业绩/售后/周转/复购定义） | R07、主规范 §8；AT36 | 未确认（`ORDER_NUMBER_TIME_ZONE=UTC` 仅默认） | 保留配置、不推定用户本机时区；口径文档化并标注待确认；不伪造同比/成本 | P30/P31 生产启用前；PM/BI → Owner |
| **GATE-12** | 业务口径确认：R06-Q08 确认收货账户范围（采购确认授权账户 or 本企业任一有效客户账户）；客户可见备注/售后公开范围；管理员代操作通知/审批范围 | R06-Q08、R07-Q12、R06-Q12、R02-Q08；AT30/37/38 | 未确认 | 本企业有效客户账户 + 记录 actor；内部/客户可见严格分离；可配置收紧；不阻塞实现 | P27/P28/P31/P11 验收前；PM → Owner |
| **GATE-13** | 外部云监控账号/告警接收、服务器全宕机演练批准 | R08-Q11/S01；AT40 | 未提供 | 应用内告警/文档可用；外部探活真实验收挂起；不伪造宕机告警 | P34/P39 前；OPS/SEC → Owner |
| **GATE-14** | 真实数据规模/负载目标/压测环境（生产等价、非生产破坏性） | R08-Q10；AT48 | 未提供 | 用合成规模数据在隔离环境做基线；不声称目标并发；容量结论标注待目标环境验证 | P38/P39 前；QA/OPS → Owner |
| **GATE-15** | 真实银行流水/退款凭证/线下采购凭证与审批政策（测试只用合成；生产由 Owner/财务执行） | R04-Q05、R05、R09-Q11/Q12；AT19/20/34/35 | 未提供（真实资金操作永不在测试执行） | 合成凭证/流程测试；真实资金/退款/线下采购仅生产 UAT 经批准 | P18–P22 生产 UAT；BO/FO → Owner |
| **GATE-16** | 真实 UAT Test Kit 数据/账户/图片/标签范围确认与迁移后测试包审批（不覆盖既有 009 安装清单/真实数据） | P39；AT50 | 未开始 | 在隔离环境按新迁移迭代；有交易数据时安全停用不物理删除；随机密码本地 0600 | P39；QA → Owner |

### 5.3 阶段出口规则（验收侧，与 Backlog §15.5 呼应）

| 阶段 | 必须通过的规则/AT（摘要） | 不得跨过的红线 | 外部门禁 |
|---|---|---|---|
| 4B-06 | R03-Q01–Q07、R02-Q03/Q04、R09-Q03/Q07/Q09、R09-S02 收口；AT06/07/08/09/10、AT-UX-01、AT-I18N 已有页面；P01/P02/P02.1 回归 | 无假核销/假发货；发布条件不得只验 ≥1 图；盘亏不得改 reserved；旧测试不弱化 | 真机/模板可延后，但须列明 |
| 4B-07 | R02、R04、R09-Q01/Q02/Q05/Q06/Q09、R08-Q01–Q05/Q11；AT01/02/03/04/05/11–16/37/38/43/44；AT-AUTH-01 | 2FA/step-up/RBAC 未就绪不得开放高风险接口；经理默认无核销；admin 不能代买方接受；旧 4B-05 不可退化 | 3C LEGACY、真实价格/人员 |
| 4B-08A | R05、R04-Q02/Q10、R07-Q01/02、R09-Q08/Q11/Q12、R06-Q10；AT18–AT25、AT27、AT34/35；AT43 | 未结清禁发；超付不冲减/无余额；实际退款才冲减；冲销追加不编辑；已出库不回滚实物；异常只冻结未发生出库 | 超付/超期/手续费/运税 LEGACY；真实银行 UAT |
| 4B-08B | R06、R09-Q10/Q15、R07-Q06/Q07、R06-S01；AT26–AT32、AT24/25 交叉；配套 R06-Q12 | 未结清/冻结/缺单据不出库；已出库事实保留；更正经理审批+独立库存执行+admin 通知；不自动补库存 | 真实模板/仓库 UAT |
| 4B-09 | R07、R08（除 Owner/Env 项）、R09-S01；AT33–AT48；AT38/39/40 的真实通道部分（获准后） | 指标可追溯、不伪造；真实告警/恢复/压测/生产门禁未过不得宣称上线；密钥/日志/审计安全 | WeCom/SMTP/备份/服务器/容量/真机 |
| RC | 全部 95 条规则 + AT01–AT50 + 5 专项；全部 P0/门禁 | 未跑/skip/外部未验不得写通过；未获 Owner 批准不试运行/不部署/不正式发布；PR 保持 Draft | 全部 Owner/Environment gate |

### 5.4 验收执行建议顺序（与 QA 协作）

1. **先收口 P02.2**（§4）并沉淀隔离 Real 环境/证据模板；随后每个 P 交付即补对应矩阵行与测试，不把验证堆到阶段末。
2. **安全/权限类先行**：P06/P09/P10/P11/P17 的负向/并发测试与 SEC 复核；AT02/43/44 早暴露问题。
3. **资金/库存原子性**：P15/P19/P21/P24/P29 的故障注入/并发串行/幂等测试；AT15/16/19/23/25/26 使用真实 PG。
4. **外部通道/环境类**：P33/P34/P36/P37/P38/P39 分“代码/桩验证”与“真实环境”两阶段记录；真实凭据/环境到位后只补真实验收，不等代码。
5. **RC 前**：全量 AT01–AT50 + 5 专项独立复跑；真机；UAT Test Kit v2；历史 3C 差异表；PR/CI/证据一致性审计。

---

## 6. 统计、完整性校验与维护

### 6.1 完整性校验

- **规则**：R02 10（8Q+2S）、R03 7、R04 10、R05 11、R06 13（12Q+1S）、R07 12、R08 15（14Q+1S）、R09 17（15Q+2S） = **95 条**（89 Q + 6 S）。§1 逐条列出，无遗漏、无合并。
- **AT**：AT01–AT50 = **50 条**（§2）；专项 AT-UX-01、AT-AUTH-01、AT-I18N-01、AT-I18N-02、AT-I18N-03 = **5 条**（§3）；不重编号。
- **规则→P→模块→测试层级→AT**：§1 每行齐备；无“无 P 任务”的孤立规则；过程/运维类规则映射 P35–P40 及 L6/L7。
- **P03–P40**：全部在 [Backlog](PRODUCT_BACKLOG.md) 有需求项、依赖、权限、数据/接口、验收、风险与外部依赖；P02.2 收口单列。
- **外部门禁**：§5.2 列出 16 项，覆盖 3C、模板、WeCom/WS、邮件、备份、服务器/域名/人员/数据、真机、2FA 恢复、试运行/发布、法务、业务时区、业务口径、外部监控、容量、真实资金、UAT 包。

### 6.2 当前状态统计（按本表状态列机器统计）

- **规则（95 条）**：`待实施` **67** · `待补验` **25** · `待回归` **2** · `自动测试部分通过` **1**（仅 R09-S02；本文件编写时点）。按族：R02 10、R03 7、R04 10、R05 11、R06 13、R07 12、R08 15、R09 17。
- **AT（50 条）**：`未执行` **41** · `部分通过`（历史自动回归，不构成组合验收）**9** · `进行中` **0**。`部分通过` 为 AT01、AT03、AT05、AT08、AT13、AT15、AT16、AT17、AT49。
- **专项（5 条）**：`部分通过` **2**（AT-UX-01、AT-AUTH-01）· `进行中` **3**（AT-I18N-01/02/03）。
- **门禁分布（按行计，含组合标签；同一行可同时有 LEGACY 与 Owner）**：规则行中 `—` **62**、`LEGACY` **13**、`Owner` **7**、`Owner/Env` **11**、`LEGACY+Owner` **2**；AT 行中 `—` **29**、`LEGACY` **7**、`Owner`/`Owner/Env` 及带括号标注 **13**、`LEGACY+Owner` **1**。**结论：95 条规则无一完成 Owner UAT/生产门禁；唯一“自动测试部分通过”的规则为 R09-S02，且其完整验收仍待 §4 收口。**
- **状态可推进性**：`待补验/待回归` 共 27 条（有部分实现/基础但未满足修订规则）；`待实施` 共 67 条（无真实实现）。P03–P40 尚无任何规则达到 `自动测试通过`。
- **P02.2 相关**：R09-S02 = `自动测试部分通过`；AT-I18N-01/02/03 = `进行中`；§4 列出 12 项缺口（G1–G12）。

> 统计说明：规则状态按 §1 “当前状态”首个状态词计；AT 按 §2/§3 “当前状态”首个状态词计；“部分通过”= 有历史自动回归但不构成组合/阶段验收通过；“进行中”= P02.2 相关；`待补验/待回归` 表示已有部分实现但未满足修订规则/未验证；`待实施` 表示无真实实现。统计会随任务推进变化，更新时须同步重算；不要手工调整数字而对不上表格。

### 6.3 状态更新规则（必须遵守）

1. **谁能改**：任务实现者/QA 提交更新建议与证据；PM 或 LEAD 审核后更新本表；SEC 对 AT43/44/45 与安全相关行独立复核；P02.2 由 QA 完成 Real 后更新 §4。
2. **何时可改为 `自动测试通过`**：适用测试实际运行且通过；记录命令、环境、Commit SHA、通过/失败/skip、日志/报告链接；Real 功能必须有 Real 栈证据（不能以 Mock/组件测试代替）；skip 必须写明理由。
3. **何时可改为 `Owner UAT 待验/生产门禁待验`**：自动测试通过后，仍需 Owner/环境验证的项；在 Owner 签字/真实环境证据前不得改 `完成`；本表不设无证据的“完成”状态。
4. **不得**：把未运行/仅类型检查/仅静态/Mock 写成通过；删除/弱化旧测试；把“代码合并”当“自动测试通过”；把“自动测试通过”当“上线就绪”；修改规则/AT 原文或降低验收标准以适配实现；跳过阻塞项直接宣布阶段出口。
5. **冲突**：规则/AT 标准与本表摘要冲突时以冻结原文为准；实现与规则冲突时以 [LEGACY](LEGACY.md) 保守处理并上报，不自行放宽。
6. **变更**：Owner 修订规则须更新 `01_Frozen_Business_Rules.md`、`RULE_TRACEABILITY.md`、本表、Backlog 与测试；新增验收项不重编号 AT01–AT50，作为专项/补充条目记录；本表版本与 HEAD 在顶部更新。
7. **与 `TEST_REPORT` 的关系**：本表是“映射与状态总览”；`TEST_REPORT` 是“实际执行记录”；任何状态变更须能指向 TEST_REPORT/CI/PR 中的证据；PR 正文按本表汇总“已实现/自动测试/Owner UAT/环境门禁”四类统计，不以 Commit 数替代。

### 6.4 本文件与 P02.2/后续任务的关系

- P02.2 收口只关闭 §4 与 AT-I18N 的“现有页面”部分；**新客户页面（P08/P13/P16/P23/P27/P28/P32）必须继承 §4/Backlog §13.4 合约**，否则 AT-I18N-01 不关闭。
- P03–P40 的验收以 [Backlog](PRODUCT_BACKLOG.md) 的需求项为单位、以本表规则/AT 为追溯；阶段出口 = 规则/AT 证据 + 旧测试回归 + 安全复核 + 外部门禁清单，不以单个 P 的 Commit 数为准。
- 本表与 Backlog 同步维护：任何 P 范围/优先级/接口/迁移/默认权限变化，同时更新两文件与 `DEVELOPMENT_STATUS`/`MIGRATIONS`/`ADR`。
- **文档编写时点声明**：本文件未执行任何新测试、未修改业务源码、未创建/修改 PR、未 commit/push；所引“通过”均为仓库已有记录（M00/74ad58c/`9174d31` 提交信息），不是本次复测结论。最新真实结果以 QA/SEC 的 TEST_REPORT 与 CI 为准。
