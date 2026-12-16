# 业务规则与验收追溯

M00 · 2026-12-15 · 主分支基线 `aa71e731e9cc975effeea222837635b93086df1b`。另列本地 P01、P01.1、P02、P02.1 候选改动。仅做源码核对，全部用例初始状态为待验。

[冻结原文](../v1-final-freeze/01_Frozen_Business_Rules.md)包含 89 条 Q 和 6 条 S。[验收原文](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md)包含 50 个组合和 5 个专项场景。每个 ID 可点击查看原文。P 号对应[任务表](../v1-final-freeze/05_Patch_Tracker.md)和[分支进度](../../DEVELOPMENT_STATUS.md)。[历史对照](LEGACY.md)另列 4B-05 与未决 3C 条款。

- 下表“基线索引”指向同页末尾的代码及测试，表示已有相关入口。横线表示未定位到该项的 Real 实现或专项测试。库存导入不能替代产品导入，预览和 Mock 不能证明真实交易。
- 状态表示 M00 时仍需工作的内容。后续验收须记录实现 SHA、测试 SHA、迁移、输入、预期、实际、环境、日志和失败或跳过原因，并将证据关联到对应 P、规则、AT。外部验收与本地自动化分别记录。唯一 Draft PR 待逐条核验后关联。
- AT01、AT15 等还覆盖继承规则，AT-UX-01 覆盖附加交互。任务对应关系为直接负责项，阶段回归还需覆盖下游引用和旧路径。

## 规则逐项核对


### R02 权限及业务边界

| 规则 | 冻结要求 | 任务 | 验收 | 基线索引 | M00 状态与待验证项 |
|---|---|---|---|---|---|
| [R02-Q01](../v1-final-freeze/01_Frozen_Business_Rules.md#L10) | 业务经理与业务管理员为同一角色。 | P10、P17 | AT02 | ROLE | 待补验 · 同一角色全单只读，拒绝默认销售写及核销 |
| [R02-Q02](../v1-final-freeze/01_Frozen_Business_Rules.md#L11) | 订单消息归当前负责客户的业务员，转交后旧负责人员不再接收。 | P10、P16、P33 | AT04、AT38、AT39 | OWNER | 待补验 · 转交时旧人员立即失去消息详情及异步投递资格 |
| [R02-Q03](../v1-final-freeze/01_Frozen_Business_Rules.md#L12) | 产品录入与发布权限独立授予。 | P05、P06、P10 | AT06、AT07、AT44 | CAT | 待补验 · 拆分录入、发布，旧路由和导入均核权 |
| [R02-Q04](../v1-final-freeze/01_Frozen_Business_Rules.md#L13) | 授权库存人员直接调整库存，无须逐次审批，必须记录日志。 | P07、P10 | AT10、AT44 | INV | 待补验 · 直接调整需独立授权和明细日志，禁改锁定 |
| [R02-Q05](../v1-final-freeze/01_Frozen_Business_Rules.md#L14) | 业务经理、最高管理员可直接停用和恢复客户账户。 | P10 | AT03、AT17、AT42 | COMPANY | 待补验 · 经理停用恢复，旧会话和旧授权不可复活 |
| [R02-Q06](../v1-final-freeze/01_Frozen_Business_Rules.md#L15) | 订单逻辑删除，原始数据及日志保留。 | P11、P35 | AT33、AT47 | ORDER | 待补验 · 受控逻辑删除保留关联事实和历史访问权限 |
| [R02-Q07](../v1-final-freeze/01_Frozen_Business_Rules.md#L16) | 业务经理默认无财务核销权，由最高管理员独立授予。 | P10、P18、P19、P23 | AT02、AT18、AT43 | ROLE | 待补验 · 独立授予及撤销核销权，导出不隐含核销 |
| [R02-Q08](../v1-final-freeze/01_Frozen_Business_Rules.md#L17) | 最高管理员可代替任何业务员操作，仍遵循状态约束，记录特权操作。 | P11、P15、P17 | AT02、AT05、AT13、AT15 | ACCESS | 待补验 · 特权操作记录实际操作者及原因，禁止代理采购确认 |
| [R02-S01](../v1-final-freeze/01_Frozen_Business_Rules.md#L18) | 财务核销完成后通知最高管理员，允许线下抽查。 | P16、P19、P21 | AT23、AT25 | NOTIFY | 待补验 · 结清必达最高管理员，未抽查仍可正常出库 |
| [R02-S02](../v1-final-freeze/01_Frozen_Business_Rules.md#L19) | 最高管理员消息中心分类展示。 | P16 | AT38 | NOTIFY | 待补验 · 分类、未读、倒序、已读和深链接重验权限 |

### R03 产品资料

| 规则 | 冻结要求 | 任务 | 验收 | 基线索引 | M00 状态与待验证项 |
|---|---|---|---|---|---|
| [R03-Q01](../v1-final-freeze/01_Frozen_Business_Rules.md#L24) | Excel 支持新增及更新，提交前预览差异。 | P05、P06 | AT06、AT07 | INV | 待补验 · 限库存模板。需另验产品新增更新、差异、版本、幂等和整批回滚 |
| [R03-Q02](../v1-final-freeze/01_Frozen_Business_Rules.md#L25) | 新导入产品为草稿，资料齐全后由有发布权限人员发布。既有已发布产品见 R09-Q07。 | P05、P06 | AT06、AT07 | CAT | 待补验 · 产品导入落草稿，不能夹带发布 |
| [R03-Q03](../v1-final-freeze/01_Frozen_Business_Rules.md#L26) | 产品包装及报关默认值，SKU 可独立覆盖。 | P03、P05、P25、P26 | AT06、AT28、AT29 | CAT | 待补验 · 包装报关按产品、SKU、出货快照覆盖，严禁反写 |
| [R03-Q04](../v1-final-freeze/01_Frozen_Business_Rules.md#L27) | 批量上传图片按文件名匹配款号/SKU，人工确认后绑定。 | P04、P06 | AT09 | MEDIA | 待补验 · 多图匹配、冲突与手动确认前不得绑定 |
| [R03-Q05](../v1-final-freeze/01_Frozen_Business_Rules.md#L28) | 价格编辑独立授权。无权人员不得借导入修改。 | P05、P06、P12 | AT06、AT07、AT44 | CAT | 待补验 · 无价格权限时编辑和批量导入都拒绝 |
| [R03-Q06](../v1-final-freeze/01_Frozen_Business_Rules.md#L29) | 发布至少有产品主图及每个可售颜色对应图。 | P04、P06 | AT07、AT09 | MEDIA | 待补验 · 每个可售色和主图均必需，删除替换并发仍成立 |
| [R03-Q07](../v1-final-freeze/01_Frozen_Business_Rules.md#L30) | 字段前后值及图片变更历史保留。 | P03、P04、P05、P06 | AT06、AT07、AT09 | CAT | 待补验 · 字段、图片版本与行为人可追溯，保留引用 |

### R04 商业规则

| 规则 | 冻结要求 | 任务 | 验收 | 基线索引 | M00 状态与待验证项 |
|---|---|---|---|---|---|
| [R04-Q01](../v1-final-freeze/01_Frozen_Business_Rules.md#L35) | 业务经理自由创建、编辑、停用客户等级。 | P13 | AT34 | TIER | 仅预览 · 经理创建编辑停用，真实数据权限与迁移 |
| [R04-Q02](../v1-final-freeze/01_Frozen_Business_Rules.md#L36) | 财务核销完成后自动重新计算并升级。 | P13、P19 | AT23、AT34 | — | 待实现 · 核销事务内采购台账与晋升一致，失败全回滚 |
| [R04-Q03](../v1-final-freeze/01_Frozen_Business_Rules.md#L37) | 保留获得的等级，仅按既有无采购降级规则降级。 | P13、P22 | AT34 | TIER | 仅预览 · 保级及无采购降级边界，详见 LEGACY-VERIFY |
| [R04-Q04](../v1-final-freeze/01_Frozen_Business_Rules.md#L38) | 客户显示等级、折扣及距离下一级采购额。 | P13、P23 | AT34、AT-I18N-01 | — | 待实现 · 客户仅看本企业等级、折扣及升级进度 |
| [R04-Q05](../v1-final-freeze/01_Frozen_Business_Rules.md#L39) | 线下采购业务员申请、业务经理核实审批后计入。 | P22 | AT34、AT35 | — | 待实现 · 归属业务员申请，经理核实，防凭证或平台单重复计入 |
| [R04-Q06](../v1-final-freeze/01_Frozen_Business_Rules.md#L40) | 最高管理员及业务经理默认有基础批发价编辑权。其他人员独立授权。 | P06、P12 | AT06、AT11、AT44 | CAT | 待补验 · 管理员与经理默认授权，其他人员显式授予 |
| [R04-Q07](../v1-final-freeze/01_Frozen_Business_Rules.md#L41) | 限时促销支持单价和折扣比例，统一换算为单价。 | P14、P15 | AT11、AT14 | MONEY | 待补验 · 两种促销换算、有效时段、非重叠、组合舍入 |
| [R04-Q08](../v1-final-freeze/01_Frozen_Business_Rules.md#L42) | SKU 可配置最低成交价，低于底价仅最高管理员批准。 | P12、P14、P15 | AT12、AT13、AT43 | PRICE | 待补验 · 自动低价阻断，人工低价仅最高管理员批准 |
| [R04-Q09](../v1-final-freeze/01_Frozen_Business_Rules.md#L43) | 促销过期保留原提交参考价，人工修改仍须审批。 | P14、P15 | AT13、AT14 | ORDER | 待补验 · 保留提交参考价，确认复核底价与例外 |
| [R04-Q10](../v1-final-freeze/01_Frozen_Business_Rules.md#L44) | 实际退款从有效采购额扣除，保留记录（仅扣实际对应采购金额，超付退回不冲减原采购）。 | P19、P20、P22 | AT20、AT24、AT34 | — | 待实现 · 仅商品实退冲减原采购，超付退回不冲减 |

### R05 财务

| 规则 | 冻结要求 | 任务 | 验收 | 基线索引 | M00 状态与待验证项 |
|---|---|---|---|---|---|
| [R05-Q01](../v1-final-freeze/01_Frozen_Business_Rules.md#L49) | 仅财务授权人员录入付款凭证。客户及未授权业务员不得录入。 | P10、P18 | AT18、AT21、AT44 | — | 待实现 · 凭证及附件双重授权，越权直调拒绝 |
| [R05-Q02](../v1-final-freeze/01_Frozen_Business_Rules.md#L50) | 一单多笔到账，累计满足整单结清条件才完成整单核销。全额结清前禁止发货。 | P18、P19、P24 | AT19、AT21、AT22、AT27 | — | 待实现 · 多笔累计、整单结清前禁止任何出库 |
| [R05-Q03](../v1-final-freeze/01_Frozen_Business_Rules.md#L51) | 银行手续费差额由业务经理审批、财务授权人员核销。 | P18、P19 | AT19、AT23 | — | 待实现 · 经理批准手续费，授权财务核销，不伪造实收 |
| [R05-Q04](../v1-final-freeze/01_Frozen_Business_Rules.md#L52) | 超额付款退回客户，保留退款记录，不形成余额账户。 | P19、P20 | AT20 | — | 待实现 · 超额单列应退，禁止余额、重复退及虚增业绩 |
| [R05-Q05](../v1-final-freeze/01_Frozen_Business_Rules.md#L53) | 退款由最高管理员审批，授权人员登记实际退款。 | P09、P20 | AT20、AT22、AT24、AT43 | — | 待实现 · 批准与执行拆分，实退凭证去重并绑定原收款 |
| [R05-Q06](../v1-final-freeze/01_Frozen_Business_Rules.md#L54) | 错误核销仅最高管理员批准冲销，原始记录保留。 | P09、P21 | AT24、AT43 | — | 待实现 · 最高管理员批准冲销，追加更正及原始流水保留 |
| [R05-Q07](../v1-final-freeze/01_Frozen_Business_Rules.md#L55) | 抽查独立于正常发货。 | P21、P24 | AT25 | — | 待实现 · 无异常时未抽查不拦发货 |
| [R05-Q08](../v1-final-freeze/01_Frozen_Business_Rules.md#L56) | 发现财务异常，未发货订单冻结，已发货进入异常队列。部分出库见 R09-Q15。 | P21、P24 | AT24、AT25、AT26 | — | 待实现 · 冻结与实际出库并发，已出库进入异常队列 |
| [R05-Q09](../v1-final-freeze/01_Frozen_Business_Rules.md#L57) | 客户查看本企业应付、已付、退款、付款记录，不显示内部核查信息。 | P23 | AT18、AT44、AT-I18N-01 | — | 待实现 · 本企业公开应付、到账、退款和付款记录脱敏 |
| [R05-Q10](../v1-final-freeze/01_Frozen_Business_Rules.md#L58) | 财务明细导出限最高管理员及独立授权财务人员。 | P10、P23 | AT36、AT44 | — | 待实现 · 独立财务导出授权、列过滤、范围及越权下载 |
| [R05-Q11](../v1-final-freeze/01_Frozen_Business_Rules.md#L59) | 财务授权业务员可核销自己客户，日志及最高管理员通知必需。 | P18、P19 | AT18、AT23、AT38 | — | 待实现 · 获授权业务员在本人范围执行，日志与最高管理员通知同事务 |

### R06 履约

| 规则 | 冻结要求 | 任务 | 验收 | 基线索引 | M00 状态与待验证项 |
|---|---|---|---|---|---|
| [R06-Q01](../v1-final-freeze/01_Frozen_Business_Rules.md#L64) | 业务员须独立发货权限才能实际出库及扣减库存。 | P10、P24 | AT25、AT26、AT44 | — | 待实现 · 发货授权及销售归属实时校验 |
| [R06-Q02](../v1-final-freeze/01_Frozen_Business_Rules.md#L65) | 各仓分别登记实际出库，全仓完成后整单标记已发货。 | P24、P27 | AT26、AT27 | STOCK | 待补验 · 分仓实际扣减及重试，全部完成才置已发货 |
| [R06-Q03](../v1-final-freeze/01_Frozen_Business_Rules.md#L66) | 支持整箱、尾箱、不同 SKU 混装。 | P25 | AT28 | — | 待实现 · 尾箱混装，箱内及整单数量、重量与体积 |
| [R06-Q04](../v1-final-freeze/01_Frozen_Business_Rules.md#L67) | 按运输方式设置出货必需单据。 | P26、P24 | AT29 | — | 待实现 · 运输方式配置及缺必要单据阻断 |
| [R06-Q05](../v1-final-freeze/01_Frozen_Business_Rules.md#L68) | 负责订单业务员可直接生成及出具 CI、PL。 | P26 | AT29、AT44 | — | 待实现 · 负责业务员生成出具 CI、PL，保持成交额 |
| [R06-Q06](../v1-final-freeze/01_Frozen_Business_Rules.md#L69) | 客户可下载 PI、CI、PL 及已公开物流单据。 | P26、P27 | AT29、AT44 | — | 待实现 · 本企业已公开 PI、CI、PL 和物流单据可下载，草稿拒绝 |
| [R06-Q07](../v1-final-freeze/01_Frozen_Business_Rules.md#L70) | 负责业务员人工更新物流，保留修改历史。 | P27 | AT30 | — | 待实现 · 人工物流更新按当前归属授权并保留版本 |
| [R06-Q08](../v1-final-freeze/01_Frozen_Business_Rules.md#L71) | 客户确认收货或业务员凭实际签收证据确认完成。 | P27 | AT30 | — | 待实现 · 客户签收或业务员真实证据，禁止超时自动完成 |
| [R06-Q09](../v1-final-freeze/01_Frozen_Business_Rules.md#L72) | 物流可编辑并留历史。出库、库存错误须异常更正。 | P27、P29 | AT30、AT31 | — | 待实现 · 物流编辑不能直接更改出库、库存或流水 |
| [R06-Q10](../v1-final-freeze/01_Frozen_Business_Rules.md#L73) | 整单核销后转履约锁定，不再按付款前预留期限处理。出货逾期提醒。 | P19、P24、P27 | AT23、AT26、AT27 | DEADLINE | 待补验 · 结清转换锁定，出货逾期提醒且不释放 |
| [R06-Q11](../v1-final-freeze/01_Frozen_Business_Rules.md#L74) | 最高管理员配置单据模板。业务经理维护业务默认资料。 | P26 | AT29、AT44 | — | 待实现 · 模板与业务默认值权限分开，正式版本不可覆盖 |
| [R06-Q12](../v1-final-freeze/01_Frozen_Business_Rules.md#L75) | V1 仅售后事件、退款、实际退货入库，不建设完整售后系统。 | P20、P28、P29 | AT24、AT31、AT32 | — | 待实现 · 售后、实退、实际入库独立触发，不自动补库存 |
| [R06-S01](../v1-final-freeze/01_Frozen_Business_Rules.md#L76) | 最高管理员售后监管界面，按 SKU 统计换货、退货及缺货补发数量。 | P28、P30 | AT32 | — | 待实现 · 最高管理员按 SKU、类型统计及下钻，不重复计数 |

### R07 经营管理

| 规则 | 冻结要求 | 任务 | 验收 | 基线索引 | M00 状态与待验证项 |
|---|---|---|---|---|---|
| [R07-Q01](../v1-final-freeze/01_Frozen_Business_Rules.md#L81) | 个人业绩实际核销后净采购金额，扣除相关退款。精确口径见 R09-Q11/Q12。 | P19、P22、P31 | AT19、AT23、AT35 | — | 待实现 · 仅已整单结清的净货款、核准线下款与相关实退计入 |
| [R07-Q02](../v1-final-freeze/01_Frozen_Business_Rules.md#L82) | 历史业绩保留原业务员，新订单归当前负责业务员。 | P10、P19、P22、P31 | AT04、AT35 | OWNER | 待补验 · 保留历史原归属，转交后新单归新人员 |
| [R07-Q03](../v1-final-freeze/01_Frozen_Business_Rules.md#L83) | 业务员可查看团队排名，不可查看他人的客户与订单明细。 | P30、P31 | AT35、AT44 | — | 待实现 · 团队排名不可钻取他人客户及订单 |
| [R07-Q04](../v1-final-freeze/01_Frozen_Business_Rules.md#L84) | 业务经理设个人月度、季度及年度销售目标。 | P31 | AT36 | — | 待实现 · 月、季、年目标，未设置与零分母 |
| [R07-Q05](../v1-final-freeze/01_Frozen_Business_Rules.md#L85) | 仅经营指标及导出，暂不计算工资提成。 | P30、P31 | AT35、AT36 | — | 待实现 · 经营口径、可追溯导出，排除工资提成 |
| [R07-Q06](../v1-final-freeze/01_Frozen_Business_Rules.md#L86) | 最高管理员看全部售后。经理看经营相关售后。业务员仅负责客户。 | P28、P30 | AT32、AT44 | — | 待实现 · 售后权限按三类内部角色分别验证 |
| [R07-Q07](../v1-final-freeze/01_Frozen_Business_Rules.md#L87) | 业务员登记售后、经理确认责任，财务及库存仍独立授权。 | P28、P29 | AT31、AT32 | — | 待实现 · 业务员登记、经理认定、库存和财务各自授权 |
| [R07-Q08](../v1-final-freeze/01_Frozen_Business_Rules.md#L88) | 经理配置客户活跃/沉睡阈值，自动分类。 | P30、P31 | AT36 | — | 待实现 · 经理阈值、无采购新客区分、分类不影响等级 |
| [R07-Q09](../v1-final-freeze/01_Frozen_Business_Rules.md#L89) | 经理配置业务默认时限，订单可维护承诺出货日期。 | P24、P27、P30 | AT27、AT36 | — | 待实现 · 经理时限与订单承诺日，跨时区出货逾期提醒 |
| [R07-Q10](../v1-final-freeze/01_Frozen_Business_Rules.md#L90) | 最高管理员/经理导出授权范围经营数据，业务员仅本人业务数据。 | P30、P31 | AT36、AT44 | — | 待实现 · 权限先于聚合，经营导出不可混入限制明细 |
| [R07-Q11](../v1-final-freeze/01_Frozen_Business_Rules.md#L91) | 经理配置销售、库存、客户、履约阈值。最高管理员配置财务、安全阈值。 | P30、P34、P35 | AT36、AT40、AT44 | — | 待实现 · 业务阈值与财务安全阈值分权，修改审计 |
| [R07-Q12](../v1-final-freeze/01_Frozen_Business_Rules.md#L92) | 客户跟进、下次联系提醒、内部/客户可见备注及修改历史。 | P16、P31 | AT37、AT38、AT44 | — | 待实现 · 备注可见性、历史、下次联系提醒及转交隔离 |

### R08 安全与上线

| 规则 | 冻结要求 | 任务 | 验收 | 基线索引 | M00 状态与待验证项 |
|---|---|---|---|---|---|
| [R08-Q01](../v1-final-freeze/01_Frozen_Business_Rules.md#L97) | 全部内部人员强制 2FA，客户自愿。 | P09 | AT41、AT42、AT-AUTH-01 | AUTH | 待补验 · 未绑定或未验证的内部账户只能走认证，客户自愿 |
| [R08-Q02](../v1-final-freeze/01_Frozen_Business_Rules.md#L98) | 首登提醒改密但允许跳过。跳过后账户级持久化，后续仅账户设置提醒，实际改密成功后取消。启用 2FA 最低12位，未开启最低15位。拒绝弱密码。内部强制2FA不因跳过改密而放宽。 | P02.1、P09 | AT03、AT41、AT42、AT-AUTH-01 | REMINDER | 待补验 · 可跳过且跨设备记忆，独立校验 12/15 位、弱密码、2FA |
| [R08-Q03](../v1-final-freeze/01_Frozen_Business_Rules.md#L99) | 内部 idle 30分钟、absolute 12小时。客户 idle 24小时、absolute 30天。 | P09 | AT42 | SESSION | 待补验 · 内部 30m/12h，客户 24h/30d，轮询不续期 |
| [R08-Q04](../v1-final-freeze/01_Frozen_Business_Rules.md#L100) | 财务冲销、退款、底价修改、权限变更、管理员删除等高风险操作再次认证。 | P09、P10、P11、P12、P20、P21 | AT12、AT33、AT43 | — | 待实现 · 绑定操作、账户、时效的再次认证及防重放 |
| [R08-Q05](../v1-final-freeze/01_Frozen_Business_Rules.md#L101) | 一次性恢复码。普通内部账户由最高管理员核实身份后重置。 | P09、P10 | AT41、AT42 | — | 待实现 · 一次性恢复码并发消费，内部重置验证身份并撤销会话 |
| [R08-Q06](../v1-final-freeze/01_Frozen_Business_Rules.md#L102) | 每日完整备份、数据库小时级恢复、异地加密及升级前备份。 | P36、P37 | AT46 | BACKUP | 待补验 · 每日完整备份、异地加密、小时级恢复及升级前备份演练 |
| [R08-Q07](../v1-final-freeze/01_Frozen_Business_Rules.md#L103) | 普通审计日志在线365天后加密归档。关键业务证据单独保留。 | P35、P36 | AT47 | AUDIT | 待补验 · 普通审计 365 日后加密归档，关键证据单独保留 |
| [R08-Q08](../v1-final-freeze/01_Frozen_Business_Rules.md#L104) | 最高管理员批准重大维护、恢复。受控运维及维护模式执行。 | P35、P36、P37、P40 | AT46、AT50 | BACKUP | 待补验 · 最高管理员批准重大维护及恢复，限制写入并验证后解除 |
| [R08-Q09](../v1-final-freeze/01_Frozen_Business_Rules.md#L105) | CI 构建测试。Owner 验收批准后手动部署。 | P37、P39、P40 | AT45、AT49、AT50 | CI | 待补验 · 构建验证及手动批准，禁止自动发布 |
| [R08-Q10](../v1-final-freeze/01_Frozen_Business_Rules.md#L106) | Ubuntu 24.04 LTS / 2 vCPU / 4 GB RAM 起步，按压力测试扩容。 | P37、P38 | AT45、AT48 | OPS | 待补验 · 目标平台规格、实测容量及扩容判断 |
| [R08-Q11](../v1-final-freeze/01_Frozen_Business_Rules.md#L107) | 严重系统异常：站内、邮件、企业微信。 | P16、P33、P34 | AT38、AT40 | — | 待实现 · 站内、邮件和企业微信独立告警及外部探活 |
| [R08-Q12](../v1-final-freeze/01_Frozen_Business_Rules.md#L108) | 内部验收→少量真实客户试运行→全面开放。 | P39、P40 | AT49、AT50 | — | 待实现 · 内部验收后经正式批准试运行，再核准全面开放 |
| [R08-Q13](../v1-final-freeze/01_Frozen_Business_Rules.md#L109) | 关键业务数据逻辑删除/归档。法定及隐私删除独立受控流程。 | P11、P35 | AT33、AT47 | AUDIT | 待补验 · 业务逻辑删除、关键证据保留与隐私删除流程分开 |
| [R08-Q14](../v1-final-freeze/01_Frozen_Business_Rules.md#L110) | 每月安全及备份检查。每季度独立恢复演练。 | P36、P40 | AT46、AT50 | BACKUP | 待补验 · 月度安全备份检查，季度独立恢复演练 |
| [R08-S01](../v1-final-freeze/01_Frozen_Business_Rules.md#L111) | 最高管理员可通过企业微信 WebSocket 接收系统异常告警。 | P34 | AT40 | — | 待实现 · 企业微信 WebSocket 最高管理员告警，心跳、重连、回执和故障 |

### R09 最终冻结

| 规则 | 冻结要求 | 任务 | 验收 | 基线索引 | M00 状态与待验证项 |
|---|---|---|---|---|---|
| [R09-Q01](../v1-final-freeze/01_Frozen_Business_Rules.md#L116) | 超期但未到312小时硬上限可由经理批准延期。在原截止时间累加，新期限严格晚于当前时间。 | P15、P16、P17 | AT16 | DEADLINE | 待回归 · 旧期限叠加、严格晚于数据库当前时间、312 小时硬上限及去重 |
| [R09-Q02](../v1-final-freeze/01_Frozen_Business_Rules.md#L117) | 同一企业可授权多个独立采购确认账户，分别授予撤销。 | P11、P15、P17 | AT05 | BUYER | 待回归 · 多账户独立授权与撤销后重授、确认并发 |
| [R09-Q03](../v1-final-freeze/01_Frozen_Business_Rules.md#L118) | 产品、品牌或客户有已确认订单仍可停用。阻止新增交易，保留锁定及历史，通过受控后台完成既有履约。 | P07、P10、P11、P24 | AT17 | IMPACT | 待补验 · 停用保留历史和锁定，拒绝新增且仅后台受控履约 |
| [R09-Q04](../v1-final-freeze/01_Frozen_Business_Rules.md#L119) | 业务经理可设置及修改 SKU 底价，最高管理员必须收到通知。仍需 R08 再次认证。 | P09、P12 | AT12、AT38、AT43 | — | 待实现 · 经理修改底价需再次认证和最高管理员通知，禁改历史 |
| [R09-Q05](../v1-final-freeze/01_Frozen_Business_Rules.md#L120) | 自动等级/促销低于底价阻止策略生效。最高管理员可批准限定范围、期限的例外。确认订单再次校验。 | P12、P13、P14、P15 | AT11、AT12、AT14 | PRICE | 待补验 · 定价预检及确认复验，限范围限期例外 |
| [R09-Q06](../v1-final-freeze/01_Frozen_Business_Rules.md#L121) | 停用等级前指定替代等级，保留迁移记录。 | P13 | AT34 | — | 待实现 · 停用前指定替代级并记录迁移，历史成交不变 |
| [R09-Q07](../v1-final-freeze/01_Frozen_Business_Rules.md#L122) | 已发布产品 Excel 更新保留发布状态，不满足发布条件拒绝更新，禁止绕过发布权限。 | P05、P06 | AT06、AT07 | CAT | 待补验 · 已发布导入后仍满足发布条件，否则整批拒绝 |
| [R09-Q08](../v1-final-freeze/01_Frozen_Business_Rules.md#L123) | 部分到账超期或取消请求时保持库存锁定。补款及异常恢复，或最高管理员批准退款、确认实际退款且未出库后取消释放。 | P18、P19、P20、P21、P24 | AT22、AT24 | RELEASE | 待补验 · 部分到账保护、实际退款、未出库与经理批准缺一不可 |
| [R09-Q09](../v1-final-freeze/01_Frozen_Business_Rules.md#L124) | 实际盘点少于锁定时记录差异，冻结相关 SKU 新增销售，保留锁定。经理协调补货或授权订单处理。 | P07、P15、P17 | AT10、AT15 | INV | 待补验 · 低于锁定的盘点单独留证，冻结新增销售且锁定不减 |
| [R09-Q10](../v1-final-freeze/01_Frozen_Business_Rules.md#L125) | 出库及售后库存更正由业务经理审批、独立授权库存人员执行，通知最高管理员。 | P29 | AT31、AT38、AT44 | — | 待实现 · 经理审批、独立库存授权执行、最高管理员通知 |
| [R09-Q11](../v1-final-freeze/01_Frozen_Business_Rules.md#L126) | 个人业绩仅计实际净到账货款，不含批准手续费。已审批线下采购计入原归属业务员。 | P19、P22、P31 | AT19、AT35 | — | 待实现 · 手续费、超付、非货品款排除，线下采购归原业务员 |
| [R09-Q12](../v1-final-freeze/01_Frozen_Business_Rules.md#L127) | 跨月退款当期扣减原归属业务员业绩。客户有效采购额关联原采购记录及滚动周期，防止重复扣减。 | P20、P22、P31 | AT24、AT34、AT35 | — | 待实现 · 实退当期冲减原归属业绩，采购按原记录滚动窗口去重 |
| [R09-Q13](../v1-final-freeze/01_Frozen_Business_Rules.md#L128) | 普通内部通知站内，客户关键节点邮件。内部群通知范围由 R09-S01 补充修订。 | P16、P33 | AT38、AT39 | NOTIFY | 待补验 · 客户关键邮件与内部站内事件独立，失败可重试 |
| [R09-Q14](../v1-final-freeze/01_Frozen_Business_Rules.md#L129) | 最高管理员 2FA 及恢复码全丢失时通过预配置受控服务器恢复、验证身份、撤销旧会话、审计。 | P09、P35 | AT41、AT42 | — | 待实现 · 预配置受控服务器恢复，身份核实、撤销、重绑及审计通知 |
| [R09-Q15](../v1-final-freeze/01_Frozen_Business_Rules.md#L130) | 部分仓库已出库时发生严重财务异常，冻结剩余出库，保留真实出库事实，由最高管理员解决或走专门售后。 | P21、P24、P29 | AT24、AT25、AT26 | — | 待实现 · 部分出库冻结余仓，保留实物记录并由最高管理员处理 |
| [R09-S01](../v1-final-freeze/01_Frozen_Business_Rules.md#L131) | 允许 Webhook 日常业务通知同步站内事件，例如新订单推送企业微信群并 @ 当前负责业务员。WebSocket 仍用于系统异常。群内非私密，普通群仅发送最小摘要和鉴权链接，禁止泄露受限客户信息。 | P16、P33 | AT04、AT38、AT39 | OWNER | 待补验 · Webhook 最小群摘要，只触达当前负责人，缺映射不发 |
| [R09-S02](../v1-final-freeze/01_Frozen_Business_Rules.md#L133) | 客户界面支持 English、简体中文、西班牙语、法语，无法翻译时以英文为主。详见主规范国际化章节。 | P02.2、P08、P13、P16、P23、P27、P28、P32、P39 | AT-I18N-01、AT-I18N-02、AT-I18N-03 | PREVIEW | 待补验 · 四语言覆盖所有客户界面，英文回退，账户与预览偏好隔离 |

## 验收逐项核对

预期按 ID 指向的完整原文执行。范围摘要只用于查找。外部项可先跑本地测试，实际投递、真实设备、目标服务器、异地恢复及真实客户试运行均须独立证据。

| 验收 | 主要任务 | 基线索引 | 场景检索 | M00 结果 |
|---|---|---|---|---|
| [AT01](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L29) | P01.1、P15、P17 | ORDER | 共享、跨企业、提交前后预留量及新旧单号 | 未执行 |
| [AT02](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L30) | P10、P11、P17、P18 | ROLE、ACCESS | 经理读全单、无默认写及核销权，特权原因和禁止代接受 | 未执行 |
| [AT03](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L31) | P02.1、P09、P10 | COMPANY、REMINDER | 申请拒绝重提、初始密码交付、跳过与经理防提权 | 未执行 |
| [AT04](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L32) | P10、P16、P23、P26、P31、P33 | OWNER | 转交事务、旧链接、导出、附件和历史业绩 | 未执行 |
| [AT05](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L33) | P11、P15、P17 | BUYER | 同企业多买方，撤销确认双向竞态与重授 | 未执行 |
| [AT06](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L34) | P03、P05、P06 | CAT、INV | 产品导入差异、列错误、权限、版本、幂等及回滚 | 未执行 |
| [AT07](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L35) | P04、P05、P06 | CAT、MEDIA | 草稿、发布保留、主图与各色图片及历史快照 | 未执行 |
| [AT08](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L36) | P01、P02、P08 | GALLERY、PREVIEW | 平板及真实触屏、键盘、减少动效、滚动与预览零写入 | 未执行 |
| [AT09](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L37) | P04、P06 | MEDIA | 拖放、粘贴、批量歧义、确认、文件限制及历史 | 未执行 |
| [AT10](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L38) | P07、P15 | INV | 库存实际值、锁定、盘亏记录、冻结与通知 | 未执行 |
| [AT11](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L39) | P12、P13、P14、P15 | MONEY | 统一价格、有效时间、叠加、舍入和历史不可变 | 未执行 · LEGACY-VERIFY |
| [AT12](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L40) | P09、P12、P14、P15 | PRICE | 经理底价修改、再次认证、限域限时低价例外复验 | 未执行 · LEGACY-VERIFY |
| [AT13](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L41) | P15、P17 | PRICE | 双向改价审批、数量改动与接受失效 | 未执行 |
| [AT14](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L42) | P14、P15 | ORDER、PRICE | 促销到期与底价变化，重审不改提交报价 | 未执行 |
| [AT15](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L43) | P07、P15、P17 | STOCK、BUYER、ACCESS | 多仓原子性、价格伪造、授权、并发及回滚 | 未执行 |
| [AT16](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L44) | P15、P16、P17 | DEADLINE | 72+240、旧期限累加、严格晚于数据库时间、重复提醒 | 未执行 |
| [AT17](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L45) | P07、P10、P11、P24 | IMPACT、COMPANY | 停用阻止新增，保留锁定并受控履约 | 未执行 |
| [AT18](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L46) | P10、P18、P19、P23 | — | 凭证直调拒绝与客户付款范围 | 未执行 |
| [AT19](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L47) | P18、P19、P22 | — | 6000+3975+批准手续费25，净业绩9975，禁止重复 | 未执行 |
| [AT20](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L48) | P19、P20、P24 | — | 超收200单列，实退批准，出货门禁待核验 | 未执行 · LEGACY-VERIFY |
| [AT21](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L49) | P18 | — | 银行流水唯一性、币种、凭证和同键异参 | 未执行 |
| [AT22](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L50) | P18、P19、P20、P21、P24 | RELEASE | 部分到账超期、恢复或实退后受控取消 | 未执行 · LEGACY-VERIFY |
| [AT23](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L51) | P16、P19、P22 | NOTIFY | 结清到 outbox 故障回滚，外部渠道失败隔离 | 未执行 |
| [AT24](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L52) | P20、P21、P22、P24 | — | 冲销、实退及重复执行，冻结余仓 | 未执行 |
| [AT25](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L53) | P21、P24 | — | 抽查不阻发运，异常冻结与出库串行 | 未执行 |
| [AT26](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L54) | P21、P24 | STOCK | A200/B100、同仓重试、冻结余仓和整单状态 | 未执行 |
| [AT27](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L55) | P19、P24、P27 | DEADLINE | 结清后锁定与承诺日提醒，不释放 | 未执行 |
| [AT28](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L56) | P03、P25 | — | 覆盖优先级、尾箱混装、实际毛净重与 CBM | 未执行 |
| [AT29](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L57) | P24、P26 | — | 运输必需单据、不可变版本、金额及客户授权下载 | 未执行 |
| [AT30](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L58) | P27 | — | 物流变更历史与签收凭证 | 未执行 |
| [AT31](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L59) | P20、P28、P29 | — | 退货实收、补发实扣、责任和更正审批 | 未执行 |
| [AT32](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L60) | P28、P30 | — | SKU 售后分组去重、数量及下钻数据范围 | 未执行 |
| [AT33](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L61) | P09、P11、P35 | ORDER、AUDIT | 删除审批、特权与归档、关键证据保留 | 未执行 |
| [AT34](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L62) | P13、P19、P20、P22 | TIER | 购额有效窗口、保护、迁移、线下与退款 | 未执行 · LEGACY-VERIFY |
| [AT35](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L63) | P19、P20、P22、P31 | OWNER | 净业绩、跨月原归属、同事明细隔离 | 未执行 |
| [AT36](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L64) | P23、P30、P31 | — | 目标及指标口径、历史不足、经营与财务导出 | 未执行 |
| [AT37](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L65) | P08、P16、P31、P32 | DRAWER、ORDER | 内部待办、深链接、备注可见性、复购重验 | 未执行 |
| [AT38](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L66) | P10、P16、P19、P31、P33 | OWNER、NOTIFY | 分类、已读、深链接、转交与关键邮件 | 未执行 · 含外部验收 |
| [AT39](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L67) | P16、P33 | OWNER | 安全群映射、最小摘要、密钥轮换、禁止无映射群发 | 未执行 · 含外部验收 |
| [AT40](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L68) | P33、P34 | — | 真租户 WebSocket、告警渠道隔离与独立外部探活 | 未执行 · 含外部验收 |
| [AT41](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L69) | P02.1、P09 | AUTH、REMINDER | TOTP 重放、恢复码双花、限流、跳过不绕过 2FA | 未执行 |
| [AT42](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L70) | P09、P10、P35 | SESSION | 会话期限、轮询、重置与受控管理员恢复 | 未执行 |
| [AT43](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L71) | P09、P10、P11、P12、P20、P21 | — | 高风险操作再次认证、防错配和重放 | 未执行 |
| [AT44](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L72) | P04、P06、P09、P10、P17、P23、P26、P33、P35 | AUTH、ACCESS、AUDIT、MEDIA | 跨租户、授权、文件及导出、输入安全、数据库最小权限 | 未执行 |
| [AT45](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L73) | P37、P39 | OPS | 生产 Real、缺配置拒启、HTTPS、Cookie 与内网隔离 | 未执行 · 含外部验收 |
| [AT46](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L74) | P36、P37、P40 | BACKUP | 异地加密恢复，订单库存媒体一致性与升级演练 | 未执行 · 含外部验收 |
| [AT47](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L75) | P11、P35、P36 | AUDIT | 365 天归档检索、关键证据和隐私流程 | 未执行 |
| [AT48](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L76) | P38 | — | 目标硬件真实规模、并发及资源指标 | 未执行 · 含外部验收 |
| [AT49](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L77) | P08、P17、P29、P37、P39 | CI | 按提交复跑全部 CI、Real 浏览器及 Safari/Chrome 真机 | 未执行 · 含外部验收 |
| [AT50](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L78) | P39、P40 | — | Owner 样本验收、试运行授权、对账、应急预案和生产审批 | 未执行 · 含外部验收 |
| [AT-UX-01](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L86) | P01.1 | BADGE | 变更同 SKU、新增移除和 Logo 回列表时状态保留 | 未执行 |
| [AT-AUTH-01](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L87) | P02.1、P09 | REMINDER、SESSION | 跨设备与设置提醒、旧会话撤销、内部 2FA | 未执行 |
| [AT-I18N-01](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L88) | P02.2、P08、P13、P16、P23、P27、P28、P32、P39 | — | 页面、错误、空态与业务翻译缺失的英文回退 | 未执行 |
| [AT-I18N-02](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L89) | P02.2、P39 | PREVIEW | 切换时状态保留，刷新重登、账户隔离与只读预览 | 未执行 |
| [AT-I18N-03](../v1-final-freeze/03_Roadmap_Acceptance_Runbook.md#L90) | P02.2、P26、P39 | MONEY | USD、标识、时区及正式单据不变，长文布局和无障碍 | 未执行 · 含外部验收 |

## 基线代码与测试索引

后端代码相对 `apps/api/src/`，迁移在 `apps/api/migrations/`。裸测试名对应 `apps/api/tests/integration/<名称>.test.ts`，U/ 对应 `apps/api/tests/unit/<名称>.test.ts`，E/ 对应 `tests/e2e-real/<名称>.spec.ts`。括号为测试名片段。其余带仓库路径的文件按原路径定位。

| 索引 | 代码或脚本 | 相关测试入口 | 基线边界 |
|---|---|---|---|
| ROLE | apps/api/migrations/007_order_confirmation.sql，auth/session.ts 的 loadInternalAccess | authRbac、orderConfirmation | 经理仅新增四项订单权限，未获 sales.read_all |
| OWNER | companies/service.ts 的 setSalesAssignment，orders/service.ts、orders/notifications.ts | cartOrders（current company assignment、in-flight outbox） | 现有归属及旧待发通知取消，不覆盖新渠道 |
| CAT | catalog/routes.ts、catalog/service.ts 的 createProduct、updateSku、setProductPublished | catalogInventory（publish、discontinuations） | 仍以 catalog.manage 管理多个入口 |
| INV | inventory/service.ts 的 registerInventory、adjustInventory、previewImport、commitImport | catalogInventory、inventoryImportP1、E/warehouse-registration | 库存调整、导入和并发，非产品导入或盘亏处理 |
| COMPANY | companies/service.ts 的 createCompany、createSecondaryAccount、setCompanyStatus、setCustomerStatus、setBrandGrant | authRbac、passwordConcurrency、E/real-customers | 已有账户和停用，未见申请流程 |
| ORDER | cart/service.ts、orders/service.ts 的 submitOrder、orders/dto.ts | cartOrders、orderNumberCompatibility、orderConfirmation、E/real-orders | 共享、版本、订单快照及新旧编号，取消不等于删除 |
| ACCESS | orders/access.ts 的 assertCurrentSession、lockOrderForCurrentSalesWrite、lockOrderForConfirmation | orderConfirmation（re-validates sales.write、cross-company） | 需保留所有权和实时授权检查，未提供特权代操作 |
| NOTIFY | orders/notifications.ts 的 queueOrderNotifications、queueBusinessAdminNotifications | cartOrders、orderConfirmation（internal release reasons） | 仅订单事件记录，未见分类铃铛或渠道发送 |
| MEDIA | media/storage.ts 的 validateImageBuffer，catalog/service.ts 的 uploadProductImage、setPrimaryImage、removeProductImage、getMediaForAuth | U/mediaStorage、catalogInventory、E/real-catalog | 现有上传、鉴权、主图、排序及软删除 |
| TIER | src/data/tierModel.ts、src/real/views/TierPreviewView.tsx | tests/round2Ui.test.tsx、E/round2-admin | 只作预览对照，无真实等级和促销实现 |
| MONEY | orders/validation.ts 的 validateOrderQuantity、multiplyCents、sumCents，config/env.ts | U/ordersValidation、U/env、orderConfirmation | USD 分、SKU 数量、时区、订单号，未覆盖商业策略 |
| PRICE | orders/planValidation.ts 的 priceFingerprint，orders/planService.ts 的 saveSalesPlan、decidePriceApproval、decidePlanAcceptance | U/orderPlanValidation、orderConfirmation、E/real-order-confirmation | 人工改价指纹与授权接受，未覆盖底价 |
| BUYER | orders/authorizationService.ts 的 grantBuyerAuthorization、revokeBuyerAuthorization，orders/planService.ts，迁移 007 | orderConfirmation（revocation、re-granting）、E/real-order-confirmation | 独立授权及接受证据 |
| STOCK | orders/confirmationService.ts 的 confirmOrder，迁移 007 的 aoking_reserve_inventory | orderConfirmation（two warehouses、last stock row、allocations） | 确认原子预留，未实际出库 |
| DEADLINE | orders/reservationService.ts 的 decideReservationExtension、runExpiryScan，orders/validation.ts | orderConfirmation（expires once、72h、reminder） | 付款前延期与到期扫描，无履约锁定 |
| RELEASE | orders/reservationService.ts 的 requestOrderRelease、decideOrderRelease，迁移 007 的 aoking_release_inventory | orderConfirmation（unpaid/not-shipped、releases both warehouses） | 人工核实未付款未出库，须接入真实账本 |
| IMPACT | orders/impact.ts 的 recordConfirmedReservationImpact、assertWarehouseHasNoActiveReservations、enforcePendingOrderImpact | cartOrders、orderConfirmation（company/brand destructive actions） | 保留已确认预留，未证明停用后履约 |
| AUTH | auth/service.ts、auth/password.ts、auth/loginAttempts.ts、http/csrf.ts | authRbac、passwordConcurrency | 原密码、限流、会话撤销和 CSRF，缺 2FA |
| SESSION | auth/session.ts 的 createSession、findSession，config/env.ts | authRbac（2h internal idle）、passwordConcurrency | 旧内部默认 2 小时，查询续期未区分轮询 |
| BACKUP | scripts/db-backup.sh、scripts/db-restore.sh、scripts/media-restore.sh | scripts/test-media-restore.sh、scripts/verify-compose.sh | 旧备份、隔离及媒体测试入口，未验证小时级与异地恢复 |
| AUDIT | audit/audit.ts 的 writeAudit、listAuditLogs，db/provision-runtime-role.ts | authRbac、orderConfirmation（runtime role）、passwordConcurrency | 追加及最小权限基础，未覆盖 365 天归档 |
| CI | .github/workflows/ci.yml、scripts/real-auth-e2e.sh | 现有 CI 四组作业、U/testDatabaseSafety | 仅流程入口，需核对目标 SHA 的真实结论 |
| OPS | docker-compose.yml、Dockerfile.web、deploy/Caddyfile.production.example、src/App.tsx | U/env、scripts/verify-compose.sh、scripts/test-smoke-isolation.sh | 旧配置会选择 Mock，不能作生产启动证明 |
| GALLERY | 历史 P01 的 src/real/views/CustomerCatalogView.tsx、src/real/views/ProductGallery.tsx | E/real-catalog、E/real-orders | 桌面及移动布局、轮播、订购抽屉的补丁候选 |
| BADGE | 历史 P01.1 的 src/utils/cartCount.ts、src/components/BrandLockup.tsx、src/real/RealWorkspace.tsx | tests/round2Ui.test.tsx、E/real-orders、E/real-catalog | SKU 行数和 Logo 导航的补丁候选 |
| PREVIEW | 历史 P02 的 catalog/service.ts 的 getCataloguePreview，src/real/views/CataloguePreviewView.tsx | catalogInventory（previews the selected active company）、E/real-catalog | 仅客户只读预览，未证明语言或等级价格 |
| REMINDER | 历史 P02.1 的 auth/service.ts 的 dismissPasswordReminder，src/auth/RealAuthGate.tsx、src/real/views/AccountSettingsView.tsx、迁移 008 | authRbac（dismissal）、passwordConcurrency、E/real-catalog | 可跳过提醒的补丁候选，密码政策和 2FA 要另验 |
| DRAWER | src/real/views/OrdersView.tsx、src/real/views/ApprovalsView.tsx | tests/ordersDrawer.test.tsx、E/real-order-confirmation | 已有抽屉行为，未验证统一深链接和新增业务段 |
