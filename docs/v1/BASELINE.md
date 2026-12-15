# M00 · 2026-12-15

- origin 为 rayleigh66/AK-Direct-UI，git ls-remote 与原目录 main、origin/main 一致，均为 aa71e731e9cc975effeea222837635b93086df1b，远程尚无目标分支。独立 git worktree 从 origin/main 建立。仓库无 AGENTS.md。
- 使用 Downloads/AOKING_Direct_V1_Codex_Handover.zip（桌面解压目录不存在），外包 SHA-256 为 dcf8dc5850c881524dd6e16073d0693f2a82a9db62c5c0adb638b561b6f233cb。内附校验清单 10/10 一致。独立 archive 上顺序验证 P01、P01.1、P02、P02.1，55 组变更的前后散列、补丁散列及 Batch 清单一致。原目录 32 个已跟踪修改及 12 个新文件与重放结果逐字节一致。详见 [逐文件散列](history-verification.json)，列为补丁、路径、前值、后值。只迁入已验证的代码和对应说明，旧冻结文档由修订版取代。
- akd-main-8087 的 web、api、db 三容器 healthy，web 标签 4b06-p011，api 标签 aa71e73，PostgreSQL 16.4。仅在只读会话核对 schema_migrations，001–007 与本地逐一一致，008 尚未执行。未触碰原凭据、业务数据、容器生命周期、原卷和其他项目。
- 原 React/Vite 有演示与 Real 两套入口。Real 由 Express、PostgreSQL 和 Caddy 支撑。auth/session 从 DB 读取账户、权限，旧改密门禁需按 P02.1 调整；内部 idle 2h 及自动续期、2FA 缺失留 P09。catalog/service 有发布、图片、SKU 和客户投影，库存 import 有版本管理；cart/service 共享企业购物车；orders/service 提交不锁库存，planService、confirmationService 和 reservationService 实施报价、授权和库存锁定。运行角色不直接改 reserved。尚无完整资金及履约事实链。
- CI 包含前端、后端、Docker、Real 四个 job。已有清理脚本包含删卷动作，本地禁用，改用独立项目且保留卷。测试项目 akdv1-pg1215 仅 127.0.0.1:55489、tmpfs，akdv1-real1215 仅 127.0.0.1:18889、新建 postgres_data 与 media_data；与 8087、8088 分离。Real 浏览器使用独立 context。Docker 同主机端口不隔离 cookie，要求独立浏览器配置或隔离 cookie。
