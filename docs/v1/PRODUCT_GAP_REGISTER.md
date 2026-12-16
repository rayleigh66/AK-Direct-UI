# AOKING Direct V1.0 — RC1 产品缺口登记与闭环台账（PRODUCT_GAP_REGISTER）

更新：2026-12-16 09:40 PT · 维护：PM（`pm-product`，task-33）· **已对齐候选 `c63dcc7`（`f7c8b5f` + roles 列授权 + G-24 payload + 文档；UI 同 `f7c8b5f`；迁移 001–016）、`ARCHITECT_RC_REVIEW.md` 09:24 终版、`GO_NO_GO.md` 09:05、Lead/QA 对齐消息；QA 报告最终版为准**

- **基线**：候选 **`c63dcc7`**（分支 `feat/aoking-direct-v1-complete` / Draft PR #22；`f7c8b5f` 已提交 G-07 runtime 授权、F1/F2、P30/P31/P32/P35 UI、TestKit v2、016 迁移、RC 文档；`c63dcc7` 已提交 roles 锁授权、G-24 payload/worker 断言、GO_NO_GO/PR 文档）。
- 配套：[ACCEPTANCE_MATRIX.md](ACCEPTANCE_MATRIX.md)（RC 总矩阵/AT/门禁）、[ACCEPTANCE_RC_SUMMARY.md](ACCEPTANCE_RC_SUMMARY.md)、[ARCHITECT_RC_REVIEW.md](ARCHITECT_RC_REVIEW.md)（终版）、[GO_NO_GO.md](GO_NO_GO.md)、[FINANCE_RC_VERIFICATION.md](FINANCE_RC_VERIFICATION.md)、[RC_TEST_REPORT.md](RC_TEST_REPORT.md)（仍为 `2dff901` 07:23 版，**未更新到 c63dcc7**）、[TEST_KIT_V2_TEST_REPORT.md](TEST_KIT_V2_TEST_REPORT.md)（07:33，02d118a 闭环）、[SECURITY_REVIEW.md](SECURITY_REVIEW.md)。
- **证据原则**：只登记实际证据；QA 最终 E2E/AT 回填、TestKit 015/016、`c63dcc7` CI、真实环境/Owner 门禁未完成前不写“全部完成”；QA 报告最终版为准。
- **级别**：**阻断（P0）**=不关闭不得宣布 RC1 完成/提交 Owner 验收或合并；**高（P1）**=上线/核心门禁缺口；**中（P2）**=长尾/文档；**低（P3）**=已接受残留/优化。

---

## 1. 缺口总览（截至 09:40 PT，候选 `c63dcc7`）

| 级别 | 数量 | 说明 |
|---|---|---|
| 阻断（P0） | **6** | G-01～G-06：QA 最终 E2E/AT 回填与 `c63dcc7` CI、AT36/37 pending + AT48/49、P31 spec 单跑、TestKit 015/016 回填、文档/报告与 CI 收口、安全复核最终收口（**G-07 已关闭**） |
| 高（P1） | **14** | G-10～G-23：真实 UAT/浏览器深链、外部通道、P36 异地/PITR、P37 真实部署、P38 目标容量、P35 归档/隐私、3C/业务口径、P02.2 新 UI 四语言、P07 outbox、P23 深链/银行、AT49 真机（**G-24 已关闭**） |
| 中（P2） | **9** | G-30～G-38：安全残留跟进、P25 简化、定价长尾、指标口径、证据一致性、旧配置、测试数据、P11 回滚、经营/审计导出真实链 |
| 低（P3） | **8** | G-40～G-47：R-1/R-5/R-6/R-7/R-8/R-10、旧 example、测试数据卷（**G-48 已关闭**） |
| Owner/Environment 门禁 | **15** | O-01～O-15（§3） |
| 需求行 | 49 | COMPLETE 4（P01、P01.1、P02、P02.1）/ PARTIAL 44 / NOT_STARTED 0 / BLOCKED_OWNER 1（P40）/ FAILED 0 |
| AT/专项（55） | — | **PASS 47 · FAIL 4（AT36、AT37 pending QA 单跑；AT48；AT49）· NOT_RUN 4（AT39、AT40、AT47、AT50）· SKIP 0**（QA 最终版为准） |

### 已关闭（含验证来源）

| 项 | 关闭依据 | 残留/说明 |
|---|---|---|
| **G-07 运行时角色授权（阻断）** | `f7c8b5f` 补 `v1_action_idempotency` UPDATE、`document_required_rules`/`packing_cartons`/`business_defaults`/`sku_packaging_overrides` DELETE、`order_reservation_lines` UPDATE、`inventory_correction_requests` INSERT `status`、`customer_tiers`/风险表列 UPDATE、`release_reason` 修复；`c63dcc7` 补 `roles` UPDATE(id,name)。**Architect 真实 runtime（c63dcc7）**：授权扫描归零、103/103、P24–P29 最小闭环、RBAC grant/revoke 200、tier PATCH、告警更新；**QA runtime API 部分**：document-rules 200、correction create/approve/execute 201/200/200、幂等 replay、on_hand +1；PG runtime/owner 覆盖（141 tests） | **AT26/28/29/30/31 改判 PASS**；QA 浏览器深链补证 pending（不改变关闭结论；QA 最终版为准） |
| **G-24 改底价必达通知（高）** | `f7c8b5f` 实为 payload 缺 `actorName/oldPriceUsd/newPriceUsd` → worker dead_letter（TestKit F8 4 死信）；`c63dcc7` 补 payload + `pricingV1` worker 投递/通知断言；**Architect 真实 runtime 复验 delivered**（attempts=1、notifications 1 行、本轮 delivered 3/deadLettered 0/failed 0）；`c63dcc7` `pricingV1` 3/3 + `notifications` 13/13 | QA 最终回填真实改底价/outbox 证据；AT12/AT38 说明已更新 |
| **Finance/Architect F1/F2** | F1：016 `order_risk_frozen` 触发器 + API 409；解冻后释放 200（无锁 fixture 复验）；原失败为 fixture 履约锁，非缺陷。F2：`runExpiryScan` 跳过 `fulfillment_locked_at`（锁定过期保持 ACTIVE、未锁定变 EXPIRED；`scanned=1/expired=1/reminded=1/skipped=0`） | 关闭；016 已纳入迁移/恢复 |
| **G-48 02d118a analytics/orders 404（低）** | HEAD 已有 `analytics/routes.ts:106` + `app.ts:151`；QA P30 UI spec 用例通过（`export-orders-run`） | 关闭；P30 UI 已挂载/通过 |
| 此前已关闭 | AT08 滚动、P23 导出、ops-finance 超时、p13 瞬时、16 迁移本地 `restore-drill`（RTO 3.24s，Architect；QA 15 迁移 RTO 2.00s 历史） | — |

---

## 2. 未关闭缺口明细

### 2.1 阻断级（P0）

| ID | 缺口 | 证据/现状 | 影响 | 责任 | 状态 | 关闭条件 |
|---|---|---|---|---|---|---|
| **G-01** | QA 最终 E2E/AT 回填与 `c63dcc7` CI 未完成 | QA `RC_TEST_REPORT.md`/`TEST_REPORT.md` 仍为 `2dff901` 版（07:23），未更新到 `c63dcc7`；`f7c8b5f`/`c63dcc7` 上**全量 81 项未重跑**（早期 46 项中 3 项失败=并发清 test-results 的 artifacts ENOENT）；**`c63dcc7` 远端 CI 未出**（`f7c8b5f` 运行中）；Gate 统计待最终回填 | 全量验收、AT 最终结论、P39/A6 | QA、Lead | 进行中 | QA 在 `c63dcc7` 回填全量 E2E/AT 与 `RC_TEST_REPORT`；`c63dcc7` CI 8/8；最终提交一次全绿 |
| **G-02** | 当前 FAIL 4 项（AT36/37 pending；AT48；AT49） | AT36/37：UI 已挂载 `f7c8b5f`、后端 API 通过；QA UI spec 当前 **2 passed/1 failed/3 skipped**（P30、P32 通过；P31/P35 失败为 `targets-table` 与 `targets-missing-card` 同时可见的 strict-mode 断言，非产品缺陷，P31 单跑 pending）；AT48：目标 2vCPU/4GB/真实规模未压测；AT49：真机未跑 + `c63dcc7` CI/最终全量未完成 | AT36/37/48/49；P30/P31/P32/P35/P38/P39 | QA、frontend-ops/admin、OPS、OWNER、Lead | 未关闭 | QA 修 spec 单跑并通过 → AT36/37 改判 PASS；AT48/AT49 需 Owner 环境/真机 + CI 全绿 |
| **G-03** | P30/P31/P32/P35 UI：已提交/挂载，P31 单跑 pending | P30/P31/P32/P35 前端已随 `f7c8b5f` 提交/挂载（`v1Analytics/`、`AuditOpsView`、`v1Ops` 等）；QA UI spec：P30（KPI/N-A/tabs/period/`export-orders-run`）通过、P32 通过；P31/P35 用例在 strict-mode `.or()` 处失败（两元素同时渲染），spec 断言修正/单跑中；AT47 归档/隐私仍未实跑 | AT36/37 pending、AT47 NOT_RUN；P30/P31/P32/P35 | frontend-ops/admin 已交；QA/Lead 收口 | 待 QA 单跑回填 | QA 单跑通过并回填 AT36/37；AT47 仍 Owner/法务门禁 |
| **G-04** | Test Kit v2 015/016 栈复测/回填 pending | `f7c8b5f` 已提交 TestKit v2；02d118a 闭环（verify 48/48、证据 17 文件、batch `TK2-20261216-269EAF`、manifest SHA `03de3dea…`）；**015/016 栈复跑与最终回填 pending**；安装器已前向兼容；`c63dcc7` 上 Architect 已验 016 迁移/恢复 | A1/P39/AT50/O-15 | TestKit、QA、Lead | 待回填 | TestKit 在 016 栈复跑 install/verify/uninstall/retire 并回填报告；QA/Lead 复核 |
| **G-05** | 文档/CI/最终证据一致性 | `GO_NO_GO.md`（09:05，c63dcc7）、`PR_BODY`/`PR_READINESS`/`IMPLEMENTATION_STATUS`/`DEVELOPMENT_STATUS`/`README`、`ARCHITECT_RC_REVIEW` 已更新；**QA 报告未更新到 `c63dcc7`**；TestKit 015/016 回填 pending；`c63dcc7` CI 未出；旧 `deploy/*.example` 标 DEPRECATED 未删 | A2/A5/A6/P40/汇报口径 | Lead、QA、PM | 进行中 | QA 更新报告；CI 绿灯；PM 以 QA 最终版更新三文件；`GO_NO_GO`/PR 文档与最终证据一致 |
| **G-06** | 安全复核最终收口 | `SECURITY_REVIEW.md`（06:26，`be65b07` 版）Conditional Go（阻断 0/开放高危 0；中残留 2 已接受；低 7；未验证/Owner 门禁 5 组）；`f7c8b5f` security **12 文件/65** 全过；G-07 修复后 Architect 授权扫描归零、103/103；`SECURITY_REVIEW` 未更新到 `c63dcc7` | A3、AT43/44、P11/P15/P24–P35 | SEC、Lead | 收尾中 | SEC 确认安全结论适用于 `c63dcc7`（或发布补充说明）；R-2 SoD 交 Owner；最终报告一致性 |

### 2.2 高（P1）

| ID | 缺口 | 现状 | 影响 | 责任 | 下一步 |
|---|---|---|---|---|---|
| **G-10** | P11 深链/回滚缺口 | AT02/AT33 PASS（自动）+ proxy UI 冒烟；完整 step-up 删除/BELOW_FLOOR 浏览器深链未跑；R-10 回滚用例缺 | AT02/12/33、P11 | QA/backend/SEC | 补深链 E2E/回滚用例或 SEC 接受；QA 最终回填 |
| **G-11** | P15 深链/BELOW_FLOOR/3C | AT12–14 PASS（自动）；BELOW_FLOOR 浏览器审批未跑；R-11；3C 上限/叠加/舍入 LEGACY | P12–P15 | QA/OWNER | 补浏览器审批；Owner 确认 3C/LEGACY |
| **G-12** | P13 全量/LEGACY | AT34 PASS（自动）；018/12 月无采购/手续费口径 LEGACY；浏览器客户等级进度未跑 | P13、AT34 | QA/OWNER | QA 浏览器回填；Owner 确认口径 |
| **G-13** | P24–P29 浏览器深链/真实 UAT | **runtime 写链已由 Architect 真实 runtime 闭环 + QA runtime API 部分通过**；AT26/28/29/30/31 改判 PASS；浏览器完整出库/PDF/物流/签收/售后/更正深链与真实仓库 UAT 未跑；PDF CJK 回退；确认收货账户/售后公开口径 Owner | P24–P29、AT26–32 | QA/backend-ops/OWNER | QA 最终回填浏览器深链；真实仓库 UAT；Owner 口径 |
| **G-14** | P33/P34 真实外发/WS 未实现 | 适配器/stub/生产禁用/externalWorker/告警生产者/探活脚本已提交；AT39/AT40 NOT_RUN；真实租户/凭据/外部监控未提供 | P33/P34、AT39/40 | backend-intel/SEC/OWNER | Owner 提供凭据与批准；真实投递/WS/宕机演练 |
| **G-15** | P36 异地/PITR/恢复审批 | **016 迁移本地加密备份+隔离恢复 PASS（RTO 3.24s，Architect；146 表/媒体校验）**；无 WAL/PITR、异地目标/密钥托管、恢复审批/维护联动、季度演练；AT46 仅本地 PASS | P36、AT46/47 | OPS/SEC/OWNER | Owner 提供异地/密钥/环境；实现/演练 WAL/PITR；不得用本地冒充异地 |
| **G-16** | P37 真实生产部署/CI | 生产配置/镜像/TestKit 守卫经 Architect 静态+实际镜像 PASS；`0fc04f4` CI 8/8；`f7c8b5f` 运行中、`c63dcc7` 待出；AT45 生产部署 NOT_RUN；真实 `.env.production`/域名/TLS/服务器未提供 | P37/P40、AT45/A5 | LEAD/OPS/SEC/OWNER | `c63dcc7` CI 绿灯；Owner 环境/部署批准；生产 preflight/HTTPS 实测 |
| **G-17** | P38 目标容量（AT48 FAIL） | 仅本机 loopback 探针（9,485 req/0 err、p95 77.5ms）与历史 5 场景；目标 2vCPU/4GB、低内存、批量图片/Excel、并发交易、长稳/磁盘未测 | P38、AT48 | QA/OPS/OWNER | Owner 提供目标机/数据规模；完整压测并记录资源/延迟/错误率 |
| **G-18** | P35 归档/隐私/AT47 | 维护/审计导出/安全中心 API 与 AuditOps UI 已提交；QA 实测维护 503/豁免/恢复、审计导出 201/下载；无 365 天归档实跑/恢复检索/隐私删除实跑；AT47 NOT_RUN；R-1 例外；五年 LEGACY | P35、AT47 | backend-intel/SEC/frontend-ops/OWNER+法务 | 归档加密/检索/恢复演练；Owner/法务确认保留/隐私删除 |
| **G-19** | 3C/LEGACY/业务口径未确认 | 上限 50%/叠加/舍入、18/12 月、手续费等级、运税、超付前发货、>312h、审计五年、业务时区、确认收货账户、R-2 SoD、邮件/单据语言未确认；AT 自动化多 PASS 但生产启用需 Owner 规则 | 多个 AT/P 行 | PM/LEAD→OWNER/SEC | Owner 逐项确认；未确认前保守默认/生产启用阻断；记录差异表 |
| **G-20** | P02.2 新 UI 四语言/真机/邮件单据语言 | AT-I18N-01/02/03 于 `2dff901` 判 PASS；P30/P31/P32/P35 新 UI 已挂载（`f7c8b5f`），其四语言/新页面 E2E 由 QA 最终回填；正式单据/邮件语言 Owner；真机/读屏器未验 | AT-I18N-01/03、P02.2/P30–P35 | QA/UX/OWNER | QA 新 UI 四语言/E2E 回填；真机；Owner 语言规则 |
| **G-21** | P07 盘差/冻结 outbox 通知未接 | AT10 PASS（自动）；盘差/冻结通知未接 outbox；RESOLVED 依赖 P29 更正单 | P07、AT10 | backend-core/intel/QA | 接 outbox；补通知验证；确认与 P29 联动 |
| **G-22** | P23 深链/真实银行 | 导出修复经 QA 复测；财务页/权限/导出 E2E PASS；财务核销/退款 step-up/冲销深链浏览器未全跑；客户付款记录/真实银行 UAT 未做 | P23、AT18/23 | QA/frontend-finance/backend-ops | QA 深链回填；真实银行 UAT |
| **G-23** | AT49 真机/最终 CI | 真机 Safari/Chrome 未跑；`c63dcc7` CI 与 QA 最终全量 E2E 未完成 | AT49、P08/P17/P29/P37/P39 | QA/OPS/OWNER | 真机执行；`c63dcc7` CI 8/8；QA 全量回填 |

### 2.3 中（P2）与低（P3）——简表

| ID | 级别 | 缺口 | 现状/下一步 |
|---|---|---|---|
| G-30 | 中 | 安全残留 R-3/R-4 | R-3 绑定列 UPDATE 留 runtime（015 触发器纵深防御）；R-4 CSRF 未 session 绑定；已接受，后续评估收紧 |
| G-31 | 中 | P25 装箱简化 | `measuredWeight`/`description` 未落库；真实称重/装箱 UAT 未做；浏览器装箱待 QA 回填 |
| G-32 | 中 | 定价配置长尾 | 促销仅 SKU 范围；策略历史无 diff；底价/基础价幂等未建；BELOW_FLOOR 浏览器审批未跑 |
| G-33 | 中 | P30/P31 指标与口径 | 业务时区/指标口径 Owner；缺历史 N/A；P30/P31 UI 已挂载待 QA 单跑；真实数据规模未验 |
| G-34 | 中 | 证据一致性 | QA 报告尚未更新到 `c63dcc7`；全量 81 项未在 `f7c8b5f` 重跑；旧 `test-results` 痕迹；QA 最终版为准 |
| G-35 | 中 | 旧配置/部署文档 | `deploy/*.example` 标 DEPRECATED 未删；新 UAT `test_uat.py --docker` 未运行；`rc-*` 已提交 `f7c8b5f` |
| G-36 | 中 | 测试数据/环境 | 隔离栈卷累计合成数据；8089 被 UAT 占用（RC 用 8090）；真实数据未用 |
| G-37 | 中 | P11/R-10 回滚负向 | `p11ProxySecurity` 未覆盖“有效 step-up 后业务失败回滚”；补用例或 SEC 接受 |
| G-38 | 中 | 经营/审计导出真实链 | P30/P35 导出 API/权限已测；P30 UI `export-orders-run` 通过；审计导出 UI 随 P31/P35 用例待单跑；真实 UAT 未做 |
| G-40 | 低 | R-1 create-admin 审计直插 | bootstrap CLI；SEC 接受；后续接入 redactor |
| G-41 | 低 | R-5 维护守卫 fail-open | 设计选择（运维可结束维护）；保持文档 |
| G-42 | 低 | R-6 actorLabel/历史不追溯 | 裁决 A：internal 保留、外部掩码；保持语义 |
| G-43 | 低 | R-7 TestKit 文案/完整演练 | `install.mjs` “001–014”文案；015/016 复跑后关闭 |
| G-44 | 低 | R-8 preflight clean manifest | clean 提交生成 manifest；真实 `.env.production` 未跑 |
| G-45 | 低 | R-10 P11 回滚用例 | 同 G-37 |
| G-46 | 低 | 旧 deploy examples/文档引用 | 已标 DEPRECATED 未删；`GO_NO_GO` 已补 |
| G-47 | 低 | 测试数据卷/旧失败痕迹 | 以最新回跑为准；不删业务卷 |

---

## 3. Owner / Environment 依赖（15 组；详见矩阵 §3 与 `GO_NO_GO.md` §4）

| Gate | 内容 | 影响 AT/P | 状态 |
|---|---|---|---|
| O-01 | 企业微信 Webhook 租户/群/UserID 映射/@/测试群 | AT39、P33 | 未提供；生产 disabled/stub |
| O-02 | 企微 WS/SDK/管理员接收；外部云监控/告警接收/宕机演练 | AT40、P34 | 未提供；WS disabled |
| O-03 | SMTP/发件人/收件人/模板/语言规则 | AT38 真实邮件、P33 | 未提供；邮件 stub |
| O-04 | 真实 PI/CI/PL 模板、公司/银行/受益人/出口/报关资料、单据语言/份数 | AT29/50、P26 | 未提供；合成模板/AT50 NOT_RUN |
| O-05 | 异地加密备份目标/密钥托管、WAL/PITR 小时级、恢复责任人、生产等价环境、演练批准 | AT46/47、P36 | 未提供；本地 016 恢复 PASS（RTO 3.24s） |
| O-06 | 正式域名/DNS/TLS、目标服务器（2vCPU/4GB 起）、真实 `.env.production`、初始人员/授权、部署批准 | AT45/50、P37/P40 | 未提供；AT45 生产 NOT_RUN |
| O-07 | 真实设备 Safari/Chrome、真实样本/内部验收参与人 | AT49/50、真机 | 未提供；AT49 FAIL |
| O-08 | 真实价格/底价/等级/促销/库存/人员/目标/真实数据规模、目标机压测 | AT48、P38 | 未提供；AT48 FAIL |
| O-09 | 3C 45+4 原文/修订与 LEGACY 口径（上限/叠加/舍入/18-12 月/手续费/运税/跨单/超付/>312h/审计五年/时区） | 生产启用规则 | 未提供；保守默认+生产阻断 |
| O-10 | 业务口径：确认收货账户、客户可见备注/售后公开、R-2 SoD、邮件/单据语言 | AT30/31/37/38 | 待确认 |
| O-11 | 法务/隐私删除/审计保留/关键证据范围 | AT47、P35 | 未提供；AT47 NOT_RUN |
| O-12 | 2FA 恢复责任人/受控服务器 | R09-Q14、P09 | 未提供；生产受控恢复挂起 |
| O-13 | 真实银行流水/退款/线下采购/异常处置 UAT | P18–P23 | 未提供 |
| O-14 | 真实客户试运行、生产部署/维护窗口、合并 main、正式 tag/发布批准 | AT50、P40 | 未授权；PR Draft，生产 NO-GO |
| O-15 | Test Kit v2 015/016 完整演练/验收数据范围、外部 QA/RC 栈安装许可 | A1/P39/AT50 | 015/016 回填 pending |

---

## 4. 行级 PARTIAL 原因（44 行；简表）

- **P01–P02.2**：P01/P01.1/P02/P02.1 已 COMPLETE；P02.2 新 UI 四语言/真机/邮件单据语言待 QA 回填/Owner。
- **P03–P10**：AT06/07/09/10/03/04/17 等自动 PASS；专项深链浏览器（导入 XLSX/图片/盘差/P11 删除/BELOW_FLOOR）待 QA 最终回填；P07 outbox、真机/Owner 长尾。
- **P11–P15**：AT02/11–14/33 等自动 PASS；P11/P15 浏览器深链、BELOW_FLOOR 审批、R-10/R-11、3C LEGACY 待 Owner/QA。
- **P16/P17**：AT38 PASS、P17 专项多数通过；真实通道、全量最终回填待 Owner/QA。
- **P18–P23**：AT18–25/33/34/35 等 PASS；财务深链/真实银行/P23 客户付款记录待 QA/UAT。
- **P24–P29**：**G-07 关闭、AT26/28/29/30/31 改判 PASS**；浏览器完整深链/真实仓库 UAT/确认收货账户/PDF 模板待 QA/Owner。
- **P30/P31/P32/P35**：UI 已随 `f7c8b5f` 挂载；P30/P32 UI 用例通过；P31/P35 用例因 spec strict-mode 待单跑；AT36/37 pending、AT47 NOT_RUN；指标口径/归档/隐私待 Owner。
- **P36–P39**：016 恢复 RTO 3.24s、RTO/文档/TestKit 通过；AT45 生产/AT46 异地/AT48 容量/AT49 真机与 CI 待 Owner/QA。
- **A1–A6**：A1 TestKit 02d118a 闭环、015/016 回填 pending；A2/A6 016 迁移/恢复 PASS；A3 安全复核收尾；A5 文档已更新、CI 待出；A6 旧回归/141 tests 通过。
- **P40**：BLOCKED_OWNER（真实试运行/生产配置核验/发布/合并/正式 tag 仅 Owner）。

---

## 5. 闭环顺序（下一棒）

1. **QA**：在 `c63dcc7` 重建 QA/RC 栈；修 `real-v1-analytics-ops-ui.spec.ts` P31 strict-mode 断言并单跑；回填全量 81 项、AT36/37、G-07 浏览器深链、G-24 真实改底价、016 迁移/恢复；更新 `RC_TEST_REPORT`/`TEST_REPORT`/`TEST_ENV`。
2. **TestKit**：016 栈复跑 install/verify/uninstall/retire 并回填 `TEST_KIT_V2_TEST_REPORT`；QA/Lead 复核。
3. **Lead**：确认 `c63dcc7`（或其后仅文档/证据提交）CI 8/8；PR checks/PR 文档/GO_NO_GO 与最终证据一致。
4. **SEC**：确认 `SECURITY_REVIEW` 适用于 `c63dcc7`（或发布补充说明）；R-2 SoD 交 Owner。
5. **PM**：QA 最终报告落盘后更新三文件统计（AT36/37 改判、P24–P39/A1–A6 行级升级）；以 QA 最终版为准。
6. **Owner**：按 `GO_NO_GO.md` §4 逐项确认门禁；生产/合并/发布仅 Owner 批准后另行决定。

**RC1 达成（可提交 Owner 验收）判定**：G-01～G-06 全部关闭（QA 最终 E2E/AT 回填、AT36/37 通过、TestKit 015/016 回填、`c63dcc7` CI 8/8、文档一致、安全确认）；AT48/AT49/AT39/40/45/46/47/50 的 Owner/Env 限制明确列示；**生产 Go/合并/正式发布仍需 Owner 另行书面批准**。

---

## 6. 更新记录

- 2026-12-16 09:40 PT：对齐候选 **`c63dcc7`**、`ARCHITECT_RC_REVIEW.md`（09:24 终版，**Go 附残留/条件**）、`GO_NO_GO.md`（09:05）、Lead/QA 对齐消息：**G-07 关闭**（Architect 真实 runtime P24–P29 闭环、授权扫描归零、103/103、RBAC 200；QA runtime API 部分通过；AT26/28/29/30/31 改判 PASS）；**G-24 关闭**（c63dcc7 payload 修复，Architect 复验 delivered；pricingV1 3/3 + notifications 13/13）；**F1/F2 关闭**（016 风险守卫 + 过期锁扫描）；**G-48 关闭**（P30 UI 用例通过）；AT36/37 暂 FAIL（pending QA P31 spec 单跑）；AT48/49 保持 FAIL；TestKit 015/016、QA 最终回填、`c63dcc7` CI、Owner 门禁未完成；QA 报告最终版为准。
- 说明：本文件不修改源码/迁移/PR/GO_NO_GO；未执行真实外发/部署/发布。
