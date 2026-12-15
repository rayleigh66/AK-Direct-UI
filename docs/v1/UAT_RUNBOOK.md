# AOKING Direct V1 本机验收

此流程只处理隔离的 Mac 本机 UAT。开发与验收范围见仓库根目录 `DEVELOPMENT_STATUS.md`。真实客户数据、企业消息、外部凭据、正式发布和生产部署均不在此流程内。

## 第一次启动

1. 安装并启动 Docker Desktop，选择本机 Docker Desktop 上下文，准备 Python 3.9+、Compose v2（支持 `up --wait`）。首次构建需联网获取镜像及锁文件所列依赖。无需在 Mac 安装 PostgreSQL 或执行 npm 命令。
2. 将指定提交的源码 ZIP 解压到一个全新目录，例如 `~/Desktop/AOKING-Direct-V1-UAT`。确认该目录直接包含 `docker-compose.yml` 和 `scripts/`。若从 Git 下载，使用已审核的完整提交 SHA 检出后核对 `git rev-parse HEAD`。若收到归档文件和 SHA-256，先用 `shasum -a 256 <文件路径>` 对照交付校验值。
3. 在私人终端执行以下命令，保留系统中的其他项目及原有文件。不要复制其他项目的任何环境文件。

```sh
cd ~/Desktop/AOKING-Direct-V1-UAT
python3 -B scripts/v1/uat.py up
python3 -B scripts/v1/uat.py accounts
```

`up` 检查端口、Compose 模型、现有资源归属，构建当前源码，运行数据库迁移及最小权限配置，核对实际镜像、健康、就绪、逐文件迁移 SHA-256、Real 登录页面标记和匿名会话拒绝。输出的短指纹由构建输入计算，仅用于检查本地版本一致性。访问 [本机验收入口](http://127.0.0.1:8088)，建议使用独立浏览器配置文件。

`accounts` 只允许在首次空白验收库、交互终端运行一次。同一事务新增随机管理员、合成企业和一名客户，授权 AOKING 品牌并记录系统审计。账户初始密码均由本机安全随机源生成，使用应用密码策略及哈希。终端只展示一次，请立即保存到密码管理器并清除终端回滚内容。不要截图、重定向、提交、粘贴密码。重复执行会拒绝，无法找回或覆盖旧密码。首登提醒可跳过，账户设置可改密。其他身份验证要求以验收版本实际实现为准，不得绕过二次认证。

初始目录无商品、库存或订单。可用管理员账户按实际工作台录入虚构测试款式、SKU、图片及测试仓库存，满足发布条件后再以客户身份核对目录和购物车。客户没有预授采购确认权限。使用两种浏览器或不同配置文件同时登录不同角色，避免同一会话相互替换。验收完成后退出登录。

## 停止与恢复

```sh
python3 -B scripts/v1/uat.py status
python3 -B scripts/v1/uat.py stop
python3 -B scripts/v1/uat.py up
```

`stop` 仅停止已通过归属检查的验收服务，保留卷与账户。再次 `up` 会重新核对构建和迁移，不要再次执行 `accounts`。停止后无需删除资源。保留本目录隐藏的 `.env.v1-uat`（0600，仅本机使用），丢失后该脚本拒绝接管原卷。不要直接执行默认 Compose 命令、清理 Docker 卷或覆盖其他项目。若 8088 已占用，先核实占用者，勿强行停止未知项目。

若另一个版本使用这些卷，先保留旧代码与验收数据备份，核对兼容性再升级。应用迁移后不要降级或改动已执行的 SQL，优先前向修复。本机启动不会执行备份、恢复或数据重置，不提供生产恢复保证。

## 隔离和自动验证

- 固定 Compose 项目 `aoking-direct-v1-uat`，仅绑定 `127.0.0.1:8088`。本机 HTTP 使用非 Secure Cookie，UAT 反代隔离会话及 CSRF Cookie 名称。不得转发到外网或作为正式服务使用。
- PostgreSQL、API、迁移服务仅接入独立内部网络。数据库和媒体使用 `aoking-direct-v1-uat_postgres_data` 和 `aoking-direct-v1-uat_media_data`。镜像名称以项目名开头，标签由构建输入决定。验证脚本不加载仓库默认 `.env` 或继承外部数据库、端口、Compose、镜像与代理覆盖。
- `python3 -B scripts/v1/test_uat.py` 验证配置、凭据及隔离保护，不启动 Docker 容器。
- `python3 -B scripts/v1/test_uat.py --docker` 仅供独立复测。确认 8088 空闲，每次使用新的 `aoking-direct-v1-uat-check-*` 项目及专属环境文件、卷和测试账户。测试真实登录、重复初始化拒绝、CSRF、会话、提醒跳过与重启持久性。保留测试卷，重复运行会额外占用磁盘。验收库与测试库不共享身份或卷。
