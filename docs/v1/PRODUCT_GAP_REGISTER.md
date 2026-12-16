# AOKING Direct V1.0 — RC1 产品缺口登记与闭环台账（PRODUCT_GAP_REGISTER）

更新：2026-12-16 09:40 PT · 维护：PM（`pm-product`，task-33）· **最终 SHA `bf53b7a`**（`c63dcc7` + F6 修复 + QA 报告/UI spec + 架构/RC 文档；UI 同 `f7c8b5f`；迁移 001–016；**Draft PR #22 OPEN**）· 依据 QA `RC_TEST_REPORT.md` 09:29 定稿（**44 PASS / 2 FAIL / 4 NOT_RUN**）、`ARCHITECT_RC_REVIEW.md` 09:24（Go 附残留/条件）、`GO_NO_GO.md`、Lead/QA 对齐消息；**QA 报告最终版为准**

- 配套：[ACCEPTANCE_MATRIX.md](ACCEPTANCE_MATRIX.md)、[ACCEPTANCE_RC_SUMMARY.md](ACCEPTANCE_RC_SUMMARY.md)、[RC_TEST_REPORT.md](RC_TEST_REPORT.md)、[ARCHITECT_RC_REVIEW.md](ARCHITECT_RC_REVIEW.md)、[GO_NO_GO.md](GO_NO_GO.md)、[TEST_KIT_V2_TEST_REPORT.md](TEST_KIT_V2_TEST_REPORT.md)（07:33；015/016 复跑回填 pending）、[SECURITY_REVIEW.md](SECURITY_REVIEW.md)。
- **证据原则**：未回填/未执行项不写成通过；**QA 最终版为准**；F6 更正如实记录（`2dff901`/`f7c8b5f` 仍存在 → `bf53b7a` 修复）。
- **级别**：阻断（P0）=不关闭不得宣布 RC1 完成/提交 Owner 验收/合并；高（P1）=上线/核心门禁缺口；中/低=长尾/残留。

---

## 1. 缺口总览（最终 SHA `bf53b7a`，09:40 PT）

| 级别 | 数量 | 说明 |
|---|---|---|
| 阻断（P0） | **5** | G-01（`bf53b7a` CI 运行中 + 最终回填）、G-02（AT48/AT49 FAIL）、G-04（TestKit 015/016 回填）、G-05（报告/CI/最终一致性）、G-06（安全复核尾项）；**G-03/G-07 已关闭** |
| 高（P1） | **14** | G-10～G-23：真实 UAT/浏览器深链、外部通道、P36 异地/PITR、P37 真实部署、P38 目标容量、P35 归档/隐私、3C/业务口径、P02.2 新 UI 四语言、P07 outbox、P23 深链/银行、AT49 真机（**G-24/G-25 已关闭**） |
| 中（P2） | **9** | G-30～G-38（安全残留跟进、P25 简化、定价长尾、指标口径、证据一致性、旧配置、测试数据、P11 回滚、导出真实链） |
| 低（P3） | **8** | G-40～G-47（R-1/R-5/R-6/R-7/R-8/R-10、旧 example、测试数据卷）；**G-48 已关闭** |
| Owner/Environment 门禁 | **15** | O-01～O-15（`GO_NO_GO.md` §4 / 矩阵 §3） |
| 需求行 | **49** | COMPLETE **4**（P01、P01.1、P02、P02.1）/ PARTIAL **44** / NOT_STARTED **0** / BLOCKED_OWNER **1**（P40）/ FAILED **0** |
| AT/专项（55） | — | **AT 50 项 = 44 PASS / 2 FAIL（AT48、AT49）/ 4 NOT_RUN（AT39、AT40、AT47、AT50）**；+5 专项 PASS → **55 项合计 PASS 49 / FAIL 2 / NOT_RUN 4 / SKIP 0** |

### 已关闭（含最终状态）

| 项 | 关闭依据 | 残留/说明 |
|---|---|---|
| **G-07 runtime 授权（阻断）** | `f7c8b5f` 补 5 项最小授权/释放守卫/列 UPDATE/`release_reason`；`c63dcc7` 补 `roles` UPDATE(id,name)。Architect 真实 runtime（`c63dcc7`）：授权扫描归零、103/103、P24–P29 最小闭环、RBAC grant/revoke 200、tier PATCH/告警更新；QA runtime API 部分通过 + PG runtime/owner；AT26/28/29/30/31 改判 PASS | 已关闭；QA 已回填 AT26–31 PASS（浏览器全链未逐端跑，由 PG runtime + Architect 闭环覆盖） |
| **G-24 改底价必达通知（高）** | `f7c8b5f` 实为 payload 缺 `actorName/oldPriceUsd/newPriceUsd` → worker dead_letter；`c63dcc7` 补 payload + 投递断言；Architect 真实 runtime delivered（3/0/0）；QA RC 栈改底价→worker **delivered 1/1、无 dead_letter**、notifications 12 行；`pricingV1` 3/3 + `notifications` 13/13 | 已关闭 |
| **G-25 / F6 多仓分次出库 `all_done` 误判（高，**已关闭**）** | **`2dff901`/`f7c8b5f` 仍存在**（`bool_and` 忽略 NULL → 首仓出库即 SHIPPED/EXHAUSTED，第二仓 409）；**`bf53b7a` 改 `bool_and(COALESCE(effective,0) >= rl.quantity)`**；PG `p24P29`/`p24P26`/`p29` 6/6 通过；**Architect 真实 runtime（`bf53b7a`）两仓分次出库 PASS**：首仓后 `CONFIRMED/PARTIALLY_DISPATCHED`、`shipped_at IS NULL`、ledger=1、A 90/0、B 100/10；次仓后 `SHIPPED/EXHAUSTED/DISPATCHED`、ledger=2、两仓 90/0（`/tmp/arch_f6_results.json`、`ARCHITECT_RC_REVIEW.md` §2.4） | **已关闭（Architect 两仓 runtime PASS）**；**QA 端两仓探针 NOT_RUN 保留说明**；**仓库自动化用例 R-08 待补**；此前“be65b07 已修”已更正 |
| **Finance/Architect F1/F2** | F1：016 `order_risk_frozen` 触发器/API 409/解冻后释放 200（无锁 fixture）；原失败为 fixture 履约锁，非缺陷。F2：`runExpiryScan` 跳过 `fulfillment_locked_at`（锁定保持 ACTIVE、未锁定 EXPIRED；`scanned=1/expired=1/reminded=1/skipped=0`） | 已关闭；016 已纳入迁移/恢复 |
| **G-03 P30/P31/P32/P35 UI（阻断）** | UI 随 `f7c8b5f` 提交/挂载；QA `real-v1-analytics-ops-ui` **3/3 通过**（P30 KPI/N-A/period/`export-orders-run`；P31 targets/ranking/followups；P32 quick-order 只读；P35 audit-ops 六 tab/security overview）；AT36/37 定稿 PASS | 已关闭；客户快订四语言仅单测（G-20 长尾） |
| **G-48 analytics/orders 404（低）** | HEAD 已有 `analytics/routes.ts:106` + `app.ts:151`；P30 UI 用例通过 | 已关闭 |
| 此前已关闭 | AT08 滚动、P23 导出、ops-finance 超时、p13 瞬时、016 恢复演练（RTO 3.24s，Architect；QA 15 迁移 2.00s 历史） | — |

---

## 2. 未关闭缺口（最终 SHA `bf53b7a`）

### 2.1 阻断级（P0）

| ID | 缺口 | 现状 | 责任 | 关闭条件 |
|---|---|---|---|---|
| **G-01** | `bf53b7a` CI 与最终回填未完成 | QA 报告 09:29 定稿（44/2/4；`real-v1-analytics-ops-ui` 3/3）；**CI：`f7c8b5f` 8/8 全绿、`c63dcc7` 3/4（real E2E 运行中）、`bf53b7a` 运行中**；**F6 多仓已由 Architect 两仓 runtime PASS 关闭**；`bf53b7a` 全量 81 项回填待补（QA `f7c8b5f` 全量未重跑；早期 46 项中 3 项失败=artifacts ENOENT） | QA/Lead | `bf53b7a` CI 8/8；QA 最终报告/全量回填；最终一次全绿 |
| **G-02** | AT FAIL 2 项：AT48（目标容量）、AT49（真机/最终 CI） | AT48：目标 2vCPU/4GB/真实规模未压测（仅本机 loopback 探针）；AT49：真机 Safari/Chrome 未跑 + `bf53b7a` CI/最终全量未完成 | QA/OPS/OWNER/Lead | Owner 提供目标机/真机并执行；`bf53b7a` CI 8/8；QA 全量回填 |
| **G-04** | Test Kit v2 015/016 栈复测/回填 pending | `f7c8b5f` 已提交 TestKit v2；02d118a 闭环（verify 48/48、证据 17 文件）；**015/016 复跑/回填 pending**（TestKit 收尾）；Architect 已验 `c63dcc7` 016 迁移/恢复 | TestKit/QA/Lead | 016 栈复跑 install/verify/uninstall/retire 并回填；QA/Lead 复核 |
| **G-05** | 报告/CI/最终一致性 | QA 报告 09:29（c63dcc7/f7c8b5f 时点）已更新；`GO_NO_GO`/PR 文档/README 已更新 c63dcc7 前后；**最终 SHA `bf53b7a` 的 CI/多仓/AT49 结果待补**；`bf53b7a` 提交含 QA/UI spec/PM 三文件/架构/RC 文档；旧 `deploy/*.example` 标 DEPRECATED 未删 | Lead/QA/PM | `bf53b7a` CI 绿灯；最终报告与三文件/PR 文档一致 |
| **G-06** | 安全复核尾项 | `SECURITY_REVIEW.md`（06:26，be65b07 版）Conditional Go；`f7c8b5f` security 12/65、G-07 后 Architect 授权扫描归零/103/103；`SECURITY_REVIEW` 未更新到 `bf53b7a` | SEC/Lead | SEC 确认/补充说明适用于 `bf53b7a`；R-2 SoD 交 Owner |

### 2.2 高（P1，未关闭）

| ID | 缺口 | 现状/下一步 |
|---|---|---|
| G-10 | P11 深链/回滚 | AT02/AT33 PASS + proxy UI 冒烟；完整 step-up 删除/BELOW_FLOOR 浏览器审批未跑；R-10 回滚用例缺 → QA 最终回填/补用例或 SEC 接受 |
| G-11 | P15 深链/BELOW_FLOOR/3C | AT12–14 PASS；BELOW_FLOOR 浏览器审批未跑；R-11；3C 上限/叠加/舍入 LEGACY → Owner 确认 + 浏览器补证 |
| G-12 | P13 全量/LEGACY | AT34 PASS；18/12 月无采购/手续费口径 LEGACY；浏览器客户等级进度未跑 → Owner 口径 + QA 回填 |
| G-13 | P24–P29 浏览器深链/真实 UAT | G-07 关闭、AT26–31 PASS；**F6 多仓分次出库 `bf53b7a` 已修 + Architect 两仓 runtime PASS（QA 两仓探针 NOT_RUN/R-08 待补）**；浏览器全链未逐端跑（PG runtime + Architect 闭环覆盖）；PDF CJK 回退；确认收货账户/售后公开口径 Owner → 多仓复验回填 + 真实仓库 UAT + Owner 口径 |
| G-14 | P33/P34 真实外发/WS | AT39/AT40 NOT_RUN；仅适配器/stub/生产禁用/探活脚本；Owner 凭据/租户/外部监控未提供 |
| G-15 | P36 异地/PITR/恢复审批 | 016 本地加密备份+隔离恢复 PASS（RTO 3.24s）；无 WAL/PITR、异地目标/密钥、恢复审批/季度演练；AT46 仅本地 PASS → Owner 环境/批准 |
| G-16 | P37 真实生产部署/CI | 生产配置/镜像/TestKit 守卫 PASS（Architect）；AT45 生产部署 NOT_RUN；`bf53b7a` CI 运行中；真实 `.env.production`/域名/TLS/服务器未提供 → CI 绿灯 + Owner 环境/批准 |
| G-17 | P38 目标容量（AT48 FAIL） | 目标 2vCPU/4GB/低内存/批量图片 Excel/并发/长稳未测 → Owner 目标机 + 完整压测 |
| G-18 | P35 归档/隐私（AT47 NOT_RUN） | 维护/审计导出/安全中心 API+UI 已挂载/实测；无 365 天归档实跑/恢复检索/隐私删除实跑；五年/关键证据 LEGACY → Owner/法务 + 归档演练 |
| G-19 | 3C/LEGACY/业务口径 | 上限/叠加/舍入、18/12 月、手续费、运税、超付前发货、>312h、审计五年、业务时区、确认收货账户、R-2 SoD、邮件/单据语言未确认 → Owner 逐项确认 |
| G-20 | P02.2 新 UI 四语言/真机/邮件单据语言 | AT-I18N-01/02/03 于 2dff901 PASS；P30–P35 UI 四语言/客户快订四语言仅单测；正式单据/邮件语言 Owner；真机/读屏器未验 → QA/Owner |
| G-21 | P07 盘差/冻结 outbox 通知 | 未接 outbox；RESOLVED 依赖 P29 更正单 → 接 outbox + 验证 |
| G-22 | P23 深链/真实银行 | 导出/页面/权限 PASS；核销/退款 step-up/冲销深链浏览器未全跑；客户付款记录/真实银行 UAT 未做 → QA/UAT |
| G-23 | AT49 真机/最终 CI | 真机未跑；`bf53b7a` CI 与全量未完成；AT49 FAIL → Owner 真机 + CI 绿灯 + QA 回填 |
| **G-25（已关闭）** | **F6 多仓分次出库** | `bf53b7a` 修 COALESCE；PG 6/6；**Architect 真实 runtime 两仓分次出库 PASS**（首仓 PARTIALLY_DISPATCHED/shipped_at NULL/ledger=1；次仓 SHIPPED/EXHAUSTED/ledger=2）；QA 两仓探针 NOT_RUN 保留；仓库自动化 R-08 待补 |

### 2.3 中（P2）/低（P3）简表

- **中**：G-30 安全残留 R-3/R-4（已接受）；G-31 P25 装箱简化；G-32 定价长尾（促销范围/历史 diff/幂等）；G-33 指标口径/时区；G-34 证据一致性（`bf53b7a` CI/多仓/全量回填）；G-35 旧配置/新 UAT `test_uat.py --docker` 未跑；G-36 测试数据/环境；G-37 R-10 回滚用例；G-38 经营/审计导出真实链。
- **低**：G-40 R-1 审计直插；G-41 R-5 fail-open；G-42 R-6 actorLabel；G-43 R-7 TestKit 文案；G-44 R-8 clean manifest；G-45 R-10；G-46 旧 example；G-47 测试数据卷。

---

## 3. Owner / Environment 依赖（15 组；详见 `GO_NO_GO.md` §4 / 矩阵 §3）

O-01/02 企微 Webhook/WS/外部监控（AT39/40）；O-03 SMTP/模板/语言（AT38）；O-04 真实 PI/CI/PL 模板与出口/银行资料（AT29/50）；O-05 异地加密备份/WAL-PITR/恢复责任人/环境（AT46/47；本地 016 恢复 RTO 3.24s PASS）；O-06 域名/TLS/目标服务器/真实 `.env.production`/初始人员/部署批准（AT45/50）；O-07 真机/验收参与人（AT49/50）；O-08 真实数据/目标机压测（AT48）；O-09 3C/LEGACY 原文与口径；O-10 业务口径（确认收货账户/客户可见备注/售后公开/R-2 SoD/邮件单据语言）；O-11 法务/隐私删除/审计保留（AT47）；O-12 2FA 恢复责任人/受控服务器；O-13 真实银行/退款/线下采购/异常处置 UAT；O-14 真实客户试运行/生产部署/合并/正式发布（AT50/P40）；O-15 TestKit 015/016 演练/安装许可。**均未完成/未批准；生产部署/正式发布/合并 main 保持 NO-GO。**

---

## 4. 行级 PARTIAL（44 行）原因

- P01/P01.1/P02/P02.1 已 COMPLETE；**P02.2**：新 UI 四语言/真机/邮件单据语言待回填/Owner。
- **P03–P10**：AT 多数 PASS；专项深链（XLSX/图片/盘差/P11 删除/BELOW_FLOOR）待 QA 回填；P07 outbox、真机/Owner。
- **P11–P15**：AT 多数 PASS；P11/P15 浏览器深链、BELOW_FLOOR 审批、R-10/R-11、3C LEGACY → Owner/QA。
- **P16/P17**：AT38 PASS、专项多数通过；真实通道/Owner、最终回填。
- **P18–P23**：AT18–25/33/34/35 PASS；财务深链/真实银行/P23 客户付款记录待 QA/UAT。
- **P24–P29**：**G-07 关闭、AT26–31 PASS；F6 `bf53b7a` 已修（PG 6/6），多仓复验待回填**；浏览器全链/真实仓库/确认收货账户/PDF 模板 → QA/Owner。
- **P30–P35**：UI 已挂载、AT36/37 定稿 PASS；AT47 NOT_RUN；指标口径/归档/隐私 → Owner/QA 回填。
- **P36–P39**：016 恢复 RTO 3.24s；AT45 生产/AT46 异地/AT48 容量/AT49 真机+CI 待 Owner/QA。
- **A1–A6**：A1 TestKit 02d118a 闭环、015/016 回填 pending；A2/A6 016 迁移/恢复 PASS；A3 安全复核收尾；A5 文档更新、`bf53b7a` CI 运行中；A6 旧回归/141 tests 通过。
- **P40**：BLOCKED_OWNER（真实试运行/生产配置核验/发布/合并/正式 tag 仅 Owner）。

---

## 5. 闭环顺序与统计

1. **TestKit/QA/Lead**：TestKit 015/016 复跑回填、`bf53b7a` CI 绿灯、QA 最终全量与报告；F6 已由 Architect 两仓 runtime PASS 关闭（QA 两仓探针 NOT_RUN/R-08 待补作为后续补证）。
2. **Lead**：确认 `bf53b7a` CI 8/8；PR checks/GO_NO_GO/PR 文档与最终证据一致。
3. **SEC**：确认 `SECURITY_REVIEW` 适用于 `bf53b7a`；R-2 SoD 交 Owner。
4. **PM**：多仓/015-016/CI 回填后更新三文件（F6 close、G-25 close、G-01/G-04/G-05 关闭）；以 QA 最终版为准。
5. **Owner**：`GO_NO_GO.md` §4 逐项确认；生产/合并/发布仅 Owner 批准。

**最终统计一行（`bf53b7a`，QA 09:29 定稿 + Architect/Lead 证据）**：需求行 **49：COMPLETE 4（P01、P01.1、P02、P02.1）/ PARTIAL 44 / NOT_STARTED 0 / BLOCKED_OWNER 1（P40）/ FAILED 0**；AT 55：**PASS 49 / FAIL 2（AT48、AT49）/ NOT_RUN 4（AT39、AT40、AT47、AT50）/ SKIP 0**（AT 50 项 = 44 PASS/2 FAIL/4 NOT_RUN + 专项 5 PASS）；缺口：**阻断 5 / 高 14 / 中 9 / 低 8** + Owner 15。**结论：内部工程 CONDITIONAL GO（Architect Go 附残留/条件；QA 定稿 44/2/4）；生产部署/正式发布/合并 main NO-GO；F6/G-25 已关闭（Architect 真实 runtime 两仓 PASS）；仅剩 `bf53b7a` CI、TestKit 015/016 回填与 Owner 门禁。**

---

## 6. 更新记录

- 2026-12-16 09:52 PT：**F6/G-25 关闭**——Architect 在 `bf53b7a` 真实 runtime 两仓分次出库 PASS（首仓 CONFIRMED/PARTIALLY_DISPATCHED/shipped_at NULL/ledger=1/A 90/0/B 100/10；次仓 SHIPPED/EXHAUSTED/DISPATCHED/ledger=2/两仓 90/0；`ARCHITECT_RC_REVIEW.md` §2.4）；QA 两仓探针 NOT_RUN 保留、R-08 待补；CI：`f7c8b5f` 8/8、`c63dcc7` 3/4（real E2E 运行中）、`bf53b7a` 运行中；高 15→**14**；G-25 移入已关闭。
- 2026-12-16 09:40 PT：对齐**最终 SHA `bf53b7a`**（`c63dcc7` + F6 修复 + QA 报告/UI spec + 架构/RC 文档）：**F6 更正**（`2dff901`/`f7c8b5f` 仍存在 → `bf53b7a` 修；PG 6/6；多仓复验 pending；不得写 be65b07 已修）；**AT 定稿 44 PASS/2 FAIL/4 NOT_RUN**（AT26–31/AT36/37 PASS；AT48/AT49 FAIL；AT39/40/47/50 NOT_RUN）；G-07/G-24/F1/F2/G-03/G-48 关闭；G-25（F6，已修待复验）新增；阻断 5 / 高 15 / 中 9 / 低 8；PR #22 OPEN Draft；CI 运行中；TestKit 015/016 回填 pending。
