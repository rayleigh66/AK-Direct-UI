# AOKING Direct V1.0 · RC 独立安全复核与负向验证（task-31 · RC 最终版）

> **任务**：task-31（安全残留修复 + 新功能独立复核 + RC 安全结论）· 审核人：`security`（固定安全审核工程师）
> **审核对象**：`feat/aoking-direct-v1-complete`。起点 HEAD `02d118a`；安全修复随 `3ec8c35` 提交（含 015、审计脱敏、CSRF/413、runtime guard、preflight/deploy 收敛、P15–P13 接线）；**工作树快照（2026-12-16 06:25 PT）= HEAD `3ec8c35` + 未提交 RC 集成 WIP**（P11 代操作、P24–P29、P30–P35、通知外部 worker、Test Kit v2 等，由 backend-core/backend-intel/QA 持续落盘，Lead 统一提交）。
> **方式**：只读静态审查 + 独立负向/集成测试（隔离测试库 `akdv1-devtest-db-test-1`@127.0.0.1:55433）+ runtime 角色直连 SQL 探针 + preflight/CLI 负向执行。**不修改业务实现；不 commit/push；未触碰 8087/8088/55489/55490/55491；未访问真实外部通道。** 本轮授权修改文件见 §7。
> **测试环境**：PostgreSQL 16.4，`aoking_test/aoking_direct_test`（55433）；`db.test`/集成测试按既有约定 DROP/CREATE schema。复核结束已重新 migrate（`0 applied, 15 skipped`；`schema_migrations=15`，最新 `015_security_hardening.sql`，`schema_version=v1.0`）。

---

## 0. RC 最终结论（安全侧 Go/No-Go 意见）

**安全判定：有条件通过（Conditional Go）；已验证范围内阻断 0、开放高危 0。**

- **本轮已关闭**：原 H-1（MFA 列级 UPDATE 过宽）与 H-2（P11 代操作缺口）、M-1（审计无集中脱敏）、M-2（preflight 校验不完整）、L-1（旧 `deploy/*.example` 并存）；**新发现并已闭环**：维护模式守卫未挂载（`maintenanceGuard` 已由 Lead 挂到 `apps/api/src/app.ts:118`，独立测试 4/4 通过）；**P11 代操作已落地**（独立负向 `p11ProxySecurity` 4/4 + owner 正向/边界 `p11AdminProxy` 3/3 + `p11Orders` 2/2，共 9 例通过）；**P15 定价链路、P24–P29、P30–P35、Test Kit v2 守卫均经独立复核**。
- **未发现新的安全阻断或开放高危**：P11 代操作无绕过金额/库存/状态/验收/租户、买方接受被显式禁止；BELOW_FLOOR 仅最高管理员 + step-up + 确认/验收复验；PDF/模板/导出/Webhook/Test Kit 的注入、公式注入、SSRF、生产禁用与凭据保护经负向测试通过；审计脱敏、绑定列触发器、CSRF 同源/签名、413、runtime 启动断言与最小权限经实测通过。
- **合并前条件（非安全阻断；需 Lead/QA 收口）**：
  1. **全量集成套件在收敛后的工作树全绿**（本轮安静复跑 15 文件 119/119；`p11AdminProxy` 3/3、`p29AnomaliesConcurrency` 2/2、`p30P35` 8/8、`p13TierLifecycle` 单独 3/3 复跑通过；最终 23 文件全量一次跑为 22/23、218/220，唯一失败 `p13TierLifecycle` 2 例在其单独复跑通过，判定为 WIP/共享库竞态，须由 Lead 在收敛后复跑全绿）；任何稳定失败须归零后再合并。
  2. **QA 真实浏览器 E2E / QA 栈回归**：CSRF 已改为服务端签名令牌 + Origin/Host + Sec-Fetch-Site（非生产保留 legacy 测试夹具）；`authRbac`/`notifications`/`pricingV1`/`catalogV1`/`orderConfirmation` 等 API 集成已通过，但**浏览器端与 QA 栈需在提交后复跑**；`015` 在 QA 栈上的自动应用需 QA 确认（55433 已应用并幂等；CI/Compose 由 `migrate` 动态应用）。
  3. **Test Kit v2**：守卫/生产禁用/凭据/破坏性操作保护已独立验证（6/6）；**完整 install → verify → uninstall/retire 的隔离栈演练与 `TEST_KIT_V2.md` 证据由 QA/Lead 提供**（本轮未运行会改动栈的 install/retire）。
  4. **生产 preflight**：正/负例 9/9 通过；CI 合成配置已更新（干净提交下生成 `RELEASE_MANIFEST`）；**真实 `.env.production` 与 GitHub Actions 实际执行需 Lead/Owner 确认**（本地脏树无法生成 `dirty=false` 的 manifest，已用真实生成器输出+模拟 clean 验证）。
  5. **Owner/环境门禁不变**：真实企业微信/SMTP/WS 外发（当前 stub/显式禁用，不发真实消息）、异地加密备份与恢复演练、真实域名/DNS/TLS、审计归档检索、真实客户试运行。
- **Go/No-Go 意见**：**安全侧 Go（附上述条件）**。若合并时 P11 代操作、P30–P35 或 Test Kit 的最终提交与本快照不一致、或全量/E2E 出现失败，则对应范围应降级为未验证并暂缓宣布完成；当前不存在需安全侧否决的未修复高危。

---

## 1. 本轮安全修复交付与验证（①–⑤，E/F/G）

| 项 | 内容 | 证据（文件:行） | 独立验证 |
|---|---|---|---|
| ① 审计集中脱敏（A/B） | `security/audit.ts` 新增键白名单/敏感键识别 + 值模式脱敏（password/TOTP/OTP/恢复码/token/CSRF/cookie/Authorization/API key/webhook key/私钥/银行账号/IBAN/bankReference/card/email；Bearer/JWT/otpauth/恢复码/IBAN/bank-ref/私钥/cookie 等值模式）；递归对象/数组（深度 8、节点 4000、数组 200、键 200、字符串 4000、循环 `[Circular]`）；`details`/`beforeData`/`afterData`/`reason` 全部经 `redactAuditRecord`；**按 Lead 裁决 A**：internal `actorLabel` 保留内部登录身份（staff email），非 internal 的 email 掩码；旧 `audit/audit.ts`、`orders/proxyAudit.ts` 均接同一 redactor；安全文本/通知日志复用 `redactSensitiveText`。 | `apps/api/src/security/audit.ts:135,174,269,290,343,383`；`apps/api/src/audit/audit.ts:4,31,35`；`apps/api/src/orders/proxyAudit.ts`（`redactAuditActorLabel/redactAuditRecord`） | `auditRedaction.test.ts` **7/7**：敏感键/嵌套/数组/循环/截断/自由文本（bank ref/email/JWT/otpauth/恢复码/IBAN/私钥）；DB 持久化扫描无明文；internal actorLabel 保留、外部 customer email 掩码、customer username 保留 |
| ② 绑定列最小权限（C/D） | 新增 `015_security_hardening.sql`：`aoking_guard_step_up_binding()`（`SECURITY DEFINER`、`search_path=pg_catalog,public`、`REVOKE ALL FROM PUBLIC`）+ refund/reversal/order_delete 三个 `BEFORE INSERT OR UPDATE` 触发器；校验 `status='CONSUMED'`、`consumed_at`、`purpose` 与 `consumed_action` 同时匹配真实消费动作（`REFUND_APPROVE`/`REVERSAL_APPROVE`/`ORDER_DELETE`）、`internal_user_id` 与审批人/直删执行人一致；仅允许 NULL→非 NULL；已绑定禁回写/换值/改审批人；`NEW IS NOT DISTINCT FROM OLD` 放行；执行/直删的合法列变化放行。同步 `readiness.ts:4`（015；schema 仍 v1.0）、`db.test.ts`（清单+rowCount 15）、`orderNumberCompatibility.test.ts`（006→015）、`MIGRATIONS.md`（015 行/校验和 `ded8696e…`/说明）、`RC_RUNBOOK.md`（001–015/015 已应用）；001–014 未改。 | `apps/api/migrations/015_security_hardening.sql:38-151`；`apps/api/src/db/readiness.ts:4`；`apps/api/tests/integration/db.test.ts`、`orderNumberCompatibility.test.ts`；`docs/v1/MIGRATIONS.md`、`RC_RUNBOOK.md` | `stepUpBinding.test.ts` **6/6**（runtime/owner 合法审批/执行；拒 NULL 回写、换值、改 actor、错 action/未消费/错 actor/伪造；退款/冲销/删除/直删 INSERT）；`db.test` 6/6、`orderNumberCompatibility` 3/3；55433 `1 applied→0 applied/15 skipped` 幂等。**残留**：runtime 仍保留绑定列 UPDATE（触发器为纵深防御；见 §3 R-3） |
| ③ preflight（G） | `prod-preflight.mjs` 增：`TRUST_PROXY`（env 非 1 拒；省略依赖 overlay pin 1）；`SECURITY_ENCRYPTION_KEY` 32B 解码 + ≥8 distinct bytes + 占位符拒；`RELEASE_MANIFEST` 校验（schema/40-hex head/`git.dirty=false`/realAuth/deploymentEnv/digests/`migrateImage@sha256`/迁移清单+逐文件 checksum+latest=015/与 env 镜像一致）或三镜像 `@sha256` 固定 + 占位 digest 拒；overlay pin `COOKIE_SECURE/0.5h/12h/TRUST_PROXY/密钥注入/Real`；保留外部/异地/备份密钥 warning。`.env.production.example` 增 manifest/digest 占位与说明；CI preflight 步骤生成合成 digest+manifest+`TRUST_PROXY=1`；旧 `deploy/*.example` 标记 DEPRECATED 并指向新文件（未删）。 | `scripts/v1/prod-preflight.mjs`；`.env.production.example`；`.github/workflows/ci.yml:106-162`；`deploy/Caddyfile.production.example`、`deploy/docker-compose.production.example.yml` | `prodPreflight.test.ts` **9/9**（digest 路径、manifest 路径、真实 `release-manifest.mjs` 输出形状、TRUST_PROXY、弱/占位密钥、占位 digest、manifest dirty/checksum/latest/realAuth、env 不一致、Owner warning、示例 env 拒绝、旧 example 标记）；`.env.production.example` → exit 1（占位符）；不打印密钥 |
| ④ 旧配置收敛 | 见 ③；`deploy/Caddyfile.production.example`、`deploy/docker-compose.production.example.yml` 顶部 DEPRECATED 指向 `deploy/Caddyfile.production` / `deploy/docker-compose.production.yml`。 | 同上 | `prodPreflight.test.ts` 断言标记与指向 |
| ⑤-E runtime DB 启动断言 | `db/runtime-role-guard.ts`：`isProductionRuntimeDbRole`/`assertProductionRuntimeDbRole`（current_user=session_user、非 superuser/createrole/createdb/bypassrls、非 DB owner、不拥有 public 关系/schema、无 public/database CREATE、audit 无 UPDATE/DELETE/TRUNCATE 且有 INSERT/SELECT、reserved 无列 UPDATE、mfa secret/key_version 无列 UPDATE、关键表存在）；`index.ts` 仅 `NODE_ENV==='production'` 在 listen 前断言，失败 `pool.end()` 后抛通用 `Runtime database role verification failed.`（无 DSN/SQL/角色信息）；test 环境不启用。 | `apps/api/src/db/runtime-role-guard.ts:29,78,150`；`apps/api/src/index.ts:6,16-22` | `runtimeGuard.test.ts` **3/3**（provisioned runtime 通过；owner/superuser 拒绝且通用错误不泄露；DB 异常 fail-closed）；`runtimeLeastPrivilege.test.ts` **6/6**（DDL/ALTER/DROP/SET ROLE 拒；audit UPDATE/DELETE/TRUNCATE 拒、INSERT 允许；reserved/MFA secret/financial/immutable 列拒；窄更新允许；DELETE 业务表拒；仅预期原子函数 EXECUTE，PUBLIC 已 REVOKE） |
| ⑤-F CSRF / 413 | `http/csrf.ts`：服务端签名双提交 `v1.<nonce43>.<hmac43>`（HMAC 由 `SECURITY_ENCRYPTION_KEY` 派生）；生产拒绝任何未签名/旧/异钥/畸形令牌，非生产保留 legacy 32–128 `[A-Za-z0-9_-]` 以兼容 `notifications.test.ts` 等夹具；Origin/Host 同源（默认/显式端口、IPv6、userinfo/path/query 拒绝；`X-Forwarded-Proto` 存在时校验协议）；`Sec-Fetch-Site` 仅 `same-origin`/`none`（缺省不误杀）；`ensureCsrfToken` 替换攻击者自选 cookie。`app.ts` 对 `entity.too.large`/413 返回通用 `payload_too_large`（不回显 body/parser 细节）。 | `apps/api/src/http/csrf.ts:30,61,75,110,159,172,217`；`apps/api/src/app.ts:186-199` | `httpHardening.test.ts` **7/7**；`authRbac` 16/16、`notifications` 13/13、`catalogV1` 5/5、`orderConfirmation` 32/32 等回归通过；E2E 均从 `/api/auth/csrf` 取真实令牌（非硬编码）。**残留**：session-bound 轮换按裁决延后（§3 R-4） |
| ⑥ 维护模式（新发现→闭环） | 复核发现 `ops/maintenance.ts:514` 的 `maintenanceGuard` 已实现但全仓无挂载（“维护模式写绕过”）。Lead 已挂到 `apps/api/src/app.ts:118`（`if (auth)` 开头、`/api/auth` 之前）；ACTIVE 时非豁免 unsafe 方法 → 503 `maintenance_mode`，GET/auth/ops/security 可用；END 后恢复；DB 异常 fail-open。 | `apps/api/src/ops/maintenance.ts:514-548`；`apps/api/src/app.ts:118` | `maintenanceGuard.test.ts` **4/4**（业务写 503 + `Retry-After`/`no-store`；GET/health/ready/auth login/ops 读与写可用；COMPLETED 后写恢复 401/非 503；探针 DB 异常 fail-open → 401 而非 503） |

---

## 2. 新功能独立复核矩阵（P11/P13/P15/P24–P29/P26/P30–P35/P33–P34/Test Kit v2）

| # | 复核项 | 结论 | 证据（静态 + 独立/实测） |
|---|---|---|---|
| 1 | **P11 管理员代操作**（R02-Q08） | **通过（独立复核 + 负向测试；无阻断）** | 静态：`orders/routes.ts:383-560` 代操作路由均 `requirePermission('orders.operate_on_behalf')`，位于 `createAdminOrderRouter`（`requireAuth`+`requireCsrfForUnsafeMethods`+read-all，`app.ts:126` 挂 `/api/admin/orders`）；`proxyService.ts`：强制 reason 1–500、step-up 绑定 `ORDER_OPERATE_ON_BEHALF` + `target=order:<id>` + **完整请求体（去 stepUpToken）**；`access.ts:258-382` 锁公司/订单并重读会话与权限，`onBehalfOf` 始终取公司当前归属业务员（不接受调用方伪造）；`planService.ts:335-400,776,844`、`confirmationService.ts:318-367,920,956`、`reservationService.ts:223-280,658-720,774` 复用同一业务校验与事务内审计（`proxyAudit.ts` 走集中脱敏）；买方接受/拒绝路由 `/plan-decision`、`/accept` **显式 403 `customer_only_action`** 并写 `PROXY_CUSTOMER_ACCEPTANCE_DENIED` 审计。实测：`p11ProxySecurity.test.ts` **4/4**（匿名 401、销售 403、admin 缺 CSRF 403、reason 缺失/空白/超长/非字符串 400、无/伪造 step-up → 403 且**无审计/无已消费挑战/订单不变**、买方接受两路由 403+审计、销售无法调买方端点）；owner 测试 `p11AdminProxy.test.ts` **3/3**（正向代保存/代确认 + privileged audit/on-behalf/无买方接受；代理无法绕过底价/BELOW_FLOOR/验收/库存/状态；转交后按当前归属代延长期/放行并审计）。`p11Orders` 2/2。**残留**：代操作正向 E2E 依赖 owner 测试（已通过）；若最终提交偏离快照需重跑（§3 R-10） |
| 2 | **P15/BELOW_FLOOR**（R09-Q05） | **通过（代码审查 + 独立测试通过）** | 静态：`orders/pricing.ts` 统一定价/底价/例外/促销/等级；`planService.ts:1201-1244`：BELOW_FLOOR 决策要求 `pricing.exception.approve`（仅 admin）**且** step-up `FLOOR_EXCEPTION_APPROVE` 绑定 `order:<id>` + 精确 params（approvalId/decision/note/expectedPlanVersion）；`approvalRoutes.ts:80-105` 路由放宽为 `orders.approve_price` 或 `pricing.exception.approve`，kind 在订单锁内判定，业务经理无法决定 BELOW_FLOOR；`confirmationService.ts:466-520,745-790` 在验收与确认再次按当前底价/例外/已批准 BELOW_FLOOR 复验；`orders/service.ts` 提交时固化参考价与定价快照；`cart/catalog` 使用统一引擎；`customerPricing` 客户可见字段不含内部底价/审批细节。实测：`p15PricingChain.test.ts` **6/6**（base 路径、等级+促销快照、手动改价审批、促销触底→BELOW_FLOOR 审批闭环（admin+step-up）、例外覆盖/验收/确认复验、底价上调后逐 SKU 复验）；`pricingV1.test.ts` **3/3**（P12/P14 底价/例外/引擎/step-up）；`orderConfirmation.test.ts` **32/32**；`catalogV1` 5/5。**残留**：本轮未新增独立 BELOW_FLOOR 端到端测试（采用 owner 测试 + 代码审查）；见 §3 R-11 |
| 3 | **P13 客户等级** | **通过** | `pricing/routes.ts:143-180` tier CRUD 需 `pricing.tier.manage`（admin + business_admin，符合 R04-Q01 业务经理自由管理）；`customerTierRoutes.ts` 仅 customer 会话且按自身 `auth.user.companyId` 返回进度（无跨公司参数）；`getCustomerTierProgress` 只读本企业；新测试 `p13TierLifecycle.test.ts` 纳入最终全量；`pricingV1` P14 覆盖等级/停用迁移。无新增发现 |
| 4 | **P24–P29 履约/售后/更正/异常** | **通过（测试通过；1 项设计观察）** | 实测：`p24P29Fulfillment.test.ts` **2/2**（文档/装箱/发运/物流/签收；售后/责任/更正 step-up/统计）、`p29AnomaliesConcurrency.test.ts` **2/2**（错发冲销、冻结链、并发串行化/保持冻结）、`p28AfterSalesNotify.test.ts` **2/2**、`p24P26DocumentsPdf.test.ts` **2/2**。静态：库存更正的批准/执行均消费独立 step-up（`INVENTORY_CORRECTION_APPROVE`/`EXECUTE`，`fulfillment/shared.ts:371-376`、`service.ts:4074-4190`）；非 admin 自批禁止（`service.ts:4123`），admin 自批标 `privileged` 并审计；执行经原子函数 `aoking_apply_inventory_correction`（PUBLIC 已 REVOKE，仅 runtime EXECUTE）；文档/附件/更正证据下载按订单范围/公司/发布状态校验（`service.ts:2296-2440,4320-4350`），草稿/未发布不可下载，响应 `attachment` + `nosniff`，内部路由带 `no-store`。**观察**：admin 同时持有 request/approve/execute 且可自批（非 admin 不可），可自请求→自批→自执行；因 step-up + privileged 审计 + R02 最高管理员全业务能力，记为需 Owner 确认的 SoD 观察（§3 R-2），非阻断 |
| 5 | **P26 PDF/模板/海关打印** | **通过** | 静态：`templateVars.ts` 仅声明式 `{{var}}`/`{{#lines}}`/`{{#cartons}}`，无表达式/属性/管道/嵌套/原始输出；未知变量、active content（script/iframe/svg/style/on*/javascript: 等）在创建与渲染双重拒绝；单遍转义，业务值不会二次解释；PDF 由受控文本渲染（`documentRender.ts`/`pdf.ts`）；模板/规则/默认值管理权限细分；客户下载校验 company + `published_to_customer` + ISSUED/SUPERSEDED，内部下载校验订单范围，草稿 409；`attachmentDisposition` 清洗文件名。实测：`templateRendering.test.ts` **5/5**（语法/active content 拒绝；`<script>`/`{{var}}` 注入值转义且不重解释；块作用域；PDF 文本不是 HTML）；`p24P26DocumentsPdf.test.ts` **2/2**（真实 PDF/版本/权限/海关打印/legacy HTML） |
| 6 | **P30/P31/P32 分析/目标/跟进/快捷下单** | **通过（新测试已转绿）** | 静态：`analytics/routes.ts` 全部 `analytics.read` + 内部会话 + no-store；销售与管理员路由分离；导出任务 `report_exports` 按 `requested_by_user_id` 归属，下载重校验权限（`canDownloadReport`：`AUDIT_LOGS` 仅 `audit.export`，其它仅 `analytics.export`）、`scope=ALL` 再校验 read-all、过期 410、路径穿越拒绝、sha256 完整性；CSV/XLSX 公式注入中和（`exportFiles.ts:46-110`）；审计导出字段经 `maskSensitiveFields`。实测：`p30P35.test.ts` **8/8**（在 backend-intel 收敛后；含分析、目标/排名不泄露他人明细、跟进/备注、快捷下单、导出、审计导出、维护窗口、模板/提醒、外部适配器）；`exportSecurity.test.ts` **4/4**；`notifications` 13/13；`p28` 2/2。**过程记录**：早期运行该新测试文件 5/14 失败（路由未挂载/提醒文案/映射 404），属 WIP 未收敛；收敛后 8/8 全绿。未逐端点 fuzz；深度分析报表口径由 owner 测试/QA 验证 |
| 7 | **P33/P34 外部通道适配器** | **通过（安全默认；真实外发为 Owner 门禁）** | 静态：`adapters.ts` 实现真实 WeCom webhook 发送器的 SSRF 校验（HTTPS、主机 allowlist、端口白名单、DNS 全地址校验、拒绝重定向、超时、响应/errcode 分类、错误摘要不含 provider body/secret）；但 `externalWorker.ts` **仅允许非生产 stub 渠道**，生产渠道强制禁用；SMTP 仅 stub，非 stub 失败关闭（`config_error`）；WS 无实时连接，始终 `disabled`（`owner_gate_pending`/`ws_transport_not_implemented`），不伪造成功；`channelAdmin` 仅返回掩码配置/密钥引用，凭据加密存储；日志经 `redactErrorForLog`/`redactSensitiveText`。实测：`webhookSecurity.test.ts` **4/4**（私网/回环/元数据/CGNAT/IPv6 映射分类拒绝；公网 allowlist 通过；http/userinfo/fragment/非白名单/端口/私网/混合 DNS/空答案/DNS 失败拒绝；重定向拒绝；URL 脱敏/指纹不可逆不含密钥）；`notifications-*` 单元与 `p30P35` 适配器用例通过。**未验证**：真实租户 webhook/SMTP/WS（Owner/环境门禁）；真实 HTTP 发送器仅有注入 fetch 单测，未接生产 |
| 8 | **P35 审计导出/归档/维护** | **通过（导出/维护已测；归档脚本未独立执行）** | 导出：见 #6；审计导出仅 `audit.export`（admin-only），`ops/routes.ts:306-327` 与 `/api/admin/exports` 双入口均重校验；`buildAuditExportData` 输出脱敏 details/before/after + 脱敏字段掩码；下载 owner-only。维护：`ops/routes.ts:329-390` 请求/批准/启动/结束/取消；approve/start 各消费 `MAINTENANCE_APPROVE` step-up（target `maintenance:<id>`）；ACTIVE 写阻断经 `maintenanceGuard`（§1 ⑥）4/4；`maintenance_windows` 单 ACTIVE 唯一索引；`securitySummary` 只读。**未独立执行**：`scripts/v1/archive-audit.mjs`（WIP 修改中）加密归档/保留/检索、`monitor-health.mjs` 告警；无真实归档密钥/对象存储，属 Owner/环境门禁（§3 R-12） |
| 9 | **Test Kit v2** | **通过（守卫/生产禁用/凭据保护）；完整流程待 QA 演练** | 静态：`test-kit/v2/lib/core.mjs` 强制 `NODE_ENV=production`、env `NODE_ENV/API_NODE_ENV=production`、含 prod 项目名拒绝；保护项目（real/UAT/QA/devtest/main/verify）与端口（8087/8088/18889/55489/55490/55491）写操作恒拒；仅 `127.0.0.1` 回环目标；外部 QA/RC 项目需 `--allow-project`；env 文件必须 0600；凭据仅写 `test-kit/v2/.state`（目录 0700/文件 0600，`.gitignore` 忽略 `.state/`）；不打印密码/TOTP/恢复码/session；TOTP 严格递进防重放；`--uninstall` 有业务交易时拒绝（exit 4）并引导 `--retire`；`verifySchema` 动态按仓库迁移文件核对（已含 015，`required` 014 为子集，015 不破坏）；`bin/testkit.mjs` 先评 guards 再接触目标。实测：`testkitGuards.test.ts` **6/6**（`--help`；进程/env 生产 NODE_ENV 拒写；prod 项目名拒写；受保护项目+端口即使 `--allow-project` 仍拒；未归属/外部项目无 allow 拒；`AOKING_TESTKIT_ALLOW_PRODUCTION` 无效；0644 env 文件拒；输出不含凭据）。**未独立执行**：完整 `--install/--verify/--uninstall/--retire` 与真实 2FA 登录（会改隔离栈；由 QA/Lead 按 `docs/v1/TEST_KIT_V2.md` 演练）；`install.mjs` 文案仍写 “001–014” 属文案滞后（`verifySchema` 实际动态）。**TT2 文件在快照时仍未提交（untracked）**，需 QA/Lead 提交 |
| 10 | **015 迁移/QA 栈/CI** | **部分：55433/CI 配置已验证；QA 栈待 QA** | 55433：`1 applied`→再跑 `0 applied/15 skipped`；`db.test`/`orderNumberCompatibility`/`finance`/`p11Orders`/`p09Security` 等通过。CI：`Database integration tests` 用 5432 服务并 `npm run api:test:db`（自动迁移 015）；`prod-preflight` 步骤生成合成 manifest/digest。QA 栈（55490/55491）：未由本轮触碰/重启；`migrate` 由 QA 栈重建自动应用，需 QA 复跑确认 |

---

## 3. 发现、残留与未验证

### 3.1 本轮闭环

| 项 | 原状态 | 现状 |
|---|---|---|
| H-1 MFA 列级 UPDATE 过宽 | 首轮高 | **已修**（`provision-runtime-role.ts` 移除 secret/key_version UPDATE；`runtimeLeastPrivilege` 6/6 复测 DENIED）；绑定列残留由 **015 触发器**约束（§1 ②） |
| H-2 P11 代操作缺口 | 首轮高/范围缺口 | **已落地并复核**：`orders/routes.ts:383-560` + `proxyService.ts` + `access.ts:258-382`；`p11ProxySecurity` 4/4（独立负向）+ `p11AdminProxy` 3/3（owner 正/负向）；无绕过 |
| M-1 审计无集中脱敏 | 中 | **已修**（§1 ①，`auditRedaction` 7/7；`proxyAudit` 已接入；`create-admin` 直插见 R-1） |
| M-2 preflight 不完整 | 中 | **已修**（§1 ③，`prodPreflight` 9/9） |
| L-1 旧 deploy example 并存 | 低 | **已标 DEPRECATED** 并指向新配置（未删除） |
| 维护模式写绕过（本轮新发现） | 高（控制缺失） | **已修**：Lead 挂载 `app.ts:118`；`maintenanceGuard` 4/4 通过 |

### 3.2 残留（已接受/需 Owner 确认；不阻断）

- **R-1（低）** `apps/api/src/auth/create-admin.ts:95` 直接 `INSERT INTO audit_logs`，`details={email,roles,mustChange}` 未经集中 redactor。该路径是本地 bootstrap CLI（`bootstrap-cli`，system actor），打印管理员邮箱是既有行为；internal staff email 属裁决 A 保留身份范围。建议后续 2 行接入 `redactAuditRecord` 或明确接受；不影响外部/客户数据。
- **R-2（低/待 Owner 确认，SoD 观察）** 库存更正：admin 可自请求、自批准（`service.ts:4123` 仅非 admin 禁自批；admin 自批标 `privileged: true` 并审计）且 admin 持有 `inventory.correction.execute`，可自执行；两次操作均强 step-up + 审计。R02 授予最高管理员全业务能力，R09-Q10 的“独立授权库存人员执行”按权限独立授权理解成立；若 Owner 要求“执行人不得为审批人”，需额外约束（非本轮授权范围）。建议 Owner 确认口径。
- **R-3（中，已接受；D 裁决）** runtime 仍保留 refund/reversal/order_delete 绑定列 UPDATE；015 触发器阻止回写/换值/改 actor/伪造绑定，但 runtime 若有 SQL 注入仍可插入伪造 `step_up_challenges` 行或改状态列。**纵深防御而非边界**；真正的边界是 runtime 凭据保护 + 无 SQL 注入 + 审计监控；记录不宣称“已完全最小权限”。
- **R-4（中，已接受；F 裁决）** CSRF 未做会话绑定/登录轮换；生产以签名令牌 + 同源 Origin/Host + Sec-Fetch-Site 抵御跨站；XSS/会话固定下的 CSRF 残留由 CSP/输出编码/会话撤销覆盖；非生产接受 legacy 测试夹具。后续跟进项。
- **R-5（低，设计）** `maintenanceGuard` 在探测 DB 异常时 fail-open（保证运维可结束维护/不被锁死）；此场景业务自身也会失败；不视为绕过。
- **R-6（低，裁决 A）** internal `actorLabel` 保留员工邮箱身份；外部 email 掩码；历史（修复前）审计行不追溯脱敏；审计导出（admin-only）包含内部 actor label 与脱敏后 details。已在报告与测试中固定该语义。
- **R-7（低）** Test Kit v2 完整演练/文档证据由 QA/Lead 提供；`install.mjs:1064,1067` 文案“001–014”滞后（校验动态含 015）；`test-kit/`、`scripts/v1/testkit*` 在快照时未提交。
- **R-8（低）** preflight manifest 要求 `git.dirty=false`：本地脏树无法端到端生成真实 manifest（测试用真实生成器输出+模拟 clean 校验；CI 干净检出可满足）；真实 `.env.production` 与 GitHub Actions 执行未由本轮完成。
- **R-9（信息）** 快照时 `docs/v1/GO_NO_GO.md` 尚未出现在 `docs/v1/`（`RC_RUNBOOK.md` 已链接）；`TEST_KIT_V2.md` 已出现（未提交）。请 Lead/QA 补齐并纳入 RC 文档集。
- **R-10（低）** P11 代操作的独立正向 E2E 由 owner `p11AdminProxy.test.ts` 覆盖（3/3，本轮已跑）；若最终提交版本变化需重跑。`p11ProxySecurity.test.ts` 为安全负向（授权/CSRF/reason/step-up/买方边界/审计）；未覆盖“有效 step-up 后业务失败回滚”的独立用例（代码为同事务消费，owner 用例覆盖业务不绕过）。
- **R-11（信息）** P15 未由安全侧新增独立 BELOW_FLOOR E2E；已通过 owner `p15PricingChain` 6/6 + `pricingV1` 3/3 + `orderConfirmation` 32/32 + 静态审查（admin+step-up+复验）确认。
- **R-12（信息/门禁）** 真实外部通道（WeCom/SMTP/WS）、异地加密备份/恢复、审计归档检索、真实部署/DNS/TLS、真实客户试运行、目标机器容量/压测均未由本轮执行；当前实现为安全默认（stub/禁用/警告），不得宣称已完成真实外部发送或恢复演练。
- **R-13（信息/QA）** 浏览器 E2E/QA 栈回归、`015` 在 QA 栈的应用、Test Kit v2 完整演练由 QA/Lead 收口；CSRF 生产模式（签名令牌+Origin）已在 API 集成与单测验证，E2E 使用真实 `/api/auth/csrf` 令牌。

### 3.3 未验证清单（本轮未独立执行）

| 项 | 状态 | 说明 |
|---|---|---|
| 真实浏览器/移动 E2E、QA 栈回归 | 未由安全侧执行 | API 集成 + 单测通过；E2E 由 QA/Lead 复跑 |
| 真实 WeCom/SMTP/WS/监控外发 | 未验证（Owner 门禁） | 当前 stub/禁用，不发真实消息；真实发送器仅注入 fetch 单测 |
| P35 归档加密/检索、P36 备份/异地/恢复演练 | 未验证（Owner 门禁） | 表/脚本/元数据路由已测；真实归档/恢复未跑 |
| 真实生产部署/DNS/TLS/真实 `.env.production`/CI 实际运行 | 部分 | preflight 正/负例 9/9；CI 合成配置更新；实际执行待 Lead/Owner |
| QA 栈 015 自动应用 | 待 QA | 55433 与 `db.test`/Compatibility 已验证；QA 栈重建即应用 |
| Test Kit v2 完整 install/verify/uninstall/retire | 待 QA/Lead | 守卫/生产禁用/凭据 6/6；完整演练需改隔离栈，未由安全侧运行 |
| P30/P31/P32/P35 全端点 fuzz/越权矩阵 | 部分 | `p30P35` 8/8 + 导出/维护/SSRF 单测；未逐端点 fuzz |
| 015 在真实旧数据（006→015）上的 QA 栈升级 | 部分 | `orderNumberCompatibility` 006→015、`db.test`、55433 已验；QA 栈待验 |

---

## 4. 独立验证命令与结果（真实输出摘要）

```text
# 安全独立套件（隔离库 55433；12 文件 / 65 例）
NODE_ENV=test TEST_DATABASE_DESTRUCTIVE=yes \
TEST_DATABASE_URL=postgres://aoking_test:***@127.0.0.1:55433/aoking_direct_test \
npx vitest run --config apps/api/tests/security/vitest.security.config.ts
=> Test Files 12 passed (12); Tests 65 passed (65); Duration 5.05s
   （auditRedaction 7 · httpHardening 7 · runtimeGuard 3 · runtimeLeastPrivilege 6 ·
     stepUpBinding 6 · maintenanceGuard 4 · prodPreflight 9 · templateRendering 5 ·
     exportSecurity 4 · webhookSecurity 4 · testkitGuards 6 · p11ProxySecurity 4）

# 受影响共享集成套件（安静库、顺序执行；15 文件 / 119 例）
NODE_ENV=test TEST_DATABASE_DESTRUCTIVE=yes TEST_DATABASE_URL=…:55433/aoking_direct_test \
npx vitest run --config vitest.integration.config.ts \
  db orderNumberCompatibility finance p11Orders p09Security p10Rbac authRbac catalogV1 \
  pricingV1 p24P26DocumentsPdf p24P29Fulfillment p28AfterSalesNotify p15PricingChain \
  notifications orderConfirmation
=> Test Files 15 passed (15); Tests 119 passed (119); Duration 115.09s

# 新增/收敛测试单独复跑（顺序）
p11AdminProxy.test.ts => 3/3 passed（代操作正向 + 不可绕过 + 转交后当前归属）
p29AnomaliesConcurrency.test.ts => 2/2 passed
p30P35.test.ts => 8/8 passed（收敛后；早期 WIP 5 失败已消除）
p13TierLifecycle.test.ts => 随最终全量（见下）

# 全量集成（23 文件，fileParallelism:false；收敛中）
=> 22/23 files passed; 218 passed, 2 failed；唯一失败文件 p13TierLifecycle.test.ts
   （新 WIP 用例：PURCHASE_PROMOTION / NO_PURCHASE_DOWNGRADE 期望未满足）
   单独复跑 p13TierLifecycle.test.ts => 3/3 passed（4.2s）→ 属 WIP/共享库竞态，非稳定失败；
   由 owner/Lead 在 backend-core 收敛后做最终全量复跑确认。
# 更早 20 文件时点：18/20；orderConfirmation 因共享 55433 被其它进程重置失败（安静 32/32 通过）、
# p30P35 为 WIP（收敛后 8/8 通过）

# 单元 / 类型 / 迁移
npm run api:test   => Test Files 19 passed; Tests 432 passed
npm run api:lint   => tsc（src + tests）通过
MIGRATION_DATABASE_URL=…:55433/… npx tsx apps/api/src/db/migrate.ts
=> Migrations complete: 0 applied, 15 skipped（此前 1 applied 为 015）
psql: schema_migrations=15, max=015_security_hardening.sql, schema_version=v1.0

# preflight / Test Kit 负向
node scripts/v1/prod-preflight.mjs .env.production.example => exit 1（占位符/缺 digest；无密钥回显）
testkitGuards.test.ts => 6/6（生产/protected/端口/归属/0600/无凭据泄露）
```

**CI 建议步骤（Lead 加入 `backend-foundation`，紧随 `Database integration tests` 之后；不新增 check）**：

```yaml
      - name: Security regression tests
        env:
          NODE_ENV: test
          TEST_DATABASE_DESTRUCTIVE: 'yes'
          TEST_DATABASE_URL: postgres://aoking_test:aoking_test_password@127.0.0.1:5432/aoking_direct_test
        run: npx vitest run --config apps/api/tests/security/vitest.security.config.ts
```

- **已提交基线**：`3ec8c35`（含 `auditRedaction/httpHardening/prodPreflight/runtimeGuard/stepUpBinding` + `vitest.security.config.ts`）。
- **待提交（本轮新增，已通过；Lead 随 backend-intel/RC 批提交）**：`apps/api/tests/security/{maintenanceGuard,runtimeLeastPrivilege,templateRendering,exportSecurity,webhookSecurity,testkitGuards,p11ProxySecurity}.test.ts`、`docs/v1/SECURITY_REVIEW.md`（本文件）；另 `apps/api/tests/integration/p11AdminProxy.test.ts`、`p29AnomaliesConcurrency.test.ts`、`p30P35.test.ts`、`p13TierLifecycle.test.ts`、`test-kit/**`、`scripts/v1/testkit*` 等由各自 owner 提交。
- 验证配置：`fileParallelism:false`、超时 30s；独立 DB 上 `stepUpBinding` 6/6、整套 12 文件 65/65 顺序通过；`assertSafeTestDatabase` 强制 `NODE_ENV=test` + `TEST_DATABASE_DESTRUCTIVE=yes` + loopback `aoking_test/aoking_direct_test`；CI 5432 服务满足。

---

## 5. 历史发现闭环（task-23 → task-31）

| ID | 首轮/二轮结论 | task-31 状态 |
|---|---|---|
| H-1 | runtime 可 UPDATE MFA secret（高） | **已修**（二轮 MFA；本轮 `runtimeLeastPrivilege` 复测）；绑定列由 015 触发器约束（R-3 残留） |
| H-2 | P11 代操作未实现（高/范围缺口） | **已落地**：P11 路由/服务/step-up/审计/on-behalf + 买方接受禁止；`p11ProxySecurity` 4/4 + `p11AdminProxy` 3/3；待提交 |
| M-1 | 审计无集中脱敏（中） | **已修**：集中 redactor + 旧 writer/proxyAudit 接入；`auditRedaction` 7/7（R-1 例外） |
| M-2 | preflight 校验不完整（中） | **已修**：TRUST_PROXY/密钥熵/digest/manifest/overlay pin；`prodPreflight` 9/9 |
| L-1 | 旧 deploy example 并存/未验证项（低） | **已收敛**：旧 example DEPRECATED；未验证项更新于 §3.3/§4 |

历史轮次（task-23 首轮/二轮）的原始矩阵与记录保留在 git 历史（`f3a1999` 之前版本）；本文件为 RC 最终版，与旧版不一致处以本文件为准。

---

## 6. Go/No-Go（安全侧）

- **安全侧意见：Go（有条件）**。已复核范围内无阻断、无开放高危；所有本轮安全修复与负向测试通过；P11/P15/P24–P29/P30–P35/Test Kit 守卫/维护模式均通过独立或 owner 测试。
- **条件/门禁**（不满足时对应范围不得宣称完成）：
  1. 最终全量集成在收敛工作树全绿（含 `p13TierLifecycle` 等新增测试）且无并发/DB 争用导致的假失败；
  2. QA 真实浏览器 E2E + QA 栈回归通过，`015` 在 QA 栈自动应用确认；
  3. Test Kit v2 完整 install/verify/uninstall/retire 与文档证据由 QA/Lead 提供；
  4. 真实 `.env.production` preflight 通过、CI 实际执行；`GO_NO_GO.md` 等 RC 文档补齐；
  5. Owner/环境门禁（真实外发、异地加密备份/恢复、真实部署/DNS/TLS、归档检索、真实客户试运行）按 RC_RUNBOOK 执行，不把 stub/警告当作已完成。
- **若发现以下任一情形，安全侧建议 No-Go/降级**：P11 代操作最终版本偏离已复核行为（绕过验收/金额/库存/租户或买方接受可被代操作）；P30–P35 全量/E2E 失败且未修复；`015` 在 QA/生产迁移失败或触发绑定列触发误伤合法流程；preflight 在真实生产 env 被绕过；任何真实外部发送/凭据/备份密钥泄露。

---

## 7. 本轮修改/新增文件、清理与影响声明

**修改/新增（安全侧）**：
- 源码：`apps/api/src/security/audit.ts`、`apps/api/src/audit/audit.ts`、`apps/api/src/http/csrf.ts`、`apps/api/src/app.ts`（仅 413；维护模式挂载由 Lead 加入）、`apps/api/src/index.ts`、`apps/api/src/db/runtime-role-guard.ts`（新）、`apps/api/src/db/readiness.ts`、`apps/api/migrations/015_security_hardening.sql`（新）。
- 测试：`apps/api/tests/security/{vitest.security.config.ts,auditRedaction,httpHardening,runtimeGuard,runtimeLeastPrivilege,stepUpBinding,maintenanceGuard,prodPreflight,templateRendering,exportSecurity,webhookSecurity,testkitGuards,p11ProxySecurity}.test.ts`；同步 `apps/api/tests/integration/{db,orderNumberCompatibility}.test.ts`。
- 配置/脚本/文档：`scripts/v1/prod-preflight.mjs`、`.env.production.example`、`.github/workflows/ci.yml`、`deploy/Caddyfile.production.example`、`deploy/docker-compose.production.example.yml`、`docs/v1/MIGRATIONS.md`、`docs/v1/RC_RUNBOOK.md`、`docs/v1/SECURITY_REVIEW.md`（本文件）。
- **未修改**：001–014 迁移；认证/订单/定价/履约业务实现；`package.json` 与 CI 安全 job 之外的 job；未 commit/push（由 Lead 提交）。

**清理与影响**：独立测试仅使用隔离库 55433；测试创建临时 runtime 角色/夹具并清理（`DROP OWNED/DROP ROLE`、行删除）；`stepUpBinding` 夹具清理；安全套件结束已重新 migrate 到 015（`0 applied, 15 skipped`；`schema_migrations=15`；`schema_version=v1.0`）。**未触碰** 8087/8088/55489/55490/55491/QA 栈/真实业务库；未发起任何真实外部网络发送；Test Kit 负向测试仅 `--install` 在 guard 拦截路径执行（未接触目标栈/DB）；未运行会修改栈的 Test Kit 命令。`create-admin` 直插审计（R-1）与 admin 自批/自执行观察（R-2）已如实记录，未擅自扩大写范围。
