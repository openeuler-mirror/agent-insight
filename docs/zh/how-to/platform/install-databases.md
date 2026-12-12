# Agent Insight 数据库安装指南

在 Linux 服务器上使用 Docker 手工安装 **PostgreSQL、MariaDB 或 openGauss**。选择一种作为 Agent Insight 的事务库，执行「准备」和对应数据库的一节，再填写项目的 `.env`。分析数据另存于 ClickHouse，其部署方式见[平台部署指南](deploy.md#选择数据库)。

若希望配套 ClickHouse 和平台文件也持久化到同一个 `/data/agent-insight/container-database` 下，首次运行 `bash scripts/start-image.sh` 前，按[配置宿主机挂载目录](deploy.md#配置宿主机挂载目录)分别准备 `clickhouse/`、`platform/` 并修改 Compose 挂载项。

## 准备

在项目根目录打开 Bash，使用有权运行 Docker 和写入 `/data` 的账号。以下示例统一使用数据库账号 `agent_insight` 和库名 `agent_insight`，密码由你在终端输入。

| 数据库 | 镜像 | 容器名 | 宿主机连接地址 | 同一 Docker 网络内的连接地址 |
| --- | --- | --- | --- | --- |
| PostgreSQL | `postgres:16-alpine` | `postgresql` | `127.0.0.1:15432` | `postgresql:5432` |
| MariaDB | `mariadb:11.4` | `mariadb` | `127.0.0.1:13306` | `mariadb:3306` |
| openGauss | `opengauss/opengauss-server:7.0.0-RC3.B025` | `opengauss` | `127.0.0.1:15433` | `opengauss:5432` |

让数据库、`migrate` 和 API 加入同一个 Docker 网络，它们就可以通过上表中的容器名连接。先在项目根目录执行以下命令，已有部署请沿用原 Compose 项目名。准备脚本会在首次执行时生成 `.env` 和初始凭据，已有文件会保留当前设置。

```bash
export COMPOSE_PROJECT_NAME=agent-insight
data_root=/data/agent-insight/container-database
bash scripts/prepare-deployment-env.sh .env image
```

接下来从下面两种网络配置中选一种，并在同一 Bash 会话中安装数据库。

### 方案一：使用项目默认网络

默认网络名为 `<Compose 项目名>_default`，本例为 `agent-insight_default`。先创建网络，后续启动的 Compose 服务会使用它。

```bash
db_network="${COMPOSE_PROJECT_NAME}_default"
if ! docker network inspect "$db_network" >/dev/null 2>&1; then
  docker network create \
    --label "com.docker.compose.project=$COMPOSE_PROJECT_NAME" \
    --label com.docker.compose.network=default \
    "$db_network"
fi
```

### 方案二：使用自定义网络 net1 或 net2

在 `deploy/compose/platform.yaml` 末尾添加以下顶层配置，`networks:` 与已有的 `services:`、`volumes:` 左对齐。`default` 是 Compose 服务使用的网络配置键，`name` 指定实际的 Docker 网络名。`external: true` 表示启动前需要先在宿主机上准备好该网络。

```yaml
networks:
  default:
    name: "${AGENT_INSIGHT_NETWORK:-net1}"
    external: true
```

这段配置默认选择 `net1`。要使用 `net2`，在刚才准备的项目 `.env` 中设置：

```dotenv
AGENT_INSIGHT_NETWORK=net2
```

在宿主机 Bash 中把 `db_network` 设为同一个名字，再创建或复用网络。下面以 `net2` 为例，选用 `net1` 时将第一行改为 `db_network=net1`。

```bash
db_network=net2
docker network inspect "$db_network" >/dev/null 2>&1 || docker network create "$db_network"
```

### 将数据库容器加入所选网络

**新建数据库容器**时，直接执行下文对应数据库的安装命令。其中的 `docker run --network "$db_network"` 会让容器在创建时加入所选网络。

**复用已有数据库容器**时，先用 `docker ps -a` 找到目标容器并确认它正在运行。已停止的实例可用 `docker start postgresql` 启动（按实际容器名替换）。在启动 Agent Insight 之前，先检查网络成员：

```bash
docker network inspect "$db_network" --format '{{range .Containers}}{{println .Name}}{{end}}'
```

如果列表中缺少目标容器，只执行所选数据库对应的一条命令，再运行上面的检查，确认列表中出现该容器名。

| 已有数据库容器 | 接入命令 |
| --- | --- |
| PostgreSQL | `docker network connect "$db_network" postgresql` |
| MariaDB | `docker network connect "$db_network" mariadb` |
| openGauss | `docker network connect "$db_network" opengauss` |

例如，PostgreSQL 加入默认网络的完整命令是 `docker network connect agent-insight_default postgresql`，加入 `net2` 则是 `docker network connect net2 postgresql`。两种部署的应用连接地址都是 `postgresql:5432`。配置好数据库连接串后，`bash scripts/start-image.sh` 会让 `migrate`、API 和内置 ClickHouse 使用所选网络，Web 共用 API 的网络。

**首次安装前**，用 `docker ps -a` 检查容器名。已经停止的容器仍占用原名。要验证首次安装，使用空的数据目录；已有数据库目录会沿用原数据和密码。下面的 `docker pull` 只拉取所列镜像，拉取失败就停止该安装步骤。

## PostgreSQL 16

拉取镜像并启动容器。数据保存在宿主机的 `$data_root/postgresql`。首次初始化时，官方镜像会把 `POSTGRES_USER` 创建为数据库超级用户，本例为 `agent_insight`。[PostgreSQL 镜像说明](https://hub.docker.com/_/postgres)

```bash
(
  set -eu
  pg_image=postgres:16-alpine
  docker pull "$pg_image"
  mkdir -p "$data_root/postgresql"
  IFS= read -rsp '请输入 PostgreSQL 用户 agent_insight 的密码：' POSTGRES_PASSWORD
  echo
  export POSTGRES_PASSWORD

  docker run -d \
    --name postgresql \
    --restart unless-stopped \
    --network "$db_network" \
    -e POSTGRES_USER=agent_insight \
    -e POSTGRES_DB=agent_insight \
    -e POSTGRES_PASSWORD \
    -p 127.0.0.1:15432:5432 \
    --mount "type=bind,src=$data_root/postgresql,dst=/var/lib/postgresql/data" \
    "$pg_image"
)
```

等初始化完成后验证连接。第一条应显示 `accepting connections`；第二条使用 TCP 连接并提示输入密码，返回的用户名和库名均应为 `agent_insight`。

```bash
docker exec postgresql pg_isready -h postgresql -p 5432 -U agent_insight -d agent_insight
docker exec -it postgresql psql -h postgresql -p 5432 -U agent_insight -d agent_insight -W \
  -c 'SELECT current_user, current_database();'
```

## MariaDB 11.4

拉取镜像并启动容器。数据保存在宿主机的 `$data_root/mariadb`。准备两个密码，分别用于管理员 `root` 和应用用户 `agent_insight`。首次初始化时，镜像会创建指定的数据库，并给应用用户授予该库的权限。[MariaDB 镜像说明](https://mariadb.com/docs/server/server-management/automated-mariadb-deployment-and-administration/docker-and-mariadb/mariadb-server-docker-official-image-environment-variables)

```bash
(
  set -eu
  maria_image=mariadb:11.4
  docker pull "$maria_image"
  mkdir -p "$data_root/mariadb"
  IFS= read -rsp '请输入 MariaDB 管理员 root 的密码：' MARIADB_ROOT_PASSWORD
  echo
  IFS= read -rsp '请输入 MariaDB 用户 agent_insight 的密码：' MARIADB_PASSWORD
  echo
  export MARIADB_ROOT_PASSWORD MARIADB_PASSWORD

  docker run -d \
    --name mariadb \
    --restart unless-stopped \
    --network "$db_network" \
    -e MARIADB_DATABASE=agent_insight \
    -e MARIADB_USER=agent_insight \
    -e MARIADB_ROOT_PASSWORD \
    -e MARIADB_PASSWORD \
    -p 127.0.0.1:13306:3306 \
    --mount "type=bind,src=$data_root/mariadb,dst=/var/lib/mysql" \
    "$maria_image"
)
```

等 InnoDB 初始化完成后，用应用用户的密码验证连接。第一条命令成功时退出码为 0；第二条应返回 `agent_insight@%` 和库名 `agent_insight`。

```bash
docker exec mariadb healthcheck.sh --connect --innodb_initialized
docker exec -it mariadb mariadb -h mariadb -P 3306 -u agent_insight -p -D agent_insight \
  -e 'SELECT CURRENT_USER(), DATABASE();'
```

## openGauss

本项目的 `OPENGAUSS_URL` 对应 openGauss，使用 PostgreSQL 连接协议。数据保存在宿主机的 `$data_root/opengauss`。管理员 `omm` 和应用用户 `agent_insight` 分别设置密码，均至少 8 位，并包含大小写字母、数字及支持的特殊字符，例如 `@`。[openGauss 镜像说明](https://docs.opengauss.org/en/docs/latest/installation_guide/installing_the_container_image.html)

```bash
(
  set -eu
  gauss_image=opengauss/opengauss-server:7.0.0-RC3.B025
  docker pull "$gauss_image"
  mkdir -p "$data_root/opengauss"
  IFS= read -rsp '请输入 openGauss 管理员 omm 的密码：' GS_PASSWORD
  echo
  IFS= read -rsp '请输入 openGauss 用户 agent_insight 的密码：' GS_USER_PASSWORD
  echo
  export GS_PASSWORD GS_USER_PASSWORD

  docker run -d \
    --name opengauss \
    --restart unless-stopped \
    --network "$db_network" \
    --shm-size=1g \
    -e GS_DB=agent_insight \
    -e GS_USERNAME=agent_insight \
    -e GS_PASSWORD \
    -e GS_USER_PASSWORD \
    -p 127.0.0.1:15433:5432 \
    --mount "type=bind,src=$data_root/opengauss,dst=/var/lib/opengauss" \
    "$gauss_image"
)
```

等待首次初始化完成。以容器内的 `omm` 身份授予应用用户在 `public` 下建表的权限，然后通过 TCP 使用应用账号验证。查询应返回用户名和库名 `agent_insight`。

```bash
docker exec -u omm opengauss gsql -d agent_insight -v ON_ERROR_STOP=1 \
  -c 'GRANT USAGE, CREATE ON SCHEMA public TO agent_insight;'
docker exec -it opengauss gsql -h opengauss -p 5432 -U agent_insight -d agent_insight \
  -c 'SELECT current_user, current_database();'
```

## 在 Agent Insight 中填写连接串

编辑准备步骤中生成的项目 `.env`。**只填所选数据库的一项，其余两项留空。** 下表使用虚构的应用密码 `Demo@pass9`。实际填写时按 `协议://用户名:密码@主机:端口/库名` 替换。密码里的 `@`、`#`、`%` 在 URL 中分别写成 `%40`、`%23`、`%25`；终端提示输入密码时输入原始字符。

| 所选数据库 | 配置项 | 示例值（API 在同一 Docker 网络内） |
| --- | --- | --- |
| PostgreSQL | `POSTGRESQL_URL` | `postgresql://agent_insight:Demo%40pass9@postgresql:5432/agent_insight` |
| MariaDB | `MARIADB_URL` | `mariadb://agent_insight:Demo%40pass9@mariadb:3306/agent_insight?sslmode=disable` |
| openGauss | `OPENGAUSS_URL` | `postgresql://agent_insight:Demo%40pass9@opengauss:5432/agent_insight` |

上述地址适用于同机容器验证。MariaDB 的 `sslmode=disable` 用于本机隔离测试；部署到启用 TLS 的数据库时，使用证书匹配的主机名和 `sslmode=verify-full`，并让 API 信任签发证书的 CA。若程序运行在宿主机，主机和端口改用开头表格中的 `127.0.0.1` 地址。

数据库连接验证成功后，按平台部署指南准备 ClickHouse 和应用镜像。镜像启动流程中的 `migrate` 服务会创建或升级平台业务表。需要导入旧 `witty_insight.db` 时，再执行数据迁移步骤。[镜像安装](deploy.md#镜像安装) · [旧版 SQLite 数据试迁](deploy.md#旧版-sqlite-数据试迁)
