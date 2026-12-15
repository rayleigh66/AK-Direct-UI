# 本地验证报告

## M00 基线 aa71e73

macOS，Node 22.22.3，npm 10.9.8，PostgreSQL 16.4。npm ci 按锁文件安装 261 包。npm run lint、api:lint、build、verify:assets、api:build 通过，api:test 30/30。npm test 首轮 180/181，pricingIntegrity.test.tsx 的活动价格校验使用当前日期，超过样例截止日后不再触发异常，需固定样例时点并增加过期边界断言。该用例针对演示逻辑。

隔离集成 npm run api:test:db 8 个文件 138/138 通过。独立 Real 构建与启动、scripts/real-auth-e2e.sh 22 通过，9 跳过（桌面与移动专用用例由项目条件互斥，admin-shell 3、customers 5、round2 1），0 失败。测试账户仅为本次隔离生成。可复查 scripts/real-auth-e2e.sh、playwright.real.config.ts 与对应 spec。无真实设备结论。

修复 f3a745c 后 npm test 182/182。补充四个边界日期，使用样例有效期内的固定时点保留原非法单价断言。

## 4B-06 历史补丁首轮 562397d

- 同基线环境。npm run lint、api:lint、build、verify:assets、api:build 全通过，api:test 30/30，npm test 182/182。
- 隔离测试数据从 007 pg_dump 自定义格式导出并经 pg_restore -l 读取目录。Real 上升级到 008，ready 正常，独立 Docker Real Playwright 22 通过、9 条按 viewport 条件跳过。覆盖 P01 列数、筛选、图片和订购抽屉，P01.1 角标与 Logo，P02 只读预览，P02.1 跳过、刷新、重登和设置改密。详见 real-catalog.spec.ts、real-orders.spec.ts。未进行生产恢复或真实设备验收。
- npm run api:test:db 138 通过、2 失败。passwordConcurrency.test.ts 的客户和内部用例仍要求初始密码访问 /api/companies 必须 403，实际为 200。R08-Q02 明确允许按权限访问，修正过时断言并新增越权 403、双会话并发跳过仅一次审计、无 CSRF 拒绝、密码哈希不变和改密后标记验证。
