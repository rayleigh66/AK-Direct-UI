# AOKING Direct V1.0 · 安全威胁模型与基线审核（Security Threat Model & Baseline Review）

> **文档状态**：v1.0 基线版（task-5 / P01 阶段安全基线）· 2026-12-15
> **角色**：固定安全审核工程师（`security`）· 维护者：`security`，由 Lead 集成
> **审核对象**：分支 `feat/aoking-direct-v1-complete`；生产代码基线 `9174d31`；撰写时 HEAD `6ee3c81`（相对 `9174d31` 仅 `authRbac.test.ts` +3 行，未改生产代码）；工作树另含正在进行中的 P37/P09 在制品（见 §4.6）。
> **写作用域**：仅本文件。未修改任何业务源码、迁移、脚本或测试；未 commit / push。
> **审核方式**：只读代码与配置审阅 + 只读内存探针（`supertest` 无数据库、Node 加载编译产物验证密码策略；未连接数据库）。未启动 Docker / Compose / 数据库，未运行会写业务库的测试，未访问 8087/8088 既有业务数据、真实凭据或外部通道，未读取真实 `.env`。
> **文档地位**：本文件是 V1 安全**基线、准入标准与测试契约**，不是渗透测试完成证明，也不替代后续独立渗透式审核、Owner 验收与外部环境验收。任何与冻结规则 `R02–R09`、主规格第 2/7/9 节、`AT41–AT47`、`AT49–AT50` 冲突之处，以冻结规则/主规格为准。

---

## 0. 执行摘要

### 0.1 总体结论

1. **基线工程质量总体扎实**。已实现部分（认证与会话原子性、RBAC 与租户/归属隔离、订单方案/接受/审批/确认、预留并发与幂等、金额服务端计算、媒体访问、错误收敛、运行时 DB 最小权限、迁移校验、镜像/环境隔离、媒体恢复）有明确的代码控制与真实数据库/浏览器测试证据；本轮**未发现可静态证明的订单/媒体跨租户越权或金额篡改路径**。
2. **当前不能进入 RC 试运行或生产**。P09（强制 2FA、step-up、恢复码、12/15 位密码、内部 30 分钟 idle、恢复流程）、P33/P34（Webhook/WebSocket 外部通道）、P35（审计归档与安全中心）、P36（加密异地备份/小时级恢复/恢复演练）、P37（生产 Real-only 与门禁）尚未实现或仅有未接入的在制品，`AT39/AT40/AT41–AT47/AT49–AT50` 不可能通过。
3. **即使不考虑计划内未实现项，基线仍存在可静态证明/可复现的缺陷**：内部 idle 默认 2 小时且被既有测试固化、任意已认证请求（含后台轮询）都会续期；反代后 `TRUST_PROXY=0` 使客户端 IP 坍缩、登录锁定退化为全局账号锁定 DoS；登录暴力保护仅按 `username+IP` 且无清理；密码策略仅 12 位、接受 `Password1234`/`aaaaaaaaaaaa1`；CSP/安全头在 API 与旧生产配置缺失；CSRF 令牌不被服务端校验/不绑定会话；一次性临时密码响应无 `no-store`；自请自批/职责分离未约束；`create-admin` 引导路径偏弱；错误处理把 413 变为 500 等。
4. **在制品方向正确但尚未闭环**：`apps/api/src/security/*`、`apps/api/src/notifications/*`、`apps/api/src/pricing/*`、`migrations/010–014`、`deploy/docker-compose.production.yml`、`deploy/Caddyfile.production`、`Dockerfile.web`、`src/App.tsx`、`scripts/v1/{backup-encrypted,restore-drill,prod-preflight,release-manifest}.mjs/sh` 等正在实现部分 P09/P33–P37 控制；但截至本快照尚未接入路由/中间件、未更新 `provision-runtime-role.ts` 授权清单、未写入 `env.ts`/Compose/`.env.example` 必需键，且无集成/负向测试，**不得视为已完成或已验收**（详见 §4.6、§3）。

### 0.2 发现一览（阻断 5 / 高 4 / 中 5 / 低 1）

| ID | 级别 | 标题 | 关键证据（文件:行） | 关闭阶段 |
|---|---|---|---|---|
| F-01 | **阻断** | 2FA/step-up/恢复码缺失；密码策略仅 12 位且无弱密码检查 | `apps/api/src/auth/password.ts:56-73`；`auth/routes.ts:24-100`；`env.ts:5-21`；探针见 §4.1 | P09 |
| F-02 | **阻断** | 内部 idle 默认 2h 且被测试固化；任意请求/轮询均续期 | `env.ts:96`；`docker-compose.yml:59`；`.env.example:33`；`authRbac.test.ts:777-798`；`session.ts:176-186` | P09 |
| F-03 | **阻断** | 备份未加密/未异地/无小时级恢复；备份用 DB owner；恢复无审批/维护模式/前快照 | `scripts/backup-container.sh:18-50`；`docker-compose.yml:124-134`；`scripts/db-restore.sh:19-68` | P36/P37 |
| F-04 | **阻断** | 审计无 365 天加密归档与关键证据独立保留；缺来源/角色/前后值/集中脱敏 | `audit.ts:19-35`；`migrations/002_auth_rbac.sql:123-137`；`admin/routes.ts:217-226` | P35/P36 |
| F-05 | **阻断** | 生产 fail-closed 不完整：示例/默认可落回 Mock 或不安全 Cookie；镜像非不可变；缺启动断言（含 DB runtime 角色） | `.env.example:30,33,38,45`；`docker-compose.yml:26,47,59,64,94,95`；`env.ts:93`；`index.ts:8-23` | P37/P40 |
| F-06 | **高** | 反代前 `TRUST_PROXY=0`：客户端 IP 坍缩 → 全局账号锁定 DoS + 限流/IP 审计失真 | `docker-compose.yml:64`；`.env.example:38`；`loginAttempts.ts:10-14`；`auth/service.ts:157-166`；`http/request.ts:3-5` | P09/P37 |
| F-07 | **高** | 登录暴力保护仅 `username+IP`；无全局/IP/账号阈值与退避；`login_attempts` 无清理；未认证 scrypt 可 DoS；失败无审计 | `loginAttempts.ts:32-100`；`auth/service.ts:139-166`；`password.ts:3-7`；`app.ts:34-45` | P09/P35/P37 |
| F-08 | **高** | API/旧生产配置缺 CSP 与安全头；新生产 Caddyfile 在制品 CSP `connect-src` 过宽、新旧配置并存 | `app.ts:40-45`；`deploy/Caddyfile:14-18`；`deploy/Caddyfile.production.example:16-21`；`deploy/Caddyfile.production:17-25`；探针见 §4.2 | P35/P37 |
| F-09 | **高** | API 运行 DB 角色无启动断言；`DATABASE_URL` 误配 owner 时静默获得 DDL/审计改写权 | `env.ts:37-53,108-126`；`index.ts:8-23`；`provision-runtime-role.ts:43-104` | P37 |
| F-10 | **中** | CSRF 双提交不绑定会话/服务端状态；任意 ≥32 字符 cookie 被接受；不轮换；无 Origin 校验 | `http/csrf.ts:16-51`；探针证明见 §4.3；缓解项：自定义头 + 无 CORS | P09/P35 |
| F-11 | **中** | 临时密码响应与 `/api/admin/*`、`/api/auth/session` 等缺 `Cache-Control: no-store` | `admin/routes.ts:68-75`；`companies/service.ts:231-235,271-284`；仅部分路由设 no-store | P09/P35 |
| F-12 | **中** | 职责分离未强制：合并角色可自请自批（测试固化）；释放/延期审批不校验申请≠审批 | `orderConfirmation.test.ts:1716-1762`；`planService.ts:911-967`；`reservationService.ts:765-850` | P10/P12/P20/P21/P24/P29 |
| F-13 | **中** | `create-admin` 引导/恢复路径偏弱：环境变量密码、12 位策略、`--no-must-change`、无 2FA/受控恢复 | `auth/create-admin.ts:29-56,66-93`；`auth/routes.ts` 无 reset/recovery | P09/P10 |
| F-14 | **中** | 容器/网络/CI 加固不足：单网络、Caddy root、镜像/Actions 未按 digest/SHA 固定、CI 无依赖/密钥/SAST/头检查 | `docker-compose.yml:3-148`；`Dockerfile.web:22`；`.github/workflows/ci.yml:11-152`；`scripts/v1/uat.compose.yml:5-28` | P37/P40 |
| F-15 | **低-中** | 超限 JSON/图片返回 500 而非 413 且记录未处理错误；`/api/ready` 公开；无 request-id 关联 | 探针见 §4.4；`app.ts:39,56-68,95-126`；`catalog/routes.ts:210-213` | P35/P37 |

> 补充低风险观察（不单独编号）：库存导入 `commitImport` 未校验预览批次创建人（`inventory/service.ts:800-835`）；`/api/health` 暴露 uptime；`deploy/docker-compose.production.example.yml` 与 `deploy/docker-compose.production.yml` 并存造成漂移；恢复码在制品 60 bit 熵（`security/recoveryCodes.ts:8-17`）。

### 0.3 使用方式

- **实现者**：实现 P09–P37 前先读 §3 对应准入门禁与 §6 十条不变量；每条实现任务在 PR/任务回报中声明满足的 `I-xx` 与 `TC-xx`。
- **QA**：以 §5.4 最低测试集合作为 RC 安全验收必跑项；§3 的测试用例是各阶段安全测试的最小集，不是上限。
- **Security（后续）**：在 P09/P33–P37 合并后按 §5 做独立渗透式审核与负向测试，输出 `docs/v1/SECURITY_REVIEW.md`；本文件随后续实现迭代增补，不删除历史发现。

---

## 1. 资产、数据分类与信任边界

### 1.1 资产清单

| ID | 资产 | 数据/载体 | 主要位置 | 安全目标 |
|---|---|---|---|---|
| A-01 | 客户账户、企业档案、归属、品牌授权 | `customer_companies`、`customer_users`、`brand_grants`、`sales_assignment_history` | PG 业务库；`apps/api/src/companies/*` | 机密性、完整性、租户隔离 |
| A-02 | 内部账户、角色、权限、授权历史 | `internal_users`、`roles`、`permissions`、`internal_user_roles`、`internal_user_permissions`、`access_change_history` | PG；`apps/api/src/auth/*`、`admin/*` | 完整性、最小权限、不可越权 |
| A-03 | 会话、登录失败、2FA、恢复码、step-up | `auth_sessions`、`login_attempts`、`mfa_enrollments`、`mfa_recovery_codes`、`step_up_challenges` | PG；`apps/api/src/auth/*`、`security/*` | 机密性、不可重放、不可伪造 |
| A-04 | 订单、方案、接受、审批、确认、最终行、幂等 | `orders`、`order_items`、`order_plans`、`order_plan_lines`、`order_price_approvals`、`order_plan_acceptances`、`order_confirmations`、`order_final_lines`、`order_action_idempotency`、`buyer_confirmation_authorizations` | PG；`apps/api/src/orders/*` | 完整性、可追溯、金额权威 |
| A-05 | 库存、预留、流水、盘点、冻结、导入 | `inventory_balances`、`inventory_movements`、`order_reservations`、`order_reservation_lines`、`order_reservation_ledger`、`inventory_import_batches/rows/commit_results`、`inventory_discrepancies`、`inventory_sku_freezes` | PG；`inventory/*`、`orders/reservationService.ts` | 完整性、并发正确性、不可超卖 |
| A-06 | 商品目录与价格主数据 | `products`、`product_skus`、`product_images`、`series_definitions`、`feature_tags`、`product_import_*`、`catalog_change_events`、`floor_price_history`（WIP） | PG；`catalog/*` | 完整性、草稿/发布边界、价格审批 |
| A-07 | 媒体文件 | `media_data` 卷（`product_images.storage_key` 指向的文件） | 容器卷 `/app/media`；`media/storage.ts` | 可用性、访问控制、无恶意内容 |
| A-08 | 审计与业务证据 | `audit_logs`、`order_status_history`、`order_confirmations`、`order_reservation_ledger`、财务/履约/售后台账（P18+） | PG；`audit/audit.ts` | 不可抵赖、完整性、长期可检索 |
| A-09 | 通知与外部通道凭据 | `order_notifications`、`domain_outbox`（WIP）、`notifications/*`、Webhook/Bot/WS/SMTP 配置（P33+） | PG + 外部企业微信/邮件/WS | 最小披露、密钥机密性、可用性 |
| A-10 | 导出、附件、单据 | 财务/经营导出（P23/P30）、付款凭证/售后附件（P18/P28）、PI/CI/PL（P26） | 未来：PG + 媒体/对象存储 + 下载端点 | 鉴权下载、防越权、防公式注入、防泄露 |
| A-11 | 备份、恢复包与密钥 | DB dump、媒体 tar、配置/密钥引用、离线加密密钥、Caddy 证书 | 主机 `./backups`、异地目标、密钥保管处 | 机密性、完整性、可恢复性 |
| A-12 | 基础设施与密钥 | 主机、Docker daemon、DB owner/运行时角色、`SECURITY_ENCRYPTION_KEY`、`POSTGRES_PASSWORD`、`RUNTIME_DB_PASSWORD`、Caddy CA、CI secrets | 主机/环境变量/密钥保管处 | 最小权限、隔离、不可泄露 |
| A-13 | 业务规则与状态机 | 冻结规则、验收矩阵、迁移校验和、发布清单 | 仓库 `docs/`、`apps/api/migrations/`、CI | 完整性与可追溯 |

### 1.2 数据分类

| 级别 | 定义 | 示例 | 处理要求 |
|---|---|---|---|
| **C4 机密/凭据** | 泄露可直接导致接管、伪造或不可逆损失 | 密码哈希、TOTP secret、恢复码明文/哈希、会话/CSRF/step-up 令牌、`SECURITY_ENCRYPTION_KEY`、DB/备份/外部通道/Bot/SMTP 密钥、备份加密密钥、证书私钥、`.env` | 绝不入日志/审计/响应/URL/客户端存储/明文备份；加密静态存储；最小可见；密钥与数据分离；泄露即轮换 |
| **C3 机密商业** | 泄露损害客户、定价、财务或竞争地位 | 客户名称/联系人/订单/报价/方案/审批/预留/财务流水/退款/业绩、内部备注、审计明细、导出文件、售后、单据 | 服务端按租户/归属/权限实时授权；`no-store`；仅必要字段返回；导出/下载鉴权与审计；外部群仅最小摘要 |
| **C2 内部** | 仅内部人员可见 | 内部账号邮箱/角色、草稿商品、未发布媒体、库存数量/成本（如有）、仓库编码、通知 outbox、管理配置（脱敏） | 内部认证 + 权限；按需最小化；不进入客户响应/公开群；变更审计 |
| **C1 受限公开（需登录）** | 登录后可见的目录与订单状态 | 已发布商品目录、授权品牌图片、客户本企业订单公开字段、公开单据 | 仍需登录与品牌/企业校验；不得匿名公开；缓存策略谨慎 |
| **C0 公开** | 无敏感信息 | 登录页静态资源、健康探针（最小化） | 不暴露版本/内部拓扑/错误细节 |

> 当前系统**不收集**客户邮箱/电话/街道地址（`orders/validation.ts:98+` 隐私过滤）；若未来为通知/物流收集，须升级为 C3+ 并补充隐私政策、保留期限与导出/删除流程。

### 1.3 信任边界与攻击面

| 边界 | 两侧 | 进入数据 | 现有控制 | 主要风险 |
|---|---|---|---|---|
| **TB-1 公网浏览器 ↔ Caddy（80/443）** | 不可信互联网 ↔ 生产边缘 | 全部 HTTP(S) 请求、Cookie、上传字节 | Caddy TLS；生产配置 HSTS/CSP/权限策略；仅暴露 80/443；API/PG 不映射主机端口 | 认证绕过、CSRF/XSS、暴力破解、上传与 DoS、CSP 缺失、错误配置回退 Mock |
| **TB-2 Caddy ↔ API（`web:80` → `api:4000`）** | 边缘代理 ↔ 应用 | `X-Forwarded-For/Proto`、Cookie、JSON/二进制 | `TRUST_PROXY` 可配；当前生产在制品设为 1；API 校验会话与 CSRF | 代理头伪造/clients IP 坍缩、缓存、请求走私、超限体 |
| **TB-3 API ↔ PG（runtime role）** | 应用 ↔ 数据库 | SQL（参数化）、事务 | 专用 `aoking_runtime`（无 DDL/无 audit 改删/列级授权/bin 桥函数）；owner 仅迁移；advisory lock + checksum | 误配 owner、SQLi、越权函数调用、迁移漂移、连接耗尽 |
| **TB-4 API ↔ 媒体卷** | 应用 ↔ 文件系统 | 上传字节、读取文件 | magic-byte 校验、类型/4MB 限制、随机 UUID 键、`STORAGE_KEY` 正则、0600、认证读取、nosniff/no-store | 恶意文件/多态、路径穿越、IDOR、磁盘耗尽、EXIF 隐私 |
| **TB-5 API ↔ 外部通道（P33/P34，未来）** | 应用 ↔ 企业微信/邮件/WS/监控 | 出站请求；未来可能入站回调 | **当前无出站/入站代码**；WIP 仅 outbox 设计 | SSRF、密钥外泄、群消息泄露 C3、入站命令执行、通道失败阻断业务 |
| **TB-6 备份服务 ↔ DB/媒体/异地** | 备份容器 ↔ 数据与备份目的地 | DB dump、媒体 tar、配置、加密包 | 现为本地明文 dump + owner 凭据；WIP 加密脚本未接入 | 明文/未异地、凭据过宽、篡改/删除、恢复不可验证、密钥与备份同处 |
| **TB-7 CI/GitHub ↔ 镜像/密钥** | 代码仓 ↔ 构建与部署 | 源码、依赖、Actions、测试凭据、发布清单 | `contents: read`、无仓库密钥、测试凭据为临时/占位；`.dockerignore` 排除 `.env*` | 供应链（tag 未固定）、依赖漏洞、密钥扫描缺失、误用生产 secret、自动发布 |
| **TB-8 管理员/运维 ↔ 特权操作** | 人类/脚本 ↔ 引导、恢复、维护、CLI | `create-admin`、`db-restore.sh`、`media-restore.sh`、迁移、备份密钥 | CLI 显式参数/确认串、0600 密钥文件、媒体恢复校验+回滚、迁移校验 | 无审批/维护模式、无审计、误恢复覆盖交易、环境变量泄露密码、无 2FA 引导 |
| **TB-9 staging ↔ 生产** | 测试/预发 ↔ 生产 | 数据、卷、密钥、端口、域名 | 文档要求独立 Compose project/卷/端口；UAT/CI 用隔离项目 | 同主机 cookie/卷/端口串用、用测试数据/弱口令上生产、误 `down -v` |
| **TB-10 客户/内部浏览器 ↔ 深链接、导出、附件（未来）** | 链接/文件 ↔ 接收者 | URL、下载流、导出文件 | 现有媒体与订单接口已按会话鉴权；未来导出/附件/深链接尚无 | 令牌泄露、IDOR、越权下载、缓存/代理泄露、公式注入、转交后旧链接仍可访问 |

### 1.4 威胁主体与假设

- **主体**：匿名互联网攻击者/扫描器；恶意或被盗客户账号；跨租户客户；低权限内部人员（`sales`、`auditor`、`sales_writer`）；离职/被转交的销售或客户；被攻陷的内部管理员会话；恶意/被策反管理员（内部威胁）；供应链攻击者（npm、GitHub Actions、基础镜像）；主机/备份介质窃取者；配置失误的运维人员；未来外部通道对手（伪造回调、诱导 SSRF、群成员窥屏）。
- **假设**：
  1. 公网仅暴露 Caddy 80/443（生产）；PG/API 端口不发布；TLS 由 Caddy 终止并校验证书；Caddy 是唯一可信反代跳数。
  2. 生产为单机 Compose 起步（2 vCPU/4 GB），无 WAF、无外部 SIEM（Owner/环境门禁）；因此应用层与数据库层控制必须自足。
  3. 真实外部凭据（企业微信、邮件、备份目的地、监控、域名）尚不具备，相关能力默认关闭并显式标注，不得以测试桩宣称验收。
  4. 8087/8088 为既有环境，只读保护；所有破坏性测试使用独立项目/端口/卷，绝不 `down -v` 生产卷。
  5. 所有权限、库存、金额、状态最终以 PG 事务内事实为准；前端隐藏只影响体验，不是安全边界。

---

## 2. 威胁清单与现有控制（STRIDE 等效）

> 说明：`S` 伪造、`T` 篡改、`R` 抵赖、`I` 信息泄露、`D` 拒绝服务、`E` 权限提升。每行给出「现状（证据）→ 缺口 → 目标控制 → 规则/AT → 优先级」。`F-xx` 指向 §4 发现；`G-x` 指向 §3 门禁。优先级：**阻断**（RC/生产前必须关闭）、**高**（上线前必须缓解并有测试）、**中**（V1 关闭前完成或有补偿）、**低**（加固项）。

### 2.1 认证、会话与密码（S/T/E/D）

| ID | 威胁场景 | 现状与代码证据 | 缺口 | 目标控制 | 规则/AT | 优先级 |
|---|---|---|---|---|---|---|
| A-01 (S/T) | 撞库、密码喷洒、分布式暴力破解；账号枚举 | `auth/service.ts:147-232` 同错误 `invalid_credentials`、dummy hash、username+IP 锁定；`loginAttempts.ts:10-14`；`authRbac.test.ts:800-813` 仅测同 IP 5 次 401→429；无默认/种子口令（`verify-compose.sh`/迁移核对） | 仅按 `username+IP`；无按 IP/账号全局阈值、无退避；`login_attempts` 无清理可被随机用户名撑爆；未认证 scrypt 可 CPU DoS；反代后 IP 坍缩（F-06/F-07） | 边缘 + 应用双层限流；IP/账号/全局三键；指数退避与上限；失败/锁定审计；`login_attempts` TTL 清理；统一错误与时延；分布式测试 | R08 §9、AT42/AT44 | **高**（F-06/F-07） |
| A-02 (S/T) | 密码策略弱；12/15 位与弱密码规则不满足 | `password.ts:56-73` 仅 ≥12 + 字母 + 数字 + 不含完整 username；探针 `Password1234`、`aaaaaaaaaaaa1` 均通过；`create-admin.ts:55` 同策略；`generateInitialPassword` 16 位（`:78-94`） | 未按 2FA 状态区分 12/15；无弱密码库/模式/重复/邮箱本地部分；无密码历史；无策略版本 | P09 统一策略：2FA 启用/未启用区 12/15；弱口令库/模式；用户名/邮箱/产品词；≤128；在创建、首登、改密、重置、恢复全路径执行；测试样本集 | R08-Q02、AT41 | **阻断**（F-01） |
| A-03 (S/E) | 内部未强制 2FA/可绕过；TOTP 重放；恢复码双花；2FA secret 泄露 | 基线无 MFA 表/路由/中间件（`migrations/001–009`、`auth/routes.ts:24-100`、`app.ts:70-87`）；WIP `security/{totp,mfaSecret,recoveryCodes,stepUp}.ts` 与 `migrations/011:31-178` 未接入；迁移注释 `migrations/011:68-78` 提示旧会话 `mfa_pending=false` | 未接入：登录/会话/路由门禁、加密键注入、provisioner 授权、测试；旧会话/迁移账号可能绕过；恢复码 60 bit 熵；无管理员重置/受控恢复 | P09：内部强制、客户自愿；未完成 MFA 的会话仅认证端点；TOTP `last_used_step` 原子防重放；恢复码哈希+一次性原子消费；secret AES-256-GCM + AAD；`SECURITY_ENCRYPTION_KEY` fail-closed；旧会话强制失效/重验；测试见 §3.1 | R08-Q01/Q05、R09-Q14、AT41/AT42 | **阻断**（F-01） |
| A-04 (S/T) | 会话固定/续期不当；idle/absolute 不准确；轮询续命 | `session.ts:72-106` 新随机 256-bit 令牌；`:164-174` 过期/停用检查；`:176-186` **每次认证请求都更新 idle**；`:223-238` HttpOnly+Secure(可配)+SameSite=Lax；`RealAuthGate.tsx:65-80` 仅挂载时 `getSession`；`env.ts:93-100`；`authRbac.test.ts:777-798` 固化内部 2h | 内部 idle 默认 2h（应 30m）；任意 GET/未来心跳/通知轮询都会续期；应用时钟判过期 vs DB 时钟（`access.ts:76-82`）；无 `__Host-`/Strict；未强制会话数上限；敏感变更撤会话未全覆盖（角色/2FA 重置为未来） | P09：内部 30m/12h、客户 24h/30d；仅真实用户活动续期（背景/轮询/心跳不续）；DB 时钟权威；停用/改密/2FA 重置/敏感权限变更撤旧会话；Cookie `__Host-`+Secure+HttpOnly+Strict/Lax；会话管理/设备列表；测试见 §3.1 | R08-Q03/Q05、AT42 | **阻断**（F-02）/ **中**（F-10） |
| A-05 (T/E) | 改密/重置后旧会话复活；并发登录/改密竞态；被停用账号继续访问 | `service.ts:109-137,201-231,254-335` 事务+行锁+哈希复验+撤销全部旧会话+新会话原子；`passwordConcurrency.test.ts` 33 例真实并发/故障注入；`companies/service.ts:455-460,497-507` 停用撤会话；`access.ts:35-100` 事务内会话/权限复验 | 2FA 重置、角色/权限敏感变更的撤销尚未实现；密码重置端点缺失；管理员重置/恢复流程未实现 | 保留现有原子性；P09/P10 统一 `revokeSessions` 原因与审计；2FA/权限/恢复重置同事务撤会话；测试覆盖并发与回滚 | R08-Q02/Q05、R09-Q14、AT42/AT-AUTH-01 | 高（延续修复+门禁） |
| A-06 (E) | 引导/恢复路径被利用（默认口令、固定管理员、环境变量泄露） | `create-admin.ts:29-56` 支持 `ADMIN_PASSWORD` 或 `--password-stdin`；`--no-must-change`；12 位策略；无 2FA 引导；无 reset/recovery 路由（`auth/routes.ts`）；`seed-dev.ts:12-17` 生产拒绝；`.env.example` 占位符 | 环境变量传密可被进程/CI 泄露；12 位；无管理员恢复流程（R09-Q14）；无创建来源审计/限速 | P09/P10：生产仅 `--password-stdin`/交互随机；15+ 弱口令检查；首管理员强制改密+2FA；受控恢复=身份核验+撤销旧会话+强制重绑+审计+通知；禁止邮件直解锁；测试见 §3.1 | R08-Q02/Q05、R09-Q14、AT41/AT42 | **中**（F-13） |
| A-07 (T) | CSRF / 登录 CSRF / 跨站状态变更 | `http/csrf.ts:29-51` 双提交 + 自定义头 `X-CSRF-Token`；全部不安全路由挂载（auth/cart/catalog/inventory/orders/approvals/sales/admin，见 §2.2）；无 CORS；`authRbac.test.ts:297-330,389-...`；`orderConfirmation.test.ts:819` | 令牌不被服务端校验/不绑定会话；任意 ≥32 字符 cookie 被接受；登录/登出不轮换；无 Origin/Sec-Fetch-Site；`SameSite=Lax` 非 Strict；无 `__Host-` | P09/P35：`HMAC(sessionId/secret)` 或服务端记录；登录/提权/轮换时重签；Origin/Sec-Fetch-Site 校验；`__Host-` + Secure；跨站/重放/旧会话测试 | R08 §9、AT44 | **中**（F-10） |
| A-08 (I/D) | 会话令牌/密码/2FA 凭据泄露到日志、响应、缓存 | Cookie HttpOnly；无请求日志；错误仅 `error.name`（`app.ts:122`）；`audit.ts` 不写密码（现有调用核对）；响应不含 `password_hash`（测试）；**但**临时密码响应无 no-store（F-11） | 管理员/认证 GET 未统一 `no-store`；未来 2FA/step-up/恢复码端点的响应/日志/审计脱敏无集中层；无 XSS→Cookie 之外的令牌外泄面（HttpOnly 缓解） | 统一 `Cache-Control: no-store`；集中日志/审计脱敏；禁止 token/secret 入 URL；CSP；测试 grep 响应/日志/审计 | R08 §9、AT41/AT43/AT44 | **中**（F-11） |

### 2.2 CSRF、CORS、响应头与浏览器边界（S/T/I）

| ID | 威胁场景 | 现状与代码证据 | 缺口 | 目标控制 | 规则/AT | 优先级 |
|---|---|---|---|---|---|---|
| B-01 (T) | CSRF 覆盖遗漏；GET 产生副作用 | 所有不安全路由均挂 `requireCsrfForUnsafeMethods`/`requireCsrf`：`auth/routes.ts:34-97`、`admin/routes.ts:72-75`、`cart/routes.ts:14-18`（`:17`）、`catalog/routes.ts:49-52`、`inventory/routes.ts:28-31`、`orders/routes.ts:53-57,144-148,239-243`、`approvalRoutes.ts:36-39`、`sales/routes.ts:19-24`；`companies`/`media` 仅 GET；未发现写操作 GET；`csrf.ts:53-68` 覆盖 POST/PUT/PATCH/DELETE；登录也强制 CSRF | 令牌不绑定会话/可被预置（F-10）；无 Origin 检查；CSRF cookie 与 UAT 多端口共享（`scripts/v1/UAT.Caddyfile:6-14` 用命名空间绕过，说明同主机 cookie 串用风险） | 维持全覆盖；改为会话绑定/签名令牌；轮换；`__Host-`+Secure；Origin/Sec-Fetch-Site 校验；每个新路由必须走统一中间件并对全部不安全方法做测试 | R08 §9、AT44 | **中**（F-10） |
| B-02 (I) | CORS 误配导致跨源读取 | 仓库无 CORS 中间件、无 `Access-Control-Allow-*`（grep 无）；前端同源 `/api`（`vite.config.ts:7-14` 仅开发代理） | 无显式 CORS 策略文档；未来若加需最小化；无 `Cross-Origin-Resource-Policy`/COOP | 明确禁止通配 CORS；仅同源；生产不开放跨源；如需可信来源白名单+凭据+Origin 校验；安全头补齐 | R08 §9、AT44 | 低-中 |
| B-03 (I/T) | XSS/点击劫持/降级；CSP 缺失 | API 固定头仅 `X-Content-Type-Options`/`Referrer-Policy`/`X-Frame-Options`（`app.ts:40-45`）；旧 `deploy/Caddyfile:14-18` 同；旧生产 `deploy/Caddyfile.production.example:16-21` 有 HSTS 无 CSP；**新在制品** `deploy/Caddyfile.production:17-25` 加 HSTS/CSP/Permissions-Policy/`-Server`，但 CSP `connect-src 'self' wss:` 过宽；无 CSP/头回归测试；探针确认 `/api/health` 无 CSP/HSTS/Permissions-Policy | API 与旧配置缺 CSP；新旧两套生产配置并存；CSP `'unsafe-inline'` 样式必要但需记录；无 COOP/`frame-ancestors` 已在 CSP；无自动化头校验 | P35/P37：统一唯一生产 Caddy/Compose；CSP（`default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`）；HSTS 预加载评估；Permissions-Policy；API 也下发基础头；头级测试 + 浏览器控制台零 CSP 违例 | R08 §9、AT44/AT45 | **高**（F-08） |
| B-04 (I) | 敏感响应被浏览器/代理缓存 | 仅 cart/customer catalog/orders/approvals 设 `Cache-Control: no-store`（`cart/routes.ts:19-23`、`catalog/routes.ts:342-345`、`orders/routes.ts:58-61,149-152,244-247`、`approvalRoutes.ts:40-43`）；`admin/routes.ts`、`auth/routes.ts`、`companies/routes.ts` 未设；临时密码在 POST 响应体（`companies/service.ts:231-235`） | 缺统一认证响应 no-store；临时密码/审计/列表可被缓存；无 `Pragma`/`Expires` 兼容 | 全局 `/api` 认证响应 `Cache-Control: no-store`；临时密码响应额外 no-store + 仅一次展示；反向代理不缓存；测试头 | R08 §9、AT44 | **中**（F-11） |
| B-05 (T/I) | 静态资源/源映射泄露内部信息 | `index.html` 无内联脚本；`src` 无 `dangerouslySetInnerHTML`/`innerHTML`/`eval`（grep 核对）；Vite 生产构建；`Dockerfile.web` 仅复制 `dist`；无 source map 配置检查 | 未显式禁止生产 sourcemap；未校验 `dist` 不含测试/演示数据；CSP 的 `unsafe-inline` 仅样式；演示模式产物隔离依赖 `VITE_DEPLOYMENT_ENV`（WIP） | 生产构建关闭 sourcemap 或限制访问；`verify-build-assets` 增加无演示管理员/无 sourcemap/无密钥扫描；真实浏览器零 CSP 违例 | R08 §9、AT44/AT45 | 中 |

### 2.3 RBAC、租户隔离、IDOR 与审批（S/E/I）

| ID | 威胁场景 | 现状与代码证据 | 缺口 | 目标控制 | 规则/AT | 优先级 |
|---|---|---|---|---|---|---|
| C-01 (E) | 垂直越权（低权限调用管理端/审批/库存写/审计） | 路由级 `requirePermission`：`admin/routes.ts`（companies/accounts/brands/audit/confirmers）、`inventory/routes.ts:35,151`、`catalog/routes.ts:54-55`、`orders/approvalRoutes.ts:56,73,81,96,111`、`sales/routes.ts:42`；内部读取权限再校验：`orders/service.ts:824-886`、`approvalService.ts:26-33`、`companies/service.ts:359-408`；`app.ts:70-87` 挂载顺序核对无绕过；`auth/session.ts:300-331`；`access.ts:35-100` 事务内复验 | 角色模型仍在演进（无 P10 员工账户/权限管理）；`business_admin` 仅审批权，需 P10 增加经理读全单与数据范围；`sales` 被 003 授予 `sales.write` 属兼容决策，需 P10 核对；无权限矩阵自动化测试（AT44 矩阵） | P10 权限矩阵与角色/权限管理（step-up+审计+撤会话）；保留实时权限与 `assertCurrentSession`；新增路由必须先声明权限；每个角色×端点矩阵测试（允许/拒绝/404） | R02、R08 §9、AT03/AT04/AT44 | 高（P10） |
| C-02 (I/E) | 水平越权/IDOR：跨企业订单、企业档案、购物车、媒体、附件、导出 | 客户订单查询/修改/取消/接受全部带 `company_id` 过滤：`orders/service.ts:443-471,546-706,713-814`、`planService.ts:697-712`；销售订单按当前归属：`service.ts:840-886`、`access.ts:115-157`；企业读取：`companies/service.ts:359-408`；购物车以会话企业为键：`cart/routes.ts:14-18`、`cart/service.ts:82-90`；媒体：`catalog/service.ts:1431-1467` + `visibility.ts:6-19`；预览需角色+权限：`catalog/service.ts:1385-1391`；外资源返回 404（`access.ts:145-147`、`companies/service.ts:394-396`）；测试：`authRbac.test.ts:324-330,372,535`、`catalogInventory.test.ts:529-536,842-890`、`orderConfirmation.test.ts:819,1050-1137` | P18–P31 的财务/履约/售后/导出/附件/深链接尚未实现，必须复用同一 scope；审批详情按审批权限读取全单（经理读全单为规格），但需 P10 明确数据范围；转交后通知/深链接重新鉴权尚未实现（P16） | P10/P11/P16/P26/P31：统一 `dataScope` 服务层；所有按 ID 访问先校验归属+权限；外资源 404；转交事务内撤旧访问/待发通知；导出/附件/深链接同一 scope；IDOR 矩阵测试 | R02/R07/R09、AT04/AT44 | 高（新域持续） |
| C-03 (E) | 伪造身份/权限：前端传 `userId`/`companyId`/`role`/`permission` 被信任 | 会话从 Cookie 令牌哈希查 DB；权限每请求实时加载（`session.ts:108-136,138-221`）；无 `X-User-Id` 类头；`setCustomerLocale` `expectedAccountId` 仅用于陈旧页校验（`service.ts:365-403`）；`assertCurrentSession` 事务内重查账号状态/会话/权限（`access.ts:35-100`） | 需保持「不接受客户端授权字段」；未来导出/批量接口不得例外；2FA/step-up 状态必须同样服务端判定 | 维持；新增接口做「客户端字段白名单」；对 role/permission/userId/companyId 入参做拒绝或忽略测试；`assertCurrentSession` 覆盖全部高风险写 | R02、AT44 | 高（持续不变量） |
| C-04 (T/E) | 审批越权/自批/篡改审批对象 | 审批路由权限严格：`approvalRoutes.ts:79-122` + `planService.ts:917-919` + `reservationService.ts:765-773` + `assertCurrentSession`；审批绑定 fingerprint/epoch/plan version（`planService.ts:392-409`、`confirmationService.ts:406-420`）；审批详情 `approvalService.ts:26-33,309-315`；**自请自批测试明确允许**（`orderConfirmation.test.ts:1716-1762`）；`create-admin.ts:41-48` 支持 admin+sales_writer | 无申请≠审批校验；无 SoD 矩阵；合并角色/`--sales-writer` 可造成职责重叠；R09-Q10「经理审批、独立库存人员执行」尚未实现；财务审批/冲销/退款为 P20/P21 | P10 定义角色/权限组合与 SoD；P12/P20/P21/P24/P29 强制：申请人与审批人分离或显式 Owner 批准例外；审批动作绑定 step-up（含 payload digest）；审计记录 requester/decider；SoD 测试 | R02/R05/R09、AT12/AT13/AT24/AT43 | **中-高**（F-12） |
| C-05 (I) | 响应字段泄露内部信息（内部备注/释放原因/审批人/成本/其他客户） | 客户 DTO 显式白名单：`companies/service.ts:56-79`、`orders/dto.ts:138-180,707-733,746-800`（客户历史仅客户可见事件原因；内部历史才含 actor/details）；释放原因/核验备注仅内部（`dto.ts:571-620` + 测试 `orderConfirmation.test.ts:2076`）；内部下单 DTO 才含公司/业务员；`getOrderApproval` 仅审批权限可读 | 仍需逐域审计新增 DTO；导出/通知/日志/错误中的字段需统一过滤；P23/P26/P30/P31 的财务/单据/经营字段敏感度更高 | 每个新 DTO 走 allowlist + 字段分类；客户/外部通道严禁 C3；测试断言敏感字段不出现于客户/外部响应（含错误与 deep link） | R05/R07/R09、AT18/AT36/AT44/AT-I18N | 高（持续） |
| C-06 (I) | 媒体/预览越权 | 客户需 `visibleProduct`（已发布 + 有效品牌授权 + 有 active SKU）且 `removed_at IS NULL`；内部需 `catalog.read`；预览需 `admin/business_admin` 角色 + `orders.manage_confirmers`；测试覆盖未发布/跨企业/预览 company 切换/撤权后 404（`catalogInventory.test.ts:529-536,842-890`） | 内部 `catalog.read`（sales/auditor 也持有）可按 UUID 取草稿图，属可接受但需确认；媒体无 EXIF 清除；未来客户附件/付款凭证/单据需全新私有存储与下载鉴权 | 保留现有；P04/P18/P26/P28 附件：私有存储+权限+订单/企业归属+一次性/短时下载+审计+防病毒/类型/大小+EXIF 清除；测试见 §5 | R08 §9、AT44 | 高（现有有效，新域门禁） |

### 2.4 订单、方案、金额与审批篡改（T/E/I）

| ID | 威胁场景 | 现状与代码证据 | 缺口 | 目标控制 | 规则/AT | 优先级 |
|---|---|---|---|---|---|---|
| D-01 (T) | 客户端伪造金额/单价/总额/数量/行小计 | 提交完全由服务端按 DB 基础价×数量计算：`orders/service.ts:291-295,332-387`；方案单价整数上限校验：`planValidation.ts:84-98`、`orders/service.ts:546-706`；确认按方案行重算 digest 与总额：`confirmationService.ts:327-346,564,676-748`；DB CHECK 约束（`migrations/005:72-114`、`007:85-134,276-298`）；金额上限 `validation.ts:5-13`；测试 `pricingIntegrity`/`zeroAmountOrder`/`orderConfirmation.test.ts` | P12–P15 统一价格引擎（阶梯/促销/底价/例外）尚未实现；届时必须保证所有价格来源服务端计算、客户端不可传总价、底价阻断与例外范围/期限/审批绑定；导出/单据金额需同源 | P12–P15：价格引擎单一实现；报价快照；任何价格变更（升/降）新 epoch+审批；底价例外仅最高管理员+范围/期限+step-up；确认/单据再次校验；金额 ISO 整数分；测试篡改/边界/溢出/审批绕过 | R04/R09-Q04/Q05、AT12/AT13/AT14/AT15 | 高（现有有效，新域门禁） |
| D-02 (T/E) | 绕过买方接受/撤销后重放/重授复活/其他账户接受 | 接受需当前 active authorization（`planService.ts:704-712`、`authorizationService.ts:444-465`）；接受绑定 plan version/digest/auth version（`planService.ts:748-829`、`confirmationService.ts:348-404`）；撤销失效待确认接受（`authorizationService.ts:280-313`）；重授新实例不复活旧接受（测试 `orderConfirmation.test.ts:1050-1137`）；重复/并发唯一索引（`migrations/007:172-196`）；幂等键绑定 authorization（`planService.ts:714-725`） | 需在 P10/P11 多确认账户/管理员代操作中保持；管理员代操作不得代买方接受；通知/深链接需重鉴权；多账户并发接受需测试 | P10/P11：保持授权实例与版本绑定；代操作仅限允许动作且不得代接受/绕过库存/金额；审计真实 actor+原因；并发/撤销/重授/IDOR 测试 | R09-Q02、4B-05、AT05/AT13/AT14 | 高（现有有效） |
| D-03 (T) | 数量修改冲掉审批要求/旧审批复用/新方案绕过审批 | 价格 epoch 仅价格变更递增；`requiresPriceApproval` 继承；待审批在价格变更时 SUPERSEDED；数量变更不递增 epoch 但需重新接受；`planService.ts:361-409,426-433`；确认重验 approval fingerprint/epoch（`confirmationService.ts:406-420`）；测试 `orderConfirmation.test.ts:490-600,1833-1938` | P12/P14 底价/促销叠加后需扩展 fingerprint 与审批规则；需确认审批绑定到具体请求/版本/金额（review 时核对）；需防「改回旧价复用旧审批」已有 epoch 处理 | 保持 epoch/fingerprint 语义；审批绑定 order+plan price state+request/version + step-up；数量变更失接受、不失待审批；确认重检；测试价格升/降/改回/数量变更/审批拒绝/重放 | R09-Q05、4B-05 §1.2/§2.6、AT13/AT14 | 高（现有有效，P12+扩展） |
| D-04 (T/R) | 幂等键重放/跨操作/跨 actor/不同 payload 返回错误结果或重复下单 | 订单提交幂等键 `(company,user,key)+payload_digest`（`migrations/005:120-128`、`service.ts:204-229`）；订单动作幂等 `(operation,actor,key)+digest+result`（`migrations/007:398-410`、`orders/idempotency.ts`）；取消/确认/方案/接受/审批/延期/释放/授权均带 key；库存导入 key 绑定 actor+payload+结果（`inventory/service.ts:515-570,800-835`）；并发测试 | 需在所有 P18–P31 写操作复用通用幂等（WIP `v1_action_idempotency`）；导出/下载/外部发送也需去重；需测试跨 actor 同 key 不冲突、payload 变更 409、结果回放不含过期状态 | 所有写操作 `operation+actor+key` 唯一 + payload digest + 存储原始结果；冲突 409；事务内一致性；审计；测试重放/篡改/跨 actor/并发 | R05/R08、AT01/AT15/AT22 | 高（现有有效，新域门禁） |
| D-05 (T) | 状态机/并发：重复确认、确认与撤权/停用竞态、取消已确认订单、非法状态迁移 | 全流程行锁+公司→产品/SKU→订单→库存锁序；`assertCurrentSession` 事务复验；状态检查；唯一索引/约束；`orderConfirmation.test.ts:683,1183,1256,1296,1480-1554,2226`；`impact.ts:298-437` 停用/下架/撤品牌对 pending 订单影响+确认 token | P18–P29 财务/履约/售后增加更多正交状态与并发；需扩展锁序与幂等；P11 逻辑删除；P24 出库/释放并发 | 维持锁序与事务内复验；新状态机用独立维度+事件（`migrations/011` 注释）；状态迁移白名单；并发/竞态/回滚测试；禁止通过旧路由绕过 | R05/R06/R09、4B-05、AT15/AT22/AT24/AT26 | 高（现有有效，新域门禁） |

### 2.5 库存预留、并发与幂等（T/E/D）

| ID | 威胁场景 | 现状与代码证据 | 缺口 | 目标控制 | 规则/AT | 优先级 |
|---|---|---|---|---|---|---|
| E-01 (T) | 超卖/重复预留/释放不幂等/直接改 `reserved` | 预留只经 `aoking_reserve_inventory` / `aoking_release_inventory` SECURITY DEFINER（`migrations/007:463-671`）；runtime 无 `reserved` 列 UPDATE 权（`provision-runtime-role.ts:120-127,227-230`）；函数校验 reservation/line/version/reserved/stock+账本唯一；`FOR SHARE` 产品/SKU、`FOR UPDATE` balance；确认事务；测试 `orderConfirmation.test.ts:683,2432,2606`（直接 SQL 拒写/双预留/未批准释放/PUBLIC EXECUTE 回收） | P24 实际出库/履约锁定、P29 更正、P07 盘亏冻结为未来写入方，必须同样走桥/约束/锁序；运行时角色对新表授权需同步（WIP 未更新 provisioner） | 继续「预留/释放仅桥函数」；所有库存变化写流水+版本；确定性锁序；DB CHECK `on_hand >= reserved + unsellable`；未来出库/更正用独立函数+唯一执行 ID+审批/step-up；直接 SQL 负向测试 | R05/R09-Q09/Q10/Q15、AT10/AT15/AT22/AT24/AT25/AT44 | 高（现有有效，新域门禁） |
| E-02 (T) | 库存导入/调整越权、过期预览、重复提交、below reserved、跨 actor | 预览/提交事务：`inventory/service.ts:800-956` 校验 version/on_hand/unsellable/reserved 快照、`checkBalance`、行锁、幂等结果；调整 `:336-410` 版本/`checkBalance`；仓库停用检查预留（`:120-160`）；导入 key 绑定创建人+payload（`:515-570`）；runtime 列级授权（`provision-runtime-role.ts:106-142`） | `commitImport` 未校验 `batch.created_by = auth.user.id`（`inventory/service.ts:800-835`）；导入行数 500、字段校验需持续；P07/P29 盘点差异/冻结/更正未实现 | 补提交人校验或明确共享批准语义；P07 盘亏差异+冻结+保留锁定；P29 审批/执行分离+step-up；库存调整记录完整前后值；测试跨 actor/并发/回滚 | R02-Q04/R09-Q09/Q10、AT10/AT17/AT44 | **中**（补充观察+新域） |
| E-03 (D) | 并发锁死/库存热点/扫描与任务风暴 | 锁序文档化（`access.ts:183-189`、`impact.ts:279-297`）；`index.ts:28-34` 单实例 60s 过期扫描（多实例安全靠行锁/唯一键）；批量导入限制 500 行；分页有限 | 无全局/按 IP 限流；P38 容量/压测未做；4GB 机器上重查询/导出/图片处理需限流与并行上限 | P38 压测与资源限制；导出/导入/图片并行限制；任务心跳+outbox lag 监控；DB 连接池/超时；仅高权限可触发扫描；测试负载/超时/取消 | R08-Q10、AT48 | 中（P38） |

### 2.6 文件上传、下载、媒体与导出（T/I/E）

| ID | 威胁场景 | 现状与代码证据 | 缺口 | 目标控制 | 规则/AT | 优先级 |
|---|---|---|---|---|---|---|
| G-01 (T) | 恶意图片/多态文件/超限/伪装 MIME/路径穿越/公开访问 | 上传：`rawImage` 5MB（`catalog/routes.ts:210-237`）；`storage.ts:26-63` magic-byte + 声明 MIME 匹配 + 4MB + 空文件；白名单 JPEG/PNG/WebP（无 SVG/HTML）；随机 UUID 键（`:71`）；临时文件+rename（`:73-76`）；`0600`；读路径 `STORAGE_KEY` 正则（`:90-99`）；仅认证 GET（`media/routes.ts:11-24`）；`nosniff`、`private, no-store`、inline；`uploadProductImage` 仅 `catalog.manage`（`catalog/routes.ts:215-237`）；失败清理（`catalog/service.ts:841-844`） | 未独立 `media.write` 权限（P06）；无 EXIF 清除、无图片解码重编码（多态/解析器攻击面）；上传无限流；无杀毒（图片风险低）；未来客户附件/付款凭证/单据完全不同风险 | P04/P05/P06/P18/P26/P28：保留现有图片控制；附件独立权限+私有存储+鉴权下载+类型/大小/魔数/文件名安全+内容处置+短时链接/审计+（必要时）病毒扫描/重编码；速率限制；测试见 §5 | R08 §9、R02-Q03、AT06/AT44 | 高（现有图片有效；附件门禁） |
| G-02 (I/E) | 下载/媒体越权、已删除/未发布/撤权后仍可访问 | `getMediaForAuth`（`catalog/service.ts:1431-1467`）+ `visibleProduct`（`visibility.ts:16-19`）；已删图 404；预览需角色+权限+active 公司；测试覆盖未发布/跨公司/撤权（`catalogInventory.test.ts:529-536`）；订单/媒体响应 no-store | `getMediaForAuth` 返回内部 `removed` 字段但查询已过滤；未来附件/单据/导出/深链接无实现；发票/装箱单等可能含 C3，需短时签名/代下载 | P18/P23/P26/P27/P30/P31：下载统一 `authorizeDownload`（会话+权限+租户/归属+对象状态）；一次性/短时令牌绑定用户/对象/动作；禁止可猜测 URL；审计下载；缓存禁存；删除/归档后拒绝 | R08 §9、R05-Q10/R06-Q06、AT29/AT36/AT44 | 高（现有有效；新域门禁） |
| G-03 (T) | 导出/CSV/XLSX 公式注入、列泄露、跨租户、DoS、文件被缓存 | **未实现**（P23/P30/P31/P36）；现有前端 `read-excel-file` 仅客户端解析；库存导入为 JSON 行（`inventory/routes.ts:115-137`） | 尚无导出端点与模板；需防 `=,+,-,@` 公式注入、CSV 转义、内部列（成本/内部备注/核查）泄漏、范围越权、超大导出、文件名注入、代理缓存、审计缺失；P05/P07 Excel 导入需防 zip bomb/行数/公式/宏/类型 | P23/P30/P31/P36：导出=权限+范围+列白名单+公式注入中和+流式/限大小+`Content-Disposition: attachment`+no-store+审计+一次性/短时下载；Excel 导入=服务端解析或严格校验+行/大小/公式禁用+错误行列；测试见 §5 | R05-Q10/R07-Q10/R08、AT36/AT44 | 高（P23/P30/P36） |
| G-04 (T) | 上传/导入表单绕过（P05/P07） | 当前仅 JSON 行导入与图片；`inventory` 预览 500 行（`inventory/service.ts:12,616`）；重复预览幂等；导入不执行公式 | P05 产品 Excel/CSV、P07 库存 Excel、P04 批量图片尚未实现；解析、大小、字段权限（价格独立授权）、草稿/发布边界、原子提交、版本并发均需设计 | P04/P05/P07：服务端或受控解析；限制行/大小/解压；拒绝公式执行/宏/外部链接；字段级权限（改价需价格权）；发布状态保持规则；预览存服务端+提交重验+幂等；错误行列可诊断不泄露他人数据；测试见 §5 | R02/R03/R09-Q07、AT06/AT07/AT10/AT48 | 高（P04/P05/P07） |

### 2.7 XSS、SQLi、SSRF、路径与输入安全（T/I/E）

| ID | 威胁场景 | 现状与代码证据 | 缺口 | 目标控制 | 规则/AT | 优先级 |
|---|---|---|---|---|---|---|
| H-01 (T) | XSS（存储/反射/DOM/上传） | `src` 无 `dangerouslySetInnerHTML`/`innerHTML`/`eval`/`new Function`（grep 核对）；React 默认转义；API 返回 JSON；客户自由文本（shipping requirements、reason 等）由 React 文本渲染；图片类型白名单无 SVG；CSP 在制品；测试 `authRbac`/E2E 未见 XSS sink | 无 CSP（F-08）；无自动化 XSS 注入测试（恶意脚本在备注/商品标题/公司名/收货要求/通知/导出/文件名）；未来 webhook 群消息/邮件模板可能引入模板注入；`style` 内联需 CSP 兼容 | P35/P37：CSP + 无 raw HTML + 严格输出编码（React/导出/邮件模板/日志）；对所有用户可控字段做 XSS 载荷回归；禁止 `dangerouslySetInnerHTML`（CI grep/ESLint 规则）；上传无 HTML/SVG；邮件模板变量转义 | R08 §9、AT44 | 高（F-08 + 新域） |
| H-02 (T) | SQL 注入（查询/排序/过滤/动态表名/迁移） | 参数化查询为主；动态片段仅常量或 `$n` 占位（`catalog/service.ts:1245-1280`、`inventory/service.ts:240-256`、`orders/impact.ts:53-86`、`orders/dto.ts:735-742` 的 table 仅两个常量字面量）；数字参数校验（`orders/routes.ts:31-37`、`admin/routes.ts:221-222`）；迁移校验和+只追加（`db/migrate.ts:70-117`）；`provision-runtime-role.ts` 标识符白名单+引号 | 新查询（P18–P38）易引入拼接；运行时若误配 owner 权限面变大（F-09）；未做自动化 SQLi payload 回归 | 维持参数化与输入白名单；禁止字符串拼接用户输入/排序字段白名单；新查询必须 code review + SQLi 测试；runtime 角色断言；迁移 checksum 保留 | R08 §9、AT44 | 高（现有有效；持续） |
| H-03 (T/I) | SSRF（Webhook/邮件/图片 URL 拉取/外部探活） | **当前无出站 URL 拉取/Webhook/WS 代码**（grep 无 `fetch`/`axios`/undici 于 API；仅前端 fetch 同源）；`index.ts` 无外部调用；`notifications.ts` 仅 outbox | P33/P34 将引入出站；必须防 host/端口/协议/IP/重定向/DNS rebinding/云元数据/内网；测试桩与真实租户隔离；禁止用户可控 URL | P33/P34：见 §3.2；仅批准的企业微信 host 白名单+服务端构造 URL；HTTPS；禁重定向/逐跳校验；DNS 解析后 IP 分类校验；出站超时/大小/日志脱敏；egress 限制；测试 SSRF 载荷与内网监听器 | R08 §11、R09-S01、AT39/AT40 | 高（P33/P34） |
| H-04 (T) | 路径穿越/命令注入/反序列化/原型污染 | 媒体键正则+UUID（`storage.ts:16,86,91`）；恢复脚本校验 tar 成员相对路径/无反斜杠/无 `..`/仅普通文件（`scripts/media-restore.sh:50-91`）；无 shell 拼接用户输入（`scripts/db-restore.sh` 使用数组参数；`media-restore.sh` 用 `sh -c` 但参数为受控 env/固定模板）；JSON 解析有限大小 | `media-restore.sh` 中 `BACKUP_NAME` 插入 `sh -c` 单引号字符串（操作员受控，低）；`db-restore.sh` 以 `-e PGPASSWORD` 传参（进程可见，低）；未来文件名/导出名/模板名需白名单；恢复脚本仅靠环境变量确认 | 保持随机键/正则/无用户文件名；脚本参数数组化或严格白名单；恢复/导出文件名清洗；tar 校验保留；未来模板/文件名路径校验；测试穿越/特殊字符 | R08 §9、AT44/AT46 | 中 |

### 2.8 日志、审计、密钥与隐私（R/I/T）

| ID | 威胁场景 | 现状与代码证据 | 缺口 | 目标控制 | 规则/AT | 优先级 |
|---|---|---|---|---|---|---|
| J-01 (R/T) | 审计被篡改/删除/不可追溯；关键操作无审计；审计含敏感字段 | `audit_logs` 仅 runtime `INSERT/SELECT`（`provision-runtime-role.ts:93-104`）；`audit.ts:19-35` 写 actor/action/target/details；登录成功/改密/下单/确认/方案/审批/库存/媒体/权限等写审计（grep action 清单）；失败/锁定/越权未写；无请求来源/角色/前后值/审批引用/step-up 引用；无集中脱敏；无 365d 归档/关键证据独立保留；日志仅 `console.error` 错误名 | 字段不完整（R08 §9 要求 actor/role、target、前后值、reason、timestamp、request、approval、来源）；无失败登录审计；无归档/加密/检索/恢复；无防篡改（trigger/哈希链/对象锁）；无隐私删除受控流程；运营者/owner 仍可改 audit（无 DB 触发限制） | P35/P36：见 §3.4；append-only（runtime 无改删 + DB 触发器/权限收紧）；统一审计 writer（结构化+集中脱敏+request id+来源+step-up/审批引用+DB 时钟）；关键证据独立保留；365d 后 AES-256-GCM 加密归档+清单+检索+恢复演练；隐私删除独立审批/审计；测试篡改/脱敏/边界/恢复 | R08-Q07/Q13、AT43/AT47/AT44 | **阻断**（F-04） |
| J-02 (I) | 密钥/凭据泄露到代码、日志、响应、备份、CI | 仓库无高置信密钥（`git grep` 私钥/AWS/GitHub/Slack 模式无命中）；仅跟踪 `.env.example`（占位符）；`.gitignore`/`.dockerignore` 排除 `.env*`；`create-admin` 不打印密码；`provision-runtime-role` 打印用户名/库名不打印密码；`env.ts` 错误不回显 URL 密码；`verify-compose.sh:305-310` 检查镜像内无 DB 密码；CI 无仓库 secret、`contents: read`；测试凭据为临时/固定测试值（`ci.yml:55-68`、`real-auth-e2e.sh:21-25`、`uat.py:49-64,81-92`） | 无 `SECURITY_ENCRYPTION_KEY` 管理/注入/轮换；未来 Webhook/Bot/SMTP/备份密钥加密与脱敏未实现；无 CI secret scan/依赖审计；`ADMIN_PASSWORD` 环境变量路径；备份明文；无集中日志脱敏；无密钥轮换演练 | P09/P33/P35/P36/P37：密钥仅从环境/受控密钥库注入；生产 fail-closed；`SECURITY_ENCRYPTION_KEY` 32B 随机、HKDF 分用途、TOTP 加密 AAD、备份密钥独立；日志/审计/响应/错误/URL 脱敏；CI secret scan+依赖审计；轮换流程；测试 grep/失败启动/轮换 | R08 §9、AT43/AT45/AT49 | **阻断**（F-01/F-03/F-04/F-05） |
| J-03 (I) | 隐私/最小化：客户联系人、内部备注、导出、外群消息 | 客户自由文本禁止邮箱/电话/地址（`orders/validation.ts:98+`）；客户/内部 DTO 分离（`dto.ts:707-733,746-829`）；订单通知仅订单号/状态（`notifications.ts:54-83`）；客户历史仅公开事件原因；R09-S01 要求外部群仅最小摘要 | 无隐私数据清单/保留期限/删除流程；未来客户邮箱/电话/地址、付款凭证、售后附件、导出、外部通知需最小化；审计保留与隐私删除关系待 Owner/法务确认（LEGACY-VERIFY） | P16/P23/P33/P35/P36：数据最小化+用途限制；外部通道仅最小摘要+鉴权链接（无 token/客户明文）；导出列白名单；隐私删除独立受控流程+审计+法务确认；保留期限文档化；测试敏感字段不泄露 | R08-Q13/R09-S01、AT39/AT44/AT47 | 高（P33/P35/P36） |
| J-04 (I/T) | 错误信息/调试信息泄露（堆栈、SQL、连接串、内部路径、账号存在性） | `app.ts:95-126` 仅 `HttpError` 消息与通用 500；`SyntaxError` 400；`console.error` 只打印 `error.name`；`readiness.ts:12-50` 仅机器码；`app.test.ts:57-69` 验证不泄露；登录统一错误+dummy hash；`readiness` 不泄露连接串；`x-powered-by` 关闭 | 413 超限体变 500 并记 `PayloadTooLargeError`（F-15）；`/api/ready` 公开状态/错误码；无 request-id；未来错误码不得含他人资源/敏感值；`HttpError.details` 可携带订单/购物车视图（须按调用者 scope） | 统一错误映射（含 413/429/400/500）；通用消息+可诊断 code；request-id 贯通日志/响应/审计；敏感 details 仅对授权者；就绪探针最小化/边缘限制；测试错误不泄露 | R08 §9、AT44 | 中（F-15） |

### 2.9 Docker、网络、生产 Real-only 与 CI（S/E/I/D）

| ID | 威胁场景 | 现状与代码证据 | 缺口 | 目标控制 | 规则/AT | 优先级 |
|---|---|---|---|---|---|---|
| K-01 (E/S) | Mock/演示模式或默认管理员进入生产；不安全 Cookie；缺密钥仍启动 | `Dockerfile.web:9` ARG 默认 false；`docker-compose.yml:94` 默认 false；`.env.example:45` false；`src/App.tsx:221-256` 与 `Dockerfile.web:16-19` **在制品** fail-closed；`env.ts:93` `COOKIE_SECURE` 可显式 false 于 production；无启动断言；`create-admin` 需显式密码、无默认管理员；迁移无种子账号 | 基线未 fail-closed；在制品未接入默认/测试；`.env.example` 仍含不安全默认；旧 `deploy/docker-compose.production.example.yml` 未修；`COOKIE_SECURE=false` 生产可启动；无 `SECURITY_ENCRYPTION_KEY` 缺省失败；无占位符口令检查（preflight 在制品） | P37/P40：构建/运行双 fail-closed；生产 `NODE_ENV=production`+`COOKIE_SECURE=true`+`VITE_REAL_AUTH=true`+`VITE_DEPLOYMENT_ENV=production`；缺密钥/占位符/旧 tag 启动失败；无 Mock/演示管理员；唯一生产配置；preflight 纳入部署 runbook；测试见 §3.6 | R08-Q09、AT45 | **阻断**（F-05） |
| K-02 (E) | 镜像/端口/网络暴露；容器权限过大 | `docker-compose.yml`：db/api 不发布端口；web 仅 `127.0.0.1:${WEB_PORT}:80`（`:96-97`）；生产覆盖 `deploy/docker-compose.production.yml:30-32` 仅 80/443；`verify-compose.sh:293-318` 校验 PG/API 无主机端口与镜像无 DB 密码；API 以 node 非 root 运行（`docker-entrypoint.sh:9-15`）；`Dockerfile.web:22` Caddy 官方镜像默认 root；基线 Compose 无网络分段；备份用 owner（`docker-compose.yml:128-129`）；UAT Compose 已用 `internal: true` 私有网络（`scripts/v1/uat.compose.yml:5-28`） | 基线/生产网络平面未隔离（web 可直连 db:5432）；备份 owner 凭据；Caddy root/无 caps 限制；镜像 tag `:v1-dev`/基础镜像未 digest；无 `read_only`/`cap_drop`/`no-new-privileges`；`index.ts:21` 监听 `0.0.0.0`（容器内合理，裸机运行时暴露）；API 无启动 deny 非 runtime DB | P37/P40：生产覆盖私有网络（edge/private）；备份专用只读角色；Caddy 非 root/最小 caps；镜像 digest+发布清单；容器加固；`verify-compose` 增加网络/端口/角色断言；裸机开发警告；SSH/防火墙/OS 加固 runbook | R08 §9、AT45 | **中**（F-14） |
| K-03 (S/E) | 供应链/CI：Actions 未固定、依赖漏洞、CI 被投毒、自动部署 | `.github/workflows/ci.yml:11-12` `permissions: contents: read`；无仓库 secrets；测试凭据为临时/测试库（`:55-68,92-96`）；`real-catalog-e2e` 隔离栈（`:135-142`）；无生产部署/自动发布；`Dockerfile` 基础镜像 tag（`node:22.14.0-alpine`、`postgres:16.4-alpine`、`caddy:2.9.1-alpine`）；Actions 用 `@v4` tag（`:20,23,71,74,132`）；无 npm audit/secret scan/SAST/容器扫描；`down -v` 仅 CI 隔离栈（`:152`） | Actions/镜像未按 SHA/digest 固定；无依赖/密钥/SAST 门禁；无构建来源证明；CI 权限可进一步收紧；无安全头/2FA/step-up 测试入 CI | P37/P40：Actions SHA 固定+Dependabot；`npm audit`/lockfile/`npm ci`；secret scan；SAST/容器扫描；CI 权限最小化；环境审批+手动部署；发布清单（digest/迁移/配置 schema）；禁止自动合并/发布；测试见 §3.6 | R08-Q09、AT49/AT50 | **中**（F-14） |
| K-04 (E/I) | DB 最小权限/迁移完整性被破坏 | runtime 角色无 DDL/无 audit 改删/无 reserved 列（`provision-runtime-role.ts:74-104,120-127,227-249`）；迁移 checksum+advisory lock+拒绝缺失/漂移（`migrate.ts:22-24,50-117`）；owner 仅 migrate 服务（`docker-compose.yml:22-41`）；`provision-runtime-role` 重跑重置授权；`authRbac.test.ts:956-1075`；`orderConfirmation.test.ts:2432,2606` | API 启动未断言当前 DB 用户非 owner/超级用户（F-09）；`loadMigrationDatabaseUrl` 回退 `DATABASE_URL`；新表/WIP 的授权未更新；owner 为 postgres 初始化超级用户；无定期权限审计 | P37/P40：启动断言 `current_user` 非 superuser/非 owner/无 DDL/无 audit 改删；owner 与 runtime 凭据分离；迁移只由受控 one-shot；provisioner 覆盖全部新表并测试；定期权限复核；测试误配失败与越权拒绝 | R08 §9、AT44/AT45 | **高**（F-09） |

### 2.10 备份、恢复与业务连续性（T/I/D/R）

| ID | 威胁场景 | 现状与代码证据 | 缺口 | 目标控制 | 规则/AT | 优先级 |
|---|---|---|---|---|---|---|
| L-01 (I/T) | 备份泄露/被篡改/单点丢失；无法恢复 | `scripts/backup-container.sh:18-50` 每日本地 `pg_dump -Fc` + 媒体 tar，`chmod 600`，30d 清理；`docker-compose.yml:111-144`；无加密、无异地、无 manifest/checksum、无 WAL/PITR、无小时级恢复；备份容器使用 owner 凭据（`:128-129`）；`db-restore.sh` 有确认串与停止 API/web，但无审批/维护模式/前快照/恢复后校验；`media-restore.sh` 校验+staging+回滚+manifest 较完善（`:50-91,194-263`）；WIP `scripts/v1/backup-encrypted.sh`、`restore-drill.sh` 未接入 | 加密/异地/小时级/清单/校验/密钥分离/升级前备份/恢复审批与演练全部缺失；备份角色过宽；无 RPO/RTO 实测；无备份年龄/失败监控；无恢复后一致性校验（订单/库存/附件/审计/运行时角色） | P36/P37：见 §3.5；每日完整加密异地（DB+媒体+配置），密钥独立；WAL/PITR 或小时级；manifest/checksum；备份只读角色；升级前自动备份；恢复需最高管理员 step-up+维护模式+前快照+隔离验证+审计+禁止网页恢复；RPO≤1h/RTO≤4h 演练；月度/季度检查；测试见 §5 | R08-Q06/Q08、AT46 | **阻断**（F-03） |
| L-02 (R/T) | 恢复旧快照覆盖新交易/破坏证据 | `db-restore.sh:43-68` `--clean --if-exists`，确认后直接恢复并重启；无恢复前备份/交易差异评估/审计；`media-restore.sh` 有前快照+回滚+校验；无维护模式开关 | 恢复治理不足；无升级回滚 schema 兼容验证；无「先隔离恢复验证再切换」流程；无恢复后 runtime 重授权/审计校验（db-restore 调 migrate 重授权，但无验证） | P36/P37：恢复前风险评估与最高管理员批准；维护模式阻断写入；恢复前快照；隔离恢复验证（数据一致性/附件 hash/审计连续/runtime 权限）；审计+通知；优先前向修复；回滚旧镜像先验 schema；演练记录 | R08-Q06/Q08、AT46/AT50 | **阻断**（F-03） |

### 2.11 通知、Webhook、WebSocket 与邮件（P33/P34，未来）

| ID | 威胁场景 | 现状与代码证据 | 缺口 | 目标控制 | 规则/AT | 优先级 |
|---|---|---|---|---|---|---|
| M-01 (I) | 外部群/邮件泄露客户、金额、SKU、联系人、内部备注 | **未实现**；现有 outbox 仅订单号/状态（`notifications.ts:54-83`），无发送者；`issue 11` 明确未来发送前必须重鉴权；R09-S01 要求最小摘要；`draft`/WIP `migrations/011` 有 `domain_outbox` 设计 | P33/P34 未实现；无最小摘要模板/字段白名单；无 `mentioned_list` 映射/@ 当前负责人/无 @all/缺映射不群发；无深链接安全（无 token/客户明文）；无转交/停用后重校验；无密钥加密/脱敏/轮换 | P33：见 §3.2；模板字段白名单+最小摘要+禁止 @all+缺映射不发群+管理员告警；发送前实时重查归属/账号/映射/事件状态；链接不含 token/客户参数；密钥加密+脱敏+轮换；测试隐私字段扫描/转交竞态/映射缺失 | R09-S01/R08-Q11、AT39/AT44 | **阻断（功能门禁）**（P33） |
| M-02 (S/T) | SSRF/伪造请求/密钥泄露/测试消息滥用 | **未实现**；无出站代码；无 Webhook 配置/测试端点；无 Bot/WS 凭据 | 需 host allowlist、防内网/元数据/重定向/DNS rebinding、HTTPS、服务端构造 URL；测试消息仅最高管理员+step-up+限流+审计；密钥只写不回显；轮换不泄露；禁止日志/审计/错误含 key | P33/P34：见 §3.2–3.3；SSRF 测试矩阵；密钥加密（`SECURITY_ENCRYPTION_KEY` 派生/信封）与掩码；测试发送 step-up+审计+限流；轮换测试；无密钥时通道关闭且明确标注 | R08-Q11/R09-S01、AT39/AT40/AT43 | **阻断（功能门禁）**（P33/P34） |
| M-03 (S/T/D) | WebSocket 入站命令执行/告警不可靠/通道互相阻断 | **未实现**；R08-S01 仅最高管理员接收严重告警；R09-S01 明确 WS 仍用于系统异常、不得执行外部命令 | 需真实租户协议验证、TLS、心跳/退避重连/回执/失败告警、独立于邮件/站内、外部探活不依赖本机、入站命令忽略/白名单、密钥保护、告警最小化+去重/防风暴；消息不得含 C3 | P34：见 §3.3；测试连接/心跳/重连/回执/失败/入站命令拒绝/密钥不泄露/通道独立/外部探活；真实租户与外部监控为 Owner/环境门禁 | R08-S01/R08-Q11、AT40 | **阻断（功能门禁）**（P34） |

---

## 3. 安全准入条件与测试用例（P09 / P33 / P34 / P35 / P36 / P37）

> 本节是**实现验收的安全契约**。每条「必须」都是可测试的硬条件；测试用例 ID 可被任务板、PR 与 `SECURITY_REVIEW.md` 直接引用。未列出的安全要求以 §2、§6 与冻结规则为准。

### 3.1 P09 · 强制 2FA、step-up、密码与会话（R08-Q01/Q02/Q03/Q04/Q05、R09-Q14、AT41/AT42/AT43、AT-AUTH-01）

**范围与数据模型**：内部人员强制 TOTP（或经批准的第二因素），客户自愿；密码 12/15 与弱口令；内部 idle 30 分钟/absolute 12 小时，客户 idle 24 小时/absolute 30 天；恢复码；管理员受控恢复；高风险操作 step-up；登录/2FA/step-up 暴力保护与审计。
**在制品参考**（未验收，见 §4.6）：`apps/api/src/security/{keys,mfaSecret,totp,recoveryCodes,stepUp}.ts`、`apps/api/migrations/011_v1_commercial.sql:31-201`（`mfa_enrollments`、`mfa_recovery_codes`、`step_up_challenges`、`access_change_history`、`auth_sessions.mfa_pending/mfa_verified_at`）。

#### 3.1.1 准入门禁

**A. 覆盖范围与会话门禁**

- **P09-G01 默认拒绝的 MFA 门禁**：内部账户（`admin`、`business_admin`、`sales`、`sales_writer`、`auditor` 及未来内部角色）在完成 MFA 验证前，除认证必需端点外，**一律不得访问任何业务 API**（`/api/companies`、`/api/catalog`、`/api/media`、`/api/cart`、`/api/orders`、`/api/sales`、`/api/admin` 及未来路由）。门禁必须是**全局默认拒绝**（未匹配业务路由先经 MFA 中间件），不得依赖每个路由手动加；允许列表至少明确为：`GET /api/auth/csrf`、`POST /api/auth/login`、`POST /api/auth/logout`、`GET /api/auth/session`（仅返回最小预认证状态）、MFA 绑定/验证、恢复码验证/（必要时的）改密引导。对未列出的新路由默认拒绝。
- **P09-G02 不可绕过的状态判定**：判定必须基于服务端事实：内部会话存在有效 `mfa_verified_at` 且存在 active 已确认的 `mfa_enrollments`（`status='ACTIVE'`/`confirmed_at IS NOT NULL` 以最终 schema 为准）；**不得**仅凭 `mfa_pending = false` 放行，因为迁移前旧会话默认 `mfa_pending=false`（`migrations/011:68-78` 已提示）。迁移时必须撤销或强制所有既有内部会话重新认证/绑定；既有内部账号无论是否改过密码，都必须完成强制 2FA（R08-Q02：跳过改密不绕过 2FA）。
- **P09-G03 客户自愿**：客户默认 `mfa_required=false`，不得强制绑定；客户可主动开启/关闭；开启后按已验证计算 12 位门槛；关闭前必须满足 15 位门槛（见 P09-G09）。
- **P09-G04 角色/权限变更**：新增角色、恢复账户、修改 `mfa_required` 不得造成 MFA 空窗；中间件对每个内部分支统一生效；测试覆盖所有内部分支与未来路由挂载顺序。
- **P09-G05 会话建立**：密码验证通过后仅创建 `mfa_pending=true` 会话（内部）；登录响应只返回最小预认证信息；禁止在 MFA 完成前发放可访问业务的 Cookie /权限视图；不要给预认证会话设置过长 absolute（建议 ≤15 分钟或沿用最小值，但不得超过内部 absolute）。
- **P09-G06 迁移与旧会话**：提供迁移前/后夹具：既有内部会话（无 MFA 记录、无 `mfa_verified_at`）访问任意业务 API 必须 401/403；既有内部账号首登必须进入绑定流程；迁移不得造成管理员全灭（保留一个受控 bootstrap/恢复路径，见 G13）。
- **P09-G07 测试不可绕过**：不得在生产代码保留 `MFA_BYPASS`、固定 TOTP、测试后门、万能恢复码、默认密钥；测试环境使用真实 TOTP 算法与显式时钟注入（`totp.ts` 的 `now`），不使用绕过开关。

**B. 绑定、验证与恢复码**

- **P09-G08 TOTP 绑定**：仅已通过密码认证且具备绑定权限的会话可开始绑定；secret 使用 CSPRNG ≥160 bit（`totp.ts:26-27`）；返回 otpauth URI/二维码时不得写入日志/审计/缓存；必须经一次有效 TOTP 确认后才置为 ACTIVE；同一用户仅一个开放绑定（`migrations/011:113-117` 唯一索引）；绑定失败/超时/重复绑定有上限；绑定与恢复码生成、审计同事务；secret 不落明文、不进响应（确认后）、不进日志/错误/审计/导出。
- **P09-G09 密码策略（12/15 + 弱口令）**：按**有效 MFA 状态**判定：有效 2FA 已启用/已验证 → 最低 12 位；未启用或未验证 → 最低 15 位。必须拒绝：长度不足、>128、仅空白/单类字符、常见弱口令/泄露库（内置离线名单，可叠加 k-anonymity 但不依赖外网）、键盘/序列/重复模式、包含用户名/邮箱本地部分/产品名、与当前密码相同、明显占位词（`change-me`/`password`/`aoking` 等，按策略）。必须覆盖：首次初始密码、首登改密、账户设置改密、管理员重置、恢复后改密、客户开启/关闭 2FA 的转换。内部 bootstrap/未开启 2FA 时使用 15 位；客户关闭 2FA 时必须 15 位。既有 <15 位且无 2FA 的账号：在下次登录/改密时强制迁移到合规策略（不得静默放行，也不得静默锁死；需有明确 UX/审计与测试夹具）。
- **P09-G10 TOTP 验证与重放**：RFC 6238 SHA-1/6 位/30 秒/±1 步（可配置但受上限约束，`totp.ts:21-29`）；每次验证必须原子推进 `mfa_enrollments.last_used_step`，且要求 `last_used_step IS NULL OR last_used_step < new_step` 与 `rowCount=1`，并与会话 `mfa_verified_at`/审计同事务（`totp.ts:7-19`）；并发同一码只能一个成功；旧码/重放/回退窗口拒绝；时间步基于服务端时钟；验证失败统一错误，不泄露码/secret/是否启用。
- **P09-G11 恢复码**：一次性、随机、不可预测（建议 ≥80 bit；在制品 12×32 字母=60 bit 须有速率限制与 scrypt 才可接受，并记录风险接受）；仅存加盐慢哈希（域分离）；明文仅展示一次；原子消费（`UPDATE ... WHERE used_at IS NULL ... RETURNING` 与发放会话/审计同事务）；并发双花仅一个成功；已用/不存在/格式错统一失败；重生成需已认证/step-up + 密码/恢复码；生成/使用/重生成/余量查询均审计（不记明文）；速率限制。
- **P09-G12 管理员重置与受控恢复（R08-Q05、R09-Q14）**：普通内部账户 2FA/恢复码丢失由**最高管理员核实身份**后重置：必须 step-up + 原因 + 审计 + 撤销目标全部会话 + 强制重绑 + 通知本人与管理员；**禁止邮件直解锁、禁止仅凭客服/普通管理员单点操作**。最高管理员全部丢失时：使用预先配置的受控服务器/离线恢复流程（身份核验、操作记录、撤销旧会话、强制重绑、审计、通知），独立于网页权限；不得通过网页恢复 DB/删除审计；测试含“邮件不可解锁”“普通管理员不可重置最高管理员”“恢复过程留痕”“旧会话失效”。

**C. 会话生命周期**

- **P09-G13 时长与配置**：内部 idle 30 分钟 / absolute 12 小时；客户 idle 24 小时 / absolute 30 天。默认值、Compose、`.env.example`、生产覆盖、测试必须一致；不得保留 2 小时默认（`env.ts:96`、`docker-compose.yml:59`、`.env.example:33`、`authRbac.test.ts:777-798`）。服务端以 DB 时钟为准；边界精确（≤ 而非 <）；absolute 为硬上限，活动不延长；配置上界不得放宽到违反规则（建议内部 idle 上限 0.5h、absolute 上限 12h；客户上限按规则）。
- **P09-G14 活动定义**：仅真实用户交互可延长 idle；后台轮询、心跳、通知计数、未读拉取、任务/扫描、健康检查、自动刷新、WebSocket 心跳等**不得**续期。实现须为“默认不续期 + 显式活动端点/信号”，或等价的有效分类；不得仅靠前端不上报来“碰巧”满足。测试用真实定时器/时钟推进覆盖：内部登录后只调用轮询端点超过 30 分钟 → 401；期间有一次用户业务请求则续期但不超过 absolute。
- **P09-G15 吊销**：停用/恢复（不复活旧会话）、改密、管理员重置、2FA 重置/关闭、敏感角色/权限变更、手动撤销设备、退出登录均撤销相应会话（DB 立即生效，事务内）；进行中的请求在事务内复验（沿用 `assertCurrentSession`）并在失败时回滚；撤销后旧 CSRF/step-up 令牌一并失效；测试覆盖竞态（撤回与在途写）。
- **P09-G16 Cookie 与 CSRF 联动**：会话 Cookie `HttpOnly`、`Secure`（生产 fail-closed）、`SameSite=Lax/Strict`、`Path=/`、优先 `__Host-` 前缀；不把会话令牌存 localStorage/sessionStorage/URL/日志；登录、MFA 完成、提权/重置后旋转会话与 CSRF 令牌；CSRF 令牌绑定新会话（配合 F-10 修复）；退出清除 Cookie 与服务端会话；测试跨站/旧令牌/旧会话。

**D. step-up 再次认证**

- **P09-G17 必须 step-up 的动作清单**（实现时以中央注册表为准，不得散落硬编码；WIP `security/stepUp.ts:65-100` 为起点）：财务退款审批/执行、冲销/坏账更正审批/执行、异常冻结解除；SKU 底价修改、低价例外审批；角色/权限授予与撤销、员工账户创建/停用/恢复/重置、管理员 MFA 重置；订单逻辑删除审批/执行、管理员代操作、采购确认授权授予/撤销；企业停用/恢复、销售归属变更（如被认定为权限敏感）；Webhook/告警测试发送与配置变更；备份/恢复/重大维护；C3 导出/批量下载；审计归档恢复；隐私删除；未来 P18–P29 中所有“审批/冲销/退款/更正/删除/权限”动作。**必须**在实现前由 Lead/架构师确认最终清单并写入架构文档；新增高风险动作必须注册并测试。
- **P09-G18 挑战签发**：只能由已 MFA 验证的会话发起；重新验证密码（+TOTP 或恢复码）后签发；令牌绑定 `actor + session + action + target +（金额/价格/版本等 payload digest）`，TTL ≤5 分钟（建议 300s，硬上限 600s）；仅存哈希；响应仅返回一次；不得出现在 URL/日志/审计；签发/失败/消费均审计（无 secret）；不允许“记住本次会话”类长期豁免。
- **P09-G19 校验与消费**：高风险路由必须先过 MFA 门禁 + 权限 + CSRF，再在同一业务事务中校验并原子消费 step-up（`UPDATE ... WHERE consumed_at IS NULL AND expires_at > clock_timestamp() RETURNING`，`rowCount=1`），消费与业务变更/审计/幂等同一事务；任一检查失败不得产生业务副作用；事务回滚时消费回滚（允许重试）；过期/已消费/错误账号/错误会话/错误 action/错误 target/payload 变化/篡改/无令牌/其他账户令牌全部拒绝；URL/body 中令牌一律忽略；并发两请求同一令牌仅一个成功；失败响应统一、不泄露细节；失败/重放尝试限流并审计。
- **P09-G20 职责分离**：至少对退款/冲销审批与执行、库存/出库更正审批与执行（R09-Q10）、逻辑删除审批与执行、权限变更等，强制申请人与审批/执行人不同（除 Owner 明确的例外）；同一用户同时持有申请/审批权的角色组合需在 P10 权限矩阵中显式处理（见 F-12）。step-up 不能替代职责分离。

#### 3.1.2 P09 测试用例

| 用例 | 场景/步骤 | 期望 | 规则/AT |
|---|---|---|---|
| TC-P09-01 | 内部各角色登录（仅密码）后逐一调用全部业务端点（companies/catalog/media/cart/orders/sales/admin/审批/库存/审计） | 全部 401/403 `mfa_required`（或约定码），无业务数据；`/api/auth/session` 仅最小预认证状态 | AT41/AT42 |
| TC-P09-02 | 客户登录（未开 2FA）调用业务端点；开启 2FA 后再验证 | 未开可用（15 位门槛）；开启需验证；不强制 | AT41 |
| TC-P09-03 | 迁移夹具：既有内部会话 + 既有内部账号（无 MFA 记录，`mfa_pending=false`） | 不能访问业务；强制绑定；不因 `mfa_pending=false` 绕过 | AT41/AT42 |
| TC-P09-04 | 绑定：获取 secret/QR → 未确认前调用业务；错误码确认；正确码确认 | 未确认不生效；确认后本会话/重新登录需验证；secret 不出现在日志/审计/确认后响应 | AT41 |
| TC-P09-05 | TOTP 重放：同一码连续两次；并发两次；上一窗口旧码；窗口外码；±1 窗口 | 连续/并发仅一次成功；旧码拒绝；窗口外拒绝；无重放窗口 | AT41 |
| TC-P09-06 | TOTP 暴力：并发/持续错误码 | 限流/退避/锁定；统一错误；审计；不泄露 secret；合法用户不被永久锁死 | AT41 |
| TC-P09-07 | 恢复码：正确使用两次（顺序/并发）；错误/已用/格式错；重生成；明文仅一次 | 仅一次成功；并发一个赢；统一失败；哈希存储；无明文日志；旧码失效 | AT41 |
| TC-P09-08 | secret 静态加密：读 DB 密文；篡改密文/换用户 AAD；轮换密钥/版本；无密钥/弱密钥启动 | 无明文；AAD 不匹配失败；轮换可解密/重加密；生产启动 fail-closed；密钥不入日志/DB/备份同处 | R08、AT41/AT45 |
| TC-P09-09 | 密码策略矩阵：12/13/14/15/128/129；`Password1234`、`aaaaaaaaaaaa1`、用户名/邮箱/常见弱口令/序列/重复；2FA 开关切换；改密/重置/初始 | 2FA 开→12 可过；关/未验证→15 才可过；弱口令与含身份词拒绝；覆盖所有路径；旧弱密码迁移有明确处理与审计 | R08-Q02、AT41 |
| TC-P09-10 | 客户 2FA 关闭/开启；关闭时 12 位与 15 位；无 2FA 时 12 位 | 关闭需 step-up/再认证且密码 ≥15；不合规拒绝 | R08-Q02 |
| TC-P09-11 | 管理员重置：普通管理员 vs 最高管理员；身份核验缺失/有；邮件/链接尝试；目标会话/恢复码/绑定 | 仅授权路径；step-up+原因+审计；撤销旧会话；强制重绑；通知；邮件不可解锁；旧恢复码失效 | R08-Q05、R09-Q14、AT42 |
| TC-P09-12 | 最高管理员全丢恢复 CLI/受控流程（无网页 DB 恢复） | 身份核验、旧会话撤销、重绑、审计、通知；不能绕过审计/邮件 | R09-Q14、AT42 |
| TC-P09-13 | idle：内部 30m、客户 24h；在 29m/30m、23h59m/24h、11h59m/12h、29d23h/30d 边界请求；注入 DB 时间 | 边界准确；过期 401 并撤销；absolute 不被活动延长 | R08-Q03、AT42 |
| TC-P09-14 | 轮询/心跳：登录内部后仅调用会话/通知轮询/心跳端点超过 30m；中途一次用户业务请求；absolute 到期仍活动 | 轮询不续期→401；用户请求续期但不超 absolute；到期即失效 | R08-Q03、AT42 |
| TC-P09-15 | 吊销：停用公司/账号、改密、2FA 重置/关闭、敏感权限变更、退出、手动撤销；在途请求与撤销竞态；重新启用 | 旧会话立即 401；在途写回滚或拒绝；重新启用不复活；其他设备同步失效 | R08-Q03/Q05、AT42 |
| TC-P09-16 | Cookie/CSRF：属性（`__Host-`/Secure/HttpOnly/SameSite）、生产 `COOKIE_SECURE=false` 启动、localStorage/URL 无令牌、登录/MFA 后令牌轮换、旧 CSRF 失效 | 属性正确；不安全配置启动失败；无令牌泄露；旧令牌拒绝 | R08、AT42/AT44/AT45 |
| TC-P09-17 | step-up 必填：对清单中每个高风险动作分别不带令牌调用（有权限、已 MFA） | 全部拒绝（403/约定码）且无业务状态/审计/outbox 变化 | R08-Q04、AT43 |
| TC-P09-18 | step-up 失效矩阵：过期（301s/601s）、已消费重放、并发同令牌、其他账号/会话/action/target、payload 金额/版本变化、篡改、URL/body 传递、无 CSRF | 全部拒绝；并发仅一个成功；无副作用；错误统一 | R08-Q04、AT43 |
| TC-P09-19 | step-up 与业务回滚：业务校验失败/DB 故障时令牌是否可重试；成功后重放；审计同事务 | 失败不产生半状态；成功消费不可重放；审计与变更一致；无 secret/OTP/令牌日志 | R08-Q04、AT43 |
| TC-P09-20 | step-up 暴力/限流：连续错误密码/OTP/令牌 | 限流/退避；审计；不影响正常 MFA；不泄露账号/令牌信息 | R08-Q04、AT43 |
| TC-P09-21 | 权限变更（P10 接入后）：授予/撤销角色/权限、提权尝试、自提权、目标会话撤销、`access_change_history`、通知 | 需 step-up+`rbac.manage`；自提权拒绝；目标旧会话失效；历史与通知完整；无秘密 | R02/R08-Q04、AT43 |
| TC-P09-22 | 运行时 DB 权限：MFA/恢复码/step-up/access 历史表仅按最小授权（更新仅限允许列、无 DELETE/DDL、无跨用户读取）；provisioner 重跑 | 直接 SQL 越权失败；API 路径正常；新表授权清单测试 | R08、AT44 |
| TC-P09-23 | 生产配置：`SECURITY_ENCRYPTION_KEY` 缺失/弱/占位符、`COOKIE_SECURE=false`、内部 idle 非 0.5、旧会话夹具 | 启动/预检失败；不产生不安全运行；告警不含密钥 | R08、AT45 |
| TC-P09-24 | 回归：`passwordConcurrency`（33）、`authRbac`、Real E2E、登录/改密/提醒；更新 2h idle 断言为 30m；不弱化既有断言 | 全量通过；无关键 skip；证据入 TEST_REPORT | AT41/AT42/AT49 |

---

### 3.2 P33 · 企业微信 Webhook、@ 当前负责人、最小摘要与 SSRF（R09-S01、R08-Q11、AT39）

**范围**：日常业务事件（新订单、客户确认、库存到期、待发货等）经持久化 outbox → 受控 worker → 企业微信群机器人；`@` 当前负责人；站内通知独立；密钥与配置加密；测试发送仅最高管理员 step-up；**当前未实现**。

#### 3.2.1 准入门禁

- **P33-G01 默认关闭与无凭据安全**：无真实凭据时通道保持关闭，UI/健康检查明确标注“未配置”，不得用测试桩冒充交付；站内通知始终可用；无凭据/配置错误不得阻断订单提交/确认/库存等业务提交；不得向任何真实群发送测试消息（Owner/环境门禁）。
- **P33-G02 Outbox 与发送时重验**：业务事务只写 outbox（事件 ID、接收者/渠道/目的地引用、模板版本、去重键、重试次数/下次发送、错误码、成功时间、死信/重放），外部调用不在 DB 事务内；worker 发送前必须重新校验：事件仍有效（如订单仍待确认）、当前归属业务员、账号 active、映射 active、群/机器人启用、公司 active；转交/停用/撤销后的旧待发记录必须取消或拒发；已取消/死记录不得重试为 pending（沿用 Issue #11 合同）。
- **P33-G03 接收者映射与 @ 规则**：仅最高管理员可配置事件→机器人/群→内部用户↔企业微信 UserID 映射；仅 `mentioned_list`（或经核验的官方等价字段）@ 当前负责业务员；**禁止 `@all`**；无映射/映射失效/用户停用/转交后无新映射时：**不向群发送**，站内正常通知，并向管理员告警配置问题；不得用群成员列表/猜测 ID 扩大收件人；映射变更审计（不含密钥）。
- **P33-G04 最小摘要与内容白名单**：群消息仅允许“事件类型 + 通用任务提示 + 授权任务列表链接 + @ 当前负责人”；**禁止**：客户名称/简称/代码/联系方式/邮箱/电话/地址、订单金额/单价/折扣、SKU/款号/商品行/数量明细、内部备注、审批意见、财务、合同/单据、任何 C3；模板字段白名单（不拼接自由文本）；用户/商品/客户数据不得作为模板变量进入群消息；链接不得含 bearer token、会话、客户明文、可枚举敏感参数；跳转后仍需登录与实时授权；测试按禁用字段扫描出站 payload。
- **P33-G05 链接安全**：深链接仅到授权任务列表（或登录后受保护页面）；不得携带会话/CSRF/一次性 token；不暴露客户/订单敏感参数于 URL/Referer（`Referrer-Policy: no-referrer` 已有）；若必须带内部 ID，链接落地必须实时鉴权且不泄露他人资源（404）。
- **P33-G06 SSRF 防护（最高优先）**：
  1. 仅允许**经批准的企业微信官方 host**（最终以官方文档/真实租户核验为准，如 `qyapi.weixin.qq.com`；不允许管理员自由填 host/IP/端口）；URL 由服务端从加密配置构造；若允许配置 URL，必须做协议（仅 HTTPS）、无 userinfo、标准端口/白名单端口、无 IP 字面量、host 精确匹配或后缀白名单（不接受通配前缀绕过）。
  2. 每次发送解析 DNS 后对**全部解析结果**做 IP 分类校验：拒绝 loopback、私网（10/8、172.16/12、192.168/16、fc00::/7）、链路本地（169.254/16、fe80::/10）、云元数据（169.254.169.254 等）、多播/未指定/保留/IPv4-mapped IPv6；拒绝十六进制/十进制/八进制/短写 IP 绕过；域名大小写/尾点规范化。
  3. 关闭自动重定向（或逐跳重新执行白名单+IP 校验）；禁止通过环境代理（`HTTP_PROXY` 等）发出；连接超时/总超时/响应体上限；失败不重试到非白名单；TLS 校验开启。
  4. 出站网络层：生产 egress 防火墙/网络策略仅放行批准 host/端口（Owner/环境门禁）；测试使用本地回环监听器与模拟 DNS 验证“内网/重定向/rebinding 均无请求到达”。
  5. 禁止功能：`file://`、`gopher://`、任意 URL 预览、用户提交 Webhook URL、通过图片 URL 拉取、通过链接跳转触发内网探测。
- **P33-G07 密钥与配置保护**：Webhook key/URL 中的 key、Bot secret 等用 `SECURITY_ENCRYPTION_KEY` 派生密钥或独立信封加密（AES-256-GCM，AAD 绑定配置行/租户/用途；密钥版本支持轮换）；DB 仅存密文；GET 配置只返回掩码（如末 4 位）/是否已配置；**禁止**出现在 API 响应、日志、审计、outbox、错误、导出、前端源码/构建产物、备份明文；轮换后旧 key 失效并审计（不记密钥）；备份加密密钥与加密数据分离。
- **P33-G08 测试发送**：仅最高管理员 + step-up + 限流 + 审计；目标为获准测试群/管理员会话；不得发到正式业务群/真实客户；内容仍最小摘要；失败错误不泄露 key；测试发送不得自动重试轰炸群；Owner 批准后方可对真实租户执行（`Owner/Environment gate pending`）。
- **P33-G09 配置管理与权限**：仅最高管理员（`admin.alerts.manage`/等价权限，P10 定稿）可配置；变更审计（字段级、无密钥）；启用/停用/事件订阅切换留痕；不提供普通管理员/销售修改入口；配置读取最小化。
- **P33-G10 失败、重试、死信与可观测**：有限重试+退避+失败状态；模糊超时标记待核实而非盲目重复；死信/重放需管理员权限+step-up+审计；provider 5xx/超时/限流有错误码，不含密钥/完整 URL；告警（站内/管理端）覆盖配置错误、持续失败、无映射；外部故障不阻断业务，不承诺 provider 绝对 exactly-once；去重键防止重复 @ 骚扰。
- **P33-G11 审计与隐私**：配置变更、测试发送、密钥轮换、发送失败/死信、转交取消、@ 映射变更写入审计；审计不含密钥/完整 payload 机密；发送内容遵循 C3 最小披露；群内 @ 不视为隐私权限（R09-S01）。
- **P33-G12 输入与注入**：事件/模板参数转义（JSON 编码）；禁止 CRLF/头注入/模板注入；@ 字段只允许 UserID 列表；不允许消息内容来自客户自由文本；请求/响应大小上限；无入站解析外部指令。

#### 3.2.2 P33 测试用例

| 用例 | 场景 | 期望 | 规则/AT |
|---|---|---|---|
| TC-WH-01 | 新订单事件 → 配置映射群/当前负责人；未配置映射；无负责人的公司 | 有映射：仅 @ 当前负责人、最小摘要、无禁用字段；无映射：不群发、站内成功、管理员告警；无负责人：不 @all | AT39 |
| TC-WH-02 | 转交竞态：入队后转交/停用/映射撤销，worker 发送 | 旧负责人不被通知；取消/拒发；新负责人按新映射；站内一致 | AT39/AT04 |
| TC-WH-03 | 出站 payload 字段扫描：客户名/代码/金额/SKU/联系人/内部备注/财务/单据/自由文本 | 全部不出现；仅白名单字段；链接无 token/客户明文 | AT39/AT44 |
| TC-WH-04 | SSRF 配置/发送：内网 IP 各段、loopback、169.254.169.254、`::1`、fc00::/7、fe80::/10、IPv4-mapped、十进制/十六进制/短写、userinfo、非标准端口、HTTP、任意 host、通配前缀绕过 | 配置保存拒绝或发送拒绝；本地监听器零请求；错误不含内网信息 | AT39/AT44 |
| TC-WH-05 | SSRF 动态：批准域名解析到内网；DNS rebinding；302 跳内网；代理 env；超时/大响应 | 每次解析校验拒绝；不跟随或逐跳拒绝；不读代理；超时/上限生效；无数据外泄 | AT39 |
| TC-WH-06 | 密钥保密：配置 GET/日志/审计/outbox/错误/导出/前端包/备份；测试发送失败含 key 的响应 | 仅掩码；无明文 key/secret；审计无密钥；错误通用 | AT39/AT43 |
| TC-WH-07 | 轮换：更新 key/secret，旧 key 发送、新 key 发送、回滚 | 旧 key 失效；新 key 成功；审计无密钥；无需重启/有受控重载 | AT39 |
| TC-WH-08 | 测试发送权限：非最高管理员、无 step-up、过期/replay、限流 | 全部拒绝；仅最高管理员+step-up 成功；限流；审计；不发给正式群 | AT39/AT43 |
| TC-WH-09 | 失败/重试/死信：provider 5xx/429/超时/模糊超时；重放 | 有限退避；状态准确；不重复轰炸；死信/重放需管理员+step-up+审计；业务不受阻断 | AT39 |
| TC-WH-10 | 转义/注入：事件字段含引号/控制字符/JSON 片段；@ 映射含异常值 | JSON 正确转义；无 CRLF/模板注入；@ 仅合法 UserID；不接受外部指令 | AT39 |
| TC-WH-11 | 并发：同事件重复入队/重试；双 worker | 去重键生效；至多期望次数；@ 不重复；站内不重复 | AT39 |
| TC-WH-12 | 无凭据/配置错误：通道关闭、站内正常、业务正常、状态可见 | 不冒充成功；不阻断业务；管理员可见配置问题 | AT39/AT40 |
| TC-WH-13 | 真实租户核验（Owner 门禁）：官方 @ 字段、群成员核对、测试群、失败回执 | 仅获准测试群；结果记录；Owner 批准前不启用正式群 | AT39/AT50 |

---

### 3.3 P34 · WebSocket 严重告警、独立通道与外部探活（R08-S01、R08-Q11、AT40）

**范围**：最高管理员通过企业微信 WebSocket 智能机器人接收严重系统异常告警；邮件/站内独立；外部探活/云监控可在生产服务停止时通知管理员；**不得执行外部命令**；**当前未实现**。

#### 3.3.1 准入门禁

- **P34-G01 仅出站、无入站命令**：客户端只建立出站 WS 连接并发送告警；对收到的任何消息不得执行 shell/DB/HTTP/文件/配置变更；如协议要求解析控制帧，仅处理白名单 ACK/心跳/回执，其余忽略并记录（不含机密）；不得实现“远程命令通道”、不得把消息内容写入 SQL/shell/URL；测试发送恶意“命令/URL/路径/模板”文本断言无副作用。
- **P34-G02 协议与真实租户**：使用经核验的官方 SDK/协议（参考规格所列链接，实施时重新核验）；真实租户连接、心跳、断开、重连、发送回执、失败告警必须实测并记录（Owner/环境门禁）；无真实凭据时通道关闭、清晰标注、不得用桩冒充。
- **P34-G03 连接健壮性**：TLS 校验；host 白名单（与 P33 同等 SSRF/出站约束）；连接/发送超时；心跳与保活；指数退避重连（含抖动、上限）；断线不阻断业务；发送队列有界；重连后不重复刷屏（去重/节流）。
- **P34-G04 告警内容最小化**：仅严重级别、事件码、组件、时间、摘要、runbook 链接/管理端链接；不得含 C3（客户/金额/SKU/联系人）、密钥、完整异常堆栈、SQL/连接串、会话/令牌、内部路径；告警去重与聚合（防风暴）；级别与阈值可配（最高管理员）；测试消息仅最高管理员 + step-up + 限流 + 审计。
- **P34-G05 通道独立**：WS、邮件、站内告警相互独立；任一失败不得阻断其他通道与业务；失败/不可达要有独立失败告警路径（站内/管理端/备用 Webhook/外部监控）；不得把 WS 当作 R08 唯一告警；不得因 WS 故障阻塞订单/库存/财务。
- **P34-G06 凭据保护**：WS Bot secret/token 加密存储（与 P33 同级）；不出现在响应/日志/审计/告警正文/URL/前端/备份明文；轮换；权限仅最高管理员；配置变更审计（无密钥）。
- **P34-G07 外部探活**：服务器全宕机依赖独立外部云监控/探活（不在同一主机/不依赖本应用）；监控项覆盖 HTTPS 站点、`/api/ready`（或受控端点）、关键任务心跳/备份年龄/证书到期；告警直达管理员；探活端点最小暴露（避免泄露版本/内部信息/被滥用）；Owner 提供账号/通道并完成停止服务演练（AT40）。
- **P34-G08 审计与运维**：告警发送/失败/重连/配置变更/测试发送审计（无密钥）；runbook 覆盖严重异常分类、升级、通知、恢复；监控指标与告警阈值有文档；告警失败记录可查；定期演练。

#### 3.3.2 P34 测试用例

| 用例 | 场景 | 期望 | 规则/AT |
|---|---|---|---|
| TC-WS-01 | 隔离桩：建立连接、心跳、正常发送、回执 | 连接成功；心跳稳定；回执记录；日志无 secret | AT40 |
| TC-WS-02 | 断线/服务端关闭/网络抖动/退避重连 | 指数退避+抖动；有限重试；恢复后继续；不阻断业务；不刷屏 | AT40 |
| TC-WS-03 | 发送失败/超时/回执缺失；模糊状态 | 失败告警走独立通道；不重复轰炸；状态可见；不阻塞业务 | AT40 |
| TC-WS-04 | 入站异常消息：`rm -rf`、URL、SQL、JSON 命令、超大/畸形帧 | 无执行/无外连/无写库；忽略或安全拒绝；记录无机密；连接保持/按策略关闭 | AT40/AT44 |
| TC-WS-05 | 告警内容扫描：客户/金额/SKU/密钥/堆栈/连接串/令牌/内部路径 | 均不出现；仅最小字段；链接安全 | AT40/AT44 |
| TC-WS-06 | 通道独立：WS 不可用/关闭；邮件不可用；站内正常 | 其他通道不受影响；业务正常；失败可见；有独立告警路径 | AT40/AT44 |
| TC-WS-07 | 测试发送：角色/step-up/限流/审计 | 仅最高管理员+step-up；限流；审计无密钥 | AT40/AT43 |
| TC-WS-08 | 凭据：存储密文、掩码、日志/审计/告警/错误/备份、轮换 | 无明文；掩码；旧凭据失效；无泄露 | AT40/AT43 |
| TC-WS-09 | 告警风暴/重复事件/恢复抖动 | 去重/聚合/节流；有界队列；不丢严重事件；可查 | AT40 |
| TC-WS-10 | 外部探活（Owner/环境门禁）：停止 API/web/db/整机；监控告警 | 管理员收到独立告警；恢复后恢复通知；记录时间线 | AT40/AT50 |
| TC-WS-11 | 真实租户连接与协议核验（Owner 门禁） | 真实群/管理员会话收到测试告警；回执/重连/失败实测；不向正式群发未经批准内容 | AT40 |
| TC-WS-12 | 运维演练：严重异常升级、runbook、值班/责任人 | 记录完整；Owner 确认；无越权操作 | AT40/AT50 |

---

### 3.4 P35 · 审计 365 天加密归档、安全中心与权限加固（R08-Q07/Q13、AT43/AT47/AT44）

**范围**：审计追加不可改删、字段完整、集中脱敏、失败登录/越权/step-up 记录；普通审计在线 365 天后加密归档；关键财务/库存/订单证据独立保留；归档可检索/可恢复；隐私删除独立受控；安全中心（会话/2FA/审计/告警管理）与权限加固。**当前仅基础 `audit_logs`，未实现归档/安全中心/失败审计/集中脱敏。**

#### 3.4.1 准入门禁

- **P35-G01 追加不可改删**：`audit_logs` 与归档表对 runtime 角色仅 `INSERT/SELECT`（现有 `provision-runtime-role.ts:93-104` 保持）；增加 DB 层防篡改（BEFORE UPDATE/DELETE 触发器拒绝，或独立 schema/角色+撤销所有改删权限）；关键证据表（`order_confirmations`、`order_reservation_ledger`、`order_status_history`、价格审批、财务/履约台账）同样不可改删；owner/migrator 也仅通过受控维护流程；**禁止**用业务 API 修改/删除审计；测试直接 SQL（runtime/owner）验证拒绝/受控。
- **P35-G02 字段完整**：每条审计至少记录：事件 ID/时间（DB 时钟）、actor（id/type/label/当时角色）、动作、target（类型/ID）、变更前/后值（或安全 diff）、原因、来源 IP（按隐私策略存储/哈希）、user-agent（截断/哈希）、request/correlation ID、审批/step-up 引用、结果（成功/失败）、租户/企业（适用时）；登录成功/失败/锁定、退出、改密/重置、2FA 绑定/验证/失败/重置/恢复码使用、会话撤销、step-up 签发/失败/消费、权限/角色变更、客户转交、审批、库存/价格/订单/财务/履约/售后、上传/下载/导出、配置/告警/备份/恢复、审计读取/导出、隐私删除。**同一事务**写入：业务提交成功则审计必须成功，失败则回滚；失败动作也要审计（独立事务/受控）。
- **P35-G03 集中脱敏**：统一 `audit` writer 做字段白名单/敏感键拒绝（password、newPassword、currentPassword、totp、otp、secret、token、cookie、authorization、apiKey、webhookKey、botSecret、smtpPassword、backupKey、recoveryCode、session、csrf、stepUpToken 等）；嵌套对象/数组递归；字符串长度截断；禁止完整请求体/响应体；审计详情不得含完整凭证或可重放令牌；测试注入敏感键/值断言不落库、不落日志。
- **P35-G04 在线 365 天与归档**：普通审计在线保留**至少 365 天**；到期（如 >365 天）由归档任务迁移到**加密归档**（AES-256-GCM；密钥独立于 DB/备份/应用；AAD 绑定记录 ID/批次；清单/校验和；密钥版本/轮换）；归档前校验行数/哈希；归档后在线表可删除已归档且已验证的记录（分批次、可回滚/可重放、幂等、行锁/任务锁）；**关键业务证据独立保留策略**（财务/订单/库存/审批/审计轨迹，按法定期限与 Owner/法务确认；不得被 365 天归档任务误删或覆盖）；`LEGACY-VERIFY` 的五年/法定期限未核实前，**保守保留、不自动销毁**；归档保留证据与索引；Owner/法务确认前不得设置销毁期限。
- **P35-G05 归档检索与恢复**：归档元数据/索引可检索（时间/actor/动作/target/企业/request id），正文按需解密；恢复演练可在隔离环境检索并校验哈希/完整性；归档文件异地加密保存（与 P36 同等级，密钥分离）；归档任务日志/审计（无密钥）；归档失败告警与重试；损坏/密钥缺失时 fail-closed（不静默丢弃）。
- **P35-G06 关键证据与隐私删除**：`R08-Q13`：关键业务数据逻辑删除/归档；法定及隐私删除独立受控流程。隐私删除必须：法务/Owner 批准、范围与法律依据记录、最高管理员 step-up、审计、可验证执行（不破坏法定/关键证据）、通知/记录；不得通过审计归档/普通删除绕过；不得因隐私删除破坏财务/库存/订单证据；测试独立流程与证据保留。
- **P35-G07 访问控制与导出**：审计读取需 `audit.read`（admin/auditor，P10 定稿）；普通管理员/经理/销售不可读全量审计（按数据范围）；审计导出/批量下载需独立权限+step-up+列白名单+防公式注入+审计；安全中心不得向无权限角色显示审计/会话/告警；审计 API 分页/限流/大小限制；不得泄露他租户审计（如按企业范围）。
- **P35-G08 安全中心与权限加固**：安全中心（P09/P10 页面）支持本人会话查看/撤销、2FA 管理、恢复码、登录记录、管理员告警配置；仅本人或授权管理员可见；不显示 secret/token 全文；权限加固：最小权限、默认拒绝、敏感权限独立授予、变更 step-up+审计+撤会话、定期权限复核、无隐式提权（角色继承/通配符/管理员自动获得全部业务写需按 R02 核对）；与 P10 权限矩阵一致。
- **P35-G09 监控与告警**：登录失败激增、越权/CSRF/step-up 失败、审计写入失败、归档失败/积压、备份年龄；阈值可配（最高管理员）；告警走 P34/P33（无 C3）；审计/告警失败本身可观测；与 P34 独立通道联动。
- **P35-G10 不破坏现有原子性**：审计写入与业务同事务；`writeAudit` 审计失败应使业务回滚（或按风险分类明确）；密码/会话原子性（Issue #12）保持；新增审计动作不泄露敏感数据；既有测试不弱化。

#### 3.4.2 P35 测试用例

| 用例 | 场景 | 期望 | 规则/AT |
|---|---|---|---|
| TC-AUD-01 | 追加性：runtime 直接 `UPDATE/DELETE audit_logs`；改历史业务证据表；DDL；owner 触发/维护 | runtime 全部拒绝；历史证据不可改删；DDL 拒绝；有受控维护例外且审计 | AT44/AT47 |
| TC-AUD-02 | 字段矩阵：每个高风险/认证事件（含失败） | actor/角色/target/前后值/reason/时间/来源/request id/step-up/审批/结果齐全；同一事务 | AT43/AT47 |
| TC-AUD-03 | 脱敏：审计调用注入 password/secret/token/cookie/key/recovery code；嵌套/数组/长文本 | 无敏感值入审计/日志；安全截断；测试扫描 DB/日志 | AT43/AT47 |
| TC-AUD-04 | 登录失败/锁定/越权/CSRF/step-up 失败审计 | 均记录；不存在的账号不泄露；限流下不刷爆审计（聚合/上限） | AT42/AT43/AT47 |
| TC-AUD-05 | 事务一致性：业务失败/审计插入失败（故障注入） | 业务与审计同回滚；无半状态；不丢审计 | AT47 |
| TC-AUD-06 | 365 天边界：364/365/366 天记录（注入时间）；在线/归档 | 364/365 在线；>365 按策略归档；不误删关键证据；边界可配置并有审批 | AT47 |
| TC-AUD-07 | 归档加密与密钥：密文、AAD、篡改、密钥缺失/轮换 | 无明文归档；篡改失败；缺密钥 fail-closed；轮换可解密/重加密；密钥独立 | AT47 |
| TC-AUD-08 | 归档完整性与幂等：并发任务、崩溃重跑、重复归档、行数/哈希不一致 | 不重复/不丢失；校验失败不删除源；可重放；任务锁有效 | AT47 |
| TC-AUD-09 | 关键证据保留：财务/库存/订单/审批/确认/预留账本/审计轨迹在归档任务后 | 全部保留、可检索；不被 365 天任务删除；策略文档/法务确认 | AT47/R08-Q07/Q13 |
| TC-AUD-10 | 归档检索与恢复：隔离环境解密、索引查询、哈希/完整性 | 可检索、可校验、可审计；无密钥不泄露；恢复演练记录 | AT47 |
| TC-AUD-11 | 隐私删除：法务/Owner 批准、step-up、范围、执行、审计、证据保留 | 独立受控；不破坏关键证据；无越权删除；可验证 | R08-Q13、AT47 |
| TC-AUD-12 | 访问控制：auditor/admin/经理/销售/客户访问审计/安全中心/导出 | 仅授权角色；数据范围正确；导出需权限+step-up；跨租户不可见 | AT44/AT47 |
| TC-AUD-13 | 审计导出：CSV/XLSX 公式注入、列泄露、缓存、文件名、限流 | 公式中和；列白名单；附件/no-store；审计；限流 | AT36/AT44/AT47 |
| TC-AUD-14 | 安全中心：本人会话/撤销、2FA/恢复码、登录记录；他人会话/管理员视图 | 仅本人或授权管理员；无 secret/token 全文；撤销生效；审计 | AT42/AT44 |
| TC-AUD-15 | 权限加固（与 P10）：最小权限、敏感变更 step-up+撤会话、无隐式提权、定期复核 | 矩阵测试通过；无提权路径；复核记录 | R02/R08、AT44 |
| TC-AUD-16 | 监控告警：审计失败/归档失败/失败登录激增；告警不含 C3/密钥 | 告警到达；阈值/去重；无敏感泄露 | AT40/AT47 |
| TC-AUD-17 | 日志/错误/审计跨域扫描：密码、TOTP、恢复码、step-up、会话、密钥 | 响应/日志/错误/审计均无明文 | AT43/AT47 |
| TC-AUD-18 | 回归：既有 auth/order/inventory/并发测试；审计新增不弱化 | 全量通过；无关键 skip | AT47/AT49 |

---

### 3.5 P36 · 小时级恢复、异地加密备份与媒体/附件一致性恢复（R08-Q06/Q08/Q14、AT46）

**范围**：每日完整备份（DB+媒体/附件+配置）、加密异地、WAL/PITR 或等效小时级恢复、备份清单/校验/一致性、备份轮换、升级前备份、恢复审批/维护模式/验证/审计、RPO≤1h/RTO≤4h（Owner 批准目标）、月度检查/季度独立恢复演练、备份角色最小权限、密钥独立。**当前仅本地明文每日 dump + 媒体 tar；无加密/异地/PITR/演练；备份用 owner。**

#### 3.5.1 准入门禁

- **P36-G01 备份范围与频率**：每日完整备份覆盖 DB（全量逻辑或物理基备）、媒体文件、附件/单据（随域上线）、配置恢复包（Caddy/Compose/env 引用/密钥版本/发布清单，不含明文密钥）；WAL 归档/PITR 或等效小时级 DB 恢复；备份失败/年龄监控与告警；升级/迁移前必须完成可恢复备份（自动或门禁步骤）。
- **P36-G02 加密与密钥保管**：备份在生成/传输/静态均加密（AES-256-GCM 或经批准等效）；密钥独立于 DB、媒体卷、备份目录、应用服务器（受控密钥库/离线介质/密钥托管）；密钥文件 0600、最少持有人；轮换流程；密钥丢失=不可恢复（需演练/托管）；禁止把密钥写入备份 manifest/日志/Compose 默认值；WIP `backup-encrypted.sh` 的 key 文件+校验模式可作起点，但需接入自动化与密钥分离。
- **P36-G03 异地与防篡改**：至少一份加密副本离主机/离站点（不同故障域/云存储/异地备份机；Owner 指定）；异地凭据最小权限；传输加密；保留策略（默认 30 天，按法规/业务调整）与不可变/防勒索（对象锁/离线/写一次）评估；禁止只存 `./backups` 同盘；禁止用业务 owner 凭据备份；备份服务专用角色仅 `SELECT`/读取所需（pg_dump 只读；无业务写；无 DDL；无审计改删），媒体只读挂载（现有 `docker-compose.yml:134` 保持）。
- **P36-G04 清单、校验与一致性**：每次备份生成 manifest（时间、DB 迁移版本、schema version、文件清单/大小/SHA-256、工具版本、备份类型）；DB dump 与媒体/附件/配置对应同一恢复点；备份后校验（可读/校验和/必要标的物），失败告警并重试；备份轮换不得删除最后可用点/关键证据；恢复前验证清单/校验和，损坏即拒绝。
- **P36-G05 恢复治理（R08-Q08）**：恢复/重大维护必须最高管理员批准 + step-up + 原因 + 审计 + 通知；维护模式阻断新写入（API/worker）并在验证后解除；恢复前保存当前状态快照/评估新增真实交易（禁止静默覆盖）；优先隔离恢复验证（staging/独立项目）通过后再切换；禁止网页直接恢复 DB/shell；恢复后核对：schema/迁移、订单/库存/预留/审计/财务/附件一致性、runtime 角色重新授权、审计连续/追加性、双人复核；恢复失败回滚预案；回滚旧镜像先验证 schema 兼容；优先前向修复。
- **P36-G06 RPO/RTO 与演练**：明确并实测 RPO≤1h、RTO≤4h（Owner 批准的目标；未批准前记录为建议值，不宣称达标）；每季度隔离恢复演练（DB+媒体+附件+账户/2FA 配置/审计）；每月安全/备份检查；记录实际恢复点/耗时/问题/改进；演练不触碰生产卷/数据（`CONFIRM_*`、独立项目、只读源）；恢复演练含密钥托管/外部监控/2FA 恢复路径。
- **P36-G07 审计与告警**：备份开始/成功/失败/年龄、异地复制、恢复请求/批准/执行/验证/回滚、维护模式开关、密钥轮换均审计（无密钥）；备份年龄/失败/容量告警；外部探活（P34）覆盖服务宕机；备份日志不含密钥/连接串/业务明文。
- **P36-G08 环境隔离与升级**：staging/prod 独立 Compose project/卷/密钥/端口/域名；恢复演练不得用生产数据到非生产（除非脱敏/批准）；升级前备份与发布清单；滚动/回滚步骤验证；禁止 `down -v` 生产卷；升级失败回滚或前向修复流程；Owner 批准记录。
- **P36-G09 附件/媒体一致性**：恢复后 DB 引用的媒体/附件文件与卷内容一致（新增/缺失/校验和/孤儿）；媒体恢复保留现有 `media-restore.sh` 的校验/暂存/回滚/清单能力（`scripts/media-restore.sh:50-91,194-263`）并扩展到附件/单据；备份/恢复需处理新存储位置与权限（node uid 1000）。
- **P36-G10 小时级恢复能力**：启用 WAL 归档到独立加密存储或等效快照/增量方案；验证可恢复到 1 小时内任意时间点（至少每小时恢复点）；恢复点包含 media/附件到对应时间的一致性（或明确补偿）；演练记录实际 RPO。

#### 3.5.2 P36 测试用例

| 用例 | 场景 | 期望 | 规则/AT |
|---|---|---|---|
| TC-BAK-01 | 每日全量：DB+媒体+配置；manifest/校验和；重跑 | 完整、可校验、幂等；manifest 与内容一致；失败告警 | AT46 |
| TC-BAK-02 | 加密：静态/传输；密钥缺失/错误/权限；篡改备份 | 无明文；缺密钥不可恢复且 fail-closed；篡改校验失败；密钥 0600/独立 | AT46 |
| TC-BAK-03 | 异地：复制到批准目标（Owner 环境）；目标不可达；凭据最小权限 | 副本可校验；不可达告警重试；凭据不能写业务/删审计；离站验证 | AT46 |
| TC-BAK-04 | 备份角色：专用 DB 角色只读；尝试写业务/DDL/审计改删；媒体只读 | 全部拒绝；备份成功；与 owner 分离 | AT46/AT44 |
| TC-BAK-05 | 隔离恢复：新项目/新卷；DB+媒体+附件+2FA/审计；核对订单/库存/预留/流水/文件 hash/审计连续/runtime 重授权 | 全部一致；可登录/2FA 恢复；审计追加性；无缺附件；runtime 权限正确 | AT46 |
| TC-BAK-06 | 损坏/截断/错误恢复点：校验和失败、半备份、错误 manifest、版本不匹配 | 拒绝恢复；不触碰目标；告警 | AT46 |
| TC-BAK-07 | 小时级恢复（WAL/PITR 或等效）：恢复到 T-15min/T-59min/T-61min；记录 RPO | 可恢复点/数据一致；RPO 实测记录；media 补偿策略明确 | AT46 |
| TC-BAK-08 | 恢复审批：无批准/无 step-up/普通管理员/过期/重放；维护模式；恢复前快照 | 全部拒绝；有批准则执行；维护模式阻断写入；前快照可回滚；审计 | R08-Q08、AT46 |
| TC-BAK-09 | 恢复失败/回滚：恢复中断、校验失败、API 启动失败、回滚 | 保持停机/回滚到前快照；不暴露半恢复；人工步骤记录；告警 | AT46 |
| TC-BAK-10 | 升级前备份与回滚：迁移前备份；回滚旧镜像 schema 兼容；前向修复 | 备份存在且可恢复；不兼容回滚被阻止/前向修复；记录 | AT46/AT50 |
| TC-BAK-11 | 恢复后验证：订单/库存/预留/审计/2FA/附件/媒体 hash/运行时权限/审计追加 | 全项通过；断言脚本/报告；差异处理 | AT46 |
| TC-BAK-12 | 保留/轮换：30 天；最后可用点；关键证据；删除/防勒索 | 不误删关键证据/最后点；保留策略生效；不可变/离线评估 | AT46 |
| TC-BAK-13 | 媒体/附件恢复：缺文件、损坏、孤儿、hash 不一致；现有 `media-restore` 安全测试保留 | 校验/回滚/拒绝；目标不破坏；记录差异 | AT46 |
| TC-BAK-14 | 密钥轮换/托管：旧密钥解密、新密钥加密、丢失演练 | 可解密/轮换；托管流程有效；无密钥泄露 | AT46 |
| TC-BAK-15 | 日志/审计/告警：备份/恢复/维护事件；无密钥/连接串/业务明文 | 字段完整、脱敏；告警到达 | AT46/AT47 |
| TC-BAK-16 | 调度/监控：备份任务失败/超时/磁盘满/异地失败/备份年龄 | 告警；重试；不静默；仪表可见 | AT46 |
| TC-BAK-17 | 隔离性：staging/prod 项目/卷/密钥/端口/域名；禁止 `down -v`/删卷 | 不串用；禁止操作被拦截/文档化；恢复演练不触生产 | AT46/AT45 |
| TC-BAK-18 | 演练与周期：季度隔离恢复、月度检查、RPO/RTO 实测、Owner 记录 | 有记录/时间线/问题闭环；Owner 验收 | AT46/AT50 |

---

### 3.6 P37 · 生产 Real-only、Docker/HTTPS/网络、发布与 CI 门禁（R08-Q09/Q10、AT45/AT49/AT50）

**范围**：生产强制 Real、HTTPS、Secure Cookie；Mock/演示管理员/旧镜像/缺密钥启动失败；PG/API 公网不可达；不可变镜像/发布清单；CI 构建测试、手动批准部署；主机/网络/SSH/监控/备份/维护/回滚；staging/prod 隔离。**当前部分在制品（`Dockerfile.web`、`src/App.tsx`、`deploy/docker-compose.production.yml`、`deploy/Caddyfile.production`、`scripts/v1/prod-preflight.mjs`、`release-manifest.mjs`）未完成闭环。**

#### 3.6.1 准入门禁

- **P37-G01 Real-only 双重 fail-closed**：生产 Web 镜像必须以 `VITE_REAL_AUTH=true` 且 `VITE_DEPLOYMENT_ENV=production` 构建（`Dockerfile.web:9-20` 在制品方向正确）；构建期若无 Real 标志必须失败；运行期若生产 bundle 非 Real 必须显示配置阻断页且**不加载 Mock 工作区/演示管理员**（`src/App.tsx:221-256` 方向正确）；生产镜像/构建产物不得包含演示账号、演示数据、Mock 入口；CI 对产物做断言（如 grep/Playwright 阻断页）。
- **P37-G02 生产配置 fail-closed**：`NODE_ENV=production`；`COOKIE_SECURE=true`（生产下 `false` 必须启动失败，不得仅默认）；`TRUST_PROXY=1`（且仅 1 跳；不得 `true`）；内部会话 `0.5h/12h`、客户 `24h/30d`；`SECURITY_ENCRYPTION_KEY` 必须存在且 32B 高熵（缺失/弱/占位符启动失败）；`POSTGRES_PASSWORD`/`RUNTIME_DB_PASSWORD`/URL 必须非占位符、≥16/高熵；**API `DATABASE_URL` 必须使用非 owner/非 superuser 运行时角色**并在启动时断言（`current_user` 非 superuser、非 owner、无 DDL/审计改删）；`MIGRATION_DATABASE_URL` 仅 migrate 使用；外部通道无凭据时显式关闭；`TRUST_PROXY`/`COOKIE_SECURE`/`VITE_*` 检查写入 preflight 并阻断部署；唯一生产 Compose/Caddy 文件，废弃/标注旧 example 防止误用。
- **P37-G03 HTTPS 与响应头**：仅 Caddy 暴露 80/443；HTTP→HTTPS 重定向；TLS 1.2+（Caddy 默认/显式）；HSTS（含预加载评估）；CSP（收紧 `connect-src` 为 `'self'`；若确需 WS 则明确批准来源）；X-Content-Type-Options/Referrer-Policy/X-Frame-Options/Permissions-Policy；移除 `Server`/版本头；API 响应同样带基础安全头且认证响应 `no-store`；CI/E2E 断言响应头；真实浏览器控制台零 CSP 违例。
- **P37-G04 网络与端口隔离**：仅 Caddy 80/443 发布；PG 5432、API 4000、worker、备份不发布主机端口；`docker compose config` + 主机端口扫描/`docker compose port` 断言；生产使用内部网络（db/api/migrate/backup 不直连公网，web 仅在 edge/private）；UAT Compose 的 `internal: true` 可作模板（`scripts/v1/uat.compose.yml:5-28`）；防火墙仅 80/443 与受限 SSH；SSH 仅密钥、限管理来源、禁密码/root 直登；主机 Ubuntu 24.04 LTS 补丁、时钟同步、磁盘/日志轮转、Docker 权限最小化。
- **P37-G05 镜像与发布不可变**：生产镜像使用不可变 tag/`@sha256` digest（禁止 `:v1-dev`/`:latest`）；发布清单（`release-manifest.mjs` WIP）含 commit、web/api/migrate digest、迁移版本/校验和、配置 schema、构建标志；构建在 CI/可信环境完成，不在 4GB 生产机现场编译大项目；发布需 Owner 批准与人工步骤；禁止自动部署/自动合并/打正式 tag；保存上一版 release/Compose 配置用于回滚/前向修复。
- **P37-G06 初始人员与引导**：生产不预置默认/演示管理员；初始人员由 Owner 提供；首管理员通过受控 CLI（随机/安全输入、15+ 弱口令检查、强制改密+2FA）；不在仓库/日志/文档写初始密码；创建/重置审计；MFA 恢复责任人/Runbook Owner 确认。
- **P37-G07 CI 门禁（AT49）**：CI 必须含 TypeScript（前后端）、单元、API、PG 集成、Docker smoke、Real E2E、**安全测试套件**（2FA/step-up/CSRF/IDOR/上传/导出/SSRF/审计/备份/生产配置）；全部必需项通过、无关键 skip；安全测试不得只在本地；CI 权限最小化；依赖锁定/`npm ci`；Actions 按 SHA 固定、基础镜像按 digest；依赖漏洞/密钥扫描/SAST/容器扫描；测试/构建凭据非生产且不落日志/制品；`down -v` 仅限 CI 隔离项目并加保护。
- **P37-G08 监控、告警与运维**：`/api/health`、`/api/ready`（HTTPS 内部探测）、DB/API/worker 心跳、备份年龄、证书到期、磁盘/CPU/内存/错误率/outbox lag；严重异常走站内+邮件+WS（P33/P34）；服务器全宕机由外部监控探活；告警阈值与值班；维护模式；事故/恢复/回滚 runbook；月度安全检查/季度恢复演练（P36）；日志轮转与保留、NTP、备份。
- **P37-G09 部署与变更管理**：Owner 批准窗口；部署前审核 commit/digest/CI/清单/备份；在批准窗口拉取签核镜像、迁移、启动、健康/版本/schema/权限/登录/2FA/目录/订单/备份验证；禁止 `down -v`/删卷/破坏性测试；部署记录（批准、commit/digest、时间、迁移、证据、备份恢复点、操作人）；回滚先验 schema 兼容；生产写操作/恢复/维护需最高管理员批准；RC 试运行小范围、对账、隐私检查、Owner 认可后全面开放。
- **P37-G10 staging/生产隔离**：独立 Compose project、卷、数据库、密钥、端口、域名、备份目的地；staging 数据/密钥不得混用生产；测试数据不得进生产；UAT/CI 项目命名与标签隔离（`scripts/v1/uat.py:95-128` 可参考）；旧 `deploy/*.example` 与在制品新文件不得同时被不同 operator 使用；部署文档只指向唯一批准路径。
- **P37-G11 生产初始环境（Owner/环境门禁）**：域名/DNS/TLS 合规；服务器规格 2 vCPU/4 GB 起步（压测后扩容）；独立备份目的地与密钥保管；企业微信真实租户/邮件/WS/外部监控凭据与测试群；真实设备 Safari/Chrome；Owner UAT；未满足时明确 `Owner/Environment gate pending`，不得宣称上线就绪。

#### 3.6.2 P37 测试用例

| 用例 | 场景 | 期望 | 规则/AT |
|---|---|---|---|
| TC-PROD-01 | 构建 fail-closed：`VITE_DEPLOYMENT_ENV=production` + `VITE_REAL_AUTH=false`；缺省构建 | 构建失败（`Dockerfile.web` 守卫）；生产镜像必为 Real；产物无 Mock 入口/演示管理员 | AT45 |
| TC-PROD-02 | 运行 fail-closed：生产 bundle 非 Real 启动；Mock 演示管理员直接访问 | 阻断页/不加载演示；无演示数据/管理员可用；E2E 断言 | AT45 |
| TC-PROD-03 | 启动矩阵：`COOKIE_SECURE=false`、`TRUST_PROXY=true/0`、缺失/弱/占位符 `SECURITY_ENCRYPTION_KEY`、占位 DB 密码、缺 `DATABASE_URL`、API 用 owner/superuser | 生产启动/预检失败；错误不泄露密钥；合法配置通过 | AT45 |
| TC-PROD-04 | 端口/网络：`docker compose config`、`compose port`、主机监听、容器间访问；UAT/生产网络 | 仅 80/443 公开；PG/API 不可达公网；api/db 不出网（除批准 egress）；无主机 5432/4000 | AT45 |
| TC-PROD-05 | HTTPS/Cookie：HTTP→HTTPS、TLS 版本/证书、HSTS/CSP/headers、Set-Cookie 属性、`__Host-`；API 头；`no-store` | 重定向/头正确；CSP 无违例；Cookie Secure/HttpOnly/SameSite；`no-store`；无 `Server` | AT45 |
| TC-PROD-06 | 镜像/发布：tag/digest、release manifest、迁移校验和、旧镜像回滚约束、构建不在生产 | digest 固定；清单一致；旧 tag 被拒；迁移不匹配阻止；回滚/前向修复记录 | AT45/AT50 |
| TC-PROD-07 | 初始人员：无默认管理员/演示账号；首管理员 CLI 15+/2FA；默认/弱口令拒绝；恢复责任/流程 | 无默认凭据；强制改密+2FA；恢复流程文档/演练 | AT45/AT41 |
| TC-PROD-08 | 真实浏览器/设备：生产构建 Chrome/Safari、桌面/移动；CSP/控制台/网络；登录/2FA/业务 | 无 console 错误/CSP 违例；关键流程通过；无演示内容 | AT45/AT49 |
| TC-PROD-09 | CI：类型/单元/API/PG 集成/Docker smoke/Real E2E/安全套件；关键 skip；权限；secrets | 全部必需通过；无关键 skip；无仓库 secret；权限最小；报告可查 | AT49 |
| TC-PROD-10 | CI 供应链：Actions SHA、基础镜像 digest、依赖审计、secret scan、SAST/容器扫描 | 固定版本；扫描通过或记录 accepted risk；无自动部署 | AT49/AT50 |
| TC-PROD-11 | 部署演练（隔离/staging）：备份→审核→拉取 digest→迁移→健康/schema/权限/登录/2FA/订单/备份验证→记录 | 全流程通过；无 `down -v`；Owner 批准/记录；回滚/前向修复可用 | AT45/AT50 |
| TC-PROD-12 | 隔离：staging/prod 项目/卷/密钥/端口/域名/备份；旧 example 不可误用 | 无串用；配置唯一；文档/脚本指向批准路径 | AT45 |
| TC-PROD-13 | 失败场景：缺密钥/DB/备份/外部凭据、证书失败、磁盘满、DB 不可达、备份失败、OWASP 头扫描 | 告警/降级/fail-closed；业务不静默错误；恢复步骤 | AT45/AT50 |
| TC-PROD-14 | 生产安全负向抽检（只读/隔离）：未授权 API、默认路径、演示接口、旧脚本、调试端点、目录/端口扫描 | 无未授权访问/调试面/演示面；仅预期端口/路径 | AT45/AT44 |
| TC-PROD-15 | 外部探活/告警（Owner 门禁）：停 API/web/db/整机；站内/邮件/WS/外部监控 | 管理员收到；恢复通知；时间线/记录 | AT40/AT50 |
| TC-PROD-16 | Owner 真实样本端到端、阶段验收、RC 试运行/对账、生产批准/故障预案 | 记录完整；Owner 签收；不宣称未验证就绪 | AT50 |

## 4. 基线审核发现（F-01 – F-15）

> 说明：F-01–F-05 为**阻断级**（其中多项为 P09/P35/P36/P37 计划内待实现项，但按 `AT41–AT47/AT45` 必须在 RC/生产前关闭）；F-06–F-09 为**高危**；F-10–F-14 为**中危**；F-15 为**低-中**。每条给出可静态证明的代码/配置证据；F-01/F-08/F-10/F-15 附只读探针输出。修复落点为建议，最终按团队写作用域与 Lead 集成安排执行。

### 4.1 阻断级发现

#### F-01 · [阻断] 2FA / step-up / 恢复码缺失；密码策略仅 12 位且无弱密码检查

- **规则/AT**：R08-Q01、R08-Q02、R08-Q04、R08-Q05；R09-Q14；AT41、AT43、AT-AUTH-01；主规格 §9。
- **证据**：
  - 已提交基线的迁移 `apps/api/migrations/001`–`009` 无 MFA / 恢复码 / step-up / 访问变更历史表；`apps/api/src/auth/routes.ts:24-100` 仅有 `csrf/login/session/logout/dismiss-password-reminder/locale/change-password`；`apps/api/src/app.ts:70-87` 无 MFA 门禁；`apps/api/src/config/env.ts:5-21,89-104` 无 `SECURITY_ENCRYPTION_KEY`/MFA 配置。`grep -rn 'mfa\|step_up\|stepUp\|recovery' apps/api/src/app.ts apps/api/src/auth apps/api/src/config/env.ts` 无命中。
  - 密码策略 `apps/api/src/auth/password.ts:56-73` 仅检查：≥12、≤128、含字母与数字、不包含完整 username；**没有** 12/15 区分、弱口令库、重复/序列/键盘模式、邮箱本地部分、产品名检查。`create-admin.ts:55-56` 复用同一策略；`auth/service.ts:269-272` 改密复用同一策略。
  - 只读探针（加载仓库已构建的 `apps/api/dist/auth/password.js`，与 `src/auth/password.ts` 同逻辑；不连接数据库）：
    ```text
    "Password1234"       => {"valid":true}
    "aaaaaaaaaaaa1"      => {"valid":true}
    "AOKING2026aoking"   => {"valid":true}
    "correct-horse-battery-9" => {"valid":true}
    "LongEnoughPassw0rd!" => {"valid":true}
    ```
    即 12 位弱口令与明显重复模式被接受；`admin@example.test` 场景下 `AOKING2026aoking` 也不被拒绝。
  - 工作树在制品（截至快照，未跟踪、未接入）：`apps/api/src/security/{keys,mfaSecret,totp,recoveryCodes,stepUp}.ts`、`apps/api/migrations/011_v1_commercial.sql:31-201`（`mfa_enrollments`、`mfa_recovery_codes`、`step_up_challenges`、`access_change_history`、`auth_sessions.mfa_pending/mfa_verified_at`）。但 `app.ts`/`auth/*` 未 import 这些模块；`provision-runtime-role.ts` 未授予新表；`docker-compose.yml`/`.env.example`/`deploy/docker-compose.production.yml` 未注入 `SECURITY_ENCRYPTION_KEY`；无路由/数据库集成测试，仅有 `security*` 单测（`apps/api/tests/unit/security*Test.ts`）。**不得视为已实现。**
- **影响**：内部人员全部单因素；高价值操作（退款/冲销/底价/权限/删除）仅凭会话即可执行；12 位弱口令可被撞库/猜解；AT41/AT43 不可能通过。
- **建议修复落点**：P09（`backend-ops` 实现 + Lead 集成）：`auth/password.ts` 策略升级；`auth/service.ts` 登录/绑定/验证/改密/重置；`auth/routes.ts` + 新 MFA 路由；全局 MFA 中间件（默认拒绝）；`app.ts` 装配；`config/env.ts` 注入安全密钥；`db/provision-runtime-role.ts` 新表最小授权；迁移 011 校验；`.env.example`/Compose/生产覆盖；按 §3.1 全部门禁与 `TC-P09-*`。
- **验证**：`TC-P09-01`–`TC-P09-24`；弱口令样本集；`migrations/011` 迁移夹具；`authRbac`/`passwordConcurrency` 回归。

#### F-02 · [阻断] 内部 idle 默认 2 小时且被既有测试固化；任意已认证请求/轮询均续期

- **规则/AT**：R08-Q03；AT42；主规格 §9；`AT-AUTH-01`。
- **证据**：
  - 默认值四处一致地错误：`apps/api/src/config/env.ts:96`（`INTERNAL_SESSION_IDLE_HOURS` 默认 2，最大 24）、`docker-compose.yml:59`（默认 2）、`.env.example:33`（2）、`apps/api/src/auth/session.ts:8`（仅 absolute 默认 12）。UAT 脚本已显式覆盖为 0.5 小时（`scripts/v1/uat.py:125`），说明团队已知默认值与规则冲突。
  - 既有测试**固化** 2 小时：`apps/api/tests/integration/authRbac.test.ts:777-798`（`it('expires idle customer sessions and uses 2h internal idle sessions')`、`expect(idleHours).toBeGreaterThan(1.9); ... < 2.1`，测试配置 `:28` `internalSessionIdleHours: 2`）。
  - 续期逻辑不区分请求性质：`apps/api/src/auth/session.ts:176-186` 在 `findSession()` 中对每个通过认证的请求无条件 `UPDATE auth_sessions SET last_seen_at=$2, idle_expires_at=$3`；`requireAuth`（`:275-298`）是所有业务路由入口。因此任何后台轮询（未来通知未读数/心跳/任务状态）、`GET /api/auth/session`、甚至攻击者用被盗 Cookie 的低频探测都会延长闲置。当前前端仅在挂载时 `getSession`（`src/auth/RealAuthGate.tsx:65-80`）尚无周期性轮询，但 P16/P33 通知与监控将引入轮询，按现实现将直接破坏 AT42「后台轮询不续闲置」。
  - 过期判断用 Node 时钟（`session.ts:164-166`）而事务内复验用 DB 时钟（`orders/access.ts:76-82`）；时钟漂移会导致边界不一致（低风险，但应在 P09 统一为 DB 时钟）。
  - 在制品 `deploy/docker-compose.production.yml:19-22` 已设 `INTERNAL_SESSION_IDLE_HOURS: "0.5"`，但仅覆盖使用该 overlay 的部署；基线/默认/测试仍为 2h，且没有启动断言防止 `INTERNAL_SESSION_IDLE_HOURS` 在生产被配成 >0.5h。
- **影响**：AT42 失败；若生产误用基线 Compose/`.env`，内部会话闲置窗口 2 小时（为规则的 4 倍）；任何自动轮询会使 idle 永久不失效；内部账号被盗后窗口显著扩大。
- **建议修复落点**：P09：`env.ts` 默认改 0.5 并限制内部 idle 上限（≤0.5h）/absolute 上限 12h；更新 `docker-compose.yml`、`.env.example`、测试夹具与 `authRbac.test.ts:777-798`；在 `session.ts` 设计「默认不续期 + 显式活动端点/信号」或非续期端点白名单，并确保后台/轮询/心跳不触发续期；统一 DB 时钟；生产启动断言（`deploy/docker-compose.production.yml` + `env.ts`）；`TC-P09-13`/`TC-P09-14`。
- **验证**：30m/12h、24h/30d 边界；轮询 >30m 后 401；absolute 硬上限；DB 时钟；测试更新。

#### F-03 · [阻断] 备份未加密/未异地/无小时级恢复；备份容器使用 DB owner 账号；恢复无审批/维护模式/恢复前快照

- **规则/AT**：R08-Q06、R08-Q08、R08-Q14；AT46；主规格 §9。
- **证据**：
  - `scripts/backup-container.sh:18-50`：每日 `pg_dump -Fc` 明文写入 `/backups`，媒体 `tar -czf` 明文；仅 `chmod 600` + 30 天本地清理；无加密（无 openssl/gpg/KMS）、无异地、无 manifest/checksum、无 WAL/PITR、无小时级恢复；`docker-compose.yml:111-144` 的 backup 服务仅挂载 `./backups`（`:133`）与媒体只读（`:134`），无异地目标/密钥。
  - 备份凭据过宽：`docker-compose.yml:124-130` 使用 `PGUSER: ${POSTGRES_USER}`（postgres 初始化 owner/超级用户）与 `PGPASSWORD: ${POSTGRES_PASSWORD}`；违反「备份服务不持有不必要业务写权限」；`scripts/verify-compose.sh:293-330` 只验证端口/镜像无 DB 密码/运行时角色不能 DDL，未验证备份角色。
  - 恢复治理不足：`scripts/db-restore.sh:19-30` 仅检查 `BACKUP_FILE`/`CONFIRM_RESTORE=yes`/`CONFIRM_DB`；`:43-57` 直接 `pg_restore --clean --if-exists` 覆盖当前库；`:63-68` 重跑 migrate 后 `restore_stack` 直接重启 API/web；**无**最高管理员批准/step-up、维护模式、恢复前快照、新增交易差异评估、隔离验证、恢复后一致性校验、恢复审计；无「禁止网页恢复」 enforcement（当前也无网页恢复端点，但治理流程未定义）。
  - 媒体恢复反而较完善：`scripts/media-restore.sh:50-91` 校验 gzip/成员相对路径/无 `..`/无符号链接，`:194-263` 暂存卷、停止 API、前快照、回滚、manifest 校验；可作为 DB 恢复与附件恢复的基准。
  - 在制品：`scripts/v1/backup-encrypted.sh`（openssl 加密+`--verify`+可选 rclone/rsync 异地+0600 密钥文件）与 `scripts/v1/restore-drill.sh` 未纳入 Compose/CI/runbook，未测试；`migrations/014_v1_intelligence_ops.sql:493-531` 规划了 `backup_runs`/`restore_drills`；`docker-compose.yml` 与生产覆盖未改 backup 服务。
- **影响**：主机/备份目录被读取即泄露全部业务数据；单机故障/勒索丢失全部；备份用 owner 凭据被攻陷可写业务/改审计；恢复可静默覆盖新交易、无审批/审计；AT46 失败。
- **建议修复落点**：P36/P37：新增只读备份角色（仅 SELECT/所需序列，无写/无 DDL）；`backup-container.sh` 加密（AES-256-GCM/openssl）与 manifest/checksum；WAL 归档/PITR 或等效小时级；异地加密与密钥独立；备份年龄/失败告警；恢复脚本加批准/step-up/维护模式/前快照/隔离验证/后校验/审计；禁止网页恢复；升级前备份；RPO/RTO 演练；将 `backup-encrypted.sh`/`restore-drill.sh` 接入 Compose/CI/runbook 并测试；`TC-BAK-01`–`TC-BAK-18`。
- **验证**：隔离恢复→订单/库存/预留/审计/2FA/附件 hash 一致；无密钥/损坏拒绝；备份角色越权失败；恢复审批/维护模式/回滚；小时级恢复点；RPO/RTO 记录。

#### F-04 · [阻断] 审计无 365 天加密归档与关键证据独立保留；字段/来源/集中脱敏不完整

- **规则/AT**：R08-Q07、R08-Q13；AT43、AT47；主规格 §9。
- **证据**：
  - `apps/api/src/audit/audit.ts:19-35`：`writeAudit` 仅写 `actor_type/actor_id/actor_label/action/target_type/target_id/details`；无 request ID、来源 IP/UA、当时角色、审批/step-up 引用、结果、变更前后结构化字段（部分塞在 `details`）；无集中脱敏/键白名单——调用方传入什么就写什么。当前调用方未传密码/密钥（`grep` 核对），但这是依赖自觉而非强制。
  - `apps/api/migrations/002_auth_rbac.sql:123-137` 的 `audit_logs` 无上述列；`apps/api/src/admin/routes.ts:217-226` 原样返回 `details`；无归档/保留策略/关键证据分类表；`grep -rn 'archive\|retention' apps/api/migrations/001–009` 无命中。
  - 失败/越权/锁定无审计：`auth/service.ts:197-199` 登录失败仅记 `login_attempts`，未写审计；`auth/service.ts:139-145` 429 无审计；CSRF 失败（`http/csrf.ts:33-40`）无审计；step-up 尚不存在。
  - 追加性：runtime 角色仅 `INSERT/SELECT`（`provision-runtime-role.ts:93-104`，良好）；但 owner/迁移连接仍可改删；无 DB 触发器/哈希链/对象锁；`audit_logs` 在线表无保留/归档；关键业务证据（`order_confirmations`、`order_reservation_ledger`、`order_status_history`、未来财务/履约台账）无独立保留策略；无隐私删除受控流程。
  - 在制品：`migrations/014_v1_intelligence_ops.sql:412-486` 已规划 `audit_retention_policies`/`audit_archive_runs`/`audit_archive_items`/`audit_logs_archived_idx`，但无归档任务/密钥/路由/测试；`provision-runtime-role.ts` 未授权新表。
- **影响**：AT47 失败；无法证明关键操作可追溯/未篡改；无法满足 365 天在线+加密归档+关键证据长期保留；失败登录/越权不可见；未来审计可能误写敏感字段。
- **建议修复落点**：P35/P36：统一审计 writer（字段完整+集中脱敏+request ID+来源+角色快照+审批/step-up 引用+DB 时钟）；同事务写入；失败登录/锁定/CSRF/step-up/权限/恢复/导出等覆盖；追加性 DB 触发器/权限+关键证据表保护；365 天归档任务（加密、密钥独立、清单/校验/索引/恢复/幂等/告警）；关键证据独立保留（LEGACY-VERIFY 未清前保守保留）；隐私删除独立审批/审计；安全中心/权限加固；`TC-AUD-01`–`TC-AUD-18`。
- **验证**：rbac runtime 改删拒绝；篡改/脱敏/边界/恢复/隐私删除；关键证据不误删；审计/日志/错误扫描无密钥。

#### F-05 · [阻断] 生产 fail-closed 不完整：示例/默认可落回 Mock 或不安全 Cookie；镜像非不可变；缺启动断言

- **规则/AT**：R08-Q09；AT45、AT49、AT50；主规格 §9；`R08-Q10`。
- **证据**：
  - 不安全默认：`.env.example:30` `COOKIE_SECURE=false`、`:45` `VITE_REAL_AUTH=false`、`:38` `TRUST_PROXY=0`、`:33` `INTERNAL_SESSION_IDLE_HOURS=2`；`docker-compose.yml:94` `VITE_REAL_AUTH: ${VITE_REAL_AUTH:-false}`；`Dockerfile.web:9` `ARG VITE_REAL_AUTH=false`。生产若照抄 `.env.example`（文档要求 `cp .env.example .env`）或直接 `docker compose up` 且未用 overlay，会得到 Mock 前端/非 Secure Cookie/2h idle。
  - `apps/api/src/config/env.ts:93`：`COOKIE_SECURE` 可显式 false 于 `NODE_ENV=production`，无断言；`env.ts:37-53` 只校验 URL 协议/主机，不校验 API 是否使用 runtime 角色、是否 owner/superuser、是否含占位符；`apps/api/src/index.ts:8-23` 无生产配置断言；`provision-runtime-role.ts:43-104` 仅在被调用时建角色，不验证 API 连接。
  - 镜像不可变：`docker-compose.yml:26,47,95` 默认 `:v1-dev`；`deploy/docker-compose.production.yml:14-51` 未强制 `@sha256` digest，仍可覆盖 `API_IMAGE/WEB_IMAGE`；基础镜像以标签固定（`Dockerfile.web:3,22`、`apps/api/Dockerfile:3,10`、`docker-compose.yml:5,112`）；无发布清单门禁接入部署。
  - 旧/新生产配置并存：`deploy/docker-compose.production.example.yml:1-33` + `deploy/Caddyfile.production.example:1-22`（缺 CSP）仍在仓库；在制品 `deploy/docker-compose.production.yml`（`:18` COOKIE_SECURE true、`:19-22` 0.5h/12h/24h/30d、`:23` TRUST_PROXY 1、`:30-32` 仅 80/443、`:28-29` VITE_REAL_AUTH/VITE_DEPLOYMENT_ENV=true）与 `deploy/Caddyfile.production`（CSP/HSTS/Permissions-Policy/`-Server`）方向正确，但尚未合并/验证；`Dockerfile.web:9-20`、`src/App.tsx:221-256` fail-closed 在制品；`.env.production.example`（在制品）仍为占位符，需 preflight 拒绝。
  - `scripts/v1/prod-preflight.mjs`（在制品）检查占位符/强密钥/生产项，`release-manifest.mjs`（在制品）生成清单，但均未接入 CI/部署 runbook；`env.ts` 尚无生产断言。
- **影响**：AT45 失败；生产可能以 Mock/不安全 Cookie/占位符密钥运行；镜像不可追溯/可被覆盖；旧配置误用降级安全头；无「缺密钥启动失败」。
- **建议修复落点**：P37/P40：保留在制品方向并完成闭环；`env.ts` 生产 fail-closed（COOKIE_SECURE、TRUST_PROXY、idle 上限、`SECURITY_ENCRYPTION_KEY`、占位符、API DB 角色）；`docker-compose.yml` 默认与 `.env.example` 拆分 dev/prod（或生产禁止直接使用）；唯一生产 Compose/Caddy 文件并废弃旧 example；镜像 digest 强制+发布清单；preflight 接入部署步骤与 CI；启动失败测试；`TC-PROD-01`–`TC-PROD-16`。
- **验证**：构建/启动失败矩阵；`docker compose config`/端口扫描；真实镜像 digest/清单；Mock 阻断页；生产配置唯一性。

### 4.2 高危发现

#### F-06 · [高] 反代前 `TRUST_PROXY=0`：客户端 IP 坍缩 → 全局账号锁定 DoS + 限流/IP 审计失真

- **规则/AT**：R08 §9（登录暴力保护、来源）、AT42/AT44；主规格 §9「反代信任仅必要跳数」。
- **证据**：
  - `docker-compose.yml:64` `TRUST_PROXY: ${TRUST_PROXY:-0}`；`.env.example:38` `TRUST_PROXY=0`；旧生产示例 `deploy/docker-compose.production.example.yml` 未覆盖；`app.ts:38` 仅按配置 `set('trust proxy')`；`http/request.ts:3-5` 取 `req.ip || socket.remoteAddress`。
  - 登录锁定键 = `sha256(username|ip)`（`auth/loginAttempts.ts:10-14`），`auth/service.ts:157-166` 在验证前按该键检查/记录。生产由 Caddy 容器反代（`deploy/Caddyfile.production:7-9`），API 看到的 `remoteAddress` 是 Caddy 容器 IP；`TRUST_PROXY=0` 时 `req.ip` 对所有客户端相同。
  - 结果：任何知道/猜到内部邮箱（或客户用户名）的人，从任意 IP 发 5 次错误密码，即把该 `username+代理IP` 键锁 15 分钟——所有真实用户（包括管理员）从任何 IP 都被锁，形成可重复的账号级 DoS；同时分布式暴力破解的「按 IP」维度完全失效，审计/会话 `ip_hash` 记录的都是代理 IP。
  - 在制品 `deploy/docker-compose.production.yml:23` 已设 `TRUST_PROXY: "1"`（方向正确），但基线/开发/旧示例仍为 0，且无启动断言保证生产为 1 或禁止 `true`。
- **影响**：生产登录可用性可被轻易破坏；暴力破解防护与来源审计失真；AT42/AT44 证据不足。
- **建议修复落点**：P09/P37：生产强制 `TRUST_PROXY=1`（仅 Caddy 一跳；禁止 `true`；禁止 0 于生产）；`env.ts` 生产断言；`docker-compose.yml` 默认/`.env.example` 调整；`loginAttempts` 键改为 username + 客户端 IP（来自受信代理），并增加全局/账号维度（见 F-07）；测试伪造 XFF 在前置跳数下被忽略、锁定仅影响攻击源。
- **验证**：直接/经代理请求的 `req.ip` 与审计 IP；XFF 伪造矩阵；账号锁定影响范围；生产启动断言。

#### F-07 · [高] 登录暴力保护仅 `username+IP`；无全局/IP/账号阈值与退避；`login_attempts` 无清理；未认证 scrypt 可 CPU DoS；失败无审计

- **规则/AT**：R08 §9（登录暴力保护、限流）、AT42/AT44；主规格 §9。
- **证据**：
  - `auth/loginAttempts.ts:10-14` 仅 `username|ip`；`:20-30` 只查该键；`:32-96` 仅对该键计数/锁定；`:98-100` 仅成功登录删除该键；无 TTL 清理/后台清理；随机用户名或大量 IP 会持续插入 `login_attempts` 行（表无限增长）。
  - 无 IP/全局限流中间件：`app.ts:34-45` 只有 JSON 解析与安全头，无 rate-limit；`package.json` 无 rate-limit 依赖；`/api/auth/csrf`、`/api/auth/session`、`/api/auth/change-password`、未来 step-up/导出/上传均无限流；测试仅 `authRbac.test.ts:800-813` 同 IP 5 次 401→429，未测分布式/多账号/多 IP。
  - 未认证 scrypt：`password.ts:3-7` N=16384, r=8, p=1；`auth/service.ts:190-191` 对不存在用户也执行 dummy hash（`getDummyHash`），防时序枚举是好的，但每次匿名登录尝试都消耗 scrypt 内存/CPU（~数十毫秒）；2 vCPU 下可被并发打满，拖慢正常登录/API（无边缘限流）。
  - 失败/锁定无审计：`auth/service.ts:139-145,197-199` 只更新 `login_attempts`；`audit.ts` 动作清单无 `LOGIN_FAILURE/LOCKOUT`。
  - 现有账号锁定模型在 F-06 下退化为全局锁定；修复 F-06 后，仍需防「单 IP 撞很多账号」与「多 IP 撞单账号」。
- **影响**：撞库/密码喷洒/资源耗尽；`login_attempts` 表膨胀；审计缺失；AT42/AT44 证据不足。
- **建议修复落点**：P09/P35/P37：Caddy/边缘按 IP 限流 + 应用层三键（IP、账号、全局）令牌桶/滑动窗口；指数退避与上限（含 Retry-After）；`login_attempts` 按 TTL 清理/归档；失败/锁定/解锁审计（脱敏、IP 哈希/受控）；scrypt 并发上限/队列或边缘拦截；分布式与多账号测试；`TC-P09-06`/`TC-P09-20` + §5 `SEC-RATE-*`。
- **验证**：多 IP 同账号 / 单 IP 多账号 / 多 IP 多账号；429/Retry-After；正常用户不受影响；表大小有界；审计无口令。

#### F-08 · [高] CSP 与安全头缺失（API 与旧生产配置）；新生产 Caddyfile 在制品 CSP 过宽、新旧配置并存

- **规则/AT**：R08 §9（CSP 及安全响应头）；AT44（XSS）、AT45（HTTPS/Secure cookies/生产）。
- **证据**：
  - 只读探针（无 DB，`createApp({checkReadiness})` + `GET /api/health`）：
    ```text
    status 200; csp=null; hsts=null; permissions-policy=null;
    x-content-type-options=nosniff; x-frame-options=DENY; referrer-policy=no-referrer; cache-control=null
    ```
    即 API 仅有 3 个头（`app.ts:40-45`）：无 CSP、无 Permissions-Policy、无 HSTS（HSTS 可由 Caddy 提供，但 API 自身/直连场景无）；认证响应无 `no-store`（F-11）。
  - 旧 `deploy/Caddyfile:14-18` 仅 3 个头；旧 `deploy/Caddyfile.production.example:16-21` 有 HSTS 但**无 CSP/Permissions-Policy**；旧 `deploy/docker-compose.production.example.yml` 仍引用旧 Caddyfile。
  - 在制品 `deploy/Caddyfile.production:17-25` 新增 HSTS、XCTO、Referrer-Policy、XFO、Permissions-Policy、CSP、`-Server`；但 CSP 为 `connect-src 'self' wss:`（允许任意 `wss:` 目标；当前/未来浏览器无需任意 WS 出站，建议收紧为 `'self'` 或明确批准域名）；`style-src 'self' 'unsafe-inline'` 为 React 内联样式所需，需记录风险并尽量收敛；无自动化头校验（CI/E2E/单测）；`src` 无内联脚本、无外部字体/CDN（`index.html` 仅模块脚本），CSP 可行性已核对。
  - 两套生产配置并存（旧 example vs 新文件）导致误用/漂移；在制品 `Dockerfile.web`/`src/App.tsx` 尚未合并。
- **影响**：XSS 防御深度不足；CSP 缺失使注入/第三方脚本风险放大；旧配置误用无 CSP；`connect-src wss:` 放宽外连；无回归保障。
- **建议修复落点**：P35/P37：API 统一安全头中间件（CSP/HSTS 可仅边缘、Permissions-Policy、COOP/CORP、`no-store`）；唯一生产 Caddy/Compose；CSP 收紧 `connect-src 'self'`，按实际需要最小化；废弃/标注旧 example；CI 与真实浏览器校验头/零 CSP 违例；`TC-PROD-05`/`TC-PROD-08`、`SEC-WEB-*`。
- **验证**：curl/Playwright 头断言；控制台零 CSP 违例；跨站/内联脚本/外连拦截；旧配置不可达。

#### F-09 · [高] API 运行 DB 角色无启动断言；`DATABASE_URL` 误配 owner 时静默获得 DDL/审计改写权

- **规则/AT**：R08 §9（DB 迁移 owner 与 API runtime 最小权限分离）；AT44（runtime DB 无 DDL 及审计修改权）；AT45。
- **证据**：
  - `apps/api/src/config/env.ts:37-53` 仅验证 `DATABASE_URL` 是合法 postgres URL；不检查用户名/角色；`:108-126` `loadMigrationDatabaseUrl` 在缺 `MIGRATION_DATABASE_URL` 时回退 `DATABASE_URL`。
  - `apps/api/src/index.ts:8-23` 直接 `createPool(env.databaseUrl)` 并启动，无 `current_user`/`rolsuper`/owner 检查；`provision-runtime-role.ts:43-104` 只负责建角色/授权，且仅检查 provisioner 自身不是 runtime 用户（`:65-68`）；API 不会验证是否以 owner 连接。
  - 若部署者把 `DATABASE_URL` 误设为 `MIGRATION_DATABASE_URL`（owner/初始化超级用户），API 即可 DDL、改删审计、改预留列、绕过全部列级授权与 SECURITY DEFINER 边界，而系统仍“健康”运行；现有测试只验证「按 provisioner 配置的 runtime 角色」的拒绝（`authRbac.test.ts:956-1075`、`orderConfirmation.test.ts:2432,2606`），未验证 API 拒绝以 owner 启动。
  - 迁移/权限测试强，但依赖部署正确；`provision-runtime-role.ts` 还要求在迁移后重跑以重置授权（WIP 新表需同步）。
- **影响**：配置错误即失去最小权限与审计追加性保护；AT44/AT45 的「runtime DB 无 DDL/审计改删」无法被证明为运行时事实。
- **建议修复落点**：P37/P40：API 启动时查询 `current_user`/`pg_roles`/`has_database_privilege`/`has_table_privilege`，断言非 superuser、非 owner、无 DDL、无 `audit_logs` UPDATE/DELETE、无 `inventory_balances.reserved` UPDATE；失败即退出并记录安全事件（不泄露凭据）；生产 compose 强制 `DATABASE_URL` 与 `MIGRATION_DATABASE_URL` 分离；`loadMigrationDatabaseUrl` 去掉生产回退；测试误配启动失败 + runtime 权限回归；`TC-PROD-03`/`TC-P09-22`。
- **验证**：owner/superuser URL 启动失败；runtime URL 正常；直接 SQL 越权失败；provisioner 全表清单测试。

### 4.3 中危发现

#### F-10 · [中] CSRF 双提交不绑定会话/服务端状态；任意 ≥32 字符 cookie 被接受；不轮换；无 Origin 校验

- **规则/AT**：R08 §9（CSRF）；AT44。
- **证据**：
  - `http/csrf.ts:16-27`：若请求带有 `aoking_csrf` 且长度 ≥32，直接原样返回该值；`:29-51` 仅比较 cookie 与 `X-CSRF-Token` 是否相等；不校验格式/签名/是否由服务端签发/是否属于当前会话；无 Origin/Referer/Sec-Fetch-Site 校验；登录/登出/提权不轮换；`cookies.ts:32-44` `SameSite=Lax`、非 `__Host-`。
  - 只读探针（无 DB）：
    ```text
    GET /api/auth/csrf (cookieSecure=true) -> Set-Cookie: aoking_csrf=...; Max-Age=86400; Path=/; Secure; SameSite=Lax
    GET /api/auth/csrf 带 Cookie: aoking_csrf=<40×A> -> 返回 token === AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA (原样接受)
    POST /api/auth/login 无 CSRF -> 403 csrf_failed
    POST /api/auth/login CSRF 不匹配 -> 403 csrf_failed
    GET /api/auth/session 无 Cookie -> 401
    ```
  - **缓解事实（重要，避免高估）**：所有不安全路由要求自定义头 `X-CSRF-Token`（`authRbac.test.ts:297-330,389-...`、`orderConfirmation.test.ts:819`），浏览器跨站表单/简单请求无法携带自定义头；仓库无 CORS 中间件，跨源带自定义头会触发预检且被拒。因此在「无 CORS、无同源 XSS、HTTPS+HSTS 正常」前提下，当前双提交仍能挡住常规 CSRF；风险主要是 cookie 注入（兄弟子域/明文 HTTP 未 HSTS 时）、令牌不轮换、无 Origin 深度防御、以及未来误开 CORS/放宽头时的回退。
- **影响**：纵深防御不足；cookie-tossing/子域/HSTS 失效时可能被利用；旧令牌长期有效；AT44 安全测试需覆盖。
- **建议修复落点**：P09/P35：令牌改为 `HMAC(sessionId|secret)` 或服务端存储+绑定会话；登录/MFA/提权/重置后轮换；Origin/Sec-Fetch-Site 校验；`__Host-` 前缀+Secure+Strict/Lax；保持自定义头要求；清理/轮换旧令牌；测试 `SEC-WEB-*`（跨站、篡改、旧令牌、cookie 注入、无 CORS）。
- **验证**：跨站 POST 403；伪造 cookie/头 403；旧会话/旧令牌失效；Origin 非法 403；正常同源通过。

#### F-11 · [中] 临时密码响应与 `/api/admin/*`、`/api/auth/session` 等缺 `Cache-Control: no-store`

- **规则/AT**：R08 §9（敏感字段/缓存）、AT44；临时密码安全交付（R02/P10）。
- **证据**：
  - `companies/service.ts:150-237`（创建企业）与 `:244-286`（创建子账号）在响应体返回一次性明文 `temporaryPassword`；`admin/routes.ts:68-75` 未设置 `Cache-Control: no-store`；`auth/routes.ts` 登录/会话/改密也未设；`companies/routes.ts`、`admin/routes.ts`（审计日志、公司、买家授权）均无 no-store。
  - 仅部分路由设了 no-store：`cart/routes.ts:19-23`、`catalog/routes.ts:342-345`、`orders/routes.ts:58-61,149-152,244-247`、`approvalRoutes.ts:40-43`；`media/routes.ts:21` 为 `private, no-store`。
  - 正向：临时密码不写审计（`details: { temporaryPasswordShownOnce: true }`，`companies/service.ts:228,282`），不在 `password_hash` 响应中，`createCompany` 测试断言不含 `password_hash`（`authRbac.test.ts` 创建企业测试）；无请求日志。
- **影响**：敏感响应可能被浏览器/中间代理缓存（共享设备/代理日志/历史）；临时密码在响应体生命周期外的暴露面增大；审计/管理列表缓存可能泄露 C3。
- **建议修复落点**：P09/P35：全局中间件对所有已认证 `/api` 响应（以及 `/api/auth/*`）设 `Cache-Control: no-store`、`Pragma: no-cache`；临时密码单次展示、前端仅内存显示、不写 URL/日志/localStorage；考虑一次性兑换/强制改密后失效；测试响应头；`SEC-ERR`/`TC-PROD-05`。
- **验证**：创建企业/子账号、登录、会话、审计、订单响应头均 no-store；代理不缓存；日志/审计无临时密码。

#### F-12 · [中] 职责分离未强制：合并角色可自请自批（测试固化）；释放/延期审批不校验申请≠审批

- **规则/AT**：R02、R05、R09-Q10（经理审批、独立库存人员执行）；AT24/AT44；主规格 §2。
- **证据**：
  - `apps/api/tests/integration/orderConfirmation.test.ts:1716-1762` `it('allows self-approval and records the requester and decider separately')`：测试显式创建 `['sales','sales_writer','business_admin']` 组合用户，由同一人提交改价方案并批准自己的价格审批；断言 `requested_by_user_id === decided_by_user_id`。这证明系统**允许**同人自请自批并把它固化为预期行为。
  - `orders/planService.ts:911-967` `decidePriceApproval` 仅校验 `orders.approve_price` 权限、会话与幂等，不比较 requester/decider；`orders/reservationService.ts:765-850` 释放审批同样不比较；`auth/create-admin.ts:41-48` 支持 `admin --sales-writer` 生成同时具审批与销售写的账号；`migrations/007:11-29` 将审批权限授予 `business_admin`，`003` 给 `sales` `sales.write`。
  - R09-Q10 明确要求库存/出库更正「业务经理审批、独立授权库存人员执行」；P18–P29 的退款/冲销/执行分离尚未实现；当前测试说明尚无通用 SoD 约束。
- **影响**：四眼原则/职责分离失效；内部人员可绕过独立审批完成改价、释放、未来退款/冲销/库存更正；审计虽记录两人字段但为同一人；AT43/AT44 与 R09-Q10 验收风险。
- **建议修复落点**：P10 定义角色组合/SoD 矩阵（是否允许 `sales`+`business_admin` 等组合；`--sales-writer` 仅受控使用）；P12/P20/P21/P24/P29 在服务层强制申请≠审批/执行（除 Owner 批准的例外），或对高风险动作要求不同 actor；step-up 同时绑定 actor；审计记录请求人/审批人/执行人及关系；测试自批被拒/例外需批准；`TC-P09-20` + §5 `SEC-ORDER-SOD-*`。
- **验证**：同人提交+审批被拒（或按批准例外）；不同人通过；`access_change_history`/审计完整；未来财务/库存更正 SoD 测试。

#### F-13 · [中] `create-admin` 引导/恢复路径偏弱：环境变量密码、12 位策略、`--no-must-change`、无 2FA/受控恢复

- **规则/AT**：R08-Q02/Q05；R09-Q14；AT41/AT42；主规格 §9（首次最高管理员 CLI/受控 bootstrap）。
- **证据**：
  - `apps/api/src/auth/create-admin.ts:29-34` 支持 `ADMIN_PASSWORD` 环境变量（可被进程表/CI/日志/容器 inspect 泄露）或 `--password-stdin`；`:40` `--no-must-change` 可跳过首改密；`:55-56` 复用 12 位弱策略；`:36-56` 无 2FA 引导、无创建来源/IP 记录、无限速；`:66-93` 直接以 owner 连接创建并写审计（good），使用 `loadMigrationDatabaseUrl`（`:60`）。
  - `auth/routes.ts` 无密码重置/管理员重置/2FA 恢复端点；无 `R09-Q14` 受控服务器恢复流程/runbook；无「普通内部由最高管理员核实身份后重置」的实现；`create-admin` 无 `--force` 轮换/恢复既有管理员的安全流程（仅拒绝已存在邮箱，`:67-68`）。
  - 正向：无默认/固定管理员密码（`create-admin` 必须显式提供）；`seed-dev.ts:12-17` 生产拒绝且仅写 marker；迁移不种子账号；`.env` 未跟踪；CI/UAT 用随机或临时口令（`uat.py:81-92`、`real-auth-e2e.sh:21-25`）。
- **影响**：生产引导容易用环境变量/弱口令；首管理员无 2FA；最高管理员丢失后无受控、可审计的恢复路径，可能诱导运维走不安全捷径（手改 DB/关闭 2FA）。
- **建议修复落点**：P09/P10：生产禁用环境变量密码（仅交互/`--password-stdin`），15+ 弱口令与占位符检查，首管理员强制 2FA 与改密（移除/限制 `--no-must-change`）；`create-admin` 记录来源/操作者（受控服务器审计）；实现管理员重置与 `R09-Q14` CLI/受控恢复（身份核验、撤销会话、强制重绑、审计、通知）；编制 runbook + 演练；`TC-P09-11`/`TC-P09-12`/`TC-PROD-07`。
- **验证**：默认/环境变量/弱口令/`--no-must-change` 拒绝或告警；恢复演练记录；旧会话撤销；审计完整。

#### F-14 · [中] 容器/网络/CI 加固不足：单网络、Caddy root、镜像/Actions 未固定、CI 无依赖/密钥/SAST/头检查

- **规则/AT**：R08-Q09/Q10；AT45、AT49；主规格 §9（单服务器 Compose、API/PG/worker 内网、不可变镜像、CI 构建）。
- **证据**：
  - 基线 `docker-compose.yml:3-148` 无 `networks:` 定义 → db/api/web/backup 同默认 bridge；web 可直连 db:5432（虽未发布主机端口）；UAT Compose 已用 `private` internal 网络（`scripts/v1/uat.compose.yml:5-28`），生产覆盖未引入；backup 使用 owner（`docker-compose.yml:128-129`）；`Dockerfile.web:22` 使用 `caddy:2.9.1-alpine` 默认 root；API 已降权 node（`docker-entrypoint.sh:9-15`）；无 `read_only`/`cap_drop`/`no-new-privileges`；`index.ts:21` 监听 `0.0.0.0`（容器内合理；裸机运行需限制）。
  - 镜像/CI：`docker-compose.yml:5,26,47,95,112` 使用 tag（`:v1-dev`、`postgres:16.4-alpine`、`caddy:2.9.1-alpine`）非 digest；`.github/workflows/ci.yml:20,23,71,74,132` Actions 用 `@v4` tag 非 SHA；CI 无 `npm audit`/secret scan/SAST/容器扫描/头检查/2FA-step-up 测试；`:152` `docker compose down -v` 仅用于 CI 隔离栈（合理，但需防误用于生产）。
  - 正向：`.dockerignore:1-16` 排除 `.git/.github/node_modules/dist/tests/docs/.env*`；`.gitignore:1-12` 排除 `.env*`（保留 example）；`verify-compose.sh:293-318` 验证 PG/API 无主机端口与镜像无 DB 密码；`real-catalog-e2e`/`real-auth-e2e` 使用隔离 project/端口；CI `permissions: contents: read`；无仓库 secrets。
- **影响**：横向移动面偏大；供应链/依赖/凭据风险缺少自动发现；容器逃逸面；AT45/AT49 证据不足。
- **建议修复落点**：P37/P40：生产覆盖 `edge/private` 网络（db/api/migrate/backup 仅 private；web 仅 edge+private）；备份专用只读角色；Caddy 非 root/最小 caps；镜像与 Actions 固定 digest/SHA；CI 增加依赖审计/secret scan/SAST/头校验/安全套件；Docker 加固（`read_only`/`cap_drop`/`no-new-privileges`）；`verify-compose` 扩展网络/角色/头断言；`TC-PROD-04`/`TC-PROD-10`、`TC-BAK-04`。
- **验证**：`docker compose config`/网络/端口/角色断言；CI 扫描/安全套件；镜像 digest 清单。

### 4.4 低-中危发现与补充观察

#### F-15 · [低-中] 超限 JSON/图片返回 500 而非 413 且记录未处理错误；`/api/ready` 公开；无 request-id 关联

- **规则/AT**：R08 §9（错误处理/不泄露）；AT44。
- **证据**：
  - 只读探针（无 DB）：
    ```text
    POST /api/unknown  Content-Type: application/json  body≈1MB+100B
    -> 500 {"error":{"code":"internal_error","message":"Unexpected server error."}}
    服务端日志: Unhandled API error: PayloadTooLargeError
    POST /api/unknown  malformed JSON -> 400 {"error":{"code":"invalid_json",...}}  (正确)
    ```
    `app.ts:95-126` 仅识别 `SyntaxError(status=400)` 与 `HttpError`，未处理 body-parser 的 `413`（`entity.too.large`）；图片路由 `rawImage` 5MB（`catalog/routes.ts:210-213`）同理，>5MB 会落入 500。无内部信息泄露（安全正向），但状态码错误、日志噪声、客户端行为不可预期；攻击者可廉价制造错误日志。
  - `/api/ready`（`app.ts:56-68`、`readiness.ts:12-50`）未认证，公开 `status/checks/error` 机器码（无连接串/堆栈——已验证 `app.test.ts:57-69`）；上线后最小化/边缘限制更佳；`/api/health` 暴露 uptime（低）。
  - 无 request-id/correlation id 贯穿响应/日志/审计（P35 审计字段要求）；当前无请求日志（正向）。
- **影响**：错误语义不准确、可观测性不足、探测面略增；不构成直接泄露或提权。
- **建议修复落点**：P35/P37：`app.ts` 映射 `entity.too.large`/`PayloadTooLargeError`→413（通用消息、不记原始内容/体）；`/api/ready` 在边缘限制或最小响应；引入 request-id（响应头+日志+审计）；统一错误码表；`SEC-ERR-*`。
- **验证**：>1MB JSON/ >5MB 图片 → 413；畸形 JSON 400；500 不泄露；request-id 贯通；ready 最小化。

**补充低风险观察（未编号，建议顺手处理）**

1. **库存导入批次跨人提交**：`inventory/service.ts:800-835` `commitImport` 仅按 `batchId` 锁批次，不校验 `batch.created_by === auth.user.id`（预览侧 `:530` 校验）；持有 `inventory.manage` 的另一管理员可提交他人预览批次（均为管理员，低风险）。建议提交时校验创建人或记录批准语义。
2. **`/api/health` uptime/服务名**：低信息量；如公网暴露可简化为 `{status:'ok'}`。
3. **`deploy/docker-compose.production.example.yml` 与 `deploy/docker-compose.production.yml` 并存**：旧文件缺 CSP/新生产控制，建议删除或明确标 `DEPRECATED` 并让文档/脚本只指向唯一路径。
4. **恢复码熵**：WIP `security/recoveryCodes.ts:8-17` 为 12 字符 ×32 字母=60 bit；在 scrypt+限流下可接受，但建议 ≥80 bit（16 字符）或形成书面风险接受。
5. **`create-admin` 恢复后旧会话**：若未来增加“重建/重置管理员”，需同步撤销既有会话；当前仅新建。
6. **`db-restore.sh` 的 `-e PGPASSWORD`**：进程参数短期可见（低）；可改为 env 文件/stdin。
7. **`media-restore.sh` 的 `$BACKUP_NAME` 插入 `sh -c`**：操作员受控（低）；文件名含单引号时需转义/数组传参。
8. **`getMediaForAuth` 内部 `catalog.read`**：`sales`/`auditor` 持有 `catalog.read`（`migrations/004:169-175`），可按 UUID 读取草稿商品图；属内部可接受范围，建议在 P06 拆分媒体权限时确认。
9. **文档/追溯**：迁移 011 引用的 `docs/v1/V1_ARCHITECTURE.md`（"运行时授权清单"）在快照中尚未出现；须在合并前补齐并纳入本文件门禁。

### 4.5 已核对且当前控制有效的项目（避免误报/重复返工）

- **认证与会话原子性**：`auth/service.ts:109-137,201-231,254-335` 事务+账号行锁+哈希复验+改密撤全部旧会话+新会话原子；`passwordConcurrency.test.ts` 33 例（真实并发/故障注入/暂停点）证明密码/会话原子性；`companies/service.ts:455-460,497-507` 停用撤会话；`access.ts:35-100` 事务内复验会话/状态/权限；`create-admin` 无默认口令；`seed-dev.ts:12-17` 生产拒绝；`.env` 不在仓库、`git grep` 未发现高置信密钥；`.dockerignore` 排除 `.env*`。
- **CSRF 覆盖**：全部不安全路由（auth/admin/cart/catalog/inventory/orders/approvals/sales）均挂 CSRF 中间件；`companies`/`media` 仅 GET；未发现写操作 GET；登录也要求 CSRF；测试 `authRbac.test.ts:297-330,389-...`、`orderConfirmation.test.ts:819` 覆盖缺失/伪造令牌且无副作用。
- **订单授权/IDOR（未发现可静态证明越权）**：客户读取/修改/取消/接受均带 `company_id`（`orders/service.ts:443-471,546-706,713-814`、`planService.ts:697-712`）；销售按当前归属（`service.ts:824-886`、`access.ts:115-157`）；外资源 404；审批读取按对应权限（`approvalService.ts:26-33,309-315`）；管理员代操作/审批有实时权限/会话复验；释放/核验内部信息不泄露客户（`orderConfirmation.test.ts:2076`）；测试 `authRbac`、`catalogInventory`、`orderConfirmation` 覆盖跨企业/跨角色/撤权/转交/预览/CSRF。
- **媒体访问与上传**：`getMediaForAuth`（`catalog/service.ts:1431-1467`）+ `visibleProduct`（`visibility.ts:16-19`）+ 预览角色/权限（`:1385-1391`）；已删图/未发布/跨企业/撤权拒绝；magic-byte+类型+4MB+随机 UUID 键+`STORAGE_KEY` 正则+`0600`+临时 rename；仅认证读取、`nosniff`、`private, no-store`；无 SVG/HTML；测试 `catalogInventory.test.ts:529-536,842-890`。
- **金额权威与审批绑定**：提交/方案/确认全部服务端计算与校验；DB CHECK/金额上限；价格 fingerprint/epoch、审批 SUPERSEDED、数量变更失接受、确认重验审批/接受/授权/库存；幂等键绑定 actor/operation/payload；测试 `pricingIntegrity`、`zeroAmountOrder`、`orderConfirmation.test.ts:490-600,1833-1938`。
- **预留/库存并发**：`aoking_reserve_inventory`/`aoking_release_inventory` 固定 search_path、参数/版本/账本校验、REVOKE PUBLIC、runtime 无 `reserved` 列 UPDATE；`orderConfirmation.test.ts:683,2432,2606` 覆盖最后库存并发/直接 SQL 拒写/双预留/未批准释放/PUBLIC EXECUTE 回收；`inventory/service.ts` 导入 500 行、版本/快照/幂等/`checkBalance`。
- **DB 最小权限与迁移**：`provision-runtime-role.ts` 无 DDL、无 audit 改删、列级授权、桥函数仅 runtime 可执行；`migrate.ts` checksum+advisory lock+缺失/漂移拒绝；`authRbac.test.ts:956-1075` 真 runtime 角色读写路径；`orderConfirmation.test.ts:2432` 直接 SQL 越权拒绝。
- **错误收敛**：`app.ts:95-126` 通用 500、不返回堆栈/连接串；`app.ts:122` 仅记录错误名；`readiness.ts:12-50` 仅机器码；`app.test.ts:57-69` 验证不泄露；畸形 JSON 400；`x-powered-by` 关闭；登录统一错误+dummy hash（`auth/service.ts:65-69,102-104,190-199`）。
- **CORS/浏览器边界**：无 CORS 中间件、无通配响应头；自定义头+SameSite 缓解；`src` 无 raw HTML/eval sink；`index.html` 无内联脚本/外部 CDN（CSP 可行）。
- **Compose 暴露面**：db/api 不发布主机端口；web 仅 `127.0.0.1`；生产覆盖仅 80/443；`verify-compose.sh:293-318` 校验；`scripts/v1/uat.compose.yml` 私有网络；UAT/CI 隔离项目；`.dockerignore`/secret 检查；SPA 静态资源由 Caddy 提供。
- **CI secrets**：无仓库 secrets；`permissions: contents: read`；测试凭据为临时/测试值（`ci.yml:55-68`、`real-auth-e2e.sh:21-25`、`uat.py:49-64,81-92`）；无生产部署/自动发布；`down -v` 仅 CI 隔离栈。
- **媒体恢复**：`scripts/media-restore.sh` 校验/暂存/前快照/回滚/manifest/权限；`test-media-restore.sh` 覆盖；可作为 DB/附件恢复模板。
- **隐私过滤/DTO**：客户自由文本隐私检查；客户/内部 DTO 白名单；释放原因/核验备注仅内部；通知仅订单号/状态；测试 `orderConfirmation.test.ts:2076`。

### 4.6 在制品（WIP）观察与集成风险（非验收结论）

> 截至 2026-12-15 10:05 PT（工作树，未提交），团队已并行创建大量 P09–P37 在制品。**方向与本文门禁高度一致，但尚未闭环**；以下为集成时必须在合并前解决的风险，不构成对 WIP 的验收或否定。

**观察到的在制品（未跟踪/未提交）**：
- **安全**：`apps/api/src/security/{index,keys,mfaSecret,totp,recoveryCodes,stepUp}.ts`；`tests/unit/security*Test.ts`（5 个单测）；`migrations/011_v1_commercial.sql:31-201`。
- **通知/定价**：`apps/api/src/notifications/{outboxPolicy,security}.ts`（约 1967 行，含 Webhook URL 白名单/私网/元数据/重定向/脱敏辅助）；`apps/api/src/pricing/engine.ts`；`tests/unit/notifications-security.test.ts`、`pricingEngine.test.ts`；`migrations/014_v1_intelligence_ops.sql:222-410`（通知渠道/模板/投递/告警/WS 健康）。
- **迁移 010–014**：catalog/commercial/finance/fulfillment/intelligence；010–014 均设 `system_metadata.schema_version='v1.0'`（如 `014:11-12,675`）。
- **审计/备份/生产运维**：`migrations/014:412-609`（`audit_retention_policies`、`audit_archive_runs/items`、`backup_runs`、`restore_drills`、`maintenance_windows`、`report_exports`）；`scripts/v1/{backup-encrypted,restore-drill,prod-preflight,release-manifest}.mjs/sh`；`deploy/{docker-compose.production.yml,Caddyfile.production}`；`.env.production.example`；`Dockerfile.web`/`src/App.tsx` fail-closed。
- **其他**：`docs/v1/{PRODUCT_BACKLOG,ACCEPTANCE_MATRIX,UI_UX_V1,PRICING_ENGINE}.md`、QA 脚本、P02.2 测试等（非本审核范围）。

**合并前必须闭环的集成门禁**：
1. **接入与默认拒绝**：`security/*`、`notifications/*`、`pricing/*` 尚无路由/全局中间件接入（`app.ts`/`auth` 未 import MFA）；必须按 §3.1 P09-G01/G02 实现全局默认拒绝并在 `app.ts` 装配；`auth/routes.ts` 扩展 MFA/step-up/恢复端点；`audit` 中间件/字段升级。
2. **运行时授权清单**：`apps/api/src/db/provision-runtime-role.ts` **尚未更新**（grep 无 `mfa_`/`step_up`/`access_change`/新表）；010–014 所有新表/函数必须在 provisioner 显式最小授权（含列级/不可改删审计/桥函数/无 DELETE），并加运行时越权测试；迁移 011 引用的 `docs/v1/V1_ARCHITECTURE.md` 尚未出现，需补齐唯一授权清单。
3. **必需环境键**：`env.ts`/`docker-compose.yml`/`.env.example` 尚无 `SECURITY_ENCRYPTION_KEY`（仅 `.env.production.example` 有占位符）；`loadSecurityEncryptionKey` 已 fail-closed，但必须接入启动/配置并保证所有部署路径注入；`COOKIE_SECURE`/`TRUST_PROXY`/30m 的启动断言与默认值仍待落实（F-02/F-05/F-06）。
4. **Readiness 版本**：`apps/api/src/db/readiness.ts:3-4` 仍期望 `4b05` 且要求 `009_customer_locale.sql`；应用 010–014 后 schema_version 变 `v1.0`，必须更新 `EXPECTED_SCHEMA_VERSION`/`REQUIRED_MIGRATION`（应为 014/v1.0）及测试，否则新库永远 `not_ready`。
5. **旧会话迁移**：`migrations/011:68-78` 保留旧会话 `mfa_pending=false`；中间件必须同时校验 active 已确认 MFA 登记/session `mfa_verified_at`（P09-G02），或迁移时撤销/强制重认证；用迁移前夹具测试。
6. **测试层级**：现有 WIP 测试为纯函数单测；合并前必须有数据库集成/HTTP 负向/并发/真实 Composable 测试（MFA 重放/恢复码双花/step-up 重放/旧会话/会话轮询/SSRF 内网/归档加密/恢复演练/生产 fail-closed）。`securityKeys.test.ts` 覆盖 key 解析/派生/HMAC 是好起点，但不能替代端到端。
7. **P33/P34 帮助函数评审**：`notifications/security.ts` 已覆盖 HTTPS/allowlist/userinfo/IP 字面量/私网/元数据/DNS/重定向/脱敏，方向正确；合并前需 Security 独立复核（IPv6 各段/映射、十进制/八进制、DNS pinning、重定向逐跳、超时/响应上限、代理禁用、日志脱敏），并接入实际 worker/路由后做端到端 SSRF 测试。
8. **审计/备份在制品**：`audit_archive_*`/`backup_runs`/`restore_drills`/`maintenance_windows` 表与脚本未接入 worker/Compose/CI；恢复治理（批准/维护模式/前快照/验证/审计）仍以脚本注释为主，需按 §3.4–3.5 落为强制路径；`backup_runs` 等表 runtime 授权需最小化（只写状态/不写密钥）。
9. **生产配置唯一性**：旧 `deploy/*.example` 与新 `deploy/docker-compose.production.yml`、`deploy/Caddyfile.production` 并存；合并时删除/废弃旧 example，更新 README/runbook/CI 只引用唯一路径；CSP `connect-src wss:` 收紧；`.env.example` 拆分 dev/prod 或加显著警告。
10. **恢复码/step-up 细节**：恢复码 60 bit 熵（建议 ≥80 bit 或书面接受）；step-up target 必须包含 payload digest/金额/版本（金额类动作），并验证 TTL/一次性/并发/回滚语义；`stepUp` 动作注册表需在 P10–P29 最终定稿并覆盖所有高风险动作。
11. **CI/发布**：preflight/release-manifest 需接入 CI 与部署 runbook；CI 增加安全套件/头校验/secret scan/dependency audit；Actions/镜像固定。
12. **不要以 WIP 宣称完成**：任何 P09/P33–P37 完成声明必须附 `SECURITY_REVIEW.md` 复测与 Owner 门禁状态；本文件 §0/§4 的阻断结论在关闭前保持有效。

### 4.7 需 Owner / 环境确认的事项（不阻塞代码，但阻塞验收）

| 事项 | 影响门禁 | 当前状态 |
|---|---|---|
| 50/45 条历史 3C 原文与 5 年审计保留依据（`LEGACY-VERIFY`） | 审计保留期限、隐私删除、财务/库存证据范围（P35/P36/P40） | 未取得原文；保守保留，不设销毁期限 |
| 真实企业微信租户、群/机器人、WS 协议与测试群 | P33/P34、AT39/AT40 | `Owner/Environment gate pending`；通道默认关闭 |
| SMTP/邮件模板与真实收件人 | P33、客户关键邮件 | 未配置；不得编造模板/发送 |
| 备份异地目的地、加密密钥托管、RPO/RTO 目标（建议 ≤1h/≤4h） | P36、AT46 | 未批准；当前仅本地明文；不得宣称达标 |
| 生产域名/DNS/TLS、服务器规格与容量压测 | P37/P38、AT45/AT48 | 未确认；2 vCPU/4 GB 仅为起步建议 |
| 初始人员名单、角色组合/SoD 政策、2FA 恢复责任人 | P09/P10、F-12 | 未提供；Owner 需确认是否允许合并角色/自批例外 |
| 真实设备 Safari/Chrome、Owner 真实样本、试运行与生产批准 | AT49/AT50 | 未执行；不得以模拟器/测试数据替代 |
| 出口模板/银行信息/报关默认值 | P26、P36 配置恢复包 | 未提供；不得编造 |
| 外部云监控/探活账号 | P34、AT40 | 未提供；不得以本机探活冒充 |
| 法律/隐私删除依据与流程 | P35、R08-Q13 | 未确认；独立受控流程待定 |

### 4.8 本轮审核限制

- 仅做静态审阅与无数据库只读探针；**未**运行 PostgreSQL 集成测试（94 例）、Playwright E2E、Docker smoke、恢复演练或真实通道测试；这些结果以 `TEST_REPORT.md`/CI 为准，但本轮未独立复核。未使用真实业务数据/凭据/8087/8088。
- 工作树在审核期间持续变化（P09–P37 在制品）；行号对应 **基线 `9174d31` / HEAD `6ee3c81`** 与 **2026-12-15 10:05 PT 工作树快照**；合并后需按新提交复核行号与 WIP 结论。
- 未做运行时渗透/模糊/压测；未验证 WIP 的 `security/*`、`notifications/security.ts` 实现正确性（仅阅读结构/契约）；这些将在后续独立渗透式审核中验证。
- 生产/外部环境门禁均未执行，本文件不构成上线批准。

---

## 5. 后续安全测试计划

### 5.1 环境、隔离与证据要求

- **隔离**：独立 PostgreSQL 16.4（loopback 临时端口，精确 `aoking_test/aoking_direct_test`）+ 独立 Compose project/端口/卷 + 临时媒体目录；显式 `NODE_ENV=test`、`TEST_DATABASE_DESTRUCTIVE=yes`（沿用 `apps/api/tests/support/testDatabaseSafety.ts`）；**禁止**连接 8087/8088、生产库、真实业务卷；禁止 `docker compose down -v` 于任何非独立测试项目。真实外部通道（企业微信/邮件/WS/云监控/异地备份）默认关闭；只在获准测试群/测试目的地、Owner 批准后验证，测试桩明确标注。
- **测试手段**：真实 HTTP（supertest）+ 真实 PG；并发用独立连接/事务屏障（沿用 `passwordConcurrency.test.ts` 的 advisory lock/trigger 模式，不用 sleep 猜测）；时间用可注入/DB 时钟（TOTP/会话/归档边界）；故障注入（触发器/连接中断）；SSRF 用本地回环监听器 + 可注入 DNS；浏览器用 Playwright 隔离 context（真实生产构建、桌面 1440 + 移动 390、Chrome/Safari）。
- **证据**：每个用例记录命令、环境、结果、失败/跳过原因、commit SHA、迁移版本；安全测试由 `security` 维护于 `apps/api/tests/security/**`（独立文件，避免与实现者冲突）或明确标注的专用文件；关键负向用例须先证明「修复前失败/修复后通过」（或静态证明）。
- **门禁**：P0 集合未通过或有未解释的关键 skip，不得声称安全验收通过；`SECURITY_REVIEW.md` 由 Security 独立出具；Owner/环境门禁单列，不以测试桩替代。

### 5.2 安全测试矩阵（负向 / 越权 / 并发 / SSRF / 上传 / 导出 / step-up replay）

| 域 | 用例组 | 核心场景与断言 | 阶段/规则 |
|---|---|---|---|
| **SEC-AUTH** | 2FA/密码/会话 | 内部强制/客户自愿；预 MFA 全业务端点拒绝（含旧会话/迁移账号）；TOTP 重放+并发+暴力；恢复码双花+并发+哈希；secret 加密/AAD/篡改/缺密钥启动；12/15+弱口令矩阵+身份词；管理员重置/受控恢复/邮件不可解锁；idle/absolute 边界+轮询不续+DB 时钟；停用/改密/2FA 重置/权限变更撤会话+在途竞态；Cookie/CSRF 轮换；`TC-P09-*` | P09/AT41/AT42 |
| **SEC-STEPUP** | step-up replay/绑定 | 高风险清单逐项无令牌拒绝；过期/重放/其他账号/会话/action/target/payload 变更/篡改/URL传递失败；并发仅一成功；回滚与重试；CSRF/限流/审计无密钥；自请自批/SoD；财务/底价/权限/删除/更正/测试发送/恢复 | P09–P29/AT43 |
| **SEC-AUTHZ** | 角色×资源矩阵 | 客户×客户、销售×销售、销售×管理员、经理/管理员/审计/客户；跨企业 IDOR（订单/企业/购物车/媒体/审批/买家授权/审计/未来导出/附件/深链接）；转交/撤权/停用后立即失败；预览只读；外资源 404 不泄露；`C-01`–`C-06` | P10–P38/AT04/AT44 |
| **SEC-WEB** | CSRF/CORS/头/XSS/缓存 | 跨站表单/自定义头/旧令牌/旧会话/cookie 注入/Origin；无 CORS；CSP/HSTS/XCTO/XFO/Permissions-Policy/`no-store`；用户可控字段 XSS 载荷（商品/公司/备注/原因/通知/文件名/导出）；点击劫持；浏览器零 CSP 违例 | P35/P37/AT44/AT45 |
| **SEC-SQL** | SQLi/DB 权限 | 搜索/过滤/ID/排序/UUID/数字边界注入；runtime 角色 DDL、`audit_logs` 改删、`reserved` 改、桥函数越权、PUBLIC EXECUTE；API 以 owner/superuser 启动失败；迁移漂移/缺文件；`F-09` | P35/P37/AT44 |
| **SEC-ORDER** | 金额/审批/并发/幂等 | 客户端伪造单价/总额/数量；改价升/降/改回/数量变更/审批绕过；接受/撤销/重授/重放/其他账户；并发确认/最后库存/双释放/幂等键；跨 actor/不同 payload 幂等；直接 SQL 预留/释放；状态机/停用/下架影响；`D-01`–`D-05`、`E-01`–`E-03` | P12–P29/AT12–AT16/AT22/AT24 |
| **SEC-UPLOAD** | 图片/附件/导入 | 错魔数/伪装 MIME/空/超限/截断/SVG/HTML/多态/双扩展/文件名穿越/存储键穿越；未发布/已删/跨企业/预览/撤权；未来付款凭证/售后/单据附件 IDOR+短时链接；Excel 压缩炸弹/行数/宏/公式/字段权限/原子/幂等；`G-01`–`G-04` | P04/P05/P06/P18/P26/P28/P44 |
| **SEC-EXPORT** | 导出/下载 | 权限+数据范围+列白名单（内部备注/成本/核查不泄漏）；CSV/XLSX 公式注入中和；文件名/编码/大小/限流；`attachment`+`no-store`+短时/一次性；跨租户/回放；导出审计；`G-03` | P23/P30/P31/P36/AT36/AT44 |
| **SEC-SSRF** | Webhook/外部请求 | 内网/回环/链路本地/元数据/IPv6/映射/十进制/十六进制/短写/userinfo/非标端口/HTTP/任意 host/通配绕过；DNS rebinding/解析到内网/302 跳内网/代理 env/超时/大响应；本地监听器零请求；出站 egress 仅白名单；`M-02`、P33-G06 | P33/AT39/AT44 |
| **SEC-WH** | Webhook 隐私/@/密钥 | 最小摘要禁用字段扫描；@ 当前负责人/无 @all/缺映射不群发+管理员告警；转交/停用/撤权竞态；测试发送仅最高管理员+step-up+限流+审计；密钥掩码/无日志/审计/备份/错误/轮换；`M-01`/`M-02`、P33-G02–G11 | P33/AT39/AT43 |
| **SEC-WS** | WS 告警/外部探活 | 连接/心跳/重连退避/回执/失败；入站恶意命令零执行；告警内容无 C3/密钥/堆栈；通道独立；外部探活停服务通知；`M-03`、P34 | P34/AT40 |
| **SEC-AUD** | 追加性/归档/隐私 | runtime/owner 改删审计与关键证据；字段矩阵+同事务；脱敏键注入；登录失败/越权/CSRF/step-up 审计；365 天边界/加密/密钥/清单/检索/恢复/幂等/并发；关键证据不误删；隐私删除受控；访问/导出/安全中心；`J-01`、P35 | P35/AT43/AT47 |
| **SEC-BAK** | 备份/恢复 | 加密/密钥/异地/manifest/校验；备份角色只读；隔离恢复 DB+媒体+附件+2FA+审计+运行时权限一致；损坏/截断拒绝；PITR/小时级；审批/step-up/维护模式/前快照/回滚；升级前备份；RPO/RTO 演练；`L-01`/`L-02`、P36 | P36/AT46 |
| **SEC-PROD** | 生产门禁 | Real-only 构建/运行失败；启动矩阵（Cookie/TRUST_PROXY/idle/安全密钥/占位符/DB 角色）；仅 80/443、PG/API 不可达；HTTPS/HSTS/CSP/Cookie/头；镜像 digest/清单/旧 tag 拒；CI 安全套件/依赖/密钥/SAST；Safari/Chrome/移动；Owner 门禁；`K-01`–`K-04`、F-05 | P37/AT45/AT49/AT50 |
| **SEC-RATE** | 限流/DoS | 多 IP 同账号/单 IP 多账号/多 IP 多账号/随机用户名；429+Retry-After；scrypt 并发；TOTP/step-up/恢复码/导出/上传限流；`login_attempts` 有界；锁定不影响受害者（修复 F-06）；审计无口令 | P09/P35/P37 |
| **SEC-ERR** | 错误/泄露 | 413/400/500 语义；无堆栈/SQL/连接串/密钥/内部路径；`readiness` 最小；`no-store`；request-id 贯通；登录不枚举；`F-15` | P35/P37/AT44 |
| **SEC-NOTIF** | 通知/深链接 | outbox 发送前重鉴权；转交/停用/取消不误发；客户关键邮件仅最小信息；深链接落地鉴权、无 token/客户明文；`M-01`、P16/P33 | P16/P33/AT04/AT38/AT39 |
| **SEC-REG** | 回归 | 保留并运行既有 94 例 DB 集成、101 前端、25 API、Mock/Real E2E、Docker smoke、媒体恢复；不得删除/弱化既有测试；关键 skip 显式记录 | 全阶段/AT49 |

### 5.3 阶段执行顺序

1. **P09/P10 合并前**：`SEC-AUTH`、`SEC-STEPUP`、`SEC-WEB`、`SEC-SQL`、`SEC-AUTHZ` 基础矩阵 + P09 全部 `TC-P09-*`；Security 出具 P09 独立复核。
2. **P11–P17**：`SEC-AUTHZ`（逻辑删除/代操作/买家授权/权限）、`SEC-ORDER`（价格引擎/底价/促销/审批）、`SEC-EXPORT` 预演、`SEC-NOTIF` 站内/深链接。
3. **P18–P29**：`SEC-ORDER`（财务/履约/售后/出库/更正并发）、`SEC-UPLOAD`（附件/单据）、`SEC-EXPORT`、SoD/step-up 全量、`SEC-SSRF`/`SEC-WH`/`SEC-WS`、`SEC-AUD`/`SEC-BAK` 首轮。
4. **P30–P38**：`SEC-EXPORT` 经营/财务、`SEC-PROD`、`SEC-RATE`、`SEC-AUD`/`SEC-BAK` 完整演练、压测与低内存。
5. **RC/上线前**：全员安全回归 + 独立渗透式审核（越权、并发、SSRF、上传、导出、step-up replay、备份恢复、生产配置）+ `AT41–AT47`、`AT49–AT50` 证据；`SECURITY_REVIEW.md` 结论。

### 5.4 建议 QA / 安全验收的最低测试集合（P0，RC 前必跑）

> 最低集合 = 下面 16 项；任何一项失败或关键 skip 未解释，不得宣布安全验收通过。每项须有真实环境证据并映射到 AT。

1. **M-01 认证与密码矩阵**：`TC-P09-01`–`TC-P09-10`（内部强制/客户自愿、旧会话、TOTP 重放/并发/限流、恢复码双花、secret 加密、12/15+弱口令）。→ AT41。
2. **M-02 会话与轮询**：`TC-P09-13`–`TC-P09-16` + `TC-P09-24`（30m/12h、24h/30d、轮询不续、absolute、吊销、Cookie/CSRF 轮换、既有回归更新）。→ AT42。
3. **M-03 step-up 与 SoD**：`TC-P09-17`–`TC-P09-21`（缺失/过期/重放/并发/其他账号/action/target/payload、审计无密钥、自批拒绝或批准例外）。→ AT43。
4. **M-04 越权/IDOR 矩阵**：客户/销售/经理/管理员/审计 × 企业/订单/购物车/媒体/审批/买家授权/库存/审计；转交/撤权/停用即时生效；外资源 404；客户/内部 DTO 字段白名单（含释放原因/备注）。→ AT04/AT44。
5. **M-05 浏览器边界**：CSRF（跨站/篡改/旧令牌/cookie 注入/Origin）、无 CORS、CSP/HSTS/XCTO/XFO/Permissions-Policy、`no-store`、用户可控字段 XSS 载荷、浏览器零 CSP 违例。→ AT44/AT45。
6. **M-06 DB 最小权限与 SQLi**：runtime 角色 DDL/审计改删/`reserved`/桥函数/PUBLIC EXECUTE 拒绝；API 以 owner 启动失败；SQLi/搜索/排序/ID 载荷；迁移漂移。→ AT44。
7. **M-07 订单/金额/并发/幂等**：金额篡改、底价/促销/审批/接受/撤销/重授、并发确认/最后库存/双释放、幂等重放/跨 actor/payload 冲突、直接 SQL、状态机/破坏性动作影响。→ AT12–AT16/AT22/AT24。
8. **M-08 上传/媒体/附件**：魔数/类型/大小/多态/穿越/跨企业/未发布/已删/预览/撤权；未来付款凭证/售后/单据附件 IDOR+短时下载；Excel 导入安全。→ AT06/AT44。
9. **M-09 导出/下载**：权限+范围+列白名单+公式注入+编码/大小/限流+`no-store`+短时/一次性+审计。→ AT36/AT44。
10. **M-10 Webhook/SSRF/最小摘要**：P33 全门禁 + `TC-WH-01`–`TC-WH-13`（SSRF 载荷/内网监听器/DNS/重定向/密钥/轮换/@ 映射/转交/无 @all/测试发送 step-up/禁用字段扫描）。→ AT39。
11. **M-11 WS/外部探活**：`TC-WS-01`–`TC-WS-12`（心跳/重连/回执/失败/入站命令零执行/内容/通道独立/外部监控/真实租户 Owner 门禁）。→ AT40。
12. **M-12 审计与证据**：`TC-AUD-01`–`TC-AUD-18`（追加性/脱敏/字段/同事务/365 天归档/加密/恢复/关键证据/隐私删除/访问/导出/监控）。→ AT43/AT47。
13. **M-13 备份与恢复**：`TC-BAK-01`–`TC-BAK-18`（加密/异地/清单/备份角色/隔离恢复 DB+媒体+附件+2FA+审计/损坏拒绝/PITR 小时级/审批+维护模式+前快照/升级前备份/RPO-RTO 演练）。→ AT46。
14. **M-14 生产门禁**：`TC-PROD-01`–`TC-PROD-16`（Real-only/启动 fail-closed/端口/HTTPS+头/Cookie/镜像 digest/清单/CI/真实浏览器/Owner 门禁）。→ AT45/AT49/AT50。
15. **M-15 限流/DoS/错误/泄露**：`SEC-RATE` + `SEC-ERR`（多键限流、scrypt、TOTP/step-up、`login_attempts` 有界、413/400/500、无泄露、request-id、ready 最小）。→ AT42/AT44/AT45。
16. **M-16 回归与证据**：既有 DB 集成/前端/API/E2E/Docker smoke/媒体恢复全部保留通过；无关键 skip；`TEST_REPORT.md`/`SECURITY_REVIEW.md` 记录真实命令、环境、SHA 与 Owner 门禁状态。→ AT49/AT50。

---

## 6. 必须在实现阶段守住的 10 条安全不变量

> 任何 P09–P37 实现、评审与合并都必须逐条对照；违反任一条即视为安全缺陷，不得以「UI 隐藏」「测试环境」「后续补」豁免。

- **I-01 服务端实时授权，租户/归属/权限/2FA/step-up 状态一律以 DB 为准。** 不信任客户端提交的 `userId/companyId/role/permission/price/total/stepUp` 等授权或金额字段；写操作在事务内复验会话、账号/公司状态、实时权限与归属（沿用 `assertCurrentSession`/`lockOrderFor*`）；外资源 404、越权 403、不泄露存在性；新增路由必须显式权限+数据范围并纳入矩阵测试。
- **I-02 内部强制 2FA 与高风险 step-up 不可绕过。** 内部未完成 MFA 的会话只能访问认证端点（默认拒绝）；TOTP 原子防重放、恢复码一次性原子消费、secret 加密（AAD+独立密钥）、管理员重置/受控恢复需核验身份+step-up+审计+撤会话+强制重绑；高风险动作 step-up 绑定 actor+session+action+target(+payload digest)、≤5 分钟、一次性、同事务消费；失败/过期/重放/其他账号/action/target 一律拒绝；禁止任何后门/固定码/长期豁免；登录/2FA/step-up 有暴力保护与审计（无密钥）。
- **I-03 会话生命周期与撤销准确、不可被后台流量续命。** 内部 idle 30m/absolute 12h、客户 idle 24h/absolute 30d；仅真实用户活动续期，轮询/心跳/任务不续；DB 时钟权威；停用/改密/重置/2FA 重置/敏感权限变更/退出/手动撤销立即生效（含在途事务复验与回滚）；Cookie `HttpOnly+Secure+SameSite`（优先 `__Host-`），登录/MFA/提权后轮换；不把令牌放 localStorage/URL/日志。
- **I-04 金额与审批权威在服务端，绑定到不可混淆的价格状态。** 所有金额由服务端按 DB 价格/规则计算（整数分、边界校验），不接受客户端总额/单价覆盖；改价（升/降/改回）新 epoch+审批，数量变更使接受失效但不冲掉待审批；确认/单据再次校验实时价格、审批、接受、授权、库存与权限，同一事务；幂等键绑定 actor+operation+payload digest，重放回原结果、变更 409；所有价格/审批/接受/确认证据可追溯。
- **I-05 库存/预留/出库/更正并发完整，DB 权限最小。** 预留/释放/出库/更正只能经经审计的窄函数/事务路径与版本/账本唯一约束；runtime 角色无 DDL、无 `audit_logs` 改删、无 `reserved` 直接写；确定性锁序（company→product→SKU→order→warehouse/SKU）；`on_hand ≥ reserved + unsellable`；过期不自动释放、盘亏冻结、审批与执行分离；直接 SQL 越权与并发超卖必须被测试证明拒绝。
- **I-06 浏览器边界与输入/输出安全：CSRF/CORS/CSP/Cookie/XSS/SQLi/上传/导出。** 所有不安全方法要求与会话绑定的 CSRF 令牌+Origin/Sec-Fetch-Site 校验（或等价强防御），无 CORS 通配，无状态变更 GET；CSP（`connect-src` 最小化）/HSTS/XCTO/XFO/Permissions-Policy/`no-store` 在唯一生产配置生效；SQL 全参数化；无 raw HTML sink；上传按魔数+白名单+大小+随机键，禁止用户文件名/路径穿越；下载/导出/附件/深链接均鉴权+范围+列白名单+公式注入中和+`attachment`+缓存禁存+审计；错误不泄露堆栈/SQL/连接串/密钥/内部路径。
- **I-07 外部通道最小披露、防 SSRF、密钥不外泄、无入站命令。** 仅批准的企业微信 host（HTTPS、服务端构造 URL、allowlist、DNS/IP 分类、禁重定向或逐跳校验、超时/大小上限、无代理/内网）；群消息仅最小摘要+@ 当前负责人（禁 @all、缺映射不群发、发送前重验归属/账号/映射、链接无 token/客户明文）；密钥/机器人/邮件/监控凭据加密存储、掩码、不入日志/审计/响应/备份明文、可轮换；测试发送仅最高管理员+step-up+限流+审计；WS 仅出站告警，不执行入站命令，通道独立，外部探活独立；无凭据时通道关闭不冒充。
- **I-08 审计与关键证据追加、完整、脱敏、可长期检索。** 审计/关键业务证据不可改删（runtime 拒绝+DB 防护/受控维护）；记录 actor/角色/target/前后值/reason/DB 时间/request-id/来源/审批或 step-up 引用/结果；敏感键集中脱敏，禁止密码/TOTP/恢复码/令牌/密钥入审计/日志/错误；认证失败/越权/CSRF/step-up 失败也审计；普通审计在线≥365 天后加密归档（密钥分离、清单/校验/索引/恢复/幂等）；关键财务/库存/订单证据独立保留、不误删（LEGACY-VERIFY 未清前保守保留）；隐私删除独立受控+法务/Owner 批准+审计。
- **I-09 备份/恢复加密异地、可校验、可小时级恢复、受控执行。** 每日完整 DB+媒体/附件+配置；AES-256-GCM 等加密、密钥独立于备份/DB；至少一份异地/离站副本；manifest+checksum+一致性；WAL/PITR 或等效小时级；备份专用只读角色；升级前备份；恢复需最高管理员批准+step-up+维护模式+前快照+隔离验证+审计+禁止网页恢复；恢复后校验订单/库存/预留/审计/2FA/附件/运行时权限；RPO≤1h/RTO≤4h 实测演练；月检/季度隔离恢复演练；staging/prod 隔离。
- **I-10 生产 fail-closed 与隔离：Real-only、Secure、最小暴露、不可变、可审计发布。** 生产构建/运行强制 `VITE_REAL_AUTH=true`+`VITE_DEPLOYMENT_ENV=production`，无 Mock/演示管理员；`NODE_ENV=production`、`COOKIE_SECURE=true`、`TRUST_PROXY=1`、内部 idle 0.5h；`SECURITY_ENCRYPTION_KEY`/DB/备份/通道密钥缺失或占位符启动失败；API 启动断言使用非 owner/非 superuser runtime 角色；仅 Caddy 80/443 暴露，PG/API 不可达公网，私有网络；镜像不可变 digest+发布清单+CI 构建+Owner 批准人工部署（禁止自动部署/合并 main）；SSH/防火墙/OS/监控/外部探活/维护/回滚 runbook 与 Owner 验收记录齐全；未满足的外部项标 `Owner/Environment gate pending`，不得宣称上线就绪。

---

## 7. 附录

### 7.1 本轮只读证据与命令（摘要）

| 证据 | 命令/方式 | 结果 |
|---|---|---|
| 全仓密钥/私钥扫描 | `git grep -nI -E '(BEGIN (RSA\|OPENSSH\|EC\|PGP) PRIVATE KEY\|AKIA[0-9A-Z]{16}\|ghp_...\|sk-...)'` | 无高置信模式；仅跟踪 `.env.example`（占位符） |
| 密码策略探针 | `node -e "import('./apps/api/dist/auth/password.js')..."`（无 DB） | `Password1234`/`aaaaaaaaaaaa1` 等均 `{valid:true}`（见 F-01） |
| 响应头/413 探针 | `supertest` 内存调用 `createApp({checkReadiness})`（无 DB） | `/api/health` 无 CSP/HSTS/Permissions-Policy；>1MB JSON → 500 + `Unhandled API error: PayloadTooLargeError`；畸形 JSON → 400（见 F-08/F-15） |
| CSRF 探针 | 同上，`/api/auth/csrf`、`/api/auth/login` | 任意 40 字符 `aoking_csrf` 被原样接受；缺失/不匹配 → 403；无 Cookie 会话 → 401（见 F-10） |
| 代码/配置静态核对 | `rg`/`grep`/`nl` 只读审阅 `apps/api/src/**`、`migrations/001–009`、`docker-compose.yml`、`Dockerfile*`、`deploy/*`、`scripts/*`、`.github/workflows/ci.yml`、`tests` | 见 §2/§4 行号证据 |
| 在制品快照 | `git status --short`、`find apps/api/src/...`（2026-12-15 10:05 PT） | `security/*`、`notifications/*`、`pricing/*`、`migrations/010–014`、`scripts/v1/*`、`deploy/*` 等未跟踪；见 §4.6 |
| 未执行 | DB 集成/E2E/Docker/恢复演练/真实通道 | 本轮仅静态+只读探针；见 §4.8 |

### 7.2 参考文件

- 冻结规则与规格：`docs/v1-final-freeze/01_Frozen_Business_Rules.md`（R02–R09）、`02_Master_Development_Spec.md`（§2/§7/§9）、`03_Roadmap_Acceptance_Runbook.md`（AT39–AT47、AT49–AT50）；
- 历史/治理：`docs/v1/LEGACY.md`、`docs/v1/ADR.md`、`docs/v1/TEAM_CHARTER.md`、`docs/v1/TEST_REPORT.md`、`docs/v1/RULE_TRACEABILITY.md`、`docs/ISSUE_11_SECURITY_REGRESSION.md`、`docs/ISSUE_12_PASSWORD_SESSION_ATOMICITY.md`；
- 现有测试：`apps/api/tests/integration/*`（含 `authRbac`、`passwordConcurrency`、`orderConfirmation`、`catalogInventory`）、`apps/api/tests/unit/*`、`tests/e2e-real/*`、`scripts/test-media-restore.sh`、`scripts/verify-compose.sh`；
- 部署/CI：`docker-compose.yml`、`.env.example`、`deploy/*`、`scripts/*`、`.github/workflows/ci.yml`；
- 在制品：见 §4.6 清单（合并前需 Security 独立复核）。

### 7.3 修订记录

| 版本 | 日期 | 作者 | 说明 |
|---|---|---|---|
| v1.0 | 2026-12-15 | `security`（task-5） | 首版基线威胁模型、P09/P33–P37 准入门禁与测试用例、15 项基线发现、10 条不变量、P0 最低测试集合；仅写本文件，未改业务源码/未 commit。 |
| v1.1（计划） | P09/P33–P37 合并后 | `security` | 按独立渗透式复核更新：关闭/新增发现、WIP 复核结论、测试证据与残余风险；不删除历史发现。 |



