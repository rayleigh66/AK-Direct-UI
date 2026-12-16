# AOKING Direct V1.0-RC1 — P01–P40 + 追加需求（Draft / Owner 验收候选）

> **状态：Draft / RC1 候选，未合并 main、未生产部署、未正式发布。**
> 本 PR 是开发分支 `feat/aoking-direct-v1-complete` → `main` 的唯一 Draft PR。**不得合并、不得部署生产、不得创建正式 tag/release**，除非 Owner 明确批准。
> 候选 HEAD：`bf53b7a`（2026-12-16；`f7c8b5f` + roles 列授权 + G-24 payload 修复 + 文档；迁移 001–016，`schema_version=v1.0`）。最终以 PR 页面 head SHA 与 `RC_TEST_REPORT.md`/`ARCHITECT_RC_REVIEW.md` 为准。
> 结论：**RC1 内部工程收尾 → CONDITIONAL GO 提交 Owner 验收（Architect 独立复核 `bf53b7a` 为 Go 附残留/条件）；生产/合并/正式发布 = NO-GO（Owner 门禁未完成）**。详见 [GO_NO_GO.md](docs/v1/GO_NO_GO.md)。

## 1. 基线与范围

- 仓库：`rayleigh66/AK-Direct-UI`；base `main`；head `feat/aoking-direct-v1-complete`；开发工作区 `/Users/hermes/Desktop/work/aoking-v1/AK-Direct-UI`。
- 基线 `aa71e731e9cc975effeea222837635b93086df1b`；历史补丁 P01/P01.1/P02/P02.1/P02.2 继承并核验；按冻结规范 `spec/01–05`、V1 架构/规则/AT 完成 P03–P40 与追加需求（Test Kit v2、RC 运维/备份/UAT、安全复核、负载、验收矩阵）。
- 技术栈保持 React/TS/Vite/Express/PostgreSQL 16.4/Docker Compose/Caddy；固定 Agent Teams 编制（PM、架构、后端×4、前端×3、UI/UX、QA、安全 + Lead）；章程/名册/评测见 `docs/v1/TEAM_CHARTER.md`、`TEAM_ROSTER.md`。
- 不接 WMS/在线支付/物流 API/工资提成/外部命令执行；真实外部通道、正式模板/银行/出口资料、异地备份/PITR、真实设备与生产配置为 Owner 门禁。

## 2. 交付摘要（以 `IMPLEMENTATION_STATUS.md`、`ACCEPTANCE_MATRIX.md`、`RC_TEST_REPORT.md` 为准）

| 范围 | 交付 |
|---|---|
| 迁移/数据库 | 001–016：010–014 V1 表/列/函数；015 step-up 绑定列触发器；016 风险冻结释放守卫；runtime 列级最小权限 + 本次补齐 P24–P29/RBAC/告警所需授权；全新/重复/006→016 升级通过 |
| P01–P02.2 | 响应式目录/图库/订购；管理员只读预览；首登提醒；四语言 453+ 键、账户偏好、预览语言隔离、日期/国家/控件/错误/枚举/历史/备注；P02.2 五个 QA 缺陷 + 购物车 reference-total/单复数全部修复，`real-catalog` 移动滚动回归修复 |
| P03–P08 | 产品翻译/包装报关、图片工作台（匹配/人工确认/历史）、CSV/XLSX 导入（预览/差异/权限/幂等/原子提交/模板）、granular 权限与发布条件、盘亏/冻结、统一 OrderDrawer（客户+内部、深链接） |
| P09–P11 | 强制内部真实 2FA（TOTP/加密 secret/恢复码/防重放/12-15 密码/0.5h-12h 会话）、step-up（会话+账户+action+target+params 绑定、一次性）、RBAC/员工/客户申请/归属/停用、多买方、订单逻辑删除/归档；**P11 admin 代操作**（4 端点、reason、`ORDER_OPERATE_ON_BEHALF`、当前归属 on-behalf、privileged 审计、禁止代买方接受） |
| P12–P15 | 底价/例外/等级/促销配置、定价引擎（81 单测）、**P15 全链路**：客户目录/购物车/提交/方案/确认/改价/代操作有效价、不可变快照、促销过期保留参考价、BELOW_FLOOR 审批闭环（admin+step-up/拒绝/失效/二次校验 409）、旧 4B base_reference 兼容；**P13** 等级进度 API+自动晋升/保级/无采购降级+退款/冲销/线下采购测试 |
| P16/P33–P34 | outbox/worker、站内/客户通知、待办工作台、偏好/深链接重鉴权；渠道/映射/模板/投递/告警配置、加密/SSRF/生产禁用、WeCom webhook 适配器/SMTP stub/WS 状态如实 disabled、告警生产者、外部 worker dead-letter、`/channels/:id/test` step-up；**无真实外发** |
| P18–P23 | 到账/手续费/整单核销/退款（GOODS/OVERPAYMENT，step-up 审批+实退）/冲销/抽查异常/风险冻结/线下采购/台账/等级重算/对账/CSV+XLSX 导出/客户脱敏 DTO；财务工作台；**P23 runtime 导出修复（不 UPDATE params、确定性 fileName）** |
| P24–P29 | 真实 PDF 1.4 单据（PI/CI/PL/报关打印、受控模板变量、HTML 快照、版本/发布/下载/权限）、装箱、分仓出库、物流/签收、售后（登记/责任/状态/统计/客户公开/通知/超期扫描）、异常/损失登记/自动冻结/更正联动/并发、超期扫描；53+ 端点 |
| P30–P35 | 经营 Dashboard 全量报表/下钻/分页/口径/CSV+XLSX 导出、目标/达成/排名/跟进提醒/备注+版本/活跃沉睡、快速订货（复购/批量/清单/加购/当前价与库存重验）、审计查询/导出/归档回写/检索、维护模式（申请/审批/step-up/ACTIVE 503 写保护/豁免/结束）、安全中心汇总、阈值 step-up、P35 UI |
| P36–P38 | 加密备份+隔离恢复演练（RTO 2.00s/15 迁移/146 表；16 迁移复跑由 QA）；P37 Real-only/preflight/overlay/Caddy HTTPS/CSP/CI；P38 隔离栈负载实测与 2vCPU/4GB 评估（目标机为 Owner 门禁） |
| P39–P40 / 追加 | RC Runbook、部署/升级手册、备份恢复/回滚、Owner UAT 手册、GO/NO_GO、验收矩阵（49 需求行+AT01–AT50+5 专项）、Test Kit v2（14 实测/015/016 待复测）、安全复核、架构/财务独立复核、Draft PR |
| 前端 | P15/P11 定价/审批/代操作/客户有效价与等级进度、P24–P29 长尾 UI（PDF/异常/逾期/导出）、P30/P31/P32/P35 新 tab、安全中心 overview、客户通知/快速订货；四语言与权限/scope 隔离 |

## 3. 关键决策与安全加固

1. 内部强制真实 2FA 无测试后门；`SECURITY_ENCRYPTION_KEY` 所有环境必需、无默认值；测试用真实 TOTP 夹具/真实注册，不绕过重放/恢复码/step-up。
2. step-up 一次性+参数/目标/会话/actor 绑定；财务集成发现并修复参数调包缺陷；BELOW_FLOOR 仅 admin+`pricing.exception.approve`+step-up，确认事务内二次校验。
3. 财务/库存/审计不变量：整单核销后履约锁；冻结/风险与出库/释放互斥（016 触发器+API 409）；已出库事实保留；冲销追加反向不改原流水；盘亏不伪造库存；超付/退款 pending 保守阻断。
4. runtime DB 最小权限：无 DDL/审计改删/预留/证据改删；015 绑定列触发器；本次补齐 P24–P29 config/draft 删除、idempotency 收尾、更正 INSERT status、reservation 锁、RBAC/告警/异常 marker 等必要授权；PG 权限错误不再伪装 409。
5. 审计集中脱敏（密钥/TOTP/恢复码/token/银行/邮箱 payload；内部 actorLabel 保留审计身份）；CSRF 签名+同源+Sec-Fetch-Site、413 通用错误；生产 runtime 角色启动断言。
6. 路由顺序修复：followup 挂载到 `/api/{admin,sales}/followups`、workbench 权限 route-level，低权限角色（auditor/finance/warehouse/approver）不再被误挡。
7. 本机 loopback HTTP 用 `API_NODE_ENV=development`+`COOKIE_SECURE=false`；生产 overlay 固定 `NODE_ENV=production`+`COOKIE_SECURE=true`，preflight 拒绝不安全配置/占位符/弱 key/无 digest。
8. 外部通道生产禁用/stub；不真实发送；告警/探活/归档/备份脚本显式确认、默认 dry-run；不删审计。

## 4. 验证结果（实际执行，最终以 `RC_TEST_REPORT.md`/`ARCHITECT_RC_REVIEW.md` 为准）

| 检查 | 结果 |
|---|---|
| Lead 本地 `f7c8b5f`：`npm run lint` / `npm run build` / `npm run verify:assets` | 通过 |
| Lead 本地 `f7c8b5f`：`npm test` | **73 passed / 5 skipped 文件；958 passed / 27 skipped tests** |
| Lead 本地 `f7c8b5f`：`npm run api:lint` / `api:test` | 通过；**19 文件 / 432 tests** |
| Lead 本地 `f7c8b5f`：`npm run api:test:db`（隔离 55433） | **24 文件 / 226 tests 全过**（含 P15 7、P13 3、P11 3、P23 runtime 5、P24–P29、P30/P35 8、notifications 13、finance 13、db 16 迁移、006→016） |
| Lead 本地 `f7c8b5f`：security 配置 | **12 文件 / 65 tests 全过** |
| CI 历史 | `0fc04f4` 8/8 全绿；`06f4ffd`/`be65b07` 暴露的测试/密码 flake 已修；CI 新增 security regression 步骤，CI 中 `real-v1-*.spec.ts` 由 QA 栈执行；`f7c8b5f` 结果见 PR checks |
| QA 历史证据（`2dff901`，15 迁移） | 全量 81 项 **56 pass/25 skip/0 fail**；RC 栈（**8090**/55492）定向 21/21；恢复演练 15 迁移 RTO 2.00s/RPO 22s；P23 导出/滚动回归/维护模式/审计导出/quick-order/P11 proxy 通过 |
| QA/Architect 对 `f7c8b5f`（16 迁移）复验 | **进行中/回填至 `RC_TEST_REPORT.md`、`ARCHITECT_RC_REVIEW.md`**：真实 runtime G-07 各链路、F1/F2、G-24、P30/P31/P32/P35 UI E2E、全量回归；未回填前不宣称通过 |
| 安全复核 | `SECURITY_REVIEW.md`：**Conditional Go**；阻断 0/开放高危 0；已修闭环 6；中残留 2 已接受；低 7；真实环境/Owner 门禁 5 组；G-07 为功能欠授权（非越权）已修 |
| 架构/财务独立复核 | `ARCHITECT_RC_REVIEW.md`（初版 No-Go；`f7c8b5f` 后复验/更新）、`FINANCE_RC_VERIFICATION.md`（P23 runtime Go；F1/F2 已修待复验；F3 残留） |
| Test Kit v2 | 隔离栈 `akdv1-testkit-v2`（18092/55493）014 实测：安装/48 项 verify/幂等/uninstall/retire/生产禁用通过；**015/016 栈复测待回填** |

## 5. 已知缺口/风险（不掩盖）

- **运行期授权 G-07**：`f7c8b5f` 已修并本地 24/226 通过；**真实 runtime 角色（QA/Architect）复验中**；未复验前不得宣称 P24–P29 端到端通过。
- **P30/P31/P32/P35 UI**：已挂载并本地单测通过；**新页面真实浏览器 E2E 在最终 SHA 复验中**；后端部分指标 N/A、`/alerts/test` 未实现、通道只读。
- **Test Kit v2** 015/016 栈复测、QA/RC 栈安装、`test_uat.py --docker` 未完成/待回填。
- **P17** 并发专项矩阵、**P07** 冻结/盘亏 outbox、**P13** 无采购降级定时 sweep、**admin 代操作**财务/履约扩展、**P26 PDF** CJK 字体、**P36** 真实异地/WAL/PITR、**P33/P34** 真实外发/WS、**P38** 目标机容量、**P39** 真机/完整 AT 新 SHA 证据/Owner UAT 未完成。
- 真实外部通道/模板/出口/银行资料、异地备份/PITR、真实设备、生产配置/部署、真实客户试运行、合并 main、正式 tag 为 **Owner/Environment 门禁**，未执行、未授权。
- 业务规则 LEGACY 口径（超付/退款阻断、手续费计等级、等级 12/18/12 降级触发、客户确认收货账户、审计保留/隐私删除、3C）待 Owner 确认。
- 交接包原 Test Kit（009）不兼容 010–016，仅历史；以 `test-kit/v2` 与 `TEST_KIT_V2.md` 为准。

## 6. 迁移/兼容/回滚

- 顺序：001→016；只追加、不改旧迁移；SHA 见 `MIGRATIONS.md`；`schema_version='v1.0'`；`readiness` 要求 `016_release_risk_guard.sql`。
- 回滚：优先前向修复；不删卷、不改写已应用迁移、不手工改迁移记录；代码回滚前核对 schema 兼容；生产恢复/回滚需 Owner 批准并按 `RC_BACKUP_ROLLBACK.md` 在隔离环境验证。备份/恢复/演练见 `RC_BACKUP_ROLLBACK.md`。

## 7. 验收与 Owner 门禁

- 部署/升级/运维：[RC_DEPLOYMENT_GUIDE.md](docs/v1/RC_DEPLOYMENT_GUIDE.md)；备份恢复/回滚：[RC_BACKUP_ROLLBACK.md](docs/v1/RC_BACKUP_ROLLBACK.md)；Owner UAT：[OWNER_UAT_GUIDE.md](docs/v1/OWNER_UAT_GUIDE.md)；RC：[RC_RUNBOOK.md](docs/v1/RC_RUNBOOK.md)；Test Kit：[TEST_KIT_V2.md](docs/v1/TEST_KIT_V2.md)；Go/No-Go：[GO_NO_GO.md](docs/v1/GO_NO_GO.md)；验收矩阵：[ACCEPTANCE_MATRIX.md](docs/v1/ACCEPTANCE_MATRIX.md)；缺口：[PRODUCT_GAP_REGISTER.md](docs/v1/PRODUCT_GAP_REGISTER.md)。
- RC 本机隔离栈建议：`akdv1-v1-rc`、Web **8090**（8089 被他方占用）、PG 55492、独立卷/env（`scripts/v1/rc-stack.sh`/`rc-e2e.sh`）；不触碰 8087/8088/18889/55489/55490/55491/18092/55493。
- 真实域名/DNS/TLS、初始人员/2FA、真实模板/资料/凭据、真实通道、异地备份/恢复、2vCPU/4GB 目标机、真实设备、业务口径/法务、真实客户试运行、生产部署、合并 main、正式发布均为 Owner 门禁；**本 PR 未执行且不自动执行**。
- 合并/发布须 Owner 在 `GO_NO_GO.md` 签收并明确指令；当前 PR 保持 Draft，结束状态为 **待 Owner 审核**。

## 8. 交付资料与复现

- 分支/PR：`git fetch origin && git checkout feat/aoking-direct-v1-complete`；固定 head SHA 见 PR 页面。
- 文档索引见 `README.md`、`DEVELOPMENT_STATUS.md`、`docs/v1/IMPLEMENTATION_STATUS.md`。
- 最终验收数字/AT 汇总/测试命令/环境/SHA/失败/skip/NOT_RUN 以 `ACCEPTANCE_MATRIX.md`、`ACCEPTANCE_RC_SUMMARY.md`、`RC_TEST_REPORT.md`、`TEST_REPORT.md`、`ARCHITECT_RC_REVIEW.md`、`FINANCE_RC_VERIFICATION.md`、`SECURITY_REVIEW.md`、`TEST_KIT_V2_TEST_REPORT.md` 与最终工程汇报为准；**未运行/未验证项不得视为通过**。
