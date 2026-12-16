# AOKING Direct V1.0-RC1 · Docker 部署、升级与运维手册

更新：2026-12-16 · 维护：Lead + Architect + QA · 适用：`feat/aoking-direct-v1-complete` RC 候选（Draft PR #22）
目标环境：Ubuntu 24.04 LTS + Docker Engine / Compose v2（初始规格 2 vCPU / 4 GB RAM）；域名 + HTTPS（Caddy 自动证书）。
**状态：RC 候选部署文档。生产部署、真实域名/DNS、真实凭据和正式发布均为 Owner 门禁；未经 Owner 书面批准不得执行。** 本手册不替代 [RC_RUNBOOK.md](RC_RUNBOOK.md)（验收/恢复）与 [RC_BACKUP_ROLLBACK.md](RC_BACKUP_ROLLBACK.md)。

> 严禁把本地 8087 原项目、8088 既有 UAT（`akd-v1-uat`）、18889/55489 等既有容器、卷、数据库当作部署目标或测试环境；禁止 `docker compose down -v` 删除业务卷。RC 隔离栈使用独立项目 `akdv1-v1-rc`、Web **8090**（8089 已被既有 `akd-integrated-a-uat-web-1` 占用，勿占用/触碰）、PostgreSQL 55492、独立卷与独立 env/密钥；本地 RC 栈统一用 `scripts/v1/rc-stack.sh` 启停（见 [RC_RUNBOOK.md](RC_RUNBOOK.md)）。

## 1. 组件与端口

| 服务 | 镜像/构建 | 作用 | 端口/卷 |
|---|---|---|---|
| `db` | `postgres:16.4-alpine` | PostgreSQL 16.4；数据卷 `postgres_data` | 仅 Compose 内网 5432；**不对外发布**；`mem_limit 768m`、`cpus 1.0` |
| `migrate` | `apps/api/Dockerfile` | 一次性任务：`migrate`（001→最新）+ `provision-runtime-role`（runtime 最小权限） | 无端口；`restart: "no"` |
| `api` | `apps/api/Dockerfile` | Express API（真实认证/2FA/step-up/业务域） | 内网 4000；健康检查 `/api/health`；`mem_limit 256m`、`cpus 0.5` |
| `web` | `Dockerfile.web` + Caddy | 构建 Real-only SPA（`VITE_REAL_AUTH=true`）；Caddy TLS 终止与静态资源 | 生产 overlay 仅发布 `80/443`；`caddy_data`/`caddy_config` 卷 |
| `backup` | `postgres:16.4-alpine` + `scripts/backup-container.sh` | 每日本地备份：`pg_dump -Fc` + 媒体 tar（**本地明文**、按 `BACKUP_RETENTION_DAYS` 清理；生产 `up` 即启动循环并立即首跑）；加密副本/异地由宿主人工或 cron 另行执行 `scripts/v1/backup-encrypted.sh` | 宿主备份目录 `BACKUP_HOST_DIR`（仓库外，建议 0700）；RC 隔离栈通过 `rc.compose.yml` 停用此服务 |

## 2. 前置条件（全部满足前不得部署）

1. **Owner 书面批准**维护窗口、域名、发布版本/镜像 digest、回滚联系人。
2. Ubuntu 24.04 LTS；Docker Engine + Compose v2 可用；防火墙仅开放 80/443（以及 Owner 批准的运维入口）；时间同步 NTP。
3. 域名 A/AAAA 记录指向服务器；Owner 确认 TLS 证书签发方式与隐私/同意条款。
4. 服务器容量：初始 2 vCPU / 4 GB RAM / ≥40 GB 磁盘（含备份与 Docker 镜像）；建议独立数据盘；实际容量按 §8 评估，不得直接假定足够。
5. 宿主备份目录（仓库外，如 `/var/lib/aoking-backups`，0700）与异地加密备份目标（Owner 依赖）。未提供前：Compose `backup` 仅生成本地明文 `pg_dump`/媒体 tar；需在宿主人工或 cron 执行 `scripts/v1/backup-encrypted.sh` 生成并校验加密副本；**不得宣称已完成异地备份/PITR**。
6. 通过安全通道提供全部真实配置值（不得提交仓库、不得复用 8087/8088 `.env`）。
7. 已阅读 [RC_RUNBOOK.md](RC_RUNBOOK.md)、[RC_BACKUP_ROLLBACK.md](RC_BACKUP_ROLLBACK.md)、[GO_NO_GO.md](GO_NO_GO.md)。

## 3. 生产配置收敛

**唯一生产入口**：
- 环境模板：[`.env.production.example`](../../.env.production.example) → 私有 `.env.production`（`0600`，仓库外/不入库）。
- 生产 overlay：[`deploy/docker-compose.production.yml`](../../deploy/docker-compose.production.yml)（`NODE_ENV=production`、`COOKIE_SECURE=true`、内部 0.5h/12h、`TRUST_PROXY=1`、Caddy 80/443、Real-only 构建参数）。
- Caddy：[`deploy/Caddyfile.production`](../../deploy/Caddyfile.production)（HTTPS、HSTS、CSP、X-Frame-Options、Permissions-Policy、`form-action`/`frame-ancestors`）。
- 旧 `deploy/Caddyfile.production.example`、`deploy/docker-compose.production.example.yml` **已废弃**，仅历史参考，不得用于新部署；以 `deploy/*.production.*`（非 `.example`）与 `.env.production.example` 为准。
- 本地 loopback HTTP（QA/UAT/冒烟）才允许 `API_NODE_ENV=development` + `COOKIE_SECURE=false`；生产 overlay 固定 `NODE_ENV=production` 且 preflight 拒绝不安全 cookie/本地域名/占位符/弱 key。

### 3.1 生成强密钥（每个环境独立）

```bash
openssl rand -hex 32        # SECURITY_ENCRYPTION_KEY（32B，64 hex；或 base64 的 32B）
openssl rand -hex 24        # PostgreSQL owner/runtime 密码（URL 内需 URL-encode）
openssl rand -hex 32        # 备份加密密钥（写入 Owner 密钥库/只读挂载 secrets；不得入库）
```

- `SECURITY_ENCRYPTION_KEY` 用于 TOTP secret、外部渠道凭据加密；丢失将导致 MFA/凭据无法解密。必须纳入 Owner 密钥托管与恢复演练。
- 数据库 owner 与 runtime 必须是不同角色；runtime 无 DDL、审计改删、预留/下单证据改删等权限（见 §4）。`MIGRATION_DATABASE_URL` 仅 migrate/托管运维使用，不注入 API。
- 真实企业微信/WS/SMTP/外部监控/异地备份/正式文档模板/银行资料由 Owner 提供并验收；未提供时保持禁用/空值（生产强制禁用外部发送）。

### 3.2 Preflight 与发布清单（每次部署/升级前必须通过）

```bash
node scripts/v1/prod-preflight.mjs .env.production
node scripts/v1/release-manifest.mjs --json > /tmp/aoking-rc-manifest.json   # 记录 commit/迁移校验和/镜像引用
```

- preflight 校验：`NODE_ENV=production`、`COOKIE_SECURE=true`、`VITE_REAL_AUTH=true`、会话上限、`TRUST_PROXY`/overlay、密钥强度/占位符、数据库角色分离、域名非本地/占位符、镜像 digest/发布清单、外部/异地 warning 等；任何 fail 必须修复后重跑。
- 不得把真实 `.env.production` 提交仓库或贴到工单/日志。

## 4. 首次部署（Owner 批准后）

```bash
# 1) 准备目录与私有配置（仓库外；0600）
install -d -m 700 /srv/aoking
git clone --branch feat/aoking-direct-v1-complete https://github.com/rayleigh66/AK-Direct-UI.git /srv/aoking/app
cd /srv/aoking/app
install -m 600 /path/to/owner-provided/.env.production /srv/aoking/.env.production
install -d -m 700 /var/lib/aoking-backups

# 2) 构建前检查：preflight + 发布清单
node scripts/v1/prod-preflight.mjs /srv/aoking/.env.production
node scripts/v1/release-manifest.mjs --json > /srv/aoking/release-manifest.json

# 3) 构建并启动（首次迁移自动运行；migrate 成功后才启动 api）
DOMAIN="$(grep '^DOMAIN=' /srv/aoking/.env.production | cut -d= -f2-)" \
docker compose -p aoking-v1-rc \
  --env-file /srv/aoking/.env.production \
  -f docker-compose.yml -f deploy/docker-compose.production.yml \
  up -d --build --wait

# 4) 校验健康、迁移与安全头
docker compose -p aoking-v1-rc --env-file /srv/aoking/.env.production \
  -f docker-compose.yml -f deploy/docker-compose.production.yml ps
curl -fsS https://$DOMAIN/api/health
curl -fsS https://$DOMAIN/api/ready
curl -fsSI https://$DOMAIN/ | grep -iE 'strict-transport|content-security|x-frame|referrer|permissions'
```

预期：`db` healthy、`migrate` exited 0、`api` healthy、`web` healthy；`/api/health` 返回 ok；`/api/ready` 显示 `schema_version=v1.0` 与最新迁移（`016_release_risk_guard.sql`）；匿名访问 `/api/auth/session` 为 401；`/` 返回 Real-only SPA；`/api/*` 带 `no-store`。

### 4.1 最高管理员安全创建

运行时镜像不含源码/tsx；创建管理员须使用 **migrate 镜像**（具备 `MIGRATION_DATABASE_URL` 与编译后的 `dist/auth/create-admin.js`），密码仅经 stdin 传入、禁止环境变量/命令行明文：

```bash
# 交互式输入密码（不回显；至少 15 字符且满足策略，首次登录强制改密）
read -rsp 'Admin password: ' ADMIN_PW; echo
printf '%s\n' "$ADMIN_PW" | docker compose -p aoking-v1-rc \
  --env-file /srv/aoking/.env.production \
  -f docker-compose.yml -f deploy/docker-compose.production.yml \
  run --rm -T --no-deps --entrypoint node migrate \
  apps/api/dist/auth/create-admin.js \
  --email owner-admin@your-domain.example --name "Owner Admin" --role admin --password-stdin
unset ADMIN_PW

# 可选：创建业务管理员/业务员/财务/审计等（按实际岗位与最小权限原则；角色：admin|business_admin|sales|sales_writer|auditor）
# 财务/仓储/发货/更正是独立 permission，由管理员在 RBAC 页面按人授权（不要默认给 admin 以外全权限）。
```

- 首次登录：真实 TOTP 强制绑定（显示 secret/otpauth URI，不提供二维码图片；二维码可由管理员用身份验证器手动输入或自行渲染，**禁止**把 secret 发群/邮件）；展示一次性恢复码（仅一次），要求离线妥善保存；随后进入系统。
- 修改初始密码后须使用 12/15 策略（内部强制 MFA 后 12 字符；未绑 MFA 前 15 字符）；内部无测试后门/绕过；`SECURITY_ENCRYPTION_KEY` 缺失或弱 key 时 API 拒绝启动。
- 若需为客户/业务员预置测试账户，只允许在**非生产/RC 隔离环境**使用 Test Kit v2（见 §7）；生产环境默认禁止安装 Test Kit。

### 4.2 初始业务配置

按 Owner 提供数据完成：系统设置/业务默认资料、仓库、分类/风格/场景/标签、产品/SKU/包装、客户等级、促销/底价/例外、订单号时区、通知渠道（未验证前保持 disabled）、备份/告警目标。真实 PI/CI/PL 模板与银行/出口资料未提供时使用系统默认模板并标记“待 Owner 确认”，不得伪造正式单证。

## 5. 升级

**原则**：只前向迁移、不改写已应用迁移、不删卷；先备份、再迁移、后切流；失败优先回滚代码/前向修复，不恢复旧快照覆盖新交易。

```bash
# 0) 维护窗口；通知业务方；禁止新写入由维护模式（P35，若启用）或停流处理
# 1) 升级前加密备份 + 校验 + 记录 SHA/manifest（见 RC_BACKUP_ROLLBACK.md）
cd /srv/aoking/app
git fetch origin && git checkout <approved-commit-sha>
node scripts/v1/prod-preflight.mjs /srv/aoking/.env.production
node scripts/v1/release-manifest.mjs --json > /srv/aoking/release-manifest-<sha>.json

# 2) 预检镜像/迁移：构建新镜像并核对 manifest
DOMAIN="$(grep '^DOMAIN=' /srv/aoking/.env.production | cut -d= -f2-)" \
docker compose -p aoking-v1-rc --env-file /srv/aoking/.env.production \
  -f docker-compose.yml -f deploy/docker-compose.production.yml build

# 3) 执行迁移（幂等；失败则停止，旧容器保持运行）
docker compose -p aoking-v1-rc --env-file /srv/aoking/.env.production \
  -f docker-compose.yml -f deploy/docker-compose.production.yml \
  run --rm migrate

# 4) 滚动/重建启动 + 健康检查
... up -d --wait
curl -fsS https://$DOMAIN/api/health && curl -fsS https://$DOMAIN/api/ready
# 5) 冒烟：登录/2FA/权限/关键读写/导出/通知/健康；记录结果与 commit
```

- 迁移只追加；schema_version 保持 `v1.0`；`015_security_hardening.sql`（step-up 绑定列触发器）、`016_release_risk_guard.sql`（风险冻结期间禁止释放预留的 API + DB 守卫）等新增迁移自动应用（当前共 001–016）。升级前确认 `migrations` 与 `MIGRATION_DATABASE_URL`；runtime 不允许 DDL；migrate 任务失败时 `api` 不会启动。
- 回滚原则与步骤见 [RC_BACKUP_ROLLBACK.md](RC_BACKUP_ROLLBACK.md)。若新迁移已执行且旧代码不兼容，禁止直接回退代码；应前向修复或在隔离演练中验证恢复方案并由 Owner 批准。

## 6. 健康检查、日志与日常运维

| 项 | 命令/说明 |
|---|---|
| 服务状态 | `docker compose -p aoking-v1-rc ... ps`；`db`/`api`/`web` healthy；`migrate` exit 0 |
| 健康/就绪 | `curl -fsS https://$DOMAIN/api/health`、`/api/ready`；数据库/schema 版本/迁移校验在 ready 中 |
| 日志 | `docker compose ... logs --tail=200 api web db migrate backup`；日志不打印密码/token/TOTP/恢复码/DSN；建议 Docker `json-file` 限制（如 `max-size=10m,max-file=3`）并在宿主做脱敏采集；保留策略 Owner 确认 |
| 备份 | Compose `backup` 服务每日本地明文备份（`pg_dump -Fc` + 媒体 tar，写入 `BACKUP_HOST_DIR`）；升级前可用一次性命令立即备份：`docker compose ... run --rm --no-deps --entrypoint /bin/sh backup /scripts/backup-container.sh`（`run --rm backup` 会进入常驻循环不退出）。加密+校验+manifest/异地：`scripts/v1/backup-encrypted.sh` 由宿主人工或 cron 执行（可接 rclone/rsync，需 Owner 配置）；见 RC_BACKUP_ROLLBACK |
| 恢复演练 | 隔离一次性容器 `scripts/v1/restore-drill.sh`（不覆盖生产卷）；流程见 RC_BACKUP_ROLLBACK |
| 外部监控 | `scripts/v1/monitor-health.mjs --health-url ... --ready-url ...` 独立探活；告警目标需 Owner 配置并授权；无凭据时安全跳过 |
| 维护模式 | P35 提供 REQUESTED→APPROVED→ACTIVE→COMPLETED/CANCELLED 流程（高权限 + step-up）；ACTIVE 时业务写返回 503 `maintenance_mode`，健康/认证/运维读按白名单豁免；**是否启用与窗口由 Owner/运维批准** |
| 日志/审计 | 在线审计只追加、无改删；365 天加密归档脚本 `scripts/v1/archive-audit.mjs` 默认 dry-run，显式 `--apply --confirm=ARCHIVE-AUDIT` 才写加密文件，不删除审计；审计导出/查询见 P35 |

## 7. Test Kit v2（仅非生产/隔离环境）

- 文档：[TEST_KIT_V2.md](TEST_KIT_V2.md)；产物目录 `test-kit/v2/**`（不进入生产镜像/`src/`）；独立隔离项目 `akdv1-testkit-v2`（Web 18092、PG 55493）。
- 生产环境（`NODE_ENV=production` 或生产项目/域名）默认**禁止安装**；不得把 Test Kit 的测试品牌/产品/图片/账户混入真实目录。
- 安装/预览/卸载命令以 `docs/v1/TEST_KIT_V2.md` 为准；卸载默认安全停用/归档，有真实/关联交易时拒绝物理删除；不得删卷/删表；重复安装幂等。
- 测试账户的 2FA 初始化与真实 TOTP 说明见 Test Kit 文档；不得为测试削弱生产认证或提供固定 TOTP secret 写入生产。

## 8. 2 vCPU / 4 GB 容量评估（RC 实测 + 估算，非目标机验收）

**已实测（2026-12-16，HEAD 02d118a，隔离 QA 栈 `akdv1-p022-qa`，宿主 10 CPU / 8 GB，非目标机；API 限额 256 MiB、DB 768 MiB）**：

| 场景 | 并发/时长 | 吞吐 | p50 / p95 / p99 | 错误 |
|---|---|---|---|---|
| `GET /api/health` | 8c / 8s | 1579 rps（12647 req） | 1.29 / 46.97 / 70.53 ms | 0 |
| `GET /api/ready`（含 DB） | 8c / 8s | 1234 rps（9876 req） | 2.84 / 45.02 / 61.85 ms | 0 |
| 客户登录+订单列表 `/api/orders` | 8c / 10s | 605 rps（6065 req） | 4.56 / 66.71 / 81.20 ms | 0 |
| 客户目录 `/api/catalog/products` | 8c / 10s | 50.85 rps（512 req） | 135.94 / 221.83 / 303.20 ms | 0 |
| 客户订单列表 | 16c / 10s | 460 rps（4606 req） | 15.49 / 84.27 / 103.88 ms | 0 |

- 压测后即时资源：API ~40.7 MiB、DB ~76.9 MiB（远低于限额；含空载/轻数据）；内部管理端读路径因强制 2FA，`load-test.mjs` 未做 TOTP 登录，**未测**（不计通过/失败）。
- **评估**：对初期少量内部用户 + 低并发客户访问（如峰值 <50 rps），2 vCPU / 4 GB 在只读与常规订单写入下有较大余量；主要风险是 **目录查询 p95 ~222 ms**（随 SKU/图片/数据量增大）、**并发写/导出/备份/迁移** CPU/IO 峰值、以及未实测的**目标机磁盘/网络**。建议：
  - 初始 2 vCPU / 4 GB 可满足试点/小规模上线，但必须配置 2 GB swap、监控 API/DB CPU/内存/磁盘、限制导出/备份并发、避开高峰做备份/归档；
  - 若日订单 >1–2k 或同时在线 >100、目录 SKU 数千、或目标机为共享虚拟化，建议 4 vCPU / 8 GB 与独立数据盘；上线前在目标机/等价规格上复跑 `scripts/v1/load-test.mjs`（含内部 TOTP 读路径与写入场景）并记录 CPU/IO；**目标机容量验收（AT48）仍需 Owner/Environment 门禁**。
- 目标机复测命令与报告模板见 [RC_TEST_REPORT.md](RC_TEST_REPORT.md)（QA 维护）与 `scripts/v1/load-test.mjs`。

## 9. 故障排查

| 现象 | 排查 |
|---|---|
| `api` 不健康 / 启动退出 | `docker compose logs api`：常见为 `SECURITY_ENCRYPTION_KEY` 缺失/弱、`COOKIE_SECURE=false` 与 production 冲突（本地 HTTP 只能 `API_NODE_ENV=development`）、`INTERNAL_SESSION_IDLE_HOURS>0.5`、DB 角色无权限/迁移未完成、`TRUST_PROXY` 不一致；生产禁止用弱/占位 key |
| `migrate` 失败 | 检查 `MIGRATION_DATABASE_URL`、DB 空间、迁移校验和（MIGRATIONS.md/manifest）；修复后重跑幂等；不得手工删迁移记录或改已应用 SQL；旧卷升级先备份 |
| `ready` 非 200 | 看 `/api/ready` 详情：schema_version/迁移校验/runtime 权限；确认 migrate + provision 成功；`pg_isready` |
| 登录/2FA 失败 | 确认服务器时间（TOTP ±1 步）、`SECURITY_ENCRYPTION_KEY` 未变、账户未锁定（5 次/15 分钟）、会话策略；恢复码一次性；管理员重置 MFA 走受控流程；**没有测试后门** |
| 403 `step_up_required` | 高风险操作需先 `POST /api/auth/step-up` 获取一次性 token（绑定 action/target/params），核对角色/permission 与 target 参数；过期/错参/重放会被拒 |
| 403/404 越权 | 按当前归属/角色/品牌/仓库范围；销售仅当前归属；越权统一 404/403，勿绕过改前端 |
| 文件上传/下载失败 | 检查 `MEDIA_ROOT` 卷权限/容量、MIME/大小限制、私有附件鉴权；PDF/单据/附件 Storage Key；恢复演练不覆盖生产卷 |
| Caddy 证书/HTTPS | DNS 指向、80/443 防火墙、Caddy 日志；`DOMAIN` 与 `.env.production` 一致；禁止用 IP/自签绕过 HSTS/安全 cookie 验收 |
| 备份/恢复失败 | 检查 `BACKUP_HOST_DIR` 0700、备份容器日志（`docker compose ... logs backup`）、空间；加密副本检查 `BACKUP_ENCRYPTION_KEY_FILE`（0600、≥32B）与 `backup-encrypted.sh --verify`；恢复只在隔离容器演练（`scripts/v1/restore-drill.sh`）；生产恢复由 Owner 批准 |
| 外部通知未发送 | 检查渠道配置/密钥/映射/allowlist/生产禁用开关与告警；真实租户/凭据未验收前保持禁用；查看 outbox 状态/重试/死信；不得用真实群/邮箱做测试 |
| 性能变慢 | `docker stats`、DB 慢查询/索引、目录/订单数据量、备份/导出并发；参考 §8；必要时升配并复跑负载测试 |

## 10. 回滚/恢复与发布门禁

- 备份/恢复/回滚步骤、RPO/RTO 与演练记录：[RC_BACKUP_ROLLBACK.md](RC_BACKUP_ROLLBACK.md)。
- Owner UAT 与签收：[OWNER_UAT_GUIDE.md](OWNER_UAT_GUIDE.md)。
- 发布门禁与 Go/No-Go：[GO_NO_GO.md](GO_NO_GO.md)、[PR_READINESS.md](PR_READINESS.md)。
- **硬门禁**：未获 Owner 明确授权，不合并 `main`、不部署生产、不执行不可逆生产数据操作、不向真实客户/群/邮箱发送消息、不启用真实外部服务、不发正式 V1.0 tag。本 RC 候选可命名为 `AOKING Direct V1.0-RC1`，但正式发布另行批准。
