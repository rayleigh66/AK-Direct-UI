# 本地验证报告

## M00 基线 aa71e73

macOS，Node 22.22.3，npm 10.9.8，PostgreSQL 16.4。npm ci 按锁文件安装 261 包。npm run lint、api:lint、build、verify:assets、api:build 通过，api:test 30/30。npm test 首轮 180/181，pricingIntegrity.test.tsx 的活动价格校验使用当前日期，超过样例截止日后不再触发异常，需固定样例时点并增加过期边界断言。该用例针对演示逻辑。

隔离集成 npm run api:test:db 8 个文件 138/138 通过。独立 Real 构建与启动、scripts/real-auth-e2e.sh 22 通过，9 跳过（桌面与移动专用用例由项目条件互斥，admin-shell 3、customers 5、round2 1），0 失败。测试账户仅为本次隔离生成。可复查 scripts/real-auth-e2e.sh、playwright.real.config.ts 与对应 spec。无真实设备结论。

修复 f3a745c 后 npm test 182/182。补充四个边界日期，使用样例有效期内的固定时点保留原非法单价断言。

## 4B-06 历史补丁首轮 562397d

- 同基线环境。npm run lint、api:lint、build、verify:assets、api:build 全通过，api:test 30/30，npm test 182/182。
- 隔离测试数据从 007 pg_dump 自定义格式导出并经 pg_restore -l 读取目录。Real 上升级到 008，ready 正常，独立 Docker Real Playwright 22 通过、9 条按 viewport 条件跳过。覆盖 P01 列数、筛选、图片和订购抽屉，P01.1 角标与 Logo，P02 只读预览，P02.1 跳过、刷新、重登和设置改密。详见 real-catalog.spec.ts、real-orders.spec.ts。未进行生产恢复或真实设备验收。
- npm run api:test:db 138 通过、2 失败。passwordConcurrency.test.ts 的客户和内部用例仍要求初始密码访问 /api/companies 必须 403，实际为 200。R08-Q02 明确允许按权限访问，修正过时断言并新增越权 403、双会话并发跳过仅一次审计、无 CSRF 拒绝、密码哈希不变和改密后标记验证。

## 4B-06 修复回归 74ad58c

同一环境重新执行前述 7 项 npm 检查均通过（单测 182/182，API 单测子集 30/30）。PG 8 文件 141/141，0 跳过。Docker Real 更新重启并复用合成数据，22 通过、同上 9 条按视口跳过，0 失败。未使用默认项目或 8087。

| 任务 | 输入和实际结果 | 边界 |
|---|---|---|
| P01 · AT08 | 6e5f8b2 在 real-catalog.spec.ts 增加 768 三列、放大、Esc 及焦点返回、移动触摸事件，保留 1440/1200/390、轮播、选色、下单、筛选和返回测试，通过 | Chromium 触摸模拟，待真机及减动效补验 |
| P01.1 · AT-UX-01 | real-catalog、real-orders、round2Ui 校验 SKU 行与 PCS、Logo 导航，测试通过 | 仍须后续客户界面回归 |
| P02 · U08、AT17、AT44 | 74ad58c 增加 preview、筛选及图片请求实时授权检查；catalogInventory.test.ts 验证两企业投影、无权角色、禁用品牌与购物车限制，通过 | P10 专用授权及 P13–15 价格未完成 |
| P02.1 · AT-AUTH-01 | f7ed4b7 改密并发、跨会话提醒审计，authRbac.test.ts 与 Real 重新登录、旧会话失效，均通过 | 内部强制 2FA、密码与 idle 策略待 P09，组合验收未关闭 |

UAT 工具初验基于 562397d 加 scripts/v1，构建指纹 b5e6e1937b1dc40f57e1，隔离项目 aoking-direct-v1-uat-check-12afaa0c。python3 -B scripts/v1/test_uat.py 5/5、追加 --docker 退出 0。测试 8088、Real、001–008 校验、独立 Cookie、CSRF、一次开户、真实登录、提醒跳过、重启后保持、拒绝二次开户。测试容器已停止，卷保留。此结果不包含后续提交。

## P02.2 隔离 Real 栈真实浏览器回归（2026-12-15，QA）

本节只追加 P02.2 实测，不修改以上历史记录。测试资源为 QA 新建的独立项目 `akdv1-p022-qa`（Web `127.0.0.1:18090`、PG `127.0.0.1:55490`、独立卷）与破坏性测试库项目 `akdv1-p022-qa-testpg`（`127.0.0.1:55491`）。未停止/重建/覆盖 8087、8088、18889、55489 及任何既有卷；未使用真实业务数据；未改业务源码；未 commit/push。环境与复用说明见 [TEST_ENV.md](TEST_ENV.md)。

### 环境与源码

- macOS，Node v22.22.3，npm 10.9.8，Playwright 1.64.1，Docker Desktop / Compose 2.40.3，`postgres:16.4-alpine`；工作区 `/Users/hermes/Desktop/work/aoking-v1/AK-Direct-UI`，分支 `feat/aoking-direct-v1-complete`。
- 任务基线 `9174d31`；准备期间 Lead 追加 `6ee3c81`（仅 `apps/api/tests/integration/authRbac.test.ts` 3 行清理，无 `src/` 或迁移变化）。实际构建镜像 tag `6ee3c81`：`akdv1-p022-qa-{web,api,migrate}:6ee3c81`。
- Real 栈：`db`/`api`/`web` healthy，`migrate` exited 0；迁移 001–009 与 `apps/api/migrations/*.sql` SHA-256 逐文件一致；`/api/health`、`/api/ready` 正常；匿名 `/api/auth/session` 401；Web bundle 含 `real-auth-login`（`VITE_REAL_AUTH=true`）。
- 随机凭据只写入 0600 的 `.env.v1-qa-akdv1-p022-qa`、`.env.v1-qa-akdv1-p022-qa.accounts` 与 `.env.v1-qa-akdv1-p022-qa-testpg`，本报告不记录密码/密钥。
- **P02.2 完成后工作树变化**：其他成员尚未提交的 P03/P09 改动与迁移 010–014 已出现在共享工作树；P02.2 栈保持旧镜像 `6ee3c81`（001–009），未重建。`qa-stack.sh status` 现在会列出 `pending migrations: 010…014`；P09/RC 回归前需重建并应用新迁移。
- QA 期间对 8087/8088/18889/55489 未做任何操作；未删除卷。新增测试文件：`tests/e2e-real/p022Support.ts`、`tests/e2e-real/real-p022-i18n.spec.ts`、`tests/e2e-real/real-p022-gaps.spec.ts`；新增脚本：`scripts/v1/qa-stack.sh`、`qa-e2e.sh`、`qa-testdb.sh`、`qa.compose.yml`、`qa-testpg.compose.yml`。

### 实际命令与结果

| 命令 | 实际结果 |
|---|---|
| `scripts/v1/qa-stack.sh up` | 构建 `6ee3c81` 并启动；db/api/web healthy，migrate exit 0，迁移 001–009 checksums 匹配，端口 127.0.0.1:18090/55490，health/ready/401/Real bundle 全部通过 |
| `scripts/v1/qa-e2e.sh tests/e2e-real/real-catalog.spec.ts tests/e2e-real/real-orders.spec.ts` | **4 通过、0 失败、0 跳过**（desktop 1440 + mobile 390，30.2s） |
| `scripts/v1/qa-e2e.sh`（新增 P02.2 用例前） | **22 通过、9 视口跳过、0 失败**（1.2m），与历史 22/9 基线一致 |
| `scripts/v1/qa-e2e.sh tests/e2e-real/real-p022-i18n.spec.ts` | **8 通过、0 失败、0 跳过**（4 用例 × 2 视口，10.2s） |
| `scripts/v1/qa-e2e.sh tests/e2e-real/real-p022-gaps.spec.ts` | **10 项预期失败**（5 缺陷复现 × 2 视口，`test.fail`，46.7s；列表显示 ✘、汇总按预期失败计为通过，exit 0）；失败原因逐项核对为下述缺陷 |
| `scripts/v1/qa-e2e.sh`（最终全量，含新增） | **49 项：40 通过 + 9 视口跳过 + 0 非预期失败**（2.1m）。其中 10 行 ✘ 为 `real-p022-gaps.spec.ts` 的 `test.fail` 预期失败；9 跳过为桌面/移动互斥用例（admin-shell 3、customers 5、round2-admin 1） |
| `npm run lint` | 通过（含新增 `tests/e2e-real/p022Support.ts`、`real-p022-i18n.spec.ts`、`real-p022-gaps.spec.ts`） |
| `scripts/v1/qa-testdb.sh ensure` / `run` | 独立测试 PG `127.0.0.1:55491`（`aoking_direct_test`/`aoking_test`）建立并可用；在当前含未提交 P03/P09 与 010–014 的工作树上跑 `api:test:db`：**141/142 通过**，唯一失败 `catalogInventory.test.ts:887` 经 Lead 确认为 010 授予 `business_admin` `catalog.read` 后的预期旧断言（内部媒体只读应为 200），由 backend-core 更新，不列为未解决缺陷；该次非 P02.2 基线，集成后复跑 |

说明：开发过程中出现过的 2 次测试夹具问题已修正且非业务缺陷——`qa-e2e.sh` 初始把销售员姓名设为 `QA Sales` 而既有规格断言 `E2E Sales`；`p022Support.ts` 初始断言创建公司/子账户返回 200（实际 201）。另 `qa-stack.sh`/`qa-testdb.sh` 的端口/项目/工作目录归属校验已调整，均未改动既有项目。

### 真实浏览器覆盖（通过项）

- **账户语言持久化与隔离**：登录页选 `es` 后刷新仍为 `es`；法语下错误密码显示 `Identifiant ou mot de passe incorrect.`；客户 A 桌面/移动切换 `zh-CN→es→fr` 后刷新、退出再登录均恢复 `fr`；同企业第二个账户 B 首次登录为 `en`，选择 `es` 不影响 A；`customer_users.preferred_locale` 与 `audit_logs(LANGUAGE_CHANGED)` 均按账户/客户 actor 记录（目标用例首轮后 A=`en`、B=`NULL`，`LANGUAGE_CHANGED` 32 条）。`preferred_locale` 为 `NULL` 的账户登录默认英文。
- **四语言界面（已覆盖范围）**：en/zh-CN/es/fr 下登录页标题与按钮、错误提示、顶部 tab（商品目录/购物车/订单/账户设置）、目录标题/空态/筛选（品牌、系列）、购物车标题/空态/行/合计/提交按钮、订单空态、账户设置与改密表单；检查 `undefined`/`NaN`/`[object Object]` 无出现。目录产品标题/描述按已有中文资料显示中文，否则英文回退（如 `Ordinary buyer...` 描述保持英文），公司名/代码/SKU 不翻译。
- **管理员只读预览**：`real-catalog` 桌面/移动验证预览只读提示、加购禁用、无购物车角标；新增用例在预览中切换 `zh-CN`/`es`，预览目录文案随预览语言变化，但客户 A/B 的 `LANGUAGE_CHANGED` 审计条数与 actor 不变、重新登录后 A 仍 `fr`/B 仍 `es`、A 购物车仍为空、内部 shell 无 `cart-badge`。**预览不写客户偏好与购物车：已验证**。
- **购物车/订单状态保留**：`real-orders` 桌面/移动在法语下保留国家（`USA — États-Unis`）、ISO 日期 `data-value`、法语日期显示/月历、Sea/Air 选择、购物车数量 12、订单草稿；`real-catalog` 四语言切换保留搜索词，抽屉关闭/返回保留筛选与滚动；新增用例验证 en/fr/es/zh-CN 切换时购物车 SKU、数量 12、Air 方式与 USD 合计保持不变（en `$504.00`；fr/es `504,00 USD`；zh-CN `USD 504.00`），API 购物车数量仍为 12。`real-orders` 另验证内部订单状态 `Pending confirmation` ↔ `待确认`、取消状态、订单号 `OD-YYYYMMDD-NNNN` 与 `$504.00`。
- **日期/国家控件**：非法国家 `ZZZ` 被拒绝且清空；失焦/提交后不静默复用；有效 USA 与日期跨刷新保留；日历键盘/清除/重选；fr/es/zh-CN 月历、Today、对话框 aria-label 本地化（`Cancel` 例外见缺陷 3）。
- **无障碍/移动**：既有 390 视口、抽屉宽度、横向溢出与触摸滑动断言保持通过；数量/日历/购物车 aria-label 随语言变化；未做真实设备/读屏器验收。

### P02.2 缺陷与缺口

已用 `tests/e2e-real/real-p022-gaps.spec.ts` 复现的缺陷（当前 build 均真实失败，`test.fail` 标注）：
1. **客户订单页标题/副标题不翻译**：`src/real/views/OrdersView.tsx:688-698` 直接渲染 `'My company orders'` 与 `'All accounts of your company can see these orders.'`，而 `customerMessages.ts:513,518` 已有四语言译文。zh-CN/es/fr 下仍为英文。修复：改用 `text(...)`/`t(...)`。
2. **购物车可用量仍英文**：`src/real/views/CartView.tsx:435` 渲染 `{item.available} PCS available`；`customerMessages.ts:793` 的 `PCS available` 未被使用/缺少 `{count}` 占位。fr/es/zh-CN 实测仍显示 `60 PCS available`。
3. **日历 Cancel 未翻译**：`src/components/ui/EnglishDateField.tsx:344` 调用 `t('Cancel')`，但 `customerMessages.ts` 无 `Cancel` 键，fr/es/zh-CN 均回退英文 `Cancel`（月历、Today、aria-label 已翻译）。
4. **西语筛选词拼写错误**：`src/i18n/customerMessages.ts:180` 的 `"All features"` es 值为 `Todas las caractéristiques`（法语词），应为 `Todas las características`；es 目录实测可见。
5. **登录前设备语言不延续到首次登录（待产品决策）**：`src/auth/RealAuthGate.tsx:32-38,85-88` 在客户账户 `preferred_locale=NULL` 时以英文为准；登录页选 `fr` 后首次登录变为 `en`。与规格 §12“登录前可用设备级偏好，登录后按账户恢复”的衔接口径需 Lead/PM 确认是缺陷还是设计。

代码静态审计发现、尚未加入浏览器复现的缺口（建议后续一并清理）：
- `src/real/views/CartView.tsx:574` 确认弹窗 `reference total` 为硬编码英文；`:580-581` 的 `PENDING_CONFIRMATION` 提示未走 `t()`（`customerMessages.ts:888` 已有译文）；`:286,574` 用固定复数 `lines`，实测出现 `1 lignes`/`1 líneas`。
- `src/real/views/OrdersView.tsx:944,947` 直接显示方案状态/价格审批枚举；`:998` 直接显示 `acceptance.outcome` 枚举；`:1417-1429` 客户历史直接显示 `event.eventType` 与 `event.reason`；`:991`（改价被驳回）与 `:1006`（采购退回方案）缺客户译文键，回退英文。报价确认属 §12 明列范围，需补齐。
- 客户可见错误兜底缺键：`CartView.tsx:252`（`The order could not be submitted.`）、`CustomerCatalogView.tsx:112`（`The SKU could not be added to the cart.`）。
- 已有内部/外部行为不在 P02.2 范围：内部中文 UI、正式单据/邮件语言、真实设备/读屏器。

### 验收对照与结论

| 验收口径 | 结论 | 依据/缺口 |
|---|---|---|
| AT-I18N-01 四语言所有客户页面/错误/空态 + 英文回退 + 无裸键 | **部分通过** | 登录、错误提示、目录、购物车、订单空态、账户设置已真实验证 en/zh-CN/es/fr；订单页标题、购物车可用量、日历 Cancel、西语拼写等仍泄漏英文，报价确认/历史枚举未覆盖 |
| AT-I18N-02 切换/刷新/重登保留购物车与界面状态；账户隔离；预览不写偏好/购物车 | **基本通过** | 刷新/重登恢复账户语言；同企业 A/B 隔离；四语言下购物车行/数量/方式/USD、搜索、草稿保留；预览切换不写偏好、无购物车写入（审计与重登双证）；“未保存数量草稿跨语言”未单测 |
| AT-I18N-03 USD 分/SKU/订单号/时区不变；长文布局与无障碍 | **部分通过** | en/fr/es/zh-CN 金额格式与数值、SKU、数量、订单号、ISO 日期均验证不变；溢出检查沿用 en 用例，fr/es/zh 未全部做长文/溢出测量；无真实设备/读屏器 |
| 四语言是否全部真实覆盖 | **否，未全覆盖** | 核心客户路径四语言已跑；上述 5 个真实缺陷与若干静态缺口表明仍有英文泄漏和未覆盖页面（报价确认、订单详情/历史、部分错误态） |
| 预览不写偏好/购物车 | **已验证通过** | 见上；审计条数/actor 不变，A/B 偏好与 A 空购物车保持 |
| 购物车/订单状态保留 | **通过（已覆盖范围）** | 购物车行/数量/方式/USD、目录搜索、订单国家/日期/方式/数量跨语言与刷新保留；客户订单状态四语言仅代码支持，未做全语言断言（内部 EN/中文已测） |

**可复用性**：是。`scripts/v1/qa-stack.sh`（up/status/stop/env）、`qa-e2e.sh`（随机开户 + Real Playwright + `--seed-only`）、`qa-testdb.sh`（55491 独立破坏性测试库）与 `tests/e2e-real/p022Support.ts` 可直接用于 P03–P40 回归；详见 [TEST_ENV.md](TEST_ENV.md)。当前栈与卷保留运行，未删除任何资源。

**P03–P40 注意事项**：① P03/P09 合并后先重建 `akdv1-p022-qa` 并应用 010–014；② P09 内部强制 2FA（真实 TOTP/恢复码，无后门）落地后，`scripts/real-auth-e2e.sh`、`tests/e2e-real/*` 内部登录助手、`scripts/v1/uat.py`、`test_uat.py` 需按 frontend-ops/backend-ops 契约更新（当前 P02.2 栈仍为旧镜像密码登录，客户流程不变）；③ frontend-admin 已通知 P08 客户订单详情改入统一 `OrderDrawer`、新增 `media`/`product-import` tab，回归前需同步选择器；④ `catalogInventory.test.ts:887` 旧断言由 backend-core 按 010 授权更新后复跑；⑤ 四语言缺陷修复后移除 `real-p022-gaps.spec.ts` 对应 `test.fail` 并复跑。

## V1 集成基线（Lead，2026-12-15）

以下为 Lead 在共享开发树与隔离资源上实际执行的核验；不替代各任务实现者的专项测试与 QA 最终回归。

| 检查 | 环境/命令 | 实际结果 |
|---|---|---|
| 迁移 001–014 顺序执行 | 隔离 PG 16.4 容器 `akdv1-devtest`（`127.0.0.1:55433`，专用卷）；`NODE_ENV=test MIGRATION_DATABASE_URL=... npx tsx apps/api/src/db/migrate.ts` | **14 applied / 0 skipped**，`schema_version=v1.0`；重复执行 **0 applied / 14 skipped**（幂等） |
| 006→014 历史升级兼容 | `orderNumberCompatibility.test.ts`（隔离 55433） | **3/3 通过**；历史 `ODYYMMDDNNNN`、财务/预留旧数据在 010–014 后保持 |
| 迁移/漂移/readiness | `db.test.ts`（隔离 55433） | **6/6 通过**；期望 14 个迁移、`schema_version=v1.0`、drift 检测正常 |
| 运行时最小权限 | `provision-runtime-role.ts` + 独立角色 `aoking_runtime_v1`，按 V1_ARCHITECTURE §13 列级 SQL | provision **exit 0**；`audit_logs` UPDATE=false、`inventory_balances.reserved` UPDATE=false、`inventory_correction_requests.executed_at` UPDATE=false、`order_notifications.sent_at`/`order_reservations.fulfillment_locked_at` UPDATE=true、`aoking_dispatch_inventory`/`aoking_apply_inventory_correction` EXECUTE=true、PUBLIC 撤销；DELETE 仅既有 5 表 + V1 预期 9 表 |
| P37 生产 preflight | `node scripts/v1/prod-preflight.mjs` 合成强随机配置 | **通过**（不打印密钥）；缺项/占位符/非安全默认/弱 key 失败；输出 Owner 外部通道门禁 |
| P37 生产 Compose 叠加 | `docker compose -f docker-compose.yml -f deploy/docker-compose.production.yml config` | 配置有效；仅发布 80/443；`COOKIE_SECURE=true`、内部会话 0.5h/12h、`TRUST_PROXY=1`、`VITE_REAL_AUTH=true`、`VITE_DEPLOYMENT_ENV=production`、`SECURITY_ENCRYPTION_KEY` 必填 |
| P37 构建期 Real-only | `Dockerfile.web` 增加断言；`VITE_DEPLOYMENT_ENV=production` 且 `VITE_REAL_AUTH!=true` 时构建失败；SPA 另有运行期阻断页 | 静态/构建逻辑已实现；CI 已增加 production build + preflight + compose 校验步骤（待远端 CI 运行） |
| P36 加密备份 | `scripts/v1/backup-encrypted.sh --verify`，临时密钥 0600、真实 `pg_dump` + 媒体 tar | **通过**：AES-256-CBC/PBKDF2 加密、解密回读 sha256 一致、manifest 写入；未配置异地目标时仅本地并明确门禁 |
| P36 隔离恢复演练 | `scripts/v1/restore-drill.sh`（一次性 tmpfs 容器，随机端口） | **通过**：恢复 14 个迁移 / 146 张表；媒体 tar 解包 1 文件；实测 RTO 1.82s；容器清理；真实异地/PITR 仍为 Owner 门禁 |
| P02.2 继承与基线 | `npm run lint`、`npm run build`、`npm test`（26 文件 188 测试）、`npm run api:lint`、`npm run api:test`（30 测试） | 全部通过（`9174d31`/`6ee3c81`）；修复了 P02.2b 的 TypeScript 窄化错误与测试夹具未清理 sibling 账户问题 |
| P02.2 真实浏览器 | QA `akdv1-p022-qa` 隔离栈，旧镜像 `6ee3c81`，迁移 001–009 | **49 项：40 通过 + 9 视口跳过 + 0 非预期失败**；10 个 `test.fail` 复现 5 个已知缺陷；详见上方 QA 章节；AT-I18N-01/03 仍部分通过，缺陷由 task-15 修复后复测 |

说明：截至本节记录时，P03–P38 后端/前端模块仍在集成中；`npm run api:test` 与集成测试在最终合并提交上重新全量执行，结果见后续“最终回归”章节与 PR 说明。未执行真实企业微信/邮件/WS、异地备份、目标服务器压测、真实设备、生产部署或 Owner 验收。

## 集成回归 39d6785（P09 2FA / P08 Drawer / P02.2 收口 / P03–P38 基线，QA 2026-12-15）

本节记录 QA 在集成提交 `39d6785` 上重建隔离栈后的真实浏览器与隔离测试库回归；只追加，不修改历史。审计范围：P09 真实 2FA、P02.2 四语言收口、P08 统一 Drawer、P03–P08 发布条件与基础链路；财务/履约/经营新 UI 工作流未纳入本轮 Real 浏览器覆盖（见“未运行/缺口”）。

### 环境与构建

- **构建快照**：clean git worktree 固定在 `39d6785`（避免混入当时未提交的 2 个前端文件）；镜像 `akdv1-p022-qa-{web,api,migrate}:39d6785`，源码 `HEAD 39d6785 (clean)`。重建仅作用于本项目 `akdv1-p022-qa`：先 `docker compose down`（**不带 `-v`**），卷保留并原地升级；`/api/health`、`/api/ready` 通过，匿名 session 401，`schema_migrations` 与 14 个 SQL 文件 SHA-256 一致（`migrate`: 5 applied / 9 skipped）。8087、8088、18889、55489 未触碰。
- **本机 HTTP 与 P37 Cookie 守卫**：`apps/api/src/config/env.ts:95-96` 在 `NODE_ENV=production` 时拒绝 `COOKIE_SECURE=false`，而本机 QA/UAT 为 `127.0.0.1` HTTP。QA 在 `scripts/v1/qa.compose.yml` 仅对 api 覆盖 `NODE_ENV: development`（仍强制 `SECURITY_ENCRYPTION_KEY`、真实 TOTP、`VITE_REAL_AUTH=true` 构建；生产 overlay/基础 compose 仍 `NODE_ENV=production`+`COOKIE_SECURE=true`）。**新 UAT 栈**（`uat.py` 的 production + `COOKIE_SECURE=false`、`uat.compose.yml` 不在 QA 写域）会遇到同一启动失败，已报 Lead，需 UAT 侧明确本机 HTTP 模式或改 HTTPS；8088 旧栈/旧 env 未动。
- **P09 真实 2FA 种子**：`scripts/v1/qa-e2e.sh` 经真实 `/api/auth/mfa/enroll/start` → RFC 6238 TOTP → `enroll/verify` 注册 admin/sales/business_admin，写入 0600 状态文件（`TMPDIR` 下，路径写入 accounts 文件）；另建未绑定 `REAL_E2E_FRESH_ADMIN_*`（must-change）；captured `REAL_E2E_ADMIN_COOKIE/CSRF` 供 P02.2 夹具复用真实会话。`internalAuth.ts`/`mfaState.ts` 处理 enroll/challenge/recovery/首登提醒与严格单调防重放（同账户每 30s 窗口最多 2 次、自动用 +1 步或等下一窗口）。
- **测试库**：`qa-testdb.sh run` 使用独立测试 PG `127.0.0.1:55491`（`aoking_direct_test`/`aoking_test`，独立卷），不触碰 Real 库 55490 或 55433/55489。

### 实际命令与结果

| 命令 | 实际结果 |
|---|---|
| clean `39d6785`：`scripts/v1/qa-stack.sh up` | **通过**：构建 `39d6785`、db/api/web healthy、migrate exit 0、14 迁移校验匹配、18090/55490、health/ready/401/Real bundle |
| `scripts/v1/qa-e2e.sh --seed-only` | **通过**：3 个内部账户真实 TOTP 绑定成功、fresh admin 创建、companies/客户/订单公司/buyer 授权与 accounts/state 文件生成 |
| `scripts/v1/qa-e2e.sh tests/e2e-real/real-p09-mfa.spec.ts` | **1 通过 / 1 跳过**（desktop 通过；mobile 因每轮仅 1 个 fresh 账户跳过） |
| `scripts/v1/qa-e2e.sh tests/e2e-real/real-catalog.spec.ts` | 修正夹具后 **2 通过**（desktop 8.9s、mobile 18.8s；首次失败为 `getByText('PRIMARY')` 与新增 PublishChecklist 文案 strict 冲突，改 `{exact:true}` 并更新 SKU 绑图后的相册断言） |
| `scripts/v1/qa-e2e.sh tests/e2e-real/real-orders.spec.ts` | **2 通过**（P08 客户 Drawer、SKU 绑图、2FA 管理员/销售登录；含 TOTP 等待） |
| `scripts/v1/qa-e2e.sh tests/e2e-real/real-p022-gaps.spec.ts` | 5 个已修缺陷 **全部通过**（桌面+移动）；新增“确认弹窗 reference total”`test.fail` 按预期失败；mobile 该新增用例跳过 |
| `scripts/v1/qa-e2e.sh` 全量（53 项，14.1m） | **41 通过 + 11 跳过 + 1 失败**；唯一失败 `round2-admin.spec.ts:83`：新 URL 深链接在刷新后恢复 `?tab=tiers`，旧断言仍期待回到 Products。已在 spec 修正（先断言 tiers 恢复，再点击 Products 继续网格/列表断言）；`--project=real-desktop-1440` 复跑 **2 通过**（10.1s）。即修正后有效结果 **42 通过 + 11 跳过 + 0 非预期失败**（含 1 个 `test.fail` 预期失败） |
| `npm run lint` | **通过** |
| `npm test` | **54 文件 / 758 测试通过** |
| `npm run api:lint` | **通过** |
| `npm run api:test` | **19 文件 / 426 测试通过** |
| `scripts/v1/qa-testdb.sh run`（55491） | **16 文件 / 194 测试通过**（0 失败；含 p09Security 11、p10Rbac 3、p11Orders 2、finance、catalogV1、pricingV1、notifications 等） |

全量 14.1m 主要来自真实 TOTP 防重放：同一内部账户 30s 内第 3 次登录需等下一时间窗；属 P09 安全设计，非缺陷。`--seed-only` 后单独跑指定 spec 更快（P09 MFA 3.3s、核心 P02.2/P08 约 30s–2min）。全量运行期间共享工作树 HEAD 前进到 `43db468`（P12–P29 后续提交），本轮 E2E 栈仍为 `39d6785`；最新提交需再次 `qa-stack.sh up` 重建后复测。

### 通过覆盖

- **P09 真实 2FA（`real-p09-mfa.spec.ts`）**：fresh 内部管理员密码 → `real-auth-mfa-enroll`（一次性 secret 真算 TOTP 验证）→ `recovery-codes-panel` 10 码格式/唯一、未勾选禁用、勾选后继续 → 首登改密提醒（已验证 2FA，提示 12 位）→ 跳过 → workspace；错误 TOTP 被拒 → 正确 TOTP 通过；恢复码登录成功 → 同一恢复码复用被拒。无固定码/后门/测试绕过。既有全部内部登录（admin/sales/business_admin，桌面+移动）改为真实 TOTP challenge，均通过。
- **P02.2 收口**：此前 5 项缺陷真实浏览器复测全部通过——订单页标题/副标题四语言、西语 `Todas las características`、购物车 `N 件/pièces/... disponibles`、日历 `Annuler`、登录前设备语言延续到 NULL 偏好新账户；账户级持久化/重登/同企业隔离/预览不写偏好与购物车/四语言空态/购物车 USD 与行保留继续通过；客户侧方案/审批/接受/预占/历史改用四语言标签，`real-order-confirmation` 用 `[data-plan-status]`/`[data-reservation-status]` 锚点断言通过；内部 `PENDING` 原始状态保留。
- **P08 统一订单 Drawer**：`real-orders`/`real-order-confirmation` 客户订单详情在 `order-detail-drawer` 内操作（改数量/接受/取消/查看确认），关闭清理 `?order=`，客户登出前关闭抽屉；管理员订单/客户资料 Drawer、焦点返回、Esc、移动端行为通过。
- **P03–P08 基础链路**：产品创建/图片上传/主图/每 active SKU 绑图/发布、库存登记、导入模板下载与提交、客户目录与购物车下单在 `real-catalog`/`real-orders`/`real-customers`/`real-order-confirmation`/`warehouse-registration` 真实栈通过；后端 `catalogV1` 5/5、`catalogInventory`、`inventoryImportP1`、`finance`、`p09–p11` 等 194 项 PG 集成通过。
- **通用质量门禁**：`npm run lint`、`npm test` 758、`api:lint`、`api:test` 426 全通过。

### 缺陷、缺口与未运行项

1. **本机 HTTP 与 P37 生产 Cookie 守卫冲突（需 Lead 裁决）**：`apps/api/src/config/env.ts:95-96` 要求 production 下 `COOKIE_SECURE=true`；本机 HTTP 的 QA/UAT 使用 `COOKIE_SECURE=false`。QA 栈以 `qa.compose.yml` 的 `NODE_ENV: development` 解除（已提交）；**新 UAT 栈**仍需在 `uat.compose.yml`/`uat.py` 处理（或 HTTPS），否则 API 启动失败。`test_uat.py --docker` 未运行（8088 未触碰；新 UAT 项目待裁决）。
2. **P02.2 剩余缺口**（`test.fail` 复现，未修）：`src/real/views/CartView.tsx:570` 确认弹窗仍硬编码 `reference total` 且固定复数 `1 lignes`（fr/es 语法），期望 `Total indicatif`/单复数；当前仅低优先级文案缺口。`real-p022-gaps.spec.ts` 保留该 `test.fail`。
3. **登录错误口径**：`RealAuthGate` 对含 `@` 的用户名提示英/中双语（内部提示），客户式用户名按所选客户语言显示；`real-p022-i18n` 已改用 `AK000000Z` 断言法语错误。非缺陷，记录口径。
4. **未纳入 Real E2E 的 P03–P38 新工作流**：图片工作台（`media`）、产品导入（`product-import`）、库存差异/冻结 UI、财务工作台/核销/退款/冲销、履约出库/装箱/单据、售后、通知中心/工作台、经营看板、安全中心等新页面仅有组件/单测与后端 194 项集成覆盖，**未做真实浏览器端到端**；本轮仅验证发布条件、基础目录/订单/仓库、统一 Drawer、2FA 与既有回归。
5. **移动端 2FA**：移动端登录/挑战已在各 spec 真实覆盖；**首次绑定 + 恢复码展示/继续仅 desktop 1440**（每轮仅 1 个 fresh 内部账户），未做移动端绑定专项。
6. **测试数据**：沿用并升级 P02.2 卷后，DB 中累计多轮合成公司/产品/订单/账户（仅合成数据）；未删卷。全量 TOTP 等待使运行时间较长（14.1m），后续可拆分子集或复用种子会话减少等待。
7. 运行期间共享工作树出现新提交（`b2a77c6`、`43db468` 等 P12–P29）；`39d6785` 回归结果不代表这些后续提交；接受前需在最新集成 SHA 重建复测。

### P03–P40 建议

- 下一轮集成后先 `qa-stack.sh up` 重建（确认 14 迁移、`status` 通过），全量 `qa-e2e.sh` 建议预留 ≥15 分钟或按域拆分运行；`qa-testdb.sh run` 可独立并行（55491）。
- 为 P12–P38 新页面补 `tests/e2e-real/` 真实浏览器用例：财务（收款/核销/退款/step-up）、履约（出库/装箱/单据下载）、库存差异/冻结、图片工作台/产品导入、通知/工作台、经营看板；复用 `internalAuth.ts`（真实 TOTP）与 `p022Support.ts` 自建公司模式，避免依赖全局计数。
- 继续使用 `test.fail` 管理已知缺口；`CartView.tsx:570` 修复后移除对应标注。
- `scripts/v1/uat.py`/`test_uat.py` 已注入 `SECURITY_ENCRYPTION_KEY`/0.5h/真实 2FA 并通过 7/7 静态测试；待 UAT 本地 HTTP Cookie 模式确定后，用**新项目/new env** 跑 `test_uat.py --docker`（不动 8088 旧 env）。

## RC1 集成与 RC 验收（02d118a → 3ec8c35 → be65b07 → 2dff901，QA 2026-12-16）

本节为 RC1 收尾（task-30）的追加记录，不修改历史章节；**AT01–AT50、专项、Owner 门禁与容量评估的逐项结论见 `docs/v1/RC_TEST_REPORT.md`**（本文件保留命令/环境/缺陷证据）。

### 环境与构建

- **QA 栈**：clean worktree `.qa-32bea53-run` 依次构建 `02d118a` → `3ec8c35` → `be65b07` → `2dff901`（每次 `docker compose down` 不带 `-v`，卷保留并原地升级），最终镜像 tag **`2dff901`**、**15 迁移**校验一致；Web `127.0.0.1:18090`、PG `127.0.0.1:55490`、DB `akdv1_p022_qa`；`status`（db/api/web healthy、migrate 0、15 迁移、health/ready/匿名 401/Real bundle）通过。
- **RC 栈**：clean worktree `.qa-rc-0fc04f4`，project **`akdv1-v1-rc`**、Web **`127.0.0.1:8090`**、PG **`127.0.0.1:55492`**、DB `akdv1_v1_rc`（owner `akdv1_rc_owner`/runtime `akdv1_rc_runtime`）、独立卷/env（0600）；镜像 `2dff901`、15 迁移、healthy。原计划 8089 被 `akd-integrated-a-uat-web-1` 占用，故 RC 改用 8090（未停止/未触碰该栈）；8087/8088/18889/55489 未触碰。
- **新脚本（未提交，随 QA 变更交 Lead 提交）**：`scripts/v1/rc-stack.sh`、`scripts/v1/rc-e2e.sh`、`scripts/v1/rc.compose.yml`；`scripts/v1/qa-stack.sh`/`qa-e2e.sh` 增加 `QA_STACK_*` profile 参数化（默认 QA 行为不变）；`docs/v1/RC_TEST_REPORT.md` 新建。测试库仍为独立 `akdv1-p022-qa-testpg`（55491）。

### 实际执行与结果

| 阶段 / 命令 | 结果 |
|---|---|
| `02d118a` 全量既有 E2E（53 项） | **41 passed / 12 skipped / 0 failed（14.2m）**（详见上方 39d6785 章节与执行记录；`round2-admin` 深链已修；旧 `reference total` 为 `test.fail` 计入 passed） |
| `test-smoke-isolation.sh` + `verify-compose.sh`（本地，干净树） | **PASS**：污染父环境控制、生产 project/备份目录负向守卫、隔离 smoke 全流程；真实备份/生产卷未触碰 |
| `3ec8c35` 定向（gaps/catalog/新页面） | 首轮 22 passed/13 skipped/3 failed；2 项 QA 选择器已修；1 项为 **P15/P13 滚动回归**（已报，`2dff901` 修复）；`real-p022-gaps` 桌面 7/7、`real-v1-catalog-ops` 4/4、`real-v1-pricing` 3/3 |
| `be65b07` P30/P31/P32/P35 + P23 + 维护模式探测（API） | P23 导出 CSV/XLSX `completed` 可下载；维护窗口 create→step-up approve→step-up start→业务写 **503 `maintenance_mode`**、health/ops/read 200→end→写恢复 201；audit export 201/下载 200；quick-order 缺 `companyId` 400、带公司 200 |
| `2dff901` 全量核心 E2E（**81 项**：既有 53 + 新 spec 28[桌面 `real-v1-catalog-ops` 4 + `real-v1-pricing` 3 + `real-v1-ops-finance` 6 + `real-v1-proxy-approvals` 1，另 14 为 mobile 视口 skip]） | **56 passed / 25 skipped / 0 failed（23.3m）**；桌面 40 项全过、移动既有回归全过（`real-catalog` 滚动修复、`real-p022-gaps` 6/6 桌面 + 5 过/1 设计 skip 移动）；0 非预期失败 |
| `2dff901` 定向（`real-catalog` desktop+mobile、`real-p022-gaps`、`real-v1-ops-finance`、`real-v1-proxy-approvals`） | 首轮 18 passed/8 skipped/2 failed（通知空态 testid、销售导出 403 vs 404，均 QA 断言修正）；`real-v1-ops-finance` 重跑 **6/6 通过** → 有效 **20 passed / 8 skipped / 0 failed**；`real-catalog` desktop 15.2s + mobile 35.4s 通过（滚动回归关闭）；`real-p022-gaps` 桌面 6/6、mobile 5 过 + 1 设计 skip；`real-v1-proxy-approvals` 通过 |
| clean `2dff901`：`npm run lint` / `npm test` / `npm run api:test` | lint 通过；`npm test` **66 passed / 5 skipped 文件；877 passed / 27 skipped（904 tests）**；`api:test` **19 文件 / 432 tests 通过** |
| clean `2dff901`：`qa-testdb.sh run`（55491） | 首轮 23/24 文件、224/225；唯一失败 `p23RuntimeExport.test.ts` 夹具仓库编码 CHECK；单独跑 4/4 通过，全量重跑 **24 文件 / 226 tests 全过**（157s）→ 夹具/隔离 flake，已报 owner |
| RC `2dff901`：`rc-e2e.sh` 定向（P09 MFA、catalog、gaps、catalog-ops、pricing、ops-finance） | **21 passed / 0 failed / 0 skipped（8.1m）**（desktop 项目；RC 独立栈 8090/55492/`akdv1_v1_rc`，15 迁移；真实 TOTP/step-up） |
| RC `2dff901`：`load-test.mjs` `/api/catalog/products` 8 并发×20s | **9,485 请求 / 0 错误**，p50 **4.62ms**、p95 **77.5ms**、p99 **82.89ms**（本机 loopback；0fc04f4 对照 10,450/0 错误、p95 78.84ms）；非目标服务器容量 |
| CI（远端） | `0fc04f4` PR `49809797527` + push `49809780177`：4 job success → **8/8**；`06f4ffd` 前 3 job success，real-catalog-e2e 1 失败（gaps 断言 10 vs 12 PCS，Lead 修复，`3ec8c35` 后实测通过）；`be65b07` backend-foundation pass、real-e2e 因密码生成命中政策词 flake；`2dff901` 密码生成器加固后 CI 重跑中（结果以 Lead 同步为准） |

### 新页面真实浏览器覆盖（新增规格）

- `tests/e2e-real/real-v1-catalog-ops.spec.ts`（4 项，desktop）：图片工作台文件名匹配→确认→真实上传绑定；产品导入 CSV 差异/原子提交/公式行拦截；库存盘差记录+必填关闭说明；销售只读+写 API 403。
- `tests/e2e-real/real-v1-pricing.spec.ts`（3 项，desktop）：基础价编辑；底价 step-up（真实 TOTP）；等级创建；促销创建/激活；低价例外 step-up；引擎试算；销售只读+403。
- `tests/e2e-real/real-v1-ops-finance.spec.ts`（6 项，desktop）：工作台/消息中心/偏好；安全中心我的/组织/审计；团队建号（真实 step-up+一次性凭据）；银行账户；财务导出 CSV（UI 下载）与 XLSX（API `PK` 字节）、越权 403；履约/售后/删除归档入口与销售边界；**维护模式 503/豁免/恢复 + 审计导出 + quick-order**；P30/P31/P32/P35 后端可用但 UI 未挂载（按 NOT_IMPLEMENTED 记录）。
- `tests/e2e-real/real-v1-proxy-approvals.spec.ts`（1 项，desktop）：管理员待确认订单 `proxy-mode-banner`/`admin-proxy-enabled-badge`、销售方案控件、**无买方接受/拒绝控件**；审批工作台渲染；销售无 approvals。
- 辅助 `tests/e2e-real/v1Support.ts`（自建产品/SKU/库存/发布、真实 step-up 记录 TOTP step、CSRF/JSON 工具）。

### 缺陷、根因与修复验证

1. **P23 财务导出恒 500（已修复并复测）**：`finance/exports.ts` 完成时 UPDATE `report_exports.params`，runtime 角色列级 UPDATE 未含 `params` → `export_generation_failed`（CSV 已写、行 failed、UI 泛化报错）。`be65b07` 改为不 UPDATE `params`、确定性 fileName；`2dff901` 实测 CSV/XLSX 创建+下载、销售 403；`real-v1-ops-finance` 6/6；PG `p23RuntimeExport` 4/4（单独）与 24/226（全量重跑）。过期浏览器时点未测（PG `p30P35` 覆盖）。
2. **P15/P13 目录滚动回归（已修复并复测）**：`CustomerTierProgressPanel` 在列表分支内卸载/重挂载，返回时 loading 高度塌陷使 `scrollTo(64)` 被夹到 0（mobile 390：scrollY 64→0，卡片 554→625）。ui-ux `2dff901`：目录快照 + `initialTier` 同步 ready/空态 + loading 最小高度；QA `real-catalog` desktop 15.2s + mobile 35.4s 通过（严格 ±1）。
3. **CI 密码 flake（已修）**：`be65b07` real-catalog-e2e 随机 E2E 密码偶发命中 `validatePasswordPolicy` 序列/重复/身份词；`2dff901` `mfa-e2e-lib.sh` 加固并自检 8/8。
4. **PG 测试隔离 flake（已报 owner）**：`p23RuntimeExport.test.ts` 全量首轮 `seedLockedFulfilmentOrder` 仓库编码 CHECK 失败；单独 4/4 与全量重跑 226/226 通过 → 夹具/隔离问题，不掩盖为“零失败”。
5. **G-07 runtime 角色 5 项权限缺口（Open at `2dff901`，阻断级，QA 已独立复核）**：TestKit 07:12 报告 §6.0 指出后，QA 在 QA 栈 DB 以 `information_schema.column_privileges`（`akdv1_qa_runtime`）逐项确认：`v1_action_idempotency` 无 UPDATE（出库/单据/物流/签收/异常损失收尾 `finishIdempotency` 409）；`document_required_rules` 无 DELETE（PUT 规则失败）；`packing_cartons` 无 DELETE（重新保存装箱失败）；`order_reservation_lines` 无 UPDATE（`postDispatch` `SELECT…FOR UPDATE` 失败）；`inventory_correction_requests` INSERT 列缺 `status`（创建更正申请失败）。PG 集成多用 owner、E2E 仅页面/入口，故未暴露；TestKit 手 GRANT 绕过不能作为产品 runtime 证据。已将 `RC_TEST_REPORT.md` 的 AT26/28/29/30/31 下调为 FAIL（G-07 runtime），后续 `f7c8b5f` 已修复并由 QA/Architect 复验（见下节）；`2dff901` 时点汇总曾为 37 PASS / 9 FAIL / 4 NOT_RUN，现为 44 PASS / 2 FAIL / 4 NOT_RUN。**
6. **15 迁移恢复演练（2dff901）**：QA 从 QA 栈 `pg_dump -Fc`（1.8M）+ 媒体 tar（127 文件 sha256 manifest）跑 `restore-drill.sh`：**PASS**，15 迁移（latest 015）、146 表、45 订单、5096 审计、媒体 verified、**RTO 2.00s**、best-effort RPO 22s；真实异地/PITR/生产演练仍 Owner 门禁。
7. **本地 smoke 环境限制**：`test-smoke-isolation.sh` 在 `02d118a` PASS；在 `2dff901` 重试因本机 Docker 地址池耗尽（32 网络/多栈并行）失败（`all predefined address pools have been fully subnetted`），属环境资源而非代码失败；CI docker-smoke 在 0fc04f4/06f4ffd/be65b07 均通过；QA 未删他人网络/栈。
5. **历史修复延续**：`round2-admin` 深链、P02.2 `reference total`/`1 ligne`/`12 PCS`、`PRIMARY` exact、SKU 绑图相册、通知空态与销售导出 403 断言；`__probe-*.spec.ts` 已删除，不提交。

### 未关闭 / 待下一 SHA

- **G-07 runtime 权限缺口（5 项）未修**（**历史：`2dff901` 时点；`f7c8b5f`/`c63dcc7` 已修复并由 QA runtime API 部分 + PG runtime + Architect 42/42 复验，见下节与 `RC_TEST_REPORT.md` §5.5**）：AT26/28/29/30/31 在 `2dff901` 曾为 FAIL（PG owner/组件层 PASS，真实 runtime 路径 409/500）。
- **P30/P31/P32/P35 前端 UI 未提交**（`2dff901` 栈无 `analytics-dashboard`/`performance-view`/`followups-view`/`quick-order-view`/`audit-ops-view`/安全总览）；frontend-ops WIP 已提供 testid 清单，Lead 提交后 QA 需补真实浏览器用例并复验；当前 AT36/AT37 按部分 FAIL、UI 项 NOT_IMPLEMENTED。QA 已预写 `real-v1-analytics-ops-ui.spec.ts`（未执行，已移出工作树至 `/tmp/akdv1-next-sha-analytics-ops-ui.spec.ts` 待下一 SHA）。
- BELOW_FLOOR 审批（原因+step-up）、代操作执行、财务核销/退款 step-up、履约出库/装箱/PDF/物流/签收、售后/更正审批执行、逻辑删除 step-up 执行：由 PG + 组件/单测 + API 覆盖，**浏览器全链未执行**（已逐项标注）。
- Owner/Env 门禁：真实企业微信/WS/SMTP、生产部署/HTTPS/Secure 实网、异地加密备份/PITR/15 迁移后 restore-drill、目标服务器 2vCPU/4GB 容量、真实设备 Safari/Chrome/读屏器、Owner 真实样本 UAT/试运行/批准、Test Kit v2、UAT 旧栈 `test_uat.py --docker`。
- 远端 CI `2dff901` 最终结果待 Lead 同步。

### 测试库/工作树清洁

- 工作树改动（待 Lead 提交）：`tests/e2e-real/real-v1-catalog-ops.spec.ts`、`real-v1-pricing.spec.ts`、`real-v1-ops-finance.spec.ts`、`real-v1-proxy-approvals.spec.ts`、`v1Support.ts`；`scripts/v1/rc-stack.sh`、`rc-e2e.sh`、`rc.compose.yml`；`scripts/v1/qa-stack.sh`/`qa-e2e.sh`（参数化）；`tests/e2e-real/real-catalog.spec.ts`（tier settle + 严格滚动断言）；`docs/v1/RC_TEST_REPORT.md`（新）、`docs/v1/TEST_REPORT.md`、`docs/v1/TEST_ENV.md`。`docs/v1/RC_TEST_REPORT.md` 含 AT01–AT50 逐项表与 Owner 门禁清单。


## 最终候选 f7c8b5f / c63dcc7 回归与 G-07/G-24 复验（QA 2026-12-16）

- **环境**：QA clean `.qa-32bea53-run` 重建至 **`f7c8b5f`**（Web 18090/PG 55490，16 迁移）；RC clean `.qa-rc-0fc04f4` 重建至 **`c63dcc7`**（Web 8090/PG 55492，16 迁移）；两栈 healthy、migrate 0、16 迁移校验一致；卷保留；8087/8088/18889/55489/18092/55493 未触碰。
- **clean f7c8b5f 测试**：PG 集成 **24 文件 / 226 tests 全过**（含 016、`p23RuntimeExport` runtime 角色 6 项、`p29AnomaliesConcurrency` F1、`p24P29`、`p30P35`）；安全回归 **12 文件 / 65 tests 全过**；lint/`npm test`/`api:test` 以 Lead 实测（73 文件/958、lint 0）与 CI backend-foundation 为准。
- **G-07 runtime 复验（RC f7c8b5f，runtime 角色）**：列权限 5 项缺口均已授权；实测 `GET/PUT /api/admin/fulfillment/document-rules` **200**；更正创建 **201**（`OTHER`+`ADJUST_ON_HAND`）→ APPROVE **200** → 同幂等键重放 **200** → EXECUTE **200**；DB `executed_at` 置位、`on_hand` 30→**31**。未逐端复跑 dispatch/重装箱/单据/物流/售后/异常（PG runtime + Architect 42/42 闭环覆盖）。
- **G-24 缺陷与修复**：QA 在 `f7c8b5f` 发现 `PRICE_FLOOR_CHANGED` 因缺 `actorName` 被 dead_letter（`config_error`，无通知）；`c63dcc7` 修复后 QA 在 RC 真实 runtime 复验：改底价 200 → worker `PRICE_FLOOR_CHANGED` **delivered 1/1、无 dead_letter**、`notifications` 12 行；RBAC `POST /api/admin/roles/sales/permissions` grant **200** / revoke **200**（`analytics.export` 恢复 0）；残留旧 `PRICING_FLOOR_CHANGED` 2 行历史死信。F1/F2 由 PG `p29AnomaliesConcurrency`（`order_risk_frozen`）、016 与 `p23RuntimeExport` runtime 守卫覆盖并通过。
- **E2E（f7c8b5f，QA 栈；无并发）**：`real-v1-analytics-ops-ui` **3/3 passed**（3 移动视口 skip）——P30 KPI/N-A/period/orders 表+`export-orders-run`/notice、P31 targets/ranking、followups、P35 audit-ops 六 tab、security overview、P32 quick-order sales 只读；`real-v1-ops-finance` **6/6 passed**（含 UI 已挂载断言、维护模式、P23 CSV/XLSX、团队 step-up）。首轮 46 项定向中 23 passed/17 skipped/6 failed：3 项 analytics 为 spec 断言（`.or()` strict、overview 无导出、readonly-note 需选客户）已修；3 项 ops 失败确认为 QA 并发跑 RC 探针清空 `test-results` 的 `ENOENT`，非产品/断言失败。f7c8b5f 全量未重跑（时间盒）；既有回归全量证据为 `2dff901` **56 passed/25 skipped/0 failed（81 项，23.3m）**。
- **AT 改判**：G-07 修复后 AT26/28/29/30/31 由 FAIL → **PASS**（PG runtime + QA runtime API 部分 + Architect 闭环）；AT36/AT37 → **PASS**（UI 挂载+浏览器通过）；AT38 加 G-24 修复证据；AT 汇总 **44 PASS / 2 FAIL（AT48 目标容量、AT49 真实设备+最终 CI）/ 4 NOT_RUN（AT39/40/47/50）**。未做/未闭环项均保留 FAIL/NOT_RUN，不伪装通过。详见 `RC_TEST_REPORT.md`。
- **可提交 QA 文件**：`tests/e2e-real/real-v1-analytics-ops-ui.spec.ts`（新增）、`tests/e2e-real/real-v1-ops-finance.spec.ts`（UI 挂载/快速订货/导出断言更新）、`docs/v1/RC_TEST_REPORT.md`、`docs/v1/TEST_REPORT.md`、`docs/v1/TEST_ENV.md`；`scripts/v1/*` 已随 f7c8b5f 提交。临时 `__probe-*.spec.ts` 已删除（RC 工作树探针亦在临时 worktree）。


## 最终候选 bf53b7a · F6 多仓分次出库修复（QA 2026-12-16）

- **F6 缺陷**：`apps/api/src/fulfillment/service.ts` 出库后 `bool_and(effective >= rl.quantity)` 忽略 LEFT JOIN 的 NULL（未出库预留行）→ 单仓出库误判 all_done → 订单提前 `SHIPPED`/`EXHAUSTED`，第二仓 409 `order_not_dispatchable`。**`2dff901`/`f7c8b5f` 存在；`bf53b7a` 修复**（`bool_and(COALESCE(effective, 0) >= rl.quantity)`）。
- **QA 验证（`bf53b7a`，16 迁移）**：QA 栈重建至 `bf53b7a`（镜像 `bf53b7a`，18090/55490，16 迁移校验一致、healthy）；定向 PG `p24P29Fulfillment`（2）+ `p24P26DocumentsPdf`（2）+ `p29AnomaliesConcurrency`（2）→ **3 文件 / 6 tests 全过（12.2s）**；Lead 复跑同组 2/2+2/2+2/2。
- **真实 runtime 两仓分次出库探针：NOT_RUN（fixture 限制）**：QA 栈无“已核销 + 两仓 ACTIVE 预留”订单（历史 E2E 订单为 CANCELLED/PENDING_CONFIRMATION；order-confirmation 释放后预占 RELEASED）；从零经真实 API 构造需下单→方案→买方接受→两仓确认→收款→核销→两次出库，超出时间盒。F6 判定由 PG 出库/多仓用例 + 代码 diff 覆盖；AT26 记“已修复 + PG 通过；runtime 两仓探针 NOT_RUN”，不宣称 runtime 全链通过。
- **报告更新**：`RC_TEST_REPORT.md` 头部/§1 更新为 QA `bf53b7a`、RC `c63dcc7`（16 迁移），新增 §5.7 F6，清理 §5.2/§6（16 迁移恢复重跑待办、UI 已挂载/G-07 关闭）/§8 旧结论；AT 汇总保持 **44 PASS / 2 FAIL（AT48/AT49）/ 4 NOT_RUN（AT39/40/47/50）**，AT26 增 F6 证据与探针 NOT_RUN 说明。
- **可提交**：`docs/v1/RC_TEST_REPORT.md`、`docs/v1/TEST_REPORT.md`、`docs/v1/TEST_ENV.md`（`bf53b7a` 已含 QA specs/脚本）；`bf53b7a` 后无 QA spec/脚本改动。
