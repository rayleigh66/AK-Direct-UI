# AOKING Direct V1.0 · 固定团队名册与招聘评测记录

更新：2026-12-15 · 维护：Engineering Director（Lead）
配套：[团队章程与 RACI](TEAM_CHARTER.md) · [产品 Backlog](PRODUCT_BACKLOG.md) · [验收矩阵](ACCEPTANCE_MATRIX.md) · [开发记录](../../DEVELOPMENT_STATUS.md)

本文件记录本轮 Agent Teams 的**固定编制、试岗（Calibration）任务、评分与授权范围**。评分用于决定写权限与后续任务分派，不用于替代 QA/Security 的独立验收。所有成员共享同一工作树与任务板，但写入按作用域互斥；集成文件只由 Lead 修改。

## 1. 编制与状态

| 角色 | Agent | 试岗/首轮任务 | 试岗评分（规格/工程/证据/可集成/协作） | 结论 | 当前授权 |
|---|---|---|---|---|---|
| Engineering Director | `lead` | 团队组建、P02.2 继承与测试修复、P37/P36 基线、集成与汇报 | —（不给自己评分） | 常设 | 集成文件、Git/PR、团队与发布决策 |
| 产品经理 | `pm-product` | task-1：Backlog + 验收矩阵 | 4.8 / 4.5 / 5.0 / 4.8 / 4.8（均 4.78） | **录用（常设）** | `docs/v1/PRODUCT_BACKLOG.md`、`ACCEPTANCE_MATRIX.md`；后续验收复核 |
| 架构师 | `architect` | task-2：架构 + 迁移 010–014 | 4.9 / 4.9 / 5.0 / 4.8 / 4.8（均 4.88） | **录用（常设）** | `docs/v1/V1_ARCHITECTURE.md`、迁移 010–014、`MIGRATIONS.md`、`ADR.md` |
| QA | `qa` | task-3：P02.2 隔离 Real 回归 + 测试栈 | 4.8 / 4.7 / 5.0 / 4.8 / 4.8（均 4.80） | **录用（常设）** | `tests/e2e-real`、`scripts/v1/qa-*`、`TEST_REPORT.md`、`TEST_ENV.md` |
| UI/UX | `ui-ux` | task-4：P02.2 审计 + V1 设计规范 | 4.6 / 4.4 / 4.8 / 4.6 / 4.7（均 4.62） | **录用（常设）** | `docs/v1/UI_UX_V1.md`、`src/i18n/**`、客户视图（task-15） |
| 安全审核 | `security` | task-5：威胁模型 + 基线审核 | 4.8 / 4.8 / 5.0 / 4.9 / 4.9（均 4.88） | **录用（常设）** | `docs/v1/SECURITY_THREAT_MODEL.md`、独立复核/负向测试 |
| 后端（产品/商业） | `backend-core` | task-6：P15 定价引擎纯函数；task-9/11 进行中 | 4.9 / 4.9 / 5.0 / 4.8 / 4.8（均 4.88） | **录用（常设）** | `pricing/**`、`catalog/**`、`inventory/**`、`productImports/**`、定价集成 |
| 后端（安全/财务/履约） | `backend-ops` | task-7：P09 安全原语；task-10 进行中 | 4.9 / 4.9 / 5.0 / 4.9 / 4.9（均 4.92） | **录用（常设）** | `security/**`、`auth/**`、`admin/**`、`companies/**`、`orders/*`、财务/履约域 |
| 后端（通知/经营/运维） | `backend-intel` | task-8：外发安全/outbox 原语；task-12 进行中 | 4.7 / 4.7 / 4.9 / 4.7 / 4.7（均 4.74，阶段复核） | 录用（继续复核） | `notifications/**`、`intelligence/**`、`workers/**`、经营/运维脚本 |
| 前端（管理端产品/商业） | `frontend-admin` | task-13：P03–P08 UI + 统一 Drawer | 进行中 | 录用（待复核） | `src/real/components/v1/**`、`views/v1Admin/**`、既有产品/库存/导入/订单视图 |
| 前端（安全/财务/履约/经营） | `frontend-ops` | task-14：P09–P11/P16 UI + 共享组件 | 进行中 | 录用（待复核） | `src/real/views/v1Ops/**`、`components/v1Ops/**`、`RealAuthGate`/`auth/api`、后续财务/履约/经营 UI |

> 说明：2026-12-15 的“报名/试岗”均使用真实项目任务，不设虚拟题。试岗产物直接进入交付物；未达门槛的角色不获得共享文件写权限。前端两人为固定编制内的领域分工，不按任务临时换人。

## 2. 评分标准（1–5）

| 维度 | 5 分表现 | 2 分及以下表现 |
|---|---|---|
| 规格忠实度 | 逐条对齐冻结规则/任务表；明确区分代码完成、自动测试、Owner UAT、生产门禁 | 把文档/预览/Mock 当完成；遗漏关键规则或自行新增业务授权 |
| 工程正确性 | 事务/权限/幂等/并发/迁移安全；边界与回滚可验证；接口契约清晰 | 只写主路径；忽略权限/租户/并发/失败回滚；迁移破坏旧数据 |
| 证据质量 | 实际命令、结果、失败/skip 与 SHA 明确；不虚报 | 只写“应通过”；隐藏失败/跳过；环境与数据不可复现 |
| 可集成性 | 写作用域清晰；命名/契约与既有代码一致；不破坏旧测试 | 越界修改共享文件；契约漂移；把冲突留给别人 |
| 协作与风险上报 | 主动暴露依赖/冲突/LEGACY/门禁，给可执行下一步 | 沉默阻塞；绕过 Lead 直接改共享文件；隐藏风险 |

**录用门槛**：平均 ≥4.0，且证据质量、安全边界无单项 ≤2。评分 ≥4.5 且无阻断项者可获得其领域完整写权限；4.0–4.4 者先给窄作用域并在下一里程碑复核。

## 3. 已完成的试岗评测（摘要）

### 3.1 PM（task-1）
- 产物：`PRODUCT_BACKLOG.md`（1356 行，P02.2 + P03–P40 全任务节、Wave 0–6、Top 12 风险、16 项 Owner 门禁、13 项架构校验点）、`ACCEPTANCE_MATRIX.md`（397 行，95 条规则、AT01–AT50、5 专项、P02.2 G1–G12、门禁台账）。
- 证据：明确标注“文档未运行新测试、通过均为既有记录”；列出 5 个架构契约需确认项；未触碰源码。
- 结论：录用。后续用于阶段出口复核与矩阵更新。

### 3.2 UI/UX（task-4）
- 产物：`UI_UX_V1.md`（2607 行，P02.2 页面×语言矩阵、P0/P1 缺陷行号、5 项可直接修复、V1 设计系统/14 组导航/组件 props、P03–P38 页面规格、DoD/测试清单）。
- 证据：仅只读核对 + `customerLanguage.test.ts` 6 passed；明确未执行完整 Real E2E/真机；识别对比度与 Drawer/焦点问题。
- 结论：录用。task-15 负责 P02.2 资源/错误映射与客户可见文案修复；后续做 UI/四语言复核。

### 3.3 Security（task-5）
- 产物：`SECURITY_THREAT_MODEL.md`（899 行；5 阻断 + 4 高 + 5 中 + 1 低；逐条代码/行号/探针；P09/P33/P34/P35/P36/P37 准入条件与 TC 矩阵；10 条安全不变量；最低安全测试集）。
- 关键发现：2FA/step-up 缺失、内部 idle 2h 且轮询续期、备份未加密/异地/小时级、审计归档缺失、生产 fail-closed 不完整；另有 TRUST_PROXY、CSRF 双提交、CSP、runtime 角色断言、SoD 等。
- 证据：只读探针（未改源码/未写库），区分既有有效控制与缺口；指出 WIP 未闭环项。
- 结论：录用。Lead 已吸收其发现到 P09/P36/P37 任务与 preflight；后续独立复核 P09 与 RC。

### 3.4 backend-core（task-6，P15 引擎预热）
- 产物：`pricing/engine.ts`（整数分 + BigInt 有理数，单次 HALF_UP；叠加/上限/底价/例外/阻断）、`pricingEngine.test.ts` 81 项、`PRICING_ENGINE.md` 决策文档。
- 证据：`api:lint` 通过；`api:test` 14 文件 268 通过；明确未运行 DB 集成/未提交；列清导出 API 与 LEGACY 处理。
- 结论：录用。继续 task-9（P03–P08）与 task-11（P12–P17）。

### 3.5 backend-ops（task-7，P09 安全原语预热）
- 产物：`security/{keys,mfaSecret,totp,recoveryCodes,stepUp,index}.ts` + 5 个测试文件 65 用例；按 011 对齐恢复码 HMAC/16 位 80bit、签名 step-up 令牌、HKDF 子密钥。
- 证据：实际测试结果与 `SECURITY_ENCRYPTION_KEY` 约定；主动提出无 bypass 的真实 2FA + 旧夹具适配方案，并列出需要 Lead 裁决/配合的 5 点（已裁决）。
- 结论：录用。继续 task-10（P09–P11）与后续 P18–P29。

### 3.6 architect（task-2）
- 产物：`V1_ARCHITECTURE.md`（1164 行，§0–§15，覆盖权限矩阵、API 路由、96 张新表、状态机/33 条不变量、价格/财务/履约/安全、provision 列级授权清单）、迁移 010–014、`MIGRATIONS.md`、`ADR.md`。
- 证据：隔离 PG 16.4 全新库 001–014 顺序执行 + 幂等；函数级场景（dispatch/reverse/release/correction/after-sales）逐步验证；provision 授权 SQL 独立角色实测；主动发现并修正 010–014 的前向引用与 provision 5 类故障/越权点；明确未执行 api:test/DB 集成/Real E2E。
- 结论：录用。后续用于后端实现审核与集成把关。

### 3.7 QA（task-3）
- 产物：隔离 Real 栈 `akdv1-p022-qa`（18090/55490）与破坏性测试库（55491），`TEST_ENV.md`，P02.2 真实浏览器规格与 `TEST_REPORT.md` 追加章节。
- 证据：全量 49 项（40 通过 + 9 视口跳过 + 0 非预期失败，10 行为 `test.fail` 预期失败）；真实验证账户语言持久化/隔离、预览不写偏好/购物车、购物车/订单状态保留；如实列出 5 个缺陷与 7 项未浏览器复现缺口；未触碰 8087/8088/18889/55489。发现 010 授权后的旧断言并交回实现者，不掩盖失败。
- 结论：录用。后续负责 P03–P40 回归、P09 2FA E2E 适配与 RC 验收。

### 3.8 backend-intel（task-8 阶段复核）
- 产物：`notifications/{security,messages,outboxPolicy}.ts` + 219 项单测；`api:test` 阶段 393 通过（当时含 WIP）。
- 证据：与 014 模板/状态/错误枚举对齐；明确未发送真实消息、未运行 DB 集成；主动提出契约/语言/授权问题并给出答案。
- 结论：继续录用；task-12/task-16 完成后复核。

### 3.9 其余成员
- frontend-admin、frontend-ops、backend-finance、frontend-finance 的试岗/阶段交付在完成后由 Lead 按同一标准补记；若发现证据失实、越权修改共享文件或安全阻断问题，将暂停相关写权限并重做试岗。
- Lead 初步观察：架构师迁移与评估、QA 隔离纪律、Security 负向发现质量较高；后续重点复核前后端契约一致性与测试真实性。

## 4. 持续评测与调整

- 每个里程碑（4B-06/07/08A/08B/09/RC）后，由 Lead + QA + Security 复核成员交付：是否按任务验收、测试是否真实、是否越界、是否遗留阻断项；结果追加到本文件。
- 连续两轮出现严重失实、越权修改共享文件、弱化测试或安全阻断未上报者，暂停写权限并重做试岗；任务由 Lead 重新分配。
- 固定角色的领域知识不因任务切换而丢失；后续阶段复用同一组 Agent，必要时仅增加窄作用域临时协作者（如 UAT 脚本）。

## 5. 里程碑复核（2026-12-15 集成后）

| 成员 | 交付/证据 | 结论 |
|---|---|---|
| `backend-core` | task-6/9/11；892 行 catalogV1/pricingV1 等；旧 4B 回归保持；主动列明 P15 接线/P13 自动升降级/P17 未完成并接受收口 | 录用；P12–P15 为部分完成，按诚信上报 |
| `backend-ops` | task-7/10/11 与 P24–P29 进行中；p09 11/11、p10 3/3、p11 2/2；真实 TOTP 夹具；修复 step-up 参数调包缺陷 | 录用；P24–P29 未落盘为当前最大缺口 |
| `backend-finance` | task-17；15 文件财务域、finance 13/13、发现并推动修复 step-up 参数调包；明确超付/手续费 LEGACY 默认与未联验项 | 录用；财务域证据质量高 |
| `backend-intel` | task-8/12/16/21；P16 集成 13/13、通知单测 245、渠道加密/SSRF/生产禁用、analytics/ops 部分、归档/探活脚本；如实列未完成 | 录用；P30/P32/P35/P38 部分 |
| `frontend-admin` | task-13/20/22；P03–P08 UI、统一 Drawer、四语言 helper 接入、729+ 测试；定价 UI 进行中；未越界 RealWorkspace | 录用；P12–P15 UI 待最终交付 |
| `frontend-ops` | task-14；MFA 登录/绑定/恢复、安全中心/团队/客户申请/删除/通知/工作台、CustomerNotifications；47 测试；修复 deepLink 缺陷 | 录用；高质量 |
| `frontend-finance` | task-18；财务/履约/售后/客户面板、778 tests、客户 scope 隔离测试、与财务后端对齐；履约后端未落盘故部分功能待联调 | 录用；待 P24–P29 联调 |
| `ui-ux` | task-15；346 键/错误映射/枚举/历史/预览语言；28+11 测试；如实列长尾缺口 | 录用；后续 UI 复核 |
| `qa` | task-3/19；隔离栈、P02.2 49 项实测、真实 2FA E2E/UAT 脚本、P08 新发布条件适配；未重建前如实标未运行 | 录用；新栈结果以最终回报为准 |
| `security` | task-5；121KB 威胁模型、5 阻断+4 高发现、探针；task-23 复核进行中 | 录用；独立复核结论待回填 |

> 说明：本轮在有限时间内优先交付安全/资金/库存/权限核心与真实证据；任何未完成项已在 `IMPLEMENTATION_STATUS.md`、`PR_READINESS.md`、PR 正文中显式列出，不以 commit 数或单测数替代上线成熟度。


## 6. RC1 收尾里程碑（2026-12-16）

| 角色/成员 | RC1 关键交付 | 复核/结论 |
|---|---|---|
| Lead | 集成/修复 G-07、F1/F2、G-24、P23 导出、路由顺序、UI 挂载、CI、Draft PR、RC/GO-NO-GO 文档 | 协调 + 最终负责；未合并/未部署/未发布 |
| PM (`pm-product`) | `ACCEPTANCE_MATRIX`（49 行×14 列 + AT55）、`ACCEPTANCE_RC_SUMMARY`、`PRODUCT_GAP_REGISTER`；G-07/G-24 上报 | 基线 `2dff901` 最终版；`f7c8b5f` 复验后更新 |
| Architect | `ARCHITECT_RC_REVIEW`、runtime 授权扫描/RC-01..09、F1/F2、8089→8090/备份/RC 文档修订 | 初版 No-Go；`f7c8b5f` 修复后复验 |
| QA | 2dff901 全量 81 项 56/25/0、RC 21/21、恢复演练 2.00s、AT 报告；G-07 独立复核 | `f7c8b5f` 16 迁移复验中 |
| Security | 015、审计脱敏、CSRF/413、runtime guard、preflight、P11/P15/P24–P35 复核 | Conditional Go；阻断 0/开放高危 0；中残留 2 |
| Backend-core | P15 全链路/BELOW_FLOOR/P13 生命周期/P11 proxy + tests | 11 files/120 pass；已并入 `3ec8c35`/`be65b07` |
| Backend-ops | P26 PDF/模板/报关、P28 售后通知/超期、P29 异常/损失/并发、P25 装箱 | p24/p28/p29 回归通过；G-07 runtime 已修 |
| Backend-intel | P30/P31/P32/P35 后端、P33/P34 适配器/告警、P38 负载 | p30P35 8/8、notifications 13/13 |
| Backend-finance | P23 runtime 验证、F1/F2/F3 发现、P13/P11 交叉复核 | `FINANCE_RC_VERIFICATION`；F1/F2 已修 |
| Frontend-admin | P15/P11 订单/审批/代操作 UI、定价工作台对齐 | 877/958 tests；4B E2E 兼容 |
| Frontend-ops | P30/P31/P32/P35 UI + security overview + 测试 | 50 tests；UI 已挂载；QA E2E 中 |
| Frontend-finance | P26 PDF/异常/逾期/导出 UI + 客户面板 | 89 tests；全量 958 pass |
| UI/UX | 四语言、P02.2 收尾、客户有效价/等级面板、滚动修复 | 89 customer tests；滚动回归已关闭 |
| Test Kit 工程师 | Test Kit v2（10 产品/71 图/13 账户/场景/安装卸载/守卫） + 报告 | 014 实测 48/48；015/016 复测中 |
