# AOKING Direct V1.0 开发记录

更新于 2026-12-15。唯一开发分支 `feat/aoking-direct-v1-complete`，基线 `aa71e731e9cc975effeea222837635b93086df1b`。独立工作区 `/Users/hermes/Desktop/work/aoking-v1/AK-Direct-UI`。原 main 留在原目录，含未提交历史补丁，请勿在原目录构建、迁移或测试。8087 只读保护，任何 Docker 卷均不得删除。

## 恢复入口

进入独立工作区，先执行 `git status -sb`、`git log -15 --oneline`、`git diff`。核对最新提交和本表，若新提交尚未回填则按标题与差异核实，勿重复导入。每项 SHA 由下一提交回填。核对 [修订规范](docs/v1-final-freeze/)、[基线](docs/v1/BASELINE.md)、[迁移](docs/v1/MIGRATIONS.md)、[实测](docs/v1/TEST_REPORT.md)、[决策](docs/v1/ADR.md)、[交付门禁](docs/v1/PR_READINESS.md)。只在可确认独立的测试项目上运行测试。旧脚本的删卷清理禁用。

M00 源码与运行基线 cb09c75、日期测试与开发镜像修正 f3a745c。历史补丁审查修复后回归见 74ad58c。P02.2a 基于 UAT 快照补充四语言核心 UI 与账户偏好接入；完整客户细节翻译及真实桌面移动回归尚待完成，之后再推进 P03。阶段验收、Owner 验收和生产试运行均未完成。尚未推送或创建 PR。

[规则和验收矩阵](docs/v1/RULE_TRACEABILITY.md) · [3C 缺失依据](docs/v1/LEGACY.md) · [隔离 UAT](docs/v1/UAT_RUNBOOK.md)。独立测试 18889、专用 PG 55489。008 前使用合成数据演练，未改动 8087。

## 任务清单

| 编号 | 阶段 | 交付内容 | 代码状态 | Commit | 证据及遗留 | 迁移 |
|---|---|---|---|---|---|---|
| P01 | 4B-06 | 响应式产品网格、共享元素、图片轮播、订购抽屉 | 本地自动回归通过 | e2440e6、6e5f8b2 | 74ad58c 回归，见 TEST_REPORT | 无 |
| P01.1 | 4B-06 | 购物车SKU行数角标及Logo导航 | 本地自动回归通过 | 865401c | 74ad58c 回归，见 TEST_REPORT | 无 |
| P02 | 4B-06 | 最高管理员及业务经理真实客户视角只读预览 | 本地自动回归通过 | 29e9917、74ad58c | 74ad58c 回归，见 TEST_REPORT | 无 |
| P02.1 | 4B-06 | 首登改密提醒可跳过、账户设置提醒、迁移008核对 | 本地自动回归通过 | 562397d、f7ed4b7 | 74ad58c 回归，见 TEST_REPORT | 008 隔离升级 |
| P02.2 | 4B-06 | 客户四语言及英文回退，新增国际化验收 | P02.2a 核心界面源码补充，待本机测试 | 本地补丁待提交 | 009 已有；细节翻译、真实集成及浏览器回归尚待验收 | 009（已有） |
| P03 | 4B-06 | 产品及SKU字段、包装及报关默认值/覆盖 | 待实施 | — | 未验收 | 待核 |
| P04 | 4B-06 | 图片工作台、拖拽粘贴、批量匹配、人工确认 | 待实施 | — | 未验收 | 待核 |
| P05 | 4B-06 | CSV/XLSX新增/更新、差异预览、原子导入 | 待实施 | — | 未验收 | 待核 |
| P06 | 4B-06 | 独立录入/发布/价格/图片权限、发布条件与变更历史 | 待实施 | — | 未验收 | 待核 |
| P07 | 4B-06 | 人工库存录入及导入、盘亏差异、SKU冻结 | 待实施 | — | 未验收 | 待核 |
| P08 | 4B-06 | 统一订单Drawer外壳与4B-06回归 | 待实施 | — | 未验收 | 待核 |
| P09 | 4B-07 | 强制内部2FA、客户自愿、密码及会话、恢复、step-up | 待实施 | — | 未验收 | 待核 |
| P10 | 4B-07 | RBAC、员工账户、客户申请审批、归属转交 | 待实施 | — | 未验收 | 待核 |
| P11 | 4B-07 | 多采购确认账户、管理员代操作、订单逻辑删除 | 待实施 | — | 未验收 | 待核 |
| P12 | 4B-07 | 基础价、SKU底价、变更历史及通知 | 待实施 | — | 未验收 | 待核 |
| P13 | 4B-07 | 客户等级配置、保护、晋降级、停用迁移 | 待实施 | — | 未验收 | 待核 |
| P14 | 4B-07 | 限时促销、叠加及范围期限低价例外 | 待实施 | — | 未验收 | 待核 |
| P15 | 4B-07 | 统一价格引擎、报价快照、审批、库存预留 | 待实施 | — | 未验收 | 待核 |
| P16 | 4B-07 | 站内分类消息、待办、业务员工作台基础 | 待实施 | — | 未验收 | 待核 |
| P17 | 4B-07 | 商业、权限及库存并发专项回归 | 待实施 | — | 未验收 | 待核 |
| P18 | 4B-08A | 财务授权、多笔到账、凭证、重复流水保护 | 待实施 | — | 未验收 | 待核 |
| P19 | 4B-08A | 手续费审批、整单核销、履约锁定、采购及业绩台账 | 待实施 | — | 未验收 | 待核 |
| P20 | 4B-08A | 超付退款、退款审批、实际退款登记 | 待实施 | — | 未验收 | 待核 |
| P21 | 4B-08A | 冲销、抽查、异常冻结及恢复 | 待实施 | — | 未验收 | 待核 |
| P22 | 4B-08A | 线下采购审批、等级金额、跨月退款业绩归属 | 待实施 | — | 未验收 | 待核 |
| P23 | 4B-08A | 财务UI、客户付款记录、财务导出及对账 | 待实施 | — | 未验收 | 待核 |
| P24 | 4B-08B | 多仓实际出库、发货权限、并发幂等库存扣减 | 待实施 | — | 未验收 | 待核 |
| P25 | 4B-08B | 实际装箱、尾箱混装、毛净重、CBM | 待实施 | — | 未验收 | 待核 |
| P26 | 4B-08B | PI/CI/PL、报关资料、模板、版本和授权下载 | 待实施 | — | 未验收 | 待核 |
| P27 | 4B-08B | 物流、客户进度、签收、完成、出货逾期 | 待实施 | — | 未验收 | 待核 |
| P28 | 4B-08B | 售后登记、责任认定、换退补发SKU统计 | 待实施 | — | 未验收 | 待核 |
| P29 | 4B-08B | 出库异常更正、售后库存联动及财务履约回归 | 待实施 | — | 未验收 | 待核 |
| P30 | 4B-09 | 经理经营Dashboard、客户、SKU、库存分析 | 待实施 | — | 未验收 | 待核 |
| P31 | 4B-09 | 个人业绩、团队排名、目标、跟进与备注 | 待实施 | — | 未验收 | 待核 |
| P32 | 4B-09 | 快速订货、历史复购、SKU批量数量 | 待实施 | — | 未验收 | 待核 |
| P33 | 4B-09 | 企业微信Webhook及当前业务员@、客户关键邮件 | 待实施 | — | 未验收 | 待核 |
| P34 | 4B-09 | WebSocket严重告警及独立外部监控 | 待实施 | — | 未验收 | 待核 |
| P35 | 4B-09 | 审计、365天归档、安全中心、权限加固 | 待实施 | — | 未验收 | 待核 |
| P36 | 4B-09 | 小时级DB恢复、异地加密备份、媒体一致性恢复 | 待实施 | — | 未验收 | 待核 |
| P37 | 4B-09 | 生产强制Real、Docker、HTTPS、CI及发布管理 | 待实施 | — | 未验收 | 待核 |
| P38 | 4B-09 | 容量、并发、图片和导入压测及性能优化 | 待实施 | — | 未验收 | 待核 |
| P39 | RC | RC全功能集成、隔离真实环境、真实设备/内部验收准备 | 待实施 | — | 未验收 | 待核 |
| P40 | RC | 试运行准备、生产配置核验、缺陷修复及发布材料；真实试运行和正式发布仍须Owner批准 | 待实施 | — | 未验收 | 待核 |


### P02.2b — localized customer transaction controls (patch delivery)
- Extends P02.2a with customer calendar, ISO country selector, cart validations, known authentication/system messages and dynamic accessibility labels. Stable shipping identifiers are no longer translated. Internal/default English calendar remains unchanged.
- No schema/API change. No production deployment, no GitHub push. Unknown content remains English by design; four-language full UI/UAT and real browser/DB regression remain pending.
- Adds unit assertions and Real Playwright cart locale/draft retention assertions. P03 packaging/customs metadata still pending.
