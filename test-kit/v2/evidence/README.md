# Test Kit v2 — 02d118a 隔离栈实测证据（脱敏原始日志）

环境：独立隔离栈 `akdv1-testkit-v2`（Web `127.0.0.1:18092`、PG `127.0.0.1:55493`、DB `akdv1_testkit_v2`），clean worktree `02d118a`，迁移 001–014。
所有日志已扫描：不含明文密码、TOTP secret、恢复码、会话 cookie、数据库连接串密钥。凭据/指南仅存在于运行时 `test-kit/v2/.state/`（0600、git 忽略、未入库）。

| 文件 | 对应实测 |
|---|---|
| `02d118a-install-full-fresh.log` | 从空库开始的完整 `--install`（账户/客户/目录/定价/场景；首次运行在更正申请处命中 runtime 授权缺口 F5b，随后经兼容授权继续） |
| `02d118a-install-full-complete.log` | 续装至全部场景完成（O1–O7、购物车、通知、证据快照） |
| `02d118a-install-finalize-drain.log` | 幂等 `--install` 重放 + outbox 二次排空（19/19 投递）+ 死信记录 + 最终计数 |
| `02d118a-verify-48of48.log` | `--verify`：48/48 通过（真实 TOTP 登录 13 账户、错误 TOTP 拒绝、客户目录/8 产品、71 图 SHA/尺寸/媒体抓取、定价、场景不变式、通知/审计、凭据 0600） |
| `02d118a-verify-report.json` | `--verify` 机器可读报告（checks/计数/订单状态） |
| `02d118a-reinstall-idempotent.log` | 重复 `--install`（幂等：already present / skipping；exit 0；无重复实体） |
| `02d118a-uninstall-refused-transactions.log` | 有关联交易时 `--uninstall` 拒绝（exit 4；未删除任何行；提示 `--retire`） |
| `02d118a-retire.log` | `--retire` 安全停用/归档（13 用户/5 企业/8 账户 suspended、会话撤销、8 产品下架、3 促销停用、1 例外撤销；交易/审计保留） |
| `02d118a-post-retire-invariants.log` | 停用后 DB 不变式 + retired 管理员/客户登录 401 拒绝 + retired 后 `--install` 拒绝 |
| `02d118a-preview-before-uninstall.log` / `02d118a-status-after-uninstall.log` / `02d118a-uninstall-base-only.log` | 无交易 `--base-only` 批次的 preview/status/物理 `--uninstall`（删除 kit 自有行 + 71 媒体文件；非 kit 不变；审计 512→513；表/卷保留；重复 uninstall 幂等） |
| `02d118a-guard-tests.log` | 守卫：受保护项目/端口、外部 QA/RC 项目（无/有 `--allow-project`）、未知项目、env `NODE_ENV=production`、受保护目标的 `--install/--uninstall/--retire` 全部 exit 3；env 0644 exit 2；`--help`；`--status --json` |
| `02d118a-security-checks.log` | `.state` 0700/0600、`.gitignore` 生效、日志无凭据、工作树/主仓未跟踪清单 |
| `02d118a-retired-install-refused.log` | retired 批次再次 `--install` 拒绝 |
| `02d118a-final-inventory.log` | 交付物清单/大小/关键文件 SHA-256/图片统计/主仓 `.state` 与凭据零残留检查 |

> 说明：`02d118a-install-full-fresh.log` 中的中间失败（如 F5b 更正申请 INSERT status、F6 之前的跨仓出库适配）是实测过程记录；对应修复/适配与最终通过结果见 `TEST_KIT_V2_TEST_REPORT.md` §3/§6。完整安装最终以 `02d118a-install-finalize-drain.log` 与 `02d118a-verify-48of48.log` 为准。

## 015/016 轮（clean `f7c8b5f`，迁移 001–016）— 见报告 §8

> 基线：`f7c8b5f` + 1 行 F6 补丁的验证环境（非 `c63dcc7`/`bf53b7a` 全量复跑）。`--verify` 为 **45/49**（4 项已知非产品原因：O1/O3 单仓适配 vs 两仓断言、notifications 计数窗口、f7c8b5f 缺 G-24 死信×3）；F6 由 Architect 在 `bf53b7a` 独立 runtime 两仓 PASS；G-24 由 Architect/QA 在 `c63dcc7`/`bf53b7a` 验 delivered；TestKit 多仓/`bf53b7a` 全量 verify 待下轮。

| 文件 | 对应实测 |
|---|---|
| `f7c8b5f-install-full.log` | 015/016 完整 `--install`（单仓适配；16 迁移/6 订单/2 出库/5 箱/2 单据/2 签收/1 售后+更正/冻结/盘亏/通知 163/审计 437；G-07 零 workaround；P26/P15 适配） |
| `f7c8b5f-verify-45of49.log` | `--verify` 45/49 及 4 项失败明细（见报告 §8.4） |
| `f7c8b5f-reinstall-idempotent.log` / `f7c8b5f-uninstall-refused.log` / `f7c8b5f-retire.log` / `f7c8b5f-retired-install-refused.log` | 幂等重装 / 有交易卸载拒绝 exit 4 / retire / retired 后再装拒绝 |
| `f7c8b5f-base-install.log` / `f7c8b5f-base-uninstall.log` | `--install --base-only` 与无交易物理 `--uninstall`（f7c8b5f） |
| `f7c8b5f-guards.log` | 守卫/生产禁用（5 类目标全 exit 3；env 0644 exit 2；`--allow-project` 预览；只读 preview） |
| `f7c8b5f-status-retired.json` | 退役后 `--status --json`（retired；13 账户/10 产品/0 发布/71 图/6 订单/13 MFA） |
| `f7c8b5f-final-run.log` | 015/016 链总日志（含首次多仓 F6 失败 `order_not_dispatchable` 与回退说明） |
