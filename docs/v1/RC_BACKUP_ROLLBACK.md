# AOKING Direct V1.0-RC1 · 备份、恢复与回滚方案

更新：2026-12-16 · 维护：Lead + Architect + QA · 配套：[RC_DEPLOYMENT_GUIDE.md](RC_DEPLOYMENT_GUIDE.md)、[RC_RUNBOOK.md](RC_RUNBOOK.md)
**原则：先备份后变更；只前向迁移；不删卷；恢复演练只在一次性隔离容器进行；生产恢复/回滚需 Owner 批准；不恢复旧快照覆盖新交易。**

## 1. 备份对象与保留

| 对象 | 内容 | 方式 | 保留/位置 |
|---|---|---|---|
| PostgreSQL | 业务库（订单/财务/库存/审计/配置等） | `pg_dump -Fc`（Compose `backup` 服务使用 `postgres:16.4-alpine` + `scripts/backup-container.sh`，每日本地首跑；运维脚本/`backup-container.sh` 亦可一次性执行） | 本地 `BACKUP_HOST_DIR`（仓库外 0700，**明文**，默认保留 30 天）+ `backup-encrypted.sh` 生成的加密副本；关键财务/审计证据依 Owner 保留策略，不自动删除关键证据 |
| 媒体 | 产品图、私有财务凭证、履约/单据/售后附件、证据 | 媒体归档（tar，`backup-container.sh` 随库同批生成）+ checksum 清单 | 与数据库同批次；私有文件不可公开静态访问；Compose 产物为本地明文，加密/异地由 `backup-encrypted.sh` 覆盖 |
| 加密副本 | 上述备份 + 校验清单 | `scripts/v1/backup-encrypted.sh --verify`（AES-256-GCM/openssl；密钥来自 `BACKUP_ENCRYPTION_KEY_FILE` 0600，仓库外） | `BACKUP_ENCRYPTED_DIR`；可选 rclone/rsync 到 Owner 批准的异地目标 |
| 审计归档 | >365 天审计加密归档 | `scripts/v1/archive-audit.mjs`（AES-256-GCM/HKDF；默认 dry-run；`--apply --confirm=ARCHIVE-AUDIT`） | 加密归档 + manifest；**不删除/不更新 `audit_logs`**；归档回写/检索为维护角色步骤 |
| 配置/密钥 | `.env.production`、`SECURITY_ENCRYPTION_KEY`、备份密钥、Caddy 配置 | Owner 密钥库/密码管理器/只读 secrets（**不入库、不随备份介质同处**） | 丢失 `SECURITY_ENCRYPTION_KEY` 将无法解密 TOTP/渠道凭据；必须演练恢复 |
| 发布清单 | commit、迁移 SHA、镜像 digest、构建时间 | `scripts/v1/release-manifest.mjs --json` | 随发布记录归档 |

**RPO/RTO（当前证据状态）**：Compose `backup` 服务每日本地明文备份（生产 `up` 即启动循环并立即首跑）；加密副本与异地复制需宿主人工或 cron 执行 `scripts/v1/backup-encrypted.sh`（默认仅本地；异地需 Owner 配置 rclone/rsync 并 `--apply`）。未配置 WAL 连续归档/PITR 前 RPO = 最近一次备份；隔离恢复演练实测基线 **RTO 1.82s**（P36 空载；不含镜像拉取/生产数据量/人工决策），见 TEST_REPORT；**小时级 PITR、真实异地加密备份与恢复、生产量级 RTO 仍为 Owner/Environment 门禁，尚未验收**。

## 2. 备份（每次发布/升级前必须）

```bash
# 1) 数据库/媒体备份（按实际 Compose 项目与 env；不要对 8087/8088 执行）
#    生产 `up -d` 会启动 backup 服务常驻循环（立即首跑，此后每日一次）；
#    升级前需立即备份时用下面的一次性命令（执行完即退出；`run --rm backup`
#    会进入 while 循环不退出，不能当作一次备份使用）：
docker compose -p aoking-v1-rc --env-file /srv/aoking/.env.production \
  -f docker-compose.yml -f deploy/docker-compose.production.yml \
  run --rm --no-deps --entrypoint /bin/sh backup /scripts/backup-container.sh

# 2) 校验备份文件/清单完整，并记录 SHA-256、时间、commit/迁移版本
ls -lh /var/lib/aoking-backups
# 3) 生成加密副本并解密回验（--verify 会比较原文件 SHA-256；不会改/删源备份）
export BACKUP_ENCRYPTION_KEY_FILE=/run/secrets/aoking_backup_key   # 0600，Owner 提供，不在仓库
export BACKUP_SOURCE_DIR=/var/lib/aoking-backups
export BACKUP_RETENTION_DAYS=30
bash scripts/v1/backup-encrypted.sh --verify
# 可选（Owner 已批准异地目标且安装 rclone/rsync）：
# OFFSITE_BACKUP_TARGET=remote:bucket/aoking bash scripts/v1/backup-encrypted.sh --verify --apply
```

- 备份目录与密钥分离保存；备份文件权限 0600/目录 0700；不得把备份/密钥提交仓库或放公开共享盘。
- 注意：Compose `backup` 产物为**本地明文**（`*.dump`/`*_media_*.tar.gz`）；`backup-encrypted.sh` 只读取源备份生成 `.enc` 副本+manifest，不删除明文源文件；如要求“仅加密备份留存”，需由 Owner 规定明文保留/清理策略（脚本不自动删除源备份）。
- 记录本次备份文件名、SHA-256、大小、时间、数据库 schema 版本/最新迁移、媒体校验清单、操作者；写入发布/运维记录。
- `backup-encrypted.sh` 不创建/删除源备份、不连接数据库、不打印密钥；无 `--apply` 时异地步骤为 dry-run；真实异地复制需 Owner 批准并验收。

## 3. 恢复演练（隔离、不触碰生产）

```bash
CONFIRM_RESTORE_DRILL=yes \
BACKUP_FILE=/path/to/aoking_direct_YYYYMMDDTHHMMSSZ.dump \
MEDIA_ARCHIVE=/path/to/aoking_direct_media_YYYYMMDDTHHMMSSZ.tar.gz \
MEDIA_MANIFEST=/path/to/checksums.txt \
bash scripts/v1/restore-drill.sh
```

- 脚本只启动一次性 PostgreSQL 16 容器（随机 loopback 端口、tmpfs 数据目录、**无持久卷**），恢复 dump、执行完整性查询、可选校验媒体 SHA-256、测量 RTO，结束后仅删除自己的一次性容器；**不连接/停止既有栈、不删除任何卷**。
- 完整性检查：迁移数/最新迁移、`schema_version=v1.0`、关键表行数/外键/审计只追加、财务台账平衡、预留/库存一致性、媒体文件数量与校验；结果与耗时记录到 TEST_REPORT/RC_TEST_REPORT。
- 最近记录（P36）：恢复 14 迁移/146 表、媒体归档校验通过、RTO 1.82s。**RC 复验（2026-12-16，架构师独立执行，隔离一次性容器，最终候选 001–016）**：以 RC 等价库备份（`pg_dump -Fc` 11 订单/113 审计/146 表 + 媒体 tar + SHA-256 清单）恢复 **16 迁移（最新 `016_release_risk_guard.sql`）/ 146 表 / 11 订单 / 113 审计**、媒体 5 文件校验通过、RTO **3.24s**（空载基线；数据量略高于 P36 空库基线）；同一备份经 `backup-encrypted.sh --verify` 加密并解密回验通过；仅本地基线，不含生产数据量/异地/PITR（Owner gate）。
- 生产恢复（如发生）必须：Owner 书面批准 → 维护模式/停写 → 保留故障现场与最新备份 → 在隔离环境验证恢复方案 → 按批准步骤恢复到目标实例 → 应用启动/健康/完整性/权限/安全冒烟 → 业务方复核；**禁止直接覆盖生产卷做“试恢复”**。

## 4. 回滚方案

### 4.1 代码/镜像回滚（迁移未变更或向后兼容）

1. 记录当前故障现象、日志、commit/镜像 digest、最近备份与迁移版本。
2. Owner/值班批准回滚；进入维护窗口/维护模式（停写）。
3. 切回上一已批准镜像/commit（保留数据卷；**禁止 `down -v`**）。
4. `docker compose ... up -d --wait`；跑 `/api/health`、`/api/ready`、登录/2FA/权限/关键读写/导出/通知冒烟。
5. 若新迁移已应用且旧代码不兼容：**不得直接回退代码**；优先前向修复（hotfix）或按 §3 在隔离环境演练“恢复到升级前备份”的完整方案，经 Owner 批准后执行；恢复会丢失升级后交易，必须业务确认。

### 4.2 数据库/迁移回滚

- 迁移只追加；`schema_migrations` 有 SHA-256 校验；**不手工删除迁移记录、不改已应用 SQL、不回滚到旧 schema 破坏审计/财务证据**。
- 前向修复优先：新增迁移修复数据/约束；必要时按批准流程从升级前备份恢复到新实例并切换；恢复前记录 RPO（会丢失的窗口）与业务影响。
- 禁止在未验证的情况下对生产执行 `DROP`/`TRUNCATE`/删卷/覆盖快照。

### 4.3 单业务故障

- 订单价格/审批/库存/财务/履约/售后/更正按业务补偿流程处理（冲销/退款/更正/冻结/重试/死信），保留原流水/审计，不直接改库删记录；涉及真实资金/客户沟通的补偿需 Owner/业务负责人确认。
- 通知/外部通道故障：停用渠道、检查 outbox 重试/死信；绝不改发真实客户或群；恢复后按幂等/去重补发或人工处理。

## 5. 回滚触发条件与决策

触发回滚/停止发布的条件（任一）：数据损坏/丢失风险；财务/库存/权限/安全严重缺陷；关键链路不可用且无法在窗口内前向修复；迁移失败或 schema 不兼容；Owner/业务负责人决定。

**Go/No-Go 与发布门禁**：见 [GO_NO_GO.md](GO_NO_GO.md)、[PR_READINESS.md](PR_READINESS.md)。未经 Owner 明确批准，不合并 main、不部署生产、不执行不可逆生产恢复/数据操作。

## 6. 演练与证据清单（RC 阶段须附）

- [ ] 最近备份：文件名/SHA-256/时间/大小/迁移版本/操作者
- [ ] `backup-encrypted.sh --verify` 输出（脱敏）
- [ ] 隔离恢复演练：命令、备份文件 SHA、RTO、迁移/表数、完整性查询、媒体校验（含 016 后最新记录）
- [ ] 升级演练：上一版本→最新版本迁移/启动/冒烟/回滚演练（隔离栈）
- [ ] 异地/PITR：未配置时明确标 `BLOCKED_OWNER`，不以本地备份冒充
- [ ] Owner 批准记录/维护窗口/回滚联系人
