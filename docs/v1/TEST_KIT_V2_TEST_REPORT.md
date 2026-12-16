# AOKING Direct V1.0 · Test Kit v2 实测报告

更新：2026-12-16 · 执行：Test Kit 工程师（`test-kit`）· 任务：task-29
关联：[Test Kit v2 设计](TEST_KIT_V2.md) · [Test Suite 环境](TEST_ENV.md) · [RC Runbook](RC_RUNBOOK.md)

> **结论（两轮实测）**：
> 1) **014 轮**（clean `02d118a`，迁移 001–014）：全链路 PASS——生产禁用、`--preview`、`--install --base-only`、`--status`、无交易物理 `--uninstall`（幂等）、完整 `--install`、`--verify` **48/48**、重复安装幂等、有交易 `--uninstall` 拒绝（exit 4）、`--retire`、retired 后登录/再安装拒绝、守卫与凭据 0600/无泄密。详见 §1–§7。
> 2) **015/016 轮**（clean `f7c8b5f`，迁移 001–016；**`f7c8b5f` 基线 + 1 行 F6 补丁的验证环境，非 `c63dcc7`/`bf53b7a` 全量复跑**）：`--install`（PASS，16 迁移/6 订单/2 出库/1 售后+更正/163 通知/437 审计）、重复安装幂等、有交易 `--uninstall` 拒绝 exit 4、`--retire`、retired 后再安装拒绝、`--install --base-only`、无交易物理 `--uninstall`、守卫与生产禁用均 PASS；**G-07 无 workaround**（5 项 runtime 权限 probe 全 true、零兼容 GRANT、无 owner 规则回退）；P26 模板校验/P15 价格已适配；**verify 45/49**（4 项失败均为已知非产品原因：O1/O3 单仓适配 vs 两仓断言、notifications 计数窗口、f7c8b5f 缺 G-24 死信 ×3；详见 §8）；**F6 两仓分次出库由 Architect 在 `bf53b7a` 独立 runtime 复验 PASS，TestKit 多仓/`bf53b7a` 全量 verify 待下一轮**；**G-24 在 `f7c8b5f` 仍有 3 条 `PRICE_FLOOR_CHANGED` 死信**，由 Architect/QA 在 `c63dcc7`/`bf53b7a` 验证 delivered。详见 §8。
> **未在 QA/RC 栈安装、未真实外发/真实设备/生产部署**。**未 commit/push**（增量由 Lead 提交）。脱敏原始日志见 `test-kit/v2/evidence/`。

---

## 1. 结果矩阵

环境：独立隔离栈 `akdv1-testkit-v2` · Web `http://127.0.0.1:18092`（loopback）· PostgreSQL `127.0.0.1:55493` · DB `akdv1_testkit_v2` · owner `akdv1_tk2_owner` · runtime `akdv1_tk2_runtime` · 独立卷 `akdv1-testkit-v2_{postgres,media}_data` · 源码 clean worktree `02d118a` · 镜像 `akdv1-testkit-v2-{api,migrate,web}:02d118a` · 迁移 **001–014（14 个，SHA 与仓库对齐，`schema_version=v1.0`）**。
未触碰：8087、8088、18889/55489、55490、55491、QA `akdv1-p022-qa`（18090/55490）业务数据、RC 预留 8089/55492。

| # | 验证项 | 状态 | 证据（实际结果） |
|---|---|---|---|
| 1 | 隔离栈构建 + 001–014 迁移对齐 + health/ready/匿名 401/Real 登录 bundle | **PASS** | `scripts/v1/testkit-stack.sh up`（clean `02d118a`；14 files checksums match；`/api/health` ok、`/api/ready` ready、匿名 `/api/auth/session` 401） |
| 2 | 生产禁用：`NODE_ENV=production --install` | **PASS** | exit **3**，`Refusing to modify target: process NODE_ENV=production`；安装前后 DB `internal_users=0/products=0/audit_logs=0`（0 写入） |
| 3 | 受保护项目/端口/归属守卫（8087/8088/55489/55490/55491、QA、未知项目、外部项目需 `--allow-project`） | **PASS** | 5 类目标 `--install/--uninstall/--retire` 全部 exit **3**；`--allow-project` 仅显式确认外部测试栈；env 0644 exit 2；详见 §4 与 `02d118a-guard-tests.log` |
| 4 | `--preview`（只读影响检查） | **PASS** | 首次空栈 / base-only 后 / 完整安装后 / 卸载后 4 次；输出目标/守卫/schema/批次/依赖计数/非 kit 基线；不写入、不打印密钥 |
| 5 | `--install --base-only`（无交易批次；账户+客户+目录+定价） | **PASS** | 13 内部账户（真实 enroll/TOTP/登录 + RBAC step-up）、5 企业/8 客户账户/买方确认/停用/开户申请批准+拒绝+重提批准；10 产品、71 图、21 SKU；3 等级、3 促销、4 底价、1 例外、报价（A 允许 / B、C 阻断） |
| 6 | 真实 2FA / step-up | **PASS** | 所有 13 内部账户真实 `enrollment_required → enroll/start → enroll/verify`；`--verify` 逐账户真实 `mfa/verify` 登录；错误 TOTP 被拒；`step_up_challenges` 真实消费（ACCESS_CHANGE/ROLE_SET/FLOOR_PRICE_CHANGE/FLOOR_EXCEPTION_APPROVE/CUSTOMER_APPROVE/REFUND_*/REVERSAL_*/INVENTORY_CORRECTION_*） |
| 7 | `--status`（只读） | **PASS** | 批次/计数/媒体卷 71 文件/交易/卸载可行性/凭据 0600 路径；`--json` 可用 |
| 8 | 无关联交易 → 物理 `--uninstall` | **PASS** | 删除 kit 自有行（含 71 图片 + 71 媒体文件），kit 残留 0；非 kit 数据不变（products=0/users=0/companies=0/orders=0）；**审计行保留**（512→513，追加 `TESTKIT_V2_UNINSTALL`）；表/卷未删；凭据移除；重复 `--uninstall` 幂等；`02d118a-uninstall-base-only.log` |
| 9 | `--install` 完整安装（含业务场景） | **PASS** | 真实 API：6 订单（COMPLETED×2、CONFIRMED×3、PENDING_CONFIRMATION×1）、改价审批、超付退款、冲销、PI/装箱/出库/物流/签收、售后+更正、盘亏/冻结/释放、通知/审计；exit 0；`02d118a-install-full-complete.log`、`install-finalize-drain.log` |
| 10 | `--verify` 全量验证 | **PASS** | **48/48 checks passed, 0 failed**（`02d118a-verify-48of48.log`、`verify-report.json`）：真实 TOTP 登录 13 账户 + 角色/权限匹配 + 错误 TOTP 拒绝；客户登录/停用拒绝/4 买方授权；10 产品（8 发布+2 草稿）/71 图 SHA+1200×1200+逐张 HTTP 抓取+匿名 401；定价 BELOW_FLOOR/等级/促销；场景 DB 不变式；通知/审计/step-up；凭据 0600 |
| 11 | 重复 `--install` 幂等 | **PASS** | exit 0；账户/客户/产品/图片/SKU/订单/收付款均复用（`already present`/`already exists`/`skipping`），无重复实体；最终计数与首次一致（6 订单/6 到账/3 结算/71 图/21 SKU）；`02d118a-reinstall-idempotent.log` |
| 12 | 有关联交易 → `--uninstall` 拒绝物理删除（退出码 4） | **PASS** | exit **4**；影响：orders=6 receipts=6 settlements=3 refunds=1 reversals=1 feeApprovals=1 dispatches=2 documents=2 POD=2 after-sales=1 corrections=1；`REFUSING physical deletion`，提示 `--retire`，未删除任何行；`02d118a-uninstall-refused-transactions.log` |
| 13 | `--retire` 安全停用/归档 | **PASS** | 13 内部账户 suspended + 活跃会话 0；5 企业/8 账户 suspended；已发布产品 0（10 全部 unpublished）；3 促销 DISABLED；1 例外 REVOKED；品牌 active=false；交易保留（orders=6/receipts=6/dispatches=2/audit=814）；非 kit 不变；`TESTKIT_V2_RETIRE`；retired 管理员/客户登录 401；retired 后 `--install` 拒绝（exit 1）；`02d118a-retire.log`、`post-retire-invariants.log`、`retired-install-refused.log` |
| 14 | 凭据 0600 / 不泄密 | **PASS** | `.state/` 0700、`credentials-*.json`/`LOGIN_GUIDE-*.md`/`install-*.json`/`report-*.json` 均 0600；`git check-ignore` 确认 `.state/` 与 `.env.v1-testkit-*` 被忽略；对全部 install/verify/lifecycle 日志与 `evidence/` 扫描无 `Tk2!` 密码、`totpSecret`、`otpauth` secret、`recoveryCodes`；`02d118a-security-checks.log` |
| 15 | 015/016 栈（clean `f7c8b5f`，001–016） | **部分 PASS；verify 45/49（4 项已知非产品原因）；`bf53b7a` 全量待下轮** | 见 §8：`--install` exit 0（16 迁移/6 订单/2 出库/5 箱/2 单据/2 签收/1 售后+更正/冻结 ACTIVE 1+RELEASED 1/盘亏 OPEN 2+DISMISSED 1/通知 163/审计 437；G-07 零 workaround、F1 已修、P26/P15 已适配）；重复安装幂等、`--uninstall` 拒绝 exit 4、`--retire`、retired 后 install 拒绝、`--base-only`+物理卸载、守卫、生产禁用均 PASS；`--verify` 45/49。**F6 两仓分次出库由 Architect 在 `bf53b7a` 独立 runtime PASS；TestKit 多仓 verify 未完成/待下轮；G-24 由 Architect/QA 在 `c63dcc7`/`bf53b7a` 验 delivered** |
| 16 | 在 QA/RC 栈安装（`--allow-project`） | **NOT RUN** | 仅自有 `akdv1-testkit-v2` 实测；为避免影响 QA 18090/55490 数据未在 `akdv1-p022-qa`/RC 栈安装；需 QA/Lead 协调独立栈或 `--base-only` |
| 17 | 真实外发（企微/邮件/WS）、真实设备、异地备份、生产部署 | **NOT RUN / Owner gate** | 未执行；outbox worker 仅站内投递（`domain_outbox → notifications`），未配置/未调用任何外部通道 |

---

## 2. 实际执行的命令与环境

```sh
# 1) clean worktree（避免其他成员 WIP 混入）
git worktree add --detach /Users/hermes/Desktop/work/aoking-v1/.testkit-02d118a-run 02d118a
# （test-kit 文件同步到该 worktree；构建上下文 = clean 02d118a）

# 2) 隔离栈（project akdv1-testkit-v2；18092/55493；独立卷/env）
scripts/v1/testkit-stack.sh up
# → 14 migrations checksums match；health ok / ready / 匿名 401 / real-auth-login bundle

# 3) 生产禁用（退出码 3，0 写入）
NODE_ENV=production node test-kit/v2/bin/testkit.mjs --env-file .env.v1-testkit-akdv1-testkit-v2 --install

# 4) 只读预览
node test-kit/v2/bin/testkit.mjs --env-file .env.v1-testkit-akdv1-testkit-v2 --preview

# 5) 基础安装（无交易批次；用于物理卸载演练）
node test-kit/v2/bin/testkit.mjs --env-file .env.v1-testkit-akdv1-testkit-v2 --install --base-only
node test-kit/v2/bin/testkit.mjs --env-file .env.v1-testkit-akdv1-testkit-v2 --status
node test-kit/v2/bin/testkit.mjs --env-file .env.v1-testkit-akdv1-testkit-v2 --uninstall   # 物理清理（无交易）
node test-kit/v2/bin/testkit.mjs --env-file .env.v1-testkit-akdv1-testkit-v2 --uninstall   # 幂等重放

# 6) 完整安装（含业务场景）
node test-kit/v2/bin/testkit.mjs --env-file .env.v1-testkit-akdv1-testkit-v2 --install
node test-kit/v2/bin/testkit.mjs --env-file .env.v1-testkit-akdv1-testkit-v2 --verify
node test-kit/v2/bin/testkit.mjs --env-file .env.v1-testkit-akdv1-testkit-v2 --install    # 幂等重放
node test-kit/v2/bin/testkit.mjs --env-file .env.v1-testkit-akdv1-testkit-v2 --uninstall  # 有交易 → 拒绝（exit 4）
node test-kit/v2/bin/testkit.mjs --env-file .env.v1-testkit-akdv1-testkit-v2 --retire
node test-kit/v2/bin/testkit.mjs --env-file .env.v1-testkit-akdv1-testkit-v2 --install    # retired → 拒绝
```

- 环境文件：`/Users/hermes/Desktop/work/aoking-v1/.testkit-02d118a-run/.env.v1-testkit-akdv1-testkit-v2`（0600，未打印；工作树外不复制）；运行时 `.state/` 位于 `test-kit/v2/.state/`（0700/0600，git 忽略）。
- 关键 SHA：源码 `02d118a`；图片 manifest SHA-256 见 §5；镜像 tag `akdv1-testkit-v2-{api,migrate,web}:02d118a`。
- 时间：2026-12-16 06:00–07:05 PT（America/Los_Angeles）。

---

### 2.1 交付物 SHA-256（02d118a 实测时点；`test-kit/v2/evidence/02d118a-final-inventory.log`）

| 文件 | SHA-256 |
|---|---|
| `test-kit/v2/assets/products/manifest.json` | `03de3dea66e3ecf2491a51e7a1dccb20ece4cf866939cb75ffb71aab2f604bb0`（与 `TESTKIT_V2_INSTALL` 审计标记 `imageManifestSha` 一致；71 图共 10,440,395 bytes，全部 1200×1200） |
| `test-kit/v2/bin/testkit.mjs` | `1b8434880f3cf2f7bcb25ade182b426f9d8043fbb01f1a09e95e5161fd6357b8` |
| `test-kit/v2/lib/core.mjs` | `1db6899c32dd82a067e8814d7a146c98a6494ad2dfde426c07fab08f403aa8d4` |
| `test-kit/v2/lib/install.mjs` | `adec4a9722e15f33f70a0f41df32004f64a3db7ce0f0f76e96ca39d2a6579e9e` |
| `test-kit/v2/lib/scenarios.mjs` | `78a3797cfdbdf3c69bdbf197b0d66e515307a650636dfa345a14d4f6c35d6e9e` |
| `test-kit/v2/lib/lifecycle.mjs` | `95b435b213c5646bb68e82a09f546bfee27737f65f8b160d541cd9b876b33219` |
| `test-kit/v2/tools/generate-product-images.py` | `f5299bbe51f614e6b6d5653dea339dd8a2d5a63a0aa97bc6daf5f3911735a903` |
| `scripts/v1/testkit-stack.sh` | `77e40434a5581e5df2f6ed36ad86e02ee85d14f635a5f931cd93538a99ef353e` |
| `scripts/v1/testkit.compose.yml` | `c109066533a935234d323c83f22e9b08d7b9194042f5253fd1337e13ca429896` |
| `docs/v1/TEST_KIT_V2.md` | `6342181cd8540fad2c1816a509a0b27923be9c9ee982a0aa7954309a77435647` |
| `docs/v1/TEST_KIT_V2_TEST_REPORT.md` | 本文件（随后续修订变化；实测时点见 `evidence/02d118a-final-inventory.log`） |

> 注：`--verify` 48/48 与完整生命周期在 `lifecycle.mjs` 仅做 `--status --json` 静默输出微调**之前**执行；该微调不触碰 verify/lifecycle 逻辑，调整后已单独实测 `--status --json` 通过（`json ok: retired batch ... internal 13 products 10 images 71 orders 6`）。其余文件哈希与实测一致。

## 3. 最终实测结果（完整安装 / verify / 幂等 / 卸载拒绝 / retire）

运行批次：`TK2-20261216-269EAF` · install `90baa213-aec1-4823-a390-2572bc320430` · kit `2.0.0`（`02d118a` / 001–014）。脱敏日志：`test-kit/v2/evidence/`。

### 3.1 完整 `--install`（含业务场景）— PASS（exit 0）

- 账户/客户/目录/定价：13 内部账户（真实 TOTP + 真实 RBAC step-up）、5 企业/8 客户账户/4 买方确认/开户申请批准+拒绝+重提批准、10 产品/71 图/21 SKU、3 等级/3 促销/4 底价/1 例外/试算。
- 场景证据快照（DB，`02d118a-install-finalize-drain.log`）：
  - **订单 6**：COMPLETED×2（O1、O3）、CONFIRMED×3（O2 SETTLED/READY；O4、O6 UNPAID）、PENDING_CONFIRMATION×1（O7）；
  - **财务**：receipts=6、settlements=3、fee_approvals=1、refund_executions=1、reversals=1；采购/业绩台账与等级晋升（Silver $1,270 结算触发）正常；
  - **履约**：dispatches=2、packing_cartons=5、order_documents=2（PI）、delivery_evidence=2（SIGNED_POD）；
  - **售后/更正**：after_sales_cases=1（COMPLETED）、inventory_corrections=1 且 executed=1（AFTER_SALES_RETURN +2 on-hand）；
  - **库存**：inventory_sku_freezes ACTIVE=1（O4 P8 slateblue）+ RELEASED=1（O6 P2 moss）；inventory_discrepancies OPEN=2（O4 P8 slateblue 冻结盘亏 + P8 graphite 无冻结盘亏）+ DISMISSED=1（O6，带 note 释放冻结）；
  - **开户/买方**：customer_account_requests=3（CUST_E：A 批准 / B 拒绝 / B 重提批准）；buyer authorizations=4（a1、a2、b1、c1；a3 未授权）；
  - **通知/审计**：notifications=151、domain_outbox=44（outbox worker `--once` 分轮排空：末轮 19/19 投递；`PRICING_FLOOR_CHANGED`×4 死信，见 F8）；audit_logs 777 行、自 install 起 709 行、76 种 action。
- 安装过程中命中并记录的 02d118a 基线缺口/适配见 §6.0（F2–F6、F8；Kit 采用最小权限兼容授权/单仓出库/owner 规则回退，不修改业务源码/provision）。

### 3.2 `--verify` — PASS（48/48）

`02d118a-verify-48of48.log` / `verify-report.json`：
- `login.*` ×13：全部真实密码 + TOTP 登录成功；角色与有效权限匹配（admin 74、business_admin 37/41、auditor 2/6、sales 18、sales_writer 1、finance 25、warehouse 21、dispatcher 20、corrections 23）；`/api/auth/session` 返回 `mfa=verified`；
- `mfa.negative`：错误 TOTP（`000000`）→ HTTP 401 拒绝（无绕过）；
- 客户：Customer A 真实登录；suspended Customer D 登录被拒；目录仅见 8 个已发布测试品牌产品（`brand-testkit-v2`），2 个草稿隐藏；`TK2-EXPAND-04` 零库存列出；Hero 产品 8 图/1 主图/3 色 SKU 绑定/8 图可取；
- 图片：71/71 manifest SHA-256 匹配、1200×1200；71/71 经认证 `/api/media` 返回 JPEG 且字节一致；匿名 `/api/media` → 401；
- 定价：Customer A sling $26.00 命中范围例外（BELOW_FLOOR allowed）；Customer B/C `blocked[below_floor_price]`；Urban tier 8%→$45.08；Duffel promo 15%→$66.30；
- 场景不变式：O1/O3 COMPLETED+SETTLED；O2 超付退款→SETTLED；售后 COMPLETED + 更正 executed；O4 冲销→UNPAID + 冻结 ACTIVE + 2 OPEN 盘亏；O6 多仓预留 + 冻结→RELEASED + 盘亏 DISMISSED；O7 PENDING_CONFIRMATION；购物车 3 行（MOQ 10）；
- 通知/审计：worker 已运行、notifications>0、outbox delivered>0；`TESTKIT_V2_*` 标记齐全；21 个已消费 step-up（ACCESS_CHANGE×8、CUSTOMER_APPROVE×2、FLOOR_EXCEPTION_APPROVE×1、FLOOR_PRICE_CHANGE×4、INVENTORY_CORRECTION_APPROVE/EXECUTE×1、REFUND_APPROVE/EXECUTE×1、REVERSAL_APPROVE/EXECUTE×1）；76 种审计 action；
- 凭据：0600；非 kit 数据全 0 且未被改动。

### 3.3 重复 `--install` 幂等 — PASS（exit 0）

`02d118a-reinstall-idempotent.log`：`resuming existing batch`；13 账户登录复用（无重复 enrol）；客户/买方授权已存在复用；71 图 `already present`；21 SKU/库存复用；4 底价/例外 `already ...`；O1–O7 全部 `already ...`/`skipping` 或仅对账后阶段；无重复订单/收付款/账户/产品/图片；最终计数与首次一致（6 订单等）。

### 3.4 有关联交易 → `--uninstall` 拒绝 — PASS（exit 4）

`02d118a-uninstall-refused-transactions.log`：打印依赖计数（orders=6、receipts=6、settlements=3、refunds=1、reversals=1、feeApprovals=1、dispatches=2、documents=2、POD=2、after-sales=1、corrections=1）与非 kit 基线；`REFUSING physical deletion ... Use --retire`；**未删除任何行**。

### 3.5 `--retire` 安全停用/归档 — PASS（exit 0）

`02d118a-retire.log` + `02d118a-post-retire-invariants.log`：
- 13 内部账户 `suspended`、5 企业 `suspended`、8 客户账户 `suspended`；kit 账户活跃会话 0；未消费 step-up 置 EXPIRED；
- 已发布产品 0（10 全部 `published=false`，草稿保留）；促销 3 个 `DISABLED`；底价例外 1 个 `REVOKED`；测试品牌 `active=false`；
- 交易保留：orders=6（2 COMPLETED/SETTLED、1 CONFIRMED/SETTLED/READY、2 CONFIRMED/UNPAID、1 PENDING_CONFIRMATION）、receipts=6、dispatches=2、audit=814；非 kit 数据不变；
- retired 管理员登录 → 401；retired 客户 A 登录 → 401；retired 后 `--install` 被拒绝（`holds a RETIRED Test Kit batch`，exit 1）；
- `TESTKIT_V2_RETIRE` 追加；重复 `--retire` 幂等（`already retired`）。

### 3.6 无交易物理 `--uninstall`（`--base-only` 批次）— PASS

`02d118a-uninstall-base-only.log` + `status-after-uninstall.log` + `preview-before-uninstall.log`：
- `--base-only` 安装（13 账户/5 企业/8 账户/10 产品/71 图/21 SKU/定价）→ preview 显示 `NO business transactions → physical delete allowed`；
- `--uninstall` 删除 kit 自有行（含 71 图片 + 71 媒体卷文件、21 SKU、10 产品、3 等级、3 促销、4 底价历史、1 例外、13 内部账户/RBAC/MFA/会话、5 企业/8 客户账户/3 开户申请/4 买方授权、品牌等）；kit 残留 0；
- 非 kit 数据不变（products=0/users=0/companies=0/orders=0）；**审计行保留**（512→513，追加 `TESTKIT_V2_UNINSTALL`）；表/卷未删；凭据内容移除；重复 `--uninstall` 幂等；
- 之后 `--status` 显示 `status=uninstalled`、kit 实体 0；`--preview` 可开启新批次（本报告完整安装即在其后新建批次 `TK2-20261216-269EAF`）。

## 4. 守卫实测（生产/受保护/归属）— PASS

证据：`test-kit/v2/evidence/02d118a-guard-tests.log`、`02d118a-security-checks.log`。写入模式（`--install/--uninstall/--retire`）实测退出码与输出：

| 目标（env 文件构造，指向本地隔离栈 DB/端口） | 触发条件 | `--install` | `--uninstall` | `--retire` | 结果 |
|---|---|---|---|---|---|
| `protected-8087` | 受保护项目 `akd-main-8087` + 端口 8087/55489 | exit 3 | exit 3 | exit 3 | 拒绝；`project akd-main-8087 is a protected real/UAT/QA stack; port 8087 is protected` |
| `protected-qa` | 受保护项目 `akdv1-p022-qa` + 端口 18090/55490 | exit 3 | exit 3 | exit 3 | 拒绝；QA 栈保护 |
| `external-rc` | 外部 QA/RC `akdv1-v1-rc`（8089/55492），未 `--allow-project` | exit 3 | exit 3 | exit 3 | 拒绝；`requires explicit --allow-project akdv1-v1-rc` |
| `external-rc` + `--allow-project akdv1-v1-rc`（仅 `--preview`） | 显式允许 | — | — | — | `ownership=external-test · writeAllowed=true`（仅预览；未执行写入） |
| `unknown-project` | `some-other-app`，无 `--allow-project` | exit 3 | exit 3 | exit 3 | 拒绝；`not a recognised Test Kit/QA/RC stack` |
| `env-production` | env 文件 `NODE_ENV=production` | exit 3 | exit 3 | exit 3 | 拒绝；`env file NODE_ENV/API_NODE_ENV=production` |
| 进程 `NODE_ENV=production` + `--install`（真实 env） | 生产 | exit 3 | — | — | 拒绝；DB 0 写入（`internal_users=0/products=0/audit_logs=0`） |
| 进程 `NODE_ENV=production` + `--preview`（真实 env） | 生产只读 | — | — | — | 只读允许；输出 `productionBlocked=true`、`writeAllowed=false`、`INSTALL ... BLOCKED` |
| env 文件权限 0644 | 非 0600 | exit 2 | — | — | `Env file must be a regular 0600 file` |
| 受保护项目 `--preview` | 只读 | — | — | — | 输出 `INSTALL / UNINSTALL / RETIRE ARE BLOCKED` / `ownership=unknown` / 具体 guard block；不写入 |

- 归属/防覆盖：有 `TESTKIT_V2_INSTALL` 标记但无本地状态 → `--install` 拒绝（代码路径）；retired 批次 → `--install` 拒绝（实测 exit 1）；uninstalled 批次 → 归档旧状态后允许开新批次（实测）。
- 环境文件必须 owner-only 0600；`.env*`、`.state/` 均被 git 忽略（`git check-ignore` 实测）。
- 未在 8087/8088/18889/55489/55490/55491 或 QA 18090/55490 上执行任何写操作；守卫测试仅对本地隔离栈做只读探测/拒绝验证。

## 5. 素材与图片证据

- 生成器：`test-kit/v2/tools/generate-product-images.py`（Pillow 12.3.0 + numpy 2.3.5；内部 2400×2400，LANCZOS 下采样 1200×1200，JPEG quality 90；7 进程并行；确定性 seed=20261216）。
- 数量：**10 产品 × (6 角度 + 额外颜色正面) = 71 张**；每款 ≥6 个不同角度（正面/45°/侧面/背面/材质细节/功能细节），多色产品额外提供 `front-<colour>.jpg` 并绑定到对应颜色 SKU。
- 标识：独立测试品牌 `AOKING TESTKIT` 织标 + `TEST DATA · AOKING TestKit · SYNTHETIC PRODUCT` 水印 + 产品代码 + 色点；全部为合成渲染，不含真实品牌/真实商品摄影。
- `assets/products/manifest.json`：记录每张图的 `file/width/height/bytes/sha256/angle/colorKey/colorHex/primary`；安装器上传前逐张校验 SHA-256。
- 实测（`--status`/`--verify`）：DB 中 71 张图 `sha256` 与 manifest 全部匹配、`width_px/height_px=1200×1200`；素材卷文件 71 个；认证 `/api/media/:id` 逐张 200（`image/jpeg`、字节数与 manifest 一致）；匿名 `/api/media/:id` → 401。
- 图片 SHA-256 清单：`test-kit/v2/assets/products/manifest.json`（随交付文件；`manifest.json` SHA-256 记录于 install 审计标记 `imageManifestSha`）。

产品覆盖矩阵（与 `--status`/`--verify` 实际数据一致）：见 `TEST_KIT_V2.md` §4；实测计数：产品 10（发布 8、草稿 2）、图片 71、SKU 21（active 20 + discontinued 1）、库存行 31（2 仓；无库存产品无库存行）、冻结 1 ACTIVE + 1 RELEASED、盘亏 2 OPEN + 1 RESOLVED。

---

## 6. 已知缺口 / 未运行 / 发现

### 6.0 实测发现的 02d118a 基线缺陷与 Test Kit 的适配（非本任务写域；未改业务源码/provision/migrations）

| # | 发现 | 影响 | Kit 适配 / 建议 |
|---|---|---|---|
| F1 | `app.ts` 中 `createFollowupCompleteRouter`（挂 `/api/admin`，~line 144）早于 `createAdminRouter`（line 151），其 router 级 `requirePermission('followups.write')` 拦截后续 `/api/admin/*` | 最小权限的 `customer_approver`/`auditor` 访问开户审批、`/api/admin/audit-logs` 等 403；默认 admin/business_admin 不受影响 | 仅给 `customer_approver` 附加 `followups.write` 完成真实审批；`auditor` 未加并如实记录；建议改为具体路径挂载或调序 |
| F2 | runtime 角色缺 `UPDATE ON v1_action_idempotency`；`finishIdempotency()`（P24–P29 幂等动作）在真实栈 409 permission；集成测试用 owner 连接未暴露 | 真实运行下单据/出库/装箱/签收/售后/更正等失败 | Kit 在自有隔离栈检测并**最小权限补齐**：`GRANT UPDATE (resource_type, resource_id, result) ON v1_action_idempotency`；建议 provision 补授权并加 runtime 角色集成测试 |
| F3 | runtime 角色缺 `DELETE ON document_required_rules`；`putDocumentRules()` 先 DELETE 再 INSERT | `PUT /api/admin/fulfillment/document-rules` 500 | Kit 兼容授权 `GRANT DELETE ON document_required_rules`（并保留 owner 回退）；建议改 upsert 或补 DELETE |
| F4 | runtime 角色缺 `DELETE ON packing_cartons`；`savePacking()` 先删后插 | 重新保存装箱 409 permission | Kit 兼容授权 `GRANT DELETE ON packing_cartons`；建议补授权 |
| F5 | runtime 角色缺任何 `UPDATE` 列于 `order_reservation_lines`，`postDispatch()` 用 `SELECT ... FOR UPDATE` | 出库 409 permission | Kit 兼容授权 `GRANT UPDATE (quantity) ON order_reservation_lines`（最小列）；建议补授权或改锁方式 |
| F6 | `postDispatch()` `all_done` 查询 `LEFT JOIN` 未 `COALESCE(effective,0)` → 首次出库即判全部出库；跨仓分次出库订单被提前置 `SHIPPED/EXHAUSTED`，第二次出库 `order_not_dispatchable` | **跨仓分次出库在 02d118a 不可用**（单仓一次出库可用） | Kit 适配：O1/O3 单仓（华东）出库完成全链路；**多仓预留**保留在 O6（东 8+西 2，未出库）；多仓库存/多仓商品数据完整。修复 `COALESCE(effective,0)` 后可把 O1/O3 恢复为两仓分次出库（仅改 `scenarios.mjs` allocations/dispatch） |
| F7 | 购物车/订单 MOQ=10（非缺陷，业务规则） | qty<10 被拒 `invalid_quantity`；Sling signal 东仓 9 件低于 MOQ，加购被拒 `insufficient_stock` | 场景均按 ≥10 设计；P2 砂岩米（8）、Sling signal（9）、P4/P10（0）作为低库存/无库存/低于 MOQ 负向样例 |

> **后续修复状态（更正）**：F1（followup 路由顺序）在 `be65b07` 修复；**F6（`all_done` 缺 `COALESCE`）在 `be65b07`/`2dff901`/`f7c8b5f` 均未修复**（此前“已修”记录错误；TestKit 015/016 轮实测复现），直到 **`bf53b7a`** 才修为 `COALESCE(effective,0)` 并由 Architect 真实 runtime 两仓分次出库 PASS；**F2–F5 + `inventory_correction_requests` INSERT status 在 `2dff901` 仍未修 → `f7c8b5f` 修复**；**G-24 payload 在 `c63dcc7` 修复**。本报告 §1–§7 为 014 基线（`02d118a`）实测；§8 为 015/016 轮（`f7c8b5f` + 1 行 F6 补丁）结果与限制。

1. **015/016 复测（见 §8）**：§1–§7 为 014 基线（`02d118a`）实测；015/016 轮已在 clean `f7c8b5f`（001–016，+1 行 F6 补丁环境）完成 install/verify 45/49/幂等/卸载拒绝/retire/守卫/生产禁用，并记录 F6/G-24 限制与 `bf53b7a` 待复验项（§8）。`bf53b7a` 全量 TestKit install/verify 为下一轮待办。
2. **P15 订单接线**：`02d118a` 尚无订单级统一价格引擎（`pricing_mode=base_reference`）。订单场景用参考价 + `PRICE_CHANGE` 审批；BELOW_FLOOR 以报价引擎 + 范围/期限底价例外验证（客户 A 允许 $26.00 命中例外；客户 B/C `blocked: below_floor_price`）。若在含 P15 的 015 栈安装，同一套等级/促销/底价/例外数据可直接验证订单有效价；`--verify` 不依赖 P15 专有接口。
3. **基线路由顺序发现（非本任务写域）**：`app.ts` 将 `createFollowupCompleteRouter` 挂在 `/api/admin`（约 line 144）早于 `createAdminRouter`（line 151），其 router 级 `requirePermission('followups.write')` 会拦截后续 `/api/admin/*`（如 `customer-requests/:id/decision`、`audit-logs`）。`admin`/`business_admin` 默认有 `followups.write` 故常规流程不暴露；最小权限 `customer_approver` 与 `auditor` 会 403。Kit 为 `customer_approver` 临时授予 `followups.write` 以完成真实审批（未改角色默认/源码/权限定义），`auditor` 未加；建议后端把 followup 路由改为具体路径或调整挂载顺序；若最新 HEAD 已修可移除该 workaround。
4. **外部 QA/RC 栈**：未在 `akdv1-p022-qa`/RC 栈安装（避免影响 QA 18090/55490 数据）；支持 `--allow-project <project>` + env `TESTKIT_COMPOSE_FILES`，但未实测。
5. **analytics**：`02d118a` 的经营分析为部分实现；安装器/验证对 analytics 软校验（记录各端点 HTTP/错误，不阻断安装），通知/审计为硬校验；实测结果见 §3。
6. **图片风格**：程序化棚拍风合成渲染，非真实摄影；个别款式（如 Sling）为简化造型。
7. **旧 handover UAT kit**：未复用其 80 张图/009 逻辑（避免 009 兼容与品牌/批次混用）；全部素材由本 Test Kit 生成器独立产出。
8. **未 commit/push**：所有文件由 Lead 统一提交；`.state/`（凭据/指南/报告/证据）与 `.env*` 不入库。

---

## 7. 交付文件与可提交清单（均未 commit）

| 文件/目录 | 入库 | 说明 |
|---|---|---|
| `test-kit/v2/bin/testkit.mjs`、`lib/*.mjs`、`data/*.mjs`、`tools/*.py`、`README.md`、`.gitignore` | ✅ | 源码/文档；`.gitignore` 排除 `.state/`、`__pycache__` |
| `test-kit/v2/assets/products/**`（71 图 + manifest） | ✅ | 约 10 MB 二进制素材；无凭据/密钥 |
| `scripts/v1/testkit-stack.sh`、`scripts/v1/testkit.compose.yml` | ✅ | 隔离栈脚本/overlay；env 自动生成于仓库根 `.env.v1-testkit-*`（`.gitignore` 已有 `.env*`） |
| `docs/v1/TEST_KIT_V2.md`、`docs/v1/TEST_KIT_V2_TEST_REPORT.md` | ✅ | 设计/使用 + 本报告 |
| `test-kit/v2/evidence/**` | ✅ | 脱敏实测日志（安装/verify 48/48/幂等/卸载拒绝/retire/守卫/安全自检/verify 报告；已扫描无凭据；约 112 KB） |
| `test-kit/v2/.state/**` | ❌ | 0600 凭据/2FA 指南/状态/报告/证据；`.gitignore` 排除；卸载后凭据内容被替换为说明 |
| `.env.v1-testkit-akdv1-testkit-v2`（worktree 根） | ❌ | 0600 栈密钥；`.env*` 忽略；不复制/不打印 |

**安全自检（提交前建议由 Lead 复核）**：`git status --short` 中不得出现 `.state/`、`.env.v1-testkit-*`、`credentials-*`、`LOGIN_GUIDE-*`；`grep -R "Tk2!" test-kit/v2 docs/v1 scripts/v1 | grep -v '.state'` 应只命中生成器密码格式说明/文档（不含实际密码）；实测日志（`/tmp/tk2-*`、`.state/report-*.json`）不入库。

---

## 8. 015/016 栈复测（clean `f7c8b5f`，迁移 001–016；Test Kit 增量未提交）

> **基线与边界（引用时务必按此）**：本轮在 clean worktree `.testkit-f7c8b5f-run`（`f7c8b5f`，001–016，镜像 `akdv1-testkit-v2-{api,migrate,web}:f7c8b5f`）执行；**F6 修复前**的 `f7c8b5f` 全量链用于安装/退役/幂等/守卫证据；**F6 的 1 行修复**（`COALESCE(effective,0)`）已应用到 worktree 源并重建 API 镜像（等价 `bf53b7a` 的 fulfillment 修复），Test Kit 的 O1/O3 也已恢复两仓分次出库代码，但**未及在修复镜像上重跑全量 `--install`/`--verify`**。因此：**本报告不宣称“015/016 全过”**；F6 两仓由 Architect 在 `bf53b7a` 独立 runtime 复验 PASS；G-24 由 Architect/QA 在 `c63dcc7`/`bf53b7a` 验证 delivered；**`f7c8b5f` 本身仍有 F6 与 G-24**（见下）。未拉取 `bf53b7a`/`c63dcc7` 的其他文档/QA 改动，未改动 QA/RC/真实栈。脱敏日志：`test-kit/v2/evidence/f7c8b5f-*`。

### 8.1 环境与重置（自有隔离栈）

- 自有栈 `akdv1-testkit-v2`：Web `127.0.0.1:18092`、PG `127.0.0.1:55493`、DB `akdv1_testkit_v2`、env 0600（沿用同一 `TESTKIT_INSTANCE`，卷不删）；重建时：清空自有栈 DB schema → 用 `akdv1-testkit-v2-migrate:f7c8b5f` 迁移 **16 个（001–016）**、`schema_version=v1.0`；清空自有媒体卷中旧合成图（143 个旧文件；卷保留）；移除运行时 `.state`。
- 镜像：`akdv1-testkit-v2-api:f7c8b5f`、`akdv1-testkit-v2-migrate:f7c8b5f`、`akdv1-testkit-v2-web:f7c8b5f`（构建源 `f7c8b5f`；API 镜像在 F6 单行补丁后重建，用于备选多仓复验，未用于最终 install/verify 记录）。
- G-07 预检（安装前，runtime 角色）：`v1_action_idempotency` UPDATE=true、`document_required_rules` DELETE=true、`packing_cartons` DELETE=true、`order_reservation_lines` UPDATE=true、`inventory_correction_requests` status INSERT=true（`02d118a` 的 5 项缺口在 `f7c8b5f` 已全部修复）。

### 8.2 015/016 实测结果（`f7c8b5f` 基线 + 单仓适配）

| 项目 | 结果 | 证据 |
|---|---|---|
| 生产禁用（`NODE_ENV=production --install`） | **PASS** exit 3；`--preview` 只读 BLOCKED | `f7c8b5f-guards.log` |
| 守卫（受保护 8087/QA、外部 RC、未知项目、env production） | **PASS** `--install/--uninstall/--retire` 全 exit 3；env 0644 exit 2；`--allow-project` 仅预览允许 | `f7c8b5f-guards.log` |
| `--preview` / `--status` | **PASS** 16 迁移校验；空栈/安装后/卸载后/停用后 | `f7c8b5f-base-*`、`f7c8b5f-status-retired.json` |
| `--install --base-only` | **PASS** exit 0；13 账户/5 企业/8 账户/10 产品/71 图/21 SKU/定价/例外 | `f7c8b5f-base-install.log` |
| 无交易物理 `--uninstall` | **PASS** exit 0；删除 kit 自有行 + 71 媒体文件，kit 残留 0，非 kit 不变，审计保留，表/卷未删，重复卸载幂等 | `f7c8b5f-base-uninstall.log` |
| 完整 `--install`（6 场景） | **PASS** exit 0；batch `TK2-20261216-D3B23E` / install `3f2066f8-…`；见 §8.3 | `f7c8b5f-install-full.log` |
| 重复 `--install` 幂等 | **PASS** exit 0；`resuming`、`already …`/`skipping`，无重复实体 | `f7c8b5f-reinstall-idempotent.log` |
| 有交易 `--uninstall` 拒绝 | **PASS** exit 4；未删行，提示 `--retire` | `f7c8b5f-uninstall-refused.log` |
| `--retire` | **PASS** exit 0；13 用户/5 企业/8 账户 suspended、会话撤销、8 产品下架、3 促销停用、1 例外撤销；交易/审计保留；`TESTKIT_V2_RETIRE` | `f7c8b5f-retire.log` |
| retired 后 `--install` | **PASS** 拒绝 exit 1 | `f7c8b5f-retired-install-refused.log` |
| `--verify` | **45/49（4 FAIL，均非产品失败，见 §8.4）** | `f7c8b5f-verify-45of49.log` |
| G-07 workaround | **已移除**：安装日志无兼容 GRANT、无 owner 写规则回退；5 项 probe 安装前全 true | `f7c8b5f-install-full.log`、§8.1 |
| F1（followup 路由） | **已修**：`customer_approver` 直接权限仅 `[customers.approve, customers.read_all, notifications.read]`（无 `followups.write`），开户审批（批准/拒绝/重提）真实通过 | `f7c8b5f-install-full.log` |
| P26 模板校验 | **已适配**：`{{order_no}}/{{customer_name}}/{{order_total}}` 被 400 拒绝；改为 `{{orderNo}}/{{companyName}}/{{totalUsd}}` 后生成/签发/发布 PI 成功 | `f7c8b5f-install-full.log` |
| P15 订单引擎 | **已适配**：订单参考价 = 等级/促销（O1 $1,113.80；O2 $634.80 + $10 超付；O3 Gold 参考 $109.65 → 计划 $115.00 触发真实 PRICE_CHANGE 审批）；015/016 轮不设 P3 底价（Gold 15% 会低于 $115 底价）；BELOW_FLOOR 仍由 P7 范围例外/B、C 阻断验证 | `f7c8b5f-install-full.log` |
| G-24（`PRICE_FLOOR_CHANGED`） | **`f7c8b5f` 仍有死信 ×3**（`Missing required field "actorName"`）；已由 Lead 在 `c63dcc7`/`bf53b7a` 修复，Architect/QA 验证 delivered；**TestKit 未在 `c63dcc7`/`bf53b7a` 重装** | `f7c8b5f-install-full.log`、`f7c8b5f-verify-45of49.log` |
| F6（跨仓分次出库） | **`f7c8b5f` 仍存在**（`service.ts:803` `bool_and(effective >= rl.quantity)` 无 COALESCE）；实测 O1 多仓预留首仓出库后订单提前 `SHIPPED/EXHAUSTED`、西仓 4 件未出库、第二仓 409 `order_not_dispatchable`；**已由 Lead 在 `bf53b7a` 修复，Architect 独立 runtime 两仓复验 PASS**；TestKit 015/016 轮采用单仓出库适配，两仓代码/修复镜像已就绪，**多仓 verify 未完成/待下轮** | `f7c8b5f-final-run.log`（首次多仓尝试）、§8.3 |
| analytics | **全部可用**：`admin_overview`、`admin_orders`、`bizadmin_performance`、`sales_b_overview` 均 ok（`02d118a` 的 `admin_orders` 404 已解决） | `f7c8b5f-install-full.log` |

### 8.3 015/016 完整安装证据快照（`f7c8b5f-install-full.log`）

- batch `TK2-20261216-D3B23E` · install `3f2066f8-7bd9-409b-9782-8dd13cde5dba`；16 迁移 checksum 对齐、`schema_version=v1.0`。
- **订单 6**：COMPLETED×2（O1、O3）、CONFIRMED×3（O2 SETTLED/READY；O4、O6 UNPAID）、PENDING_CONFIRMATION×1（O7）。
- **财务**：receipts=6、settlements=3、fees=1、refunds=1（超付）、reversals=1（收款冲销）；O1 $1,113.80、O2 $634.80+$10、O3 $1,150.00（PRICE_CHANGE 审批后）。
- **履约**：dispatches=2（O1 华东 20 件、O3 华东 10 件；单仓适配）、packing_cartons=5、order_documents=2（PI 生成/签发/发布）、delivery_evidence=2（SIGNED_POD）；两单均 COMPLETED。
- **售后/更正**：after_sales_cases=1（COMPLETED）、inventory_corrections=1 且 executed=1（AFTER_SALES_RETURN +2 到西仓）。
- **库存**：freezes ACTIVE=1（O4 slateblue）+ RELEASED=1（O6 moss）；discrepancies OPEN=2 + DISMISSED=1；O6 多仓预留（东 8+西 2）保持。
- **开户/买方**：account_requests=3；buyer authorizations=4；cust_d suspended。
- **通知/审计**：notifications=163、domain_outbox=46（worker 分轮；`PRICE_FLOOR_CHANGED`×3 死信见 G-24）；audit rows（自 install）437；21 个 step-up consumed（ACCESS_CHANGE×8、CUSTOMER_APPROVE×2、FLOOR_PRICE_CHANGE×3、FLOOR_EXCEPTION_APPROVE×1、INVENTORY_CORRECTION_APPROVE/EXECUTE×1、REFUND_APPROVE/EXECUTE×1、REVERSAL_APPROVE/EXECUTE×1）。
- **F6 首次多仓尝试**（`f7c8b5f` 未修时）：O1 分配 Urban 东 6/西 4 + Duffel 东 10；东仓出库后订单被置 `SHIPPED/EXHAUSTED`（西仓 4 件未出库），第二仓 409 `order_not_dispatchable` —— 该现象即 F6；随后改单仓适配完成全链路。最终成功安装为 `f7c8b5f-install-full.log`（`f7c8b5f-final-run.log` 记录首次失败与回退）。

### 8.4 `--verify` 45/49：4 项失败原因（均非产品功能失败）

1. `scenario.o1` / 2. `scenario.o3`：安装执行时使用**单仓适配**（`dispatches=1`），而验证前为 F6 复验准备的代码已把断言改为两仓（`dispatches===2`）；DB 显示两单均 `COMPLETED/SETTLED`、O3 `approval=APPROVED`、`dispatches=1`。属**代码同步时点错配**，非订单/出库/财务失败；两仓断言留给 `bf53b7a` 下轮验证。
3. `notifications`：verify 计数窗口仍用 `TESTKIT_V2_INSTALL` 审计标记时点，而本轮 worker 在 finalize 写标记**之前**已投递；实际端点：admin=20/sales_b=20/finance=2/customer_a1=10（共 notifications=163）。**已修**：verify 改用 `state.createdAt` 作为窗口（`lifecycle.mjs`），未及重跑。
4. `notifications.dead_letters`：`PRICE_FLOOR_CHANGED×3`（`Missing required field "actorName"`）= `f7c8b5f` 缺 G-24；`c63dcc7`/`bf53b7a` 已修，Architect/QA 验 delivered；TestKit 未在修复 SHA 重装。
- 其余 45 项全部通过：13 账户真实 TOTP 登录+角色/权限、错误 TOTP 拒绝、客户登录/停用拒绝、目录 8 产品/草稿隐藏/零库存、Hero 8 图 3 色绑定、71/71 图 SHA+1200×1200+逐张媒体抓取+匿名 401、定价 BELOW_FLOOR/等级/促销、O2/O4/O6/O7/售后/购物车/冻结/盘亏、step-up 21、审计 action、非 kit 隔离、凭据 0600。
- **结论**：不把 015/016 轮写成 `verify` 通过；`bf53b7a`（F6+G-24 修复）上的全量 install/verify 列为**下一轮待复验**。

### 8.5 Test Kit 015/016 增量（未提交；Lead 提交）

| 文件 | 变更 | 说明 |
|---|---|---|
| `test-kit/v2/lib/plan.mjs` | 移除 `customer_approver` 的 `followups.write`（F1 已修）；015/016 轮不设 P3 底价（Gold 15% 会低于 $115 底价）；底价仍覆盖 P7/P6/P5 | SHA `50c40f18…` |
| `test-kit/v2/lib/scenarios.mjs` | P15 金额对齐（O1 $1,113.80 / O2 $634.80+$10 / O3 $115 vs $109.65）；P26 模板变量改 camelCase；runtime 兼容授权仅作 legacy probe（f7c8b5f 全为 true、不执行 GRANT）；rules owner 回退仅作安全网（本轮走真实 API）；**O1/O3 恢复两仓分次出库**（面向 `bf53b7a`）；记录 outbox 死信 | SHA `f916ff6c…` |
| `test-kit/v2/lib/lifecycle.mjs` | 动态迁移标签（001–0NN）；O1/O3 两仓断言（`dispatches===2`）；新增 `notifications.dead_letters` 检查；verify 通知计数窗口改为 `state.createdAt` | SHA `75e4844a…` |
| `test-kit/v2/lib/install.mjs` | 动态迁移标签（001–0NN） | SHA `a36d798e…` |
| `docs/v1/TEST_KIT_V2.md` | 015/016 基线/结果/限制、workaround 移除、F6/G-24/P26/P15 说明 | SHA `08b1f2c6…`（本报告随后续修订变化） |
| `test-kit/v2/evidence/f7c8b5f-*` | 脱敏日志：base install/uninstall、full install、verify 45/49、reinstall、uninstall-refused、retire、retired-install-refused、status json、guards、final-run | 已扫描无密码/secret/恢复码 |

> 注：§2.1 的 SHA 表为 **014 时点**；上述 lib 文件在 015/016 轮修改后哈希已变化（以本表为准）。014 轮原始日志（`02d118a-*`）保留；015/016 轮日志为 `f7c8b5f-*`。**Test Kit 多仓/`bf53b7a` 全量 verify 待下一轮**；架构/QA 已分别在 `bf53b7a` 验证 F6（两仓 runtime PASS）与 G-24（delivered）。
