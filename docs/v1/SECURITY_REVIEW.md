# AOKING Direct V1.0 · 独立安全复核与负向验证（P09 / P11 / P18–P23）

> **任务**：task-23（独立安全复核，P09/P11/P18–P23）· 审核人：`security`（固定安全审核工程师）
> **审核对象**：`feat/aoking-direct-v1-complete`；首轮 HEAD `39d6785`（含 `32bea53` P09–P11、`39d6785` P12–P38 集成），第二轮为 HEAD `22b5353` + 工作树 H-1 修复（`auth/mfaService.ts`、`db/provision-runtime-role.ts`、`security/stepUp.ts`）；**最终状态见 §0**
> **时间**：2026-12-15 11:08–11:45 PT（时间盒 11:25 PT；本报告在时间盒后约 20 分钟落盘）
> **方式**：只读静态审查 + 独立集成测试复跑（隔离测试库 55433）+ 独立 runtime DB 权限探针。**未修改业务源码/共享测试/迁移；未 commit/push；未触碰 8087/8088/55489/55490/55491。** 临时探针脚本已删除，仅保留本报告。
> **环境**：PostgreSQL 16.4 容器 `akdv1-devtest-db-test-1`@127.0.0.1:55433（`aoking_test/aoking_direct_test`）；测试会 DROP/CREATE schema，故 55433 当前 schema 为最后一次测试后的状态，其他成员复跑前请先 migrate/重置。

---

## 0. 第二轮复核更新（H-1 修复验证与最终结论，2026-12-15 11:55 PT）

> 首轮复核对象为 HEAD `39d6785`；Lead 随后提交文档/状态 `22b5353` 并完成 H-1 的 MFA 部分修复（工作树 `apps/api/src/auth/mfaService.ts`、`apps/api/src/db/provision-runtime-role.ts`、`apps/api/src/security/stepUp.ts` 修改）。以下为对**当前工作树（HEAD `22b5353` + 上述修复）**的二次独立验证与最终状态；§2–§6 的首轮记录保留为历史，与本节的最终状态不一致处以本节为准。

### 0.1 H-1 状态：**MFA 部分已修复并独立验证；finance/delete 绑定列风险保留为残留**

- **修复核对**：
  - `apps/api/src/db/provision-runtime-role.ts:73-77`：`mfa_enrollments` 的 runtime UPDATE 仅保留 `status, last_used_step, verified_at, revoked_at, revoked_by_user_id, revoke_reason, updated_at`；`secret_ciphertext`/`secret_key_version` 已移除（INSERT-only）。
  - `apps/api/src/auth/mfaService.ts:282-340`：`startMfaEnrollment` 对旧 PENDING 行仅做状态撤销（`REVOKED`）并 INSERT 新的 PENDING 行；ACTIVE secret 不再被改写。
- **独立实测（重新 migrate 55433：14 applied；provisionRuntimeRole 临时角色直连）**：
  ```text
  DENIED  : UPDATE mfa secret_ciphertext (H-1 fix) | permission denied for table mfa_enrollments
  DENIED  : UPDATE mfa secret_key_version (H-1 fix) | permission denied for table mfa_enrollments
  ALLOWED : UPDATE mfa last_used_step (needed) | rowCount= 0
  ALLOWED : UPDATE mfa status (needed) | rowCount= 0
  ALLOWED : UPDATE refund approval_step_up_challenge_id (residual) | rowCount= 0
  ALLOWED : UPDATE reversal approval_step_up_challenge_id (residual) | rowCount= 0
  ALLOWED : UPDATE order_delete step_up_challenge_id (residual) | rowCount= 0
  DENIED  : UPDATE audit_logs (must deny) | permission denied for table audit_logs
  DENIED  : DELETE audit_logs (must deny) | permission denied for table audit_logs
  DENIED  : DDL CREATE TABLE (must deny) | permission denied for schema public
  DENIED  : UPDATE inventory reserved (must deny) | permission denied for table inventory_balances
  ```
- **回归（修复后独立复跑）**：`p09Security` 11/11、`p10Rbac` 3/3、`p11Orders` 2/2、`finance` 13/13，合计 **29/29 通过（14.12s）**（命令：`NODE_ENV=test TEST_DATABASE_DESTRUCTIVE=yes TEST_DATABASE_URL=…:55433/aoking_direct_test npx vitest run --config vitest.integration.config.ts apps/api/tests/integration/p09Security.test.ts apps/api/tests/integration/p10Rbac.test.ts apps/api/tests/integration/p11Orders.test.ts apps/api/tests/integration/finance.test.ts`）。
- **残留（中，后续；Lead 已确认）**：runtime 仍可 UPDATE `refund_requests.approval_step_up_challenge_id`、`finance_reversals.approval_step_up_challenge_id`、`order_delete_requests.step_up_challenge_id`（探针 `ALLOWED`，测试用 `WHERE false`，rowCount=0）。应用层状态机/step-up 校验仍阻止未授权业务变更（已通过 13 个财务/2 个 P11 测试），但审批/step-up 审计绑定列的最小权限未收紧；建议后续加“仅 NULL→非 NULL 且匹配已消费 challenge”的触发器/约束，或拆出受控函数，并补 runtime 负向断言。**不再作为 open high；记为 medium residual。**

### 0.2 H-2 状态：**确认为当前范围缺口，已登记，不宣称完成**

- Lead 确认 P11 管理员代操作为当前范围缺口，已如实写入：`DEVELOPMENT_STATUS.md:36`、`docs/v1/IMPLEMENTATION_STATUS.md:39,74`、`docs/v1/PR_READINESS.md:10,20,40`、`docs/v1/PR_BODY.md`。
- 复核确认：无路由/服务消费 `ORDER_ADMIN_OPERATE`；`orders.operate_on_behalf` 仅权限/审计契约预留；P11 逻辑删除/归档与买方授权独立复跑通过（2/2）。**不作为未修复高优安全缺陷；作为范围/验收缺口保持开放记录，不能宣称 P11 代操作完成。**

### 0.3 其他残留与未验证（最终）

- **中残留（未在本轮修复，Lead 已确认记后续）**：M-1 审计无集中脱敏（`security/audit.ts:14-16,84-120` 仅约定；已跑流程无密钥/OTP/令牌入库）；M-2 preflight 未校验 `TRUST_PROXY`/镜像 digest/密钥熵（overlay `TRUST_PROXY: "1"` 已硬编码缓解；`keys.ts:43-54` 运行时熵检查拒启）；旧 `deploy/*.example` 收敛；runtime DB 角色启动断言（PR_READINESS 已列）未在本轮复核。
- **未验证（不变）**：真实浏览器 E2E、真实企业微信/WS/SMTP/外部探活、SSRF 实际出站、P35 归档检索、P36 加密异地/小时级恢复演练、P12–P15 全量负向、图片/Excel 批量、P30/P31 导出全量、真实部署/HTTPS 验收（详见 §5）。
- **最终判定**：**阻断 0；开放高危 0**（H-1 MFA 已修并验证；H-2 为已登记范围缺口）；**中残留**：finance/delete binding 列最小权限、审计集中脱敏、preflight/旧配置；**通过**：P09、P10、P11 逻辑删除与买方授权、P18–P23 财务、通知转交/深链接主场景、runtime DDL/审计改删/预留/不可变证据拒绝；**未验证**见表。

---

## 1. 结论摘要（首轮记录，最终状态见 §0）

- **未发现阻断级的认证/step-up 绕过或跨租户越权**。P09 的 pending/legacy 会话门禁、TOTP 重放、恢复码双花、step-up 账户/会话/动作/目标绑定、事务回滚、30m/12h 轮询不续期均经独立复跑通过；P10/P11/财务/通知的越权、SoD、转交隔离、导出测试也通过。
- **高优先问题 2 项**：
  1. **H-1（运行时最小权限缺陷，实测可复现）**：runtime 角色可 `UPDATE mfa_enrollments.secret_ciphertext`（探针实测 `ALLOWED rowCount=4`）与 `secret_key_version`，可一键清空/篡改全部 TOTP secret → 全员 MFA 锁定/DoS；同角色还可 UPDATE `refund_requests` / `finance_reversals` 的 `approval_step_up_challenge_id` 等审批/step-up 绑定列。AES-GCM/AAD 阻止伪造与跨用户复用，但最小权限不达标（`apps/api/src/db/provision-runtime-role.ts:73-74,113-117`）。
  2. **H-2（P11 交付/验收缺口）**：**管理员代操作（R02 特权代操作）未实现/未测试**。全仓仅 `security/stepUp.ts:100` 注册 `ORDER_ADMIN_OPERATE`、`migrations/011:947,971,992` 定义 `orders.operate_on_behalf` 权限、`fulfillment/shared.ts:186` 将其并入 read-all；**无任何路由/服务消费该 step-up action**；`p11Orders.test.ts` 仅 2 例（逻辑删除/归档、多确认账户），无代操作用例。不能宣称 P11 代操作完成。
- **中/低残留 3 项**：M-1 审计无集中脱敏（仅约定）；M-2 P37 preflight 未校验 `TRUST_PROXY`/镜像 digest/密钥熵（overlay 已硬编码缓解）；L-1 旧 `deploy/*.example` 与新生产配置并存、未独立覆盖 E2E/真实外部通道/恢复演练。
- **总体判定**：P09/P18–P23 核心安全控制 **通过独立复跑**；H-1 建议 RC 前修复（runtime 列级授权最小化 + 负向测试），H-2 请 Lead 确认是否范围裁剪或补实现；其余为加固/门禁项。无阻塞当前继续验证的 P0 泄露。

---

## 2. 独立验证结果（逐项）

| # | 复核项 | 结论 | 证据（独立执行/静态） |
|---|---|---|---|
| 1 | P09 pending / legacy 会话门禁（所有业务 API 默认拒绝） | **通过** | `p09Security.test.ts` 独立复跑：`fails closed: password-only and legacy internal sessions cannot reach any business API`；静态：`auth/session.ts` `requireAuth` 默认 `allowMfaIncomplete=false`，仅 `auth/routes.ts:78` 用 `authFlowRequired`；`computeMfaInfo` 要求 active 登记 + `mfa_verified_at` + 非 pending，不信任旧 `mfa_pending=false`；全部业务路由（finance/orders/sales/admin/pricing/notifications/analytics/intelligence/inventory/catalog/cart/media/companies/ops）均用 `requireAuth(pool, config)`。 |
| 2 | 真实 TOTP 绑定/验证、重放与并发 | **通过** | `p09Security.test.ts`：`enrolls a real TOTP secret... enforces replay + one-time recovery`；`rejects concurrent TOTP replay and concurrent recovery-code double spend (one winner)`；静态：`auth/mfaSecondFactor.ts:73-121` `FOR UPDATE` 登记行 + `last_used_step < newStep` CAS + `rowCount=1`，与登录/step-up 同事务。 |
| 3 | 恢复码一次性/并发/哈希 | **通过** | 同上并发测试；`mfaSecondFactor.ts:123-160` 以 `code_hash` + `used_at IS NULL AND revoked_at IS NULL` CAS；仅存 scrypt 哈希；p09 审计测试验证无明文。 |
| 4 | step-up 签发与绑定（账户/会话/action/target/params） | **通过** | `p09Security.test.ts`：`issues step-up only after password + second factor...`、`binds step-up to the acting account/session and rolls back consumption when business change fails`；`finance/routes.ts:455-483,518-546` 退款/冲销审批/执行均包 `runHighRiskWithStepUpAudit`；`refunds.ts` 执行 `params:{amountCents}` 且强制与批准金额一致；`reversals.ts` 绑定 targetType/targetId；`orders/routes.ts:331-359`、`admin/routes.ts:928-947` 删除/审批绑定 ORDER_DELETE；`admin/orderDeleteService.ts:573-579` 自批禁止、`:640-641` 直删仅 admin。 |
| 5 | step-up 一次性消费/重放/回滚 | **通过** | p09 并发与回滚测试通过；静态：`security/stepUpService.ts` 事务内 `consumeStepUpInTransaction`；`step_up_challenges` 仅允许 `status/consumed_at/consumed_action` 更新（`provision-runtime-role.ts:76`）。 |
| 6 | 会话 30m/12h、轮询不续期、absolute 上限 | **通过** | p09 `applies 30-minute idle / 12-hour absolute DB-clock sessions, ignores polling and caps activity at absolute`；静态：`auth/session.ts` `isActivityRequest` 仅 unsafe 方法或显式 `x-aoking-activity: user` 续期（GET 轮询/心跳不续），`findSession` 仅 `activity===true` 才延长且 `LEAST(..., absolute_expires_at)`；`env.ts:115-116` 生产上限 0.5/12；`prod-preflight.mjs:128-139` 校验。 |
| 7 | 12/15 密码策略、弱口令、客户自愿/内部强制 | **通过** | p09 两条测试通过（`enforces 12/15 password policy by effective MFA status and blocks weak passwords`；`supports customer voluntary 2FA enable/verify/disable with 15-character rule; internal cannot disable`）。 |
| 8 | 会话列表/撤销/停用/重置撤会话 | **通过** | p09 `lists and revokes own sessions, and revokes other sessions immediately`；p10 员工停用/重置/角色撤销测试通过；静态：`companies/service.ts`、`admin/employeeService.ts`、`admin/accessService.ts` 撤会话。 |
| 9 | MFA 限流与审计无密钥 | **通过（既有流程）** | p09 `rate-limits failed MFA verification attempts and audits without revealing secrets` 通过；`security/audit.ts` 字段含 actor/role/session/request/ip hash/step-up 引用；**但无集中脱敏器（M-1）**。 |
| 10 | P10 RBAC/员工/客户申请/转交；最后管理员保护 | **通过** | `p10Rbac.test.ts` 3/3 通过；静态：`admin/employeeService.ts:345-357` 停用最后管理员拒绝；`admin/accessService.ts:391-396` 移除最后 admin 角色拒绝、`:421-422` 去 admin 角色时清 admin-only 直授权限、`:860-861` admin 角色权限不可变；`p09`/`p10` 测试含经理不可提权。 |
| 11 | P11 逻辑删除/归档、事实保留、自批/step-up、深链接 | **通过** | `p11Orders.test.ts` 2/2 通过（请求/审批/执行/保留事实/历史范围）；静态：`admin/orderDeleteService.ts` 状态/财务/库存前置校验、`archive_only`、自批禁止、直删仅 admin+step-up、审计/通知/幂等；`notifications.test.ts` 含转交隐藏/待发重解析。 |
| 12 | P11 管理员代操作（R02 特权代操作） | **失败/未实现（H-2）** | 全仓 grep：`ORDER_ADMIN_OPERATE` 仅 `security/stepUp.ts:100`；`orders.operate_on_behalf` 仅 `migrations/011:947,971,992` 与 `fulfillment/shared.ts:186`；无路由/服务消费；`p11Orders.test.ts` 无代操作用例。权限/审计字段（`on_behalf_of_user_id`）就绪但无入口。 |
| 13 | P18–P23 财务授权/越权/金额/step-up/幂等/导出 | **通过** | `finance.test.ts` 13/13 通过；静态：`finance/routes.ts:130-173` 内部路由 `requireAuth+requireUserType('internal')+CSRF+no-store`，customer 路由 `:740+` 独立且 `requireUserType('customer')`；权限按 `finance.read/receipt.write/reconcile/refund.*/reversal.*/export` 细分；退款审批/执行、冲销审批/执行均有 step-up；退款执行强制金额=批准金额；导出权限/范围/列白名单/公式注入/XLSX/幂等/私有下载（测试）；`finance/refunds.ts`/`reversals.ts` 金额/幂等/冲销追加不覆盖原记录。 |
| 14 | runtime DB 最小权限（新表，独立探针） | **部分失败（H-1）** | 以 `provisionRuntimeRole` 创建临时角色并直连 55433 实测：DDL CREATE/ALTER、`audit_logs` UPDATE/DELETE、`inventory_balances.reserved` UPDATE、`order_confirmations` UPDATE/DELETE、`refund_requests` DELETE、`mfa_recovery_codes` DELETE **全部 DENIED**；`INSERT/SELECT audit_logs`、`SELECT receipts` 允许（符合设计）；**但 `UPDATE mfa_enrollments SET secret_ciphertext='x'` ALLOWED（rowCount=4）**，`UPDATE refund_requests SET approval_step_up_challenge_id=NULL` 权限允许（rowCount 0 因 WHERE false）。详见 §3 H-1。 |
| 15 | 审计无密钥/无敏感泄露 | **通过（已测流程）+ 中危残留（M-1）** | p09 限流/审计测试、finance 导出/审计测试、p10/p11 测试通过；未在已跑流程的审计/日志中发现口令/TOTP/恢复码/step-up token（测试断言 + 输出无泄露；仅 `finance` 故障注入测试故意打印 `Unhandled API error: error` 名称，无敏感值）。但 `security/audit.ts:14-16,84-120` 无集中 redactor/键白名单，依赖调用方；`audit/audit.ts:19-35` 旧 writer 亦无。属未来调用方误用风险（中）。 |
| 16 | 深链接/通知转交隔离/未读 | **通过（通知测试）** | `notifications.test.ts` 13/13 通过，含 `reassignment hides old notifications and re-resolves pending outbox to the new owner`、强制/可选偏好、死信、旧通知 drain、P33/P34 配置掩码；静态：`notifications/routes.ts` 内部 `notifications.read`、客户 `requireUserType('customer')`；具体每个深链接路由未逐端点人工遍历（见 §5 未验证）。 |
| 17 | P37 fail-closed/preflight | **通过（核心）+ 残留（M-2）** | `node scripts/v1/prod-preflight.mjs .env.production.example` → exit 1，7 项（DOMAIN/DB 占位符/URL 占位符/密钥格式/占位符）；静态：`env.ts:92,94-96,115-116` 启动加载 `SECURITY_ENCRYPTION_KEY`、生产 COOKIE_SECURE 强制、内部 idle 上限 0.5/absolute 12；`keys.ts:43-54` 32B/熵检查；`deploy/docker-compose.production.yml:18-24,29` 硬编码 Secure/TRUST_PROXY=1/idle/密钥注入/Real 构建；`Dockerfile.web`/`App.tsx` Real-only fail-closed；`scripts/v1/prod-preflight.mjs` 校验 Real/会话/角色/密钥/占位符/overlay/Caddyfile。**缺口**：未校验 `TRUST_PROXY`（overlay 已硬编码 1 缓解）、未校验镜像 digest/发布清单、密钥仅长度+占位符（全零 32B 过 preflight，运行时熵检查拒绝）、外部/异地/备份密钥仅 warning（Owner 门禁）。 |
| 18 | 旧生产配置/文档一致性 | **中/低残留** | `deploy/docker-compose.production.example.yml`、`deploy/Caddyfile.production.example` 仍存在；需确认是否废弃/更新文档引用（未逐份比对）。 |

**独立命令与结果（真实输出摘要）**

```text
# P09 独立复跑（隔离测试库 55433）
NODE_ENV=test TEST_DATABASE_DESTRUCTIVE=yes \
TEST_DATABASE_URL=postgres://aoking_test:***@127.0.0.1:55433/aoking_direct_test \
npx vitest run --config vitest.integration.config.ts apps/api/tests/integration/p09Security.test.ts
=> Test Files 1 passed (1); Tests 11 passed (11); Duration 4.50s

# P10/P11/财务/通知 独立复跑
... p10Rbac.test.ts p11Orders.test.ts finance.test.ts notifications.test.ts
=> Test Files 4 passed (4); Tests 31 passed (31); Duration 13.20s
   （finance 13、p10 3、p11 2、notifications 13；stderr 仅故障注入用例的通用 500 日志与 pg 弃用警告）

# runtime 探针（真实 provisionRuntimeRole + 临时 runtime 角色直连）
=> DENIED : DDL CREATE TABLE | permission denied for schema public
=> DENIED : DDL ALTER TABLE | must be owner of table audit_logs
=> DENIED : UPDATE audit_logs | permission denied for table audit_logs
=> DENIED : DELETE audit_logs | permission denied for table audit_logs
=> DENIED : UPDATE inventory reserved | permission denied for table inventory_balances
=> DENIED : DELETE mfa_recovery_codes | permission denied for table mfa_recovery_codes
=> ALLOWED: UPDATE mfa_enrollments secret | rowCount= 4        <-- H-1
=> ALLOWED: UPDATE step_up status | rowCount= 0                （允许状态列，符合设计）
=> ALLOWED: INSERT audit_logs | rowCount= 1                    （append-only，符合设计）
=> ALLOWED: SELECT audit_logs / SELECT receipts                （只读，符合设计）
=> DENIED : DELETE/UPDATE order_confirmations；DELETE refund_requests
=> ALLOWED: UPDATE refund_requests approval_step_up_challenge_id（rowCount 0，WHERE false；权限本身允许）
临时角色已 DROP OWNED/DROP ROLE；探针 INSERT 的 SEC_PROBE 审计行已删除；探针修改的 4 行 mfa_enrollments 仅位于测试库 55433（随后测试/schema 重置；未触碰任何业务库）。

# P37 preflight
node scripts/v1/prod-preflight.mjs .env.production.example
=> exit=1；7 issues（DOMAIN 示例/DB 占位符/URL 占位符/SECURITY_ENCRYPTION_KEY 格式+占位符）
```

---

## 3. 风险与发现

### H-1 · [首轮高 → MFA 已修，绑定列残留中] runtime 列级授权过宽：可 UPDATE TOTP secret 与审批/step-up 绑定列

> **状态更新（见 §0.1）**：MFA 部分（`mfa_enrollments.secret_ciphertext/secret_key_version`）已修复并独立验证 DENIED；finance/delete 绑定列风险保留为**中残留**，后续处理。下方为首轮原始记录。

- **证据**：`apps/api/src/db/provision-runtime-role.ts:73-74`：
  ```sql
  GRANT UPDATE (status, secret_ciphertext, secret_key_version, last_used_step, verified_at,
    revoked_at, revoked_by_user_id, revoke_reason, updated_at) ON mfa_enrollments TO ${role};
  ```
  独立探针实测 `UPDATE mfa_enrollments SET secret_ciphertext='x'` 返回 `rowCount=4`（ALLOWED）。同文件 `:116-117` 允许 runtime UPDATE `refund_requests(... approval_step_up_challenge_id ...)`；`:113-115` 对 `finance_reversals` 同类；`:79-82` 对 `order_delete_requests.step_up_challenge_id` 同类。
- **影响**：
  - 获得 runtime 凭据/借 SQL 注入的对手可覆盖全部内部用户 TOTP 密文 → 解密失败 → 全员 MFA 锁定（拒绝服务/可用性事故），并破坏 MFA 数据完整性；AES-256-GCM+AAD（`security/mfaSecret.ts`）阻止伪造有效 secret 或跨用户复用，因此**不构成 2FA 绕过**，但仍是 AT44 最小权限与“MFA secret 完整”缺陷。
  - 可把 `refund_requests.approval_step_up_challenge_id` 等审计/审批引用置空或改写；应用层状态/step-up 校验仍会阻止未授权业务变更，但审计链与审批绑定证据可被破坏。
  - 另：`secret_key_version` 更新本可用于密钥轮换；轮换应走受控路径而非让通用 runtime 持长期 UPDATE 权。
- **建议修复**：
  1. `mfa_enrollments`：UPDATE 仅保留 `status, last_used_step, verified_at, revoked_at, revoked_by_user_id, revoke_reason, updated_at`；**移除 `secret_ciphertext`, `secret_key_version`**。密钥轮换用受控迁移/owner 或专用函数（SECURITY DEFINER + 版本/审批），或单独轮换角色；如确需 runtime 轮换，须单列风险接受并加审计/测试。
  2. 对 `approval_step_up_challenge_id`/`step_up_challenge_id` 增加“仅从 NULL→非 NULL 且与已消费 challenge 匹配”的 DB 约束/触发器，或拆出专用受控函数；至少禁止 runtime 将该列改回 NULL。
  3. 在 `apps/api/tests/security/` 增加 runtime 负向断言：`UPDATE mfa_enrollments SET secret_ciphertext`、`SET secret_key_version`、`SET approval_step_up_challenge_id=NULL` 均被拒；`last_used_step`/`used_at` 正常推进。
- **阻断性判断**：非阻断级（需 runtime 凭据/SQLi 前提、非 2FA 绕过）；但属高优先最小权限缺陷，建议 RC 前修复并复测。

### H-2 · [首轮高/交付缺口 → 已登记范围缺口] P11 管理员代操作（R02 特权代操作）无实现/无用例

> **状态更新（见 §0.2）**：Lead 确认为当前范围缺口并已登记于 `DEVELOPMENT_STATUS.md:36`、`IMPLEMENTATION_STATUS.md:39,74`、`PR_READINESS.md:10,20,40`、`PR_BODY.md`；不宣称完成，不作为未修复高优安全缺陷。下方为首轮原始记录。

- **证据**：
  - `apps/api/src/security/stepUp.ts:100` 仅注册动作 `ORDER_ADMIN_OPERATE`；
  - `apps/api/migrations/011_v1_commercial.sql:947,971,992` 定义 `orders.operate_on_behalf` 权限并授予 `admin`；
  - `apps/api/src/fulfillment/shared.ts:186` 将 `orders.operate_on_behalf` 并入 `canReadAllOrders`；
  - `grep -rn 'ORDER_ADMIN_OPERATE\|operate_on_behalf\|onBehalf' apps/api/src apps/api/tests` 无路由/服务/测试消费该动作；`p11Orders.test.ts` 仅 2 例（逻辑删除/归档；多确认账户），无代操作测试。
  - 存在 `on_behalf_of_user_id` 审计列（`migrations/011:917`、`security/audit.ts:93`），但无入口写入。
- **影响**：P11/R02“最高管理员可代操作但不能绕过金额、库存、状态、签收、凭证、租户隔离、审计”的交付与验收无法成立；当前管理员无 `sales.write`，不能代提交方案/确认/代操作订单；若产品/验收矩阵宣称 P11 含代操作，属未完成/未验证。安全上无越权（只是缺能力），但验收/范围风险高。
- **建议**：请 Lead 确认 P11 代操作是范围裁剪还是漏接。若需交付：补代操作路由/服务（`orders.operate_on_behalf` + `ORDER_ADMIN_OPERATE` step-up + `on_behalf_of_user_id` + reason + 特权标识 + 审计），强制不绕过金额/库存/状态/签收/凭证/租户/买方接受（不得代买方接受），限制代操作范围与 SoD，并补正向/负向/越权/审计测试；若裁剪，更新任务板/验收矩阵/追溯，避免宣称完成。

### M-1 · [中] 审计无集中脱敏器（仅约定）

- **证据**：`apps/api/src/security/audit.ts:14-16` 注释要求调用方不得传敏感值；`:84-120` 直接 `JSON.stringify(input.details/beforeData/afterData)`；旧 `apps/api/src/audit/audit.ts:19-35` 同样无 redaction。
- **现状**：已跑流程（P09 审计测试、P10/P11/finance/notifications）未发现口令/TOTP/恢复码/令牌/密钥入库；审计字段（actor/role/session/request id/ip hash/step-up/on-behalf/before-after）已扩展。但新调用方（P18–P38）可能误传；当前是“约定安全”非“强制安全”。
- **建议**：统一 redactor/键白名单（password、secret、totp、recovery、token、cookie、authorization、key、voucher 内容、bank 完整账号等），递归处理对象/数组并截断；审计 writer 拒绝/替换敏感键；加单测/集成测试扫描审计与日志。优先级中（RC 前建议完成）。

### M-2 · [中] P37 preflight 校验不完整（overlay 已缓解大部分）

- **证据**：`scripts/v1/prod-preflight.mjs` 校验 DOMAIN/DB 角色分离/会话时长/密钥格式+占位符/Real/overlay/Caddyfile；**未校验 `TRUST_PROXY`**（`.env.production.example:35` 与 overlay `deploy/docker-compose.production.yml:23` 已设 1，故实际经 overlay 部署已缓解）；未校验镜像 digest/发布清单/`API_IMAGE`/`WEB_IMAGE`；`SECURITY_ENCRYPTION_KEY` 仅 32B 长度+占位符（全零键可过 preflight，但 `keys.ts:43-54` 运行时熵检查会拒绝启动）；`OFFSITE_BACKUP_TARGET`/外部通道/`AUDIT_ARCHIVE_KEY` 仅 warning（Owner 门禁）；旧 `deploy/*.example` 仍并存。
- **建议**：preflight 增加 `TRUST_PROXY===1`（拒绝 0/true）、发布清单/digest 校验（或引用 `release-manifest` 校验步骤）、密钥熵（复用 `parseSecurityEncryptionKey`）、`LOGIN_*` 合理范围、旧 example 标记/移除；CI 运行 preflight 正/负样例。

### L-1 · [低] 未独立覆盖项与配置漂移

- 未在本轮时间盒内独立执行：Playwright/真实浏览器、真实企业微信/SMTP/WS/外部探活、P33 SSRF 实际出站测试、P35/P36 归档/备份/恢复演练、图片/Excel 批量上传、P12–P15 定价引擎全量负向、P30/P31 分析与导出越权全量。上述由 Lead 实测/各域测试覆盖或仍为未验证；在 `SECURITY_THREAT_MODEL.md` 门禁与下一步复核中继续跟踪。
- 旧 `deploy/docker-compose.production.example.yml`、`deploy/Caddyfile.production.example` 与新生产文件并存；建议合并前废弃旧文件并统一文档/runbook/CI 引用。
- 审计/日志中 `finance.test.ts` 故障注入用例输出 `Unhandled API error: error`（无敏感值；仅错误名，符合“不泄露”设计；可接受）。

---

## 4. 12/15、pending 门禁、轮询、step-up 的静态核对要点（无新问题）

- **MFA 默认拒绝**：`requireAuth` 的 `allowMfaIncomplete` 仅 `auth/routes.ts:78` 使用；业务 router 均默认（含 finance/orders/sales/admin/pricing/notifications/analytics/intelligence/inventory/catalog/cart/media/companies/ops）；`computeMfaInfo` 以 `internal → required=true`、`enrolled && mfa_verified_at && !mfa_pending` 判定，旧会话 `mfa_pending=false` 不足以放行。
- **轮询不续期**：`isActivityRequest` 仅不安全方法或 `x-aoking-activity: user`；`findSession` 仅 activity=true 延长 idle，且 `LEAST(..., absolute_expires_at)`；后台 GET 轮询/心跳不续。已由 p09 测试覆盖。
- **step-up**：挑战由密码+TOTP/恢复码签发，绑定 actor/session/action/target(+params digest)，TTL 300s，DB 仅存 hash，事务内 CAS 消费；`runHighRiskWithStepUpAudit` 覆盖 P10 员工/RBAC/客户审批、P11 删除、财务退款/冲销、P12 底价（`pricing/routes.ts`），并写安全审计。
- **财务**：内部 router `internal + CSRF + no-store`；customer router 独立；退款 `approval` 决策参数与 `execute` 金额均绑定 step-up；超额/跨单/重复流水/冲销追加等由 13 个财务测试覆盖；导出权限+列白名单+公式中和+私有下载由 finance 测试覆盖。
- **P11**：自批禁止、直删仅 admin、按订单状态/财务/库存前置校验、保留订单事实；深链接/通知转交隐藏由 notifications 测试覆盖；`p09/p10/p11/finance/notifications` 共 42 例独立复跑全绿。

---

## 5. 未验证 / 剩余门禁

| 项 | 状态 | 说明 |
|---|---|---|
| 真实浏览器/设备（Safari/Chrome、移动） | 未独立执行 | 本轮仅 API/DB 集成与探针；以 Lead/QA E2E 与本文件外证据为准 |
| 真实企业微信 Webhook/WS/SMTP/外部监控 | 未验证（Owner/Environment gate） | 无真实凭据；仅静态/单测（`notifications-security.test.ts` 等） |
| P33 SSRF 实际出站（DNS/重定向/内网） | 未独立执行 | 本轮未起本地 SSRF 监听器；建议后续按 `SECURITY_THREAT_MODEL.md` P33 门禁做端到端 |
| P35 365 天归档/加密/恢复检索 | 未独立执行 | 时间盒内未做归档演练；表/脚本存在 |
| P36 备份加密/异地/隔离恢复/小时级恢复 | 未独立执行 | Own/Owner 门禁与恢复演练未跑；旧本地备份路径仍在 |
| P37 真实部署/镜像 digest/preflight 正例 | 部分 | 仅负例（`.env.production.example` 7 项失败）；未验证安全 env 正例/真实镜像/端口/浏览器头 |
| 图片/Excel 批量上传与 P05/P07 负向 | 未独立执行 | 由对应域测试覆盖，未在本轮复跑 |
| runtime 新表全量授权清单核对 | 部分 | 已实测 mfa/audit/finance/order_confirmations/refund 关键项；未逐一枚举全部 010–014 表/函数（探针发现 H-1 后应补测试） |
| 通知每个深链接端点逐条转交/越权 | 部分 | notifications 集成测试覆盖主要转交场景；未逐端点 fuzz |

**清理与影响声明**：测试仅使用隔离库 55433；p09/p10/p11/finance/notifications 测试按既有约定 DROP/CREATE schema；临时 runtime 角色已删除；仅测试库 4 行 mfa_enrollments 被探针改写（属测试数据）；未触碰 8087/8088/55489/55490/55491、未访问真实业务数据/凭据/外部通道；未修改业务源码/共享测试/迁移；未 commit/push。

## 6. 复核结论（首轮记录；**最终结论以 §0 为准**）

- **P09**：**通过**独立安全复核（11/11 负向/并发/会话/策略用例 + 静态门禁核对）。未发现 pending/legacy 绕过、TOTP 重放、恢复码双花、step-up 跨账户/跨会话/回滚缺陷或轮询续期缺陷。
- **P10 / P11 逻辑删除与确认授权 / 财务 P18–P23 / 通知转交隔离**：**通过**独立复跑与静态核对；但 **P11 管理员代操作未实现/未测试（H-2）**需 Lead 裁决。
- **runtime 最小权限**：DDL/审计改删/预留/不可变证据/删除拒绝均通过；**H-1 列级 UPDATE 过宽**需修复并补负向测试。
- **审计无密钥**：已测流程通过；**M-1 集中脱敏**建议补齐。
- **P37**：核心 fail-closed 与 preflight 负例通过；**M-2 校验项**建议补齐；真实部署/外部通道/恢复演练仍为 Owner/环境门禁。
- **是否阻断**：无阻断级安全绕过；首轮 H-1（MFA 部分已修并验证，binding 列转中残留）、H-2（已登记范围缺口）。**最终（第二轮）**：阻断 0、开放高危 0；中残留=finance/delete binding 列最小权限、审计集中脱敏、preflight/旧配置；未验证项见 §5。后续：补 P33/P35/P36/P37 端到端与真实环境验收，按 `SECURITY_THREAT_MODEL.md` §5 独立渗透式复核。
