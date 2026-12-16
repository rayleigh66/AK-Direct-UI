# AOKING Direct V1.0-RC1 · 架构师独立复核报告

更新：2026-12-16 · 复核人：Architect（独立于实现/QA） · 任务：task-35
复核基线：`feat/aoking-direct-v1-complete` @ `2dff901`（`be65b07` 之后的 P02.2 CI/客户目录/等级进度 UI 小提交；**API 源码、迁移、部署/备份脚本与 `be65b07` 相同**）。工作树中其他角色的未提交 WIP（`src/real/**`、`tests/**`、部分 docs/scripts）不作为本报告判定依据。
关联：[V1_ARCHITECTURE.md](V1_ARCHITECTURE.md)、[RC_DEPLOYMENT_GUIDE.md](RC_DEPLOYMENT_GUIDE.md)、[RC_BACKUP_ROLLBACK.md](RC_BACKUP_ROLLBACK.md)、[RC_RUNBOOK.md](RC_RUNBOOK.md)、[RC_TEST_REPORT.md](RC_TEST_REPORT.md)、[TEST_KIT_V2.md](TEST_KIT_V2.md)。

> **结论先行：当前 No-Go（阻断）。**
> 架构师以**真实 provision runtime 角色**（非 owner/迁移连接）独立实测发现：**P24–P29 履约/装箱/单据/物流/签收/售后/更正/异常的多条写链路在真实 runtime 角色下失败**，另有一个独立代码缺陷会让“更正执行后关联冻结不释放”被静默吞掉，以及 RBAC“角色权限编辑”接口在 runtime 下 500。它们不是 QA/集成测试已覆盖的路径——现有 PG 集成测试以 owner/测试角色运行，运行中的 RC 栈库中这些业务表为 0 行且同样缺权限；`RC_TEST_REPORT` 也将 P24–P29 完整浏览器链标为 NOT_RUN。
> **P23 导出修复本身经真实 runtime 角色验证有效、未发现新导出缺口**；低权限路由可达性、维护模式/step-up、015 绑定触发器、P11 代理边界、迁移、备份/加密/恢复、生产镜像不含 TestKit、preflight/compose 收敛均通过独立验证。详见 §3、§4。
> 修复 §2 的 P0/P1 并复验通过后，可转 **Conditional Go（仅 RC 内部验收/Owner UAT 准备）**；生产部署仍为 Owner gate。

---

## 1. 复核范围、基线与独立方法

### 1.1 范围（对应 task-35）

1. **P23 导出真实运行时角色**：真实 provision runtime 角色下 CSV/XLSX 创建、下载、过期、越权/跨用户/范围、幂等冲突、参数不可改写与审计；确认 fix 生效且无新缺口。
2. **低权限角色路由可达性**：无 `followups.write`/`notifications.read` 的账户（auditor、customer_approver、finance、warehouse、ops-only、sales_low）访问 `/api/admin/audit-logs`、`/api/admin/ops/maintenance-windows`、`/api/sales/**`、`/api/admin/finance/exports`、CRM/followups 等不再被无关守卫误 403/404。
3. **RC 部署/升级/备份/回滚/配置收敛/TestKit**：静态检查 + 实际命令/镜像检查（preflight、compose 渲染、镜像文件系统、TestKit CLI 生产守卫、迁移 fresh/repeat/006→015、备份加密与隔离恢复演练、RC 文档一致性）。
4. **架构一致性/技术债**：契约（架构/迁移/权限/授权）与实现、测试、文档之间的一致性清单。
5. P0/P1 立即上报 Lead；本报告给出通过/失败/未验证、阻断/严重级别、Go/No-Go。

### 1.2 独立方法（不引用他人结果）

- **隔离环境（架构师自建，未触碰 8087/8088/8089/18889/55489–55493/18090/18092 等既有栈）**：
  - PG：容器 `akdv1-arch-rc-pg`（`postgres:16.4-alpine`，tmpfs，`127.0.0.1:55499`，owner `arch_rc_owner`，DB `arch_rc`）；
  - API：`npx tsx apps/api/src/index.ts`（工作树实时构建）监听 `127.0.0.1:4099`，`DATABASE_URL` 使用**真实 provision 的 runtime 角色** `arch_rc_runtime`（非 owner），`MEDIA_ROOT=/tmp/arch-rc-media`；
  - 迁移：`npm run api:migrate`（15 applied）→ `npm run api:provision:roles`（真实最小权限角色）；`/api/ready` = ready（database/migrations ok）；`schema_version=v1.0`、最新 `015_security_hardening.sql`。
- **真实账户/凭据**：内部账户 9 个（admin、auditor、customer_approver、finance、finance_self、warehouse、ops-only、sales_low、sales1）全部真实 TOTP 绑定/登录；客户 2 家/2 账户；高风险动作全部真实 `POST /api/auth/step-up`（密码+TOTP，严格递增 step 防重放），未使用测试后门。
- **自定义独立验收脚本**：`/tmp/arch_rc_verify.mjs`（103 条断言：登录/MFA、42 条低权限路由矩阵、19 条 P23 导出、17 条维护模式+step-up+015 触发器、13 条 P11 代理/直接归档/绑定）；结果 `/tmp/arch_rc_results.json`（**103/103 通过**，本轮最终结果）。
- **追加运行时探针**（针对任务外但同属 runtime 权限面的 P12–P35 写链路）：pricing/tiers/promotions/analytics/audit export/CRM/ops 阈值/备份元数据/P11 proxy 正向；发现 §2 的运行时缺口。
- **运行时授权自动扫描**：`/tmp/arch_grant_scan.py`、`/tmp/arch_grant_scan2.py`，将 `apps/api/src/**/*.ts` 的 `UPDATE/INSERT/DELETE` 与真实 runtime 的 `has_table_privilege`/`has_column_privilege` 全量比对，避免只测“走过的路径”。
- **PG 日志**：`docker logs akdv1-arch-rc-pg` 直接捕获被 API 映射/吞掉的 `permission denied` 与列不存在错误；`/tmp/arch-rc-api.log`。
- **独立迁移**：另建 `arch_upgrade2`（先按 001–006 建立并写入真实 `schema_migrations` 校验和，再运行项目 `api:migrate` 走 006→015）；`arch_upgrade` 用于对照。
- **独立备份/恢复**：对 RC 等价库自建 `pg_dump -Fc` + 媒体 tar + SHA-256 清单 → `scripts/v1/backup-encrypted.sh --verify` → `scripts/v1/restore-drill.sh`（一次性 tmpfs 容器）。
- **独立套件复跑**：在隔离测试库 `aoking_direct_test`（`aoking_test` 用户，`NODE_ENV=test TEST_DATABASE_DESTRUCTIVE=yes`）运行既有 PG 集成套件（详见 §3.10），用于对照“owner 下通过 vs runtime 下失败”。
- **RC 静态/实际检查**：`prod-preflight.mjs`（模板与合成强配置 env 各一次）、`release-manifest.mjs`、`docker compose config`（生产 overlay）、RC 镜像（`akdv1-v1-rc-{api,web,migrate}:2dff901`）文件系统与 bundle、TestKit CLI 生产/归属守卫、运行中 RC 栈只读核对、RC 文档链接/端口/备份描述核对。
- **边界**：未修改业务源码、迁移、测试；未 commit/push；只改本报告 + 3 份 RC 文档（§9）；不执行生产部署、不发送真实通知、不触碰受保护栈/卷。

---

## 2. 阻断与重要发现（P0/P1）及技术债

> 严重级别：**P0** = RC 阻断（核心链路在真实运行环境不可用/数据正确性风险）；**P1** = RC 阻断或高概率生产缺陷（需修复/明确处置）；**P2** = 非阻断但应在 RC/上线前收敛或记录 Owner 接受；**P3** = 清理项。
> 当前所有 P0/P1 已通过 `send_message` 上报 Lead，并在 §6 给出复验门槛。

### 2.1 运行时授权与代码写入契约不一致（P0/P1 集群）

**根因**：`provision-runtime-role.ts` 的列级最小权限 + `V1_ARCHITECTURE §13` 的授权契约，与 be65b07 引入的 P24–P35 代码实际写入不完全一致；`fulfillment` 的 `mapPgError` 又把 PostgreSQL `42501` 等错误映射为 `409 {code:"permission", message:"...database guard"}`，使权限配置错误看起来像业务校验失败，QA/日志难以发现。现有 runtime 角色测试覆盖 P03–P08 关键写链路（`authRbac`/`cartOrders`/`catalogInventory`/`orderConfirmation`/`passwordConcurrency` 与 `runtimeGuard`/`runtimeLeastPrivilege`/`stepUpBinding`）以及 P18–P23（`p23RuntimeExport`）；但 **P24–P29、`p10Rbac` 的角色权限编辑、`p13TierLifecycle` 的等级编辑、告警 producer 更新均没有 runtime 角色测试**（`grep provisionRuntimeRole` 不包含 `p24*`/`p28*`/`p29*`/`p10Rbac`/`p13TierLifecycle`），所以既有自动化全绿并未暴露下列问题。

| ID | 级别 | 缺失项（真实 runtime 实测） | 触发代码 | 影响 |
|---|---|---|---|---|
| RC-01 | **P0** | `v1_action_idempotency` **UPDATE**（`resource_type, resource_id, result`） | `fulfillment/shared.ts:174 finishIdempotency`（由 `claimIdempotency` 先 INSERT 占位再 UPDATE 结果） | **所有**用 claim/finish 的履约写：出库 `fulfillment.dispatch`、单据 generate/issue/publish/supersede、物流更新、内部/客户签收确认、售后登记/责任/状态、更正 create/decision/execute、dispatch loss/anomaly；全部在事务末失败并回滚 |
| RC-02 | **P0** | `inventory_correction_requests` 列级 INSERT 缺 `status` 列 | `fulfillment/service.ts:4004`、`fulfillment/anomalies.ts:404` 显式插入 `status='PENDING'` | 所有更正申请（出库错发/盘差处理/售后退货补发/其他）与 dispatch loss/anomaly 自动更正创建失败（先于 RC-01 命中） |
| RC-03 | **P1** | `packing_cartons` **DELETE** | `fulfillment/service.ts:1014-1015` 删除 items + cartons 后重建 | 保存装箱（P25/AT28）失败；且与 `V1_ARCHITECTURE §13.3`“不授予 DELETE、用 CANCELLED”以及 §5“DRAFT 可删/已 PACKED 冻结”相互矛盾（见 §5） |
| RC-04 | **P1** | `document_required_rules`、`business_defaults` **DELETE** | `fulfillment/service.ts:1567`、`:1618` 全表 DELETE 后重建 | 必需单据规则（P26/AT29）、业务默认资料（R06-Q11）保存失败 |
| RC-05 | **P1** | `sku_packaging_overrides` **DELETE** | `catalog/packaging.ts:745`（清空覆盖）、`productImports/service.ts:2484`（导入 deleteRow） | 清空 SKU 包装覆盖 / 导入删除覆盖失败（P03/P05） |
| RC-06 | **P1** | `roles` 无 UPDATE（`SELECT ... FOR UPDATE` 需要）+ `role_permissions` 无 INSERT/DELETE | `admin/accessService.ts:864`、`:888`、`:893`；UI `TeamView` → `v1Ops.ts:178`；`p10Rbac.test.ts` 覆盖期望 | `POST /api/admin/roles/:roleId/permissions` 在 runtime 下 **实测 500**（先 `permission denied for table roles`，修后还会命中 `role_permissions` 写权限）；RBAC 页面“角色权限”编辑不可用 |
| RC-07 | **P1** | `customer_tiers` UPDATE 缺 `code` 列 | `pricing/service.ts:1260-1264 updateTier` 的 SET 含 `code = $2` | `PATCH /api/admin/pricing/tiers/:id` 在 runtime 下 **实测 500**（PG `permission denied for table customer_tiers`）；P13 等级编辑不可用 |
| RC-08 | **P1** | `finance_anomalies.description`、`inventory_sku_freezes.reason`、`order_risk_freezes.reason`、`alert_incidents.summary/severity/details` UPDATE 缺失 | `anomalies.ts:469/477/496/987`（对已有 anomaly/freeze 追加或剥离 marker）；`alertProducers.ts:112`（已有 open/ack 事件摘要/严重级变化时更新） | 已有异常/冻结再次命中时失败；告警事件摘要升级失败（P29/P33/P34） |
| RC-09 | **P1（独立代码缺陷，与授权无关）** | `inventory_sku_freezes` 列名写错：`release_note`（实际列 `release_reason`） | `fulfillment/service.ts:4298-4300`（`executeCorrection` 中“best-effort” `try/catch` 内） | 更正执行关联盘差时：`inventory_discrepancies` 被标 `RESOLVED`，但关联 `inventory_sku_freezes` **不释放**（仍 ACTIVE），错误被静默吞掉；`p29AnomaliesConcurrency` 只覆盖 anomaly marker 冻结（`discrepancy_id=null`），未覆盖该分支 |

**已实测证据（摘要）**：
- runtime 权限矩阵（`arch_rc`）：`v1_action_idempotency:update_any=false,col_result=false`；`inventory_correction_requests:insert_status=false,insert_any=false`；`packing_cartons:delete=false`；`document_required_rules:delete=false`；`business_defaults:delete=false`；`sku_packaging_overrides:delete=false`；`roles:update=false,role_permissions:insert=false,delete=false`。
- PG 日志：`ERROR: permission denied for table inventory_correction_requests`（POST 更正）、`v1_action_idempotency`（POST 售后/after-sales）、`packing_cartons`（PUT packing）、`roles`（role-permission）、`customer_tiers`（PATCH tier）。
- HTTP：`POST /api/admin/inventory/corrections` → `409 {"error":{"code":"permission","message":"The fulfilment/inventory operation was rejected by the database guard."}}`；`POST /api/admin/after-sales` → 同 409；`PUT /api/admin/fulfillment/orders/:id/packing` → 同 409；`POST /api/admin/roles/auditor/permissions` → `500 internal_error`；`PATCH /api/admin/pricing/tiers/:id` → `500 internal_error`。
- 运行中的 RC 栈（`akdv1-v1-rc`，镜像 `2dff901`，API `DATABASE_URL=akdv1_rc_runtime`）只读核对：同样 `v1_action_idempotency`/`packing_cartons`/`inventory_correction_requests`/`role_permissions`/`roles` 权限为 false；库中 `after_sales_cases=0`、`inventory_correction_requests=0`、`packing_cartons=0`、`order_documents=0`、`shipment_dispatches=0`，audit 无 DISPATCH/AFTER_SALES/CORRECTION/DOCUMENT/PACKING/LOGISTICS 动作。
- `inventory_sku_freezes` 列名错误 SQL 复现：`ERROR: column "release_note" does not exist`（owner 执行同样报错）。

**建议修复（需 Lead 裁决“改 provision+架构契约”还是“改代码”；建议最小风险路径如下）**：
```sql
-- 补授权 + 同步更新 V1_ARCHITECTURE §13.2/§13.3 与 §3.1
GRANT UPDATE (resource_type, resource_id, result) ON v1_action_idempotency TO ${role};
GRANT INSERT (id, request_type, order_id, company_id, discrepancy_id, after_sales_case_id, reason,
  evidence_storage_key, evidence_sha256, status, requested_by_user_id, requested_by_label,
  requested_at, created_at, updated_at) ON inventory_correction_requests TO ${role};
GRANT DELETE ON packing_cartons, document_required_rules, business_defaults, sku_packaging_overrides TO ${role};
GRANT INSERT, DELETE ON role_permissions TO ${role};
GRANT UPDATE (code) ON customer_tiers TO ${role};
GRANT UPDATE (description) ON finance_anomalies TO ${role};
GRANT UPDATE (reason) ON inventory_sku_freezes, order_risk_freezes TO ${role};
GRANT UPDATE (summary, severity, details) ON alert_incidents TO ${role};
```
- RC-06 另一条路：若坚持 `V1_ARCHITECTURE §3.1`“角色基线仅迁移/Owner 变更”，则应移除/禁用 `/roles/:roleId/permissions` 路由、UI 调用与 `p10Rbac` 对应断言；但需同时处理“admin 角色不可变/step-up/审计/会话撤销”已实现的预期，RC1 窗口内建议补授权并改 `SELECT ... FROM roles ... FOR UPDATE` 为 `FOR SHARE`（或去掉锁；角色行静态，唯一约束保证并发正确），避免给 `roles` 宽泛 UPDATE。
- RC-03 若要保留架构“不删箱”：改 `savePacking` 为草稿 upsert/取消（PACKED 后禁止），而不是 blanket 删除；当前 code 实际是 delete+reinsert，且已有 `packing_locked` 检查，补 `DELETE` 更小改动，但必须同步 §13.3 与 §5 的表述。
- RC-09：把 `release_note` 改为 `release_reason = COALESCE(release_reason, $2)`；同时不要把 `42501`/未知 PG 错误吞进 best-effort（至少记录表名/操作并仅对明确幂等场景容错）。
- 修复后复跑：`/tmp/arch_grant_scan.py`、`/tmp/arch_grant_scan2.py` 应为 0（忽略 `schema_migrations`/`seed-dev` owner 工具）；并用真实 runtime 跑 P24–P29 最小闭环与 RBAC/tier/alert 用例（§6）。

### 2.2 其它 P1/P2 发现

| ID | 级别 | 发现 | 证据/影响 | 建议 |
|---|---|---|---|---|
| RC-10 | P2 | **admin-only 集合漂移**：`accessService.ADMIN_ONLY_PERMISSIONS` 缺少 `orders.operate_on_behalf`、`fulfillment.template.manage`、`audit.export`（`V1_ARCHITECTURE §3.1` 明确列为 admin-only、不可授予非 admin） | 静态核对；RBAC 授予 API 会把这三项授给非 admin（`p10Rbac` 未覆盖这三项） | 将三项补入 `ADMIN_ONLY_PERMISSIONS`，并加测试；或更新架构契约（不推荐，代操作/模板/审计导出应保持 admin-only） |
| RC-11 | P2 | **DB 权限错误被伪装为 409 业务/DB guard**：`fulfillment/service.ts:86 mapPgError`、`anomalies.ts:136` 把任何以 `[a-z]` 开头的 PG 消息（含 `permission denied`、`column ... does not exist`）映射为 `409` 且不写服务器日志 | 本次多个真实故障均表现为 `409 {"code":"permission"}`，PG 日志才有真相；也掩盖 RC-09（被 catch 吞） | 仅把已知 SECURITY DEFINER guard 错误码白名单映射为 409；`42501`/未知错误→500 + 结构化服务端日志（含表/操作，脱敏）；不要用 `message` 首词当错误码 |
| RC-12 | P2（证据/流程） | **P24–P29 runtime 角色覆盖缺口**：`RC_TEST_REPORT` 已标 P24–P29 完整浏览器链 NOT_RUN；现有 `p24P29/p24P26/p28/p29` 集成测试用 owner 连接；现有 runtime 测试只覆盖 P03–P08/authRBAC/P18–P23，不覆盖 P24–P29/RBAC 角色权限/等级编辑/告警 producer | 本次所有既有 P24–P30 集成测试（owner）通过（16 tests），但 runtime HTTP 实际失败；RC 栈库对应表 0 行 | ① 增加真实 runtime 角色的 P24–P29 最小闭环测试（出库→装箱→单据→物流→签收→售后→更正→异常；含 `release_note`/冻结释放/权限负向）；② 将 RBAC 角色权限、tier PATCH、alert producer 更新纳入 runtime smoke；③ 更新 `RC_TEST_REPORT` 状态与证据，不以 owner 测试替代 runtime 证据 |
| RC-13 | P2（文档/配置） | RC 文档与实际配置不一致（本次已修 3 份 RC 文档，见 §9）；仍待处理：`GO_NO_GO.md` 被 3 份 RC 文档引用但仓库不存在；`scripts/v1/rc-stack.sh`/`rc-e2e.sh`/`rc.compose.yml` 头部仍写 8089（实际 8090）；`release-manifest.mjs` 默认 version `0.0.0`（package.json），需 `RELEASE_VERSION` 或改 package；`.dockerignore` 未排除 `test-kit/`、`scripts/`（镜像实测**不含** test-kit/tests/docs/scripts，仅构建上下文更大）；`TEST_KIT_V2.md` 仍标基线 `02d118a`/14 迁移 | 静态/命令核对；镜像文件系统检查 | 生成/链接 `GO_NO_GO.md`；修 4 处 8089 注释；发布清单显式传 `RELEASE_VERSION=1.0.0-rc.1` 并写入发布流程；`.dockerignore` 增 `test-kit`/`scripts`（注意 `Dockerfile.web` COPY `deploy/Caddyfile`，`deploy/` 不可整体排除）；更新 TestKit 文档基线说明 |
| RC-14 | P2（架构契约） | **架构文档与实现漂移**：§3.1“`role_permissions` 仅迁移/Owner 变更、runtime 不授写” vs 路由/UI/p10Rbac 的角色权限编辑；§13.2 `v1_action_idempotency` 仅 SELECT/INSERT（称 append-only）vs `finishIdempotency` UPDATE result；§13.2/13.3 “DELETE 仅 9 表、packing_cartons 用 CANCELLED” vs §5“DRAFT 可删/已 PACKED 冻结”与代码 delete；§13.2 `customer_tiers`/`inventory_correction_requests` 列清单与代码写入不一致 | 见 §2.1 各项；架构 §7/§13 与代码 | 与实现修复同批更新 `V1_ARCHITECTURE §3.1/§7/§13/§14`，并补一份“runtime 授权变更记录”到 ADR；`V1_ARCHITECTURE` 不在本次改写范围内，请 Lead/Architect 后续处理 |
| RC-15 | P3 | 小项：RC_DEPLOYMENT_GUIDE §8 压测基线为 `02d118a`；`RC_BACKUP_ROLLBACK` P36 RTO 1.82s 为历史基线（我们的 015 复验 1.94s 已补记）；`TEST_KIT_V2` 仍写基线 02d118a/14 迁移；`p24P29` 测试中 pg 弃用告警（`client.query` 并发） | 日志/文档 | 例行清理，不阻断 |

---

## 3. 独立验证结果（逐项）

> 记号：**PASS** = 架构师独立执行并观察到通过；**FAIL** = 独立复现失败；**N/A** = 不适用；**UNVERIFIED** = 未独立执行或属 Owner/环境门禁。

### 3.1 P23 导出（真实 runtime 角色）— **PASS**

- 环境：runtime 角色 `arch_rc_runtime` 经 `/api/admin/finance/exports`（及 `/api/sales/finance/exports`）实际写 `report_exports` 与私有文件系统；owner 仅用于只读断言与制造过期时间。
- 结果（19 条断言，`E-1`–`E-19` 全过）：
  - CSV 创建 201 completed、`rowCount=6`（RECEIPT/FEE_APPROVAL/SETTLEMENT/REFUND_EXECUTION/REVERSAL/OFFLINE_PURCHASE 六类流水与夹具引用 `ARCH-REF-1001`/`ARCH-OFF-001` 均在文件中）；
  - **确定性文件名**：`finance-finance-detail-<id8>.csv` / `.xlsx`；DB `report_exports.params` **不含 `fileName`**，`params_digest` 与 `params.paramsDigest` 一致；存储键 `private/finance/exports/<uuid>.<ext>`；
  - 下载 200：`text/csv` 或 XLSX MIME、`Content-Disposition` 确定性文件名、`Cache-Control: no-store`、`X-Content-Type-Options: nosniff`；XLSX 以 `PK` 魔数开头（真实 ZIP/XLSX；`504b` 前缀）；
  - 幂等：同 key 同 payload → 200 `idempotentReplay=true` 同 id；同 key 不同 payload → 409 `idempotency_conflict`；
  - 权限/范围：auditor → 403 `finance.export`；SELF finance 读取/下载他人导出 → 404；SELF 显式过滤公司 A（无归属）→ 404；SELF 空过滤 → 201、scope=SELF、rowCount=0、下载仅表头；
  - 过期：owner 将 `expires_at` 置过去 → 下载 410 `export_expired`，DB `status=expired`（allowed 列 UPDATE），二次下载仍 410；
  - 审计：`FINANCE_EXPORT_CREATED/COMPLETED/DOWNLOADED` 均落库。
- 运行时权限核对：`report_exports` `params` UPDATE=false（owner 以 runtime 直连 `UPDATE ... params` 被拒）、`status/file_storage_key/file_mime_type/file_sha256/file_byte_size/row_count/expires_at/completed_at/error_code/updated_at` UPDATE=true、DELETE=false、INSERT=true；`inventory_balances.reserved`、`audit_logs`、`inventory_correction_requests.executed_at` 直写均被拒。
- 结论：**P23 修复有效，导出路径在真实 runtime 角色下无新缺口**。P23 相关 PG 日志无错误；`p23RuntimeExport.test.ts`（含 P18–P23 finance runtime 闭环）独立复跑 5/5 通过。

### 3.2 低权限角色路由可达性 — **PASS**

- 账户（全部真实 TOTP 登录）：auditor（仅 `audit.read`+`catalog.read`）、customer_approver（仅 `customers.approve`）、finance（`finance.export/read`+`orders.read_all`）、finance_self（仅 `finance.export`）、warehouse（`inventory.read/adjust`）、ops-only（仅 `ops.maintenance.manage`）、sales_low（`sales.write/read_assigned/orders.delete.request/customers.*`，无 `notifications.read`/`followups.write`）、customer_A。
- 关键结果（42 条 `R-*` 全过）：

| 访问者 | 路径 | 期望/实测 |
|---|---|---|
| auditor | `/api/admin/audit-logs`、`/api/admin/security/summary` | **200 / 200**（不被 workbench/CRM 守卫误伤） |
| auditor | `/api/admin/ops/maintenance-windows` | 403（`ops.maintenance.manage`，路由可达） |
| auditor | `/api/sales/todos`、`/api/admin/workbench` | 403（`notifications.read`，非 404） |
| auditor | `/api/sales/customers/:id/followups`、`/api/admin/customers/:id/followups` | 403（`followups.write`） |
| auditor | `/api/admin/finance/exports`、`/api/sales/finance/exports` | 403（`finance.export`，特定前缀先于通用路由） |
| ops-only（无 notifications/followups） | `/api/admin/ops/maintenance-windows` | **200**（证明不被 workbench/CRM 守卫拦截） |
| finance | `/api/admin/finance/receipts`、`/api/admin/finance/exports`、`/api/sales/finance/exports` | **200/200/200** |
| customer_approver | `/api/admin/account-requests` | **200**（含待审请求） |
| warehouse | `/api/sales/inventory`、`/api/sales/warehouses`、`PATCH /api/admin/inventory/:sku/:wh` | **200/200/200**（`inventory.adjust` 写路径通过） |
| warehouse | `/api/admin/inventory` | 403（`inventory.manage`）；`POST /api/admin/inventory/register` 该权限可达（未注册重复场景 400/404，非 403） |
| sales_low（无 notifications.read） | `/api/sales/orders`、`/api/sales/orders/not-a-uuid` | **200** / **400**（未被 workbench 守卫 404/403 拦截）；`/api/sales/todos` 403、CRM followups 403 |
| customer | `/api/admin/audit-logs`、`/api/sales/todos`；`/api/cart`、`/api/orders`、`/api/customer/notifications` | 403/403；200/200/200 |

- 结论：此前“低权限角色被通用 `/api/admin`/`/api/sales` 的 `followups.write`/`notifications.read`/`workbench` 守卫误 403/404”的问题**已修复**；需要目标权限的路径按预期返回 403 或成功。
- `app.ts` 挂载/豁免/错误处理核对：具体前缀（finance/customer-request/fulfillment/analytics/ops/audit/CRM/followups）先于通用 `/api/admin`、`/api/sales`；`/api/ready` 在 `maintenanceGuard` 之前；维护豁免路径（`/api/auth`、`/api/health`、`/api/ready`、`/api/admin/ops`、`/api/admin/security` 等）与实测一致；未捕获异常返回 `{error:{code:'internal_error',message:'Unexpected server error.'}}`、不回显堆栈/DSN（安全）；但仅记录 `console.error('Unhandled API error:', error.name)`，缺少 op/请求/表等结构化上下文（见 RC-11 可观测性债）。

### 3.3 维护模式、step-up 与 015 绑定触发器 — **PASS**

- 维护窗口：REQUESTED(201) → 无 step-up approve 403 `step_up_required` → `MAINTENANCE_APPROVE`/`maintenance:<id>` step-up → APPROVED（challenge CONSUMED，purpose/consumed_action 正确）→ 复用已消费 token start 被拒（403）→ 新 step-up start → ACTIVE → 结束后 COMPLETED。
- ACTIVE 期间：inventory PATCH → 503 `maintenance_mode` + `Retry-After`；客户购物车 POST → 503；catalog 读 200、audit 读 200、ops 维护读 200；end 后写入恢复 200（onHand 55→60，version 2→3）。
- 015 trigger：`aoking_guard_step_up_binding`（3 个触发器）实际验证：
  - 已消费的 `MAINTENANCE_APPROVE` challenge 绑定到 `refund_requests` 批准 → 拒绝 `step_up_binding_invalid`；
  - 伪造/不存在 challenge 绑定 → 拒绝；
  - 已绑定归档请求重置 `step_up_challenge_id` → 拒绝 `step_up_binding_immutable`；
  - 正常 direct archive 绑定通过（§3.4）。
- 审计：维护请求/批准/开始/完成、step-up 失败等均落 `audit_logs`。

### 3.4 P11 代理、直接归档与边界 — **PASS（已测路径）**

- 负向：admin proxy `POST /api/admin/orders/:id/plan-decision` → 403 `customer_only_action`（订单状态不变，写 `PROXY_CUSTOMER_ACCEPTANCE_DENIED`）；proxy plan save 无 step-up → 403 `step_up_required` 且无 plan 写入；direct archive 无 step-up → 403 且订单未动。
- 正向：
  - direct archive（`ORDER_DELETE`/`order:<id>`/params `{kind:'ARCHIVE'}`/reason）：200；DB `orders.archived_at`/reason/by 写入、`soft_deleted_at=null`（逻辑删除，无物理删除）；`order_delete_requests` = EXECUTED + `privileged_direct=true` + `step_up_challenge_id` + decided/executed=admin；默认列表隐藏、`includeArchived=true` 可见；审计落库；
  - **true runtime 下的 admin proxy 正向**（新建 PENDING_CONFIRMATION 订单，admin `ORDER_OPERATE_ON_BEHALF`/`order:<id>`，params=请求体去 token）：`POST /api/admin/orders/:id/plans` → **200**；生成 plan v1（SUBMITTED、snapshot、below_floor=false）与 PENDING PRICE_CHANGE 审批；`audit_logs` `SAVE_ORDER_PLAN on_behalf_of_user_id=<sales1> privileged=true`，响应含 `on_behalf_of` 元数据；业务校验与销售路径一致（先命中 `product_unavailable` 后补发布/品牌授权才 200）。
- 未独立验证：proxy 确认/延期/释放的完整正向链（由现有 `p11AdminProxy` owner 测试覆盖，3/3 通过）；未发现 runtime 授权缺口（proxy 不写 `v1_action_idempotency`/`role_permissions` 等缺失项）。

### 3.5 P15 定价链与 P13 等级生命周期 — **PASS（逻辑/owner 套件）+ FAIL（runtime 写缺口见 §2.1）**

- 既有集成套件（独立复跑，owner 连接）：`p15PricingChain` 7/7、`p13TierLifecycle` 3/3 通过——覆盖 base_reference 兼容、自动促销低于底价回退、BELOW_FLOOR 审批循环（admin+step-up）、例外覆盖与到期/撤销、计划保存/接受/确认时的底价重验、抬升底价后全 SKU 覆盖要求、审批拒绝/取代/新价格状态重审、等级迁移与窗口规则。
- 真实 runtime 追加探针：
  - `PUT /api/admin/pricing/skus/:id/base-price` → 200（`sku_price_history` 落库）；
  - `PUT .../floor-price` 无 step-up → 403；`FLOOR_PRICE_CHANGE`/`sku:<id>`/`{floorPriceCents}` step-up → 200，落 `sku_floor_price_history` 并消费 challenge；
  - `POST /api/admin/pricing/tiers` → 201（2 个等级）；`POST /tiers/:id/deactivate`（指定替代）→ 200，等级停用+替代写入（迁移批次/历史按实现落库）；
  - **`PATCH /api/admin/pricing/tiers/:id` → 500**（RC-07；PG `permission denied for table customer_tiers`）；
  - `POST /api/admin/pricing/promotions` → 201、`PATCH` → 200、`POST /status ACTIVE` → 200；促销校验/策略版本/promotion_skus 写路径正常。
- 结论：P15/P13 业务逻辑与 owner 套件通过；runtime 下 P13 **等级编辑**需修 RC-07；其余已测定价/促销/等级创建/停用正常。

### 3.6 P24–P35 / P30–P35 运行时写链路 — **FAIL（§2.1）与 PASS（部分）**

- **FAIL**：P24 出库、P25 装箱、P26 单据/规则、P27 物流、签收、P28 售后、P29 更正/异常、P13 tier PATCH、P10 role-permission、告警摘要更新（RC-01…RC-09；多数在真实 runtime 无法完成，或被静默吞错）。
- **PASS**（真实 runtime 探针）：
  - P30/P31：`POST /api/admin/analytics/exports`（`ANALYTICS_ORDERS`/CSV）201，`GET /api/admin/exports/:id/download` 200；`PUT /api/admin/sales-targets` insert + upsert 200；CRM followup create/patch/complete 200；note create/patch/versions 200。
  - P35：`POST /api/admin/ops/audit-exports` 201 + 下载 200（22,414 bytes）；`POST /api/admin/ops/backups` 元数据 201；`PATCH /api/admin/ops/thresholds` 无 step-up 403、`SECURITY_POLICY_CHANGE`/`thresholds:policy`/`{updates}` step-up 后 200（challenge 消费、值更新）；`GET /api/admin/ops/thresholds|backups|security/summary`、`/api/admin/analytics/overview`、`/api/admin/notifications/channels` 均 200。
  - P15/P13/P14 见 §3.5；P11 见 §3.4。
- P33/P34：静态核对生产禁用：`notifications/adapters.ts` 生产返回 `disabled`（`owner_gate_pending`），`channelAdmin.ts` 生产禁止启用/测试外发，`externalWorker` 仅处理 stub；未向真实通道发送任何消息（也未配置真实凭据）。
- 未独立验证：P24–P29 全链 runtime 正向（待修复后按 §6 复验）；P33/P34 真实通道（Owner gate）；P26 PDF 在 runtime 下（owner 套件通过；生成需 `v1_action_idempotency` UPDATE，随 RC-01 修复后复验）。

### 3.7 迁移与升级 — **PASS**

- 全新库 `arch_rc`：`npm run api:migrate` → `Migrations complete: 15 applied, 0 skipped.`；`schema_version=v1.0`、15 行、146 张 `public` 表、3 个 015 触发器、5 个新订单维度列（`financial_state` 等）；`/api/ready` 要求 `015_security_hardening.sql` 且返回 ready。
- 重复执行：`arch_rc` 再跑 → `0 applied, 15 skipped`；`arch_upgrade2` 再跑 → 同样 `0/15`。
- **006→015 真实升级**（`arch_upgrade2`：先执行 001–006 并写入与迁移器一致的 SHA-256 `schema_migrations` 6 行，再跑项目 `api:migrate`）→ **9 applied, 6 skipped**；升级后 `schema_version=v1.0`、15 行、146 表、3 触发器、5 新列；再次运行 0 applied/15 skipped。
- 015 手工重复执行两次（psql `-1`）→ 均 exit 0（DDL/触发器/绑定回填幂等）；`arch_upgrade`（未写 `schema_migrations` 的 psql 直建库）跑迁移会按空历史重放全部 15 个迁移并成功（001–006 本身幂等；非真实 006→015 场景，仅作对照）。
- 说明：迁移 001–009 的历史非幂等重放限制仍存在（与 `MIGRATIONS.md` 一致）；升级必须使用 `schema_migrations` 记录，不手工删除迁移行。

### 3.8 RC 部署配置、预检、镜像与 TestKit — **PASS（配置/静态/实际镜像）+ 文档项见 §2.2**

- **Preflight**：
  - `.env.production.example` → exit 1，**12 项 fail**：占位域名/密码/URL 密码/弱 key/占位 digest（`API_IMAGE/WEB_IMAGE/MIGRATE_IMAGE/*_DIGEST`）等；证明占位符/弱配置被阻断。
  - 合成的强值 env（非占位域名、独立 24+ 字符 DB 密码、32B 高熵 key、digest-pinned 镜像、会话/代理/Real 构建参数）→ **exit 0**，仅 10 条 Owner gate warnings（缺少 `RELEASE_MANIFEST`、异地备份、备份密钥、WeCom/SMTP/告警/AUDIT_ARCHIVE_KEY）。未打印任何密钥。
- **Compose（生产 overlay 实际渲染）**：仅 `web` 发布 `80/443`；`db/api` 无发布端口；`NODE_ENV=production`、`COOKIE_SECURE=true`、`TRUST_PROXY=1`、`VITE_REAL_AUTH=true`、`VITE_DEPLOYMENT_ENV=production`、内网会话 0.5h/12h；`web` 挂载 `deploy/Caddyfile.production`；`migrate` 使用 digest-pinned 镜像；`backup` 服务为 `postgres:16.4-alpine` + `scripts/backup-container.sh`（本地循环，见 §3.9/§9）。
- **镜像实际检查**（RC 栈 `2dff901` 镜像，非仅 Dockerfile 静态）：
  - `akdv1-v1-rc-web`：`/srv` 仅 `index.html`+`assets`（含合成图/JS）；无 test-kit/tests/docs/scripts；bundle 中 `real-auth` 标记 5 处（Real 构建）。
  - `akdv1-v1-rc-api`：`/app` 仅 `apps/api/{dist,migrations}`、`media`、`node_modules`、`package*.json`；无源码/测试/test-kit/scripts/docs；migrations 含 015。
  - `akdv1-v1-rc-migrate`：同样仅构建产物+迁移+node_modules（用于 create-admin/migrate）；无 test-kit/tests/docs。
  - RC 栈 API 的 `DATABASE_URL` 为 `akdv1_rc_runtime`（非 owner）；migrate 使用 owner（符合设计）。
- **TestKit v2 生产/归属守卫（实际 CLI，`env -i`）**：
  - `NODE_ENV=production --install` → **exit 3**；env 文件 `NODE_ENV=production` → exit 3；`AOKING_TESTKIT_ALLOW_PRODUCTION=1` → exit 3（“production override is not supported”）；
  - env 文件项目 `akdv1-testkit-prod` → exit 3（prod-looking project）；`akdv1-p022-qa`（受保护）即使 `--allow-project` → exit 3；
  - env 文件项目 `akdv1-v1-rc` 未显式 allow → exit 3（要求 `--allow-project akdv1-v1-rc`）；显式 allow 后仅因目标 DB 未运行连接失败（exit 1），无写入/无密钥泄露；
  - 非自有项目需 `--allow-project`；全程输出不含密码/密钥；`--help`/`--preview` 正常；`test-kit/v2/.state` 由 `test-kit/v2/.gitignore` 忽略（`git check-ignore` 验证），0600 状态文件不泄露至镜像。
  - TestKit 实现中无 `TRUNCATE`/`DROP TABLE`/`DROP DATABASE`；物理卸载为显式白名单 + 交易依赖拒绝 + `TESTKIT_INSTANCE`/标签/归属保护，与文档一致（静态核对）：`lifecycle.mjs:806-823` 对 `associated_transactions` 返回 `refused` 并建议 `--retire`（不删任何行、保留交易/审计/表/卷）；无本地 state 但有标记时拒绝删除；已卸载重复执行幂等；`testkit.compose.yml` 为独立 project/端口/标签/卷，`backup` profile 禁用，不加载仓库 `.env`。`testkitGuards.test.ts` 为现有自动化守卫测试（本次未逐条重跑，CLI 行为已独立覆盖）。
- **RC 文档/端口/脚本**：RC 实际 8090（8089 被既有 UAT 占用）；3 份 RC 文档已按实际修正（§9）；`rc-stack.sh`/`rc-e2e.sh`/`rc.compose.yml` 头部仍残留 8089（RC-13，脚本不在本次改写范围）；`GO_NO_GO.md` 缺失（RC-13）。

### 3.9 备份、加密与隔离恢复演练 — **PASS（本地基线；异地/PITR 为 Owner gate）**

- 独立生成 RC 等价备份：`pg_dump -Fc`（3 订单、96 审计、15 迁移、146 表）+ 媒体 tar（6 文件，含私密导出文件）+ SHA-256 清单；`backup-encrypted.sh --verify` → 生成 2 个 `.enc` + manifest（`encrypted: ...`、`OFFSITE_BACKUP_TARGET not configured; encrypted local copies only`），解密回验通过、exit 0、无密钥输出；`*.enc` 权限 0600。
- `restore-drill.sh`（`CONFIRM_RESTORE_DRILL=yes`，一次性 PG16.4 容器，tmpfs，无卷）：PASSED；`schema migrations: 15 (latest 015_security_hardening.sql)`、`public tables: 146`、`orders: 3; audit_logs: 96`、`media: verified (6 files, sha256 manifest OK)`、**RTO 1.94s**（空载基线；P36 历史为 1.82s/14 迁移）；RPO 近似 9s（dump mtime 到演练开始）；演练容器已自动删除，未触碰任何既有栈/卷。
- 发现并已在文档修正：Compose `backup` 服务为 `postgres:16.4-alpine`+`backup-container.sh`，产物为**本地明文**且默认 `up` 即常驻循环；原文档“同 API 镜像/backup-encrypted.sh 调度”和“`run --rm backup` 一次性备份”不准确（后者会进入 while 循环不退出）；`backup-encrypted.sh` 只生成 `.enc` 副本、不删明文源文件。现已按实际修正 `RC_DEPLOYMENT_GUIDE`/`RC_BACKUP_ROLLBACK`/`RC_RUNBOOK`。
- 未验证/所有者门禁：真实异地目标（rclone/rsync `--apply`）、`BACKUP_ENCRYPTION_KEY_FILE` 托管与恢复、WAL/PITR 小时级恢复、生产数据量 RTO、生产恢复演练；`backup` 服务实际容器运行（本环境无生产 `.env`/宿主路径；仅脚本与一次性恢复验证）。

### 3.10 既有自动化套件独立复跑（owner 连接，用于对照）

- 批次 A（P24–P30）：`p24P29Fulfillment` 2、`p24P26DocumentsPdf` 2、`p28AfterSalesNotify` 2、`p29AnomaliesConcurrency` 2、`p30P35` 8 → **5 文件 / 16 tests 全部通过**。
- 批次 B（P10/P11/P13/P15/P23/db）：`p15PricingChain` 7、`p13TierLifecycle` 3、`p10Rbac` 3、`p11AdminProxy` 3、`p11Orders` 2、`p23RuntimeExport` 5、`db` 6 → **7 文件 / 29 tests 全部通过**。
- 批次 C（既有 runtime 角色套件）：`authRbac` 16、`cartOrders` 20、`catalogInventory` 28、`orderConfirmation` 32 → **4 文件 / 96 tests 全部通过**（覆盖 P03–P09 既有 runtime 写链路；证明 runtime 角色本身可正常完成被覆盖的写操作，缺口集中在未覆盖的 P24–P29/角色权限/等级编辑/告警更新路径）。
- 重要对照：批次 A/B 全绿并不能证明 runtime 可用——这些文件连接 owner/测试角色；同一代码在真实 runtime 角色下按 §2.1 失败（PG 日志已证实）。批次 C 的 96 条既有 runtime 套件通过，说明 runtime 角色对已覆盖路径工作正常；**不覆盖** P24–P29、`p10Rbac` 角色权限编辑、`p13TierLifecycle` 等级编辑、告警 producer 更新——这些正是本次发现缺口的路径。

---

## 4. 通过 / 失败 / 未验证汇总

| 任务项 | 结果 | 说明 |
|---|---|---|
| P23 导出 runtime（CSV/XLSX/过期/越权/幂等/审计/参数不可改写） | **PASS** | 19 条断言 + 运行时权限矩阵；修复有效，无新导出缺口 |
| 低权限路由可达性（audit-logs/ops-maintenance/sales/**/finance/CRM） | **PASS** | 42 条断言；auditor/approver/finance/warehouse/ops-only/sales_low/customer 全覆盖 |
| 维护模式 + step-up 重放 + 015 绑定触发器 | **PASS** | 17 条断言；ACTIVE 503/读豁免/结束恢复；3 类伪造绑定被拒 |
| P11 代理/归档（负向 + 正向 + 审计） | **PASS** | 13 条断言 + runtime 正向 proxy plan；未测 proxy confirm/extension 正向（owner 套件覆盖） |
| 迁移 fresh / repeat / 006→015 / 015 重放 | **PASS** | 15 applied；0/15；9 applied/6 skipped；015 手工两次 exit 0 |
| 生产配置收敛（preflight/compose/镜像/TestKit guard/文档） | **PASS（配置）** + P2 文档项 | example 12 fail；强配置 exit 0；仅 web 80/443；镜像无 TestKit；TestKit exit 3；RC 文档已修，残留 RC-13 |
| 备份加密 + 隔离恢复演练 | **PASS（本地基线）** | 15 迁移/146 表/3 订单/96 审计/6 媒体；RTO 1.94s；加密回验通过；异地/PITR 为 Owner gate |
| P15/P13 业务逻辑（owner 套件） | **PASS** | 7 + 3 tests；BELOW_FLOOR/例外/重验/等级迁移 |
| P10/P11/P23 既有套件（owner） | **PASS** | 3+3+2+5+6 tests 通过 |
| P24–P29 runtime 写链路 + P13 tier PATCH + P10 角色权限 + 告警更新 | **FAIL** | §2.1 RC-01…RC-09；当前 RC 阻断 |
| P24–P29 全链 runtime 正向（修复后复验） | **UNVERIFIED（待修复）** | §6 复验门槛 |
| 真实浏览器 RC E2E / 目标机容量 / 真实通道 / DNS/TLS / Owner UAT / 生产部署 | **UNVERIFIED（Owner/QA/环境 gate）** | 不属本次独立范围；`RC_TEST_REPORT` 已标 NOT_RUN/Owner gate |

---

## 5. 架构一致性、契约与其它技术债

1. **权限/授权契约（高优先，随 §2.1 修复同批更新）**：`V1_ARCHITECTURE §13.2/13.3` 的列级 UPDATE/INSERT/DELETE 清单与代码实际写入不一致（RC-01…RC-08）；§13.3 “DELETE 仅 9 表/packing_cartons 用 CANCELLED”与 §5/§13.2 及代码 DELETE 冲突；§3.1 “role_permissions 仅迁移/Owner”与已实现/已测试/UI 调用的角色权限编辑冲突；`finishIdempotency` 需要 `v1_action_idempotency` 结果 UPDATE，与“只追加”表述冲突。**建议**：补授权时逐项同步架构、ADR、provision、测试与 UI；`V1_ARCHITECTURE` 本次未改（不在 task-35 文档改写范围），请 Lead/Architect 后续更新。
2. **admin-only 集合**：`ADMIN_ONLY_PERMISSIONS` 与 §3.1 缺 3 项（RC-10）；建议补代码+测试，而非改契约。
3. **错误语义/可观测性**：`mapPgError`/`mapAnomalyPgError` 将 PG 文本首词当错误码并统一 409（RC-11）；`inventory_sku_freezes` 错误被 `try/catch` 静默（RC-09）。建议：仅已知 guard 错误白名单映射；DB 权限/缺列/未知错误 → 500 + 服务端日志；best-effort 仅对明确幂等/已释放场景容错，并记录告警。
4. **测试策略**：owner 连接的 PG 集成测试不能替代 runtime 角色测试（§3.10、RC-12）；建议把“runtime 授权扫描”与“runtime 最小闭环”纳入 CI/RC 门禁（以 `p23RuntimeExport` / `runtimeLeastPrivilege` 为模板扩展 P24–P29 + RBAC 角色权限 + P13 等级编辑 + 告警 producer）。当前 `p10Rbac` 对角色权限编辑的期望与架构冲突，需同步修正。
5. **备份运营**：Compose `backup` 仅本地明文、无加密/异地/生命周期删除策略；`backup-encrypted.sh` 需宿主人工/cron 且不删明文源；需 Owner 明确“仅加密留存/明文保留清理”策略与调度责任（RC-13/RPO-RTO）。文档已如实描述，但生产验收前应有 Owner 批准的调度与密钥托管。
6. **发布/文档治理**：`GO_NO_GO.md` 缺失；RC 脚本/注释 8089 残留；`release-manifest` 默认版本 0.0.0；`.dockerignore` 未排除 `test-kit`/`scripts`（镜像已验证无泄露，仅构建上下文/深度防御）；`TEST_KIT_V2.md` 基线/迁移数陈旧；`RC_DEPLOYMENT_GUIDE §8` 压测基线为 02d118a（历史数据，非 2dff901 RC 复测）；建议一并收口，避免 RC 文档与证据漂移。
7. **性能/容量**：RC 栈 2dff901 负载探针（QA 报告）为 loopback、非目标机；目标机容量/磁盘/IO 与内部 2FA 写路径未验收（Owner/Environment gate）；不在本次独立复核范围。
8. **P23 修复评价**：以确定性文件名 + 不 UPDATE `params` 解决 runtime 列权限问题，方向正确、无需放宽 `report_exports.params` 写权限；`finance/exports.ts` 保留 legacy `params.fileName` 兼容读取，未见回归；无需新增授权。

---

## 6. 修复与复验清单（关闭阻断的门槛）

**必须（P0/P1，关闭后 RC1 才可转 Conditional Go）**
1. Lead 裁决并修复 §2.1 的 RC-01…RC-09（或明确替代方案并同步架构/测试/文档）；`ADMIN_ONLY` 三项（RC-10）建议同批修。
2. RC-09：`release_note` → `release_reason`；补一条盘差关联更正执行后 `inventory_sku_freezes` 释放的测试（owner + runtime）；去掉静默吞错。
3. RC-06：确认角色权限编辑保留还是下线；保留则 `FOR SHARE`/去锁 + `role_permissions` 写授权 + `p10Rbac` 保持；下线则移除 route/UI/测试并更新架构。**不要只补一半**（仅 role_permissions 授权仍会因 `roles FOR UPDATE` 失败）。
4. 复跑自动扫描：`python3 /tmp/arch_grant_scan.py` 与 `/tmp/arch_grant_scan2.py` → 除 `schema_migrations`/`seed-dev` 外应为空。
5. 用真实 runtime 角色复验：
   - P24 出库 → P25 装箱 → P26 生成/签发/发布/下载单据 → P27 物流 → 签收 → P28 售后登记/责任/状态 → P29 更正审批/执行 → 异常/loss 与冻结释放（含盘差关联路径）；`PATCH tier`；`POST /roles/:id/permissions`；告警摘要更新（可 DB 造事件/阈值）；
   - 原有 103 条独立断言 + `p23RuntimeExport` 5 条保持全过；
   - `RC` 文档/`RC_TEST_REPORT` 更新为真实 runtime 证据；`GO_NO_GO.md` 给出结论。
6. 更新 `V1_ARCHITECTURE §3.1/§7/§13/§14` 与 ADR，记录实际 runtime 授权变更与理由（尤其 `v1_action_idempotency` UPDATE、DELETE 表、角色权限、`packing_cartons`、`customer_tiers.code`、异常/告警列）。

**建议（P2，可与 RC 复验并行/记录 Owner 接受）**
- RC-11 错误映射/日志；RC-12 runtime 测试入 CI；RC-13 文档/脚本/打包/清单小项；RC-15 清理项。

**本轮已完成的文档修订（供核对）**
- `docs/v1/RC_DEPLOYMENT_GUIDE.md`：RC 端口 8089→8090 并说明 8089 被既有 UAT 占用；`backup` 组件/前置条件/运维/排障改为实际机制（postgres 镜像+`backup-container.sh` 本地明文；加密/异地另跑 `backup-encrypted.sh`；一次性备份命令）。
- `docs/v1/RC_BACKUP_ROLLBACK.md`：备份对象/保留、RPO/RTO 表述、§2 一次性备份命令（避免 `run --rm backup` 常驻循环）、明文源备份与加密副本关系；§3 补记本次 015 独立恢复演练（15 迁移/146 表/媒体校验/RTO 1.94s）。
- `docs/v1/RC_RUNBOOK.md`：RC 端口/环境表/启动与验证改为 8090 + `rc-stack.sh`/`rc-e2e.sh`；升级前备份说明；§5 Test Kit v2 状态更新（v2 已交付，仅非生产；旧 009 仅历史）。
- 未修改：业务源码、迁移、测试、`V1_ARCHITECTURE`、`GO_NO_GO`、`RC_TEST_REPORT`（由 Lead/QA 维护）。

---

## 7. Go/No-Go

- **当前判定：No-Go（RC1 阻断）**。原因：真实 runtime 角色下 P24–P29 多条核心写入不可用（RC-01…RC-08）、更正执行存在静默数据不一致（RC-09）、RBAC 角色权限接口 500（RC-06）；运行中的 RC 栈同样受影响且无这些链路的真实数据/证据。不能据此宣称“P24–P35 后端完成”或将 RC1 交给 Owner 作为可验收候选。
- **转 Conditional Go（仅 RC 内部验收/Owner UAT 准备）的条件**：§6 必须项全部完成并经架构师/QA 以真实 runtime 角色复验；`p23RuntimeExport` 与 103 条独立断言保持通过；`RC_TEST_REPORT`/`GO_NO_GO.md`/`V1_ARCHITECTURE` 与实际情况一致；残留 P2 有明确 Owner/Lead 接受记录。即使转 Go，**生产部署、真实域名/TLS、真实通道、异地加密备份/PITR、真实客户试运行仍为 Owner 书面批准门禁**。
- **P23 专项**：无需阻断；修复已验证有效。
- 说明：本报告只反映架构师独立复核所及范围；未独立验证项（真实浏览器 E2E、目标机容量、真实设备/通道、Owner UAT、生产部署/恢复）不计为通过。

---

## 8. 复核证据索引（/tmp 与命令）

> `/tmp` 证据留存在本次会话宿主；仓库内不提交（除本报告与 RC 文档修订）。环境未触碰受保护栈；自有 `akdv1-arch-rc-pg` 容器与 4099 API 在复核结束后清理。

| 证据 | 路径/命令 |
|---|---|
| 103 条独立断言结果 | `/tmp/arch_rc_results.json`（103/103；`/tmp/arch_rc_verify.mjs`） |
| 运行时缺口探针 | `/tmp/arch_probe_writes.mjs`、`/tmp/arch_probe_pricing_intel.mjs`、`/tmp/arch_probe_round3.mjs`、`/tmp/arch_probe_roleperm.mjs`、`/tmp/arch_probe_proxy.mjs` |
| 授权自动扫描 | `/tmp/arch_grant_scan.py`、`/tmp/arch_grant_scan2.py`；输入 `/tmp/grant_upd_cols.txt`、`/tmp/grant_ins_cols.txt`、`/tmp/priv_all.txt` |
| PG 错误日志 | `docker logs akdv1-arch-rc-pg`（`permission denied for table ...`、`column "release_note" does not exist`） |
| API 日志 | `/tmp/arch-rc-api.log` |
| 迁移验证 | `arch_rc`（15 applied；repeat 0/15）、`arch_upgrade2`（006→015：9 applied/6 skipped）、`arch_upgrade`（对照） |
| 备份/加密/恢复 | `/tmp/arch_backup_review/`（dump、media tar、checksums、encrypted）、`/tmp/arch-rc-media`、`scripts/v1/backup-encrypted.sh --verify`、`scripts/v1/restore-drill.sh` |
| 集成套件日志 | `/tmp/arch_it_tests.log`（16 tests）、`/tmp/arch_it_tests2.log`（29 tests）、`/tmp/arch_it_tests3.log`（96 tests，runtime 角色套件） |
| preflight | `.env.production.example`（12 fails）；`/tmp/arch_prod_test.env`（强值合成 env，exit 0） |
| TestKit CLI 守卫 | `/tmp/arch_tk/env-*` + `node test-kit/v2/bin/testkit.mjs --env-file ... --install`（prod/protected/allow 各场景） |
| RC 镜像检查 | `docker run --rm --entrypoint sh akdv1-v1-rc-{web,api,migrate}:2dff901 -c '...'`；bundle `real-auth` 标记；migrations 含 015 |
| 运行中 RC 栈只读核对 | `docker exec akdv1-v1-rc-db-1 psql -U akdv1_rc_owner -d akdv1_v1_rc ...`（权限矩阵 false；业务表 0 行；audit 无相关动作） |
| 复跑命令（示例） | 见 §3.10；`NODE_ENV=test TEST_DATABASE_DESTRUCTIVE=yes TEST_DATABASE_URL='postgres://aoking_test:...@127.0.0.1:55499/aoking_direct_test' npx vitest run --config vitest.integration.config.ts <files>` |

**复核边界声明**：本次未对业务源码/迁移/测试做任何改动；未 commit/push；未执行生产部署或真实外发；未触碰 8087/8088/8089/18889/55489–55493/18090/18092 的容器、卷与数据；自有临时 PG 容器（`akdv1-arch-rc-pg`）与 4099 API 已停止/删除，测试库随容器清理；运行中的 RC 栈（`akdv1-v1-rc`，8090/55492）复核前后均保持 healthy 且未被改动。

---

## 9. 报告修订与后续

- 2026-12-16：初版（本文件）。记录 103 条独立断言、运行时缺口扫描/探针、迁移与备份/恢复、RC 配置/镜像/TestKit 检查，以及 3 份 RC 文档修订。
- 后续（修复复验后）：在本文件追加“复验记录”（commit/工作树 SHA、runtime 闭环结果、扫描结果、关闭项）并更新 §7 结论；若 Lead 决定将部分阻断项作为已知限制移交 Owner，必须在此处写明证据、影响与 Owner 接受记录，不得静默降级。
