# AOKING Direct V1.0 · Test Kit v2（合成测试数据包）使用与设计

更新：2026-12-16 · 交付：Test Kit 工程师（`test-kit`）· 任务：task-29
基线：`feat/aoking-direct-v1-complete` @ `02d118a`（clean worktree 构建；schema 001–014，`schema_version=v1.0`）
配套：[实测报告](TEST_KIT_V2_TEST_REPORT.md) · [测试环境](TEST_ENV.md) · [RC Runbook](RC_RUNBOOK.md) · [迁移](MIGRATIONS.md) · [验收矩阵](ACCEPTANCE_MATRIX.md)

> **状态与边界**：Test Kit v2 已在**独立隔离栈** `akdv1-testkit-v2`（Web `127.0.0.1:18092`、PostgreSQL `127.0.0.1:55493`、独立卷/env）完成两轮全链路实测：
> - **014 轮（clean `02d118a`，迁移 001–014）**：生产禁用 → `--preview` → `--base-only` 安装 → 无交易物理 `--uninstall`（幂等）→ 完整 `--install`（13 内部账户真实 TOTP/step-up、5 客户/8 账户、10 产品/71 图/21 SKU、定价/例外/试算、6 订单/财务/履约/售后/更正/冻结/通知/审计）→ `--verify` **48/48** → 重复 `--install` 幂等 → 有关联交易 `--uninstall` 拒绝（exit 4）→ `--retire` → retired 后登录/再安装拒绝。
> - **015/016 轮（clean `f7c8b5f`，迁移 001–016；`f7c8b5f` 基线 + 1 行 F6 补丁的验证环境，非 `c63dcc7`/`bf53b7a` 全量复跑）**：`--install` PASS（16 迁移/6 订单/2 出库/1 售后+更正/163 通知/437 审计）、重复安装幂等、有交易 `--uninstall` 拒绝 exit 4、`--retire`、retired 后 install 拒绝、`--base-only`+物理卸载、守卫/生产禁用均 PASS；**已移除 workaround**：不再给 `customer_approver` 加 `followups.write`（F1 已修）、不再补 runtime 兼容授权/不走 owner 写规则回退（G-07 已修，5 项 probe 全 true、零兼容 GRANT）；P26 模板校验生效（模板改用 `{{orderNo}}/{{companyName}}/{{totalUsd}}`）；P15 价格对齐（O1 $1,113.80 / O2 $634.80+$10 / O3 $115 vs $109.65）。**`--verify` 45/49**：4 项失败均为已知非产品原因（O1/O3 单仓适配 vs 两仓断言、notifications 计数窗口、f7c8b5f 缺 G-24 死信 ×3），**不写 015/016 verify 通过**。**F6 在 `f7c8b5f` 仍存在**（`service.ts:803` 无 `COALESCE`；首仓出库后提前 `SHIPPED`、第二仓 409），015/016 轮仍用单仓出库适配；**F6 已由 Lead 在 `bf53b7a` 修复，Architect 独立 runtime 两仓复验 PASS；TestKit 多仓/`bf53b7a` 全量 verify 待下轮**。**G-24 在 `f7c8b5f` 仍有 3 条 `PRICE_FLOOR_CHANGED` 死信**（缺 `actorName`），由 Architect/QA 在 `c63dcc7`/`bf53b7a` 验 delivered。详见 [实测报告](TEST_KIT_V2_TEST_REPORT.md) §8。
> 全部为**合成测试数据**，未触碰 8087/8088/18889/55489/55490/55491，未触碰 QA 使用的 18090/55490 业务数据，未真实外发、未 commit/push。脱敏日志见 `test-kit/v2/evidence/`；逐项结果、失败/未运行与基线发现见 [实测报告](TEST_KIT_V2_TEST_REPORT.md) 与 §10。

---

## 1. 目的与交付范围

旧 UAT Test Kit（`AOKING_UAT_Test_Kit.zip`，009 基线）不能用于 010–014 的 RC/UAT：没有 2FA/step-up、新权限、定价/底价/促销/例外、财务/履约/售后/更正、审批/通知/审计等 V1 语义。Test Kit v2 提供：

1. **独立、可安装、可卸载、可重复执行**的合成测试数据包：`test-kit/v2/**` + `scripts/v1/testkit-stack.sh` + `scripts/v1/testkit.compose.yml`；不放入 `src/`、不进入生产镜像（`.dockerignore` 已排除 `test-kit` 之外的构建上下文不依赖它；交付文件位于仓库源码区）。
2. **可运行闭环**：一键安装 → 真实 TOTP 登录 → 10 产品 / 71 张棚拍风合成图 → 定价与业务场景 → 状态/预览/验证 → 安全停用/归档或物理卸载。
3. **生产默认禁止**：`NODE_ENV=production`、env 文件 `NODE_ENV/API_NODE_ENV=production`、受保护项目/端口一律拒绝写入（退出码 3）；`--preview/--status` 只读并明确报告阻断原因。
4. **归属保护**：自动允许 `akdv1-testkit-*` 自有栈；外部 QA/RC 项目必须 `--allow-project <project>`；有安装审计标记但无本地状态/凭据时拒绝覆盖；8087/8088/18889/55489/55490/55491 与 `akdv1-p022-qa` 永久保护。
5. **不泄露凭据**：随机强密码/TOTP secret/恢复码只写入 `test-kit/v2/.state/`（目录 0700、文件 0600，git 忽略）；stdout 仅打印用户名与文件路径；卸载后移除凭据。

## 2. 交付物

| 路径 | 说明 |
|---|---|
| `test-kit/v2/bin/testkit.mjs` | CLI：`--preview` / `--status` / `--install` / `--uninstall` / `--retire` / `--verify`；`--base-only`、`--allow-project`、`--json`、`--batch` |
| `test-kit/v2/lib/core.mjs` | 守卫、env/目标解析、RFC 6238 TOTP + 重放安全调度、HTTP/CSRF 会话、真实登录/enroll/step-up、DB、0600 状态/凭据、审计标记、compose 引导/worker/媒体清理 |
| `test-kit/v2/lib/plan.mjs` | 13 个内部账户、5 家客户、等级/底价/促销/例外计划 |
| `test-kit/v2/lib/install.mjs` | 安装编排（幂等/可恢复）：账户 → 客户/买方确认/开户申请 → 目录/图片 → 定价 → 场景 → 校验/审计/指南 |
| `test-kit/v2/lib/scenarios.mjs` | 业务场景（真实 API）：订单/审批、财务、履约、售后/更正、冻结/释放、通知/经营/审计 |
| `test-kit/v2/lib/lifecycle.mjs` | preview / status / verify / retire / uninstall（影响检查 + 物理清理白名单 + 非 kit 数据不变式） |
| `test-kit/v2/lib/guide.mjs` | 生成 0600 `LOGIN_GUIDE-<project>.md`（登录信息 + 2FA 说明 + 场景摘要） |
| `test-kit/v2/data/catalog.mjs` | 测试品牌、2 仓、4 系列、6 标签、10 产品/颜色/SKU/库存/发布状态/促销/底价标记 |
| `test-kit/v2/assets/products/**` | 71 张 1200×1200 JPEG（10 产品 × 6 角度 + 额外颜色正面）+ `manifest.json`（SHA-256/字节/尺寸/角度/颜色/主图） |
| `test-kit/v2/tools/generate-product-images.py` | Pillow + numpy 棚拍风商品图生成器（确定性、并行 7 worker、可复现；`--only/--preview/--out`） |
| `test-kit/v2/README.md` | 快速开始、目录、安全边界 |
| `test-kit/v2/evidence/**` | 02d118a 隔离栈脱敏实测日志（安装/verify 48/48/幂等/卸载拒绝/retire/守卫/安全自检）+ verify 报告 JSON；`evidence/README.md` 索引 |
| `scripts/v1/testkit-stack.sh` | 隔离栈 `akdv1-testkit-v2`（18092/55493）up/status/stop/env/kit；env 0600 自动生成，不打印密钥 |
| `scripts/v1/testkit.compose.yml` | 隔离栈 overlay（`com.aoking.direct.testkit` 标签、独占端口/卷、API `NODE_ENV=development` 仅限 loopback） |
| `docs/v1/TEST_KIT_V2.md` / `TEST_KIT_V2_TEST_REPORT.md` | 本文件 + 实测报告 |
| `test-kit/v2/.state/**`（运行时） | 0600：`install-<project>.json`、`credentials-<project>.json`、`LOGIN_GUIDE-<project>.md`、`report-<project>.json`；**不会提交** |

## 3. 测试账户与权限矩阵

### 3.1 内部账户（13 个，全部强制真实 TOTP）

所有内部账户通过文档化的 `create-admin.js` 引导（随机 22 位强密码，`--no-must-change`，不落明文日志），随后经真实
`POST /api/auth/login` → `enrollment_required` → `POST /api/auth/mfa/enroll/start` → `POST /api/auth/mfa/enroll/verify`
完成 TOTP 绑定并保存 secret/恢复码；权限组合通过真实 `PUT /api/admin/access/users/:id/{roles,permissions}` + `ACCESS_CHANGE` step-up 授予。

| key | 登录邮箱（`@testkit.invalid`） | 角色 | 直接权限（附加） | 用途 |
|---|---|---|---|---|
| `admin` | `tk2-<batch>-admin@` | `admin` | — | 最高管理员：引导、RBAC、底价例外、退款/冲销审批、目录/发布/库存/模板 |
| `bizadmin` | `…-bizadmin-a@` | `business_admin` | — | 默认经理：客户审批/归属/停用、促销/等级、底价、价格/手续费审批、售后责任认定 |
| `bizadmin_ops` | `…-bizadmin-b@` | `business_admin` | `catalog.publish`, `catalog.write`, `inventory.adjust`, `media.write` | 不同授权组合：目录/媒体/库存写入 + 发布 |
| `customer_approver` | `…-customer-approver@` | `auditor` | `customers.approve`, `customers.read_all`, `notifications.read` | 最小权限客户开户审批人（真实 `CUSTOMER_APPROVE` step-up） |
| `sales_a` | `…-sales-a@` | `sales` | — | 只读业务员：读归属客户、建客户档案/开户申请；无 `sales.write` |
| `sales_b` | `…-sales-b@` | `sales` + `sales_writer` | — | 客户 A/B 归属；通过 `sales_writer` 角色获得计划/确认权限 |
| `sales_c` | `…-sales-c@` | `sales` | `sales.write` | 客户 C/D 归属；`sales.write` 为**直接授权**（非角色），覆盖第二种写入授权形态 |
| `sales_writer` | `…-sales-writer@` | `sales_writer` | — | 仅写授权、无客户读范围：用于作用域隔离/拒绝验证 |
| `auditor` | `…-auditor@` | `auditor` | — | `audit.read` + `catalog.read` 只读审计 |
| `finance` | `…-finance@` | `sales` | `finance.export`, `finance.fee.approve`, `finance.read`, `finance.receipt.write`, `finance.reconcile`, `finance.refund.execute`, `finance.refund.request`, `orders.read_all` | **独立财务授权**：到账/核销/退款请求与执行/冲销执行/手续费审批/导出（4 眼：admin 审批 + finance 执行） |
| `warehouse` | `…-warehouse@` | `sales` | `after_sales.register`, `fulfillment.document.write`, `fulfillment.logistics.write`, `fulfillment.pack`, `inventory.adjust`, `inventory.discrepancy.manage`, `orders.read_all` | 仓储：库存登记/盘点、装箱、单据、物流、签收；**无** `fulfillment.dispatch` |
| `dispatcher` | `…-dispatcher@` | `sales` | `after_sales.register`, `fulfillment.dispatch`, `fulfillment.document.write`, `inventory.correction.request`, `orders.read_all` | 独立发货授权 + 更正申请；无装箱/审批 |
| `corrections` | `…-corrections@` | `sales` | `inventory.adjust`, `inventory.correction.approve`, `inventory.correction.execute`, `inventory.correction.request`, `inventory.discrepancy.manage`, `orders.read_all` | 更正审批/执行（与申请人分离、独立 step-up）；差异/冻结管理 |

> 说明：仓库 011 明确 `admin` 不默认持有 `sales.write`、`business_admin` 不默认持有财务/出库/目录写；上表的直接权限是
> **按任务要求独立授予**的最小集合，不修改角色默认值、不改权限定义。`warehouse`/`dispatcher`/`corrections`/`finance`
> 的 `orders.read_all` 是履行跨公司仓储/财务职责所需的数据范围（与 `finance/shared.ts` 的 `hasAllOrderScope` 一致）。

### 3.2 客户企业、账户与买方确认

| key | 企业（短名） | 国家 | 等级 | 归属业务员 | 账户 | 买方确认 | 场景 |
|---|---|---|---|---|---|---|---|
| `cust_a` | TK2 Silver Customer A | USA | `tk2-silver`（8%） | `sales_b` | `a1`(A), `a2`(B), `a3`(C) | `a1`, `a2` 授权；`a3` 未授权 | 多子账号、多买方确认、订单/超付退款/履约、购物车 |
| `cust_b` | TK2 Gold Customer B | DEU | `tk2-gold`（15%） | `sales_b` | `b1`(A) | `b1` | 改价审批 + 手续费 + 多仓出库 + 售后/更正 |
| `cust_c` | TK2 Basic Customer C | FRA | `tk2-basic`（0%） | `sales_c` | `c1`(A) | `c1` | 到账冲销（UNPAID）、冻结/盘亏、待报价订单 |
| `cust_d` | TK2 Suspended Customer D | GBR | `tk2-basic` | `sales_a` | `d1`(A) | — | **停用**企业 + 停用账号（登录必须被拒） |
| `cust_e` | TK2 Onboarding Customer E | ESP | `tk2-basic` | `sales_a` | `e1`(A), `e2`(B) | — | 仅档案（无初始账号）→ 开户申请 A 批准、B 拒绝后重提批准 |

- 客户初始密码由 API 生成一次性临时密码（`must_change_password=true`）；安装器立即用该临时密码首次登录并改为随机强密码，删除临时密码记录。
- 买方确认授权通过真实 `POST /api/admin/companies/:id/buyer-authorizations` 建立（`cust_a` 两个授权买方 + 一个未授权账户）。
- 初始等级由安装器直接写 `customer_companies.tier_id`（当前无「手动指定等级」管理 API；生产等级由结算/台账自动晋升/降级；安装器仅作测试夹具，已在报告注明）。
- 停用通过真实 `PATCH /api/admin/companies/:id/status` + `PATCH /api/admin/customers/:id/status` 完成。
- 开户申请：`sales_a` 建档案 → `POST /api/sales/customer-requests` → `customer_approver` 以真实 `CUSTOMER_APPROVE` step-up 审批；B 请求被拒绝（带 note）后以 `resubmittedFromRequestId` 重提并批准。

### 3.3 真实 2FA 与凭据交付

- **真实 TOTP**：RFC 6238 SHA-1 / 6 位 / 30 秒 / ±1 窗口；服务端 `last_used_step` 严格递增防重放；`TotpClock` 按账户持久化 `lastUsedStep`，必要时等待下一个 30 秒窗口，**不重放、不绕过**。
- **真实 step-up**：`POST /api/auth/step-up {action,target,params,password,totpCode}` → 一次性 `X-Step-Up-Token`，绑定 action+target+params+session，5 分钟有效、一次性消费。安装/验证覆盖：`ACCESS_CHANGE`、`ROLE_SET`、`FLOOR_PRICE_CHANGE`、`FLOOR_EXCEPTION_APPROVE`、`CUSTOMER_APPROVE`、`REFUND_APPROVE`、`REFUND_EXECUTE`、`REVERSAL_APPROVE`、`REVERSAL_EXECUTE`、`INVENTORY_CORRECTION_APPROVE`、`INVENTORY_CORRECTION_EXECUTE`。
- **凭据文件**（0600，不打印内容）：
  - `test-kit/v2/.state/credentials-<project>.json`：内部账户邮箱/密码/TOTP secret/恢复码/最后使用 step；客户用户名/密码；`lastUsedStep` 用于幂等重跑与 `--verify`。
  - `test-kit/v2/.state/LOGIN_GUIDE-<project>.md`：登录信息表、2FA 绑定与 step-up 说明、otpauth URI、客户/买方确认说明、商品与场景摘要、生命周期命令与安全声明。
  - 巡检/验证/卸载/停用输出**不包含**任何密码、TOTP secret、恢复码、会话 cookie 或密钥。
- 登录方式：浏览器打开 `http://127.0.0.1:18092`，用指南中的邮箱/密码 + 当前 TOTP 码；客户用 `AK######A` 用户名/密码（默认无 TOTP）。也可用 `scripts/v1/totp.mjs --secret <secret>` 计算当前码。

## 4. 测试品牌与商品目录（10 产品 × 71 图）

- **独立测试品牌**：`brand-testkit-v2`（code `TK2`，`AOKING TestKit (Synthetic)`，`is_default_granted=false`）。产品/SKU 全部 `TK2-` 前缀；`style` 含 `TestKit batch <batchId>`；图片带 `AOKING TESTKIT · SYNTHETIC` 织标、`TEST DATA · AOKING TestKit · SYNTHETIC PRODUCT` 水印、产品代码与色点。客户只被授予测试品牌，正式 `brand-aoking` 目录对其不可见；不混入正式目录。
- **仓库/系列/标签**：`TK2-WH-EAST`、`TK2-WH-WEST`；4 系列（Urban / Trail / Voyage / Essentials）；6 功能标签（防泼水、电脑隔层、TSA 锁、轻量、再生面料、快取口袋）。
- **图片**：每产品 6 个角度（正面、45°、侧面、背面、材质细节、功能细节）+ 每个额外颜色 1 张颜色正面；共 **71 张** 1200×1200 JPEG（约 10 MB），`assets/products/manifest.json` 记录字节/SHA-256/尺寸/角度/颜色/主图。
- **SKU/颜色绑定**：主色 SKU 绑定 `front.jpg`；其余颜色 SKU 绑定 `front-<color>.jpg`；主图为首张 `front.jpg`；每个 active SKU 必须绑定本产品有效图片（发布条件）。图片分类：`GALLERY`(front/back)、`ANGLE`(45°/side)、`DETAIL`(材质/功能)、`COLOR`(色款正面)。
- **MOQ**：购物车/订单每 SKU 最小数量为 **10**（API 校验 `quantity must be a whole number from 10 to 1000000`）；场景订单均按 ≥10 设计；P2 砂岩米（库存 8）与 P4（0）/P10（0）因此不可下单，作为低库存/无库存负向样例。

| 产品 | 分类 / 系列 | 颜色 × SKU（基础价） | 库存（东/西） | 发布 | 覆盖点 |
|---|---|---|---|---|---|
| `TK2-URBAN-01` 都市通勤双肩包 22L | Business Backpacks / Urban | 曜石黑 $49、岩板灰 $49、深海蓝 $51 | 120/40、80/30、60/20 | ✅ | 有库存、多仓、多色、多价、3 色绑图 |
| `TK2-TREK-02` 山脊 35L 徒步背包 | Outdoor Packs / Trail | 苔原绿 $79、砂岩米 $79 | 8/3、6/2 | ✅ | **低库存**、冻结→释放演练 |
| `TK2-VOYAGE-03` 远行 20″ 登机箱 | Travel Luggage / Voyage | 珠光银 $129、香槟金 $135 | 28/12、14/6 | ✅ | 多仓、多价、底价 $115 |
| `TK2-EXPAND-04` 远行 28″ 托运箱 | Travel Luggage / Voyage | 石墨灰 $169、象牙白 $169 | 0/0、0/0 | ✅ | **无库存**（已发布但 available=0） |
| `TK2-MEET-05` 商务电脑公文包 15.6″ | Business Bags / Urban | 浓缩棕 $69、炭黑 $69 | 45/15、30/12 | ✅ | 底价 $59、超付退款订单 |
| `TK2-DUFFEL-06` 周末旅行袋 45L | Duffel & Gym / Voyage | 橄榄绿 $78、经典黑 $78 | 30/18、26/14 | ✅ | 15% 促销（$66.30）、底价 $62 |
| `TK2-SLING-07` 轻量斜挎包 8L | Everyday Carry / Urban | 信号橙 $32、曜黑 $34 | 9/0、7/0 | ✅ | **低库存**、固定价促销 $26 + 底价 $29 → 范围例外/BELOW_FLOOR |
| `TK2-ORGANIZER-08` 数码旅行收纳包 | Accessories / Essentials | 雾霾蓝 $22、石墨灰 $22 | 24/8、12/6 | ✅ | **冻结 SKU + OPEN 盘亏**、无冻结盘亏 |
| `TK2-COOLER-09` 户外保温手提包 18L | Outdoor Packs / Trail | 森林绿 $54、奶油白 $54 | 16/4、10/0 | ❌ 草稿 | **未发布**（发布条件已满足，可一键发布） |
| `TK2-KIDS-10` 儿童书包 16L | Kids & School / Essentials | 天空蓝 $38（active）、珊瑚粉 $38（**discontinued**） | 0/0、0/0 | ❌ 草稿 | **未发布 + 停售 SKU + 零库存**异常草稿 |

图片文件示例：`test-kit/v2/assets/products/TK2-URBAN-01/front.jpg`、`angle45.jpg`、`side.jpg`、`back.jpg`、`detail-material.jpg`、`detail-function.jpg`、`front-slate.jpg`、`front-navy.jpg`。生成器位于 `test-kit/v2/tools/generate-product-images.py`（Pillow + numpy；确定性 seed；7 进程并行；可复现）。

## 5. 定价与业务场景

### 5.1 定价数据（真实 API + step-up）

- **等级**：`tk2-basic` 0%、`tk2-silver` 8%（门槛 $1,500）、`tk2-gold` 15%（门槛 $3,000）；客户 A/B/C/D/E 分别 Silver/Gold/Basic/Basic/Basic。
- **促销**：`TK2 Weekender 15% Off`（百分比 1500bp，Duffel 两色，30 天，非叠加）；`TK2 Sling Fixed $26.00`（固定单价 2600，仅 signal，14 天）；`TK2 Expired Hiking Promo`（10 天前结束的草稿，过期条件样例，API 不接受时自动跳过并记录 warn）。
- **底价**（`business_admin` 以真实 `FLOOR_PRICE_CHANGE` step-up 写入）：Sling signal $29.00、Duffel olive $62.00、Briefcase espresso $59.00、Carry-On silver $115.00。
- **底价例外**（`admin` 以真实 `FLOOR_EXCEPTION_APPROVE` step-up 创建）：Sling signal + 促销 `promo_sling` + 客户 A 范围，允许最低 $26.00，7 天有效。
- **报价验证**（`GET /api/admin/pricing/quote`）：
  - 客户 A + Sling signal：`ok`，$26.00，`floorRequiredException=true`，命中例外（**BELOW_FLOOR 被授权**）；
  - 客户 B / C + Sling signal：`blocked`，`blockers: [below_floor_price]`（**BELOW_FLOOR 被阻断**）；
  - 客户 A + Duffel olive：`ok`，$66.30，`priceSource=promotion`；+ Urban obsidian：`ok`，$45.08（8% 等级），`priceSource=tier`。

> **015/016（`f7c8b5f`）说明**：P15 统一价格引擎已接入订单链路——订单参考价按等级/促销计算（Customer A Silver 8%：Urban 4,900→4,508、Briefcase 6,900→6,348、Duffel 15% promo 7,800→6,630；Customer B Gold 15%：Carry-On 12,900→10,965）。Test Kit 方案随之对齐：O1 计划价 = 等级/促销参考价（合计 $1,113.80，无需改价审批）；O2 参考 $634.80、到账 $644.80（超付 $10）；O3 计划价 $115.00/件（高于 Gold 参考 $109.65）触发真实 `PRICE_CHANGE` 审批，合计 $1,150.00、手续费 $6；因 Gold 15% 会低于 Carry-On $115 底价，015/016 轮不再设置 P3 底价（BELOW_FLOOR 仍由 P7 $26 促销 vs $29 底价 + 范围例外、P6/P5 底价验证）。**02d118a 轮**（P15 未接线）使用 base_reference + 参考价计划（$1,270 / $976），见 §3 与报告 §6.0。

> **与 02d118a 基线的关系**：本任务基线 `02d118a` 的订单仍为 `pricing_mode=base_reference`（P15 订单引擎接线是后续 task-24 范围的已知缺口，见 `IMPLEMENTATION_STATUS.md`/`PR_READINESS.md`）。因此 Test Kit 在**报价引擎/例外/促销/等级**层真实验证 BELOW_FLOOR（allowed vs blocked），订单层真实验证 `base_reference` + `PRICE_CHANGE` 审批；不伪造 02d118a 不存在的订单级 BELOW_FLOOR 审批。若在含 P15 接线的后续 HEAD 上安装，同一套数据（促销/底价/例外/等级）可直接用于订单级有效价验证；安装器与 `--verify` 不依赖 P15 专有接口。

### 5.2 业务场景（全部真实 API；批次/来源/依赖可追溯）

| 场景 | 客户 / 业务员 | 关键操作与数据 | 结果 / 依赖 |
|---|---|---|---|
| **O1 全链路履约** | A(`a1`) / `sales_b` | 10× Urban（黑）+ 10× Duffel（橄榄）（每行 MOQ=10）；购物车 → 提交订单 → 销售计划（参考价 $1,270）→ 买方接受 → 确认（Urban 东 6 西 4、Duffel 东 10，分仓预留）→ 财务：到账 $700 + $570 → 核销结算 $1,270（采购/业绩台账）→ 单据：PI 模板/规则/生成/签发/发布 → 装箱 3 箱 → 华东仓出库（1 次，20 件）→ 物流 → 签收（SIGNED_POD 证据）→ COMPLETED | `SETTLED`、`COMPLETED`；库存扣减（Urban 120→110、Duffel 30→20）；`shipment_dispatches`×1、`packing_cartons`×3、`order_documents`×1、`delivery_evidence`×1；多仓预留/多仓库存见 O6 与产品数据 |
| **O2 超付退款** | A(`a1`) / `sales_b` | 10× Briefcase $690；到账 $700（自动 goods $690 + overpay $10）→ 结算 `OVERPAID_PENDING_REFUND` → `finance` 申请 OVERPAYMENT 退款 $10 → `admin` `REFUND_APPROVE` step-up 批准 → `finance` `REFUND_EXECUTE` step-up 登记实退 → `SETTLED`；订单留作待出库 | `refund_requests`/`refund_executions`；4 眼分离；真实 TOTP |
| **O3 改价+手续费+多仓+售后+更正** | B(`b1`) / `sales_b` | 10× Carry-On（MOQ 10）；销售计划改价 $122 × 10（参考 $129×10）→ `PRICE_CHANGE` 审批（`bizadmin`）→ 买方接受 → 确认（华东 10）→ 到账 $700+$514 + 手续费 $6 申请/`bizadmin` 批准 → 结算 $1,220 → PI + 2 箱 + 华东出库 1 次 + 物流 + 签收 → COMPLETED → 售后登记（2 件破损退货）→ `bizadmin` 责任认定 → `dispatcher` 申请 `AFTER_SALES_RETURN` 更正（+2 至西仓）→ `corrections` 以 `INVENTORY_CORRECTION_APPROVE`/`EXECUTE` 两个独立 step-up 审批+执行 → 结案+统计 | `price_approval`、`fee_approvals`、`after_sales_cases`、`inventory_correction_requests`（executed）；库存 +2 |
| **O4 冲销 + 冻结/异常** | C(`c1`) / `sales_c` | 10× Organizer（雾霾蓝）$220；到账 $220（未核销）→ `finance` 创建 RECEIPT 冲销 → `admin` `REVERSAL_APPROVE` 批准 → `finance` `REVERSAL_EXECUTE` 执行 → 原收款保留但 `REVERSED`，订单 `UNPAID`；`warehouse` 盘点：账面 24 / 预留 10 / 实盘 3 → 强制冻结 → `inventory_sku_freezes` **ACTIVE** + `inventory_discrepancies` **OPEN**；另对石墨灰西仓记录 6→5 的 **OPEN 盘亏**（reserved 0，不触发冻结） | 冲销不改原流水；冻结/盘亏状态成为可操作数据；`OPEN` 盘亏 2 条 |
| **O6 冻结→释放 + 多仓预留** | C(`c1`) / `sales_c` | 10× Hiking（苔绿，低库存；东 8 + 西 2，MOQ 10）；确认**跨两仓预留**（东 8 / 西 2，未出库）；盘点东仓 8/预留 8/实盘 2 → 冻结 ACTIVE → `corrections` 以 `inventory.discrepancy.manage` 将盘亏置 **DISMISSED**（需 note，因 RESOLVED 要求已批准更正申请）并 `releaseFreeze:true` → 冻结 **RELEASED**；订单留作 `CONFIRMED`/`UNPAID` 待收款 | 多仓预留 + 冻结生命周期 ACTIVE→RELEASED；盘亏 DISMISSED（note） |
| **O7 待报价/待确认** | C(`c1`) / `sales_c` | 10× Organizer（石墨灰）提交订单，未保存计划/未确认 | `PENDING_CONFIRMATION` + reference quote |
| **购物车** | A(`a1`) | 保留 3 行（每行 MOQ 10）：Urban obsidian ×10、Briefcase charcoal ×10、Duffel black ×10；Sling signal（东仓库存 9）低于 MOQ，加购被拒 `insufficient_stock` | 交互式加购/下单/拒绝验证 |
| **通知/审计/经营** | 多角色 | 运行 outbox worker `--once`（仅站内，不真实外发）；查询 admin/sales/finance/customer 通知；查询 analytics overview/performance；审计日志与 `TESTKIT_V2_*` 标记 | 站内通知已投递、outbox delivered、审计动作覆盖财务/履约/RBAC/库存/客户审批 |
| **客户开户** | E / `sales_a` / `customer_approver` | 档案 → 申请 A 批准（真实 `CUSTOMER_APPROVE` step-up）→ 申请 B 拒绝（带 note）→ 重提 B → 批准 | 2 个客户账户（e1/e2）+ 拒绝/重提记录 |
| **停用客户** | D / `sales_a` | 企业+账号停用 | 登录被拒 |

**批次/来源/依赖**：
- 批次：`state.batchId`（如 `TK2-20261216-XXXXXX`）写入内部邮箱前缀、客户短名 `TK2 …`、产品 `style`、审计标记 details；
- 来源：所有账户/客户/商品/订单由安装器通过真实 API 创建，审计行 `actor_label` 为对应合成账户或 `bootstrap-cli` / `testkit-v2-cli`；
- 依赖：`state.scenarios.orders` 记录每个订单的 `orderId/orderNo/items/plan/priceApproval/dispatch/document/afterSales/finance` 关系；场景证据快照写入 `state.scenarios.evidence` 与 `report-<project>.json`。

## 6. 生命周期命令与安全守卫

```sh
scripts/v1/testkit-stack.sh up                       # 构建 clean HEAD、启动隔离栈 18092/55493、校验 001–014
scripts/v1/testkit-stack.sh kit --preview            # 只读：目标/守卫/schema/现有批次/影响范围（不打印密钥）
scripts/v1/testkit-stack.sh kit --install            # 一键安装（真实 API + 真实 TOTP/step-up）
scripts/v1/testkit-stack.sh kit --install --base-only# 仅账户/目录/定价（无交易，用于物理卸载演练）
scripts/v1/testkit-stack.sh kit --status [--json]    # 只读状态：批次/计数/媒体/交易/卸载可行性
scripts/v1/testkit-stack.sh kit --verify             # 全量验证（真实登录/媒体抓取/定价/场景/审计）
scripts/v1/testkit-stack.sh kit --retire             # 安全停用/归档（保留交易与审计）
scripts/v1/testkit-stack.sh kit --uninstall          # 无交易时物理清理；有交易时拒绝（退出码 4）
```

直接 CLI：`node test-kit/v2/bin/testkit.mjs --env-file <0600 env> <mode> [--allow-project <project>] [--json] [--base-only] [--batch <id>]`。

### 6.1 守卫（写入模式：`--install/--uninstall/--retire`）

| 条件 | 行为 |
|---|---|
| `NODE_ENV=production` 或 env 文件 `NODE_ENV/API_NODE_ENV=production` | **拒绝**（退出码 3）；不产生任何写入 |
| 受保护项目/端口：`akd-main-8087`、`akd-v1-uat`、`akdv1-real1215`、`akd4b05-verify`、`akdv1-p022-qa`、`akdv1-p022-qa-testpg`、`akdv1-devtest`；端口 `8087/8088/18889/55489/55490/55491` | **拒绝** |
| 非 `127.0.0.1` 目标、缺少 `TESTKIT_INSTANCE` 的非自有项目、项目名含 `prod` | **拒绝** |
| QA/RC 项目（`akdv1-v1-rc`、`akdv1-p022-qa`、匹配 `qa/rc/test/uat`） | 必须 `--allow-project <project>` 显式确认；否则拒绝 |
| 有 `TESTKIT_V2_INSTALL` 审计标记但无本地状态/凭据 | **拒绝**（防覆盖/防未授权接管；保留 `.state` 或换新栈） |
| `--retire` 后再次 `--install` | **拒绝**（retired 数据按设计保留；换新隔离栈） |

只读模式（`--preview/--status`）在 production/受保护目标上仍可运行，但明确输出 `INSTALL / UNINSTALL / RETIRE ARE BLOCKED`；不写入、不打印密钥。`--verify` 需要非阻断目标（真实登录/读取）。

### 6.2 幂等与重复安装

- `--install` 每次按自然键（邮箱、客户短名/代码、产品码、SKU 码、图片文件名+SHA、仓库码、等级/促销名、订单状态）与本地 `state` 对账：已存在则复用、缺失则补齐；重复执行不产生重复账户/产品/图片/订单/凭证。
- 每个账户的 TOTP `lastUsedStep` 持久化在 0600 凭据文件；重跑/`--verify` 按严格递增步进计算，必要时等待下一 30 秒窗口。
- 订单/审批/到账/结算/出库/更正等使用确定性幂等键（`tk2-<batch>-<scenario>-<step>`），重放返回原结果不重复写入。
- 若安装中断，`--install` 以 `status=installing` 的本地状态恢复；若本地 `.state` 丢失但 DB 有标记/数据，按 §6.1 拒绝而非重复创建。

### 6.3 卸载与安全停用

- `--uninstall` 先做**影响检查**，打印订单/到账/结算/退款/冲销/手续费/出库/单据/签收/售后/更正/冻结/盘亏/通知/买方授权等依赖计数与非 kit 基线。
  - **有关联交易**（任意订单/财务/履约/售后/更正记录）→ **拒绝物理删除**（退出码 4），提示 `--retire`；不删除任何行。
  - **无关联交易**（如 `--install --base-only` 批次）→ 仅按白名单删除 kit 自有行（内部账户/RBAC/MFA/会话、客户/买方授权/开户申请、商品/图片/媒体批次/SKU/库存、等级/促销/例外/价格历史、仓库/系列/标签、测试品牌），并仅删除这些图片在媒体卷中的文件；**不删表、不删卷、不删审计行、不触碰非 kit 数据**；随后校验 kit 残留为 0 且非 kit 基线不变，写入 `TESTKIT_V2_UNINSTALL` 审计标记，移除凭据内容。
- `--retire`：`internal_users` 置 `suspended` + 撤销其会话/未消费 step-up；客户企业/账号置 `suspended` + 撤销会话；kit 产品 `published=false`；kit 促销 `DISABLED`；有效底价例外 `REVOKED`；测试品牌 `active=false`。**保留**全部订单/财务/履约/售后/更正/库存流水与审计；写入 `TESTKIT_V2_RETIRE`；校验交易计数不变、非 kit 数据不变。重复 `--retire` 幂等。
- 两者均不执行 `docker compose down -v`、不删除卷/表、不重启/重建任何其他项目。

## 7. 安装/运行环境

- **推荐隔离栈**：`scripts/v1/testkit-stack.sh up`（project `akdv1-testkit-v2`、Web `18092`、PG `55493`、DB `akdv1_testkit_v2`、owner `akdv1_tk2_owner`、runtime `akdv1_tk2_runtime`、卷 `akdv1-testkit-v2_{postgres,media}_data`、label `com.aoking.direct.testkit`）。env 文件 `.env.v1-testkit-akdv1-testkit-v2` 自动生成 0600；`up` 从 clean HEAD 构建镜像并校验 001–014 checksum、health/ready、匿名会话 401、Real 登录 bundle。
- **在外部 QA/RC 栈使用**：提供该栈的 0600 env 文件（含 `COMPOSE_PROJECT_NAME/WEB_PORT/TESTKIT_PG_PORT 或 PG_PORT/POSTGRES_*/RUNTIME_DB_*`），加 `TESTKIT_COMPOSE_FILES`（comma-separated compose 文件，用于 `create-admin` 引导与媒体清点）与 `--allow-project <project>`；**不要**指向 8087/8088/18889/55489/55490/55491 或 QA 正在使用的业务数据。推荐为 Test Kit 单独建栈（如本任务的 `akdv1-testkit-v2`），避免与 QA 的 18090/55490 数据混用。
- **Node/runtime**：Node ≥ 22（使用仓库 `node_modules` 的 `pg`；在仓库根或带 `node_modules` 的 clean worktree 运行）；Docker + Compose v2 用于栈构建、`create-admin` 引导、outbox worker、媒体文件清点/清理。
- **图片再生成**：`<python-with-pillow> test-kit/v2/tools/generate-product-images.py --out test-kit/v2/assets/products --workers 7`。

## 8. 与 QA/RC/安全协作

- QA 的 `akdv1-p022-qa` 栈（18090/55490）、破坏性测试库（55491）与 RC 预留（8089/55492）**均未被本任务触碰**；Test Kit 使用独立 `akdv1-testkit-v2`（18092/55493）。
- 安全复核建议重点：守卫/归属/生产拒绝（`--install` 在 `NODE_ENV=production`/受保护目标）、凭据文件权限与 stdout 无泄露、TOTP 重放/step-up 绑定、卸载白名单与非 kit 不变式、retire 后账号禁用/会话撤销/产品下架/促销停用/例外撤销、图片媒体鉴权（匿名 401）与路径安全。
- 本 Test Kit 不发送任何真实企业微信/邮件/WS 消息；outbox worker 仅投递站内通知（`domain_outbox → notifications`）。

## 9. 故障与恢复

- 安装失败：状态保留在 `installing` + 已写入实体；重跑 `--install` 按自然键续装（真实 TOTP 步进持久化）。若需全新批次：在自己的隔离栈上重置 DB schema 后重跑 `scripts/v1/testkit-stack.sh up`（不要对 QA/RC/UAT/生产栈执行）。
- 凭据/状态丢失：若 DB 中仍有 kit 批次 → `--install` 拒绝；`--uninstall` 拒绝（无状态）；`--retire` 拒绝。保留 `.state` 或由负责人按审计标记人工处置；不得盲目删表/删卷。
- 卸载/停用后需要「干净重装」：`--uninstall`（仅无交易）后可重新 `--install`；`--retire`（有交易）后按设计保留归档证据，建议新建隔离栈。

## 10. 已知边界与未完成项（如实）

### 10.0 隔离栈实测发现的 02d118a 基线缺陷与 Test Kit 的适配（非本任务写域，未改业务源码/provision）

> **015/016（`f7c8b5f`）复测状态**：F1（followup 路由）已在 `be65b07` 修复；F2–F5+F5b（runtime 授权/G-07）已在 `f7c8b5f` 修复；**F8/G-24（`PRICE_FLOOR_CHANGED` 通知 payload/注册）在 `f7c8b5f` 仍未修**（实测 3 条死信，缺 `actorName`；已由 Lead 在 `c63dcc7`/`bf53b7a` 修复，Architect/QA 验 delivered）；P15 订单引擎已接线；`GET /api/admin/analytics/orders` 已可用。**Test Kit 在 015/016 轮已删除对应 workaround**（`customer_approver` 不再含 `followups.write`；5 项 runtime 兼容授权 probe 全部为真、未执行任何 GRANT；单据规则走真实 admin API）。**F6（`all_done` 缺 `COALESCE(effective,0)`）在 `f7c8b5f` 仍存在**（`service.ts:803`；实测首仓出库后订单提前 `SHIPPED`，第二仓出库 409），故 O1/O3 仍用单仓出库适配，多仓预留保留在 O6；**F6 已由 Lead 在 `bf53b7a` 修复，Architect 独立 runtime 两仓复验 PASS；TestKit 多仓代码已恢复但全量 verify 待下轮**。下列 F1–F8 为 02d118a 基线历史事实与当时适配；复测结果见 [实测报告](TEST_KIT_V2_TEST_REPORT.md) §8。

1. **最小权限账户访问 `/api/admin/*` 被 followups router 拦截（403）**：`app.ts` 把 `createFollowupCompleteRouter` 挂 `/api/admin`（~line 144）早于 `createAdminRouter`（line 151）；其 router 级 `requirePermission('followups.write')` 拦截后续 `/api/admin/*`（如 `customer-requests/:id/decision`、`audit-logs`）。`admin`/`business_admin` 默认有该权限；最小权限 `customer_approver`（auditor + direct）与 `auditor` 受影响。Kit 仅为 `customer_approver` 附加 `followups.write` 以完成真实审批（未改角色默认/源码），`auditor` 未加；建议改为具体路径挂载或调序。
2. **runtime 角色授权缺口（真实栈 500/409，集成测试用 owner 连接未暴露）**：
   - `v1_action_idempotency` 缺 `UPDATE` → `finishIdempotency()` 失败（单据/出库/装箱/签收/售后/更正等幂等动作 409 permission）；
   - `document_required_rules` 缺 `DELETE` → `PUT /api/admin/fulfillment/document-rules` 500；
   - `packing_cartons` 缺 `DELETE` → 重新保存装箱 409 permission；
   - `order_reservation_lines` 缺任何 `UPDATE` 列 → `postDispatch` 的 `SELECT ... FOR UPDATE` 报 permission denied。
   Kit 在**自有隔离栈**上检测并按最小权限补齐兼容授权（`UPDATE(resource_type, resource_id, result) ON v1_action_idempotency`、`DELETE ON document_required_rules`、`DELETE ON packing_cartons`、`UPDATE(quantity) ON order_reservation_lines`），写入 `state.scenarios.findings` 与报告；不修改 `provision-runtime-role.ts`/迁移。建议 backend-ops/Lead 在 provision 中补授权（或改 upsert/避免 DELETE/FOR UPDATE），并在 runtime 角色下补集成测试。
3. **跨仓分次出库被错误标记为全部出库（02d118a 缺陷；`f7c8b5f` 仍存在）**：`postDispatch` 的 `all_done` 查询 `bool_and(effective >= rl.quantity)` 使用 `LEFT JOIN` 且未 `COALESCE(effective,0)`；未出库仓库行的 `effective` 为 NULL，`bool_and` 忽略 NULL → 首次出库即 `all_done=true`，订单被置 `SHIPPED/EXHAUSTED`，第二次出库被拒 `order_not_dispatchable`。**015/016 复测确认 `f7c8b5f` 第 803 行仍未改**（`git show f7c8b5f:apps/api/src/fulfillment/service.ts`；be65b07/3ec8c35 同样未改），实测 O1 多仓预留首仓出库后订单提前 SHIPPED、西仓 4 件未出库。Kit 适配：O1/O3 仍采用**单仓出库**（华东）完成全链路；**多仓预留**保留在 O6（东 8 + 西 2，未出库）；多仓库存/多仓商品数据仍完整覆盖。修复 `COALESCE(effective,0)` 后，Kit 只需改 `scenarios.mjs` 的 O1/O3 allocations/dispatch 即可恢复两仓分次出库。**当前主仓 Test Kit 已把 O1/O3 恢复为两仓分次出库（面向 `bf53b7a`，verify 断言 `dispatches===2`），但未在修复 SHA 上重跑全量 install/verify（待下一轮）**；`f7c8b5f` 轮（单仓适配）证据保留在报告 §8。
4. **`PRICING_FLOOR_CHANGED` 通知死信**：4 次底价变更的 mandatory outbox 事件被 worker 置 `dead_letter`：`config_error: Unregistered notification event type; add it to the message registry.`（02d118a 通知消息注册表未注册该事件类型）。其余事件（到账/结算/发货/签收/账户审批/权限变更等）正常投递站内通知。建议在 `notifications/messages.ts` 注册该事件（mandatory 管理员通知）；Kit 如实记录死信并在报告列明。
5. **analytics 部分实现**：`GET /api/admin/analytics/overview`、`/performance` 与 `/api/sales/analytics/overview` 可用；`GET /api/admin/analytics/orders` 在 02d118a 返回 404（P30 订单分析端点未实现）。Kit 对 analytics 采用软校验（记录实际 HTTP，不阻断安装）。
6. **MOQ=10**（非缺陷）：购物车/订单每 SKU 最小数量 10（API：`quantity must be a whole number from 10 to 1000000`）；场景均按 ≥10 设计；P2 砂岩米（库存 8）、P4/P10（0）不可下单，作为低库存/无库存负向样例。


1. **P15 订单引擎接线**不在 `02d118a` 基线：订单按 `base_reference` + `PRICE_CHANGE` 审批；BELOW_FLOOR 在报价引擎/范围例外层验证（allowed vs blocked），未伪造订单级 BELOW_FLOOR 审批。后续含 P15 的 HEAD 可直接复用同一套定价数据；`--verify` 不依赖 P15 专有接口（若后续订单支持 `v1_engine`，可按需扩展断言）。
2. **015/016 兼容（已复测）**：schema 校验读取仓库 `apps/api/migrations/*.sql` 与 `schema_migrations` 全量对齐（001–014 必需；015/016 在仓库且目标库已应用、checksum 一致即自动接受，`schema_version` 接受 `v1.x`）；若目标库落后于仓库迁移，会明确报告 `missing migrations` 并要求先迁移，不自动迁移。**已在 clean `f7c8b5f`（001–016）完成安装/退役/幂等/守卫实测（verify 45/49，4 项非产品原因，见报告 §8）**；`bf53b7a` 全量复验待下轮；014 轮结果保留（§1/§3）。
3. **外部 QA/RC 栈**：`create-admin` 引导与媒体清点依赖 `TESTKIT_COMPOSE_FILES`/Docker；只在自有 `akdv1-testkit-v2` 栈实测，未在 QA/RC 栈安装（避免影响 QA 业务数据）。若需在 RC 使用，建议独立栈或 `--base-only` + `--allow-project`。
4. **经营分析端点**：`02d118a` 的 analytics 为部分实现；安装器/验证对 analytics 采用「软校验」——记录各端点实际 HTTP/错误，不阻断安装；实测结果见报告。通知/审计为硬校验。
5. **图片风格**：为 Pillow 程序化棚拍风合成渲染（非真实摄影），已明确测试标识/水印/织标、角度/材质/功能细节与颜色绑定；未使用旧 handover 包素材（旧包仅 009 基线、许可与批次标识需独立）。`TK2-SLING-07` 等个别款式为简化造型，未达影棚摄影级别。
6. **外部通道/真实设备/异地备份/生产部署**：均为 Owner/Environment gate，未执行，也不在本 Test Kit 范围。
