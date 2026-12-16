# AOKING Direct V1.0 — RC1 产品缺口登记与闭环台账（PRODUCT_GAP_REGISTER）

更新：2026-12-16 07:50 PT · 维护：PM（`pm-product`，task-33）· **已对齐 QA `RC_TEST_REPORT.md`（07:23 定稿、无占位：全量 81 项 E2E 56/25/0、RC 21/0/0、15 迁移 restore-drill RTO 2.00s；AT26/28/29/30/31 因 G-07 下调 FAIL）与 `TEST_KIT_V2_TEST_REPORT.md`（07:19 更新；§6.0 暴露 runtime 权限缺口 F2–F5+status；§3/§4 待回填、015 未复测）；随最终提交更新**

- **基线**：已提交 HEAD `2dff901`（06:43 PT；`be65b07` 06:34 PT 之上修复目录返回滚动/E2E 密码策略）+ 未提交 RC WIP（P30/P31 经营 UI、P35 AuditOps/SecurityCenter UI、P32 前端、TestKit v2、新 E2E specs、RC 脚本、QA/TestKit 报告与部分文档）。
- 配套：[ACCEPTANCE_MATRIX.md](ACCEPTANCE_MATRIX.md)（RC 总矩阵/AT/门禁）、[ACCEPTANCE_RC_SUMMARY.md](ACCEPTANCE_RC_SUMMARY.md)（汇报数字）、[RC_TEST_REPORT.md](RC_TEST_REPORT.md)（QA 原始报告；07:23 已回填无占位）、[TEST_KIT_V2_TEST_REPORT.md](TEST_KIT_V2_TEST_REPORT.md)、[SECURITY_REVIEW.md](SECURITY_REVIEW.md)。
- **证据原则**：只登记有实际证据/代码/提交/日志的缺口；未运行/skip/Mock/WIP 未提交不写成通过；Owner/Environment 门禁单列，不用本地 stub 冒充；QA 报告 07:23 已回填无占位；TestKit §3/§4 待回填。
- **级别**：**阻断（P0）**=不关闭不得宣布 RC1 COMPLETE/不得合并；**高（P1）**=核心/上线门禁缺口；**中（P2）**=长尾/文档/非阻断残留；**低（P3）**=已接受残留/优化。

---

## 1. 缺口总览（截至 07:50 PT）

| 级别 | 数量 | 说明 |
|---|---|---|
| 阻断（P0） | **7** | G-01～G-07：最终全绿/CI 未收口、失败/未完成项（AT26/28/29/30/31、AT36/37/48/49——AT26–31 属 G-07）、前端 UI 未挂载、TestKit 015/提交/QA 验收（02d118a 已闭环）、文档/CI/门禁、安全复核 PARTIAL 收口、**G-07 运行时角色必要授权缺失（TestKit F2–F5+F5b，QA 独立复核）** |
| 高（P1） | **15** | G-10～G-24：P11/P15/P13/P24–P29 深链/真实 UAT、真实外发/WS、异地恢复、生产部署、目标容量、归档/隐私、LEGACY/业务口径、客户四语言新 UI/真机、P07 outbox、P23 深链、AT49 真机/最终 CI、**G-24 改底价必达通知事件名错配** |
| 中（P2） | **9** | G-30～G-38：安全残留跟进、P25 简化、定价长尾、指标口径、测试/证据一致性、旧配置、测试数据、P11 回滚、经营/审计导出真实链 |
| 低（P3） | **9** | G-40～G-48：R-1/R-5/R-6/R-7/R-8/R-10、旧 example、测试数据卷、**G-48 02d118a analytics/orders 404（HEAD 已有路由待复测）** |
| Owner/Environment 门禁 | **15** | O-01～O-15（§3）；未执行不得宣称完成 |
| 需求行 | 49 | COMPLETE 4（P01、P01.1、P02、P02.1）/ PARTIAL 44 / NOT_STARTED 0 / BLOCKED_OWNER 1（P40）/ FAILED 0 |
| AT/专项（55） | — | **PASS 42 · FAIL 9（AT26/28/29/30/31：G-07 runtime；AT36、AT37、AT48、AT49）· NOT_RUN 4（AT39、AT40、AT47、AT50）· SKIP 0**（对齐 QA `RC_TEST_REPORT.md` 07:20 版；AT45/AT46 计 PASS 本地层，生产/异地 NOT_RUN） |

**TestKit v2 02d118a 闭环（07:33）**：报告定稿（§3/§4 已回填；`--verify` **48/48 PASS**；完整安装/幂等/无交易卸载/有交易拒绝 exit 4/retire/retired 后 401+拒绝/守卫 5 类 exit 3/生产禁用/0600 凭据 PASS；证据 17 文件；batch `TK2-20261216-269EAF`）；**015 栈未复测、未提交、QA/RC 栈安装未测、QA 未验收** → A1 仍 PARTIAL / G-04 仍阻断；F8 死信 → **G-24（高）**；F9 02d118a `/api/admin/analytics/orders` 404（HEAD `analytics/routes.ts:106`+`app.ts:151` 已有路由，待下一 SHA 确认 → G-48 低）。

**新发现（阻断级，07:25；QA 07:20 独立复核）**：**G-07 运行时角色必要授权缺失**——TestKit `TEST_KIT_V2_TEST_REPORT.md`（07:12/07:19/07:33）§6.0 实测 F2–F5 + F5b（`inventory_correction_requests` INSERT `status`）；PM 在 HEAD `2dff901` 复核仍存在；**QA 在 QA 栈 DB 查 `information_schema.column_privileges` 逐项确认（§5.5），并将 AT26/AT28/AT29/AT30/AT31 由 PASS 下调为 FAIL（G-07 runtime；PG owner/组件层 PASS 保留）**；QA 结论：**阻断 RC 放行**。真实 runtime 角色下 P24–P29 出库/装箱重存/单据规则/文档生成/物流/签收/异常损失/更正申请/幂等收尾将 409/500。**需 Lead/backend/SEC 补 5 项最小授权（或改 upsert/锁方式）+ runtime 角色集成测试 + QA 下一 SHA 真实 runtime 重验**。F1（followup 路由顺序）与 F6（`all_done` 缺 COALESCE）已在 `be65b07` 修复；**AT46 已由 QA 在 15 迁移重跑 `restore-drill` PASS（RTO 2.00s）**。

**已关闭/已修复（QA 实测确认）**：P23 导出运行期权限缺陷（`be65b07` 修复；QA 实测 CSV 创建+下载、XLSX `completed`+真实 `PK` 下载、其他内部用户 404）；`real-catalog` 移动滚动回归（`2dff901` 修复；QA 实测 desktop 15.2s + mobile 35.4s 通过，严格 `scrollY ±1`，AT08 PASS，§5.2 记录缺陷关闭）；`real-v1-ops-finance` 2 项超时（QA `2dff901` 重跑 ops-finance **6/6**；定向有效 20 pass/8 skip/0 fail）；followup 路由顺序（`be65b07` 修复）与跨仓分次出库 `all_done` COALESCE 缺陷（`be65b07` 修复，TestKit F6）；p13 生命周期测试已提交（QA clean PG 24 文件/226 tests 全过，首轮 1 例 `p23RuntimeExport` 夹具 flake 单独 4/4）。

> **阻断 6 项全部关闭 + 占位回填/最终全量全绿 + QA/TestKit/Security 收口 + Owner 门禁清单明确后，才可讨论 RC1 COMPLETE/合并/发布。**

---

## 2. 缺口明细

### 2.1 阻断级（P0）

| ID | 缺口 | 证据/现状 | 影响 | 责任 | 状态 | 关闭条件 |
|---|---|---|---|---|---|---|
| **G-01** | 最终提交未一次全绿/CI 未绿 | QA `RC_TEST_REPORT.md`（07:23 定稿、无占位）：**全量 81 项 E2E 56 pass/25 skip/0 fail（23.3m）**；**RC 栈定向 E2E 21/0/0（8.1m）**；定向 20 pass/8 skip/0 fail；clean `2dff901`：lint 通过、前端 66 pass/5 skip（71 文件）/877 pass+27 skip（904 tests）、API 19/432、PG 24 文件/226 tests 全通过（首轮 1 例夹具 flake，单独 4/4，重跑全绿）；15 迁移 restore-drill PASS（RTO 2.00s）；安全侧旧全量 23 文件 218/220（p13 瞬时、单跑 3/3；最终 SHA 需复跑）；`be65b07` real-e2e 密码 flake 已修 `2dff901`；**`2dff901` CI 重试因本机 Docker 地址池耗尽失败（环境资源；最终 CI 待确认）**；Lead 下一 SHA 待提交 | 全量验收、AT49、P39/A6/A3 | QA、Lead、SEC | 进行中 | 最终提交一次全绿（全量 E2E + 全量 PG/安全套件 + 前端/API + CI 8/8）；无未解释失败；QA 在下一 SHA 复验 G-07/新 UI |
| **G-02** | QA 判 FAIL 的 9 项（AT26/28/29/30/31 G-07；AT36/37；AT48；AT49） | AT26/28/29/30/31：G-07 runtime 权限缺口（见 G-07；QA §5.5 独立复核，PG owner/组件层 PASS 保留）；AT36：P30/P31 前端未挂载；AT37：P32 前端未挂载；AT48：目标 2vCPU/4GB/真实规模未压测（`2dff901` RC 探针 9,485 req/0 err、p50 4.62/p95 77.5/p99 82.89ms，loopback）；AT49：真实设备 Safari/Chrome 未跑 + 全量 81 项 E2E（56 pass/25 skip/0 fail）/`2dff901`/最终 CI 绿灯待确认（`0fc04f4` 8/8；`06f4ffd` 1 项已修；**`2dff901` CI 重试因本机 Docker 地址池耗尽失败**；clean 单测/PG 已过） | AT26/28/29/30/31/36/37/48/49；P24–P32/P38/P39 | backend/Lead/SEC + frontend-ops/admin、QA、OPS、OWNER | 未关闭 | 修 G-07 + runtime 重验（AT26/28/29/30/31，见 G-07）；前端提交/挂载 + 新 E2E（AT36/37）；目标机压测（AT48，Owner 环境）；真机 + 全量 81 项 + 最终 CI 全绿（AT49，Owner 设备）；回填后重新判定 |
| **G-03** | P30/P31/P32/P35 前端 UI 未挂载（QA 确认 NOT_IMPLEMENTED；WIP 已交） | QA `2dff901`：真实会话可见 P11/P15/财务/履约/售后面板，但**无 P30 Dashboard、P31 目标/排名/跟进、P32 快速订货、P35 维护模式/AuditOps 导航/tab**；后端 API/测试通过；QA 报告：frontend-ops（P30/P31/P32/P35 UI）与 frontend-finance（P26 PDF/单据下载、P24/P29 出库异常/损失、逾期扫描、P23 导出列表/过期/403 UI）**已在 QA 本轮末交付 WIP 测试契约**；QA 已预写 `real-v1-analytics-ops-ui.spec.ts`，待 Lead 提交下一 SHA 后重建验证并更新 AT36/AT37/AT29/AT30/AT46 | AT36/AT37 FAIL、AT47 NOT_RUN；P30/P31/P32/P35；AT-I18N 新面板 | frontend-ops/admin/finance、Lead、QA | 进行中（WIP 已交，待提交/下一 SHA） | Lead 提交 WIP；QA 在下一 SHA 重建跑 `real-v1-analytics-ops-ui.spec.ts` 与新页面 E2E；复验 AT36/37/47/29/30/46；更新矩阵 |
| **G-04** | Test Kit v2 02d118a 已闭环；015/提交/QA 验收未闭环 | `TEST_KIT_V2_TEST_REPORT.md`（07:33 定稿）：**02d118a 实测闭环**——§1 1–14 PASS、§3/§4 已回填、**`--verify` 48/48 PASS**、完整安装/重复安装幂等/无交易卸载/有交易拒绝 exit 4/retire/retired 后 401+拒绝/守卫 5 类 exit 3/生产禁用/0600 凭据 PASS、证据 17 文件（`test-kit/v2/evidence/`）、manifest SHA `03de3dea…`、batch `TK2-20261216-269EAF`；**仍缺**：**015 栈 NOT RUN**（实测仅 `02d118a`/14 迁移；P15 订单级有效价未验）、QA/RC 栈安装未测、`test-kit/**`/`scripts/v1/testkit*`/两份文档未提交、`testkitGuards.test.ts` 未提交、QA 未验收；F2–F5+F5b → G-07；F8 → G-24 | A1/P39/AT50/O-15；F2–F5→G-07；F8→G-24 | TestKit、QA、Lead | 02d118a 闭环；整体仍阻断 | 在 clean 最新 HEAD（015）重建 `akdv1-testkit-v2` 复跑 install/verify/uninstall/retire（含 G-07/G-24 修复后）；QA/Lead 复核；Lead 提交；更新 A1/AT50 |
| **G-05** | 文档/CI/门禁未收口 | QA 报告已落盘未提交（07:23 已回填无占位）、TestKit 报告已落盘未提交（07:19；§3/§4 待回填）；`PR_BODY`/`PR_READINESS`/`IMPLEMENTATION_STATUS` 仍 05:16 版本；`README` 05:53；`GO_NO_GO.md` 缺；`TEST_REPORT` 已追加 RC 章节（07:23，未提交）；`2dff901` CI 重试因本机 Docker 地址池耗尽失败（环境资源；最终 CI 待确认）；新 UAT `test_uat.py --docker` 未运行（8088 未触碰；8089 被 `akd-integrated-a-uat-web-1` 占用→RC 用 8090）；15 迁移 restore-drill PASS（RTO 2.00s/RPO 22s）；`rc-*` 未提交 | A2/A5/A6/P40、汇报口径 | Lead、QA、PM、OPS | 进行中 | QA 提交报告；Lead 提交 WIP/更新 PR 文档/补 GO_NO_GO/同步 CI；PM 更新三文件；新 UAT 独立栈验证；G-07 修复+重验 |
| **G-06** | 安全复核 PARTIAL（Conditional Go 条件未全部满足） | `SECURITY_REVIEW.md`（`be65b07` 提交版）：阻断 0/开放高危 0；已修闭环 6；中残留 2（R-3/R-4 已接受）；低残留 7；未验证/Owner 门禁 5 组（真实外发/异地恢复/真实部署/归档检索/试运行）；clean `2dff901` 单测/PG 已过；全量 81 项 E2E/最终提交安全复跑/TestKit 015 未收口 | A3、AT43/44/45、P11/P15/P24–P35 | SEC、QA、Lead、OWNER | 进行中 | 最终提交后安全复跑/确认；全量一次全绿；QA 占位/TestKit/真实环境条件关闭或 Owner 接受；安全复核可升 COMPLETE |
| **G-07** | **运行时角色必要授权缺失（真实 runtime 路径 P24–P29 失败）** | TestKit §6.0 F2–F5 + status（07:12 报告；PM 在 HEAD `2dff901` 复核未修）：① `v1_action_idempotency` 缺 UPDATE（`fulfillment/shared.ts:174` `finishIdempotency`；provision 仅 SELECT/INSERT）→ 出库、单据生成/签发/发布/替代、物流更新、签收、异常/损失登记在幂等收尾 409；② `document_required_rules` 缺 DELETE（`service.ts:1567` DELETE+INSERT；provision 仅 UPDATE）→ `PUT /api/admin/fulfillment/document-rules` 500/409；③ `packing_cartons` 缺 DELETE（`service.ts:1015` DELETE+INSERT；仅 `packing_carton_items` 有 DELETE）→ 重新保存装箱 409；④ `order_reservation_lines` 无 UPDATE 列授权（`service.ts:699` `SELECT ... FOR UPDATE`）→ 出库 409；⑤ `inventory_correction_requests` 列级 INSERT 缺 `status`（`service.ts:4004-4008` 插入 `PENDING`；provision `:150` 无 status）→ 创建更正申请 409。TestKit 在自有栈手动 GRANT 绕过（`test-kit/v2/lib/scenarios.mjs:140-168`），故其场景通过不代表产品 runtime 通过；QA PG 用 owner 连接、E2E 只走页面/入口，`runtimeLeastPrivilege` 6/6 只测过宽未测缺失 | P24/P25/P26/P29（出库/装箱/单据规则/文档生成/物流/签收/异常损失/更正/幂等收尾）；AT24–AT31、AT44；真实仓库/上线门禁；A3/A6 | Lead、backend-ops、backend-core、SEC、QA | **未修复（阻断）** | `provision-runtime-role.ts` 补 5 项最小授权（`GRANT UPDATE (resource_type,resource_id,result) ON v1_action_idempotency`、`GRANT DELETE ON document_required_rules`、`GRANT DELETE ON packing_cartons`、`GRANT UPDATE (quantity) ON order_reservation_lines`、`GRANT INSERT (status) ON inventory_correction_requests`）**或**改服务为 upsert/安全锁方式；新增 **runtime 角色**集成测试（用 runtime 连接跑 dispatch/装箱重存/单据规则/文档生成/更正申请/幂等收尾）；QA 在下一 SHA 用真实 runtime 会话重验 AT26/28/29/30/31；更新矩阵/安全复核/TestKit 报告 |

### 2.2 高（P1）

| ID | 缺口 | 证据/现状 | 影响 | 责任 | 下一步/关闭条件 |
|---|---|---|---|---|---|
| **G-10** | P11 深链/回滚缺口 | QA AT02/AT33 判 PASS（自动：`p11AdminProxy` 3/3、`p11ProxySecurity` 4/4、`p11Orders` 2/2、`real-v1-proxy-approvals` UI 冒烟、`real-v1-ops-finance` 删除归档页面）；但浏览器完整 step-up 删除执行、BELOW_FLOOR 浏览器审批未跑；`p11ProxySecurity` 缺“有效 step-up 后业务失败回滚”（R-10） | AT02/AT33/AT43、P11 | QA、backend-core、frontend-admin、SEC | 补完整 step-up 删除/BELOW_FLOOR E2E、回滚用例或 SEC 接受；更新 P11 |
| **G-11** | P15 深链/BELOW_FLOOR/3C | QA AT12/AT13/AT14 判 PASS（自动：`p15PricingChain` 6/6、`pricingV1` 3/3、`real-v1-pricing` 3/3、`real-order-confirmation` 历史）；BELOW_FLOOR 浏览器审批（原因+step-up）NOT_RUN；无独立安全 E2E（R-11）；3C 上限/叠加/舍入 LEGACY；促销仅 SKU 范围；策略历史无 diff | AT11/12/13/14、P12–P15 | QA、frontend-admin、backend-core、OWNER | 补 BELOW_FLOOR 浏览器审批；Owner 确认 3C；LEGACY 生产前保守；长尾按需 |
| **G-12** | P13 全量/LEGACY | QA AT34 判 PASS（自动：`p13TierLifecycle` 3/3、`finance` AT34、`pricingV1`、`real-v1-pricing` 等级创建）；全量 23 文件在最终 SHA 待复跑；客户等级进度浏览器未跑；18/12 月无采购与手续费是否计等级 LEGACY（当前不计） | AT34、P13 | QA、backend-core、frontend-ops、OWNER | 最终全量复跑全绿；客户等级进度 E2E；Owner 确认 18/12/手续费口径 |
| **G-13** | P24–P29 深链/跨模块/真实 UAT | QA AT24–AT32 判 PASS（自动：`p24P29Fulfillment` 2/2、`p24P26DocumentsPdf` 2/2、`p28AfterSalesNotify` 2/2、`p29AnomaliesConcurrency` 2/2；`real-v1-ops-finance` 页面/权限/入口/导出/基础登记通过）；完整出库/PDF 下载/物流/签收/售后/更正 step-up 浏览器链未跑；已出库后退款/冲销异常队列跨模块联验待补；PDF WinAnsi（CJK 回退）；确认收货账户/售后公开口径 Owner；真实仓库 UAT 未做 | AT24–AT32（AT26/28/29/30/31 已判 FAIL）、P24–P29 | QA、backend-ops、frontend-finance、OWNER | **先修 G-07 runtime 授权**（否则真实 runtime 出库/装箱/单据/物流/签收/更正失败）；修后 QA 真实 runtime 重验恢复 AT26/28/29/30/31；补深链/跨模块 E2E 与真实 UAT；Owner 口径；真实模板/仓库 |
| **G-14** | P33/P34 真实外发/WS未实现 | QA AT39/AT40 判 **NOT_RUN**；`be65b07` 提交 WeCom webhook 适配器（SSRF/allowlist/密钥/脱敏，仅非生产 stub）、SMTP stub、externalWorker 死信/映射守卫、alertProducers、`monitor-health.mjs`；生产强制 disabled；WS 无实时连接；真实发送仅注入 fetch 单测；真实租户/群/密钥/外部监控未提供 | AT39/AT40、P33/P34 | backend-intel、SEC、OWNER | Owner 提供租户/群/映射/SMTP/WS/外部监控与批准；真实投递/失败/重连/宕机演练；在此之前不得写“真实外发完成” |
| **G-15** | P36 异地/PITR/15 迁移恢复 | QA AT46：**本地合成 PASS（15 迁移）/异地+小时级 NOT_RUN**；`backup-encrypted --verify` 通过；**QA 在 `2dff901` 15 迁移重跑 `restore-drill` PASS（15 迁移/146 表/45 订单/5096 审计/127 媒体/RTO 2.00s/RPO 22s）**；无 WAL/PITR、异地目标/密钥托管、恢复审批/维护模式联动、季度独立演练 | AT46/47、P36 | OPS/Lead、SEC、OWNER | Owner 提供异地目标/密钥/恢复责任人/生产等价环境；实现/执行 WAL/PITR；真实生产备份恢复/升级回滚演练；不得用本地合成演练冒充异地/PITR |
| **G-16** | P37 生产部署/CI 真实执行 | QA AT45：**本机门禁 PASS（计 PASS）、生产部署 NOT_RUN**；`verify-compose.sh`/`test-smoke-isolation.sh`/`prod-preflight`/Dockerfile Real-only/CI docker-smoke 通过；`0fc04f4` CI 8/8；`be65b07` real-e2e 密码 flake（`2dff901` 修）；clean `2dff901` 单测/PG 通过；`2dff901` CI 重试因本机 Docker 地址池耗尽失败（环境资源；最终 CI 待确认）；真实 `.env.production`/域名/TLS/目标服务器/部署未执行；旧 example 标 DEPRECATED 未删 | AT45、P37/P40 | LEAD/OPS、SEC、OWNER | 同步最终 CI；clean 提交生成 release manifest；Owner 提供真实环境并批准；生产 preflight/HTTPS/端口隔离实测 |
| **G-17** | P38 目标容量未验（AT48 FAIL） | QA AT48 判 **FAIL**；RC 栈 `2dff901` 探针 9,485 req/0 err、p50 4.62/p95 77.5/p99 82.89ms（`0fc04f4` 对照 10,450/0/3.98/78.84/83.66，本机 loopback）；`02d118a` 5 场景（RCD §8）；备份/恢复 RTO 2.00s（15 迁移）；目标 2vCPU/4GB、低内存、批量图片/Excel、并发交易、长稳/磁盘未测 | AT48、P38、R08-Q10 | QA、OPS、backend-intel、OWNER | Owner 提供目标硬件/数据规模/压测环境；执行完整压测并记录资源/延迟/错误率/outbox lag；不足先扩容；未测前不宣称容量 |
| **G-18** | P35 归档/隐私/UI 未闭环（AT47 NOT_RUN） | 后端 `ops/audit-archives`、审计导出/维护模式/安全汇总已提交；QA 真实会话维护窗口 create→step-up approve→start→业务写 503→end→恢复、审计导出 201/下载非空、audit-logs 200；**AuditOps/维护模式 UI 未挂载**；`archive-audit.mjs` 未独立执行；365 天归档检索/恢复、关键证据保留、隐私删除流程未实测；R-1 bootstrap 审计例外；五年提及 LEGACY | AT47、P35 | backend-intel、SEC、frontend-ops、OWNER/法务 | AuditOps/SecurityCenter UI 挂载；归档加密/检索/恢复演练；Owner/法务确认保留期限/关键证据/隐私删除；补审计导出浏览器用例 |
| **G-19** | 3C/LEGACY/业务口径未确认 | 3C `AKD-BD-3C-001` 45+4 原文缺失；上限 50%/叠加/舍入、18/12 月无采购、手续费是否计等级、运税/报价、跨单、超付前发货、>312h 恢复、审计五年、业务时区未确认；业务口径：确认收货账户（R06-Q08）、客户可见备注/售后公开、R-2 SoD、邮件/单据语言未确认。AT11/20/22/34 自动化 PASS，但生产启用前仍需 Owner 确认规则 | 相关 AT/P12–P15/P22/P27/P30/P35；O-09/O-10 | PM/LEAD→OWNER；SEC（R-2） | Owner 逐项确认/修订；未确认前保守默认+阻断受影响生产启用；记录差异表；AT 中的 LEGACY 说明保持 |
| **G-20** | 客户四语言新 UI/真机/邮件单据语言 | QA AT-I18N-01/02/03 判 **PASS**（自动，桌面+mobile 模拟；`real-p022-i18n`/`real-p022-gaps`/`real-catalog`/`real-orders`；`2dff901` 增 i18n 测试）；**P30/P31/P32/P35 新 UI 未挂载**（其四语言待补）；正式单据/邮件语言 Owner；读屏器/真实设备未验收；客户安全文案并入主词典 WIP | AT-I18N-01/03、P02.2/P30/P31/P32/P35 | QA、UX、frontend-ops/admin、OWNER | 新 UI 挂载后补四语言/E2E；真机 P39；Owner 语言规则；客户安全文案并入主词典 |
| **G-21** | P07 盘差/冻结 outbox 通知未接 | QA AT10 判 PASS（自动：`catalogV1`/`catalogInventory`/`p24P29`/`real-v1-catalog-ops` 盘差记录+必填关闭/冻结阻断）；**盘差/冻结通知未接 outbox**；`RESOLVED` 依赖 P29 更正单（当前 Dismiss/Release） | AT10、P07 | backend-core、backend-intel、QA | 接盘差/冻结 outbox（admin/经理通知）；补 AT10 通知验证；确认 `RESOLVED` 与 P29 联动 |
| **G-22** | P23 深链/真实银行（导出已关闭） | P23 导出缺陷 `be65b07` 已修并 QA 复测通过（CSV/XLSX/404，QA 实测通过）；财务页/权限/导出/基础登记 E2E 通过；财务核销/退款 step-up/冲销等深链浏览器未全跑（PG/组件覆盖）；客户付款记录浏览器/UAT；真实银行 UAT；AT36 FAIL 主因 P30/P31 UI 未挂载（非 P23） | AT18/23/36、P23 | QA、frontend-finance、backend-ops | 补深链浏览器/客户付款记录 E2E；真实银行 UAT；AT36 随 P30/P31 UI 挂载恢复 |
| **G-23** | AT49 真实设备/全量 81 项/最终 CI | QA AT49 判 **FAIL（部分）**：`0fc04f4` 8/8；`06f4ffd` 1 项断言已修；`be65b07` real-e2e 密码 flake 已修 `2dff901`；clean `2dff901` 单测/PG 通过；RC 栈定向 E2E 21/0/0 通过；全量 81 项 E2E 已通过（56 pass/25 skip/0 fail）；**`2dff901` CI 重试因本机 Docker 地址池耗尽失败（多栈并行 32 网络；环境资源问题）**；真实设备 Safari/Chrome 未跑；本地 `test-smoke-isolation.sh` PASS | AT49、P08/P17/P29/P37/P39 | QA、OPS、SEC、OWNER | 回填 全量 81 项 E2E（56 pass/25 skip/0 fail）；`2dff901`/最终提交 CI 全绿；Owner 提供真机执行并记录；未跑前不标 PASS |
| **G-24** | **改底价 “admin 必达通知”事件名错配（TestKit F8；高）** | `pricing/service.ts:604` 发出 `PRICING_FLOOR_CHANGED`，通知模板/outbox 映射仅 `PRICE_FLOOR_CHANGED`（`notifications/outbox.ts:208`、`messages.ts:1275`）→ worker 判未知事件 **dead_letter（config_error）**；TestKit 02d118a 实测 4 死信；`pricingV1.test.ts:313-316` 断言错误事件名掩盖；HEAD `2dff901` 复核未修 | P12（经理改底价必达 admin 通知）、P16、AT12/AT38 | Lead、backend-core、backend-intel | **未修（高；建议随 G-07 同修，1 行）** | 改发 `PRICE_FLOOR_CHANGED`（或加兼容映射）+ 更新 `pricingV1` 断言 + worker 投递验证；QA 下一 SHA 用真实改底价复验 outbox delivered、无死信；更新 P12/P16/AT12/AT38 |

### 2.3 中（P2）

| ID | 缺口 | 证据/现状 | 影响 | 责任 | 下一步 |
|---|---|---|---|---|---|
| **G-30** | 安全残留 R-3/R-4 | R-3 runtime 仍保留 refund/reversal/order_delete 绑定列 UPDATE（015 触发器为纵深防御，已接受）；R-4 CSRF 未 session 绑定/登录轮换（签名令牌+Origin/Host+Sec-Fetch-Site，已接受） | AT43/44、A3 | SEC、backend-ops | 记录安全复核；后续评估收紧（列权限/绑定/轮换） |
| **G-31** | P25 装箱简化 | 013 无 `measuredWeight`/`description` 列；真实称重/装箱/尾箱混装仅 PG/组件测试；浏览器装箱未跑；真实 UAT 未做 | AT28、P25 | backend-ops、frontend-finance | 评估补字段；真实称重/装箱 UAT；补浏览器装箱 |
| **G-32** | 定价配置长尾 | 促销仅 SKU 范围；策略历史无 diff；底价/基础价按值幂等未建；BELOW_FLOOR 浏览器审批未跑；`profile`/审计展示有限 | AT11/12/14、P12/P14 | backend-core、frontend-admin | 按运营需要补范围/幂等/历史 diff；补 E2E；LEGACY 另列 |
| **G-33** | P30/P31 指标与口径 | 业务时区/指标口径未 Owner 确认；缺历史 N/A；P30 未逐端点 fuzz；P31 客户活跃阈值/等级联动 LEGACY；真实数据规模未验；UI 未挂载（G-03） | AT32/35/36/37、P30/P31 | backend-intel、QA、OWNER | Owner 确认口径/时区；补测试；真实数据规模压测（P38） |
| **G-34** | 测试/证据一致性 | 全量 81 项 E2E 已回填；clean `2dff901` 单测/PG、RC 栈定向 21/0/0 已回填通过；`TEST_REPORT` 未追加最新章节；旧 `test-results/` 06:24 失败痕迹（非最终）；QA/TestKit 报告未提交 | 汇报数字、A5/A6 | QA、Lead、PM | 最终提交统一回填并落盘；PM 按新证据更新三文件 |
| **G-35** | 旧配置/部署文档 | 旧 `deploy/*.example` 标 DEPRECATED 未删；`RC_DEPLOYMENT_GUIDE` 本机 HTTP 模式已更新；新 UAT `test_uat.py --docker` 未跑；`rc-*` WIP | A2/A5/P37 | LEAD/OPS、QA | 清理/保留说明；最终提交后跑新 UAT/RC 栈；同步 README |
| **G-36** | 测试数据/环境整洁 | 隔离栈卷累计多轮合成数据（未删卷）；TestKit 栈 `02d118a` 仅 14 迁移；8089 被其他栈占用（RC 用 8090）；8087/8088 未触碰；真实数据未用 | 环境可复现性 | QA、TestKit、OPS | 记录环境快照/端口/卷；最终验收使用 clean 栈；不删业务卷 |
| **G-37** | P11/R-10 回滚负向缺口 | `p11ProxySecurity` 未覆盖“有效 step-up 后业务失败回滚”；owner 覆盖“业务不绕过”，但事务回滚独立用例缺 | AT43、P11 | SEC、backend-core | 补独立回滚用例或由 SEC 接受 |
| **G-38** | 经营/审计导出真实链 | 导出公式注入/归属/下载权限经 `exportSecurity`/`p30P35`/QA API 通过；P30/P35 UI 未挂载；浏览器导出/下载只验证财务导出；审计导出口径真实 UAT 未做 | AT36/44、P30/P35 | frontend-ops、QA | UI 挂载 + E2E；Owner/UAT 验证 |

### 2.4 低（P3）

| ID | 缺口 | 证据/现状 | 影响 | 责任 | 下一步 |
|---|---|---|---|---|---|
| **G-40** | R-1 create-admin 审计直插未过 redactor | `auth/create-admin.ts:95` 直接 INSERT audit_logs（bootstrap CLI，system actor）；安全已接受为低残留 | A3、AT44 | backend-ops、SEC | 后续接入 `redactAuditRecord` 或明确接受 |
| **G-41** | R-5 维护守卫 DB 异常 fail-open | 设计选择（运维可结束维护/不被锁死）；此场景业务本身失败；不视为绕过 | A3 | SEC | 保持文档说明 |
| **G-42** | R-6 internal actorLabel 保留/历史不追溯 | 裁决 A：internal 保留员工邮箱；外部 email 掩码；修复前历史审计不追溯脱敏 | A3 | SEC | 保持语义；后续评估追溯 |
| **G-43** | R-7 TestKit 文案/完整演练 | `install.mjs` 文案“001–014”滞后；完整演练待 QA/Lead（另见 G-04） | A1/P39 | test-kit | 修正文案；QA/Lead 演练；随 G-04 关闭 |
| **G-44** | R-8 preflight clean manifest | 本地脏树无法生成 `dirty=false` manifest；真实 `.env.production`/CI 未跑 | AT45/A5 | LEAD/SEC | clean 提交生成 manifest；真实环境 preflight；随 G-16 关闭 |
| **G-45** | R-10 P11 回滚用例 | 见 G-37（安全台账对应） | AT43/P11 | SEC | 随 G-37 关闭 |
| **G-46** | 旧 deploy examples / 文档引用 | `deploy/*.example` 标 DEPRECATED 未删；`RC_RUNBOOK` 链接 `GO_NO_GO.md` 尚不存在 | A2/A5 | LEAD | 删除或保留弃用说明；补 `GO_NO_GO.md` |
| **G-47** | 测试数据卷/旧失败痕迹 | 隔离栈卷累计合成数据；`test-results/` 保留 06:24 失败记录（非最终结果） | 证据清晰度 | QA | 以最新复跑结果为准并清理/标注旧记录；不删业务卷 |
| **G-48** | 02d118a `/api/admin/analytics/orders` 404（TestKit F9；低） | TestKit 在 02d118a 实测该端点 404（当时 P30 路由未全）；PM 复核 HEAD `2dff901`：`analytics/routes.ts:106` 已有 `/orders`，`app.ts:151` 已挂 `/api/admin/analytics` → 预计已在 `be65b07` 修复；**需下一 SHA 真实调用确认**；P30 UI 仍未挂载（G-03） | P30/AT36 | QA、backend-intel | 待复测（预计已修） | 下一 SHA 真实会话调用 `/api/admin/analytics/orders` 确认 200；随 P30 UI 挂载补 E2E；更新 A1/TestKit 报告 |

---

## 3. Owner / Environment 依赖（不计入代码缺口；详见矩阵 §3）

| Gate | 内容 | 影响 AT/需求 | 状态 | 未满足时处理 |
|---|---|---|---|---|
| O-01 | 企业微信 Webhook 租户/机器人/群/UserID 映射/@ 能力/测试群 | AT39 NOT_RUN、P33、R09-S01 | 未提供 | 生产 disabled/stub；不真实发送 |
| O-02 | 企业微信 WS 租户/SDK/管理员接收；外部云监控/告警接收/宕机演练 | AT40 NOT_RUN、P34 | 未提供 | WS disabled；仅脚本；不伪造告警 |
| O-03 | SMTP/发件人/收件人/邮件模板/语言规则 | AT38 真实邮件、P33、R09-Q13 | 未提供/待确认 | 邮件 stub/禁用；站内正常；不自动套 UI locale |
| O-04 | 真实 PI/CI/PL 模板、公司/银行/受益人/出口/报关资料、单据语言/份数、运输必需单据 | AT29/50、P26 | 未提供 | 合成模板测试；正式模板/版式/签章不验收；AT50 NOT_RUN |
| O-05 | 异地加密备份目标/凭据/密钥托管、WAL/PITR 小时级恢复、恢复责任人、生产等价环境、演练批准 | AT46 本地 PASS（生产/异地 NOT_RUN）、P36 | 未提供 | 本地合成演练（15 迁移，RTO 2.00s/RPO 22s）PASS；真实异地/PITR 不验收 |
| O-06 | 正式域名/DNS/TLS/合规、目标服务器（Ubuntu 24.04/2vCPU/4GB 起）、真实 `.env.production`、初始人员/授权、部署批准 | AT45 NOT_RUN、P37/P40 | 未提供 | 生产 overlay/preflight；不实际部署；AT45 不计 PASS |
| O-07 | 真实设备 Safari/Chrome（桌面+移动）、真实样本/内部验收参与人 | AT49 FAIL、AT50、AT-I18N 真机 | 未提供 | Chromium/模拟为限；不宣称真机 |
| O-08 | 真实价格/底价/等级/促销/库存/人员/目标/真实数据规模、目标机压测 | AT48 FAIL、P38 | 未提供 | 本机只读探针；不宣称目标容量 |
| O-09 | 3C 45+4 原文/修订与 LEGACY 口径（上限 50%、叠加、舍入、18/12 月、手续费等级、运税、跨单、超付前发货、>312h、审计五年、业务时区） | 生产启用前相关规则 | 未提供 | 可配置保守默认；生产启用阻断；记录差异表 |
| O-10 | 业务口径：确认收货账户范围（R06-Q08）、客户可见备注/售后公开、R-2 SoD、邮件/单据语言 | AT30/31/37/38、P27/P28/P29/P31 | 待确认 | 保守实现；内部/客户可见严格分离；记录待确认 |
| O-11 | 法务/隐私删除/审计保留/关键证据范围 | AT47 NOT_RUN、P35 | 未提供 | 保留证据不销毁；365 归档≠删除；隐私删除独立受控 |
| O-12 | 2FA 恢复责任人/受控服务器/身份核实 | R09-Q14、P09 | 未提供 | 本地 TOTP 测试；受控恢复生产挂起 |
| O-13 | 真实银行流水/退款/线下采购/异常处置 UAT、真实费率/凭证 | P18–P23 | 未提供 | 合成凭证测试；真实资金仅生产 UAT 经批准 |
| O-14 | 真实客户试运行、生产部署/维护窗口、合并 main、正式 tag `v1.0.0`/发布批准 | AT50 NOT_RUN、P40 | 未授权 | PR Draft；不合并/不部署/不发版 |
| O-15 | Test Kit v2 完整演练/验收数据范围确认、外部 QA/RC 栈安装许可 | A1/P39/AT50 | 未闭环 | 自有隔离栈继续；015 未复测；未跑项不写 PASS |

---

## 4. PARTIAL / 未闭环原因清单（对应 44 个 PARTIAL 行；P01 已升 COMPLETE；简表）

| 行 | 状态 | 主因 | 解除条件 |
|---|---|---|---|
| P01 | **COMPLETE** | `2dff901` 修复 + QA 实测 desktop 15.2s/mobile 35.4s、scrollY ±1 通过（AT08 PASS）；真机/读屏器 Owner | 已升 COMPLETE；真机在 P39/AT49 另列 |
| P02.2 | PARTIAL | AT-I18N-01/02/03 QA 判 PASS（自动）；新 UI 面板（P30/P31/P32/P35）未挂载其四语言待补；邮件/单据语言 Owner；真机/读屏器 | 新 UI 挂载+四语言 E2E；Owner 语言规则；真机 P39 |
| P03–P07 | PARTIAL | 后端/UI/集成/AT06/07/09/10 通过；包装报关/图片/导入/盘差专项深链浏览器未全跑；真实资料/图片容量 Owner；P07 outbox 未接 | 补专项 E2E；P07 接 outbox；真实资料/UAT |
| P08 | PARTIAL | AT08 判 PASS（QA 已实测）；新分节面板深链未全跑；全量 81 项 E2E 56/25/0 通过 | 补深链 E2E；P08 可评估升 |
| P09 | PARTIAL | AT41/42/AT-AUTH-01 判 PASS；R09-Q14 受控恢复生产流程 Owner；移动端绑定未单列；真机 | Owner 恢复流程/真机；可随最终证据评估升 COMPLETE |
| P10 | PARTIAL | AT03/04/17 判 PASS；员工页边界/旧客户档案页；代操作 UI 已提交 | 补边界/E2E 或接受 |
| P11 | PARTIAL | AT02/AT33 判 PASS + proxy UI 冒烟；完整 step-up 删除/BELOW_FLOOR 浏览器未跑；R-10 回滚用例 | 补 E2E/回滚或 SEC 接受；可升 COMPLETE |
| P12/P14 | PARTIAL | AT11/12/14 判 PASS（自动）；BELOW_FLOOR 浏览器审批未跑；3C LEGACY；促销范围/历史 diff；**改底价 admin 必达通知事件名错配（G-24）** | 修 G-24 + 复验通知；补 E2E + Owner 3C；长尾按需 |
| P13 | PARTIAL | AT34 判 PASS（自动，`p13TierLifecycle` 3/3）；最终全量复跑；客户等级进度浏览器未跑；LEGACY | 全量绿 + E2E + Owner 口径 |
| P15 | PARTIAL | AT12/13/14 判 PASS（自动）；BELOW_FLOOR 浏览器审批 NOT_RUN；R-11；LEGACY | BELOW_FLOOR 浏览器 E2E；Owner 3C；最终全量 |
| P16 | PARTIAL | AT38 判 PASS（自动站内）；AT39/40 NOT_RUN（真实渠道）；**改底价必达通知事件名错配（G-24）**；客户安全文案并入词典 | 修 G-24 + 复验；Owner 渠道；真实通道验收；文案并入 |
| P17 | PARTIAL | 专项测试多数随各 AT 通过；无专门 P17 矩阵；最终全量 23 文件一次绿待复跑 | 最终全量复跑 + 专项证据；可评估 COMPLETE |
| P18–P22 | PARTIAL | AT18–25 判 PASS（自动：`finance` 13/13 等）；财务深链（核销/退款 step-up/冲销）浏览器未全跑；真实银行 UAT；跨模块联验；LEGACY 超付/>312h | 补深链 E2E/真实 UAT；Owner 口径；可不阻断行级证据评估 |
| P23 | PARTIAL | 导出修复 QA 复测通过（QA 已实测）；财务页/权限/导出 E2E PASS；核销/退款 step-up 深链未跑；客户付款记录/真实银行 | 深链/客户记录 E2E；真实银行 UAT；AT36 随 P30/P31 UI 恢复 |
| P24–P29 | PARTIAL | AT24–32 判 PASS（自动，PG owner）；页面/权限/入口/导出/基础登记 E2E PASS；**真实 runtime 路径受 G-07 阻断，AT26/28/29/30/31 已由 QA 下调 FAIL**（出库/装箱重存/单据规则/文档生成/物流/签收/异常损失/更正/幂等收尾 409/500）；完整出库/PDF/物流/签收/售后/更正 step-up 深链未跑；跨模块/真实 UAT；Owner 口径 | **修 G-07 + runtime 重验**；补深链/跨模块 E2E + 真实 UAT + Owner 口径 |
| P30/P31 | PARTIAL | AT36 FAIL（部分）/AT37 部分；后端 API/测试通过；**前端 UI 未挂载（NOT_IMPLEMENTED）**；指标口径/LEGACY；真实数据规模 | 前端提交/挂载+E2E；Owner 口径；AT36 恢复 |
| P32 | PARTIAL | 后端 quick-order 已提交/API 通过；**前端 UI 未挂载**；AT37 FAIL | 前端提交/挂载+E2E；AT37 恢复 |
| P33/P34 | PARTIAL | 配置/安全默认/适配器/告警生产者已提交；真实外发/WS 未实现；AT39/40 NOT_RUN；Owner 凭据 | Owner 租户/凭据 + 真实通道验收 |
| P35 | PARTIAL | 后端审计导出/维护模式/安全汇总通过 QA 实测；**AuditOps/维护 UI 未挂载**；AT47 NOT_RUN；归档/隐私未实测；LEGACY | UI 挂载 + 归档/隐私演练 + Owner/法务 |
| P36 | PARTIAL | AT46 PASS（本地合成 15 迁移，RTO 2.00s）；异地/PITR/小时级/恢复审批未实现（NOT_RUN）；Owner 目标/密钥 | Owner 环境 + 实现/异地/PITR 演练 |
| P37 | PARTIAL | AT45 NOT_RUN（本机门禁 PASS）；真实 CI/部署/HTTPS/生产 preflight 未做；`2dff901` CI 重跑 | 最终 CI + Owner 环境/部署批准 |
| P38 | PARTIAL | AT48 FAIL；本机只读探针/5 场景；目标 2vCPU/4GB/真实规模未测 | Owner 环境 + 完整压测 |
| P39 | PARTIAL | QA RC 报告落盘（已回填无占位）；AT FAIL 9/NOT_RUN 4；AT49 FAIL；P30/P31/P32/P35 UI 未挂载；TestKit 015；真机/内部验收 | 回填 + 最终全绿 + 真机 + Owner 内部验收 |
| P40 | BLOCKED_OWNER | 材料/门禁；真实配置核验/试运行/部署/合并/发布仅 Owner；`GO_NO_GO` 待补 | Owner 批准与真实环境；材料收口 |
| A1 | PARTIAL | **02d118a 实测闭环**（§3/§4 已回填、verify 48/48、证据 17 文件）；015 未复测；未提交；QA/RC 栈未安装；QA 未验收；F2–F5/F5b→G-07；F8→G-24 | 015 复跑 + QA/Lead 复核 + 提交；修 G-07/G-24 后复测 |
| A2 | PARTIAL | RC 栈 `2dff901`（8090/55492，15 迁移）healthy；RC 栈定向 E2E（21/0/0）已通过；新 UAT `--docker` 未跑；15 迁移 restore-drill PASS（RTO 2.00s）；`rc-*` WIP；全量 81 项 E2E 已通过 | 回填 + 新 UAT 验证 + 脚本提交 |
| A3 | PARTIAL | 安全复核 Conditional Go；全量最终复跑/QA 占位/TestKit 015/真实环境未收口；R-2 待 Owner | 最终复跑 + 条件关闭 |
| A4 | PARTIAL | 本机负载/探活/告警生产者；目标机/外部监控未接；AT40/48 | Owner 环境/监控 + 压测 |
| A5 | PARTIAL | CI `0fc04f4` 8/8；`be65b07` flake 已修 `2dff901`；`2dff901` CI 重跑；PR 文档落后；`GO_NO_GO` 缺；报告未提交 | CI 同步 + 文档更新 + GO_NO_GO + 报告提交 |
| A6 | PARTIAL | 迁移/旧回归通过；clean `2dff901` 前端 877/API 432/PG 226 已通过；15 迁移 restore-drill PASS（RTO 2.00s）；全量 81 项 E2E 已通过；最终全量一次绿 | 最终全量复跑 + 回填 |

---

## 5. 闭环顺序与下一步（责任/触发）

0. **Lead/backend/SEC（最高优先）**：修复 **G-07**（5 项 runtime 必要授权或改 upsert/锁方式）+ **runtime 角色集成测试**；同修 **G-24**（发 `PRICE_FLOOR_CHANGED` 或兼容映射 + 更新 `pricingV1` 断言）；QA 用真实 runtime 会话重验 dispatch/装箱重存/单据规则/文档生成/物流/签收/更正/幂等收尾，并用真实改底价验证 outbox delivered/无死信；更新 `SECURITY_REVIEW`/TestKit 报告/矩阵 AT24–31、AT12、AT38。
1. **QA**：`RC_TEST_REPORT.md` 已 07:23 定稿（无占位）；下一 SHA 重建后**用真实 runtime 会话重验 AT26/28/29/30/31**（G-07 修复后恢复结论）、用真实改底价验证 G-24、补 `real-v1-analytics-ops-ui.spec.ts`、确认 AT36/37/48/49；新 UAT 独立栈验证。
2. **Lead**：提交剩余 WIP（P30/P31/P35 UI、P32 前端、TestKit、新 E2E、RC 脚本、QA/TestKit 报告、文档）；同步 `2dff901`/最终提交 CI；更新 `PR_BODY`/`PR_READINESS`/`IMPLEMENTATION_STATUS`/`DEVELOPMENT_STATUS`/`README`；补 `GO_NO_GO.md`；与 Owner 对齐门禁。
3. **frontend-ops/admin**：提交/挂载 P30 Dashboard、P31 目标/排名/跟进、P32 快速订货、P35 AuditOps/维护 UI；补四语言；QA 补浏览器用例恢复 AT36/37/47。
4. **TestKit**：02d118a 已定稿闭环；在 clean 最新 HEAD（015）重建 `akdv1-testkit-v2` 复跑 install/verify/uninstall/retire（含 G-07/G-24 修复后）；QA/Lead 复核并提交；更新 A1/AT50。
5. **SEC**：最终提交后复跑安全独立套件 + 全量 23 文件；确认 R-3/R-4 接受、R-2 交 Owner；更新 `SECURITY_REVIEW` 最终版；A3/G-06 收口。
6. **backend/frontend + QA**：补 P11/P15 BELOW_FLOOR/step-up、P13 等级进度、P24–P29 深链/跨模块 E2E 与真实 UAT；全量 81 项 E2E 已通过（56/25/0）；最终 SHA 复跑全绿。
7. **PM（我）**：QA/TestKit/Security/Lead 证据落盘后更新 `ACCEPTANCE_MATRIX.md`/`ACCEPTANCE_RC_SUMMARY.md`/本缺口册；核对数字一致性；协助 Lead 复核 README/PR 数字；不直接改 PR/GO_NO_GO。
8. **Owner**：O-01–O-15 逐项提供/批准（先 3C/业务口径/真实模板/租户/SMTP/备份/设备/服务器/试运行）。

**RC1 COMPLETE 判定建议（全部满足才可）**：
- **G-07 必须关闭**（真实 runtime 角色路径修复 + 重验）；**G-24 关闭**（改底价必达通知投递 + 无死信）；
- G-01～G-07 全部关闭；最终提交一次全绿（全量 Real E2E + 23 文件 PG + 安全套件 + 前后端单测 + CI 8/8）；QA 占位全部回填、报告提交；
- AT FAIL=0（AT26/28/29/30/31 随 G-07 修复+真实 runtime 重验；AT36/37 随 UI 挂载；AT48 目标环境实测或 Owner 明确接受；AT49 真机/最终 CI）；AT NOT_RUN 仅剩明确 Owner 门禁且 Owner 接受；
- 无行级 NOT_STARTED/FAILED；P40 可保持 BLOCKED_OWNER（真实试运行/发布）；
- TestKit 015 复测/报告回填/提交；`GO_NO_GO.md`、PR 文档与最终提交一致；安全 Conditional 条件满足或 Owner 明确接受残留；
- **合并 main / 生产部署 / 正式 tag 仍需 Owner 另行明确批准**（不在 RC1 COMPLETE 自动包含）。

---

## 6. 更新记录

- 2026-12-16 06:45 PT 初版；07:00 PT 对齐 QA `RC_TEST_REPORT.md`（06:48）、`TEST_KIT_V2_TEST_REPORT.md`（06:47）、`SECURITY_REVIEW.md`；**07:05 PT 对齐 QA `RC_TEST_REPORT.md` 06:59 更新**（`2dff901` 定向 20 pass/8 skip/0 fail；AT08 实测 PASS→P01 升 COMPLETE；P23 导出/滚动/ops-finance/p13 关闭；clean 前端 877/API 432/PG 24 文件 226 全过；仅剩 全量 81 项 E2E 已回填）；待回填、TestKit §3/§4+015、Lead 最终提交、Security 最终复核更新。
- **07:25 PT 新增阻断级 G-07**：TestKit 07:12 报告 §6.0 的 F2–F5 + `inventory_correction_requests` INSERT `status`；HEAD `2dff901` 复核未修；已上报 Lead/QA；F1/F6 已在 `be65b07` 修复。
- **07:50 PT 对齐 TestKit 07:33 定稿**：TestKit 02d118a 实测闭环（§3/§4 回填、verify 48/48、证据 17 文件、batch/TK2、manifest SHA）；新增 **G-24**（`PRICING_FLOOR_CHANGED` 事件名错配 → F8 4 死信；`pricing/service.ts:604` vs `outbox.ts:208`/`messages.ts:1275`；`pricingV1.test.ts:313-316` 断言错误名；建议随 G-07 同修）；新增 **G-48**（F9 02d118a analytics/orders 404；HEAD 已有路由待复测）；A1 仍 PARTIAL（015 未复测/未提交/QA-RC 栈未安装/QA 未验收）；G-04 更新为“02d118a 闭环，整体仍阻断”。
- **07:40 PT 对齐 QA `RC_TEST_REPORT.md` 07:20 版**：QA 独立复核 G-07（§5.5，查 `information_schema.column_privileges` 确认 `2dff901` 仍缺）→ AT26/28/29/30/31 由 PASS 下调 FAIL；AT 汇总变 **PASS 42/FAIL 9/NOT_RUN 4/SKIP 0**；AT46 15 迁移 `restore-drill` PASS（RTO 2.00s/RPO 22s）；AT45/AT46 计 PASS（本地层，生产/异地 NOT_RUN）；AT49 记 `2dff901` CI 重试因 Docker 地址池耗尽失败；QA 结论“阻断 RC 放行”。
- 说明：缺口与状态随证据更新；本文件不修改源码/迁移/PR/GO_NO_GO；未执行真实外发/部署/发布。
