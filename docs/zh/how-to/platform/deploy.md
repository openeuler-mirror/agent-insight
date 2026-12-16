# 部署 Agent Insight

[English](../../../en/how-to/platform/deploy.md) · [配置参考](../../reference/platform/configuration.md) · [升级与回滚](upgrade-and-rollback.md) · [备份与恢复](backup-and-restore.md)

单机默认使用 **SQLite** 保存事务数据。**ClickHouse 必需**，用于 Trace、Span 和分析数据。两种部署方式都启动 Web 和 API。以下命令均在仓库根目录执行。已有部署请先看[升级与回滚](upgrade-and-rollback.md)。

| 现场条件 | 选择 | 需要准备 |
| --- | --- | --- |
| 有 Docker，可联网，没有数据库 | [镜像安装](#镜像安装) | Docker Engine、Compose v2 和一对 API、Web 镜像。启动脚本可拉起配套 ClickHouse |
| OpenShift | [部署到 OpenShift](#部署到-openshift) | 已有项目、镜像仓库、默认存储类和 Route |
| 单机离线，未安装 Compose | [用 GitCode 手动生成单机离线包](#用-gitcode-手动生成单机离线包) | Linux 和 Docker Engine，默认包含 PostgreSQL 与 ClickHouse |
| 离线服务器 | [离线导出和启动](#离线导出和启动) | 同架构平台镜像、同版本部署脚本和配置文件，另备 ClickHouse 镜像或服务 |
| 从源码构建 | [源码安装](#源码安装) | Node.js、npm、Bash、可连接的 ClickHouse 及安装包构建依赖 |
| 已有数据库 | [选择数据库](#选择数据库) | 两种方式都可使用外置数据库。先填连接信息再启动 |

## 选择部署目录和环境文件

以下目录和环境文件设置用于源码和 Docker Compose。OpenShift 使用项目内的 Secret。

第一个参数是部署目录，省略时使用当前目录。默认读取部署目录的 `.env`。文件不存在时，启动脚本根据 [.env.example](../../../../.env.example) 生成配置、管理员初始密码、引导令牌和加密密钥。已有文件请保留，勿用空白模板覆盖。

要提前填写镜像标签、端口或数据库连接，可先生成配置。按部署方式二选一。

```sh
bash scripts/prepare-deployment-env.sh .env image
# 或在源码部署时执行
bash scripts/prepare-deployment-env.sh .env source
```

也可以在启动命令前设置 `AGENT_INSIGHT_ENV_FILE`。相对路径从部署目录解析。以下两个示例分别使用 `/opt/insight/config/source.env` 和 `/etc/insight/platform.env`。后文示例使用默认目录和文件，请按实际部署替换。

```sh
AGENT_INSIGHT_ENV_FILE=config/source.env bash scripts/start-source.sh /opt/insight
AGENT_INSIGHT_ENV_FILE=/etc/insight/platform.env bash scripts/start-image.sh /opt/insight
```

- 源码启动通过 Node 的 `--env-file` 读取文件。已导出的同名变量优先。数据和日志的相对路径从部署目录解析。
- 镜像启动用 Compose 的 `--env-file` 解析镜像名、端口映射等，用 `env_file` 把配置传给迁移和 API 容器。Compose 显式指定的容器变量优先。宿主机变量只有配置了传递才会进入容器。

## 访问地址和端口

默认监听全部 IPv4 网卡的 4311 端口。只需本机访问时设置 `WEB_HOST=127.0.0.1`。如需通过 `http://192.0.2.40:3000` 访问，修改所选环境文件中的 Web 端口。

```dotenv
WEB_HOST=0.0.0.0
WEB_PORT=3000
PLATFORM_PUBLIC_URL=
```

HTTP 直连 IP 时 `PLATFORM_PUBLIC_URL` 留空。请限制明文 HTTP 的访问范围。使用域名、HTTPS 或反向代理时填浏览器实际访问的源，并转发设备 WebSocket。详见[网络与访问地址](../../reference/platform/configuration.md#网络与访问地址)。

## 选择数据库

- **SQLite** 适合单机。留空全部外置事务库连接串即可。旧 `master` 的 `witty_insight.db` 需要单独导入，不能直接用作 `platform.sqlite3`。
- **PostgreSQL、openGauss、MariaDB** 先创建目标库并授权，然后只填写 `POSTGRESQL_URL`、`OPENGAUSS_URL`、`MARIADB_URL` 中的一项。更换连接串不会搬迁数据。参见[连接示例及 MariaDB 要求](../../reference/platform/configuration.md#数据库)。
- **已有 ClickHouse** 填写 `CLICKHOUSE_URL`、`CLICKHOUSE_DATABASE`、`CLICKHOUSE_USER` 和 `CLICKHOUSE_PASSWORD`。镜像部署请使用容器可达的地址。外置库连接失败时启动会停止。

连接串按 `协议://用户名:密码@主机:端口/库名` 填写。上表的数据库用户名是 `demo_user`，原始密码是 `demo_mima`，目标库名是 `agent_insight`。填写自己的数据库密码时，对其中的特殊字符做 URL 编码，例如 `@` 写成 `%40`、`#` 写成 `%23`、`%` 写成 `%25`。末尾的 `?sslmode=verify-full` 表示客户端要验证数据库的 TLS 证书和主机名。

主机和端口取决于哪里发起连接。以名为 `postgresql` 的容器、端口映射 `127.0.0.1:15432:5432` 为例，同一 Docker 自定义网络内的 API 容器填写 `postgresql:5432`，在宿主机上运行的程序填写 `127.0.0.1:15432`。数据库部署在另一台服务器时，填写连接方可访问的数据库域名或 IP 及其监听端口。

## 镜像安装

准备 Docker Engine 和 Compose v2，选择与安装机架构匹配、版本一致的镜像。将配套的 API、Web 镜像名分别填入 `AGENT_INSIGHT_API_IMAGE` 和 `AGENT_INSIGHT_WEB_IMAGE`。默认使用 `agent-insight-api:local` 和 `agent-insight-web:local`。没有镜像时先[构建镜像](#构建平台镜像)。

```sh
bash scripts/start-image.sh
```

`CLICKHOUSE_URL` 留空时，脚本启用配套 ClickHouse，Compose 会尝试拉取本机缺少的镜像。首次生成的镜像配置已包含数据库账号和随机密码。沿用已有文件时须填写 `CLICKHOUSE_USER` 和 `CLICKHOUSE_PASSWORD`。数据库就绪后先运行迁移容器，再启动 API 和 Web。SQLite 和文件产物使用 `platform-data` 卷，配套 ClickHouse 使用 `clickhouse-data` 卷。

默认使用 Docker 命名卷。如需将数据保存到指定的宿主机目录，请在启动前完成[配置宿主机挂载目录](#配置宿主机挂载目录)。

### 构建平台镜像

Docker 和 OpenShift 共用 UBI9 Node.js 22 的 API、Web 运行镜像。Docker 默认使用 UID 1000、GID 0，OpenShift 可分配任意非零 UID。ClickHouse 使用独立的上游镜像，可用 `CLICKHOUSE_IMAGE` 指定内网副本。

构建机需要 Docker Buildx，能拉取 Docker Hub、GHCR、`registry.access.redhat.com` 的基础镜像并下载 UBI RPM、npm、Debian 和 Python 依赖。构建工具阶段保留 Debian。用 `docker buildx inspect --bootstrap` 核对支持的架构。按目标平台选择一条命令。

```sh
bash scripts/build-images.sh amd64  # Linux x86-64
bash scripts/build-images.sh arm64  # Linux ARM64
bash scripts/build-images.sh all    # 依次构建以上两种架构
```

脚本以所在仓库为构建上下文，按架构将 API 和 Web 镜像载入本机 Docker，核对架构并打印大小、耗时及对应启动命令。标签格式为 `<版本>-<架构>`，默认版本取 Git 短提交号，已跟踪文件有修改时追加 `-dirty`，无 Git 信息时用 `local`。可用 `--version` 指定版本。正式发布请使用干净的源码并固定版本。

Web 镜像交付 Next.js standalone 生产产物、静态资源和 Node.js 运行时。动态页面、登录跳转、`/install` 和 `/v1` 转发都依赖该运行时。API 镜像包含服务端代码、生产依赖、内置 Skill、Harbor 运行环境和预先生成的客户端安装包。构建缓存由 BuildKit 管理。

默认按架构导出一个包含 API 和 Web 的 `.tar.gz` 压缩包，并生成 `MD5SUMS`。输出目录默认为 `dist/images-<版本>-<架构或 all>-<UTC 时间>/`，可用 `--output` 指定新目录。只在本机构建并加载时加 `--load-only`。构建机需要 gzip 和 md5sum 或 md5。安装机可直接用 `docker load -i` 导入压缩包，无需手动解压。

### 用 GitCode 手动生成单机离线包

目标机需要 Linux 和 Docker Engine，无需 Compose 或外网。构建机需要联网。将[工作流 YAML](../../../../.atomgit/workflows/package-offline.yml) 和打包脚本一起合入默认分支 `master`，即可在 Actions 中使用[手动工作流](https://docs.gitcode.com/docs/help/home/org_project/pipeline/running-pipelines/manually-trigger-pipeline/)。

1. 进入 **Actions → Agent Insight 离线镜像 → 运行**，选择 `master`。执行机开始构建时检出当前仓库 `master` 的最新提交。日志和制品内的 `source-commit` 记录实际提交。只有手动运行会打包，同一流水线最多同时执行一次，其他请求排队。
2. 选择目标架构，`x86_64` 选 `amd64`，`aarch64` 选 `arm64`。PostgreSQL 和 ClickHouse 默认勾选。换用 MariaDB 或 openGauss 时先取消 PostgreSQL。同选多个事务库会在下载前终止。勾选「仅校验选项和触发权限」只检查参数，不产生制品。
3. 运行成功后从运行详情的制品区下载 ZIP。保存期设为 7 天，请及时转存并核对仓库的下载权限。不要把客户密码、模型密钥或现有部署目录放进制品。
4. 解压 ZIP，把全部文件传到目标机空目录，按 `INSTALL.txt` 校验、解包和安装。每台主机支持一套此类部署，适用于新装。备份和恢复必须同时保留对应的 `.env` 和数据卷。

| 勾选项 | 随包镜像 | 安装前要做的事 |
|---|---|---|
| PostgreSQL 或另一种事务库，以及 ClickHouse | Web、API、选中的事务库、ClickHouse | 默认生成本机密码并初始化数据库 |
| 仅 ClickHouse | Web、API、ClickHouse | 使用 API 卷中的 SQLite |
| 仅一种事务库 | Web、API、选中的事务库 | 配置外部 ClickHouse |
| 全不选 | Web、API | 默认 SQLite，仍需配置外部 ClickHouse |

```bash
sha256sum -c SHA256SUMS && md5sum -c MD5SUMS
# 校验通过后，在只含本次制品的目录中执行
tar -xf agent-insight-*.tar
cd agent-insight-*/
bash deploy.sh init
# 按需编辑 .env，再启动
bash deploy.sh install
bash deploy.sh status
```

默认 Web 端口按 4311 至 4330 依次尝试并写回 `.env`。指定 `WEB_PORT` 后占用会报错。后端、数据库默认不发布端口。需要时配置 `API_PUBLISH_PORT`、`POSTGRES_PUBLISH_PORT`（其他事务库用 `TRANSACTIONAL_PUBLISH_PORT`）、`CLICKHOUSE_HTTP_PUBLISH_PORT` 和 `CLICKHOUSE_TCP_PUBLISH_PORT`。后端和数据库映射默认只监听本机回环地址。未打包 ClickHouse 时在启动前填写容器可达的 `CLICKHOUSE_URL`、数据库名及凭据。运行 `bash deploy.sh restart` 应用端口变更。离线包不包含独立的自定义评估脚本执行服务。

**维护构建依赖**　AMD64 使用 openEuler x86 执行机，ARM64 使用 GitCode 托管 ARM 执行机。两者需 Git、Bash、GNU tar、curl、xz、gzip 和 Python 3.8+，无需 Docker 守护进程。源码编译访问 Node.js、npm 和 Python 包源。离线包使用 Dockerfile 的独立 `offline-runtime` 阶段，常规构建继续使用原有的 `runtime` 阶段。上海一公开 SWR 快照含 UBI9、Harbor、Python、PostgreSQL 和 ClickHouse。若快照缺少选中的 MariaDB 或 openGauss，构建会从 `mirror.gcr.io` 按架构及固定摘要下载。源不可用或校验失败会中止，不会静默省略镜像。

镜像依赖升级或外部源不稳时，维护者可在可信的联网维护机上使用[依赖快照工具](../../../../tools/prepare_offline_deps.py)。维护机需要 Docker Buildx 和目标架构的原生或模拟执行能力。在仓库根目录按需执行以下命令。

```bash
python3 tools/prepare_offline_deps.py amd64 --extra
python3 tools/prepare_offline_deps.py arm64 --extra
```

`--extra` 将 MariaDB 和 openGauss 一并放入快照。脚本只生成本地镜像。核对镜像只含第三方依赖后由维护者推送到 `swr.cn-east-3.myhuaweicloud.com/agent-insight-2/agent-insight-build-deps`，确认可匿名拉取，按架构把推送返回的清单摘要更新到 [BUNDLES](../../../../deploy/images/offline_images.py)。日常打包无需 SWR 登录。若 Dockerfile 或 .dockerignore 变化，先核对两种构建的运行时、文件范围和启动参数，更新打包脚本及对应 SHA-256 校验，再重新验证两种架构。

### 离线导出和启动

构建机上指定一个不存在的输出目录。将整个输出目录及同版本的 `scripts/`、`deploy/`、`.env.example` 复制到安装机，保持仓库相对路径。另行预载同架构的 `clickhouse/clickhouse-server:26.8` 或配置外置 ClickHouse。

```sh
# 构建机
bash scripts/build-images.sh all --version v1 --output dist/images-v1

# 安装机，以下示例使用 amd64，校验失败时停止
(cd dist/images-v1 && md5sum -c MD5SUMS) &&
docker load -i dist/images-v1/agent-insight-v1-amd64.tar.gz &&
AGENT_INSIGHT_API_IMAGE=agent-insight-api:v1-amd64 \
AGENT_INSIGHT_WEB_IMAGE=agent-insight-web:v1-amd64 \
  bash scripts/start-image.sh
```

上述镜像名只对本次启动生效。后续沿用该版本时，将两个镜像名写入所选环境文件。

### 部署到 OpenShift

先用上面的构建命令生成对应架构的镜像。以下示例使用 `v1-amd64`，ARM 节点改用 `v1-arm64`。`all` 在本机生成两组独立标签。脚本根据标签尾缀限定节点架构，使用自定义无尾缀标签或摘要时，确保镜像覆盖所有候选节点。

准备 Bash、OpenSSL 和支持 Kustomize 的 `oc`，登录集群，选用已有项目和节点可拉取的镜像仓库。配置好仓库推送权限及项目拉取凭据。项目需要 HTTPS Route、默认存储类以及两个支持非特权用户写入的 ReadWriteOnce 卷，应用 5 GiB，ClickHouse 20 GiB。无需授予 `anyuid`。

**1. 登录并确认目标项目。** 以下示例使用支持网页登录的 `oc`。从控制台的「复制登录命令」获取 API 地址。把项目名、标签和 API 地址换成实际值。个人 Sandbox 请用已分配的项目，确认已有资源没有重名，并核对配额。共享集群还可查看 `oc -n "$NS" get appliedclusterresourcequota`。

```bash
NS=agent-insight
TAG=v1-amd64
oc login --web --server=https://api.example.com:6443
oc whoami
oc get project "$NS"
oc -n "$NS" get deployments,services,pvc,routes
oc -n "$NS" get resourcequota,limitrange
```

**2. 推送到项目镜像仓库。** 镜像在本机 Docker 中可用后，以下命令使用集群提供的外部仓库地址推送，临时凭据随子 shell 退出清理。Docker Desktop 使用当前引擎连接。`oc` 4.22 的 `registry info` 会打印弃用提示。如果没有返回地址，改用管理员提供的仓库地址。确认两次推送均返回 digest，并在项目中看到两个镜像流及目标标签。镜像已经就绪时跳过这一步。

```bash
(
  set -eu
  push_registry=$(oc -n "$NS" registry info --public)
  : "${push_registry:?Missing registry route}"
  auth_dir=$(mktemp -d)
  trap 'rm -rf -- "$auth_dir"' EXIT
  oc registry login --registry="$push_registry" --to="$auth_dir/config.json"
  engine=$(docker context inspect --format '{{.Endpoints.docker.Host}}')
  for component in api web; do
    image="agent-insight-${component}:${TAG}"
    docker tag "$image" "$push_registry/$NS/$image"
    docker --host "$engine" --config "$auth_dir" push "$push_registry/$NS/$image"
  done
)
oc -n "$NS" get imagestreams
```

**3. 部署同一项目中的镜像。** Pod 通过集群内部地址拉取。使用客户自有镜像仓库或集群没有开放仓库 Route 时，在外部仓库按相同名称推送，配置项目拉取凭据，并将下方前两行换成 `REGISTRY=registry.example.com/team`。

```bash
pull_registry=$(oc -n "$NS" registry info --internal)
REGISTRY="${pull_registry:?Missing internal registry}/$NS"
export AGENT_INSIGHT_API_IMAGE="$REGISTRY/agent-insight-api:$TAG"
export AGENT_INSIGHT_WEB_IMAGE="$REGISTRY/agent-insight-web:$TAG"
bash scripts/start-openshift.sh "$NS"
oc -n "$NS" get pods,pvc,route
```

集群还需要单独拉取 `clickhouse/clickhouse-server:26.8`。如果节点无法访问 Docker Hub，在运行脚本前用 `export CLICKHOUSE_IMAGE=registry.example.com/team/clickhouse-server:26.8` 指向同架构的内网副本。

脚本读取当前 shell 导出的镜像变量。首次部署会生成 `agent-insight-ocp-secret`，按 Route 配置公开地址，等待 ClickHouse 就绪后再启动应用。迁移容器使用同一个 API 镜像。通过脚本输出的 HTTPS 地址以 `admin` 登录，在可信终端读取初始密码。

```sh
oc -n "$NS" get secret agent-insight-ocp-secret -o jsonpath='{.data.PLATFORM_LOCAL_ACCOUNT_PASSWORD}' | base64 -d
echo
```

也可以在 OpenShift 控制台的项目中打开 **工作负载 → Secrets → agent-insight-ocp-secret**，仅查看 `PLATFORM_LOCAL_ACCOUNT_PASSWORD`。请勿把完整 Secret 或安装命令发给其他人。

**4. 验收部署。** 应用 Pod 的迁移退出码应为 0，API 和 Web 都应就绪。ClickHouse 应就绪，两个卷都应处于 `Bound`，登录页应返回 HTTP 200。受限项目可核对 SCC 和非零 UID。

```bash
oc -n "$NS" get pods -o custom-columns='NAME:.metadata.name,SCC:.metadata.annotations.openshift\.io/scc,UID:.spec.containers[*].securityContext.runAsUser,MIGRATION:.status.initContainerStatuses[*].state.terminated.exitCode,READY:.status.containerStatuses[*].ready'
oc -n "$NS" get pvc
host=$(oc -n "$NS" get route agent-insight-ocp -o jsonpath='{.spec.host}')
curl -fsS -o /dev/null -w '%{http_code}\n' "https://$host/login"
```

登录后打开仪表盘和链路追踪，按[客户端安装指南](client-install.md)在运行 Agent 的设备上安装 OpenCode 采集器。检查安装命令中的域名与 Route 一致。确认客户端在线，执行一条新任务，核对 Trace 详情中的输入、输出和调用树。普通 Trace 上报走 HTTPS，设备上线需要反向代理支持 WebSocket。两项分开验收。

如果 Pod 未就绪，先查看 `oc -n "$NS" get events --sort-by=.metadata.creationTimestamp`。镜像拉取失败时检查镜像标签、内部地址和拉取权限。卷长期 Pending 时检查默认存储类及配额。迁移报错时查看 `oc -n "$NS" logs deployment/agent-insight-ocp -c migrate`。若 Route 已分配但登录页不可达，请核对 DNS、证书及 Route 的 Admitted 状态。

**5. 重复部署与升级。** 重复执行同版本命令会复用 Secret 和卷。升级前备份 Secret 和两个卷。使用新的版本标签重新运行脚本，保留原 Secret 和卷。应用和数据库均为单副本，重建时会短暂中断。原卷存在但密钥丢失时，先从备份恢复 Secret。

升级时重新执行第 2、3 步，包括重新导出两个镜像变量。仅修改 `TAG` 不会更新已导出的值。核对下列输出中 API、Web 的 `imageID` 与仓库中目标架构的镜像摘要，确认两个卷的 `VOLUME` 与升级前一致。用原账号登录，打开先前的 Trace，检查原设备是否自动重连、最近心跳是否刷新。

```bash
oc -n "$NS" get pods -l app.kubernetes.io/name=agent-insight-ocp -o custom-columns='POD:.metadata.name,IMAGES:.status.containerStatuses[*].imageID'
oc -n "$NS" get pvc -o custom-columns='NAME:.metadata.name,VOLUME:.spec.volumeName'
```

## 源码安装

准备 Node.js 22.13 或以上、npm、Bash 和可连接的 ClickHouse。脚本不会安装 ClickHouse。地址留空时连接 `http://127.0.0.1:8123`。参见 [ClickHouse 安装指南](https://clickhouse.com/docs/install)。构建完整客户端安装包还需 Python 3.11 或以上及 pip。

```sh
bash scripts/start-source.sh
```

脚本安装平台和 Web 依赖，生成客户端安装包，构建 Web，执行数据库迁移，等待 API 的 `/ready` 通过后启动 Web。进程在前台运行。

默认在 `data/client-installers/<Git 提交号>/` 缓存完整安装包。切换提交后会重新构建。安装包源码有本地改动或部署包没有 Git 信息时，每次启动重新构建。构建 AutoGen 安装包需要 pip 能获取构建依赖。离线部署可在构建机上生成同版本安装包，并将 `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` 指向该目录。升级时一并更新这个自定义目录。离线源码部署还需准备 npm 和构建依赖。

## 登录和验证

1. 通过 `http://服务器IP:4311` 或配置的公开地址登录。首次默认账号为 `admin`，初始密码见所选文件的 `PLATFORM_LOCAL_ACCOUNT_PASSWORD`。
2. 确认能打开链路追踪和客户端安装页。为远程设备复制安装命令前，请核对命令里的地址能从设备访问。
3. 源码部署查看 `logs/server.log` 和 `logs/web.log`。镜像部署可用以下命令查看日志，示例使用仓库根目录的默认文件。

```sh
AGENT_INSIGHT_ENV_FILE="$PWD/.env" docker compose --project-directory "$PWD" --env-file .env -f deploy/compose/platform.yaml logs api web
```

源码和镜像部署均可在 `.env` 中通过 `EVALUATION_MAX_DATASET_BYTES` 设置评测集文档上限，单位为字节，默认 `67108864`（64 MiB），可设为 `1024` 至 `67108864` 之间的整数。Trace 回流、创建评测集和保存编辑草稿共用这个上限。Trace 回流接口的请求体上限为 64 MiB。独立入口代理可将评测集写入接口的请求体上限设为 65 MiB，为草稿请求的外层 JSON 预留空间。使用外置 MariaDB 时，`max_allowed_packet` 也需要容纳整份文档对应的写入请求。

### 配置宿主机挂载目录

`bash scripts/start-image.sh` 加载仓库根目录下的 `deploy/compose/platform.yaml`。镜像部署的挂载路径由该文件中的 `volumes` 决定。`.env` 中的 `PLATFORM_DATA_DIRECTORY` 用于源码启动。下面以宿主机目录 `/data/agent-insight/container-database` 为例。

**1. 准备目录。** 首次部署时，在 Linux 宿主机以有权设置目录属主的账号执行。平台数据目录需要对 API 和迁移容器可写，以便保存文件产物和迁移回执。以下 UID 和 GID 对应项目 API 镜像的 `node` 用户和配套 ClickHouse 镜像的 `clickhouse` 用户；自定义镜像请使用其实际 UID 和 GID。

```bash
data_root=/data/agent-insight/container-database
install -d -m 0750 -o 1000 -g 1000 "$data_root/platform"
install -d -m 0750 -o 101 -g 101 "$data_root/clickhouse"
```

**2. 替换 Compose 中对应的挂载项。** 下表每行替换原有的一条，保留所在位置与缩进。冒号左侧是宿主机目录，右侧是容器内路径。已有数据的部署切换到新路径前，应先备份并将原卷数据一致地迁入新目录；直接挂载空目录会让服务从空目录启动。

| 在 `deploy/compose/platform.yaml` 中的位置 | 仓库默认挂载项 | 替换为 |
| --- | --- | --- |
| `x-platform-api.volumes`（API 和 `migrate` 共用） | `- platform-data:/data` | `- /data/agent-insight/container-database/platform:/data` |
| `services.clickhouse.volumes`（配套 ClickHouse） | `- clickhouse-data:/var/lib/clickhouse` | `- /data/agent-insight/container-database/clickhouse:/var/lib/clickhouse` |

Web 前端随镜像交付，`services.web` 无需数据挂载。页面访问的文件产物由 API 写入容器内的 `/data/artifacts`，在此示例中对应宿主机的 `/data/agent-insight/container-database/platform/artifacts`。执行 `direct_witty.py` 时，`--target-data-dir` 对应挂到 `/data` 的宿主机目录，本例正好是工具的默认值。使用外置 ClickHouse 时，其数据目录由该实例的部署配置决定。

**3. 核对实际挂载。** 运行 `bash scripts/start-image.sh` 后，在宿主机执行以下命令。示例使用项目名 `agent-insight`；自定义部署请换成实际容器名。应看到表中的路径，Web 显示「无挂载」。

```bash
docker inspect --format '{{.Name}}  {{range .Mounts}}{{.Source}} -> {{.Destination}} {{else}}无挂载{{end}}' \
  agent-insight-api-1 agent-insight-migrate-1 agent-insight-clickhouse-1 agent-insight-web-1
```

## 运行自定义评估器的 Skill 脚本

镜像部署使用独立的脚本执行服务。API 通过内部 HTTP 请求发送已固定的 Skill 文件、入口路径和用例 JSON，并将脚本标准输出交回评估器。只读取 Skill 附件时由 API 直接读取文件。

1. 在 Docker 主机为执行服务准备专用的 rootless Docker daemon，使用 cgroup v2 和 systemd，并确认 CPU、内存和进程数控制器已授权。脚本使用 1 vCPU、256 MiB 内存、48 个进程的上限，单次执行超时为 15 秒。
2. 在该 daemon 下提前拉取或导入 `python:3.11-slim` 和 `node:22-alpine`。构建同版本执行服务镜像，或用 `EVALUATION_SKILL_RUNNER_IMAGE` 指定已加载的镜像。

   ```sh
   docker build -f deploy/images/Dockerfile --target skill-runner -t agent-insight-skill-runner:local .
   ```

3. 在部署目录的 `.env` 设置 `EVALUATION_SKILL_RUNNER_DOCKER_SOCKET`，例如 `/run/user/1001/docker.sock`，并设置至少 32 个字符的随机 `EVALUATION_SKILL_RUNNER_TOKEN`。运行 `bash scripts/start-image.sh`。直接使用 Compose 时，在 `platform.yaml` 后追加 `-f deploy/compose/evaluator-skill-runner.yaml`。

执行服务通过独立 Compose 网络供 API 访问。它把 Skill 文件上传到 daemon 管理的临时卷，脚本容器以只读方式挂载该卷，并以非 root 用户在无网络的环境中运行。启动时会检查 Docker 类型、资源限制支持及两张解释器镜像。若单独部署执行服务，用 `EVALUATION_SKILL_RUNNER_URL` 和 `EVALUATION_SKILL_RUNNER_TOKEN` 连接，跨主机使用 HTTPS。源码启动也支持这组配置，未配置时沿用本机 Docker。 [Docker rootless 资源限制](https://docs.docker.com/engine/security/rootless/tips/#limiting-resources)

## 客户端安装

登录平台后打开「客户端安装」，选中 OpenCode 等框架，在 Agent 所在机器执行页面给出的 `curl` 命令。安装程序识别本机操作系统。OpenCode 安装脚本把平台地址及个人上报 Key 写到客户端的 `~/.agent-insight/.env`。

升级已有采集器时，重新执行所选框架的安装命令。安装器更新该框架由 Agent Insight 管理的插件或上报配置，对已知会冲突的旧组件做替换或备份停用。用户自定义配置和不同账号的待发数据应各自保留。已经运行的框架进程需要重新加载配置或在任务结束后重启。

普通 Agent 框架可以多选。选择 LangChain / LangGraph、LlamaIndex 或 AutoGen 时，页面会清空其他选择，只展示该框架的接入步骤。LangChain / LangGraph 提供 OTLP 环境变量和应用代码，LlamaIndex 提供一键安装和应用注册代码，AutoGen 提供 Python SDK 安装命令和应用配置。再点一次该选项即可收起。

在 Linux 或 macOS 接入普通 Agent 时，安装命令默认安装采集器和常驻客户端，相同的平台、账号和框架配置可反复使用同一条命令。在目标设备上执行时，脚本会自动向平台申请设备注册令牌。采集、常驻服务和 RAS 事件队列的失败分别报告，已成功完成的步骤保留。常驻客户端用已有的 OpenCode 可执行文件及用户配置运行任务。Linux 优先使用当前用户的 systemd 服务管理器。探测不到可用的管理器时启动独立后台进程。容器重建后请按[持久卷和设备恢复说明](client-install.md#容器与持久卷)重新启动。macOS 使用 LaunchAgent。安装程序将设备身份保存在 Agent Insight 客户端目录，使用经平台确认的 WebSocket 启动回执判断设备是否上线。重装时复用同一账号的设备身份。独立部署、DNS 或代理配置发生变化时，请确认脚本发布地址与控制台的公开地址一致。

源码和镜像都提供 `/install` 及同一套客户端产物。自定义 `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` 的部署需要发布包含常驻客户端的安装产物目录。常驻客户端主机需要 Node.js 20.3 或以上版本。设备通过平台公开的 HTTP 或 HTTPS 地址注册，分别使用 `ws://` 或 `wss://` 连接。使用入口代理时，需要转发设备 WebSocket。

用户名免登录安装默认关闭。仅在受控内网需要 ucode 等系统接入时，在平台的部署环境文件中设置 `PLATFORM_USERNAME_INSTALL_ENABLED=true`，保持 `PLATFORM_LOCAL_ACCOUNT=1` 并重新执行启动脚本。启用后，能访问该入口的调用方可凭用户名获取个人采集 Key。详见[客户端安装与接入](client-install.md#3-用户名直连安装ucode)。

## 自定义 Benchmark 评测集

把 [评测集清单示例](../../../../deploy/config-examples/benchmark-datasets.example.yaml) 复制到部署目录的 `config/benchmark-datasets.yaml`，与部署目录下的 `.env` 一起保留。源码和镜像部署使用同一份清单。配置字段和路径优先级见 [自动导入评测集](harbor-benchmark.md#自动导入评测集)。

## 平台内置 OpenCode

源码启动脚本用 npm 安装并检查锁定版本的 OpenCode v2，API 镜像已包含目标架构的可执行文件。两种方式都无需全局安装或编写 OpenCode 配置。离线导入镜像后无需下载 OpenCode，仍需能从 API 所在环境访问模型服务。

1. 登录任务所属账号，打开「模型注册」，保存并启用一个支持流式输出的模型。使用诊断工具时，模型还须支持工具调用。
2. 创建普通实验，选择平台 OpenCode 执行后评分，查看用例输出和评分。切换激活模型后，新任务直接生效，无需重启。
3. 若下发到用户设备，仍需在该设备安装并配置对应 Agent。平台不会向设备分发模型注册中的凭据。

每个 API 进程默认最多同时执行 2 个平台 OpenCode 任务，后续调用按顺序等待。例如两个 API 副本各用默认配置，最多同时执行 4 个任务。资源紧张时，可在部署使用的 `.env` 中设置 `AGENT_RUNTIME_MAX_CONCURRENCY=1`，然后重启源码服务或用原启动命令重新创建 API 容器。设备下发和直连模型的调用不占用这些名额。

以下操作会使用平台内置运行时。

- 评测中选择平台 OpenCode 的普通实验、单用例重试、独立评测任务、批量执行和灰度对比。
- 默认的 Trace 和用例诊断、产物诊断，以及调试工作台的单次和 A/B 执行。
- Skill 工作台中面向平台运行时的快照任务和诊断优化草稿。选定在线设备的实验使用该设备的 Agent。诊断和实验候选的行为验证流程见[优化与交付](../optimization/skills.md#优化与交付)。

仅对已有 Trace 评分、模型连接测试和普通模型评估可直接使用已有证据或模型接口。设备下发、Benchmark 沙箱及可选的远程交互服务有各自的执行环境。

未注册模型时平台仍可启动。需要模型的任务会提示缺少可用模型。多实例部署请共用事务库和设置加密密钥，详见 [配置参考](../../reference/platform/configuration.md)。

## 自定义模型服务

源码从 `extensions/<模块>/skills/` 加载内置 Skill，API 镜像已包含相同资源。在「模型注册」填写 API 可以访问的 HTTP 或 HTTPS 地址、协议和模型名称，测试通过后保存。备份时保留 `PLATFORM_SETTINGS_ENCRYPTION_KEY`，多实例使用同一密钥。

当前平台不会按模型名指定推理等级或按网关注入专用参数。连接测试超时只控制健康检查，诊断生成使用任务预算。`MODEL_COMPLETION_TIMEOUT`、`MODEL_COMPLETION_TRUNCATED`、`MODEL_UPSTREAM_HTTP_ERROR` 分别表示生成超时、输出截断、上游 HTTP 拒绝。使用错误编号或请求编号查询日志。

## 旧版 SQLite 数据试迁

### 指定两个数据库的连接串直接迁移

在 Linux 部署机上准备 Python 3.9 或更高版本、Docker、与目标平台版本匹配的 API 镜像，以及 `witty_insight.db` 的一致性快照。确认目标数据库可连接后，执行 `tools/data-migration/direct_witty.py`。脚本按指定地址直连数据库，Web 和 API 服务均可关闭。从项目根目录执行以下命令，将路径、端口、库名和数据库用户名换成实际值。

```bash
source_db=/data/agent-insight/old-database/witty_insight.db
pg_user=agent_insight
gauss_user=agent_insight
maria_user=agent_insight
ch_user=agent_insight
ch_url=http://127.0.0.1:8123/default
```

**选择一种组合执行一条命令。** 工具提示输入所选事务库和 ClickHouse 的密码；SQLite 只提示 ClickHouse 密码。下面每条命令默认扫描整份快照并回读，重复运行使用相同的数据库、平台文件目录和快照。

```bash
# PostgreSQL + ClickHouse
python3 -B tools/data-migration/direct_witty.py --source "$source_db" \
  --postgresql postgresql://127.0.0.1:15432/agent_insight "$pg_user" --clickhouse "$ch_url" "$ch_user"

# openGauss + ClickHouse
python3 -B tools/data-migration/direct_witty.py --source "$source_db" \
  --opengauss opengauss://127.0.0.1:15433/agent_insight "$gauss_user" --clickhouse "$ch_url" "$ch_user"

# MariaDB + ClickHouse（此地址用于本机回环连接）
python3 -B tools/data-migration/direct_witty.py --source "$source_db" \
  --mariadb 'mariadb://127.0.0.1:13306/agent_insight?sslmode=disable' "$maria_user" --clickhouse "$ch_url" "$ch_user"

# SQLite + ClickHouse（目标文件是新版平台的 SQLite 文件）
python3 -B tools/data-migration/direct_witty.py --source "$source_db" \
  --sqlite /data/agent-insight/container-database/platform/platform.sqlite3 --clickhouse "$ch_url" "$ch_user"
```

PostgreSQL 兼容已有的 `--postgresql http://主机:端口 用户名` 写法。MariaDB 默认用 `sslmode=verify-full` 校验证书。SQLite 文件需要位于容器用户可写的宿主机目录中。自定义 Docker 网络可传 `--network 网络名` 并填写网络内可达的数据库地址。完整连接串仍可通过 `--transactional-url`、`--clickhouse-url` 或 `WITTY_TRANSACTIONAL_URL`、`WITTY_CLICKHOUSE_URL` 提供。空库由同版本迁移器建表，数据库账号需要相应权限。

平台文件产物保存在宿主机目录，默认使用 `/data/agent-insight/container-database/platform`。已有部署使用其他平台卷时，传入 `--target-data-dir /实际平台数据目录`。直连工具从目标事务库读取账号归属。旧附件可放在源数据库旁边的 `witty-artifacts/`，也可使用 `--artifact-dir` 指定。镜像名默认读取项目配置中的 `AGENT_INSIGHT_API_IMAGE`，也可用 `--worker-image` 指定。

### 查看迁移结果

全量迁移完成后，终端会打印总耗时和本次报告目录。报告默认保存在源快照旁的 `witty-online-*/` 下，也可以用 `--report-parent` 指定已有目录。

| 文件 | 用途 |
| --- | --- |
| `summary.json` | `outcomes` 按旧库行统计新增、复用、部分适配、跳过、失败和未处理，六项之和等于源库总行数。`elapsed_seconds` 记录从输入凭据后到逐行对账结束的秒数。 |
| `skipped-reasons.txt` | 按原因和源表汇总跳过行数。 |
| `coverage.jsonl` | 按源表和 SQLite rowid 查询每一行的结果和原因。 |
| `apply.jsonl`、`verify.jsonl` | 分别记录写入和回读结果，用于排查具体对象。 |

使用同一份快照、相同目标库和平台数据目录重新执行原命令，可以复用已迁入的数据。部分字段或关联已迁入的源行在重跑时仍可能计为部分适配。

需要抽样时，在所选命令末尾加 `--sample 1`，这会实际写入样本。需要单独复核一次已有写入时，在原全量命令末尾加 `--verify-report /实际报告目录/apply.jsonl`。脚本会回读该报告登记的对象，单独统计校验耗时，并为全量报告生成带 `recheck-` 前缀的校验结果。

抽样和全量迁移都用完整的旧账号清单检查重名及改名冲突。抽样只处理选中数据的账号。回读时会核对新增和复用账号的身份标识，账号缺失或身份变化会报告失败。Trace 按每页 100 个 Span 回读，校验正文、属性、时间和父子关系。旧报告缺少 Span 摘要时，工具从原快照重新计算。

### 账号归属和数据适配范围

同一项目里的同名账号（含管理员和禁用账号）沿用目标库的身份标识、密码、权限和状态。未初始化管理员时，工具先按平台原生身份标识迁移普通用户的业务数据，登录名仍可由平台初始化。已有管理员时，缺少的普通账号按新版密码设置流程建档。归属有歧义或空库无法同时保留禁用状态时，记录原因。原系统私有 Benchmark 题集只在有明确可用的管理员归属时迁入；缺少该归属只跳过相关记录。

实验历史仅写入原账号的原生实验。对缺少题库绑定的已完成 SWE-bench 实验，工具逐用例核对冻结配置、任务载荷、原始题库摘要、最终评估回执和评分，再校验附件。原题库名称已丢失时，实验中的题库标签显示原题库 ID。新版清单摘要按实际迁入的用例计算，旧题库摘要记录在写入报告的 `sourceDatasetHash`。原用户的已完成普通评分实验还需要完整的 Trace、Span、评估器和评分范围。历史评分任务的排序时间采用旧实验创建时间。写入回执使用 `native-benchmark-from-frozen-runs` 或 `native-score-only-history` 标明这两类补迁。

工具逐项报告无法保持原状态的实验、缺失的原始数据集、超出新版清单大小或评估器数量限制的记录。评估重试链有唯一最终结果时只迁移该结果，早期尝试保留在逐行报告中。重复执行同一份快照会校验已有实验内容。所有业务记录的归属与原生读取结果以本次回读报告为准。

对于含未登记故障模式的可靠性数据集，工具按原账号写入通过原生校验的用例，保留原用例 ID 和顺序。全部用例都依赖未登记模式时跳过整份数据集。已完成且冻结记录可验证的 SWE-bench 实验可以连同结果和附件导入，旧评论另列为跳过。查看 `summary.json` 的 `partial_projections` 可找到源数据集 ID、已回读的用例数、遗漏用例的 ID、序号及故障模式，以及各实验遗漏的评论 ID。嵌套用例数与 SQLite 行数分别统计。

全量迁移会按原账号恢复私有技能的完整文件、生成器会话的工作区文件和消息正文，以及可核对基线的优化会话与工作台会话。将旧应用目录里的 `data/storage/skills/<技能ID>/v<旧版本>/` 按原相对路径复制到 `witty-artifacts/` 下。工具按照旧版本清单读取文件，并核对 `SKILL.md` 和数据库正文。对从 v0 起算的技能，新版版本号整体加一，对应关系保存在 `partial_projections`。缺少文件时，技能及依赖该版本的记录会列出具体原因。

优化会话仅恢复原生可表示的计划与条目字段。消息结构块、优化暂存文件、未映射的会话和计划字段可在 `skipped-reasons.txt` 及 `summary.json` 的 `partial_projections` 中查看。工作台仅恢复可验证的同账号关联。旧任务保留原始状态。再次运行会核对目标记录，用户后来编辑的内容将报告差异。

对 `ExecutionSkill`，工具按原账号在迁入的执行 Span 上回读技能名。已核实的关系行计入已适配，投影名为 `skill-name-in-existing-span-only`。这项计数包括已存在的技能名；旧关系的主技能标记、版本和创建时间仍保存在源库。
