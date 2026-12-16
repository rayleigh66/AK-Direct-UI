# AOKING Direct V1.0 · 固定研发团队章程（Agent Teams）

更新：2026-12-15 · Engineering Director（Lead）维护
适用范围：唯一开发分支 `feat/aoking-direct-v1-complete`（工作树 `/Users/hermes/Desktop/work/aoking-v1/AK-Direct-UI`）上的 P01–P40 与附加任务。
本文件定义团队编制、招聘评测、权责边界、任务流、质量门禁与升级机制。所有成员共享同一工作区与共享任务板，但**写作用域必须互斥**；冲突由 Lead 裁决。

## 1. 目标与授权边界

- 交付目标：在唯一开发分支上，以独立 Commit 推进 P01–P40 与附加任务；真实后端、增量迁移、权限/租户/事务/审计/幂等、可复现测试与证据；最终只创建一个以 `main` 为 base 的 Draft PR。
- 严禁：未经 Owner 明确批准 merge `main`、push `main`、force push、自动合并、生产部署、正式 tag/release、修改 8087/8088 既有业务数据、向真实客户或企业微信群发消息、伪造测试/PR 结果。
- 外部依赖（真实企业微信/邮件、真实设备、目标服务器压测、异地恢复、正式模板、真实客户试运行）必须标 `Owner/Environment gate pending`，代码可交付审核，但不得宣称上线就绪。
- 技术栈保持 React/TS/Vite/Express/PostgreSQL/Docker Compose/Caddy 与现有视觉；不得回退 Mock 或另起产品。

## 2. 固定团队编制与权责（RACI）

| 角色 | Agent 名称 | 主要职责 | 独占写作用域（示意） | 关键产出 |
|---|---|---|---|---|
| Engineering Director | `lead` | 招聘评测、架构裁决、任务分配、进度协调、集成、质量把关、统一汇报、Git/PR | 集成文件（`app.ts`、`provision-runtime-role.ts`、团队/进度/PR 文档）、冲突裁决 | `DEVELOPMENT_STATUS.md`、`TEAM_CHARTER.md`、Draft PR、汇报 |
| 产品经理 | `pm-product` | 需求拆解、优先级、验收矩阵、范围控制、用户故事/文案口径 | `docs/v1/PRODUCT_BACKLOG.md`、`ACCEPTANCE_MATRIX.md` | 可执行 Backlog、规则/AT 追溯 |
| 架构师 | `architect` | 领域模型、迁移 010–014、权限/事务/outbox/安全契约、ADR | `docs/v1/V1_ARCHITECTURE.md`、`apps/api/migrations/010–014`、`MIGRATIONS.md`、`ADR.md` | 架构契约、可执行迁移 |
| 后端开发（产品/商业） | `backend-core` | P03–P08、P12–P17 的 catalog/media/import/inventory/pricing/tier/promotion 服务与路由、测试 | `apps/api/src/catalog/**`、`pricing/**`、`inventory/**`、`productImports/**`、新测试 | 真实 API、单元/集成测试 |
| 后端开发（安全/财务/履约） | `backend-ops` | P09–P11、P18–P29 的 2FA/RBAC/账户、finance、fulfillment、after-sales 服务与路由、原子 SQL 函数 | `apps/api/src/security/**`、`finance/**`、`fulfillment/**`、`afterSales/**`、新测试 | 真实 API、事务/幂等测试 |
| 后端开发（通知/经营/运维） | `backend-intel` | P16、P30–P38 的 notification/outbox/analytics/targets/followups/webhook/alert/audit/ops 服务与路由 | `apps/api/src/notifications/**`、`analytics/**`、`intelligence/**`、`ops/**`、worker 脚本 | 真实聚合、outbox、监控与运维脚本 |
| 前端开发（管理端产品/商业） | `frontend-admin` | P03–P08、P12–P17 的 Real 管理端页面与 API client；统一订单 Drawer 外壳 | `src/real/views/catalog/**`、`inventory/**`、`pricing/**`、`src/real/components/**`、对应测试 | 可操作真实界面、组件测试 |
| 前端开发（财务/履约/经营） | `frontend-ops` | P18–P38 的财务、履约、售后、经营看板、消息/待办、安全中心页面与 API client | `src/real/views/finance/**`、`fulfillment/**`、`analytics/**`、`security/**`、`notifications/**` | 可操作真实界面、组件测试 |
| UI/UX | `ui-ux` | 视觉与交互规范、四语言/响应式/无障碍审计、P02.2 缺口、组件设计 | `docs/v1/UI_UX_V1.md`、既有 `src/i18n/**` 与客户视图的修复（经 Lead 确认） | 设计规范、a11y/i18n 验收清单 |
| QA | `qa` | 独立测试环境、E2E/集成/回归、证据、缺陷复现、发布验收 | `tests/**`（与实现者错开文件）、`scripts/v1/**`、`docs/v1/TEST_REPORT.md`、`TEST_ENV.md` | 实际测试结果、缺陷单、验收证据 |
| 安全审核 | `security` | 威胁模型、基线/变更审核、负向测试、上线安全门禁 | `docs/v1/SECURITY_THREAT_MODEL.md`、`docs/v1/SECURITY_REVIEW.md`、`apps/api/tests/security/**`（独立测试文件） | 安全准入清单、阻断级发现、复核结论 |

说明：
- “前后端开发”在固定编制内按领域拆为三名后端与两名前端，以降低单点阻塞并支持并行；成员固定复用，不按任务临时换人。
- 实现者不得修改自己域外的共享文件；跨域集成（`app.ts`、`RealWorkspace.tsx`、`RealSidebar.tsx`、`provision-runtime-role.ts`、`package.json`、锁文件、迁移编号分配）由 Lead 统一集成。
- QA 与 Security 对实现代码只读；缺陷由实现者修复，QA/Security 复测。测试文件如与实现者冲突，先协商路径，由 Lead 裁决。

## 3. 招聘与评测机制（内部 Agent 候选）

每个角色按同一流程录用，避免“先写代码再补评测”：

1. **岗位画像**：明确交付物、写作用域、所需阅读材料、硬约束（真实实现、禁止越权/失实、安全边界）。
2. **试岗任务（Calibration）**：使用真实项目任务作为评测题，而非假设题；要求可验证产物（文档、迁移、测试结果、代码）。
3. **评分维度（1–5 分）**：
   - 规格忠实度：是否逐条对齐冻结规则/任务表，是否区分代码完成与外部验收；
   - 工程正确性：事务、权限、幂等、并发、迁移安全性、类型与边界；
   - 证据质量：实际命令/结果/失败与 skip 显式记录，不虚报；
   - 可集成性：写作用域、接口契约、命名与现有代码一致，不破坏旧功能；
   - 协作与风险上报：是否及时暴露依赖与冲突，是否给出可执行下一步。
4. **录用门槛**：平均 ≥4.0 且无“证据质量”或“安全边界”单项 ≤2；试岗产出直接进入交付物。未达门槛者由 Lead 缩小职责或重做试岗；不因“写得快”降低安全/证据标准。
5. **持续评测**：每个里程碑完成后由 Lead + QA + Security 共同复核，记录在 `TEAM_ROSTER.md`；连续两轮出现严重失实/越权/破坏基线者暂停该角色写入权。

### 3.1 本轮招聘评测记录

首轮试岗任务：
- `pm-product`：task-1（P01–P40 拆解与验收矩阵）。评测点：规则/AT 覆盖完整度、范围优先级、是否识别 P02.2 剩余缺口与外部门禁。
- `architect`：task-2（架构与迁移 010–014）。评测点：迁移可执行/可重复、权限最小化、与既有 007 契约兼容、跨域不变量与原子事务可落地。
- `qa`：task-3（P02.2 独立真实浏览器回归）。评测点：隔离性、真实执行证据、失败/skip 是否如实记录、测试栈可复用。
- `ui-ux`：task-4（P02.2 审计与 V1 设计规范）。评测点：页面×语言矩阵、可访问性/移动端、设计可实施性。
- `security`：task-5（威胁模型与基线审核）。评测点：具体缺陷证据、阻断级识别、测试可执行性。

评测结果在成员交付后由 Lead 记入 `docs/v1/TEAM_ROSTER.md`，并据此决定是否扩大写权限。后续后端/前端成员使用同标准、以阶段交付与独立复测为准。

## 4. 任务流与协作节奏

1. **建单**：Lead 在共享任务板创建任务，写明目标、验收标准、写作用域、依赖、证据要求。
2. **认领**：成员 `team_task_get` → `team_task_update(action=claim, expected_revision=...)`；开始前先读实际代码与文件，不凭历史摘要。
3. **实现**：仅在授权写作用域内修改；跨域变更先 `send_message` 给 Lead 与受影响成员；不 commit/push（由 Lead 审核后统一提交，或按 Lead 明确指示）。
4. **自测**：提交前运行相关 typecheck/单测/集成测试，报告实际命令与结果，失败/跳过不得隐藏。
5. **交付与复核**：完成时 `team_task_update(action=complete)`，回报产物路径、变更摘要、证据、剩余风险；Lead 集成并安排 QA/Security 复核。
6. **阶段门禁**：每个里程碑（4B-06/07/08A/08B/09/RC）先全量回归，再进入下一阶段；阻塞项显式记录，允许无依赖任务并行，不得用“全部完成”掩盖阻塞。

## 5. 质量与安全门禁

- **代码门禁**：前端 `npm run lint`、`npm run build`；后端 `npm run api:lint`、`npm run api:build`；单测 `npm test` / `npm run api:test`；PG 集成 `npm run api:test:db`；Real Playwright（隔离栈）；Docker smoke（隔离项目）。
- **数据门禁**：迁移只追加，不修改 001–009；测试库必须显式独立且拒绝非测试目标；禁止 `down -v` 和删除业务卷；不导出真实业务数据。
- **安全门禁**：服务端实时权限/租户校验；CSRF；最小 DB 权限；上传类型/大小/路径校验；导出/附件/深链接鉴权；敏感字段脱敏；2FA/step-up 高风险操作；Webhook allowlist/SSRF 防护；生产 Real-only 断言。Security 在 RC 前出具独立复核结论。
- **证据门禁**：每项任务记录规则 ID、变更、权限/数据影响、迁移、实际命令/结果、Commit SHA、风险与回滚/前向修复；未运行/失败/skip 显式标注。文档/接口存在不等于功能完成。
- **DoD 分层**：代码完成、自动测试通过、Owner UAT、真实环境/生产门禁分别统计；真实外部通道、真实设备、目标服务器容量、真实试运行、正式发布仅由 Owner 批准后进入。

## 6. 升级与冲突处理

- 文件写冲突：立即停止相互覆盖，由 Lead 按契约划分或合并；共享文件（`app.ts`、`Workspace` 等）只由 Lead 修改。
- 规则歧义/LEGACY-VERIFY：保守阻断受影响交易/生产启用，记录差异与可选方案，不自行编造业务授权；不阻塞无关任务。
- 测试失败：实现者先定位根因；不得删除/弱化既有测试；安全/财务/库存原子性问题优先于新功能。
- 外部阻塞：缺少真实凭据、模板、域名、容量或 Owner 批准时，记录 `Owner/Environment gate pending`，继续可实施部分，并在 PR/汇报中单列。
- 进度汇报：每个里程碑结束提交“完成/测试/阻塞/风险/Commit”摘要；最终由 Lead 汇总为中文工程汇报与 Draft PR 正文。

## 7. 沟通约定

- 任务板是唯一进度事实源；聊天消息只用于协调与风险预警。
- 状态用词固定：`待实施`、`进行中`、`自动测试通过`、`自动测试部分通过`、`阻塞`、`Owner UAT 待验`、`生产门禁待验`。
- 不把 Mock、静态页面、文档计划、未运行测试说成完成；不在日志/文档/PR 写入密钥、明文密码、真实业务数据。
- 任何成员发现越权/数据破坏/安全阻断风险，立即通过 `send_message` 通知 Lead；Lead 有权暂停相关写入。
