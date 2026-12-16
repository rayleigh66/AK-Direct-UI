# AOKING Direct V1.0 · Test Kit v2 (synthetic test data)

独立、可安装、可卸载、可重复执行、默认拒绝生产环境的 V1.0 测试数据包（兼容 001–014 schema、新权限、定价引擎、真实 2FA）。
**全部为合成测试数据**：独立测试品牌 `brand-testkit-v2`（`TK2`）、批次号 `TK2-YYYYMMDD-XXXXXX`、`TK2-` 前缀产品/SKU、`AOKING TESTKIT` 织标与 `TEST DATA` 水印；不写入真实客户/订单/金额，不发送真实外部消息。

详见：
- [Test Kit v2 使用与设计](../../docs/v1/TEST_KIT_V2.md)
- [Test Kit v2 实测报告](../../docs/v1/TEST_KIT_V2_TEST_REPORT.md)

## 当前实测状态（2026-12-16，clean `02d118a` / 001–014 隔离栈）

- `--install`（完整场景）PASS；`--verify` **48/48** PASS；重复 `--install` 幂等 PASS；无交易物理 `--uninstall` PASS；有关联交易 `--uninstall` 拒绝（exit 4）PASS；`--retire` PASS；生产/受保护/归属守卫全部 exit 3；凭据 0600 且日志无泄密。
- **015 栈未实测**（仓库 HEAD 已有 `015_security_hardening.sql`；安装器 schema 校验已做 014/015+ 前向兼容）。
- 02d118a 基线缺陷（F1–F6、F8）与 Kit 适配见 `docs/v1/TEST_KIT_V2_TEST_REPORT.md` §6.0；脱敏实测日志见 `test-kit/v2/evidence/`。

## 快速开始（隔离栈）

```sh
# 1) 启动独立隔离栈 akdv1-testkit-v2（web 127.0.0.1:18092 · PG 127.0.0.1:55493）
scripts/v1/testkit-stack.sh up

# 2) 预览（只读，不打印任何密码/密钥）
scripts/v1/testkit-stack.sh kit --preview

# 3) 安装（真实 API + 真实 TOTP + 真实 step-up；凭据仅写入 0600 文件）
scripts/v1/testkit-stack.sh kit --install

# 4) 状态 / 完整验证（真实登录、媒体抓取、定价、业务场景、审计）
scripts/v1/testkit-stack.sh kit --status
scripts/v1/testkit-stack.sh kit --verify

# 5) 安全停用/归档（保留全部交易与审计证据）
scripts/v1/testkit-stack.sh kit --retire

# 6) 物理卸载（仅当无关联交易；有关联交易时拒绝并提示 --retire）
scripts/v1/testkit-stack.sh kit --uninstall
```

直接调用 CLI（等价的底层入口）：

```sh
node test-kit/v2/bin/testkit.mjs --env-file <0600 env> --preview
node test-kit/v2/bin/testkit.mjs --env-file <env> --install [--base-only]
node test-kit/v2/bin/testkit.mjs --env-file <env> --status [--json]
node test-kit/v2/bin/testkit.mjs --env-file <env> --verify
node test-kit/v2/bin/testkit.mjs --env-file <env> --retire
node test-kit/v2/bin/testkit.mjs --env-file <env> --uninstall
```

## 目录

| 路径 | 说明 |
|---|---|
| `bin/testkit.mjs` | CLI 入口（`--preview/--status/--install/--uninstall/--retire/--verify`） |
| `lib/core.mjs` | 守卫、环境解析、真实 TOTP 调度、HTTP/CSRF 会话、DB、0600 状态与凭据、审计标记、compose 引导 |
| `lib/plan.mjs` | 13 个内部账户角色/授权组合、5 家客户、等级/底价/促销/例外计划 |
| `lib/install.mjs` | 安装编排：账户（真实 enroll）→ 客户/买方确认/开户申请 → 10 产品 × 71 图 → 定价 → 场景 → 校验 |
| `lib/scenarios.mjs` | 业务场景：报价/订货/审批、到账/手续费/核销/超付退款/冲销、分仓出库/装箱/单据/物流/签收、售后/更正、冻结/释放、通知/审计/经营统计 |
| `lib/lifecycle.mjs` | preview / status / verify / retire / uninstall（影响检查 + 物理清理白名单） |
| `lib/guide.mjs` | 0600 登录信息与 2FA 说明生成（不打印到 stdout） |
| `data/catalog.mjs` | 品牌/仓库/系列/标签/10 产品/颜色/SKU/库存/发布状态定义 |
| `assets/products/**` | 10 产品 ×（6 角度 + 额外颜色正面）= 71 张 1200×1200 JPEG 棚拍风合成图 + `manifest.json`（SHA-256/尺寸/角度/颜色） |
| `tools/generate-product-images.py` | Pillow + numpy 商品图生成器（确定性、可并行、可复现） |
| `.state/` | **运行时生成、已 gitignore**：0600 凭据、登录/2FA 指南、状态、验证报告；卸载后移除凭据 |
| `evidence/` | 02d118a 隔离栈脱敏实测日志 + verify 报告（可入库；见 `evidence/README.md`） |

## 安全边界

- **生产禁用**：`NODE_ENV=production`、env 文件 `NODE_ENV/API_NODE_ENV=production`、或受保护的真实/UAT/QA 项目与端口（8087/8088/18889/55489/55490/55491、`akdv1-p022-qa` 等）一律拒绝 `--install/--uninstall/--retire`（退出码 3）。
- **归属保护**：仅 `akdv1-testkit-*` 项目自动允许；外部 QA/RC 项目必须显式 `--allow-project <project>`；有安装审计标记但无本地状态/凭据时拒绝覆盖。
- **凭据**：随机强密码（22 位四类字符）、真实 RFC 6238 TOTP secret、10 个一次性恢复码；仅写入 `test-kit/v2/.state/`（目录 0700、文件 0600）；stdout 只打印文件路径与用户名，不打印密码/密钥/TOTP。
- **真实 2FA**：内部账户通过 `enrollment_required → /api/auth/mfa/enroll/start → /api/auth/mfa/enroll/verify` 完成真实 TOTP 绑定；高风险操作使用真实一次性 `X-Step-Up-Token`（action+target+params 绑定、30 秒重放保护）。无固定码、无测试后门、不削弱策略。
- **卸载安全**：只删 kit 批次自有行；有订单/财务/履约/售后/更正记录时拒绝物理删除并转 `--retire`；不删表、不删卷、不删审计、不触碰非 kit 数据。
- **隔离**：仅访问 `127.0.0.1` 目标；不读取仓库 `.env`；不触碰 8087/8088/18889/55489/55490/55491 或 QA 正在使用的 18090/55490 业务数据。

## 环境要求

- Node.js ≥ 22（使用仓库 `node_modules` 中的 `pg`；运行时令 `node_modules` 可解析，例如在仓库根目录运行）。
- Docker + Docker Compose v2（仅用于隔离栈构建、`create-admin` 引导、outbox worker 与媒体文件清点/清理）。
- 重新生成图片：带 Pillow 12 + numpy 的 Python（本会话使用 DSH bundled python；`python3` 若缺 Pillow 需自行安装）。生成器默认 1200×1200 JPEG、质量 90。

## 重新生成素材

```sh
<python-with-pillow> test-kit/v2/tools/generate-product-images.py --out test-kit/v2/assets/products --workers 7
```

生成器会重写 `assets/products/manifest.json`；安装器上传前逐一校验 SHA-256，素材被改动或缺失会直接失败。
