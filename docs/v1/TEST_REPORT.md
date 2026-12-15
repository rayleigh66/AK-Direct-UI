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
