# QA 隔离测试环境（Real 栈与破坏性测试库）

更新：2026-12-15 · 维护：QA（`qa`）
相关：[实测报告](TEST_REPORT.md)、[隔离 UAT 运行手册](UAT_RUNBOOK.md)、[基线](BASELINE.md)、[迁移](MIGRATIONS.md)

本文只描述 QA 自用的隔离测试栈与测试库，不替代 8088 的 UAT 验收流程，也不授权改动任何既有项目。**不得对既有容器/卷执行 stop、rebuild、覆盖、`docker compose down -v` 或删除**；8087（原项目）、8088（`akd-v1-uat`）、18889（`akdv1-real1215`）、55489（`akdv1-pg1215`）在整个 P02.2 QA 过程中均未触碰。

## 1. 固定资源

| 用途 | 项目 / 位置 | 端口 / 身份 | 卷（保留，不删除） |
|---|---|---|---|
| Real QA 栈 | Compose project `akdv1-p022-qa`，文件 `docker-compose.yml` + `scripts/v1/qa.compose.yml` | Web `127.0.0.1:18090`；PostgreSQL `127.0.0.1:55490`；DB `akdv1_p022_qa`；owner `akdv1_qa_owner`；runtime `akdv1_qa_runtime` | `akdv1-p022-qa_postgres_data`、`akdv1-p022-qa_media_data` |
| 破坏性 API 集成测试库 | Compose project `akdv1-p022-qa-testpg`，文件 `scripts/v1/qa-testpg.compose.yml`（独立 PG，非 Real 栈） | PostgreSQL `127.0.0.1:55491`；DB `aoking_direct_test`；角色 `aoking_test` | `akdv1-p022-qa-testpg_postgres_test_data` |
| 源码工作区 | `/Users/hermes/Desktop/work/aoking-v1/AK-Direct-UI`（`feat/aoking-direct-v1-complete`） | P02.2 验证镜像 tag `6ee3c81`（含 001–009） | — |
| 私有环境文件（0600，不打印、不提交） | `.env.v1-qa-akdv1-p022-qa`（Real 栈密钥）；`.env.v1-qa-akdv1-p022-qa.accounts`（最近一次随机账户）；`.env.v1-qa-akdv1-p022-qa-testpg`（测试库 URL） | 均位于工作区根目录，`.gitignore` 的 `.env*` 已忽略 | — |

容器：`akdv1-p022-qa-{db,migrate,api,web}-1`、`akdv1-p022-qa-testpg-db-test-1`。
镜像：`akdv1-p022-qa-{web,api,migrate}:<tag>`；`:<tag>` 由 `git rev-parse --short=7 HEAD` 生成，工作树构建输入有未提交改动时追加 `-dirty`。不要用仓库默认 `.env`、默认项目名或仓库 `docker-compose.test.yml` 的 55433。

测试服务器只绑定 `127.0.0.1`。浏览器必须使用独立 context/配置文件；Docker 同主机不同端口共享浏览器 Cookie，不能与 8087/8088 共用浏览器会话。

## 2. Real QA 栈的启动、重建与停止

```sh
# 首次或重建：创建/校验 0600 env（随机凭据不打印）→ 构建当前源码 → 迁移 → 启动 → 校验
scripts/v1/qa-stack.sh up

# 只做校验并列出本项目容器
scripts/v1/qa-stack.sh status

# 只停止本项目容器；卷与数据保留
scripts/v1/qa-stack.sh stop

# 只打印私有文件位置（不打印密钥）
scripts/v1/qa-stack.sh env
```

`up` 的校验项：db/api/web healthy、migrate 退出码 0、Web `127.0.0.1:18090` 与 PG `127.0.0.1:55490` 映射、`schema_migrations` 与 `apps/api/migrations/*.sql` 的 SHA-256 对齐、`/api/health`、`/api/ready`、匿名 `/api/auth/session` 返回 401、Web 构建包含 `real-auth-login`（`VITE_REAL_AUTH=true`）。

- **P09/P37 预留**：新生成的 env 会包含 32 字节随机 `SECURITY_ENCRYPTION_KEY`（64 位 hex）和 `INTERNAL_SESSION_IDLE_HOURS=0.5`；既有私有 env 会在 `up/status/env` 时原地补齐这两个值（不轮换其他密钥、不打印）。旧镜像不读取它们；**P09 回归前必须重建**。
- **P02.2 期间工作树变化**：`6ee3c81` 之后，工作树出现了其他成员尚未提交的 P03/P09 改动及迁移 010–014。P02.2 栈保持旧镜像 `6ee3c81`（001–009），未重建。此时 `qa-stack.sh status` 会明确列出 `pending migrations: 010_... 014_...` 并返回失败，这是预期的“镜像落后于当前源码”。待 Lead 提交/集成后执行 `up` 重建并完成 010–014 迁移。
- 若 `up` 检测到源码未提交，会打印 `WARNING: building uncommitted worktree changes`，镜像 tag 带 `-dirty`；不要把 `-dirty` 构建当作可验收基线。
- 旧栈迁移后不要降级。不要执行任何 `down -v`、`volume rm`、`docker system prune --volumes`。
- 私有 env 丢失后旧卷无法安全接管（脚本会拒绝未知卷）；请保留 `.env.v1-qa-akdv1-p022-qa` 与 `.env.v1-qa-akdv1-p022-qa-testpg` 的 0600 副本。

## 3. 随机账户与 Real Playwright

```sh
# 每次新建一套随机 admin/sales/business_admin/客户公司/订单公司并运行 Playwright
scripts/v1/qa-e2e.sh [spec 文件或 Playwright 参数...]

# 只开户供人工浏览器登录，不跑测试（推荐人工验收前执行）
scripts/v1/qa-e2e.sh --seed-only
```

- 账户：`E2E Admin`、`E2E Sales`、`E2E Business Admin`（规格断言依赖 `E2E Sales` 名称）；桌面客户、移动客户、订单公司 A/B、移动订单公司 A/B，并为订单 A 授予 buyer confirmation 权限。
- 凭据只写入 `.env.v1-qa-akdv1-p022-qa.accounts`（0600），终端只打印用户名/公司代码/文件位置。该文件是 shell-safe 单引号格式，可 `set -a; . .env...accounts` 供脚本使用；**不要提交、粘贴或截图**。
- 每次 `qa-e2e.sh` 都新建账户，避免改密/授权/购物车/订单状态跨轮污染。账户与合成产品/订单只增不删。
- 规格会改密：`real-catalog` 把桌面/移动客户初始密码改为 `CustomerPass123!Strong`；`real-orders`/`real-order-confirmation` 把订单 A/B 改为 `OrderCustomerPass123!Strong`。人工登录请在运行 E2E **之前**用 `--seed-only` 另开一套账户。
- Playwright 配置：`playwright.real.config.ts`，`testDir=./tests/e2e-real`，`workers=1`，项目 `real-desktop-1440`、`real-mobile-390`、`real-mobile-430`（仅 `warehouse-registration.spec.ts`）。`qa-e2e.sh` 负责注入全部 `REAL_E2E_*` 环境变量；`REAL_E2E_SCREENSHOTS` 仅在需要写 `docs/ui-review/` 时设为 `1`。
- 每次 Playwright 启动会清理 `test-results/`；需要留证时把日志/trace 复制到 `/tmp` 或报告引用路径，不要依赖被清理的旧 trace。
- P02.2 新增：
  - `tests/e2e-real/real-p022-i18n.spec.ts`：登录页设备语言与错误翻译；账户级语言持久化/重登/同企业账户隔离；预览不写偏好（审计证据）；四语言目录/购物车/订单/账户空态；购物车行、数量、配送方式与 USD 分在切换语言时保持。
  - `tests/e2e-real/real-p022-gaps.spec.ts`：已知 P02.2 缺陷的 `test.fail` 复现（订单页标题、西语筛选词、购物车可用量、日历 Cancel、登录前设备偏好）。`test.fail` 用例在缺陷存在时失败但按“预期失败”计为通过；缺陷修复后会变成“意外通过”并让套件失败，需移除标注。
  - 共用辅助：`tests/e2e-real/p022Support.ts`；新规格通过 admin API 自建公司与账户，不依赖种子客户或全局产品/订单数量。

### P09 2FA 后续影响（尚未落地到当前栈）

当前 P02.2 Real 栈仍是密码登录（`6ee3c81`）。P09 合并后，内部账户首次登录需真实 TOTP 绑定（`real-auth-mfa-enroll`）、后续登录需 TOTP 挑战（`real-auth-mfa-challenge`），再进入首登改密提醒/工作台；客户未开启 2FA 时流程不变（见 frontend-ops 契约：`mfa-code-input`、`mfa-verify-submit`、`mfa-enroll-secret`、`mfa-enroll-otpauth-uri`、`mfa-enroll-code-input`、`recovery-codes-panel` 等）。届时需同步更新：`scripts/real-auth-e2e.sh`、`tests/e2e-real/*` 的 `signIn`/`openInternalTab` 路径、`scripts/v1/uat.py`、`scripts/v1/test_uat.py`；TOTP 计算工具由 backend-ops 提供（计划 `scripts/v1/totp.mjs`），不得使用固定码或测试后门。**P09 回归前必须重建 `akdv1-p022-qa`**，并只在新项目/新 env 上做 RC 验收，不修改 8088 既有 env。

## 4. 破坏性 API 集成测试库

```sh
scripts/v1/qa-testdb.sh ensure   # 启动并校验 127.0.0.1:55491 的 aoking_direct_test
scripts/v1/qa-testdb.sh run      # 以 NODE_ENV=test TEST_DATABASE_DESTRUCTIVE=yes 运行 npm run api:test:db
scripts/v1/qa-testdb.sh env      # 打印 0600 URL 文件位置
scripts/v1/qa-testdb.sh stop     # 停止测试 PG，保留卷
```

- `aoking_test` 需要 `CREATEROLE`/`CREATEDB` 与库 owner 权限（套件会创建/删除每用例 runtime role 并重置 `public` schema）。为与 Real 栈 DB 彻底隔离，测试库放在**独立 PG 容器/卷/端口 55491**，而不是 Real 栈的 55490；不要把它指向 `akdv1_p022_qa`、8087、8088 或 55489。
- 套件只重置自己的 `aoking_direct_test` schema；脚本不删库、不删卷、不删角色。
- 2026-12-15 在当前未提交的 P03/P09 工作树上实跑（非 P02.2 基线，含架构师 010–014 迁移）：8 文件 **141/142 通过**；唯一失败 `apps/api/tests/integration/catalogInventory.test.ts:887`（`business_admin` 访问媒体 URL 预期 403，实际 200）已由 Lead 定位为 010 授予 `business_admin` `catalog.read` 后的预期旧断言，内部媒体只读应为 200；backend-core 正在更新该断言（保留预览范围/跨公司/客户 403 断言），集成后复跑，不作为未解决缺陷。P02.2 提交 `6ee3c81` 自身的历史 PG 记录以 `TEST_REPORT.md` 为准。
- 该库可供 P03–P40 的 `api:test:db` 回归直接复用；若后续迁移编号继续增加，套件与 `db.test.ts` 需同步更新期望列表。

## 5. 给 P03–P40 的使用建议

1. Lead 合并某阶段后先 `scripts/v1/qa-stack.sh up` 重建（确认新迁移被应用、`status` 通过），再跑回归；不要用进行中的 `-dirty` 构建作为验收证据。
2. Real E2E 新规格放 `tests/e2e-real/`，优先复用 `p022Support.ts` 的自建公司/账户模式；需要订单/库存时显式构造并断言自己的数据，不断言全局计数。桌面 1440 与移动 390 都跑；`real-mobile-430` 仅用于仓库注册。
3. 内部用户登录在 P09 之后改为真实 TOTP；客户 E2E 保持现有流程。先与 backend-ops/frontend-ops 对齐接口与 testid，再批量改 `signIn` 助手。
4. 已知缺陷用 `test.fail(true, '文件:行 说明')` 跟踪；修复后 Playwright 会报“意外通过”，届时移除标注并复跑。不要弱化既有断言。
5. 每阶段收尾：`qa-stack.sh status`、`qa-e2e.sh`（全量或指定 spec）、`qa-testdb.sh run`，把命令、通过/失败/skip、数据库/迁移版本、缺陷（文件/行）追加到 `TEST_REPORT.md`。不修改 `TEST_REPORT.md` 历史章节。
6. 资源保留：`stop` 只停容器；卷、镜像、随机账户、合成数据均保留。若需全新库，另建新 project/端口/卷，不要删除或覆盖现有卷；资源吃紧时先与 Lead 确认。

## 6. 2026-12-15 P02.2 收尾快照

- Real QA 栈运行中：镜像 `6ee3c81`，迁移 001–009，Web `http://127.0.0.1:18090`，PG `127.0.0.1:55490`；容器/卷保留，未停止。
- 测试 PG 运行中：`127.0.0.1:55491`，`aoking_direct_test`，卷保留。
- 私有文件：`.env.v1-qa-akdv1-p022-qa`、`.env.v1-qa-akdv1-p022-qa.accounts`、`.env.v1-qa-akdv1-p022-qa-testpg`（均 0600）。
- 当前工作树 HEAD `6ee3c81`，含其他成员未提交的 P03/P09 改动与迁移 010–014；Real 栈尚未应用 010–014，P09 需重建。
- 最近一次全量 Real Playwright 与 P02.2 结果见 `TEST_REPORT.md` 的 P02.2 章节。

## 7. 2026-12-15 集成回归（39d6785）补充

- **构建快照**：为不混入未提交 WIP，QA 用 clean git worktree（`.qa-32bea53-run`，detached `39d6785`）构建；镜像 `akdv1-p022-qa-{web,api,migrate}:39d6785`，源码 HEAD `39d6785 (clean)`。原 P02.2 的 `akdv1-p022-qa` 容器已用 `docker compose down`（不带 `-v`）重建，**卷保留**并原地升级：`migrate` 输出 5 applied / 9 skipped，`schema_migrations` 与 14 个 SQL 校验一致。
- **本机 HTTP 与 P37 Cookie 守卫**：`39d6785` 的 `apps/api/src/config/env.ts:95-96` 在 `NODE_ENV=production` 时拒绝 `COOKIE_SECURE=false`，而本机 QA/UAT 是 `127.0.0.1` HTTP。QA 在 `scripts/v1/qa.compose.yml` 仅对 api 覆盖 `NODE_ENV: development`（仍强制 `SECURITY_ENCRYPTION_KEY`、真实 TOTP、Real 构建）；基础 compose 与 `deploy/docker-compose.production.yml` 保持 `NODE_ENV=production`+`COOKIE_SECURE=true`（生产 preflight/CI 守卫不变）。**新 UAT 栈**（`scripts/v1/uat.py` 的 production + `COOKIE_SECURE=false`，`uat.compose.yml` 不在 QA 写域）会遇到同一启动失败，需 Lead 在 UAT compose/脚本明确本地 HTTP 模式或改用 HTTPS；8088 旧栈/旧 env 未动。
- **P09 真实 2FA E2E**：`qa-e2e.sh` 种子用真实 `/api/auth/mfa/enroll/start` → TOTP → `enroll/verify` 注册 admin/sales/business_admin，写入 0600 `QA_MFA_STATE_FILE`（由 `TMPDIR` 下的 `akdv1-qa-akdv1-p022-qa-mfa-state.json` 承载，路径随环境写入 0600 accounts 文件）；另建未绑定的 `REAL_E2E_FRESH_ADMIN_*`（must-change）供 `real-p09-mfa.spec.ts` 走首次绑定/恢复码/重放/恢复码复用拒绝。`internalAuth.ts` 统一处理 `mfa-enroll`/`mfa-challenge`/`recovery-codes` 与首登提醒；`mfaState.ts` 按服务端严格单调防重放 + ±1 窗口自动选择下一步/等待下一 30s 窗口。种子还输出 `REAL_E2E_ADMIN_COOKIE/CSRF` 供 P02.2 夹具复用真实 admin 会话，减少 TOTP 消耗。
- **登录错误口径**：`RealAuthGate` 对含 `@` 的内部式用户名显示英/中双语错误；客户式用户名（如 `AK000000Z`）按所选客户语言显示。`real-p022-i18n.spec.ts` 已用客户式用户名断言法语错误。
- **发布夹具**：P04/P06 要求主图 + 每个 active SKU 绑图。E2E 适配：`real-catalog` 两个 SKU 分别绑图（SKU1→image2、SKU2→image1），相册选色改为切图断言（不再期待 `No colour-specific image`）；`real-orders` 单 SKU 绑图；`real-customers`/`real-order-confirmation` 直接 API 夹具在 SKU 创建时传 `imageId`。PRIMARY 文本断言改为 `{ exact: true }`，避免匹配新增 `PublishChecklist` 的 `primary image` 文案。
- **P02.2 收口**：`real-p022-gaps.spec.ts` 中 5 个已修缺陷已移除 `test.fail` 并作为普通回归（标题、西语标签、购物车可用量、日历 Cancel、登录前设备语言）；新增 1 个 `test.fail` 复现剩余缺口：`CartView.tsx:570` 确认弹窗仍为 `reference total`/`1 lignes`（期望 `Total indicatif`）。客户侧枚举断言改用 `[data-plan-status]`/`[data-reservation-status]` 等锚点；内部 `PENDING` 原始状态断言保留。
- **测试库**：`scripts/v1/qa-testdb.sh run`（55491，`aoking_direct_test`/`aoking_test`，独立卷）在 `39d6785` 上 **16 文件 / 194 测试全通过**（含 p09Security、p10Rbac、p11Orders、finance、catalogV1、pricingV1、notifications 等）；测试 PG 卷保留，未删库删卷。
- **未运行/门禁**：`test_uat.py --docker`（不触碰 8088；需新 UAT 项目 + 上述 Cookie 模式裁决）；移动端 2FA 独立绑定流程（每个种子仅 1 个 fresh 内部账户，`real-p09-mfa` 仅 desktop 1440，移动端登录/挑战/绑定布局沿用同 testid 契约）；真实设备/读屏器、真实企业微信/邮件/WS、异地备份、目标服务器压测、生产部署与 Owner 验收。

## 8. 2026-12-16 RC1 集成（3ec8c35 → be65b07 → 2dff901）与独立 RC 栈

- **快照**：`02d118a`（全量 53 项 41/12/0 基线）→ `3ec8c35`（15 迁移/P15-P13/客户 UI，定向回归）→ `be65b07`（P11 代操作/PDF/P23 修复/P30–P35 后端与 app.ts mounts，维护模式/审核导出/quick-order 实测）→ `2dff901`（ui-ux 滚动修复 + 密码生成器加固；**当前 QA/RC 栈**）。QA clean worktree `.qa-32bea53-run`、RC clean worktree `.qa-rc-0fc04f4` 均固定在 `2dff901`；镜像 tag `2dff901`；`migrate` 在保留卷上从 14→15 成功（历史 5 applied / 9 skipped 同理），`status` 校验 **15 迁移**、health/ready/匿名 401/Real bundle 全过。
- **QA 栈**：project `akdv1-p022-qa`；Web `127.0.0.1:18090`；PG `127.0.0.1:55490`；DB `akdv1_p022_qa`；卷保留。**RC 栈**：project `akdv1-v1-rc`；Web `127.0.0.1:8090`（`8089` 已被 `akd-integrated-a-uat-web-1` 占用，未停止/未触碰它）；PG `127.0.0.1:55492`；DB `akdv1_v1_rc`；owner `akdv1_rc_owner` / runtime `akdv1_rc_runtime`；独立卷 `akdv1-v1-rc_{postgres,media}_data`；env `.env.v1-rc` / `.env.v1-rc.accounts`（0600，位于 RC worktree）。QA/RC 与 test-kit（`akdv1-testkit-v2`、18092/55493）互不冲突；8087/8088/18889/55489/55490/55491 业务数据未动。
- **脚本**：`scripts/v1/rc-stack.sh`（RC profile 包装 `qa-stack.sh`）、`scripts/v1/rc-e2e.sh`（RC profile 包装 `qa-e2e.sh`）、`scripts/v1/rc.compose.yml`（独立 project 标签/端口/NODE_ENV=development）；`qa-stack.sh`/`qa-e2e.sh` 仅做 `QA_STACK_*` 参数化，默认 QA 行为不变；clean worktree 通过 `node_modules` 软链复用依赖。`rc-stack.sh up|status|stop|env` 与 `rc-e2e.sh [--seed-only|specs]` 均已实际运行。**未提交**（与 QA 新 spec 一起由 Lead 提交）。
- **本机 HTTP 与 P37**：QA/RC 的 api 由 `qa.compose.yml`/`rc.compose.yml` 覆盖 `NODE_ENV=development`（`COOKIE_SECURE=false`）；基础/生产 overlay 仍 `NODE_ENV=production`+`COOKIE_SECURE=true`，`verify-compose.sh`/`test-smoke-isolation.sh`/CI docker-smoke 验证生产门禁；UAT 旧栈/`uat.compose.yml` 未改。
- **P23 导出缺陷与修复**：runtime 角色无 `report_exports.params` UPDATE → 导出完成 UPDATE 失败（500 `export_generation_failed`，CSV 已写但行 failed）；`be65b07` 起改为不 UPDATE `params`、fileName 由 report_type/format/id 推导。QA `2dff901` 复测：CSV UI 创建+下载、XLSX API 创建 201→completed→`PK` 字节下载、销售读取/下载 403；PG `p30P35` 覆盖所有权/过期；`real-v1-ops-finance` 6/6。
- **滚动回归**：`CustomerTierProgressPanel` 卸载/重挂载导致 mobile 返回目录 scrollY 64→0；ui-ux `2dff901` 以目录快照+同步 ready+loading 最小高度修复；QA `real-catalog` desktop 15.2s/mobile 35.4s 通过（严格 ±1）。
- **P11/P15/P30–P35 后端与测试**：`be65b07`/`2dff901` 具备 P11 代操作、P13 生命周期、真实 PDF/模板、售后通知、异常/损失、P30 analytics、P31 targets/followups、P32 quick-order、P33/P34 适配器/告警、P35 维护模式/阈值/审计导出与 app.ts 挂载；新增 PG `p11AdminProxy`/`p11Orders`/`p13TierLifecycle`/`p15PricingChain`/`p24P26DocumentsPdf`/`p28AfterSalesNotify`/`p29AnomaliesConcurrency`/`p30P35`/`p23RuntimeExport` 等；E2E `real-v1-proxy-approvals` 通过（banner/badge/无买方接受/审批页）；维护模式 503/豁免/恢复、审计导出、quick-order API 实测通过。**P30/P31/P32/P35 前端 UI 在 `2dff901` 仍未提交**（frontend-ops WIP 已交 testid 清单，待下一 SHA 验证；当前按 NOT_IMPLEMENTED/NOT_RUN）。
- **测试结果（`2dff901` clean）**：`npm run lint` 通过；`npm test` 66 passed/5 skipped 文件、877 passed/27 skipped（904 tests）；`npm run api:test` 19 文件/432；`qa-testdb.sh run` 重跑 **24 文件/226 tests 全过**（首轮 `p23RuntimeExport` 夹具 flake：单独 4/4、重跑通过，已报 owner）；全量 Real E2E 与 RC 定向结果见 `RC_TEST_REPORT.md`/`TEST_REPORT.md`。
- **CI**：`0fc04f4` PR `49809797527` + push `49809780177` 4 job success → 8/8；`06f4ffd` real-catalog-e2e 1 失败（gaps 10 vs 12 PCS，已修）；`be65b07` real-e2e 随机密码命中政策词 flake；`2dff901` 加固密码生成器并重跑中。
- **门禁/未运行**：同 `RC_TEST_REPORT.md` §6：真实企业微信/WS/SMTP、生产部署/HTTPS/Secure 实网、异地加密备份/PITR/15 迁移后 restore-drill、目标服务器 2vCPU/4GB 容量、真实设备 Safari/Chrome/读屏器/减动画、Owner 真实样本 UAT/试运行、Test Kit v2、UAT 旧栈 `test_uat.py --docker`；以及浏览器未深跑的财务核销/退款 step-up、履约出库/装箱/PDF/物流/签收、售后/更正审批执行、BELOW_FLOOR 审批、逻辑删除 step-up 执行（PG+组件+API 覆盖）。

### 8.1 收尾补充（`2dff901`，07:20 PT）

- **全量核心 Real E2E（81 项）**：**56 passed / 25 skipped / 0 failed（23.3m）**；桌面 40 项全过（含新页面 14 项：catalog-ops 4、pricing 3、ops-finance 6、proxy 1），移动 390 既有回归全过（`real-catalog` 滚动修复、`real-p022-gaps` 6/6、`real-orders`、`real-order-confirmation`），mobile-430 仓库注册通过；25 skip = 既有视口/设计 skip 11 + 桌面专用新 spec 在 mobile 的 14 个视口 skip。
- **RC 定向验收（`2dff901`）**：**21 passed / 0 failed / 0 skipped（8.1m）**；RC 栈 8090/55492/`akdv1_v1_rc`；负载 9,485 请求/0 错误、p50 4.62ms/p95 77.5ms/p99 82.89ms。
- **15 迁移恢复演练**：QA `2dff901` dump（1.8M）+ 媒体 tar（127 文件 sha256 manifest）→ `restore-drill.sh` **PASS**：15 迁移、146 表、45 订单、5096 审计、RTO **2.00s**、best-effort RPO 22s；真实异地/PITR/生产演练仍 Owner 门禁。
- **G-07 阻断项**：QA 用 `information_schema.column_privileges` 复核 `akdv1_qa_runtime` 仍缺 5 项权限（`v1_action_idempotency` UPDATE、`document_required_rules` DELETE、`packing_cartons` DELETE、`order_reservation_lines` UPDATE、`inventory_correction_requests` INSERT `status`）；`RC_TEST_REPORT.md` AT26/28/29/30/31 改 FAIL（真实 runtime 路径），AT 汇总 37 PASS / 9 FAIL / 4 NOT_RUN；修复后需真实 runtime API 复验。
- **工具修复**：`qa-stack.sh` 的容器归属标签检查由硬编码 `com.aoking.direct.qa` 改为 `$LABEL_KEY`（RC profile `com.aoking.direct.rc`），`rc-stack.sh status` 恢复通过；QA 默认不变。临时 `__probe-*.spec.ts` 已删除；未执行的 P30–P35 UI spec 暂存 `/tmp/akdv1-next-sha-analytics-ops-ui.spec.ts`（frontend-ops UI 提交后移回并跑）。
- **工作树待提交（QA）**：`scripts/v1/rc-stack.sh`、`rc-e2e.sh`、`rc.compose.yml`；`scripts/v1/qa-stack.sh`、`qa-e2e.sh`（profile 参数化 + label 修复）；`tests/e2e-real/real-v1-catalog-ops.spec.ts`、`real-v1-pricing.spec.ts`、`real-v1-ops-finance.spec.ts`、`real-v1-proxy-approvals.spec.ts`、`v1Support.ts`；`docs/v1/RC_TEST_REPORT.md`（新）、`docs/v1/TEST_REPORT.md`、`docs/v1/TEST_ENV.md`。其他成员 WIP（frontend-ops/frontend-finance/TestKit 等）未纳入 QA 提交清单。


### 8.2 最终候选 f7c8b5f / c63dcc7（2026-12-16）

- **栈**：QA `.qa-32bea53-run` @**f7c8b5f**（18090/55490，16 迁移）；RC `.qa-rc-0fc04f4` @**c63dcc7**（8090/55492，16 迁移）；均 healthy、卷保留；`qa-e2e.sh`/`rc-e2e.sh` 已随 f7c8b5f 提交。**不要在 QA E2E 运行期间从同一 worktree 并发跑其他 Playwright**（会清空 `test-results` 导致 `browserContext.close ENOENT`；本轮曾因此误报 ops 3 项，重跑 6/6 通过）。
- **证据**：PG 24/226、security 12/65、G-07 runtime API（doc-rules PUT 200；correction 201/approve 200/replay 200/execute 200，on_hand 30→31；列权限已授予）、G-24（f7c8b5f 发现死信→c63dcc7 修复；RC worker delivered 1/1、无 dead_letter、notifications 12）、RBAC roles grant/revoke 200/200、`real-v1-analytics-ops-ui` 3/3、`real-v1-ops-finance` 6/6；`2dff901` 全量 56/25/0（81 项）作为既有回归基线。详见 `RC_TEST_REPORT.md`/`TEST_REPORT.md`。
- **残留/门禁**：AT48 目标容量、AT49 真机+最终 CI、AT39/40 外部通道、AT47 归档/隐私删除、AT50 Owner 试运行；QA 未逐端跑 dispatch/装箱/PDF/物流/签收/异常/更正与 BELOW_FLOOR 浏览器链（PG runtime + Architect 42/42）；旧 `PRICING_FLOOR_CHANGED` 2 行历史死信；Test Kit v2 在 015/016 栈复跑待做。


### 8.3 最终候选 bf53b7a（F6，2026-12-16）

- **QA 栈**：`.qa-32bea53-run` @**bf53b7a**（18090/55490，镜像 `bf53b7a`，**16 迁移**校验一致，healthy）；**RC 栈**仍为 `c63dcc7`（8090/55492，16 迁移；F6 后未重建）。
- **F6**：`2dff901`/`f7c8b5f` 未修；`bf53b7a` 修复 `service.ts` all_done 谓词（`COALESCE(effective,0)`）。QA 定向 PG `p24P29Fulfillment`+`p24P26DocumentsPdf`+`p29AnomaliesConcurrency` **3 文件/6 tests 通过**；真实 runtime 两仓分次出库探针因 QA 栈无“已核销+两仓 ACTIVE 预留”fixture **NOT_RUN**（建议下一轮补，先 A 仓仍 CONFIRMED/PARTIALLY_DISPATCHED，再 B 仓 SHIPPED/EXHAUSTED）。
- **待办**：`bf53b7a` 全量 E2E 未重跑（时间盒；`f7c8b5f` 定向 UI 3/3+ops 6/6、`2dff901` 全量 56/25/0 为最近全量）；16 迁移后 restore-drill 未重跑；RC 重建至 `bf53b7a`；见 `RC_TEST_REPORT.md` §5.7/§6。
