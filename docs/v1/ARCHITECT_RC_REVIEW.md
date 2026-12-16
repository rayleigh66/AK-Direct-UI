# AOKING Direct V1.0-RC1 · 架构师独立复核报告

更新：2026-12-16 · 复核人：Architect（独立于实现/QA） · 任务：task-35
复核基线：**最终候选 `bf53b7a`**（含 `c63dcc7` 全部 + F6 多仓分次出库 `all_done` 修复 + QA 浏览器 E2E/PM 验收矩阵/架构与 RC 文档同步）。`c63dcc7` 为 provision `GRANT UPDATE (id, name) ON roles` + G-24 payload/worker 修复；`bf53b7a` 为 F6 修复。初始复核于 `2dff901`/`be65b07` 与 `f7c8b5f` 进行，修复后在同一隔离环境重新验证（见 §2、§3）；F6 在 `bf53b7a` 上另行复验（§2.4）。
关联：[V1_ARCHITECTURE.md](V1_ARCHITECTURE.md)、[RC_DEPLOYMENT_GUIDE.md](RC_DEPLOYMENT_GUIDE.md)、[RC_BACKUP_ROLLBACK.md](RC_BACKUP_ROLLBACK.md)、[RC_RUNBOOK.md](RC_RUNBOOK.md)、[GO_NO_GO.md](GO_NO_GO.md)、[RC_TEST_REPORT.md](RC_TEST_REPORT.md)、[TEST_KIT_V2.md](TEST_KIT_V2.md)。

> **最终结论：Go（附残留/条件）——RC1 内部工程收尾可提交 Owner RC 验收。**
> 初版复核在 `be65b07` 发现真实 runtime 角色下 P24–P29 多条写链路失败（RC-01…RC-09）、P13 等级编辑 500、RBAC 角色权限 500、`release_note` 静默吞错等阻断；`f7c8b5f` 修复后再复核又发现 1 个新的 P1：**G-24 `PRICE_FLOOR_CHANGED` 因 payload 缺 `actorName` 被 worker 死信**（`f7c8b5f` 上实测 `dead_letter`/`config_error`，actual delivered=0）；`c63dcc7` 修复后已复验 **delivered + 站内通知 + delivery 均成功**，RBAC 角色权限 grant/revoke 在真实 provision 下 **200**。
> `bf53b7a` 另修复 TestKit 复测发现的 **F6**：多仓分次出库 `bool_and(effective >= qty)` 忽略 LEFT JOIN NULL，单仓出库即误判 `all_done` 提前 SHIPPED 致第二仓 409；修为 `COALESCE(effective,0) >= rl.quantity`，架构师以两仓预留订单在真实 runtime 复验通过（§2.4）。
> 当前已独立复验：授权扫描归零、103 条断言全过、P24–P29 最小闭环（含 F6 多仓分次出库）、tier PATCH、RBAC 角色权限、告警更新、F1/F2/G-24、迁移 001–016（fresh/repeat/006→016）、016 备份加密与隔离恢复（RTO 3.24s）、生产配置/镜像/TestKit 守卫。**残留均为 P2/P3 文档/治理/覆盖项 + Owner/QA 门禁**（§4）；生产部署、真实域名/TLS、真实通道、异地加密备份/PITR、Owner 真实客户试运行仍为 Owner 书面批准门禁，**不等于生产上线就绪**。

---

## 1. 复核范围、基线与独立方法

### 1.1 范围（对应 task-35）

1. P23 导出真实 runtime 角色（CSV/XLSX 创建/下载/过期/越权/幂等/参数不可改写/审计）。
2. 低权限角色路由可达性（无 `followups.write`/`notifications.read` 的 auditor/approver/finance/warehouse/ops-only/sales_low/customer）。
3. RC 部署配置收敛、迁移升级、备份/恢复/回滚、TestKit 生产禁用与镜像隔离。
4. 架构一致性/技术债：P15/P13/P11/P24–P29/P30–P35/P33–P34/路由顺序/app.ts/015+016/provision/TestKit/RC Docker。
5. 阻断项即时上报 Lead；本报告给出结论、通过/失败/未验证、严重级别、架构债、Go/No-Go。

### 1.2 独立方法（不引用他人结果）

- **隔离环境（自建；未触碰既有受保护栈）**：PG `postgres:16.4-alpine`（容器 `akdv1-arch-rc-pg`，tmpfs，`127.0.0.1:55499`，owner `arch_rc_owner`，DB `arch_rc`）；API：`npx tsx apps/api/src/index.ts`（`DATABASE_URL` 使用**真实 provision 的 runtime 角色** `arch_rc_runtime`，非 owner），`127.0.0.1:4099`；`npm run api:migrate`（**16 applied**）→ `api:provision:roles`；`/api/ready` 要求 `016_release_risk_guard.sql` 且 ready；`schema_version=v1.0`、146 表、016 两个触发器。
- **真实账户/凭据**：内部账户 9 个（admin、auditor、customer_approver、finance、finance_self、warehouse、ops-only、sales_low、sales1）真实 TOTP 注册/登录；客户 A/B 真实登录；高风险动作全部真实 `POST /api/auth/step-up`（密码+TOTP，严格递增 step 防重放）；无测试后门。
- **独立断言套件**：`/tmp/arch_rc_verify.mjs` → **103 条**（登录/MFA 10、低权限路由 42、P23 19、维护/step-up/015 17、P11 13）；在 `c63dcc7` 全新 DB 上重跑：**103/103 PASS**（`/tmp/arch_rc_verify_final2.log`、`/tmp/arch_rc_results.json`）。
- **真实 runtime 闭环探针**：`/tmp/arch_final_verify.mjs`（`/tmp/arch_final_results.json`）+ `/tmp/arch_final_followup.mjs` + `/tmp/arch_final_g24_roleperm.mjs`：P24 出库→P25 装箱→P26 单据→P27 物流/证据/签收→P28 售后→P29 更正/异常；tier PATCH；RBAC 角色权限；F1/F2；G-24；worker 投递（`/tmp/arch_worker_once.ts`，runtime 角色）。
- **授权自动扫描**：`/tmp/arch_grant_scan.py`、`/tmp/arch_grant_scan2.py`，将 `apps/api/src/**/*.ts` 的 UPDATE/INSERT/DELETE 与真实 runtime 的 `has_table_privilege`/`has_column_privilege` 全量比对（仅排除 owner 工具 `schema_migrations`/`seed-dev` 的 `system_metadata`）。
- **PG/API 日志**：`docker logs akdv1-arch-rc-pg`、`/tmp/arch-rc-api*.log` 捕获被 API 映射/吞掉的错误。
- **迁移**：`arch_rc` 全新 16 applied；repeat 0/16；`arch_upgrade16`（001–006 + 真实 SHA-256 `schema_migrations` 6 行）→ `api:migrate` = **10 applied / 6 skipped**（16 迁移、最新 016、2 触发器）；016 SQL 手工重放两次 exit 0。
- **备份/恢复**：对最终候选库自建 `pg_dump -Fc`+媒体 tar+SHA-256 清单 → `backup-encrypted.sh --verify` → `restore-drill.sh`（一次性 tmpfs 容器）。
- **既有套件复跑**（独立测试库）：owner 连接 `p24P29/p24P26/p28/p29/p30P35`（16 tests）+ `p15/p13/p10/p11AdminProxy/p11Orders/p23RuntimeExport/db`（29 tests）+ 既有 runtime 角色套件 `authRbac/cartOrders/catalogInventory/orderConfirmation`（96 tests）= **141 tests 全过**（在 `f7c8b5f` 上；`c63dcc7` 仅 2 处后端修复 + 测试/文档，Lead 已跑 pricingV1 3/3、notifications 13/13；本轮独立 worker/G-24 另行验证）。
- **RC 静态/实际**：preflight（示例 12 fail；强配置 env exit 0）、compose 生产 overlay 实际渲染、RC 镜像（web/api/migrate）文件系统与 bundle、TestKit CLI 守卫、运行中 RC 栈只读核对、RC 文档链接/端口/备份描述。
- **边界**：未修改业务源码/迁移/测试；未 commit/push；只改本报告 + 3 份 RC 文档（§6）；不执行生产部署/真实外发；未触碰 8087/8088/8089/18889/55489–55493/18090/18092 既有栈。

---

## 2. 阻断项发现、修复与复验（全部关闭）

### 2.1 初始发现（`be65b07`/`2dff901`）→ `f7c8b5f` 修复

| ID | 级别 | 发现 | 修复（`f7c8b5f`） | 复验结果（真实 runtime） |
|---|---|---|---|---|
| RC-01 | P0 | `v1_action_idempotency` 无 UPDATE：所有 `finishIdempotency` 流程（出库/单据/物流/签收/售后/更正/异常）失败 | provision 加 `UPDATE (resource_type, resource_id, result)` | **PASS**：出库/单据/物流/签收/售后/更正/异常全链通过（见 §3.2） |
| RC-02 | P0 | `inventory_correction_requests` 列级 INSERT 缺 `status`：更正/异常自动更正创建失败 | INSERT 列清单补 `status` | **PASS**：售后更正创建 201、loss 自动更正创建 201 |
| RC-03 | P1 | `packing_cartons` 无 DELETE：保存装箱失败（与 §5/§13 文档冲突） | 增加 `DELETE ON packing_cartons`（仅草稿可替换；PACKED 后 `packing_locked`）并同步注释/文档 | **PASS**：装箱 2 箱 200；已出库后再改 409 `packing_locked` |
| RC-04 | P1 | `document_required_rules`、`business_defaults` 无 DELETE：规则/默认资料保存失败 | 增加两表 DELETE（原子替换配置） | **PASS**：单据规则 PUT 200（15 行） |
| RC-05 | P1 | `sku_packaging_overrides` 无 DELETE：清空覆盖/导入删除失败 | 增加 DELETE（仅覆盖表，不触及默认） | **PASS**（授权扫描；导入/清空路径无权限错误） |
| RC-06 | P1 | `POST /api/admin/roles/:roleId/permissions` 500：`roles FOR UPDATE` + `role_permissions` 写无权限 | 先改 `FOR SHARE`；**复核发现 `FOR SHARE` 在 PG 仍需 roles UPDATE**；`c63dcc7` 最终补 `GRANT UPDATE (id, name) ON roles` + `role_permissions` INSERT/DELETE | **PASS（`c63dcc7`）**：grant → 200（`finance.read` 写入）、revoke → 200（恢复基线）；真实 provision、无临时授权 |
| RC-07 | P1 | `PATCH /api/admin/pricing/tiers/:id` 500：`customer_tiers` UPDATE 缺 `code` | UPDATE 列补 `code` | **PASS**：PATCH tier 200（名称/折扣更新） |
| RC-08 | P1 | `finance_anomalies.description`、`inventory_sku_freezes.reason`、`order_risk_freezes.reason`、`alert_incidents.summary/severity/details` 无 UPDATE | 补齐列级 UPDATE | **PASS**：loss 冻结/解冻/异常更新成功；worker `evaluateAlertProducers` 将既有 `ops:backup_age` 事件从 stale summary 更新为 `"Latest completed backup (daily_full) is 48.18 hour(s) old; threshold 26 hour(s)."`，无权限错误 |
| RC-09 | P1 | 代码缺陷：`inventory_sku_freezes.release_note`（实际列 `release_reason`）→ 更正执行后盘差关联冻结不释放且被吞错 | 改为 `release_reason`；`mapPgError` 对 `42501` 记日志并返回 500 | **PASS**：更正/异常执行后 anomaly RESOLVED、order/SKU freeze RELEASED；42501 不再伪装 409 |
| RC-10 | P2 | admin-only 集合缺 `orders.operate_on_behalf`、`fulfillment.template.manage`、`audit.export` | 补入 `ADMIN_ONLY_PERMISSIONS` | **PASS**（静态核对 3 项均已在集合；`p10Rbac` 仍通过） |
| RC-11 | P2 | `mapPgError` 把 PG 权限错误伪装为 409 业务错、无日志 | `42501` → 服务端日志 + 500；其余未知错误仍按旧映射（见 §4 残留 P3） | **PASS**（本次未再出现 409 伪权限错误） |
| RC-12 | P2 | P24–P29 无 runtime 角色自动化覆盖；RC_TEST_REPORT 浏览器全链 NOT_RUN | 本报告完成独立 runtime 闭环；QA 最终 SHA 浏览器复验待执行 | 部分关闭（见 §4） |
| RC-13/14/15 | P2/P3 | 文档/配置/架构契约漂移 | 3 份 RC 文档已修订；其余见 §4 | 部分关闭 |

### 2.2 `f7c8b5f` 复验中新发现并关闭的 P1：G-24 通知死信

- **现象（`f7c8b5f`，真实 runtime）**：admin 以 step-up 修改底价 → `PUT .../floor-price` 200，`domain_outbox` 正确入队 `PRICE_FLOOR_CHANGED`（mandatory=true, pending）；以运行时 `runNotificationWorkerOnce` 投递 → outbox **dead_letter**，`last_error_code=config_error`、`last_error_summary="Template data error for PRICE_FLOOR_CHANGED: Missing required field \"actorName\" for PRICE_FLOOR_CHANGED."`；`notifications`/`notification_deliveries` 均无该事件；worker 汇总 `delivered 19 / deadLettered 1`。既有 `pricingV1` 仅断言入队，未断言投递，故漏测。
- **根因**：`pricing/service.ts` payload 提供 `changedByLabel/oldFloorPriceCents/newFloorPriceCents`，模板 `notifications/messages.ts` 需要 `actorName/oldPriceUsd/newPriceUsd`（worker 不换算）。
- **修复（`c63dcc7`）**：payload 增 `actorName`、`oldPriceUsd`（null→`—`）、`newPriceUsd`（`formatUsdCents`）；`pricingV1` 增 worker 投递与通知断言。
- **独立复验（`c63dcc7`，真实 runtime）**：入队 → worker → 该行 `status=delivered, attempts=1, delivered_at` 写入；`notifications` 1 行（internal admin，`SKU floor price changed`）；`notification_deliveries` `delivered`；本轮 worker 汇总 **delivered 3 / deadLettered 0 / failed 0**。→ **PASS**。

### 2.3 F1 说明（冻结释放 409 / 解冻后释放）

- 冻结时：直接 `UPDATE order_reservations SET status='RELEASED'` → DB 016 触发器 **`order_risk_frozen`**；release 审批 → **409 `order_risk_frozen`**（API 预检，早于释放函数）。
- **无履约锁 fixture**（CONFIRMED/UNPAID、reservation ACTIVE、`fulfillment_locked_at IS NULL`、ACTIVE risk freeze）：冻结时 decision → **409 `order_risk_frozen`**；`POST /api/admin/finance/risk-freezes/:id/release` → 200（risk=NORMAL）；重试 decision → **200**；结果：`order_reservations=RELEASED`、`inventory_balances.reserved 10→0`、order `CANCELLED`。→ **PASS**。
- 原 `F1-RELEASE-AFTER-UNFREEZE` 失败（409 `reservation_release_conflict`）确认为 fixture 带履约锁（`fulfillment_locked_at`+settlement），被既有 `reservation_fulfillment_locked` 规则拒绝（PG 日志 `aoking_release_inventory` raise），**非 F1 风险冻结缺陷**；p29 loss 流程在更正执行后正确解冻并释放 anomaly/order/SKU freeze（见 §3.2）。
- F2：新 fixture 即时扫描 `scanned=1, expired=1, reminded=1, skipped=0`；`fulfillment_locked_at` 的过期预留保持 **ACTIVE**（无 `RESERVATION_EXPIRED` 事件），未锁定过期预留变 **EXPIRED**（事件 1）；后台 60s 定时扫描行为一致。→ **PASS**。

### 2.4 `bf53b7a` 修复并复验：F6 多仓分次出库 `all_done`

- **发现（TestKit 复测，`f7c8b5f`）**：多仓预留订单先出 A 仓时，`postDispatch` 的 `all_done` 为 `bool_and(effective >= rl.quantity)`；B 仓预留行因 LEFT JOIN 无出库流水得到 NULL，`bool_and` 忽略 NULL → 单仓出库被误判为全部完成 → 订单提前 `SHIPPED/EXHAUSTED`，第二仓出库 409 `order_not_dispatchable`。
- **修复（`bf53b7a`）**：`apps/api/src/fulfillment/service.ts` 改为 `bool_and(COALESCE(effective, 0) >= rl.quantity)`，每条预留行均参与比较；Lead/QA 报告 PG `p24P29/p24P26/p29` 6/6 通过。
- **架构师 runtime 复验（`bf53b7a`，真实 runtime 角色 + 全新 001–016 DB + 两仓 fixture）**：
  - 初始：订单 `CONFIRMED/FULFILLMENT_LOCKED/READY`，SKU 在 A/B 仓各 `on_hand=100, reserved=10`，预留 2 行各 10 件；
  - 先出 A 仓 10 件（`P24 dispatch`）→ **201**；订单仍 **`CONFIRMED`**、`inventory_state=PARTIALLY_DISPATCHED`、`fulfillment_state=PARTIALLY_DISPATCHED`、`shipped_at IS NULL`、ledger=1、dispatches=1；库存 A `90/0`、B `100/10`（未被误扣/误释放）；
  - 再出 B 仓 10 件 → **201**；订单 **`SHIPPED`**、`inventory_state=EXHAUSTED`、`fulfillment_state=DISPATCHED`、`shipped_at` 非空、ledger=2、dispatches=2；库存 A `90/0`、B `90/0`；
  - 结果：**F6 PASS**（`/tmp/arch_f6_results.json`、`/tmp/arch_f6_probe.mjs`）。
- **同类审计**：`apps/api/src` 中 `bool_and(` 仅此 1 处（已修）；未见其他同类 NULL 聚合误判点（静态核对）。

---

## 3. 最终复验结果（`bf53b7a` 为准；除 F6 为 `bf53b7a` 复验外，其余后端代码与 `c63dcc7` 相同）

### 3.1 授权扫描与 103 条独立断言 — **PASS**

- `arch_grant_scan.py`：UPDATE/INSERT/DELETE 与代码不匹配项 **0**；`scan2`：仅 `schema_migrations`/`seed-dev` 的 owner 工具（预期排除）→ **目标 0 达成**。
- 103 条断言（全新 DB 重播种后）：**103/103 PASS**（S0 2、登录 10、低权限路由 42、P23 19、维护/step-up/015 17、P11 13）。P23 尚未见回归：确定性文件名、`params` 不可 UPDATE、过期 410、越权/跨用户/范围 404、幂等冲突 409、审计完整。

### 3.2 P24–P29 真实 runtime 最小闭环 — **PASS**

（`f7c8b5f` 上执行，P24–P29 代码与 `c63dcc7` 相同；`c63dcc7` 仅改 provision roles 锁与定价通知 payload。）

| 链路 | 实测结果 |
|---|---|
| 单据规则/模板 | `PUT document-rules` 200（15 行）；模板 201、版本 201、发布 200 |
| P26 单据 | sales 生成 PI 201 → admin issue 200 → publish 200 → 下载 200（`application/pdf`、`%PDF-`）；客户下载 200；文档索引/队列/下载正常 |
| P25 装箱 | sales 保存 2 箱（FULL+TAIL、尺寸/毛净重/CBM）200；**出库后再改 409 `packing_locked`**（owner 套件断言；本轮 runtime 验证保存成功） |
| P24 出库 | admin POST 出库 201（POSTED、20 件）；同 key replay 201 同 dispatch；库存 `on_hand 100→80, reserved 20→0`（owner 套件另断言 ledger=1、order SHIPPED/EXHAUSTED/DISPATCHED） |
| **F6 多仓分次出库**（`bf53b7a`） | 两仓各 10 件：先出 A 仓 → 201，订单仍 `CONFIRMED`/`PARTIALLY_DISPATCHED`、未 shipped、ledger=1、A 90/0、B 100/10；再出 B 仓 → 201，订单 `SHIPPED`/`EXHAUSTED`/`DISPATCHED`、ledger=2、两仓 90/0（§2.4） |
| P27 物流/签收 | PATCH 物流 200（DHL/TRK/IN_TRANSIT/promised date）；证据上传 201；签收 201 + replay 201 同 confirmation；订单 `COMPLETED`、`fulfillment_state=COMPLETED`；客户 PDF 下载 200（客户时间线/物流由 owner 套件断言） |
| P28 售后 | 登记 201（case OPEN/lines）；admin 责任认定 200（LIABILITY_CONFIRMED）；更正执行后完成 200（`COMPLETED`/closedAt；`IN_PROGRESS` 过渡由 owner 套件断言） |
| P29 更正 | 创建 `AFTER_SALES_RETURN` 201；无 step-up 审批 403 `step_up_required`；审批 200；执行 200；库存 `80→82`（owner 套件另断言 ledger=1、case line `returned/completed=2`） |
| P29 异常/loss | loss 登记 201（自动 correction + anomaly + order/SKU freeze）；订单 `FROZEN`；DB 直接释放触发 `order_risk_frozen`；审批+执行 200；anomaly `RESOLVED`、order/SKU freeze `RELEASED`（库存 100→99 由 owner 套件断言） |

- 告警更新：worker `evaluateAlertProducers` 对既有 open `ops:backup_age` 事件成功更新 summary（`stale summary before producer update` → `Latest completed backup (daily_full) is 48.18 hour(s) old; threshold 26 hour(s).`），`errors=0`、无权限错误（RC-08 列授权生效；同语句写入 severity/details）。
- 角色权限编辑（`c63dcc7` 真实 provision、roles `UPDATE(id,name)` + `role_permissions` 写）：grant → **200**、revoke → **200**，DB 核对一致；审计/会话撤销未出现权限错误。
- `PATCH /api/admin/pricing/tiers/:id` → **200**（RC-07 关闭）。
- 说明：主脚本 42 项在 `f7c8b5f` 上为 39/42；3 个失败为：ROLEPERM×2（`c63dcc7` 已修复并复验 200）、F1 解冻后释放（fixture 履约锁，无锁 fixture 复验 200）。follow-up 7/7、`c63dcc7` ROLEPERM/G-24 5/5、worker 验证均通过。

### 3.3 迁移 001–016 — **PASS**

- 全新 `arch_rc`：`16 applied, 0 skipped`；146 表、2 个 016 触发器、`schema_version=v1.0`；`/api/ready` 要求 `016_release_risk_guard.sql` 且 ready。
- 重复执行：`0 applied, 16 skipped`；016 SQL 手工重放两次 exit 0。
- **006→016**（`arch_upgrade16`：001–006 + 真实 SHA-256 `schema_migrations` 6 行，再跑 `api:migrate`）：**10 applied, 6 skipped**；升级后 16 迁移、最新 016、2 触发器、`schema_version=v1.0`。
- 015/016 触发器已实测：015 绑定不可伪造/不可重置；016 冻结释放守卫（update + ledger 触发器、API 409）。001–009 的历史非幂等重放限制与 `MIGRATIONS.md` 一致。

### 3.4 备份、加密与隔离恢复（001–016） — **PASS（本地基线）**

- 对最终候选数据备份（`pg_dump -Fc` + 媒体 tar + SHA-256 清单）→ `backup-encrypted.sh --verify`：加密并解密回验通过、无密钥输出、`.enc` 0600、无异地（Owner gate）。
- `restore-drill.sh`（一次性 PG16.4/tmpfs，无卷）：PASSED；**16 迁移（最新 016）/ 146 表 / 11 订单 / 113 审计 / 媒体 5 文件校验通过 / RTO 3.24s**（空载基线；数据量略高于 P36 空库）；容器自动删除，未触碰既有栈/卷。
- 外部/异地 rclone/rsync、`BACKUP_ENCRYPTION_KEY_FILE` 托管、WAL/PITR、生产量级 RTO 仍为 Owner gate；Compose `backup` 默认本地明文循环（文档已如实修订，见 §5）。

### 3.5 RC 配置收敛、镜像与 TestKit（`f7c8b5f`/`c63dcc7` 未改相关文件） — **PASS（静态+实际镜像）**

- Preflight：`.env.production.example` 12 项 fail（占位符/弱 key/占位 digest）；合成强配置 env **exit 0**（仅 Owner gate warnings，未打印密钥）。
- 生产 overlay 实际渲染：仅 web `80/443`；db/api 无发布端口；`NODE_ENV=production`、`COOKIE_SECURE=true`、`TRUST_PROXY=1`、`VITE_REAL_AUTH=true`、`VITE_DEPLOYMENT_ENV=production`、会话 0.5h/12h；web 挂载 `deploy/Caddyfile.production`；镜像 digest-pinned；`migrate` 一次性。
- 镜像实际检查（RC 栈 `2dff901` 镜像；Dockerfile/.dockerignore 在 `f7c8b5f`/`c63dcc7` 未变）：web `/srv` 仅 index+assets（含 `real-auth` 标记，无 test-kit/tests/docs/scripts）；api `/app` 仅 `dist/migrations/media/node_modules`；migrate 同构；`c63dcc7` 重建后 migrations 预期为 001–016（`c63dcc7` 已纳入迁移目录）。
- TestKit v2 守卫（CLI 实测）：`NODE_ENV=production`、env 文件 production、`AOKING_TESTKIT_ALLOW_PRODUCTION`、prod-like 项目、受保护 `akdv1-p022-qa`（即使 `--allow-project`）→ **exit 3**；外部 `akdv1-v1-rc` 未显式 allow → exit 3；`--allow-project` 后仅连接失败、无写入/无密钥泄露；`test-kit/v2/.state` 已 gitignore（0600）；物理卸载白名单+交易依赖 `--retire`/`refused`、无 `DROP/TRUNCATE`（静态）。
- RC 文档：端口已统一 8090；备份机制/一次性命令/明文与加密关系已纠正；016/TestKit v2 状态已更新（见 §5、§6）。

### 3.6 失败/未验证

- **失败**：无（最终候选 `c63dcc7` 上无已知阻断；`f7c8b5f` 的 G-24 与 ROLEPERM 已关闭）。
- **未独立验证（不属本报告通过项）**：最终 SHA 的真实浏览器 P24–P29/P30–P35 全链 E2E（QA 范围；`RC_TEST_REPORT` 尚未更新到 `c63dcc7`）；`c63dcc7` 远端 CI；目标机容量/磁盘/IO；真实设备/外部通道（企微/SMTP/WS/告警）；真实域名/TLS/生产部署；异地加密备份/PITR 与生产恢复演练；Owner UAT/真实客户试运行；生产备份服务容器实跑。以上均列 Owner/QA/Environment gate。

---

## 4. 残留项（P2/P3）与架构债

| ID | 级别 | 残留 | 影响/建议 |
|---|---|---|---|
| R-01 | P2（治理） | `GO_NO_GO.md` 当前仍写 HEAD `c63dcc7`（`bf53b7a` 尚未同步）；`bf53b7a` 最终 CI 未绿；QA 浏览器 E2E（P30/P31/P32/P35、ops-finance）已在 `bf53b7a`/前序提交完成（commit 说明 3/3、6/6；`RC_TEST_REPORT`/`ACCEPTANCE_MATRIX` 由 QA/PM 持续更新） | Lead/QA 将 `GO_NO_GO`/`RC_TEST_REPORT`/PR 文档同步到 `bf53b7a`（含 F6 复验），最终 CI 以 PR checks 为准 |
| R-02 | 已关闭（`bf53b7a`） | `V1_ARCHITECTURE`/`ADR` RC1 addenda 已补齐 016、最终 runtime 授权/DELETE 例外、admin-only、F1/F2/G-24、路由（commit 说明；本次核对已纳入） | 后续变更继续同步；F6 建议同时补一条“多仓分次出库 all_done”不变量/测试说明（见 R-08） |
| R-03 | P2（测试覆盖） | P24–P29 真实 runtime 闭环由架构师 `/tmp` 脚本验证，仓库内尚未固化为 runtime 集成测试；`p24*/p28*/p29*/p10Rbac/p13TierLifecycle` 仍 owner 连接；QA 浏览器 E2E 已覆盖新页面/ops-finance，但 P24–P29 全链仍以 owner 集成 + 独立 runtime 探针为主 | 以 `p23RuntimeExport` 为模板补 P24–P29（含 F6 多仓分次出库）+ RBAC 角色权限 + tier PATCH + G-24 投递 + 016 守卫的 runtime 测试并纳入 CI |
| R-04 | P3（诊断） | `mapPgError` 仅对 `42501` 改为 500+日志；其他未知 PG 错误仍按消息首词映射为 409；app.ts 未捕获异常仅记录 `error.name` | 建议仅白名单已知 guard 码；未知错误 500 + 结构化日志（表/操作/请求 ID） |
| R-05 | P3（脚本/打包） | `bf53b7a` 已修 rc 脚本 8089 注释并 `.dockerignore` 排除 `test-kit/`；仍余：`release-manifest.mjs` 默认 version `0.0.0`（发布显式 `RELEASE_VERSION=1.0.0-rc.1`）、`TEST_KIT_V2.md` 基线说明（工作树更新中） | 发布流程显式记录版本/清单；TestKit 文档随最终提交收口 |
| R-06 | P2（运营/Owner） | Compose `backup` 为本地明文循环；加密副本/异地靠宿主人工/cron `backup-encrypted.sh`，不删明文源；无 WAL/PITR；`BACKUP_ENCRYPTION_KEY_FILE` 托管/调度/异地未验收 | Owner 明确“仅加密留存/明文清理”策略、密钥托管与调度；生产前完成异地/PITR 与恢复演练；文档已如实描述 |
| R-07 | P3（文档） | `RC_DEPLOYMENT_GUIDE §8` 压测为 `02d118a` 历史数据；`RC_BACKUP_ROLLBACK` P36 RTO 1.82s 为历史基线（已补最终 016 复验 3.24s） | 保留历史标注即可；目标机压测另列 Owner gate |
| R-08 | P2（测试覆盖/回归） | **F6 多仓分次出库**：`f7c8b5f` 的 `bool_and`+LEFT JOIN NULL 缺陷未被 owner 集成测试捕获，由 TestKit/架构师 runtime 发现；`bf53b7a` 已修并由架构师两仓 runtime 复验，但仓库内尚无“多仓分次出库 all_done”自动化用例（PG 套件本次 6/6 通过为单仓/相关场景） | 建议在 `p24P29Fulfillment`（或新 runtime 测试）增加：两仓预留 A→`CONFIRMED/PARTIALLY_DISPATCHED`（不得提前 SHIPPED/释放 B 仓）→B→`SHIPPED/EXHAUSTED`；并复核其他 `bool_and`/聚合 NULL 语义（当前仅此 1 处） |

---

## 5. Go / No-Go

- **最终判定：Go（附残留/条件）**——最终候选 **`bf53b7a`**：初版 P0/P1（runtime 授权/`release_note`/RBAC/016）、复验发现的 G-24、以及 TestKit 复测发现的 F6 多仓分次出库均已修复并经独立 runtime 复验；授权扫描归零、103 断言、P24–P29 最小闭环（含 F6）、F1/F2/G-24、迁移与恢复、配置/镜像/TestKit 均通过。
- **条件（由 Lead/QA/Owner 完成，不改变本报告对代码的 Go 判断）**：
  1. QA/PM 将 `RC_TEST_REPORT`/`ACCEPTANCE_MATRIX`/`GO_NO_GO.md` 同步到 `bf53b7a`（含 F6 复验与本报告最终结论）；`bf53b7a` CI 全绿；QA 浏览器 E2E 已覆盖新页面/ops-finance，P24–P29 全链若仍非浏览器覆盖需在报告如实标注。
  2. 处理/接受 R-03、R-08（补多仓分次出库/F6 自动化用例）与 R-05…R-07；`V1_ARCHITECTURE`/`ADR` addenda 已随 `bf53b7a` 补齐。
  3. 残留 P2/P3 由 Lead/Owner 记录接受；不将本报告误读为生产上线许可。
- **生产硬门禁（不变）**：生产部署、真实域名/DNS/TLS、真实企微/SMTP/WS/告警凭据与发送、异地加密备份/PITR、真实客户试运行、正式发布/tag/合并 main 均需 Owner 书面批准与验收。
- 若 `bf53b7a` 之后有代码/迁移/配置变更，需按变更范围重跑：授权扫描、受影响 runtime 闭环、迁移/恢复与 103 断言；F6 相关变更须复跑多仓分次出库验证。

---

## 6. 本次文档修订与交付

- 新增/更新本报告：`docs/v1/ARCHITECT_RC_REVIEW.md`（终版 `bf53b7a`：含 `c63dcc7` 复验、F6 修复/复验、R-08 与残留）；`V1_ARCHITECTURE`/`ADR`/`GO_NO_GO`/`RC_TEST_REPORT`/QA 矩阵由 Lead/QA/PM 在 `bf53b7a` 同步。
- 修订 RC 文档（均在本报告工作树，未改业务源码/迁移/测试；未 commit）：
  - `RC_DEPLOYMENT_GUIDE.md`：RC 端口 8089→8090 并标注 8089 被既有 UAT 占用；`backup` 实际机制（postgres 镜像+`backup-container.sh` 本地明文循环；加密/异地另跑 `backup-encrypted.sh`）；一次性备份命令；最新迁移/ready 更新为 **016**。
  - `RC_BACKUP_ROLLBACK.md`：备份对象/保留、RPO/RTO 表述、§2 一次性备份命令（`run --rm backup` 会进入常驻循环，改为 `run --rm --no-deps --entrypoint /bin/sh backup /scripts/backup-container.sh`）、明文源与加密副本关系；§3 补记最终 **001–016 独立恢复演练**（16 迁移/146 表/11 订单/113 审计/媒体 5/RTO 3.24s）。
  - `RC_RUNBOOK.md`：RC 端口/环境表/启动与验证统一 8090+`rc-stack.sh`/`rc-e2e.sh`；升级前备份说明；Test Kit v2 状态（已交付、仅非生产；旧 009 仅历史）；迁移 001–016。
- 未修改：业务源码、迁移、测试、`V1_ARCHITECTURE`、`GO_NO_GO`、`RC_TEST_REPORT`。
- 清理：自有 PG 容器（`akdv1-arch-rc-pg`）、4099 API 与测试库在收尾时停止/删除；`akdv1-v1-rc` 运行栈复核前后保持 healthy 未触碰；证据留存在 `/tmp`（§7）。

---

## 7. 证据索引（/tmp）

| 证据 | 路径/命令 |
|---|---|
| 103 条独立断言（c63dcc7） | `/tmp/arch_rc_verify_final2.log`、`/tmp/arch_rc_results.json`、`/tmp/arch_rc_verify.mjs` |
| 主 runtime 闭环（42 项） | `/tmp/arch_final_results.json`、`/tmp/arch_final_verify.mjs` |
| 补验（RBAC 诊断/F1 无锁/F2 新 fixture） | `/tmp/arch_final_followup_results.json`、`/tmp/arch_final_followup.mjs` |
| c63dcc7 ROLEPERM + G-24 入队 | `/tmp/arch_g24_rp_results.json`、`/tmp/arch_final_g24_roleperm.mjs` |
| G-24 worker 投递 / 告警更新 | `/tmp/arch_worker_final.log`、`/tmp/arch_worker_once.ts` |
| F6 多仓分次出库（bf53b7a） | `/tmp/arch_f6_results.json`、`/tmp/arch_f6_probe.mjs`、`/tmp/arch_f6_seed.sql` |
| 授权扫描 | `/tmp/arch_grant_scan.py`、`/tmp/arch_grant_scan2.py`、`/tmp/priv_all.txt`、`/tmp/grant_upd_cols.txt`、`/tmp/grant_ins_cols.txt` |
| PG/API 日志 | `docker logs akdv1-arch-rc-pg`（`order_risk_frozen`、`permission denied for table roles` 等历史证据）、`/tmp/arch-rc-api*.log` |
| 迁移 | `arch_rc`（16 applied；repeat 0/16）、`arch_upgrade16`（006→016：10 applied/6 skipped）、016 手工重放 ×2 |
| 备份/恢复 | `/tmp/arch_backup_review2/`、`scripts/v1/backup-encrypted.sh --verify`、`scripts/v1/restore-drill.sh` |
| 既有套件 | `/tmp/arch_it_tests.log`（16）、`/tmp/arch_it_tests2.log`（29）、`/tmp/arch_it_tests3.log`（96 runtime） |
| preflight/TestKit | `/tmp/arch_prod_test.env`（exit 0）、`.env.production.example`（12 fails）、`/tmp/arch_tk/env-*` CLI 守卫 |

**复核边界声明**：本次未对业务源码/迁移/测试做任何改动；未 commit/push；未执行生产部署或真实外发；未触碰既有受保护栈/卷；所有验证数据为合成夹具，自有临时环境已清理。
