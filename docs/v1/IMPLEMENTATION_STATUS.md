# AOKING Direct V1.0 · 实施状态与交付缺口（2026-12-15）

更新：2026-12-15 · 维护：Lead（Engineering Director）
基线提交：`39d6785`（功能集成） · 分支：`feat/aoking-direct-v1-complete` · 目标：唯一 Draft PR 到 `main`（未合并、未部署）
权威规范：[冻结规则](01_Frozen_Business_Rules.md) / [主规范](02_Master_Development_Spec.md)（`docs/v1-final-freeze/`）；交付口径见 [PR_BODY.md](PR_BODY.md)、[RC_RUNBOOK.md](RC_RUNBOOK.md)。

> 本文件是**诚实的实现/测试/门禁台账**，用于纠正早期 Backlog 中“P03–P40 尚未实现”的基线描述。状态分为：**代码已实现**、**自动测试通过（本地隔离环境）**、**Owner UAT 待验**、**生产/环境门禁待验**。任何“已实现”不等于已上线或已通过 Owner 验收。

## 1. 总览

| 层面 | 状态 |
|---|---|
| 迁移 001–014 | 已落盘并在隔离 PG 16.4 顺序执行 + 幂等；010–014 新增 96 张表/关键列/函数；006→014 升级兼容测试通过 |
| 核心后端 | 认证/2FA/step-up、RBAC/客户治理、产品/图片/导入/库存、定价配置/引擎、通知/outbox/工作台、财务、履约/售后/更正（P24–P29）均已落盘；**P15 订单引擎接线、P11 admin 代操作、P30 全部经营接口、P32 快速订货、P35 部分、P38 压测尚未完成**；P13 自动升降级逻辑在财务 `recalculateCompanyTier` 中实现 |
| 前端 | V1 管理端新增：图片工作台、产品导入、盘差/冻结、工作台、消息中心、团队/RBAC、客户申请/归属、删除归档、定价工作台（基础价/底价/等级/促销/例外/试算/历史）、财务工作台、履约/售后/更正工作台、安全中心、统一 OrderDrawer（含财务/履约/单据/售后/日志面板）、客户通知铃铛/消息中心；四语言与 P02.2 主要缺陷已修；P24–P29 面板已对接真实后端路由 |
| 自动测试 | 前端 53 文件/739 tests；API 单元 19 文件/426 tests；PG 集成 16 文件/194 tests；迁移/升级测试；真实浏览器 E2E 在重建后栈上复测（结果见 TEST_REPORT / PR_BODY） |
| 真实浏览器/QA | P02.2 旧栈 49 项（40 通过+9 视口跳过+0 非预期失败，5 缺陷当时为 `test.fail`）；P09 2FA/P08 Drawer/P02.2 修复后新栈（`39d6785`）全量结果已回填 TEST_REPORT：5 个已修 P02.2 缺陷真实浏览器通过、P09 首次真实 TOTP 绑定/恢复码/挑战通过、P08 客户 Drawer 通过；新页面（图片工作台/导入/定价/财务/履约/售后/经营/安全中心）尚无真实浏览器 E2E；移动 2FA 绑定未单独覆盖 |
| Owner/环境门禁 | 真实企业微信/邮件/WS、真实租户、SMTP、异地加密备份/PITR、真实设备、目标服务器容量、真实 PI/CI/PL 模板与出口资料、真实客户试运行、生产部署、合并 main、正式 tag 均未执行/未授权 |

## 2. 任务逐项状态（P01–P40）

图例：✅ 已实现并有本地自动测试；🟡 部分实现/有明确缺口；⬜ 未实现或依赖未落盘后端；门禁=Owner/环境待验。所有项 **Owner UAT 与生产门禁均未完成**。

| 任务 | 状态 | 实现/证据 | 主要遗留 |
|---|---|---|---|
| P01 | ✅（继承） | 响应式目录、共享元素/轮播/订购抽屉；6e5f8b2/74ad58c 回归；E2E 在重建栈复测 | 真机/减动效待验收 |
| P01.1 | ✅（继承） | SKU 行数角标/Logo 导航；AT-UX-01 测试 | 真机待验收 |
| P02 | ✅（继承） | 管理员/经理只读客户预览（不写偏好/购物车）；74ad58c、P02.2 QA 预览只读实测 | 新权限/预览门在 P10 已扩展 |
| P02.1 | ✅（继承+回归） | 首登提醒可跳过、账户设置提醒、迁移 008；AUTH 测试与 E2E（新 2FA 流程下复测） | 真实设备待验收 |
| P02.2 | ✅ 代码/单测/旧栈 E2E；🟡 新栈全量待回填 | 四语言 346 键、账户级偏好、日期/国家/控件、错误/枚举/历史/备注 helper；预览语言 sessionStorage；QA i18n + gaps 复测；5 个已修缺陷移除 `test.fail` | `reference total`/复数等长尾文案、客户新页面（付款/物流/售后）由后续面板提供；邮件/正式单据语言为 Owner 决策 |
| P03 | ✅ 代码+`catalogV1` 测试 | 翻译/风格/包装报关默认与 SKU 覆盖、生效值、历史；UI 面板 | 包装/报关是否作为发布必填待 Owner 配置；真实商品资料待录入 |
| P04 | ✅ 代码+`catalogV1` 测试；🟡 E2E | 文件名匹配建议、人工确认绑定、批次/拒绝、分类/主图/排序/删除/历史；图片工作台 UI | 未使用 `/media/batches` 持久化队列（UI 采用匹配→确认→上传流程）；XLSX/大图真实浏览器待测 |
| P05 | ✅ 代码+`catalogV1` 测试 | 导入预览/差异/错误行/权限/幂等/过期/原子提交/已发布保持/模板 CSV+XLSX（`public/templates/product-import-v1.xlsx`） | XLSX 解析真实浏览器待测；模板字段/真实数据待 Owner 校验 |
| P06 | ✅ 代码+`catalogV1` 测试 | `catalog.write/media.write/catalog.publish/pricing.base.write` 分离；发布=主图+每 active SKU 图；错误码+顶层 reasons；历史 | 旧错误码保留兼容；图片历史 UI 仅汇总/弹窗 |
| P07 | ✅ 代码+`catalogV1` 测试；🟡 outbox | 手工库存/导入权限 `inventory.adjust`；盘差记录、低于预留冻结 SKU、差异/释放 API、冻结阻断 cart/submit/plan/accept/confirm；UI | 盘差/冻结 outbox 通知未接；`RESOLVED` 依赖 P29 更正单（当前 UI 提供 Dismiss/Release） |
| P08 | ✅ 代码+单测；🟡 新栈 E2E | 统一 OrderDrawer（内部+客户）、6 分节、render-prop 面板、`?order=&section=` 深链接、焦点/滚动恢复；Orders 四语言 | 客户 Drawer 分节标签缺 `Overview/Finance/...` 键时回退；新栈 E2E 待回填 |
| P09 | ✅ 代码+`p09Security` 11/11+旧测试 | 强制内部 2FA（真实 TOTP/加密 secret/重放防护）、一次性恢复码、12/15 密码策略、0.5h/12h 会话/轮询不续期、会话撤销、step-up（绑定+一次性+参数绑定修复）、admin MFA 重置、客户自愿 2FA；MFA/安全中心 UI；E2E 适配 | 无二维码图片（显示 secret+otpauth URI）；真实设备/恢复演练待验收；`customerSecurityMessages` 待并入主词典 |
| P10 | ✅ 代码+`p10Rbac` 3/3；🟡 代理/部分 UI | 员工账户（经理仅销售）、RBAC 角色/权限（最后管理员保护、撤销会话、历史）、客户申请/审批/拒绝重提/一次性密码、归属转交+旧通知失效、停用/恢复、买方授权；团队/客户申请 UI | 员工页部分边界/客户档案创建沿旧 Customers 页；权限矩阵只读；无独立“代操作 UI” |
| P11 | 🟡 部分 | 多买方独立授权（007 复用+测试）；订单逻辑删除/归档请求/审批/admin 直接+step-up+原因+审计；默认列表过滤+历史读取；删除归档 UI；`p11Orders` 2/2 | **admin 代操作代理端点（`/api/admin/orders/:id/{plans,confirm,...}`）未实现**（安全复核 H-2 已登记为范围缺口）；`orders.operate_on_behalf` 仅权限/审计契约预留 |
| P12 | ✅ 后端+定价 UI | `/api/admin/pricing/skus/:id/{base-price,floor-price}`、step-up、历史、管理员通知（mandatory outbox）、`pricingV1` 3/3；`PricingWorkbenchView` BasePrices 页（权限/step-up/历史/错误映射）、`v1Pricing` 13 测试 | P15 将底价接单/确认未完成；真实浏览器 UI 待 QA；底价/基础价按值幂等未建 |
| P13 | ✅ 配置/迁移/自动重算+UI；🟡 进度/降级测试 | `/tiers` CRUD、折扣/门槛校验、停用替代迁移+历史、策略版本；`PricingWorkbenchView` Tiers 页；财务 `recalculateCompanyTier` 在核销/线下采购/退款时基于滚动采购额自动晋升/保级，无采购 18+12 月降级逻辑已实现，`finance` AT34 覆盖晋升/保级/退款保级 | 客户等级进度 API/UI 未做；无采购降级专门集成测试待补；定价 UI 文案仍需更新为“已接财务台账”；手续费是否计等级为 LEGACY-VERIFY（当前不计） |
| P14 | ✅ 后端+定价 UI | 固定价/比例促销、SKU 范围/窗口、重叠拒绝、叠加开关、底价例外（admin+step-up+范围/期限）、quote 预览；`pricingV1` 3/3；Promotions/FloorExceptions UI；`v1Pricing` 13 测试 | P15 订单确认二次校验未接；促销仅 SKU 范围；策略历史无 diff |
| P15 | 🟡 引擎/配置/quote/UI 完成；**订单链路未接** | 整数分引擎（81 单测）、政策/底价/例外/叠加/舍入、`GET /pricing/quote`、`order_pricing_snapshots`/`BELOW_FLOOR` 表与权限；定价工作台只读 Quote/PolicyHistory，明确标注订单仍按 4B-05 | **订单提交/购物车/方案/确认的引擎快照、BELOW_FLOOR 审批流、`floor_price_reapproval_required` 复验未接线**；客户目录/购物车/订单仍按 4B-05 base_reference |
| P16 | ✅ 核心+13 集成测试+UI；🟡 部分 | outbox/worker、站内分类消息/未读数/已读/偏好/深链接再鉴权、客户通知、销售/管理待办工作台、legacy drain；铃铛/消息中心/工作台/客户通知 UI（四语言）；`notifications` 13/13；P23/P27/P28 客户文案已并入 453 键主词典 | 内部通知动态 `?locale` 需前端传语言（已接）；跟进到期提醒、售后通知、告警生产者未接；客户安全文案字典未并入主词典 |
| P17 | 🟡 部分 | catalogV1/pricingV1/旧并发与幂等测试；step-up 绑定修复；冻结阻断 | 专门 P17 并发矩阵（底价/促销/例外/盘亏/导入竞态）未系统补齐 |
| P18 | ✅ 代码+finance 测试 | 财务权限、银行账户掩码、收款/多笔到账/唯一流水/幂等、凭证私有存储/鉴权下载、范围/越权 404、客户脱敏 DTO | 无真实银行环境/UAT |
| P19 | ✅ 代码+finance 测试 | 手续费申请/审批、整单核销（goods+fee）、采购/业绩台账、等级重算、履约锁、订单维度、必达 outbox、同事务回滚（故障注入） | 等级自动晋降级规则在 core 中仅重算当前等级，P13 自动决策未接；真实费率/等级数据待 Owner |
| P20 | ✅ 代码+finance 测试 | 超付单列/退款申请→admin step-up 批准→财务实退；GOODS/OVERPAYMENT；实退才冲减；超付不冲采购；保守默认阻断发货；重复/错金额/重放拒绝 | 超付退款前发货属 LEGACY-VERIFY（当前保守阻断）；真实退款流程待 UAT |
| P21 | ✅ 代码+finance 测试；🟡 P24 交叉 | 结算/收款冲销追加反向、不改原流水；不再结清冻结/异常；抽查通过不阻断/异常冻结/解除/风险冻结；步进 step-up/审计/outbox；P24 出库/回退函数已落盘 | 已出库后退款/冲销进入异常队列的跨模块联验仍需补强（finance 测试已覆盖前置状态机与 anomaly 代码路径；真实出库联合场景待 UAT） |
| P22 | ✅ 代码+finance 测试 | 线下采购申请/审批、双台账、去重、自审拒绝、等级重算；跨月退款归属原业务员/当期；防重复扣减 | 客户活跃阈值/无采购等级口径为 LEGACY-VERIFY |
| P23 | ✅ 代码+finance 测试+UI | 财务工作台 8 子页、逐单对账/台账、CSV/XLSX 导出（列白名单/公式注入防护/幂等/过期/归属重验）、客户公开付款面板；financeWorkbench/customerTransactionPanels 测试 | 真实浏览器下载/上传/step-up 全链路待 QA；仅 `finance.receipt.write` 无 read 的银行账户列表限制（提示） |
| P24 | ✅ 后端+UI+集成测试 | `/api/admin/fulfillment`、`/api/sales/orders/:id/*`、`/api/customer/...`：待出库队列、分仓实际出库（013 原子函数、幂等、财务/风险/冻结/预留校验）、出库台账；`p24P29Fulfillment` 测试通过（dispatch/packing/docs/logistics/delivery） | 与真实银行/目标容量/真机验收待 Owner；冻结 vs 出库并发专项由 P24 测试与安全复核部分覆盖 |
| P25 | ✅（简化）后端+UI+测试 | 013 装箱表/约束；PackingEditor（整箱/尾箱/混装/毛净重/CBM/合计校验）；整单草稿替换、PACKED 尺寸/重量校验、锁定/事件/审计；`p24P29Fulfillment` 覆盖 | 013 无 measuredWeight/description 列（DTO 可选、未返回）；真实称重/装箱验收待 UAT |
| P26 | ✅ HTML 快照+UI+测试；🟡 PDF/正式模板 | 模板创建/版本/发布/旧版 RETIRED、15 格必需单据规则、business_defaults、PI/CI/PL 生成/出具/发布/新版本/下载（HTML 快照+DB 快照）、客户仅已发布单据、必需单据/CI 金额校验；`p24P29Fulfillment` 覆盖 | 非 PDF 二进制；模板 `bodyTemplate` 原样嵌入不做变量插值；发布通知/邮件未接；正式版式/出口资料/签章需 Owner 提供并验收 |
| P27 | ✅ 后端+UI+测试；🟡 提醒生产者 | 物流 PATCH/历史（before/after/版本）、承诺出货日期、证据上传、内部签收（需证据）/客户确认收货、完成写 delivered/completed/history/event/审计/`ORDER_SIGNED` outbox、客户时间轴/物流公开面板；`p24P29Fulfillment` 覆盖 | 出货逾期扫描/提醒生产者未接；真实物流单号/签收资料/客户确认账户口径待 Owner |
| P28 | ✅ 后端+UI+测试；🟡 通知 | 售后登记（internal/customer，sku/orderItem 解析）、责任确认（manager/admin）、状态推进/终态、事件、按 SKU/类型/业务员/责任统计（completed 仅计一次）、客户公开视图；`p24P29Fulfillment` 覆盖 | 售后通知/提醒未接（P16 registry 无 after-sales 事件）；客户附件未做；真实售后流程/退换补发库存与财务联动验收待 UAT |
| P29 | ✅ 后端+UI+测试；🟡 异常发现/并发 | 013 库存更正表+ledger+`aoking_apply_inventory_correction`；5 种 lineKind、证据校验、请求/审批/执行（step-up `INVENTORY_CORRECTION_APPROVE/EXECUTE`、自批限制、幂等、outbox）、售后行/事件/状态联动、REVERSE_DISPATCH/差异尽力关闭释放、统计；`p24P29Fulfillment` 覆盖售后→更正→统计 | 出库错误自动发现/冻结、损失登记、冻结 vs 出库并发专项、已出库后退款/冲销进异常联验仍需加强；真实 UAT 待验 |
| P30 | 🟡 部分 | 真实 SQL：overview/performance（订单计数/确认额/台账净额/排名）；集成测试；经营决策/阈值/审计基础 | `/orders,/customers,/skus,/inventory,/after-sales` 专题聚合与下钻、经营导出、经营 Dashboard UI 未做 |
| P31 | 🟡 部分 | sales_targets CRUD/达成率、净业绩/团队排名（不泄露他人明细）、followups/notes+版本/转交可见性；集成测试 | 客户活跃阈值/等级联动、跟进到期提醒 worker、P31 UI（目标/排名/跟进备注）未做 |
| P32 | ⬜ | 需求/架构契约已记录 | 快速订货/历史复购/SKU 批量数量后端+UI 未实现 |
| P33 | 🟡 配置/安全禁用完成；真实外发未做 | 渠道/映射/模板/投递台账/有限重放、密钥加密、SSRF allowlist、生产禁用、审计；测试 | 真实 WeCom 群 webhook worker、SMTP、`/channels/:id/test`（step-up）、真实凭据/群验收（Owner gate）未实现；本 build 仅非生产 `stub` |
| P34 | 🟡 告警管理/探活脚本；真实 WS 未做 | alert incidents 列表/ack/resolve/脱敏、审计；`monitor-health.mjs` 独立探活；P34 管理配置 | WeCom WebSocket 长连接/心跳/重连/回执、真实租户验证、生产者（outbox lag/backup age）未实现；真实告警为 Owner gate |
| P35 | 🟡 部分 | `archive-audit.mjs`（AES-256-GCM、dry-run/显式 apply、不删审计）、归档请求/备份/演练/阈值 API、安全中心 UI（审计最近 50 条）、审计字段/来源/step-up 引用 | 审计导出 `report_exports(AUDIT_LOGS)`+下载、归档完成回写/检索/恢复、维护模式 503、FINANCE/SECURITY 阈值 step-up、完整安全中心汇总未完成 |
| P36 | 🟡 脚本完成/元数据 API；真实异地/PITR 未做 | `backup-encrypted.sh`（加密+校验+manifest+可选 rclone/rsync）、`restore-drill.sh`（一次性 tmpfs 容器恢复 14 迁移/146 表、媒体校验、RTO 实测 1.82s）、备份/演练元数据 API | 小时级 WAL/PITR 配置与演练、真实异地加密备份目标/密钥、恢复审批/维护模式/前快照自动化、备份角色最小权限未完成（Owner gate） |
| P37 | 🟡 主要闸门完成；runtime 断言/部署未做 | Real-only 构建失败+SPA 阻断页、生产 overlay/Caddy HTTPS+CSP/HSTS、preflight、release manifest、CI production build+preflight+compose；`SECURITY_ENCRYPTION_KEY` 生产强制、COOKIE_SECURE 生产拒绝 false、TRUST_PROXY=1 | API 启动时 runtime DB 角色/DDL/审计改删断言未落；旧 `deploy/*.example` 仍并存（文档需指向新文件）；未真实构建/部署/HTTPS 验收 |
| P38 | 🟡 脚本+部分数据；压测未跑 | `scripts/v1/load-test.mjs`（隔离栈只读压测，拒 8087/8088）；后端索引/分页部分 | 隔离栈实际压测（P38 未运行）、目标 2vCPU/4GB 服务器容量、图片/导入/并发交易压测未完成（Owner/环境 gate） |
| P39 | 🟡 RC 准备 | RC_RUNBOOK、隔离 QA/RC 栈规范、AT 证据流程、UAT 脚本更新为真实 2FA/新 schema；`39d6785` 新栈 E2E 41 通过/11 跳过/1 失败（已修 spec 复跑 2/2）、PG 194 通过 | 最新提交（含 P12–P29 新 tab/后端）需重建后复测；完整 AT01–AT50 与新页面 E2E 未跑；Test Kit v2（兼容 014/新权限/2FA）未交付（原 009 kit 仅历史）；真实设备/内部验收未完成 |
| P40 | 🟡 材料/门禁 | 本报告、PR 说明、RC Runbook、发布 manifest、preflight、回滚/恢复流程 | 真实试运行、正式发布、生产配置核验与修复闭环需 Owner 批准；当前不部署、不发版、不合并；`uat.py` 新栈本地 HTTP 模式已由 `uat.compose.yml` 处理但 `test_uat.py --docker` 未跑 |

## 3. 关键安全/正确性决策与偏差（需复核）

1. **强制内部 2FA 无测试后门**：旧测试与 E2E 改为真实 TOTP 夹具/注册；`SECURITY_ENCRYPTION_KEY` 无默认值。测试辅助 `internalMfa.ts` 仅 seed 真实加密 enrollment，不绕过登录/重放校验；新 P09 测试不重置重放计数。
2. **step-up 参数绑定缺陷**：财务集成发现 `normalizeStepUpBinding` 二次规范化丢失 params，导致 `{decision:'reject'}` 可被 `{decision:'approve'}` 复用；backend-ops 已修复并由 finance 错参用例（403）覆盖。
3. **admin 不授 `sales.write`**：代操作走 `orders.operate_on_behalf`；但**代理端点未实现**，故 P11 代操作仅部分。
4. **发布条件/错误码**：保留 4B 具体错误码（`publish_requires_*`）并在顶层附加 `reasons/missingSkuCodes`；`business_admin` 获 `catalog.read` 后内部媒体只读为 200（旧断言更新，预览范围/跨租户仍拒绝）。
5. **盘亏不伪造库存**：不降低 `on_hand` 低于 `reserved+unsellable`；差异记录+冻结+待受控更正；旧 DB 约束未放宽。
6. **保守 LEGACY 默认**：超付/退款 pending 阻断发货；手续费不计业绩/等级；等级 12/18/12 窗口可配置；>312h 不自动突破；审计在线 365 归档/关键证据保留、不删除。生产启用前需 Owner 确认。
7. **P24–P29 后端已交付但长尾未闭环**：53 端点与 2 项集成用例通过；正式 PDF/模板变量插值、售后通知、出库异常自动发现/损失登记、冻结 vs 出库并发与真实 UAT 仍未完成；不得宣称 AT26–AT32 全部通过。
8. **P15 订单引擎未接线**：配置/引擎/quote 已真实实现并测试，但提交/购物车/方案/确认仍沿 4B-05 基础价参考；底价/促销/等级不会自动作用于真实订单。这是定价域最大缺口。
9. **外部通道**：真实 WeCom/WS/SMTP 未实现；非生产仅 `stub`，生产强制 disabled；无真实消息发送。外部探活脚本可独立运行。
10. **审计/备份**：归档脚本不删除审计；恢复演练只在一次性容器验证；真实异地/WAL/PITR/恢复审批尚未配置。

## 4. 外部/ Owner 门禁（未执行）

真实域名/DNS/TLS、初始人员与授权、真实价格/等级/底价/库存、真实 PI/CI/PL 模板与出口/银行资料、企业微信租户/群/机器人/WS 与用户映射、SMTP/邮件测试目标、异地加密备份目标与密钥、恢复责任人、目标 2U/4GB 服务器容量/压测、真实设备、法务保留/隐私删除、真实客户试运行、生产部署、合并 main、正式 tag/release。上述均未执行，不得宣称上线就绪。
