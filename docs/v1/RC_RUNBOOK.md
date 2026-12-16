# AOKING Direct V1.0 · RC / 试运行 / 发布 Runbook（P39–P40）

更新：2026-12-16 · Owner 批准前不得执行生产部署、正式试运行或正式发版。
关联：[验收矩阵](ACCEPTANCE_MATRIX.md) · [Owner UAT 手册](OWNER_UAT_GUIDE.md) · [部署/升级/运维](RC_DEPLOYMENT_GUIDE.md) · [备份恢复与回滚](RC_BACKUP_ROLLBACK.md) · [Test Kit v2](TEST_KIT_V2.md) · [安全复核](SECURITY_REVIEW.md) · [Go/No-Go](GO_NO_GO.md) · [测试报告](TEST_REPORT.md) · [测试环境](TEST_ENV.md) · [生产 preflight](../../scripts/v1/prod-preflight.mjs) · [Draft PR 说明](PR_BODY.md)

## 1. 目的与边界

本 Runbook 把 **RC 内部验收（P39）**、**试运行准备（P40）** 与 **生产发布** 分开：

| 阶段 | 是否已授权/执行 | 说明 |
|---|---|---|
| 本地隔离 RC 栈（8090） | 可由工程/QA 在本机执行 | 与 8087 原项目、8088 UAT、8089 既有 UAT 完全隔离；不覆盖其数据/卷/`.env` |
| AT01–AT50 自动回归 + 真实浏览器 | 由 QA 在 RC 栈执行并记录证据 | 未运行/失败/skip 必须显式记录；不虚报 |
| 真实设备 / 真实企业微信/邮件/WS / 异地备份 / 目标服务器压测 | **Owner/Environment gate** | 缺凭据或批准时保持禁用并标注；不得用本地桩冒充 |
| Owner 内部验收 / 真实客户试运行 | **未授权** | 需 Owner 明确批准；不得在真实环境启动或发送真实通知 |
| 正式发布 / 合并 main / 生产部署 | **未授权** | 需 Owner 明确合并与上线批准；GitHub 只允许 Draft PR |

## 2. RC 隔离环境（8090）

**原则**：新目录、新 Compose project、新端口、新卷、新 `.env`、随机凭据、独立备份目录；不复制 `.env`/`.git`/业务数据库；不得对 8087/8088 执行 stop/rebuild/`down -v`/删卷。

| 资源 | RC 建议值 | 说明 |
|---|---|---|
| 源码目录 | `/Users/hermes/Desktop/AOKING-Direct-V1-RC`（从批准的 commit/ZIP 展开） | 与开发工作树、UAT 分离；记录 `git rev-parse HEAD`/ZIP SHA-256 |
| Compose project | `akdv1-v1-rc` | 独立 project/网络/卷；镜像标签含 commit 短 SHA |
| Web | `127.0.0.1:8090` | 8089 已被既有 `akd-integrated-a-uat-web-1` 占用，RC 固定改用 **8090**；先 `lsof -nP -iTCP:8090` 与 `docker ps` 确认空闲；不占用 8087/8088/8089 |
| PostgreSQL | 仅内部网络；若需 loopback 调试映射 `127.0.0.1:55492` | 不复用 55489/55490/55491 |
| DB | `akdv1_v1_rc`；owner `akdv1_rc_owner`；runtime `akdv1_rc_runtime` | 两角色独立高熵密码；runtime 无 DDL/审计改删/`reserved` 直写 |
| 迁移 | 001–016（`schema_version='v1.0'`） | 逐文件 SHA-256 核对；不从旧 UAT 拷贝已迁移卷 |
| Web 构建 | `VITE_REAL_AUTH=true`（`VITE_DEPLOYMENT_ENV=production` 可选） | 不允许 Mock/演示管理员进入 RC/生产；本机 HTTP 仅切 API `NODE_ENV=development`，不改变 Real-only Web 构建 |
| 关键环境变量 | 本机 loopback HTTP：`API_NODE_ENV=development` + `COOKIE_SECURE=false`（P37 生产模式拒绝非 Secure Cookie；仅限本机验收）；HTTPS/生产：`NODE_ENV=production` + `COOKIE_SECURE=true` + 生产 overlay；`INTERNAL_SESSION_IDLE_HOURS=0.5`；`INTERNAL_SESSION_ABSOLUTE_HOURS=12`；`CUSTOMER_SESSION_IDLE_HOURS=24`；`CUSTOMER_SESSION_ABSOLUTE_DAYS=30`；`SECURITY_ENCRYPTION_KEY`（32B base64/64hex）；`TRUST_PROXY=0`（本机）/`1`（单反代） | 生产必须 `COOKIE_SECURE=true`、`TRUST_PROXY=1`，并由 preflight 阻断占位符/弱 key |
| 备份目录 | 独立路径（如 `/tmp/akd-rc-backups` 或专用卷） | 不写 8087/8088 的 `backups/`；真实异地备份是 Owner gate |

> RC 复用 QA 隔离栈脚本的封装：`scripts/v1/rc-stack.sh`（project `akdv1-v1-rc`、Web 8090、PG 55492、独立卷与 0600 `.env.v1-rc`，经 `scripts/v1/rc.compose.yml` 叠加；不触碰 8087/8088/8089/18889/55489/55490/55491）。一键 E2E 用 `scripts/v1/rc-e2e.sh`；均已随 RC 交付（当前已执行结果见 `RC_TEST_REPORT.md`，未运行项以报告为准）。

### 2.1 启动与验证（隔离 RC）

1. 从批准的 commit/ZIP 展开到新目录；校验 SHA-256；确认 `git rev-parse HEAD`。
2. 复制 `.env.production.example`/`.env.example` 为私有 `.env.v1-rc`（0600），生成本机随机密码/`SECURITY_ENCRYPTION_KEY`；不要复用 UAT/生产密钥；不打印密钥。
3. 用隔离项目启动：`bash scripts/v1/rc-stack.sh up`（自动生成/校验 0600 私有 `.env.v1-rc`，固定 project `akdv1-v1-rc`、8090/55492、标签与 `scripts/v1/rc.compose.yml` 叠加；不要打印密钥，不要用 `down -v`）。不要绕过 wrapper 直接 `docker compose up`（`QA_INSTANCE`/端口/叠加文件由 wrapper 注入；手动方式需自行设置全部 `QA_*` 变量并显式使用 `rc.compose.yml`）。
4. 验证：`http://127.0.0.1:8090/api/health`、`/api/ready`（`schema_version=v1.0`、016 已应用、runtime 角色最小权限）、匿名 `/api/auth/session` 401、Web Real 登录页、登录/2FA/客户目录、`docker compose ps` 健康；核对 8087/8088/8089 未被触碰。
5. 证据：记录镜像 tag/digest、commit、迁移清单/SHA、实际通过/失败/skip、日志脱敏；写入 `TEST_REPORT.md` 与 PR。

### 2.2 测试账号与数据

- 不使用真实客户数据；不向真实企业微信群/邮箱发送消息。
- 内部测试账号通过真实流程创建（`api:create-admin` 或管理员 API），首次登录必须完成真实 TOTP 绑定；随机密码本地生成、0600 保存、只展示一次、不入 Git/PR/日志。
- 客户测试企业/账户用合成数据；可复用 UAT Test Kit 的合成图片与产品目录（见 §5），但不得覆盖旧 009 安装清单或真实数据。
- 财务/履约测试在专门可丢弃数据库或 RC 隔离库中执行，不触碰 8087/8088。

## 3. AT01–AT50 验收执行与证据

- 自动层：前端/API 单元、PG 集成、Real Playwright、Docker smoke、安全负向、备份恢复演练。
- 组合层：AT01–AT50 按 [验收矩阵](ACCEPTANCE_MATRIX.md) 逐项执行；不能自动化的条目标 `Owner/Environment gate pending` 并给出手工步骤。
- 每条记录：ID、规则、测试/实现 SHA、环境（RC project/端口/迁移/commit）、输入/实际结果、通过/失败/skip、日志路径、缺陷链接；**未运行不得写通过**。
- 阶段出口：4B-06/07/08A/08B/09/RC 各自回归；任一 P0/安全/财务/库存阻断未关闭不得进入下一阶段。

## 4. 升级、迁移与恢复演练

1. 升级前：先做一次性备份（Compose `backup` 服务循环常驻：用 `bash scripts/v1/rc-stack.sh ...` 或按 `RC_BACKUP_ROLLBACK.md` §2 的 `run --rm --no-deps --entrypoint /bin/sh backup /scripts/backup-container.sh`；或 `scripts/db-backup.sh`）；记录 commit/镜像/迁移；校验备份可读；不要用 `down -v`。
2. 在隔离恢复库/一次性容器演练（`scripts/v1/restore-drill.sh`），验证 schema/迁移/订单/库存/审计/媒体一致性；记录 RTO/RPO。
3. 加密与异地：`scripts/v1/backup-encrypted.sh` 需 Owner 提供的备份密钥文件/异地目标；未配置时仅本地并明确标 `Owner gate`。真实小时级 WAL/PITR 与异地恢复在配置后另做演练。
4. 恢复治理（R08-Q08）：最高管理员批准 + step-up + 原因 + 审计 + 通知；恢复前保存现状/评估新增交易；优先隔离验证/前向修复；禁止网页恢复 DB 或删除生产卷；不静默覆盖新交易。
5. 回滚：先验证旧镜像与当前 schema 兼容；不兼容则前向修复；恢复旧快照前评估新交易/补录方案。

## 5. UAT 综合测试包（Test Kit）状态

- 交接包 `test-kit/AOKING_UAT_Test_Kit.zip` 为**历史证据**，仅兼容 009 基线（drops/guards 校验 009 checksum），不得直接用于 010–016 RC。
- V1 Test Kit v2 已交付（`test-kit/v2/**`、`scripts/v1/testkit-stack.sh`、`scripts/v1/testkit.compose.yml`、[TEST_KIT_V2.md](TEST_KIT_V2.md)、[TEST_KIT_V2_TEST_REPORT.md](TEST_KIT_V2_TEST_REPORT.md)）：与 010–016 RC 匹配（Test Kit v2 基线说明见其文档），含真实 TOTP、新权限组合、13 内部账户/5 客户企业/10 产品/71 合成图、业务闭环、幂等安装、生产禁用、带交易拒绝物理卸载与安全停用；**仅限隔离非生产栈**（`akdv1-testkit-v2`，18092/55493）。
- 真实业务数据禁止；测试凭据随机生成、0600 保存、不写进 Git/PR/日志/ZIP；安装仅允许确认隔离的 UAT/RC 环境；有交易依赖时拒绝物理删除，转安全停用；禁止按前缀删/清表/删卷/回滚真实订单。
- 旧 009 包仍为历史证据，不得用于 010–016；Test Kit v2 已实测结果见 `TEST_KIT_V2_TEST_REPORT.md`，未运行项以该报告与 `RC_TEST_REPORT.md` 为准。

## 6. P40 试运行与正式发布（Owner 门禁）

- 试运行前：全部 P0/AT、安全复核、备份恢复演练、生产 preflight、真实通知/邮件测试目标、容量验证、回滚方案与 On-call/恢复责任人确认；Owner 明确书面批准少量真实客户试运行。
- 正式发布：不可变镜像 tag/digest、迁移版本、Release Notes、备份恢复点、发布后复核；**只由 Owner 手动批准/部署**；没有生产验收不得打正式 tag 或宣称上线就绪。
- 本仓库在本次交付中**不执行**生产部署、不合并 main、不创建正式 tag/release、不向真实客户/群发送消息。

## 7. 故障处理摘要

- 先限制新写入/保护证据/标记异常/通知；查看监控与日志；评估已发生真实收款/出库；不得为恢复软件状态伪造实物或资金状态。
- 财务异常：冻结未出库部分、已出库保留事实进入异常队列；按 P21/P24/P29 处理；不能通过取消/冲销绕过审批或释放锁定。
- 通知/外部通道故障：不影响已授权业务事务；outbox 重试/死信/待核实；站内必达；无法确认时人工核查。
- 安全事件：撤销会话/重置凭据、审计、通知；密钥泄露按轮换流程处理；不在工单/日志粘贴密钥。
- 备份/恢复失败：保留现场；不覆盖新交易；Owner 决策前向修复或受控恢复。
