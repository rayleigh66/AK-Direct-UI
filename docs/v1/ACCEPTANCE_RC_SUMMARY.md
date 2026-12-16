# AOKING Direct V1.0 — RC1 验收汇总（供 Lead 最终汇报 / GO_NO_GO / PR_BODY）

更新：2026-12-16 09:40 PT · 维护：PM（`pm-product`，task-33）· **对齐候选 `c63dcc7`、`ARCHITECT_RC_REVIEW.md`（09:24 终版，Go 附残留/条件）、`GO_NO_GO.md`（09:05）、Lead/QA 对齐消息；QA 报告最终版为准**

- **候选基线**：**`c63dcc7`**（`f7c8b5f` 之上仅 +roles 列授权 + G-24 payload/worker 断言 + 文档；**UI 同 `f7c8b5f`**；分支 `feat/aoking-direct-v1-complete` / Draft PR #22；迁移 **001–016**，`schema_version=v1.0`）。
- **完整证据**：[ACCEPTANCE_MATRIX.md](ACCEPTANCE_MATRIX.md)（49 行 RC 矩阵 + AT 55 行 + 门禁 + 已知失败）、[PRODUCT_GAP_REGISTER.md](PRODUCT_GAP_REGISTER.md)（缺口/责任/下一步）、[ARCHITECT_RC_REVIEW.md](ARCHITECT_RC_REVIEW.md)、[GO_NO_GO.md](GO_NO_GO.md)、[FINANCE_RC_VERIFICATION.md](FINANCE_RC_VERIFICATION.md)、[RC_TEST_REPORT.md](RC_TEST_REPORT.md)（仍为 `2dff901` 版，QA 更新中）、[TEST_KIT_V2_TEST_REPORT.md](TEST_KIT_V2_TEST_REPORT.md)、[SECURITY_REVIEW.md](SECURITY_REVIEW.md)。
- **证据边界**：`QA 最终 E2E/AT 回填、TestKit 015/016、c63dcc7 CI、真实环境/Owner 门禁` 未完成前不写“全部完成/可上线”；QA 报告最终版为准。

---

## 1. RC1 结论（建议对外口径）

- **内部工程结论：CONDITIONAL GO（可提交 Owner RC 验收）**。Architect 独立复核（`c63dcc7`）：**Go（附残留/条件）**——G-07 runtime 授权、F1/F2、G-24、RBAC 角色权限、`release_note` 吞错、016 迁移/恢复等阻断项均已修复并复验；授权扫描归零、**103/103** 断言、P24–P29 真实 runtime 最小闭环、RBAC grant/revoke 200、G-24 delivered、016 恢复 **RTO 3.24s**。
- **生产部署 / 正式发布 / 合并 main：NO-GO（当前）**。Owner 门禁未完成（真实域名/TLS/服务器/初始人员、真实通道凭据、异地备份/PITR、目标机容量、真机、真实客户试运行、业务/法务口径、Owner UAT 签字）；未执行任何生产部署/发版。
- **已关闭**：
  - **G-07 runtime 授权（阻断）**：`f7c8b5f` 补 5 项最小授权 + 释放守卫/列 UPDATE/`release_reason` 修复，`c63dcc7` 补 `roles` UPDATE(id,name)；Architect 真实 runtime 闭环 + QA runtime API 部分通过 + PG runtime/owner 测试 → **AT26/28/29/30/31 改判 PASS**（QA 浏览器深链补证 pending）。
  - **G-24 改底价必达通知（高）**：`f7c8b5f` 实测为 payload 缺 `actorName/oldPriceUsd/newPriceUsd` 死信；`c63dcc7` 修复 payload + worker 投递断言，Architect 复验 **delivered**（delivered 3/deadLettered 0/failed 0）；`pricingV1` 3/3 + `notifications` 13/13。
  - **Finance/Architect F1/F2**：F1 冻结释放守卫（016 触发器/API 409/解冻后 200）；F2 过期扫描跳过履约锁（锁定保持 ACTIVE、未锁定 EXPIRED）。
  - **G-48**（02d118a analytics/orders 404；HEAD 已有路由，P30 UI 用例通过）；AT08 滚动、P23 导出、ops-finance 超时、p13 瞬时、16 迁移本地恢复（RTO 3.24s）。
- **当前未完成（QA 报告最终版为准）**：
  1. **QA 最终 E2E/AT 回填**：`RC_TEST_REPORT.md`/`TEST_REPORT.md` 仍为 `2dff901` 版（07:23），未更新到 `c63dcc7`；**`f7c8b5f`/`c63dcc7` 全量 81 项未重跑**（早期 46 项中 3 项失败=并发清 test-results 的 artifacts ENOENT）；UI spec 当前 **2 passed/1 failed/3 skipped**（P30、P32 通过；P31/P35 因 `targets-table` 与 `targets-missing-card` 同时可见的 strict-mode 断言失败，属 spec 断言问题，P31 单跑 pending）→ **AT36/37 暂记 FAIL（pending）**。
  2. **Test Kit v2 015/016 栈复测/报告回填 pending**（02d118a 已闭环：verify 48/48、证据 17 文件）。
  3. **`c63dcc7` 远端 CI 未出**（`f7c8b5f` 运行中；Lead 本地 `f7c8b5f` 全绿已记录）。
  4. **Owner/Environment 门禁**：AT39/40 真实通道、AT45 生产部署、AT46 异地/PITR、AT47 归档/隐私删除、AT48 目标容量、AT49 真机、AT50 Owner 验收/试运行/发布，以及真实模板/凭据/服务器/业务口径/法务均未完成/未批准。

---

## 2. 验收数字（候选 `c63dcc7`，2026-12-16 09:40 PT；QA 最终版为准）

### 2.1 需求行（49 行）

| 状态 | 数量 | 明细 |
|---|---|---|
| **COMPLETE** | **4** | P01、P01.1、P02、P02.1 |
| **PARTIAL** | **44** | P02.2、P03–P39、A1–A6；代码/测试/UI 已随 `f7c8b5f`/`c63dcc7` 落地，行级升级待 QA 最终 E2E/AT 回填与 `c63dcc7` CI（不虚报） |
| **NOT_STARTED** | **0** | — |
| **BLOCKED_OWNER** | **1** | P40（真实试运行/生产配置核验/发布/合并/正式 tag 仅 Owner） |
| **FAILED（行级）** | **0** | 检查级失败见 §2.2 |

### 2.2 AT01–AT50 + 5 专项（55 项；当前证据，QA 最终版为准）

| 结果 | 数量 | 明细 |
|---|---|---|
| **PASS** | **47** | AT01–AT35、AT38、AT41–AT46、5 专项（AT-UX-01、AT-AUTH-01、AT-I18N-01/02/03）。其中 **AT26/28/29/30/31 由 FAIL 改判 PASS**（G-07 关闭：Architect 真实 runtime 闭环 + QA runtime API 部分 + PG runtime/owner 测试）；AT45/AT46 仅本机门禁/本地 016 恢复 PASS（生产/异地 NOT_RUN） |
| **FAIL** | **4** | **AT36、AT37**（UI 已挂载 `f7c8b5f`、后端 API 通过；QA UI spec 当前 2 pass/1 fail(spec strict-mode)/3 skip，P31 单跑 pending → 暂 FAIL，单跑通过后改 PASS）、**AT48**（目标 2vCPU/4GB 容量未验）、**AT49**（真机未跑 + `c63dcc7` CI/最终全量未完成） |
| **NOT_RUN** | **4** | AT39、AT40（真实企微/WS/SMTP）、AT47（365 天归档/隐私删除实跑）、AT50（Owner 样本/试运行/生产批准） |
| **SKIP** | **0** | 本轮无 |

> **PASS 为自动化/本机/API 证据，不等于 Owner UAT/生产就绪**；AT26–31 的浏览器深链补证、AT36/37 单跑、AT48/49 与 Owner 门禁 pending；**QA 报告最终版为准**。

### 2.3 测试证据（已确认）

| 类别 | 结果 | 说明 |
|---|---|---|
| Lead 本地 `f7c8b5f` | lint/build 通过；前端 **73 文件/958 pass**；API **432**；PG **24 文件/226（含 016）**；security **12 文件/65** 全过 | 消息/GO_NO_GO 记录；`c63dcc7` 仅 +roles/G-24/文档 |
| `c63dcc7` 增量 | `pricingV1` **3/3**（含 G-24 worker 投递/通知断言）；`notifications` **13/13** | Lead 确认 |
| Architect 独立复核（`c63dcc7`，真实 runtime 角色） | 授权扫描归零；**103/103** 断言；P24–P29 出库→装箱→单据→物流/签收→售后→更正/异常闭环；F1/F2；G-24 delivered；RBAC grant/revoke 200；tier PATCH/告警更新；迁移 001–016（fresh 16 applied/重复 0 applied/006→016 10 applied+6 skipped/016 触发器）；016 备份加密+隔离恢复 **RTO 3.24s**（16 迁移/146 表/11 订单/113 审计/5 媒体）；既有套件 **141 tests**（`f7c8b5f`） | `ARCHITECT_RC_REVIEW.md` 09:24 终版；**Go 附残留/条件** |
| QA（`2dff901` 历史，07:23 报告） | 全量 81 项 **56 pass/25 skip/0 fail**（23.3m）；RC 栈 21/0/0；定向 20/8/0；clean 前端 66/5 文件、877 pass/27 skip；API 19/432；PG 24/226；15 迁移 restore-drill RTO 2.00s | **未更新到 `c63dcc7`**；`f7c8b5f` 全量 81 项未重跑 |
| QA（`f7c8b5f` 增量，进行中） | G-07 runtime API 部分通过（document-rules 200、correction create/approve/execute 201/200/200、幂等 replay、on_hand +1）；F1/F2 PG 覆盖；G-24 在 f7c8b5f 发现死信、c63dcc7 由 Architect 复验 delivered；UI spec 修 3 项后 **8 pass/1 fail**（P30 `export-overview-run` spec 假设错）→ 改用 `export-orders-run` 后当前 **2 pass/1 fail/3 skip**（P31/P35 strict-mode 断言） | QA 收尾；最终版为准 |
| Test Kit v2（07:33 定稿 + `f7c8b5f` 提交） | 02d118a 闭环：**`--verify` 48/48**、完整安装/幂等/无交易卸载/有交易拒绝 exit 4/retire/守卫 5 类 exit 3/生产禁用/0600 凭据 PASS；证据 17 文件；batch `TK2-20261216-269EAF` | **015/016 栈复跑/回填 pending** |
| CI | `0fc04f4` 8/8；`f7c8b5f` 运行中；**`c63dcc7` 待出** | 最终以 PR checks 为准 |
| 备份/恢复 | `backup-encrypted --verify` 通过；Architect 016 隔离恢复 **RTO 3.24s**；QA 15 迁移 RTO 2.00s（历史） | 异地/PITR 仍 Owner |
| 负载 | 本机 loopback 9,485 req/0 err、p95 77.5ms（2dff901）；**非目标 2vCPU/4GB** | AT48 FAIL |
| 安全 | `SECURITY_REVIEW.md` Conditional Go（阻断 0/开放高危 0；中残留 2 已接受；低 7；5 组未验证/Owner 门禁）；`f7c8b5f` security 65/65；G-07 后授权扫描归零（Architect） | 报告尚未更新到 `c63dcc7`（G-06 收尾） |

---

## 3. 仍待收敛（决定最终统计）

| 项 | 现状 | 责任/下一步 |
|---|---|---|
| QA 最终 E2E/AT 回填 | 报告仍 `2dff901` 版；`f7c8b5f` 全量 81 项未重跑；UI spec 2 pass/1 fail(spec)/3 skip；P31 单跑 pending | QA 在 `c63dcc7` 重建并回填；AT36/37 通过后改 PASS；P24–P39/A1–A6 行级评估升级 |
| TestKit 015/016 | 02d118a 闭环；015/016 复跑/回填 pending | TestKit + QA/Lead 复核 |
| `c63dcc7` CI | 未出结果 | Lead 确认 PR checks 8/8 |
| 安全复核 | `SECURITY_REVIEW` 尚未更新到 `c63dcc7` | SEC 确认/补充说明；R-2 SoD 交 Owner |
| Owner/Env 门禁 | AT39/40/45/46/47/48/49/50 未完成；真实模板/凭据/异地/服务器/真机/容量/试运行/发布 | Owner 逐项确认；生产 NO-GO 保持 |

---

## 4. 建议 Lead 最终汇报措辞

> "V1.0-RC1 候选 `c63dcc7`（`f7c8b5f` + roles 列授权 + G-24 payload 修复 + 文档；UI 同 `f7c8b5f`；迁移 001–016）完成内部工程收尾：**Architect 独立复核结论 Go（附残留/条件）**，真实 runtime 下 P24–P29 闭环、F1/F2、G-24 delivered、RBAC 角色权限、授权扫描归零、103/103、016 迁移与恢复（RTO 3.24s）均通过；Lead 本地 `f7c8b5f` 前端 958/API 432/PG 226/安全 65 全过，`c63dcc7` 增量 pricing/notifications 通过。验收统计（当前证据）：49 需求行 **4 COMPLETE / 44 PARTIAL / 0 NOT_STARTED / 1 BLOCKED_OWNER（P40）/ 0 FAILED**；AT 55 项 **47 PASS / 4 FAIL（AT36/37 pending QA 单跑、AT48、AT49）/ 4 NOT_RUN（AT39/40/47/50）/ 0 SKIP**。当前为 **CONDITIONAL GO（可提交 Owner RC 验收）**：待 QA 在 `c63dcc7` 最终 E2E/AT 回填、TestKit 015/016、`c63dcc7` CI 全绿与 Owner 门禁；**生产部署/正式发布/合并 main 仍 NO-GO**，仅 Owner 书面批准后另行决定；PR 保持 Draft。"

**不要写**：全部 COMPLETE/全部 AT PASS/生产就绪/TestKit 全部完成/CI 已全绿/真实通道或异地恢复或真机已验证/“G-07 待修”（已关）、AT26–31 曾 FAIL（已改判 PASS，注明 QA 浏览器补证 pending）、AT36/37 已 PASS（pending QA 单跑）。

---

## 5. 待更新触发点

| 触发 | 更新内容 | 负责 |
|---|---|---|
| QA 更新 `RC_TEST_REPORT`/`TEST_REPORT` 到 `c63dcc7`（全量 81、UI spec P31 单跑、G-07 浏览器深链、G-24 真实改底价、016 迁移/恢复） | AT36/37 改判；AT/行级最终统计；P24–P39/A1–A6 升级评估 | QA → PM |
| TestKit 015/016 复跑/回填 | A1/AT50/G-04 关闭 | TestKit/QA → PM |
| `c63dcc7` 远端 CI | A5/A6/G-01/G-16/AT49 收口 | Lead → PM |
| SEC 最终确认 | A3/G-06/R-2 | SEC → PM |
| Owner 门禁 | O-01–O-15、AT39/40/45/46/47/48/49/50 | OWNER → LEAD/PM |

**声明**：本汇总为 PM 验收口径整理；未执行新测试、未改源码/迁移/PR/GO_NO_GO；依据 `ARCHITECT_RC_REVIEW.md` 09:24、`GO_NO_GO.md` 09:05、Lead/QA 对齐消息、`TEST_KIT_V2_TEST_REPORT.md` 07:33、`RC_TEST_REPORT.md` 07:23 与提交历史；**QA 报告最终版为准**。
