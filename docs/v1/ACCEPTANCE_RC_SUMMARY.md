# AOKING Direct V1.0 — RC1 验收汇总（供 Lead 写入 README / PR_BODY / GO_NO_GO / 汇报）

更新：2026-12-16 07:55 PT · 维护：PM（`pm-product`，task-33）· **已对齐 QA `RC_TEST_REPORT.md`（07:23 定稿、无占位：全量 81 项 E2E 56/25/0、RC 21/0/0、15 迁移 restore-drill RTO 2.00s；QA 独立复核 G-07 并将 AT26/28/29/30/31 下调 FAIL）与 `TEST_KIT_V2_TEST_REPORT.md`（07:33 定稿：02d118a 实测闭环、verify 48/48；F2–F5+F5b → G-07；F8 死信 → G-24；015 未复测/未提交）；Lead 最终提交后更新最终版**

- **验收基线**：已提交 HEAD `2dff901`（06:43 PT；在 `be65b07` 06:34 PT 之上修复客户目录返回滚动与 E2E 密码策略；`be65b07` 提交 P11 代操作、P13 生命周期、P24–P35 后端、P15/P11 UI、P23 导出修复与安全测试）+ 未提交 RC WIP（P30/P31 经营 UI、P35 AuditOps/SecurityCenter UI、P32 前端、TestKit v2、新页面 E2E specs、RC 脚本、QA/TestKit 报告与部分文档）。
- **完整证据表**：[ACCEPTANCE_MATRIX.md](ACCEPTANCE_MATRIX.md)（RC 总矩阵 49 行 + AT 55 行 + Owner 门禁 + 已知失败；附录 A 为基线规则追溯）。**缺口与责任**：[PRODUCT_GAP_REGISTER.md](PRODUCT_GAP_REGISTER.md)。**QA 原始报告**：[RC_TEST_REPORT.md](RC_TEST_REPORT.md)（全量 81 项 E2E 已回填 待回填）。**TestKit 报告**：[TEST_KIT_V2_TEST_REPORT.md](TEST_KIT_V2_TEST_REPORT.md)（§3/§4 待回填）。**安全**：[SECURITY_REVIEW.md](SECURITY_REVIEW.md)。
- **证据边界**：只汇总**实际执行过/已提交**的证据。全量 81 项 E2E（56 pass/25 skip/0 fail）（67 项；RC 栈定向 21/0/0 已通过） 为 QA 报告剩余占位（其余已回填），回填前以 QA 报告最终版为准；未运行/skip/Mock/WIP 未提交不计通过。

---

## 1. RC1 结论（建议对外口径）

**V1.0-RC1 尚未达到 COMPLETE；当前不可合并 main、不可生产部署、不可正式发布；唯一 Draft PR #22 保持 Draft。**

- 已确认（QA `RC_TEST_REPORT.md` + 安全复核 + TestKit 报告）：
  - `2dff901` 隔离 QA/RC 栈在 15 迁移下健康；真实 TOTP/2FA、P11 代操作 UI 冒烟、P15/P13 定价链、P23 导出（CSV/XLSX，`be65b07` 修复后 QA 复测）、维护模式 503/豁免/恢复、审计导出、P32 quick-order API、既有 P02.2/P08/P09/P03–P08 回归取得真实执行证据；`real-catalog` 移动滚动回归 `2dff901` 已修、QA AT08 判 PASS。
  - 独立安全复核（`be65b07` 提交版）：**Conditional Go；阻断 0、开放高危 0**；已修/闭环 6；中残留 2（R-3/R-4 已接受）；低残留 7；未验证/Owner 门禁 5 组。
  - Test Kit v2 报告（07:33 定稿）：**02d118a 实测闭环**（§3/§4 已回填、`--verify` **48/48 PASS**、完整安装/幂等/无交易卸载/有交易拒绝/retire/守卫/0600 凭据 PASS、证据 17 文件）；**§6.0：F1/F6 已修 `be65b07`；F2–F5+F5b 未修 → 阻断级 G-07；F8 死信 → 高危 G-24；F9 02d118a analytics/orders 404（HEAD 已有路由待复测）**；015 栈未复测、未提交、QA/RC 栈未安装、QA 未验收；TestKit 在自有栈手动 GRANT 绕过。
  - **新增高危 G-24（07:50，TestKit F8）**：`pricing/service.ts:604` 发 `PRICING_FLOOR_CHANGED`，通知目录/模板仅 `PRICE_FLOOR_CHANGED` → worker 判未知事件 **dead_letter**；TestKit 实测 4 死信；`pricingV1.test.ts:313-316` 断言了错误事件名 → 改底价“admin 必达通知”真实未投递（P12/P16、AT12/AT38）；建议随 G-07 同修（1 行）。
  - **QA 07:20 独立复核 G-07**：在 QA 栈 DB 查 `information_schema.column_privileges` 逐项确认 `2dff901` 仍缺；**AT26/AT28/AT29/AT30/AT31 由 PASS 下调为 FAIL**（G-07 runtime；PG owner/组件层 PASS 保留）；QA 结论“阻断 RC 放行”。
- 未关闭（不可宣称 COMPLETE）：
  1. **最终提交 CI 与下一 SHA 未收口**：全量 81 项 E2E **56 pass/25 skip/0 fail（23.3m）**、RC 栈定向 **21/0/0（8.1m）** 已通过；（`real-p09-mfa`/`real-catalog`/`real-p022-gaps`/`real-v1-catalog-ops`/`real-v1-pricing`/`real-v1-ops-finance`）；`2dff901` 定向 E2E 有效 **20 pass/8 skip/0 fail**；clean `2dff901`：lint 通过、前端 **66 pass/5 skip（71 文件）/877 pass+27 skip（904 tests）**、API 单测 **19 文件/432**、PG 集成 **24 文件/226 tests 全通过**（首轮 1 例夹具 flake，单独 4/4，重跑全绿）；`2dff901` CI 重试因本机 Docker 地址池耗尽失败（环境资源；最终 CI 待确认）（`be65b07` real-e2e 密码 flake 已修）；安全侧全量 23 文件为旧快照 218/220（p13 瞬时、单跑 3/3；最终 SHA 需复跑）。
已关闭：AT08 移动滚动（`2dff901`+QA 实测 15.2s/35.4s、scrollY ±1）、P23 导出（`be65b07`+QA 复测 CSV/XLSX/404）、ops-finance 超时（6/6）、p13 瞬时（PG 24/226 全过）、15 迁移 `restore-drill`（RTO 2.00s）。
  3. **QA 判 FAIL 共 9 项**：AT26/28/29/30/31（G-07 runtime，见上）、AT36/AT37（前端未挂载）、AT48（目标容量）、AT49（真机/最终 CI；`2dff901` CI 重试因本机 Docker 地址池耗尽失败）。AT45/AT46 计 PASS（本机门禁 / 15 迁移 `restore-drill` PASS：RTO 2.00s、RPO 22s；生产/异地 NOT_RUN）；AT39/AT40/AT47/AT50 为 NOT_RUN。
  4. **Owner/Env 门禁未执行**：AT39（真实企业微信 Webhook）、AT40（WS/外部探活）、AT45（生产部署/HTTPS）、AT46（异地/PITR；本地合成通过）、AT47（365 天归档/隐私删除）、AT50（Owner 样验收/试运行/发布）均为 `NOT_RUN`；此外真实模板/出口资料、异地备份目标/密钥、目标服务器/域名/初始人员、真实设备、真实客户试运行、合并/正式 tag、3C/法务/业务口径（超付前发货、手续费等级、无采购降级、确认收货账户、审计五年、业务时区）未提供/未确认。
  5. **文档/CI/提交未收口**：QA 报告已定稿（无占位）、`TEST_KIT_V2_TEST_REPORT.md`（§3/§4 待回填）已落盘但均未提交；`PR_BODY`/`PR_READINESS`/`IMPLEMENTATION_STATUS` 仍 05:16 版本；`GO_NO_GO.md` 缺；`TEST_REPORT` 已追加 RC 章节（07:23，未提交）；新 UAT `test_uat.py --docker` 未运行；15 迁移 restore-drill PASS（RTO 2.00s/RPO 22s）；`rc-*`/`testkit-*` 未提交。
- **⚠️ 新增阻断级 G-07（07:25，TestKit §6.0 F2–F5 + `inventory_correction_requests` INSERT `status`）**：TestKit 07:12 报告实测发现 5 项 runtime 角色必要授权缺失；PM 在 HEAD `2dff901` 复核**仍未修复**（`provision-runtime-role.ts` 未改；`fulfillment/shared.ts:174`、`service.ts:699/1015/1567/4004-4008` 仍触发），且 QA 的 PG 用 owner 连接、E2E 只走页面/入口，故 AT24–AT31 的 PASS 未覆盖。真实 runtime 部署下 P24–P29 出库/装箱重存/单据规则/文档生成/物流/签收/异常损失/更正/幂等收尾将 **409/500**；必须补 5 项最小授权（或改 upsert/锁方式）+ **runtime 角色集成测试** + QA 重验，否则不得宣称 RC 可上线。F1（followup 路由顺序）与 F6（跨仓 `all_done` 缺 COALESCE）已在 `be65b07` 修复；TestKit 在自有栈手动 GRANT 绕过，其场景通过不代表产品 runtime 通过。
- **建议结论**：*RC1 代码/自动测试主体完成，安全 Conditional Go（范围待 G-07 重评）；QA 自动化验收（07:20 版）AT PASS 42 / FAIL 9 / NOT_RUN 4；**存在阻断级 G-07 运行时授权缺口（AT26/28/29/30/31 FAIL）**；RC1 验收 **CONDITIONAL / NOT YET COMPLETE**；生产 Go = NO；合并/发布仅 Owner 批准后另行决定。*

---

## 2. 验收数字（2026-12-16 07:00 PT 快照；QA 占位回填/最终提交后更新）

### 2.1 需求行（49 行 = P01–P40 + 子项 43 + 追加 A1–A6 6）

| 状态 | 数量 | 明细 |
|---|---|---|
| **COMPLETE** | **4** | P01（`2dff901` 修复 + QA 实测 desktop 15.2s/mobile 35.4s、scrollY ±1，AT08 PASS）、P01.1、P02、P02.1（历史 + `39d6785`/`02d118a` Real 回归；真实设备/读屏器仍 Owner 依赖） |
| **PARTIAL** | **44** | P02.2、P03–P39（除 P40）、A1–A6；原因见 §4 与缺口册 |
| **NOT_STARTED** | **0** | P32 后端已随 `be65b07` 提交；前端 WIP 未挂载 → PARTIAL |
| **BLOCKED_OWNER** | **1** | P40（真实试运行/生产配置核验/发布/合并/正式 tag 仅 Owner 批准；`GO_NO_GO.md` 待补） |
| **FAILED（行级）** | **0** | 检查级失败见 §2.2：AT26/28/29/30/31（G-07 runtime）、AT36/AT37、AT48、AT49；已关闭：AT08、P23 导出、ops-finance 超时、p13 瞬时、15 迁移 restore-drill |

> P01 已因 QA 实测通过升 COMPLETE（4/44/0/1/0）；全量 81 项 E2E（56 pass/25 skip/0 fail）（67 项；RC 栈定向 21/0/0 已通过） 回填与最终提交后以最终版为准。

### 2.2 AT01–AT50 + 5 专项（55 项；对齐 QA `RC_TEST_REPORT.md` §4，2026-12-16 07:20；QA 50 项汇总 PASS 37/FAIL 9/NOT_RUN 4 + 专项 5 PASS）

| 结果 | 数量 | 明细 |
|---|---|---|
| **PASS** | **42** | AT01–AT25（25）+ AT27 + AT32–AT35（4）+ AT38 + AT41–AT46（6）+ 5 专项（AT-UX-01、AT-AUTH-01、AT-I18N-01/02/03）。其中 AT45=本机门禁 PASS（生产部署 NOT_RUN）；AT46=15 迁移本地 `restore-drill` PASS（RTO 2.00s/RPO 22s；异地/小时级 NOT_RUN） |
| **FAIL** | **9** | **AT26、AT28、AT29、AT30、AT31**（**G-07 runtime 权限缺口**；PG owner/组件层 PASS，真实 runtime 角色 FAIL）、**AT36**（P30/P31 前端未挂载）、**AT37**（P32 前端未挂载）、**AT48**（目标容量/真实规模未压测）、**AT49**（真实设备未跑 + `2dff901` CI 重试因 Docker 地址池耗尽失败 + 全量 81 项 E2E 已通过） |
| **NOT_RUN** | **4** | **AT39**（真实企微 Webhook）、**AT40**（WS/外部探活）、**AT47**（365 天归档/隐私删除；维护/审计导出 API 通过但 UI 未挂载）、**AT50**（Owner 样验收/试运行/发布） |
| **SKIP** | **0** | 本轮无；Owner/Env 门禁统一记 NOT_RUN（不计 PASS） |

> **PASS 为自动化/本机证据，不等于 Owner UAT/生产就绪**；AT45/AT46 仅本机门禁/本地 15 迁移合成通过，生产部署/异地+PITR 仍 NOT_RUN。全量 81 项 E2E（56 pass/25 skip/0 fail） 回填后以 QA 报告为准。**AT26/28/29/30/31 已因 G-07 判 FAIL（真实 runtime 角色路径），PG owner/组件层 PASS 保留；修复+真实 runtime 重验前不得视为产品路径通过。**

### 2.3 测试证据（QA `RC_TEST_REPORT.md` 实际记录；非本次复测）

| 类别 | 实际结果 | 基线/说明 |
|---|---|---|
| 真实浏览器（历史全量） | `02d118a` 全量 53 项：**41 passed / 12 skipped / 0 failed**（14.2m）；`2dff901` 全量 81 项 全量 81 项 E2E 已通过 | QA 栈 18090/55490，14→15 迁移；含 P02.2/P08/P09/P03–P08 回归 |
| 真实浏览器（`3ec8c35` 定向） | 38 项：22 passed / 13 skipped / 3 failed（2 项 QA spec 选择器已修；1 项滚动回归 `2dff901` 修复，QA AT08 判 PASS）；`real-v1-catalog-ops` **4/4**、`real-v1-pricing` **3/3** | 新页面首批证据 |
| 真实浏览器（`2dff901`，QA 新报告） | QA 栈定向有效 **20 pass/8 skip/0 fail**：`real-catalog` desktop 15.2s + mobile 35.4s 通过（滚动回归关闭）、`real-p022-gaps` 桌面 6/6、`real-v1-ops-finance` **6/6**、`real-v1-proxy-approvals` 通过；**RC 栈定向 21 pass/0 fail/0 skip（8.1m）**；全量 81 项 E2E 已通过（56 pass/25 skip/0 fail） | QA 栈 18090/55490 + RC 栈 8090/55492 @ `2dff901`，15 迁移 |
| P23 导出（QA 复测） | `be65b07` 修复后：CSV（UI 创建+下载 `.csv`）、XLSX（API 创建→`completed`→真实 `PK` 字节下载）、其他内部用户 404；缺陷已关闭 | 原 `3ec8c35` 500 `export_generation_failed` 已修 |
| 维护模式/审计导出/quick-order API | `be65b07`：维护窗口 create→approve→start→业务写 **503 maintenance_mode**→health/ops/read 200→end→写恢复 201；audit export 201/下载 200；`/api/sales/quick-order/reorder` 缺 `companyId` 400/有参 200；`analytics/overview`、`sales-targets` 200 | 后端通过；**前端 UI 未挂载（NOT_IMPLEMENTED）** |
| RC 栈 | `akdv1-v1-rc`（**8090**/55492；8089 被 `akd-integrated-a-uat-web-1` 占用；clean `2dff901`，15 迁移）healthy；**RC 定向 E2E 21 pass/0 fail/0 skip（8.1m）**（P09 MFA/真实 TOTP、catalog、gaps、catalog-ops、pricing、ops-finance）；负载探针目录 8c×20s：**9,485 请求/0 错误**，p50 4.62ms、p95 77.5ms、p99 82.89ms（`0fc04f4` 对照 10,450/0/p95 78.84；本机 loopback，非目标服务器） | 独立卷/env 0600 |
| 安全独立套件 | 12 文件 **65/65**（`auditRedaction` 7、`httpHardening` 7、`runtimeGuard` 3、`runtimeLeastPrivilege` 6、`stepUpBinding` 6、`maintenanceGuard` 4、`prodPreflight` 9、`templateRendering` 5、`exportSecurity` 4、`webhookSecurity` 4、`testkitGuards` 6、`p11ProxySecurity` 4） | 隔离 PG 55433；`testkitGuards` 测试未提交 |
| 受影响共享集成 | 15 文件 **119/119**；`orderConfirmation` 32/32、`finance` 13/13、`catalogV1` 5/5、`pricingV1` 3/3、`p09Security` 11/11、`p10Rbac` 3/3、`p11Orders` 2/2、`p24P29Fulfillment` 2/2、`p24P26DocumentsPdf` 2/2、`p15PricingChain` 6/6 等 | `be65b07` 前记录 |
| 全量集成（23 文件） | **22/23 文件、218/220**（唯一失败 `p13TierLifecycle` 2 例瞬时；单独 3/3）；`p11AdminProxy` 3/3、`p29AnomaliesConcurrency` 2/2、`p30P35` 8/8、`p28AfterSalesNotify` 2/2 单独通过 | `be65b07` 已提交 p13/proxy/P24–P35；最终一次全绿待复跑 |
| clean `2dff901` 单测/PG | lint 通过；前端 **66 passed/5 skipped（71 文件）、877 passed/27 skipped（904 tests）**；API 单测 **19 文件/432**；PG 集成 **24 文件/226 tests 全通过**（首轮 1 例 `p23RuntimeExport` 夹具 flake，单独 4/4，全量重跑全绿） | QA clean worktree `.qa-32bea53-run` @ `2dff901` |
| CI（远端） | `0fc04f4` 4/4 job → PR checks **8/8**；`06f4ffd` 3/4（1 项断言 10 vs 12 PCS 已修）；`be65b07` 4/4 中 real-e2e 因随机密码 flake（`2dff901` 加固）；**`2dff901` CI 重试因本机 Docker 地址池耗尽失败（多栈并行 32 网络；环境资源问题）**；最终 CI 待确认 | 本地 `test-smoke-isolation.sh` PASS（`02d118a`） |
| 备份/恢复 | `backup-encrypted --verify` 通过；**QA 在 `2dff901` 15 迁移重跑 `restore-drill` PASS**：15 迁移/146 表/45 订单/5096 审计/127 媒体 sha256/`RTO 2.00s`/best-effort RPO 22s（合成/一次性容器） | 异地/PITR/小时级仍 Owner；AT46 仅本地合成 PASS |
| Test Kit v2 | `TEST_KIT_V2_TEST_REPORT.md`（07:33 定稿）：**02d118a 实测闭环**——§1 1–14 PASS、§3/§4 回填、**`--verify` 48/48 PASS**、完整安装/幂等/无交易卸载/有交易拒绝 exit 4/retire/守卫 5 类 exit 3/生产禁用/0600 凭据 PASS、证据 17 文件（batch `TK2-20261216-269EAF`、manifest SHA `03de3dea…`）；**§6.0：F1/F6 已修 `be65b07`；F2–F5+F5b → G-07（阻断）；F8 → G-24（高）；F9 02d118a analytics/orders 404（HEAD 已有路由待复测）**；015 未复测；未提交；QA/RC 栈未安装；QA 未验收 | `akdv1-testkit-v2`（18092/55493，clean `02d118a`，14 迁移）；TestKit 在自有栈手动 GRANT 绕过 runtime 缺口；QA 已独立复核 G-07 |

---

## 3. 已知失败/已关闭项（简版；完整见 [PRODUCT_GAP_REGISTER.md](PRODUCT_GAP_REGISTER.md)）

| 项 | 现状 | 影响 | 下一步 |
|---|---|---|---|
| P23 导出运行期权限 | **已修复（`be65b07`）并 QA 复测通过**（CSV/XLSX/权限/404） | 原 AT36/P23 导出检查；已关闭 | P23 仍 PARTIAL（深链/银行/UAT） |
| `real-catalog` 移动滚动回归 | **已修复（`2dff901`）+ QA 实测通过（desktop 15.2s/mobile 35.4s，scrollY ±1），AT08 PASS** | AT08；P01/P08/P02.2 | P01 已升 COMPLETE；F-03 关闭 |
| `real-v1-ops-finance` 2 项超时 | **已修复/QA `2dff901` 6/6 通过** | AT03/31/33/38 浏览器证据 | 已关闭 |
| P30/P31/P32/P35 前端 UI 未挂载 | QA 确认 **NOT_IMPLEMENTED**；后端 API/测试通过 | **AT36/AT37 FAIL、AT47 NOT_RUN**；P30/P31/P32/P35 | 前端提交/挂载 + 新 E2E；QA 复验 |
| `p13TierLifecycle` 全量瞬时 2 例 | 已随 `be65b07` 提交；单独 3/3；最终全量一次绿待复跑 | 全量/P13/A6 | 最终提交全量 23 文件复跑 |
| **G-24 改底价必达通知事件名错配（高）** | **未修**：`pricing/service.ts:604` 发 `PRICING_FLOOR_CHANGED`，模板/outbox 仅 `PRICE_FLOOR_CHANGED`（`outbox.ts:208`/`messages.ts:1275`）→ F8 4 死信；`pricingV1.test.ts:313-316` 断言错误名 | P12/P16、AT12/AT38；改底价必达通知 | 改发 `PRICE_FLOOR_CHANGED`（或映射）+ 更新断言；QA 真实改底价复验 outbox delivered/无死信 |
| **G-07 运行时角色授权（阻断）** | **未修**：TestKit F2–F5+status（`v1_action_idempotency` UPDATE、`document_required_rules` DELETE、`packing_cartons` DELETE、`order_reservation_lines` UPDATE、`inventory_correction_requests` INSERT `status`）；HEAD `2dff901` 复核未修 → 真实 runtime P24–P29 写路径 409/500；**QA 07:20 独立复核（查 `information_schema.column_privileges`）并在 QA 栈确认仍缺；AT26/28/29/30/31 已由 PASS 下调 FAIL；阻断 RC 放行** | P24/P25/P26/P29、AT26/28/29/30/31、A3/A6；真实仓库/上线 | **Lead/backend/SEC 修复 + runtime 角色集成测试**；QA 下一 SHA 用真实 runtime API 重验并回填 AT26/28/29/30/31；更新安全复核/TestKit/矩阵 |
| Test Kit v2 | 报告 07:33 定稿：02d118a 闭环（§1 14 项、§3/§4 回填、verify 48/48、证据 17 文件）；§6.0 F2–F5+F5b→G-07、F8→G-24；015 未复测；未提交；QA 未验收 | A1/AT50/O-15 | 015 栈复跑；修 G-07/G-24 后复测；QA/Lead 复核提交 |
| 文档/CI/占位 | QA 报告已回填无占位；TestKit 07:33 定稿；QA/TestKit 报告未提交；PR 文档为 05:16 版本；`GO_NO_GO.md` 缺；**`2dff901` CI 重试因 Docker 地址池耗尽失败（环境资源）**；新 UAT `--docker` 未跑；15 迁移 restore-drill 已 PASS | A2/A5/A6/P40/汇报 | Lead/QA/PM 收口 |
| 安全残留 | R-1/R-2/R-3/R-4/R-5/R-6/R-7/R-8/R-10（Conditional Go；阻断 0/开放高危 0；2 中残留已接受、7 低） | A3/AT43/44；R-2 待 Owner | 最终提交复跑；R-2 交 Owner；R-1/R-3/R-4 后续跟进 |

---

## 4. Owner / Environment 依赖（15 组，完整见矩阵 §3 / 缺口册 §3）

1. **O-01/02/03** 企业微信 Webhook 租户/群/UserID 映射/@ 能力；WebSocket 租户/SDK；SMTP/邮件模板/收件人/语言规则 → **AT39/AT40 NOT_RUN**、AT38 真实邮件、P33/P34。
2. **O-04** 真实 PI/CI/PL 模板、公司/银行/受益人/出口/报关资料、单据语言/份数、运输必需单据 → AT29/AT50、P26。
3. **O-05** 异地加密备份目标/密钥托管、WAL/PITR 小时级恢复、恢复责任人、生产等价环境、演练批准 → **AT46 NOT_RUN**（本地合成 PASS）、P36。
4. **O-06** 正式域名/DNS/TLS/合规、目标服务器（Ubuntu 24.04/2vCPU/4GB 起）、真实 `.env.production`、初始人员/授权、部署批准 → **AT45 NOT_RUN**、P37/P40。
5. **O-07** 真实设备 Safari/Chrome、真实样本/内部验收参与人 → **AT49 FAIL**、AT50、AT-I18N 真机。
6. **O-08** 真实价格/底价/等级/促销/库存/人员/目标/真实数据规模、目标机压测 → **AT48 FAIL**、P38。
7. **O-09** 3C `AKD-BD-3C-001` 45+4 原文/修订与 LEGACY 口径（上限 50%、叠加、舍入、18/12 月无采购、手续费等级、运税/报价、跨单、超付前发货、>312h 恢复、审计五年、业务时区）→ 相关 AT 自动化 PASS 但生产启用前需 Owner 确认。
8. **O-10** 业务口径：确认收货账户范围（R06-Q08）、客户可见备注/售后公开、R-2 库存更正 SoD、邮件/单据语言 → AT30/31/37/38。
9. **O-11** 法务/隐私删除/审计保留/关键证据范围 → **AT47 NOT_RUN**、P35。
10. **O-12** 2FA 恢复责任人/受控服务器 → R09-Q14、P09。
11. **O-13** 真实银行流水/退款/线下采购/异常处置 UAT → P18–P23。
12. **O-14** 真实客户试运行、生产部署/维护窗口、合并 main、正式 tag `v1.0.0`/发布批准 → **AT50 NOT_RUN**、P40。
13. **O-15** Test Kit v2 完整演练/验收数据范围、外部 QA/RC 栈安装许可 → A1/P39。
14. 外部云监控账号/告警接收/宕机演练 → **AT40 NOT_RUN**。
15. 真实环境 CI/生产 preflight、真实 `.env.production`、GitHub Actions 实际执行 → A5/P37。

---

## 5. 建议 Lead 更新 README / PR_BODY / PR_READINESS / GO_NO_GO 的修订要点（我不直接改这些文件）

0. **必须先处理 G-07（阻断）+ G-24（高）**：最终提交修复运行时角色 5 项必要授权（或改 upsert/锁方式）并新增 runtime 角色集成测试；同修改底价通知事件名（`PRICE_FLOOR_CHANGED`→`PRICE_FLOOR_CHANGED` 或映射 + 更新 `pricingV1` 断言）；QA 用真实 runtime 会话重验 AT26–AT31、用真实改底价验证通知。**若未修，不要在 README/PR/GO_NO_GO 写“P24–P29 已完成/可上线”**，必须在已知问题中列明“真实 runtime 下出库/装箱重存/单据规则/文档生成/物流/签收/异常损失/更正/幂等收尾失败（待修）”。
1. **基线 SHA**：更新到最终提交（当前 `2dff901`）；列明 `be65b07` 已交付（P11 proxy、P13 lifecycle、P24–P35 后端、P15/P11 UI、P23 导出修复）与剩余 WIP（P30/P31/P32/P35 前端、TestKit、报告占位、RC 脚本、GO_NO_GO）。**删除/替换 05:16 旧表述**（“P15 未接线/P11 未实现/P32 未实现/P30–P35 未完成”）。
2. **数字（对齐 QA 07:20 版）**：49 行：COMPLETE 4（P01、P01.1、P02、P02.1）/ PARTIAL 44 / NOT_STARTED 0 / BLOCKED_OWNER 1（P40）/ FAILED 0；AT 55：**PASS 42 / FAIL 9（AT26/28/29/30/31 G-07；AT36/37；AT48；AT49）/ NOT_RUN 4（AT39/40/47/50）/ SKIP 0**（AT45/AT46 计 PASS 本机/本地层，生产/异地 NOT_RUN）；**注明仅 全量 81 项 E2E 已通过；RC 栈 E2E 21/0/0；以 RC_TEST_REPORT 最终版为准**。
3. **安全**：引用 `SECURITY_REVIEW.md` Conditional Go（阻断 0、开放高危 0、2 中残留已接受、7 低、5 组未验证/Owner）；**安全复核 PARTIAL**，不要写“安全全部通过/无残留”。
4. **证据**：区分 QA 实际执行（`02d118a` 41/12/0；`3ec8c35` 定向 22/13/3→已修；`2dff901` 全量 81 项 56/25/0、定向 20/8/0、RC 栈 21/0/0、clean 前端 877/API 432/PG 226、15 迁移 restore-drill RTO 2.00s）；QA 报告已无占位；不要把 WIP 879 前端测试或旧 23 文件 218/220 写成全绿；不要用历史 `39d6785`/`02d118a` 结果冒充最新 SHA 全量通过。
5. **TestKit**：写“报告 07:33 定稿：02d118a 闭环（§3/§4 回填、verify 48/48）；§6.0 F2–F5+F5b（→ G-07 阻断）、F8（→ G-24 高）；015 栈未复测、未提交、QA 未验收”，**不要写“TestKit 全部完成”**；**TestKit 在自有栈手动 GRANT 绕过，不能据此认为 runtime 缺陷已修**。
6. **失败/缺口**：明确 **AT26/28/29/30/31（G-07 runtime 权限，已 FAIL）**、**G-24 改底价必达通知死信（高危，建议同修）**、AT36/AT37（前端未挂载）、AT48（目标容量）、AT49（真机/最终 CI；全量 81 项 E2E 已通过 56/25/0）、AT39/40/47/50（NOT_RUN）；AT45/AT46 仅本机/本地合成 PASS（生产/异地 NOT_RUN）；P23 导出、滚动回归、15 迁移 restore-drill 已关闭；P30/P31/P32/P35 UI 未挂载、TestKit 015/§3/§4、GO_NO_GO 缺。
7. **Owner 门禁**：保留 §4 完整列表；明确“未执行真实外发/异地恢复/真机/目标机容量/试运行/生产部署/合并/发布”；PR 保持 Draft。
8. **GO/NO-GO 建议措辞**：`RC1 代码/自动测试主体完成；TestKit 02d118a 闭环（verify 48/48）；clean 2dff901 前端 877 pass/API 432/PG 226 全过；RC 栈定向 E2E 21/0/0；安全 Conditional Go（范围待 G-07 重评）；QA 自动化验收（07:20 版）AT PASS 42/FAIL 9/NOT_RUN 4；新增阻断级 G-07（真实 runtime 角色 5 项授权缺失，AT26/28/29/30/31 已 FAIL，P24–P29 写路径 409/500，待修+真实 runtime 重验）+ 高危 G-24（改底价必达通知事件名错配，4 死信，待修）；集成验收 CONDITIONAL / NOT YET COMPLETE；生产 Go = NO（G-07、P30/P31/P32/P35 UI 未挂载、AT48/AT49 未完成、最终 CI 未绿/待确认、Owner 门禁未完成）；合并/发布仅 Owner 批准后另行决定`。

**不要写入的内容**：任何“全部 COMPLETE/全部 AT PASS/已上线/已合并/已发版/真实外发已验证/异地恢复已完成/真机通过/安全无残留/TestKit 全部完成/40 补丁全部完成/G-07 已修/AT26–31 通过”；不要把 NOT_RUN、占位、`test.fail`、WIP 测试计为 PASS；不要引用真实客户数据。

---

## 6. 待更新触发点

| 触发 | 更新内容 | 负责 |
|---|---|---|
| QA 回填 全量 81 项 E2E（56 pass/25 skip/0 fail） + 提交 + `TEST_REPORT` 追加；下一 SHA 重建验 `real-v1-analytics-ops-ui.spec.ts`；修 G-07 后真实 runtime 重验 AT26/28/29/30/31 | §2 AT 最终结论（G-07 五项、AT36/37/48/49）、全量 81 项 E2E、最终提交判定 | QA → PM 更新 |
| **Lead 修 G-07 + QA runtime 角色重验** | G-07 关闭；AT24–AT31 真实 runtime 结论；A3/安全复核重评；TestKit F2–F5 关闭 | LEAD/backend/SEC/QA → PM 更新 |
| Lead 提交剩余 WIP（P30/P31/P35 UI、P32 前端、TestKit、新 E2E、RC 脚本、报告、文档） | 基线 SHA、P30–P35/P32/A1/A2/A5 状态、F-* 闭环 | LEAD → PM 更新 |
| TestKit 回填 §3/§4 + 015 栈复跑 + QA/Lead 复核 | A1/AT50/O-15/G-04 | TestKit/QA → PM 更新 |
| Security 最终提交后复跑/确认 | A3/残留/R-2 Owner 口径 | SEC → PM 更新 |
| `GO_NO_GO.md`、`PR_BODY`、`PR_READINESS`、`IMPLEMENTATION_STATUS`、`DEVELOPMENT_STATUS`、`README` 更新 | 以本汇总 §2/§5 为口径；PM 协助复核数字一致性（不直接改 PR/GO_NO_GO） | LEAD/PM |
| Owner 回复 3C/模板/凭据/设备/业务口径 | O-01–O-15、AT NOT_RUN 状态与真实环境验收 | OWNER → LEAD/PM |

**声明**：本汇总为 PM 验收口径整理，未执行新测试、未修改源码/迁移/PR/GO_NO_GO；所引结果来自 QA `RC_TEST_REPORT.md`、`TEST_KIT_V2_TEST_REPORT.md`、`SECURITY_REVIEW.md`、`TEST_REPORT.md`、`RC_DEPLOYMENT_GUIDE.md`、提交历史与 `git` 记录。证据不足/未执行处均标 PARTIAL/FAIL/NOT_RUN，不宣称 COMPLETE。
