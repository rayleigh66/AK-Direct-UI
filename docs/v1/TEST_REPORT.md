# 本地验证报告

## M00 基线 aa71e73

macOS，Node 22.22.3，npm 10.9.8，PostgreSQL 16.4。npm ci 按锁文件安装 261 包。npm run lint、api:lint、build、verify:assets、api:build 通过，api:test 30/30。npm test 首轮 180/181，pricingIntegrity.test.tsx 的活动价格校验使用当前日期，超过样例截止日后不再触发异常，需固定样例时点并增加过期边界断言。该用例针对演示逻辑。

隔离集成 npm run api:test:db 8 个文件 138/138 通过。独立 Real 构建与启动、scripts/real-auth-e2e.sh 22 通过，9 跳过（桌面与移动专用用例由项目条件互斥，admin-shell 3、customers 5、round2 1），0 失败。测试账户仅为本次隔离生成。可复查 scripts/real-auth-e2e.sh、playwright.real.config.ts 与对应 spec。无真实设备结论。

修复 f3a745c 后 npm test 182/182。补充四个边界日期，使用样例有效期内的固定时点保留原非法单价断言。

## 4B-06 历史补丁首轮 562397d

- 同基线环境。npm run lint、api:lint、build、verify:assets、api:build 全通过，api:test 30/30，npm test 182/182。
- 隔离测试数据从 007 pg_dump 自定义格式导出并经 pg_restore -l 读取目录。Real 上升级到 008，ready 正常，独立 Docker Real Playwright 22 通过、9 条按 viewport 条件跳过。覆盖 P01 列数、筛选、图片和订购抽屉，P01.1 角标与 Logo，P02 只读预览，P02.1 跳过、刷新、重登和设置改密。详见 real-catalog.spec.ts、real-orders.spec.ts。未进行生产恢复或真实设备验收。
- npm run api:test:db 138 通过、2 失败。passwordConcurrency.test.ts 的客户和内部用例仍要求初始密码访问 /api/companies 必须 403，实际为 200。R08-Q02 明确允许按权限访问，修正过时断言并新增越权 403、双会话并发跳过仅一次审计、无 CSRF 拒绝、密码哈希不变和改密后标记验证。

## 4B-06 修复回归 74ad58c

同一环境重新执行前述 7 项 npm 检查均通过（单测 182/182，API 单测子集 30/30）。PG 8 文件 141/141，0 跳过。Docker Real 更新重启并复用合成数据，22 通过、同上 9 条按视口跳过，0 失败。未使用默认项目或 8087。

| 任务 | 输入和实际结果 | 边界 |
|---|---|---|
| P01 · AT08 | 6e5f8b2 在 real-catalog.spec.ts 增加 768 三列、放大、Esc 及焦点返回、移动触摸事件，保留 1440/1200/390、轮播、选色、下单、筛选和返回测试，通过 | Chromium 触摸模拟，待真机及减动效补验 |
| P01.1 · AT-UX-01 | real-catalog、real-orders、round2Ui 校验 SKU 行与 PCS、Logo 导航，测试通过 | 仍须后续客户界面回归 |
| P02 · U08、AT17、AT44 | 74ad58c 增加 preview、筛选及图片请求实时授权检查；catalogInventory.test.ts 验证两企业投影、无权角色、禁用品牌与购物车限制，通过 | P10 专用授权及 P13–15 价格未完成 |
| P02.1 · AT-AUTH-01 | f7ed4b7 改密并发、跨会话提醒审计，authRbac.test.ts 与 Real 重新登录、旧会话失效，均通过 | 内部强制 2FA、密码与 idle 策略待 P09，组合验收未关闭 |

UAT 工具初验基于 562397d 加 scripts/v1，构建指纹 b5e6e1937b1dc40f57e1，隔离项目 aoking-direct-v1-uat-check-12afaa0c。python3 -B scripts/v1/test_uat.py 5/5、追加 --docker 退出 0。测试 8088、Real、001–008 校验、独立 Cookie、CSRF、一次开户、真实登录、提醒跳过、重启后保持、拒绝二次开户。测试容器已停止，卷保留。此结果不包含后续提交。
