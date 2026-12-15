# AOKING Direct V1.0 · UI/UX 设计规范与 P02.2 审计（UI_UX_V1）

| 项目 | 内容 |
|---|---|
| 文档 | `docs/v1/UI_UX_V1.md`（本文档为 UI/UX 唯一交付物；不修改 `src/**`） |
| 分支 / 基线 | `feat/aoking-direct-v1-complete` · 编写时 HEAD `6ee3c81`（P02.2 继承提交 `9174d31`） |
| 角色 / 任务 | 固定 UI/UX 设计师 · 共享任务 `task-4` |
| 审计对象 | `src/i18n/customerMessages.ts`（237 键）、`customerLanguage.tsx`、`src/auth/RealAuthGate.tsx`、`src/real/RealWorkspace.tsx`、`RealSidebar.tsx`、`RealTopbar.tsx`、`internalLanguage.tsx`、`src/real/views/`（CustomerCatalogView、ProductGallery、CartView、OrdersView、AccountSettingsView、CataloguePreviewView、AdminCatalogView、InventoryView、ImportView、AdminCustomersView、ApprovalsView、SetupView、TierPreviewView、WarehouseInventoryView）、`src/real/components/`、`src/components/ui/`、`src/index.css`、`docs/ui-review/**` |
| 依据 | 交接包 `spec/01`（R02–R09、R09-S02）、`spec/02`（U01–U15、第 4/5/6/7/8/9/10/12 节）、`spec/03`（AT01–AT50、AT-UX-01、AT-I18N-01/02/03）；`docs/v1/PRODUCT_BACKLOG.md`（P02.2 收口、P03–P40）；`docs/ui-review/ROUND2_UI_UX.md`、`MOBILE_CUSTOMER_UX.md`、`INTERNAL_OPERATIONS.md` |
| 证据口径 | 本文是**设计与审计文档**，不是测试通过报告。审计结论来自逐行静态核对、现有截图/Playwright 断言、以及本次实际运行的前端 i18n 单测：`npx vitest run tests/customerLanguage.test.ts` → **6 passed**（2026-12-15）。QA 的隔离 Real 浏览器/DB 回归（task-3）独立进行，结论以其 `docs/v1/TEST_REPORT.md` 为准。 |
| 状态词 | 完整 / 部分 / 未实现 / 未验证；缺陷级别 **P0**=验收门禁（违反冻结规则或客户可见错误）、**P1**=高影响体验/无障碍/合规风险、**P2**=一致性/打磨。 |

> **给实现者的用法**：§2 是 P02.2 缺陷清单与修复包；§3 是 V1 所有页面的统一设计系统与信息架构；§4 给出可复用/需新增组件与 props 草案；§5 是 P03–P38 页面地图；§6 是逐任务页面规格（目标/区块/权限/错误/文案/移动/验收）；§7 是每个前端任务的 DoD；附录 A–D 是术语表、状态映射、文案示例与证据行号。

---

## 目录

- [0. 结论摘要](#0-结论摘要)
- [1. 审计范围、方法与基线](#1-审计范围方法与基线)
- [2. P02.2 审计](#2-p022-审计)
  - [2.1 四语言覆盖矩阵（页面 × 语言）](#21-四语言覆盖矩阵页面--语言)
  - [2.2 缺陷登记（按严重度，文件:行）](#22-缺陷登记按严重度文件行)
  - [2.3 裸 key / 未翻译 / 硬编码英文 / 内部中文泄漏风险](#23-裸-key--未翻译--硬编码英文--内部中文泄漏风险)
  - [2.4 账户偏好与预览只读审计](#24-账户偏好与预览只读审计)
  - [2.5 日期、金额、国家、状态、单位、时区](#25-日期金额国家状态单位时区)
  - [2.6 RTL 与 bidi 结论](#26-rtl-与-bidi-结论)
  - [2.7 无障碍与移动端审计](#27-无障碍与移动端审计)
  - [2.8 现有自动化证据与缺口](#28-现有自动化证据与缺口)
  - [2.9 可直接实施的 5 项高优先级修复](#29-可直接实施的-5-项高优先级修复)
- [3. V1 设计系统与信息架构](#3-v1-设计系统与信息架构)
- [4. 组件复用与新增组件 props 草案](#4-组件复用与新增组件-props-草案)
- [5. P03–P38 页面地图](#5-p03p38-页面地图)
- [6. P03–P38 重点页面详细设计](#6-p03p38-重点页面详细设计)
- [7. 交付、验收与评审流程](#7-交付验收与评审流程)
- [8. 待确认事项与外部依赖](#8-待确认事项与外部依赖)
- [附录 A：客户四语言术语表（草案）](#附录-a客户四语言术语表草案)
- [附录 B：状态/枚举 → 标签/色调映射（草案）](#附录-b状态枚举--标签色调映射草案)
- [附录 C：关键文案示例（中英 / 四语言）](#附录-c关键文案示例中英--四语言)
- [附录 D：P02.2 证据行号索引](#附录-dp022-证据行号索引)

---

## 0. 结论摘要

**一句话结论**：P02.2 的四语言“骨架”是正确且可保留的（英文原文作 key + 缺失回退英文、账户级偏好 + `expectedAccountId` 前置、预览本地语言 provider + 只读守卫、237 键 × 4 语言无空值、日期/国家/金额工具函数方向正确），但**客户可见界面仍存在成片英文/原始枚举残留，错误文案未按错误码映射，内部多处弹窗与上传控件不满足键盘/焦点/对比度要求**。现状**不满足** AT-I18N-01/02/03 与 R09-S02 的“完整四语言客户界面”，应在 4B-06 出口前完成 §2.9 的 5 个修复包（预计 1–2 个前端工作日 + 词典/测试同步），并随 P03–P38 新页面从第一天执行 §3 的 i18n/组件/验收契约。

### 0.1 关键判断

1. **结构安全，内容未收口**：`customerText` 以英文原文为 key，未命中时回退英文原文，**不会出现裸 key/undefined**；但“回退英文”把大量未接线内容合法地留在了中文/西语/法语界面里。缺键、硬编码、原始枚举、服务端英文是四类不同根因，必须分别治理（§2.3）。
2. **最严重的客户问题集中在订单详情与购物车**：订单详情直出 `ACCEPTED / APPROVED / SUBMITTED / PLAN_ACCEPTED / EXPIRED` 等原始枚举与英文历史；购物车/订单只显示 `productTitleEn / colorNameEn`，中文商品数据在 `zh-CN` 被丢弃；购物车条目的 `issues` 与服务端错误是英文直出。
3. **“首次登录语言偏好被重置”是真实规则缺口**：登录页选择 `es/fr/zh-CN` 后，新账户 `preferredLocale=null` 会在登录成功瞬间回退 `en`（`RealAuthGate.tsx:37,88-90`），使“登录前设备偏好”形同虚设。建议 `user.preferredLocale ?? loginLocale`，仅在用户显式切换时写账户。
4. **客户订单详情仍堆在列表底部**（`OrdersView.tsx:725-803`、`:1598-1607`），与 U01“不把详情放列表底部”冲突；长列表/手机上点击后无可见反馈。应在 P08 统一切到 `SideDrawer`（保留 `data-testid="order-detail"`），并同步 QA 断言。
5. **无障碍：现有 `SideDrawer` 与 `InventoryRegistrationDialog` 是可复制的正例**（焦点圈闭、Esc、滚动锁、焦点恢复、减动效）；但 `CartView` 确认弹窗、`AdminCatalogView` 影响弹窗、`AdminCustomersView` 临时凭据/影响弹窗都只加了 `role="dialog"`，没有焦点圈闭/Esc/初始焦点/`aria-labelledby`/滚动锁。另有 4 个搜索框无可见/程序化标签、2 个隐藏 `input[type=file]` 不可键盘到达。
6. **对比度是系统级问题**：品牌橙 `#ff681e` 白底 **2.90:1**、白字橙底 **2.90:1**、`text-slate-400` 白底 **2.56:1**、`bg-emerald-600` 白字 **3.77:1**，均低于 WCAG AA（正文 4.5:1 / 大字号与非文本 3:1）。保留橙/黑/白视觉的前提下，**橙色只做填充与装饰，正文/链接改用 `--orange-deep #c24400`（5.10:1），橙色主按钮用墨色字（6.31:1，现有 `.fo-btn-primary` 已如此）**即可达标。
7. **内部管理端（中/英）**：`Localized` 树遍历 + 双语 `t(en,zh)` 的混合方案在现有 7 个页面有 E2E 覆盖，但**不适合作为 P03–P38 的默认方案**（动态串、用户数据误译、缺词条时中文泄漏、无法静态守卫）。新页面统一 `useInternalLanguage().t(en, zh)` 或 `text()` 显式文案；`Localized` 仅保留给既有页面，不新增使用。
8. **信息架构**：在保留现有关键 `data-testid`、页面标题与默认落点（admin→Products、sales/manager→Orders）的前提下，把导航扩为 14 组（工作台 + 用户指定的 13 组）；现有 key（`products / inventory / import / customers / orders / approvals / tiers / preview / setup / account`）全部保留并归入新分组；新页面使用新 key；**默认落点切换只在 P16/P31 工作台落地后由 Lead+QA 决策**，避免提前破坏 `real-admin-shell.spec.ts`。
9. **P03–P38 的共同约束**：每个新页面必须在 PR 内同时交付：四语言（客户）/中英（内部）文案、权限门（UI 隐藏 + 服务端拒绝的双层提示）、服务端错误码映射、空态/无结果/无权限/加载/冲突五态、移动端策略（390/768/1440）、a11y 清单、以及四语言或状态映射测试。没有这些不得标记“完成”。
10. **预览只读**：当前预览只读保护有效（GET-only + `preview` 守卫 + 本地语言 state + 不写客户偏好）；但预览语言每次重选企业会回到 `en`、预览只覆盖目录、未接入等级/促销价格（现有橙色横幅已如实说明）。P13/P15 后必须让预览显示真实等级/促销价，或明确标注“参考价”，不得展示与客户实际不一致的价格。

### 0.2 P02.2 可直接实施的 5 项高优先级修复（详见 §2.9）

| # | 修复包 | 级别 | 主要文件 | 验收 |
|---|---|---|---|---|
| F1 | 客户订单/列表四语言补全：原始枚举→词典、历史事件→四语言、`updated`/方案提示/`/ pc`/运输方式/硬编码标题、取消原因 | P0 | `src/real/views/OrdersView.tsx`、`src/i18n/customerMessages.ts` | 四语言下订单列表/详情无原始枚举与英文硬编码；缺键扫描为 0 |
| F2 | 客户商品数据与购物车文案：`productTitle/colorName` 按 locale 回退；cart `issues` 按已知文案映射；`In cart:`、`PCS available`、PCS 单位、帮助说明、`PENDING_CONFIRMATION` 术语 | P0 | `CartView.tsx`、`CustomerCatalogView.tsx`、`ProductGallery.tsx`、`customerMessages.ts`、`apps/api/src/cart/service.ts` | zh-CN 商品/颜色显示中文资料；购物车问题与提示四语言；无内部阶段术语 |
| F3 | 服务端错误客户化：`customerErrorMessage(err)` 基于 `AuthApiError.code` + 已知 message 映射 + 英文安全回退；补齐密码策略/购物车/订单可达错误 | P0 | `src/i18n/customerMessages.ts`、`src/i18n/customerErrors.ts`（新）、`CartView.tsx`、`OrdersView.tsx`、`AccountSettingsView.tsx`、`CustomerCatalogView.tsx` | 已知错误码四语言断言；未知错误显示安全英文/本地化兜底；不显示堆栈/内部细节 |
| F4 | 首次登录语言偏好保持 + 词典缺键补齐（`Cancel` 等）+ 预览语言独立记忆（sessionStorage，不写账户） | P1 | `src/auth/RealAuthGate.tsx`、`src/i18n/customerLanguage.tsx`、`src/i18n/customerMessages.ts` | 登录页选 es→登录后仍 es；账户已有偏好时以账户为准；预览重选企业保持所选预览语言 |
| F5 | 对话框/对比度/键盘可达性修复包：共享 `ConfirmDialog`（焦点圈闭/Esc/恢复/滚动锁/`aria-labelledby`）替换 4 处手写弹窗；上传控件改可聚焦按钮；`HelpTooltip` 本地化 aria；橙色/白字/绿色/`slate-400` token 与用法修正 | P1 | `src/components/ui/ConfirmDialog.tsx`（新）、`CartView.tsx`、`AdminCatalogView.tsx`、`AdminCustomersView.tsx`、`ImportView.tsx`、`HelpTooltip.tsx`、`src/index.css`、相关视图 | 键盘可完成确认/上传；axe 无严重项；关键文本对比度 ≥4.5:1 |

### 0.3 后续前端实现最需注意的 5 个风险

| # | 风险 | 具体表现 | 缓解（本文对应章节） |
|---|---|---|---|
| R1 | **把“英文回退”当作“已完成国际化”** | 新页面直接写英文/原始枚举，认为回退英文合规；AT-I18N-01 在 P08/P13/P16/P23/P27/P28/P32 反复欠债；FA/FO 与 UX 的词典写入冲突 | 新客户页面 PR 必须含四语言资源 + 缺键/原始枚举守卫测试；`src/i18n/**` 由 UI/UX 维护，前端提交 key 请求单；§3.4、§7.1、§5 |
| R2 | **服务端错误/状态枚举与前端字典脱节** | 错误靠 message 精确匹配，后端改一个字就回退英文；新财务/履约/售后枚举直出客户界面；客户看到内部术语/银行/库位信息 | 服务端稳定错误码 + 受控参数；`customerErrorMessage(code, fallback, params)` 单一入口；状态/枚举四语言映射表（附录 B）；客户 DTO 白名单 + 脱敏评审；§3.4、§6.5、附录 B |
| R3 | **共享组件与共享文件冲突 + 无障碍回归** | FA 与 FO 同时改 `src/real/components/**`、`RealWorkspace.tsx`、`RealSidebar.tsx`、`customerMessages.ts`；弹窗/抽屉各写一套，焦点/键盘/Esc 行为不一致；`SideDrawer`/`Localized` 被误用 | 写作用域按 `TEAM_CHARTER`：共享组件由 FA 维护、FO 提需求/经 Lead 集成；`RealWorkspace/RealSidebar` 仅 Lead 改；新页面禁止新增 `Localized`；统一用 `SideDrawer`/`ConfirmDialog`/`StepUpDialog`；§3.7、§4、§7.3 |
| R4 | **step-up / 2FA / 权限门被做成“前端假门”或流程断点** | 仅弹确认框不调 step-up；step-up token 放在长生命周期 state；403 后不重试原操作；权限按钮隐藏但深链接/直调未处理；管理员代操作被误当客户接受 | 服务端实时校验 + 403 `step_up_required` 统一拦截；token 绑定 action/target/session/短时/一次性；UI 仅体验层；权限拒绝态可解释；§3.7、§6.6、§6.7 |
| R5 | **移动端/Drawer/表格在长内容与四语言长文案下崩坏** | 390px 下表格撑破页面、Drawer 内双滚动/焦点逃逸、按钮换行挤压、法语/西语按钮溢出；客户订单详情仍在列表底部；加载失败后丢失草稿或重复提交 | 断点与移动策略（§3.8）；表格→卡片、Drawer 全屏底栏、筛选 sheet；四语言截图/无横向溢出 E2E（375/390/430/768/1440）；幂等键 + “结果未确认先查询”模式（复用现有库存登记对话框）；§3.8、§6.5、§7.2 |

---

## 1. 审计范围、方法与基线

### 1.1 范围

- **客户四语言**：登录/会话检查、首登改密提醒、客户壳（顶栏/导航/语言/购物车角标）、目录、详情画廊、订购抽屉、购物车、订单列表/详情、账户设置、管理员客户只读预览；以及已在 `docs/v1/PRODUCT_BACKLOG.md` 规划但尚未实现的客户页面（通知、付款记录、物流/单据、售后、快速订货、等级展示）的契约要求。
- **内部管理端**：产品、库存、导入、客户、审批、设置、等级预览、仓库视图与既有订单 Drawer；内部中/英一致性、弹窗/上传/表格/移动端与可访问性。
- **视觉与组件**：现有橙/黑/白 FactoryOS 风格 token、`fo-*` 类、共享 `components/ui`、`src/index.css`。
- **不在范围**：Mock 演示壳（`VITE_REAL_AUTH !== 'true'` 时启用的 `App.tsx` 旧 Mock 页面）不纳入 V1 生产范围；本审计以 Real 模式为准。真实 PI/CI/PL 模板、企业微信/邮件/告警外部通道、真实设备（P39）不在本文结论内。

### 1.2 方法

1. 逐文件阅读上述源码，核对 i18n key 定义/调用/回退路径与行号。
2. 脚本核对：237 个词典键 × 3 个非英文 locale 是否完整非空；提取客户可见 `t()/text()/customerMessage()/customerContent()` 字面量并与词典比对；提取服务端 `HttpError` 文案并与词典比对；计算关键配色 WCAG 对比度。
3. 复核现有证据：`tests/customerLanguage.test.ts`（实际运行 6 passed）、`tests/e2e-real/real-catalog.spec.ts`、`real-orders.spec.ts` 的四语言断言、`docs/ui-review/**` 截图（如 `real-orders/customer-plan-accepted-real-mobile-390.png` 直接暴露原始枚举/历史）。
4. 运行本次唯一实际执行命令：`npx vitest run tests/customerLanguage.test.ts`（在 `/Users/hermes/Desktop/work/aoking-v1/AK-Direct-UI`）→ 6/6 通过。**未运行**完整 `npm test`、`npm run lint`、Real E2E 或 DB 集成（QA task-3 / Lead 负责，本文不代替测试报告）。

### 1.3 已核实的良好设计（保留，不重写）

| 设计 | 位置 | 评价 |
|---|---|---|
| 英文原文作 key + 缺失回退英文；`normalizeCustomerLocale` 非法值回退 `en`；`customerText('constructor')` 不误读原型链 | `customerMessages.ts:970-983` | 不会显示裸 key/undefined；对业务自由文本安全 |
| 237 键 × zh-CN/es/fr 全部非空（脚本核对 237/237） | `customerMessages.ts` | 结构完整性好；后续新键沿用“三语必填 + 完整性单测” |
| 账户级偏好 `customer_users.preferred_locale` + `PUT /api/auth/locale`（CSRF、`expectedAccountId`、审计 `LANGUAGE_CHANGED`、不按公司回填） | `apps/api/migrations/009_customer_locale.sql`、`apps/api/src/auth/service.ts:364-403`、`src/auth/api.ts:176-178` | 满足账户隔离/陈旧标签页保护；有单测 |
| 预览只读：GET-only 预览 API、`preview` 守卫、`inCart` 忽略、`PreviewLanguageProvider` 本地 state 不写账户 | `CataloguePreviewView.tsx:31-49`、`CustomerCatalogView.tsx:28,95,366,378,444`、`customerLanguage.tsx:22-25`、`apps/api/src/catalog/routes.ts:58-63` | 只读与偏好隔离成立；后续扩展见 §6.5/§6.8 |
| 日期/金额工具：UTC、整数分、`Intl`、locale 回退 | `customerMessages.ts:985-1003`、`src/utils/dateDisplay.ts` | 方向正确；缺单位/服务端备注/枚举映射 |
| 日历控件：键盘（方向/Home/End/PageUp/PageDown/Enter/Escape）、焦点管理、ISO 值、`aria-haspopup/expanded` | `EnglishDateField.tsx:130-360` | 优于原生 date input；缺 `Cancel` 键、周起始与月/年跳转 |
| 国家选择：ISO3 值不变、本地显示名 + 英文/中文/ISO 搜索、`clearOnUnselectedQuery` | `CartView.tsx:491-508`、`SearchableCombobox.tsx`、`customerMessages.ts:990-996` | 符合 §12；有 E2E |
| 抽屉与登记对话框：焦点圈闭、Esc、滚动锁、恢复焦点、减动效、遮罩 | `SideDrawer.tsx:114-206`、`InventoryRegistrationDialog.tsx:32-55,98-111` | **V1 弹窗/抽屉的正例模板** |
| 客户网格 2/3/4/5 列（0/640/1024/1440）、共享元素转场 + reduced-motion、返回保留筛选/滚动/焦点 | `customer-catalog.css`、`CustomerCatalogView.tsx:124-191` | 符合 U06/U07；有 E2E 列数断言 |
| 产品卡片/画廊/订购抽屉：懒加载、图片 alt、键盘、色卡 `aria-pressed`、放大 `<dialog>`、MOQ/库存校验 | `CustomerCatalogView.tsx`、`ProductGallery.tsx` | 基础好；需补单位/缺键/触控尺寸 |
| 内部语言切换：每用户 localStorage、不重置页面/筛选/抽屉/草稿 | `internalLanguage.tsx:426-473`、`RealWorkspace.tsx:191-310` | 保留；新页面改用显式 `t(en,zh)` |

---

## 2. P02.2 审计

### 2.1 四语言覆盖矩阵（页面 × 语言）

**图例**：`✅ 完整` = 静态审查确认所有客户可见固定文案/状态/错误路径已接线且词典完整，并有/可复用测试；`⚠️ 部分` = 骨架已接线但有明确缺键、硬编码、原始枚举或英文数据残留；`❌ 未实现` = 页面/能力尚不存在（P16/P23/P27/P28/P32 规划）；`V` = 有已存在的四语言真实浏览器断言（仅覆盖下列子项）。所有结论以静态审查为准，QA 独立浏览器回归尚未完成。

| # | 页面 / 区域 | en | zh-CN | es | fr | 主要缺口与证据 |
|---|---|---|---|---|---|---|
| 1 | 登录页（会话检查、登录、错误、语言菜单、页脚） | ⚠️ | ✅ | ✅ | ✅ | 英文界面在会话检查/内部邮箱提示处混入中文：`RealAuthGate.tsx:151,234`；密码策略错误未映射（`password.ts:61,64,67,70`）；无登录页四语言 E2E（仅 catalog/orders 的切换/持久化） |
| 2 | 首次改密提醒（客户可跳过） | ✅ | ✅ | ✅ | ✅ | 静态完整；弱密码/新密码不一致错误映射缺口（`AccountSettingsView.tsx:25,40`、`RealAuthGate.tsx:103,113-114`）；内部用户页面未接入内部语言（见 §2.2 P1-8） |
| 3 | 客户顶栏 / 导航 / 语言菜单 / 购物车角标 / 退出 | ✅ | ✅ | ✅ | ✅ | 静态完整；`CartBadge` 复数/aria 已本地化；移动端加语言控件后头部换行需 360/390 实机复核；缺通知铃铛（P16）与账户入口（P09/P23） |
| 4 | 产品目录列表（加载/错误/空/搜索/品牌/系列/标签/卡片/库存徽章） | ⚠️ | ⚠️ | ⚠️ | ⚠️ | 固定文案已接线；**`In cart:` 硬编码**（`CustomerCatalogView.tsx:396`，词典有键 `customerMessages.ts:788` 未用）；添加失败兜底缺键（`:112`）；中/英数据：zh 用中文、es/fr 回退英文（合规）；无“筛选无结果”独立空态；搜索框无标签（§2.7）；卡片无 data-testid 针对无结果 |
| 5 | 产品详情画廊（轮播/色卡/放大/返回/订购） | ⚠️ | ⚠️ | ⚠️ | ⚠️ | `PCS available` 硬编码（`ProductGallery.tsx:122`；词典 `PCS available` 未用）；`In cart` 无；其余静态完整；缺中文产品资料时正确回退英文 |
| 6 | 订购抽屉（数量/MOQ/库存/加入/更新/预览只读） | ⚠️ | ⚠️ | ⚠️ | ⚠️ | `In cart:`；`Only N PCS...` 用正则二次翻译（`CustomerCatalogView.tsx:374`）脆弱；服务端 `insufficient_stock` 文案与前端正则不一致（`cart/service.ts:315` vs `CustomerCatalogView.tsx:374`）；预览只读提示四语言完整 |
| 7 | 购物车（空/行/数量/清空/配送/隐私/确认弹窗/成功页） | ⚠️ | ⚠️ | ⚠️ | ⚠️ | 商品名/颜色仅英文（`CartView.tsx:381,383`）；`PCS` 单位与“N PCS available / reference quote only...”硬编码（`:112,286,347,435,551,574`）；`item.issues` 英文直出（`:357,444`，来源 `cart/service.ts:134-143,161-164`）；确认弹窗帮助文案英文 + 原始 `PENDING_CONFIRMATION`（`:580-581`）；`PCS available` 未用（`:435`）；确认弹窗焦点/Esc 缺失（`:564-609`）；服务端错误未映射；成功页 `t(success.priceNote)` 依赖服务端英文 | 
| 8 | 订单列表（客户） | ⚠️ | ⚠️ | ⚠️ | ⚠️ | 标题/副标题硬编码英文（`OrdersView.tsx:689,696`，词典有键未用）；列表运输方式原值 `Sea/Express/...`（`:793`）；客户卡 `role=button` 内无嵌套按钮（可接受）但无分页/无结果态；日期/金额/状态徽章四语言正常 |
| 9 | 订单详情（客户）：报价、方案、接受/拒绝、确认/预占、历史、取消 | ⚠️ | ⚠️ | ⚠️ | ⚠️ | **原始枚举**：方案状态 `:944`、价格审批 `:947`、接受结果 `:998`、预占状态 `:1077`；**历史英文**：`eventType` `:1417-1418`、`event.reason` `:1429`；取消原因英文 `:1402`；`updated` 缺键 `:821`；`/ pc` 硬编码 `:915,967`；方案提示缺键 `:990-1008,1462`；商品名/颜色英文 `:890,963`；详情堆在列表底部 `:1598-1607`（U01）；接受/拒绝无二次确认（可选择轻确认） |
| 10 | 账户设置（客户） | ⚠️ | ⚠️ | ⚠️ | ✅ | 固定文案/成功/已知错误完整；弱密码 4 条服务端文案未映射（`password.ts:61-70`）；策略提示固定“12 位”需在 P09 改为随 2FA 状态动态（12/15 位）；余额/等级/付款入口待 P13/P23 |
| 11 | 管理员客户只读预览（企业选择、语言、只读目录） | ✅ | ✅ | ✅ | ✅ | 只读守卫与偏好隔离成立；语言每次重选企业回 `en`（`CataloguePreviewView.tsx:49`、`customerLanguage.tsx:22-25`）；仅覆盖目录；等级/促销价待 P13/P15；权限门现借 `orders.manage_confirmers`（`RealWorkspace.tsx:319`），P10 RBAC 时应改为显式预览权限/角色 |
| 12 | 通知铃铛/消息中心/待办（P16） | ❌ | ❌ | ❌ | ❌ | 未实现；契约见 §6.9；通知正文须四语言模板 key，不翻译用户备注 |
| 13 | 客户付款记录/等级进度（P23/P13） | ❌ | ❌ | ❌ | ❌ | 未实现；契约见 §6.8、§6.10；金额 USD、状态四语言、内部核查/银行信息严禁进入 DTO |
| 14 | 物流进度/公开单据/签收（P27/P26） | ❌ | ❌ | ❌ | ❌ | 未实现；契约见 §6.11；时间轴须用 `OrderTimeline`（客户安全事件集） |
| 15 | 售后公开进度（P28） | ❌ | ❌ | ❌ | ❌ | 未实现；契约见 §6.12；仅公开状态，不显示责任/内部备注 |
| 16 | 快速订货（P32） | ❌ | ❌ | ❌ | ❌ | 未实现；契约见 §6.13；四语言 + 重验当前价格/库存/MOQ/品牌 |

**已存在的四语言真实浏览器断言（V）**：
- `tests/e2e-real/real-catalog.spec.ts:277-292`：目录页在 zh-CN/es/fr/en 间切换后 `real-tab-catalog` 标题、搜索词保留；fr 刷新后仍为 fr；切回 en。
- `tests/e2e-real/real-orders.spec.ts:225-248`：购物车 fr 下国家显示 `USA — États-Unis`、日期显示与日历月份本地化、ISO 值/草稿/购物车数量不变、`delivery-date-cancel` 可点（但未断言该按钮文案）、切回 en。
- 现有断言只覆盖“切换不丢状态 + 少量标签”，**未覆盖**订单详情/历史/枚举、购物车商品名、错误文案、`Cancel` 标签、四语言全页截图；因此矩阵中 `⚠️` 项不能凭现有 E2E 判为通过。

### 2.2 缺陷登记（按严重度，文件:行）

> 行号以当前工作树为准；`customerMessages.ts` 简写 `CM`。每条附最小修复方向；修复包映射见 §2.9。

#### P0 — 验收门禁（违反 R09-S02 / AT-I18N-01，客户可见错误）

| ID | 缺陷 | 证据（文件:行） | 最小修复 |
|---|---|---|---|
| P0-1 | **客户订单详情直出原始枚举**：方案状态、价格审批状态、购买方接受结果、预占状态 | `src/real/views/OrdersView.tsx:944`（`currentPlan.status`）、`:947`（`priceApprovalStatus`）、`:998`（`acceptance.outcome`）、`:1077`（`reservation.effectiveStatus`）；截图 `docs/ui-review/real-orders/customer-plan-accepted-real-mobile-390.png` 可见 `ACCEPTED / APPROVED` | 新增 `customerEnumLabel(kind, value, locale)` + 四语言键；客户分支全部替换；未知值回退本地化“状态更新中”而非原始码 |
| P0-2 | **客户订单历史为英文原始事件 + 英文标签**：显示 `SUBMITTED / PLAN_SUBMITTED / PRICE_APPROVED / PLAN_ACCEPTED`，且 `reason` 是服务端英文 | `OrdersView.tsx:1409-1436`（`:1417-1418` 原始 `eventType`；`:1429` 英文 `event.reason`）；服务端 `apps/api/src/orders/dto.ts:310-333,707-718`（`CUSTOMER_EVENT_LABELS` 英文 + 允许原因） | 客户分支不显示 `eventType` 原始码；按事件类型四语言映射；用户输入的 reason 保留原文；默认取消原因走 `customerSystemNote`/专用键 |
| P0-3 | **客户购物车/订单商品与颜色只显示英文**：即便 `zh-CN` 已有中文资料也被丢弃 | `CartView.tsx:381`（`productTitleEn`）、`:383`（`colorNameEn`）；`OrdersView.tsx:890`、`:963`；API 已返回 `productTitle`/`colorName`（`apps/api/src/cart/service.ts:166-171`、`orders/dto.ts` 的 `lines`） | 改用 `customerContent(locale, productTitleEn, productTitle)` 与 `customerContent(locale, colorNameEn, colorName)`；P03 多语言字段落地后统一 `customerContentFor(field, locale)` |
| P0-4 | **服务端错误/校验文案英文直出**：密码策略、购物车/订单业务错误未进入词典；`t(err.message)` 仅精确匹配 | 客户侧：`CartView.tsx:175,189,252,308`、`OrdersView.tsx:104-107,304,329,407,441,480,529`、`AccountSettingsView.tsx:25,40`、`CustomerCatalogView.tsx:112`、`RealAuthGate.tsx:18-21,93,114`；服务端例子：`apps/api/src/auth/password.ts:61,64,67,70`、`apps/api/src/cart/service.ts:250,298,305,308,315,387`、`apps/api/src/orders/service.ts:232,267,321,580,587,596,737,744`、`confirmationService.ts:289,296,305,319`；脚本核对 auth/password/cart/orders 模块共 **105** 条 `HttpError`/策略文案未入词典（多数仅内部可达，但客户可达子集≥25 条） | 建立 `customerErrorMessage(err)`：优先 `AuthApiError.code` → 四语言模板 + 受控参数；未登记 code 用已知 message 映射；再回退英文安全文案；列表/字段错误定位；见 §3.4 |
| P0-5 | **客户可见内部开发阶段术语与原始术语**：`Phase 4B-05`、`PENDING_CONFIRMATION` 直接展示给客户 | `apps/api/src/orders/validation.ts:26-27`（`REFERENCE_PRICE_NOTE` 含 “Phase 4B-05”）；`CM:936` 四种语言译文均保留 `4B-05`；展示于 `CartView.tsx:129,458`、`OrdersView.tsx:929`；`CartView.tsx:580-581` 帮助文案硬编码英文并含 `PENDING_CONFIRMATION` | 客户文案改为业务语言（“参考报价，最终价格由业务员确认”），不含内部阶段；`PENDING_CONFIRMATION` 仅在内部；`priceNote` 由服务端 `pricingMode/pricingVersion` 驱动客户端键，不再直出英文长句 |
| P0-6 | **客户订单详情堆在列表底部**（U01/U03 违反）：长列表/手机上点击订单后详情出现在整页最下方，无滚动/焦点反馈；当前截图仅因订单少而“看起来正常” | `OrdersView.tsx:725-803`（列表）与 `:1598-1607`（客户详情 section 渲染在列表之后）；全文件仅内部抽屉有滚动逻辑 `:94-98` | P08 将客户详情也迁入 `SideDrawer`（全屏移动端），保留 `data-testid="order-detail"`/`order-detail` 相关测试 ID；或至少 `scrollIntoView` + 焦点到详情标题并置顶；推荐前者 |

#### P1 — 高影响体验 / 合规 / 无障碍

| ID | 缺陷 | 证据（文件:行） | 最小修复 |
|---|---|---|---|
| P1-1 | **首次登录语言偏好被重置**：登录页选 `es/fr/zh-CN`，新账户登录后立刻变回 `en` | `src/auth/RealAuthGate.tsx:31-33`（loginLocale）、`:37`（`normalizeCustomerLocale(user.preferredLocale)`）、`:88-90`（登录后仅 `setUser`） | `const locale = user?.type === 'internal' ? 'en' : user ? normalizeCustomerLocale(user.preferredLocale ?? loginLocale) : loginLocale;`；仅当账户已有偏好时覆盖设备值；显式切换仍写账户；补单测/ E2E |
| P1-2 | **客户订单/方案/取消文案缺键**（四语言下显示英文） | 缺键：`updated`（`OrdersView.tsx:821`）、`The price change was declined. Sales must submit a new price state.`（`:990-993`）、`The buyer returned this plan to sales.`（`:1005-1008`）、`A plan is active. Reject it or cancel the order to return to sales.`（`:1462-1465`）、`The SKU could not be added to the cart.`（`CustomerCatalogView.tsx:112`）、`Cancel`（`EnglishDateField.tsx:344`，日历）；`/ pc` 未走 `t()`（`OrdersView.tsx:915,967`） | 补 6 个键（zh/es/fr）；`/ pc` 用现有 `/ pc` 键；加入缺键守卫测试（§7.2） |
| P1-3 | **客户列表运输方式原值**：订单列表显示 `Sea` 等英文原值；详情已本地化（不一致） | `OrdersView.tsx:793`（原值）对比 `:1387-1390`（`t(detail.shippingMethod)`）；词典有 5 种方式键（`CM` 约 780-800 行） | 列表使用同一 `t(order.shippingMethod)`（或 `shippingMethodLabel`） |
| P1-4 | **购物车条目问题英文直出**：`This product is no longer published.` 等；后端口径变更会破坏任何正则翻译 | `CartView.tsx:357,444`；`apps/api/src/cart/service.ts:134-143,161-164,315` | 后端为 `issues` 增加稳定 `code`（或客户端按受控文案映射 + 参数 `available/sku`）；未知问题回退本地化通用提示 + 保留原文可折叠；P02.2 阶段先客户端映射已知 4 类 + 参数化 |
| P1-5 | **硬编码英文残留**（客户）：`In cart:`、`PCS available`、`PCS` 单位、确认帮助文案、加载 | `CustomerCatalogView.tsx:396`；`ProductGallery.tsx:122`；`CartView.tsx:112,286,347,435,551,574,580-581`；`OrdersView.tsx:689,696`（词典已有 `My company orders`/`All accounts...`） | 使用已有键 `In cart:`/`PCS available`/`My company orders`/`All accounts...`；统一单位键（§3.4）；帮助文案用 `t()`；删除重复硬编码 |
| P1-6 | **日历 `Cancel` 英文 + 周日固定起始**：fr/es/zh 仍按周日排、缺取消键 | `EnglishDateField.tsx:344`（`Cancel` 缺键）；`:206-214`（`leading = first.getUTCDay()` 固定周日）；`:130-360` | 补 `Cancel`；按 locale 设定周起始（en 周日；zh-CN/es/fr 默认周一，或统一周一并在 en 标注）；增加月/年快速切换（可选）；键盘/E2E 保留 |
| P1-7 | **弹窗无焦点管理**：购物车提交确认、产品下架/SKU 停用影响预览、临时凭据、客户停用影响 | `CartView.tsx:564-609`；`AdminCatalogView.tsx:519-571`；`AdminCustomersView.tsx:970-1086`；正例：`SideDrawer.tsx:114-206`、`InventoryRegistrationDialog.tsx:32-55,98-111` | 抽 `ConfirmDialog`（§4.3）并替换；初始焦点放取消/标题，焦点圈闭，Esc 关闭，关闭后恢复触发元素，锁定滚动，`aria-labelledby/describedby`；破坏性操作不点遮罩关闭 |
| P1-8 | **上传控件不可键盘到达**：`<input className="hidden">` 包在 `<label>` 内，label 不可聚焦 | `AdminCatalogView.tsx:771-793`；`ImportView.tsx:120-132`；P04/P05 将复用该模式 | 改为“可见 `<button>` 触发 `inputRef.click()` + 隐藏 input 使用 `sr-only`（非 `display:none`）或按钮本体承担焦点”；保留拖拽/粘贴；见 §4.3 `UploadButton` |
| P1-9 | **对比度失败**：品牌橙文本/白字橙底 2.90:1；`text-slate-400` 2.56:1；`bg-emerald-600` 白字 3.77:1；侧栏分组 `#a3a4a4` 2.50:1 | `src/index.css:3-30`（token）；`CustomerCatalogView.tsx:336-337`（橙价）、`:447`（白字橙底）；`ProductGallery.tsx:124`；`CartView.tsx:556`；`OrdersView.tsx:922-923,1022`（`bg-emerald-600`）；`ImportView.tsx:204`；`text-slate-400` 例：`CustomerCatalogView.tsx:332,393,401`、`CartView.tsx:378,435`、`OrdersView.tsx:810,886,959,1429`；`RealSidebar.tsx:87`；`RealTopbar.tsx:49` | 按 §3.2 token 与用法调整：橙色文本用 `--orange-deep`，橙色按钮用墨字；状态文本用 700 级；正文元信息用 `--muted`；补充对比度自动检查 |
| P1-10 | **搜索框无可访问名称**（4 处）：`<label>` 仅包图标+输入，无文本 | `CustomerCatalogView.tsx:243-252`；`AdminCatalogView.tsx:123-131`；`InventoryView.tsx:130-138`；`AdminCustomersView.tsx:540-548` | 加 `aria-label`（四语言/内部中英）或 `sr-only` label；`Search` 图标 `aria-hidden`；见 §3.9 |
| P1-11 | **选择控件无 ARIA 状态**：配送方式按钮、审批类型 tab 仅视觉高亮；屏幕阅读器不知选中项 | `CartView.tsx:473-488`（`delivery-method` 无 `aria-pressed`/radio）；`ApprovalsView.tsx:236-247`（`approval-tab-*` 无 `aria-pressed`）；正例：`AdminCatalogView.tsx:136,145`、`InventoryView.tsx:109-110`、`ProductGallery.tsx:88,110` | 单选组用 `role="radiogroup"`+`role="radio"`+`aria-checked` 或按钮 `aria-pressed`；`ApprovalsView` tab 用 `aria-pressed` 或真 tablist |
| P1-12 | **触控目标偏小**：客户数量/移除按钮 36px，图片管理 28px，部分按钮 32–38px；移动端低于 44px 建议值 | `CustomerCatalogView.tsx:415,437`（36px）、`:447`（38px）；`CartView.tsx:390,408,422`（36px）、`:292`（38px）；`AdminCatalogView.tsx:811-839`（28px）；`ApprovalsView.tsx:236-247`（36px）；`ImportView.tsx:136`（16px 图标按钮） | 客户触控区 ≥44×44（可用内边距/伪元素扩热区）；内部 ≥40，移动 ≥44；图标按钮加 `aria-label` |
| P1-13 | **HelpTooltip 无障碍名称混入英文**：`"${label} help"`、`Close help` 固定英文；作用在四语言客户页 | `src/components/ui/HelpTooltip.tsx:64,110`；使用处：`CustomerCatalogView.tsx:297,473`、`CartView.tsx:579`、`OrdersView.tsx:928` | `label` 本身就是完整可访问名；`closeLabel` 由调用方传入本地化文案；或工具提示改用非交互 disclosure |
| P1-14 | **内部语言未覆盖登录/提醒页与 `<html lang>`**：内部用户登录/改密提醒页只显示双语硬编码；中文界面 `html lang` 仍为 `en` | `src/auth/RealAuthGate.tsx:37`（内部强制 en）、`:54-58`（只对非内部设置 lang）、`:151,177,234,250-253,303,308`；`index.html:2`；`RealTopbar.tsx:88`（`aria-label="Sign out"` 英文） | 内部语言 provider 上移至 `RealAuthGate`（或登录页读取 `aoking.internal.language.*`）；`html lang` 随内部语言 `zh`/`en` 切换；内部登录/提醒页用内部字典；`aria-label` 本地化 |
| P1-15 | **内部页面原始枚举与空态错误**：审批状态筛选/详情直出 `PENDING/APPROVED/REJECTED`；内部订单方案/预占状态同样原始码；产品/库存搜索无结果时显示“尚无数据”空态 | `ApprovalsView.tsx:254-258,404`；`OrdersView.tsx:944,947,998,1077`（内部也受影响）；`AdminCatalogView.tsx:192-196`；`InventoryView.tsx:229-235` | 内部状态统一 `StatusBadge` + 中英标签；区分“初始空态”与“筛选无结果”并提供清除筛选；见 §3.7、附录 B |
| P1-16 | **发布条件缺少前置可视化**：仅“至少 1 个启用 SKU 和 1 张图”的提示；发布按钮始终可点，依赖后端报错；与 P04/P06“主图 + 每可售颜色图 + 必填字段”目标不一致 | `AdminCatalogView.tsx:483-518`、`:514-516` | P06 前由服务端返回 `publishReadiness {ready, blockers[]}`；UI 展示检查清单、缺失项指出颜色/主图、禁用发布并说明原因；见 §6.1 |
| P1-17 | **预览能力/偏好缺口**：预览仅目录、重选企业语言回 `en`、未接等级/促销价、权限借用 `orders.manage_confirmers` | `CataloguePreviewView.tsx:31-49`；`customerLanguage.tsx:22-25`；`RealWorkspace.tsx:319`；`CustomerCatalogView.tsx`（`preview` 守卫） | 预览语言存 `sessionStorage`（独立于客户账户）；P13/P15 扩展预览价格；显式预览权限/角色；预览页扩展清单见 §6.8 |
| P1-18 | **客户订单时间轴缺 V1 节点**：目前只有方案/确认/取消历史；无提交→接受→确认→付款→准备→发货→签收→完成的客户时间轴 | `OrdersView.tsx:1409-1436`；服务端 `dto.ts` 仅旧事件 | 按 P08/P23/P27 扩展 `OrderTimeline`（客户安全事件白名单 + 四语言事件映射），未发生节点不显示；见 §6.5 |

#### P2 — 一致性 / 打磨

| ID | 缺陷 | 证据 | 建议 |
|---|---|---|---|
| P2-1 | 内部中文界面日期仍为英文格式（`Dec 15, 2026`） | `RealTopbar.tsx:29,60-66`；`OrdersView.tsx:100-101` | 记录为内部既有决定；V1 可在中文模式用 `2026-12-15` ISO 或 `2026年12月15日`，但需全站一致并保留测试；不阻塞 |
| P2-2 | 时间戳无业务时区标注；金额/日期跨时区解释风险 | `customerMessages.ts:993-997`（UTC 但无 label）；内部 `formatEnglishDateTime` | 日期仅显示日期；带时间处显式 `UTC`/业务时区（如 `Dec 15, 2026, 12:00 UTC`）；订单编号时区规则在 P30 定义 |
| P2-3 | `PCS` 与本地化单位混用 | `CartView.tsx:112,286,347,435,551,574`；`OrdersView.tsx:910,965`；`CustomerCatalogView.tsx:402`；`CM` 有“件/piezas/pièces”译法 | 定义 `unit.pcs`（译文）与 `unit.pcsCode`（PCS）；标签/说明用译文，表格列头可用 PCS 并附说明；统一替换 |
| P2-4 | `role="tooltip"` 内含关闭按钮（交互内容不应放在 tooltip 角色内） | `HelpTooltip.tsx:98-124` | 改为 `role="dialog"`/disclosure（`aria-expanded` + 区域）或把关闭按钮移出 tooltip 语义；至少 `aria-controls` 指向内容 |
| P2-5 | 预览只读语言不记忆；`CustomerCatalogView` 预览切换企业时重挂载 | `CataloguePreviewView.tsx:49` | 预览语言 `sessionStorage('aoking.preview.locale')`；不写客户偏好 |
| P2-6 | 客户搜索无结果与初始空态未区分 | `CustomerCatalogView.tsx:220-225,302-353`（无结果时显示空白网格） | 增加“无匹配商品”空态 + 清除筛选；见 §3.7 |
| P2-7 | `customerSystemNote` 仅识别 2 类系统备注；P15/P18/P24/P27 新备注若仍为英文长句将回退英文 | `customerMessages.ts:1003-1010` | 改为结构化事件/模板 key（`noteCode + params`），服务端不要再下发英文自由句给客户；P08/P27 起执行 |
| P2-8 | `SearchableCombobox` 选项是 `<button role="option">`；列表无虚拟化 | `SearchableCombobox.tsx:167-180` | 小列表可保留；SKU/客户超过 200 项时改服务端搜索或虚拟列表；补齐 `aria-describedby`/`invalid` |
| P2-9 | 客户按 Enter 提交关闭/焦点细节；`QuantityField` 滚轮在触控板误触机会 | `QuantityField.tsx:82-109` | 保留现有阻尼/限频；表单 `noValidate` + 明确错误；触控设备不监听 wheel（`matchMedia('(hover:hover)')` 可选优化） |
| P2-10 | 内部中文少量双语串（如 “Grid / 网格”）在英文模式若未命中字典会显示双语 | `AdminCatalogView.tsx:133,141,150,160` 等由 `Localized` 拆分 | `Localized` 不用于新页面；既有页面纳入回归；新增文案统一 `t(en,zh)` |
| P2-11 | 搜索图标无 `aria-hidden`；部分装饰性 SVG 暴露 | 各搜索框 `Search` 图标 | 统一 `aria-hidden="true"` + `focusable="false"`（`BrandLockup` 已如此） |
| P2-12 | 无跳过主内容链接、页面标题层级不统一（客户目录 h2、内部部分无 h1） | `RealWorkspace.tsx:184`；`CustomerCatalogView.tsx:238`；`AdminCatalogView.tsx`（无 h1）；`AdminCustomersView.tsx:520`（有 h1） | 增加 skip link；`PageHeader` 统一 h1；章节 h2/h3；见 §3.9 |
| P2-13 | 内部 `RealSidebar` 分组标签 `#a3a4a4`、10px + 字距过大，英文长分组名可读性弱；V1 组变多后侧栏过长 | `RealSidebar.tsx:87-88`；导航新增至 14 组 | 组标签用 `--muted`、11px；侧栏分组可折叠、记住展开、滚动；见 §3.5 |
| P2-14 | `EnglishDateField` 命名/语义（内部也用）与“English”耦合；`min` 之外的 `max`/禁用未支持 | `EnglishDateField.tsx:10-20,86-95` | V1 重命名导出 `DateField`（保留旧导出别名，避免破坏测试/导入）；补 `max`/`disabled`/`error` |

### 2.3 裸 key / 未翻译 / 硬编码英文 / 内部中文泄漏风险

#### 2.3.1 裸 key 与 `undefined`

- **客户界面：当前未发现裸 key/`undefined` 路径**。`customerText` 以英文原文作 key，`Object.prototype.hasOwnProperty` 保护原型链，缺失/空值回退英文原文（`CM:970-981`）。因此“未翻译”退化为**英文残留**而不是 `some.key` 或 `undefined`。脚本核对 237 键 × 3 语言全部非空。
- **内部界面**：`Localized`/`text()`/`t(en,zh)` 缺字典时回退源语言（英文页面出现中文，或中文页面出现英文），不会出现 key。
- **唯一 `{placeholder}` 残留风险**：`customerMessage` 对缺失参数保留 `{name}` 原样（`CM:986-988`）。当前所有调用点参数齐全（脚本核对）；新增文案必须用类型化参数或测试覆盖。
- **空错误消息风险**：若服务端 `message` 为空，`localizedError('')` 会渲染空白；`customerErrorMessage` 应把空值映射到通用安全文案。

#### 2.3.2 未翻译 / 硬编码英文（客户可见）

| 位置 | 硬编码/缺键内容 | 说明 |
|---|---|---|
| `OrdersView.tsx:689` | `My company orders` | 词典已有键（`CM:513`），未包 `t()` |
| `OrdersView.tsx:696` | `All accounts of your company can see these orders.` | 词典已有键（`CM:518`），未包 `t()` |
| `OrdersView.tsx:793` | `{order.shippingMethod}` 原值 | 详情已 `t()`；列表遗漏 |
| `OrdersView.tsx:821` | `updated` | 缺键 |
| `OrdersView.tsx:915,967` | `/ pc` | 未走 `t()`；词典有 `"/ pc"` |
| `OrdersView.tsx:990-993` | `The price change was declined...` | 缺键 |
| `OrdersView.tsx:1005-1008` | `The buyer returned this plan to sales.` | 缺键 |
| `OrdersView.tsx:1462-1465` | `A plan is active. Reject it or cancel the order...` | 缺键 |
| `ProductGallery.tsx:122` | `{n} PCS available` | 词典有 `PCS available` 未用 |
| `CustomerCatalogView.tsx:396` | `In cart: {n}` | 词典有 `In cart:` 未用 |
| `CustomerCatalogView.tsx:112` | `The SKU could not be added to the cart.` | 缺键（兜底） |
| `CartView.tsx:112,286,347,435,551,574` | `PCS`、`{n} PCS available`、`reference quote only, pending sales confirmation.` | 硬编码/未用键 |
| `CartView.tsx:580-581` | 帮助文案（含 `PENDING_CONFIRMATION`） | 硬编码英文；词典有键 `This creates a PENDING_CONFIRMATION order...` 未用（且文案本身应改写） |
| `EnglishDateField.tsx:344` | `Cancel` | 缺键（四语言日历都显示 Cancel） |
| `RealAuthGate.tsx:151,234` | `Checking session… / 正在检查会话…`、`Internal users: ... / 内部用户：...` | 英文客户看到中文；应英文客户仅英文，内部显示双语/内部语言 |
| `HelpTooltip.tsx:64,110` | `"${label} help"`、`Close help` | 可访问名英文后缀 |
| `OrdersView.tsx:1417-1429` | 历史 `eventType` + 英文 `reason` | P0-2 |
| `OrdersView.tsx:1402` | `cancelReason` 英文（含默认 `Customer cancelled before confirmation.`） | 需 `customerSystemNote` 或键映射 |
| `OrdersView.tsx:944,947,998,1077` | 原始枚举 | P0-1 |
| `CustomerCatalogView.tsx:374` / `CartView.tsx:357,444` | 服务端 `issues` / 英文错误 | P0-4/P1-4 |
| `CartView.tsx:381,383`、`OrdersView.tsx:890,963` | 英文商品名/颜色 | P0-3 |

**动态 `t(variable)` 风险点**（不会出裸 key，但会回退英文）：
`CustomerCatalogView.tsx:374`（`t(addError)`）、`:337`/`ProductGallery.tsx:102`（`t('/ pc')` 等固定）、`CartView.tsx:129,271,448,458,542,585`、`OrdersView.tsx:716,929,1399`、`AccountSettingsView.tsx:40`、`RealAuthGate.tsx:222,295`。其中 `CartView.tsx:448` 的 `lineErrors` 来自 `err.message`（英文直出）；`OrdersView.tsx:716` 的 `t(notice)` 依赖 notice 键；`cart.priceNote`/`success.priceNote` 依赖服务端长句。**V1 规则：客户面禁止 `t(服务端自由文本)`；只允许 `customerErrorMessage(err)`、`customerEnumLabel`、`customerSystemNote`、固定 key。**

#### 2.3.3 内部中文泄漏 / 内部英文泄漏

- **客户面中文泄漏**：除 `RealAuthGate.tsx:151,234` 的英文客户双语串外，未发现客户视图直接渲染中文；`customerContent` 仅在 `zh-CN` 使用中文资料（正确）。
- **内部英文页面中文泄漏**：现有 `Localized` 依赖 `EN_TO_ZH`/`ZH_TO_EN` 精确匹配；模板字符串、拼接串、组件自定义 props（不在 `COMPONENT_TEXT_PROPS`）不会被翻译；未命中时中文原样显示。现有 `round2-admin.spec.ts` 仅对 7 个页面关键标签做“无另一语言”断言，**不能证明全量**。新页面严禁新增 `Localized`；统一显式 `t(en,zh)`，并在 PR 中提供中/英截图或测试。
- **内部中文页面英文泄漏**：`t(en, zh)` 未提供中文时回退英文（可接受，但需评审）；原始枚举（`PENDING` 等）在审批/订单/未来财务页面中属“未翻译”。
- **数据泄漏（非语言）**：客户订单 DTO 已按 `CUSTOMER_VISIBLE_REASON_EVENTS` 过滤原因（`apps/api/src/orders/dto.ts:327-333`），客户历史无 `actorLabel`/`details`；`renderCustomerDetail` 仅管理员可见。P18–P29 必须继续使用**客户专用 DTO**，禁止把内部 DTO（含银行、内部核查、库位、责任、审批备注）直接复用；UI 不渲染内部字段只是第二道防线。

### 2.4 账户偏好与预览只读审计

| 验收点 | 结论 | 证据 / 说明 |
|---|---|---|
| 默认 English；四语言 `en/zh-CN/es/fr`；非法 locale → en | ✅ | `customerMessages.ts:3-5,970-972`；`normalizeCustomerLocale` |
| 登录页可切换语言（设备级） | ✅ | `RealAuthGate.tsx:31-33,41-44`；`localStorage aoking.login.locale`；`CustomerLanguageSelect`（登录页 header） |
| 登录后按账户偏好恢复；同企业账户互不影响 | ✅ | `customer_users.preferred_locale`（009）；`GET session` 返回 `preferredLocale`；`PUT /api/auth/locale` 只更新 `auth.user.id`；预置 `expectedAccountId` 防陈旧标签页误写；有单测 `tests/customerLanguage.test.ts` |
| 登录前选的语言能否延续到首次登录 | ❌ 缺陷 P1-1 | `RealAuthGate.tsx:37`；`preferredLocale=null` → `en`；建议 `preferredLocale ?? loginLocale` |
| 切换语言不刷新、不丢购物车/筛选/选中 SKU/抽屉/登录 | ✅（静态） | `CustomerLanguageProvider` 仅更新 context；视图不重挂载；筛选/购物车 state 保留；`real-catalog.spec.ts:277-292` 断言搜索保留；`real-orders.spec.ts:225-248` 断言草稿/数量/ISO 保留 |
| 保存失败有明确提示且不丢当前语言 | ✅ | `chooseLocale` 先 `saveCustomerLocale`，成功后更新 user；失败 `localeError`，`CustomerLanguageSelect` 显示 `role=alert` 本地化提示（`customerLanguage.tsx:39`） |
| 语言偏好写审计、不写公司级 | ✅ | `auth/service.ts:392-399`（`LANGUAGE_CHANGED`，仅用户行）；009 不 backfill |
| `<html lang>` 同步 | ✅ 客户 / ❌ 内部 | `RealAuthGate.tsx:54-58` 只对非内部设置；内部强制 en，内部中文模式未更新 |
| 管理员预览可独立切换四语言、不写客户偏好 | ✅（有重挂载小缺口） | `PreviewLanguageProvider` 本地 state；`choose` 不会调 `saveCustomerLocale`；重选企业/重挂载回 `en`（P1-17） |
| 预览不冒充客户会话、不写真实购物车/订单 | ✅（静态） | `preview=Boolean(previewCompanyId)`；`addSku` 首行 `if (preview) return;`（`CustomerCatalogView.tsx:95`）；按钮 `disabled={preview || ...}`（`:444`）；`inCart` 在预览下为 `undefined`（`:378`）；预览 API 为 GET（`catalog/routes.ts:58-63`）；`CartBadge` 不在预览渲染；`useRealCart` 对非客户不请求（`cart.tsx:41-51`） |
| 预览权限门 | ⚠️ | `RealWorkspace.tsx:319` 以 `admin|business_admin` + `orders.manage_confirmers` 判定；P10 RBAC 后应改为显式预览权限/角色，避免审批权限与预览耦合 |
| 预览内容覆盖 | ⚠️ | 目前仅目录；P13/P15 后需显示真实等级/促销/底价规则结果；P16/P23/P27/P28 公开页面是否可预览由 PM/架构确认；未接入前明确文案“预览不含该页面”，不得假装 |
| 预览只读边界（网络层） | 未由本文验证 | 建议 QA 在 Real 栈录制预览期间网络：不得出现 `PUT/PATCH/POST/DELETE` 客户接口；UI 层守卫 + GET-only API 已具备 |

### 2.5 日期、金额、国家、状态、单位、时区

| 维度 | 当前实现 | 结论与 V1 决策 |
|---|---|---|
| 日期（客户） | `customerDate(locale, value, includeTime)`：en 用 `formatEnglishDate`；其余 `Intl.DateTimeFormat(locale, {month:'short', day:'numeric', year:'numeric', timeZone:'UTC'})`；`includeTime` 加 `hour/minute/timeZoneName` | ✅ 保留；补业务时区标签；日期仅日期不涉及时区；无效值回退原串 |
| 日期（内部） | `formatEnglishDate/DateTime` 固定 en-US；`RealTopbar` 今日日期英文 | 记录为既有决策；V1 内部中文模式可显示 ISO 日期（`YYYY-MM-DD`）或中文格式，需全站一致；不得使用用户本地时区改变业务日期 |
| 日历 | `EnglishDateField` 本地化月份/星期、键盘、ISO 值、`min`；日历 `Cancel` 缺键；周起始固定周日 | 补 `Cancel`；周起始按 locale（en 周日；其余周一）；保留 ISO 值与键盘；`Today`/`Clear date` 已本地化 |
| 金额 | `customerUsd`：en `$18.30`；其余 `USD 18.30`（`currencyDisplay:'code'`）；整数分；`usdFromCents` 内部 `$` | ✅ 保留；退款/负数用 `−` 前缀并明确 `USD`；表格列头标 `USD`；禁止前端浮点运算（仅显示/输入边界换算） |
| 国家/地区 | `customerCountryName`：zh 用中文名；es/fr 用 `Intl.DisplayNames`（失败回退英文）；ISO3 稳定；组合框搜索多语言 + ISO | ✅ 保留；补 `country` 空态/非法值；VIP 国家列表与后端字典一致（`data/isoCountries`）；es/fr 名称显示需回归（`Intl` 缺失环境回退英文） |
| 运输方式 | 稳定标识 `Express/Air/Sea/Customer Pickup/Other`；词典有 5 键；客户详情已 `t()`；列表原值 | 标识不翻译；展示一律 `t()`/`shippingMethodLabel`；新增运输方式（P26：陆运/客户货代）同步四语言键与内部标签 |
| 订单状态 | `OrderStatusBadge` 10 个旧状态四语言完整（`orderStatus.ts` + `CM`）；`OrderStatusBadge` 以 `customerLocale` 取词 | ✅ 保留；V1 正交维度新增 `StatusBadge`（附录 B）；未知状态客户不得显示原始码 |
| 方案/审批/预占枚举 | 原始码直出（P0-1） | 客户四语言映射；内部中英映射；未知值兜底 |
| 历史事件 | 服务端英文标签 + 原始 eventType | 客户：按事件类型四语言 + 用户文本原文；内部：中英标签；原因仅白名单 |
| 单位 | `PCS` 与译文混用；`/ pc` 有键未全用 | 统一 `unit.pcs`（件/piezas/pièces）与 `PCS` 代码；`/ pc` 统一；CBM、kg、cm 为国际单位保留并附中文说明（内部） |
| 时区 | 存储 UTC；订单编号时区沿用既有（P30 核验）；客户日期 UTC 展示 | 业务时区全局统一（沿用订单编号时区，不默认用户本地时区）；带时间的展示显式 `UTC`；P30/P31 报表与导出标注时区与口径 |
| 数字 | `toLocaleString` 仅内部仓库卡片；多数整数直接显示 | 数量整数无需分组；金额用 `customerUsd`/整数分；大数（≥10,000）在报表用 locale 分组；不得因语言改变数值 |

### 2.6 RTL 与 bidi 结论

- V1 四种客户语言 `en / zh-CN / es / fr` **全部为 LTR**；内部中/英亦为 LTR。**V1 不做 RTL 布局适配**，不增加 RTL 开关或镜像逻辑；不引入 `dir="rtl"` 分支。
- 保留 `dir="ltr"` 默认；新代码优先使用逻辑属性（`margin-inline-*`/`padding-inline-*`/`inset-inline-*`）以降低未来 RTL 成本，但不作为验收项。
- **bidi 安全**：用户自由文本（备注、取消原因、拒收原因、售后原因、包装要求）与业务标识（SKU、订单号、邮箱、电话）可能含 RTL 字符或双向控制符。V1 要求：自由文本容器加 `dir="auto"`（或 `unicode-bidi: plaintext`）、`break-words`/`overflow-wrap:anywhere`、不参与翻译；标识用 `font-mono` + `dir="ltr"` + `break-all`。禁止在 UI 中插入不可见 bidi 控制字符。

### 2.7 无障碍与移动端审计

#### 2.7.1 无障碍（WCAG 2.2 AA 目标）

| 项 | 现状 | 证据 | V1 要求 |
|---|---|---|---|
| 对话框焦点管理 | 部分缺失 | 好：`SideDrawer.tsx:114-206`、`InventoryRegistrationDialog.tsx:32-55,98-111`；差：`CartView.tsx:564-609`、`AdminCatalogView.tsx:519-571`、`AdminCustomersView.tsx:970-1086` | 统一 `ConfirmDialog`/`StepUpDialog`；焦点圈闭、初始焦点、Esc、恢复、滚动锁、`aria-labelledby/describedby`；破坏性不点遮罩关闭 |
| 表单标签 | 多数良好（包裹式 label）；4 处搜索缺名；客户 `required` 依赖浏览器原生校验 | `CustomerCatalogView.tsx:243-252`、`AdminCatalogView.tsx:123-131`、`InventoryView.tsx:130-138`、`AdminCustomersView.tsx:540-548`；`AccountSettingsView.tsx:36-39`、`RealAuthGate.tsx:200-219` | 搜索加可访问名；客户表单 `noValidate` + 本地化错误；错误 `aria-invalid`/`aria-describedby` + 摘要；不依赖原生气泡 |
| 选择状态 | 部分缺失 `aria-pressed` | `CartView.tsx:473-488`、`ApprovalsView.tsx:236-247`；正例 `ProductGallery.tsx:88,110`、`AdminCatalogView.tsx:136,145` | 所有切换/单选可感知选中态；tablist/radio 语义 |
| 图标按钮名称 | 图片管理仅 `title` 且 28px；`HelpTooltip` 英文后缀；内部 `Sign out` aria 英文 | `AdminCatalogView.tsx:811-839`；`HelpTooltip.tsx:64,110`；`RealTopbar.tsx:88` | `aria-label` + 视觉 tooltip；≥44px 触控区（移动）；可访问名本地化 |
| 对比度 | 多处不达标（§2.2 P1-9） | 2.56–3.77:1 实测 | 按 §3.2 token；正文/小字 ≥4.5:1；非文本 ≥3:1 |
| 标题/地标 | 客户/内部页面标题层级不统一；无 skip link | `CustomerCatalogView.tsx:238`；`AdminCatalogView.tsx` 无 h1；`RealWorkspace.tsx:184,304` | 每页一个 h1（`PageHeader`）；section h2；skip link；`main id="main"` |
| 键盘 | 主流程可键盘（画廊、抽屉、日历、组合框、数量）；上传不可键盘；`role=button` 订单卡有键盘处理 | `AdminCatalogView.tsx:771-793`、`ImportView.tsx:120-132`；`OrdersView.tsx:734-746` | 所有功能键盘可达；行打开用链接/按钮而非仅 `onClick`；组合框保留方向/Enter/Esc |
| 减动效 | 全局 + 共享元素 + 抽屉 + 登记框 | `index.css:183-190`、`CustomerCatalogView.tsx:135`、`SideDrawer.tsx:54-56` | 新动效全部遵守 `prefers-reduced-motion`；无自动播放/无限动画（除 loading spinner，需可接受） |
| 读屏公告 | 部分 `role=alert/status`；成功提示有时仅视觉 | `CartView.tsx:269-273`、`RealWorkspace.tsx:464`、`OrdersView.tsx:714-723`、`:1560-1577` | 成功 `role=status`（polite）；错误 `role=alert`；异步加载 `aria-busy`；不抢焦点；toast 同时保留页内消息 |
| 状态不靠颜色 | 徽章有文字；部分问题提示仅色块+图标+文字（可） | `OrderStatusBadge`、`CartView.tsx:438-445` | 所有状态含文本/图标；图表提供表格/文字替代 |
| 语言与 `lang` | 客户 ✅；内部 ❌ | `RealAuthGate.tsx:54-58`；`index.html:2` | 同步 `<html lang>`；外文/用户语言片段 `lang`；四语言 aria-label |
| 放大/回流 | 390 断点大体可用；长法语/西语未逐页验证 | 现有 E2E 仅部分页面无溢出 | 320 回流检查；1280@200% 缩放；四语言按钮换行/不截断关键文案；无页面级横向滚动 |
| 触控目标 | 多处 <44px | §2.2 P1-12 | 移动 ≥44×44；桌面 ≥40；间距 ≥8 |
| 图表（P30） | 未实现 | — | 颜色+标签+数值；表格替代；口径 tooltip；键盘可读 |

#### 2.7.2 移动端

| 页面/组件 | 现状 | 风险 | V1 设计 |
|---|---|---|---|
| 客户顶栏 | `flex-wrap`；语言选择 + 购物车 + 用户 + 退出 | 390 可能换行 2 行；用户元数据 180px；新增通知/账户入口更挤 | 保留 `real-user-meta` 与可见 Sign out；移动端语言控件压缩为 Globe 图标 + 原生 select（仍可键盘/触屏）；新增铃铛；必要时将用户元数据改为仅显示名（截断） |
| 客户导航 tabs | 横向滚动、`min-h-40` | 新 tab 增多时滚动；字号 12px | 保持横向滚动 + 渐变边缘提示；`aria-current`；移动端底部安全区 |
| 产品网格 | 2/3/4/5 列；`aspect-[4/3]`；懒加载 | 长标题截断 2 行；长库存徽章换行 | 保留；卡片 `min-w-0`；价格/库存徽章允许换行；图片固定比例避免 CLS |
| 订购抽屉 | `SideDrawer` 移动全宽；内容滚动；底部无固定操作 | 数量+按钮行在 390 可能拥挤；无 footer 固定加购 | 订购按钮保留行内（现有测试依赖）；V1 可加 sticky 底部汇总（仅在有空间/不遮挡时）；校验错误滚动到首个错误 |
| 购物车 | 行内多控件（- 数量 + 保存 删除）在 390 换行；确认弹窗底部抽屉 | 36px 按钮；弹窗无焦点管理；长错误挤出 | 取消/保存按钮 ≥44px；行内两行布局；确认弹窗底部 sheet + 焦点管理 + 滚动；提交按钮全宽 |
| 订单列表/详情 | 客户详情在列表底部 | 长列表点击无反馈；详情内方案/历史很长 | P08 迁入 Drawer（移动全屏，sticky 头/底）；列表卡片 44px；取消确认在 Drawer 内联面板（保持现有） |
| 内部侧栏 | <1024 抽屉；焦点圈闭、Esc、遮罩、恢复焦点 | 已有实现良好；导航组变多后滚动 | 保留实现；分组可折叠；侧栏 `overflow-y-auto`；当前项滚动入视口 |
| 内部表格 | `min-w-[680/760px]` + `overflow-x-auto` | 390 横向滚动可接受但操作列易被忽略 | V1 列表页移动端改记录卡（关键字段 + 打开按钮）；仅导入差异/对账等表格保留横向滚动 + 首列吸附 |
| 内部筛选/页头 | 折叠为搜索+按钮；部分操作在卡片内 | 新页面筛选项多时拥挤 | `FilterBar` 移动端收进“筛选 (n)”sheet；主操作固定底部或页头主按钮 |
| 内部 Drawer | `SideDrawer` 移动全宽；已有 E2E 断言宽度 ≥ viewport-1 | 分节多、表单长时需双滚动避免 | Drawer 内单一滚动区；头/尾 sticky；tab 分节横向滚动或下拉；关闭/返回明确 |
| 上传/图片工作台 | 目前单文件隐藏 input | 手机无法拖拽/粘贴；需选择文件/拍照 | 可见“选择图片”按钮（`accept="image/*"`，可 `multiple`）；拖拽/粘贴为桌面增强；人工匹配用列表卡片 + 抽屉确认 |
| 经营看板 | 未实现 | 图表/表格在手机溢出 | KPI 1 列/2 列；图表横向滚动或简化柱状；表格→卡片；下钻全屏 Drawer |
| 表单 | 移动输入 16px 规则；`inputMode` 部分缺失 | 数字键盘/日期/长表单 | 全部数值字段 `inputMode="numeric/decimal"`；金额两位小数限制；粘性提交栏；错误摘要滚到顶部 |
| 安全/step-up | 未实现 | 2FA 输入/恢复码在手机难操作 | 6 位数字分格/单输入（`inputMode=numeric`、`autocomplete=one-time-code`）；恢复码复制/下载；底部 sheet |

### 2.8 现有自动化证据与缺口

| 检查 | 现有证据 | 缺口 |
|---|---|---|
| 前端 i18n 单测 | `tests/customerLanguage.test.ts`（6 tests）——四语言/回退/日期/金额/国家/备注/CSRF；本次运行 **6 passed** | 无“客户可见字面量 100% 入词典”“无原始枚举/硬编码”守卫；无 `Cancel`/缺失键测试；无首次登录保留测试 |
| 客户四语言 Real E2E | `real-catalog.spec.ts:277-292`、`real-orders.spec.ts:225-248` | 仅目录/购物车局部；未覆盖订单详情、历史、枚举、错误；未覆盖 zh-CN/es 全页；未断言 `Cancel` 文案 |
| 内部语言 E2E | `round2-admin.spec.ts:136+` 在 1440/390 遍历 7 页面断言关键标签；`real-admin-shell.spec.ts` 中文切换 | 仅关键标签；新页面未覆盖；无 `html lang` 断言 |
| 响应式/溢出 | `real-catalog` 列数断言；`real-orders` 无横向溢出；`real-admin-shell` 多宽度 | 四语言长文案、新 Drawer/表格、筛选 sheet 未覆盖 |
| 无障碍 | 无 axe/自动化；手工路径部分 | 需补 `@axe-core/playwright`（需 Lead 批准依赖）或自写焦点/Esc/Tab 断言；对比度脚本；键盘走查清单 |
| 视觉回归 | `docs/ui-review/**` 截图（111 张） | 四语言新截图缺失；对比度/弹窗截图缺失 |
| 本审计执行 | `npx vitest run tests/customerLanguage.test.ts` → 6 passed | 其余测试由 QA/Lead 执行；本文不宣称通过 |

### 2.9 可直接实施的 5 项高优先级修复

> 目标：在 4B-06 出口前把 P02.2 从“骨架正确”推进到“客户可见四语言完整、错误可理解、键盘/对比度可用”。以下 5 项均为**可直接在现有文件落地**的增量；不改变业务状态机/API 语义（F3 新增客户端错误映射层，可先不改后端；后续 P09/P18 等新错误码沿同一入口登记）。共享文件（`RealWorkspace.tsx`、`RealAuthGate.tsx`、`customerMessages.ts`）按 `TEAM_CHARTER` 由 Lead/UI-UX 确认后修改。

#### F1（P0）客户订单/列表四语言补全（`OrdersView.tsx` + `customerMessages.ts`）

1. **枚举映射**：新增 `customerEnumLabel`（或 `customerMessages` 导出 `customerPlanStatus/customerPriceApprovalStatus/customerAcceptanceOutcome/customerReservationStatus`）：
   - 方案状态：`SUBMITTED` 已提交待确认 / `ACCEPTED` 买方已接受 / `REJECTED` 买方已退回 / `SUPERSEDED` 已被新方案替代 / `CONFIRMED` 已确认（es/fr 对应，见附录 B）。
   - 价格审批：`NOT_REQUIRED` 无需审批 / `PENDING` 待业务管理员审批 / `APPROVED` 已批准 / `REJECTED` 已驳回 / `SUPERSEDED` 已失效。
   - 接受结果：`ACCEPTED` 已接受 / `REJECTED` 已拒绝。
   - 预占状态：`ACTIVE` 有效 / `EXPIRED` 已过期 / `RELEASED` 已释放。
   - 未知值：客户显示本地化“状态更新中”，**不显示原始码**；内部显示中英标签 + 原始码小字。
2. **历史**：客户分支不渲染 `event.eventType`；按 `eventType` 映射四语言标签（`SUBMITTED` 已提交 / `LINES_MODIFIED` 数量已修改 / `CANCELLED` 客户已取消 / `ADMIN_CANCELLED` AOKING Direct 已取消 / `PLAN_SUBMITTED` 方案已提交 / `PLAN_ACCEPTED` 买方已接受方案 / `PLAN_REJECTED` 方案已退回 / `PRICE_APPROVED` 改价已批准 / `PRICE_REJECTED` 改价已驳回 / `CONFIRMED` 订单已确认并预占库存 / `RESERVATION_EXPIRED` 预占已过期 / `RESERVATION_EXTENDED` 预占已延期 / `RESERVATION_RELEASED` 预占已释放）；`event.reason` 中用户输入原文保留；服务端英文前缀不再重复显示（建议后端客户 DTO 拆为 `eventType + userReason`，前端在过渡期可解析 `"Label — reason"` 但需测试）。取消原因改用 `customerSystemNote`（默认 `Customer cancelled before confirmation.` 已有键）。
3. **缺键与硬编码**：补 `updated`、`The price change was declined...`、`The buyer returned this plan to sales.`、`A plan is active...`、`The SKU could not be added to the cart.`、`Cancel`；`My company orders`/`All accounts...` 包 `t()`；`/ pc` 用 `t('/ pc')`；列表 `t(order.shippingMethod)`；`PCS` 改单位键。
4. **测试**：新增 `tests/customerMessagesCoverage.test.ts` 或扩展现有测试：扫描订单/购物车/目录/画廊/账户/登录中的 `t('...')`/`text('...')` 字面量 ⊆ 词典；断言四语言下详情不出现 `/^(PENDING|ACCEPTED|SUBMITTED|PLAN_|EXPIRED|ACTIVE)$/` 原始码；四语言关键文案断言。

#### F2（P0）客户商品数据与购物车文案（`CartView.tsx`、`CustomerCatalogView.tsx`、`ProductGallery.tsx`、`customerMessages.ts`、可选 `cart/service.ts`）

1. **商品/颜色**：`customerContent(locale, item.productTitleEn, item.productTitle)`、`customerContent(locale, item.colorNameEn, item.colorName)`；订单行同理（`line.productTitle/colorName` 已在 DTO 中）。es/fr 无资料时回退英文（合规）。
2. **购物车问题文案**：新增 `customerIssueText(locale, issue)`（客户端受控映射）：
   - `This product is no longer published.` → 商品已下架/停售；
   - `This SKU is discontinued.` → 该规格已停售；
   - `Your company is no longer authorized for this brand.` → 企业已不再授权该品牌；
   - `Only (\d+) PCS are currently available for this line.` → 该行当前仅可售 N 件；`Only (\d+) PCS are currently available for (SKU).` → `${sku} 当前仅可售 N 件`；
   - `This product is no longer published.`/受限行同理；未知 issue 显示本地化通用“该商品当前不可订购”，原文放 `details`（仅内部/调试不可见客户原文？客户默认不显示英文原文；可记录 console 仅开发）。
   - 长期：后端 `issues` 改 `{code, params}`（P07/P15 时统一）。
3. **硬编码与术语**：`In cart:` 用 `customerMessage(locale, 'In cart: {count}', {count})`；`PCS available` 用键；`PCS` 用单位键；帮助文案改业务语言（“提交后生成待确认申请，不锁定库存；业务员会核实价格与库存”，不含 `PENDING_CONFIRMATION`）；`priceNote` 改为按 `pricingVersion/pricingMode` 的客户端键（P15 前可保留现键但删去内部阶段字样）。
4. **测试**：zh-CN 购物车/订单断言显示中文商品名/颜色（fixture 有中文字段）；四语言断言 `issues` 文案；缺键扫描。

#### F3（P0）服务端错误客户化映射（新 `src/i18n/customerErrors.ts` + 各客户视图替换）

设计（详见 §3.4）：

```ts
// src/i18n/customerErrors.ts（草案，不改业务 API）
import { AuthApiError } from '../auth/api';
import { customerText, customerMessage, type CustomerLocale } from './customerMessages';

export interface CustomerErrorContext {
  locale: CustomerLocale;
  fallbackKey?: string; // 例如 'The request failed.'
}
// 1) 按稳定 code 映射；2) 按已知英文 message 映射；3) 参数化；4) 安全回退
export function customerErrorMessage(error: unknown, context: CustomerErrorContext): string;
export function customerFieldErrors(error: unknown, context: CustomerErrorContext): Record<string, string>;
```

- 首批 code：`invalid_credentials`、`rate_limited`、`weak_password`（含 `Password must be at least 12 characters.` 等 4 条 message）、`same_password`、`invalid_current_password`、`session_expired`、`session_changed`、`invalid_locale`、`forbidden`、`account_inactive`、`brand_not_authorized`、`product_unavailable`、`sku_unavailable`、`insufficient_stock`、`moq_not_met`、`cart_version_conflict`、`cart_empty`、`order_not_found`、`order_status_conflict`、`active_plan_exists`、`order_version_conflict`、`no_change`、`invalid_lines`、`privacy_violation`、`plan_not_acceptable`、`acceptance_invalid`、`idempotency_conflict`、`daily_sequence_exhausted` 等（以实际返回为准；未知 code 回退）。
- 过渡期匹配 `message` 精确串（含参数化正则）以覆盖当前未带 code 的旧调用；新增接口必须带 code。
- 视图替换：`CartView` 的 `formError/lineErrors`、`OrdersView` 的 `localizedError/actionError/setNotice`、`AccountSettingsView` 的 `error`、`CustomerCatalogView` 的 `addError`、`RealAuthGate` 的登录/改密错误、`CataloguePreviewView` 错误（预览为内部，保留内部展示）。
- 错误展示规范：字段错误 → 顶部摘要（可点击定位）+ 字段下方；全局错误 → `role=alert` 卡片，保留用户输入；不显示 stack/内部表名/SQL/状态码；可加“参考编号”（若后端提供请求 ID，否则不加）。
- 客户 `ErrorBlock` 统一走 `customerErrorMessage`；未知错误显示本地化安全文案（如“操作未完成，请重试或联系业务员”），不显示英文原文；内部仍保留“中文摘要 + 技术详情”（现有 `ErrorBlock`）。
- 测试：对每个首批 code × 4 语言断言；对未知错误断言不回显原始英文/堆栈；对弱密码 4 条与购物车 5 条参数化断言。

#### F4（P1）首次登录语言保持 + 词典/预览小缺口

1. `RealAuthGate.tsx:37`：`user ? normalizeCustomerLocale(user.preferredLocale ?? loginLocale) : loginLocale`；登录成功后若账户 `preferredLocale` 为空，保留设备登录语言（不静默写账户）；用户显式切换时仍 `saveCustomerLocale` 写账户；登出回到设备语言。
2. 补 `Cancel`、`updated` 等缺键（F1 已列）；词典完整性测试。
3. `PreviewLanguageProvider`：可选 `storageKey="aoking.preview.locale"`（`sessionStorage`），切换后重选企业保持；不写客户账户/不写 `aoking.login.locale`；`CataloguePreviewView` 仍可“重置预览语言”（可选）。
4. 测试：登录页 `selectOption('es')` → 登录 → 断言界面 es 且 `customer-language` = es；Mock 一个 `preferredLocale='fr'` 账户 → 以 fr 为准；预览切 fr → 换企业仍 fr → 客户账户偏好未变。

#### F5（P1）对话框/对比度/键盘可达性

1. 新增 `ConfirmDialog`（§4.3），替换：
   - `CartView.tsx:564-609`（提交确认；移动底部 sheet；初始焦点“返回/取消”；Esc=返回；提交中禁用关闭；`aria-labelledby/describedby`；`role=dialog` + `aria-modal`）。
   - `AdminCatalogView.tsx:519-571`（下架/SKU 停用影响预览；复用 `ImpactOrdersList`；默认焦点“保持当前状态”）。
   - `AdminCustomersView.tsx:970-1086`（临时凭据/客户停用影响；临时凭据对话框重点：复制按钮、关闭；不自动复制、不进日志）。
   - 可选：`AdminCatalogView` 图片删除/排序等轻操作仍直接执行（不在本次）；后续 P04 用统一确认。
2. 上传控件：`UploadButton`（可见按钮 + `sr-only` input 或 `ref.click()`；`aria-describedby` 说明大小/类型/数量；失败 `role=alert`）；替换 `AdminCatalogView` 图片上传、`ImportView` 文件选择；P04/P05 沿用。
3. 对比度：
   - 新增 token（§3.2）：`--orange-text: #c24400`（5.10:1）、`--orange-strong: #ed5610`（hover/focus 非文本 3.54:1）、`--focus: #ed5610`；正文/链接橙色用 `--orange-text`；橙色填充按钮文字用 `--ink`（6.31:1）；不再用 `text-white` 于 `#ff681e`。
   - 状态徽章文本用 700/800 级（附录 B）；`bg-emerald-600 text-white` → `bg-emerald-700 text-white`（5.48:1）或 ink on emerald-500；`text-slate-400` 改 `--muted`（5.20:1）或 `text-slate-500`（4.76:1）；侧栏组标签 `#a3a4a4` → `--muted`；面包屑 `/` 装饰可保留但 `aria-hidden`。
   - 新增对比度脚本（`scripts/v1/check-contrast.mjs` 或测试）对 token/常用 Tailwind 组合告警（可选）。
4. 其他 a11y 同步：搜索 `aria-label`；`delivery-method` 加 `aria-pressed`（或 `role=radio`）；`ApprovalsView` tab `aria-pressed`；`HelpTooltip` 可访问名/关闭按钮本地化；`RealTopbar` Sign out aria 本地化；客户表单 `noValidate` + 本地化错误（F3）。
5. 验收：`CartView` 确认弹窗键盘完整（Tab 圈闭、Shift+Tab、Esc、焦点回到“Review and submit order”）；上传按钮可 Tab/Enter/Space 触发文件选择；axe 扫描（如引入）无 serious/critical；对比度脚本关键 token ≥4.5:1；现有 `tests/customerLanguage.test.ts`、`tests/ordersDrawer.test.tsx`、`tests/round2Ui.test.tsx`、Real E2E 不退化（`delivery-date-cancel`、`impact-dialog`、`temp-credential` 等选择器保留）。

---

## 3. V1 设计系统与信息架构

> 设计原则：**保留现有橙/黑/白 FactoryOS 视觉与低密度卡片语言**；不整体改版、不引入新 UI 框架/组件库；以“少点击、状态清楚、权限可解释、错误可恢复、四语言不欠债、手机可用”为优先级。所有新页面必须在本文的 token、shell、组件与验收规则内实现。

### 3.1 视觉原则与保留项

1. **品牌**：墨黑 `#151515` + 暖白 `#f8f8f6` + 单橙 `#ff681e`；橙色是强调色，不是正文色。AOKING Direct lockup 由 `BrandLockup` 统一。
2. **布局**：内部桌面 248px 固定侧栏 + 74px 顶栏 + 最大 1660px 内容区；客户顶栏 + 内容区最大 1660px；卡片圆角 16–17px、按钮 9–12px；留白充足、信息密度中等（表格可紧凑）。
3. **语气**：内部专业、直接、可操作；客户清晰、克制、不暴露内部流程；错误文案说明“发生了什么 + 下一步”，不指责用户、不堆术语。
4. **状态可视化**：主状态 + 正交维度（财务/库存/履约/风险/审批）独立徽章，不合并成一个 `status`；颜色 + 文本 + 图标，不靠颜色单独传意。
5. **不做的**：不改暖白/墨黑/橙主色；不引入侧边 dock/多主题/暗黑模式（V1 不需要）；不用连续动画/3D/游戏化；不把内部 DTO 直接渲染到客户页面；不新增 `Localized` 用法。
6. **动效**：150–220ms ease-out；共享元素转场仅客户目录（已有）；所有动效尊重 `prefers-reduced-motion`；loading 用骨架/行内 spinner，不用全屏遮罩。
7. **图标**：`lucide-react` 16/18/20px；装饰图标 `aria-hidden`；图标按钮必须 `aria-label` + 可见 tooltip/文本（不能只有 `title`）。
8. **密度**：桌面表格行高 40–44px；表单控件 ≥40px（触控场景 ≥44px）；客户按钮 ≥44px；最小正文 13px（内部）/14px（客户），元信息 ≥11px 且对比度 ≥4.5:1；禁止 9–10px 承载关键信息。

### 3.2 颜色与对比度 token

在 `src/index.css` 现有变量基础上**增量**添加语义 token（保持旧变量兼容）：

```css
:root {
  /* 现有品牌 token（保留） */
  --ink: #151515;
  --ink-soft: #3f4142;
  --muted: #6b6d6f;
  --line: #e8e8e6;
  --surface: #ffffff;
  --bg: #f8f8f6;
  --orange: #ff681e;          /* 仅填充/装饰/大图标，不用于白底正文/小字 */
  --orange-strong: #ed5610;   /* hover/焦点（白底 3.54:1，满足非文本 3:1） */
  --orange-pale: #fff1e8;
  --orange-deep: #c24400;     /* 白底橙色文本/链接/细边框（5.10:1） */
  --green: #16775b;
  --green-pale: #eaf7f0;
  --red: #bf3f28;
  --red-pale: #fff0ed;
  --yellow: #8a5d00;
  --yellow-pale: #fff7e5;

  /* V1 增量语义 token（建议命名，可等价替换） */
  --ink-secondary: #55585a;   /* 白底 ≥6.5:1 */
  --text-muted: #6b6d6f;      /* 白底 5.2:1；替代 text-slate-400 承载文本 */
  --line-strong: #cfcfcb;
  --focus: #ed5610;           /* 全局 outline；白底 3.54:1 */
  --overlay: rgba(15, 23, 42, 0.45);
  --success-strong: #047857;  /* 白字 5.48:1；emerald-50 底 5.21:1 */
  --success-bg: #ecfdf5;
  --danger-strong: #b91c1c;   /* 白字 6.47:1；rose-50 底 5.72:1 */
  --danger-bg: #fff1f2;
  --warning-text: #92400e;    /* amber-50 底 6.84:1 */
  --warning-bg: #fffbeb;
  --info-text: #0369a1;       /* sky-50 底 5.57:1 */
  --info-bg: #f0f9ff;
  --orange-text: #c24400;     /* 白底 5.10:1 */
  --orange-bg: #fff7ed;
  --orange-border: #fed7aa;
}
```

**对比度实测表（WCAG 2.x 相对亮度）**：

| 组合 | 对比度 | 判定 | 用法 |
|---|---|---|---|
| `#ff681e` on `#fff` | 2.90 | ❌ 正文/大字号/非文本均不足 | 仅作大面积填充、装饰、大图标；不承载文字/细边框/焦点 |
| `#fff` on `#ff681e` | 2.90 | ❌ | **禁用**于按钮/徽章文字；橙色按钮用 `#151515` 字（6.31） |
| `#151515` on `#ff681e` | 6.31 | ✅ | 主按钮（`.fo-btn-primary` 已如此）、橙色标签上的字 |
| `#c24400` on `#fff` | 5.10 | ✅ | 链接、价格/强调文本、选中态文字 |
| `#ed5610` on `#fff` | 3.54 | ✅ 非文本/大字号 | 焦点环、hover 填充；不用于小字 |
| `#6b6d6f` on `#fff` / `#f8f8f6` | 5.20 / 4.89 | ✅ | 元信息、说明、占位符 |
| `#94a3b8` (slate-400) on `#fff` | 2.56 | ❌ | 不用承载文本（图标/分隔装饰需谨慎） |
| `#a3a4a4` on `#fff` | 2.50 | ❌ | 侧栏分组标签改 `--muted` |
| `#c0c0c0` on `#fff` | 1.82 | ❌ | 仅装饰（`aria-hidden`） |
| `#16775b` on `#fff` / `#fff` on `#16775b` | 5.49 | ✅ | 成功文本/按钮 |
| `#047857` on `#ecfdf5` / `#fff` on `#047857` | 5.21 / 5.48 | ✅ | 成功徽章/成功按钮（替代 emerald-600） |
| `#059669` on `#ecfdf5` / `#fff` on `#059669` | 3.58 / 3.77 | ❌ | 文本/按钮禁用；改 emerald-700 |
| `#be123c` on `#fff1f2` / `#fff` on `#be123c` | 5.72 / 6.29 | ✅ | 危险徽章/按钮 |
| `#92400e` on `#fffbeb` | 6.84 | ✅ | 警告徽章 |
| `#0369a1` on `#f0f9ff` | 5.57 | ✅ | 信息徽章 |
| `#9a3412` on `#fff7ed` | 6.88 | ✅ | 橙色提醒徽章 |
| `#ffffff` on `#151515` | 18.26 | ✅ | 深色按钮/导航激活 |
| `#ff681e` on `#171717` | 6.19 | ✅ | 深色侧栏激活图标 |

**状态色调映射（统一）**：

| 语义 | 文本/图标 | 背景 | 边框 | 适用 |
|---|---|---|---|---|
| neutral | `slate-600`/`ink-soft` | `slate-100` | `slate-200` | 草稿、未开始、无 |
| info | `#0369a1` | `#f0f9ff` | `#bae6fd` | 已收款、处理中 |
| success | `#047857` | `#ecfdf5` | `#a7f3d0` | 已确认、已结清、已发货、已完成、启用、已上架 |
| warning | `#92400e` | `#fffbeb` | `#fde68a` | 待处理、部分到账、预留将到期、待审批 |
| orange | `#9a3412` | `#fff7ed` | `#fed7aa` | 超期、冻结、需关注、已改价 |
| danger | `#be123c` | `#fff1f2` | `#fecdd3` | 驳回、异常、冲销、停用、缺货 |

- 现有 Tailwind 类：把 `bg-emerald-600 text-white` 改 `bg-emerald-700 text-white`；`text-orange`/`#ff681e` 文本改 `text-[var(--orange-text)]`；`text-slate-400` 文本改 `text-[var(--text-muted)]`；`bg-[#ff681e] text-white` 改 `bg-[var(--orange)] text-[var(--ink)]`（或 `.fo-btn-primary`）。
- 不得在新增代码中引入新色相；图表系列色：`#ff681e`（主）、`#151515`（次）、`#16775b`、`#0369a1`、`#8a5d00`，并始终配合标签/数值/表格。

### 3.3 排版、间距、圆角、阴影、图标、动效

| 项 | 规范 |
|---|---|
| 字体 | `Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif`（现状）；等宽 `ui-monospace, SFMono-Regular, Menlo, ...`；**不引入外部字体 CDN**（离线/隐私/性能）；若需 Inter 本地化由 Lead 评估 |
| 字号 | 客户正文 14px、辅助 12px、标题 18–24px；内部正文 13–14px、表格 12px、辅助 11–12px、页标题 20–24px；禁止 <11px 承载关键信息；移动输入 16px（现有全局规则保留） |
| 行高 | 正文 1.5–1.6；标题 1.2–1.3；表格 1.35–1.45 |
| 字重 | 正文 400–500；标签/表头 600–700；标题/金额 700–800；避免 900 大面积 |
| 间距 | 4px 基准：4/8/12/16/20/24/32；卡片内 16–20；页面区块 16–24；表单行 12–16 |
| 圆角 | 卡片 16–17px；输入/按钮 9–12px；徽章/胶囊 999px；抽屉 0（右侧）/移动全屏；弹窗 16–20px |
| 阴影 | 卡片 `--shadow`；浮层/弹窗 `--shadow-popover`；避免重阴影堆叠 |
| 图标 | 16/18/20px；与 12–14px 文本对齐；按钮内图标 `shrink-0`；纯图标按钮 `aria-label` + `title`（可选） |
| 动效 | 150ms（hover/焦点）、200ms（抽屉/弹窗）、320ms（共享元素）；`ease-out`；`prefers-reduced-motion` 下 0ms；不用无限循环动画（loading 除外） |
| 层级 | 顶栏 30、侧栏 50、遮罩 40、抽屉 90、弹窗 95–100、tooltip/组合框 70–80、toast 110；禁止随意 `z-[9999]`；同一层级不得叠加两个模态 |
| 焦点 | `:focus-visible` 2px `--focus` + 2px offset；深色/橙色底上用 `#fff`/`#151515` 对比环；禁止 `outline:none` 无替代 |

### 3.4 i18n 架构与文案规范

#### 3.4.1 客户四语言（`src/i18n/**`，UI/UX 维护）

- **资源结构**：继续以 `customerMessages.ts` 为唯一资源（英文原文作 key；`zh-CN/es/fr` 必填）。V1 可拆分为 `customerMessages/{common,catalog,cart,orders,payments,logistics,afterSales,quickOrder,notifications}.ts` 再由 `customerMessages.ts` 聚合；**拆分不得改变 `customerText/customerMessage/...` 的导出签名**，避免全量改动。
- **key 规则**：英文完整句/短语；带参数用 `{name}`；复数用成对 key（`... {count} line` / `... {count} lines`）或 `Intl.PluralRules` 辅助；同一概念只用一条 key，禁止近义重复；不把用户数据拼进 key；不在 key 中写死商品/客户名。
- **调用规则**：
  1. 客户页面只允许：`useCustomerLanguage().t(key)`（字面量）、`customerMessage(locale, key, params)`、`customerContent(locale, en, zh)`、`customerDate/customerUsd/customerCountryName/customerCalendar*`、`customerErrorMessage(err, locale)`、`customerEnumLabel(kind, value, locale)`、`customerSystemNote(locale, note)`。
  2. **禁止** `t(variable)`（服务端自由文本/动态拼接）；**禁止** `t(\`...\`)` 模板串；**禁止**在客户 JSX 写英文/中文文案；**禁止**在客户页面使用内部 `t(en,zh)`、`Localized`、`internalLanguage`。
  3. 业务资料：`customerContent(locale, english, chinese)`；P03 增加多语言字段后升级为 `customerContentFor(field, locale, fallbackEn)`（按 `en → 目标语言` 回退；es/fr 无资料回退英文；不编造翻译）；SKU、品牌、订单号、业务 ID、HS Code 不翻译。
  4. 单位/金额：金额始终 USD、整数分；`customerUsd` 已保证；负数用 `−`；`PCS` 用 `unit.pcs`（件/piezas/pièces）或 `PCS` 代码（表格列头/贸易字段）；日期用 `customerDate`（UTC）；时间带时区标签。
  5. 用户输入（备注、原因、包装要求、售后描述）**永不翻译**，保留原文并 `dir="auto"`；系统生成备注必须结构化（`noteCode + params`）或进入 `customerSystemNote` 白名单（P08 起逐步替换 `priceNote/customerVisibleNote/cancelReason`）。
- **错误码映射**：`AuthApiError.code` 是主键；`customerErrors.ts` 维护 `code → key/params` 与过渡期 `message → key/params`；未知错误 → `customerText(locale, 'The request failed.')` 的安全兜底，不显示原英文/堆栈；字段错误（422 `details.fieldErrors`）映射到字段；冲突（409）提示刷新并保留草稿。
- **枚举映射**：所有客户可见枚举（方案、审批、预占、财务、履约、售后、档位）经 `customerEnumLabel(kind, value)`；未知值 → 本地化“更新中/状态未知”，**绝不直出原始码**；内部同理（中英）。
- **系统备注**：`customerSystemNote` 保留用户文本，仅翻译已知系统模板；V1 目标是把 `customerVisibleNote/cancelReason/priceNote` 改为结构字段（P08/P27 落地），过渡期用正则 + key 映射。
- **回退与完整性**：英文为基准；缺失/空值/非法 locale → 英文；新增 key 必须三语非空；CI/单测校验 237+ 键完整、客户文件字面量 ⊆ 词典、无原始枚举/硬编码（§7.2）。
- **预览**：使用 `PreviewLanguageProvider`（本地/会话级），不写客户账户偏好、不写 `aoking.login.locale`；预览里所有客户文案与校验复用客户路径，但网络层只读。

#### 3.4.2 内部中英（`useInternalLanguage`）

- **新页面（P03–P38）统一**：`const { t, language } = useInternalLanguage();` + 显式 `t('English', '中文')`；或用 `text(en, zh)` 本地 helper（同 `OrdersView`）；**不新增 `Localized`**。`Localized`/`EN_TO_ZH`/`ZH_TO_EN` 仅用于既有 7 个页面，不扩展新词条除非修复缺陷。
- **动态计数/参数**：在调用处拼参数，例如 `t(\`${n} orders\`, \`${n} 个订单\`)`；中英文都完整；避免中文分支丢信息（现有 `OrdersView` 的方案保存提示即反例：中文只显示“方案 vN 已保存”，丢失审批状态；新页面中文须保留同等语义）。
- **枚举/状态**：内部也用 `StatusBadge` 中英标签；原始码仅在“技术详情/审计详情”中作为次级信息出现。
- **日期**：内部列表/详情默认英文日期格式（既有决定）；日期时间需标注时区（业务时区/UTC）；新报表在页头标注“业务时区”。
- **错误**：沿用“中文摘要 + 技术详情可展开”模式（`ErrorBlock`/登记对话框）；HTTP 403/404/409/422 分别给出可操作提示；5xx/网络保留重试；幂等操作“结果未确认”必须查询最新状态（正例：`InventoryRegistrationDialog.tsx:56-89`）。
- **审计/日志/通知**：内部事件动作名有中英标签；`details` 仅授权可见；敏感字段脱敏。

#### 3.4.3 文案风格（内部 / 客户）

| 场景 | 内部（中/英） | 客户（四语言） |
|---|---|---|
| 按钮 | 动词 + 对象：“确认核销”“保存方案”；破坏性写清后果：“确认取消 3 个待确认订单” | 简单动词：“加入购物车”“提交订单”“取消订单”；避免内部术语 |
| 标题 | 页面名 + 计数/范围：“待核销订单 · 12” | 任务导向：“我的订单”“付款记录” |
| 空态 | 说明为什么空 + 下一步：“当前筛选下没有待核销订单。清除筛选” | 安抚 + 行动：“您的企业购物车还是空的。浏览商品目录” |
| 错误 | 原因 + 下一步 +（可选）技术详情：“库存版本已变化，已加载最新数据，请核对后重试” | 不暴露内部： “订单数量已更新，请重新核对后提交”；不显示英文原文/堆栈/内部码 |
| 确认 | 结果、范围、不可逆性、影响订单清单、需再次认证提示 | 结果与范围；不含内部审批/银行/库位 |
| 权限 | “需要财务核销权限”“联系最高管理员授予” | “该内容仅企业授权账户可见”/“无权查看” |
| 状态说明 | 定义 + 口径（如“净业绩 = 实际货品到账 − 当期退款”） | 只显示客户可理解的进度与下一步 |
| 导出 | “按当前筛选导出（范围内 128 行；含敏感财务字段）”；权限不足说明 | 无导出（V1） |

#### 3.4.4 错误与恢复标准（全站）

| 情况 | UI 形态 | 行为 |
|---|---|---|
| 400/422 字段校验 | 表单顶部错误摘要（链接到字段）+ 字段下错误；`aria-invalid`、`aria-describedby` | 保留用户输入；聚焦首个错误；客户走 `customerFieldErrors` |
| 400/422 业务规则 | `InlineAlert`/`role=alert` + 具体下一步（如库存不足、MOQ、底价、缺单据、已冻结） | 不清空表单；不自动重试写操作 |
| 401 会话过期 | 客户：模态/整页提示“会话已过期，请重新登录”（保留购物车/草稿）；内部：跳登录并保留 return path（安全范围内） | 不自动重放写操作；登录后回到原页面（敏感深链接重新鉴权） |
| 403 权限 | 页内 `PermissionNotice`（缺哪个权限、联系谁）；操作按钮隐藏或禁用并说明 | 不显示他人/他企业资源；404 与 403 不泄露存在性 |
| 404 | `EmptyState` “未找到/已删除或无权查看” | 不区分“不存在/无权”；返回列表 |
| 409 版本冲突 | `InlineAlert` warning：“数据已在其他会话更新”；主操作“刷新最新数据”；订单操作要求重新核对 | 保留用户草稿/输入；不覆盖服务端；刷新后重新校验 |
| step-up 要求 | `StepUpDialog`（§3.7.8） | 验证成功后仅重试原操作一次；取消则无副作用 |
| 429 限流 | 提示重试等待时间（`retryAfter`）；按钮冷却 | 不重复自动提交 |
| 5xx/网络 | 页级 `ErrorState`（重试）或行内 `InlineAlert`；保留已有数据 | 幂等写操作显示“结果未确认，查询最新状态”；不盲目重试非幂等 |
| 文件上传 | 逐文件错误（类型/大小/像素/损坏/并发/路径/恶意 SVG）；可重试/移除 | 不阻塞其他文件；不丢已上传成功项；见 P04/P05 |
| 导出/下载 | 按钮 loading；失败提示；权限/范围说明；空结果禁用 | 服务端生成；不客户端拼数据；审计 |

### 3.5 信息架构与导航

#### 3.5.1 内部导航分组（14 组）

> 用户指定的 13 个分组（产品、库存、导入、客户、订单、定价、财务、履约、售后、经营、消息、团队、安全/设置）+ 新增“工作台”作为个人待办/业绩入口。侧栏 248px；分组可折叠、当前分组自动展开并记忆；组标签 11px `--muted`；每项保留 `data-testid="real-tab-<key>"`、`aria-current="page"`；移动端 <1024 抽屉（现实现保留）。

| 分组 | 页面（key） | 中文 / English 标题 | 主要角色 | 建议权限（以 ARCH 为准） | 对应任务 |
|---|---|---|---|---|---|
| 工作台 | `home` | 我的工作台 / My workbench | 全部内部 | 登录即可（内容按权限裁剪） | P16、P31、U02 |
| 产品 | `products`（既有） | 产品工作台 / Products | admin、经理、授权录入 | `catalog.read`（+ 写/发布/价格分权） | P03、P06 |
| 产品 | `media` | 图片工作台 / Media | 有 `media.write`/`media.read` | `media.write`（发布需 `catalog.publish`） | P04 |
| 库存 | `inventory`（既有） | 库存 / Inventory（内含“库存总览 / 仓库视图 / 差异与冻结”分页） | 授权库存、经理、admin；只读 `inventory.read` | `inventory.read/write`；修正 `inventory.correction.*` | P07、P29 |
| 导入 | `import`（既有） | 库存导入 / 库存导入（保持既有英文标题 Import 兼容？见下） | 有 `inventory.write` | `inventory.write` | P07 |
| 导入 | `product-import` | 产品导入 / Product import | 有 `catalog.write`；价格列需价格权 | `catalog.write`（+ `pricing.base.write`/`pricing.floor.write`） | P05 |
| 客户 | `customers`（既有） | 客户管理 / Customers（内含“客户公司 / 开户申请 / 跟进与备注”分页） | admin、经理、业务员（当前归属） | `companies.manage`、`accounts.manage`、`customer.approve`、`customer.assign`、`sales.read_assigned` | P10、P31 |
| 客户 | `preview`（既有） | 客户视角 / Customer preview | admin、经理（+ 显式预览权） | 建议 `catalog.preview`（现借 `orders.manage_confirmers`，P10 调整） | P02、P13、P15 |
| 订单 | `orders`（既有） | 订单 / Orders（统一 Drawer；客户视角同构） | 全部内部按范围；客户同 key 的客户页 | `orders.read_all` / `sales.read_assigned`；操作按状态+权限 | P08、P11、P15 |
| 订单 | `approvals`（既有） | 审批 / Approvals（改价、延期、释放、删除、采购确认授权） | 有审批权者 | `orders.approve_price/extension/release`、`orders.delete.approve`、`orders.manage_confirmers` | P08、P11、P12、P15 |
| 定价 | `base-prices` | 基础价与底价 / Base & floor prices | admin、经理（底价）、授权价格人员 | `pricing.base.write`、`pricing.floor.write` | P12、P15 |
| 定价 | `tiers`（既有） | 客户等级与折扣 / Customer tiers | admin、经理 | `pricing.tiers.manage`（建议；经理可建/改/停用，R04-Q01） | P13 |
| 定价 | `promotions` | 限时促销 / Promotions | admin、经理（或独立授权） | `pricing.promotions.manage`（建议） | P14、P15 |
| 定价 | `price-exceptions` | 低价例外 / Floor exceptions | admin（审批）、经理/授权（查看） | `pricing.exceptions.approve`（建议，仅 admin） | P15 |
| 财务 | `finance` | 财务工作台 / Finance（分页：待核销 / 收款流水 / 退款 / 冲销 / 抽查与异常 / 线下采购） | admin、财务授权、经理（手续费审批/查看范围） | `finance.read`、`finance.receipt.write`、`finance.reconcile`、`finance.fee.approve`、`finance.refund.*`、`finance.reversal.approve`、`finance.review`、`offline_purchase.*` | P18–P23 |
| 财务 | `finance-ledger` | 台账与对账 / Ledgers & reconciliation（采购/业绩/等级金额/对账/导出） | admin、财务授权、经理（范围）、审计 | `finance.export`（独立）、`analytics.export`（经营口径）、`finance.read` | P19、P22、P23 |
| 履约 | `fulfillment` | 履约工作台 / Fulfillment（待出库/分仓出库/装箱/出库记录） | 发货授权、仓库、经理、admin | `fulfillment.dispatch`、`fulfillment.pack`、`inventory.correction.*` | P24、P25、P29 |
| 履约 | `documents` | 单据中心 / Documents（PI/CI/PL、模板、版本） | 业务员（当前归属可出 CI/PL）、单据授权、admin、经理（默认资料） | `fulfillment.document.write`、`fulfillment.template.manage`、`fulfillment.defaults.manage` | P26 |
| 履约 | `logistics` | 物流与签收 / Logistics（物流、签收、逾期） | 负责业务员、经理、admin | `fulfillment.logistics.write`（负责业务员按归属可用） | P27 |
| 售后 | `after-sales` | 售后工作台 / After-sales（事件/责任/完成/监管统计） | 业务员（当前归属）、经理（责任/范围）、admin | `after_sales.register`、`after_sales.liability.confirm` | P28 |
| 售后 | `corrections` | 异常更正 / Corrections | 申请：业务/仓库；审批：经理；执行：独立库存人员 | `inventory.correction.request/approve/execute` | P29 |
| 经营 | `analytics` | 经营看板 / Analytics | 经理、admin | `analytics.read`（建议）；`analytics.export` | P30 |
| 经营 | `performance` | 业绩与目标 / Performance & targets | 业务员（本人+团队排名）、经理（范围/设目标）、admin | `analytics.read`（范围裁剪）、`targets.manage`（建议） | P31 |
| 经营 | `followups` | 客户跟进 / Follow-ups | 业务员（当前归属）、经理、admin | 随客户/订单权限；`followups.write`（建议） | P31 |
| 消息 | `messages` | 消息中心 / Messages | 全部内部（分类/范围裁剪） | 登录即可（按接收者/数据范围） | P16、P33 |
| 消息 | `alerts` | 告警中心 / Alerts（严重告警、渠道状态、阈值） | admin；经理看业务阈值 | `admin.alerts.manage`、`notifications.manage`（建议） | P33、P34 |
| 团队 | `team` | 员工与权限 / Team & permissions | admin 全部；经理管理业务员但不可提权 | `accounts.manage`、`roles.manage`（建议，admin） | P10 |
| 团队 | `assignments` | 归属与授权 / Assignments（客户归属/转交、采购确认授权、代操作记录） | admin、经理；业务员只读本人 | `customer.assign`、`orders.manage_confirmers`、`orders.proxy`（建议） | P10、P11 |
| 安全/设置 | `security` | 安全中心 / Security（我的 2FA/会话；组织安全/恢复/强制 2FA 状态） | 全部内部（个人）；admin（组织） | 登录即可（个人）；`security.manage`（组织，建议） | P09、P35 |
| 安全/设置 | `audit` | 审计日志 / Audit log | admin、`audit.read` | `audit.read` | P35 |
| 安全/设置 | `setup`（既有） | 基础设置 / Setup（仓库、系列、功能标签） | admin、经理/授权 | `catalog.write`/`inventory.write` 或既有设置权限 | 既有 |
| 安全/设置 | `settings` | 系统设置 / Settings（业务默认、单据模板、阈值、通知渠道、环境/版本/备份状态） | admin；经理仅业务默认/阈值 | 分 tab 权限：`fulfillment.template.manage`、`fulfillment.defaults.manage`、`thresholds.manage`（建议）、`admin.alerts.manage` | P26、P30、P33、P34、P36、P37 |
| 安全/设置 | `account`（既有） | 账户设置 / Account settings | 全部内部 | 登录即可 | 既有、P09 |

**兼容与迁移（必须遵守）**：
- 既有 key 不重命名：`products, inventory, import, customers, orders, approvals, tiers, preview, setup, account`；`real-tab-<key>`、`internal-page-title`、`internal-nav-open`、`internal-language-toggle`、`real-sidebar`、`internal-shell` 等测试 ID 保留。
- 既有页面标题保持与 `real-admin-shell.spec.ts` 一致：`Products`、`Customers`、`Orders`、`Inventory`、`Import`、`Setup`、`Customer tiers`、`Customer preview`、`Approvals`、`Account settings`。若产品要求改名（如 Products → Product workbench），由 Lead 决定并同步 QA 测试，**前端不得单方面改**。
- 默认落点：**保持现状**（admin→`products`；sales/manager→`orders`）。`home` 在 P16/P31 落地时加入，但默认落点切换须由 Lead+QA 决定并更新 `real-admin-shell.spec.ts`；在此之前不改变。
- 旧 `INTERNAL_GROUPS` 扩展为上述 14 组；权限不足的组/项不渲染；页面内权限分节（如财务分页）不因隐藏而跳过服务端拒绝提示。
- 侧栏项带未读/待办 badge（消息 `messages` 未读、`home` 待办数）时：数字 `aria-label` 本地化（“消息，3 条未读”）；不显示假数字；读消息不消待办（U02）。
- 移动端侧栏：保留现有焦点圈闭/Esc/遮罩/恢复；分组折叠在抽屉内；当前项 `scrollIntoView`。

#### 3.5.2 客户导航（V1）

- 顶栏（保留现有元素 + 增量）：`BrandLockup`（回目录并重置目录视图，保留购物车/会话；`real-tab-*` 测试与 `brand-lockup` 保留）→ 语言 Globe（`CustomerLanguageSelect`；移动端保持可用，建议压缩为 Globe+select）→ 通知铃铛（P16，未读计数，`aria-label` 四语言）→ 购物车（SKU 行数角标，`cart-badge`/`cart-badge-count` 保留）→ 用户信息（`real-user-meta`，不显示客户编号）→ 可见 Sign out 按钮（`getByRole('button', {name:/Sign out/})` 兼容；**不要**把退出藏进下拉菜单，除非同步 QA）。
- 导航 tabs（保留 key + 横向滚动）：`catalog` Catalogue、`cart` Cart、`orders` Orders、`messages` Messages（P16 新增）、`account` Account settings。`real-tab-account` 等保留。
  - P32 快速订货：作为 Catalogue 内的“快速订货”模式/子视图（`catalog?view=quick` 或组件内视图），不新增 tab；Cart 空态提供入口。
  - P23 付款记录：Account 页内分节（`account?section=payments`）+ 订单 Drawer 付款分节；通知/邮件深链接到 Account 分节；不新增 tab（避免移动端 tab 过多）。
  - P13 等级/折扣/距下一级：Account 页顶部卡片 + 目录/购物车价格说明；P15 生效价后同步。
  - P27 物流/单据、P28 售后：订单 Drawer 分节 + 通知深链接（`orders?order=<id>&section=logistics`）。
- 客户页标题：`PageHeader` h1（目录用“批发商品目录/Wholesale catalogue”），保持现有视觉（当前目录标题为 h2；V1 可改为 h1 同时保持样式，不影响测试文本）。
- 顶部/底部：`prefers-reduced-motion`；移动端安全区；无底部导航（现有 tabs 足够；若新增消息/支付导致拥挤，优先横向滚动 tabs，不引入底部 5 栏，避免与现有测试/视觉冲突）。

#### 3.5.3 登录/提醒/预览壳

- 登录页：品牌 + 语言选择（客户；内部不显示客户语言）→ 登录卡（h1、说明、username/password、错误、提交）→ 内部邮箱提示（**按当前语言单语**，不再英文客户显示中文）→ 页脚品牌；`html lang` 随客户语言；内部语言由内部 provider 提供（P1-14）。
- 首次改密提醒：h1、建议说明、当前/新/确认密码、策略提示（P09 动态 12/15 位）、错误、保存、跳过；客户四语言、内部中英；保存成功撤销旧会话并取消提示（既有逻辑）。
- 预览壳：内部壳内显示橙色只读横幅 + 企业选择 + 语言选择（`PreviewLanguageProvider`）+ 刷新；横幅说明“保持管理员会话、不写购物车/订单、当前参考价口径”；预览内容复用客户组件；**不显示客户 Sign out/购物车角标**；`preview` 语言会话级记忆；不写账户。
- 403/404 壳：客户友好提示 + 返回目录/登录；内部权限提示 + 返回工作台；不显示内部堆栈。

### 3.6 页面 shell

#### 3.6.1 内部桌面（≥1024）

```
┌─────────────────────────── 248px ───────────────────────────┬───────────────────────────────┐
│ [AOKING Direct]                                    (?)     │ AOKING Direct / 页面标题  日期  中文|EN  🔔 用户 退出 │ 74px sticky
│ ─────────────────────────────────────────────────────────── │ ───────────────────────────────────────────────────── │
│ 工作台                                                      │  PageHeader: 标题 h1 + 说明 + 主操作(右)              │
│ 产品   ▸ 产品工作台 / 图片工作台                            │  ┌ FilterBar: 搜索 / 筛选 / 清除 / 结果数 / 视图 ─┐  │
│ 库存   ▸ 库存（总览/仓库/差异与冻结）                       │  └──────────────────────────────────────────────┘  │
│ 导入   ▸ 产品导入 / 库存导入                                │  ┌ DataTable / 卡片列表 / 看板区块 ─────────────┐  │
│ 客户   ▸ 客户管理 / 客户视角                                │  │                                              │  │
│ 订单   ▸ 订单 / 审批中心                                    │  └──────────────────────────────────────────────┘  │
│ 定价   ▸ 基础价与底价 / 客户等级 / 促销 / 低价例外          │                                                       │
│ 财务   ▸ 财务工作台 / 台账与对账                            │  [右侧 Drawer 覆盖，560/720px；不挤压列表]           │
│ 履约   ▸ 履约工作台 / 单据中心 / 物流与签收                 │                                                       │
│ 售后   ▸ 售后工作台 / 异常更正                              │                                                       │
│ 经营   ▸ 经营看板 / 业绩与目标 / 客户跟进                   │                                                       │
│ 消息   ▸ 消息中心 / 告警中心                                │                                                       │
│ 团队   ▸ 员工与权限 / 归属与授权                            │                                                       │
│ 安全/设置 ▸ 安全中心 / 审计日志 / 基础设置 / 系统设置 / 账户设置 │                                                   │
└─────────────────────────────────────────────────────────────┴───────────────────────────────────────────────────────┘
```

- 顶栏：`internal-nav-open`（<1024）、面包屑 `AOKING Direct / 页面标题`、日期（`internal-date`，xl 显示）、语言切换（`internal-language-toggle`，保留）、通知铃铛（P16）、用户信息（`real-user-meta`）、退出按钮（保留可见）。后续可加账户菜单但保留退出按钮。
- 内容区：`max-w-[1660px]`、`px-3 sm:px-6 lg:px-10`、`py-4 sm:py-6`；页级错误/通知置于页头下；主操作在 `PageHeader` 右侧（移动端底部 sticky 或页头下方全宽）。
- 面包屑/标题：`PageHeader` 是唯一 h1；打开 Drawer 时顶栏标题保持页面名，Drawer 内 h2 为记录标题。

#### 3.6.2 内部移动（<1024，重点 390/768）

- 顶栏：菜单按钮（`internal-nav-open`）+ 页面标题 + 铃铛 + 语言（可收进“更多”？保留 `internal-language-toggle` 测试；移动端保持可见或放顶栏第二行）+ 退出（图标按钮，`aria-label` 本地化）。
- 侧栏：抽屉 248–280px，遮罩 + 焦点圈闭 + Esc + 背景滚动锁 + 关闭恢复焦点（现实现保留）。
- 页面：`PageHeader` 标题/说明折叠；主操作全宽或放底部 sticky；`FilterBar` → 搜索 + “筛选 (n)”按钮打开 sheet；表格 → 卡片（或横向滚动 + 首列吸附）；Drawer → 全屏（`100dvh`），头/尾 sticky；步骤条横向可滚动。
- 触控：≥44px；数字键盘 `inputMode`；避免 hover-only 操作；长按/滑动不是唯一入口。

#### 3.6.3 客户壳（全宽度）

- 桌面/平板：`max-w-[1660px]`，粘性顶栏（品牌/语言/铃铛/购物车/用户/退出）+ tabs 行（横向滚动）；内容 `px-4 sm:px-6 lg:px-10`。
- 手机（目标 390；验证 375/430/320）：顶栏允许两行（品牌+购物车+铃铛；语言+用户/Sign out），不出现横向页面滚动；tabs 横向滚动；标题 16–20px；按钮全宽或换行；触控区 ≥44px；卡片 2 列（≥360）或 1 列（<360，可选）；图片固定比例；长法语/西语换行不截断关键操作。
- 页脚保持极简（AOKING Direct 品牌/版本），不占移动首屏。

#### 3.6.4 预览壳

- 内部壳 + 橙色横幅（只读、企业选择、语言、刷新）；下方客户内容；预览语言选择位于横幅内（现实现）或客户顶栏位置；不出现客户 Sign out / 购物车角标；预览内导航（如覆盖多页）以页内 tab 呈现并标注“只读预览”。

### 3.7 核心模式

#### 3.7.1 列表与表格（`DataTable` + `RecordCard`）

- **结构**：页头（标题/说明/主操作）→ 摘要 KPI（可选）→ `FilterBar`（搜索、筛选、清除、结果数、视图切换、导出）→ 表格/卡片 → 分页。筛选/分页/排序写入 URL query（可分享/刷新/返回保留）；默认按业务时间倒序（`created_at DESC, id DESC`）。
- **列优先级**：主标识（订单号/SKU/客户）→ 状态徽章 → 金额/数量 → 时间 → 操作。窄屏隐藏低优先级列（`priority`），移动端用 `RecordCard` 展示。
- **行交互**：桌面行点击打开 Drawer（`onRowClick`），但主标识列提供真实 `<button>`/`<a>` 可键盘触发；避免 `role=button` 包裹嵌套按钮；行内“更多”菜单（编辑/复制/取消/删除/查看日志）按权限过滤。移动端卡片整卡可点 + “打开”按钮。
- **排序**：表头 `<button>` + `aria-sort`（ascending/descending/none）；服务端排序优先；不排序客户端大数据。
- **分页**：服务端分页；默认 20（可选 50/100）；`Pagination` 显示“第 x–y 条，共 N 条”；上一页/下一页 ≥40px；URL 保存 `page/pageSize`；筛选变化重置到第 1 页；保持滚动位置（关闭 Drawer 恢复）。
- **批量选择**：仅需要时（如批量导出、批量冻结?）；表头全选（当前页）；选中后底部/顶部 sticky 操作条显示“已选 N 项 + 清除 + 操作”；跨页选择不保留（除非明确设计）；导出按筛选范围而非仅选中。
- **加载**：首次加载骨架行；刷新保留旧数据 + 顶部细进度/`aria-busy`；避免整页闪白；操作后局部刷新/乐观更新仅用于低风险状态。
- **空态**：`EmptyState` 区分初始空/筛选无结果/无权限/加载失败（§3.7.4）。
- **表格可访问性**：真实 `<table>`；`<caption class="sr-only">` 或 `aria-label`；`th scope="col"`；行操作按钮有名称；可横向滚动容器 `role="region"` + `aria-label` + `tabIndex=0`（键盘可滚）。
- **现有页面迁移**：`InventoryView`/`ImportView` 现有表格保留但套用 `DataTable` 样式/移动策略；`AdminCustomersView` 列表-详情分栏在 <1280 改为列表→详情页/Drawer（P10 落地）。

#### 3.7.2 筛选与 URL 状态

- `FilterBar`：搜索（去抖 250–300ms，输入即筛或服务端搜索）、下拉（品牌/系列/状态/仓库/业务员/客户）、日期范围（业务时区）、快捷时间（本月/本季/本年/自定义，P30）、清除全部、结果数、视图切换（如有）。
- URL 同步：`?q=&status=&warehouse=&from=&to=&page=&pageSize=&sort=`；打开 Drawer 加 `&order=<id>`（或 `#order-<id>`）；刷新可恢复；关闭 Drawer 移除参数并恢复列表滚动/筛选/分页。
- 移动端：搜索始终可见；其余筛选收进“筛选 (n)”底部 sheet；应用后显示 active chips；清除全部；sheet 内保留“重置/应用”。
- 无结果：显示“没有符合当前筛选的记录” + 清除筛选按钮；不显示“暂无数据”初始文案。
- 不把敏感身份参数（userId）作为数据权限依据；筛选参数只做查询条件，服务端仍按登录者范围裁剪。

#### 3.7.3 统一订单 Drawer 与通用 Drawer（`SideDrawer` + `OrderDrawer`）

- **复用 `SideDrawer`**（保留焦点圈闭/Esc/遮罩/滚动锁/恢复焦点/减动效/`aria-labelledby`）；扩展 props：`size`（`standard` 560 / `wide` 720 / `full`）、`headerActions`、`footer`、`dirty`（关闭前确认）、`onBeforeClose`、`initialFocusRef`、`descriptionId`。移动端 <640 全屏（`w-full sm:w-[min(720px,92vw)]`）。
- **统一订单 Drawer**（P08 建立，P18–P29 分节接入）：
  - 头部：订单号（mono）、主状态徽章 + 正交维度徽章（财务/库存/履约/风险）、客户/归属（按权限）、`headerActions`：当前状态下的主操作（如“确认并预占库存”“登记到账”“登记出库”“确认收货”），按状态+权限显示；次要操作进“更多”；全部服务端重验。
  - 分节（按角色/权限/状态显示，权限不足不请求）：概览（客户/提交人/归属/承诺出货日/交付要求/状态说明）→ 商品与报价（行、参考/成交/底价校验、价格来源、报价快照）→ 方案与审批（版本、改价审批、接受/拒绝、采购确认授权）→ 仓库与预留（分仓分配、预占/锁定/延期/释放、逾期）→ 财务（应收/到账/手续费/核销/超付/退款/冲销/冻结）→ 履约（分仓出库/装箱/单据/物流/签收）→ 售后（事件/责任/完成/更正）→ 日志/时间线（内部完整审计，客户安全子集）。
  - 固定头部/底栏：内容区独立滚动；主操作可放头部或 sticky 底栏（移动端底栏）；关闭恢复搜索/分页/滚动；URL 深链接（`?order=<id>&section=<id>`）刷新恢复；无效/越权深链接显示无权/未找到。
  - 分节错误边界：单节失败显示行内错误 + 重试，不拖垮整个 Drawer；分节加载骨架；`aria-busy`。
  - 内部与客户共用外壳，但 DTO/组件分离：`InternalOrderDrawer`（完整）与 `CustomerOrderDrawer`（公开 DTO、客户时间轴、四语言）；禁止条件渲染内部字段到客户组件。
  - 关闭前：有未保存修改（备注/方案/装箱草稿）时 `ConfirmDialog`；提交中禁止关闭。
- **其他 Drawer**：产品工作台（字段/图片/历史）、库存调整/登记、客户详情、审批详情（现有 `ApprovalsView` 已用 `SideDrawer`）、财务流水详情、单据预览、售后事件、告警详情。统一 header/footer/尺寸/焦点规则。
- **深链接契约（建议）**：查询参数 `?order=<uuid>&section=finance|fulfillment|documents|after-sales|logs`；刷新后重新拉取并鉴权；客户用 `?order=<uuid>&section=progress`；不把敏感 token/邮箱放 URL；关闭时 `history.replaceState` 移除参数。

#### 3.7.4 空态 / 错误 / 加载（`EmptyState`、`ErrorState`、`InlineAlert`、`LoadingState`）

| 状态 | 视觉 | 文案要点 | 操作 |
|---|---|---|---|
| 初始空态 | 图标（lucide，40–48px，`--muted`）+ 标题 + 说明 | 说明为什么还没有数据 + 如何开始 | 主操作（新建/导入/刷新）；客户“浏览商品目录” |
| 筛选无结果 | 搜索图标 + 标题 | “没有符合当前筛选的记录”；提示放宽条件 | 清除筛选（主）/修改搜索 |
| 无权限 | 锁图标 + 标题 + 所需权限 | 内部：缺哪个权限、联系谁；客户：仅企业授权账户可见 | 返回工作台/目录；不显示资源内容 |
| 未找到 | 文档图标 | 内部：“记录不存在或已删除/归档”；客户：“订单不存在或无权查看” | 返回列表 |
| 加载失败 | `role=alert` 卡片图标 + 标题 + 原因（受控）+ 重试 | 不显示堆栈；内部可展开技术详情 | 重试；返回 |
| 加载中 | 骨架行/卡片（无跳动）或居中 spinner + 文案 | `aria-busy`；`role=status` 文案本地化 | — |
| 局部错误 | `InlineAlert`（rose 50 / border） | 具体失败原因 + 影响范围（“本节加载失败，其他数据不受影响”） | 重试/刷新 |
| 成功 | `role=status` 行内条/Toast（100–200ms 内出现） | 动作 + 对象/数量（“已确认 3 个待确认订单”）；不只靠 Toast 承载关键结果 | 可选“查看”链接 |
| 冲突 | 黄色 `InlineAlert` + 刷新按钮 | “数据已在其他会话更新，已加载最新版本/请刷新后重试” | 刷新；保留草稿 |
| 离线/网络 | `InlineAlert` warning | “网络不可用/请求未完成”；幂等写操作提示“结果未确认，请查询最新状态，勿重复提交” | 重试/查询最新状态 |

- 图标与文案四语言（客户）/中英（内部）；不出现“暂无数据”式无行动空态；客户空态不暴露内部字段名/接口路径。
- 加载骨架用于列表/卡片/详情；整页 spinner 只用于首次进入；刷新保留内容。

#### 3.7.5 表单

- 结构：`FormSection`（标题/说明）→ `FormField`（label、必填 `*` + `aria-required`、hint、错误）→ 操作栏（主/次/取消）；长表单分节（产品工作台、促销、装箱、理赔登记）。
- 校验：提交前客户端校验 + 服务端 422 字段映射；错误摘要置顶（`role=alert`，列出字段并点击聚焦）；错误文案本地化；不依赖浏览器原生校验（客户表单 `noValidate`；内部可保留但须可本地化；推荐统一自定义）；失焦/提交后校验，不边输边报错（除强度/格式提示）。
- 提交：防重复提交（busy + 禁用 + 幂等键）；成功后关闭/刷新/定位；失败保留输入；离开未保存表单确认（`dirty` guard）；`beforeunload` 仅长表单可选。
- 数值/金额：金额输入用十进制字符串，提交前换算整数分并校验范围/精度；`inputMode="decimal"`；数量 `inputMode="numeric"`、整数、上下限；不静默修正用户输入（给出错误或明确夹取）。
- 文件：`UploadButton`/`FileDropzone`（§4.3）；显示限制、已选文件、进度/失败/重试/移除；上传结果与表单提交分离或明确依赖；不得用 `display:none` 让唯一上传入口不可聚焦。
- 自动保存：V1 不做服务端草稿自动保存（除既有购物车/配送草稿）；长表单（产品/促销/装箱）离开确认；**导入预览/提交**由服务端保存批次，不丢状态。
- 键盘：Enter 提交（多行 textarea 除外）；Esc 关闭（有未保存则确认）；Tab 顺序与视觉一致；错误摘要可键盘跳转。

#### 3.7.6 状态徽章（`StatusBadge`）

- 统一组件（替代/包装 `OrderStatusBadge`）：`kind`（`order | finance | inventory | fulfillment | risk | approval | publish | sku | account | afterSales | promotion | tier | receipt | refund | correction`）+ `value` + `locale/language` + `size` + `testId`。
- 每个 `value` 在附录 B 登记中英标签 + 客户四语言键（若是客户可见）+ 色调；**未知 value**：内部显示 `未知状态（原值）` 且 `title` 原值；客户只显示本地化 `Status updated / 状态更新中`，不显示原值。
- 展示：主状态一个；正交维度用“标签：值”或小徽章组；不把财务“已结清”映射成订单“已完成”；不把履约“部分出库”显示给客户（客户只见整单已发货/未发货，R06-Q02/P24）。
- 徽章必须含文本（可加小圆点/图标），不仅颜色；客户页面使用四语言标签。
- 现有 `OrderStatusBadge` 的 10 个旧状态继续可用（`data-order-status` 属性保留，E2E 依赖 `[data-order-status="PENDING_CONFIRMATION"]`）。

#### 3.7.7 确认弹窗与影响预览（`ConfirmDialog`）

- 何时用：破坏性/不可逆/影响他人（下架、停用 SKU/客户/品牌、取消订单、释放预占、删除/归档、撤销权限、拒绝方案、作废版本、解冻/冻结）；高风险资金/权限/底价/删除 → 叠加 `StepUpDialog`（§3.7.8）。
- 内容：标题（动词+对象）、后果说明（不可逆/影响范围）、影响清单（订单号/客户/金额/数量；如 `ImpactOrdersList`）、需要用户勾选的核实项（如释放预占的“已核实未付款/未出库”）、原因输入（可选/必填）、取消与确认按钮（按钮文字写结果，不写“确定/取消”）；破坏性按钮右侧、`danger` 色；默认焦点在取消；不点遮罩关闭；Esc=取消；`busy` 时禁用关闭；错误显示在弹窗内且不关窗；成功后关闭并页内 `role=status`。
- 影响预览：复用现有 `getPendingOrderImpact` 模式（产品下架、SKU 停用、客户停用、品牌撤销）；后端在事务内复核，若集合变化返回 409 → 弹窗提示重新查看（现有 `AdminCatalogView` 文案保留）。
- 二次核实（`checkboxes`）：如释放/取消需核实未付款未出库；勾选后主按钮才可用；`aria-describedby` 关联后果说明。
- 现有页面：F5 替换 4 处手写弹窗；`impact-dialog`、`temp-credential`、`cart-submit-confirm` 等 test ID 保留。

#### 3.7.8 危险操作 step-up 弹窗（`StepUpDialog`）

- 触发：
  1. 主动：用户点击标记为高风险的按钮（前端可先显示说明/原因输入，提交后由服务端要求 step-up）；
  2. 被动：API 返回 403/428 `step_up_required`（或 `step_up_expired/invalid`）→ 统一拦截、打开弹窗；验证成功后**仅重试原操作一次**（带 `stepUpToken`），失败按普通错误处理；取消则无任何业务副作用。
- 适用范围（R08-Q04）：财务冲销、退款审批、底价修改/例外、权限变更（授予/撤销/角色）、管理员删除/逻辑删除、管理员代操作（按架构判定）、2FA/恢复码重置（受控）、其他服务端标记动作。**不得**由前端自行决定“不需要 step-up”；服务端必须拒绝无 token 的请求。
- 弹窗内容：
  - 标题：“需要再次验证身份”/“Confirm it's you”；动作摘要（动作名 + 对象 + 金额/范围 + 不可逆提示）；风险说明；
  - 原因输入（需审计的动作必填：退款/冲销/底价/删除/权限；显示 maxLength；默认空，不预填误导原因）；
  - 验证方式：TOTP 6 位（`inputMode="numeric"`、`autocomplete="one-time-code"`、`maxLength=6`、自动去空格）或恢复码（一次性）；若用户未启 2FA 且服务端允许密码再认证，则密码输入；切换方式用 tab/链接；显示“打开验证器/无法验证？”帮助；
  - 有效期提示：“本次验证 5 分钟内有效，仅用于本次操作”（时间以服务端为准）；不把 token 存 localStorage/sessionStorage；
  - 按钮：“取消” + “验证并继续”（提交后 busy；错误显示在弹窗内：验证码错误/过期/已使用/账户不匹配/尝试过多；`role=alert`）；成功后关闭并继续原操作；
  - 键盘/焦点：初始焦点验证码输入；Esc=取消（不触发动作）；关闭后恢复触发按钮；提交中不关；`aria-labelledby/describedby`；不自动提交（6 位输入后用户确认或显式 Enter 才提交，避免误触）。
- 安全文案：不显示密钥/二维码/恢复码；不记录验证码；不在 URL/日志；错误不区分“验证码错误 vs 用户不存在”造成枚举（以后端为准）。
- 失败/重放：服务端错误码 `step_up_invalid/expired/used/mismatch/rate_limited` 文案本地化；token 一次性、绑定 action+target+session；不把 token 放在组件全局 state 跨操作复用。
- 组件/hook：`StepUpDialog` + `StepUpProvider`/`useStepUp()` 或 `runWithStepUp(action, meta)`；弹窗不直接发业务请求，只负责验证并返回 token；见 §4.3。

#### 3.7.9 审计时间线（`AuditTimeline` / `OrderTimeline`）

- **内部 `AuditTimeline`**：纵向时间线（左侧线/点、右侧卡片）；每条：时间（`YYYY-MM-DD HH:mm` + 时区标注）、actor（姓名 · 角色；系统/代操作标注）、动作（中英标签）、摘要、原因（如有）、前后值 diff（可展开，字段名中英标签 + old→new，敏感字段脱敏）、证据/附件（按权限下载）、来源（手动/导入/批量/系统）、关联（订单/收款/单据）；按时间倒序/正序切换；筛选（事件类型/操作者/日期）；分页/“加载更多”；归档标记（365 天后归档，P35）；追加不可编辑提示。
- **客户 `OrderTimeline`**：仅显示客户安全事件（提交、方案、接受/拒绝、确认、付款、准备、发货、签收、完成、取消、售后公开节点）；每节点：状态、时间（locale + 时区）、说明（四语言）、用户原因原文（`dir=auto`）；当前节点高亮；未发生节点不显示或显示为灰色“待完成”（仅在确实可预期时）；**不显示**内部审批人/银行/库位/风险/内部备注/责任认定/内部更正；不显示原始枚举；未知事件类型不渲染（记录监控）而非显示原文；与 P08/P23/P27/P28 事件白名单保持一致。
- 组件复用：验证码/复制（复制记录号）、打印（可选）、导出（内部审计按权限）。

#### 3.7.10 导出（`ExportButton`）

- 权限：`finance.export`（独立于 `finance.read`/核销；R05-Q10）、`analytics.export`（经营范围；R07-Q10）、其他按后端定义；按钮无权限不渲染或禁用并说明；直接 URL 也由服务端拒绝。
- 范围：当前筛选条件 + 当前数据范围（服务端按登录者权限裁剪）；显示“按当前筛选导出（范围说明，行数估算）”；不导出他人客户明细（业务员仅本人业务数据）；不导出内部敏感备注/银行信息给无权者。
- 交互：点击 → 敏感报表显示确认弹窗（范围、列、格式、是否含敏感字段、审计说明）→ 请求服务端生成（CSV/XLSX；必要时 step-up）→ 浏览器下载（`fetch` + `credentials: 'include'` → blob；失败提示）；loading/禁用；空结果禁用；文件名 `aoking-{report}-{YYYYMMDD-HHmm}-UTC.{ext}`；记录导出审计；不把数据拼在 URL；不在前端从分页数据拼全量。
- 客户：V1 不提供导出（付款记录等按需查看/打印浏览器）；如未来需要，单独评审。
- 验收：权限负向（无 `finance.export` 直达/点击拒绝）、范围、公式注入（服务端）、审计、空/大导出、错误重试、文件类型/编码（UTF-8 BOM 兼容 Excel 由服务端决定）。

#### 3.7.11 通知铃铛与消息中心 / 待办（P16）

- **顶栏铃铛**（内部/客户）：未读数角标（≥99 显示 `99+`；0 不显示）；`aria-label`：“消息，N 条未读”；按钮 `aria-haspopup="true"`/`aria-expanded`；点击打开下拉（桌面 360–400px 面板；移动全屏 sheet）：分类 tabs（内部 admin：订单/财务/审批/库存/安全/系统/售后；其他角色按范围；客户：订单/付款/物流/售后/系统）、倒序列表（未读点 + 标题 + 最小摘要 + 时间）、全部已读、查看全部；条目点击：标已读 + 深链接跳转（服务端再次鉴权；失效/无权显示提示）；键盘上下/Enter/Esc；焦点管理；不可关闭必达管理员通知（`R02-S01`）；不显示敏感内容在摘要中（外部群/通知摘要最小化；站内可显示必要但按角色脱敏）。
- **消息中心页**：筛选（分类/未读/日期/关键字）；列表分页；详情 Drawer（完整标题/正文/关联对象/深链接/时间）；全部已读；空态（暂无消息/无未读）；不展示已失去权限的旧详情（转交/停用后重鉴权）。
- **待办（U02，工作台）**：统计卡（待确认、待改价审批、待收款、预留将到期/超期、待发货、客户跟进）；每项数字来自真实状态接口；点击跳筛选清单/Drawer；读通知不消待办；状态变化自动消失；无权限/转交不显示；空态“当前没有待处理事项”；加载/错误/刷新；“数据截至”时间。
- **客户通知**：仅本企业公开事件；四语言模板（服务端按接收者 `preferredLocale` 或前端按 key 渲染——推荐服务端下发 `type + params`，客户端按当前语言渲染；邮件按账户语言/模板另定）；深链接按当前语言页面；语言切换后通知内容随 locale 重渲染（若为 key+params）；不翻译用户备注。

### 3.8 响应式断点与移动策略

| 断点 | 宽度 | 内部 | 客户 |
|---|---|---|---|
| compact/phone | <640（重点 390，验证 375/430/320） | 侧栏抽屉；单列；表格→卡片或横向滚动；Drawer 全屏；筛选 sheet；底部 sticky 主操作；触控 ≥44 | 顶栏可两行；2 列商品（<360 可 1 列）；tabs 横向滚动；Drawer/确认底部 sheet；全宽按钮 |
| tablet | 640–1023 | 侧栏抽屉（<1024）；2 列表单/卡片；表格可横向滚动；Drawer 右侧全高（≥640 可 560px） | 3 列商品；内容 padding 24；抽屉 560px |
| desktop | 1024–1439 | 固定 248 侧栏；多列表格；4 列商品（客户）；内容 padding 24–40 | 4 列商品；Drawer 560/720 |
| wide | ≥1440 | 内容最大 1660；5 列商品（客户）；看板 4 KPI/行 | 5 列商品；内容最大 1660 |

- 断点使用 Tailwind 默认（`sm 640 / md 768 / lg 1024 / xl 1280 / 2xl 1536`）+ 客户网格自定义 1440；新增断点须全站一致，不新增任意 `max-width` 媒体查询。
- 移动端原则：**先保证关键任务可完成，再展示次要信息**；不隐藏必要状态/错误；不依赖 hover/拖拽/右键/键盘快捷键作为唯一入口；不出现页面级横向滚动（表格容器内滚动除外）；所有弹层在 390 可滚动到全部内容；键盘打开时输入不被固定底栏遮挡；安全区 `env(safe-area-inset-bottom)`。
- 触控目标：客户 ≥44×44；内部桌面 ≥40×40，触屏 ≥44×44；相邻可点击目标间距 ≥8px。
- 数字输入：`inputMode="numeric"`（数量/箱数/TOTP）或 `"decimal"`（金额/重量/CBM）；`enterkeyhint` 合理；金额显示两位小数；不让移动键盘遮挡错误摘要（聚焦/滚动到字段）。
- 图片：`loading="lazy"`、固定宽高比（`aspect-[4/3]`/`aspect-square`）防 CLS；缩略图 64–96px；客户主图可放大；上传队列进度可见；移动端支持相册/拍照。
- 响应式验收宽度：375、390、430、768、1024、1440；客户四语言均检查；内部中/英均检查；检查项：无页面横向溢出、按钮不溢出/不截断关键文字、Drawer/弹窗可滚动、焦点可见、触控目标、长标题/长错误换行。

### 3.9 无障碍规则（WCAG 2.2 AA 目标）

> 不宣称正式合规认证；以本清单 + 自动化/手工测试作为 DoD。所有新页面/改动必须通过“键盘走查 + 对比度 + 焦点/Esc + 表单错误”四项。

1. **语义与地标**：`header/nav/main/footer` 各一；`main id="main"` + 页面顶部“跳到主要内容”skip link（键盘可见，四语言/中英）；每页唯一 h1（`PageHeader`）；章节 h2；卡片 h3；不跳级。
2. **键盘**：所有交互控件可 Tab 到达、可 Enter/Space/方向键操作；顺序与视觉一致；无键盘陷阱（模态除外，模态内圈闭）；自定义组件（组合框、日历、菜单、tabs、抽屉、弹窗）实现标准键位；Esc 关闭顶层浮层；关闭后焦点回到触发元素；`aria-expanded`/`aria-controls`/`aria-haspopup` 正确。
3. **焦点**：`:focus-visible` 清晰可见（≥3:1 对比 + 2px offset）；打开 Drawer/弹窗后初始焦点在标题（信息型）或首个输入/取消（破坏型）；不自动聚焦导致读屏跳过上下文；加载后不抢焦点；移除元素后焦点转移到合理位置。
4. **模态**：`role="dialog"`/`aria-modal="true"`（或原生 `<dialog>`）；`aria-labelledby` 标题、`aria-describedby` 后果说明；焦点圈闭；背景滚动锁 + 不可交互；Esc 关闭（破坏性可要求确认）；点击遮罩不关闭破坏性/step-up；关闭恢复焦点；同一时刻仅一个模态；嵌套步骤在模态内完成。
5. **表单**：每个控件有 label/`aria-label`；必填标识与 `required`/`aria-required`；hint/错误用 `aria-describedby` 关联；错误 `aria-invalid` + `role=alert`/摘要；错误摘要可键盘跳字段；不依赖颜色；保留输入；autocomplete 正确（`username/current-password/new-password/one-time-code`）；客户表单 `noValidate` + 本地化错误；不自动纠正/截断敏感值。
6. **选择与状态**：切换按钮 `aria-pressed`；单选 `radiogroup/radio` 或原生 radio；tabs `tablist/tab/aria-selected`（或链接 + `aria-current`）；排序表头 `aria-sort`；当前导航 `aria-current="page"`；徽章文本 + 颜色；展开/折叠 `aria-expanded`；加载 `aria-busy`；成功/错误 `role=status/alert`。
7. **图片与媒体**：产品图 alt = 商品名 +（颜色/序号）；装饰图 `alt=""`；SVG 图标 `aria-hidden="true"` + `focusable="false"`（装饰）/有 `aria-label`（语义）；图片放大用 `<dialog>`/模态可 Esc；视频（V1 无）不自动播放。
8. **颜色与对比度**：正文/小字 ≥4.5:1；大字号（≥24px 或 ≥18.66px 粗体）≥3:1；UI 组件/图形/焦点 ≥3:1；禁用态可低于但需可辨识；不靠颜色单独传意；遵循 §3.2 token；新增配色必须过对比度脚本。
9. **触控**：目标 ≥24×24（WCAG 2.2 最低），产品标准 ≥44×44（客户/移动）；间距足够；拖拽必须有非拖拽替代（P04/P07 已有“选择仓库/选择文件”替代，保留）；滑动（画廊/日历）必须有按钮替代。
10. **语言与读屏**：`<html lang>` 与当前语言同步（客户四语言 + 内部中英）；`aria-label`/`title`/错误/空态/日期/金额/状态全部本地化；用户自由文本 `dir="auto"`；不在可访问名称中混入英文后缀（如 “ help”）；动态内容变化通过 `aria-live` 适度播报（不刷屏）；表格/图表有文字摘要。
11. **动效**：`prefers-reduced-motion` 禁用/缩短动画、共享元素、视差、自动滚动；闪动 <3 次/秒；无自动播放。
12. **超时**：内部 idle 30 分钟/absolute 12 小时，客户 24 小时/30 天（R08-Q03）；到期前 2 分钟显示可操作警告（“继续使用”需用户操作，不因后台轮询自动续期）；过期后回登录并说明原因；未保存表单在安全范围内保留（或提示）；step-up 有效期 5 分钟（建议）并显示。
13. **错误与帮助**：错误说明原因 + 下一步；提供联系路径（业务员/管理员）；不显示堆栈/内部码；关键操作有可发现的帮助（`HelpTooltip` 改造后：可聚焦、Esc、可点击、移动可用、可访问名本地化）。
14. **自动化与手工**：建议引入 `@axe-core/playwright`（需 Lead 批准 devDependency）在关键页面/弹窗扫描 serious/critical；否则用 Playwright 自写：Tab 顺序/焦点圈闭/Esc/焦点恢复/对比度脚本/`aria-*` 断言；手工 VoiceOver（macOS）走查登录→目录→Drawer→购物车→订单→弹窗；记录到 `docs/ui-review/v1-a11y/`。

### 3.10 性能与图片/大列表（对应 P38，前端需提前遵守）

- **列表**：服务端分页（默认 20），不一次拉全量；筛选/排序走服务端；骨架加载；避免每次输入触发请求（去抖 250–300ms；组合框 SKU/客户搜索去抖/最小字符数）。
- **图片**：原图 + 衍生图（服务端）；列表缩略图用衍生图/合适尺寸；`loading="lazy"`、`decoding="async"`、固定宽高比；产品详情按需加载；上传并发限制（如 3–4 并发，队列可见）；失败重试；大图/像素校验；P04 工作台虚拟化/分页当批次 >50。
- **导入**：大文件客户端仅解析/预览服务端处理；预览表格分页/虚拟化（>100 行）；错误报告可下载；不在浏览器执行公式；不把整表 JSON 放 URL/state 持久化；提交后释放大对象。
- **看板**：聚合由后端完成；前端不做全量订单聚合；缓存/重新验证（stale-while-revalidate 可选）；图表按需懒加载；大数据下钻分页。
- **Drawer/弹窗**：按分节懒加载；关闭后保留列表缓存；避免整页重渲（筛选/抽屉状态局部化）。
- **Bundle**：新页面按 tab 懒加载（`React.lazy`）可选；不引入重型 UI/图表库（若需图表，优先轻量 SVG/现有 CSS 或经 Lead 评估）；图标按需导入。
- **可测指标**：首屏可交互、列表请求、图片总量；P38 以真实压测为准，前端只负责不制造 N+1/全量加载/重复请求。

---

## 4. 组件复用与新增组件 props 草案

> 原则：能复用就复用；共享组件集中在 `src/real/components/**`（`TEAM_CHARTER` 指定由 `frontend-admin` 维护；`frontend-ops` 通过 Lead 或约定的小范围 PR 贡献）；`src/components/ui/**` 是更底层的通用组件，修改需评估旧页面/测试影响。props 为**草案**，实现时可调整命名，但行为契约（焦点/Esc/ARIA/空态/错误/四语言）不得缩水。

### 4.1 复用现有组件矩阵

| 现有组件 | 位置 | 复用于（P/页面） | 需要的改动（建议） |
|---|---|---|---|
| `SideDrawer` | `src/components/ui/SideDrawer.tsx` | P04 图片确认、P05 导入批次详情、P07 调整、P08 订单/客户、P10 客户详情、P12–P15 价格/审批、P18–P29 财务/履约/售后、P35 审计详情、P30 下钻 | 保持现有焦点圈闭/Esc/滚动锁/恢复/减动效；新增 `size`、`headerActions`、`footer`、`dirty`/`onBeforeClose`、`initialFocusRef`、`descriptionId`；移动端全屏；避免双滚动（body 同步 `data-testid` 契约保留） |
| `HelpTooltip` | `src/components/ui/HelpTooltip.tsx` | 目录/购物车/订单价格说明、财务/履约口径说明、看板指标定义、表单帮助 | `label` 即完整可访问名；新增 `closeLabel`（本地化）；内容区改为可聚焦 disclosure 或保留但修正 `role`；移动端可点开/关闭；`aria-controls` |
| `QuantityField` | `src/components/ui/QuantityField.tsx` | 目录/购物车、P32 快速订货、P25 箱内数量 | 保留滚轮/全选；新增 `invalid`、`aria-describedby`、可选步进按钮；`onBlur` 校验；`inputMode` 已具备 |
| `SearchableCombobox` | `src/components/ui/SearchableCombobox.tsx` | 国家、P03 品牌/系列/标签、P04 产品/SKU、P07 仓库/SKU、P10 业务员/客户、P14 SKU 范围、P24 仓库、P30 筛选 | 新增 `invalid`、`aria-describedby`、`loading`、`disabled`、`clearable`；大数据集支持 `onSearch` 异步/最小字符数；保留 `clearOnUnselectedQuery`；空态本地化 |
| `EnglishDateField` → 导出别名 `DateField` | `src/components/ui/EnglishDateField.tsx` | 客户期望发货日、P14 促销起止、P21 退款日期、P30 报表日期、P31 跟进提醒、P35 审计筛选 | 保留 `EnglishDateField` 导出兼容；补 `Cancel` 键、周起始按 locale、`max`/`disabled`/`error`/`aria-describedby`；内部使用传 `locale="en"` 或扩展内部格式 |
| `OrderStatusBadge` | `src/components/ui/OrderStatusBadge.tsx` | 订单列表/详情/审批/客户时间轴、P08 | 保留 10 个旧状态与 `data-order-status`；V1 包装为 `StatusBadge`（`kind="order"`）；不直接承载新正交维度 |
| `ErrorBlock` / `LoadingBlock` | `src/real/RealWorkspace.tsx:445-489` | 所有内部页、客户页 | 客户走 `customerErrorMessage`；内部保留中文摘要 + 技术详情；拆出 `ErrorState`/`LoadingState`/`InlineAlert` 但保留导出兼容（旧测试/页面） |
| `InventoryRegistrationDialog` | `src/real/components/InventoryRegistrationDialog.tsx` | 库存登记；其焦点/滚动锁/幂等“结果未确认先查询”逻辑作为 P07/P18/P24 的模板 | 保留；抽出共享 `FormDialog` 行为（可选）；金额/数量校验与字段错误映射复用 |
| `SelectAllOnFocusInput` | `src/components/ui/SelectAllOnFocusInput.tsx` | 所有金额/数量/TOTP/验证码输入 | 直接复用；TOTP 设 `inputMode="numeric"`、`autocomplete="one-time-code"`、`maxLength={6}`、`pattern="[0-9]*"` |
| `TierBadge` | `src/components/ui/TierBadge.tsx` | P13 内部客户列表、客户等级展示 | **改造**：不再硬编码 Bronze→Diamond；显示配置的 `name`/`name_en`（+ 多语言资料），等级色按 level；客户四语言显示配置名/回退英文；未知 level 返回 null |
| `BrandLockup` / `LanguageToggle` | `src/components/**` | 全站 | 保留；`LanguageToggle` 仅内部；客户用 `CustomerLanguageSelect`；补齐 `aria-hidden` 装饰图标 |
| `fo-*` CSS 类 | `src/index.css:46-131` | 内部卡片/按钮/输入/表格/标签 | 扩展 `.fo-field`、`.fo-table-wrap`、`.fo-badge-*`、`.fo-focus`（可选）；按 §3.2 调整 `--focus` 与橙色文字用法 |
| `customerMessages` / `customerLanguage` / `internalLanguage` | `src/i18n/**`、`src/real/internalLanguage.tsx` | 所有页面 | 客户：F1–F4；内部：新页面用 `useInternalLanguage().t(en,zh)`，不扩 `Localized`；`RealAuthGate` 接入内部语言（P1-14） |

### 4.2 需修改的现有组件 props（草案）

```tsx
// src/components/ui/SideDrawer.tsx —— 向后兼容地扩展
export interface SideDrawerProps {
  open: boolean;
  onClose: () => void;
  onClosed?: () => void;
  title: string;
  subtitle?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  testId?: string;
  closeTestId?: string;
  closeLabel?: string;                 // 已有；调用方必须本地化
  // V1 新增
  size?: 'standard' | 'wide' | 'full'; // 560 / 720 / 100vw；<640 一律全屏
  headerActions?: React.ReactNode;     // 主操作/更多（按状态+权限）
  descriptionId?: string;              // aria-describedby
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  dirty?: boolean;                     // 有未保存修改
  onBeforeClose?: () => boolean | Promise<boolean>; // false 阻止关闭（确认弹窗后）
  bodyTestId?: string;                 // 缺省 `${testId}-body` 保持既有
  disableOverlayClose?: boolean;       // 破坏性/step-up 场景
}

// src/components/ui/HelpTooltip.tsx
export interface HelpTooltipProps {
  label: string;            // 完整可访问名（不再自动追加 " help"）
  closeLabel?: string;      // 本地化关闭文案
  children: React.ReactNode;
  align?: 'left' | 'right';
  testId?: string;
  className?: string;
}

// src/components/ui/SearchableCombobox.tsx
export interface SearchableComboboxProps {
  options: ComboboxOption[];
  value: string;
  onChange: (value: string) => void;
  ariaLabel: string;
  placeholder?: string;
  emptyText?: string;
  testId?: string;
  disabled?: boolean;
  className?: string;
  clearOnUnselectedQuery?: boolean;
  // V1 新增
  invalid?: boolean;
  describedBy?: string;
  loading?: boolean;
  onSearch?: (query: string) => void;   // 大数据集异步搜索（去抖由调用方或组件负责）
}

// src/components/ui/EnglishDateField.tsx（保留旧名导出）
export interface DateFieldProps {
  value: string;
  onChange: (value: string) => void;
  ariaLabel: string;
  testId?: string;
  required?: boolean;
  min?: string;
  max?: string;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
  className?: string;
  locale?: CustomerLocale;             // 客户四语言；内部默认 'en'
  weekStartsOn?: 0 | 1;                // 缺省：en=0，其余=1（可显式覆盖）
}
```

### 4.3 新增组件 props 草案

> 以下组件放入 `src/real/components/`（共享）或具体域目录；`components/ui/` 仅放与业务无关的基元。所有组件必须支持 `data-testid`、`className` 与本地化文案入参；不得内置中文/英文文案（由调用方传入 `t()` 结果）——`StatusBadge`/`EmptyState` 等需要默认文案时可接受 `locale/language` 并调用 i18n 工具。

#### 4.3.1 `PageHeader`

```tsx
interface PageHeaderProps {
  title: string;                    // h1
  description?: React.ReactNode;
  eyebrow?: string;                 // 可选：分组/上下文
  back?: { label: string; onClick: () => void };
  actions?: React.ReactNode;        // 主操作（右）；移动端可折到下方/底部 sticky
  meta?: React.ReactNode;           // 范围/更新时间/口径
  sticky?: boolean;                 // 内部长列表可选
  testId?: string;
}
```

#### 4.3.2 `SectionCard` / `KpiCard` / `ChartPanel`

```tsx
interface SectionCardProps {
  title?: string;                   // h2/h3
  description?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  tone?: 'default' | 'warning' | 'danger';
  collapsible?: boolean; defaultOpen?: boolean;
  id?: string; className?: string; testId?: string;
}

interface KpiCardProps {
  label: string;
  value: string | number | null;    // null → N/A（不得显示 0 冒充）
  unit?: string;
  hint?: React.ReactNode;           // 口径说明（HelpTooltip/小字）
  delta?: { value: string; direction: 'up' | 'down' | 'flat'; label: string };
  icon?: React.ReactNode;
  loading?: boolean;
  testId?: string;
}

interface ChartPanelProps {
  title: string;
  definition?: React.ReactNode;     // 口径说明
  children: React.ReactNode;        // SVG/柱状图等
  tableFallback: React.ReactNode;   // 可访问替代（表格/列表）
  empty?: boolean; emptyText?: string;
  loading?: boolean; error?: React.ReactNode; onRetry?: () => void;
  testId?: string;
}
```

#### 4.3.3 `FilterBar` / `DataTable` / `Pagination` / `RecordCard`

```tsx
interface FilterBarProps {
  search?: { value: string; onChange: (v: string) => void; placeholder: string; ariaLabel: string; testId?: string };
  filters?: React.ReactNode;        // 桌面内联；移动端自动收进 sheet（或由调用方传 mobileFilters）
  active?: Array<{ key: string; label: string; onRemove: () => void }>;
  onClear?: () => void; clearLabel?: string;
  resultCount?: { visible: number; total: number; label: (v: number, t: number) => string };
  actions?: React.ReactNode;        // 视图切换/导出等
  mobileSheetLabels?: { open: string; apply: string; reset: string; title: string };
  testId?: string;
}

interface DataTableColumn<T> {
  key: string;
  header: React.ReactNode;
  render: (row: T) => React.ReactNode;
  align?: 'left' | 'right' | 'center';
  width?: string;
  priority?: 1 | 2 | 3;             // 1 必显；3 窄屏隐藏
  sortable?: boolean;
  sortKey?: string;
  hideOnMobile?: boolean;
}

interface DataTableProps<T> {
  columns: DataTableColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  loading?: boolean;
  error?: React.ReactNode;
  empty?: React.ReactNode;          // EmptyState
  onRowOpen?: (row: T) => void;     // 主标识列仍渲染可聚焦按钮
  rowTestId?: (row: T) => string;
  selectedKeys?: string[]; onSelectionChange?: (keys: string[]) => void;
  selectable?: boolean; selectLabel?: string;
  sort?: { key: string; direction: 'asc' | 'desc' } | null;
  onSortChange?: (next: { key: string; direction: 'asc' | 'desc' } | null) => void;
  pagination?: React.ReactNode;
  mobile?: 'cards' | 'scroll';      // 默认 cards（列表页）；导入差异/对账可用 scroll
  renderMobileCard?: (row: T) => React.ReactNode;
  caption: string;                  // 可访问表格名（可 sr-only）
  density?: 'compact' | 'comfortable';
  testId?: string;
}

interface PaginationProps {
  page: number; pageSize: number; total: number;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (size: number) => void;
  pageSizeOptions?: number[];       // [20, 50, 100]
  labels: { previous: string; next: string; range: (from: number, to: number, total: number) => string; pageSize: string };
  testId?: string;
}

interface RecordCardProps {
  title: React.ReactNode;           // 主标识
  badges?: React.ReactNode;         // 状态徽章组
  fields: Array<{ label: string; value: React.ReactNode; align?: 'left' | 'right' }>;
  onClick?: () => void;             // 整卡可点 + 内部“打开”按钮
  openLabel: string;
  actions?: React.ReactNode;        // 更多操作
  testId?: string;
}
```

#### 4.3.4 状态 / 空态 / 错误 / 加载

```tsx
type StatusKind = 'order' | 'finance' | 'inventory' | 'fulfillment' | 'risk'
  | 'approval' | 'publish' | 'sku' | 'account' | 'afterSales'
  | 'promotion' | 'tier' | 'receipt' | 'refund' | 'correction';

interface StatusBadgeProps {
  kind: StatusKind;
  value: string;
  locale?: CustomerLocale;          // 客户：四语言；内部：undefined
  language?: 'zh' | 'en';           // 内部中英
  size?: 'sm' | 'md';
  withDot?: boolean;
  testId?: string;
  className?: string;
}

interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description?: React.ReactNode;
  action?: { label: string; onClick: () => void; variant?: 'primary' | 'secondary' };
  secondaryAction?: { label: string; onClick: () => void };
  tone?: 'neutral' | 'error';
  testId?: string;
}

interface ErrorStateProps {
  title?: string;                    // 缺省本地化“加载失败”
  message: string;                   // 已本地化/受控
  code?: string;                     // 不向客户展示原始码；内部可显示
  technicalDetail?: string;          // 仅内部可折叠
  onRetry?: () => void; retryLabel?: string;
  actions?: React.ReactNode;
  testId?: string;
}

interface InlineAlertProps {
  tone: 'info' | 'success' | 'warning' | 'danger';
  title?: string;
  children?: React.ReactNode;
  action?: React.ReactNode;
  dismissible?: boolean; onDismiss?: () => void;
  live?: 'polite' | 'assertive' | 'off';
  testId?: string;
}

interface LoadingStateProps {
  variant?: 'page' | 'section' | 'table' | 'cards';
  label: string;                     // 已本地化
  rows?: number;
  testId?: string;
}
```

#### 4.3.5 `ConfirmDialog` / `ImpactOrdersList` / `StepUpDialog`

```tsx
interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description?: React.ReactNode;     // 后果/范围
  children?: React.ReactNode;        // 影响清单、原因输入、核实项
  confirmLabel: string;              // 写结果：“确认取消 3 个待确认订单”
  cancelLabel: string;
  tone?: 'default' | 'danger';
  busy?: boolean;
  confirmDisabled?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
  error?: string;                    // 弹窗内错误（role=alert）；不关窗
  initialFocus?: 'cancel' | 'confirm' | 'first-field';
  closeOnOverlay?: boolean;          // 默认 false（破坏性）
  testId?: string;
}

interface ImpactOrdersListProps {
  orders: Array<{ id: string; orderNo: string; companyCode: string; companyLabel?: string; referenceTotalCents: number }>;
  locale?: CustomerLocale;           // 内部默认 USD 格式
  emptyLabel?: string;
  testId?: string;
}

interface StepUpActionMeta {
  actionLabel: string;               // “批准退款”“冲销核销”“修改底价”
  targetLabel: string;               // 订单号/客户/SKU/员工
  summary?: React.ReactNode;         // 金额/范围/不可逆提示
  reasonRequired?: boolean;
  reasonLabel?: string;
  reasonMaxLength?: number;
  riskNote?: string;
}

interface StepUpDialogProps {
  open: boolean;
  meta: StepUpActionMeta;
  methods?: Array<'totp' | 'recovery-code' | 'password'>; // 服务端返回可用方式
  expiresInSeconds?: number;
  busy?: boolean;
  error?: string;                    // 验证码错误/过期/已用/尝试过多
  reason: string; onReasonChange: (v: string) => void;
  onCancel: () => void;
  onVerify: (input: { method: 'totp' | 'recovery-code' | 'password'; secret?: string; code?: string; password?: string; reason: string }) => Promise<void>;
  testId?: string;
}

// 统一调用封装（推荐）：遇到 step_up_required 时弹窗并只重试一次
interface StepUpRequest {
  run: () => Promise<void>;          // 原操作（内部读取 token 并附到请求）
  meta: StepUpActionMeta;
}
```

#### 4.3.6 时间线、导出、上传、金额/日期与业务组件

```tsx
interface AuditTimelineItem {
  id: string;
  at: string;                        // ISO
  actorLabel?: string;               // 内部：姓名·角色；客户不传
  actorRole?: string;
  system?: boolean;
  action: string;                    // 已本地化动作
  summary?: React.ReactNode;
  reason?: string;                   // 用户/操作原因原文
  changes?: Array<{ field: string; label: string; before?: React.ReactNode; after?: React.ReactNode }>;
  evidence?: Array<{ label: string; onOpen?: () => void }>;
  source?: 'manual' | 'import' | 'system' | 'batch';
  archived?: boolean;
  rawType?: string;                  // 仅内部技术详情
}

interface AuditTimelineProps {
  items: AuditTimelineItem[];
  direction?: 'desc' | 'asc';
  loading?: boolean; error?: React.ReactNode; onRetry?: () => void;
  empty?: React.ReactNode;
  filters?: React.ReactNode;
  hasMore?: boolean; onLoadMore?: () => void;
  testId?: string;
}

// 客户安全时间轴：仅公开节点（由调用方按白名单构造，禁止复现内部字段）
interface OrderTimelineNode {
  key: string;                       // 稳定的客户事件键（映射四语言）
  at?: string;                       // 未发生节点不传
  state: 'done' | 'current' | 'upcoming';
  detail?: React.ReactNode;          // 已本地化说明
  userText?: string;                 // 用户原因原文，dir=auto
}
interface OrderTimelineProps {
  nodes: OrderTimelineNode[];
  locale: CustomerLocale;
  direction?: 'asc' | 'desc';
  testId?: string;
}

interface ExportButtonProps {
  label: string;                     // “导出财务明细”
  permissionHint?: string;           // 无权限时说明；有权限时不传
  allowed: boolean;
  formats?: Array<'csv' | 'xlsx'>;
  scopeSummary: React.ReactNode;     // 当前筛选/范围
  rowEstimate?: number;
  sensitive?: boolean;               // 触发确认（含敏感字段/审计）
  confirmTitle?: string; confirmDescription?: React.ReactNode;
  onExport: (format: 'csv' | 'xlsx') => Promise<void>;
  testId?: string;
}

interface UploadButtonProps {
  label: string;                     // “选择文件”/“上传图片”
  accept: string;                    // 例 "image/jpeg,image/png,image/webp" / ".csv,.xlsx"
  multiple?: boolean;
  maxSizeBytes?: number;
  maxCount?: number;
  helperText?: string;               // 大小/类型/并发/像素限制
  disabled?: boolean;
  busy?: boolean;
  invalid?: boolean; describedBy?: string;
  onFiles: (files: File[]) => void;
  testId?: string;
}

interface FileDropzoneProps extends UploadButtonProps {
  dropLabel: string;                 // “拖拽图片到这里，或粘贴截图”
  pasteEnabled?: boolean;            // 监听 paste（图片）
  children?: React.ReactNode;        // 队列/预览
}

interface MoneyTextProps { cents: number; locale?: CustomerLocale; language?: 'zh' | 'en'; mode: 'customer' | 'internal'; signed?: boolean; strong?: boolean; className?: string; }
interface DateTextProps { value: string | null | undefined; locale?: CustomerLocale; language?: 'zh' | 'en'; mode: 'customer' | 'internal'; includeTime?: boolean; timeZoneLabel?: boolean; className?: string; }

interface PriceBreakdownProps {
  currency: 'USD';
  baseUnitCents: number;
  tierDiscountRate?: number;         // 0–0.5 等（展示用，值以服务端为准）
  tierName?: string;
  promotion?: { unitCents: number; label: string } | null;
  manualUnitCents?: number | null;
  floorUnitCents?: number | null;
  exception?: { unitCents: number; scopeLabel: string; expiresAt: string } | null;
  finalUnitCents: number;
  quantity: number;
  customer?: boolean;                // 客户版不显示内部说明/底价
  locale?: CustomerLocale;
  language?: 'zh' | 'en';
  testId?: string;
}

interface StepIndicatorProps { steps: Array<{ key: string; label: string; state: 'done' | 'current' | 'todo' | 'error' }>; testId?: string; }
interface FormFieldProps { id: string; label: React.ReactNode; required?: boolean; hint?: React.ReactNode; error?: string; children: React.ReactNode; className?: string; }
interface FormErrorSummaryProps { errors: Array<{ fieldId: string; message: string }>; title: string; onFocus: (fieldId: string) => void; }
interface PermissionNoticeProps { required: string; message?: string; back?: { label: string; onClick: () => void }; testId?: string; }
```

**业务级新组件（按 P 归属实现，放域目录）**：

| 组件 | 用于 | 核心 props/行为 |
|---|---|---|
| `ProductEditor`（扩展） | P03/P06 | 分节：基础资料 / 多语言资料 / 包装默认 / 报关默认 / SKU 列表与覆盖；`publishReadiness`、`onSave`、`dirty`、权限禁用原因 |
| `PublishChecklist` | P04/P06 | `ready`、`blockers: Array<{code, label, target?}>`、`onFix`；发布按钮 disabled + 原因；服务端为准 |
| `ImageWorkbench` / `ImageDropzone` / `ImageMatchTable` | P04 | 见 §6.2；`queue`、`matches`、`selected`、`onConfirm`、`onRetry`、`onRemove`、`onReorder`、`onReplace` |
| `ImportWizard` / `DiffTable` / `ImportErrorTable` | P05 | 见 §6.3；`step`、`mode`、`preview`、`errors`、`onUpload`、`onConfirm`、`onDownloadErrors` |
| `InventoryDiscrepancyPanel` | P07 | `discrepancies`、`frozenSkus`、`onRecord`、`onResolve`、`onApprove`/`onExecute`（P29） |
| `OrderDrawer`（`Internal`/`Customer`） | P08 | `orderId`、`initialSection`、`onClose`、`onChanged`、分节注册；深链接 hook |
| `StepUpProvider` / `useStepUp` | P09+ | 统一 403 `step_up_required` 拦截与重试 |
| `TwoFactorEnrollment` / `RecoveryCodesPanel` / `SessionList` | P09/P35 | 见 §6.6 |
| `PriceBreakdown` / `FloorExceptionForm` / `PromotionForm` | P12–P15 | 见 §6.8 |
| `NotificationBell` / `NotificationList` / `WorkbenchStats` | P16 | 见 §6.9 |
| `ReceiptForm` / `AllocationEditor` / `SettlementSummary` / `RefundPanel` / `ReversalPanel` / `FinanceReviewPanel` / `OfflinePurchaseForm` | P18–P23 | 见 §6.10 |
| `DispatchPanel` / `CartonBuilder` / `DocumentList` / `LogisticsPanel` / `DeliveryEvidence` | P24–P27 | 见 §6.11 |
| `AfterSalesCaseDrawer` / `AfterSalesStats` / `CorrectionRequestPanel` | P28–P29 | 见 §6.12 |
| `AnalyticsDashboard` / `PerformancePanel` / `FollowUpTimeline` | P30–P31 | 见 §6.13 |
| `QuickOrderTable` | P32 | 见 §6.13 |
| `AuditLogView` / `SecurityCenter` | P35 | 见 §6.6 |

### 4.4 文件与目录建议（与 `TEAM_CHARTER` 写作用域对齐）

| 目录/文件 | 归属 | 内容 |
|---|---|---|
| `src/real/views/catalog/**` | frontend-admin | ProductWorkbenchView、ImageWorkbenchView、ProductImportView、components（ProductEditor、PublishChecklist、MatchTable、DiffTable…） |
| `src/real/views/inventory/**` | frontend-admin | InventoryOverviewView（由现有 `InventoryView` 重构或并存）、DiscrepancyPanel、InventoryImportView（复用 `ImportView`）、components |
| `src/real/views/pricing/**` | frontend-admin | BasePricesView、TiersView（替换 TierPreviewView）、PromotionsView、FloorExceptionsView、components |
| `src/real/views/finance/**` | frontend-ops | FinanceWorkbenchView、FinanceLedgerView、components |
| `src/real/views/fulfillment/**` | frontend-ops | FulfillmentWorkbenchView、DocumentsView、LogisticsView、AfterSalesView、CorrectionsView、components（P28/P29 若 Lead 同意放 `afterSales/**` 可拆） |
| `src/real/views/analytics/**` | frontend-ops | AnalyticsDashboardView、PerformanceView、FollowUpsView、QuickOrderView（客户快速订货可放客户视图目录，由 Lead 裁决） |
| `src/real/views/security/**` | frontend-ops | SecurityCenterView、AuditLogView、TeamView、AssignmentsView |
| `src/real/views/notifications/**` | frontend-ops | MessageCenterView、AlertsView、NotificationBell/List |
| `src/real/components/**` | frontend-admin（共享） | `PageHeader`、`DataTable`、`StatusBadge`、`ConfirmDialog`、`StepUpDialog`、`UploadButton`、`PageState`、`AuditTimeline`、`MoneyText`、`PriceBreakdown`、`ExportButton` 等；FO 通过 Lead 提交共享改动或放域目录后由 Lead 提升 |
| `src/real/components/orders/**` | frontend-admin | OrderDrawer 外壳、分节容器、深链接 hook |
| `src/i18n/**` | ui-ux（经 Lead 确认） | `customerMessages*`、`customerErrors`、`customerEnums`、`internalText`（可选）；FA/FO 提交 key 请求/四语言草案，UI/UX 审核合并；不得由多人并行改同一文件 |
| `src/auth/RealAuthGate.tsx`、`src/real/RealWorkspace.tsx`、`RealSidebar.tsx`、`RealTopbar.tsx`、`src/real/api.ts`、`src/real/types.ts` | Lead 集成 | 新增 tab/route/provider/API client 由 Lead 统一改，FA/FO 提供 DTO/接口清单与最小 patch 建议 |
| `src/index.css` | Lead + ui-ux | token 增量由 UI/UX 提议，Lead 合并；避免多人在同文件并行 |
| `tests/**` | 实现者与 QA 错开文件 | 组件/单测在 `tests/`；Real E2E 在 `tests/e2e-real/`；QA 独立文件；不得删弱旧测试 |

### 4.5 测试与验收工具建议

- **i18n 守卫（前端单测）**：① 词典完整性（每个 key × zh/es/fr 非空）；② 客户源码字面量 ⊆ 词典（扫描 `t('...')`/`customerMessage(locale,'...')`/`text('...',...)` 第一参）；③ 客户页面禁原始枚举（渲染断言/静态扫描 `PENDING|ACCEPTED|SUBMITTED|APPROVED|EXPIRED|NOT_REQUIRED|SUPERSEDED|RELEASED` 作为文本）；④ 无硬编码英文/中文（扫描客户视图 JSX 文本与禁止词）；⑤ 错误码映射表每个 code × 四语言；⑥ `customerMessage` 占位参数完整。
- **组件测试（@testing-library/react，现有）**：`ConfirmDialog`/`StepUpDialog` 的焦点圈闭、Esc、初始焦点、恢复焦点、错误不关窗、busy 禁用；`DataTable` 排序/选择/空态/无结果；`StatusBadge` 四语言与未知值；`DateField` 键盘/周起始/Cancel 本地化；`NotificationBell` 未读/全部已读/深链接。
- **Playwright**：四语言逐页截图与无横向溢出（375/390/430/768/1024/1440）；客户订单 Drawer 打开/关闭/深链接/返回保留；购物车确认弹窗键盘；上传按钮键盘；step-up 流程（未验证/错误/过期/成功重试一次）；导出权限负向；`toHaveAttribute('lang')`。
- **a11y**：如 Lead 批准可加 `@axe-core/playwright` 做关键页面/弹窗扫描（serious/critical 阻断）；否则自写焦点/ARIA 断言 + 手工 VoiceOver 脚本；对比度脚本（§3.2 表）。
- **视觉**：沿用 `docs/ui-review/<phase>/` 截图目录；新增四语言/移动端/弹窗截图；不要提交大体积无关文件。
- **测试数据**：合成商品/客户/金额；不导出/不写入真实业务数据；不触碰 8087/8088；真实外部通道/模板/设备标 `Owner/Environment gate pending`。

---

## 5. P03–P38 页面地图

> 图例：`新` = 新增页面/视图；`改` = 在既有页面上扩展；`无页面` = 后端/回归/运维任务，无独立前端页面但列出 UI 触点。权限名以 `docs/v1/V1_ARCHITECTURE.md` 与 010–014 迁移为准；本表使用 PM Backlog/交接包中已出现的名称，未定名标“建议”。

| 任务 | 页面/视图（key） | 类型 | 主要用户 / 权限 | 核心 UI 组件 | 规则/验收重点 |
|---|---|---|---|---|---|
| P03 | 产品工作台（`products` 扩展：基础/多语言/包装/报关/SKU 覆盖） | 改 | admin、经理、`catalog.write`；价格字段 `pricing.base.write` | ProductEditor、FormSection、包装/报关默认与覆盖表格、来源徽标、历史入口 | R03-Q03/Q07；AT06/07/28/29；默认→覆盖→出货快照 |
| P04 | 图片工作台（`media`） | 新 | `media.write`；发布检查 `catalog.publish` | ImageDropzone、ImageMatchTable、ImageQueue、ImageGallery、PublishChecklist、历史 | R03-Q04/Q06/Q07；AT07/09/44；主图+每可售色图；拖拽/粘贴/文件名匹配/人工确认 |
| P05 | 产品导入（`product-import`，`import` 保留库存导入） | 新 | `catalog.write`（价格列需价格权；发布不授予） | ImportWizard、StepIndicator、DiffTable、ImportErrorTable、TemplateCard、ResultPanel | R03-Q01/Q02/Q03/Q05/Q07/R09-Q07；AT06/07；差异预览/错误行/原子/幂等/版本冲突 |
| P06 | 产品权限/发布条件/变更历史（并入 `products`、`team`、`audit`） | 改+新（历史 Drawer） | `catalog.publish`、权限授予 `roles.manage`/`permissions.grant`（建议）+ step-up | PublishChecklist、HistoryDrawer/AuditTimeline、PermissionNotice、权限矩阵 UI | R02-Q03、R03-Q02/Q06/Q07、R04-Q06、R09-Q07、R08-Q04；AT07/AT43/AT44 |
| P07 | 库存（`inventory` 重构：总览/仓库/差异冻结；`import` 扩展） | 改 | `inventory.read/write`；盘亏/冻结按 `inventory.write`，解冻按经理/授权 | InventorySummary、DataTable、AdjustDrawer、RegisterDrawer、DiscrepancyPanel、FreezeBadge、Import 预览 | R02-Q04、R09-Q09、R09-Q03；AT10/15/17；保留 reserved；盘亏冻结 |
| P08 | 统一订单 Drawer（内部 `orders` + 客户 `orders`）+ 工作台基础（`home`，P16 完整） | 改+新（Drawer 分节/时间轴） | 内部按范围/权限；客户本企业 | OrderDrawer、OrderTimeline、分节容器、DeepLink hook、WorkbenchStats（P16） | U01–U05；AT08/37；深链接/关闭恢复/固定状态与操作/客户脱敏 |
| P09 | 登录 2FA 挑战、2FA 绑定/恢复码、账户安全（客户可选）、`StepUpDialog`、安全中心个人区（`security`） | 新 | 内部强制 2FA；客户自愿；step-up 按动作 | TwoFactorChallenge、TwoFactorEnrollment、RecoveryCodesPanel、StepUpDialog、SessionList、PasswordPolicyHint | R08-Q01–Q05；AT41/42/43；12/15 位策略、恢复码一次性、不绕过 |
| P10 | 员工与权限（`team`）、客户开户申请（`customers` 分页）、归属转交（`customers`/`assignments`）、RBAC | 新+改 | admin 全部；经理管理业务员不可提权；客户无 | TeamTable、RolePermissionEditor、CustomerRequestQueue、AssignmentTransferDialog、CredentialShownOnce、PermissionNotice | R02；AT02/03/04/44；职责分离/提权拒绝/会话撤销/临时凭据只显一次 |
| P11 | 多采购确认授权（`approvals`/`assignments` 分页）、管理员代操作（`orders` 顶部横幅/审计）、订单逻辑删除（`orders` 筛选/审批/确认弹窗） | 改+新（面板/弹窗） | `orders.manage_confirmers`；admin 代操作；`orders.delete.*` | ConfirmerManager、Grant/Revoke Dialog、ProxyBanner、DeleteRequestDialog、ArchiveBadge、StepUpDialog | R02-Q06/Q08、R09-Q02、R08-Q04；AT05/33/43；不能代客户接受；删除保留证据 |
| P12 | 基础价与底价（`base-prices`）、变更历史、通知 | 新 | admin、经理默认 `pricing.base.write`；底价 `pricing.floor.write` + step-up | BasePriceTable、FloorPriceEditor、PriceHistoryDrawer、MassPriceEdit?（不批量改价除非批准）、Notification | R04-Q06/Q08/Q09、R09-Q04；AT11/12/43；底价修改 step-up + 通知；不改历史成交 |
| P13 | 客户等级与折扣（`tiers` 替换预览）、客户等级展示（Account/目录/购物车/预览） | 改+新 | 经理/admin 配置；客户只读本企业 | TierConfigTable、TierEditDrawer、TierMigrationDialog、TierBadge（改造）、CustomerTierCard | R04-Q01–Q04、R09-Q06；AT34、AT-I18N-01；停用迁移、保护、进度展示四语言 |
| P14 | 限时促销（`promotions`） | 新 | admin、经理/授权 `pricing.promotions.manage`（建议） | PromotionTable、PromotionForm、SkuScopePicker、OverlapErrors、TimelineBadge | R04-Q07/Q09、R09-Q05；AT11/12/14；范围/起止/不重叠/换算单价 |
| P15 | 低价例外（`price-exceptions`）、统一价格引擎展示（Product/QuickOrder/Order Drawer/Cart）、报价快照/审批 | 新+改 | admin 批准例外；经理/销售按权查看/申请；客户只读生效价 | PriceBreakdown、ExceptionForm/Table、QuoteSnapshot、ApprovalPanel、PriceApprovalBadge | R04-Q08/Q09、R09-Q05、R08-Q04；AT12/13/14；底价保护、例外范围/期限、审批绑定 |
| P16 | 消息中心（`messages`）、铃铛（顶栏）、待办/工作台（`home`）、业务员工作台基础 | 新 | 全部内部（按范围）；客户本企业公开 | NotificationBell、NotificationList、MessageCenter、WorkbenchStats、TodoList、CategoryTabs | U02/U14、R02-S01/S02、R09-Q13；AT37/38；已读≠完成；分类/倒序/未读/深链接 |
| P17 | 无独立页面（商业/权限/库存并发专项回归） | 无页面 | QA+全员 | 回归清单（§7.2） | AT02/05/11–17/43/44；旧测试不弱化 |
| P18 | 财务工作台-收款流水/多笔到账/凭证（`finance` 分页） | 新 | `finance.receipt.write`、`finance.read`；admin；授权销售按范围 | ReceiptForm、AllocationEditor、VoucherUpload（私有）、ReceiptTable、DuplicateWarning、OrderPicker | R05-Q01/Q02/Q11；AT18/21；重复流水/币种/凭证/幂等/不自动跨单 |
| P19 | 核销队列、手续费审批、履约锁定展示、台账（`finance` + `finance-ledger`） | 新 | `finance.fee.approve`（经理）、`finance.reconcile`（财务）、admin | SettlementSummary、FeeApprovalDialog、ReconcileConfirm、LockStatusBadge、LedgerTable | R05-Q02/Q03、R09-Q11、R06-Q10；AT19/23/27；足额才结清、手续费不计业绩、同事务通知 |
| P20 | 退款（`finance` 退款分页 + 订单 Drawer） | 新 | 申请：财务/销售按权；批准：admin + step-up；执行：财务授权 | RefundRequestForm、RefundApprovalDialog（step-up）、RefundExecutionDialog、OverpayBadge | R05-Q04/Q05、R04-Q10；AT20/24/43；超付 vs 商品退款、实退才冲减、不形成余额 |
| P21 | 冲销、抽查、异常冻结与恢复（`finance` 分页） | 新 | 冲销/抽查/解除：admin + step-up；财务查看 | ReversalDialog（step-up）、ReviewPanel、AnomalyList、FreezeBanner、ResolveDialog | R05-Q06/Q07/Q08、R09-Q15；AT24/25/26/43；追加反向、抽查非前置、冻结与出库串行 |
| P22 | 线下采购审批（`finance` 分页）、跨月退款归属（`finance-ledger`/`performance`） | 新+改 | 销售申请（当前归属）；经理审批；admin；财务/审计查看 | OfflinePurchaseForm、ApprovalList、PerformanceAdjustmentNote、LedgerFilter | R04-Q05、R09-Q11/Q12；AT34/35；来源唯一、不重复平台单、跨月扣原归属当期 |
| P23 | 财务导出/对账（`finance-ledger`）、客户付款记录（客户 Account 分节 + 订单 Drawer） | 新 | `finance.export` 独立；admin/授权财务；客户只读本企业 | ExportButton、ReconciliationTable、CustomerPaymentsPanel、PaymentRecordDrawer、MoneyText | R05-Q09/Q10；AT18/36/44、AT-I18N-01；脱敏、范围、公式注入、四语言 |
| P24 | 履约工作台-分仓出库（`fulfillment`） | 新 | `fulfillment.dispatch`（独立）；销售当前归属+授权；admin | DispatchQueue、DispatchPanel（按仓/行/数量）、PrecheckList、DispatchHistory、FreezeBadge | R06-Q01/Q02、R05-Q02、R09-Q15；AT26/27；累计≤锁定、各仓完成才已发货、幂等 |
| P25 | 装箱工作台（`fulfillment` 内 / 订单 Drawer） | 新 | `fulfillment.pack`；admin | CartonBuilder、CartonItemEditor、WeightCbmFields、ReconcileBar、SnapshotVersion | R06-Q03、R03-Q03；AT28；整箱/尾箱/混装、CBM、实际称重优先、不反写产品 |
| P26 | 单据中心（`documents` + 订单 Drawer 单据分节 + 客户下载） | 新 | 负责业务员可出 CI/PL；`fulfillment.document.write`；模板 admin；默认资料经理；客户下载已公开 | DocumentList、DocumentGenerateDialog、VersionHistory、RequiredDocsChecklist、TemplateSettings、CustomerDownload | R06-Q04/Q05/Q06/Q11；AT29/44、AT-I18N-03；版本冻结/新版本、CI 金额绑定审批、草稿不可见 |
| P27 | 物流与签收（`logistics` + 订单 Drawer 物流/时间轴 + 客户进度） | 新+改 | 负责业务员/经理/`fulfillment.logistics.write`；客户确认收货/查看公开 | LogisticsEditor、LogisticsHistory、DeliveryEvidenceUpload、OrderTimeline、OverdueBadge、ConfirmReceiptDialog | R06-Q07/Q08/Q09/Q10；AT30/27；人工物流留历史、无证据不完成、不自动完成、逾期只提醒 |
| P28 | 售后工作台与监管（`after-sales` + 订单 Drawer 售后分节 + 客户公开进度） | 新 | `after_sales.register`（当前归属）、`after_sales.liability.confirm`（经理）、admin；客户公开 | AfterSalesCaseDrawer、CaseLinesEditor、LiabilityDecision、CompletionActions、AfterSalesStats、CustomerAfterSales | R06-Q12、R06-S01、R07-Q06/Q07；AT31/32；事件数量≠去重问题件、不重复计销售、不重复计数 |
| P29 | 异常更正（`corrections` + 订单 Drawer 分节/库存差异） | 新 | 申请：业务/仓库；批准：经理；执行：独立库存人员；admin 监督 | CorrectionRequestForm、CorrectionApproval、CorrectionExecution、EvidenceUpload、ImpactPreview、DiscrepancyLink | R09-Q10、R06-Q09/Q12、R09-Q09；AT31/38/26；审批执行分离、证据、不删原事实、管理员通知 |
| P30 | 经营看板（`analytics`：总览/客户/SKU/库存/售后/财务监管） | 新 | 经理（业务范围）、admin（全部+售后/财务监管）；销售仅本人+团队排名（不可看他人明细） | KpiCard、ChartPanel、RankingTable、AnalyticsFilters、DrillDownDrawer、N/A 空态、ExportButton | R07-Q01–Q11、R06-S01；AT36/32/35；口径说明、N/A、业务时区、权限先于聚合 |
| P31 | 业绩与目标（`performance`）、目标配置、客户跟进（`followups`/客户详情/工作台） | 新 | 业务员（本人+团队排名）、经理（范围/设目标）、admin | PerformanceSummary、TargetTable/TargetEdit、RankingTable、FollowUpTimeline、NoteEditor（内部/客户可见）、ReminderBadge | R07-Q01–Q04/Q12、R09-Q12；AT35/36/37；净业绩口径、无目标显示未设置、备注可见性/历史 |
| P32 | 客户快速订货（Catalogue 内模式 / Cart 入口） | 新（客户） | 客户本企业授权账户 | QuickOrderTable、SkuSearch、BulkQtyPaste/Import、RevalidationBanner、PriceBreakdown、CartAddSummary | U05、R04/R09、R09-S02；AT-I18N-01；重验当前 SKU/品牌/MOQ/价格/库存、不沿用过期价、绕不开共享购物车 |
| P33 | 通知渠道配置/Outbox/企业微信 Webhook/客户关键邮件（`alerts`/`settings` 分节） | 新（内部配置） | admin（渠道/模板/测试 step-up）；经理看业务默认？ | ChannelConfigForm、WebhookForm（密钥只写）、UserMappingTable、EventSubscription、TestMessageDialog（step-up）、OutboxTable | R09-S01、R09-Q13、R08-Q11；AT39（外部 gate）；最小摘要、无映射不群发、SSRF/密钥不入日志 |
| P34 | 严重告警 WebSocket/外部监控/告警中心（`alerts`） | 新（内部） | admin（`admin.alerts.manage`）；经理配置业务阈值（R07-Q11） | AlertIncidentList、AlertDetail、ChannelStatus、ThresholdSettings、TestAlertDialog、ExternalProbeStatus | R08-S01、R08-Q11、R07-Q11；AT40（外部 gate）；通道独立、失败告警、不执行外部命令 |
| P35 | 安全中心（`security`）、审计日志（`audit`）、365 天归档、权限加固 | 新 | 个人安全：全部内部；组织/审计：admin、`audit.read` | SecurityCenter、TwoFactorStatus、SessionList、AuditLogTable、AuditDetailDrawer、AuditTimeline、ArchiveBadge、PermissionMatrix（只读） | R08-Q07/Q14、R02/R08；AT42/43/44/47；追加不可改、脱敏、归档检索、受控恢复 |
| P36 | 无独立业务页面（备份/恢复/媒体一致性）；运维状态可放 `settings` 只读分节 | 无页面（可选只读状态） | admin/运维；不提供网页还原 DB | OpsStatusCard（最近备份、异地加密、恢复演练、RPO/RTO 记录）、MaintenanceBanner（如启用） | R08-Q06/Q08/Q14；AT46；禁止网页直接还原、恢复批准/维护模式/审计 |
| P37 | 无独立页面；登录/部署/版本标识可读 | 无页面 | admin/运维 | 版本/环境徽标（footer/topbar 可选，不暴露敏感主机信息）、Real-only 断言提示 | R08-Q09、AT45/49；生产强制 Real、HTTPS、Secure cookie、CI；前端不提供 Mock 切换入口 |
| P38 | 无独立页面；性能优化影响列表/图片/导入/看板 | 无页面 | 全员 | 分页、虚拟化/懒加载、骨架、图片衍生、上传并发限流、请求去抖、错误重试 | R08-Q10、AT48；不以“压测通过”宣称容量（需 Owner/环境实测） |

---

## 6. P03–P38 重点页面详细设计

> 每节固定给出：**目标 / 主要区块 / 关键操作与权限 / 服务端错误与空态 / 文案注意 / 移动端策略 / 验收清单**。所有页面默认遵守 §3（token、shell、a11y、i18n、响应式、错误/空态/加载/确认/step-up/时间线/导出）。权限名为建议/候选，最终以 `docs/v1/V1_ARCHITECTURE.md` 与迁移 010–014 为准；实现时把“建议”替换成实际 key 并回填本节。
>
> 通用验收（每页都适用，后文不重复）：无原始枚举/裸 key/undefined；空态/无结果/无权限/加载失败/409 五态完整；键盘可完成主流程；400/403/404/409/422 有可操作提示；无横向页面溢出（375/390/430/768/1024/1440）；页面标题 h1 + 可访问名；四语言（客户）或中英（内部）；不伪造成功/不展示假数据。

### 6.1 P03 产品工作台（含 P06 发布条件与变更历史）

**目标**：一个有录入/发布/价格权限的人，在一个工作台完成产品与 SKU 的完整资料维护：基础与多语言资料、包装/报关默认值与 SKU 覆盖、SKU 颜色/状态/MOQ/价格字段/图片绑定、发布前检查、发布/下架、字段/图片/发布历史追溯；无权限者只见只读或对应按钮禁用并解释。覆盖 R03-Q02/Q03/Q06/Q07、R09-Q07、P03/P06。

**主要区块**

```
PageHeader: 产品工作台 / Products            [新建商品(需 catalog.write)]  [导入产品] [视图 Grid|List]
FilterBar: 搜索(款号/中英名/品牌/系列)  状态(全部/已发布/草稿/停用)  品牌  系列  发布就绪(是/否)  [清除]
┌ 列表（List/Grid）──────────────────────────────────────────────────────────────────────────┐
│ [缩略图] 款号 · 品牌      英文名 / 中文名         SKU/图片/颜色图  [草稿|已发布] [发布就绪?]  ⋯ │
│  点击行 → 右侧 ProductDrawer（宽 720）或全屏编辑：                                              │
│   Tabs: 基础资料 | 包装与报关 | SKU 与价格 | 图片 | 发布检查 | 变更历史                          │
│   ┌ 基础资料：英文品名*、品牌*、系列、分类*、风格、规格/材质、英文描述、中文/西/法资料(可选)、标签 ┐ │
│   ├ 包装与报关：产品默认(箱规/外箱尺寸/毛净重/CBM 自动/HS Code/申报要素/原产地/唛头模板)          │ │
│   │   SKU 覆盖表：每 SKU 显示“继承/已覆盖/已清空”，可“覆盖/重置为默认”；显式清空与未提交区分         │ │
│   ├ SKU 与价格：颜色(中英/多语言)、HEX、状态(启用/停用)、MOQ(≥10)、基础价/底价(权限)、图片绑定、SKU 级包装/报关覆盖 │ │
│   ├ 图片：跳转/内嵌图片工作台（P04），显示主图与每色图就绪情况                                    │ │
│   ├ 发布检查：服务端 publishReadiness 清单（见下），就绪才可发布；未就绪显示缺失项与修复入口          │ │
│   └ 变更历史：字段/图片/发布/SKU 状态/价格前后值、操作者、时间、原因、来源（手动/导入）              │ │
└────────────────────────────────────────────────────────────────────────────────────────────┘
```

**关键操作与权限**

| 操作 | 权限（建议/以 ARCH 为准） | 行为与校验 |
|---|---|---|
| 新建草稿、编辑基础/包装/报关/SKU 非价格字段 | `catalog.write` | 保存前客户端校验 + 服务端 422 字段映射；成功页内提示 + 历史事件；草稿默认不发布 |
| 编辑基础价/底价 | `pricing.base.write` / `pricing.floor.write`（底价另见 P12 + step-up） | 字段级禁用并说明“需要价格权限”；无权限提交被服务端拒绝（不静默忽略）；历史记录 old→new？底价走 P12 专用流程 |
| 上传/替换/排序/删除图片、绑定颜色 | `media.write` | 复用 P04；发布条件实时刷新；删除最后主图/色图时提示发布条件将失败 |
| 发布 / 下架 | `catalog.publish` | 发布：先 `publishReadiness`，未就绪禁用并列出缺失项；成功后历史事件。下架：若影响待确认订单 → `ConfirmDialog` + `ImpactOrdersList`（复用现有 `getPendingOrderImpact`），事务内复核；已确认订单不可被下架回滚（R09-Q03） |
| 停用/重新启用 SKU | `catalog.write`（状态） | 停用影响待确认订单 → 影响预览；停用最后可售 SKU 时发布条件检查；已发布产品停用最后颜色涉及发布条件/R09-Q07 口径 |
| 查看历史 | `catalog.read`（+ `audit.read` 可看更全） | 只读、追加不可改；分页/加载更多；敏感字段脱敏；字段标签中英 |
| 导入产品 | `catalog.write`（价格字段另需价格权；不授予发布） | 跳转 P05；导入结果回写产品历史（批次号/操作者） |

**发布条件（服务端为准，前端只渲染 `publishReadiness`）**：① 至少 1 个启用（active）SKU；② 主图存在且有效；③ 每个可售颜色/启用 SKU 有对应有效图片（R03-Q06）；④ 必填资料完整、品牌/分类有效（R03-Q02“资料齐全”）；⑤ 价格字段有效（若产品需展示价格）。`blockers[]` 每项包含 `code`、可读标签、目标（如“颜色：黑色缺图”“缺少主图”），点击“去修复”定位到对应 Tab/字段。**禁止仅用前端本地判断**；下架/图片删除/SKU 停用/导入更新/发布共用同一服务端校验。旧数据（无颜色概念）需按架构的兼容/迁移策略处理，前端不为旧数据造颜色。

**服务端错误/空态**

- 409 `version_conflict`：加载最新数据并保留本地草稿（若可合并）；顶部提示“产品已在其他会话更新，已加载最新版本，请核对后保存”；不静默覆盖。
- 422 字段错误：定位到字段/Tab；摘要置顶；保留输入。
- 403 权限：对应按钮禁用 + 说明；直调拒绝显示权限提示。
- 409 发布条件不满足：展示 `blockers` 清单；不显示“已发布”。
- 409 下架/SKU 停用影响集合变化：影响预览弹窗提示重新查看（现有文案保留）。
- 空态：无产品（新建/导入）；筛选无结果（清除筛选）；无权限查看（`PermissionNotice`）；加载失败（`ErrorState`）。
- 历史空态：“尚无变更记录”（新商品）；图片空态由 P04。
- 乐观锁：SKU/产品保存带 expectedVersion；冲突刷新。

**文案注意（内部中英）**

- 字段标签首选中英对照（如“英文品名 / English name”“包装默认 / Packaging defaults”），新字段用 `t('English', '中文')`；不要依赖 `Localized`。
- 来源/覆盖状态用明确标签：“继承默认 / Inherited”“已覆盖 / Overridden”“已清空（使用默认）/ Cleared (uses default)”；避免用“无”混淆“未提交”与“显式清空”。
- 包装/报关说明需标注“出货时以实际装箱/称重/报关快照为准；修改产品资料不改变历史出货/成交快照”（R03-Q07、P25/P26）。
- 价格权限提示：“修改基础价需要价格权限；请联系管理员授予”而非仅禁用。
- 历史展示用稳定事件标签，如“字段修改 / Field updated”“发布 / Published”“下架 / Unpublished”“图片变更 / Image changed”“SKU 状态 / SKU status”，并注明来源（手动/导入/批量）。
- 不显示内部阶段名/开发术语；不把“测试模板”当正式数据。

**移动端策略**

- 列表：卡片（缩略图 + 款号/名称 + 状态 + 发布就绪 + 打开）；搜索全宽；状态/品牌筛选进 sheet。
- 编辑：`SideDrawer` 移动全屏；Tabs 改为横向滚动或下拉分段；字段单列；包装/报关/覆盖表在移动端用卡片（SKU 名称 + 继承/覆盖/清空）；保存栏 sticky 底部；长表单离开确认。
- 图片：P04 移动端“选择图片”+ 匹配列表卡片 + 全屏确认；不依赖拖拽/粘贴。
- 历史：时间线堆叠；diff 展开不横向溢出；长中英文值 `break-words`。
- 触控：≥44px；数字字段 `inputMode=decimal/numeric`；价格输入两位小数。

**验收清单**

- [ ] 新建草稿 → 补资料 → 发布检查 → 发布 → 下架；全程中英一致，无原始枚举。
- [ ] 无 `catalog.write` 不能编辑/新建；无 `pricing.base.write` 改价被拒且不静默；无 `catalog.publish` 发布按钮禁用/服务端拒绝。
- [ ] 包装/报关：默认→SKU 覆盖→重置/显式清空可区分；非法值/负值被拒并定位；修改后历史留存；不反写历史出货（P25/P26 联验）。
- [ ] 发布条件：缺主图/缺颜色图/无启用 SKU/必填缺失 → 发布按钮禁用 + 具体 blockers；补图/启用后恢复；已发布产品更新/SKU 停用/删图触发同一校验（AT07）。
- [ ] 下架/SKU 停用影响待确认订单：显示订单清单；事务内集合变化（409）提示重新查看；不误取消已确认订单。
- [ ] 历史：字段/图片/发布/SKU 状态/价格变更前后值、操作者、时间、来源；不可编辑；导入来源可追溯批次。
- [ ] 并发：两个标签页保存/发布，旧版本被 409 拒绝且草稿不丢；错误可操作。
- [ ] 权限负向直调 API 被拒（QA/SEC）；移动端 390/768 可完成核心操作；无横向溢出；键盘可操作表单/Tab/抽屉。
- [ ] 旧 `AdminCatalogView` 测试/`real-catalog`/`catalogInventory` 回归不退化；现有 `data-testid`（如 `admin-product-search`、`product-new`、`product-publish`）保留或提供兼容映射。

---

### 6.2 P04 图片工作台

**目标**：有 `media.write` 的员工在一个工作台完成批量上传（拖拽/粘贴/多选）、按文件名匹配款号/SKU、人工确认绑定、设置主图/顺序/角度/颜色、替换/删除留历史；发布人员可直观看到“主图 + 每可售颜色图”就绪情况；所有上传安全限制与错误可见。覆盖 R03-Q04/Q06/Q07、R09-Q07、AT07/09/44。

**主要区块**

```
PageHeader: 图片工作台 / Media                      [下载文件名规范?] [上传/拖拽/粘贴区]
┌ 左：上传队列/落点（Dropzone）──────────────┐  ┌ 中：匹配与确认（批次表）────────────────────────┐
│ • 拖拽图片/粘贴截图/选择文件（多选）        │  │ 批次 # / 文件名 / 大小 / 状态(待确认/已绑定/失败) │
│ • 限制：JPG/PNG/WebP；≤X MB/张；≤N 张/批；  │  │ 建议目标：款号 → SKU/颜色；匹配依据/置信     │
│   ≤X 像素；并发 ≤3；不接受 SVG/可执行内容    │  │ 冲突：多产品命中/无命中/重复；必须人工选择     │
│ • 队列：缩略图/进度/失败重试/移除           │  │ [全选未确认] [确认绑定(仅已选/已确认)]          │
└─────────────────────────────────────────────┘  │ 每个文件：目标产品/SKU/颜色/角度/场景/主图     │
                                                   └──────────────────────────────────────────────┘
┌ 右/下：产品图片库（Workspace 常驻或按产品筛选）──────────────────────────────────────────────┐
│ 产品选择/搜索 → 图片网格：主图徽章(Primary)、排序、角度/场景、颜色绑定、来源文件、版本/历史     │
│ 操作：设为主图、上移/下移/拖拽排序、改角度/绑定颜色、替换、软删除；发布就绪徽章（主图+每色图）   │
│ 历史 Drawer：上传/替换/删除/排序/主图/颜色绑定，操作者、时间、批次、旧图引用                      │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

**匹配规则（UI 约定；最终解析由后端/规范确定）**：文件名去扩展名，按约定的分隔符/模式解析款号（product code）与 SKU code/颜色（例如 `PRODUCTCODE`、`PRODUCTCODE_SKU`、`SKU.png`）；大小写不敏感；不猜测模糊名称；同一文件命中多个产品/SKU、无命中、重复上传、SKU 不存在/跨产品 → 标为**需人工确认/冲突**；**任何绑定必须人工确认**（可批量确认已选，但不得默认自动绑定）；确认前显示预览与目标详情；确认后返回结果明细（成功/失败/冲突）；失败项可重试/改绑，不丢已上传文件（批次状态服务端保存或前端队列可恢复；刷新后仍可查看最近批次/重试）。

**关键操作与权限**

| 操作 | 权限 | 说明 |
|---|---|---|
| 上传/粘贴/拖拽/多选 | `media.write` | 无权限隐藏上传区；服务端逐文件/批次校验；失败项保留可重试；不因一个文件失败丢整批 |
| 人工绑定/改绑 | `media.write` | 逐文件/批量确认；确认后写审计/历史；冲突必须选择；不得自动绑定 |
| 设主图/排序/角度/场景/颜色绑定 | `media.write` | 排序持久化；主图唯一；颜色绑定须属于同产品 SKU；修改留历史 |
| 替换/删除 | `media.write` | 软删除，保留历史引用；删除最后主图/色图影响发布 → 提示 blockers；不物理删除被历史引用的资产 |
| 发布/下架 | `catalog.publish` | 复用 P06 `PublishChecklist`；图片工作台只展示就绪状态与 blockers，不自行发布（可跳转产品工作台） |
| 查看历史/旧图 | `media.read`/`catalog.read` | 按权限下载/预览；私密附件与公开媒体权限分离（P26 起） |

**上传安全与限制（前后端共同）**：只接受 JPG/PNG/WebP（按内容嗅探，不仅扩展名）；限制单文件大小、像素/尺寸、批次数量、并发；随机存储名、禁用路径穿越；**拒绝 SVG 与可执行内容**（或按安全审核的净化策略，V1 默认拒绝）；原图与衍生图（缩略/中/大）分离；私密附件单独权限；上传失败/限流提示；不在日志/前端记录敏感路径；孤儿清理不得删除历史引用。前端展示限制并提前校验（大小/类型/数量），最终以服务端为准。

**服务端错误/空态**

- 文件错误：类型不支持、伪装 MIME、超大、超像素、损坏、SVG/恶意、超并发/限流、重复/幂等；逐文件展示原因 + 重试/移除；`role=alert` 汇总。
- 匹配错误：无匹配、歧义、SKU 不存在、跨产品、已绑定；提示人工选择/跳过；不自动创建产品/SKU。
- 批次过期/已确认：提示批次状态；重复确认同批次返回幂等结果。
- 发布条件：显示缺主图/缺色图清单（颜色名/SKU），提供“去补图/去发布检查”。
- 空态：队列为空（拖拽/粘贴/选择提示 + 限制）；产品无图（上传引导）；筛选无结果；无权限（`PermissionNotice`）；加载失败重试。
- 刷新/断网：批次/已上传结果可恢复或明确提示重新上传；不出现“上传成功但绑定失败无提示”。

**文案注意（内部中英）**

- “拖拽/粘贴/选择”三种入口都写清；粘贴仅桌面有效时标注“支持粘贴截图”；移动端文案只提选择/拍照。
- 匹配状态用明确词：“精确匹配 / Exact match”“需确认 / Needs confirmation”“未匹配 / Unmatched”“冲突 / Conflict”；禁止把“建议匹配”写成“已绑定”。
- 确认按钮写结果：“确认绑定 N 张图片 / Bind N images”；未选时禁用并说明；绑定后“已绑定 N 张，N 张需处理”。
- 限制说明包含：格式、单张大小、像素、每批数量、并发/限流、SVG 拒绝原因（“出于安全考虑不接受 SVG”）。
- 历史与发布条件不出现内部存储名/路径；颜色用中英文名；SKU/款号 mono。
- 四语言不适用（内部）；错误用中英摘要 + 技术详情。

**移动端策略**

- 上传：可见“选择图片/拍照”按钮（`accept="image/*"`、`multiple`）；拖拽与粘贴为桌面增强；显示已选数量/大小/进度；超限即提示。
- 匹配：列表卡片（缩略图 + 文件名 + 建议目标 + 状态下拉/选择）；点击打开全屏确认；批量操作放底部 sticky 栏；无横向溢出。
- 产品图片库：2 列网格；操作菜单（设主图/上移/下移/改色/替换/删除）；长按不唯一入口；触控 ≥44px。
- 历史：全屏 Drawer/页面；时间线堆叠。
- 性能：一次选多张大图时先压缩/限制数量由服务端策略决定；前端限制并发与总大小并提示；大图预览懒加载。

**验收清单**

- [ ] 桌面拖拽/粘贴/多选均可上传；移动端选择图片/拍照可用；键盘可完成上传（按钮聚焦 + Enter/Space）。
- [ ] 文件名匹配：精确/歧义/无匹配/重复/跨产品/不存在 SKU 均正确分类；**确认前不绑定**；人工选择后可绑定；批量确认有结果明细。
- [ ] 主图唯一、排序持久化、角度/场景/颜色绑定生效且属于同产品；替换/删除留历史；旧图可追溯；不物理删除被引用资产。
- [ ] 删除最后主图/色图、停用 SKU 后发布检查立即失败并指出缺失；补图后恢复（AT07）。
- [ ] 错误 MIME/伪装/超大/超像素/SVG/路径穿越/并发超限被拒并逐文件提示（AT09/AT44，QA/SEC 负向）。
- [ ] 与 `media.write`/`catalog.publish` 权限分离：无 `media.write` 不能上传/绑定/删；无 `catalog.publish` 不能发布；直调 API 拒绝。
- [ ] 发布就绪与产品工作台/导入更新（P05/P06）使用同一服务端检查；不出现两处结论不一致。
- [ ] 旧产品图片功能（`image-upload`、`setPrimaryImage`、`reorderImages`、`removeImage` 等旧测试）兼容或按 Lead 计划的迁移路径保留；旧 P01/P02 图库/预览回归通过。
- [ ] 中英切换不丢队列/草稿/选中；移动端 390/768 无溢出；历史/错误可读。

---

### 6.3 P05 产品导入（CSV/XLSX 新增/更新、差异预览、原子提交）

**目标**：员工下载版本化模板，选择显式“新增/更新”模式，上传 CSV/XLSX（Products/SKUs/Packaging/Instructions），在服务端预览中看到新增/更新/无变化/错误（含前后值、错误行/列/原因），确认后整批原子提交；无价格权限导入价格列被拒；无发布权限不改变发布状态；已发布产品合法更新保持发布、不满足发布条件整批拒绝；预览后数据/权限变化 → 409 零写入；同键重试幂等。覆盖 R03-Q01/Q02/Q03/Q05/Q07/R09-Q07、AT06/07。

**主要区块**

```
PageHeader: 产品导入 / Product import
StepIndicator: ① 选择模板与模式 → ② 上传文件 → ③ 差异预览 → ④ 确认导入 → ⑤ 结果
[步骤 1] 模板卡：模板版本 vX（更新日期/列说明/示例）  [下载模板 CSV] [下载模板 XLSX]
         模式：● 新增（仅新建草稿） ○ 更新（按款号/SKU 更新）  ○ 新增+更新?（按后端支持）
         说明：空白=不覆盖；清空需按协议（如 "<CLEAR>" 或显式列，以模板说明为准）；不得用导入发布/删除/改锁定量/改价格（无权限）
[步骤 2] FileDropzone（.csv/.xlsx；≤行数/≤体积；不接受宏/公式执行）；上传后服务端解析并返回批次/预览
[步骤 3] 摘要：新增 N · 更新 N · 无变化 N · 错误 N · 跳过 N；[下载错误报告]
         Tabs：Products | SKUs | Packaging | Instructions（或合并视图）
         DiffTable：行号 | 款号/SKU | 字段 | 旧值 → 新值 | 变化(新增/更新/清空/错误) | 错误列/原因
         · 错误行置顶/过滤：[仅看错误]；点击行定位；公式/非法值/重复/未知枚举/价格无权限/发布条件
         · 阻塞：有错误时不可提交（或按后端允许跳过？默认整批拒绝）；提示修复后重新上传/重预览
         [重新选择文件] [确认导入（需权限，批量 N 行）]
[步骤 4] ConfirmDialog：批次版本、将新增/更新数量、影响范围（新草稿/已发布保持）、不可逆/原子说明
         → 提交（幂等键/批次绑定服务端）；busy；不可重复点击
[步骤 5] 结果：成功（原子提交 N 行，时间，批次号）/ 409 冲突（零写入，需重新预览）/ 幂等重放（同一结果）
         [查看变更历史] [再导入一个文件] [查看导入的草稿产品]（新增时）
```

**关键操作与权限**

| 操作 | 权限 | 说明 |
|---|---|---|
| 下载模板 | 登录即可（内部） | 模板带版本与说明；下载不写数据；不提供旧版未支持格式 |
| 上传/预览 | `catalog.write` | 预览经服务端解析/校验/保存批次；不写业务数据（仅批次表）；权限在提交时再次校验 |
| 含价格列导入 | `pricing.base.write` / `pricing.floor.write`（按列） | 无权限 → 拒绝（不是忽略）；错误说明具体列/行；零写入；不通过导入改底价/锁定量/发布状态 |
| 提交 | `catalog.write` + 字段权限 | 显式确认；原子；幂等键；批次/版本/digest 绑定；提交时重验权限/产品版本/发布条件；并发冲突 409 零写入 |
| 已发布产品更新 | `catalog.write`（不授予发布） | 合法更新保持发布；全量校验发布条件不满足 → 整批拒绝（R09-Q07）；无 `catalog.publish` 不能借导入发布/下架 |
| 下载错误报告 | 同上 | 安全转义 CSV（防公式注入）；不含敏感路径/堆栈；错误行/列/原因/原值 |
| 查看批次/历史 | `catalog.read`/`audit.read` | 批次、行、操作者、前后值、时间、来源；失败批次保留诊断但不产生部分业务变更 |

**服务端错误/空态**

- 文件：类型/大小/行数/编码/空文件/畸形 XLSX/公式/宏/路径/压缩炸弹 → 拒绝并说明；不落可执行路径。
- 行/列错误：缺必填、重复款号/SKU、非法枚举/数值/金额/日期、未知品牌/系列/标签、SKU 属于错误产品、清空协议不合法、发布条件不满足、价格无权限 → 错误表定位行/列/字段/原因；有错误默认整批不可提交。
- 409：产品/权限/批次版本在预览后变化 → 零写入，提示重新预览；不覆盖他人修改。
- 幂等：同键同负载重复提交返回同一结果（不重复建/改）；同键异负载冲突。
- 403 权限：不显示成功；给出所需权限；直调拒绝。
- 空态：未选文件（模板/模式引导）；预览 0 行（提示空文件/模板错误）；无错误（可提交）；无权限（`PermissionNotice`）；加载失败重试。
- 结果：部分失败不会出现（原子）；若后端有“跳过错误行”策略，必须显式勾选并展示将跳过行数（默认不做；以 PM/架构为准）。
- 刷新/离开：预览批次在服务端可恢复（按批次 ID/最近批次）；长上传离开确认；不把大表放 localStorage。

**文案注意（内部中英）**

- 步骤/状态明确：“新增 / Create”“更新 / Update”“无变化 / Unchanged”“清空 / Clear”“错误 / Error”；不要用“成功”描述预览。
- 空值/清空协议在 UI 明示，避免“我以为空着会清空”的误操作；危险清空用醒目标记。
- 权限拒绝文案：“导入包含价格列（基础价/底价），当前账户没有价格修改权限；本次导入未写入任何数据。请联系管理员授予价格权限或移除价格列后重试。”
- 发布状态说明：“新导入产品为草稿；已发布产品的合法更新保持发布；发布条件不满足时整批拒绝。”
- 原子/幂等说明：“确认后将整批提交；任何一行失败都不会写入；重复提交同一批次不会重复生效。”
- 冲突：“数据或权限在预览后发生变化，本次未写入任何数据；请重新上传/刷新预览后再确认。”
- 错误报告列：行号、款号/SKU、字段、原值、原因（中英）；报告中不出现内部堆栈/路径。
- 模板下载/错误报告的文件名与 UTF-8 编码说明。

**移动端策略**

- 上传：可见按钮（`accept=".csv,.xlsx"`）；文件选择器支持；显示文件名/大小/行数；超限提示。
- 预览：摘要卡（2×2 或横向滚动）；DiffTable 移动端改为**行卡片**（款号/SKU + 字段 + 旧→新 + 错误），支持“仅看错误”筛选；大表分页/加载更多；错误报告下载。
- 确认：底部 sheet `ConfirmDialog`；展示关键数量/影响；不可逆说明；防误触。
- 结果：清晰成功/失败；返回/继续；长文本换行；触控 ≥44px；无横向溢出。
- 键盘：文件按钮可聚焦；预览筛选/确认可键盘；错误行定位。

**验收清单**

- [ ] 模板可下载且带版本/说明；新增/更新模式显式；列映射兼容既有格式；错误行列可定位并导出安全错误报告。
- [ ] 差异预览显示新增/更新/无变化/清空/错误与前后值；空白不覆盖；显式清空生效；预览存服务端带版本。
- [ ] 有错误时不可提交/零写入；提交原子（任一行失败全部回滚）；重复提交幂等；同键异负载冲突。
- [ ] 预览后产品/权限/版本变化 → 409 且零写入；不静默覆盖。
- [ ] 无价格权限含价格列 → 拒绝且零写入；无发布权限不改变发布状态；新导入为草稿；已发布合法更新保持发布；发布条件不满足整批拒绝（AT06/AT07）。
- [ ] 不能通过导入删除、改锁定量/库存、改底价、绕过发布权限（负向测试）。
- [ ] 历史/审计：批次、行、操作者、来源（导入）、前后值可追溯；失败批次不产生部分变更。
- [ ] 公式/CSV 注入/超大/畸形安全负向通过（QA/SEC）；错误报告安全转义。
- [ ] 内部中英切换不丢步骤/预览/选中；移动端 390/768 可完成上传→预览→确认；无横向溢出；键盘可用。
- [ ] 既有库存导入（`ImportView`/`inventoryImport`）不退化；旧 `import-file`/`import-commit` 等测试保留。

---

### 6.4 P07 库存（人工录入、导入、盘亏差异、SKU 冻结）

**目标**：授权库存人员维护 `on_hand` 与 `unsellable`（原因必填、前后值/审计/版本并发），`reserved` 永远只读由系统维护；批量导入先预览后原子提交（保持既有 4B-03 语义）；当实际盘点低于锁定量时记录差异、保留全部锁定、冻结该 SKU 新增销售并通知经理/管理员，不把 `on_hand` 写成小于 `reserved` 的假值、不删锁定；经理/授权人员在补货或受控处理后可申请/执行解冻（与 P29 衔接）。覆盖 R02-Q04、R09-Q03、R09-Q09、AT10/15/17。

**主要区块**

```
PageHeader: 库存 / Inventory     [登记库存(需 inventory.write)] [导入库存] [刷新]
SegmentedTabs: 库存总览 | 仓库视图 | 差异与冻结(角标)
库存总览：
  KPI（可选）：SKU 数 / 有库存 SKU / 冻结 SKU / 低于锁定的差异数（真实数据；无权限不显示）
  FilterBar：搜索 SKU/款号/品名/仓库；仓库；状态（全部/正常/冻结/有差异）；仅看低可售
  DataTable：SKU | 产品 | 仓库 | 在手 | 预占(只读锁图标) | 不可售 | 可售 | 状态[正常/冻结/差异] | 更新 | ⋯
  行操作：查看/调整（Drawer）；查看流水/历史；冻结详情（如有）；登记（如尚无记录）
  AdjustDrawer：SKU@仓库、当前值（在手/预占/不可售/可售/版本）、新在手、新不可售、原因(必填)、
                校验提示（on_hand ≥ unsellable + reserved；reserved 不可改）、影响预览（可售变化/发布?）、
                [取消][保存调整]；成功后页内提示 + 更新行（版本+1），旧版本并发 409 刷新
仓库视图：左侧 SKU 搜索/选择 + 仓库选择（键盘/触屏可完成，拖拽为增强）；右侧仓库卡片（库存/可售/版本/差异/冻结）
差异与冻结：
  记录与实际盘点：SKU/仓库、锁定量、实盘量、差异量、证据/原因、盘点人/时间、状态(待处理/已批准补货/解冻/已更正)
  冻结 SKU 列表：SKU、冻结原因、影响中的锁定/订单数、冻结时间、状态、可执行动作（按权限）
  动作：记录差异（inventory.write/盘点权）；申请补货/处理；经理审批；授权库存执行解冻/更正（P29）
```

**关键操作与权限**

| 操作 | 权限 | 说明 |
|---|---|---|
| 手工登记/调整 on_hand/unsellable | `inventory.write`（独立授予，R02-Q04） | 无需逐次审批但必须原因+日志+前后值；`reserved` 只读；`on_hand ≥ unsellable + reserved`；版本乐观锁；超范围/负值拒绝；普通调整不能绕过盘亏/冻结 |
| 导入库存 | `inventory.write` | 复用现有预览/提交/幂等语义（`inventory_import_batches`）；预览旧→新；任一行失败整批拒绝；不修改 reserved；不新建余额（按既有规则）；过期/重复/未知/非法拒绝 |
| 记录盘点差异（实盘 < 锁定） | `inventory.write`（或独立盘点权；以 ARCH 为准） | 不直接写 `on_hand < reserved`；创建差异事件，保留锁定；冻结 SKU 新增销售；通知经理/admin；证据/原因必填；购物车/确认/可订购性消费冻结 |
| 申请/审批/执行解冻或补货处理 | 申请：库存/业务；审批：经理；执行：独立库存执行（P29） | 未核准前保持冻结；解冻必须关联差异/证据/审批/执行；不自动解冻；审计；通知 |
| 查看库存/仓库/差异 | `inventory.read`（销售只读） | 销售只读视图不显示调整/登记按钮；无权限提示；客户不显示内部差异/盘点备注，仅目录“补货中/不可订购” |
| 停用仓库/产品/客户 | 按 P07/P10/P24 权限 | 仓库有有效锁定不得停用（现有校验保留）；停用不释放已确认预留；新增交易阻断；受控后台履约继续（P24） |

**服务端错误/空态**

- 409 版本冲突：加载最新行；保留输入？调整是权威值写入，冲突时显示最新值并让用户确认重填（不要静默覆盖）；提示“库存已在其他会话更新，请核对最新值后重新提交”。
- 422：`on_hand < unsellable + reserved`、负数、非整数、unsellable > on_hand、缺失原因/原因过长、SKU/仓库不存在/停用、冻结中不允许新增销售；给出具体原因与当前值。
- 盘亏：若 DB check 不允许直接写，则 UI 只提供“记录差异/冻结”路径；错误说明“已保留锁定并冻结新增销售”，不提示“已调整库存”。
- 409 `inventory_exists`：登记时已存在 → 转入“查看/调整已有记录”，绝不把 POST 重试成 PATCH（复用现有 `InventoryRegistrationDialog` 逻辑）。
- 提交结果未确认（超时/网络）：提示“查询最新状态后再决定是否重试”，不重复登记（现有正例）。
- 导入：文件/行错误/过期/重复/未知 SKU/仓库/权限；整批拒绝；幂等重放结果。
- 空态：无库存记录（引导登记/导入）；筛选无结果（清除筛选）；仓库无记录；无权限（`PermissionNotice` 取代当前纯文案 `You do not have inventory access.`，并保留兼容文案）；加载失败重试。
- 冻结/差异空态：“当前没有库存差异/冻结记录”。

**文案注意（内部中英）**

- 明确“在手 / On hand”“预占（系统维护，只读）/ Reserved (system-managed, read-only)”“不可售 / Unsellable”“可售 / Available = 在手 − 预占 − 不可售”；页面顶部/帮助说明公式。
- 区分“登记（首次绝对数）”“调整（更正绝对数）”“盘亏差异（实盘 < 锁定，保留锁定并冻结新增销售）”“更正（P29 受控）”；不要用“调整”描述盘亏。
- 冻结原因/解冻动作写清：“冻结该 SKU 新增销售；已有锁定与已确认订单不受影响；补货/受控处理后解除。”
- 状态徽章：“正常 / Normal”“冻结 / Sales frozen”“存在差异 / Discrepancy open”；不要显示原始枚举。
- 失败/未确认文案：“提交结果尚未确认，请先查询最新状态，勿重复登记。”
- 数字输入：整数、范围、单位 PCS；原因必填 maxLength 500；导入文件限制（500 行/1 MB 既有，若变更需同步文案与测试）。

**移动端策略**

- 总览：表格→卡片（SKU/品名/仓库 + 在手/预占/可售 + 状态 + 调整按钮）；筛选进 sheet；搜索全宽。
- 调整：`SideDrawer` 移动全屏/底部 sheet；当前值只读摘要 + 新值 + 原因；数字键盘；保存 sticky 底栏；冲突时展示最新值。
- 仓库视图：SKU 选择 + 仓库选择（无需拖拽）；仓库卡片单列；操作 ≥44px。
- 差异/冻结：卡片列表；记录差异表单全屏；证据上传用 `UploadButton`；审批/执行按权限显示。
- 导入：复用 P05 移动模式（步骤、摘要、行卡片、错误报告）。
- 无横向页面溢出；触控 ≥44px；键盘可完成登记/调整/导入确认。

**验收清单**

- [ ] 手工登记/调整：原因必填、前后值/审计、版本并发、`reserved` 不变；非法值拒绝并定位；无权限不可操作（AT10）。
- [ ] 导入：预览旧→新、错误行、整批原子、幂等、过期/重复/未知拒绝；不修改 `reserved`；旧 `inventoryImport`/`warehouse-registration` 测试保留。
- [ ] 盘亏：实盘 < 锁定 → 产生差异事件、保留锁定、不写非法 `on_hand`、冻结 SKU 新增销售、通知经理/admin；购物车/确认/可订购性拒绝新增；已有锁定/已确认订单保留（AT10/15/17）。
- [ ] 解冻/更正：未核准前仍冻结；审批/执行分离、证据/审计/通知；不自动解冻（与 P29 联验）。
- [ ] 仓库/产品/客户停用：有锁定仓库不可停用；停用不释放已确认预留；新增交易阻断；受控履约可继续（AT17，P24 联验）。
- [ ] 库存/冻结/差异状态中英正确，无原始枚举；客户目录显示“补货中/不可订购”四语言且不泄露内部差异。
- [ ] 移动端 390/768 可完成调整/登记/导入确认/查看差异；无溢出；键盘/触控可用。
- [ ] 旧 `InventoryView`/`WarehouseInventoryView`/`InventoryRegistrationDialog` 测试与 `data-testid` 兼容；旧权限只读视图保留。
- [ ] 与 P24 出库、P29 更正、P15 预留/冻结消费的口径一致（QA 联验）。

---

### 6.5 P08 统一订单 Drawer（含客户时间轴；P11/P15/P18–P29 扩展）

**目标**：建立唯一的订单详情工作台：内部（销售/经理/admin）与客户共用 `SideDrawer` 外壳，按角色/状态/权限渲染分节与主操作；固定当前状态与主要操作、内容区独立滚动；URL 深链接可刷新恢复；关闭恢复搜索/分页/滚动；不把详情堆在列表底部；每操作按状态与权限显示并由服务端重验；客户只见公开节点、四语言、无原始枚举/内部信息。P08 先交付外壳/分节容器/深链接/客户时间轴/工作台基础；P18–P29 填充财务、履约、单据、售后、更正分节。

**分节与内容（内部版）**

| 分节 | 内容 | 权限/可见 | 来源任务 |
|---|---|---|---|
| 概览 | 订单号、主状态 + 正交徽章（财务/库存/履约/风险）、客户（可跳客户详情）、提交人、当前归属/提交时归属（审计快照）、承诺出货日、交付要求、状态说明、取消原因、备注 | 按数据范围；`orders.read_all`/`sales.read_assigned`；admin 全 | P08 |
| 商品与报价 | 行（款号/SKU/颜色/数量/参考价/成交价/行小计）、参考总额/成交总额、价格说明、报价快照（价格版本/来源/时间） | 按范围；客户仅公开金额 | P08/P15 |
| 方案与审批 | 当前方案版本/状态/价格审批状态、行改价、接受/拒绝记录、采购确认授权状态、审批历史（改价/延期/释放/删除） | 销售当前归属 + `sales.write`；审批权；客户只看可接受/已接受结果 | P08/P11/P15 |
| 仓库与预留 | 分仓分配、预占/履约锁定状态、到期/最迟期限/已批延期、逾期、延期/释放申请与审批、部分到账保护提示 | 按权限；客户只见整单进度，不显示库位 | P08/P15/P19/P24 |
| 财务 | 应收、到账明细（凭证仅授权）、分配、手续费/审批、核销状态、超付应退、退款/冲销、抽查/异常冻结 | `finance.read` 等；客户公开付款/退款记录（无内部核查/银行） | P18–P23 |
| 履约与单据 | 各仓实际出库进度、装箱/重量/CBM、PI/CI/PL 版本与公开状态、物流、签收证据、出货逾期 | 内部履约权限；客户见整单发货/公开单据/物流/签收 | P24–P27 |
| 售后 | 售后事件、责任认定、完成数量、退货入库/补发/更正关联 | 内部按权；客户公开进度 | P28–P29 |
| 日志/时间线 | 内部完整审计事件（actor/role、前后值、原因、来源、审批、证据链接）；客户安全时间轴 | 内部 `audit.read` 或订单权限；客户白名单 | P08/P35 |

**Drawer 外壳结构**

```
SideDrawer (size=wide/full, headerActions, footer)
  Header: 订单号(mono) + 主状态徽章 + [财务][库存][履约][风险] 小徽章 + 客户/归属(按权限)
          headerActions: 主操作（当前状态+权限，唯一主按钮；次要进“更多”）
  Tabs (横向滚动/下拉)：概览 | 方案 | 财务 | 履约 | 单据 | 售后 | 日志   （按权限/状态显示）
  Body (single scroll, aria-busy per section): 分节内容 + 行内错误/重试
  Footer (sticky, 移动端): 主操作（与 headerActions 同步，避免重复/禁用态不一致）+ 关闭
```

**主操作矩阵（示例；最终以状态机+权限为准）**

| 订单状态/条件 | 主操作（按角色） | 次操作 | 说明/前置 |
|---|---|---|---|
| `PENDING_CONFIRMATION` 无方案 | 销售：保存方案（`sales.write` + 当前归属）；客户：修改数量/取消 | 更多（取消申请/查看日志） | 客户仅无方案时可改数量；有方案时只能接受/拒绝/取消 |
| 待改价审批（`PENDING`） | 审批人：批准/驳回（`orders.approve_price`，审批中心/详情分节） | 销售：查看 | 审批绑定价格/方案值；改值后需新审批 |
| 方案已接受，待确认 | 销售：按仓分配并确认（`sales.write` + 归属 + 分配有效） | 申请延期/释放（如已确认） | 事务内校验价格/授权/库存/分配；不足整单失败 |
| 已确认/预占（付款前） | 销售：申请延期/申请整单释放；财务：登记到账；经理/审批：审批延期/释放 | 查看预留/日志 | 72h/240h/312h；超期不自动取消；部分到账保护 |
| 已结清/履约锁定 | 履约：登记分仓出库/装箱/单据/物流；客户：确认收货（全部出库后） | 更正/售后/日志 | 未结清/冻结/缺单据/存在阻断异常不可出库 |
| 已发货 | 物流/签收证据；客户确认收货；业务员凭证据完成 | 售后登记 | 不自动完成；部分出库不显示“已发货” |
| 已完成 | 售后登记/查看；归档（按权限） | 日志/单据 | 退款/售后不自动改出库事实 |
| 已取消 | 查看取消原因/历史；重新下单入口（客户） | 日志 | 取消/释放需审批与资金/出库核验（R09-Q08） |
| 已删除/归档 | 仅授权查看（归档筛选）；不可恢复除非受控 | 日志 | 逻辑删除保留全部证据；不物理删除 |

- **每操作必须服务端重验**：前端隐藏只做体验；409/403/422 以行内/弹窗反馈；操作成功刷新分节与列表对应行（不整页闪白）。
- **管理员代操作**（P11）：若以管理员身份代业务员操作，Drawer 顶部显示 `ProxyBanner`（“正在以管理员身份代操作；需填写原因并记录审计”）；不能代客户接受（按钮不出现/服务端拒绝）；代操作需 step-up（按 R08-Q04）。
- **深链接与恢复**：`?order=<id>&section=<key>`；打开时 `history.pushState`/`replaceState`；关闭移除参数并恢复列表（搜索/分页/滚动位置/选中行焦点）；刷新/直接打开深链接：先鉴权拉取，再打开对应分节；无权/不存在显示客户友好或内部权限提示；不把 token/邮箱/金额放 URL。
- **客户版**：`CustomerOrderDrawer` 独立组件 + 客户 DTO；分节：进度（`OrderTimeline`）、商品与金额（四语言商品名/颜色、USD）、方案与接受（四语言枚举/说明）、付款记录（公开、四语言、无内部核查/银行）、物流与单据（公开单据下载、物流历史公开字段）、售后公开信息；**不渲染**内部审批人/银行/库位/风险/责任/内部备注/成本；`data-testid="order-detail"` 保留（兼容现有 `real-orders` 测试，但位置从列表底部迁入 Drawer，测试需同步）。
- **工作台基础（P08 范围）**：`WorkbenchStats`/待办计数（待确认、待改价审批、待收款、预留将到期/超期、待发货、客户跟进）；点击跳筛选清单/打开 Drawer；读通知不消待办；仅真实状态；无权限不显示/不请求；P16 完成消息中心/全部待办。

**服务端错误/空态**

- 加载详情失败/404/403：Drawer 内 `ErrorState` + 重试/返回；客户不泄露存在性；不把内部错误给客户。
- 单节失败：行内错误 + 重试，不拖垮其他分节；`aria-busy`。
- 409 冲突：刷新详情 + 提示重新核对；保留用户未提交草稿（若有）；不要静默重放写操作。
- 422：行内具体原因（库存不足/分配不等于接受数量/价格/授权失效/冻结/缺单据/未结清）；定位分节/字段。
- 403：权限提示/按钮禁用说明；直调拒绝。
- 幂等：确认/核销/出库/签收等需幂等键；网络失败显示“结果未确认，查询最新状态”，不重复提交。
- 空态：无方案（“尚未提交方案”）；无付款（“暂无到账记录”）；无物流（“尚未登记物流”）；无售后（“暂无售后事件”）；无日志（极少数，显示“暂无事件”）；不显示未发生节点为已完成。
- 客户时间轴：未发生节点不显示；若状态缺失显示当前状态与说明，不虚构。

**文案注意**

- 内部：状态/动作中英；金额/日期/时区清晰；错误给下一步；审计/内部备注不进入客户版；原始枚举只出现在技术详情/审计原始值（收起的 `<details>`）。
- 客户四语言：状态/枚举/事件/按钮/空态/错误全部 `t()`/`customerEnumLabel`；用户填写原因原文保留；`customerVisibleNote` 结构化；不显示内部审批/银行/库位/风险/责任；不出现 `PENDING_CONFIRMATION`/`APPROVED`/`PLAN_ACCEPTED` 等原始码；`PCS` 单位统一；金额 USD；日期 locale；带时间标时区。
- 客户时间轴节点（U03）：已提交 → 方案接受/退回 → 已确认（库存已预留至 X）→ 已付款/待付款 → 准备发货 → 已发货（整单全部出库）→ 已签收 → 已完成；取消/售后公开节点；每节点说明当前客户动作（如“请确认方案”“请确认收货”），不显示内部动作。
- 后续 P23/P27/P28 新节点文案必须先入词典（四语言），否则不得上线该节点。

**移动端策略**

- Drawer <640 全屏（`100dvh`，`w-full`），头/尾 sticky；Tabs 横向滚动或下拉；单个滚动区；键盘不遮挡输入；关闭/返回 ≥44px；滚动到错误/主操作。
- 主操作在底部 sticky 栏（避免被长内容淹没）；与 header 主操作互斥/同步；busy 禁用；破坏性/step-up 用底部 sheet。
- 客户订单列表点击 → 全屏 Drawer；返回恢复列表滚动/筛选；深链接刷新恢复。
- 长分节（日志/商品行/装箱）可折叠/分页；表格→卡片；金额右对齐；无横向滚动（必要表格容器内滚动）。
- 触摸：确认/取消/关闭 ≥44px；客户确认收货需二次确认 + 回执提示。

**验收清单**

- [ ] 内部：任一订单从列表打开 Drawer；详情不在列表底部；内容独立滚动；关闭/Esc/遮罩（非破坏性）恢复搜索/分页/滚动/焦点；焦点圈闭；`aria-labelledby`。
- [ ] 深链接 `?order=<id>&section=...` 刷新可恢复；直接打开无权/不存在显示对应状态；关闭清理 URL；客户深链接同样。
- [ ] 状态+权限驱动主操作：无权限看不到/不可点且服务端拒绝；409 冲突提示重新核对；每操作后分节/列表刷新正确；不出现假成功。
- [ ] 客户版：仅公开 DTO/节点；四语言无原始枚举/缺键/英文历史；用户原因原文；内部审批/银行/库位/责任不出现；客户 `order-detail` 测试 ID 保留（测试同步）。
- [ ] 客户时间轴节点与 P23/P27/P28 真实状态一致；未发生不显示；不伪造完成；取消/售后节点正确。
- [ ] 分节扩展点：单节失败不影响其他；无权限分节不请求；后续 P18–P29 可直接接入并测试。
- [ ] 工作台基础（如 P08 交付）：计数来自真实状态；点击定位；读通知不消待办；无权限/转交后不显示。
- [ ] 现有 `ordersDrawer.test.tsx`、`real-orders.spec.ts`、`real-order-confirmation.spec.ts` 行为保持或按计划同步更新；旧 4B-05 行为不退化。
- [ ] 移动端 390/768：全屏 Drawer、单滚动区、底部主操作、可键盘操作；四语言长文案无溢出。
- [ ] 内部中英切换不丢当前分节/输入/滚动；客户切换语言不丢当前订单/分节/滚动。

---

### 6.6 P09 + P35 安全中心（2FA / 设备 / step-up / 审计）

#### 6.6.1 P09 登录与账户安全、2FA、恢复码、step-up

**目标**：内部人员强制 TOTP 2FA（客户自愿）；实现 12/15 位密码策略提示、首登提醒可跳过但不绕过 2FA、恢复码一次性、step-up 高风险二次认证、会话/设备可见与撤销、受控管理员恢复（网页不直接解锁）；所有文案中英/四语言、键盘可达、不泄露密钥/验证码。

**主要区块与流程**

```
[登录] 用户名/密码 → （内部强制）2FA 验证页（TOTP 6 位；[使用恢复码]；错误/限流；[返回登录]）
                  → 客户若已开启 2FA：同样挑战；未开启：直接登录
[首登改密提醒/账户设置] 密码策略提示（动态：已启 2FA 最低 12 位；未启 2FA 最低 15 位；含字母+数字；不含用户名）
                  → 改密成功：撤销旧会话、取消提醒；跳过：账户级持久化，后续仅在账户设置提醒
[2FA 绑定向导] 说明/二维码 + 手动密钥（可复制，仅本次显示）→ 输入 6 位验证码 → 启用
                  → 一次性展示恢复码（下载/复制/打印；勾选“我已保存”）→ 绑定完成
[账户设置/安全] 我的 2FA 状态（已启用/未启用；恢复码剩余数?）→ 重新生成恢复码（step-up/密码再认证）
                  [关闭 2FA]（客户可选；需满足 15 位密码策略；再次认证）
                  [会话/设备列表] 当前会话标识、创建/最近活动/到期（按策略）、[撤销其他会话]；管理员可撤销指定账户会话
[step-up] 任意高风险动作 → StepUpDialog（§3.7.8）→ TOTP/恢复码/密码（按服务端方法）→ 重试一次
[管理员恢复] 普通内部账户由最高管理员核实身份后重置（生成临时凭据/重置 2FA）；最高管理员全丢走受控运维流程（网页不提供绕过入口）
```

**关键操作与权限**

| 操作 | 权限 | 说明 |
|---|---|---|
| 登录 2FA 挑战 | 登录流程 | 内部强制；客户仅在启用时；错误不泄露账号是否存在；限流倒计时；恢复码一次性原子消耗 |
| 绑定/启用 2FA | 本人 | 需当前密码/已登录；启用后展示恢复码一次；服务端校验 TOTP 重放窗口；不把 secret 写日志/URL/localStorage |
| 关闭 2FA | 本人（客户；内部不允许关闭） | 客户关闭需满足 15 位密码策略 + 再次认证；内部强制不可关闭；关闭后按服务端撤销/更新会话 |
| 重新生成恢复码 | 本人 + 再认证 | 旧码立即失效；一次性展示；不显示完整历史 |
| 查看/撤销会话 | 本人；admin 可管理他人（按权限） | 显示当前会话/设备摘要（UA 摘要，不显示 token）；撤销立即生效；登出全部 |
| 管理员重置 2FA/密码 | admin + step-up | 仅受控流程；不通过邮件直解锁；记录原因/审计/通知；撤销旧会话；生成临时凭据只显一次（复用 `AdminCustomersView` 模式） |
| step-up | 动作权限 + 再次认证 | 服务端校验 token（action/target/session/短时/一次性）；UI 仅收集验证码与原因 |
| 客户账户安全 | 客户本人 | 2FA 可选；账户设置内可改密/开关 2FA/查看会话；四语言 |

**服务端错误/空态**

- 登录/2FA：凭据错误、需要 2FA、验证码错误/过期/重放、恢复码已用/无效、尝试过多限流、会话过期、账户停用、密码策略不符（12/15 位/字母数字/含用户名）——全部本地化；不显示内部码/堆栈。
- 绑定：二维码/secret 生成失败、验证码错误、已启用、并发；可重试/重新生成（旧 secret 失效）。
- 恢复码：剩余数量不展示精确值（可选）或仅“已使用/剩余 N 个”；全部用完提示联系管理员；不重复展示。
- 会话：列表为空/过期；撤销失败重试；当前会话不可撤销（或撤销即登出）。
- step-up：缺少/过期/错配/重放/限流/方法不可用；弹窗内错误不关闭；取消无副作用。
- 空态：无其他会话（“仅当前设备”）；未启用 2FA（清晰启用引导，内部显示强制说明）；无恢复码（生成引导）。
- 受控恢复：页面不提供“绕过 2FA/直接解锁”；显示“请联系最高管理员/按受控运维流程”；最高管理员全丢显示“按 R09-Q14 受控服务器恢复流程”，不提供网页入口。

**文案注意（内部中英 / 客户四语言）**

- 密码策略必须动态且准确：**启用 2FA 最低 12 位；未启用 2FA 最低 15 位**；含字母与数字、不得含用户名、不得与当前相同；首登提醒可跳过但不放宽 2FA（R08-Q02）。客户提示四语言；内部中英。
- 2FA 文案：不展示 secret 以外的敏感信息；二维码页面提示“仅本次显示，请勿截图分享”；恢复码提示“每个恢复码只能使用一次；请离线保存；丢失后联系管理员”；不承诺“绝对安全”。
- step-up 文案：说明动作、对象、金额/范围、原因必填性、有效期、仅用于本次操作；错误区分“验证码不正确/已过期/已使用/验证失败次数过多”。
- 登录错误不区分“用户名不存在/密码错误”；会话过期提示重新登录；不显示内部错误。
- 恢复/重置：说明“管理员核实身份后重置；旧会话已撤销；下次登录需重新绑定 2FA”；不写“已通过邮件解锁”。
- 客户四语言：账户安全页全部 key（2FA、恢复码、会话、密码提示）；恢复码/密钥为数据不翻译；日期/时间 locale + 时区。

**移动端策略**

- 2FA 输入：单输入 6 位 + `inputMode="numeric"` + `autocomplete="one-time-code"` + 允许粘贴；自动去空格；不自动提交（或明确“输入完整后自动验证”策略，V1 建议手动/Enter，避免误触）。
- 恢复码：可复制/下载/打印；长列表可滚动；一次性展示页显著提示，离开前确认“已保存”。
- 二维码/手动密钥：窄屏二维码居中 + “无法扫码？手动输入”折叠；复制按钮 ≥44px。
- 弹窗底部 sheet；键盘不遮挡输入；错误在输入框上方/下方可见；焦点管理；触控 ≥44px。
- 会话列表：卡片（设备/时间/当前徽章/撤销）；撤销需确认；管理员恢复/重置用确认 + step-up。

**验收清单**

- [ ] 内部未完成 2FA 绑定/验证只能进入必要认证流程，不能访问业务；客户未开启直接登录、开启后需挑战；首登提醒可跳过且不绕过 2FA（AT41/AT-AUTH-01）。
- [ ] 12/15 位策略、弱密码、含用户名、同密码、错误验证码、限流（含 `password.ts` 全部文案）本地化且前后端一致；客户四语言。
- [ ] 恢复码一次性/原子消耗/重放拒绝；重新生成使旧码失效；全部用完提示；不重复展示。
- [ ] step-up：未验证/过期/重放/错配/其他账户/缺原因（必填动作）失败；成功后仅重试原操作一次；取消无副作用；token 不持久化、不进 URL/日志（AT43）。
- [ ] 会话列表与撤销：停止/改密/2FA 重置/权限变更按策略撤销旧会话；当前会话标识正确；管理员可撤销指定账户（受控）。
- [ ] 管理员恢复：无网页“直接解锁”后门；普通内部账户重置流程、最高管理员受控恢复入口说明正确；审计/通知完整。
- [ ] 客户可选 2FA、关闭需 15 位策略；四语言；手机 390 可完成绑定/验证/恢复码保存；键盘/读屏可用。
- [ ] 不显示验证码/secret/恢复码于日志、URL、Toast、错误；`html lang`/aria 本地化；无原始枚举。
- [ ] 安全负向（TOTP 重放、恢复码双花、暴力尝试、token 错配）由 QA/SEC 联验（AT41/42/43）。

#### 6.6.2 P35 安全中心（组织安全、审计日志、365 天归档、权限加固）

**目标**：为 admin/审计提供可检索、可追溯、不可篡改的审计与安全视图；普通内部人员看到自己的安全状态；覆盖 2FA 强制状态、会话/设备、角色/权限矩阵（只读或跳转团队页）、管理员恢复指引、审计日志（筛选/详情/前后值/脱敏/导出按权限）、归档状态（365 天归档/关键证据保留）、隐私删除受控流程入口说明；不提供网页直接改库/绕过。

**主要区块**

```
PageHeader: 审计日志 / Audit log   [导出(需 audit.export/admin)] [刷新]
FilterBar: 时间范围(业务时区) | 操作者/角色 | 动作/类别(订单/财务/库存/权限/安全/系统) | 对象类型/ID | 关键字 | 严重级别
DataTable: 时间 | 操作者(角色) | 动作 | 对象 | 摘要 | 来源(手动/导入/系统/代操作) | [归档] | 详情
AuditDetailDrawer: 事件完整信息：actor/role/来源 IP 摘要?（按策略脱敏）、target、前后值 diff、原因、请求上下文（request id，若有）、
                   审批/step-up 记录、关联业务（订单/收款/单据）、证据附件链接（按权限）、原始类型（技术详情折叠）；只读、追加不可改
SecurityCenter:
  我的安全：2FA 状态、会话/设备、改密、恢复码状态
  组织安全(admin)：内部 2FA 覆盖率/未绑定名单（不显示 secret）、强制策略、管理员恢复记录/受控流程说明、
                    权限矩阵（角色×权限只读或跳转团队）、告警设置入口(P34)、安全事件列表(登录失败/权限变更/2FA 变更)
  归档/保留：普通审计在线 365 天后加密归档（状态/检索说明/归档时间）、关键业务证据独立保留、隐私删除受控流程说明（不提供普通删除按钮）
```

**关键操作与权限**

| 操作 | 权限 | 说明 |
|---|---|---|
| 查看审计列表/详情 | `audit.read`（admin 默认） | 按数据范围；敏感字段脱敏（密码/密钥/完整凭证/银行账号/2FA secret）；不显示 token |
| 导出审计 | `audit.export` 或 admin（建议；以架构为准） | 按当前筛选；敏感字段最小化；审计导出行为本身记录；公式注入安全 |
| 权限矩阵查看/变更 | 查看：admin/经理范围；变更：`roles.manage` + step-up（P10） | 变更走 P10；P35 不提供绕过；变更撤会话/审计/通知 |
| 归档检索 | `audit.read` | 归档后仍可检索（按保留策略）；不误删关键财务/库存/订单证据；归档/恢复状态可见 |
| 隐私删除受控流程 | admin/受控流程（非普通 UI） | 说明流程与审批；不提供普通“永久删除”；法定删除独立受控 |
| 安全事件查看 | admin/审计 | 登录失败、2FA 变更、权限变更、管理员恢复、会话撤销；可跳转关联审计 |

**服务端错误/空态**：无权限（`PermissionNotice`）；筛选无结果（清除筛选）；归档查询失败/归档中（状态说明 + 重试）；导出权限/范围错误；审计不可编辑（无编辑入口）；空审计（新系统/筛选无结果）；隐私删除流程不可用（说明由受控流程处理）。

**文案注意（内部中英）**：动作名用业务语言（“修改底价”“批准退款”“撤销权限”“逻辑删除订单”），原始 action code 放技术详情；时间带时区；`actor` 区分本人/代操作/系统；归档说明“普通审计在线保留 365 天，之后加密归档；关键业务证据单独保留”；隐私删除说明“不通过普通界面执行”；不要写“永久删除/一键清空”；对 `details` 做脱敏提示。

**移动端策略**：审计列表→卡片（时间/操作者/动作/对象/详情）；筛选 sheet；详情全屏 Drawer；diff 可折叠；导出在移动端可用但建议桌面；触控 ≥44px；无横向溢出；长 JSON 技术详情可横向滚动容器。

**验收清单**

- [ ] 审计列表/详情：actor/role、target、前后值、原因、时间、来源、审批/step-up、关联证据；只读、追加不可改；敏感字段脱敏；无密钥/密码/完整凭证（AT47/AT44）。
- [ ] 筛选/分页/深链接/导出（权限/范围/审计/公式注入）；无权限不能看/导出。
- [ ] 365 天归档与关键证据保留：归档状态可见、可检索说明与保留策略一致（P35/P36 联验，AT47）；不提供普通删除/清空。
- [ ] 安全中心：我的 2FA/会话；admin 组织视图（内部 2FA 覆盖率、未绑定名单不含 secret）；管理员恢复记录；权限矩阵只读/跳转；隐私删除说明正确。
- [ ] 安全事件（登录失败/2FA/权限/恢复）可追溯；不泄露敏感信息；中英完整。
- [ ] 移动端 390/768 可查询/查看详情；键盘/读屏可用；无横向溢出。
- [ ] 与 P09 step-up、P10 权限变更、P36 备份/恢复的边界清晰：网页不能直接还原 DB/绕过 2FA。

---

### 6.7 P10 + P11 团队、客户治理、采购确认授权、代操作与逻辑删除

#### 6.7.1 P10 RBAC、员工账户、客户申请审批、归属转交

**目标**：admin 可管理全部内部账户与权限；经理可管理业务员账户（仅业务员、不可提权）；客户开户申请由业务员/经理发起，经理/有权限者审批，临时密码安全一次性交付；拒绝后可修改重提；客户归属转交事务内更新并撤销旧访问/通知，保留历史业绩与审计；客户公司/账户/品牌授权管理在 `customers` 内完成。

**主要区块**

```
团队（team）:
  PageHeader: 员工与权限 / Team & permissions   [新建员工(需 accounts.manage)]
  Tabs: 员工账户 | 角色与权限矩阵(按权限) | 管理员恢复记录(跳安全中心?)
  DataTable: 姓名/用户名/邮箱 | 角色 | 权限摘要 | 状态(启用/停用) | 会话/2FA 状态? | 最近登录 | ⋯
    → 员工 Drawer：基础资料、角色、独立权限授予/撤销（权限变更 step-up + 审计 + 撤会话）、
       停用/恢复（撤销会话）、重置密码/2FA（不显示明文/secret；临时凭据一次性展示）、审计入口
  · 经理视角：仅可创建/编辑/停用/恢复业务员账户；不能授予角色/权限、不能管理 admin/经理、不能提权
  · 权限授予/撤销：StepUpDialog + 原因；变更立即生效；撤销旧会话；通知
客户管理（customers，既有扩展）:
  Tabs: 客户公司 | 开户申请 | 跟进与备注(可与经营共享)
  开户申请队列：申请编号/公司/申请人/业务员/状态(待审批/已通过/已拒绝)/时间；[通过]→生成临时凭据（一次性展示/复制/已保存）
    [拒绝]→原因必填；拒绝后业务员可修改重提；通过后客户首登改密提醒+2FA/密码策略
  客户公司详情：现有公司/账户/品牌授权/销售归属；新增 [转交归属] [停用/恢复] [采购确认授权(跳 P11)]
  归属转交 Dialog：当前业务员→新业务员；影响预览（订单/通知/导出/深链接权限）；确认；事务内更新+撤销旧访问；历史业绩不变；审计
```

**关键操作与权限**

| 操作 | 权限 | 说明 |
|---|---|---|
| 创建/编辑/停用/恢复员工 | admin 全部；经理仅业务员、不可提权 | 角色/权限只能 admin（`roles.manage`/`accounts.manage` 建议）；停用/改密/2FA 重置撤销旧会话；不能创建 admin/经理（经理）；不能给自己提权 |
| 授予/撤销权限/角色 | admin（+ step-up） | 权限矩阵可视化；变更审计+通知；立即生效；撤会话（按策略）；不悄悄扩大/撤销既有 `sales_writer`/`auditor` 等 |
| 审批客户开户申请 | `customer.approve`（admin/经理） | 一次性临时密码展示（不落库/浏览器）；复制按钮；“我已保存”；关闭后不可再查看；拒绝需原因；重提保留历史 |
| 新建客户公司/账户/品牌授权 | `companies.manage`/`accounts.manage`/`brands.manage` | 现有 `AdminCustomersView` 能力保留；校验客户编号 `C+6位`、国家 ISO3；品牌撤销/客户停用有影响预览（待确认订单） |
| 归属转交 | `customer.assign`（admin/经理） | 影响预览（当前订单/待办/通知/导出/深链接）；转交后旧人员拒绝访问/通知详情；新人员接收；历史业绩归属保留；审计；不可逆/可回退?（以架构为准） |
| 停用/恢复客户或账户 | `companies.manage`/`accounts.manage`（R02-Q05） | 停用撤销会话、阻断新增交易；已确认订单受控后台履约；不默认恢复访问；影响预览；临时凭据一次性展示 |
| 查看员工/客户 | 按范围 | 销售只能看当前归属客户/本人；经理业务范围；admin 全部 |

**服务端错误/空态**

- 创建/编辑：用户名/邮箱重复、格式、角色非法、经理越权、不能停用自己/最后 admin、权限未知；字段错误定位。
- 客户申请：已处理/并发（另一审批人已处理→刷新）、拒绝原因必填、临时密码生成失败、账户已存在、公司停用；拒绝后重提失败保留原因。
- 归属转交：新业务员停用/无权限、并发变更（客户已被转交→409 刷新）、影响集合变化；旧人员访问拒绝（404/403 不泄露）。
- 临时凭据：仅一次展示；关闭后不提供“再次查看”；丢失需重置（受控）。
- 权限变更：缺 step-up/原因 → 拒绝；不能授予未知权限/越权；撤销后旧会话失效。
- 空态：无员工/无申请/无客户/筛选无结果/无权限；申请队列空（“暂无待审批申请”）。
- 分栏在窄屏的响应式：<1280 列表→详情页/Drawer。

**文案注意（内部中英）**：角色名用业务语言（最高管理员/业务经理/业务员/客户；技术角色保留并标注）；权限说明给业务含义（如“财务核销”“底价修改”）；“经理只能管理业务员账户，不能授予权限或创建管理员”；临时凭据警示“仅显示一次，不保存于浏览器；请通过安全渠道交付”；拒绝原因必填；转交说明列明影响（访问、通知、导出、深链接），并强调“历史业绩/订单归属不因转交改变”；停用说明“阻断新增交易与登录；已确认订单仍可由受控后台完成；不默认恢复客户访问”。

**移动端策略**：员工/客户列表→卡片；员工编辑/权限授予用全屏 Drawer（权限分组折叠）；临时凭据全屏弹窗（复制/保存确认；不自动复制）；归属转交底部 sheet + 影响列表；申请审批卡片（通过/拒绝 + 原因）；触控 ≥44px；长权限列表可滚动/搜索。

**验收清单**

- [ ] 员工创建/编辑/停用/恢复；经理仅业务员、不可提权/改权限/管理 admin；停用撤销会话；不能停用自己/最后 admin（AT02/03/44）。
- [ ] 权限授予/撤销：step-up + 原因 + 审计 + 通知 + 即时生效 + 撤会话；权限矩阵与后端一致；旧 `sales_writer/auditor` 不悄悄变化（AT43）。
- [ ] 客户申请：通过→临时凭据只显一次；拒绝→原因/重提；并发只成功一次；首登提醒/2FA/密码策略生效（AT03/AT-AUTH-01）。
- [ ] 归属转交：影响预览；旧人员订单/导出/附件/通知详情/深链接拒绝；新人员收到；历史业绩不变；审计（AT04）。
- [ ] 客户停用/恢复/品牌撤销：影响预览、会话撤销、新增阻断、已确认订单受控；不默认恢复（AT17/AT04）。
- [ ] 移动端 390/768 可审批/转交/创建；无溢出；键盘/读屏可用；中英完整、无原始枚举。

#### 6.7.2 P11 多采购确认授权、管理员代操作、订单逻辑删除

**目标**：同一企业可授权多个独立采购确认账户（分别授予/撤销，撤销立即失效，重新授权不复活旧接受）；管理员可代业务员操作但留原因/审计/step-up，且不能代客户接受；订单逻辑删除：业务员申请→经理批准；admin 免普通审批但需 step-up+原因+审计+通知；仅满足取消/归档规则后可移出正常列表；保留资金、库存、订单号、审批、业绩、单据；已出库仅归档；恢复仅受控/按架构。

**主要区块**

```
采购确认授权（approvals 分页 / assignments）:
  选择客户企业 → 授权实例列表：账户/用户名、状态(有效/已撤销/已过期?)、授权时间/撤销时间/操作者、计划版本绑定?
  [授权账户]（选择本企业有效客户账户；独立实例）；[撤销]（确认 + 立即失效；不复活旧接受）
  说明：仅授权实例可接受方案；撤销后立即失效；重新授权不复活旧接受；管理员不能代客户接受
管理员代操作（orders Drawer / 顶部 ProxyBanner）:
  选择/进入代操作 → 横幅“正在以管理员身份代操作；操作将记录原因与审计；不能代替客户接受”
  → 原因输入（必填）→ step-up（按动作）→ 操作；取消/退出代操作清除状态
订单逻辑删除:
  · 业务员：订单 Drawer/列表“申请删除”（原因、当前状态说明：已付款需退款取消、已出库仅归档）→ 待审批
  · 经理：审批队列 [批准/拒绝]（原因/影响）；通过后按规则取消/归档
  · admin：直接逻辑删除（step-up + 原因必填 + 通知审计；免普通审批）
  · 列表新增“已删除/归档”筛选（仅授权可见）；保留全部证据；不可物理删除；已出库仅归档
  · 删除审批/状态/时间线记录；关联财务/库存/售后仍可追溯
```

**关键操作与权限**

| 操作 | 权限 | 说明 |
|---|---|---|
| 查看/授予/撤销采购确认授权 | `orders.manage_confirmers`（按范围） | 每实例独立；仅本企业有效客户账户；授权/撤销审计；撤销立即生效；重新授权不复活旧接受（AT05） |
| 管理员代操作 | admin + 相关业务权限 + step-up | 记录 actor + 代操作原因 + 被代业务员；不能代客户接受（R02-Q08）；业务状态约束仍生效；审计特权操作 |
| 申请逻辑删除 | 业务员（当前归属）/经理 | 不直接删除；提交原因；状态约束（待确认/已取消/已完成归档等按架构）；已付款先退款取消；已出库仅归档 |
| 审批逻辑删除 | 经理（`orders.delete.approve`） | 查看影响/证据；批准/拒绝 + 原因；并发/状态变化 409；审计/通知 |
| 直接逻辑删除 | admin（`orders.delete.approve` 或 admin 权限）+ step-up + 原因 | 免普通审批但 step-up/原因/审计/通知不可省；不物理删除；敏感数据保留策略 |
| 归档查看 | 按权限（admin/经理/审计） | 已删除/归档筛选、详情只读、证据/日志可查；普通列表默认不显示；深链接鉴权 |

**服务端错误/空态**：授权：账户非本企业/停用、重复授权（幂等/409）、撤销已撤销（幂等）、并发撤销与确认只保留合法结果（AT05）、计划版本变化需重新接受；代操作：缺原因/step-up、不能代接受（403）、状态不符；删除：状态不满足（待确认有锁定/已付款未退款/已出库仅归档）、并发状态变化 409、审批人无权限、已删除重复幂等、原因缺失；空态：无授权实例（说明如何授权）、无待审批删除、无归档记录、筛选无结果、无权限。

**文案注意（内部中英）**：授权说明“每个账户是独立授权实例；撤销立即失效；重新授权不会恢复旧接受”；禁止“管理员代客户接受”出现任何入口/文案；代操作横幅持续可见直到退出；删除说明“逻辑删除不物理删除；保留订单号、资金、库存、审批、业绩、单据与日志；已出库仅归档”；“删除申请/批准/归档”三种状态用词区分；通知对象/范围说明（新归属等）；删除后客户/业务员看到的提示（如订单不可见/已取消）要准确、不泄露内部审计内容。

**移动端策略**：确认授权管理→账户卡片 + 授权/撤销按钮（底部 sheet 确认）；代操作横幅置顶 sticky（占用空间但必须可见）；删除申请/审批用底部 sheet + 原因；归档列表卡片；触控 ≥44px；长原因换行；无溢出。

**验收清单**

- [ ] 多买方授权：独立实例；撤销前有效/撤销后失效；撤销/确认并发只保留合法结果；重新授权不复活旧接受；管理员不能代客户接受（AT05）。
- [ ] 管理员代操作：原因必填 + step-up + 审计 + 特权标记；不能绕状态/金额/库存/签收；退出代操作清除状态（AT02/AT43）。
- [ ] 逻辑删除：业务员仅申请；经理审批；admin step-up+原因+审计+通知；已删除移出普通列表、归档筛选可查；保留订单号/资金/库存/审批/业绩/单据/日志；已出库仅归档（AT33）。
- [ ] 状态约束：已付款未退款不能直接删除；待确认锁定需走取消/释放；删除审批/拒绝/重提路径正确；409 并发提示。
- [ ] 关联财务/库存/售后/审计仍可追溯；深链接鉴权；旧归属/无权限拒绝（AT04）。
- [ ] 中英完整、无原始枚举；移动端 390/768 可用；键盘/读屏；旧 `ApprovalsView` 测试保留。

---

### 6.8 P12–P15 定价（基础价/底价、等级、促销、价格引擎/例外/审批）

> 公共原则：价格统一由服务端引擎以整数 USD 分计算；前端只展示服务端返回的金额/来源/最终价与 `PriceBreakdown`，**不自行计算/覆盖权威价格**；所有改价/底价/例外/促销配置留历史；底价修改与例外审批需 step-up（R08-Q04）；历史成交/已确认订单/已审批方案不因后续配置改变（R09-Q04/Q05/Q09、R04-Q09）。

#### 6.8.1 P12 基础价、SKU 底价、变更历史及通知

**目标**：有基础价权限者维护 SKU 基础价；有底价权限者（经理可设/改，admin 全）维护底价，每次修改需 step-up、记录旧新值、通知 admin；有价格权限者才能改价/导入；无权限被拒；价格历史可查；不自动重写历史成交/审批。

**主要区块**：`BasePricesView`（`base-prices`）——KPI（SKU 数/有底价/低于底价?）；筛选（产品/SKU/品牌/系列/价格状态/更新时间）；表格（SKU、产品、颜色、基础价、底价、来源/生效、最近修改、历史）；编辑 Drawer/行内：基础价（`pricing.base.write`）、底价（`pricing.floor.write` + step-up + 原因 + 通知 admin）；`PriceHistoryDrawer`（字段、旧→新、操作者、时间、原因、来源、审批/通知）；底部价列显示“未设底价”而非 0；`PriceBreakdown` 预览（无权限可看只读计算? 以权限为准）。

**关键操作与权限**：基础价修改（`pricing.base.write`；admin/经理默认；其他独立授权）；底价修改（`pricing.floor.write`；经理默认可改但通知 admin；step-up；原因）；改价不得通过导入/普通 SKU 编辑绕过（P05/P06 联验）；历史只读；无权限按钮禁用 + 原因；超范围/负数/非整数分/精度错误拒绝；并发版本冲突 409；底价变更不得隐式取消已触发审批/改写方案（R09-Q04：不强制上级审批，但触发 step-up/通知/历史）。

**错误/空态**：无权限；价格非法（≤0、超 2 位小数、超额）；版本冲突（加载最新并保留输入或要求重填）；step-up 失败/取消无副作用；SKU 不存在/停用（停用 SKU 调价需说明）；历史空；筛选无结果；保存成功提示 + 通知状态（admin 通知是否必达/重试）；通知通道失败不回滚改价。

**文案注意（中英）**：区分“基础价 / Base price”“底价 / Floor price（最低成交价）”“未设置底价”；底价变更说明“需再次验证身份；修改将通知最高管理员；不改变历史成交与已触发审批”；金额始终 USD 两位小数；历史事件“基础价修改/底价修改”；无权限说明所需权限。**客户不出现底价/内部审批**（仅见生效价或参考价 + 说明）。

**移动端**：价格表→卡片（SKU/基础价/底价/历史）；编辑全屏 Drawer；金额键盘 `decimal`；step-up 底部 sheet；历史全屏；触控 ≥44px；长产品名换行；无溢出。

**验收清单**：无价格权限改价/导入被拒且零写入（AT06/07/44）；基础价/底价修改历史（旧新值/操作者/原因/时间/来源）；底价修改 step-up + 通知 admin + 历史（AT12/AT43）；并发 409；历史成交/审批不因改价/底价改变（AT11/12/13/14，与 P15 联验）；中英完整；移动端/键盘；旧价格/产品编辑测试不退化。

#### 6.8.2 P13 客户等级配置、保护、晋降级、停用迁移 + 客户等级展示

**目标**：经理/admin 可创建/编辑/停用客户等级（门槛递增、折扣率在允许范围、五级/可配置以架构为准）；自动晋升/保级/无采购降级按规则；停用等级必须指定替代等级并保留迁移记录；配置变更仅影响未来；客户在账户/目录/购物车看到等级、折扣、距下一级采购额（R04-Q04），四语言、不泄露内部规则/其他客户。

**主要区块**

```
TiersView（tiers，替换只读 TierPreviewView）:
  PageHeader: 客户等级与折扣 / Customer tiers  [新建等级(按权限)] [保存?]
  说明条：当前等级模型/是否已接入真实定价（P15 后显示“已生效”；未接入时不得写“已生效”）
  TierTable: 等级(名称/色) | 门槛(USD) | 折扣率 | 客户数 | 状态 | 最近修改 | ⋯(编辑/停用)
    → TierEditDrawer：名称(内部/多语言资料)、门槛、折扣率、颜色/顺序；校验：门槛递增、非负整数、折扣率范围、首级门槛规则；保存
    → 停用 Dialog：必须选择替代等级；影响客户数；迁移记录说明；确认后客户迁移并记录历史
  TierHistory（等级变更/客户迁移/晋升降级记录；可按客户/时间筛选）
  客户详情/客户列表：TierBadge（按配置名称与 level 色）+ 等级历史入口
客户侧（四语言）:
  Account「我的等级与折扣」卡片：当前等级、折扣率、距下一级采购额/进度（服务端计算；无下一级显示“已是最高等级”/无数据 N/A）；历史?（可选，公开摘要）
  目录/购物车/订单：等级价/折扣说明（P15 生效后）；价格来源提示；不显示内部规则/其他客户数据
  预览：显示等级/价格（与客户一致）或明确标注参考价
```

**关键操作与权限**：经理/admin 建/改/停用等级（R04-Q01）；停用必须选替代等级并迁移（R09-Q06）；门槛/折扣校验；客户等级由系统按核销/退款/线下采购/无采购规则重算（P19/P22），不在 UI 手改客户等级（除受控更正? 以架构为准，若有需 step-up/审计）；配置变更只影响未来、历史可解释；历史成交/旧等级不追改；客户只能看本企业等级/折扣/进度；无权限只读/隐藏。

**错误/空态**：门槛非递增/负数/非整数、折扣率越界、重名、首级门槛非法、并发修改 409、停用未选替代/替代为自身/已有客户迁移失败、配置影响生效中策略需提示（“变更仅影响未来确认/成交，历史不变”）；客户侧：无等级记录（显示“等级将在首次核销后生效”或“未设置”，不显示 0 级/编造）、无下一级（已是最高级）、无采购新客户单列、加载失败重试、无权限。

**文案注意**：等级名称是业务数据（配置的 `name/name_en` 等），不硬编码 Bronze→Diamond；客户四语言显示配置名（无目标语言资料回退英文），“Bronze/Silver...”若配置如此则按数据；折扣率展示为百分比或“X% OFF”，与计算一致；说明“等级由实际采购额/规则自动计算；配置变更不影响历史成交”；停用说明“必须指定替代等级；已迁移客户保留历史记录”；客户进度“再采购 USD X 可升级/距下一级”；不显示内部算法/阈值敏感说明（阈值是客户可理解的规则，可展示等级表但避免暴露内部风控）；不泄露其他客户/内部备注。

**移动端**：等级表→卡片；编辑/停用底部 sheet；客户等级卡在 Account 顶部（不挤压）；进度条/文本可读；触控 ≥44px；表格/长名称换行；无溢出。**验收清单**：等级 CRUD + 校验 + 停用迁移/历史（AT34）；客户等级展示四语言与数据回退；无下一级/无等级空态不编造；不泄露内部/他人；旧 `TierPreviewView` 测试与只读预览行为按计划迁移（若替换需同步 QA）；中英/四语言；移动端/键盘。

#### 6.8.3 P14 限时促销、叠加及范围期限

**目标**：经理/授权人员创建限时促销（固定单价或折扣比例，统一换算为单价；范围：SKU/品牌/系列/客户等级等；起止时间明确时区；非重叠；正数不高于基础价；默认不叠加，获准叠加按规则；过期保留原提交参考价）；配置阶段检测与确认事务二次校验；不产生隐蔽无效价。

**主要区块**：`PromotionsView`（`promotions`）——列表（名称、类型、范围摘要、时间范围/状态（草稿/未开始/进行中/已过期/停用）、优先级/叠加、创建人、最近修改）；新建/编辑 Drawer/页：名称、类型（固定单价/折扣%）、范围选择（SKU 多选/品牌/系列/等级；显示命中数）、时间（起止，带时区说明/本地展示）、叠加策略（默认不叠加；获准叠加需选择规则，若架构支持）、底价预检提示（与 P15 联动）、预览（示例 SKU 计算前后价）；停用/删除（草稿）；冲突/重叠错误内联；历史/审计；`Promotions` 在客户侧仅间接体现在生效价/标签（P15），不直接暴露内部规则。

**关键操作与权限**：`pricing.promotions.manage`（建议；admin/经理/授权）；非重叠校验（同范围同时间重叠拒绝）；范围/时间/金额校验；正数且不高于基础价；过期不可复活（可复制为新促销）；变更仅影响未确认交易；已提交参考价不自动改（R04-Q09）；叠加仅按获批规则；底价阻断/例外按 P15；历史与审计；无权限隐藏/禁用。

**错误/空态**：名称必填/重名、时间倒置/过期/时区、范围为空/无命中 SKU、金额/折扣非法、与现有促销重叠（指出冲突促销与时间范围）、超过历史/业务上限（LEGACY-VERIFY 项按可配置/保守阻断并提示需 Owner 确认，不自行批准超限）、底价预检冲突/需例外、并发 409、保存后部分 SKU 已变化（服务端重验并提示）；空态：无促销/筛选无结果/无权限/加载失败；过期促销单独筛选/状态显示。

**文案注意**：明确“默认不叠加；获准叠加按规则”；时间显示 locale + 明确时区（业务时区），避免“今天/明天”歧义；固定单价与折扣统一展示换算后单价（USD）；“过期后原提交参考价保留，不自动重写；成交前仍校验当前底价/例外”；范围摘要用可读名称 + SKU 数，不堆 SKU 列表；与底价冲突的提示给下一步（调整价格/申请限范围限期例外/缩小范围）；LEGACY 项不擅自决定：如 50% 上限/叠加细节未核验，UI 标注“待业务确认，当前按保守规则阻止”。

**移动端**：促销列表卡片；编辑分节（基础/范围/时间/叠加/预览）；SKU 多选全屏选择器（搜索/全选/已选计数）；时间用 `DateField`；冲突提示可读；底部 sticky 保存；触控 ≥44px；长名称/范围换行；无溢出。**验收清单**：CRUD/范围/期限/非重叠/正数/不高于基础价校验（AT11/12）；固定单价/折扣换算一致；过期/叠加/底价例外联动（AT12/13/14）；历史参考价保留、不自动重写（R04-Q09）；底价预检/确认二次校验；历史成交不变；审计/权限/并发；中英；移动端/键盘；边界（起止、时区、跨 SKU 例外）由 QA 联验。

#### 6.8.4 P15 统一价格引擎展示、报价快照、审批、库存预留 + 低价例外

**目标**：客户/内部在所有页面看到一致的可解释价格（基础价 → 等级折扣 → 限时促销（默认不叠加/获准叠加）→ 方案人工成交价；低于 SKU 底价时仅 admin 限范围/期限例外生效；确认时二次校验）；报价快照与价格版本留痕；人工改价（升降）需审批且改变绑定值需新审批；低价例外配置、审批、过期/跨范围失败；客户/预览显示与引擎一致；不在前端重算权威金额。

**主要区块**

```
Price exceptions（price-exceptions）:
  列表：SKU/范围、允许价或最低价、期限、状态(待审/有效/过期/撤销)、申请人/审批人、原因；[申请例外]（经理/授权? 仅 admin 批准）
  ExceptionForm：SKU/策略/允许单价/最低价/起止（严格范围+期限）；不得全局/无限期；预检与已存在冲突；[提交审批]
  审批（admin + step-up + 原因）：显示影响 SKU/当前价/底价/期限；[批准/驳回]
  列表/详情说明“过期/跨 SKU 无效；确认时二次校验”
Product/Order/Cart/QuickOrder 展示:
  PriceBreakdown：基础价 → 等级折扣（名称/比例）→ 促销（名称/单价）→ 人工改价（如有）→ 最终单价/USD/行小计；
  底价校验状态（正常/低于底价-需 admin 例外/被阻断）；客户版隐藏底价与内部审批，仅显示最终价与适用折扣/促销说明
Order Drawer 方案/审批：
  方案行改价（任一方向）→ 触发审批；审批绑定价格指纹/值；数量变化使客户接受失效但同价审批仍有效；
  已批准价格被修改 → 不能复用旧审批；客户需重新接受；审批历史/快照可查
报价快照：价格版本/策略/例外/基础价/成交价/时间；客户与内部看到的金额与快照一致；不随后续配置变更
```

**关键操作与权限**：人工改价/促销/等级/底价/例外由对应权限+step-up（底价/例外仅 admin 批准）；`orders.approve_price` 审批人；销售提交方案/改价（当前归属 + `sales.write`）；数量编辑不洗掉待审批（AT13）；底价以下仅 admin 例外（R04-Q08/R09-Q05）；确认时二次校验（AT12/AT15）；历史成交/审批不改（AT11/13/14）；客户只读生效价/参考价；预览与客户一致。

**错误/空态**：低于底价（无有效例外）→ 阻止并指出 SKU/底价/当前策略/需 admin 例外；例外过期/跨范围/跨 SKU/超期限 → 失败并说明；促销过期保留参考价但不改价；审批被驳回/失效/被新方案替代；价格冲突/并发 409；价格指纹不匹配（重新加载方案/审批）；库存预留失败（P15 确认）→ 整单失败不部分锁定；无权限；空态（无例外/无审批/无方案）；客户侧价格不可用/无已发布商品；加载失败。

**文案注意**：客户版价格说明用业务语言（“参考价/最终价/已含等级折扣/促销”），不出现“底价/例外/内部审批”；最终价展示为 USD；折扣展示为“X% OFF”或等价本地化；底部说明“最终以业务员确认/订单报价为准（P15 前参考价口径）”，P15 后改为“最终价以已确认订单为准”；内部说明价格来源与审批状态；LEGACY 项（舍入、叠加、50% 上限、手续费计等级等）未核验不得写死，显示“按已批准规则/待确认”并保守阻断；金额始终整数分/两位小数。

**移动端**：例外列表→卡片；申请/审批全屏 Drawer/底部 sheet；`PriceBreakdown` 在移动端纵向/折叠；订单方案改价行内（现有 `sales-plan-editor` 模式）；客户价格明细可在 Drawer 内展开；键盘 `decimal`；触控 ≥44px；无溢出。**验收清单**：统一引擎结果在各页面一致（目录/详情/购物车/订单/快速订货/预览）；整数分/舍入/边界（AT11/12/14）；底价保护与例外范围/期限/过期/跨 SKU（AT12）；人工改价升降均审批、数量编辑不清审批、审批绑定值（AT13）；确认事务二次校验+库存预留原子（AT15）；报价快照/历史成交不变（AT11/13/14）；客户四语言价格说明；预览一致；旧价格/订单测试不退化。

---

### 6.9 P16 消息中心、待办与业务员工作台（含 U02/U14）

**目标**：站内分类消息（铃铛未读数、倒序下拉、分类、全部已读、深链接、权限重验）+ 业务员工作台待办（待确认、待改价审批、待收款、预留将到期/超期、待发货、客户跟进）+ 消息中心页 + 通知偏好/必达规则展示；自动待办只随真实状态消失；读通知≠完成任务；客户通知四语言；管理员分类（订单/财务/审批/库存/安全/系统/售后）；转交后旧人员不可见详情。

**主要区块**

```
[顶栏铃铛]：未读计数(0 隐藏; ≥99 → 99+)；下拉/移动全屏 sheet：分类 tabs、倒序列表、全部已读、查看全部
[消息中心 messages]：筛选（分类/未读/日期/关键字）；列表（未读点、分类、标题、最小摘要、时间、关联对象）；分页；
   详情 Drawer：完整正文、关联订单/客户/单据链接（深链接鉴权）、时间、已读状态；[标记已读]（单条/全部）；不提供删除?（按架构）
[工作台 home]：
   PageHeader: 我的工作台 / My workbench（按角色：销售/经理/admin 文案与范围）
   WorkbenchStats（真实计数 + 点击跳转筛选清单/Drawer）：
     待确认订单 | 待改价审批 | 待收款/待核销 | 预留将到期/已超期 | 待发货/待出库 | 客户跟进（含下次联系）
   TodoList：按紧急度分组（超期/今日/将到期/其他）；每条：对象、状态、截止/时间、下一步按钮（打开 Drawer/去处理）；
     空态“当前没有待处理事项”；“数据截至 HH:mm”；刷新
   说明：待办随真实状态消失（如已确认/已核销/已出库），读通知不消除
[告警中心 alerts]（P33/P34，见 §6.14）
```

**关键操作与权限**：消息按接收者/角色/数据范围裁剪；点击时重鉴权（服务端）；转交后旧人员不可见详情；管理员必达通知（核销完成/删除/权限变更/底价修改/库存更正）不可被订阅关闭；客户仅本企业公开事件；客户四语言模板；通知摘要最小化（群/外部只发最小摘要 + 深链接，不含客户名/金额/SKU；站内按权限可展示必要但脱敏）；分类计数/未读数持久化；全部已读；深链接（`orders?order=...`、`customers?...`、`finance?...`）需服务端鉴权；已读≠完成；无权限/已失效条目提示。客户通知设置（可选）：仅非必达类别可关闭；必达（财务/安全等）不可关（按规则）。

**错误/空态**：未读/列表加载失败重试；全部已读失败提示；深链接无权/已删除→提示；条目已失效（转交/停用）→“该内容已不可查看”；空态：暂无消息/无未读/无待办/筛选无结果；计数失败不显示假数字（显示 `—`/隐藏并提示刷新）；刷新中保留旧数据；移动端下拉/全屏。

**文案注意**：通知标题/正文结构化（`type + params`），客户四语言由客户端/模板按 locale 渲染；内部中英；不翻译用户备注；管理员分类名称明确（订单/财务/审批/库存/安全/系统/售后）；待办名称与定义一致（“待确认订单”“待改价审批”“待收款（未结清）”“预留将到期/已超期”“待发货/待出库”“客户跟进”）；不在通知中展示银行账号/内部核查/完整凭证；“已读”与“已处理”概念分开，避免用户以为读=完成；外部群摘要最小化说明；必达通知不可关闭的提示。

**移动端**：铃铛下拉→全屏 sheet/页面；消息列表卡片；详情全屏；工作台统计卡 2×2/单列，点击跳筛选；待办卡片带主操作；触控 ≥44px；横向滚动分类 tabs；无溢出；刷新保留；深链接返回保留。**验收清单**：铃铛未读计数持久化/倒序/分类/全部已读/深链接权限（AT38）；点击重鉴权、转交后旧人员无详情（AT04）；必达管理员通知不可关；读通知不消待办，真实状态变化待办消失（AT37/U02）；待办计数与真实列表一致；客户通知四语言、仅公开、无内部信息；工作台范围随角色/归属裁剪；中英/四语言；移动端/键盘；旧无通知页面不退化。

---

### 6.10 P18–P23 财务（到账、手续费、核销、退款、冲销、抽查、台账、客户付款记录、导出）

> 公共设计：`FinanceWorkbenchView`（`finance`）+ `FinanceLedgerView`（`finance-ledger`）+ 订单 Drawer 财务分节 + 客户 Account 付款分节。
> **红线**：仅授权人员可登记真实到账/核销/退款执行；经理默认无核销权（可被独立授予）；退款/冲销/抽查/异常由 admin + step-up；财务导出限 admin + 独立授权财务（`finance.export` ≠ 核销）；客户只读本企业公开应付/已付/退款/付款记录，不显示内部核查/银行敏感/审批备注；任何金额以整数 USD 分显示；不展示假核销/假到账/假退款；外部渠道失败不回滚业务事实；写操作幂等；状态正交（付款/核销/退款/冲销/冻结/履约分别展示）。

**财务工作台公共区块**

```
PageHeader: 财务工作台 / Finance    [刷新] [导出(按权限)]
SegmentedTabs（按权限显示）：待核销订单 | 收款流水 | 退款与冲销 | 抽查与异常 | 线下采购 | 对账(→finance-ledger)
FilterBar：搜索 订单号/客户/流水号；状态；日期(到账/申请/处理)；业务员；客户；金额范围?；仓库?（履约相关）
列表：DataTable/卡片（订单号/客户/应收/已收/未结清/超付/手续费/状态徽章/归属/最近动作）
Drawer（订单/流水/申请详情）：金额摘要（应收/有效实收分配/已批手续费/未结清/超付应退/已退/冲销）、
  到账明细（每笔：金额、银行流水号、到账时间、凭证受权限下载、分配、确认人）、手续费申请/审批、
  核销操作（满足条件才可）、退款申请/审批/执行、冲销、抽查/异常冻结、审计时间线
```

#### 6.10.1 P18 财务授权、多笔到账、凭证、重复流水保护

**目标**：仅财务授权人员登记真实到账并分配到订单；一单多笔；银行流水唯一；凭证私有上传；重复/非法/跨单自动分配拒绝；不伪造到账；不自动跨单分配；幂等/并发安全；客户/未授权/经理默认拒绝。

**主要区块/操作**：`ReceiptForm`（银行账户、流水号、金额 USD、到账时间、凭证上传、分配订单/金额、确认人、备注）；`AllocationEditor`（一单/多单选择；跨单付款默认拒绝自动分配，提示人工处理；超额分配拒绝）；`ReceiptTable`（流水/分配/引用链）；`VoucherUpload`（私有附件：类型/大小限制、权限下载）；重复流水提示/幂等；订单 Drawer 财务分节显示应收/已收/未结清。
**权限**：`finance.receipt.write`（admin/授权财务/授权销售按范围）；`finance.read` 查看；经理默认无（可独立授予）；客户无。
**错误/空态**：重复流水（唯一键/幂等重放/同键异输入冲突）、币种非 USD/负数/零/超额分配/缺凭证/跨单未批准、订单不存在/状态不可收款、凭证类型/大小/恶意、并发同流水只成功一笔、权限拒绝；空态：无流水/无待分配/无权限；结果未确认→查询最新状态不重复登记；加载失败。
**文案**：区分“到账登记/分配/核销/手续费/退款”；银行流水号/凭证为敏感数据，按权限显示；不显示完整银行账号/密钥；说明“一笔多单未批准不自动分配，请人工处理”；并发/重复提示给下一步；“未结清不能发货”提示（P24）。中英；客户不显示内部流水/凭证/审批。
**移动端**：流水/订单卡片；到账表单全屏 Drawer（金额 `decimal`、日期、订单选择、凭证上传 `UploadButton`）；分配行折叠；重试/未确认提示显著；触控 ≥44px；无溢出。
**验收**：无权限直调 403 零写入（AT18）；多笔到账/去重/幂等/并发（AT19/21）；非法输入（币种/负数/无凭证/超额/跨单）拒绝；凭证权限/上传安全；分配/引用链可追溯；客户/经理/未授权拒绝；中英；移动端/键盘；旧财务（无）不退化。

#### 6.10.2 P19 手续费审批、整单核销、履约锁定、采购及业绩台账

**目标**：经理审批手续费差额；有效实收分配 + 已批手续费足额才整单结清（AT19：10000 订单，6000+3975+手续费25 → 实收9975/结清10000/净业绩9975；无手续费批准不能结清；两笔去重）；超付单列应退；未结清禁发货；结清同事务写采购/等级/业绩/履约锁定/outbox/审计；结清后不按付款前期限释放；admin 必达通知；台账可追溯。

**主要区块/操作**：`SettlementSummary`（应收/有效分配/已批手续费/未结清/超付/结清状态/阻塞原因）；`ReconcileConfirm`（条件满足才可用；确认弹窗列明金额构成、将写入的台账/锁定/通知；1024 后 step-up 按策略）；`FeeApprovalDialog`（经理审批：订单、金额、原因、证据；批准/驳回；审计/通知）；`LockStatusBadge`（付款前预留/履约锁定/超期）；`FinanceLedgerView` 采购台账/业绩台账（按订单/来源/账期；退款/冲销引用；导出按权限）；订单 Drawer 财务分节。
**权限**：`finance.reconcile`（财务授权/授权销售按范围）；`finance.fee.approve`（经理默认）；admin 全；财务/审计查看台账；经理按业务/审批范围；客户只读公开。
**错误/空态**：未满足结清条件（列出缺额/未批手续费/未分配/阻断异常）→ 核销按钮禁用 + 原因；超额核销/重复核销/并发 → 409 幂等；手续费金额非法/重复审批/已处理；结清事务失败 → 全部回滚提示重试；未结清/冻结时出库阻断（P24 联动，不在此实现假发货）；台账为空/筛选无结果/无权限；通知失败不回滚，显示“通知待重试/必达记录已生成”。
**文案**：“整单结清”条件与构成清楚（“有效分配货款 + 已批手续费 ≥ 应收”）；手续费“不计入个人业绩”；超付“单列应退，不形成余额、不计业绩/采购”；“结清后转履约锁定，不按付款前期限释放”；“未结清不可发货”；台账口径说明（采购额/净业绩/等级金额分开）；金额 USD；状态中英；客户不显示内部手续费/审批备注。
**移动端**：待核销卡片；核销/手续费审批底部 sheet；金额摘要纵向；台账→卡片/可横向滚动表格；触控 ≥44px；无溢出。
**验收**：AT19/AT23/AT27；无手续费批准不能结清；多次到账两笔去重；超付单列；同事务原子（故障注入回滚）；admin 必达通知不可关/渠道失败不回滚；结清转锁定不被旧释放路径误释放；台账/通知/审计一致；权限负向；中英；移动端。

#### 6.10.3 P20 超付退款、退款审批、实际退款登记

**目标**：退款分类型（超付 OVERPAY / 商品 GOODS / 取消 CANCEL，按架构）；admin step-up 批准；财务授权登记实际退款凭证；追加反向流水、不编辑原流水；实退才冲减；超付不冲减原采购、不形成余额、不计业绩/采购；重复执行拒绝；客户公开退款记录；跨月归属按 P22；已出库售后退款不自动回滚库存。

**主要区块/操作**：`RefundRequestForm`（类型、关联原收款/订单/行、金额、原因、证据；超付金额默认可退上限）；`RefundApprovalDialog`（admin + step-up + 原因；显示影响：原流水/订单/采购/业绩/等级/履约门禁）；`RefundExecutionDialog`（财务授权：实际退款凭证、金额、时间、执行人；提交后反向流水/状态）；退款队列（待审批/待执行/已执行/已拒绝）；订单 Drawer 财务分节退款进度；客户 Account 付款记录/订单 Drawer 公开退款记录。
**权限**：申请 `finance.refund.request`（财务/销售/经理按权）；批准仅 admin（`finance.refund.approve`）+ step-up；执行 `finance.refund.execute`（财务授权）；客户只读；审计查看。
**错误/空态**：超额退款/重复执行/关联不匹配/类型错误/金额非法/凭证缺失、未 step-up/过期/错配、原记录已变更、并发（重复执行仅一笔成功）、退款后状态/门禁计算失败回滚；空态：无退款申请/筛选无结果/无权限；客户侧无记录显示“暂无退款记录”。
**文案**：“超付退款与商品退款分开；超付退回不冲减原采购、不计业绩、不形成余额”；“实际退款登记后才冲减；不得先记退款后补凭证”；批准/执行分离；“退款/取消/退货不自动改变库存”；客户文案只显示公开退款金额/状态/时间，不含内部审批/银行信息；金额带负号/退款标识；四语言（客户）；中英（内部）。
**移动端**：退款列表卡片；申请/审批/执行全屏 Drawer/底部 sheet；step-up 底部 sheet；凭证 `UploadButton`；金额 `decimal`；触控 ≥44px；无溢出。
**验收**：AT20/AT24/AT43/AT22 退款部分；超付/商品/取消类型；admin step-up；实退才冲减；不重复/不超额；原流水保留/反向追加；客户公开四语言无内部信息；权限负向；移动端/键盘；中英。

#### 6.10.4 P21 冲销、抽查、异常冻结及恢复

**目标**：错误核销仅 admin step-up 批准冲销，追加反向更正、保留原记录、重算台账/订单财务状态；抽查独立于正常发货（不前置审批）；异常冻结未出库，已出库进入异常队列；部分出库冻结余仓（R09-Q15）；冻结与出库并发串行，已发生出库不可回滚；恢复/解除有审批/证据/审计/通知。

**主要区块/操作**：`ReversalPanel`（选择原结算/流水、金额、原因、证据；admin step-up 批准；追加反向；影响预览：订单结清状态、采购/业绩/等级、履约门禁；重复/超额拒绝）；`FinanceReviewPanel`（admin 抽查：选订单/流水、结论正常/异常、证据/备注；异常→冻结未出库/已出库入异常队列；不拦正常未抽查订单）；`AnomalyList`（已出库/部分出库/冻结事实、原因、证据、处理：解除冻结/转售后(P29)/继续核验；保留已出库事实）；`ResolveDialog`（原因/证据/审批/审计）；订单 Drawer 风险冻结徽章/异常队列；通知 admin。
**权限**：冲销批准/抽查/解除：admin（`finance.reversal.approve`/`finance.review`）+ step-up；财务执行/登记按授权；财务/审计查看；业务/仓库按状态（冻结不可出库）；客户不显示内部核查/异常。
**错误/空态**：未 step-up/原因缺失/超额冲销/重复冲销/原记录不存在；抽查并发/冻结与出库并发（出库已发生则保留事实并进异常队列，不“冻结后仍出库”）；解除无权限/缺证据/审批失败；已出库尝试回滚 → 禁止；空态：无异常/无抽查/无冲销/筛选无结果/无权限。
**文案**：“冲销仅追加反向更正，不编辑原流水；原记录保留”；“抽查独立于正常发货，不作为发货前置审批”；“异常冻结仅阻止尚未发生的出库；已发生出库保留事实并进入异常队列；部分出库冻结剩余仓库”；“解除需审批/证据，不自动解除”；给 admin 明确下一步（解决/解除/转售后）；客户不显示内部核查/冻结原因（仅公开状态/进度，如适用）；中英；金额 USD。
**移动端**：异常/抽查卡片；冲销/解除全屏 Drawer + step-up sheet；证据上传；影响摘要纵向；触控 ≥44px；无溢出。
**验收**：AT24/AT25/AT26/AT22/AT43；冲销追加/保留原记录/重复与超额拒绝/已出库不回滚；抽查不阻正常发货/异常冻结/并发串行/部分出库冻结余仓；解除审批/证据/审计/通知；与 P24 出库门禁一致；客户无内部信息；中英；移动端/键盘。

#### 6.10.5 P22 线下采购审批、等级金额、跨月退款业绩归属

**目标**：业务员为当前归属客户申请线下采购（日期、金额、凭证、来源唯一号），经理核实审批后计入原归属业务员；同一凭证/来源不可重复、不与平台订单重复；客户有效采购额与业绩口径分开；跨月退款当期扣原归属业务员业绩、不追改旧期；等级重算/保级/无采购降级按 P13；可对账/导出按权限。

**主要区块/操作**：财务工作台「线下采购」分页——`OfflinePurchaseForm`（客户、归属业务员快照、日期、金额、币种 USD、凭证、唯一来源号、原因）；审批队列（经理：查看证据/核实、批准/驳回 + 原因）；已批列表/台账；`FinanceLedgerView`：客户有效采购额（平台/线下/退款/冲销/超付排除）、个人业绩（净到账/手续费不计/跨月退款当期）、等级金额（与业绩分开，LEGACY 口径标注）、跨月调整说明、对账；导出按权限（`analytics.export`/`finance.export` 区分范围）。
**权限**：销售申请（当前归属）；经理审批（`offline_purchase.approve`）；admin 全部；财务/审计查看；客户只读自身等级/公开结果（P13/P23）；业务员仅本人业务数据、不带他人客户明细。
**错误/空态**：来源号/凭证重复、跨客户/非当前归属、金额/日期非法、已审批/并发、撤回/重提、审批人越权；退款归属关联失败；台账空/筛选无结果/无权限；导出权限/范围拒绝；客户无记录。
**文案**：明确“线下采购计入原归属业务员，不重复计入平台单”“跨月退款扣减原归属业务员当期业绩，不追改旧期”“等级采购额与业绩口径分开；LEGACY 项（手续费是否计等级/无采购精确规则）按确认口径/保守处理并标注待确认”；来源唯一/凭证安全；客户只见公开等级/进度，不显示内部审批/线下来源明细（除非公开范围定义）；金额 USD；中英。
**移动端**：申请/审批全屏 Drawer + 凭证上传 + 底部 sheet；台账卡片/横向滚动表；触控 ≥44px；无溢出。
**验收**：AT34/AT35（线下/跨月/等级金额）；去重/唯一来源/不重复平台单；原归属快照/转交不变；跨月不追改旧期；等级与业绩口径分开；导出范围/权限；审计/通知；中英；移动端/键盘；旧数据回归。

#### 6.10.6 P23 财务 UI、客户付款记录、财务导出及对账

**目标**：财务工作台覆盖实收/核销/费用/退款/冲销/抽查/异常/线下采购；客户在 Account/订单 Drawer 查看本企业公开应付、已付、退款、付款记录（四语言、USD、脱敏）；财务明细导出仅 admin 与独立授权财务（`finance.export` ≠ 核销）；提供订单/流水/台账对账；无权限者不可见/不可调。

**主要区块/操作**：
- 财务工作台：见公共区块；`FinanceLedgerView` 对账：订单应收/实收/未结清/超付/退款/冲销 vs 流水/核销/采购/业绩台账；差异定位；`ExportButton`（当前筛选/范围/列/行数；敏感确认；审计；CSV/XLSX；公式注入安全）；导出与页面一致。
- 客户付款记录（四语言）：Account「付款与退款」分节 + 订单 Drawer 财务分节：本企业应付（确认订单金额）、已付（公开到账合计，不含银行细节/内部备注）、退款（已执行公开退款）、付款记录列表（日期/金额/方式?/关联订单/状态；不显示银行账号/凭证/内部核查/审批备注）；只读本企业；空态；错误重试；金额 USD；日期 locale；状态四语言（`StatusBadge` 客户映射）。
- 客户等级/折扣/距下一级（P13）与付款记录在同一区域保持口径一致。
**权限**：`finance.*` 分权（见 P18–P21）；`finance.export` 独立（admin/指定财务）；客户仅 `/api/customer/*` 公开 DTO；业务员仅本人业务数据（导出按 `analytics.export` 范围）；审计 `audit.read`。
**错误/空态**：导出无权限/范围错误/空结果/大导出失败/公式注入（服务端）；对账差异提示（不伪造一致）；客户无记录→“暂无付款记录”；未结清/退款中状态文案准确；加载失败重试；客户 DTO 不含内部字段（负向测试）。
**文案**：客户只显示“应付/已付/退款/付款记录”，不出现“核销/冲销/手续费/内部核查/银行流水号/审批”；金额 USD；退款状态用客户语言（如“退款处理中/已退款”）；空态说明“付款记录将在财务确认到账后显示”；内部导出说明范围/敏感/审计；对账口径说明（确认订单额≠收入；实收/退款按实际日期；业绩按核销/退款入账期）；四语言客户页；中英内部。
**移动端**：客户付款记录卡片（金额、日期、关联订单、状态）+ 详情；Account 分节纵向；财务工作台导出在桌面，移动端可下载但需提示；对账表横向滚动/卡片；触控 ≥44px；无溢出。
**验收**：客户只读本企业公开、四语言、USD、无内部/银行/审批信息（AT18/AT-I18N-01）；导出仅 admin/独立授权财务、范围/列/审计/公式注入（AT36/AT44）；未授权（客户/普通经理/仅核销）拒绝；对账与页面一致；空态/错误/移动端；四语言截图；旧客户订单/账户测试不退化。

---

### 6.11 P24–P27 履约（分仓出库、装箱、单据、物流签收）

> 公共原则：整单结清后转履约锁定；各仓实际出库累计 ≤ 未履约锁定；**各仓全部完成才置已发货**；部分实际出库是内部履约记录，**不向客户显示“部分发货”**；出库前复查结清/冻结/异常/必需单据/库存；已发生出库不可回滚；冻结与出库串行；所有写操作幂等；“实际离仓但登记失败”进入受控差异（P29），不重复出库；客户四语言只显示整单进度与公开字段。

#### 6.11.1 P24 多仓实际出库

- **目标**：独立发货权限者（`fulfillment.dispatch`；销售须当前归属+授权；admin 全）按仓登记实际出库并原子扣减 on_hand/reserved；未结清/冻结/缺单据/超锁定一律拒绝；重试不重复扣；各仓完成才已发货；停用后受控后台仍可履约既有已确认订单。
- **主要区块**：`FulfillmentWorkbenchView`（`fulfillment`）——待出库队列（按订单/承诺日出货/仓库/逾期）；`DispatchPanel`（订单行 × 仓 × 未履约锁定/本次出库；`PrecheckList`：已结清/无冻结/单据齐/库存足；过期/冻结/缺单据阻断原因）；出库记录/流水（幂等键、操作者、时间、差异）；订单 Drawer 履约分节；客户只见“待发货/已发货/签收/完成”。
- **权限**：`fulfillment.dispatch`（独立，admin/经理/销售按授权与归属）；出库前复查服务端；无权限 403；管理员不能绕结清/冻结/单据；仓库有锁定时不可停用（P07）。
- **错误/空态**：未结清（明确“需整单结清”）、冻结/异常（指向 P21 处理）、缺必需单据（列缺失项，P26）、库存/锁定不足（列出仓/行/缺口）、部分分配不等于锁定、重复出库/幂等重放、并发抢锁（409/失败不部分扣）、跨仓/已停用仓、出库前单据被作废、登记失败未确认（不重复出库，走差异）；空态：无待出库/筛选无结果/无权限/加载失败；待出库为 0 显示“暂无待出库订单”。
- **文案**：明确“仅整单结清且无冻结/异常/缺单据时可出库”“部分仓库出库不改变客户整单已发货状态”“重试不会重复扣减”“实际已离仓但登记失败请走差异/更正，不得重复出库”；客户不显示库位/部分数量/异常；中英。
- **移动端**：待出库卡片；出库面板全屏 Drawer（订单行 + 仓 + 数量，`numeric`，底部 sticky 提交）；预检清单折叠；幂等/未确认提示显著；触控 ≥44px；无溢出。
- **验收**：A200/B100 场景：A 出库仅扣 A 实物/锁定 200，整单未发货；B 完成才已发货；重复/重试不重复扣；累计不超锁定；冻结/未结清/缺单据不可出库；冻结与出库并发串行；已出库保留事实；停用后受控履约（AT25/26/27/17）；客户不显示部分发货；中英；移动端/键盘；旧 007 预留/释放回归。

#### 6.11.2 P25 实际装箱

- **目标**：按实际出库记录整箱/尾箱/混装箱（箱号、外箱尺寸、唛头、箱内 SKU/数量、毛净重、CBM、实际称重优先）；合计与出库/订单一致；不反写产品默认值；装箱快照供 PL/CI；修改留版本/历史。
- **主要区块**：订单 Drawer「履约/装箱」或 `fulfillment` 装箱工作台——`CartonBuilder`（新增箱：箱号、类型整箱/尾箱/混装、尺寸 cm、毛/净重 kg、CBM 自动 `cm³/1e6` 可覆盖、唛头；箱内行：SKU/数量/颜色/实际称重）；`ReconcileBar`（已装箱 vs 实际出库 vs 订单；差异高亮）；版本/历史；`Snapshot` 只读视图；与 P26 单据联动。
- **权限**：`fulfillment.pack`（admin/仓库/履约授权）；修改受状态约束；客户无。
- **错误/空态**：箱内数量超/不足、SKU 不在出库/订单、混装不一致、箱号重复、毛重<净重/非正数/CBM 非法/超精度、空箱、合计不匹配、版本/状态冲突（已生成正式单据后修改需新版本）、并发；空态：未出库不能装箱（提示先出库/或按架构允许预排）、无箱、无权限；加载失败。
- **文案**：强调“装箱数量合计必须与实际出库/订单一致；不一致阻断完成/单据”“实际称重优先于理论值；修改不反写产品/订单成交额”“修改生成新版本，正式单据不可覆盖”；单位 kg/cm/CBM 标注；SKU/箱号 mono；中英。
- **移动端**：装箱卡片（箱号/类型/数量/重量/差异）；编辑全屏 Drawer，数字键盘；箱内 SKU 选择用组合框/扫描输入（V1 手输/选择）；合计条 sticky；触控 ≥44px；无溢出。
- **验收**：AT28：默认→SKU 覆盖→实际快照优先级；尾箱/混装；毛净重/CBM（cm³/1e6）；合计校验（不超发、不伪造、不反写产品）；实际称重优先；版本/快照不可变；与 P03/P24/P26 一致；中英；移动端/键盘。

#### 6.11.3 P26 PI/CI/PL、报关资料、模板、版本和授权下载

- **目标**：按运输方式配置必需单据（admin 模板/运输配置；经理业务默认资料）；缺必需单据阻断出库/发货（P24）；负责业务员/单据授权生成 PI/CI/PL（PDF + 可编辑内部数据）；正式版本不可覆盖，修改生成新版本；绑定成交快照/装箱/报关/授权；CI 金额不脱离订单审批；HS Code/申报要素由授权人员核实、不自动归类/申报；客户仅下载本企业已公开单据；草稿/内部附件不可访问；正式单据语言不随 UI locale 改变（R09-S02 注）。
- **主要区块**：`DocumentsView`（`documents`）——单据队列/订单选择；`RequiredDocsChecklist`（运输方式 → 必需单据，缺失阻断）；`DocumentGenerateDialog`（类型 PI/CI/PL、绑定订单快照/装箱/报关数据、模板版本、预览、生成正式/草稿）；`VersionHistory`（版本、状态 draft/issued、生成/出具人、时间、下载、作废/新版本）；`TemplateSettings`（admin：模板版本/运输方式必需单据；经理：业务默认资料/公司/银行/受益人/出口信息——敏感字段写入后脱敏显示）；订单 Drawer 单据分节；客户 Drawer 公开单据列表（类型/版本/时间/下载）。
- **权限**：`fulfillment.document.write`（负责业务员当前归属可出 CI/PL，按 R06-Q05；经理按销售执行授权/范围；admin 全）；`fulfillment.template.manage`（admin）；`fulfillment.defaults.manage`（经理）；客户仅公开单据下载；下载/深链接/附件同 scope。
- **错误/空态**：缺必需单据/模板未配置（不得把“未配置”当“无需单据”，阻断并提示联系 admin）、未出库/装箱不完整不能生成（按类型规则）、CI 金额与订单审批不一致/被篡改 → 拒绝、正式版本已出具修改 → 必须新版本、草稿/内部附件被客户访问 → 403/404、跨企业/旧归属/无权限拒绝、模板/绑定数据缺失、PDF 生成失败可重试；空态：无单据/无模板（admin 引导）/筛选无结果/无权限；客户“暂无可下载单据”。
- **文案**：明确“正式版本不可覆盖；修改生成新版本；草稿/内部附件不可见客户”“CI 金额绑定订单成交与审批，不允许脱离订单改金额”“HS/申报要素由授权人员核实，不自动归类或申报”“运输方式必需单据由管理员配置；缺失时不能出库/发货”“正式单据语言按原规范，不随界面语言改变”；模板/公司/银行敏感信息脱敏显示、不写日志；客户单据列表四语言 UI，但文件名/单据内容语言不变；中英。
- **移动端**：单据列表卡片（类型/版本/状态/时间/下载）；生成向导分步全屏；模板配置在桌面优先但移动可编辑；PDF 下载用系统/浏览器；触控 ≥44px；无溢出。
- **验收**：AT29：运输必需单据校验/阻断；PI/CI/PL 版本冻结、修改新版本；CI 金额绑定订单审批；客户仅本企业公开；草稿/内部/跨企业/旧归属拒绝；模板/默认资料权限分离且不影响已出具版本；正式单据语言不受 UI locale 影响（AT-I18N-03）；真实模板/出口资料缺省时明确测试桩且不冒充正式（Owner gate）；中英；移动端/键盘。

#### 6.11.4 P27 物流、客户进度、签收、完成、出货逾期

- **目标**：负责业务员人工维护运输方式/货代/承运商/单号/ETA/公开物流资料并留历史（不改出库/库存/财务）；客户看到公开进度/时间轴（四语言、脱敏）；客户确认收货或业务员凭真实签收证据完成（不自动超时完成）；各仓全部出库才显示已发货；出货逾期提醒不释放库存；公开单据可下载。
- **主要区块**：`LogisticsView`（`logistics`）——订单队列（待发货/在途/待签收/逾期）；`LogisticsEditor`（运输方式、货代/承运商、单号、ETA、公开说明；保存留历史）；`LogisticsHistory`；`DeliveryEvidenceUpload`（签收凭证类型/时间/上传人/关联出库/订单；私有附件）；`ConfirmReceiptDialog`（客户：确认收货二次确认 + 结果提示）；`OverdueBadge`（承诺出货/交货逾期，仅内部提醒）；订单 Drawer 客户「物流与签收」+ `OrderTimeline`；客户下载公开单据。
- **权限**：`fulfillment.logistics.write`（负责业务员当前归属按 R06-Q07 可用；经理/授权；admin）；签收证据与完成按权限；客户确认收货口径（是否限采购确认授权账户/本企业有效账户）待 Owner/PM 确认——未定前按“本企业有效客户账户 + 记录 actor”实现并留收紧空间；转交后旧人员不可补证/改物流；客户只读公开。
- **错误/空态**：未全部出库不可签收/完成；无证据不得强制完成；客户误确认/撤回受控（不自动）；物流字段非法/ETA 时区、状态冲突、并发/重复提交、旧归属拒绝；签收证据类型/大小/权限；逾期提醒去重；空态：无物流（“尚未登记物流”）、无签收（“等待签收”）、无权限、加载失败；客户不显示内部催办/库位。
- **文案**：明确“不按超时自动完成；客户确认或真实签收证据方可完成”“部分仓库出库不显示已发货”“物流更新不改变出库/库存/财务事实”“出货逾期只提醒不释放/不自动取消”；客户进度节点/当前动作四语言；签收按钮/确认文案清楚（“确认已收到货物”+ 二次确认）；日期 locale + 时区；公开单据四语言 UI、文件语言不变；中英内部。
- **移动端**：物流卡片 + 编辑全屏 Drawer；签收证据用 `UploadButton`（相册/拍照）；客户时间轴纵向节点 + 当前动作按钮；底部 sticky 确认；触控 ≥44px；长说明换行；无溢出。
- **验收**：AT30：物流历史/真实签收/客户确认/无证据不得完成/不自动完成；AT27：逾期只提醒不释放；AT29：公开单据下载；AT26/27：各仓完成才已发货、客户不显示部分发货；四语言时间轴无原始枚举/缺键、内部审批/银行/库位不泄漏（AT-I18N-01/03）；转交/旧归属/无权限拒绝（AT04/44）；中英；移动端/键盘；签收口径记录。

---

### 6.12 P28–P29 售后与异常更正

#### 6.12.1 P28 售后登记、责任认定、换退补发 SKU 统计

- **目标**：V1 轻量售后事件：原订单/SKU/类型（换货/退货/缺货补发等）、问题数量、实际完成数量、原因、责任待定/经理确认、附件、状态；经理确认责任；实际退货验收后入库、补发真实出库才扣减；不重复计销售收入；不重复计数；按 SKU/类型/日期/业务员/责任统计并可下钻；客户仅看公开进度（四语言）；财务/库存仍独立授权。
- **主要区块**：`AfterSalesView`（`after-sales`）— 事件队列（状态/类型/责任/业务员/客户/日期）；`AfterSalesCaseDrawer`（关联订单/行、类型、问题数量 vs 实际完成数量、原因、责任待定/经理确认、附件、状态流转、处理记录、关联退货入库/补发出库/退款/更正引用）；`LiabilityDecision`（经理确认责任 + 说明；责任未定不等于违规）；`CompletionActions`（按权限：登记退货验收 → P29 入库；登记补发 → P29 出库；发起退款 → P20；关联更正 → P29）；`AfterSalesStats`（KPI + 按 SKU/类型/日期/业务员/责任表 + 下钻；口径说明“事件处理数量，不是去重问题件”）；订单 Drawer 售后分节；客户公开售后进度。
- **权限**：`after_sales.register`（销售当前归属；admin；经理范围）；`after_sales.liability.confirm`（经理）；`inventory.correction.execute`/`fulfillment.dispatch` 执行入库/补发；退款按 P20；财务/库存独立授权；客户仅本企业公开；转交后旧人员不可见。
- **错误/空态**：问题数量 > 订单行数量/实际完成 > 问题数量、类型/原因非法、原订单不匹配/SKU 不在订单、责任越权、重复完成、已取消/已完成不可改、并发 409、附件非法、补发未走真实出库、退货未验收即入库；空态：无售后事件/筛选无结果/无权限/加载失败；客户“暂无售后记录”。
- **文案**：明确“问题数量与实际完成数量分开；事件处理数量不是去重问题件”“退货实际验收入库；补发真实出库；均不增加销售收入”“责任未定不作为违规；经理确认”“退款按退款流程，不自动触发”；客户公开状态四语言（如“已登记/处理中/已完成”），不显示责任/内部备注/其他企业；中英内部。
- **移动端**：事件卡片；登记/处理全屏 Drawer（数量 `numeric`、附件 `UploadButton`、SKU/订单选择组合框）；统计卡 + 下钻列表；触控 ≥44px；无溢出。
- **验收**：AT31/AT32：退货验收真实入库/补发真实出库不增销售/责任经理确认/不重复计数/不重复扣；权限与范围（业务员当前归属/经理范围/admin 全部）；客户仅公开四语言；统计口径/下钻准确且不重复计数；附件安全；中英；移动端/键盘；与 P20/P24/P29 联验。

#### 6.12.2 P29 出库异常更正、售后库存联动及财务履约回归

- **目标**：出库/库存/售后错误走更正：申请（业务/仓库，关联原事实、类型、数量、原因、证据）→ 经理审批（`inventory.correction.approve`）→ 独立授权库存人员执行（`inventory.correction.execute`）→ admin 通知；不删/不改原始事实，追加更正流水；覆盖错发出库、库存错误、少发/漏发、盘亏差异解冻、退货验收入库、补发出库、错误扣减反向；与 P07/P21/P24/P28 财务/履约一致；客户不看到内部更正。
- **主要区块**：`CorrectionsView`（`corrections`）— 更正队列（待审批/待执行/已完成/驳回；类型/关联订单/申请/时间）；`CorrectionRequestForm`（关联原出库/库存/售后事实、类型、数量、原因、证据；影响预览）；`CorrectionApproval`（经理：批准/驳回 + 原因；不代替执行）；`CorrectionExecution`（独立库存人员：按已批执行；追加流水；结果/幂等）；`EvidenceUpload`；`DiscrepancyLink`（P07 盘亏解冻/差异）；订单 Drawer 更正/售后分节；通知 admin（必达）。
- **权限**：申请：业务员/仓库（当前归属/权限）或经理；批准：`inventory.correction.approve`（经理；admin 受流程约束）；执行：`inventory.correction.execute`（独立授权库存人员；admin 受流程约束）；客户无；财务/审计查看。
- **错误/空态**：审批/执行同人（职责分离）、无权限/越权、原事实不存在/不匹配、数量超原额/方向错误、重复/并发（幂等）、证据缺失、盘亏未批准解冻、退货未验收、已出库事实尝试回滚 → 拒绝；空态：无更正/筛选无结果/无权限/加载失败。
- **文案**：明确“审批与执行分离；不删除/不改写原始出库或库存记录；追加更正流水；证据必填；最高管理员通知必达”“不得为补录而重复出库/入库；不得以更正代替真实出库/入库；不得回滚已出库事实”；客户不显示内部更正/责任；金额/数量 USD/PCS；中英。
- **移动端**：更正卡片；申请/审批/执行全屏 Drawer + 证据上传 + 底部 sheet；影响摘要纵向；触控 ≥44px；无溢出。
- **验收**：AT31/AT38/AT24/25/26：申请→审批→执行分离、证据、管理员通知、原事实保留、追加流水正确；盘亏解冻/退货入库/补发出库/错误扣减不重复不超原额；更正后财务/履约一致（不暗改已结清金额/业绩，除批准退款/更正事件）；客户无内部信息；中英；移动端/键盘；4B-08A/B 回归。

---

### 6.13 P30–P32 经营看板、业绩/目标/跟进、快速订货

#### 6.13.1 P30 经营 Dashboard（客户、SKU、库存分析）

- **目标**：经理/admin 的经营决策看板：确认订单额/数、实收、净收、退款、逐单未结清余额、客户/业务员排名、SKU 销量与金额、库存预留与履约锁定金额（注明“以成交单价估算货品金额，非成本资产价值”）、库存周转、异常订单、审批/确认/履约耗时、复购与活跃度；支持时间（业务时区）/人员/客户/SKU/品牌/系列/仓库筛选与明细下钻；口径说明；业务员仅本人+团队排名、不可看他人客户明细；admin 加售后/财务监管；聚合来自真实后端；导出按权限（`analytics.export`）。
- **主要区块**：`AnalyticsView`（`analytics`）— `AnalyticsFilters`（时间预设本月/本季/本年/自定义 + 业务时区标注；人员；客户；SKU/品牌/系列；仓库；应用/重置）；`KpiCard` 组（确认订单额/数、实收、净收、退款、未结清、异常订单、平均确认/履约耗时）；`ChartPanel`（趋势/排名/结构；带口径说明与表格替代；无数据 N/A；缺历史显示 N/A 不伪造）；`RankingTable`（客户/业务员/SKU）；`DrillDownDrawer`（点击 KPI/图表/行 → 明细列表/订单 Drawer，按范围）；`库存分析`（预留/履约锁定金额估算、周转=期间真实销售出库/期间平均实物库存，无历史显示“不足”；不伪造成本）；售后/财务监管入口（admin）；`ExportButton`（范围/权限）；“数据截至/口径版本”标注。
- **权限**：`analytics.read`（建议；经理业务范围；admin 全部；销售本人+团队排名且不带他人客户明细）；`analytics.export`（admin/经理范围/销售仅本人业务数据、不带他人客户明细）；财务敏感字段需 `finance.export`/范围；客户无。
- **错误/空态**：筛选无数据/区间内无订单（“所选期间暂无数据”+ 调整时间/清除筛选）；指标不可计算（分母 0/无历史）显示 `N/A` 并说明；下钻无权限/无数据；聚合超时/失败重试；导出范围/权限拒绝；当前口径版本变化提示；不做“0 冒充无数据”。
- **文案**：指标定义 + 口径 + 单位（USD/单/件/%/天）+ 期间 + 业务时区；**明确“确认订单额不是会计收入；实收/退款按实际日期；业绩按核销/退款入账期；待收=有效订单余额；库存金额为成交单价估算、非成本；周转口径与无历史 N/A；费用/手续费不计个人业绩”**；同比/环比同等周期、分母 0 显示 N/A；客户/业务员排名不泄露他人客户明细；不显示工资提成；中英；无原始枚举。
- **移动端**：KPI 2 列/1 列；图表横向滚动或简化柱状 + 数值列表；排名卡片；筛选 sheet；下钻全屏 Drawer；触控 ≥44px；长标签/数字不溢出（`tabular-nums`、`min-w-0`）；无横向页面滚动。
- **验收**：AT36/AT35/AT32：指标口径/期间/时区/权限/导出范围/N/A/复购；业务员不可看他人客户明细；admin 售后/财务监管；下钻与列表/订单一致；空态/加载/错误；中英；移动端/键盘；聚合真实后端（不用前端假算）；性能（P38）分页/索引。

#### 6.13.2 P31 个人业绩、团队排名、目标、跟进与备注

- **目标**：业务员查看个人业绩（实际净到账货款，不含手续费/超付/非货品；整单结清才计；跨月退款当期扣原归属，不追改旧期；已批线下采购计原归属）、团队排名（无他人客户/订单明细）；经理/admin 设月/季/年目标并查看达成；经理配置客户活跃/沉睡阈值（R07-Q08）与业务默认时限；客户跟进、下次联系提醒、内部/客户可见备注与修改历史；不计算工资提成。
- **主要区块**：`PerformanceView`（`performance`）— 期间切换（月/季/年，业务时区）；个人业绩卡（净业绩、已结清构成、退款扣减、线下采购、目标/达成率/无目标显示“未设置”）；明细表（来源/订单/账期/归属/金额；可下钻，按范围）；团队排名表（名次/成员/净业绩/达成率；无他人客户明细；无目标显示未设置）；`TargetTable`/`TargetEdit`（经理/admin：成员 × 月/季/年目标；保存/历史）；`FollowUpTimeline`/`NoteEditor`（客户详情 + `followups`）：跟进记录（时间、方式?、内容、下次联系日期、提醒）、备注（内部/客户可见切换、修改历史、`dir=auto`、不翻译用户输入）；活跃/沉睡标签（阈值配置；不改变等级）；无目标/无数据空态。
- **权限**：销售看本人+团队排名（聚合）、跟进当前归属客户、写内部/客户可见备注（按规则）；经理看业务范围、设目标、配置阈值/时限、管理跟进；admin 全部；跨归属/跨企业拒绝；客户可见备注在客户页面仅公开内容（如适用，P23/P27 公开区域），不暴露内部备注；财务/薪资不提供。
- **错误/空态**：无目标显示“未设置”（不显示 0%/编造目标）；无业绩显示“本期暂无已结清业绩”；无历史/新客户单列；下钻无权限；目标非法（负数/非整数分/期间重复/超出范围）拒绝；并发目标 409；跟进日期/长度/可见性校验、备注并发/历史；提醒去重；空态：无跟进/无排名/筛选无结果/无权限/加载失败。
- **文案**：业绩口径：**“仅计实际净到账货款，不含批准手续费/超付/非货品款；整单结清才计入；跨月退款扣减原归属业务员当期，不追改旧期；已批线下采购计入原归属；不计算工资提成”**；目标无设置文案；团队排名强调“不含他人客户与订单明细”；备注可见性明确（“仅内部可见 / 客户可见”+ 图标/文字，不靠颜色）；修改历史保留；活跃/沉睡仅分类，不改变等级；中英；日期/时区；金额 USD。
- **移动端**：业绩卡纵向；排名卡片；目标编辑全屏 Drawer（成员列表 + 数字键盘）；跟进时间线 + 备注编辑底部 sheet（可见性切换需明确确认）；触控 ≥44px；长备注换行/`dir=auto`；无溢出。
- **验收**：AT35/36/37：净业绩按实际货品到账、手续费不计、线下计入、跨月扣原归属不追改旧期、历史归属/新单归当前；目标月/季/年与无目标“未设置”；团队排名无他人明细；跟进/下次联系/内部 vs 客户可见备注/修改历史；活跃/沉睡阈值不影响等级；无工资提成；权限/越权；中英；移动端/键盘。

#### 6.13.3 P32 快速订货（客户）

- **目标**：客户在四语言下快速订货：历史复购、SKU 搜索、表格批量填数量、清单/粘贴导入；重购重新校验当前 SKU、品牌授权、MOQ、价格、库存；不沿用过期成交价、不绕开共享购物车/确认流程；仍提交为待确认申请（不锁库）；错误逐行可定位；移动端可用。
- **主要区块**：入口：目录页“快速订货”按钮 / 购物车空态入口（Catalogue 内视图，不新增 tab）；`QuickOrderView`：① 历史复购（最近订单/SKU，按当前可得性标注，不显示过期价）；② SKU 搜索/筛选（款号、名称、颜色；仅授权且已发布）；③ `QuickOrderTable`（SKU、商品/颜色、当前参考价、MOQ、可售、数量输入、行校验/错误、移除）；④ 批量粘贴/清单导入（每行 SKU + 数量；解析错误行定位；不执行公式/不抓外链）；⑤ 汇总（行数/数量/参考总额 USD；未解决错误不可提交）；[加入共享购物车]（逐行/批量；写共享购物车，沿用现有 setItem/cart 逻辑与版本冲突）；⑥ 价格/库存变化提示（加入时服务端重验；冲突返回最新购物车/行错误）；四语言空态/错误；不显示内部字段/等级内部规则。
- **权限**：客户本企业有效账户（授权品牌/已发布产品）；共享购物车；不能下单确认/锁库；不能绕过 MOQ/库存/价格重验；四语言。
- **错误/空态**：无历史复购（“暂无历史订单”+ 去目录）；搜索无结果；SKU 已下架/停售/品牌未授权/库存不足/MOQ 不足/价格变化（明确当前价与原因，保留用户数量但标错）；粘贴格式错误/超行数/未知 SKU/重复行；共享购物车版本冲突（刷新最新购物车并提示）；加入部分成功/失败明细；空购物车；无权限/会话过期；加载失败重试。
- **文案**：四语言全部 UI；强调“当前价格与库存会在加入购物车时重新校验；历史成交价不沿用；最终价格由业务员确认；提交申请不锁库”；不显示内部底价/促销配置/审批；商品/颜色用 `customerContent`（zh 中文资料，es/fr 回退英文）；USD；日期 locale；错误逐行本地化（`customerErrorMessage`）；单位统一；用户粘贴内容不翻译。
- **移动端**：SKU 搜索 + 卡片式数量行（商品/颜色/价格/库存/MOQ/数量步进）；批量粘贴可用但提示桌面更佳；底部 sticky 汇总与“加入购物车”；粘性错误摘要；数字键盘；触控 ≥44px；无横向溢出；长法语/西语按钮换行。
- **验收**：U05/R09-S02：历史复购/SKU 搜索/批量填数量/粘贴导入可用；加入时重验 SKU/品牌/MOQ/价格/库存，过期成交价不沿用；仍走共享购物车与待确认申请（不锁库）；逐行错误可定位；四语言无缺键/原始枚举；商品数据回退正确；移动端 390/768 可完成；无内部信息；旧目录/购物车测试不退化；新增四语言测试与截图。

---

### 6.14 P33–P34 + P36–P38 通知渠道/告警/运维/性能（无独立业务页面或内部配置页）

#### 6.14.1 P33 企业微信 Webhook、当前业务员 @、客户关键邮件

- **目标**：admin 配置日常业务通知 Webhook（群机器人）、事件订阅、内部用户↔企业微信 UserID 映射、已批准群/Bot；新订单等事件 @ 当前负责业务员，仅最小摘要 + 鉴权深链接，不含客户名/金额/SKU 明细；无映射不群发、站内正常并向 admin 提示配置问题；客户关键节点邮件模板配置；Outbox 投递记录/重试/死信/重放；凭据加密、只写不回显、URL allowlist/SSRF 防护；测试消息仅 admin step-up；无真实凭据时安全禁用并标注 `Owner/Environment gate pending`。
- **主要区块**：`AlertsView`/`Settings` 分节——渠道配置卡（Webhook 状态：已配置/已禁用/测试中/失败；URL 输入仅显示掩码；保存/轮换密钥；事件订阅：新订单/客户确认/库存到期/待发货等；群/机器人 allowlist 配置）；`UserMappingTable`（内部用户 → WeCom UserID → 所属群；未映射提示；批量导入? 可选）；`EventTemplatePreview`（群消息最小摘要预览，明确不含客户名/金额/SKU）；`TestMessageDialog`（admin + step-up；发送到测试群；结果/失败原因）；`OutboxTable`（事件、接收者/渠道、状态、重试次数、下次重试、错误码、成功时间、死信/重放；按权限）；客户邮件模板列表（事件、启停、模板版本、测试）；审计。
- **权限**：`notifications.manage`/`admin.alerts.manage`（建议；admin）；非 admin 只读/不可见；测试/密钥轮换 step-up；客户无。
- **错误/空态**：URL 非法/非 https/私网/localhost/元数据/重定向/未 allowlist/SSRF → 拒绝并说明；密钥缺失/解密失败/保存失败；无映射 → 保存允许但不群发，显示警告与影响事件；发送失败/限流/超时 → Outbox 记录重试，不阻断业务；“测试消息发送失败”显示原因/请求 ID；外部凭据未配置 → 渠道禁用态 + 说明（不假装已启用）；Outbox 空/筛选无结果；权限/step-up 失败；加载失败。
- **文案**：强调“群内非私密：仅最小摘要 + 鉴权链接；不含客户名、金额、SKU 明细、联系人”；“无映射不群发；站内消息正常；管理员会看到配置提示”；“Webhook 用于日常通知；系统严重告警走 P34 WebSocket”；“密钥只写不回显；不在日志/群消息中出现”；“真实凭据/群由 Owner 提供；未配置时渠道关闭”；中英；不展示完整 URL/key。
- **移动端**：配置表单全屏；映射表→卡片；Outbox 卡片/横向滚动；测试消息底部 sheet + step-up；触控 ≥44px；无溢出。
- **验收**：AT39：配置/事件/@当前负责人/无映射不群发/最小摘要/非法 URL 拒绝/轮换密钥不泄露；Outbox 去重/重试/死信/重放/脱敏；测试消息 step-up；真实投递为 `Owner/Environment gate pending`（不宣称已通过）；权限负向；中英；移动端/键盘。

#### 6.14.2 P34 WebSocket 严重告警及独立外部监控

- **目标**：admin 通过 WebSocket 接收严重系统告警（心跳/重连/回执/失败告警）；邮件/站内独立发送；外部探活不依赖被监控服务器；管理端告警中心查看事件/通道状态/阈值；不执行外部指令；阈值配置：经理配销售/库存/客户/履约，admin 配财务/安全（R07-Q11）。
- **主要区块**：`AlertsView`——`AlertIncidentList`（严重级别、类型、发生/恢复时间、通道送达状态（站内/邮件/WS/Webhook 备用）、确认/处理备注?、关联对象/请求 ID；不提供外部命令）；`AlertDetail`；`ChannelStatus`（WS 连接/最后心跳/最后回执/错误；邮件/站内独立状态；外部探活状态只读）；`ThresholdSettings`（经理/ admin 分权：指标、阈值、启用、通知对象；历史变更）；`TestAlertDialog`（admin + step-up；仅测试环境/测试接收人）；审计；不显示 secret/Token。
- **权限**：`admin.alerts.manage`（admin）；`thresholds.manage` 分权（经理业务阈值、admin 财务/安全）；只读给审计/运维；客户无。
- **错误/空态**：WS 断开/重连中/回执失败/心跳超时 → 状态明显，不假装在线；外部探活不可用 → 显示未知/最后成功时间；通道独立（WS 失败不影响邮件/站内记录）；阈值非法/重复/并发 409；测试告警需 step-up；无事件/空态；加载失败。
- **文案**：明确“WebSocket 仅用于严重系统告警与通知，不执行外部指令”“站内、邮件、WebSocket 独立发送；渠道失败不阻断业务/其他通道”“外部探活独立于被监控服务器（生产停机仍能告警）”；“真实租户/协议验证为 Owner gate”；中英。
- **移动端**：告警卡片（级别/时间/通道状态）；详情全屏；阈值配置全屏；触控 ≥44px；无溢出。
- **验收**：AT40（真实租户连接/心跳/重连/失败回执/外部探活）为 `Owner/Environment gate pending`；代码侧：告警列表/通道独立/阈值分权/测试 step-up/无外部命令入口/不泄露密钥；AT38 通知；中英；移动端/键盘。

#### 6.14.3 P36 备份/恢复、P37 生产与发布、P38 容量与性能

- **P36（无业务页面）**：在 `settings` 提供只读 `OpsStatusCard`：最近每日完整备份时间/状态、小时级恢复能力/最近恢复点、异地加密备份状态、manifest/checksum 校验、最近恢复演练结果（RPO/RTO 实测记录）、升级前备份状态；**不提供网页直接还原 DB/恢复快照按钮**；维护模式/恢复批准由 admin 按 R08-Q08 受控运维流程执行并留审计；页面只显示状态与流程说明；异常状态告警（P34）。验收：AT46 由运维/QA 在隔离环境验证；UI 只读、不暴露密钥/存储路径、无破坏性入口。
- **P37（无业务页面）**：生产强制 Real、HTTPS、Secure cookies、CI、镜像发布；前端不提供 Mock 切换/演示管理员入口；`VITE_REAL_AUTH=true` 构建断言；可在页脚/设置显示版本/环境（不含主机/密钥）；错误页不泄露栈。验收：AT45/AT49（QA/Lead）。
- **P38（无业务页面）**：容量/并发/图片/导入压测与优化；前端遵守 §3.10（分页/虚拟化/懒加载/去抖/上传并发/骨架/请求去重/图片衍生）；不宣称已支持某并发（以实测为准）。验收：AT48（Owner/环境 gate）；前端性能检查清单 + 大数据页面（导入预览/审计/财务/看板）分页/虚拟化实测。

### 6.15 P17 回归与通用 UI 回归清单

- **P17（无独立页面）**：商业/权限/库存并发专项回归；前端配合：角色/权限矩阵页面（P10）、价格/等级/促销页面（P12–P15）、订单 Drawer（P08）、审批（P08/P11）不出现越权按钮/数据；四语言/中英无退化；旧测试不删除/弱化。验收：AT02/05/11–17/43/44 由 QA/SEC 执行。
- **每阶段通用 UI 回归**：登录/首登提醒/改密/跳过；客户四语言切换/刷新/重登/首登语言保持/同企业账户隔离/预览只读；目录/画廊/订购 Drawer/购物车/订单（含新分节）/账户；内部 14 组导航与权限可见性；订单 Drawer 深链接/关闭恢复；五态（空/无结果/无权限/错误/加载）；确认/step-up/影响预览；导出权限；对比度/键盘/焦点/触屏；375/390/430/768/1024/1440 无横向溢出；中英/四语言长文案；旧 `real-catalog`/`real-orders`/`real-admin-shell`/`round2-admin`/`warehouse-registration`/`ordersDrawer` 等测试通过或经 Lead 批准的同步更新。

---

## 7. 交付、验收与评审流程

### 7.1 每个前端任务的 PR DoD（Definition of Done）

- [ ] **范围与权限**：页面/组件/API client 按 `TEAM_CHARTER` 写作用域；共享文件（`RealWorkspace/RealSidebar/RealTopbar/api.ts/types.ts/index.css/customerMessages*`）经 Lead 集成或明确分工；权限键与后端/ARCH 一致；无前端权限假门；直调负向由服务端拒绝。
- [ ] **真实数据/无假象**：只用真实 API；未完成/外部 gate 明确标注；不展示假核销/假发货/假进度/假指标；空态/错误不伪造成功。
- [ ] **i18n**：客户页面四语言 key 齐全（zh-CN/es/fr 非空、无 `t(variable)` 服务端自由文本、无原始枚举、无硬编码英文/中文、用户文本原文保留、商品数据按 locale 回退）；内部页面中英完整（显式 `t(en,zh)`，不新增 `Localized`）；新增 key 经 UI/UX 审核；`customerMessages` 完整性/缺键守卫通过；四语言截图或 E2E。
- [ ] **a11y**：§3.9 清单（焦点/Esc/ARIA/标签/对比度/触控/减动效/`html lang`）；对话框/抽屉/上传/选择控件符合模板；axe（如批准）无 serious/critical 或手工清单记录。
- [ ] **响应式**：375/390/430/768/1024/1440 无页面级横向溢出；移动端完成主流程；表格→卡片/横向滚动策略；Drawer/弹窗可滚动；长文案（es/fr）不截断关键操作。
- [ ] **状态**：加载/空/无结果/无权限/错误/冲突/成功完整；幂等写操作未确认提示“查询最新状态”；不丢草稿/筛选/滚动。
- [ ] **测试**：组件/单测（权限、i18n、状态、焦点、幂等/错误）；Real E2E 或集成（主流程 + 负向）；旧测试不弱化；实际执行命令与结果记录（失败/skip 显式）。
- [ ] **文档/证据**：页面路由/权限/API 映射、截图/测试路径、`docs/v1/PRODUCT_BACKLOG.md`/`RULE_TRACEABILITY.md`/`TEST_REPORT.md` 由对应 owner 更新；本规范偏差记录在 PR 并由 UI/UX/Lead 确认。
- [ ] **不触碰**：不改 001–009；不删卷；不触碰 8087/8088；不提交密钥/真实数据/大体积附件；不 commit/push 由 Lead 控制（按任务指令）。

### 7.2 i18n / a11y / 响应式测试清单（每个客户页面必跑）

1. 词典完整性（237+ 键 × 4 语言、无空值、无非法 locale 回退）。
2. 客户文件字面量扫描：`t('literal')`/`customerMessage(locale,'literal')`/`text('literal', ...)` 第一参 ⊆ 词典；动态 `t(` 仅允许白名单（错误映射/枚举/备注）。
3. 四语言渲染断言：每个新页面/新分节在 zh-CN/es/fr/en 下断言关键标题、按钮、空态、错误、状态徽章、日期/金额；断言不含原始枚举/硬编码英文/中文泄漏；长文本无溢出（375/390/430/768/1440 截图）。
4. 状态保留：切换语言不丢筛选/输入/抽屉/当前分节/滚动；刷新/重登语言保持；同企业账户隔离；预览不写客户偏好；首登设备偏好保留（P1-1 修复后）。
5. 错误映射：新 code 四语言；未知错误安全兜底；错误不显示堆栈/内部英文/内部码；字段定位。
6. 键盘/焦点：Tab 顺序、焦点圈闭、Esc、焦点恢复、初始焦点、`aria-*`、读屏名、`html lang`、对比度、触控 ≥44px、减动效、200% 缩放/320 回流。
7. 内部页面：中英切换不丢状态；无原始枚举；加载/空/无结果/错误；移动端 390；表格/抽屉可达。
8. 旧回归：`real-catalog`、`real-orders`、`real-order-confirmation`、`real-admin-shell`、`round2-admin`、`warehouse-registration`、`ordersDrawer`、`customerLanguage`、`round2Ui` 等。

### 7.3 设计评审与协作

- **字典/四语言**：`src/i18n/**` 由 UI/UX 拥有；前端在 PR 内提交新增 key 的 en/zh/es/fr 草案与截图，UI/UX 审核合并（或由 UI/UX 在独立提交补词条）；禁止多人并行改同一词典文件；重要客户文案（付款/退款/售后/等级/物流）由 PM + UI/UX 复核业务口径。
- **共享组件**：`frontend-admin` 拥有 `src/real/components/**`；`frontend-ops` 新组件先放域目录，稳定后由 Lead 决定提升；`SideDrawer`/`ConfirmDialog`/`StepUpDialog`/`DataTable`/`StatusBadge` 的变更需通知两前端 + UI/UX。
- **Lead 集成文件**：`RealWorkspace/RealSidebar/RealTopbar/api.ts/types.ts/index.css` 由 Lead 统一改；前端提交精确 diff 建议与测试 ID/路由表。
- **设计偏差**：若实现需偏离本文（如新增模态/新颜色/新断点/新 i18n 机制），PR 描述写“偏差 + 原因 + 影响”，UI/UX 复核后由 Lead 批准。
- **阶段门禁**：每阶段结束由 QA/UI-UX 跑 §7.2；未关闭的 P0（含四语言/权限/假成功）阻断出口；外部 gate 单列，不混入“代码完成”。

---

## 8. 待确认事项与外部依赖

| 事项 | 当前处理 | 影响/责任 |
|---|---|---|
| 权限键最终命名（`catalog.write/media.write/pricing.*/finance.*/fulfillment.*/after_sales.*/thresholds.manage` 等） | 本文用建议名/PM Backlog 名称；以 `V1_ARCHITECTURE.md` 与 010–014 为准 | 前端页面权限映射、导航可见性；ARCH/Lead 定稿后回填 §3.5/§6 |
| 客户确认收货账户口径（R06-Q08：采购确认授权账户 vs 本企业有效账户） | 未定前按本企业有效客户账户 + 记录 actor 实现，留收紧空间与配置 | P27 文案/权限/审计；PM/Owner 确认 |
| 超付退款前是否允许发货（LEGACY） | 保守默认阻断（`R05-Q04`/`R09-Q08`）；UI 明确“异常/待退款”阻断原因 | P19/P20/P24 门禁与文案；Owner 确认 |
| >312h 到账/恢复口径（LEGACY） | 保守冻结 + 提交 admin 处置；不编造延期/自动恢复 | P21/P24/P08 文案；Owner 确认 |
| 手续费是否计入等级、18/12 月无采购精确规则、3C 50% 上限/叠加/舍入（LEGACY） | 按已确认规则/保守阻断并标注“待确认”；不在 UI 自行批准超限 | P13/P14/P15/P30；Owner/PM |
| 真实 PI/CI/PL 模板、公司/银行/受益人/出口信息、HS 规则、单据语言/份数、运输方式必需单据 | 缺省安全禁用/明确测试桩，不冒充正式；`Owner/Environment gate pending` | P26、P39/P40；Owner |
| 企业微信 Webhook/Bot/群/UserID 映射、邮件 SMTP、WebSocket 真租户协议、外部探活 | 无凭据保持关闭；测试桩明确标注；不发送真实消息；`Owner/Environment gate pending` | P33/P34、P39/P40；Owner |
| 真实设备 Safari/Chrome、减动效、触屏、真机四语言长文本 | 自动化为 Chromium 模拟；真机在 P39 记录 `Owner/Environment gate pending` | UI/UX/QA；P39 |
| 品牌/系列/多语言资料（es/fr）由谁维护 | P03 提供多语言字段；无资料回退英文，不编造翻译；es/fr 业务资料由 Owner 提供 | P03/P13/P26；Owner/PM |
| 客户通知邮件语言、正式单据语言 | 不随 UI locale 自动变化；按原规范/Owner 确认 | P26/P33；Owner |
| 真实付款/退款/银行流水格式、导出会计格式 | 合成数据测试；真实流程/格式由 Owner 提供；不执行真实资金操作 | P18–P23、UAT |
| 客户预览范围（P13/P16/P23/P27/P28 是否预览、预览价格口径） | 目录 + 等级/促销价（P15 后）必须一致；其他公开页面按架构增量接入，未接入明确“预览不含” | PM/ARCH/UI-UX；P02.2/P13/P15 |
| 负载/容量目标（并发、图片尺寸/数量、导入行数） | 不宣称容量；以 P38 实测与 Owner 目标为准；前端先遵守 §3.10 | P38/P39；Owner/运维 |
| 首次登录语言偏好策略（P1-1 修复） | 建议 `preferredLocale ?? loginLocale`，不静默写账户；需 Lead/PM 确认 | P02.2；Lead/PM/UI-UX |
| 客户订单详情改 Drawer 对现有测试的影响 | P08 实施时保留 `data-testid="order-detail"` 并同步 `real-orders.spec.ts`；由 Lead 协调 QA | P08；Lead/QA |

---

## 附录 A：客户四语言术语表（草案）

> 草案，供 P13/P16/P23/P27/P28/P32 新页面与词典统一；正式启用前由 PM/业务复核。SKU、订单号、品牌、PI/CI/PL、HS Code、USD、CBM、ETA 等贸易缩写默认保留；`PCS` 作为贸易单位保留在表格列头/单据，正文用“件/piezas/pièces”。

| 英文（key） | 简体中文 | Español | Français |
|---|---|---|---|
| Order | 订单 | Pedido | Commande |
| Order request | 订单申请 | Solicitud de pedido | Demande de commande |
| Pending confirmation | 待确认 | Pendiente de confirmación | En attente de confirmation |
| Confirmed | 已确认 | Confirmado | Confirmée |
| Shipped | 已发货 | Enviado | Expédiée |
| Delivered | 已送达 / 已签收 | Entregado | Livrée |
| Completed | 已完成 | Completado | Terminée |
| Cancelled | 已取消 | Cancelado | Annulée |
| Plan / proposal | 方案 | Propuesta | Proposition |
| Accept / Reject | 接受 / 拒绝 | Aceptar / Rechazar | Accepter / Refuser |
| Reference price | 参考价 | Precio de referencia | Prix indicatif |
| Final price | 最终价 | Precio final | Prix final |
| Tier / level | 等级 | Nivel | Niveau |
| Discount | 折扣 | Descuento | Remise |
| Promotion | 促销 | Promoción | Promotion |
| Payment | 付款 | Pago | Paiement |
| Payment record | 付款记录 | Registro de pagos | Historique des paiements |
| Amount due | 应付金额 | Importe a pagar | Montant dû |
| Paid | 已付 | Pagado | Payé |
| Refund | 退款 | Reembolso | Remboursement |
| Refund in progress | 退款处理中 | Reembolso en curso | Remboursement en cours |
| Refunded | 已退款 | Reembolsado | Remboursé |
| Overpayment | 超付 | Pago en exceso | Trop-perçu |
| Receipt / payment record | 到账记录 | Registro de cobro | Encaissement |
| Reservation | 库存预留 | Reserva de stock | Réservation de stock |
| Reservation expires | 预留到期 | La reserva vence | Expiration de la réservation |
| Available | 可售 | Disponible | Disponible |
| Restocking | 补货中 | En reposición | Réapprovisionnement |
| Out of stock | 缺货 | Sin existencias | Rupture de stock |
| Packing / carton | 装箱 / 箱 | Embalaje / caja | Emballage / carton |
| Gross weight / Net weight | 毛重 / 净重 | Peso bruto / Peso neto | Poids brut / Poids net |
| Tracking number | 物流单号 | Número de seguimiento | Numéro de suivi |
| Carrier | 承运商 | Transportista | Transporteur |
| Estimated arrival (ETA) | 预计到达 | Llegada estimada | Arrivée prévue |
| Confirm receipt | 确认收货 | Confirmar recepción | Confirmer la réception |
| Delivery evidence | 签收凭证 | Comprobante de entrega | Preuve de livraison |
| After-sales | 售后 | Posventa | Service après-vente |
| Replacement | 换货 | Cambio | Échange |
| Return | 退货 | Devolución | Retour |
| Backorder / shortage replacement | 缺货补发 | Reposición por falta de stock | Réapprovisionnement pour rupture |
| Quick order | 快速订货 | Pedido rápido | Commande rapide |
| Reorder | 历史复购 | Volver a pedir | Recommander |
| Notification | 通知 | Notificación | Notification |
| Mark all as read | 全部已读 | Marcar todo como leído | Tout marquer comme lu |
| Payment records are shown after finance confirms receipt. | 付款记录将在财务确认到账后显示。 | Los registros de pago se mostrarán cuando finanzas confirme la recepción. | L’historique des paiements s’affiche après confirmation de l’encaissement par la finance. |
| No payment records yet. | 暂无付款记录。 | Aún no hay registros de pago. | Aucun paiement enregistré pour le moment. |
| You are now at the highest tier. | 您已是最高等级。 | Ya está en el nivel más alto. | Vous avez atteint le niveau le plus élevé. |

> 新页面文案提交时：先在 `customerMessages.ts` 增补四语言（或提交 key 草案给 UI/UX），不得在 JSX 直接写非英文；es/fr 业务术语若不确定，采用上表/英文回退并标注待业务复核。

## 附录 B：状态/枚举 → 标签/色调映射（草案）

> **现有客户直出项（P0-1，必须立即修）**：以下枚举在客户界面禁止直出原始码。`key` 为建议新增的 `customerMessages` 键；内部同时提供中英标签。

| 维度 | 枚举值 | 中文 | English | 色调 | 客户 key（建议） |
|---|---|---|---|---|---|
| 方案状态 `currentPlan.status` | `SUBMITTED` | 已提交，待买方确认 | Submitted | info | Plan status: submitted |
| | `ACCEPTED` | 买方已接受 | Accepted by buyer | success | Plan status: accepted |
| | `REJECTED` | 买方已退回 | Returned by buyer | danger | Plan status: returned |
| | `SUPERSEDED` | 已被新方案替代 | Replaced by a newer plan | neutral | Plan status: superseded |
| | `CONFIRMED` | 已确认 | Confirmed | success | Plan status: confirmed |
| 价格审批 `priceApprovalStatus` | `NOT_REQUIRED` | 无需审批 | Approval not required | neutral | Price approval: not required |
| | `PENDING` | 待业务管理员审批 | Pending business approval | warning | Price approval: pending |
| | `APPROVED` | 已批准 | Approved | success | Price approval: approved |
| | `REJECTED` | 已驳回 | Declined | danger | Price approval: declined |
| | `SUPERSEDED` | 已失效（方案变更） | Superseded | neutral | Price approval: superseded |
| 买方接受 `acceptance.outcome` | `ACCEPTED` | 已接受 | Accepted | success | Buyer decision: accepted |
| | `REJECTED` | 已拒绝 | Declined | danger | Buyer decision: declined |
| 预占 `reservation.effectiveStatus` | `ACTIVE` | 有效 | Active | success | Reservation: active |
| | `EXPIRED` | 已过期 | Expired | orange | Reservation: expired |
| | `RELEASED` | 已释放 | Released | neutral | Reservation: released |
| 订单主状态（既有 `OrderStatus`） | `DRAFT` | 草稿 | Draft | neutral | Draft（CM 已有） |
| | `PENDING_CONFIRMATION` | 待确认 | Pending confirmation | warning | Pending confirmation（已有） |
| | `CONFIRMED` | 已确认 | Confirmed | success | Confirmed（已有） |
| | `PAYMENT_RECORDED` | 已收款 | Payment recorded | info | Payment recorded（已有） |
| | `PREPARING_SHIPMENT` | 备货中 | Preparing shipment | info | Preparing shipment（已有） |
| | `SHIPPED` | 已发货 | Shipped | info | Shipped（已有） |
| | `DELIVERED` | 已送达 | Delivered | success | Delivered（已有） |
| | `COMPLETED` | 已完成 | Completed | success | Completed（已有） |
| | `CANCELLED` | 已取消 | Cancelled | danger | Cancelled（已有） |
| | `RESERVATION_EXPIRED` | 预占已过期 | Reservation expired | orange | Reservation expired（已有） |
| 客户历史事件（客户 DTO `eventType`） | `SUBMITTED` | 已提交订单申请 | Order request submitted | info | Order timeline: submitted |
| | `LINES_MODIFIED` | 数量已修改 | Quantities updated | info | Order timeline: quantities updated |
| | `CANCELLED` | 客户已取消 | Cancelled by customer | danger | Order timeline: cancelled by customer |
| | `ADMIN_CANCELLED` | AOKING Direct 已取消 | Cancelled by AOKING Direct | danger | Order timeline: cancelled by AOKING Direct |
| | `PLAN_SUBMITTED` | 方案已提交 | Plan submitted | info | Order timeline: plan submitted |
| | `PLAN_ACCEPTED` | 买方已接受方案 | Plan accepted by buyer | success | Order timeline: plan accepted |
| | `PLAN_REJECTED` | 方案已退回业务员 | Plan returned to sales | warning | Order timeline: plan returned |
| | `PRICE_APPROVED` | 改价已批准 | Price change approved | success | Order timeline: price approved |
| | `PRICE_REJECTED` | 改价已驳回 | Price change declined | danger | Order timeline: price declined |
| | `CONFIRMED` | 订单已确认并预占库存 | Order confirmed & stock reserved | success | Order timeline: confirmed |
| | `RESERVATION_EXPIRED` | 预占已过期 | Reservation expired | orange | Order timeline: reservation expired |
| | `RESERVATION_EXTENDED` | 预占已延期 | Reservation extended | info | Order timeline: reservation extended |
| | `RESERVATION_RELEASED` | 预占已释放，订单取消 | Reservation released, order cancelled | neutral | Order timeline: reservation released |
| 运输方式 | `Express` / `Air` / `Sea` / `Customer Pickup` / `Other` | 快递/空运/海运/客户自提/其他 | — | — | CM 已有 5 键；P26 新增 `Land`（陆运）/`Customer Forwarder`（客户货代）同步四语言 |
| 内部审批状态 | `PENDING` / `APPROVED` / `REJECTED` | 待审批/已批准/已驳回 | Pending/Approved/Rejected | warning/success/danger | 内部 `StatusBadge`（中英）；不直出原始码 |
| 发布/SKU/客户/账户 | 草稿/已发布；启用/停用；启用/已停用；启用/已停用 | 内部中英 + 客户四语言（如适用） | — | neutral/success/danger | 现有 `Published/Draft/Active/Inactive` 等；客户侧用四语言键 |
| V1 新增维度（财务/库存/履约/风险/售后/例外/退款/授权） | 以 010–014 枚举为准 | 每个枚举登记中英标签 + 客户可见子集四语言 + 色调 | — | 按 §3.2 语义 | **未登记不得上线**；客户只展示允许的汇总状态（如“已付款/处理中/已退款”“已发货/已签收”“处理中/已完成”），不展示内部异常/责任/审批态 |

**规则**：① 未知 value：内部显示本地化“未知状态”+ 原值（技术详情）；客户显示本地化“状态更新中”，不显示原值；② 正交状态不全塞进一个徽章；③ 客户“部分出库”不显示为“部分发货”（只显示整单已发货/未发货/已签收）；④ 颜色映射遵循 §3.2；⑤ 每个新枚举必须加测试（四语言/中英 + 未知值）。

## 附录 C：关键文案示例（中英 / 四语言）

| 场景 | 中文 / English | 四语言（客户）示例 |
|---|---|---|
| 客户错误兜底（未知错误） | 操作未完成，请重试或联系您的业务员。 / The action could not be completed. Please try again or contact your sales representative. | zh-CN: 操作未完成，请重试或联系您的业务员。 · es: No se pudo completar la acción. Inténtelo de nuevo o contacte con su comercial. · fr: L’action n’a pas pu être terminée. Réessayez ou contactez votre commercial. |
| 购物车条目不可用 | 该商品当前不可订购，请移除后重试。 / This item cannot be ordered right now. Remove it and try again. | 需先由 F2 的 `customerIssueText` 映射；不显示服务端英文原文 |
| 价格说明（P15 前/后） | 参考价仅基于当前基础批发价；最终价格由业务员确认。 / Reference prices are based on the current base wholesale price; final prices are confirmed by sales. | zh-CN: 参考价仅基于当前基础批发价；最终价格由业务员确认。 · es: Los precios de referencia se basan en el precio mayorista base actual; el comercial confirma el precio final. · fr: Les prix indicatifs sont fondés sur le prix de gros de base actuel ; le commercial confirme le prix final. |
| 订单确认/预占 | 订单已确认，库存预留至 {date}。 / Order confirmed. Stock is reserved until {date}. | CM 已有 `Order confirmed. Stock is reserved until {date}.` |
| 超付/退款（客户公开） | 已收到退款。 / Refund completed. | zh-CN: 退款已完成。 · es: Reembolso completado. · fr: Remboursement effectué. |
| 客户确认收货（P27） | 确认已收到货物？确认后订单将标记为已签收。 / Confirm you have received the goods? The order will be marked as delivered. | 由 P27 入词典；按钮“确认收货 / Confirm receipt / Confirmar recepción / Confirmer la réception” |
| 内部确认弹窗（下架） | 下架将取消以下待确认订单；已确认订单保留并继续履约。 / Unpublishing cancels the pending orders below; confirmed orders remain and continue fulfillment. | 内部中英（`ConfirmDialog` + `ImpactOrdersList`） |
| 内部 step-up | 此操作需要再次验证身份：{action}（{target}）。验证 5 分钟内有效，仅用于本次操作。 / Confirm it’s you to continue: {action} ({target}). Verification is valid for 5 minutes and only for this action. | 内部中英；客户若涉及（如关闭 2FA）四语言 |
| 导出确认 | 将按当前筛选导出 {n} 行；导出包含敏感财务字段并记录审计。 / Export {n} rows matching the current filters; this includes sensitive finance fields and will be audited. | 内部中英（`finance.export` 独立权限） |
| 盘亏冻结（内部） | 实盘低于锁定量：已保留全部锁定并冻结该 SKU 新增销售；补货或受控处理后方可解冻。 / Physical count is below the reserved quantity: all reservations are kept and new sales for this SKU are frozen until restocked or resolved through the controlled process. | 内部中英；客户目录仅显示“补货中/不可订购”四语言 |
| 无权限（内部） | 需要“财务核销”权限；请联系最高管理员授予。 / The “finance reconcile” permission is required; ask the administrator to grant it. | 内部中英；客户侧“仅企业授权账户可见” |
| 会话过期 | 您的会话已过期，请重新登录。 / Your session has expired. Please sign in again. | CM 已有 `Your session has expired.`；补充“请重新登录”四语言 |
| 首次登录语言提示（若采用） | 登录页选择的语言会保留到首次登录；之后以账户语言为准。 / The language chosen on the sign-in page is kept for your first session; your account language takes over afterwards. | 可选，不强制；以 P1-1 修复为准 |

## 附录 D：P02.2 证据行号索引

> 快速核对用；行号以编写时 HEAD `6ee3c81` 工作树为准（P02.2 继承提交 `9174d31`）。

| 主题 | 文件:行 |
|---|---|
| 词典键数/完整性/回退 | `src/i18n/customerMessages.ts:7-969`（237 键）、`:970-983`（`normalizeCustomerText`/`customerText`）、`:985-1010`（金额/日期/参数/系统备注/国家/日历） |
| 客户语言 Provider/选择器 | `src/i18n/customerLanguage.tsx:14-40` |
| 首登语言重置 | `src/auth/RealAuthGate.tsx:31-33,37,88-90` |
| 登录/提醒页双语与内部语言 | `src/auth/RealAuthGate.tsx:37,54-58,103,151,177,234,250-253,303,308` |
| 预览只读/语言 | `src/real/views/CataloguePreviewView.tsx:31-49`；`src/real/views/CustomerCatalogView.tsx:28,95,366,378,444`；`src/i18n/customerLanguage.tsx:22-25`；`apps/api/src/catalog/routes.ts:58-63` |
| 客户顶栏/导航/CartBadge | `src/real/RealWorkspace.tsx:70-189`；`:249-310`（内部壳）；`:319,325-348`（tabs/权限） |
| 客户目录硬编码/缺键/空态 | `src/real/views/CustomerCatalogView.tsx:112,220-225,243-252,295,374,396,447,461` |
| 画廊硬编码/单位 | `src/real/views/ProductGallery.tsx:101-127` |
| 购物车数据/问题/硬编码/弹窗 | `src/real/views/CartView.tsx:112,129,160,175,189,286,308,357,381,383,435,444,448,458,473-488,551,564-609,580-581`；`apps/api/src/cart/service.ts:134-143,161-164,250,298,305,308,315,387` |
| 订单列表/详情枚举/历史/缺键/底部详情 | `src/real/views/OrdersView.tsx:689,696,793,821,890,915,944,947,963,967,990-1008,1077,1402,1409-1436,1462,1598-1607`；`apps/api/src/orders/dto.ts:310-333,707-718` |
| 服务端错误未入词典 | `apps/api/src/auth/password.ts:61,64,67,70`；`apps/api/src/auth/service.ts:103,142-163,263-309,367-378`；`apps/api/src/cart/service.ts:250,298-315,387`；`apps/api/src/orders/service.ts:232,267,321,580-596,737-744`；`confirmationService.ts:289-319` |
| 内部语言字典/树遍历 | `src/real/internalLanguage.tsx:6-229`（EN→ZH）、`:231-332`（ZH→EN）、`:348-416`（`Localized`）、`:426-491`（Provider） |
| 对话框正例/反例 | 正：`src/components/ui/SideDrawer.tsx:114-206`、`src/real/components/InventoryRegistrationDialog.tsx:32-55,98-111`；反：`CartView.tsx:564-609`、`AdminCatalogView.tsx:519-571`、`AdminCustomersView.tsx:970-1086` |
| 上传不可键盘 | `src/real/views/AdminCatalogView.tsx:771-793`；`src/real/views/ImportView.tsx:120-132` |
| 搜索框无标签 | `CustomerCatalogView.tsx:243-252`；`AdminCatalogView.tsx:123-131`；`InventoryView.tsx:130-138`；`AdminCustomersView.tsx:540-548` |
| 选择控件无 ARIA | `CartView.tsx:473-488`；`ApprovalsView.tsx:236-247`；正例 `AdminCatalogView.tsx:136,145`、`InventoryView.tsx:109-110`、`ProductGallery.tsx:88,110` |
| 图标按钮/触控 | `AdminCatalogView.tsx:811-839`；`CustomerCatalogView.tsx:415,437,447`；`CartView.tsx:292,390,408,422`；`ImportView.tsx:136` |
| HelpTooltip 英文 a11y | `src/components/ui/HelpTooltip.tsx:64,110` |
| 对比度 token/用法 | `src/index.css:3-30`；`CustomerCatalogView.tsx:336-337,447`；`ProductGallery.tsx:124`；`CartView.tsx:556`；`OrdersView.tsx:922-923,1022`；`ImportView.tsx:204`；`RealSidebar.tsx:87`；`RealTopbar.tsx:49`；`text-slate-400` 例 `CustomerCatalogView.tsx:332,393,401`、`CartView.tsx:378,435`、`OrdersView.tsx:810,886,959,1429` |
| 内部原始枚举/空态 | `ApprovalsView.tsx:254-258,404`；`AdminCatalogView.tsx:192-196`；`InventoryView.tsx:229-235` |
| 内部登录/顶栏 | `RealTopbar.tsx:29,60-66,88`；`index.html:2` |
| 预览权限门 | `RealWorkspace.tsx:319` |
| 既有四语言 E2E | `tests/e2e-real/real-catalog.spec.ts:277-292`；`tests/e2e-real/real-orders.spec.ts:225-248`；`tests/e2e-real/real-admin-shell.spec.ts:35-110`；`tests/e2e-real/round2-admin.spec.ts:136+` |
| 现有截图证据 | `docs/ui-review/real-orders/customer-plan-accepted-real-mobile-390.png`（原始枚举/历史）；`docs/ui-review/real-admin-shell/customer-catalog-390.png`（客户移动壳）；`docs/ui-review/real-admin-shell/admin-products-1440.png`（内部壳） |
| 本次执行测试 | `npx vitest run tests/customerLanguage.test.ts` → 6 passed（2026-12-15，工作树 `6ee3c81`） |

---

*文档结束。本文档为设计/审计基线；实现偏差、权限键定稿、外部 gate 与后续 P03–P38 页面细节变更，按 §7.3 评审并回填本文与对应 PR/Backlog。*

