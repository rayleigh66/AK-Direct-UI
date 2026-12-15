# 增量迁移

原库只读确认 001–007，未执行任何升级。各版本由 src/db/migrate.ts 在 advisory lock 下校验、逐个事务执行，已执行文件不得改写。重新运行 provision-runtime-role 后再启用新 API。降级优先恢复兼容应用或前向修复，保留已应用迁移、业务证据及新增记录，禁止删列或覆盖原库。

| 任务 | SQL | 数据影响 | 演练 |
|---|---|---|---|
| P01/P01.1/P02 | 无 | 无 schema 变化 | 不适用 |
| P02.1 | 008_password_reminder.sql | 内外用户各加可空 password_reminder_dismissed_at，不改密码，保留 4b05 版本。SHA256 319cdf01ac50140605606d3d1d5231f05ee0f788ea6272b2b2da2f7afee34139 | 独立 Real 007→008 运行成功。重复迁移及漂移检查在 db.test.ts 通过，原实例仍为 007 |
