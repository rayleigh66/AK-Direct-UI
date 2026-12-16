# AOKING Direct V1.0 — RC1 验收汇总（供 Lead 最终汇报 / GO_NO_GO / PR_BODY）

更新：2026-12-16 09:40 PT · 维护：PM（`pm-product`，task-33）· **最终 SHA `bf53b7a`**（`c63dcc7` + F6 修复 + QA 报告/UI spec + 架构/RC 文档；**UI 同 `f7c8b5f`**；分支 `feat/aoking-direct-v1-complete` / **Draft PR #22** OPEN；迁移 **001–016**，`schema_version=v1.0`）· 对齐 QA `RC_TEST_REPORT.md` 09:29 定稿（**44 PASS / 2 FAIL / 4 NOT_RUN**）、`ARCHITECT_RC_REVIEW.md` 09:24（**Go 附残留/条件**）、`GO_NO_GO.md`、Lead/QA 对齐消息；**QA 报告最终版为准**

- **证据**：[ACCEPTANCE_MATRIX.md](ACCEPTANCE_MATRIX.md)（49 行 + AT 55 行 + 门禁 + 已知失败）、[PRODUCT_GAP_REGISTER.md](PRODUCT_GAP_REGISTER.md)、[ARCHITECT_RC_REVIEW.md](ARCHITECT_RC_REVIEW.md)、[GO_NO_GO.md](GO_NO_GO.md)、[RC_TEST_REPORT.md](RC_TEST_REPORT.md)（09:29 定稿）、[TEST_KIT_V2_TEST_REPORT.md](TEST_KIT_V2_TEST_REPORT.md)（07:33；015/016 回填 pending）、[FINANCE_RC_VERIFICATION.md](FINANCE_RC_VERIFICATION.md)、[SECURITY_REVIEW.md](SECURITY_REVIEW.md)。
- **边界**：`bf53b7a` CI（运行中）、多仓分次出库 Architect runtime 复验 PASS、TestKit 015/016 回填、Owner/Env 门禁未完成前不写“全部完成/可上线”；F6 更正如实记录。

---

## 1. 结论（建议最终口径）

- **内部工程结论：CONDITIONAL GO（可提交 Owner RC 验收）**。Architect 独立复核（`c63dcc7`，`bf53b7a` 继承）：**Go（附残留/条件）**——G-07 runtime 授权、F1/F2、G-24、RBAC 角色权限、`release_note`、016 迁移/恢复等已修复并复验；授权扫描归零、**103/103**、P24–P29 真实 runtime 最小闭环、RBAC grant/revoke 200、G-24 delivered、016 恢复 **RTO 3.24s**；`bf53b7a` 再修 **F6 多仓分次出库**（PG `p24P29` 2/2、`p24P26` 2/2、`p29` 2/2 通过）。
- **生产部署 / 正式发布 / 合并 main：NO-GO（当前）**。Owner 门禁未完成（真实域名/TLS/服务器/初始人员、真实外部通道凭据、异地备份/PITR、目标机容量、真机、真实客户试运行、3C/业务/法务口径、Owner UAT 签字）；未执行任何生产部署/发版；PR 保持 Draft。
- **已关闭**：**G-25/F6（`bf53b7a` 修复 + Architect 真实 runtime 两仓分次出库 PASS；QA 两仓探针 NOT_RUN、R-08 待补）**；G-07（runtime 授权；Architect 真实 runtime 闭环 + QA runtime API 部分 + PG runtime/owner → AT26/28/29/30/31 PASS）；G-24（改底价必达通知：f7c8b5f 实为 payload 缺字段死信；c63dcc7 修复，Architect delivered、QA RC 栈 delivered 1/1/无死信、notifications 12 行）；F1/F2（016 冻结释放守卫 + 过期锁扫描）；G-03（P30–P35 UI 挂载，QA `real-v1-analytics-ops-ui` **3/3** 通过）；G-48；AT08、P23 导出、ops-finance、p13 瞬时、016 恢复演练。
- **F6 更正（重要）**：多仓分次出库 `all_done` 在 **`2dff901`/`f7c8b5f` 仍存在**（`bool_and(effective >= rl.quantity)` 忽略 NULL → 首仓出库即 SHIPPED/EXHAUSTED，第二仓 409 `order_not_dispatchable`；此前“be65b07 已修”记录错误）；**`bf53b7a` 改为 `bool_and(COALESCE(effective,0) >= rl.quantity)`**；PG `p24P29`/`p24P26`/`p29` 6/6 通过；**Architect 在 `bf53b7a` 真实 runtime 两仓分次出库 PASS → F6/G-25 已关闭**（首仓后 `CONFIRMED/PARTIALLY_DISPATCHED`、`shipped_at IS NULL`、ledger=1、A 90/0、B 100/10；次仓后 `SHIPPED/EXHAUSTED/DISPATCHED`、ledger=2、两仓 90/0；`/tmp/arch_f6_results.json`、`ARCHITECT_RC_REVIEW.md` §2.4）；**QA 端两仓探针 NOT_RUN 保留说明；仓库自动化用例 R-08 待补**。
- **未完成/待回填**：**`bf53b7a` 远端 CI 运行中**（CI：`f7c8b5f` **8/8 全绿**、`c63dcc7` **3/4**（real E2E 运行中）、`bf53b7a` 运行中）；**TestKit 015/016 复跑/回填 pending**；`bf53b7a` 全量 81 项回填待补（QA 报告 09:29 为 `c63dcc7`/`f7c8b5f` 时点；`f7c8b5f` 全量未重跑；早期 46 项中 3 项失败=artifacts ENOENT）；`SECURITY_REVIEW` 尚未更新到 `bf53b7a`；AT48（目标容量）/AT49（真机+最终 CI）/AT39/40/47/50 Owner 门禁；QA 两仓探针 NOT_RUN/R-08 待补。
- **当前 AT 统计（QA 定稿 44/2/4 + 专项 5 PASS）**：**AT 50 项 = 44 PASS / 2 FAIL（AT48、AT49）/ 4 NOT_RUN（AT39、AT40、AT47、AT50）**；55 项合计 **PASS 49 / FAIL 2 / NOT_RUN 4 / SKIP 0**。AT36/37 已 PASS；AT26–31 已 PASS（**AT26 证据含 Architect 两仓 runtime PASS**）。

---

## 2. 验收数字（最终 SHA `bf53b7a`，2026-12-16 09:40 PT）

### 2.1 需求行（49 行）

| 状态 | 数量 | 明细 |
|---|---|---|
| **COMPLETE** | **4** | P01、P01.1、P02、P02.1 |
| **PARTIAL** | **44** | P02.2、P03–P39、A1–A6；代码/测试/UI 已随 `f7c8b5f`/`c63dcc7`/`bf53b7a` 落地；行级升级待 QA 最终回填、多仓复验与 `bf53b7a` CI（不虚报） |
| **NOT_STARTED** | **0** | — |
| **BLOCKED_OWNER** | **1** | P40（真实试运行/生产配置核验/发布/合并/正式 tag 仅 Owner） |
| **FAILED（行级）** | **0** | 检查级失败仅 AT48、AT49 |

### 2.2 AT01–AT50 + 5 专项（55 项；QA 09:29 定稿）

| 结果 | 数量 | 明细 |
|---|---|---|
| **PASS** | **49** | AT01–AT38、AT41–AT46、5 专项（AT-UX-01、AT-AUTH-01、AT-I18N-01/02/03）。AT26–31 PASS（G-07 关闭；**F6 多仓由 Architect runtime 复验 PASS（QA 端探针 NOT_RUN）**）；AT36/37 PASS（UI 3/3）；AT45/46 仅本机门禁/本地 016 恢复（生产/异地 NOT_RUN） |
| **FAIL** | **2** | **AT48**（目标 2vCPU/4GB 容量未验）、**AT49**（真机 Safari/Chrome 未跑 + `bf53b7a` CI/最终全量未完成） |
| **NOT_RUN** | **4** | AT39、AT40（真实企微/WS/SMTP）、AT47（365 天归档/隐私删除实跑）、AT50（Owner 样本/试运行/生产批准） |
| **SKIP** | **0** | — |

### 2.3 测试证据

| 类别 | 结果 | 说明 |
|---|---|---|
| Lead 本地 `f7c8b5f` | lint/build；前端 **73 文件/958 pass**；API **432**；PG **24/226（含 016）**；security **12/65** 全过 | `c63dcc7` 增量 `pricingV1` 3/3 + `notifications` 13/13；`bf53b7a` PG `p24P29` 2/2、`p24P26` 2/2、`p29` 2/2 |
| Architect 独立复核（`c63dcc7` 真实 runtime；`bf53b7a` 继承） | 授权扫描归零；**103/103**；P24–P29 最小闭环；F1/F2；G-24 delivered；RBAC grant/revoke 200；tier PATCH/告警；迁移 001–016（fresh/重复/006→016/016 触发器）；016 备份加密+隔离恢复 **RTO 3.24s**（16 迁移/146 表/11 订单/113 审计/5 媒体）；既有套件 141 tests | **Go（附残留/条件）**；`bf53b7a` F6 待复验回填 |
| QA（09:29 定稿，`c63dcc7`/`f7c8b5f` 时点） | **AT 44 PASS/2 FAIL/4 NOT_RUN**；`real-v1-analytics-ops-ui` **3/3**（P30/P31/P32/P35 UI）；G-07 runtime API 部分（document-rules 200、correction 201/200/200、幂等 replay、on_hand +1）；G-24 RC 栈 delivered 1/1、无死信、notifications 12 行；F1/F2 PG；UI spec 早期 8 pass/1 fail（spec 假设错）已修 | 报告基于 `c63dcc7`/`f7c8b5f`；`bf53b7a` F6 已由 Architect 两仓 runtime PASS、CI 运行中；全量 81 项未重跑；最终版为准 |
| TestKit v2（07:33 + `f7c8b5f` 提交） | 02d118a 闭环：verify **48/48**、安装/幂等/卸载拒绝/retire/守卫/0600 凭据 PASS；证据 17 文件；batch `TK2-20261216-269EAF` | **015/016 栈复跑/回填 pending** |
| CI / PR | PR #22 **OPEN / Draft**，head `bf53b7a`；**CI：`f7c8b5f` 8/8 全绿；`c63dcc7` 3/4（real E2E 运行中）；`bf53b7a` 运行中**；历史 `0fc04f4` 8/8 | 最终以 PR checks 为准 |
| 备份/恢复 | Architect 016 隔离恢复 **RTO 3.24s**；QA 15 迁移 RTO 2.00s（历史） | 异地/PITR 仍 Owner |
| 安全 | `SECURITY_REVIEW`（06:26，be65b07 版）Conditional Go；`f7c8b5f` security 65/65；G-07 后授权扫描归零；报告待更新到 `bf53b7a` | G-06 收尾 |

---

## 3. 仍待收敛（决定最后收尾）

| 项 | 现状 | 责任/下一步 |
|---|---|---|
| F6 多仓分次出库 | **已关闭**：`bf53b7a` 修 COALESCE，PG 6/6；Architect 真实 runtime 两仓分次出库 PASS（首仓 PARTIALLY_DISPATCHED/ledger=1；次仓 SHIPPED/EXHAUSTED/ledger=2）；QA 两仓探针 NOT_RUN、R-08 待补 | 已关闭；R-08 自动化用例后续补 |
| `bf53b7a` CI | 运行中（`f7c8b5f` 8/8；`c63dcc7` 3/4 real E2E 运行中；`bf53b7a` 运行中） | Lead 确认 8/8；更新 AT49/A5/G-01 |
| QA 最终回填 | 报告 09:29 为 c63dcc7/f7c8b5f 时点；`bf53b7a` 全量/多仓待补；全量 81 未重跑 | QA 回填最终版；PM 以最终版更新三文件 |
| TestKit 015/016 | 02d118a 闭环；015/016 复跑/回填 pending | TestKit + QA/Lead 复核 |
| 安全复核 | 尚未更新到 `bf53b7a` | SEC 确认/补充；R-2 SoD 交 Owner |
| Owner/Env 门禁 | AT39/40/45/46/47/48/49/50；真实模板/凭据/异地/服务器/真机/容量/试运行/发布 | Owner 逐项确认；生产 NO-GO 保持 |

---

## 4. 建议最终汇报措辞

> "V1.0-RC1 最终 SHA `bf53b7a`（`c63dcc7` + F6 多仓分次出库修复 + QA 报告/UI spec + 架构/RC 文档；UI 同 `f7c8b5f`；迁移 001–016；Draft PR #22）完成内部工程收尾：**Architect 独立复核 Go（附残留/条件）**——G-07 runtime 授权（P24–P29）、F1/F2、G-24 改底价必达通知、RBAC 角色权限、F6 多仓分次出库等阻断/高危项已修复并复验；授权扫描归零、103/103、016 迁移与恢复 RTO 3.24s；Lead 本地 `f7c8b5f` 前端 958/API 432/PG 226/安全 65 全过，`c63dcc7` 增量 pricing/notifications 通过、`bf53b7a` PG 多仓相关 6/6 通过。**QA 定稿 AT 50 项 44 PASS / 2 FAIL（AT48、AT49）/ 4 NOT_RUN（AT39、AT40、AT47、AT50）**，+5 专项 PASS → 55 项 **49 PASS / 2 FAIL / 4 NOT_RUN**；49 需求行 **4 COMPLETE / 44 PARTIAL / 0 NOT_STARTED / 1 BLOCKED_OWNER（P40）/ 0 FAILED**。当前 **CONDITIONAL GO（可提交 Owner RC 验收）**：待 `bf53b7a` CI 全绿、TestKit 015/016 回填、SEC 补充确认与 Owner 门禁；F6/G-25 已关闭（Architect 两仓 runtime PASS；QA 两仓探针 NOT_RUN、R-08 待补）；**生产部署/正式发布/合并 main 仍 NO-GO**；PR 保持 Draft。"

**不要写**：全部 COMPLETE/全部 AT PASS/生产就绪/CI 已全绿/真实通道或异地恢复或真机已验证/“F6 在 be65b07 已修”（更正：`bf53b7a` 修；Architect 两仓 runtime 复验 PASS；QA 端两仓探针 NOT_RUN）/AT48–49 已通过/“G-07 待修”（已关闭）。

---

## 5. 待更新触发点

| 触发 | 更新内容 | 负责 |
|---|---|---|
| `bf53b7a` CI 结果 + QA 最终报告/全量回填 | AT49/AT26/AT28；全量最终统计 | Lead/QA → PM |
| TestKit 015/016 复跑/回填 | A1/AT50/G-04 关闭 | TestKit/QA → PM |
| SEC 最终确认 | A3/G-06/R-2 | SEC → PM |
| Owner 门禁 | O-01–O-15、AT39/40/45/46/47/48/49/50 | OWNER → LEAD/PM |

**声明**：本汇总为 PM 验收口径整理；未执行新测试、未改源码/迁移/PR/GO_NO_GO；依据 QA `RC_TEST_REPORT.md` 09:29 定稿、`ARCHITECT_RC_REVIEW.md` 09:24、Lead/QA 对齐消息、`GO_NO_GO.md`、`TEST_KIT_V2_TEST_REPORT.md` 与提交历史 `bf53b7a`；**QA 报告最终版为准**。
