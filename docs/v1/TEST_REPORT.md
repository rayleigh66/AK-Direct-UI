# 本地验证报告

## M00 基线 aa71e73

macOS，Node 22.22.3，npm 10.9.8，PostgreSQL 16.4。npm ci 按锁文件安装 261 包。npm run lint、api:lint、build、verify:assets、api:build 通过，api:test 30/30。npm test 首轮 180/181，pricingIntegrity.test.tsx 的活动价格校验使用当前日期，超过样例截止日后不再触发异常，需固定样例时点并增加过期边界断言。该用例针对演示逻辑。

隔离集成 npm run api:test:db 8 个文件 138/138 通过。独立 Real 构建与启动、scripts/real-auth-e2e.sh 22 通过，9 跳过（桌面与移动专用用例由项目条件互斥，admin-shell 3、customers 5、round2 1），0 失败。测试账户仅为本次隔离生成。可复查 scripts/real-auth-e2e.sh、playwright.real.config.ts 与对应 spec。无真实设备结论。
